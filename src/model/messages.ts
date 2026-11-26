import { sha256Hex } from "../util/id.ts";

// 协议无关的内部消息模型（01 §4）。OpenAI 与 Anthropic 都和它互转。

export type Part = { type: "text"; text: string } | { type: "image"; imageUrl: string };

export type ToolCall = { id: string; name: string; argsJson: string };

export type ToolDef = { name: string; description?: string; parameters: Record<string, unknown> };

export type MsgMeta = {
  producedBy?: "main" | "sidekick" | "client-unknown";
  segmentId?: string;
};

export type Msg =
  | { role: "system"; text: string }
  | { role: "user"; parts: Part[] }
  | { role: "assistant"; text?: string; reasoning?: string; toolCalls?: ToolCall[]; meta?: MsgMeta }
  | { role: "tool"; toolCallId: string; content: string; isError?: boolean };

export type Usage = {
  input: number; // 未命中缓存的输入 = prompt_tokens - cached
  cachedRead: number; // prompt_tokens_details.cached_tokens
  cacheWrite: number; // cache_write_tokens ?? cache_creation_input_tokens ?? 0
  output: number; // completion_tokens（含推理）
  reasoning: number; // completion_tokens_details.reasoning_tokens（仅统计用）
  estimated?: boolean;
};

export function emptyUsage(): Usage {
  return { input: 0, cachedRead: 0, cacheWrite: 0, output: 0, reasoning: 0 };
}

// 规范化 JSON：键排序、去除无关空白，用于稳定哈希（01 §4）
export function canonicalize(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalize(obj[k])}`).join(",")}}`;
}

export function hashMsg(msg: Msg): string {
  return sha256Hex(canonicalize(msg));
}
