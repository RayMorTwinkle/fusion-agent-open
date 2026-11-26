import importlib.util
from pathlib import Path
import unittest
from decimal import Decimal

spec=importlib.util.spec_from_file_location('audit',Path(__file__).with_name('audit-resume-evidence.py'))
audit=importlib.util.module_from_spec(spec)
spec.loader.exec_module(audit)


class AuditTests(unittest.TestCase):
    def test_cost_report_rejects_duplicate(self):
        line='| a__b | fusion | 0 | 0 | 0 | $0.0010 | 1 | 2 | |'
        self.assertEqual(audit.cost_rows(line,'fusion')['a__b']['cost'],Decimal('.001'))
        with self.assertRaises(ValueError): audit.cost_rows(line+'\n'+line,'fusion')

    def test_missing_grades_are_not_dropped_or_marked_official_failure(self):
        rows=audit.reconcile({'a'},[dict(instance_id='a',model_patch='')],{},
                             {'a':dict(cost=Decimal('.1'),error='')})
        self.assertEqual(len(rows),1)
        self.assertIsNone(rows[0]['verdict'])

    def test_missing_cost_duplicate_prediction_bad_verdict(self):
        p=[dict(instance_id='a',model_patch='patch')]
        c={'a':dict(cost=Decimal('.1'),error='')}
        with self.assertRaises(ValueError): audit.reconcile({'a'},p,{}, {})
        with self.assertRaises(ValueError): audit.reconcile({'a'},p+p,{},c)
        with self.assertRaises(ValueError): audit.reconcile({'a'},p,{'a':'false'},c)

    def test_resolved_empty_patch_is_inconsistent(self):
        with self.assertRaises(ValueError):
            audit.reconcile({'a'},[dict(instance_id='a',model_patch='')],{'a':True},
                            {'a':dict(cost=Decimal('.1'),error='')})

    def test_paired_sampling_preserves_identity(self):
        pairs=[dict(candidate_cost=x/2,baseline_cost=x,candidate_resolved=True,baseline_resolved=True) for x in [1,10,100]]
        result=audit.paired_bootstrap(pairs,1000)
        self.assertEqual(result['cost_ratio_percentile_95'],[.5,.5])
        self.assertEqual(result['resolved_rate_difference_percentile_95'],[0,0])


if __name__=='__main__': unittest.main()
