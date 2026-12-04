# ChatKit 直连

> 范围：AIW、TypeScript/Python SDK、React Components 与 Console。

ChatKit 直连让浏览器或应用使用公开 SDK 直接访问 AIW。宿主服务只负责验证业务登录态并换取短 Token；对话、会话、流式事件、附件和文件均由 AIW 原生接口处理。React Components 通过共享数据源复用 SDK，开放平台 Console 也走这条链路。

## 会话流程

```mermaid
sequenceDiagram
  participant C as 客户端 SDK
  participant H as 宿主服务
  participant A as AIW
  C->>H: 使用宿主登录态请求短 Token
  H->>A: 使用账号会话或集成管理凭据签发
  A->>A: 确认执行身份与授权范围
  A-->>H: accessToken + expiresAt
  H-->>C: 返回短 Token 回执
  C->>A: 短 Token + REST 请求
  A-->>C: 目录、Thread、Turn、文件
  C->>A: 短 Token + 订阅事件
  A-->>C: 原生 SSE
  Note over C: SDK 输出事件对象React <br/> 经共享数据源渲染
```

有两种签发身份：

- **账号模式**：Console 当前登录成员和当前组织由服务端换取账号短 Token，执行身份保持为该 AIW 成员和租户。浏览器配置 `authMode: "account"`，不传 `integrationId`。
- **第三方模式**：宿主验证自己的业务用户和租户，服务端通过已配置集成映射到 AIW 执行租户和成员，再签发集成短 Token。浏览器配置 `authMode: "integration"` 和获批的 `integrationId`。

宿主向客户端返回 `{ accessToken, expiresAt }`，到期时间为 Unix 毫秒。AIW 原登录 Bearer 和管理 Key 等签发凭据由宿主服务持有；客户端的宿主登录凭据只发送给宿主，访问 AIW 只使用短 Token。

## 接口入口

| 用途 | 入口 |
| --- | --- |
| Console 账号签发 | `POST /api/me/chatkit/token` |
| 第三方集成签发 | `POST /api/integrations/tenants/{tenantId}/chatkit/token` |
| 账号直连前缀 | `/api/chatkit/v1/account` |
| 第三方直连前缀 | `/api/chatkit/v1/{integrationId}` |

直连前缀只开放已声明的目录、会话、回合、时间线、SSE、文件、反馈及下述聊天与 TeamWork 操作。SDK 不探测旧路径、不回退到管理接口，也不把响应中的旧链接当作下一次请求地址。

## 聊天与 TeamWork 权限

第三方集成、Console Playground 和 AIW 前端共用 `ChatKitClient`、`createChatKitDataSource` 与 React Components。两个前缀使用同一套操作契约；账号 Token 按当前登录身份签发，集成 Token 受获批策略限制。使用 SDK 不需要主站专用签发入口，也不能凭客户端类型扩大授权。

TypeScript `client.access.get({ agentId, threadId? })` 直连 `GET /v2/access`，返回当前 Agent/Thread 的模式与可用操作。无 `threadId` 时返回新会话草稿可用的操作。权限投影供组件决定可展示的控件，不是授权凭证；每次实际请求仍检查 Token、用户、租户、Agent、Thread 与对应业务权限。

| 客户端能力 | 专用权限（另须相应基础会话权限） |
| --- | --- |
| `conversation`：Mention 候选、MCP 选择读取与结构化发送 | `conversation:read` / `conversation:write` |
| `history`：旧记录读取与续接 | `history:read` / `history:write`（续接还受服务端配置限制） |
| `queue`：队列读取/订阅、编辑/排序/删除、插话 | `queue:read` / `queue:write` / `queue:steer` |
| `workflows`：候选和调用记录、发起/取消/重试 | `workflow:read` / `workflow:write` |
| `actions`：已授权的 OpenUI 部件动作 | `actions:write` |

React 在续期和身份、Agent、Thread 切换时重新读取权限；同一身份续期保留草稿，不沿用旧权限发起写入。已有会话的模式以服务端为准，只有 TeamWork 会话显示队列。Office 专属操作不在此契约内。

