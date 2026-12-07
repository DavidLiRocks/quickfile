# QuickFile 0.4.0 实施设计

2026-12-07 设计初稿，目标平台为 macOS 13+ / Apple Silicon。本文档定义代码改造、集成和验证路径，产品行为及验收边界以 0.4.0 规格为准。 [0.4.0 规格](../../specs/0.4.0/README.md)

| 文档 | 实施内容 |
| --- | --- |
| [01 总体架构](01-system-architecture.md) | 进程、权限、数据流、模块改造和启动顺序 |
| [02 状态与接口](02-state-and-contracts.md) | 持久化兼容、IPC、幂等、错误和资源归属 |
| [03 应用更新](03-app-updater.md) | GitHub 稳定通道、校验、退出屏障、安装事务和恢复 |
| [04 文件类型绑定](04-file-associations.md) | 设置交互、UTType 解析、系统授权和回读 |
| [05 阅读列表搜索](05-reading-list-search.md) | 搜索界面、查询调度、Broker、grep、PDF 和性能 |
| [06 实施计划](06-delivery-plan.md) | 任务依赖、改造入口、交付物和退出条件 |
| [07 验证与发布](07-validation-and-release.md) | AC 对照、验证命令、故障注入、发布顺序和证据 |
| [08 集成与发布验收记录](08-integration-evidence.md) | 独立复审、已安装验证、性能来源与发布状态 |
| [设置框架交接](settings-foundation.md) | 0.3.1 基线、已实现设置端口、兼容与验证结果 |
| [图示索引](diagrams/README.md) | 架构图、状态图、时序图、界面布局和交付流程 |

建议先完成原生能力探针，再冻结接口并进入功能实现。探针尤其需要验证签名包替换与恢复、macOS 实际 UTType，以及千文件搜索的子进程开销。 [实施计划](06-delivery-plan.md)
