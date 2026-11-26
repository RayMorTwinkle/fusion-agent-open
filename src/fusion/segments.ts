import type { ToolCall } from "../model/messages.ts";
import {
  inheritSideView,
  needsImplementationEvidence,
  parseDelegateArgs,
  parseReportArgs,
  type Report,
  renderReportForMain,
  renderSpecForSidekick,
} from "./itools.ts";
import type { FusionState } from "./state.ts";

export type SegmentOptions = {
  /** 执行模型上下文模式：segmented=新段清空执行视图；continuous=跨段连续（忽略 spec.fresh）；
   * inherit=每段以委派时刻的主视图快照为起点（用户原话/计划/往段汇报直达，规格零转述丢失） */
  sidekickContext?: "segmented" | "continuous" | "inherit" | undefined;
  /** 汇报契约：strict 时实现类任务 status=done 必须附 changed_files+evidence，否则拒收 */
  reportContract?: "loose" | "strict" | undefined;
  /** 变体：spec.difficulty=trivial 且汇报 done+有证据时跳过 REVIEW，主模型直接收尾（省审查跳） */
  skipReviewTrivial?: boolean | undefined;
};

type SegmentEvent = { type: "annotate"; text: string } | { type: "finish"; reason: "stop" };

export function annotateLine(text: string): string {
  return `\n\n> [Fusion] ${text}\n\n`;
}

/** 处理一条内部工具调用，返回需要透出的 annotate 事件（或 undefined） */
export function handleInternalCall(
  s: FusionState,
  t: ToolCall,
  a: SegmentOptions,
  role: "main" | "sidekick",
): SegmentEvent | undefined {
  if (t.name === "fusion__delegate") {
    if (role !== "main") {
      // 执行模型误调委派工具：回填错误到执行视图，不触碰主视图/段状态
      s.sideView.push({
        role: "assistant",
        tool_calls: [{ id: t.id, type: "function", function: { name: t.name, arguments: t.argsJson } }],
      });
      s.sideView.push({
        role: "tool",
        tool_call_id: t.id,
        content: "fusion__delegate 仅主模型可用；请继续执行或调用 fusion__report 汇报。",
      });
      return undefined;
    }
    const parsed = parseDelegateArgs(t.argsJson);
    if (!parsed.ok) {
      s.delegateRetries++;
      s.repairCount++;
      s.mainView.push({
        role: "assistant",
        tool_calls: [{ id: t.id, type: "function", function: { name: t.name, arguments: t.argsJson } }],
      });
      s.mainView.push({
        role: "tool",
        tool_call_id: t.id,
        content: `fusion__delegate 参数不合法：${parsed.error}。请修正后重试。`,
      });
      if (s.delegateRetries >= 2) {
        s.delegateRetries = 0;
        s.mainView.push({ role: "assistant", content: "（委派参数两次不合法，改为直接答复）" });
        return { type: "finish", reason: "stop" };
      }
      return undefined;
    }
    s.delegateRetries = 0;
    const spec = parsed.spec;
    s.seg += 1;
    s.reportRejects = 0;
    s.reportRetries = 0;
    s.specs[s.seg] = spec;
    s.activeSpec = spec;
    s.segSteps = 0;
    s.sideStalls = 0;
    s.reviewCalls = 0;
    // M4：新段重置段级信号/预算/接管；新段是合法切换点
    s.segCostUsd = 0;
    s.repairCount = 0;
    s.segUpgrades = 0;
    s.takeover = false;
    s.switchPoint = true;
    // 主视图：delegate 调用 + 占位（汇报到了再补 tool 结果 → 见 closeSegment）
    s.mainView.push({
      role: "assistant",
      tool_calls: [{ id: t.id, type: "function", function: { name: t.name, arguments: t.argsJson } }],
    });
    // 执行视图：fresh 则清空重来，否则只追加（02 §3.2）
    // continuous 模式：同一执行模型跨段连续工作，永远不清空（02' §1 变体）
    // inherit 模式：整段换成委派时刻主视图快照（见 itools.inheritSideView）
    if (a.sidekickContext === "inherit") inheritSideView(s, t.id, spec, s.seg);
    else {
      if (spec.fresh && a.sidekickContext !== "continuous") s.sideView = [];
      s.sideView.push({ role: "user", content: renderSpecForSidekick(spec, s.seg) });
    }
    s.phase = "execute";
    s.reports[s.seg] = null;
    // 记录 delegate 调用 id → closeSegment 用它挂汇报
    s.delegateCallIds[String(s.seg)] = t.id;
    s.activeSpec = spec;
    const diffTag = spec.difficulty ? ` difficulty=${spec.difficulty}` : "";
    return {
      type: "annotate",
      text: annotateLine(`交给执行模型（段#${s.seg}）：${spec.goal.slice(0, 80)}${diffTag}`),
    };
  }
  if (t.name === "fusion__report") {
    if (role !== "sidekick" || s.phase !== "execute" || Boolean(s.reports[s.seg])) {
      // 汇报工具被非执行方/非执行段调用（如主模型审查期误调），或该段已收段后的
      // 迟到汇报：只给调用方回执，绝不再次 closeSegment——否则会产生重复的
      // delegate 工具结果悬挂在普通 assistant 文本之后，上游按协议拒 400。
      const view = role === "sidekick" ? s.sideView : s.mainView;
      view.push({
        role: "assistant",
        tool_calls: [{ id: t.id, type: "function", function: { name: t.name, arguments: t.argsJson } }],
      });
      view.push({
        role: "tool",
        tool_call_id: t.id,
        content: "fusion__report 仅执行模型在委派执行段内可用，且每段仅一次；当前调用不被接受。",
      });
      return undefined;
    }
    const parsed = parseReportArgs(t.argsJson);
    if (
      parsed.ok &&
      a.reportContract === "strict" &&
      needsImplementationEvidence(s.activeSpec?.kind, parsed.report)
    ) {
      s.reportRejects++;
      if (s.reportRejects >= 3) {
        closeSegment(
          s,
          {
            status: "partial",
            summary: "done 汇报三次缺实现证据，按 partial 处理",
            confidence: 0.3,
          },
          t.id,
          "证据不足，按 partial 转交审查",
        );
        return {
          type: "annotate",
          text: annotateLine(`执行段 #${s.seg} 汇报缺证据，转主模型审查`),
        };
      }
      s.sideView.push({
        role: "assistant",
        tool_calls: [{ id: t.id, type: "function", function: { name: t.name, arguments: t.argsJson } }],
      });
      s.sideView.push({
        role: "tool",
        tool_call_id: t.id,
        content:
          "汇报被拒收：实现类任务 status=done 必须同时附 changed_files 与 evidence" +
          "（把 `git status`/`git diff --stat` 的输出贴进 evidence）。工作区还没有可核对的改动证据" +
          "——如果尚未修改文件，请先完成实现并自行核对 diff，再重新调用 fusion__report。",
      });
      return undefined;
    }
    const trivialSkip =
      parsed.ok &&
      a.skipReviewTrivial &&
      s.activeSpec?.difficulty === "trivial" &&
      parsed.report.status === "done" &&
      Boolean(parsed.report.evidence?.trim());
    if (!parsed.ok) {
      s.reportRetries++;
      s.repairCount++;
      s.sideView.push({
        role: "assistant",
        tool_calls: [{ id: t.id, type: "function", function: { name: t.name, arguments: t.argsJson } }],
      });
      s.sideView.push({
        role: "tool",
        tool_call_id: t.id,
        content: `fusion__report 参数不合法：${parsed.error}。请修正后重试。`,
      });
      if (s.reportRetries >= 2) {
        synthesizeReport(s, "partial", "汇报参数两次不合法，按 partial 处理");
        return { type: "annotate", text: annotateLine(`执行段 #${s.seg} 汇报异常，转主模型审查`) };
      }
      return undefined;
    }
    closeSegment(s, parsed.report, t.id);
    if (trivialSkip) {
      // trivial 免审：汇报 done + evidence 齐全 → 跳过 REVIEW，主视图提示直接收尾
      s.phase = "discuss";
      s.mainView.push({
        role: "user",
        content:
          `[Fusion] 段 #${s.seg}（自评 trivial）已完成且证据齐全，已跳过审查。` +
          `直接向用户简要汇报执行结果并收尾；若你判断结果不可信，仍可自行调用工具核对。`,
      });
      return {
        type: "annotate",
        text: annotateLine(`执行段 #${s.seg} trivial 免审直收`),
      };
    }
    return {
      type: "annotate",
      text: annotateLine(`执行段 #${s.seg} 汇报（${parsed.report.status}），转主模型审查`),
    };
  }
  // 未知 fusion__ 工具：回填错误让模型重试（按调用方视图，而非按相态）
  const view = role === "sidekick" ? s.sideView : s.mainView;
  view.push({
    role: "assistant",
    tool_calls: [{ id: t.id, type: "function", function: { name: t.name, arguments: t.argsJson } }],
  });
  view.push({
    role: "tool",
    tool_call_id: t.id,
    content: `未知内部工具 "${t.name}"`,
  });
  return undefined;
}

