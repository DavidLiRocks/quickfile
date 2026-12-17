# 07 Agent 文件交接、结果保存及历史

## 1. 所有权和组件

```mermaid
flowchart LR
    W["主窗口发送框和任务状态"] --> Q["按源路径串行的任务队列"]
    Q --> B["Broker 校验登记并读取当前磁盘版本"]
    B --> T["独立任务目录 · 文件副本及输出位置"]
    T --> A["本地 Agent"]
    A --> R["具体任务的结果文件"]
    R --> V["结果核对和源版本比较"]
    V --> S["Broker 保存事务"]
    E["手动编辑或历史预览后保存"] --> S
    S --> H["私有 .history / 路径 UUID / 编号版本"]
    S --> F["源文件"]
    F --> P["活动预览和会话基线"]
    H --> M["历史菜单"]
    M --> E
```

源绝对路径留在本机 QuickFile 的授权文档登记中。使用同路径稳定键关联队列及历史，登记令牌仍用于证明当前窗口的访问权限。任务目录只包含该次交接的文件副本和受控产物。CLI 的工作目录、附件或任务内引用、消息和选区由适配器构造。项目上下文只有在经过验证且交接无需披露源文件位置时启用。

| 所有者 | 数据 |
| --- | --- |
| 主窗口应用级协调器 | 按文档的确认顺序、操作 ID、选区和用户输入、待应用产物状态。发送框关闭后仍在窗口进程内跟踪。 |
| 原生 Agent 适配器 | 目标身份、任务目录、输入文件、结果令牌、厂商接收和终态。 |
| Broker | 登记、磁盘基线、编辑事务、已验证文件结果的发布。 |
| 历史存储 | 路径 UUID、编号、保存时间、原始文件字节及已归档的操作 ID。 |

## 2. 同文件任务和产物收取

```mermaid
sequenceDiagram
    actor U as 用户
    participant Q as QuickFile 队列
    participant B as Broker
    participant A as Agent
    U->>Q: 确认任务 A 并输入任务 B
    Q->>B: A 出队时读最新保存版本和基线
    Q->>A: 文件副本 A、选区、消息及结果文件约定
    A-->>Q: 终态与任务结果
    Q->>B: 核对基线并保存 A 的结果
    B->>B: 持久归档旧字节后发布新文件
    B-->>Q: 已保存
    Q->>B: B 出队时读取 A 已更新的文件
    Q->>A: 文件副本 B、选区和消息
```

```mermaid
stateDiagram-v2
    [*] --> Queued
    Queued --> Preparing: 同路径前序已结算
    Queued --> Cancelled: 用户取消
    Preparing --> AwaitingReceipt: 提交不明
    Preparing --> Running: 后台接收
    Preparing --> AwaitingFile: 草稿已交接
    Preparing --> Failed: 明确未交接
    Running --> AwaitingReceipt: 回执不明
    AwaitingReceipt --> Running: 查询已接收
    AwaitingReceipt --> Validating: 查询到结果
    AwaitingReceipt --> Failed: 明确失败
    Running --> Validating: Agent 完成
    AwaitingFile --> Validating: 收到或导入产物
    AwaitingFile --> Cancelled: 用户结束
    Validating --> Applying: 验证结果及基线
    Validating --> Finished: 无变更
    Running --> Failed: 明确失败
    Applying --> AwaitingResolution: 草稿、磁盘冲突或保存未确认
    AwaitingResolution --> Applying: 用户处理后按新授权复核
    AwaitingResolution --> Cancelled: 用户放弃结果
    Applying --> Finished: 确认已保存
```

1. 顶栏及选区入口确认后入队。冻结目标、消息、选区和授权的文档归属。登记操作去重，同源文件 FIFO，不同文件可并行。
2. 出队时复核目标和文档，获取一致的磁盘快照及基线。将字节写入独立任务目录的 `input/`，保留文件名和扩展名。CLI 在任务根目录生成 `result.txt`。附件或任务内文件引用由厂商能力决定。
3. 只消费当前任务关联的产物。限制常规文件、尺寸和编码，使用文件句柄确认目录与目标身份，拒绝符号链接与路径越界。草稿可通过适配器回收，缺少回执时由用户导入结果或结束该项。厂商执行完成和 QuickFile 已保存分别反馈。
4. 源文件版本或 QuickFile 草稿发生变化时保留产物并等待处理。恢复后核对同一操作及当前版本，避免覆盖用户刚保存的内容。保存已提交而回执不明时查询原操作。失败和取消确定后可放行下一任务，下一任务都重新取磁盘字节。
5. 生命周期按应用窗口持有。关闭发送框可继续运行。应用退出时按已有编辑和关闭机制处理正在提交或待处理结果，重启后的文件历史从磁盘读取，旧 Agent 操作不自动重发。

## 3. 历史存储和保存时序

```text
<AppData>/.history/
  <canonical-source-path-uuid>/
    1/
      1.bytes
      metadata.json
    2/
      2.bytes
      metadata.json
```

