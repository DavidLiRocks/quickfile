# 01 总体技术架构

状态：目标设计；日期：2026-12-02。需求 F03-01–12。现有文件表示改造入口；标为新增的模块尚不存在。

## 1. 进程与权限

图 D03-01：系统上下文与两种阅读宿主。

```mermaid
flowchart TB
    User["用户和 Finder"] --> Main["QuickFile 主阅读窗口"]
    User --> Host["系统 Quick Look 宿主"]
    Main --> Native["Rust 原生命令和 Broker"]
    Native --> Files["已登记的本地文件"]
    Native --> Store["新应用数据目录"]
    Native --> Watch["当前主文件的非递归监视"]
    Main --> Workers["可终止解析和格式化 Worker"]
    Main --> Frames["隔离 HTML 和图表 Frame"]
    Host --> Extension["Swift 只读 Preview Extension"]
    Extension --> Selected["系统授予的当前 Markdown"]
    Extension --> QLWeb["独立非持久 WKWebView"]
    QLWeb --> Shared["共享 Markdown 大纲 图表 语言目录"]
```

主窗口保留一个活动完整预览；后台条目是文档元数据和受预算约束的缓冲区。扩展无主应用 IPC、不读写主会话/设置、不建立 watcher。系统进程需要的 WebKit 通信 entitlement 不意味着文档可联网。

## 2. 主应用组件

图 D03-02：模块职责及数据方向。

```mermaid
flowchart LR
    Shell["AppShell 与 ReadingWorkspace"] --> Commands["CommandRouter"]
    Commands --> Controller["AppController"]
    Controller --> Domain["DocumentStore 和顺序索引"]
    Controller --> Runtime["EditingRuntime 和 ProductReader"]
    Runtime --> Text["TextSession 与 BufferStore"]
    Text --> Save["SaveCoordinator"]
    Controller --> Leave["LeaveCoordinator"]
    Controller --> External["新增 ExternalUpdateCoordinator"]
    External --> Text
    External --> Probe["新增 ActiveDocumentClient"]
    Probe --> Broker["Rust Broker 与 ActiveFileWatchService"]
    Runtime --> Preview["TextPreviewHost 与 RendererHost"]
    Preview --> Adapters["Markdown HTML PDF Text Code"]
    Shell --> Outline["新增 OutlineController 和 OutlineTreeView"]
    Shell --> List["新增 VirtualReadingList"]
    Settings["新增 SettingsService ThemeService I18nService"] --> Shell
    Settings --> Preview
    Settings --> NativeSettings["新增 Rust SettingsStore"]
```

新增服务不直接写 DOM 文档正文或源文件。ExternalUpdateCoordinator 决定更新时机，TextSession 持有磁盘基线，BufferStore 做同步版本比较，RendererHost/TextPreviewHost 管理展示产物，Broker 执行文件权限验证。

## 3. 改造地图

| 层 | 现有入口 | 新增/改造职责 |
| --- | --- | --- |
| 启动 | `src/main.ts`、`src-tauri/src/main.rs` | 设置首屏、迁移就绪、系统事件队列、最终活动绑定 |
| 文档状态 | `src/app/document-store.ts`、`src/domain/document.ts` | 顺序版本/索引与选择器；保留 SessionSnapshot v2 的外部形状 |
| 读写协调 | `text-session.ts`、`leave-coordinator.ts`、`save-coordinator.ts` | 自动重载准备/提交、输入竞态及原子替换后的显式冲突 |
| 更新 | 新 `src/app/external-update-coordinator.ts`、`src/native/active-document-client.ts` | 单活动绑定、核对循环、stale/conflict 状态 |
| 原生 | 新 `src-tauri/src/active_watch.rs`、`settings.rs`、`migration.rs` | 原生监视、有界版本探测、原子设置/迁移恢复 |
| 界面 | `src/ui/shell.ts`、`sidebar-drag.ts`、`reading-workspace.ts` | 抽取大纲/虚拟列表、焦点入口、逻辑拖放、分栏策略 |
| 设置 | 新 `src/settings/`、`src/i18n/`、`src/ui/settings-dialog.ts` | 同源消息、主题、偏好提交与菜单适配 |
| 回归 | `tests/fixtures/preview-regressions/`、`tests/acceptance/performance/` | 原件门禁、规模数据和实测归属 |

