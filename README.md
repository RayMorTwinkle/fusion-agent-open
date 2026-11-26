简体中文 · [English](README_EN.md)

# fusion-agent-open

让规划模型审查，让执行模型操作工具。每个实现类完成声明都可以沿着汇报、补丁和独立判分三步核对。

[交互架构与逐题数据](docs/index.html) · [演示视频](docs/media/promo.mp4) · [评测报告](docs/evals/refactor-1126-report.md)

开源版运行与研究仓库相同的委派与汇报状态转换。默认示例会拒收首次无证据的汇报，让执行模型修改内存中的笔记，再交给规划模型审查。

## 三分钟验证

准备 Node.js 22.19+ 和 Python 3.9+。首次安装依赖需要访问 npm，演示与判分随后可以离线运行。

```sh
npm ci
npm run demo
npm run audit:demo
```

第一条演示打印重试、修改文件与最终报告。第二条冻结实际尝试的实例清单并合并合成判分。启动 HTTP 服务用 `npm start`，运行自动化测试用 `npm test`。两个协议入口、实时 provider 配置和支持范围见 [使用说明](USAGE.md)。

## 一次委派

```mermaid
flowchart LR
    P["Planner"] -->|task specification| E["Executor"]
    E <-->|tools and raw results| W["Workspace"]
    E -->|changed files and evidence| R["Planner review"]
    W -->|submitted patch| G["Independent grader"]
    G -->|instance verdict| A["Cohort audit"]
```

连续模式让执行侧在后续委派中保留前段上下文。严格模式要求实现类 done 汇报提供文件和证据，具体工作仍由补丁与独立测试确认。两种机制可以分别开启。

## 可复核的数字

| 离线回归指标 | 备份 | 重构后 |
|---|---:|---:|
| 符合预期的确定性用例 | 10/15 | 15/15 |
| 冻结预测清单时 Python 跟踪分配峰值，三轮中位数 | 32.20 MiB | 0.42 MiB |

同一脚本、输入与依赖。内存用例含 256 条合成记录，每条带 64 KiB 补丁，仅测 freeze 阶段。逐次字节数见[原始输出](docs/evals/artifacts/refactor-after.json)。

**历史 SWE 对照**采用后续选定的同一组 12 个实例，每配置每题一次。fusion-cont 与 solo-main 各解出 9 题，共同通过 8 题。报告总成本依次为 $0.3218 和 $0.5317（60.5%），平均耗时为 820.7 秒和 314.2 秒。早期 30 次 fusion 运行中的 15 个空补丁另计。本次离线重放只核对保存的判分和名义金额。[逐题数据](docs/evals/artifacts/history-after.json)

## 后续评测

固定任务、模型版本与价格，预先登记独立留出集，对每个实例重复运行。同时记录实际等待时间、失败成本与评分产物缺失，检验连续上下文的成本取舍能否复现。

## 许可

开源发行代码与示例使用 [MIT License](LICENSE)。
