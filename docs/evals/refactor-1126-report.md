# 一次 done 汇报能证明什么

2026-11-26 · 两个固定提交的离线回归与历史 SWE 记录复核

旧版允许执行模型用全是空白的文件名结束一个实现任务，旧判分器也能把其他运行目录里的成功记录记到当前任务。本次分别修复了汇报状态转换和判分记录的归属检查。对相同输入，15 项确定性检查从 10 项满足预期增至 15 项。这套针对已识别风险编写的回归集包含正常对照。样本选择有意覆盖边界，不能换算成模型解题率。

## 实际比较了哪些版本

| 项目 | Before | After |
|---|---|---|
| 私有研究仓库的提交 | `e65de7e5b53943ad43c0d0499bc041cdcf0c0316` · backup1126 | `ffcabb26b888d17486b648fe41e1144446e992be` · refactor/1126 的实现提交 |
| 实际执行的段状态断言 | 7/10 | 10/10 |
| 实际执行的判分归属与对照断言 | 3/5 | 5/5 |
| freeze 阶段 Python 跟踪分配峰值，中位数 | 33,765,994 B（32.20 MiB） | 440,894 B（0.42 MiB） |
| 冻结清单的规范化 JSON SHA-256 | `95ed3e51e8fd04b220ddd4864fb8ab84c9dfccb719ec62a680de2b1c2f1c5547` | 相同 |

脚本按提交读取 Git 对象，在临时目录载入该版本的真实函数。两次共享同一份依赖、驱动脚本和输入，在 arm64 macOS、Node v24.15.0、Python 3.9.6 下运行，Python 哈希种子固定为零。内存用例的 JSONL 为 16,790,784 字节，含 256 条记录，每条补丁 65,536 字节。每版各测三次，在 freeze 函数执行前启用 tracemalloc 并在返回后读取峰值。一份预测清单的输入摘要与输出清单摘要在两次实验间分别一致。数据不含文件系统缓存、进程 RSS、模型推理耗时或账单。[基线原始输出](artifacts/refactor-before.json) · [重构原始输出](artifacts/refactor-after.json)

## 从坏例追到可观察行为

| 可复现输入 | 旧行为与根因 | 修改后实际观察 |
|---|---|---|
| 实现类 done，文件数组为 `["", "  "]`，证据字段有文本 | 判断数组长度，接受为 done | 去除空白后找不到有效文件名，得到 retry |
| 上一段两次驳回后补齐证据，下一段首次漏证据 | 重试计数跨段累积，新段直接 partial | 段内计数重新开始，首个不完整汇报得到 retry |
| 同一段连续三次缺证据 | 能降级为 partial，执行历史中仍有一个未应答的调用 | 保留第三次原调用 ID 并应答，仍为 partial，未配对调用从 1 到 0 |
| 合法成功 JSON 位于另一 run 或另一 instance 的目录 | 文件正文中的实例名能匹配便记作 resolved | 冻结 run ID、实例 ID 与归档路径须一致，两种错放均被拒收 |
| 大补丁集合只用于冻结是否有补丁 | 读入完整文件、拆行、保留每条补丁正文 | 逐行解析并计算同一批字节的 SHA-256，仅保留 ID 和补丁存在性 |

正对照同样重要。合法实现汇报、只读探索、显式 blocked、宽松契约下的 done 与及时补证均保留原语义。合法通过、合法未解和无判分产物继续分别落到 resolved、unresolved、missing。每个正常判分用例的分母都是两个实际尝试。[状态机驱动](artifacts/segment-cases.mjs) · [判分与内存驱动](artifacts/measure-refactor.py)

## 历史样本与本次回归的关系

**早期 30 例**。用首轮报告的任务清单与同轮预测逐一核对，30 个 ID 中有 15 份补丁去掉空白后为空。阶段报告将假完成列为故障类型。仅从空补丁本身无法推断每次运行都说过 done，单次失败的提示词与工具历史也不能用后续数据补写。[早期补丁存在性与输入摘要](artifacts/history-before.json)

**后续选定的 12 例**。固定 fusion-cont 的实际任务 ID，将各自保存的官方布尔判分与同一 ID 的 rep 0 成本、耗时相连。两组每题均只有一次运行。运行报告中的 pass 占位列未用于判定成功。

| 配置 | 已解 / 实际尝试 | 全部运行的报告总成本 | 同组平均耗时 |
|---|---:|---:|---:|
| fusion-cont | 9/12 | $0.3218 | 820.7 秒 |
| solo-main | 9/12 | $0.5317 | 314.2 秒 |

两组共同解出八题。django__django-16877 仅 fusion-cont 通过，sphinx-doc__sphinx-8273 仅 solo-main 通过，另外两题共同未解。$0.3218 ÷ $0.5317 = 60.5229%，分子和分母都含失败运行，输入是四位小数名义金额。开销属于 continuous 实验臂；strict 与 full 是另外的配置。原始实验在不同日期运行，模型与供应商状态可能变化。本次对两个提交分别重放了已保存记录，未重新运行模型或官方判分器。[备份记录](artifacts/history-before.json) · [重构记录与逐题明细](artifacts/history-after.json)

## For Product Managers · 用户究竟能信任什么

用户付出的代价包含等候、模型费用和接手后才发现工作没有落地的返工。实现类汇报缺少可检查的文件时，界面应让任务留在执行段。当执行者已经补救过数次，partial 为主模型和用户保留接手入口。新段继承上下文仍需拥有自己的纠错机会。这些行为可以用确定性断言验收，本次消除了空白文件名误收和新段第一次错误即提前终止两种具体体验。生产用户的返工率与等待时间改善尚无测量。历史 12 题也说明选择连续上下文时要同时展示总成本和耗时。

