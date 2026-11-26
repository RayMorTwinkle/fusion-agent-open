import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

SCRIPT = Path(__file__).with_name('aggregate-grades.py')
spec = importlib.util.spec_from_file_location('grades', SCRIPT)
grades = importlib.util.module_from_spec(spec)
spec.loader.exec_module(grades)


class AggregationTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.artifacts = self.root / 'artifacts'
        self.artifacts.mkdir()
        self.preds = self.root / 'predictions.jsonl'
        self.preds.write_text('\n'.join(json.dumps(dict(instance_id=i, model_patch=p)) for i, p in [('a', 'patch'), ('b', ''), ('c', 'patch'), ('d', 'patch'), ('unattempted', '')]) + '\n')
        self.attempted = self.write('attempted.json', dict(schema_version=1, run_id='run1', attempted_ids=['a', 'b', 'c', 'd']))
        self.instances = self.write('instances.json', [dict(instance_id=i) for i in ['a', 'b', 'c', 'd', 'unattempted']])
        self.freeze()

    def write(self, name, value):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(value))
        return path

    def freeze(self):
        self.cohort = self.write('cohort.json', grades.freeze(self.attempted, self.preds, self.instances, 'run1'))

    def report(self, iid, state, infra=False):
        groups = {n: [] for n in ('submitted', 'completed', 'resolved', 'unresolved', 'error', 'empty_patch', 'infra_failure', 'ambiguous_failure')}
        groups['submitted'] = [iid]
        groups[state] = [iid]
        if state in ('resolved', 'unresolved'):
            groups['completed'] = [iid]
        if infra:
            groups['infra_failure'] = [iid]
        data = {n + '_ids': v for n, v in groups.items()}
        data.update({n + '_instances': len(v) for n, v in groups.items()})
        return self.write(f'artifacts/grade-{iid}/out/report.json', data)

    def collect(self):
        return grades.aggregate(self.cohort, self.preds, self.artifacts)

    def test_complete_cohort_missing_artifact_and_empty_patch(self):
        self.report('a', 'resolved')
        self.report('b', 'empty_patch')
        self.report('c', 'error')
        result = self.collect()
        self.assertEqual(result['attempted'], 4)
        self.assertEqual(result['counts'], dict(resolved=1, unresolved=1, infrastructure_error=1, missing=1))
        self.assertEqual(result['resolved_over_attempted'], dict(numerator=1, denominator=4))
        self.assertFalse(result['grading_complete'])
        self.assertEqual(result['cohort']['excluded_prediction_ids'], ['unattempted'])
        self.assertEqual(len(result['artifact_sha256']), 3)
        self.assertEqual(result['rows'][-1]['sources'], [])

    def test_all_artifacts_missing_never_shrinks_denominator(self):
        result = self.collect()
        self.assertEqual(result['counts']['missing'], 4)
        self.assertEqual(result['attempted'], 4)

    def test_infra_marker_overrides_unresolved(self):
        self.report('c', 'unresolved', infra=True)
        row = self.collect()['rows'][2]
        self.assertEqual(row['status'], 'infrastructure_error')
        self.assertIs(row['official_resolved'], False)

    def test_failed_grading_job_receipt_without_report(self):
        self.write('artifacts/grade-d/job.json', dict(instance_id='d', run_id='run1', steps=dict(python='success', install='success', pull='failure', harness='skipped')))
        self.assertEqual(self.collect()['rows'][3]['status'], 'infrastructure_error')

    def test_duplicate_attempts_and_predictions_rejected(self):
        self.attempted.write_text(json.dumps(dict(schema_version=1, run_id='run1', attempted_ids=['a', 'a'])))
        with self.assertRaisesRegex(ValueError, 'Duplicate'): self.freeze()
        self.preds.write_text(self.preds.read_text() + self.preds.read_text().splitlines()[0] + '\n')
        with self.assertRaisesRegex(ValueError, 'Duplicate prediction'): grades.predictions(self.preds)

    def test_unknown_or_missing_attempted_prediction(self):
        self.instances.write_text(json.dumps([dict(instance_id=i) for i in ['a', 'b', 'c', 'd', 'known_without_prediction']]))
        for attempted in [['unknown'], ['a', 'b', 'c', 'd', 'known_without_prediction']]:
            self.attempted.write_text(json.dumps(dict(schema_version=1, run_id='run1', attempted_ids=attempted)))
            with self.assertRaises(ValueError): self.freeze()

    def test_complete_official_schema_and_total_count_validation(self):
        for iid, state in [('a', 'resolved'), ('b', 'empty_patch'), ('c', 'unresolved'), ('d', 'unresolved')]:
            path = self.report(iid, state)
            report = json.loads(path.read_text())
            report.update(total_instances=3, incomplete_ids=['other1', 'other2'], schema_version=2)
            path.write_text(json.dumps(report))
        result = self.collect()
        self.assertTrue(result['grading_complete'])
        self.assertEqual(result['counts'], dict(resolved=1, unresolved=3, infrastructure_error=0, missing=0))
        report['total_instances'] = 4
        path.write_text(json.dumps(report))
        with self.assertRaisesRegex(ValueError, 'total/incomplete'): self.collect()

    def test_nonempty_outside_cohort_rejected(self):
        self.preds.write_text(self.preds.read_text().replace('"unattempted", "model_patch": ""', '"unattempted", "model_patch": "unexpected"'))
        with self.assertRaisesRegex(ValueError, 'outside attempted'): self.freeze()

    def test_prediction_drift_rejected(self):
        self.preds.write_text(self.preds.read_text() + '\n')
        with self.assertRaisesRegex(ValueError, 'hash'): self.collect()

    def test_count_duplicate_and_conflicting_ids_rejected(self):
        for mutation in [dict(resolved_instances=2), dict(resolved_ids=['a', 'a']), dict(error_ids=['a'], error_instances=1), dict(resolved_instances=True)]:
            path = self.report('a', 'resolved')
            data = json.loads(path.read_text())
            data.update(mutation)
            path.write_text(json.dumps(data))
            with self.assertRaises(ValueError): self.collect()

    def test_resolved_empty_patch_rejected(self):
        self.report('b', 'resolved')
        with self.assertRaises(ValueError): self.collect()

    def test_summary_log_conflict_rejected(self):
        self.report('a', 'resolved')
        self.write('artifacts/grade-a/logs/run_evaluation/run1/model/a/report.json', {'a': {'resolved': False}})
        with self.assertRaisesRegex(ValueError, 'conflict'): self.collect()

    def test_log_only_and_strict_boolean(self):
        path = self.write('artifacts/grade-a/logs/run_evaluation/run1/model/a/report.json', {'a': {'resolved': False}})
        self.assertEqual(self.collect()['rows'][0]['status'], 'unresolved')
        path.write_text(json.dumps({'a': {'resolved': 'false'}}))
        with self.assertRaises(ValueError): self.collect()

    def test_log_identity_is_bound_to_frozen_run_and_instance(self):
        for run, iid in [('stale-run', 'a'), ('run1', 'b')]:
            with self.subTest(run=run, iid=iid):
                path = self.write(f'artifacts/grade-a/logs/run_evaluation/{run}/model/{iid}/report.json',
                                  {'a': {'resolved': True}})
                with self.assertRaisesRegex(ValueError, 'identity mismatch'):
                    self.collect()
                path.unlink()

    def test_duplicate_json_keys_rejected(self):
        path = self.report('a', 'resolved')
        path.write_text('{"resolved_ids": ["a"], "resolved_ids": []}')
        with self.assertRaisesRegex(ValueError, 'Duplicate JSON key'): self.collect()

    def test_duplicate_prediction_json_keys_rejected(self):
        self.preds.write_text('{"instance_id":"a", "instance_id":"b", "model_patch":"patch"}\n')
        with self.assertRaisesRegex(ValueError, 'Duplicate JSON key'): self.freeze()

    def test_multiple_foreign_or_malformed_reports_rejected(self):
        path = self.report('a', 'resolved')
        second = path.with_name('extra.json')
        second.write_text(path.read_text())
        with self.assertRaisesRegex(ValueError, 'Multiple'): self.collect()
        second.unlink()
        path.write_text('{broken')
        with self.assertRaises(ValueError): self.collect()
        path.unlink()
        self.report('unattempted', 'empty_patch')
        with self.assertRaisesRegex(ValueError, 'outside attempted'): self.collect()

    def test_cli_writes_new_outputs_and_refuses_overwrite(self):
        self.report('a', 'resolved')
        args = [sys.executable, '-B', str(SCRIPT), 'collect', '--cohort', str(self.cohort), '--predictions', str(self.preds), '--artifacts', str(self.artifacts), '--out', str(self.root / 'output')]
        result = subprocess.run(args, text=True, capture_output=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('1/4', (self.root / 'output/SUMMARY.md').read_text())
        self.assertTrue((self.root / 'output/grading.json').exists())
        self.assertNotEqual(subprocess.run(args, capture_output=True).returncode, 0)


if __name__ == '__main__':
    unittest.main(verbosity=2)
