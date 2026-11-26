// The same calls exercise the legacy exported transition and its extracted successor.
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const source = (file) => pathToFileURL(resolve("src/fusion", file)).href;
const { initialState } = await import(source("state.ts"));
const extracted = existsSync(resolve("src/fusion/segments.ts"));
const { handleInternalCall } = await import(source(extracted ? "segments.ts" : "orchestrator.ts"));
const valid = { changed_files: ["widget.ts"], evidence: "widget.ts | 1 +" };
const cases = [];

function session(contract = "strict") {
  const state = initialState("offline");
  const options = { reportContract: contract, sidekickContext: "continuous" };
  let sequence = 0;
  function call(role, name, args) {
    handleInternalCall(state, { id: "c" + ++sequence, name, argsJson: JSON.stringify(args) }, options, role);
  }
  return {
    state,
    delegate(kind = "fix") {
      call("main", "fusion__delegate", { kind, goal: "Review widget", acceptance: ["Reviewed"] });
    },
    report(fields) {
      call("sidekick", "fusion__report", { status: "done", summary: "Checked", confidence: 0.9, ...fields });
      return state.reports[state.seg]?.status ?? "retry";
    },
  };
}
function observe(id, expected, actual) {
  cases.push({ id, expected, actual, passed: expected === actual });
}
function single(id, kind, fields, expected, contract) {
  const s = session(contract);
  s.delegate(kind);
  observe(id, expected, s.report(fields));
}
single("blank_changed_paths", "fix", { ...valid, changed_files: ["", "  "] }, "retry");
single("valid_implementation", "implement", valid, "done");
single("blank_evidence", "implement", { ...valid, evidence: "  " }, "retry");
single("honest_blocker", "mixed", { status: "blocked" }, "blocked");
single("read_only_completion", "explore", {}, "done");
single("loose_contract", "fix", {}, "done", "loose");
const s = session();
s.delegate();
s.report({});
s.report({});
observe("repair_in_time", "done", s.report(valid));
s.delegate();
observe("new_segment_retry_budget", "retry", s.report({}));

const repeated = session();
repeated.delegate();
repeated.report({});
repeated.report({});
observe("bounded_third_rejection", "partial", repeated.report({}));
// Check coverage and ordering. One report call expects exactly one immediate reply.
const view = repeated.state.sideView;
const unpaired = view.flatMap((m, i) => (m.tool_calls ?? []).filter(
  (call) => view[i + 1]?.role !== "tool" || view[i + 1]?.tool_call_id !== call.id,
));
observe("unpaired_side_calls_after_cutoff", 0, unpaired.length);
console.log(JSON.stringify(cases, null, 2));