## For AI / Agent Developers · 如何拆分状态与传输

段转换原先位于同时负责流式传输、预算、路由和上下文构造的编排器。现在主服务与开源适配器调用同一个 `handleInternalCall`，它根据角色、活动规格与汇报决定如何更新两份消息历史、是否重试或进入审查。原编排模块保留导出入口。工具调用 ID 属于协议状态，任何提前返回都必须让历史保有对应回执。严格契约验证文件名和证据文本的存在；一个编造但格式正确的陈述仍需检查工作区。公开的 mock 真实编辑请求内的笔记，可检查实际改动。服务方的流式协议、任务持久化和完整执行工具继续留在研究仓库。[公开架构图](../media/dual-view.svg)

## For Post-Training / Evaluation Engineers · 哪些记录能进分母

将失败归入不同阶段，才能决定下一轮该改哪里。无补丁发生在执行产出阶段，有补丁未解决由独立判分观察，缺判分和基础设施错误发生在计量环节。判分器用显式的实际尝试清单作分母。缺产物保留 missing，互相矛盾的归属直接报错，修复输入后可以重新收集。预测文件的非空行数和模型自报不能替代分母。

私有阶段报告另记录过执行者能看到参考解或隐藏测试的评测污染。此类试验必须隔离，受污染的得分不能用于比较模型。公开包只发布合成夹具和允许公开的审计工具，工作负载与判分入口分开。此次回归覆盖汇报和证据归属，未重新证明历史隔离环境，也未执行污染复现。连续上下文对成本的影响需要独立留出集、固定配置和重复运行才能归因。

## 复现

从仓库根执行。前两条在安装依赖后对当前实现运行，第三条仅需要 Python。公开仓库的 Git 历史从零开始，包含两次私有测量的原始输出和历史记录的逐题摘录。

```sh
npm ci
python3 -B docs/evals/artifacts/measure-refactor.py --ref HEAD
python3 -B docs/evals/artifacts/verify-pairs.py
```

在具有两个历史引用和原始预测文件的研究仓库可重做整个对照。

```sh
python3 -B docs/evals/artifacts/measure-refactor.py --ref backup1126
python3 -B docs/evals/artifacts/measure-refactor.py --ref refactor/1126
python3 -B docs/evals/artifacts/replay-history.py backup1126
python3 -B docs/evals/artifacts/replay-history.py refactor/1126
```

## 自动化验收与环境边界

| 检查 | 备份 | 最终本地验收 |
|---|---|---|
| 研究仓库默认 Vitest，Linux | 553 通过，1 失败 | 557/557 通过 |
| SWE-bench 目录的 Python unittest 全量发现，Linux | 101/101 通过 | 102/102 通过 |
| 开源发行包两种 HTTP 入口、编排与评测测试 | 独立发行包当时尚不存在 | 11 个 Node 测试和 23 个 Python 测试通过 |

备份与核心实现提交在 Linux 上均留下同一个旧断言失败。一个只使用内存假模型与假写入工具的检查点测试在关闭窗口没有收到报告时期待 `max_steps`。运行时代码和独立的有效/缺失报告对照规定此处返回 `error`。测试修正提交 `7e517e1` 检查错误原因与缺失报告的回执文本，保留禁止写入和恢复检查。生产适配器未修改。Linux 默认套件最终全绿。原生 macOS 执行完整私有套件仍有失败，包括临时目录祖先符号链接和 Linux 进程文件系统假设；跨平台结论仅限已经通过的离线评测和开源包。 [基线测试](artifacts/unit-linux-before.txt) · [核心提交测试](artifacts/unit-linux-after.txt) · [最终测试](artifacts/unit-linux-final.txt) · [重跑命令](artifacts/run-unit-linux.sh)

Python 使用 Linux、Python 3.11、锁定的 SWE-bench 代码和 PyArrow 运行离线夹具。该环境覆盖完整 unittest 发现，不等于原生产 Python 3.12 环境的正式判分。开源版的双协议联调只访问回环地址。真实上游、付费运行、独立的容器隔离集成套件与线上部署本次未验收。[Python 基线](artifacts/python-linux-before.txt) · [Python 重构后](artifacts/python-linux-final.txt) · [开源测试输出](artifacts/unit-open.txt)

## SKIPPED_BLACKBOX

研究仓库中以下集成按原样保留，公开版使用独立配置与独立的协议适配器。原有 API、环境变量和容器路径没有迁移。下列为路径组，私有配置和运行参数不在公开包中重现。

| 组件 | 保留的路径及相关调用方 |
|---|---|
| 代理、请求诊断、认证和提供商接入 | `src/harness/http-proxy-fetch.ts`、`src/harness/*provider*.ts`、`src/harness/transport-diagnostic.ts`、`src/llm/`、`src/probe/`、`src/api/`、`src/config/`、`config/` 及相应测试 |
| 客户端/平台驱动与校准 | `src/agent/`、`src/pi/`、`src/eval/`、`src/harness/` 原适配器、`eval/models.json`、`docs/clients/`、`eval/swebench/` 中的外部运行与校准脚本 |
| 容器、隔离、官方评分环境和远端工作流 | `test-docker/`、`eval/swebench/` 内的镜像/容器控制与官方判分适配器、`.github/workflows/` |
| 原始私有运行材料与隐藏夹具 | `swebench-input/`、`swebench-results/`、`eval/tasks*/`、逐次私有报告与配置；只输出必要的任务 ID、判分、金额、耗时及哈希 |

允许公开的离线聚合器、历史审计器和合成输入另行选入发行包。原始预测补丁、参考解、隐藏测试和运行会话均不随包分发。
