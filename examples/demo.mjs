import { runFusion } from "../src/engine.mjs";
import { mockRespond } from "../src/providers.mjs";

const result = await runFusion({
  history: [{ role: "user", content: "Set note.md to ready. Return the observed change." }],
  provider: { mode: "mock", sidekickContext: "continuous", respond: mockRespond },
});
console.log(JSON.stringify(result, null, 2));
if (result.reports.at(-1)?.status !== "done" || result.workspace.changedFiles.length !== 1 ||
    !result.events.some((e) => e.outcome === "retry")) process.exitCode = 1;
