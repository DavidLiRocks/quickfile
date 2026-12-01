# M02-2C 阅读工作区、诊断与对话框契约

日期：2026-12-01（Asia/Shanghai）。独立模块，不修改 AppShell、Controller、领域、原生或 renderer。主线程负责移除旧 notice/resource-diagnostics 并转发到本契约；本文不表示产品接入、真实 IME 或原生验收通过。

## ReadingWorkspace

`src/ui/reading-workspace.ts` 自带导入 `reading-workspace.css`：

```ts
new ReadingWorkspace(root: HTMLElement, options: ReadingWorkspaceOptions)
// root 为原 AppShell.rendererRoot；构造后内部只有工具栏、正文及不占布局的浮层。
readonly previewRoot: HTMLElement
readonly editor: EditorHost // 唯一源文宿主；editor.sourceViewport 可直接交给 TextPreviewHost
setDocument(entry: DocumentEntry | null, emptyState?: WorkspaceEmptyState): WorkspaceResult
captureView(previewState?: ViewState | null): ViewState | null
setPreviewStatus(status: WorkspacePreviewStatus | null): void
showFeedback(message: string): void
closeTopLayer(): boolean
dispose(): WorkspaceResult
```

`WorkspaceResult` 是 `{accepted:true}` 或 `{accepted:false,reason:string}`。`setDocument` **同步、不调用 focus**，普通文本必须先 ensure BufferStore；缺 buffer 返回 `BUFFER_NOT_READY`，不改变旧活动文档。首次读取失败可传 `emptyState` 使该条目进入明确失败正文；无条目显示打开空状态。任何会卸载/切换宿主或隐藏当前组合编辑的动作在 composing 时拒绝并调用 `onBlocked(reason,id)`，主线程应保留旧激活/稍后重试，不能先销毁 buffer。

options：`buffers:BufferStore`、可选 `diagnostics:DiagnosticStore`、`actions:{save(id),reload(id),findPreview?(id),pdf?(id,command)}`、`onView(viewState,documentId)`、可选 `onEdit(result,id)`、`onBlocked(reason,id)`、`formatter`（只需 FormatterClient.format）。回调返回 `void|Promise<unknown>`；工作区不解释未知返回为保存成功。异常由工作区显示简短反馈；保存状态/诊断仍由主线程从 SaveCoordinator 确定结果后提交。`pdf` 为真实功能转发，命令为 previous-page/next-page/zoom-out/zoom-in/fit-width/go-to-page；页码/总数通过 preview status 注入，未提供能力的按钮禁用并说明。

