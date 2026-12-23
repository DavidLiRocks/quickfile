# 03 IPC 与分享事务

## 1. 发现与上下文

菜单每次打开生成新的 `scanId`。原生按编译时目标表并行进行本机检测，限制并发及单目标等待时间。前端只接收当前 `scanId` 的回包。关菜单取消等待，下一次开启直接启动新扫描。对「确定未安装」「已安装但受限」「检测失败」给出不同结果。检查部分失败时保留已识别的目标，并显示重试入口。发现命令只接收扫描标识，只返回目标身份与能力。

同步冻结 `ShareContext`，包括 `documentId`、`registrationId`、用于显示的文件名、入口类型、可选选区文字，以及用于提示的编辑脏状态。活动代次和挂载身份用于采集时校验。确认时按冻结的登记所有权定位文件，允许当前活动文件已切换。发送框中的用户输入通过单独的 `message` 字段保留。适配器需要单个正文时，将选区和用户消息格式化为可分辨的片段，保留原有换行与缩进。

## 2. 调用契约

以下为拟定名称。Rust 与 TypeScript 共用用例夹具校验字段、数字版本、枚举、最大载荷和失败结构。注册见 [原生命令入口](../../../src-tauri/src/main.rs) · [命令构建清单](../../../src-tauri/build.rs)。

| 命令 | 请求 | 响应与约束 |
| --- | --- | --- |
| `discover_share_targets` | `scanId` | 返回当轮已识别目标和检测失败摘要。每个目标含固定 `targetId`、能力及对应原因码。 |
| `prepare_share` | `targetId`、`documentId`、`registrationId` | 核对登记、探测目标，返回短期 `planId`、当前可用动作、失败原因和适用限额。前端据此渲染按钮。预检阶段不拉起目标、创建附件或传递分享内容。 |
| `submit_share` | `planId`、`operationId`、`action`、`message`、可选 `selection`。后台动作另带 `preferenceRevision`。 | 重新校验动作、登记、目标身份及后台偏好，提交后返回带 `operationId` 的状态。 |
| `get_share_status` | `operationId` | 只读取或通过目标进行无副作用查询。状态未知时不重新派发。 |
| `share_open_wechat_settings` | 空对象 | 仅主窗口可用。打开 macOS 扩展设置，不接收路径或链接，不更改共享开关。 |
| `share_wechat_service_available` | 空对象 | 仅主窗口可用。返回微信共享服务是否可见的布尔值，不读取文件。 |
| `read_share_preferences` | 无 | 返回 `{schemaVersion: 1, revision, executeImmediately}`，文件缺失时为修订 `0` 和 `true`。 |
| `write_share_preferences` | `operationId`、`expectedRevision`、`executeImmediately` | 返回实际提交的偏好和修订。并发写入使用比较修订，读回后重试冲突。 |

操作枚举固定为 `message_compose`、`agent_draft` 和 `agent_run`。能力包含各动作是否可用、可选的项目草稿支持及回执类型。原生计划绑定调用窗口、文件登记归属、候选应用身份和允许动作，失效后重新预检。后端限制选区和消息的 UTF-8 字节数，初始接口预算各 64 KiB，适配器可用更低的已验证限额。按实际编码结果检查目标总长度，超限返回字段信息，前端保留内容供修改。IPC 请求只接受表中列出的字段。路径、可执行文件、进程参数、URL 和输入编码由原生适配器生成。

## 3. 附件、结果与项目上下文

1. 预检登记中的源文件。确认时，参照现有登记归属校验，通过 `native_fs` 打开授权父目录内的文件，核对登记与打开句柄的身份、读权限和版本。应用内正常保存导致原子替换时，使用既有保存链更新后的登记信息。未知替换、符号链接改向或目录身份改变时提示重新发起分享。 [登记实现](../../../src-tauri/src/registry.rs) · [文件身份实现](../../../src-tauri/src/native_fs.rs)
2. Message 附件取确认时可读取的已保存版本。走现有不可变快照的版本核对和大小限制。需路径的适配器读取原生私有暂存目录内的文件副本，保留原文件名与扩展名，路径由原生生成。可信接口可消费固定句柄或已验证的传输对象时直接交接。文件被其他进程改写而无法取得一致版本时返回可重试错误。 [不可变快照](../../../src-tauri/src/immutable_snapshot.rs)
3. Agent 的确认先登记同文件队列。出队时获取当前已保存字节及基线，构造隔离文件副本和产物位置。CLI 与桌面接口只接收当次任务的文件引用、消息、选区及经过验证的项目上下文。
4. 已复制给 Message 目标的附件在得到消费确认后清理。需要延后读取时由带时间上限的租约保留，时长与读回语义由对应探针确定。记录可回收资源的标识及过期时间，启动清理仅触及 QuickFile 自有目录。提交前失败或取消时立即释放，活跃交接期间禁止提前删除。超过预算时提示用户，已存在的交接按原租约处理。

