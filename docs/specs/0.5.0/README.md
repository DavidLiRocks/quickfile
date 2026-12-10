# QuickFile 0.5.0 规格草案

本版首项规格是 **Share with**。用户可从当前文件或正文选区发起分享，把文件和补充消息交给本机消息应用或 Agent。

| 需求 | 行为要求 | 验收 |
| --- | --- | --- |
| F050-01 | [顶栏与正文选区入口](requirements.md#1-入口与选区) | [两个入口](acceptance.md#1-入口与上下文) |
| F050-02 | [目标分组与安装检查](requirements.md#2-目标分组与安装检查) | [安装状态与目标能力](acceptance.md#2-目标发现) |
| F050-03 | [通过消息应用发送](requirements.md#3-message) | [消息撰写与发送](acceptance.md#3-message) |
| F050-04 | [在设置中控制 Agent 默认立即执行](requirements.md#4-agents) | [设置、对话交接与后台派发](acceptance.md#4-agents) |

正文选区在首稿中按可复制的文本定义。各目标在 macOS 和 Windows 上的可交付能力，需要按系统、客户端版本和操作逐项验证。 [客户端验证清单](acceptance.md#6-客户端验证清单)
