import { z } from "zod";
import type { WireMessage, WireTool } from "../llm/types.ts";

// 02 §4：内部工具（只给模型看，Fusion 截获，绝不返回客户端）

export const INTERNAL_PREFIX = "fusion__";

export function isInternalTool(name: string): boolean {
  return name.startsWith(INTERNAL_PREFIX);
}

export const delegateArgsSchema = z.object({
  kind: z.enum(["explore", "implement", "test", "fix", "lint", "run", "mixed"]),
  goal: z.string().min(1),
  context: z.string().optional(),
  files_hint: z.array(z.string()).optional(),
  constraints: z.array(z.string()).optional(),
  acceptance: z.array(z.string()).min(1),
  return: z.enum(["snippets", "diff_summary", "test_report", "answer"]).default("diff_summary"),
  max_steps: z.number().int().min(1).max(60).default(25),
  fresh: z.boolean().default(false),
  /** 03 §3/§7：主模型自评判断密度 0–1（可选；缺省由关键词启发估计） */
  judgment_density: z.number().min(0).max(1).optional(),
  /** 变体：主模型自评任务难度；trivial 时编排器可免审直收（需 preset 开 skip_review_trivial） */
  difficulty: z.enum(["trivial", "normal"]).optional(),
});

export type TaskSpec = z.infer<typeof delegateArgsSchema>;

export const reportArgsSchema = z.object({
  status: z.enum(["done", "partial", "blocked", "failed"]),
  summary: z.string(),
  confidence: z.number().min(0).max(1),
  changed_files: z.array(z.string()).optional(),
  snippets: z
    .array(
      z.object({
        path: z.string(),
        start: z.number().int().optional(),
        end: z.number().int().optional(),
        text: z.string(),
      }),
    )
    .optional(),
  test_result: z
    .object({
      command: z.string().optional(),
      passed: z.number().int().optional(),
      failed: z.number().int().optional(),
      tail: z.string().optional(),
    })
    .optional(),
  open_questions: z.array(z.string()).optional(),
  /** strict 契约：done 的实现类任务必填——粘贴 git status / git diff --stat 等可核对输出 */
  evidence: z.string().optional(),
});

export type Report = z.infer<typeof reportArgsSchema>;

/** Strict reporting validates the presence of checkable claims; the reviewer still verifies the diff. */
export function needsImplementationEvidence(kind: TaskSpec["kind"] | undefined, report: Report): boolean {
  if (report.status !== "done" || !["implement", "fix", "lint", "mixed"].includes(kind ?? "")) return false;
  return !report.evidence?.trim() || !report.changed_files?.some((path) => path.trim().length > 0);
}

export const DELEGATE_TOOL: WireTool = {
  type: "function",
  function: {
    name: "fusion__delegate",
    description:
      "把执行工作交给执行模型（它拥有与你相同的客户端工具）。你会在此工具的结果中收到它的汇报。机械性工作（大范围阅读、批量修改、跑测试、修 lint）都应委派，判断与取舍由你自己做。",
    parameters: {
      type: "object",
      required: ["kind", "goal", "acceptance"],
      properties: {
        kind: {
          type: "string",
          enum: ["explore", "implement", "test", "fix", "lint", "run", "mixed"],
        },
        goal: { type: "string", description: "要完成什么，越具体越好" },
        context: { type: "string", description: "你已知的、执行模型需要知道的关键事实与决定" },
        files_hint: { type: "array", items: { type: "string" } },
        constraints: {
          type: "array",
          items: { type: "string" },
          description: "不许改什么、风格要求、接口约束",
        },
        acceptance: {
          type: "array",
          items: { type: "string" },
          description: "可验证的验收标准，如测试命令及期望结果",
        },
        return: {
          type: "string",
          enum: ["snippets", "diff_summary", "test_report", "answer"],
          default: "diff_summary",
        },
        max_steps: { type: "integer", minimum: 1, maximum: 60, default: 25 },
        fresh: { type: "boolean", default: false },
        judgment_density: {
          type: "number",
          minimum: 0,
          maximum: 1,
          description: "本任务的判断/取舍密度自评：≥0.6 表示关键决定多，需要写详细规格与验收",
        },
        difficulty: {
          type: "string",
          enum: ["trivial", "normal"],
          description: "难度自评：trivial=单文件机械修改、验收标准简单明确；其余一律 normal",
        },
      },
    },
  },
};

