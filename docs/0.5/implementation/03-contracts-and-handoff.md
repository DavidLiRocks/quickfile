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
| `read_share_preferences` | 无 | 返回 `{schemaVersion: 1, revision, executeImmediately}`，文件缺失时为修订 `0` 和 `true`。 |
| `write_share_preferences` | `operationId`、`expectedRevision`、`executeImmediately` | 返回实际提交的偏好和修订。并发写入使用比较修订，读回后重试冲突。 |

操作枚举固定为 `message_compose`、`agent_draft` 和 `agent_run`。能力包含各动作是否可用、可选的项目草稿支持及回执类型。原生计划绑定调用窗口、文件登记归属、候选应用身份和允许动作，失效后重新预检。后端限制选区和消息的 UTF-8 字节数，初始接口预算各 64 KiB，适配器可用更低的已验证限额。按实际编码结果检查目标总长度，超限返回字段信息，前端保留内容供修改。IPC 请求只接受表中列出的字段。路径、可执行文件、进程参数、URL 和输入编码由原生适配器生成。

## 3. 附件、原文件路径与项目上下文

1. 预检登记中的源文件。确认时，参照现有登记归属校验，通过 `native_fs` 打开授权父目录内的文件，核对登记与打开句柄的身份、读权限和版本。应用内正常保存导致原子替换时，使用既有保存链更新后的登记信息。未知替换、符号链接改向或目录身份改变时提示重新发起分享。 [登记实现](../../../src-tauri/src/registry.rs) · [文件身份实现](../../../src-tauri/src/native_fs.rs)
2. Message 附件取确认时可读取的已保存版本。走现有不可变快照的版本核对和大小限制。需路径的适配器读取原生私有暂存目录内的文件副本，保留原文件名与扩展名，路径由原生生成。可信接口可消费固定句柄或已验证的传输对象时直接交接。文件被其他进程改写而无法取得一致版本时返回可重试错误。 [不可变快照](../../../src-tauri/src/immutable_snapshot.rs)
3. Agent 草稿和后台动作均交接 Broker 从原登记取得的原文件绝对路径。路径作为独立字段或可明确识别的文件引用编码，原样保留平台路径语义，选区与消息独立传入。支持此动作的适配器必须能让 Agent 访问该原路径。仅能导入副本的入口报告能力受限。工作目录及项目归属以原文件位置为依据。只有工作区映射唯一、已验证且符合 Agent 的项目信任范围时才带项目上下文，否则走普通对话。Agent 使用自身已有读写权限。
4. 已复制给 Message 目标的附件在得到消费确认后清理。需要延后读取时由带时间上限的租约保留，时长与读回语义由对应探针确定。记录可回收资源的标识及过期时间，启动清理仅触及 QuickFile 自有目录。提交前失败或取消时立即释放，活跃交接期间禁止提前删除。超过预算时提示用户，已存在的交接按原租约处理。

5. Agent 保存同路径后的磁盘变更由现有活动文档监视处理。复用候选版本核对、同路径原子替换的登记更新、无草稿自动重载和有草稿冲突提示。切回非活动文件时走已有激活核对。任务回执仅用于展示任务状态，刷新由磁盘变更独立触发。 [文件监视与重载](../../0.3/implementation/05-file-watch-and-reload.md)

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
    User->>UI: 选择目标并编辑消息
    UI->>Service: prepare_share
    Service-->>UI: planId 与可用动作
    User->>UI: 确认当前动作
    UI->>Service: submit_share
    Service->>File: 复核原登记和磁盘文件
    File-->>Service: 原路径或 Message 附件快照
    alt 预检通过
        Service->>Target: Message 附件或 Agent 原路径，加选区与消息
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
    [*] --> Draft
    Draft --> Closed: 取消发送框
    Draft --> Preparing: 确认当前动作
    Preparing --> Rejected: 预检失败且尚未交接
    Preparing --> Dispatching: 取得唯一派发权
    Dispatching --> Rejected: 目标明确拒绝且确认未接收
    Dispatching --> HandedOff: 已打开目标撰写或草稿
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

`handedOff` 表示打开撰写界面或草稿，`accepted` 表示后台任务已接收，`sent` 表示消息已发送。创建子进程只能证明启动，接收和执行完成各需目标适配器定义的独立回执。调用可能已产生副作用而结果不明时返回 `unknown`，保留输入和操作 ID，仅查询状态。只有明确未交接可用新操作重试，已接收后执行失败仍保留原回执。进程退出后不自动重放。 [产品验收](../../specs/0.5.0/acceptance.md#5-取消与失败)

| 失败情形 | 处理 |
| --- | --- |
| 文件丢失、不可读或登记已变 | 保留草稿并提示文件原因。重新打开文件后由用户新建分享。 |
| 适配器不可用、登录失效、安装变更 | 提示预检原因或目标明确拒绝。刷新同一目标，保留内容。 |
| 后台偏好修订过期 | 刷新偏好和主按钮，请用户确认当前动作。 |
| 回执不明、提交超时 | 显示待确认。可查询时按同一 ID 查询。 |

日志与诊断仅记录目标 ID、动作、状态、错误分类和耗时。文档路径、选区和消息不进入日志、共享设置或会话快照。主进程只接受主窗口可用的受限动作。每个平台适配器自行构造系统调用及参数，CLI 使用已解析可执行文件、固定参数与其支持的结构化输入，保持目标默认权限和正常鉴权。 [平台执行模型](04-platform-adapters.md#1-平台发现与执行模型)
