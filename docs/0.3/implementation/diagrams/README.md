# 0.3 图示清单

本目录保存架构文档中 Mermaid 图的生成/审查约定；设计文档内嵌源是唯一真源，导出的 SVG（如实施阶段生成）只作评审快照，不手工分叉。

| 图号 | 来源 | 主题 |
| --- | --- | --- |
| D03-01–03 | [01](../01-system-architecture.md) | 进程、组件、启动 |
| D03-04–05 | [02](../02-brand-migration-and-assets.md) | 迁移、品牌资产 |
| D03-06–07 | [03](../03-domain-settings-and-contracts.md) | 模型、提交屏障 |
| D03-08–10 | [04](../04-outline-layout-and-sidebar.md) | 大纲、焦点、分栏 |
| D03-11–13 | [05](../05-file-watch-and-reload.md) | watcher、重载、保存竞争 |
| D03-14–15 | [06](../06-preview-compatibility-and-regressions.md) | CSS、Mermaid |
| D03-16–17 | [07](../07-quicklook.md) | Quick Look 组件、切换 |
| D03-18–19 | [08](../08-settings-theme-and-i18n.md) | 设置、主题 |
| D03-20–21 | [09](../09-performance-and-scale.md) | 规模加载、性能计时 |
| D03-22 | [10](../10-delivery-plan.md) | 阶段依赖 |
| D03-23 | [11](../11-validation-and-release.md) | 发布门禁 |

实施阶段用同一 Mermaid 版本实际渲染全部图，逐图检查语法、中文标签、暗色/浅色可读性、打印宽度和链接；渲染失败记录在 execution，不把源码块存在当图示通过。
