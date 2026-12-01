# M02-2A 独立编辑生命周期与离开保护契约

日期：2026-12-01（Asia/Shanghai）。本轮只交付独立模块；M1A/M1B 尚在收尾，本文不表示 M02-2 产品链路或阶段验收完成。不得以 fixture 代替 Controller、原生菜单、真实 IME 或真实磁盘验证。

## BufferStore

权威文本仍为 EditorState + EOL/BOM；5 MiB / 50,000 行、dirty 25 MiB、history 25 MiB 不变，保存预约规则保持。重复 `open` 只返回已有记录，不刷新正文、权限或基线。

- `has/list/listDirty/subscribe` 提供运行期查询和事件；通知异常不反转已提交事务。`isComposing/hasPendingSave` 按文档查询。
- `captureVersion` 返回绑定记录身份、revision 和 baseVersion 的不透明凭据。旧记录关闭重开、保存 ACK 或编辑后凭据失效；组合期间不能捕获。调用方不得构造/持久化凭据。
- `prepareFromDisk(input)` 完成严格解码、容量检查和 EditorState 构建，不动现有记录；`replaceFromDisk(prepared,{expected,discard?})` 在最后同步校验版本，无预约/组合且 dirty 有匹配的明确放弃凭据时才替换。准备失败保留全文/历史/基线。替换清历史，revision 递增，使用上层提供的新 kind/language/extensions/writable；基线 retain/transfer/release 由上层负责。
- `close(id,{expected?,discard?})`、`clear({discard?})`、`dispose({discard?})` 不可静默丢 dirty；存在在途预约或组合时即使明确放弃也拒绝。clear/dispose 整批预检再删除。`releaseClean` 保留兼容。
- `setWritable` 只更新当前权限，不能替换基线；组合期间返回拒绝，上层稍后重试。registration 所有权仍在原生/上层协调。`retain` 固定活动记录；`evictClean(count,excludeIds?)` 仅回收未固定、无预约/组合的 clean LRU，返回 ID 供上层释放基线资源。

## EditorHost / 编辑命令

一个 BufferStore 最多挂载一个 EditorView，`mount/unmount/switchDocument` 保留每文档选区、滚动及 wrap。已有语言/扩展使用 compartment 追加，不能整份覆盖；语言扩展由上层读取/重载时提供。宿主自己的事件/keymap 在卸载时移除，重挂不重复绑定。readonly 由 BufferStore 入口和宿主 readOnly/editable 双重约束。组合期间拒绝切换/卸载/工具/格式化；compositionend 后等同一事件轮次的最终输入再原子提交。destroy 同样拒绝未完成组合，调用方稍后重试。

`executeSourceCommand(store,id,command)` 与 `host.execute(command)` 的包裹、行前缀、插入、源文范围替换、全文格式化只生成一次 BufferStore 事务。MD 标题/加粗/斜体/链接/列表/引用/代码、HTML 标签不访问磁盘；代码分隔符避让选区内已有反引号。查找替换的 ranges 必须是源文位置，replace/format 要求 expectedRevision；预览范围不可复用。原生菜单留给 Controller/CommandRouter 后续接入 host 的 undo/redo。

## LeaveCoordinator

`run({intentId,kind,targetDocumentIds})` 只接收 remove/reload/quit/close-window/reselect-merge；普通切换完全不进入。目标必须是即将释放/替换的集合，reselect-merge 只传被合并掉的源文档，保留目标不应进入。关闭/退出每轮重新枚举 buffers，防止等待期间新建 dirty 项漏检。

可注入保存边界使用 `reconcile(id)` 等待当前保存/确认结果、`save(id)` 保存；与现有 SaveCoordinator 结构兼容，不修改其实现。unknown/uncertain/pending、异常、未解决预约一律停止离开；不释放预约，不把“明确放弃”当作未知提交的取消。用户须先通过 SaveCoordinator 完成 query/授权磁盘核对，或确定 abort 后重试。

对话框 `decide({intent,dirty})` 返回 save/discard/cancel，dirty 含版本凭据。放弃仅适用本轮对话框列出的版本；对话框/保存/重载准备期间的新输入必须再次提示。保存按目标顺序执行，任一失败/冲突/取消停止，已成功项保持 clean。