`client.workflows.submit` 可附带 `attachmentIds`、`contextRefs`、`mentions`、`contextDirectives`、`allowedMcpNames` 和 `connectorSelectionVersions`。附件、上下文文件和知识引用还需 `files:read`；引用标签和 MCP 选择还需 `conversation:write`。JSON 正文不能设置或覆盖这些受权选择。修改输入须使用新幂等键；UI Core 的 `WorkflowController` 在受理回执丢失后保留原输入和幂等键。Workflow 独立受理，进度由 `workflows.get` 或 `workflows.list` 读取，不以普通 Turn SSE 为准。

如果宿主入口已从 AIW 取得签名首发凭证，可用该草稿 UUID 作为 `clientThreadId` 创建 Thread，再在第一次 `client.turns.submit` 或 `client.workflows.submit` 时传入 `launchToken`。普通入口不需要该字段，也不能用它给历史会话改绑。凭证绑定用户、租户、Agent 和草稿；它只进请求正文，不应放入 URL、消息、业务元数据或 SDK 持久状态。不明结果先回读，确需重试时按原 Thread、原幂等键和原凭证重试。非 ChatKit 请求不支持该字段。

## 完整流程：调用方与 SDK 配合

调用方在创建客户端时传入 `getAccessToken` 回调。SDK 需要凭据时调用它；回调使用宿主原有登录态访问宿主签发入口，再把回执交给 SDK。SDK 不内置业务登录流程或宿主签发地址。

```mermaid
sequenceDiagram
  participant P as 调用方页面 / Components
  participant C as ChatKitClient
  participant F as 调用方提供的 getAccessToken
  participant H as 宿主服务
  participant A as AIW
  P->>C: agents.list / turns.submit / timeline.watch
  C->>C: 检查内存中的 Token
  opt 首次使用或需要续期
    C->>F: 调用回调，传入取消信号
    F->>H: 使用业务登录态请求短 Token
    H->>A: 使用账号会话或集成管理凭据签发
    A->>A: 确认执行身份与授权范围
    A-->>H: accessToken + expiresAt
    H-->>F: 短 Token 回执
    F-->>C: 返回回执对象
    C->>C: 校验并缓存到内存
  end
  C->>A: Authorization: Bearer 短 Token
  A-->>C: REST 结果 / 原生 SSE
  C-->>P: 资源对象 / TimelineEvent 对象流
```

| 角色 | 职责 |
| --- | --- |
| 调用方页面或应用 | 提供 AIW origin、身份模式、稳定的用户／租户 contextKey 和取 Token 回调；处理登录失效、身份切换及界面提示。 |
| 调用方提供的回调 | 请求宿主接口，携带该宿主所需的 Cookie 或业务 Bearer；解析 JSON，成功返回短 Token 回执，失败抛出 SDK 错误。 |
| ChatKitClient | 决定何时取 Token，合并并发获取、校验与内存缓存回执，并在 AIW 请求中自动加入 Authorization；负责受限的一次过期恢复。 |
| 宿主服务与 AIW | 宿主从已验证的会话确定用户、租户和申请范围；AIW 验证授权并签发。客户端传入的身份字段不能扩大权限。 |

TypeScript 回调契约为：

```ts
type GetAccessToken = ({ signal }: { signal: AbortSignal }) => Promise<{
  accessToken: string;
  expiresAt: number; // Unix 毫秒
}>;
```

下面的 `getHostAccessToken` 是调用方实现的函数，完整实现见[宿主取 Token 回调](../../examples/chatkit/src/host-token.ts)。它向同源 `POST /api/aiw/token` 发送业务登录态，将 SDK 的 `signal` 传给 fetch，返回解析后的回执对象。该路径是宿主入口约定，调用方可替换为自己的接口；Console 还会携带自己的 session scope 头。

```ts
import { ChatKitClient } from "@anos/sdk/chatkit";
import { getHostAccessToken } from "./host-token.js";

const client = new ChatKitClient({
  origin: "https://aiw.example.test",
  authMode: "account",
  contextKey: "<tenant-id>:<user-id>",
  getAccessToken: getHostAccessToken,
}); // 构造时不取 Token

const agents = await client.agents.list(); // 首次请求触发回调
```

第三方模式改为 `authMode: "integration"` 并传入 `integrationId`，回调契约相同。使用 React 时，将该 client 交给 `createChatKitDataSource`；组件调用资源方法时会走同一取 Token 流程。

