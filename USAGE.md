# Run and inspect fusion-agent-open

The release runs the planner/executor transition logic and strict reporting contract on a small in-memory text workspace. A planner delegates a task specification, an executor calls document tools and submits its report, and the planner reviews it. The offline fixture always demonstrates the same note edit.

## Local verification

Use Node.js 22.19+ and Python 3.9+. The Python commands use the standard library.

```sh
npm ci
npm run demo
npm test
npm run audit:demo
npm start
```

The demo prints the rejected first report, a real edit to the request's in-memory note and the accepted second report. Inspect `events`, `reports` and `workspace.changedFiles`. A model can still fabricate plausible evidence. Compare its report with the workspace and with independent grading. Each request starts with fresh views and note text. The fixture never sends provider requests, including when provider credentials exist in the environment.

## Client endpoints

The HTTP listener binds to loopback and accepts JSON POST requests addressed to a loopback host. Browser requests must omit Origin or use the listener’s own HTTP origin. In another terminal use either request.

```sh
curl -s http://127.0.0.1:8787/v1/chat/completions -H 'content-type: application/json' \
  -d '{"model":"fusion","messages":[{"role":"user","content":"Set note.md to ready."}]}'
curl -s http://127.0.0.1:8787/v1/messages -H 'content-type: application/json' \
  -d '{"model":"fusion","max_tokens":1024,"messages":[{"role":"user","content":"Set note.md to ready."}]}'
```

Both surfaces support non-streaming text messages, including text-block arrays. OpenAI Chat Completions accepts system messages, `max_tokens` or `max_completion_tokens`. Anthropic Messages accepts top-level `system` and requires `max_tokens`. The token cap applies to each underlying model call. Model aliases are `fusion` and `fusion-open`. Set `fusion_note` to supply the starting text of `note.md`. Streaming, multimodal input, client-provided tools and unrecognized top-level options return HTTP 400. The planner can finish directly when no delegation is needed.

The `fusion` response extension records the operating mode, segment outcomes, role/action trace and final note. Set `reportContract` in the configuration to `strict` (default) or `loose` for a local ablation independent of `sidekickContext`. In loose mode the server’s fixture accepts the unsupported first report and the observed note stays unchanged. The gateway totals available normalized token usage across both roles and marks absent metering as unknown. Inspect `fusion.termination` for a planner answer, invalid delegation, provider cutoff or hop limit. A hop-limit stop may have an unfinished segment. Independent official grading and vendor invoices have separate meanings.

## Connect providers

Copy [providers.json](examples/providers.json) to an ignored `providers.local.json`. The two roles can use different providers or models. Set each role's configured model ID and API-key environment variables in your environment and start the server.

```sh
FUSION_CONFIG=providers.local.json npm start
```

In live mode each hop makes a model request and may incur charges. A tool-capable model must support the chosen non-streaming protocol. The implementation caps one request at sixteen hops and thirty seconds per provider call. The bundled tools read and write one request-local text document. `continuous` preserves executor messages across delegations in one request. In `segmented` mode the planner may start a clean view with `fresh: true`. For the upstream tool format see [OpenAI Chat Completions](https://developers.openai.com/api/reference/resources/chat) and [Anthropic tool definitions](https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools).

## Reproduce the audit

The synthetic audit runs both Python CLIs. To retain all fixture inputs, the frozen manifest and grading JSON in a new directory, use these commands.

```sh
python3 -B examples/audit_demo.py --out audit-example
python3 -B eval/swebench/audit-resume-evidence.py --root audit-example
python3 -B eval/swebench/aggregate-grades.py collect \
  --cohort audit-example/freeze/cohort.json --predictions audit-example/predictions.jsonl \
  --artifacts audit-example/artifacts --out new-aggregation
```

The aggregator pins the attempted cohort, includes missing grading artifacts in the denominator, and distinguishes infrastructure failures. The historical-format auditor joins prediction, rounded report cost and verdict by instance ID. Its legacy date and arm names identify an input format. The demo values are deliberately synthetic and must never be presented as benchmark results. The live transport has a loopback integration test with an Anthropic planner and OpenAI executor. Historical evidence, offline regression results and their limits are documented in [the evaluation report](docs/evals/refactor-1126-report.md).
