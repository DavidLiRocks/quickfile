# Architecture IPC regression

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
