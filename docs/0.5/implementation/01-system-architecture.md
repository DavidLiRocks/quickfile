# 01 总体技术架构

## 1. 进程与权限

### D050-01 系统与进程边界

```mermaid
flowchart LR
    User["用户"] --> Shell
    subgraph Main["QuickFile 主窗口 WebView"]
        Shell["顶栏、选区浮层、设置"] --> Share["分享协调器与发送框"]
        Editor["CodeMirror、文本预览、PDF 文本层"] --> Share
        Bridge["HTML 父窗口桥接"] --> Share
        Share --> Queue["按源文件串行的队列"]
        Queue --> Client["受限 Share IPC 客户端"]
    end
    subgraph Html["隔离 HTML iframe"]
        Selection["选区快照"] --> Bridge
    end
    subgraph Native["Tauri Rust 主进程"]
        Api["主窗口命令"] --> Service["发现与派发服务"]
        Api --> Settings["SettingsStore"]
        Watch["现有活动文档监视"] --> Editor
        Service --> Broker["Broker 与文件登记"]
        Api --> History["私有路径 UUID 版本历史"]
        Broker --> History
        Service --> Adapters["按平台和能力注册的适配器"]
        Service --> Receipts["进程内操作回执"]
    end
    Client --> Api
    Broker --> File["已登记的本地文件"]
    Adapters --> Message["消息应用发送界面"]
    Adapters --> Staging["任务文件副本与指定输出位置"]
    Staging --> Agent["Agent 对话或后台任务"]
    Agent -->|"结果文件"| Result["QuickFile 校验结果与原版本"]
    Result --> Broker
    File -->|"磁盘变更"| Watch
```

页面只读出本窗口已选文件的登记标识、选区和用户编辑的消息。HTML iframe 只能向父窗口提供有边界的选区数据。文件路径解析、应用身份确认、系统调用和进程启动由 Rust 端处理。主窗口的 Tauri capability 单独登记分享命令。现有 iframe CSP、资源授权和 Quick Look 扩展权限继续沿用。 [Tauri 应用配置](../../../src-tauri/tauri.conf.json) · [主窗口权限](../../../src-tauri/capabilities/main.json) · [HTML 适配器](../../../src/renderers/html/adapter.ts)

## 2. 组件与代码接入

| 组件 | 现有入口 | 拟实施职责 |
| --- | --- | --- |
| 窗口外壳与控制器 | [AppShell](../../../src/ui/shell.ts)、[AppController](../../../src/app/controller.ts) | `.toolbar-end` 增加动作。控制器读取活动文档、编辑脏状态和打开设置的入口，将分享逻辑交给本窗口协调器。 |
| 文档与渲染生命周期 | [DocumentStore](../../../src/app/document-store.ts)、[RendererHost](../../../src/app/renderer-host.ts)、[EditorHost](../../../src/editor/host.ts) | 使用 `documentId`、活动代次及挂载身份判断实时选区的归属。只接受已提交、可见的渲染表面。 |
| 选区与发送框 | `src/app/share/`、`src/ui/share/`（拟新增） | 获取选区、冻结分享上下文、锚定菜单、管理草稿与提交状态。两种入口共用一个协调器。 |
| 设置 | [LazySettingsDialog](../../../src/app/lazy-settings-dialog.ts)、[SettingsDialog](../../../src/settings/dialog.ts)、[SettingsStore](../../../src-tauri/src/settings.rs) | 新增 `share-with` 分类。共享一个偏好服务，按需读取并独立持久化。 |
| IPC | [native/client.ts](../../../src/native/client.ts)、[main.rs](../../../src-tauri/src/main.rs)、[build.rs](../../../src-tauri/build.rs) | 添加类型受限的客户端端口、Rust 命令和主窗口 ACL。浏览器测试以假端口构造。 |
| 文件接入 | [registry.rs](../../../src-tauri/src/registry.rs)、[native_fs.rs](../../../src-tauri/src/native_fs.rs)、[immutable_snapshot.rs](../../../src-tauri/src/immutable_snapshot.rs) | 复用登记所有权及平台句柄身份。Message 与 Agent 都从磁盘取一致文件副本。Agent 返回的结果通过 Broker 归档和保存，复用活动文档更新。 |
| 目标适配 | `src-tauri/src/share/`（拟新增） | 维护编译时目标表，提供发现、预检、交接、回执及资源清理。平台实现分别编译。 |

## 3. 状态归属与生命周期

| 状态 | 唯一归属 | 生命周期 |
| --- | --- | --- |
| 活动文档、挂载和视图状态 | `DocumentStore`、`RendererHost`、编辑工作区 | 现有窗口与会话生命周期 |
| 实时选区和浮层锚点 | 当前编辑或预览表面、窗口分享协调器 | 清除、切换挂载或关闭浮层后回收 |
| 分享上下文、消息、确认动作 | 主窗口分享协调器 | 从打开菜单到取消、明确交接或窗口关闭。与文档会话分离 |
| 目标能力、操作身份和回执 | 原生分享服务 | 发现结果短期有效，未确认回执按事务规则保留 |
| 立即执行偏好 | 前端偏好服务与原生 `SettingsStore` | 用户配置目录，跨重启 |
| Agent 队列、文件副本与结果 | 应用级协调器及原生适配器 | 任务从排队至保存或明确结束，产物释放按任务生命周期 |
| 路径历史与版本元数据 | Broker 历史存储 | 随授权路径跨重启保留 |
| Message 附件句柄或临时副本 | 原生文件交接对象 | 建立于确认后，按接收时机、取消和清理策略释放 |

启动时只接入顶栏动作和渲染表面的轻量选区订阅。分享菜单、发送框与检测服务在首次使用时进入工作路径。发现请求与文档读取、渲染和保存使用独立生命周期。关闭窗口丢弃未提交草稿并取消发现。在外部调用前能安全取消的事务释放资源，已经派发的事务按适配器交接语义结束。相同进程退出后的再次启动从空分享界面开始。 [事务状态](03-contracts-and-handoff.md#4-派发及回执)
