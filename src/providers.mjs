import { readFileSync } from "node:fs";
import { z } from "zod";

const providerSchema = z.object({
  protocol: z.enum(["openai", "anthropic"]),
  baseUrl: z.url(),
  modelEnv: z.string().min(1),
  apiKeyEnv: z.string().min(1),
}).strict();

const settings = {
  sidekickContext: z.enum(["segmented", "continuous"]).default("continuous"),
  reportContract: z.enum(["loose", "strict"]).default("strict"),
};
const configSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("mock"), ...settings }).strict(),
  z.object({
    mode: z.literal("live"),
    main: providerSchema,
    sidekick: providerSchema,
    ...settings,
  }).strict(),
]);

export function loadProviders(path = process.env.FUSION_CONFIG) {
  const config = configSchema.parse(path ? JSON.parse(readFileSync(path, "utf8")) : { mode: "mock" });
  if (config.mode === "mock") return { ...config, respond: mockRespond };
  const resolve = (role) => {
    const provider = config[role];
    const model = process.env[provider.modelEnv];
    const key = process.env[provider.apiKeyEnv];
    if (!model || !key) throw new Error("Missing model ID or key in the configured environment for " + role);
    const url = new URL(provider.baseUrl);
    if ((url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) ||
        url.username || url.password || url.search || url.hash) throw new Error("Invalid provider base URL");
    return { ...provider, model, key };
  };
  const providers = { main: resolve("main"), sidekick: resolve("sidekick") };
  return { mode: "live", sidekickContext: config.sidekickContext, reportContract: config.reportContract, respond: (request) => requestProvider(providers[request.role], request) };
}

function fixtureCall(name, args, id) {
  return { call: { id, name, argsJson: JSON.stringify(args) } };
}

// A scripted provider uses the same tool dispatch, segment transitions and views as HTTP providers.
export function mockRespond({ role, messages }) {
  const last = messages.at(-1);
  if (role === "main") {
    if (last.role === "tool") {
      const report = JSON.parse(last.content);
      return { text: "[Offline fixture] " + report.status + " — " + report.summary };
    }
    return fixtureCall("fusion__delegate", {
      kind: "implement", goal: "Set the example note to ready.", acceptance: ["note.md contains ready"],
    }, "fixture-delegate");
  }
  const calls = messages.flatMap((m) => m.tool_calls ?? []).map((c) => c.function.name);
  if (!calls.includes("fusion__report")) return fixtureCall("fusion__report", {
    status: "done", summary: "Ready", confidence: 1,
  }, "fixture-unsupported-done");
  if (!calls.includes("write_note")) return fixtureCall("write_note", { content: "ready\n" }, "fixture-write");
  if (!calls.includes("read_note")) return fixtureCall("read_note", {}, "fixture-read-back");
  const receipt = messages.findLast((m) => m.tool_call_id === "fixture-write");
  const verification = messages.findLast((m) => m.tool_call_id === "fixture-read-back");
  const changed = JSON.parse(receipt.content).changed && JSON.parse(verification.content).content === "ready\n";
  return fixtureCall("fusion__report", changed ? {
    status: "done", summary: "Updated the in-memory note.", confidence: 1,
    changed_files: ["note.md"], evidence: "write_note returned changed=true; read_note returned ready followed by a newline.",
  } : { status: "partial", summary: "The note already contained ready.", confidence: 1 }, "fixture-report");
}

function anthropicBody(model, { messages, tools, maxTokens }) {
  const turns = [];
  const systems = [];
  for (const m of messages) {
    if (m.role === "system") {
      systems.push(m.content);
      continue;
    }
    const content = [];
    if (m.role === "tool") {
      content.push({ type: "tool_result", tool_use_id: m.tool_call_id, content: m.content });
    } else {
      if (m.content) content.push({ type: "text", text: m.content });
      for (const call of m.tool_calls ?? []) content.push({
        type: "tool_use", id: call.id, name: call.function.name, input: JSON.parse(call.function.arguments),
      });
    }
    const role = m.role === "assistant" ? "assistant" : "user";
    if (turns.at(-1)?.role === role) turns.at(-1).content.push(...content);
    else turns.push({ role, content });
  }
  return { model, max_tokens: maxTokens, system: systems.join("\n\n"), messages: turns,
    tools: tools.map(({ function: f }) => ({ name: f.name, description: f.description, input_schema: f.parameters })),
    tool_choice: { type: "auto", disable_parallel_tool_use: true } };
}

export async function requestProvider(provider, request, fetcher = fetch) {
  const anthropic = provider.protocol === "anthropic";
  const body = anthropic ? anthropicBody(provider.model, request) : {
    model: provider.model, messages: request.messages, tools: request.tools, parallel_tool_calls: false,
    max_completion_tokens: request.maxTokens,
  };
  const headers = anthropic
    ? { "x-api-key": provider.key, "anthropic-version": "2023-06-01" }
    : { authorization: "Bearer " + provider.key };
  const endpoint = provider.baseUrl.replace(/\/+$/, "") + (anthropic ? "/messages" : "/chat/completions");
  const response = await fetcher(endpoint, {
    method: "POST", headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify(body), redirect: "error", signal: AbortSignal.any([AbortSignal.timeout(30000), ...(request.signal ? [request.signal] : [])]),
  });
  if (!response.ok) throw new Error("Provider returned HTTP " + response.status);
  const data = await response.json();
  const stop = anthropic ? data.stop_reason : data.choices?.[0]?.finish_reason;
  const incomplete = ["length", "max_tokens", "model_context_window_exceeded", "content_filter", "refusal"].includes(stop);
  const content = anthropic ? data.content : data.choices?.[0]?.message;
  const calls = anthropic ? content?.filter((b) => b.type === "tool_use") : content?.tool_calls;
  if (!content || (calls?.length ?? 0) > 1) throw new Error("Expected one model response and at most one tool call");
  const usage = data.usage ? {
    input: anthropic
      ? data.usage.input_tokens + (data.usage.cache_creation_input_tokens ?? 0) + (data.usage.cache_read_input_tokens ?? 0)
      : data.usage.prompt_tokens,
    output: anthropic ? data.usage.output_tokens : data.usage.completion_tokens,
  } : null;
  if (incomplete) return { incomplete: true, usage };
  const first = calls?.[0];
  if (first) {
    const call = anthropic ? { id: first.id, name: first.name, argsJson: JSON.stringify(first.input) }
      : { id: first.id, name: first.function?.name, argsJson: first.function?.arguments };
    if (Object.values(call).some((s) => typeof s !== "string" || !s)) throw new Error("Malformed provider tool call");
    return { call, usage };
  }
  const text = anthropic ? content.filter((b) => b.type === "text").map((b) => b.text).join("\n") : content.content;
  if (typeof text !== "string" || !text.trim()) throw new Error("Expected text or tool call");
  return { text, usage };
}
