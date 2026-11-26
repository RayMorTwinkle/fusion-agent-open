import { DELEGATE_TOOL, REPORT_TOOL } from "./fusion/itools.ts";
import { initialState } from "./fusion/state.ts";
import { handleInternalCall } from "./fusion/segments.ts";

const instructions = {
  main: "You are the planner/reviewer. Use fusion__delegate for work on note.md. Define an explicit acceptance check. A structured executor report is a claim to review. Honor partial, blocked, and failed statuses. Give a concise final response.",
  sidekick: "You are the executor. read_note and write_note operate on the one in-memory document note.md. After a write, read the note back against the acceptance check. Use the write receipt and read-back for changed_files and evidence. Generic references to command output in retry messages refer to a full workspace; use these note tools here. Return fusion__report. Paths outside this note are unavailable.",
};
// Keep the shared wire schemas; describe only the tools this package actually runs.
const delegateTool = {
  ...DELEGATE_TOOL,
  function: { ...DELEGATE_TOOL.function, description: "Delegate work on the request-local note.md document. Include a goal and an observable acceptance check. The executor can read and replace the note." },
};
const reportTool = {
  ...REPORT_TOOL,
  function: {
    ...REPORT_TOOL.function,
    description: "Return a structured report for planner review. Base an implementation claim on an observed note change and read-back.",
    parameters: {
      ...REPORT_TOOL.function.parameters,
      properties: {
        ...REPORT_TOOL.function.parameters.properties,
        evidence: { type: "string", description: "Quote an observed write_note change receipt or read_note verification of note.md." },
      },
    },
  },
};
const noteTools = [
  { type: "function", function: { name: "read_note", description: "Return the current text of note.md.",
    parameters: { type: "object", properties: {}, additionalProperties: false } } },
  { type: "function", function: { name: "write_note", description: "Replace note.md and return a change receipt.",
    parameters: { type: "object", properties: { content: { type: "string" } }, required: ["content"], additionalProperties: false } } },
];

function receipt(view, call, content) {
  view.push({ role: "assistant", tool_calls: [{ type: "function", id: call.id,
    function: { name: call.name, arguments: call.argsJson } }] },
    { role: "tool", tool_call_id: call.id, content });
}

// The two views live for one client request; only structured segment reports flow back to main.
export async function runFusion({ history, note = "draft\n", provider, maxTokens = 1024, maxHops = 16, signal }) {
  const state = initialState("open-v1");
  state.mainView = history.filter((m) => m.role !== "system").map((m) => ({ ...m }));
  const system = history.filter((m) => m.role === "system").map((m) => m.content).join("\n");
  const options = { reportContract: provider.reportContract ?? "strict", sidekickContext: provider.sidekickContext };
  const events = [];
  const usage = { input: 0, output: 0 };
  let usageKnown = true;
  let currentNote = note;
  let answer = "";
  let finish = "length";
  let termination = "hop_limit";
  for (let hop = 0; hop < maxHops; hop++) {
    signal?.throwIfAborted();
    const role = state.phase === "execute" ? "sidekick" : "main";
    const view = role === "main" ? state.mainView : state.sideView;
    const tools = role === "main" ? [delegateTool] : [...noteTools, reportTool];
    const messages = [{ role: "system", content: [system, instructions[role]].filter(Boolean).join("\n\n") }, ...view];
    const reply = await provider.respond({ role, messages, tools, maxTokens, signal });
    if (provider.mode !== "mock") {
      if (Number.isSafeInteger(reply.usage?.input) && reply.usage.input >= 0 &&
          Number.isSafeInteger(reply.usage?.output) && reply.usage.output >= 0) {
        usage.input += reply.usage.input;
        usage.output += reply.usage.output;
      } else usageKnown = false;
    }
    if (reply.incomplete) {
      termination = "provider_cutoff";
      answer = "The provider stopped before completing its response. The task needs review.";
      break;
    }
    if (!reply.call) {
      if (role === "main") {
        answer = reply.text;
        finish = "stop";
        termination = "planner_answer";
        break;
      }
      view.push({ role: "assistant", content: reply.text }, { role: "user", content: "Submit a structured fusion__report." });
      events.push({ role, action: "report_requested" });
      continue;
    }
    const call = reply.call;
    if (!tools.some((t) => t.function.name === call.name)) {
      receipt(view, call, "Tool unavailable to this role.");
      events.push({ role, action: "tool_unavailable" });
      continue;
    }
    if (call.name === "read_note" || call.name === "write_note") {
      let result;
      if (call.name === "read_note") result = { path: "note.md", content: currentNote };
      else {
        let args;
        try { args = JSON.parse(call.argsJson); } catch { /* Returned to the executor below. */ }
        if (typeof args?.content === "string" && args.content.length <= 16_384) {
          result = { path: "note.md", changed: currentNote !== args.content };
          currentNote = args.content;
        } else result = { error: "Expected content string up to 16384 characters." };
      }
      receipt(view, call, JSON.stringify(result));
      events.push({ role, action: call.name });
      continue;
    }
    const event = handleInternalCall(state, call, options, role);
    const report = state.reports[state.seg];
    const rejected = call.name === "fusion__report" && !report;
    events.push({ role, action: call.name, segment: state.seg,
      ...(call.name === "fusion__report" ? { outcome: rejected ? "retry" : report.status } : {}) });
    if (event?.type === "finish") {
      answer = "The planner could not produce a valid delegation.";
      finish = "stop";
      termination = "invalid_delegation";
      break;
    }
  }
  if (!answer) answer = "Orchestration stopped at its hop limit. The task needs review.";
  return { answer, finish, termination, mode: provider.mode, usage: usageKnown ? usage : null,
    reports: state.reports.filter(Boolean), events,
    // Independent runtime observation. Merely supplying changed_files/evidence cannot change this.
    workspace: { changedFiles: currentNote === note ? [] : ["note.md"], note: currentNote } };
}
