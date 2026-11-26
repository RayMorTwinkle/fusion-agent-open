[简体中文](README.md) · English

# fusion-agent-open

Give planning and review to one model and tool use to another. Trace an implementation claim from the executor’s report to its patch and independent grade.

[Interactive architecture and instance results](docs/index.html) · [Video walkthrough](docs/media/promo.mp4) · [Evaluation report](docs/evals/refactor-1126-report.md)

The open edition runs the research engine’s delegation and reporting transitions. Its default fixture rejects an unsupported report, edits an in-memory note, and returns the corrected report for review.

## Three-minute quickstart

Use Node.js 22.19+ and Python 3.9+. Initial dependency installation needs npm access. The demos and grading then run offline.

```sh
npm ci
npm run demo
npm run audit:demo
```

The first demo prints the retry, changed file and final report. The second freezes an attempted cohort and aggregates synthetic grades. Use `npm start` for the HTTP server and `npm test` for the automated suite. Both API endpoints, live provider setup and supported features are in [Usage](USAGE.md).

## One delegation

```mermaid
flowchart LR
    P["Planner"] -->|task specification| E["Executor"]
    E <-->|tools and raw results| W["Workspace"]
    E -->|changed files and evidence| R["Planner review"]
    W -->|submitted patch| G["Independent grader"]
    G -->|instance verdict| A["Cohort audit"]
```

Continuous mode carries executor context into later delegations. Strict mode checks implementation reports for file and evidence fields. The patch and independent tests establish what changed. These settings can be varied separately.

## Measured results

| Offline regression metric | Backup | Refactor |
|---|---:|---:|
| Deterministic cases meeting expectations | 10/15 | 15/15 |
| Peak Python allocations during cohort freeze, median of three | 32.20 MiB | 0.42 MiB |

Same driver, inputs and dependencies. The memory fixture has 256 synthetic rows with a 64 KiB patch per row and measures the freeze stage only. [Raw byte counts](docs/evals/artifacts/refactor-after.json).

**Historical SWE comparison.** On a selected 12-instance cohort with one run per configuration and task, fusion-cont and solo-main each solved nine, with eight shared successes. Reported totals were $0.3218 and $0.5317 (60.5%) and mean elapsed times were 820.7 s and 314.2 s, respectively. The earlier 15 empty patches in 30 fusion attempts belong to a separate cohort. This replay reconciles saved verdicts and nominal costs. [Instance data](docs/evals/artifacts/history-after.json).

## Roadmap

Pin tasks, model revisions and pricing, preregister an independent holdout, and repeat each instance. Record elapsed time, cost of failures and missing grade artifacts to test whether the continuity trade-off persists.

## License

The open distribution ships under the [MIT License](LICENSE).
