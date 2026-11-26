import assert from "node:assert/strict";
import test from "node:test";
import { runFusion } from "../src/engine.mjs";
import { mockRespond, requestProvider } from "../src/providers.mjs";
import { buildServer } from "../src/server.mjs";

const history = [{ role: "user", content: "Set note.md to ready." }];
const call = (id, name, args) => ({ call: { id, name, argsJson: JSON.stringify(args) } });
const delegate = (id) => call(id, "fusion__delegate", { kind: "implement", goal: "Edit note.md", acceptance: ["Inspect the note"], fresh: true });
const unsupported = (id) => call(id, "fusion__report", { status: "done", summary: "Claim", confidence: 1, changed_files: ["  "], evidence: "ok" });
const accepted = (id) => call(id, "fusion__report", { status: "done", summary: "Claim", confidence: 1, changed_files: ["note.md"], evidence: "reported edit" });

test("the offline provider retries a no-evidence completion and edits only its request's note", async () => {
  const views = [];
  const provider = { mode: "mock", sidekickContext: "continuous", respond(step) {
    views.push({ role: step.role, messages: structuredClone(step.messages) });
    return mockRespond(step);
  } };
  const result = await runFusion({ history, provider });
  assert.deepEqual(result.workspace, { changedFiles: ["note.md"], note: "ready\n" });
  assert.deepEqual(result.events.map((e) => e.outcome).filter(Boolean), ["retry", "done"]);
  assert.deepEqual(result.usage, { input: 0, output: 0 });
  assert.ok(views.find((v) => v.role === "sidekick" && v.messages.some((m) => m.tool_call_id === "fixture-write")));
  const review = views.at(-1).messages;
  assert.ok(review.some((m) => m.tool_call_id === "fixture-delegate"));
  assert.ok(!review.some((m) => m.tool_call_id === "fixture-write"));
  const second = await runFusion({ history, provider, note: "ready\n" });
  assert.deepEqual(second.workspace.changedFiles, []);
  assert.equal(second.reports.at(-1).status, "partial");
});

test("each segment can recover after its own rejected reports; reported paths do not create a diff", async () => {
  const replies = [delegate("d1"), unsupported("r1"), unsupported("r2"), accepted("r3"),
    delegate("d2"), unsupported("r4"), unsupported("r5"), accepted("r6"), { text: "Reviewed" }];
  const views = [];
  const provider = { mode: "live", sidekickContext: "continuous", respond(step) {
    views.push(structuredClone(step.messages)); return replies.shift();
  } };
  const result = await runFusion({ history, provider });
  assert.deepEqual(result.reports.map((r) => r.status), ["done", "done"]);
  assert.deepEqual(result.workspace.changedFiles, []);
  assert.equal(result.usage, null);
  assert.ok(views[5].some((m) => m.tool_call_id === "r2"));
});

test("third rejected report becomes partial and continuous context remains a valid tool exchange", async () => {
  const replies = [delegate("d1"), unsupported("r1"), unsupported("r2"), unsupported("r3"),
    delegate("d2"), accepted("r4"), { text: "Reviewed" }];
  let sideView;
  const provider = { mode: "mock", sidekickContext: "continuous", respond(step) {
    if (step.role === "sidekick") sideView = structuredClone(step.messages);
    return replies.shift();
  } };
  const result = await runFusion({ history, provider });
  assert.deepEqual(result.reports.map((r) => r.status), ["partial", "done"]);
  const pending = new Set();
  for (const message of sideView) {
    if (message.role === "tool") assert.ok(pending.delete(message.tool_call_id));
    else assert.equal(pending.size, 0);
    for (const c of message.tool_calls ?? []) pending.add(c.id);
  }
  assert.equal(pending.size, 0);
});

test("a provider that stalls ends at the hop cap", async () => {
  const provider = { mode: "mock", sidekickContext: "segmented",
    respond: ({ role }) => role === "main" ? delegate("d") : { text: "Still working" } };
  const result = await runFusion({ history, provider, maxHops: 3 });
  assert.equal(result.finish, "length");
  assert.deepEqual(result.reports, []);
});