function closeSegment(s: FusionState, report: Report, reportCallId: string, receipt = "已提交"): void {
  s.reportRetries = 0;
  // 执行视图：汇报调用 + 结果"已提交"
  s.sideView.push({
    role: "assistant",
    tool_calls: [
      {
        id: reportCallId,
        type: "function",
        function: { name: "fusion__report", arguments: "{}" },
      },
    ],
  });
  s.sideView.push({ role: "tool", tool_call_id: reportCallId, content: receipt });
  // 主视图：delegate 的工具结果 = 汇报正文（02 §3.1）
  const delegateId = s.delegateCallIds[String(s.seg)] ?? `call_delegate_${s.seg}`;
  s.mainView.push({ role: "tool", tool_call_id: delegateId, content: renderReportForMain(report) });
  if (s.soloSeg === s.seg && s.soloSeg > 0) {
    // 整包直派段：该段未经 DISCUSS 规划，提前提示审查要先核对证据（硬拦截见主循环第 5 步）
    s.mainView.push({
      role: "user",
      content:
        "[Fusion] 提示：此段为整包直派，你此前未参与规划。审查时请先用工具核对 evidence 再决定接受或返工。",
    });
  }
  s.reports[s.seg] = report;
  s.activeSpec = null;
  s.phase = "review";
}

export function synthesizeReport(s: FusionState, status: Report["status"], summary: string): void {
  const report: Report = { status, summary, confidence: 0.3 };
  closeSegment(s, report, `call_synth_${s.seg}`);
}
