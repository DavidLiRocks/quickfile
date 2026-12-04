# 01 当前系统架构与代码地图

对齐日期：2026-12-02。本文描述当前工作区中的实际模块；产品边界见 [0.2 spec](../../specs/0.2/README.md)，构建和证据见实现现状（历史开发记录已归档）。旧阶段契约中的概念名不等于当前文件名。

## 1. 产品入口与进程边界

`src/main.ts` 创建 AppController，启用 EditingRuntime 与 DesktopClient，并登记产品渲染器。主界面继续使用 DOM/TypeScript，没有新增 UI 框架。ProductReader 统一文本和 PDF 阅读入口；文本源文编辑器独立于预览，后台只保留受预算约束的缓冲区。

```mermaid
flowchart TB
    OS["Finder / Dock / 原生菜单 / 窗口事件"] --> Open["原生 OpenEventQueue / CloseGate / Fullscreen"]
    subgraph Native["Tauri 原生进程"]
        Open --> Broker["Broker / Registry"]
        Broker --> Reads["TextReadService / 内容与资源授权"]
        Broker --> Save["SaveService / 冲突与原子提交"]
        Session["SessionStore v2"] --> Broker
        Pages["HtmlPreviews / ff-html 本地资源协议"] --> Broker
        Reveal["reveal_document / Finder 定位"] --> Broker
    end
    subgraph Main["主 WKWebView：应用外壳"]
        Controller["AppController / CommandRouter"] --> Store["DocumentStore / 显式顺序 / 活动项"]
        Controller --> Reader["ProductReader"]
        Reader --> Runtime["EditingRuntime / TextSession"]
        Runtime --> Buffers["BufferStore / EditorState / EOL / 历史"]
        Runtime --> Workspace["ReadingWorkspace / 唯一 EditorHost"]
        Runtime --> Preview["TextPreviewHost / typed adapters"]
        Reader --> PDF["RendererHost / PDF adapter"]
        Store --> Shell["AppShell / 列表 / 顶栏 / 稳定大纲节点"]
        Runtime --> Diagnostics["DiagnosticStore / DocumentDialogs"]
        Controller --> Clients["NativeClient / TextNativeClient / DesktopClient"]
        Runtime --> Clients
        Workspace --> Preferences["全局分栏 localStorage 偏好"]
    end
    Clients <-->|"主窗口 capability 白名单 IPC"| Broker
    Clients --> Open
    Clients --> Pages
    Clients --> Reveal
    Preview --> Workers["Markdown / HTML / Formatter workers"]
    Workers --> Engines["Prettier / JSON / XML / Ruff / gofmt WASM"]
    Preview --> MD["Markdown DOM / 图表队列 / SourceViewport"]
    Preview --> HTML["opaque HTML iframe"]
    Pages --> HTML
    HTML -.->|"有界桥协议；校验 frame / token / generation"| Preview
    Save --> Disk["已登记源文件"]
    Session --> Private["应用私有 session-v2.json"]
```

普通 Markdown/代码/格式化/检索把源文作为数据。普通有正文 HTML 静态清理；空应用壳可通过独立 `ff-html` 源运行明确引用的本地外部脚本。该例外无主应用 IPC、无任意路径和网络权限，禁止内联启动、worker、弹窗和嵌套 frame，见 HTML 边界（历史开发记录已归档）。

当前 macOS app 另嵌入 Swift Quick Look `.appex`，由 Finder 在独立沙箱进程中只读展示 Markdown。它使用独立 WKWebView 与共享 Markdown/图表实现，不连接主应用 BufferStore、阅读列表、会话或 Tauri IPC；主应用的单活动预览不约束系统独立的预览宿主。详见 Quick Look 架构（历史开发记录已归档）。

## 2. 状态所有权

