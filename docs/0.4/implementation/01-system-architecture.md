# 01 总体技术架构

## 1. 系统上下文

### D040-01 进程与权限边界

```mermaid
flowchart TB
    User["用户与 Finder"] --> Main["QuickFile 主窗口 WebView"]
    User --> QL["Finder Quick Look 宿主"]
    QL --> Extension["Swift QuickFile 预览扩展"]
    Extension --> Selected["系统授权的当前预览文件"]
    Main -->|"受限 IPC"| Rust["Tauri Rust 主进程"]
    Main --> Pdf["独立 PDF.js Worker"]
    Rust --> Broker["Broker 与只读快照"]
    Broker --> Files["阅读列表已登记文件"]
    Rust --> Grep["系统 grep 子进程"]
    Rust --> Local["现有应用数据目录"]
    Rust --> Workspace["NSWorkspace / Launch Services"]
    Rust -->|"HTTPS 元数据及资产下载"| Release["官方 GitHub Releases"]
    Rust --> App["已安装 app 与嵌入扩展"]
```

主窗口负责交互、列表过滤和更新状态展示。Rust 主进程拥有更新通道、系统默认应用 setter、Broker 读取及 grep 调度。PDF.js 使用独立解析任务，通过限范围读取取得 PDF 快照。结果仍由 grep 判断。Quick Look 扩展继续使用自己的读取权限和收件箱。GitHub 请求由更新器发起，正文、路径、搜索词和系统绑定状态保留在本机。 [相关规格](../../specs/0.4.0/architecture.md)

macOS 主窗口与其中的文档预览使用 Tauri/Wry 的系统 WKWebView。Quick Look 使用 WKWebView 渲染 Markdown，使用系统 PDFKit 渲染 PDF。系统默认浏览器仅用于用户主动打开的外部网页链接。

## 2. 组件与改造入口

### D040-02 主应用组件

```mermaid
flowchart LR
    Shell["AppShell 与快捷键"] --> Search["列表搜索协调器"]
    Search -->|"范围快照"| Store["DocumentStore"]
    Search -->|"可见 ID 投影"| List["SidebarListModel"]
    Search <--> Jobs["原生搜索任务"]
    Jobs --> Broker["Broker / grep"]
    Search <--> PDF["PDF.js 文本提取"]
    Settings["SettingsDialog"] --> Assoc["绑定命令"]
    Assoc --> OS["启动服务与系统回读"]
    Settings --> Pref["SettingsStore"]
    Settings --> Recent["最近生成目录配置"]
    Shell --> RecentFiles["最近生成与按路径打开"]
    RecentFiles --> Recent
    RecentFiles --> Broker
    Pref --> Updater["原生更新协调器"]
    Menu["检查更新菜单与提示"] <--> Updater
    Updater --> Gate["CloseGate"]
    Gate <--> Guard["AppController 关闭流程"]
    Guard --> Persist["LeaveCoordinator 与会话存储"]
```

| 区域 | 现有入口 | 建议改造 |
| --- | --- | --- |
| 初始化、菜单和退出 | `src/main.ts`、`src/app/controller.ts`、`src-tauri/src/main.rs` | 连接后台检查、手动检查命令和更新退出意图。保留正常工作区初始化路径 |
| 设置 | `src/settings/dialog.ts`、`src/settings/service.ts`、原生 `settings.rs` / `settings_commands.rs` | 增加标签页、自动更新偏好和关联视图。复用偏好写入确认与设置模态行为 |
| 更新 | Tauri 打包配置、`scripts/release.mjs`、`scripts/verify-release-install.mjs` | 新增原生 updater 协调及 macOS 安装事务。同构建打包、签名和清单切换 |
| 文件绑定 | `src-tauri/src/platform_associations.rs`、`src/domain/file-types.json`、`scripts/install-macos.sh` | 枚举 UTType、选择 handler、发起系统请求及回读。迁移安装器入口 |
| 侧栏 | `src/ui/shell.ts`、`sidebar-list-model.ts`、`sidebar-drag.ts`、`src/app/document-store.ts` | 搜索框、过滤投影、取消与键盘导航。点击和 Enter 走已有激活入口 |
| 最近生成与目录设置 | `src/ui/recent-generated-dialog.ts`、`src/settings/recent-folders-panel.ts`、`src-tauri/src/recent_generated.rs` | 保存多个用户选定目录，按需扫描并确认候选身份。按路径打开同样进入批量登记 |
| 搜索任务 | 原生 `broker.rs` / `registry.rs` / `text_read.rs` / `immutable_snapshot.rs`，`src/renderers/pdf/` | 新增只读查询任务、grep 调度和短期 PDF 范围读取，抽取现有页文本遍历逻辑 |
| 权限和文案 | `src-tauri/build.rs`、`src-tauri/capabilities/main.json`、`src/i18n/messages/` | 登记最小命令集，补全 14 种语言和原生菜单标签 |

## 3. 初始化与退出顺序

1. Rust 检查正式应用身份，协调未完成的安装事务。启动仍经过既有数据目录迁移。会话、设置、Broker 和系统打开队列就绪后恢复主窗口。
2. 会话恢复提交后，主窗口可立即交互，后台更新检查异步调度。文件绑定只在打开相应标签页时读取。列表搜索首次有有效查询后才建立任务。
3. 关闭通道将普通退出、已就绪更新后退出和更新后重启映射到同一个关闭请求。关闭期间取消搜索并回收读取资源，保存和会话提交继续通过现有流程。安装授权只从通过关闭屏障的原生请求派生。
4. 以原生打开队列为准核对关闭准备检查。进入安装临界区前出现新的打开意图时，延期更新并按现有流程处理。进入临界区后，若旧进程仍收到系统打开事件，为该安装事务暂存已由 Finder 交付的打开意图，启动后走现有批量打开及确认流程，交付后清理。验收覆盖 Finder 在替换前后打开文件的实际时序。 [更新退出协议](03-app-updater.md#4-退出与安装的交接)

## 4. 状态归属

| 状态 | 唯一写入方 | 消费方 |
| --- | --- | --- |
| 文档成员、分组、阅读位置 | DocumentStore 与既有会话写入链 | 侧栏和搜索范围 |
| 查询词、命中集合、搜索焦点 | 本窗口列表搜索协调器 | 过滤后的列表与状态提示 |
| 已保存源文与读取授权 | 文件系统、Broker | 已登记的搜索任务 |
| 最终默认打开应用 | macOS | 文件绑定设置页 |
| 最近生成目录、候选文件 ID | 原生目录配置及本轮扫描 | 监控文件夹设置、最近生成对话框 |
| 自动更新偏好、下载和安装事务 | 原生设置服务与更新器 | 菜单、设置、关闭流程 |

文件监视仍由现有 ExternalUpdateCoordinator 管理活动文档。版本更新使用独立菜单和状态模型，列表搜索通过现有保存确认及已收到的磁盘更新事件刷新匹配。 [状态与接口](02-state-and-contracts.md)
