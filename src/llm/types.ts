import type { ToolCall, Usage } from "../model/messages.ts";

// 01 §3.2：内部事件流（上游 → 编排层）

export type UpstreamEvent =
  | { type: "text_delta"; text: string }
  | { type: "reasoning_delta"; text: string }
  | { type: "tool_call_start"; index: number; id: string; name: string }
  | { type: "tool_call_args_delta"; index: number; text: string }
  | { type: "tool_call_end"; index: number }
  | { type: "usage"; usage: Usage }
  | { type: "finish"; reason: string }
  | { type: "error"; message: string; status?: number };

// OpenAI Chat Completions 线格式（上游请求/响应都是这个协议）

export type WireToolCall = {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
  index?: number;
};

export type WireMessage = {
  role: "system" | "developer" | "user" | "assistant" | "tool";
  content?: string | { type: string; text?: string; image_url?: { url: string } }[] | null;
  tool_calls?: WireToolCall[];
  tool_call_id?: string;
  name?: string;
  reasoning_content?: string;
};

export type WireTool = {
  type: "function";
  function: { name: string; description?: string; parameters: Record<string, unknown> };
};

export type CompletionResult = {
  content: string;
  reasoning: string;
  toolCalls: ToolCall[];
  usage: Usage;
  finishReason: string;
  ttftMs: number;
  latencyMs: number;
};

export class UpstreamError extends Error {
  status: number | undefined;
  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }
}

export class RateLimitError extends UpstreamError {
  retryAfterMs: number | undefined;
  constructor(message: string, retryAfterMs?: number) {
    super(message, 429);
    this.retryAfterMs = retryAfterMs;
  }
}

export class ContextOverflowError extends UpstreamError {
  constructor(message: string) {
    super(message, 400);
  }
}