| 数据／资源 | 实际所有者 | 生命周期 |
| --- | --- | --- |
| 条目、两组顺序、活动历史、持久化阅读位置 | DocumentStore | 新增到移除，SessionCoordinator 合并写入 v2 |
| 权威文本、EOL/BOM、版本、历史、dirty | BufferStore | dirty 文档切换仍保留；clean 可回收 |
| EditorView、选区与输入绑定 | EditorHost | 唯一活动编辑器；preview 模式隐藏，不重建正文事实来源 |
| 文本读取、基线、保存和离开保护 | TextSession + SaveCoordinator + LeaveCoordinator | 基线拥有者精确转移／释放；unknown 保存不提前释放预约 |
| 单行工具栏、源码/预览布局、弹层 | ReadingWorkspace | 当前文档；mode/wrap/格式化偏好与预览位置合并捕获 |
| 最后使用的分栏比例 | reading-preferences.ts | 全局 localStorage；首次 0.5，进入对照时读取；每文档捕获字段仍保留 |
| 文本预览、大纲和搜索目标 | TextPreviewHost | 当前 generation/revision/request；准备→restore→commit，过期丢弃 |
| PDF 页面、书签和搜索 | RendererHost + PDF adapter | 授权 range 读取；虚拟页与 canvas 生命周期 |
| 图片/字体/图表 URL、监听、子 scope | 激活父资源授权与各预览子 scope | 先 await clear/dispose，再关闭父授权；保存不关闭父资源 |
| 格式化 worker | createTextProductRendererFactory 持有 FormatterClient | 完成任务可复用暖 worker；活跃取消／超时真 terminate；host dispose 释放工厂 |
| 原生路径、身份、读基线与事务结果 | Broker / TextReadService / SaveService | token 不持久化；原子保存更新可信身份 |
| 系统全屏 | 原生窗口 + FullscreenCoordinator | 按 actual/confirmed 恢复；临时布局不覆盖持久化偏好 |

文档 ID、domain generation、renderer generation、buffer revision、会话 revision、save operation ID、close request ID/epoch 各自独立。不能用数组下标识别文档或把一个计数器充当所有权。

## 3. 打开、编辑与保存

```mermaid
sequenceDiagram
    participant U as 用户 / 系统事件 / 文档链接
    participant C as AppController
    participant N as Broker / TextReadService
    participant R as EditingRuntime / TextSession
    participant B as BufferStore / EditorHost
    participant P as TextPreviewHost
    U->>C: 打开意图
    C->>C: 捕获旧位置，登记新条目或续接已有 owner
    C->>R: activate(entry, domainGeneration)
    R->>N: 首读并持有基线，建立独立资源授权
    N-->>R: 原始 UTF-8 字节、baseVersion、resourceScopeToken
    R->>B: ensure / 绑定 EditorState
    R->>P: activate(snapshot, sourceViewport, stamp)
    P->>P: prepare / mount / restore / commit
    P-->>C: ready + 大纲 + 当前章节
    U->>B: 编辑，revision 递增
    B->>P: update(snapshot)，200 ms 防抖
    U->>R: 明确保存
    R->>B: 捕获字节精确 SaveSnapshot
    R->>N: begin / chunks / commit，复核身份与冲突
    N-->>R: 本次快照结果与新基线
    R->>B: 确认已保存快照，保留更新的 dirty 内容
```

新条目始终采用预览和零阅读位置；已有条目保留位置与草稿。系统冷启动先完成恢复，队列事件用当前 registration owner 接管，恢复不能覆盖待打开文件。链接打开经过同一登记流程并保存来源链。

隐藏 CodeMirror 的零高度不能驱动 Markdown 映射；单栏以可见正文为准。双栏继续使用真实 SourceViewport 块几何。大纲显式跳转保留目标，用户主动滚动后恢复跟踪；Shell 复用大纲节点，避免 tap 按下期间刷新丢失 click。

## 4. 当前代码地图

