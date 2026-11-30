# 03 桌面接口、文件与资源

## 1. 原生端职责

Rust 原生端只负责：文件入口、规范化身份、受限读取、会话落盘、窗口生命周期以及明确用户点击后的系统浏览器打开。所有入口绑定主窗口/主 WebView 的最小 capability；不向文档提供 shell、HTTP 插件或通用文件系统权限。

文件选择器在 Rust 打开并直接登记返回路径。拖放由原生监听器登记批次，再向主应用发送登记结果；不能允许文档消息传入绝对路径后直接读取。系统选择器取消返回空结果，不算错误。

## 2. 命令契约

命令采用 snake_case；TS 门面采用 camelCase，所有参数在 Rust 再次验证。下表随实施同步；实际类型与 handler 见 `src/native/client.ts`、`src-tauri/src/main.rs`，这些是应用命令，不是通用文件系统插件 API。

| Rust 命令 | 请求 | 响应 | 约束 |
| --- | --- | --- | --- |
| `pick_documents` | 无 | `RegistrationBatch` | 系统多选；扩展名过滤只作辅助，仍检查元数据 |
| `claim_drop_batch` | `batchToken` | `RegistrationBatch` | token 来自原生拖放事件，短期且单次使用 |
| `reselect_document` | `documentId` | `RegistrationResult` | 系统选择一个文件，支持重绑定/去重 |
| `begin_document_read` | `documentId, generation` | `ReadLeaseDto` | 校验登记引用、文件大小和可读性 |
| `read_document_bytes` | `readToken, offset, length` | 二进制 | 使用 `tauri::ipc::Response`，单次最多 1 MiB |
| `resolve_resource` | `readToken, baseResourceId, relativeUrl` | `ResourceDescriptor` | 只解析本文件根内的被动资源 |
| `read_resource_bytes` | `resourceToken, offset, length` | 二进制 | 根边界、类型、单项和累计限额再次检查 |
| `register_link` | `readToken, reference` | `linkId, kind` | 解析时只登记，不执行打开 |
| `issue_link_gesture` | `readToken, linkId` | `gestureId` | 仅可信用户操作申请，短期且单次使用 |
| `resolve_document_link` | `readToken, linkId, gestureId` | `RegisteredDocument` | linkId 已登记，目标格式受支持且在根内 |
| `end_document_read` | `readToken` | 无 | 关闭句柄、资源 token；幂等 |
| `release_document` | `documentId, registrationId` | 无 | 按本次登记所有权比较后释放；旧任务不能删除新登记，缺失恢复条目另行清理 |
| `restore_session` | 无 | 前端会话 DTO | 原生读取私有文件、登记持久路径，返回引用和逐项错误 |
| `save_session` | `revision, snapshot` | `committedRevision` | 只允许保存已登记/恢复的文件，不接受新增裸路径 |
| `open_external_link` | `readToken, linkId, gestureId` | 无 | 仅已登记 http/https，明确点击，拒绝任意协议 |
| `restore_window_size` | `width, height` | 无 | 有限数值，按最小窗口和当前显示器工作区钳制 |
| `finish_close` | `requestId, exit` | 无 | 会话 flush 后响应原生退出请求；可取消退出 |

`RegistrationBatch` 按输入顺序返回 `{ successes, failures }`，每项含输入序号；文件级成功仅表示可登记，不表示正文已解析。前端统一激活最后成功项，错误不会阻断其他文件。

登记结果还携带不持久化的 `registrationId`。本地链接在 Controller 的同一操作队列中完成原生解析、最终接纳或失效回收，格式模块不能在事务外再次接纳。关闭、重选和取消结果的释放须保留所有权边界；相关竞态以 `review-m6.md` 的独立复查为关闭依据。

```ts
interface ReadLeaseDto {
  readToken: string;
  documentId: string;
  generation: number;
  kind: 'pdf' | 'markdown' | 'html';
  sizeBytes: number;
  modifiedMs: number;
  resourceRootLabel: string;  // 可显示名称，不是读取路径
}

interface ResourceDescriptor {
  resourceToken: string;
  resourceId: string;         // 在本 read lease 中稳定
  mime: string;
  sizeBytes: number;
  role: 'image' | 'style' | 'font';
}
```

