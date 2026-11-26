import type { WireMessage } from "../llm/types.ts";
import type { ToolCall } from "../model/messages.ts";
import type { Report, TaskSpec } from "./itools.ts";

// 02 §2：会话状态。持久化在 sessions.state_json，服务重启可恢复。

export type Phase = "discuss" | "execute" | "review";

/** 客户端历史中每条已处理消息的所有者 + 指纹（用于 04 §5 对齐） */
export type MsgStamp = { hash: string; owner: "m" | "s" };

export type PendingInternal = {
  /** 暂存的内部调用（与客户端工具混在一条回复时先存后处理，02 §4.4） */
  call: ToolCall;
  retried: number;
  /** 调用方角色：内部工具的处理视图按角色路由（main→mainView / sidekick→sideView） */
  role: "main" | "sidekick";
};

export type FusionState = {
  phase: Phase;
  /** 已开启的执行段编号（每次成功 delegate +1；0 = 尚未委派） */
  seg: number;
  /** 本 HTTP 回合内已完成的内部 hop 数 */
  hops: number;
  /** 已 ingest 的客户端历史条数（客户端消息序列长度） */
  processed: number;
  /** 与客户端历史平行的戳 */
  stamps: MsgStamp[];
  /** 主视图消息（不含 system；客户端 system 在调用时前置） */
  mainView: WireMessage[];
  /** 当前执行视图消息（不含 system；跨段复用只追加） */
  sideView: WireMessage[];
  /** 当前活跃段的 spec（mainView 里 delegate 调用的回执 = 下一份 Report） */
  activeSpec: TaskSpec | null;
  /** 各段的 spec（重建视图/调试用） */
  specs: TaskSpec[];
  /** 段号 → 该段 delegate 调用的 tool_call_id（汇报挂回主视图用；持久化以支持无状态恢复） */
  delegateCallIds: Record<string, string>;
  /** 各段的汇报 */
  reports: (Report | null)[];
  /** 活跃执行段已发出的客户端工具调用数（对照 max_steps） */
  segSteps: number;
  /** 本段 delegate 解析失败重试次数 */
  delegateRetries: number;
  /** 本段 report 解析失败重试次数 */
  reportRetries: number;
  /** 本段 report 被 strict 契约拒收次数（done 缺证据；超限转 partial） */
  reportRejects: number;
  /** solo_first 变体：首个任务是否已整包投给执行模型（只投一次） */
  soloFirstUsed: boolean;
  /** solo_first 整包直派段的段号（0=未发生）；该段的审查要求先核对证据 */
  soloSeg: number;
  /** solo_first 段审查已提醒核对过一次（防拦截死循环） */
  soloVerifyNudged: boolean;
  /** solo_first=auto：已注入路由判断提示、等待主模型 ROUTE=DIRECT/PLAN 答复 */
  routeTriagePending: boolean;
  /** sidekick 连续空转（文本但无工具调用）次数 */
  sideStalls: number;
  /** REVIEW 阶段主模型直接调用客户端工具的计数（02 §6） */
  reviewCalls: number;
  /** 暂存的内部调用（等客户端工具结果回来后再处理） */
  pendingInternal: PendingInternal[];
  /** 提示词版本 */
  promptVersion: string;

  // ---- M4：路由/预算/压缩状态（03 §3、§5、§8） ----
  /** 本段工具参数校验/内部工具解析修复次数 */
  repairCount: number;
  /** 本段累计成本（USD，由编排器按 usage 回填） */
  segCostUsd: number;
  /** 会话累计成本（USD） */
  sessionCostUsd: number;
  /** 当前处于合法切换点（03 §5）：新建段/重建/压缩/用户插话后置真，消费一次后清 */
  switchPoint: boolean;
  /** 本段已升级执行模型次数 */
  segUpgrades: number;
  /** 本会话已升级执行模型次数 */
  sessionUpgrades: number;
  /** 执行模型已升级到 sideUpgradeModel */
  sideUpgraded: boolean;
  /** 主模型接管剩余工作（MAIN_TAKEOVER） */
  takeover: boolean;
  /** 视图压缩次数 */
  compactCount: number;
  /** 各规则 key 连续命中次数（UPGRADE_SIDEKICK 滞后用） */
  ruleHits: Record<string, number>;
  /** 本回合 ingest 触发的用户插话（供信号/策略读取，一回合内有效） */
  turnInterrupted: boolean;
  /** FORCE_REPORT 已执行的段号（每段最多强制汇报一次，防止评估循环） */
  forcedSeg: number;
  /** ASK_USER 已记录的段号（每段最多一次） */
  askedSeg: number;
};

export function initialState(promptVersion: string): FusionState {
  return {
    phase: "discuss",
    seg: 0,
    hops: 0,
    processed: 0,
    stamps: [],
    mainView: [],
    sideView: [],
    activeSpec: null,
    specs: [],
    delegateCallIds: {},
    reports: [],
    segSteps: 0,
    delegateRetries: 0,
    reportRetries: 0,
    reportRejects: 0,
    soloFirstUsed: false,
    soloSeg: 0,
    soloVerifyNudged: false,
    routeTriagePending: false,
    sideStalls: 0,
    reviewCalls: 0,
    pendingInternal: [],
    promptVersion,
    repairCount: 0,
    segCostUsd: 0,
    sessionCostUsd: 0,
    switchPoint: false,
    segUpgrades: 0,
    sessionUpgrades: 0,
    sideUpgraded: false,
    takeover: false,
    compactCount: 0,
    ruleHits: {},
    turnInterrupted: false,
    forcedSeg: -1,
    askedSeg: -1,
  };
}

export function loadState(json: string | undefined, promptVersion: string): FusionState {
  if (!json || json === "{}") return initialState(promptVersion);
  try {
    const raw = JSON.parse(json) as FusionState;
    if (!raw || typeof raw !== "object" || !Array.isArray(raw.mainView)) {
      return initialState(promptVersion);
    }
    // 版本差异容忍：以 initialState 为基底浅合并
    return { ...initialState(promptVersion), ...raw, promptVersion };
  } catch {
    return initialState(promptVersion);
  }
}