export const REPORT_TOOL: WireTool = {
  type: "function",
  function: {
    name: "fusion__report",
    description:
      "完成工作、无法继续或遇到歧义时调用它向上汇报。不要直接回复用户。汇报要简洁，附关键片段与测试证据。",
    parameters: {
      type: "object",
      required: ["status", "summary", "confidence"],
      properties: {
        status: { type: "string", enum: ["done", "partial", "blocked", "failed"] },
        summary: { type: "string", description: "做了什么、结果如何（简洁）" },
        confidence: { type: "number", minimum: 0, maximum: 1 },
        changed_files: { type: "array", items: { type: "string" } },
        snippets: {
          type: "array",
          items: {
            type: "object",
            properties: {
              path: { type: "string" },
              start: { type: "integer" },
              end: { type: "integer" },
              text: { type: "string" },
            },
            required: ["path", "text"],
          },
        },
        test_result: {
          type: "object",
          properties: {
            command: { type: "string" },
            passed: { type: "integer" },
            failed: { type: "integer" },
            tail: { type: "string" },
          },
        },
        open_questions: { type: "array", items: { type: "string" } },
        evidence: {
          type: "string",
          description:
            "可核对的命令输出证据（git status / git diff --stat / 测试输出尾部）；实现类任务报 done 时必填",
        },
      },
    },
  },
};

export function parseDelegateArgs(
  argsJson: string,
): { ok: true; spec: TaskSpec } | { ok: false; error: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(argsJson);
  } catch {
    return { ok: false, error: "参数不是合法 JSON" };
  }
  const parsed = delegateArgsSchema.safeParse(raw);
  // difficulty 为可选软字段
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { ok: false, error: `${issue?.path.join(".")}: ${issue?.message}` };
  }
  return { ok: true, spec: parsed.data };
}

export function parseReportArgs(
  argsJson: string,
): { ok: true; report: Report } | { ok: false; error: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(argsJson);
  } catch {
    return { ok: false, error: "参数不是合法 JSON" };
  }
  const parsed = reportArgsSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { ok: false, error: `${issue?.path.join(".")}: ${issue?.message}` };
  }
  return { ok: true, report: parsed.data };
}

/** inherit 变体：执行视图 = 委派时刻的主视图快照 + 委派指令。
 * 用户原话、主模型的计划与推理、往段汇报全部直达执行模型——手写规格只作补充而非转述载体，
 * 从机制上消灭 spec 转述丢失（goal 缩水/要求措辞丢失那一类 bug）。
 * 注意剔除刚压入的 delegate 调用：它是无回执的悬空 tool_call，发给上游会被 400 拒。 */
export function inheritSideView(
  s: {
    mainView: WireMessage[];
    sideView: WireMessage[];
  },
  delegateCallId: string,
  spec: TaskSpec,
  seg: number,
): void {
  s.sideView = s.mainView.filter(
    (m) => !(m.role === "assistant" && m.tool_calls?.some((tc) => tc.id === delegateCallId)),
  );
  s.sideView.push({ role: "user", content: renderSpecForSidekick(spec, seg) });
}

/** 把 TaskSpec 渲染成执行视图中的 user 消息（02 §3.2，模板见 prompts/spec-to-user-msg.md） */
export function renderSpecForSidekick(spec: TaskSpec, seg: number): string {
  const lines: string[] = [`[任务规格 #${seg}] kind=${spec.kind}`, `目标：${spec.goal}`];
  if (spec.context) lines.push(`背景与决定：${spec.context}`);
  if (spec.files_hint?.length) lines.push(`相关文件：${spec.files_hint.join(", ")}`);
  if (spec.constraints?.length) lines.push(`约束：${spec.constraints.join("；")}`);
  lines.push(`验收标准：${spec.acceptance.join("；")}`);
  if (spec.return !== "diff_summary") lines.push(`汇报形式：${spec.return}`);
  return lines.join("\n");
}

/** 把 Report 渲染成主视图中 fusion__delegate 的工具结果（02 §3.1） */
export function renderReportForMain(report: Report): string {
  const out: Record<string, unknown> = { status: report.status, summary: report.summary };
  if (report.changed_files?.length) out.changed_files = report.changed_files;
  if (report.snippets?.length) out.snippets = report.snippets;
  if (report.test_result) out.test_result = report.test_result;
  if (report.open_questions?.length) out.open_questions = report.open_questions;
  if (report.evidence?.trim()) out.evidence = report.evidence;
  out.confidence = report.confidence;
  return JSON.stringify(out);
}
