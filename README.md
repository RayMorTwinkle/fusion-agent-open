<div align="center">

# 🔮 fusion-agent-open

### 让 AI 分工，也让每一句「完成了」有迹可循。

当 AI 自信地说「搞定了」，你却找不到改动——是不是也想让它先拿出点证据？

[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A5%2022.19-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Python](https://img.shields.io/badge/Python-%E2%89%A5%203.9-3776AB?style=for-the-badge&logo=python&logoColor=white)](https://www.python.org/)
[![License](https://img.shields.io/badge/License-MIT-8A63D2?style=for-the-badge)](LICENSE)
[![在线体验](https://img.shields.io/badge/GitHub%20Pages-%E5%9C%A8%E7%BA%BF%E4%BD%93%E9%AA%8C-00A896?style=for-the-badge&logo=github)](https://raymortwinkle.github.io/fusion-agent-open/)
[![中文宣传片](https://img.shields.io/badge/%E4%B8%AD%E6%96%87-%E5%AE%A3%E4%BC%A0%E7%89%87-EC6A72?style=for-the-badge&logo=youtube&logoColor=white)](https://raymortwinkle.github.io/fusion-agent-open/media/promo.mp4)
[![Star](https://img.shields.io/badge/GitHub-%E7%82%B9%E4%B8%AA%20Star-F5B942?style=for-the-badge&logo=github&logoColor=white)](https://github.com/raymortwinkle/fusion-agent-open)

[✨ 在线交互体验站](https://raymortwinkle.github.io/fusion-agent-open/) · [🎬 观看中文宣传片](https://raymortwinkle.github.io/fusion-agent-open/media/promo.mp4) · [🚀 3 分钟上手](#quick-start) · [📊 实测对比](#results) · [🏗️ 核心架构](#architecture)

[English](README_EN.md) · 简体中文

</div>

<div align="center">

<a href="https://raymortwinkle.github.io/fusion-agent-open/media/promo.mp4"><img src="docs/media/showcase-1.png" alt="fusion-agent-open 中文宣传片封面：早期运行记录" width="100%"></a>

**▶ 点击封面观看中文宣传片** · [打开在线交互展示站 ↗](https://raymortwinkle.github.io/fusion-agent-open/)

<video src="https://raymortwinkle.github.io/fusion-agent-open/media/promo.mp4" controls poster="docs/media/showcase-1.png" width="100%"></video>

GitHub 页面可能不支持内嵌播放；请使用上方封面或[视频直链](https://raymortwinkle.github.io/fusion-agent-open/media/promo.mp4)。

</div>

<table>
<tr>
<td width="50%" align="center"><img src="docs/media/showcase-2.png" alt="离线契约回归结果画面"><br><b>🔍 离线回归：让边界问题浮出水面</b></td>
<td width="50%" align="center"><img src="docs/media/showcase-3.png" alt="fusion-agent-open 宣传片视觉画面"><br><b>🧭 开源复现：亲手重放评测</b></td>
</tr>
</table>

## 💡 为什么做它？

🧩 让一个模型规划、另一个模型动手，可以把复杂任务拆开；但一句「已完成」并不能证明工作真的落地。

🔎 fusion-agent-open 把委派、执行、汇报和审查串起来：严格模式要求实现类汇报提供文件和证据，再让人沿着工作区与独立判分继续核对。

## ✨ 核心亮点

- **🤝 规划与执行分工**：规划模型给出任务规格，执行模型调用工具、汇报结果，再交回规划模型审查。
- **🧾 有证据的完成声明**：严格模式对缺少有效文件名或证据的实现类汇报发起重试；多次不完整时保留 partial 接手入口。
- **🧠 可选的连续上下文**：执行侧可在同一次请求的后续委派中保留消息；连续上下文和严格汇报契约可分别配置。
- **🧪 从演示走到核验**：离线示例展示一次被拒的汇报、笔记修改和再次汇报；合成审计示例展示如何冻结实际尝试清单并汇总判分。
- **🔌 两种协议入口**：提供 OpenAI Chat Completions 和 Anthropic Messages 格式的非流式文本接口；也可配置真实上游模型，详见[使用说明](USAGE.md)。

> 开源版的内置工具操作的是**每个请求独立的内存文本工作区**。格式合格的证据也可能是编造的，仍需核对实际改动和独立判分。

<a id="architecture"></a>
## 🏗️ 工作原理

```mermaid
flowchart LR
    U["🙋 用户任务"] --> P["🧭 规划模型<br/>拆解与委派"]
    P --> E["🛠️ 执行模型<br/>调用工具"]
    E <--> W["📝 请求内工作区"]
    E --> C["🧾 汇报文件与证据"]
    C -->|"不完整：重试"| E
    C -->|"进入审查"| R["🔍 规划模型审查"]
    W -. "提交的补丁" .-> G["⚖️ 独立判分"]
    G --> A["📊 按实际尝试汇总"]
```

独立判分和汇总用于评测核验，不等同于默认笔记演示自动执行的步骤。

<a id="results"></a>
## 📊 实测改善：Before vs After

以下是针对已识别风险的**离线回归**，比较两次固定提交，在相同脚本、输入与依赖下运行：

| 指标 | 重构前 | 重构后 |
|:--|--:|--:|
| 符合预期的确定性检查 | 10 / 15 | **15 / 15** |
| 冻结预测清单时的 Python 跟踪分配峰值（三轮中位数） | 32.20 MiB | **0.42 MiB** |

<details>
<summary><b>📐 看清数字的测量口径</b></summary>

这 15 项是针对已识别风险设计的确定性回归检查，包含正常对照，**不能换算成模型解题率**。内存用例包含 256 条合成记录，每条带 64 KiB 补丁；数字只覆盖 freeze 阶段的 Python 跟踪分配，不是进程 RSS、模型推理耗时或账单。输入及规范化输出摘要在两次实验间分别一致。详见[评测报告](docs/evals/refactor-1126-report.md)及[原始输出](docs/evals/artifacts/refactor-after.json)。

历史 SWE 对照另选取了相同的 12 个实例，每配置每题运行一次：fusion-cont 和 solo-main 均为 **9 / 12**，其中 8 题共同通过；报告总成本分别为 **$0.3218** 和 **$0.5317**，平均耗时分别为 **820.7 秒**和 **314.2 秒**。这是不同日期的历史记录重放，包含失败运行，并非本次重新运行模型或官方判分器；样本量小，也不能据此断言成本差异由连续上下文造成。[查看逐题记录](docs/evals/artifacts/history-after.json)。

</details>

<a id="quick-start"></a>
## 🚀 3 分钟本地跑起来

准备 **Node.js 22.19+** 和 **Python 3.9+**，在仓库根目录运行：

```sh
npm ci
npm run demo
npm run audit:demo
```

第一条演示会打印重试、内存笔记的实际修改和最终汇报；第二条运行合成审计示例。首次安装依赖需要访问 npm，安装后这两个示例可以离线运行。

想继续探索？运行 `npm test` 执行自动化测试，或用 `npm start` 启动 HTTP 服务。真实模型配置、协议支持范围与完整命令见 [USAGE.md](USAGE.md)。

## 📚 延伸阅读 & 许可

- ✨ [在线交互体验站](https://raymortwinkle.github.io/fusion-agent-open/)：看架构与逐题数据
- 🎬 [中文宣传片](https://raymortwinkle.github.io/fusion-agent-open/media/promo.mp4) · [仓库内视频](docs/media/promo.mp4)
- 📊 [完整评测报告](docs/evals/refactor-1126-report.md) · [使用说明](USAGE.md)
- 👋 [Ray 的个人主页](https://raymor.top)
- 📜 开源发行代码与示例采用 [MIT License](LICENSE)

<div align="center">

如果这个项目帮你更清楚地看见 AI 的工作过程，欢迎点个 ⭐ Star。

</div>