续期仍调用同一个回调，调用方不需要单独实现刷新接口、给每次请求传 Token 或自行缓存。SDK 在请求时检查剩余有效期，临期才按需获取，不设后台定时续期；明确过期错误也复用该回调恢复。同一身份下保留 client 和 source，用户或租户变化时销毁并重建。

回调失败应保留 `AnosError` 的状态、服务端错误码和重试提示：登录失效由调用方引导重新登录；开通中或暂不可用可通过 session 状态展示，并按 Retry-After 安排显式 `session.retry()`。SDK 不代替调用方完成登录。

Python 使用 `get_access_token(request)`，同步回调直接返回，异步回调可返回 awaitable；回执可为 `ChatKitAccessToken` 或同一 camelCase JSON 字典。回调通过 `request.cancelled` 感知取消，并为自己的宿主请求设置超时，完整示例见 [Python 客户端说明](../../sdks/python/README.md)。

## SDK 会话接口与调用过程

**Thread 是一段可持续多轮的会话，Turn 是一次发送产生的执行回合，Timeline 是会话中的消息和执行事件。** 提交 Turn 与订阅事件分开：每次发送使用普通 HTTP POST，回复通过 fetch 建立的 SSE 订阅接收。当前 Components 按 Thread 持续订阅，多个 Turn 复用该订阅；内部 Run 不单独对应一条 SSE 连接。

`client.session` 管理短 Token 获取和鉴权状态，业务会话由 `client.threads` 管理。

### 主要接口

以下使用 TypeScript 方法名。HTTP 路径统一省略前缀 `P`：账号模式为 `/api/chatkit/v1/account`，第三方模式为 `/api/chatkit/v1/{integrationId}`。例如提交接口完整路径为 `POST /api/chatkit/v1/account/v2/threads/{threadId}/turns`。

| 用途 | SDK 方法与主要参数 | AIW HTTP 接口（加上前缀 P） |
| --- | --- | --- |
| 获取可用 Agent | `client.agents.list()` | `GET /agents` |
| 查询已有会话 | `client.threads.list({ scope: "agent", agentId })` | `GET /agents/{agentId}/threads/page`；`scope: "global"` 使用 `GET /threads/recent/page` |
| 创建会话 | `client.threads.create({ agentId })` | `POST /v2/threads` |
| 读取会话及当前回合 | `client.threads.get({ threadId })` | `GET /v2/threads/{threadId}` |
| 查询当前可选连接器 | `client.conversation.mcpOptions({ threadId, signal })` | `GET /v2/threads/{threadId}/mcp-options` |
| 回读会话已保存的连接器选择 | `client.conversation.mcpSelection({ threadId, signal })` | `GET /v2/threads/{threadId}/mcp-selection` |
| 读取历史与回合过程 | `client.timeline.list({ threadId, view: "summary" })`；指定 `turnId` 和 `view: "full"` 查看回合过程 | 完整视图使用 `GET /v2/threads/{threadId}/timeline`；摘要由 SDK 组合会话、回合和消息读取 |
| 提交一轮消息 | `client.turns.submit({ threadId, content, clientMessageId, idempotencyKey })` | `POST /v2/threads/{threadId}/turns`，返回 JSON 受理回执 |
| 订阅增量事件 | `client.timeline.watch({ threadId, signal, stopOnTerminal: false })` | `GET /v2/threads/{threadId}/events`，响应为 SSE |
| 查询回合列表 | `client.turns.list({ threadId })` | `GET /v2/threads/{threadId}/turns` |
| 确认某轮状态 | `client.turns.get({ threadId, turnId })` | `GET /v2/threads/{threadId}/turns/{turnId}` |
| 读取完整消息 | `client.timeline.get({ threadId, itemId })` | `GET /v2/threads/{threadId}/timeline/items/{itemId}` |
| 核对发送结果 | `client.turns.readback({ threadId, clientMessageId })` | SDK 分页读取回合列表，查找原消息对应的 Turn；已知 `turnId` 时直接读取该回合 |
| 取消回合执行 | `client.turns.cancel({ threadId, turnId })` | `POST /v2/threads/{threadId}/turns/{turnId}/cancel` |

