"""Freeze an explicit attempted cohort and aggregate official grading artifacts offline.

No prediction/patch heuristic can establish whether a solver attempted a task.
The caller must supply attempted.json from its execution records, not its schedule.
"""
import argparse
import hashlib
import json
from pathlib import Path
import re


def digest(path):
    sha = hashlib.sha256()
    with path.open('rb') as stream:
        for block in iter(lambda: stream.read(64 * 1024), b''):
            sha.update(block)
    return sha.hexdigest()


def parse(text):
    def unique(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError('Duplicate JSON key: ' + key)
            result[key] = value
        return result
    return json.loads(text, object_pairs_hook=unique)


def load(path):
    return parse(path.read_text())


def ids(values):
    if not isinstance(values, list) or any(not isinstance(v, str) or not re.fullmatch(r'[A-Za-z0-9_-]+', v) for v in values):
        raise ValueError('Expected a list of safe instance IDs')
    if len(set(values)) != len(values):
        raise ValueError('Duplicate instance ID')
    return set(values)


def prediction_entries(lines):
    seen = set()
    for line in lines:
        row = parse(line)
        iid = row['instance_id']
        ids([iid])
        if iid in seen:
            raise ValueError('Duplicate prediction: ' + iid)
        seen.add(iid)
        if not isinstance(row.get('model_patch'), str):
            raise ValueError('model_patch must be a string')
        yield iid, row


def predictions(path):
    """Read complete rows for callers that need patch text."""
    with path.open(encoding='utf-8') as stream:
        return dict(prediction_entries(stream))


def prediction_index(path):
    """Keep only patch presence and hash the same bytes used to parse each row."""
    sha = hashlib.sha256()
    def hash_lines(stream):
        for line in stream:
            sha.update(line)
            yield line.decode('utf-8')
    with path.open('rb') as stream:
        has_patch = {iid: bool(row['model_patch'].strip())
                     for iid, row in prediction_entries(hash_lines(stream))}
    return has_patch, sha.hexdigest()


def freeze(attempted, preds, instances, run_id):
    ids([run_id])
    if not attempted.is_file():
        raise ValueError('Missing attempted.json: create it from actual execution records; see eval/swebench/AGGREGATION.md. Never infer attempts from predictions or the schedule.')
    source = load(attempted)
    if source.get('schema_version') != 1 or source.get('run_id') != run_id:
        raise ValueError('Attempted manifest version/run mismatch')
    cohort = ids(source['attempted_ids'])
    if not cohort:
        raise ValueError('Empty attempted cohort')
    known = ids([r['instance_id'] for r in load(instances)])
    has_patch, predictions_sha256 = prediction_index(preds)
    if not cohort <= known or not cohort <= has_patch.keys():
        raise ValueError('Unknown instance or missing attempted prediction')
    if any(present for iid, present in has_patch.items() if iid not in cohort):
        raise ValueError('Nonempty prediction outside attempted cohort')
    return dict(schema_version=1, run_id=run_id, attempted_ids=sorted(cohort),
                attempted_manifest_sha256=digest(attempted), predictions_sha256=predictions_sha256,
                instances_sha256=digest(instances), excluded_prediction_ids=sorted(has_patch.keys() - cohort))


def aggregate(cohort_path, preds_path, artifacts):
    cohort = load(cohort_path)
    if cohort.get('schema_version') != 1:
        raise ValueError('Frozen prediction hash/version mismatch')
    attempted = ids(cohort['attempted_ids'])
    ids([cohort['run_id']])
    if not attempted:
        raise ValueError('Empty attempted cohort')
    try:
        has_patch, parsed_sha256 = prediction_index(preds_path)
    except (ValueError, TypeError, KeyError) as exc:
        # Keep hash drift distinguishable even if the modified JSONL cannot be parsed.
        if digest(preds_path) != cohort['predictions_sha256']:
            raise ValueError('Frozen prediction hash/version mismatch') from exc
        raise
    if parsed_sha256 != cohort['predictions_sha256']:
        raise ValueError('Frozen prediction hash/version mismatch')
    if not attempted <= has_patch.keys():
        raise ValueError('Missing attempted prediction')
    if any(p.name.removeprefix('grade-') not in attempted for p in artifacts.glob('grade-*')):
        raise ValueError('Artifact outside attempted cohort')
    hashes = {}
    def evidence(path):
        hashes[str(path.relative_to(artifacts))] = digest(path)
        return load(path)
    rows = []
    for iid in sorted(attempted):
        directory = artifacts / ('grade-' + iid)
        summary_paths = sorted(directory.glob('out/*.json'))
        if len(summary_paths) > 1:
            raise ValueError('Multiple run summaries: ' + iid)
        status, reason = 'missing', 'no_official_verdict'
        official = None
        summary_state = None
        sources = []
        if summary_paths:
            path = summary_paths[0]
            report = evidence(path)
            sources.append(str(path.relative_to(artifacts)))
            groups = {}
            for name in ('submitted', 'completed', 'resolved', 'unresolved', 'error', 'empty_patch', 'infra_failure', 'ambiguous_failure'):
                values = ids(report.get(name + '_ids', []))
                count = report.get(name + '_instances')
                if count is not None and (type(count) is not int or count != len(values)):
                    raise ValueError('Inconsistent report count: ' + name)
                if not values <= {iid}:
                    raise ValueError('Report has foreign instance: ' + iid)
                groups[name] = values
            if groups['submitted'] != {iid}:
                raise ValueError('Submitted cohort mismatch: ' + iid)
            outcomes = [name for name in ('resolved', 'unresolved', 'error', 'empty_patch') if groups[name]]
            if len(outcomes) != 1:
                raise ValueError('Missing or conflicting report outcome: ' + iid)
            if not (groups['resolved'] | groups['unresolved']) <= groups['completed']:
                raise ValueError('Resolved/unresolved missing from completed IDs')
            if not groups['completed'] <= groups['resolved'] | groups['unresolved'] | groups['error']:
                raise ValueError('Completed instance without an outcome')
            if 'total_instances' in report:
                incomplete = ids(report.get('incomplete_ids', []))
                if incomplete & {iid} or type(report['total_instances']) is not int or report['total_instances'] != len(incomplete) + 1:
                    raise ValueError('Inconsistent total/incomplete report count')
            if not groups['infra_failure'] <= groups['unresolved'] | groups['error']:
                raise ValueError('Invalid infrastructure subset')
            if not groups['ambiguous_failure'] <= groups['unresolved'] | groups['error']:
                raise ValueError('Invalid ambiguous subset')
            summary_state = outcomes[0]
            if summary_state == 'resolved' and not has_patch[iid]:
                raise ValueError('Resolved empty patch: ' + iid)
            if summary_state == 'empty_patch' and has_patch[iid]:
                raise ValueError('Empty-patch report for nonempty prediction')
            official = summary_state == 'resolved' if summary_state in ('resolved', 'unresolved') else None
            status = 'infrastructure_error' if groups['infra_failure'] or groups['error'] else ('unresolved' if summary_state == 'empty_patch' else summary_state)
            reason = 'official_' + ('infra_failure' if groups['infra_failure'] else summary_state)
        # Per-instance reports corroborate a summary; never silently overwrite it.
        log_paths = sorted(directory.glob('logs/run_evaluation/*/*/*/report.json'))
        if len(log_paths) > 1:
            raise ValueError('Multiple instance reports: ' + iid)
        for path in log_paths:
            run, _model, log_instance, _name = path.relative_to(directory / 'logs/run_evaluation').parts
            if run != cohort['run_id'] or log_instance != iid:
                raise ValueError('Instance report path identity mismatch: ' + iid)
            report = evidence(path)
            sources.append(str(path.relative_to(artifacts)))
            if set(report) != {iid} or type(report[iid].get('resolved')) is not bool:
                raise ValueError('Malformed instance report: ' + iid)
            value = report[iid]['resolved']
            if summary_state and (summary_state not in ('resolved', 'unresolved') or official != value):
                raise ValueError('Summary/instance report conflict: ' + iid)
            official = value
            if not summary_state:
                status, reason = ('resolved' if value else 'unresolved'), 'official_instance_report'
            if value and not has_patch[iid]:
                raise ValueError('Resolved empty patch: ' + iid)
        receipt = directory / 'job.json'
        if receipt.exists():
            job = evidence(receipt)
            sources.append(str(receipt.relative_to(artifacts)))
            if job.get('instance_id') != iid or job.get('run_id') != cohort['run_id']:
                raise ValueError('Job identity mismatch')
            outcomes = job.get('steps')
            if not isinstance(outcomes, dict) or set(outcomes) != {'python', 'install', 'pull', 'harness'} or any(v not in ('success', 'failure', 'cancelled', 'skipped') for v in outcomes.values()):
                raise ValueError('Malformed job receipt')
            if any(v != 'success' for v in outcomes.values()):
                status, reason = 'infrastructure_error', 'grading_job_incomplete'
        rows.append(dict(instance_id=iid, attempted=True, status=status, reason=reason,
                         official_resolved=official, has_patch=has_patch[iid], sources=sources))
    counts = {state: sum(r['status'] == state for r in rows) for state in ('resolved', 'unresolved', 'infrastructure_error', 'missing')}
    return dict(schema_version=1, run_id=cohort['run_id'], attempted=len(rows), counts=counts,
                resolved_over_attempted=dict(numerator=counts['resolved'], denominator=len(rows)),
                grading_complete=not (counts['missing'] or counts['infrastructure_error']),
                cohort=cohort, cohort_sha256=digest(cohort_path), artifact_sha256=hashes, rows=rows)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest='command', required=True)
    prepare = sub.add_parser('prepare')
    prepare.add_argument('--attempted', type=Path, required=True)
    prepare.add_argument('--instances', type=Path, required=True)
    prepare.add_argument('--run-id', required=True)
    collect = sub.add_parser('collect')
    collect.add_argument('--cohort', type=Path, required=True)
    collect.add_argument('--artifacts', type=Path, required=True)
    for cmd in (prepare, collect):
        cmd.add_argument('--predictions', type=Path, required=True)
        cmd.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    if args.command == 'prepare':
        result = freeze(args.attempted, args.predictions, args.instances, args.run_id)
    else:
        result = aggregate(args.cohort, args.predictions, args.artifacts)
    args.out.mkdir(parents=True, exist_ok=False)
    name = 'cohort.json' if args.command == 'prepare' else 'grading.json'
    (args.out / name).write_text(json.dumps(result, indent=2) + '\n')
    if args.command == 'collect':
        lines = [f"# {result['run_id']}", '', f"Confirmed resolved / attempted: {result['counts']['resolved']}/{result['attempted']}", '',
                 'Grading complete: ' + str(result['grading_complete']), '',
                 'Infrastructure errors and missing artifacts remain in the attempted denominator; they are not ordinary model failures.', '']
        lines += [f"- {r['status']}: {r['instance_id']} ({r['reason']})" for r in result['rows']]
        (args.out / 'SUMMARY.md').write_text('\n'.join(lines) + '\n')
    print(json.dumps(result, indent=2))


if __name__ == '__main__':
    main()