| 实际位置 | 职责 |
| --- | --- |
| `src/domain/document.ts`、`file-types.ts`、`file-types.json` | 类型、默认预览、能力、关联源清单 |
| `src/app/document-store.ts`、`src/session/` | 两组显式顺序、相邻导航、v1/v2 校验迁移和单写者会话 |
| `src/app/controller.ts`、`command-router.ts` | 用户意图、登记／导航、来源链、关闭门控与统一命令 |
| `src/app/product-reader.ts`、`editing-runtime.ts`、`text-session.ts` | PDF/文本统一入口、编辑／读取／预览与权限归属 |
| `src/editor/buffers.ts`、`host.ts`、`eol.ts`、`source-viewport.ts` | EditorState、配额、历史、换行、唯一 EditorView、真实行坐标 |
| `src/app/save-coordinator.ts`、`leave-coordinator.ts` | 快照保存、unknown 对账、dirty 离开保护 |
| `src/ui/shell.ts`、`sidebar-drag.ts`、`filename-label.ts`、`layout.ts` | 列表、顶栏、大纲、拖动、路径复制和响应式布局 |
| `src/ui/reading-workspace.ts`、`reading-splitter.ts`、`reading-preferences.ts` | 工具栏、焦点亮度、细分隔线与全局比例 |
| `src/app/text-preview-host.ts`、`text-product-renderers.ts`、`text-resource-source.ts` | 带 stamp 的快照预览、懒加载工厂和父资源租约 |
| `src/renderers/markdown/`、`html/`、`text-preview.ts`、`pdf/`、`diagrams/` | 各格式适配器、块映射、安全桥接与图表 |
| `src/formatters/`、`src/search/`、`src/app/diagnostic-store.ts` | 离线格式化、源文与预览检索、诊断归属 |
| `src/app/system-open-coordinator.ts`、`fullscreen-coordinator.ts`、`reading-fullscreen.ts` | ACK 队列、全屏状态机与工作区恢复 |
| `src/native/client.ts`、`text-client.ts`、`desktop-client.ts` | typed IPC facade；UI 不编排原生二进制分块 |
| `src-tauri/src/broker.rs`、`registry.rs`、`text_read.rs`、`save.rs` | 路径能力、身份、同版本读取、原子保存 |
| `src-tauri/src/open_events.rs`、`fullscreen.rs`、`session.rs` | 事件队列、CloseGate／全屏、会话恢复与持久化 |
| `src-tauri/src/html_preview.rs`、`links.rs`、`reveal.rs` | 本地 HTML 隔离资源、主动文档链接、Finder 定位 |
| `quicklook/`、`src/quicklook/`、`scripts/build-quicklook.mjs`、`quicklook-bundle.mjs` | Swift Quick Look、只读入口、独立资产/签名/receipt；随 app/DMG 嵌入 |
| `scripts/release.mjs`、`offline-assets.mjs`、`licenses.mjs` | 构建指纹、产物、离线资源和许可清单 |

原计划的 `PreviewCoordinator` 对应当前 TextPreviewHost 与 EditingRuntime；`DocumentBufferStore` 对应 BufferStore；`system-open.ts` 实为 `system-open-coordinator.ts`。没有计划中的原生 `formatters.rs` sidecar 服务：Python/Go 使用随包 WASM。编辑器和工作区有 eager 依赖，不能声称完全退出首屏；模块懒加载与外壳 gzip 预算按真实构建图测量。

## 5. 必须保持的不变量

1. 每个 documentId 恰好属于一组，激活不重排。
2. dirty 文档只有一份权威源文与精确磁盘基线，预览不反写源文。
3. 当前工作区只有一个 EditorView 和一个已提交预览；后台无持续全文渲染。
4. 过期结果及迟到授权只能清理，不能更新当前界面或释放新 owner 的资源。
5. 保存超时不等于未写入，关闭超时不伪造权限清理／finish ACK。
6. 关闭 requestId/epoch、buffer freeze、动态取消 barrier 在确认原生 false 且清理稳定后才恢复编辑；人决策不纳入 IPC deadline。
7. UI 行为、HTML 作者版式与受限本地网页例外以产品规格为准；验证层级及剩余门槛见当前现状。