SDK 方法不一定只对应一个 HTTP 请求。例如 `timeline.list({ view: "summary" })` 会组合多次读取；`timeline.watch()` 默认先读取快照再连接 SSE。若已取得 `snapshotCursor`，可传入 `cursor: snapshotCursor` 和 `skipInitialSnapshot: true` 接续订阅，避免重复加载初始快照。

连接器目录和会话选择均需要 `threads:read` 与 `conversation:read`。目录只返回该会话执行租户当前可选的连接器，包含中英文名称及激活版本；目录不可读时返回 `503 mcp_options_unavailable`，区别于成功返回空列表。显式提交连接器选择需要 `conversation:write`，提交时使用目录中所选连接器的当前激活版本，而不是回读选择中的历史版本。

### 一次完整会话的调用顺序

1. **选择 Agent**：创建 `ChatKitClient`，调用 `agents.list()`。首次请求自动触发前述取 Token 回调。
2. **确定 Thread**：新会话调用 `threads.create({ agentId })`，保存返回的 `thread.id`；继续已有会话则通过 `threads.list()` 选择，并按需调用 `threads.get()`。若要重试一次结果不明的创建，首次调用时传 `clientThreadId`（UUID），重试使用同一 UUID 和创建参数。后续使用返回的 `thread.id`：固定会话的服务端 ID 可以与草稿 UUID 不同。支持固定会话创建不代表对应 Worker 的发送已开通。
3. **加载并观察会话**：调用 `timeline.list({ threadId, view: "summary" })` 展示历史，再用返回的 `snapshotCursor` 启动 Thread 级 `timeline.watch()`。Components 会自动完成这一步。
4. **发送消息**：调用 `turns.submit()`，返回 `turnId`、`eventCursor` 等受理信息。受理只表示提交成功；文本增量、消息更新、工具过程和回合状态通过已有 SSE 订阅返回。发送结果不明确时先用原 `clientMessageId` 回读；重试同一消息保持原消息 ID、幂等键和请求体。

只有 AIW 已启用对应应用引用能力的会话才接受 `turns.submit({ …, references })`。字段结构和权限由应用契约定义。带有效引用的普通消息允许 `content` 留空。
5. **完成与续聊**：依据权威 `turn.updated` 的 `completed`、`failed` 或 `cancelled` 状态确认该轮结束，必要时用 `turns.get()` 和 `timeline.get()` 回读。下一条消息仍使用同一 `threadId` 提交新的 Turn，Thread 订阅继续接收事件。
6. **停止或离开**：停止生成调用 `turns.cancel()`；离开会话中止 watch 的 `signal` 或结束迭代。销毁客户端调用 `client.dispose()`，清除内存 Token 并中止该客户端请求；这些本地清理不会取消远端执行或删除 Thread。

下面省略已说明的 Token 获取过程，HTTP 路径均加上前缀 P：

```mermaid
sequenceDiagram
  participant U as 页面 / Components
  participant C as ChatKitClient
  participant A as AIW
  U->>C: agents.list()
  C->>A: GET /agents
  A-->>C: 可用 Agent
  U->>C: threads.create({ agentId })
  C->>A: POST /v2/threads
  A-->>C: Thread（threadId）
  C-->>U: 返回 Thread
  U->>C: timeline.list({ threadId, view: summary })
  Note over C,A: SDK 组合读取历史与快照游标
  C-->>U: 历史与 snapshotCursor
  U->>C: timeline.watch({ threadId, cursor, skipInitialSnapshot: true })
  C->>A: GET /v2/threads/{threadId}/events + Last-Event-ID
  Note over C,A: SSE 响应持续打开
  loop 同一 Thread 中的每轮对话
    U->>C: turns.submit({ threadId, content, ... })
    C->>A: POST /v2/threads/{threadId}/turns
    A-->>C: JSON 受理回执（turnId、eventCursor）
    C-->>U: 返回 Submission
    A-->>C: 已有 SSE 推送内容增量、消息和状态事件
    C-->>U: TimelineEvent 对象流
    A-->>C: SSE 推送该轮权威终态
    C-->>U: turn.updated（本轮结束）
  end
  U->>C: 中止 watch 的 signal
  Note over C,A: 关闭当前订阅，Thread 保留
```