模块名为本设计建议；实施可在相同职责下调整文件名，但必须同步契约和全部引用。现有 broker、资源 fd、存活行 DOM 和保存预约修复需逐项保留。

## 4. 状态所有权与一致性

| 状态 | 唯一所有者 | 生命周期 |
| --- | --- | --- |
| 文件分组/顺序/活动项/阅读位置 | DocumentStore | 会话持久化 |
| 文本、BOM/EOL、dirty、撤销 | BufferStore | 当前进程；草稿保护后退出 |
| 原生磁盘基线、读/保存租约 | Broker + TextSession | token/文档登记所有权 |
| watcher 和最新事件序号 | ActiveFileWatchService | 唯一活动绑定 |
| 待处理外部版本/更新状态 | ExternalUpdateCoordinator | 当前绑定；文档切换清理任务 |
| 树展开、键盘焦点、精确当前标题 | OutlineController | 主应用按文档进程内；扩展按 requestId |
| theme/locale/split | SettingsStore + SettingsService | 独立 schema v1 |
| 解析结果/图形/Blob/frame | 各 Host/Adapter | generation + revision，可取消可释放 |

UI 读快照而不创建第二份可写正文。编辑 revision、磁盘 revision、设置 revision 和活动 epoch 各司其职，不能互相代替；完整契约见 [03](03-domain-settings-and-contracts.md)。

## 5. 启动顺序

图 D03-03：冷启动与系统打开优先级。

```mermaid
sequenceDiagram
    participant OS as 系统
    participant N as Rust 启动层
    participant M as MigrationService
    participant UI as 前端启动层
    participant S as SessionStore
    participant Q as OpenEventQueue
    participant W as 活动更新协调器
    OS->>N: 启动并投递文件事件
    N->>Q: 先排队 不丢事件
    N->>M: 检查新状态和未完成迁移
    M-->>N: 就绪或需要恢复选择
    UI->>N: 读取启动设置
    N-->>UI: 配色 语言 分栏 偏好 revision
    UI->>UI: 首次可见前应用主题和语言
    UI->>S: 恢复会话元数据和活动项
    S-->>UI: 显式顺序与重新签发的文件引用
    UI->>Q: 消费并确认待打开批次
    Q-->>UI: 最终活动文档
    UI->>W: 绑定最终活动身份
    W->>N: 建立监视后做首次核对
    N-->>UI: 稳定磁盘快照
    UI->>UI: 提交正文和当前版本
```

应用不在启动期间逐份渲染后台文档。首次活动读取与 watcher 核对共用任务/摘要，不能重复读两次才显示；系统打开意图到达后废止旧恢复任务，不让旧活动项回写选择。

## 6. 并发与取消

原生 IO 在工作线程执行，不持有全局 Broker 锁做长时间读盘；每次读取和保存保留独立所有权。前端每活动绑定最多一个更新准备任务和一个待核对标志，取消通过 AbortSignal/epoch 传递。

对同一文档的保存、基线转移、重载提交通过 TextSession 生命周期通道协调。只在提交临界段短暂拒绝输入/嵌套生命周期操作；等待磁盘/worker 期间不能锁死 UI。完整旧内容在新产物成功提交前继续可读，失败标旧并保留诊断。

## 7. 架构出口

所有新服务必须能以伪桥接验证，但还要运行真实 Rust/Swift/安装链路；单元测试中绕过网络/授权/保存锁的替身不能成为发布证据。任务 T03-001/002 冻结所有权和接口，T03-039–046 核实规模、正确性与分发。
