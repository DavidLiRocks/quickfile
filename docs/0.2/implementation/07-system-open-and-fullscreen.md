# 07 系统文件打开与渲染结果全屏

对齐日期：2026-12-02。当前实现为 `src/app/system-open-coordinator.ts`、`src/app/reading-fullscreen.ts`、`src/app/fullscreen-coordinator.ts` 和原生 `native02.rs`。

## 1. 文件关联与发布配置

以 spec 类型矩阵为唯一清单，原生注册、选择器、前端路由和安装包关联从同一 manifest 生成或交叉校验。已在 `src-tauri/tauri.conf.json` 的 bundle 文件关联配置中声明扩展名、名称、角色和平台类型，构建脚本按统一清单检查。

- PDF 声明阅读角色，可编辑文本声明编辑能力；不改变用户默认应用或自动接管 HTML/代码关联。
- `.py`、`.js` 等只作为文档输入，不作为程序执行。README/LICENSE/.env/.gitignore 的准确特殊名称支持选择器/拖放，不声称系统按文件名提供关联。
- macOS 冷启动/热启动使用平台打开文件事件；不能只读取启动参数。Dock 文件拖入与“打开方式”必须走同一入口。
- 默认单窗口，已有实例前置主窗口。由原生事件与前端可确认队列处理；默认发布不包含测试驱动，不重复转发同一事件。

## 2. 原生可确认事件队列

现有 Drop 使用一次性 claim；系统打开扩展为可列举、可确认的队列，避免前端监听尚未建立时丢事件，或处理后 ACK 丢失造成重复登记。

```ts
interface OpenEventEnvelope {
  eventId: string;
  sequence: number;
  origin: 'system' | 'drop';
  batch: RegistrationBatch;
}
```

已实现 `list_pending_open_events`、`ack_open_event` 与 `fast-file:open-events-available` 唤醒事件。前端收到唤醒后 drain 队列，不能把唤醒 payload 当作唯一事实来源。

原生接收路径后生成事件 ID 和单调序号，异步规范化/登记完成仍按接收序号交付。队列持有登记引用，Controller 从完整 OpenAcceptance 的 latestRegistrations 映射每项最新 owner，保留 inputIndex/加入顺序。只有基线所有权转移已确认后才 ACK；恢复会话不得覆盖队列当前 owner。失败/取消释放未转交引用，避免迟到清理误释放重开文件。

同一事件未 ACK 时可重复返回，前端按 eventId 保留进程内已处理集合：重复交付只重发 ACK，不重复激活或替换 registrationId。跨进程不承诺 exactly-once；若进程中断由系统再次发送，仍通过规范化身份去重，不清空已有草稿。

队列设置明确内存上限，初始最多 128 个事件、每事件 256 个路径；超限作为应用级失败摘要，不静默丢弃。此为防止异常批次耗尽资源的实施初值，修改需同步样本与记录。

## 3. 冷启动、恢复与用户意图优先级

```mermaid
sequenceDiagram
    participant OS as Finder
    participant N as 原生 OpenEventQueue
    participant C as Controller
    participant S as SessionStore
    participant D as DocumentStore
    OS->>N: 打开文件批次（前端尚未就绪）
    N->>N: 分配事件序号并登记，保留队列
    C->>N: 建立监听
    C->>S: 恢复/迁移会话
    S-->>C: 合法 v2 元数据与失效项
    C->>D: 建立恢复顺序，不启动旧活动正文
    C->>N: list_pending_open_events
    N-->>C: 按序批次
    C->>D: 登记新增/激活已有条目
    C->>N: ack_open_event
    C->>D: 激活最后成功项并加载正文
    Note over C,D: 无有效外部请求时才加载恢复活动项
```

恢复完成标记与 Controller 最新 navigationIntent 共同控制活动项：用户/系统打开已生效后，旧恢复结果和旧读取不能覆盖它。前端就绪包含 schema 验证、迁移、命令监听、Store/BufferStore 初始化，不仅是 DOMContentLoaded。

热启动前置现有窗口，退出窗口最小化状态后处理批次。系统提供输入顺序则保留，没有保证则按接收顺序；最后一个成功登记项激活，即使后续解析失败也保留其错误条目，不擅自切回其他文档。

首次加入的文件，无论冷启动、热启动还是正文链接入口，均从文首／PDF 第 1 页预览并同步大纲；已有文件只激活原条目，顺序/分组/阅读位置/dirty 保留。多文件部分失败汇总一次；全部失败且已有活动文档时保留该文档。所有系统路径只解码一次，只接受本地文件 URL/路径，按 broker 规范化和容量校验，不拼 shell 命令。

## 4. 全屏状态机与快照

```mermaid
stateDiagram-v2
    [*] --> Normal
    Normal --> Preparing: 全屏意图
    Preparing --> Entering: 最新预览可用
    Preparing --> Normal: 失败/取消/文档已变
    Entering --> Fullscreen: 原生确认成功
    Entering --> Normal: 原生失败
    Fullscreen --> Exiting: Escape/退出 icon/窗口操作
    Fullscreen --> Exiting: 打开其他文档或预览完全失效
    Exiting --> Normal: 原生确认退出并恢复布局
    Exiting --> Fullscreen: 退出失败，保留可重试入口
```

