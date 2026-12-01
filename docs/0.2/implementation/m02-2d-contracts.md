# M02-2D 产品编辑与桌面接线契约

日期：2026-12-01（Asia/Shanghai）。本线程负责 T02-03/05/06/07 和 M3/M4 产品入口，不修改相邻模块所有者的 BufferStore/EditorHost、TextSession/SaveCoordinator、ReadingWorkspace、预览 adapter、原生服务及 desktop 协调模块。Controller/AppShell 等待 M1B 修复交接后编辑。本契约不表示阶段或 54 项 AC 通过。

## 产品 reader

`EditingRuntime` 持有一个 ReadingWorkspace 和一个 TextPreviewHost，使用注入的 TextSession。只在 `workspace.previewRoot` stage/commit 预览，EditorHost 始终在预览 surface 外。所有非 PDF 首次激活先 `TextSession.ensure`；已有 buffer 仅 adopt registration，不重新读盘，不刷新 dirty、历史或基线。BufferStore 通知只在 revision 变化且组合完成时捕获预览快照，选区变化不复制全文。

`ProductReader` 包装旧 RendererHost（PDF 二进制）和 EditingRuntime（文本），提供 activate/reload/capture/navigate/clear/dispose/isInteractive。无 editing 参数的旧 AppController/fixtures 保留旧只读 reader。main 明确启用 editing。domain generation 与 TextPreviewHost 递增 generation 单独映射，每次 await 后核验当前 run、documentId 和 domain generation；旧结果只清理其自身资源。

切换时取消旧待提交预览，await clear 后释放父资源 scope，随后 ensure、挂载唯一源文 EditorHost，申请独立资源权限再预览。初次读取失败呈现明确失败空状态；预览失败保留当前源文、发布诊断，不能把旧 body 当作当前预览就绪。组合输入未完成时不切换/卸载，等待 compositionend 同轮最终输入后仅执行最新意图。capture 通过 workspace.captureView 合并偏好。

## 保存与离开

保存快捷键、原生菜单和工具栏走 TextSession.save；仅 committed 发布已保存，outcome.documentId 决定诊断归属。unknown/pending/uncertain 必须保留预约并对账，不能借重载/离开释放。冲突对话框明确 reload/overwrite/cancel，overwrite 只传本轮 conflictToken。Undo/redo 仅当前源文编辑焦点进入 EditorHost，并由 CommandRouter 合并原生/DOM 回声；普通表单不修改文档。

remove/reload/quit/close-window/reselect-merge 走 LeaveCoordinator，switch/pin 不提示。重载先 prepareReload，再原子 replace；onReplaced/onClosed 交 TextSession 管理基线，释放注册前 await ownership cleanup。reselect 合并只保护被释放源，不覆盖目标 dirty/顺序/视图；取消新登记需要对已有目标 adopt 或回收未知登记。

关闭前 gate 阻止新登记和编辑、重新枚举全部 buffer，先 flush 会话，再同步 lifecycle commit 接管 finish_close。原生关闭失败提供重试/取消，不能让“直接退出”绕过 dirty/unknown。pagehide dispose 不自动保存源文件。

## 桌面与 UI

AppShell notice/diagnostics 转发 ReadingWorkspace icon 浮层，读取错误仍有明确正文。系统队列先安装监听，再 restore，再 drain；ACK true 前接管全部 success owner，产品不再同时消费旧 drop。暂停关闭期间交接。较旧系统打开可登记，不覆盖新导航。

全屏使用 M4A FullscreenCoordinator，等真实当前 revision 预览 ready 后进入，临时隐藏 sidebar/topbar/outline/toolbars/source，退出恢复布局/焦点/选区和最新阅读锚点。Escape 优先交全屏，native 绝对事件收敛。未提供的 PDF search/navigation 能力保持禁用，不伪造成功。

## 验证

产品 fixture 走真实 Controller、TextSession、ReadingWorkspace、TextPreviewHost 和产品 factory；测试替换 native transport。专属测试/报告位于 tests/product-editing 与 m02-2d-implementation.md。执行适用 unit、Chromium/WebKit、typecheck/lint/build；真实默认 .app 与 M2B 协调端口/进程。物理 IME、Finder、最终预算仅按实际证据记录。

## 独立 review 后追加关闭/未知结果边界

`finish_close(true/false)` 均使用 6 秒 deadline。deadline 只是进入可见恢复状态，不代表原生执行或取消成功。`closeRequestId + epoch` 绑定恢复动作；旧 ACK/超时不得释放新 native gate 的 freeze。取消开始持有冻结，只有同一当前 requestId 的 `false` 确定 ACK 才恢复输入和待导航 reader。原生由 M2B 缓存已取消 ID，同一 `false` 重试幂等，旧 `true` 仍拒绝；没有这项确定性不能把 TOKEN_EXPIRED 任意解释为已取消。

未知保存诊断增加“核对磁盘结果”，仅调用 `TextSession.confirmSaveByDisk(documentId)`：真实授权磁盘字节由已有 SaveCoordinator 精确比较后才 ACK 捕获快照。匹配时较新编辑继续 dirty；不匹配/读取失败保留预约并给该 documentId 的明确诊断，不通过重写、任意成功读取或切换活动文档清状态。

## PRODUCT-004 清理与准备阶段补充

关闭的后台 operations、reader 准备、fullscreen exit、precommit ownership/session、post-commit preview/baseline cleanup、finish_close 与 dispose 等待均有阶段期限。真人 composition 和 `DocumentDialogs.pending/whenSettled()` 决策不属于 IPC 等待，不取消原 modal、不将思考时间算成失败。

post-commit cleanup 保留同一个真实 Promise，重试不重复发 clear 或伪 ACK。取消先递增 epoch，使旧清理完成后不能发送 true；只有原生 false 确定且原 reader/clear barrier 完成才解除 freeze 并重建。若 reader/clear 仍未完成，6 秒后显示“重试恢复”，保持冻结。旧 baseline release 仍由 TextSession 持有，取消后建立新的授权基线不会消除旧 cleanup 责任；后续退出仍须 flush 旧 cleanup。

beforeCommit 在 ownership 返回后、session 返回后分别核验 requestId/epoch/取消意图，并在最终同步 commit 验证同一凭据。迟到的 ownership 不再触发旧 this.flush，成功但过期的 session 回包不能清空缓冲区。

取消恢复使用动态 workspace barrier：先等待当前排队 operations（其中真人 dialog 决策不计 IPC 时间），再采样最新 readerTask 并 join 本 actor 的 preview clear。每次 await 后核对 requestId/epoch；若 operations 或 readerTask 的 Promise 身份变化则循环。因此关闭开始后排队 remove 才创建的 clear 也必须结束，不能仅依赖 request 开始时的快照。确定 false 只是原生 gate 取消凭据，未完成的旧 workspace clear 仍阻止解冻和重挂；6 秒后台期限只提供“重试恢复”。恢复后的同一 EditorView、焦点与较新草稿不可再被迟到旧 clear 触碰。
