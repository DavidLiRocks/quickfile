# 01 总体技术架构

## 1. 架构目标和不变量

采用 Tauri 2 + Vite + TypeScript + 原生 DOM 组件。Rust 是本机能力边界，不承担文档排版；运行时没有 HTTP 服务、远端 API、Java 或浏览器内核安装包。

必须维持以下不变量：

1. `activeDocumentId` 至多一个，对应至多一个已提交的正文阅读器。
2. 每一次激活、重载、关闭都会推进加载代次，只有当前代次能提交内容和错误。
3. 文档引用长期存在不等于正文、worker、canvas 或图片长期存在。
4. 用户文档从不直接获得 Rust 命令、磁盘路径读取、网络或任意脚本能力。
5. 运行资源全部随包分发；懒加载优化启动，不减少必须离线携带的文件。
6. 设计图中的 worker/iframe 是应用内部实现，不代表多窗口产品能力；iframe 也不代表独立线程。

## 2. 系统组件与权限边界

```mermaid
flowchart TB
    User["用户：选择文件 / 拖放 / 阅读"]
    subgraph Native["Tauri 原生侧 / Rust"]
        Intake["文件入口与引用注册"]
        Broker["受限文件与资源 Broker"]
        Session["会话存储：单写者"]
        OS["系统浏览器 / 窗口生命周期"]
    end
    subgraph Main["主 WKWebView：应用代码"]
        Shell["AppShell / UI"]
        Store["DocumentStore / Controller"]
        Host["RendererHost / generation"]
        MD["Markdown / 映射 / 大纲"]
        PDF["PDF 视图 / 页调度"]
        HTML["HTML 管线 / 桥接代理"]
        Diagrams["图表队列 / 注册器"]
    end
    subgraph Work["可终止计算任务"]
        Parser["文本解析 Worker"]
        PDFWorker["PDF.js Worker"]
        DOT["DOT WASM Worker"]
    end
    subgraph Preview["无原生权限的隔离内容"]
        HTMLFrame["HTML opaque iframe"]
        DiagramFrame["图表 DOM 测量 iframe"]
        Images["已清理 SVG / Blob 图片"]
    end
    User --> Shell
    Shell --> Store --> Host
    Store --> Intake
    Store --> Session
    Host --> MD & PDF & HTML
    Host --> Broker
    MD --> Parser
    MD --> Diagrams
    PDF --> PDFWorker
    HTML --> Parser
    HTML --> HTMLFrame
    Diagrams --> DOT & DiagramFrame
    Diagrams --> Images
    Shell --> OS
```

隔离内容只能通过窄消息协议与主应用交互；原生端不能把 iframe 的“同属一个窗口”当作可靠授权依据。尤其 Windows/Linux 迁移前必须重新验证 Tauri 对子 frame 的识别边界，不能直接复用 macOS 的结论。

## 3. 模块契约

| 模块 | 输入 | 输出/事件 | 不能做的事 |
| --- | --- | --- | --- |
| `AppController` | 用户意图 | store action、native 请求、host 切换 | 直接操作格式内部 DOM |
| `DocumentStore` | 纯 action | 不可变快照、分组选项 | IPC、DOM、文件读写 |
| `RendererHost` | 活动条目、signal、generation | `ready`、大纲、阅读状态、局部提示 | 自行修改 pin/排序 |
| `RendererAdapter` | 已授权输入、mount 容器 | 正文、定位、快照、dispose | 任意文件路径或网络读取 |
| `ResourceResolver` | documentId、来源资源、相对 URL | 被动资源句柄/诊断 | 返回系统目录树 |
| `OutlineController` | 大纲树、阅读锚点 | 当前项与定位请求 | 从图表文字生成标题 |
| `SessionCoordinator` | 持久化状态变化 | revision 快照与提交确认 | 保存原始正文/DOM |

跨模块依赖只从 UI/编排层指向契约和领域层。格式适配器互不导入，统一通过 `RendererAdapter` 访问；共享的块定位、错误及资源句柄放在 `domain/` 和 `shared/`。

## 4. RendererHost 生命周期

```mermaid
sequenceDiagram
    participant UI as 用户 / Controller
    participant Host as RendererHost
    participant Old as 旧 Adapter
    participant New as 新 Adapter
    participant Native as 文件 Broker
    UI->>Host: activate(documentId)
    Host->>Host: generation 加一，取消旧 signal
    Host->>Old: captureViewState()
    Host->>Old: dispose()，停止正文任务
    Host->>Native: beginRead(documentId)
    Native-->>Host: readToken / metadata
    Host->>New: prepare(input, signal)
    New-->>Host: prepared / outline
    Host->>Host: 检查 documentId 与 generation
    alt 仍为当前任务
        Host->>New: mount() / restoreViewState()
        Host-->>UI: ready
    else 已被新操作取代
        Host->>New: dispose()
    end
```