临时快照包含 documentId、原视图模式、侧栏/大纲 preferred 状态、有效布局、分栏比例、编辑选区、焦点返回目标和当前预览锚点。不持久化全屏；正常会话保存不得采集全屏中的窗口尺寸/临时隐藏状态覆盖用户偏好。

已使用 `set_reader_fullscreen` / `get_reader_fullscreen_state` IPC 封装原生窗口能力，并产生带 operationId 的状态事件；不要给文档或 iframe 直接调用窗口 API 的权限。原生设置完成后查询实际状态或由平台回调确认，不能只把调用成功等同于系统动画已完成。确认方式和证据见 M4A 实施报告（历史开发记录已归档）。

## 5. 进入、退出与阅读位置

1. Preparing 捕获当前文档/缓冲区版本，由 EditingRuntime.ensurePreview 等待匹配 document/generation/revision 的 readyStamp。若期间内容/文档改变则重新核对；首次失败无可用结果时不进入。
2. 请求系统全屏，成功后应用进入 preview-only 布局，隐藏侧栏、两排顶栏、大纲、EditorView；同一个预览适应新宽度，不创建第二个常驻渲染器。
3. 重测布局并恢复锚点；HTML 保持作者响应式样式，PDF 按模式重算可见页，Markdown 重测块映射。图表放大和选择/检索继续可用。
4. 右上角常驻低透明度浮动退出 icon，hover/focus 加强显示；按钮不占正文布局。
5. 退出前捕获全屏期间的最新预览锚点；系统确认后恢复原模式/宽度/显隐/编辑选区，再把预览定位到该最新锚点。焦点回原入口或有效正文；不恢复成进入时旧滚动位置。
6. 退出失败仍显示可达退出入口与诊断，不停在“外壳隐藏且状态 normal”。重复按钮、Escape、系统回调必须幂等。

## 6. Escape、菜单与外部请求

```mermaid
flowchart TD
    Escape["Escape 到达当前应用"] --> NativeDialog{"系统原生对话框拥有事件？"}
    NativeDialog -->|"是"| System["交由系统处理，返回文档后可退出全屏"]
    NativeDialog -->|"否"| Full{"当前为阅读全屏？"}
    Full -->|"是"| Exit["关闭应用浮层并一次退出全屏"]
    Full -->|"否"| Top["只取消当前拖动/关闭最上层浮层"]
```

普通静态 HTML iframe 焦点下由受控桥接脚本捕获 Escape，发送受限 `EXIT_FULLSCREEN` 意图；父端验证当前 frame、协议、token、generation 和消息形状。PDF、图表或检索浮层拥有焦点时，同一优先级仍生效。只扩充有限动作，不开放任意键盘代码/IPC转发。

现有系统菜单含原生 fullscreen 项。原生菜单动作与渲染结果全屏协调，或在系统状态变化回调中归一化，防止出现系统已全屏但仍显示完整双栏的第二套模式；不能在两条路径各切换一次。命令统一按 operationId 去重。

全屏收到打开其他文档、Cmd/Ctrl+O、关闭当前文件或退出应用时，先完成退出，再把请求交正常命令/离开保护。重复打开当前文件只前置窗口；新文件事件不能覆盖当前未保存缓冲区。进入动画未结束时请求退出，记录后续退出意图，不并发调用互相冲突的窗口操作。

## 7. 验证与平台边界

覆盖 AC02-17–19、43–45、48–49。必须用安装产物验证 Finder 冷/热、Dock、默认关联、重复事件、特殊字符路径、同一 dirty 文件，以及 HTML 焦点中的一次 Escape。安装验证使用测试文件/隔离会话，不改用户真实文件的默认关联作为隐式副作用。

Windows/Linux 尚非 0.2 首个验收目标。可以保留平台条件编译，但配置存在或开发环境启动成功不计平台交付。系统权限/全屏能力无法验证时记录具体环境和失败，不以 CSS 全屏冒充。

## 8. 冷启动维护与当前验收范围

同路径重复登记不得以旧 restore owner 覆盖系统打开队列 owner；恢复失败不先清空有效条目。安装更新采用原位替换，旧同 bundle ID 可启动副本归档 ZIP，避免 LaunchServices 拉起未含修复的备份。ZIP 归档是本机维护操作，不是 release.mjs 自动步骤，历史 receipt 的 app 路径需解压后复核。详见三入口修复与安装记录（历史开发记录已归档）。

最新浏览器产品回归覆盖冷/热/链接及现有条目保留；前一安装构建已有三入口视觉实证。最终 `cc782b86f56b` 已核对安装文件与进程，但没有完成同一构建视觉重验；物理 Finder/Dock/IME/菜单/Escape 和完整安装 AC 仍以实现现状（历史开发记录已归档）的层级限制为准。
