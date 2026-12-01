# 01 总体架构与改造地图

## 1. 现状与演进目标

0.1 基线为 `AppController → DocumentStore / AppShell / RendererHost` 主链路。`RendererAdapter.prepare()` 接收原生授权读取对象；旧Markdown adapter 内部创建只读 `<pre>`、源文/预览控制行和分隔线。原生 broker 负责登记、读取、资源及链接，旧会话为 v1。以下架构随0.2实施更新，具体交接见[接口检查点](./contracts-0.2.md)。

0.2 将“编辑工作区”从格式渲染器中分离：EditorHost 绑定当前文档的缓冲区，PreviewCoordinator 从该缓冲区派生预览。排序与活动项分离，磁盘写入只由原生保存服务完成。保留单活动文档工作区；后台 dirty 缓冲区不等于后台渲染器。

## 2. 系统组件与信任边界

```mermaid
flowchart TB
    OS["Finder / Dock / 原生菜单 / 窗口事件"] --> Native
    subgraph Native["Tauri 原生进程"]
        Open["OpenEventQueue"] --> Broker["Broker / Registry"]
        Broker --> Reads["内容读取与资源作用域"]
        Broker --> Save["SaveService / 冲突与原子提交"]
        Session["SessionStore v2"] --> Broker
    end
    subgraph Main["主 WKWebView：应用外壳"]
        Router["CommandRouter / AppController"] --> Store["DocumentStore / 顺序与布局"]
        Router --> Buffers["DocumentBufferStore / EditorState"]
        Buffers --> Editor["单个 EditorView"]
        Buffers --> Preview["ProductReader / TextPreviewHost"]
        Store --> Shell["AppShell / 列表 / 工具栏 / 大纲"]
        Preview --> Diagnostics["DiagnosticStore"]
        Diagnostics --> Shell
        Router --> Client["NativeClient"]
    end
    Client <-->|"受限 IPC"| Native
    Preview --> Workers["解析 / 高亮 / 格式化 workers"]
    Preview --> PDF["PDF.js / 页虚拟化"]
    Preview --> MD["Markdown / 图表队列"]
    Preview --> HTML["opaque HTML iframe"]
    HTML -.->|"有限消息；验证 frame / token / 版本"| Preview
    Workers --> Wasm["随包 Ruff / gofmt WASM"]
    Save --> Disk["用户明确打开的源文件"]
    Session --> Private["应用私有会话文件"]
```

- 文档脚本与代码不执行。格式化器在可终止worker内处理源文数据；Python/Go采用预检通过的本地Ruff/gofmt WASM，不启动语言进程或读取用户工具配置。
- iframe 没有通用 IPC、磁盘路径或保存接口。全文搜索、全屏退出桥接仍是有限命令，不扩充为任意 JS 执行。
- 主 WebView 使用现有 CSP 和 capability 边界；新增命令逐项登记。前端按钮隐藏不能代替原生校验。

## 3. 状态所有权与生命周期

| 数据/资源 | 唯一所有者 | 生命周期与释放 |
| --- | --- | --- |
| 文档条目、两组 ID 顺序、活动历史 | DocumentStore | 条目加入到移除；按 v2 持久化 |
| EditorState、文本、EOL 映射、撤销历史、dirty | DocumentBufferStore | dirty 项切换后仍保留；clean 可按预算回收 |
| EditorView DOM 与输入监听 | EditorHost | 仅当前编辑视图；销毁 DOM 不销毁 dirty EditorState |
| 当前预览、大纲、搜索索引 | RendererHost / PreviewCoordinator | 当前文档及渲染 generation；过期后取消并释放 |
| 资源 token、Blob URL、observer、图表任务 | 文档激活的父 ResourceScope 与每次预览的子 scope | 子候选替换即释放；切换先清预览再关闭父权限；保存不关闭独立资源授权 |
| 已登记路径、文件身份、保存基线 | 原生 Broker | 登记引用生命周期；原子保存后更新身份 |
| 文件保存暂存与结果记录 | 原生 SaveService | 每次 saveOperationId；完成、失败、超时回收 |
| 实际窗口全屏状态 | 原生窗口；前端保存展示流程状态 | 系统回调确认；退出后释放临时布局快照 |

文件位置、光标、焦点均按稳定 documentId 绑定；不能用列表数组下标标识文档。应用会话 revision、bufferRevision、rendererGeneration 和 saveOperationId 各有独立含义，不复用一个计数器。

## 4. 打开、编辑与保存的数据流

```mermaid
sequenceDiagram
    participant U as 用户
    participant C as Controller
    participant N as Broker
    participant B as BufferStore
    participant E as EditorHost
    participant P as PreviewCoordinator
    U->>C: 打开/系统文件事件
    C->>N: 登记并读取授权文本快照
    N-->>C: 文件引用、基线、原始 UTF-8 字节
    C->>B: 建立或复用缓冲区
    C->>E: 绑定当前 EditorState
    B->>P: 文本快照与版本
    U->>E: 编辑
    E->>B: 提交编辑事务
    B->>P: 最新版本，200 ms 防抖
    P-->>C: 当前版本预览、大纲、诊断
    U->>C: 保存
    C->>B: 捕获不可变保存快照
    C->>N: 基线校验与受限保存
    N-->>C: 已提交快照及新磁盘基线
    C->>B: 确认该快照，保留保存期间的新输入
```