5. QuickFile 接管结果文件。有效且基线一致的结果进入现有保存事务，先将旧内容归档，再更新源文件。磁盘变化、有草稿或提交结果不明时暂停处理。 [结果与历史事务](07-agent-results-and-history.md)

### D050-05 发现与提交时序

```mermaid
sequenceDiagram
    actor User as 用户
    participant UI as 主窗口分享协调器
    participant Service as Rust 分享服务
    participant File as 文件登记与磁盘读取
    participant Target as 目标适配器
    User->>UI: 从顶栏或选区打开
    UI->>UI: 冻结文件登记与选区
    UI->>Service: discover_share_targets
    Service->>Target: 检查本机安装及能力
    Target-->>Service: 本轮发现结果
    Service-->>UI: 当前 scanId 的目标
    User->>UI: 选择目标
    UI->>Service: prepare_share
    Service-->>UI: planId 与可用动作
    opt 使用发送框的目标
        User->>UI: 编辑消息并确认当前动作
    end
    UI->>Service: submit_share
    Service->>File: 复核原登记和磁盘文件
    File-->>Service: 与当前登记匹配的已保存文件副本
    alt 预检通过
        Service->>Target: 飞书、微信和 Teams 仅传文件，其他目标按能力传文件、选区与消息
        Target-->>Service: 明确回执或接收结果待确认
    else 预检失败
        Service->>Service: 释放暂存资源
    end
    Service-->>UI: 返回当前 operationId 的状态
```

## 4. 派发及回执

### D050-06 提交状态机

```mermaid
stateDiagram-v2
    [*] --> Preparing: 点选可用的飞书、微信或 Teams
    [*] --> Draft: 其他目标
    Draft --> Closed: 取消发送框
    Draft --> Preparing: 确认当前动作
    Preparing --> Rejected: 预检失败且尚未交接
    Preparing --> Dispatching: 取得唯一派发权
    Dispatching --> Rejected: 目标明确拒绝且确认未接收
    Dispatching --> HandedOff: 已备好其他目标的附件或打开分享、撰写或草稿
    Dispatching --> AwaitingAttachment: 飞书文件卡片已就绪
    AwaitingAttachment --> HandedOff: 确认框内文件名和操作匹配
    AwaitingAttachment --> Unknown: 无法核对附件或卡片已关闭
    Dispatching --> Accepted: 任务已被接收
    Dispatching --> Sent: 已取得发送回执
    Dispatching --> Unknown: 超时或回执丢失
    Unknown --> Accepted: 查到任务接收回执
    Unknown --> HandedOff: 查到撰写交接回执
    Unknown --> Sent: 查到发送回执
    Unknown --> Rejected: 确认可安全重试
    Accepted --> Finished: 取得执行完成结果
    Accepted --> ExecutionFailed: 取得执行失败结果
    Rejected --> Draft: 保留输入供用户处理
```

同一次确认生成一个 `operationId`，持同一 ID 和内容的请求读取正在进行或已完成的回执，ID 对应内容不一致时拒绝。Rust 在任何外部调用前原子占用操作身份。同一发送框提交中停用主按钮。偏好变更与后台动作在原生端以已提交修订和事务占用顺序判定，已占用的任务按其确认动作完成。

每个 `planId` 最多关联一次派发。可安全重试时为同一草稿重新预检并生成新计划，避免超时和迟到请求复用原计划。计划和回执分别限量，过期计划一律拒绝提交。回执只保存区分请求所需的摘要和有限的结果字段，完整消息交接后的清理随事务生命周期执行。活跃操作保留其回执，容量不足时暂停接收新操作，防止为了腾出空间而失去防重依据。

