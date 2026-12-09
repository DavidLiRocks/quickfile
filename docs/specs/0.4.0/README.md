# QuickFile 0.4.0 规格

适用于 macOS 13+ / Apple Silicon。正式版及历次候选的验证记录见 [发布状态](../../release-status.md)。

| 需求 | 交付行为 | 技术设计 | 验收 |
| --- | --- | --- | --- |
| F040-01 | [从 GitHub Release 提示和自动更新](requirements.md#1-应用更新) | [更新通道与安装](architecture.md#1-更新通道与安装) | [检查、安装和失败恢复](acceptance.md#1-应用更新) |
| F040-02 | [在设置中管理文件类型绑定](requirements.md#2-文件类型绑定) | [类型解析与系统回读](architecture.md#2-类型解析与系统回读) | [系统绑定与升级行为](acceptance.md#2-文件类型绑定) |
| 本地 HTML | [按目录管理 HTML 默认应用](requirements.md#2-文件类型绑定) | [逐文件关联与系统回读](architecture.md#2-类型解析与系统回读) | [退出后处理与恢复](acceptance.md#8-html-目录关联) |
| F040-03 | [用搜索框查找列表中的文件](requirements.md#3-阅读列表搜索) | [列表投影与 grep 匹配](architecture.md#3-列表投影与-grep-匹配) | [搜索规则、范围和性能](acceptance.md#3-阅读列表搜索) |
| 平台交互 | [窗口、关于与 macOS 渲染](requirements.md#4-窗口关于与-macos-渲染) | [原生窗口、关于面板与渲染宿主](architecture.md#4-原生窗口关于面板与渲染宿主) | [窗口恢复与渲染宿主](acceptance.md#4-窗口关于与-macos-渲染) |
| F040-04 | [打开最近生成的文件](requirements.md#5-打开最近生成的文件) | [目录扫描与文件登记](architecture.md#5-目录扫描与文件登记) | [监控文件夹、路径打开与浏览入口](acceptance.md#5-打开最近生成的文件) |
| PDF 预览 | [触控板缩放](requirements.md#6-pdf-预览缩放) | [缩放与重绘](architecture.md#6-pdf-缩放与重绘) | [缩放、滚动与恢复](acceptance.md#6-pdf-预览缩放) |
| 缺失文件 | [缺失状态和重新打开](requirements.md#7-缺失文件与重新打开) | [缺失状态与条目替换](architecture.md#7-缺失状态与条目替换) | [缺失、恢复、原位替换](acceptance.md#7-缺失文件与重新打开) |

上一版产品和安装基线见 0.3.1 规格。各候选的验证范围与发布状态见集成验收记录。 [0.3.1 规格](../0.3.1/README.md) · [0.4.0 集成验收](../../0.4/implementation/08-integration-evidence.md)

发布脚本使用 [发布说明](release-notes.md) 作为更新清单文案。正式安装包、校验和与分发说明见 [GitHub Release](https://github.com/DavidLiRocks/quickfile/releases/tag/v0.4.0)。
