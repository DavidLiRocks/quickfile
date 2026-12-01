# 冻结交付与未通过门禁 · 2026-12-01

**46 passed / 0 pending / 3 failed；releaseReady=false。** 49条原文复核、版本/来源和失败条件见 [validation-draft.md](./validation-draft.md)、evidence/ac-review.json；schema/check-coverage/status使用同一三态口径。

本轮M7已冻结，不再扩展suite或运行GUI/build/native。root审查后提交tests/acceptance与m7-validation-plan.md。所有native实例已由root确认结束，用户原session已经恢复（2170B、mode600、SHA相同），原app未重开；后续不得读取或修改该session。

| 未通过整项 | 实测失败 / 未测子项 | 证据 |
| --- | --- | --- |
| AC35 failed | 当前69009 empty与普通/含图混合RSS全部超120/300MiB预算；当前版启动/格式20样本与真实scroll长任务未测。CLI-only无xctrace，不用headless或旧build替代。 | performance/69009fe1385c/rss-review.json |
| AC36 failed | 当前69009普通与含图三轮返回相同项，稳定RSS均连续上升，必要“无持续增长”条件不满足；增长原因/泄漏归因未关闭。 | performance/69009fe1385c/rss-reviewed-report.json |
| AC49 failed | 含10图MD三轮及reload RSS超300MiB；当前69009四引擎首次渲染20样本未测，旧80图表样本仅5c3c6a。 | evidence/performance/performance-current.json |

root决定后续预算/优化/再测安排；此清单不授权自动改规格、重测或发布，不推断泄漏原因。

已闭环，不再作为pending：

- **AC34**：root成功N30 run9b197835-465c-4d7c-a3da-ac8ba2800a71，v5独立native-test app实际PDF/HTML×light/dark四组像素，system恢复；结合69009实际800×560/长中文名/侧栏修复及先前重名证据。v5原色结果不是69009正式二进制外观/性能。前两环境/observer失败原样保留。
- **AC09/12/27**：checkpoint04真实divider50→63、双侧段落滚动、收侧栏/覆盖大纲Escape；受限reader链冷启三格式与PDFCMap/CJK/JPX、HTML本地CSS/font/image及四引擎。主app/WebContent/Networking/GPU start/end deny1，系统XPC未全部受限，不称全OS断网。nettop195完整header+1尾逗号、0socket数据，CtrlC130；无启动期nettop。原6actual events不变，Mermaid实际文件/nullUTC，不重构时间。
- **AC02/19/33**：checkpoint03真实OS20混合多选、可信PDFhttps到Safari正确URL且仅关闭新增tab、完整纯键盘打开/pin/切换/outline/CmdW及实际focusborder。
- 其余功能按validation逐条索引：MD/双向几何/恢复、三格式适配/错误、24图矩阵与别名/modal/lazy/取消、边界、资源隔离、损坏会话和重选；未将组件/preflight或单phase自动等同整条AC。

当前69009为exe683db58d…，DMG6202564B/221assets/deepstrict/4file安装一致证据；RSS3059条，21475ms gap如实保留。旧5c3c6a160timings与3937RSS另存，不冒充新版；系统裸WK对照仅诊断，不豁免或修改预算。最终文件hash清单：evidence/delivery-freeze.json。
