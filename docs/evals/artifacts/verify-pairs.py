"""Recompute the printed historical claims from the shareable per-instance extract."""
import argparse
import json
from decimal import Decimal
from pathlib import Path


def verify(path):
    data = json.loads(path.read_text(encoding="utf-8"), parse_float=Decimal)
    pairs = data["pairs"]
    if len({r["instance_id"] for r in pairs}) != len(pairs) or not pairs:
        raise ValueError("Invalid paired cohort")
    early = data["early_fusion"]
    presence = list(early["patch_presence"].values())
    if not all(type(p) is bool for p in presence) or (len(presence), presence.count(False)) != (early["attempted"], early["empty_patch"]):
        raise ValueError("Inconsistent early cohort")
    print(f"Early fusion: {presence.count(False)}/{len(presence)} empty patches")
    costs = []
    for name, label in [("fusion-cont", "candidate"), ("solo-main", "baseline")]:
        recorded = data["paired_bakeoff"][name]
        flags = [r[label + "_resolved"] for r in pairs]
        if not all(type(v) is bool for v in flags):
            raise ValueError("Missing or non-boolean verdict")
        total = sum(Decimal(r[label + "_cost"]) for r in pairs)
        mean_time = round(sum(Decimal(r[label + "_seconds"]) for r in pairs) / len(pairs), 1)
        observed = (len(pairs), sum(flags), total, mean_time)
        expected = (recorded["attempted"], recorded["resolved"], Decimal(recorded["rounded_nominal_cost_total"]),
                    Decimal(recorded["mean_elapsed_seconds"]))
        if observed != expected:
            raise ValueError(f"{name}: per-instance rows disagree with summary")
        costs.append(total)
        print(f"{name}: {sum(flags)}/{len(pairs)} resolved; US${total:.4f}; mean {mean_time:.1f}s")
    outcomes = {"both_pass": 0, "candidate_only": 0, "baseline_only": 0, "both_fail": 0}
    for r in pairs:
        key = {
            (True, True): "both_pass", (True, False): "candidate_only",
            (False, True): "baseline_only", (False, False): "both_fail",
        }[r["candidate_resolved"], r["baseline_resolved"]]
        outcomes[key] += 1
    if outcomes != data["paired_outcomes"]:
        raise ValueError("Paired outcomes disagree with summary")
    ratio = costs[0] / costs[1]
    if abs(ratio - data["cost_ratio"]) > Decimal("1e-12"):
        raise ValueError("Cost ratio disagrees with totals")
    print(f"Ratio of reported totals: {ratio:.4%}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("extract", type=Path, nargs="?", default=Path(__file__).with_name("history-after.json"))
    verify(parser.parse_args().extract)
