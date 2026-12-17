# QuickFile 0.5.0 规格草案

[0.4.1](../0.4.1/README.md) 引入默认关闭的 Share with（Beta）。
[0.4.2](../0.4.2/README.md) 增加 PDF 历史和 macOS 微信、飞书、Teams 文件交接。
本草案还包含尚待验收的工作，进度见 [#77](https://github.com/DavidLiRocks/quickfile/issues/77)。

用户可从当前文件或正文选区发起 **Share with**。Agent 对交接的文件副本生成结果，同一源文件的任务依次执行。QuickFile 保存结果和手动编辑时记录文件历史。

| 需求 | 行为要求 | 验收 |
| --- | --- | --- |
| F050-01 | [顶栏与正文选区入口](requirements.md#1-入口与选区) | [两个入口](acceptance.md#1-入口与上下文) |
| F050-02 | [目标分组与安装检查](requirements.md#2-目标分组与安装检查) | [安装状态与目标能力](acceptance.md#2-目标发现) |
| F050-03 | [通过消息应用发送](requirements.md#3-message) | [消息撰写与发送](acceptance.md#3-message) |
| F050-04 | [Agent 文件、队列和结果应用](requirements.md#4-agents) | [设置、对话交接与后台派发](acceptance.md#4-agents) |
| F050-05 | [保存历史与恢复](requirements.md#5-文件版本历史) | [版本历史](acceptance.md#5-文件版本历史) |

正文选区在本版中按可复制的文本定义。各目标在 macOS 和 Windows 上的可交付能力，需要按系统、客户端版本和操作逐项验证。 [客户端验证清单](acceptance.md#7-客户端验证清单)