`readToken/resourceToken/batchToken` 使用不可预测随机值，不由前端拼路径生成。它们是辅助约束，不能替代窗口授权、来源检查和原生侧根目录校验。

## 3. 二进制读取与取消

```mermaid
sequenceDiagram
    participant Host as RendererHost
    participant API as NativeClient
    participant Rust as Broker
    participant File as 已授权文件
    Host->>API: beginRead(id, generation)
    API->>Rust: begin_document_read
    Rust->>File: 打开句柄并记录指纹
    Rust-->>API: ReadLeaseDto
    Host->>API: readRange(offset, length, signal)
    API->>Rust: read_document_bytes(token, range)
    Rust->>File: 限额读取指定区间
    File-->>Rust: bytes
    Rust-->>API: IPC binary Response
    API-->>Host: ArrayBuffer
    Host->>Host: 检查代次，再提交或转移给 worker
    Host->>API: dispose / abort
    API->>Rust: end_document_read(token)
```

- 所有文件操作使用异步 IO 或阻塞任务池，不在 Tauri 主事件线程同步读大文件。
- 文本文件最多 5 MiB：按块读取后在 worker 中用 fatal UTF-8 解码，处理 BOM，拒绝非法编码；超过 50,000 行及节点上限分别处理。
- PDF 通过 range transport 请求所需区间；允许合并相邻范围和有限并发，前端范围缓存上限初设 8 MiB。不能先将 100 MiB PDF 转成 base64 或 JSON 数组。
- 范围必须为非负整数，检查加法溢出，`offset + length <= 文件大小`，零长度读取返回空字节；过期 token 返回取消/过期结果。
- 取消后不提交已在途的字节；读取快照与 fd 尽快关闭。取消不是用户可见失败。
- 同一打开句柄保持读取一致性；检测到截断/指纹变化时标为 `FILE_CHANGED`，本次新渲染失败，旧已提交正文按重载规则保留。没有文件监视器。
- JS 与 PDF.js worker 之间尽可能转移 `ArrayBuffer` 所有权，避免再复制大块；实际复制次数与读取峰值在 M0 记录。

## 4. 资源解析与路径边界

```mermaid
flowchart TD
    URL["来自 HTML / MD / CSS 的引用"] --> Classify{"引用类型"}
    Classify -->|"http / https / 网络共享"| Remote["拒绝自动加载，汇总诊断"]
    Classify -->|"data 图片"| Data["解码限额、MIME、被动内容检查"]
    Classify -->|"相对路径"| Base["按来源资源目录解析"]
    Base --> Decode["标准 URL 解码与路径组件规范化"]
    Decode --> Canon["在受限根内解析实际目标与符号链接"]
    Canon --> Inside{"真实目标仍在根内？"}
    Inside -->|"否"| Deny["RESOURCE_OUTSIDE_ROOT"]
    Inside -->|"是"| Check["类型、字节预算、句柄检查"]
    Data --> Check
    Check --> Token["登记 ResourceDescriptor"]
    Token --> Blob["读取、生成 Blob、按文档引用计数"]
```

处理顺序：

1. 根据 `baseResourceId` 找到可信来源。根文档使用文档父目录，CSS 中的引用使用该 CSS 所在目录；不能让请求方声明一个不存在的来源基址。
2. 按 URL/路径语法区分 fragment、相对路径、data、外部地址。移除本地查询参数后解析路径，fragment 在图片/SVG 等需要时单独保存。
3. 拒绝绝对路径、协议相对 URL、UNC/网络共享、NUL、未知协议及重复编码绕过；不是简单删除所有 `..`，合法根内回退必须允许。
4. 目录限制按路径组件和文件系统语义判断；不得使用 `startsWith(root)`。符号链接解析后的真实目标仍须在根内。
5. 采用目录能力句柄/平台受限解析接口把检查与打开约束在同一文件操作中，防止“校验后替换符号链接”。原型中比较 `cap-std` 等方案；若选用平台 API，封装并测试等价行为。单次 canonicalize 后无约束 `open` 不算完成边界实现。
6. 从打开句柄取得类型/大小，检查最大 20 MiB 单资源、100 MiB 活动文档累计预算。重复同一资源只计一次，类型不匹配拒绝。