主线程将 RendererSurface 的 stage/commit 定位到 `previewRoot`，不能清空整个 root。`setPreviewStatus({documentId,pending?,stale?,message?,page?,pageCount?})` 只更新预览角标/PDF状态；传入后台 ID 不影响活动文档。旧渲染位置事件交给 `captureView(rendererView)` 合并当前 mode/wrap/splitRatio/codePreviewFormatting/**syncEnabled**，再写 Controller store，避免旧 adapter 抹掉偏好；该方法同时记住最新阅读位置，后续工具栏偏好变化不会重置 sourceLine 等位置字段。

模式、软换行、格式化预览、同步滚动及完成的分栏比例变化通过 `onView` 持久化。缩窄窗口只钳制生效比例，不覆盖偏好；仅点击分隔线也不改写偏好。分栏占 1px，透明命中总宽 6px，各侧至少 260px；pointer capture + 临时跨 iframe 捕获层，Escape/pointercancel/lostcapture 恢复拖前值；键盘每次 2%、Home/End、双击复位。拖动中不写 store，完成一次提交。

**预览实际偏好应用属于 root/M3 宿主。** 收到 `onView` 后，root 必须使当前/重建 adapter 应用最新同步/软换行/格式化偏好；重建时先保留旧阅读位置，再用新 entry 的偏好覆盖旧 capture 的偏好，不能直接以整份旧 capture 替代新 entry.viewState。工作区保留偏好可防 store 回退，不能替代 adapter.restore 的实际同步开关。

所有源文工具通过 `editor.execute` 或同一 EditorView 的标准缩进命令；格式化源文使用 FormatterClient + 快照 revision CAS，HTML 也走既有安全 formatter，绝不经预览 DOM 回写。格式化预览只改变偏好，主线程据此重建当前 TextPreviewHost。工作区不读写磁盘、不关闭 buffers、不刷新基线。

源文检索使用 CodeMirror SearchQuery（literal、大小写选项），自有锚定浮层提供上下处、匹配数、替换/全部替换（一次事务，源偏移）。查询最长 256 字符；2,048 字符分块、约 6ms 片段后让出任务，切 query/doc/revision/关闭/销毁均取消旧任务。索引最多 50,000 处，更多时明确显示 `50,000+` 以及“仅统计与定位前 50,000 处”，不伪造总数；导航复用有界索引，至多 1,000 个可见高亮。全部替换最多 5,000 处，超出时禁用并用 tooltip 说明，绝不部分替换；范围构建也分批让出，最终 CAS 提交为一次撤销。

单项替换核对**当前主选区**，不能把同 revision 下的旧命中当作选择凭据；正反向完整匹配均可替换，非匹配非空选区明确拒绝，折叠光标从当前位置选择下一匹配。导航也重新核对当前选区。中线 Escape 取消立即恢复布局、移除 shield/停止调宽，惰性 pointer capture 保留到真实 pointerup/lostcapture，再清理；下一次手势和 dispose 也清理待释放捕获。

更多菜单直接命令先将焦点还给可见入口，打开新浮层的命令再将焦点交给该浮层。诊断面板按文档/类别/issue ID 和动作 label/同名序号复用节点、更新最新回调；焦点节点真正失效才在面板内兜底，外部编辑器/侧栏焦点不因诊断更新或清空而被改写。

单预览/PDF 的查找仅调用 `actions.findPreview`；M3B 的 PreviewFindPanel 由 root 注入此回调，未注入时禁用并说明，不能伪报匹配/成功。替换入口明确切到源文检索。

## DiagnosticStore

`src/app/diagnostic-store.ts` 导出 `DiagnosticStore`、`Diagnostic`、`DiagnosticBatch`。

- `replace(batch)`：`{documentId,category,bufferRevision?,generation?,requestId?,diagnostics}`，仅替换同文档同类别；revision/generation 单调检查拒绝迟到批次，同 revision/generation 的 requestId 用 `begin(batchIdentity)` 标记当前请求后精确匹配。
- `begin(identity)`：登记 parse/format/resource 等新请求；清空该类别旧问题，不影响 save/read 等其他类别。新请求未完成时 root 可用 preview status 说明旧正文。
- `add(diagnostic)`：同 doc/category/code/location/version 去重并增加 occurrences；`list(documentId)` 只返回该文档当前问题。`clear(documentId,category?)`、`subscribe(listener)`；save 成功仅 clear 对应文档 save。
- `currentIdentity(documentId,category)` 只读查询当前类别凭据；`remove(documentId,category,id)` 只移除一个明确问题。源文格式化失败属于 format 类别，取当前 generation、捕获 revision 和独立 requestId 登记，成功仅删除自己的 `workspace-source-format`，不清除无关编辑/保存错误。
- Diagnostic 包含 `message`、severity、code、可选 revision/generation/requestId/operationId/location 及 `actions:[{label,run}]`；位置 line/column 是用户可见的 1-based 值。相同位置重复合并计数，工具栏数量按问题组数。

诊断浮层锚定 icon、最大高度内部滚动。新问题只更新入口；不自动展开或抢焦点。后台 save 错误始终由 outcome.documentId 归属。无文档应用级错误用 documentId:null 保留，由 root 应用级摘要负责。

WorkspaceEmptyState.title 实际为可选；仅传 `{message}` 时标题默认为“无法读取文档”，未传 actions 时提供调用 `actions.reload(entry.id)` 的重试。root 可注入其他恢复动作，工作区不创建虚假 buffer。

## DocumentDialogs

`src/ui/document-dialogs.ts` 导出 `DocumentDialogs`：

```ts
new DocumentDialogs(parent: HTMLElement = document.body)
readonly pending: boolean
whenSettled(): Promise<void>
leave({intent,dirty, names?, saveState?}): Promise<'save'|'discard'|'cancel'>
conflict({documentId,displayName?}): Promise<'reload'|'overwrite'|'cancel'>
unresolved({displayName?,message?}): Promise<'cancel'>
close(): void
dispose(): void
```

PRODUCT-004 补充（root 授权 M2D 接线）：`pending` 和 `whenSettled()` 只观察当前真人决策，不关闭对话框或解释结果。Controller 等待人选择后才开始后台 operations 的 IPC deadline；新对话框取代旧对话框时，调用方重新检查 pending。保存、放弃、取消、焦点及 dispose 语义保持。

leave 与 LeaveCoordinator.decide 入参直接兼容，names 为 id→显示名函数。`saveState:'unknown'|'uncertain'|'pending'` 时只提供取消，不能假装放弃可撤销未知提交。冲突只返回用户真实选择；reload/overwrite 的磁盘动作与单次 conflictToken 授权由 root 执行。关闭、Escape、dispose、重复新 dialog 取消前一个均返回 cancel。原生 `<dialog>` 保持语义、焦点圈定及恢复，初始焦点取消；不执行数据动作，也不处理原生窗口关闭。
