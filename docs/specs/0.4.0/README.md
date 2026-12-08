# QuickFile 0.4.0 规格

适用于 macOS 13+ / Apple Silicon。2026-12-07 同步本机候选版体验反馈。

| 需求 | 交付行为 | 技术设计 | 验收 |
| --- | --- | --- | --- |
| F040-01 | [从 GitHub Release 提示和自动更新](requirements.md#1-应用更新) | [更新通道与安装](architecture.md#1-更新通道与安装) | [检查、安装和失败恢复](acceptance.md#1-应用更新) |
| F040-02 | [在设置中管理文件类型绑定](requirements.md#2-文件类型绑定) | [类型解析与系统回读](architecture.md#2-类型解析与系统回读) | [系统绑定与升级行为](acceptance.md#2-文件类型绑定) |
| F040-03 | [用搜索框查找列表中的文件](requirements.md#3-阅读列表搜索) | [列表投影与 grep 匹配](architecture.md#3-列表投影与-grep-匹配) | [搜索规则、范围和性能](acceptance.md#3-阅读列表搜索) |
| 平台交互 | [窗口、关于与 macOS 渲染](requirements.md#4-窗口关于与-macos-渲染) | [原生窗口、关于面板与渲染宿主](architecture.md#4-原生窗口关于面板与渲染宿主) | [窗口恢复与渲染宿主](acceptance.md#4-窗口关于与-macos-渲染) |
| F040-04 | [打开最近生成的文件](requirements.md#5-打开最近生成的文件) | [目录扫描与文件登记](architecture.md#5-目录扫描与文件登记) | [目录记忆、文件选择与浏览入口](acceptance.md#5-打开最近生成的文件) |

上一版产品和安装基线见 0.3.1 规格。各候选的验证范围与发布状态见集成验收记录。 [0.3.1 规格](../0.3.1/README.md) · [0.4.0 集成验收](../../0.4/implementation/08-integration-evidence.md)

发布脚本使用 [发布说明](release-notes.md) 作为候选清单文案。最终分发信息以实际发布包为准。
