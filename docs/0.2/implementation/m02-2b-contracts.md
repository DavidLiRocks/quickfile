# M02-2B 产品原生命令契约

日期：2026-12-01（Asia/Shanghai）。T02-02/T02-04 正式接入；实现和实测结论另见 `m02-2b-implementation.md`。本文先冻结给 Controller / NativeClient 的对接面，不表示产品 UI、物理 IME、Finder 手选或最终性能通过。

## 默认产品命令

以下命令全部在 default handler 和 main 本地 WebView 精确 capability 中注册。参数为 Tauri camelCase，新增命令的拒绝值为错误码字符串；保存事务的业务失败可返回 `SaveResult.failed.error`。不开放路径型登记、通用 eval、系统窗口通用权限、事件 emit、WebDriver 或键盘注入。

| 命令 | 参数 | 返回 |
| --- | --- | --- |
| `begin_text_read` | `{documentId,registrationId,generation}` | `{readToken,documentId,generation,sizeBytes,writable,baseVersion,disk:{size,modifiedNs,sha256}}` |
| `retain_text_baseline` / `release_text_baseline` | `{documentId,registrationId,baseVersion}` | `void` |
| `transfer_text_baseline` | `{documentId,previousRegistrationId,registrationId,baseVersion}` | `void` |
| `open_document_resources` | `{documentId,registrationId,generation}` | `{resourceScopeToken,documentId,generation}` |
| `close_document_resources` | `{resourceScopeToken}` | `void` |
| `begin_document_save` | `{request:{documentId,registrationId,saveOperationId,bufferRevision,baseVersion,byteLength,sha256,overwriteConflictToken?:string\|null}}` | `SaveResult` |
| `write_document_save_chunk` | raw Uint8Array/ArrayBuffer body；固定 headers `x-save-token`、十进制 `x-save-offset` | `SaveResult` |
| `commit_document_save` / `abort_document_save` | `{saveToken}` | `SaveResult` |
| `get_document_save_result` | `{documentId,registrationId,saveOperationId}` | `SaveResult` |
| `list_pending_open_events` | `{}` | `{events:Array<{eventId,sequence,origin:'system'\|'drop',batch:RegistrationBatch}>,failures:string[]}` |
| `ack_open_event` | `{eventId,accepted:boolean}` | `void` |
| `get_reader_fullscreen_state` | `{}` | `FullscreenState` |
| `set_reader_fullscreen` | `{operationId,fullscreen:boolean}` | `FullscreenState` |

PDF 及既有兼容命令继续提供：`begin_document_read({documentId,generation})`、`read_document_bytes({readToken,offset,length})`（二进制响应、≤1 MiB）、`end_document_read({readToken})`；`pick_documents({})`、`claim_drop_batch({batchToken})`、`reselect_document({documentId})`、`release_document({documentId,registrationId?:string})`；`resolve_resource({readToken,baseResourceId?:string,relativeUrl})` 返回 `{resourceToken,resourceId,mime,sizeBytes,role}`、`read_resource_bytes({resourceToken,offset,length})` 返回二进制；`register_link({readToken,reference})`、`issue_link_gesture({readToken,linkId})`、`resolve_document_link({readToken,linkId,gestureId})`、`open_external_link({readToken,linkId,gestureId})`；`restore_session({})`、`save_session({revision,snapshot})` 返回 `{committedRevision}`、`restore_window_size({width,height})`、`finish_close({requestId,exit})`。

文本读取严格使用新 snapshot API。资源/链接命令沿用 `readToken` 参数名，但文本预览传独立 `resourceScopeToken`；PDF 可继续传旧内容租约。

```ts
type SaveResult =
 | {status:'pending';documentId:string;saveOperationId:string;saveToken:string;receivedBytes:number}
 | {status:'committed';documentId:string;saveOperationId:string;bufferRevision:number;baseVersion:string;sha256:string;durabilityWarning:string|null}
 | {status:'conflict';documentId:string;saveOperationId:string;conflictToken:string;disk:{size:number;modifiedNs:string;sha256:string}}
 | {status:'failed';documentId:string;saveOperationId:string;error:ReaderError}
 | {status:'aborted'|'unknown';documentId:string;saveOperationId:string};
type FullscreenState = {operationId:string;requested:boolean;actual:boolean;confirmed:boolean};
```

## 事件与菜单

- `fast-file:command` → `{command:'open'|'close'|'pin'|'save'|'undo'|'redo',operationId:string}`。每次菜单动作只有一个 UUID 意图。Save 为 Cmd/Ctrl+S；Undo 为 Cmd/Ctrl+Z；Redo 为 Cmd/Ctrl+Shift+Z。Undo/Redo 使用自定义菜单项，不能同时执行 AppKit/WebView 的原生 undo selector。Controller 将意图交给当前 CodeMirror/BufferStore 唯一历史；普通输入框可由前端焦点策略处理，原生不自动再发一次系统撤销。cut/copy/paste/select-all 和窗口/应用预定义菜单保留。PDF 查找快捷键继续由现有前端处理，不被此处改成编辑命令。
- `fast-file:close-requested` → `requestId:string`（保持旧字符串 payload）。窗口关闭、应用 Quit 与测试关闭请求汇入同一 CloseGate；存在 pending 时重用 ID。Quit 改用自定义 Cmd/Ctrl+Q 项；macOS 原生 applicationShouldTerminate:（含 AppleEvent / Dock Quit）也先 veto 并发同一请求，避免 AppKit terminate: 绕过 Tauri ExitRequested。默认产品必须拦截关闭和退出；仅明确的测试预检窗口允许绕过。
- `fast-file:open-events-available` → `null`/unit，仅是唤醒。前端完成 session 迁移/恢复门控后主动 list，不能只依赖事件。OS cold/hot open 与真实 drop 均入 FIFO。
- `fast-file:reader-fullscreen-state` → `FullscreenState`。系统按钮/菜单动作 operationId 为空；API 完成事件带请求 ID。收到绝对状态仅同步 UI，不再次 toggle。过渡冲突返回 `WINDOW_BUSY`，前端串行处理下一意图。
- 旧 `fast-file:drop-batch` → `batchToken:string` 只保留兼容测试登记入口；产品真实 drop 改用 open queue，不应同时消费两份。