test("OpenAI and Anthropic upstreams receive role-specific tools and return usage", async () => {
  for (const protocol of ["openai", "anthropic"]) {
    const tools = [{ type: "function", function: { name: "read_note", parameters: { type: "object" } } }];
    const messages = [{ role: "system", content: "Instructions." }, ...history,
      { role: "assistant", tool_calls: [{ id: "sample-call", type: "function", function: { name: "read_note", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "sample-call", content: "draft" }];
    const fetcher = async (url, options) => {
      const sent = JSON.parse(options.body);
      if (protocol === "anthropic") {
        assert.ok(url.endsWith("/messages"));
        assert.equal(sent.messages.at(-1).content[0].tool_use_id, "sample-call");
        assert.equal(sent.tools[0].name, "read_note");
        return Response.json({ content: [{ type: "text", text: "ok" }], usage: { input_tokens: 2, cache_read_input_tokens: 3, output_tokens: 1 } });
      }
      assert.ok(url.endsWith("/chat/completions"));
      assert.deepEqual(sent.tools, tools);
      return Response.json({ choices: [{ message: { content: "ok" } }], usage: { prompt_tokens: 5, completion_tokens: 1 } });
    };
    const result = await requestProvider({ protocol, baseUrl: "https://provider.example/v1", model: "sample", key: "" },
      { messages, tools, maxTokens: 100 }, fetcher);
    assert.deepEqual(result, { text: "ok", usage: { input: 5, output: 1 } });
  }
});

test("both HTTP entry points validate requests and use the real execution loop", async (t) => {
  const server = buildServer({ mode: "mock", sidekickContext: "continuous", respond: mockRespond });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const send = (path, fields) => fetch("http://127.0.0.1:" + server.address().port + path,
    { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "fusion", messages: history, ...fields }) });
  const openai = await (await send("/v1/chat/completions", {})).json();
  assert.equal(openai.choices[0].finish_reason, "stop");
  assert.equal(openai.fusion.reports[0].status, "done");
  const anthropic = await (await send("/v1/messages", { max_tokens: 256 })).json();
  assert.equal(anthropic.stop_reason, "end_turn");
  assert.deepEqual(anthropic.fusion.workspace, openai.fusion.workspace);
  assert.equal((await send("/v1/messages", {})).status, 400);
  assert.equal((await send("/v1/chat/completions", { stream: true })).status, 400);
  assert.equal((await send("/v1/chat/completions", { tools: [] })).status, 400);
});

test("a partial provider reply cannot close the task as done", async () => {
  const provider = { mode: "live", respond: (request) => requestProvider({
    protocol: "openai", model: "sample", baseUrl: "https://provider.example/v1", key: "",
  }, request, async () => Response.json({
    choices: [{ finish_reason: "length", message: { content: "apparently done" } }],
    usage: { prompt_tokens: 3, completion_tokens: 2 },
  })) };
  const result = await runFusion({ history, provider });
  assert.equal(result.finish, "length");
  assert.deepEqual(result.reports, []);
  assert.deepEqual(result.usage, { input: 3, output: 2 });
});

test("live adapters exchange a full delegation and report over loopback using both protocols", async (t) => {
  const { createServer } = await import("node:http");
  const seen = [];
  const stub = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    seen.push({ path: req.url, body });
    let payload;
    if (req.url === "/v1/messages") {
      const block = body.messages.at(-1).content[0];
      payload = { usage: { input_tokens: 5, output_tokens: 2 }, content: [
        block.type === "tool_result" ? { type: "text", text: "I reviewed the report." } : {
          type: "tool_use", id: "main-call", name: "fusion__delegate",
          input: { kind: "explore", goal: "Inspect note.md", acceptance: ["Read the note"] },
        }] };
    } else {
      const inspected = body.messages.at(-1).tool_call_id === "side-read";
      payload = { choices: [{ message: { tool_calls: [{
        id: inspected ? "side-report" : "side-read", type: "function", function: {
          name: inspected ? "fusion__report" : "read_note", arguments: JSON.stringify(inspected ?
            { status: "done", summary: "Inspected the note", confidence: 1 } : {}),
        },
      }] } }], usage: { prompt_tokens: 3, completion_tokens: 1 } };
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(payload));
  });
  await new Promise((resolve) => stub.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => stub.close(resolve)));
  const baseUrl = "http://127.0.0.1:" + stub.address().port + "/v1";
  const provider = { mode: "live", sidekickContext: "continuous", respond: (request) => requestProvider({
    protocol: request.role === "main" ? "anthropic" : "openai", model: request.role, baseUrl, key: "",
  }, request) };
  const result = await runFusion({ history, provider });
  assert.deepEqual(seen.map((r) => r.path), ["/v1/messages", "/v1/chat/completions", "/v1/chat/completions", "/v1/messages"]);
  assert.deepEqual(result.usage, { input: 16, output: 6 });
  assert.equal(result.reports[0].status, "done");
  const plannerReceipt = seen.at(-1).body.messages.at(-1).content[0];
  assert.equal(plannerReceipt.tool_use_id, "main-call");
  assert.ok(!plannerReceipt.content.includes("draft"));
});

test("loose and strict reporting controls are independent of executor context", async () => {
  for (const sidekickContext of ["segmented", "continuous"]) {
    const provider = { mode: "mock", respond: mockRespond, sidekickContext, reportContract: "loose" };
    const result = await runFusion({ history, provider });
    assert.equal(result.reports[0].status, "done");
    assert.deepEqual(result.workspace.changedFiles, []);
    assert.ok(!result.events.some((e) => e.outcome === "retry"));
  }
});

test("invalid planner delegation has a distinct terminal outcome", async () => {
  const result = await runFusion({ history, provider: {
    mode: "mock", respond: () => call("invalid", "fusion__delegate", {}),
  } });
  assert.equal(result.termination, "invalid_delegation");
  assert.equal(result.finish, "stop");
  assert.deepEqual(result.reports, []);
});

test("local server checks the host, media type and browser origin before running a model", async (t) => {
  const { request } = await import("node:http");
  let calls = 0;
  const server = buildServer({ mode: "mock", respond() { calls++; return { text: "ok" }; } });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const port = server.address().port;
  const submit = (extra) => new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path: "/v1/chat/completions", method: "POST",
      headers: { "content-type": "application/json", ...extra } }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode));
    });
    req.on("error", reject);
    req.end(JSON.stringify({ model: "fusion", messages: history }));
  });
  assert.equal(await submit({ host: "browser.example" }), 403);
  assert.equal(await submit({ origin: "https://browser.example" }), 403);
  assert.equal(await submit({ "content-type": "text/plain" }), 415);
  assert.equal(calls, 0);
  assert.equal(await submit({ origin: "http://127.0.0.1:" + port, "content-type": "application/json; charset=utf-8" }), 200);
  assert.equal(calls, 1);
});
