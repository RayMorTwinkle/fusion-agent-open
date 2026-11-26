"""Reconcile historical evidence from a Git revision without checking it out.

Run in the private research repository: python3 -B docs/evals/artifacts/replay-history.py backup1126
Output contains public benchmark IDs, scalar fields and input hashes. Patch contents stay local.
"""
import argparse
import hashlib
import json
import subprocess
import sys
import tempfile
from decimal import Decimal
from pathlib import Path


def git(*args):
    return subprocess.check_output(["git", *args])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("revision")
    args = parser.parse_args()
    commit = git("rev-parse", "--verify", args.revision + "^{commit}").decode().strip()

    def blob(name):
        return git("show", commit + ":" + name)

    script = "eval/swebench/audit-resume-evidence.py"
    early_report = "docs/results/m6-swebench/report.md"
    bakeoff = "docs/results/m6-bakeoff-swe/report.md"
    early_predictions = "swebench-input/fusion-m6/predictions.jsonl"
    stage_report = "docs/report/final.md"
    paths = [script, early_report, bakeoff, early_predictions, stage_report]
    for arm in ["m6-bakeoff-fusion", "m6-bakeoff-fusion-cont", "m6-bakeoff-fusion-strict",
                "m6-bakeoff-fusion-full", "solo-main-m6"]:
        paths.extend([f"swebench-input/{arm}/predictions.jsonl", f"swebench-results/{arm}/verdicts.json"])

    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        hashes = {}
        for path in paths:
            data = blob(path)
            hashes[path] = hashlib.sha256(data).hexdigest()
            target = root / path
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
        audit = json.loads(subprocess.check_output([sys.executable, "-B", root / script], cwd=root))
        header = next(line for line in (root / early_report).read_text().splitlines() if line.startswith("> - tasks: "))
        ids = header.removeprefix("> - tasks: ").split(",")
        rows = [json.loads(line) for line in (root / early_predictions).read_text().splitlines() if line]
        if len(set(ids)) != len(ids) or len(rows) != len(ids) or {r["instance_id"] for r in rows} != set(ids):
            raise ValueError("Early prediction export and attempted cohort disagree")
        times = {}
        elapsed_by_arm = {}
        for arm, source in [("fusion-cont", bakeoff), ("solo-main", early_report)]:
            timings = {}
            for line in (root / source).read_text().splitlines():
                cells = [c.strip() for c in line.strip().strip("|").split("|")]
                if len(cells) == 9 and cells[0] in audit["cohort"] and cells[1] == arm:
                    if cells[2] != "0" or cells[0] in timings:
                        raise ValueError("Multiple timings per instance")
                    timings[cells[0]] = Decimal(cells[6])
            if set(timings) != set(audit["cohort"]):
                raise ValueError("Missing timing")
            elapsed_by_arm[arm] = timings
            times[arm] = str(round(sum(timings.values()) / len(timings), 1))
        for pair in audit["comparison"]["pairs"]:
            for arm, label in [("fusion-cont", "candidate"), ("solo-main", "baseline")]:
                pair[label + "_seconds"] = str(elapsed_by_arm[arm][pair["instance_id"]])
        result = {
            "source_commit": commit,
            "method": "archived cost rows and saved official verdicts joined by attempted task ID; no model or grader execution",
            "input_sha256": hashes,
            "early_fusion": {"attempted": len(rows), "empty_patch": sum(not row["model_patch"].strip() for row in rows),
                            "patch_presence": {r["instance_id"]: bool(r["model_patch"].strip()) for r in rows}},
            "paired_bakeoff": {arm: {**{key: audit["arms"][arm][key] for key in
                ["attempted", "resolved", "rounded_nominal_cost_total", "missing_verdicts"]},
                "mean_elapsed_seconds": times[arm]} for arm in times},
            "paired_outcomes": audit["comparison"]["paired_outcomes"],
            "cost_ratio": audit["comparison"]["cost_ratio"],
            "pairs": audit["comparison"]["pairs"],
            "limitations": audit["limitations"],
        }
        print(json.dumps(result, ensure_ascii=False, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