SSE 是持续返回事件的 HTTP 响应，不按每轮消息或内部 Run 重建。断线、订阅轮换或 Token 到期恢复时，SDK 会按游标重新连接；连接关闭不等于执行结束。若只观察单轮，可用 `timeline.watch({ threadId, submission, stopOnTerminal: true })`，其中 `submission` 是该轮提交回执，SDK 使用其中的 Turn 与事件游标限定观察范围。

TypeScript 与 Python 的 ChatKit 单轮监听在游标过期时，先回读该 Turn 的 SSE 检查点，再恢复该轮的 Timeline 快照，随后仍订阅同一 Turn，不改用 Thread 游标。

`snapshotCursor` 是 Thread 级订阅游标，提交回执中的 `eventCursor` 是 Turn 级游标，应保留各自的观察范围，不能直接互换。

带附件时，在确定 Thread 后调用 `attachments.config()`、`attachments.upload({ agentId, threadId, file })`，再将返回的 `attachmentId` 放入 `turns.submit()` 的 `attachmentIds`。产物通过 `artifacts.list({ agentId, threadId })` 和 `artifacts.download({ threadId, artifactId })` 获取。

## 客户端行为

`ChatKitClient`（TypeScript）和 `ChatKitClient`／`AsyncChatKitClient`（Python）使用相同的短 Token、资源和事件语义。Token 只保存在内存，剩余有效期不超过 60 秒时按需续期；并发请求共享一次获取。`contextKey` 用于客户端和组件隔离，不能替代 AIW 授权。

请求层复用 AIW 原生 REST、V2 适配器、分页模型和 SSE reader：

1. 目录请求读取当前 Token 可访问的 Agent。
2. 发送前先创建 Thread；首次上传产生的空 Thread 会被首次发送复用。
3. Turn 提交保留原消息 ID、幂等键、附件和请求体。
4. `timeline.watch` 使用原生 SSE。消费确认后才推进持久游标，`live_only` 事件不推进。断流按已确认游标有界恢复。EOF 不代表 Turn 完成，最终状态通过回读确认。
5. HTTP 401 或 SSE 控制错误明确为 `token_expired` 时，执行有界自动续期。其他失效、撤销和权限错误交给宿主处理。TypeScript 单次 HTTP 请求最多恢复一次。SSE 连接所用 Token 到达回执 `expiresAt` 时，正常续期本身不消耗或重置 `maxReconnects`。SSE 请求发出至少 5 秒后，判定正常到期时允许客户端时钟慢最多 5 秒。提前被拒绝仍消耗异常恢复预算，同一连接握手续期后再次报过期不再恢复。
6. 创建或上传结果不明确时先核对已有资源；提交结果不明确时按原消息 ID 回读，不自动重复执行。

浏览器网络层使用 **fetch + SSE**；SDK 输出 `TimelineEvent` 对象流，React 数据源直接消费这些对象，无需 NDJSON 转换。

TypeScript ChatKit 的长期 Thread 订阅按连续故障计算重连次数，默认首次请求加最多 3 次异常重连。观察到至少 30 秒的有效流活动后恢复预算，活动间隔达到 45 秒会重新计时。重连等待从 500 毫秒基准开始指数退避并加入随机抖动，有 `Retry-After` 时至少等待服务端给出的时长。每次异常重连发起一次 SSE 握手，短 Token 的明确过期续签仍适用。游标过期、无效或发现需要修复的版本缺口时，同一段故障中最多执行一次快照修复。单轮订阅和设置了 `deadlineMs` 的订阅沿用各自的观察边界。

## 用户反馈（TypeScript SDK 与共享组件）

`ChatKitClient.feedback` 复用现有 AIW 用户反馈服务与存储，公开方法和请求均可带 `signal`：

| SDK 方法 | 路径（加 P） | 授权 |
| --- | --- | --- |
| `feedback.capabilities()` | `GET /user-feedback/capabilities` | `catalog:read` |
| `feedback.state({threadId})` | `GET /threads/{threadId}/feedback` | `threads:read` |
| `feedback.record({threadId,messageId,reaction,locale?})` | `PUT /threads/{threadId}/messages/{messageId}/feedback/{reaction}`，reaction 为 like/dislike | `feedback:write` |
| `feedback.updateReason({threadId,messageId,categories,detail?,clientRevisionId,locale?})` | `PUT /threads/{threadId}/messages/{messageId}/feedback/dislike/reason` | `feedback:write` |

