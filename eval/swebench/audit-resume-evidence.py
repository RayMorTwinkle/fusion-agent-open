"""Offline audit of historical SWE-bench claims; no grader/API/model execution.

Joins rounded cost report, submitted patch, and preserved harness verdict by ID.
The report header defines attempted tasks; prediction exports contain placeholders.
"""
import argparse
from decimal import Decimal
import hashlib
import json
from pathlib import Path
import random

ROOT=Path(__file__).resolve().parents[2]


def unique(rows, field):
    out={}
    for row in rows:
        if row[field] in out: raise ValueError('Duplicate ID: '+row[field])
        out[row[field]]=row
    return out


def cost_rows(text, config):
    result={}
    for line in text.splitlines():
        cols=[c.strip() for c in line.strip().strip('|').split('|')]
        if len(cols)!=9 or cols[1]!=config or not cols[0].count('__'): continue
        if cols[2]!='0': raise ValueError('This historical audit requires exactly rep 0')
        if cols[0] in result: raise ValueError('Duplicate task cost: '+cols[0])
        cost=Decimal(cols[5].removeprefix('$'))
        if not cost.is_finite() or cost<0: raise ValueError('Invalid cost')
        result[cols[0]]={'cost':cost,'elapsed_s':float(cols[6]),'error':cols[8]}
    if not result: raise ValueError('No cost rows for '+config)
    return result


def quantiles(values):
    values=sorted(values)
    return [values[int((len(values)-1)*p)] for p in (.025,.975)]


def paired_bootstrap(pairs, reps=20000, seed=20261113):
    rng=random.Random(seed)
    ratios,deltas=[],[]
    for _ in range(reps):
        draw=[rng.choice(pairs) for _ in pairs]
        denominator=sum(r['baseline_cost'] for r in draw)
        if denominator<=0: raise ValueError('Zero baseline denominator')
        ratios.append(sum(r['candidate_cost'] for r in draw)/denominator)
        deltas.append(sum(int(r['candidate_resolved'])-int(r['baseline_resolved']) for r in draw)/len(draw))
    return {'unit':'paired instance ID','reps':reps,'seed':seed,
            'cost_ratio_percentile_95':quantiles(ratios),
            'resolved_rate_difference_percentile_95':quantiles(deltas)}


def reconcile(ids, predictions, verdicts, costs):
    preds=unique(predictions,'instance_id')
    if not set(ids)<=preds.keys() or not set(ids)<=costs.keys():
        raise ValueError('Missing attempted-task prediction or cost')
    if any(type(v) is not bool for v in verdicts.values()): raise ValueError('Nonboolean verdict')
    rows=[]
    for iid in sorted(ids):
        patch=bool(preds[iid]['model_patch'].strip())
        verdict=verdicts.get(iid)
        if verdict is True and not patch: raise ValueError('Resolved empty patch: '+iid)
        rows.append(dict(instance_id=iid,has_patch=patch,verdict=verdict,
                         cost=float(costs[iid]['cost']),error=costs[iid]['error']))
    return rows


def collect(root=ROOT):
    hashes={}
    def read(path):
        p=root/path
        hashes[path]=hashlib.sha256(p.read_bytes()).hexdigest()
        return p.read_text()
    bakeoff=read('docs/results/m6-bakeoff-swe/report.md')
    baseline=read('docs/results/m6-swebench/report.md')
    ids=set(next(line.split(': ',1)[1].split(',') for line in bakeoff.splitlines() if line.startswith('> - tasks: ')))
    arms={}
    for config in ['fusion','fusion-cont','fusion-strict','fusion-full','solo-main']:
        run='solo-main-m6' if config=='solo-main' else 'm6-bakeoff-'+config
        preds=[json.loads(x) for x in read('swebench-input/'+run+'/predictions.jsonl').splitlines() if x.strip()]
        verdicts=json.loads(read('swebench-results/'+run+'/verdicts.json'))
        costs=cost_rows(baseline if config=='solo-main' else bakeoff,config)
        if config!='solo-main' and costs.keys()!=ids: raise ValueError('Header/cost cohort mismatch')
        rows=reconcile(ids,preds,verdicts,costs)
        total=sum(costs[i]['cost'] for i in ids)
        solved=sum(r['verdict'] is True for r in rows)
        arms[config]=dict(rows=rows,attempted=len(ids),resolved=solved,
            submitted_nonempty_patches=sum(r['has_patch'] for r in rows),
            missing_verdicts=[r['instance_id'] for r in rows if r['verdict'] is None],
            exported_rows=len(preds),exported_outside_cohort=len(preds)-len(ids),
            rounded_nominal_cost_total=str(total),
            cost_per_resolved=float(total/solved) if solved else None,
            missing_nonempty_patch_verdicts=[r['instance_id'] for r in rows if r['has_patch'] and r['verdict'] is None])
    candidate={r['instance_id']:r for r in arms['fusion-cont']['rows']}
    control={r['instance_id']:r for r in arms['solo-main']['rows']}
    pairs=[]
    for iid in sorted(ids):
        c,b=candidate[iid],control[iid]
        if c['verdict'] is None or b['verdict'] is None: raise ValueError('Cannot compare ungraded paired outcomes')
        pairs.append(dict(instance_id=iid,candidate_cost=c['cost'],baseline_cost=b['cost'],
                          candidate_resolved=c['verdict'],baseline_resolved=b['verdict']))
    ctotal=Decimal(arms['fusion-cont']['rounded_nominal_cost_total'])
    btotal=Decimal(arms['solo-main']['rounded_nominal_cost_total'])
    rounding=Decimal('.00005')*len(ids)
    return dict(schema_version=1,date='2026-11-13',cohort=sorted(ids),input_sha256=hashes,arms=arms,
        comparison=dict(cost_ratio=float(ctotal/btotal),
            cost_rounding_only_ratio_bounds=[float((ctotal-rounding)/(btotal+rounding)),float((ctotal+rounding)/(btotal-rounding))],
            paired_outcomes=dict(both_pass=sum(r['candidate_resolved'] and r['baseline_resolved'] for r in pairs),
                candidate_only=sum(r['candidate_resolved'] and not r['baseline_resolved'] for r in pairs),
                baseline_only=sum(r['baseline_resolved'] and not r['candidate_resolved'] for r in pairs),
                both_fail=sum(not r['candidate_resolved'] and not r['baseline_resolved'] for r in pairs)),
            bootstrap=paired_bootstrap(pairs),pairs=pairs),
        limitations=['Costs are rounded nominal Markdown values, not independently reconciled API invoices or raw call ledgers.',
            'Baseline report 2026-10-04 versus candidate report 2026-10-05; not contemporaneous randomized comparison.',
            'One run per task, selected 12-task development subset; CIs do not remove selection, version, or provider drift.',
            'Preserved bool verdicts merge harness errors with unresolved and omit missing artifacts; full original grader logs unavailable here.',
            'Empty-patch missing verdicts are reported explicitly; resolved count over attempted cohort is conservative, not an invented official verdict.',
            'Cost ratio is ratio of total costs over identical attempted tasks, including failures; not mean of task cost ratios.'])


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out',type=Path)
    parser.add_argument('--root',type=Path,required=True,help='Evidence tree containing cost tables, predictions and verdicts')
    args=parser.parse_args()
    text=json.dumps(collect(args.root),ensure_ascii=False,indent=2)+'\n'
    if args.out:
        with args.out.open('x') as f: f.write(text)
    else: print(text)