## 所有权、关闭与提交

文档 ID 与 registrationId 成对授权。读字节完成后先 retain 基线、再 end；读取失败清理租约及未采用基线。缓冲区成功重载/放弃/关闭后释放旧基线；资源 scope 另行关闭。重复登记不刷新 dirty 基线，先 transfer 给新 owner。迟到 release 不得清除新 owner；`release_document` 没有 registrationId 只能释放 missing tombstone。

每文件保存串行；捕获原始 UTF-8/BOM/EOL 字节，分块顺序连续且每段≤1 MiB。rename 是提交点，committed 才确认 BufferStore 保存基线。回传不确定先 query；pending/unknown 不释放保存预约、不清 dirty、不自动重写。冲突覆盖授权单次绑定本次磁盘版本；再次外改必须新授权。提交后 warning 仍为 committed。

CloseGate 的 `finish_close({requestId,exit:false})` 取消本次关闭并清 pending，不退出；进程内缓存最近 64 个已明确取消的 ID，同一 ID 的 false 重试确定成功，且不会清除后来产生的新 pending。已取消 ID 的迟到 `exit:true` 始终拒绝；伪造、未记录或已淘汰 ID 仍返回 `TOKEN_EXPIRED`，不可将任意过期当作取消成功。`exit:true` 只由 Controller 在 LeaveCoordinator 确认全部目标、停止新编辑、保存结果已确定并完成 session flush 后调用；原生置 allowed 后退出。原生没有替前端判断 dirty，不能在 unknown 保存时调用 finish_close(true)。重复窗口关闭/菜单 Quit 不能绕过 pending gate。

Open queue 只可按 list 顺序 ACK；accepted:true 由消费者接管每个 success 的登记所有权，accepted:false 原生释放该批仍归该 owner 的登记。重复事件须按 documentId 去重并处理基线 transfer；过期 owner 的 release 不删除新登记。队列上限、部分失败与无效 URL 要显式展示/处理。

## 编译与关联边界

`native-02` 保留兼容 feature 名，产品命令与服务不再依赖该 feature；不通过修改 default features 开启原型。`native-test` 独有 `native_test_register/native_test_request_close/native_test_focus/preflight_samples/native_test_html_escape` 及 WebDriver。默认 capability 只有 main 本地 webview；文档 iframe 不获授权。

正式关联由共享 `src/domain/file-types.json` 读取全部扩展名，PDF 为 Viewer，文本为 Editor，均为 Alternate。准确特殊名 README/LICENSE/.gitignore/.env 不应通过宽泛 `public.data`/`*` 宣称关联；macOS plist 可表示的扩展关联与准确名称限制会在实现报告中分别标明。实际 Finder“打开方式”、默认双击和物理 Dock 拖入在人工执行前均为 unverified。

相邻必要去门控：经补充授权，registry.rs 只移除 with_salt 的 saves 初始化、release/release_owned 的 text.remove_document 三处旧服务 cfg，并把旧 queue_drop 限为 test/native-test。类型/身份行为和 session 不变。broker/save/text_read 的服务转正与下述所有权修复是本次必要相邻改动，未修改 TS。

## 保存中重复登记：root 必须对接的规则

原生登记一旦返回即已更换 registrationId，早于 picker/drop 的前端处理。安全策略为**撤销旧 owner 的未提交写权限，同时保留其结果观察权**，不让旧 owner 在新的登记授权下继续写盘。

- SaveCoordinator 必须始终用本次 attempt 捕获的旧 `{documentId,registrationId,saveOperationId}` query/retry，不能用刚打开的 registrationId 替换。确实存在的 operation 三元组可读其记录结果，即使 owner 已被替换或登记已释放；它不授权开启新操作或读取文档。
- 旧事务在 chunk/commit/query/相同 begin retry 时发现 owner 已失效，会结束 staging 并返回 `failed`（`REGISTRATION_EXPIRED` 或 `DOCUMENT_NOT_REGISTERED`）；源文件不变。abort 仍可凭原 saveToken 结束 pending；terminal 结果不被撤销。此结果足以释放对应保存预约，之后可由用户重新保存。
- rename 前最后的 registry 检查与 rename 共用锁：登记先发生则 failed；rename 先发生则 committed。commit 回传丢失后再重复打开，旧三元组 query/commit/abort/原请求 retry 均仍返回 committed，而不是因 owner 失效变成 uncertain。结果仍受原有 64 项/15 分钟终态保留策略限制。
- committed 返回的新 baseVersion 属于该保存请求的原 registrationId。root 先确认保存快照，再按当前登记 owner 转移这份新基线；若在保存之前已 transfer 旧基线，保存 ACK 后应以**保存请求 owner**转移新 baseVersion，不能拿中途 owner 当作新基线原 owner。failed 时旧 dirty 基线/摘要保持，转移后才可用当前 owner 开启新的 operation。
- transfer/retain 在同一 registry 锁内校验当前 owner 与修改基线，防止检查与实际转移之间又一次登记。release 是只减权的清理能力：精确匹配 baseline token + documentId + baseline.owner 即可释放，不要求该 owner 仍是当前登记。已转移/已删除/不匹配时幂等 no-op；被取消且已 retain 的旧读取在重复登记后仍可 release/end 收敛，迟到 release 不能清除新 owner。
