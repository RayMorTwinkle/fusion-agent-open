# Freeze the attempted cohort

Create `attempted.json` from execution receipts that establish which tasks actually ran. Preserve its run identifier. Exported predictions can include placeholders for scheduled tasks that never ran.

```json
{"schema_version": 1, "run_id": "synthetic-fixture", "attempted_ids": ["sample__note-1"]}
```

Provide an instance catalog containing objects with an `instance_id`, plus one JSONL prediction object per exported instance with `instance_id` and `model_patch`. Each attempted ID needs a prediction, even if its patch is empty. The catalog may be larger than the attempted cohort. Outside the attempted cohort, only empty predictions are accepted.

```sh
python3 -B eval/swebench/aggregate-grades.py prepare \
  --attempted attempted.json --instances instances.json --predictions predictions.jsonl \
  --run-id synthetic-fixture --out freeze
python3 -B eval/swebench/aggregate-grades.py collect \
  --cohort freeze/cohort.json --predictions predictions.jsonl --artifacts artifacts --out grades
```

The frozen manifest stores the attempted IDs and input hashes. Consumers should preserve it alongside the input bytes. Each output path must be new. Place the grader summary under `artifacts/grade-<instance>/out/*.json`; per-instance reports use `artifacts/grade-<instance>/logs/run_evaluation/<run_id>/<model>/<instance>/report.json`. A job receipt may also be supplied in `artifacts/grade-<instance>/job.json`.

Read `grades/grading.json` to see the attempted denominator, resolved count, missing artifacts, infrastructure failures, per-row status and source hashes. A nonempty patch alone does not prove resolution. The included aggregator consumes saved grading artifacts. To create a complete synthetic example tree, use `python3 -B examples/audit_demo.py --out audit-example`.