重复打开已有 dirty 文档必须在建立新缓冲区之前命中身份去重；新登记所有权若变化，更新条目的 registrationId，不能替换其 EditorState 或把新磁盘指纹当成 dirty 文档的保存基线。

## 5. 代码改造地图

下表路径相对仓库根目录；“拟新增”路径在实施时创建，不表示当前已存在。

| 现有位置 | 处理方式 | 拟新增/抽取位置 |
| --- | --- | --- |
| `src/domain/document.ts`、`limits.ts` | 扩展类型、布局、视图；排序不再来自活动时间 | `src/domain/file-types.ts`、`file-types.manifest.json` |
| `src/app/document-store.ts` | 增加显式两组顺序与移动事务，保留活动历史 | 复用原文件 |
| `src/session/schema.ts`、`snapshot.ts`、`coordinator.ts` | v1/v2 分流、迁移、v2 编解码；保留单写者 | `src/session/migrate-v1.ts` |
| `src/app/controller.ts`、`command-router.ts` | 增加编辑/保存/搜索命令，拆离开保护与系统事件协调 | `src/app/leave-coordinator.ts`、`save-coordinator.ts`、`system-open.ts` |
| `src/ui/shell.ts`、`style.css` | 外壳组件化，单行、浮层、调宽、焦点和拖动 | `src/ui/sidebar.ts`、`toolbar.ts`、`splitter.ts`、`filename.ts`、`layout.ts` |
| Markdown adapter 内部的只读源文/控制行 | 由工作区统一提供 EditorHost 和格式工具栏 | `src/editor/host.ts`、`buffers.ts`、`history.ts`、`eol-map.ts` |
| `src/app/renderer-host.ts`、`src/renderers/contracts.ts` | 区分 PDF 授权字节输入与文本快照输入 | `src/app/preview-coordinator.ts`、`src/renderers/text/`、`code/` |
| 现有 Markdown/HTML workers 与 adapters | 支持文本快照版本更新，复用原解析与隔离 | `src/formatters/`、`src/search/`、`src/app/diagnostics.ts` |
| `src/native/client.ts` | 新增受限保存、资源作用域、系统队列及全屏接口 | 保留统一错误归一化入口 |
| `src-tauri/src/broker.rs`、`registry.rs` | 可写性、内容基线、内容读租约与资源作用域解耦 | `src-tauri/src/save.rs`、`text_read.rs`、`open_events.rs`、`formatters.rs` |
| `src-tauri/src/session.rs`、`main.rs` | v2 迁移、菜单/系统事件/退出门控、能力声明 | `src-tauri/src/fullscreen.rs`；按实际体量决定是否拆文件 |
| 构建、资源和发布脚本 | 类型清单生成校验、工具打包、0.2 版本和证据路径 | 复用现有 scripts，新增 formatter 构建与验证脚本 |

## 6. 类型与依赖基线

- 从一份版本化类型 manifest 生成前端能力数据、Rust 扩展名匹配及 Tauri 文件关联配置；CI 比较生成结果，避免 `.py` 能渲染却不能从 Finder 打开。
- 每项能力使用显式字段：`editable`、`preview`、`formatter`、`searchScopes`、`outline`、`defaultView`、`iconKey`；不要到处按扩展名写 if 分支。
- CodeMirror 6 按需引入 state/view/commands/search/language 和必要语言支持；不使用完整 IDE preset。编辑器模块不进入无文档外壳首屏依赖。
- JS/TS/CSS/HTML 格式化首选 Prettier standalone；JSON/XML 使用保留原始 token 的格式化路径，避免精度与空白损失；Python/Go 的随包方案见 05。
- 上述新增库需 M02-0 验证版本、许可、CSP、包体和真实 WKWebView；本次文档不修改锁文件。

类型 manifest 每项至少包含 `kind/language/extensions/exactFileNames/icon/defaultView/associationRole`，以及 `editable/sourceFormat/previewFormat/search/outline/sync` 能力。由构建脚本生成 TS 常量、Rust 匹配表和 bundle 关联片段；CI 检查生成结果与源清单一致，特殊文件名不生成扩展名关联。

文档命令意图携带 `operationId/documentId`，格式化等修改命令再带 `expectedBufferRevision`；只把 open/quit 等作为应用命令。异步回调按捕获的文档 ID 执行，不能在完成时重新读取全局 active 再保存或关闭另一个文件。现有 CommandRouter 的去重逻辑继续使用，但扩展成类型化 payload 与明确焦点上下文。

## 7. 必须维持的不变量

1. 全部 documentId 恰好出现在一个顺序数组；激活不修改顺序。
2. dirty 文档只有一份权威文本与一个明确磁盘基线；渲染输出不反写源文。
3. 后台可有受限缓冲区，不能有持续活动的全文渲染器、PDF 页面或编辑器 DOM。
4. 异步结果必须通过当前所有者和版本校验；取消后新产生的资源也要自释放。
5. 保存结果以原生提交状态为准，界面超时不等于文件没有写入；不确定结果需查询。
6. 单行顶栏、1 px 中间分隔线、侧栏跨组上下键和 HTML 作者样式均是产品约束，不能在整合时回退。