使用授权路径本机表示生成确定性 UUID，沿用文件登记的路径归一化和平台语义。路径相同而文件身份变化时复用 UUID。原始路径不用于目录名。历史目录受应用私有权限保护，文件自动递增编号。时间记录 UTC 毫秒，界面转换为本地时间。按时间倒序、编号倒序展示。版本在此路径内保留，零变化保存跳过归档。

PDF 打开和外部更新被接受时，Broker 对比最新记录的 SHA-256。内容变化时分块保存完整快照，记录首次观察到该内容的时间。当前快照保留在私有目录，列表中仅以「当前版本」呈现。归档失败不阻止打开原文件。QuickFile 无法补录两次读取之间未观察到的修改。

```mermaid
flowchart TD
    I["手动 / 恢复 / Agent 保存"] --> V["验证当前登记、基线与结果"]
    V --> D{"需要替换磁盘字节"}
    D -->|是| B["同步归档被替换的磁盘字节"]
    D -->|否| N["返回当前版本"]
    B -->|持久写成功| C["复核源身份并用现有原子事务发布"]
    B -->|失败| E["返回失败并保留源文件"]
    C --> L["更新活动基线及预览"]
    C -->|冲突或发布未知| R["保留结果，沿用查询和冲突处理"]
```

归档接在 Broker 的 `commit_transaction` 发布边界内。先完成结果内容、元数据、基线和权限验证，再写旧字节。归档写入使用临时文件、同步和原子发布，按保存操作去重。归档与外部源发布是两个文件系统操作。源发布失败时可保留已核实的原版本或回收对应未提交元数据。任一状态下都保持现有磁盘内容可恢复。源被换入其他内容时重验并提示冲突。平台发布分别复用 Unix 同目录替换和 Windows 已有保存事务。

| IPC | 请求 | 响应 |
| --- | --- | --- |
| `list_document_history` | `request: {documentId, registrationId}` | `{versions: [{version, savedAtMs, byteLength}]}` |
| `read_document_history` | 上表字段及 `version` | `{text}`，使用原生文本读取规则验证历史字节 |
| `begin_document_read` | `documentId`、`generation`，预览 PDF 旧版时附加 `history: {registrationId, version}` | 校验历史快照的长度和摘要，沿用 PDF 分段读取与释放流程，保留原文件的监听基线 |
| `share_agent_read_result` | `request: {resultToken}` | 对应任务校验后的结果文件内容 |
| `share_agent_release_result` | `request: {resultToken}` | 释放对应任务的结果引用和私有目录 |

Agent 提交携带出队时读取的 `sourceBaseVersion`。原生端基于同一登记，将其与实际文件副本的身份及摘要核对。基线失配在交接前返回冲突。完成和草稿回执可提供 `resultToken`，结果读取只对拥有该任务的主窗口开放。

草稿目录和未读结果随待处理任务保留。首次成功读取后，草稿目录立即清理，返回的内容可在回执期限内重复读取。QuickFile 接管结果后保留副本供冲突处理，任务结束时释放对应结果令牌。

Codex CLI 使用默认会话持久化，完成回执携带同一次运行的 `thread.started` UUID。任务列表保留该 UUID。用户点击「在 Codex 中打开」时，主窗口调用 `share_open_codex_chat`，原生层只接受 UUID，并将固定的 `codex://threads/<uuid>` 链接定向到已校验的本机 Codex 桌面应用。 [Codex 本机会话链接](https://learn.chatgpt.com/docs/reference/commands#chats)

IPC 不接受用户提供的历史文件路径。原生端要求主窗口和现行登记，历史版本按同一 UUID 查找。

## 4. 历史菜单和恢复

```text
┌──────────────────── 文件工具栏 ────────────────────┐
│                 …         [保存] [历史版本 ▾]     │
│                                  当前版本         │
│                                  版本 4   1小时前 │
│                                  版本 3     5天前 │
│                                  版本 2   12月2日 │
└───────────────────────────────────────────────────┘
```

打开时重新取列表。首行固定显示「当前版本」，勾选正在查看的版本。键盘支持上下移动、Enter 选择和 Escape 关闭。快速切换版本或文档时仅应用最后一次与当前登记匹配的响应。

保存不足一分钟显示「刚刚」，之后按已过的整分钟、小时或天数显示。满 7 天显示本地短日期，跨年时带年份。将指针悬停在时间上可查看完整的本地日期和时间。

文本切换保留换行符和 BOM，每次切换都可以撤销。直接浏览旧版和切回已保存内容均无需确认。用户修改过文本时沿用草稿保护，保存使用现有快捷键和冲突流程。

PDF 预览沿用原阅读区和翻页工具。旧版在准备完成后替换画面，失败时保留原有内容。选择「当前版本」重新读取磁盘文件。

![PDF 预览版本 2，可直接选择当前版本](diagrams/pdf-version-history.png)