账号新 Token 默认包含写权限；第三方须同时得到集成策略授权与宿主签发申请。两个 Starter 默认仍申请原六项权限，仅在服务端设置 `ANOS_CHATKIT_FEEDBACK_WRITE=1` 后追加 `feedback:write`，浏览器请求体不能扩权。Python 当前只支持签发反馈权限，未提供反馈资源。

AIW v2 的可选 `feedback_message_id` 映射为 `TimelineItem.feedbackMessageId`，canonical 展示 ID 保持不变。共享 ui-core store 按数据源对象与 Thread 隔离，首次恢复和写入使用同一个 durable ID；兼容旧 `raw.feedback_message_id`。旧 v2 bridge 缺字段时，只在反馈分支按需读取所选 Turn 的 full 分页，通过相同 canonical ID 的确定映射解析，最多 100 页且拒绝重复/缺失游标、跨 Thread/Turn；不根据文本或模型 `source_message_id` 猜测。

React `FeedbackControl` 挂载后独立异步加载能力与状态；同线程合并在途读取，重新挂载会刷新服务端状态。已点赞再次点击保持选中，已点踩再次点击打开原因。点踩确认后可多选七类原因，“其他”必须填写详情，最多 4000 字；跳过保持点踩，清除已存原因提交 `unspecified`。失败恢复已确认反应并保留原因草稿；原因结果不明先回读核对，未确认的相同 payload 重试复用 `clientRevisionId`，不盲目新建修订。

修改已有点踩的原因保留服务端选择顺序，首次提交原因创建点踩时会选中点踩。共享 store 在原因写入确认后独立回读状态，并阻止旧回读覆盖后续已确认反应；回读失败保留写入回执，反馈区域标为不可用，可重试恢复，不把已确认写入报告为失败。

反馈加载、超时、403 `insufficient_scope`、404、503、开关关闭或缺少接口均为局部反馈状态，不进入 Thread 初始化、发送、停止、SSE 或文件链路。SDK 构造与单独聊天不预探测反馈；有数据源而无反馈能力时不能本地假成功。只有反馈请求上下文的缺 operation 错误被隔离，真正 Token 无效/撤销/到期和普通聊天权限错误继续原有会话安全规则。

Console 普通入口直接消费 SDK/shared DataSource/ChatKit；可交互 dev/test/prod 版本入口逐次核对运行来源，网关透传四条原生反馈路径，不因 legacy/v2 分流，也不把反馈当作重新执行准入。历史分析入口不提供反馈写能力。此处“状态恢复”指用户按钮与已存原因恢复，不是反馈中心的管理处置恢复。

反馈已通过 HTTP fixture、独立公共组件和 Console 浏览器验证；契约来源是 AIW 已提交源码的实际 OpenAPI 导出，见[契约来源说明](../../contracts/public/README.md)。反馈交付时运行中的 AIW 尚未部署新路由，真实数据库和模型聊天未验证。

## AIW 授权与安全边界

AIW 为短 Token 保存摘要、主体类型、执行租户、成员、Agent 范围、操作范围、版本和到期时间。有效期最长 5 分钟，可被来源会话到期时间进一步缩短。账号模式默认按原成员在当前组织的运行权限确定范围。Console Playground 以 `agentDirectory: "ai_workers"` 将范围限定在 AIW「智能员工」的「我的」和「组织」中可运行的 Agent。第三方模式取集成配置、宿主申请和映射成员运行权限的交集，空范围保持为空。实际请求仍重新检查当前身份和资源权限。

账号 Token 绑定原账号会话、浏览器 Shell 和会话版本，退出、撤销或组织切换会使其失效。第三方宿主退出后拒绝继续换 Token，已签发 Token 可存活至原到期时间；AIW 的成员、集成或授权变更仍会被检查。活跃 SSE 在发帧前检查到期，并以 5 秒周期复查授权，失败后发送错误并关闭。

