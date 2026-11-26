"""Measure offline production transitions and frozen-cohort aggregation at one Git ref.

Run from the repo root after npm ci:
  python3 -B docs/evals/artifacts/measure-refactor.py --ref backup1126
  python3 -B docs/evals/artifacts/measure-refactor.py --ref refactor/1126
In a clean-history release use --ref HEAD for the released implementation.
"""
import argparse
import gc
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import platform
import statistics
import subprocess
import sys
import tempfile
import tracemalloc

HERE = Path(__file__).resolve().parent
ROWS = 256
PATCH_BYTES = 65536


def git(*args):
    return subprocess.check_output(['git', *args])


def put(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value) + '\n', encoding='utf-8')
    return path


def grader_cases(module, root):
    inputs = [dict(instance_id='case-a', model_patch='patch'), dict(instance_id='case-b', model_patch='')]
    preds = root / 'grader-predictions.jsonl'
    preds.write_text(''.join(json.dumps(row) + '\n' for row in inputs))
    attempted = put(root / 'attempted.json', dict(schema_version=1, run_id='run1', attempted_ids=['case-a', 'case-b']))
    catalog = put(root / 'catalog.json', [dict(instance_id=row['instance_id']) for row in inputs])
    cohort = put(root / 'cohort.json', module.freeze(attempted, preds, catalog, 'run1'))
    results = []
    for name, run, log_iid, has_evidence, resolved, expected in [
        ('matching_log', 'run1', 'case-a', True, True, 'resolved'),
        ('wrong_run_log', 'other', 'case-a', True, True, 'rejected'),
        ('wrong_instance_log', 'run1', 'case-b', True, True, 'rejected'),
        ('matching_failure', 'run1', 'case-a', True, False, 'unresolved'),
        ('absent_log', 'run1', 'case-a', False, False, 'missing'),
    ]:
        folder = root / name
        folder.mkdir()
        if has_evidence:
            put(folder / 'grade-case-a/logs/run_evaluation' / run / 'solver' / log_iid / 'report.json',
                {'case-a': {'resolved': resolved}})
        try:
            result = module.aggregate(cohort, preds, folder)
            row = dict(actual=result['rows'][0]['status'], denominator=result['attempted'])
        except ValueError as exc:
            row = dict(actual='rejected', reason=str(exc))
        passed = row['actual'] == expected and row.get('denominator', 2) == 2
        results.append(dict(id=name, expected=expected, passed=passed, **row))
    return results


def memory(module, root):
    ids = [f'synthetic-{i:04d}' for i in range(ROWS)]
    attempted = put(root / 'memory-attempted.json', dict(schema_version=1, run_id='memory', attempted_ids=ids))
    catalog = put(root / 'memory-catalog.json', [dict(instance_id=i) for i in ids])
    preds = root / 'memory-predictions.jsonl'
    with preds.open('w', encoding='utf-8') as stream:
        for iid in ids:
            stream.write(json.dumps(dict(instance_id=iid, model_patch='a' * PATCH_BYTES)) + '\n')
    peaks = []
    for _ in range(3):
        gc.collect()
        tracemalloc.start()
        try:
            cohort = module.freeze(attempted, preds, catalog, 'memory')
            peaks.append(tracemalloc.get_traced_memory()[1])
        finally:
            tracemalloc.stop()
    return dict(rows=ROWS, patch_bytes_per_row=PATCH_BYTES, jsonl_bytes=preds.stat().st_size,
                predictions_sha256=cohort['predictions_sha256'],
                cohort_sha256=hashlib.sha256(json.dumps(cohort, sort_keys=True).encode()).hexdigest(),
                peak_python_allocation_bytes=peaks, median_bytes=statistics.median(peaks))


def main():
    if os.environ.get('PYTHONHASHSEED') != '0':
        os.execve(sys.executable, [sys.executable, '-B', __file__, *sys.argv[1:]],
                  {**os.environ, 'PYTHONHASHSEED': '0'})
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--ref', required=True)
    args = parser.parse_args()
    commit = git('rev-parse', '--verify', args.ref + '^{commit}').decode().strip()
    deps = Path('node_modules').resolve()
    if not deps.is_dir():
        raise SystemExit('Run npm ci in the repository root first.')
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        files = ['src', 'package.json', 'eval/swebench/aggregate-grades.py']
        # Enumerate tracked blobs only; never switch branches or touch the working tree.
        names = git('ls-tree', '-rz', '--name-only', commit, '--', *files).decode().split('\0')
        for name in filter(None, names):
            dst = root / name
            dst.parent.mkdir(parents=True, exist_ok=True)
            dst.write_bytes(git('show', f'{commit}:{name}'))
        (root / 'node_modules').symlink_to(deps, target_is_directory=True)
        spec = importlib.util.spec_from_file_location('grades', root / files[-1])
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        proc = subprocess.run(['node', str(HERE / 'segment-cases.mjs')], cwd=root,
                              env={**os.environ, 'NODE_NO_WARNINGS': '1'}, capture_output=True, text=True, check=True)
        engine = json.loads(proc.stdout)
        grader = grader_cases(module, root)
        print(json.dumps(dict(ref=args.ref, commit=commit, node=subprocess.check_output(['node', '-v'], text=True).strip(),
                              python=platform.python_version(), hash_seed=0, os=sys.platform, machine=platform.machine(),
                              runner_sha256={p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in
                                             [Path(__file__), HERE / 'segment-cases.mjs']},
                              segment_cases=engine, grader_cases=grader,
                              cases_passed=sum(r['passed'] for r in engine + grader),
                              cases_total=len(engine) + len(grader), freeze_memory=memory(module, root)), indent=2))


if __name__ == '__main__':
    main()
