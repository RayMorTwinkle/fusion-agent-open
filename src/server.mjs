import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { runFusion } from "./engine.mjs";
import { loadProviders } from "./providers.mjs";

const text = z.string().min(1).max(32_768);
const blocks = z.array(z.object({ type: z.literal("text"), text }).strict()).min(1);
const requestSchema = z.object({
  model: z.enum(["fusion", "fusion-open"]), stream: z.literal(false).optional(),
  messages: z.array(z.object({ role: z.enum(["user", "system", "assistant"]), content: z.union([text, blocks]) }).strict()).min(1).max(64),
  system: z.union([text, blocks]).optional(), max_tokens: z.number().int().min(1).max(8192).optional(),
  max_completion_tokens: z.number().int().min(1).max(8192).optional(), fusion_note: z.string().max(16_384).optional(),
}).strict();
const asText = (content) => Array.isArray(content) ? content.map((b) => b.text).join("\n") : content;

function send(response, status, payload) {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(payload));
}

export function buildServer(provider = loadProviders()) {
  return createServer(async (request, response) => {
    const anth = request.url === "/v1/messages";
    const error = (status, type, message) => send(response, status, { ...(anth ? { type: "error" } : {}), error: { type, message } });
    if (!anth && request.url !== "/v1/chat/completions") return error(404, "not_found_error", "Unknown route");
    if (request.method !== "POST") return error(405, "invalid_request_error", "Use POST");
    const host = request.headers.host ?? "";
    if (!/^(localhost|127\.0\.0\.1|\[::1\])(:[0-9]{1,5})?$/i.test(host)) {
      return error(403, "permission_error", "Use the loopback listener address");
    }
    if (request.headers.origin !== undefined && request.headers.origin !== "http://" + host) {
      return error(403, "permission_error", "Origin must match the loopback listener");
    }
    const mediaType = request.headers["content-type"]?.split(";")[0].trim().toLowerCase();
    if (mediaType !== "application/json") return error(415, "invalid_request_error", "Use application/json");
    let body;
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of request) {
        size += chunk.length;
        if (size > 256 * 1024) return error(413, "invalid_request_error", "Body exceeds 256 KiB");
        chunks.push(chunk);
      }
      body = requestSchema.parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      if (body.messages.at(-1).role !== "user" || (anth && body.messages.some((m) => m.role === "system")) ||
          (anth && (!body.max_tokens || body.max_completion_tokens)) || (!anth && body.system) ||
          (body.max_tokens && body.max_completion_tokens)) throw new Error();
    } catch {
      return error(400, "invalid_request_error", "Expected a supported non-streaming text request ending in a user message. See USAGE.md.");
    }
    const history = body.messages.map((m) => ({ role: m.role, content: asText(m.content) }));
    if (body.system) history.unshift({ role: "system", content: asText(body.system) });
    const controller = new AbortController();
    response.once("close", () => controller.abort());
    let result;
    try {
      result = await runFusion({ history, provider, note: body.fusion_note, maxTokens: body.max_tokens ?? body.max_completion_tokens, signal: controller.signal });
    } catch {
      if (response.destroyed) return;
      return error(502, "api_error", "Provider response or model tool exchange failed");
    }
    const { answer, finish, usage, ...fusion } = result;
    const id = randomUUID();
    send(response, 200, anth ? {
      type: "message", id: "msg_" + id, role: "assistant", model: body.model,
      content: [{ type: "text", text: answer }], stop_reason: finish === "stop" ? "end_turn" : "max_tokens",
      stop_sequence: null, usage: usage && { input_tokens: usage.input, output_tokens: usage.output }, fusion,
    } : {
      object: "chat.completion", id: "chatcmpl-" + id, created: Math.floor(Date.now() / 1000), model: body.model,
      choices: [{ index: 0, message: { role: "assistant", content: answer }, finish_reason: finish }],
      ...(usage ? { usage: { prompt_tokens: usage.input, completion_tokens: usage.output, total_tokens: usage.input + usage.output } } : {}), fusion,
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const provider = loadProviders();
  const port = Number(process.env.PORT ?? 8787);
  buildServer(provider).listen(port, "127.0.0.1", () => console.log("fusion-agent-open (" + provider.mode + ") on http://127.0.0.1:" + port));
}
