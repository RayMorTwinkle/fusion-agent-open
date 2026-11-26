"""Exercise both evidence CLIs with synthetic fixtures in a disposable or caller-owned folder."""
import argparse
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]
AGGREGATE = ROOT / "eval/swebench/aggregate-grades.py"
AUDIT = ROOT / "eval/swebench/audit-resume-evidence.py"


def put(root, name, value):
    path = root / name
    path.parent.mkdir(parents=True, exist_ok=True)
    text = value if isinstance(value, str) else json.dumps(value)
    path.write_text(text + "\n", encoding="utf-8")
    return path


def run(script, *args):
    result = subprocess.run([sys.executable, "-B", str(script), *map(str, args)],
                            capture_output=True, text=True)
    if result.returncode:
        raise SystemExit(result.stderr)
    return json.loads(result.stdout)


def demo(root):
    ids = ["sample__note-1", "sample__note-2", "sample__note-3"]
    run_id = "synthetic-fixture"
    predictions = "\n".join(json.dumps({"instance_id": iid, "model_patch": patch})
                            for iid, patch in zip(ids, ["fixture change", "", "fixture change"]))
    attempted = put(root, "attempted.json", {"schema_version": 1, "run_id": run_id, "attempted_ids": ids})
    instances = put(root, "instances.json", [{"instance_id": iid} for iid in ids])
    preds = put(root, "predictions.jsonl", predictions)
    put(root, f"artifacts/grade-{ids[0]}/out/report.json",
        {"submitted_ids": ids[:1], "completed_ids": ids[:1], "resolved_ids": ids[:1]})
    put(root, f"artifacts/grade-{ids[1]}/out/report.json", {"submitted_ids": ids[1:2], "empty_patch_ids": ids[1:2]})
    run(AGGREGATE, "prepare", "--attempted", attempted, "--instances", instances,
        "--predictions", preds, "--run-id", run_id, "--out", root / "freeze")
    grading = run(AGGREGATE, "collect", "--cohort", root / "freeze/cohort.json",
                  "--predictions", preds, "--artifacts", root / "artifacts", "--out", root / "grades")

    # This distinct fixture exercises the historical report format. All paired
    # verdicts must be present for the two compared arms.
    candidate_costs = []
    for arm in ("fusion", "fusion-cont", "fusion-strict", "fusion-full", "solo-main"):
        arm_run = "solo-main-m6" if arm == "solo-main" else "m6-bakeoff-" + arm
        rows = [f"| {iid} | {arm} | 0 | 0 | 0 | $0.0100 | 1 | 0 | |" for iid in ids]
        if arm == "solo-main":
            put(root, "docs/results/m6-swebench/report.md", "\n".join(rows))
        else:
            candidate_costs.extend(rows)
        put(root, f"swebench-input/{arm_run}/predictions.jsonl", predictions)
        put(root, f"swebench-results/{arm_run}/verdicts.json", dict(zip(ids, [True, False, False])))
    put(root, "docs/results/m6-bakeoff-swe/report.md", "> - tasks: " + ",".join(ids) + "\n" + "\n".join(candidate_costs))
    audit = run(AUDIT, "--root", root)
    print(json.dumps({"source": "synthetic fixtures only", "grading_counts": grading["counts"],
                      "resolved_over_attempted": grading["resolved_over_attempted"],
                      "historical_schema_paired_ids": audit["cohort"]}, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, help="Keep the complete input/output tree at a new path")
    args = parser.parse_args()
    if args.out:
        args.out.mkdir(parents=True, exist_ok=False)
        demo(args.out)
    else:
        with TemporaryDirectory() as directory:
            demo(Path(directory))