重载通过 `prepareReload(id):Promise<DiskBufferInput>` 取得已授权磁盘快照，全部准备完成后才同步替换。`releasePrepared(input)` 释放未采用读取基线，`onReplaced(previousVersion,input)` / `onClosed(previousVersion)` 负责已采用/旧基线生命周期；回调必须可靠释放自己拥有的原生资源。模块隔离这些观察回调的异常，不能把已经完成的替换伪报成未执行。

最终签名为 `beforeCommit?(intent):Promise<void>` 与 `commit(intent):true`。前者只做可失败的准备（会话 flush 等），失败不会进入 commit。后者必须同步交接领域移除/原生关闭门控，不得传 async callback。BufferStore 的 `commitLifecycle(operations,commit?,all?)` 先完成整批预检，callback 运行期间拒绝目标编辑、保存捕获、重载及嵌套 clear/dispose/close；退出时同时阻止新建 buffer。callback 可同步 dispatch 领域动作并触发旧 view.dispose/config，返回后只应用已捕获的预检计划。callback 抛错不改变缓冲区；外部领域副作用须由接入方保证原子交接，BufferStore 不回滚已发生的外部动作。

**关闭异步边界由 Controller 持有**：`beforeCommit` 在 session flush 前冻结关闭 UI/编辑并阻止登记；直到异步 `finish_close` 确定结束才解除门控。BufferStore 的同步锁覆盖最终交接及退出 close 观察回调，不能冒充整个原生异步关闭锁。失败/取消由 `onStopped(intent,result)` 复位门控及焦点；未知的 finish_close 结果继续保持门控并对账。并行破坏性意图返回 busy，同 intentId 合并。

## SourceViewport（M3A 增量）

`host.sourceViewport` 实现 `src/renderers/contracts.ts` 的 SourceViewport：`geometry()` 返回 scroller 的 scrollTop/scrollLeft/clientHeight/scrollHeight 与当前逻辑 lineCount；`lineToY/yToLine` 使用 CodeMirror 公开 `lineBlockAt/lineBlockAtHeight`，以每个真实逻辑行（含软换行）的高度处理 0-based 小数坐标，并计入顶部 padding，lineCount 映射最后一行底部。不得换成整篇比例。

`scrollTo(y,x?)` 是程序滚动。`subscribe` 的 scroll 包含程序滚动，intent 只接收 isTrusted 的 wheel/pointerdown/导航键；layout 由正文、宽度/高度、换行变化触发。卸载解绑 DOM/ResizeObserver，订阅者自行 cleanup；未挂载 geometry 为全零。该对象不开放磁盘操作。

精确签名以源码为准；实施报告将记录测试命令及未验边界。

## M2D 关闭异步边界补充：freezeMutations

新增 `buffers.freezeMutations():()=>void` 与只读 `buffers.mutationsFrozen:boolean`。此冻结独立于 commitLifecycle 的同步锁，引用计数叠加，每个 release 幂等。root 在 closing 的 beforeCommit、全部保存已确定且组合已完成后获取，并持有到异步 finish_close 结果确定。session flush 失败/取消由 onStopped release；成功关闭结果确定后也 release。unknown 原生关闭结果不得提前 release。

冻结期间拒绝新建 buffer 的 open（已有记录的重复 open 只返回原记录）、文本 apply/accept、formatSource、undo/redo、开始 composition 和新的 captureSave。拒绝 reason/error 为 `MUTATIONS_FROZEN`。查询、captureVersion、capturePreview、选区/配置事务、setWritable、既有 ACK/releaseSave、候选读取准备和 close/replace/clear/dispose/commitLifecycle 均可继续；冻结不会授权 dirty 放弃或解除保存预约。

root 仍需门控 Controller 注册与 UI，不能只设 inert；使用此 BufferStore 冻结才同时防住程序调用的文本变更。生命周期同步锁在 callback 内仍优先拒绝配置/清理等嵌套操作；freeze 本身不会妨碍合法的最终预检计划执行。EditorHost 不在 freeze 时开启新的 composition。
