# 0.2 实施接口检查点

日期：2026-12-01。此页保留 M02-0 的接口检查点，后续正式签名以各阶段契约为准。完整产品验收、真实中文输入法与最终性能尚未完成，不以“接口可用”替代阶段全部验收。

## 1. 编辑、保存快照与配额

- 权威文本为 `src/editor/buffers.ts` 中 BufferStore 的 EditorState；`open/apply/accept/undo/redo` 是修改入口，重复open保留原基线。EditorHost使用同一状态并协调组合输入。
- `TextSnapshot = {documentId,bufferRevision,kind,language,text}`；kind为markdown/html/text/code，language为格式化白名单或null。
- `SaveSnapshot = {documentId,revision,baseVersion,bytes}`；captureSave从建立时即预留可能变dirty的当前正文预算。成功ACK自动释放；确定未提交才调用releaseSave；unknown/取消未确认不能在finally释放。
- dirtyBytes是实际已接受dirty正文，dirtyBudgetBytes另计在途保存预约。调用方串行化同文件保存；后续保存必须等待上一结果并以新baseVersion重新捕获。
- 单文档5 MiB/50,000行、dirty25 MiB、history25 MiB；修改超限整次拒绝。保存确认不能拒绝已提交磁盘结果或丢弃正文。

## 2. 格式化与预览版本

- 使用`src/formatters/contracts.ts`的PreviewStamp：documentId、rendererGeneration、bufferRevision、requestId四项均匹配才可提交。
- FormatterClient.format(request,signal)返回typed FormatReply；格式化预览只展示返回文本，显式源文改写使用formatSource(id,capturedRevision,text)。新输入/切文档使旧结果失效。
- 3s deadline包含引擎加载与运行，取消/超时终止真实worker。每客户端只保留当前任务与最新请求，dispose释放worker。
- 当前选型为CodeMirror6、Prettier standalone、JSON原始token、Saxes验证XML、parse5校验HTML、Ruff WASM 0.17.6（Python3.13）及gofmt WASM0.7.3；精确版本在package-lock和dependencies清单，不再要求原生语言sidecar。
- 预览正文更新、HTML隔离、Markdown源行映射、检索及大纲归属由M02-3对接；不能将预检fixture作为产品实现。

## 3. 原生读取、基线与资源

命令与DTO以 `src/native/text-client.ts`、`src-tauri/src/native02.rs` 和[M2B正式契约](./m02-2b-contracts.md)为准；[M0B报告](./m02-0b-native-preflight.md)保留原型历史。

- documentId与registrationId成对授权；begin_text_read返回不可变原始字节租约和不透明baseVersion。结束读取前retain_text_baseline；释放缓冲区/成功重载后release；重复登记用transfer转移旧基线授权，不改摘要。
- typed readTextSnapshot自动分块读取、retain/end；成功后基线归调用方管理，失败/取消清理。保持UTF-8 BOM/EOL原始字节，不先经字符串重编码。
- 独立resourceScopeToken用于正文目录内资源与链接；为兼容已有Rust接口，相关命令参数仍名readToken，内部区分资源scope与内容lease。内容读取结束或保存不会关闭独立scope。
- PDF保持旧range读取。M2B已将服务提升到default产品handler/最小权限，native-02仅保留兼容标记；native-test注册、注入与WebDriver仍不进入正式能力。
- 保存中重新登记不会撤销已记录终态：旧attempt三元组可观察自己的结果，不能开启新写入；rename前owner失效则确定failed，rename后保持committed。基线释放仅清理精确token/documentId/baseline.owner，旧owner不能释放已转移基线。

## 4. 保存事务与结果

begin_document_save接收文档/owner/operationId/revision/baseVersion/byteLength/sha256及可选冲突授权；raw chunk以Uint8Array传输，headers为x-save-token和x-save-offset，单段≤1 MiB且顺序连续。

SaveResult为pending/committed/conflict/failed/aborted/unknown联合类型。committed才可推进基线；提交后回传异常先query，不自动重写。冲突授权单次绑定磁盘版本，再变动须新授权；文件身份变化、symlink或FIFO均安全失败。rename为提交点，后续durabilityWarning不能伪报“未写入”。

## 5. 系统事件与全屏

- 原生OpenEventQueue的list返回`{events,failures}`，事件含eventId/sequence/origin/batch，ACK还带accepted；唤醒只触发drain，不能作为唯一数据来源。Broker未ready的冷启动先排队。
- set_reader_fullscreen/get_reader_fullscreen_state返回`{operationId,requested,actual,confirmed}`；以AppKit完成通知与原生状态确认，系统状态事件携绝对值，不据其再次toggle。
- 重叠全屏请求返回WINDOW_BUSY，后续协调器串行执行退出/外部打开意图。HTML桥接Escape必须验证当前frame/token/generation；测试注入不等于物理键盘或最终产品交互通过。

## 6. 后续接入边界

T01-01–03可基于上述稳定文本/原生契约独立实施类型、顺序与迁移，不等待无关的物理输入环境；M02-0未验项仍保留，不能据此宣布完整阶段或产品AC通过。新增领域/ViewState/session v2契约由M1先落盘并交审，UI模块再对接，避免同时改造共享状态字段。

M02-2必须实现缓冲区重载/放弃/关闭与保存预约释放；M02-3必须连接真正当前预览及检索；M02-4必须执行真实安装、物理交互边界和当前候选性能，任何未验项不得改名为passed。

当前对接分别见[M1类型/顺序/v2](./m02-1a-contracts.md)、[M2A生命周期/冻结](./m02-2a-contracts.md)、[M2C工作区](./m02-2c-contracts.md)、[M3A快照预览](./m02-3a-contracts.md)、[M3B检索/PDF](./m02-3b-contracts.md)、[M4A系统/全屏](./m02-4a-contracts.md)。模块完成或正式API可调用不代表产品整链及发布出口完成。