`AbortSignal` 只是合作取消。Rust 读取、PDF.js 及 worker 分别调用各自取消/终止机制；无论取消是否及时，提交端必须再次检查代次。格式内部的资源结果和错误也带同一代次。

重新加载与切换不同：旧正文先保留，新版本在临时容器完成准备后替换；期间旧/新资源短时重叠允许存在，但仍只有一个已提交的可交互阅读器。失败不撤掉旧正文。PDF 临时版本只准备首屏，不双份完整渲染；预算测量另列重载峰值。

## 5. 推荐工程目录

以下是未来工程目录，不是本次已创建的代码。

```text
src/
  app/                 # bootstrap、controller、commands
  domain/              # document、session、outline、error、limits
  ui/                  # shell、sidebar、toolbar、outline、dialog
  renderers/
    contracts.ts
    host.ts
    markdown/          # source-view、parser、block-map、scroll-sync
    pdf/               # range-transport、page-scheduler、bookmarks
    html/              # sanitize、css-resolver、frame-host、bridge
    diagrams/          # registry、queue、svg-policy、viewer、engines
  resources/           # resolver、blob-registry、diagnostics
  native/              # 仅主应用使用的类型化 invoke 门面
  session/             # TS 快照与恢复协调，不接触原始路径
  workers/             # parser、dot；PDF worker 由锁定包构建
  shared/              # 生命周期、调度、度量
src-tauri/
  src/                 # commands、registry、broker、session、errors
  capabilities/        # 主窗口最小权限
  permissions/         # 自定义命令权限
  tauri.conf.json
tests/                 # unit、integration、fixtures
scripts/               # 资源清单、体积报告、测试样本生成
```

使用 npm 与一个 `package-lock.json`，Rust 使用 `Cargo.lock`。不建立多包仓库；格式引擎通过构建分块解耦，避免为了模块化增加发布单元。

## 6. 资源所有权和回收

| 资源 | 所有者 | 回收时机 | 回收动作 |
| --- | --- | --- | --- |
| 文件登记引用 | 原生 Registry | 条目关闭/应用退出 | 注销引用；与其他条目共享时减引用 |
| 读取快照/文件句柄 | Broker ReadLease | 读取结束/取消/重载 | 关闭句柄、移除 token |
| DOM、观察器、事件 | 活动 Adapter | 切换/关闭/替换 | 清空容器、disconnect、移除监听 |
| PDF task/worker/canvas | PdfAdapter | 离屏回收或卸载 | cancel/destroy、清零尺寸和引用 |
| 图表布局任务 | DiagramQueue | 完成/过期/取消 | 终止 worker 或丢弃结果，清理测量区 |
| Blob URL | 按文档 ResourceScope | 最后使用者释放 | revoke；放大视图和正文共用引用计数 |
| 阅读状态、折叠项 | DocumentStore | 条目关闭 | 删除元数据；折叠项不写磁盘 |

统一 `DisposableScope` 收集 cleanup，后进先出调用，`dispose()` 幂等。异步 cleanup 的异常转为内部诊断，不能阻止后续资源回收；旧任务在完成回调中发现 scope 已销毁时自行释放结果。

## 7. 架构决策与待验证项

| 编号 | 决策 | 取舍 / 预检点 |
| --- | --- | --- |
| ADR-01 | 原生 DOM + TS，不引入全量框架 | 组件仍需明确状态与生命周期，不能散落全局事件 |
| ADR-02 | 单活动阅读器 | 切换需要重新解析，以内存稳定优先；切换耗时必须记录 |
| ADR-03 | Rust 管文件引用，前端管排版 | 二进制 IPC 和 fd 生命周期须先打通 |
| ADR-04 | 无用户脚本，HTML opaque iframe | CSS/Blob 字体和受控桥接须在 WKWebView 中验证 |
| ADR-05 | 图表被动 SVG 展示 | 测量期仍需要约束；DOM 布局不能假装可硬中断 |
| ADR-06 | 会话本地 JSON，无数据库 | 单写者和 revision 足以处理单窗口；不引入多窗口冲突协议 |

M0 的阻塞项在 [实施计划](./08-delivery-plan.md) 中逐项列出。未经原型验证，不把 DOM 布局隔离、WASM CSP、离线资源和性能预算写成已解决事实。
