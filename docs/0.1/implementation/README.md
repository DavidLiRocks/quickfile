# Fast File 0.1 实施设计

- 日期：2026-11-30。
- 状态：已按用户指令启动实施；本页是设计基线，实际阶段状态、chat 与问题闭环见 [实施追踪](./execution.md)，不能将设计条目视为已验证结果。
- 依据：[0.1 Spec](../../specs/0.1/README.md)、[图表支持矩阵](../../specs/0.1/diagram-support.md)、[49 条验收标准](../../specs/0.1/acceptance.md)。
- 目标环境：macOS 13+、Apple Silicon、单窗口、Tauri 2、离线只读。PlantUML、D2、nomnoml 继续按 spec 暂缓。

## 文档与阅读顺序

| 文档 | 要解决的问题 | 主要设计图 |
| --- | --- | --- |
| [01 总体架构](./01-system-architecture.md) | 进程边界、模块、目录、资源所有权、架构决策 | 系统组件图、生命周期时序图 |
| [02 领域模型与会话](./02-domain-and-session.md) | 类型、文档身份、状态机、排序、恢复和并发写入 | 数据关系图、加载状态图、会话写入时序图 |
| [03 桌面接口与资源](./03-native-bridge-and-resources.md) | Rust/TS 接口、二进制传输、路径、资源、权限和错误 | IPC 时序图、资源解析流程图 |
| [04 Markdown 与滚动](./04-markdown-and-scroll.md) | 解析、源行映射、双向滚动、重排、大纲 | 解析流水线、同步流程图 |
| [05 PDF 与 HTML](./05-pdf-and-html.md) | PDF 虚拟化、书签；HTML 清理、CSS、iframe 桥接 | PDF 页面生命周期、HTML 隔离图和桥接时序图 |
| [06 图表引擎](./06-diagram-rendering.md) | 四类引擎、计数、调度、隔离、SVG、重试与缓存 | 图表处理流水线、任务状态机 |
| [07 界面与交互](./07-ui-and-interaction.md) | UI 组件、布局、快捷键、焦点、错误和阅读位置 | 界面结构图、响应式布局决策图 |
| [08 实施计划](./08-delivery-plan.md) | 工程预检、任务、依赖、里程碑和交付顺序 | 任务依赖图 |
| [09 验证与发布](./09-validation-and-release.md) | AC 覆盖、测试边界、性能、离线打包和发布步骤 | 验证与发布流程图 |

本文档在 spec 约束内补充实现决策。冲突时先修正文档，不以“实现方便”为由删掉必须支持的格式或验收场景。具体库版本、原生 WebView 行为及预算由 M0 预检和发布实测确认。

## 本次细化的主要决策

| 决策 | 实现约定 | 详细位置 |
| --- | --- | --- |
| 单活动阅读器 | 切换释放正文渲染资源，后台只保留状态 | 01、02 |
| 生命周期 | `generation` 防止旧结果提交，`AbortSignal` 请求取消，释放采用幂等方法 | 01、02 |
| 文件读取 | 原生侧注册文件；文本读取限额，PDF 使用二进制分块；不通过 JSON 数字数组传 PDF | 03、05 |
| 源文视图 | 等高、不折行的只读文本与虚拟行号，避免引入完整编辑器 | 04 |
| Markdown 映射 | 不重叠块区间 + 块内插值；布局变化重测和恢复锚点 | 04 |
| HTML | AST 预处理后在 opaque iframe 中静态呈现，仅应用桥接脚本可运行 | 05 |
| 图表 | 四类引擎懒加载，SVG 清理后作为图片呈现；WASM 布局在 worker 中执行 | 06 |
| 会话存储 | 原生侧单写者、递增 revision、临时文件与原子替换；不保存正文 | 02 |
| 测试分工 | TS/Rust 逻辑测试 + 浏览器集成 + WDIO 嵌入式驱动的真实 WKWebView 验收 | 09 |
| 图形表达 | 本目录使用可维护的 Mermaid 图；无需另行托管图片或引入制图服务 | 各专题内嵌 |

## 范围与追踪

| Spec 需求 | 主要设计文档 | 开发任务前缀 |
| --- | --- | --- |
| F-01 文件打开 | 02、03、07 | N、U |
| F-02 PDF | 03、05 | P |
| F-03 Markdown 双栏 | 04、07 | M、U |
| F-04 HTML | 03、05 | H |
| F-05 大纲 | 04、05、07 | M、P、H、U |
| F-06 多文档 | 01、02、07 | S、U |
| F-07 pin | 02、07 | S、U |
| F-08 恢复 | 02、03 | S、N |
| F-09 错误与可用性 | 01–07、09 | 所有模块及 Q |
| F-10 图表 | 04、06、09 | G、M、Q |

任务清单编写时所有任务均为待实施。时间是人日估算，不是日历承诺；当前已进入分 chat 实施和独立 review/修复阶段，后续以实施追踪和实际验证记录为准。

## 实施与复查记录

| 范围 | 实施证据 | 独立复查 |
| --- | --- | --- |
| 离线预检 | [M0](./m0-preflight.md) | [原生资源](./review-native.md) |
| 状态与原生外壳 | [M1](./m1-implementation.md) | [M1](./review-m1.md) |
| Markdown | [M2](./m2-implementation.md) | [M2](./review-m2.md) |
| 图表 | [M3](./m3-implementation.md) | [M3](./review-m3.md) |
| PDF | [M4](./m4-implementation.md) | [M4](./review-m4.md) |
| HTML | [M5](./m5-implementation.md) | [M5](./review-m5.md) |
| 跨格式集成 | [M6](./m6-implementation.md) | [M6](./review-m6.md) |
| 验收与测量 | [M7 准备及进展](./m7-validation-plan.md) | 最终产品证据尚在执行 |

报告中的浏览器、真实 WKWebView、test-feature 与正式发布构建属于不同证据层；不将局部通过视为全部 49 项验收通过。

## 官方实现依据

本次核对了以下官方资料，访问日期均为 2026-11-30；具体 API 仍以 M0 锁定版本为准。

- [Tauri：Calling Rust](https://v2.tauri.app/develop/calling-rust/)，二进制返回与异步命令。
- [Tauri IPC Response](https://docs.rs/tauri/latest/tauri/ipc/struct.Response.html)，避免大数据经 JSON 序列化。
- [Tauri：Content Security Policy](https://v2.tauri.app/security/csp/)，IPC 来源与 WASM 编译策略。
- [Tauri：Capabilities](https://v2.tauri.app/security/capabilities/)，窗口/WebView 权限以及平台对 iframe 来源辨别的差异。
- [Tauri：WebDriver](https://v2.tauri.app/develop/tests/webdriver/)，原生端到端测试的平台覆盖边界。
- [WebdriverIO：Tauri 插件配置](https://webdriver.io/docs/desktop-testing/tauri/plugin-setup)，嵌入式 macOS 驱动及测试构建隔离。
- 图表项目的官方来源及包元数据见 [图表调研](../../specs/0.1/diagram-support.md#7-官方来源)。
