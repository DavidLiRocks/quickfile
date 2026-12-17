# QuickFile 0.5.0 Share with 实施设计

[0.4.1](../../specs/0.4.1/README.md) 增加了默认关闭的 Share with Beta 总开关。
[0.4.2](../../specs/0.4.2/README.md) 已交付 PDF 历史和 macOS 微信、飞书、Teams 文件交接。
下面的「立即执行」只在开启分享后可用。

本目录将 F050-01 至 F050-05 拆解为组件、接口、平台适配和交付工作。产品基线是 0.5.0 草案，包含默认勾选的「设置 → Share with → 立即执行」。Agent 文件流程修订以实施分支 `9a022c5` 为基线。 [产品规格](../../specs/0.5.0/README.md)

| 文档 | 设计与交付内容 |
| --- | --- |
| [01 总体架构](01-system-architecture.md) | 进程边界、状态归属、代码接入与生命周期 |
| [02 交互与设置](02-ui-and-settings.md) | 顶栏、选区、发送框、设置布局与行为 |
| [03 IPC 与分享事务](03-contracts-and-handoff.md) | 目标发现、文件授权、预检、单次派发、回执与恢复 |
| [04 平台与目标适配](04-platform-adapters.md) | macOS / Windows 发现策略、九个目标的能力矩阵与探针 |
| [05 实施计划](05-delivery-plan.md) | 工作项、依赖关系、阶段退出条件与交付顺序 |
| [06 验收与发布](06-validation-and-release.md) | 测试分层、真机验证及候选发布依据 |
| [07 Agent 文件与历史](07-agent-results-and-history.md) | 私有工作目录、同路径队列、结果应用及历史恢复 |
| [T050-01 基线探针](render-and-watch-probe.md) | 正文选区、登记所有权、旧版原路径写回及现有自动刷新的探针记录 |
| [图示索引](diagrams/README.md) | 架构图、交互草图、时序图、状态图与实施依赖图 |

| 需求 | 主要设计 | 交付任务 | 验证 |
| --- | --- | --- | --- |
| F050-01 顶栏与选区 | [交互与选区采集](02-ui-and-settings.md#2-选区采集) | T050-04、T050-05 | [入口与选区](06-validation-and-release.md#2-需求与用例覆盖) |
| F050-02 安装检查 | [平台发现](04-platform-adapters.md#1-平台发现与执行模型) | T050-02、T050-03、T050-06 | [发现与能力](06-validation-and-release.md#2-需求与用例覆盖) |
| F050-03 消息应用 | [Message 适配](04-platform-adapters.md#2-message-适配) | T050-07 | [消息交接](06-validation-and-release.md#2-需求与用例覆盖) |
| F050-04 Agent 对话与后台执行 | [设置与确认](02-ui-and-settings.md#4-设置与生效顺序)、[Agents 适配](04-platform-adapters.md#3-agents-适配) | T050-05、#137、#138 | [偏好与执行](06-validation-and-release.md#2-需求与用例覆盖) |
| F050-05 文件版本历史 | [保存及历史菜单](07-agent-results-and-history.md#3-历史存储和保存时序) | #135、#136 | AC050-10、AC050-11 |

macOS Apple Silicon 和 Windows 11 x64 分别记录客户端版本与能力。能识别安装、能交接草稿、能后台接收任务是独立的验证结果。九个目标均进入探针清单，实际交付范围由各平台的安装候选实测确定。 [平台矩阵](04-platform-adapters.md#4-探针证据与适配判定)