`awaitingAttachment` 表示飞书卡片已接手。此时菜单收起，原操作可读取本地回执。`handedOff` 表示已识别飞书附件确认框，或其他目标已打开文件分享、撰写界面或草稿，`accepted` 表示后台任务已接收，`sent` 表示消息已发送。创建子进程只能证明启动，接收和执行完成各需目标适配器定义的独立回执。调用可能已产生副作用而结果不明时返回 `unknown`，保留输入和操作 ID，仅查询状态。只有明确未交接可用新操作重试，已接收后执行失败仍保留原回执。进程退出后不自动重放。 [产品验收](../../specs/0.5.0/acceptance.md#6-取消与失败)

| 失败情形 | 处理 |
| --- | --- |
| 文件丢失、不可读或登记已变 | 保留草稿并提示文件原因。重新打开文件后由用户新建分享。 |
| 适配器不可用、登录失效、安装变更 | 提示预检原因或目标明确拒绝。刷新同一目标，保留内容。 |
| 后台偏好修订过期 | 刷新偏好和主按钮，请用户确认当前动作。 |
| 回执不明、提交超时 | 显示待确认。可查询时按同一 ID 查询。 |

日志与诊断仅记录目标 ID、动作、状态、错误分类和耗时。文档路径、选区和消息不进入日志、共享设置或会话快照。主进程只接受主窗口可用的受限动作。每个平台适配器自行构造系统调用及参数，CLI 使用已解析可执行文件、固定参数与其支持的结构化输入，保持目标默认权限和正常鉴权。 [平台执行模型](04-platform-adapters.md#1-平台发现与执行模型)

## 5. M1 集成接口

#82、#83 和目标适配器以 [Rust 契约](../../../src-tauri/src/share/contracts.rs)、[TypeScript 契约](../../../src/contracts/v05-share.ts) 和 [共享夹具](../../../tests/fixtures/v05/share-handoff.json) 为准。偏好读写由 #81 提供。

- 四个分享命令只允许主 WebView 调用。请求套在 `{request: …}` 中，字段按上表定义。扫描、登记、计划和操作 ID 为小写 UUID v4，文档 ID 为 Broker 的小写 SHA-256。四类响应都带数字 `schemaVersion: 1`。`selection` 省略时表示无选区。空消息可与文件一起提交，正文及选区各以 UTF-8 字节计量。`agent_run` 必须带安全整数 `preferenceRevision`，草稿与 Message 请求省略该字段。
- 飞书、微信和 Teams 的菜单项直接触发预检，预检通过后沿用 `message_compose`，`messageBytes` 和 `selectionBytes` 均为 0。请求传入空字符串 `message`，省略 `selection`。回执为 `handoff`，不提供发送结果查询。
- 飞书和 Teams 使用 `NSWorkspace` 打开已核验的客户端，核对启动回调中的应用路径。Teams 的 `handedOff` 表示文件卡片已就绪。用户拖动时，`NSDraggingItem` 以暂存文件 URL 为唯一数据源，仅允许向其他应用拷贝。落点由用户决定，QuickFile 无法限定目标会话。Teams 在前台打开，不使用系统通用剪贴板。
- 打开飞书前只记录剪贴板代数。未获授权时，激活后自动将暂存文件 URL 复制到本机剪贴板，供用户粘贴。已有授权时推迟到新会话的空输入框就绪后才写入。启动或搜索期间剪贴板发生变化时跳过写入。复制失败不影响拖拽。激活后向同一客户端发送固定的 `feishu://applink.feishu.cn/client/search/open`，不传搜索词、文件信息或收件人。搜索面板未打开时仍可手动选择会话。
- 仅点击「允许自动粘贴…」时请求 macOS 辅助功能权限。手动粘贴提示进入等待授权状态后，最多等待 90 秒。仅当剪贴板未变、卡片仍在、权限生效且飞书回到前台，才继续等待用户选择其他会话。若搜索已打开，须从唯一的常规窗口识别原输入框，不重复打开搜索。
- 已有权限时，只针对已核验的飞书进程，先定位原窗口的聊天编辑器，再打开搜索，最多等待 45 秒。须识别出从搜索切换到原窗口中的另一个空白编辑器。搜索关闭时，旧的空输入框可能短暂恢复焦点。最多等 400 毫秒，始终不向旧输入框自动粘贴。焦点停在页面布局上时，最多允许 1.5 秒的空档。若 400 毫秒后新输入框已经显示，确认它与原输入框不同、为空、处于原窗口且未被遮挡后，尝试通过 `AXFocused` 聚焦该控件。重新读取实际焦点，只有同一个新输入框获得焦点时才继续。若未发出粘贴命令，可由用户点击「放入当前会话」明确选择当前聚焦的输入框，跳过搜索和新旧编辑器比较。
- 两种方式都要检查输入框、前台进程、剪贴板代数和卡片有效性。占位文字被计入字符数时，须同时匹配已验证的控件结构、起点空选区和禁用的发送按钮。目标符合条件时在主线程复制暂存文件，登记副本保留时间，再次核对焦点、输入框、剪贴板代数和权限。仅在客户端的 `paste:` 菜单项可用时调用一次。关闭卡片或发起拖拽会撤销尚在等待的自动粘贴。不会模拟按键、读取聊天正文或点击发送。
- 调用后最多等待约 4 秒，仅在同一弹窗内找到完整文件名和独立的中英文发送与取消按钮时记为 `handedOff` 并收起卡片。读取辅助功能焦点，必要时从原窗口中心查找弹窗控件，不截图、不按坐标点击。已存在同名弹窗、结果不明或在核对前关闭卡片时回执为 `unknown`，不自动重试。手动快捷键提示约 15 秒后收起，不推断发送结果。
- 若在粘贴前丢失剪贴板所有权，撤销自动操作，保留新内容。只有用户明确点「放入当前会话」且飞书仍在前台才重新写入暂存文件并继续同一次交接。最初复制失败也可使用这个入口。
- 关闭、替换或闲置满 15 分钟时释放卡片，正在拖动时等本次拖动结束。飞书复制后和任一客户端接受拖放后，分别从该次操作起保留文件 15 分钟。两个操作共用一份副本，计入最多 16 份的限制。剪贴板到期或退出时只清空 `changeCount` 仍对应本次写入的内容。退出时清理全部副本。两个客户端均不向 QuickFile 回报发送和取消。
- 微信共享扩展不可用时返回 `WECHAT_SHARING_UNAVAILABLE`。用户打开系统设置后，菜单在窗口重新获得焦点时刷新。若焦点未变化，最多两分钟内每 1.5 秒检查一次微信共享服务。可见后刷新目标能力，关闭菜单、切换文档或重新扫描时停止检测。私有文件副本由主线程独立持有，在分享结束、取消或应用退出时清理。缺少系统回调时最长保留 15 分钟。
- #82 在发现结果中按 `targetId` 识别目标。Message 为 `feishu`、`wechat`、`dingtalk`、`teams`、`slack`，Agents 为 `claude_code`、`codex`、`workbuddy`、`pi`。已安装项进入 `targets`，受限动作在 `actions[].support.reason` 解释，探测失败在 `failures` 给出目标和原因，未安装项省略。每个目标仅注册一个编译时适配器，用它归并安装变体。
- #83 可用 [`createShareClient`](../../../src/native/share-client.ts) 的 `discover`、`prepare`、`submit` 和 `getStatus`。关闭菜单可取消前端等待，原生探测仍受并发和截止时间限制。用 `plan.target.actions` 渲染可用动作。若失败带 `PAYLOAD_TOO_LARGE`，`field` 为 `message`、`selection` 或 `encoded`，`limitBytes` 为适用上限。保留发送框原文，明确拒绝后用新计划和操作 ID 重试。若提交回复中断、无效或状态为 `unknown`，保留原 ID 并用 `getStatus` 查询。若查无回执或原生进程重启，结果仍待用户确认。
- 原生 [`ShareAdapter`](../../../src-tauri/src/share/adapter.rs) 的 `probe` 产生仅在原生端流转的安装身份与能力。它的安装摘要覆盖实际候选身份、版本和接入路线。`encode` 接收分别保留的用户消息、选区及当前动作资源，返回实际目标编码及字节计数。检测和编码阶段只能进行本地无副作用准备。派发前适配器须以同一候选校验实际系统入口。只有 `dispatch` 可启动交接，`poll` 按原安装身份和操作 ID 查询已有结果。无法证明未交接时返回 `Unknown`。共享编码入口不接收任何前端路径、URL 或进程参数。
- Message 的 `MessageAttachment` 提供原始文件名、长度及至多 1 MiB 的只读范围访问，内容为确认时已保存的原始字节。活动派发持有附件至适配器返回，包括界面等待超时后仍活动的调用。仅消费快照的适配器可复制或流式读取；需要命名暂存或延迟读取的适配器应根据 #79 验证的消费时点实现限时租约和清理。两种 Agent 动作从任务目录消费副本，产物完成后由 QuickFile 保存。 [任务与回收协议](07-agent-results-and-history.md#2-同文件任务和产物收取)
- `RunPreference` 接入 #81 的 `SettingsStore::with_share_preferences`。回调在持有设置锁时核对已提交修订、启用状态并占用派发权，退出后才调用适配器。无法读取有效偏好时返回 `PREFERENCE_UNAVAILABLE`，修订过期或关闭时返回 `PREFERENCE_CHANGED`。发送框刷新 #81 的快照后由用户重新确认。
- 初始服务预算为最多四个并发探测、单探测一秒，派发响应窗口十秒，查询响应窗口两秒。每进程最多 64 个两分钟计划，最多 256 个回执。终态保留十五分钟，活跃和结果未知的回执不会为腾出预算而淘汰。目标适配器在 #79 验证后设定自身更严格的限制。