Thread 按创建成员、执行租户和 Agent 归属校验；附件、产物、头像和文件按授权读取字节，不接受任意 URL、旧下载路径或 query 凭据。消息重放沿用 AIW 原生幂等语义，同一消息 ID、幂等键和请求体只对应一个 Turn。

执行与用量归属沿用 AIW 原有任务上下文，记录实际执行成员和执行租户；签发、续期、读历史和重订阅不产生新的 Agent 执行。

ChatKit 路由提供跨域响应：`Access-Control-Allow-Origin: *`，不允许 Cookie 凭据；预检请求不需要 Token，实际请求仍必须通过短 Token 和资源授权。浏览器对 AIW 的请求使用 `credentials: "omit"`、`redirect: "error"`，禁止将凭据放入 URL。

## SDK、Components 与 Console 实现

- AIW 的 `backend/app/api/chatkit.py` 声明受限路由并复用原有业务函数；`backend/app/services/chatkit.py` 负责 Token、身份和资源授权；`backend/app/api/chatkit_account.py` 提供账号签发。Thread、Turn、Timeline、文件和执行仍由原有模块处理。
- 服务端签发使用 `@anos/sdk/server` 的 `issueAccountChatKitToken`（账号模式），或 `@anos/sdk/integrations`／`anos_sdk.integrations`（第三方模式）。Python 账号签发 helper 当前未提供，可由宿主调用同一 AIW 签发接口。
- TypeScript 直连入口为 [`@anos/sdk/chatkit`](../../sdks/typescript/README.md#short-token-chatkit-client)；核心实现复用 Transport、V2Adapter、分页和 SSE 消费逻辑，并通过 ChatKit policy 固定路由和能力范围。
- Python 直连入口为 [`anos_sdk.chatkit`](../../sdks/python/README.md)；提供同步和异步客户端，复用原有 V2 资源程序、模型和 SSE 消费逻辑。
- [`createChatKitDataSource`](../../packages/ui-core/src/chatkit-data-source.ts) 将客户端资源、session 状态、附件策略和 OpenUI 能力接入 UI 层；同一 source 可由 `AgentPicker` 和 `ChatKit` 共享。Token 轮换保留当前对话和草稿，身份切换则中止旧请求和订阅，清理草稿、预览及对象 URL。
- [`@anos/ui-react`](../../packages/ui-react/README.md#chatkit-direct-connection) 提供完整 ChatKit 和可组合组件。当前直连支持目录、会话、消息、流式回复、取消、附件、产物、OpenUI generation/fallback 及共享用户反馈。
- [`apps/open-console`](../../apps/open-console/README.md#playground) 的 Playground 使用账号模式直连 AIW，执行身份是当前登录成员和当前组织；不新增跨租户 Agent 发现或授权流程。

直连当前不开放 preferences、会话删除、OpenUI 私有草稿或 WebSocket。已授权的 OpenUI 部件动作走统一公开接口。TypeScript 反馈能力见[用户反馈](#用户反馈typescript-sdk-与共享组件)，Python 当前只提供反馈权限签发。退出本地观察只停止客户端消费，取消远端 Turn 仍调用独立取消接口。

## 当前实现状态

- TypeScript SDK、React Components、Console Playground、第三方 TypeScript/Python 宿主签发示例的既有核心聊天能力已完成并通过对应构建、协议替身、跨 origin、公开包安装和真实联调验收。反馈的验收范围为 HTTP fixture 和浏览器，真实 AIW 部署及模型链路仍待验证。
- Python 同步／异步 ChatKit 客户端已完成；Python 单元测试、协议一致性、独立 wheel 和本地真实账号核心流程已通过。Python 专用双用户隔离、受控过期／撤销／换租户验收未单独执行。
- Console 当前成员双用户和两种 Starter 的直连验收已通过；正式结算尚未专项验收。未新增跨租户 Agent 授权或 Python UI；跨租户使用沿用 AIW 已有上架、发布、安装和授权流程。

可运行示例及验证入口见 [ChatKit 示例](../../examples/chatkit/README.md)、[Python 示例](../../examples/python/README.md)；组件架构见[ChatKit 组件](chatkit.md)，第三方身份接入见[第三方 Agent 接入](third-party-agent.md)。