允许图片 MIME 的初始集合为 PNG/JPEG/WebP/GIF/SVG，字体为 WOFF/WOFF2/TTF/OTF，CSS 必须按 UTF-8 解码。SVG 沿用被动图片规则；外部脚本、音视频、PDF 附件和任意可执行格式不由资源 API 返回。扩展名不能独立决定 MIME；用内容特征与显式类型策略交叉检查。

CSS 通过 `css-tree` 等结构化解析器遍历 `url()` 与 `@import`，深度最多 8，维护访问栈去环；禁止通过正则替换 URL。HTML 在受限读取后使用已验证的 data 图片/字体和内联 CSS，以适配 opaque WKWebView，见 [05](./05-pdf-and-html.md)；Markdown 的被动图片可使用引用计数 Blob。断链或不支持规则按文档级诊断降级，不让单个样式阻止正文。

资源迟到时检查 read lease/generation；不再属于活动文档的字节不创建 Blob。卸载后 Blob 引用计数归零，字体、样式、图片 URL 一并撤销。

## 5. 链接与权限分层

链接解析阶段只登记不可执行的 `linkId` 与目标，不立即打开。主应用直接点击，或可信 HTML 桥接上报 `isTrusted` 点击后生成一次性 `gestureId`，再调用统一路由：同文档锚点定位；根内受支持本地文档登记；http/https 交系统浏览器；其他拒绝。

不要向 frame 提供“给任意 URL 就打开”的 RPC。`gestureId` 只由主应用控制，短期单次；原生端使用自己登记的 URL，不把 linkId 当任意路径或 shell 参数。外部打开由 Rust 调用系统 opener 的受限入口，不配置任意 shell 执行权限。

| 层 | 允许能力 |
| --- | --- |
| 主窗口应用代码 | 明确注册的自定义命令、读取已登记文件、保存会话 |
| 文本/图表 worker | 输入数据计算；无 Rust API、任意 fetch 或磁盘路径 |
| HTML/图表 iframe | 白名单消息；无通用 IPC、无文件引用 |
| 用户文档内容 | 被动呈现与用户点击；没有应用脚本执行入口 |

生产 CSP 与开发配置分离。生产外壳保留 Tauri 需要的 `ipc:` / 平台 IPC 来源，禁止公网连接；不能用 `connect-src 'none'` 误杀主应用 IPC。WASM 所需策略只开放到运行其计算的受控环境，不向文档放开 `unsafe-eval`。实际来源名依平台和锁定的 Tauri 版本在 M0 确认。

## 6. 错误契约

```ts
interface ReaderError {
  code: string;
  scope: 'document' | 'resource' | 'diagram' | 'session';
  messageKey: string;
  retryable: boolean;
  operationId: string;
  detail?: { limit?: number; actual?: number; resourceLabel?: string };
}
```

| code 分组 | 示例 | 产品处理 |
| --- | --- | --- |
| 文件 | `FILE_NOT_FOUND`、`FILE_FORBIDDEN`、`FILE_TOO_LARGE`、`FILE_CHANGED` | 错误条目/重试/重新选择 |
| 格式 | `INVALID_UTF8`、`FORMAT_INVALID`、`PDF_ENCRYPTED`、`PAGE_LIMIT` | 明确当前格式限制 |
| 资源 | `RESOURCE_MISSING`、`RESOURCE_OUTSIDE_ROOT`、`RESOURCE_BUDGET` | 占位或样式降级，汇总提示 |
| 生命周期 | `CANCELLED`、`TOKEN_EXPIRED` | 正常取消静默，非预期过期可重试 |
| 会话 | `SESSION_CORRUPT`、`SESSION_VERSION`、`SESSION_WRITE_FAILED` | 恢复或持久化提示 |

默认日志仅记录操作 ID、错误 code、耗时和容量，不记录正文、原始图表定义或完整路径。用户可见路径由已授权主应用展示，不通过错误堆栈泄露给 iframe。
