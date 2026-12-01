# M02-2D 产品编辑链路独立审查（最终独立复验）

2026-12-01（Asia/Shanghai）。M4B未编写生产实现，本轮只写独立review与附件。**RV02-PRODUCT-004已独立复验关闭**；原001/002/003已在此前独立探针验证修复。本报告是代码/真实浏览器模块审查，不代表54项最终AC、正常安装入口、物理IME/Finder/Dock或最终预算通过。root尚将独占复跑当前hash的default真实app，reviewer未启动native app。

## RV02-PRODUCT-004 — closed：动态workspace barrier等待实际排队操作与最新reader/clear后才恢复

最终冻结Controller：`eb3c2820df1298c9e4f8debcc08992987935d6ccdb2ffe7fbdc124264501ca5e`；DocumentDialogs：`b0351dec1defc42e6326c1bda717cd1b1b37966714849e927dae17f3c3066040`。本轮私有Vite服务重新启动，确保导入新源码；以Controller/Dialog/Leave/EditingRuntime/ProductReader/TextSession/BufferStore/SessionCoordinator/Rust main为指纹范围，前后changed=[]，排除并行formatter性能工作。

**最终独立22/22通过，Chromium/WebKit各11项，pageerror=[]。** 原剩余P2探针原样额外执行两浏览器2/2通过；该两项也包含在最终22项中，不双计。source hash、原始结果和完整证据哈希索引在 `review-m02-2d-attachments/m4b-final-20261201/product004-final-closure.json`。

- 原queued dirty remove路径：既有other dirty modal在窗口关闭开始后放弃；其资源close挂起，6s后出现恢复入口。确定native false后保持freeze，editor=null，重试恢复可达；旧clear未完成前未重建md。旧closeResources ACK后再显式重试恢复，原md草稿/revision/baseVersion精确保留。随后输入新内容并聚焦CM，再推进10,000ms：同一EditorView仍connected且有focus，新草稿/revision不变，native调用全为false、allowed=false。`extra-remove-clear-fixed-01.json`及 `close-boundaries-final-eb3c2820.json`。
- 原cleanup触发：baseline release、resource-close和直接host.clear的6s恢复、重试共享同实际清理Promise、false先确认、clear完成前保持freeze、迟到cleanup不发送true；旧baseline清理责任未被timeout假确认。`cleanup-final-eb3c2820.json` 4/4；直接host.clear在18项中另有2/2。
- operations/reader：挂起owner transfer或初始读均提供有界恢复；确定false后若reader仍pending则保持freeze，实际barrier完成后恢复，旧续体不重启关闭；后台dirty完整保留。
- precommit/epoch：ownership flush超时取消后迟到ACK不再flush session；新native gate在save_session等待中到达，最后async guard阻止旧生命周期提交；在最后beforeCommit await之后注入新gate，真正的同步commit fence拒绝旧buffer清空。没有baseline误release/host.clear或旧true。
- 人的决策与新增Dialog接口：已有dirty移除modal和随后window dirty modal分别停留60s，均不被IPC deadline当作失败、不替换modal、不生成默认授权；明确cancel后才native false并恢复。pending/whenSettled的多观察者、替换、close、dispose遵循当前决策，观察不取消dialog也不代表save/discard。

**源码确认**：`waitCancelledWorkspace`先join现有operations，再采样当前readerTask + closePreviewCleanup；任何等待后检查requestId/epoch，operations或reader identity变化则循环。人的决策仍通过pending/whenSettled等候，无deadline；IPC/清理等待6s只提供可见恢复，不假确认完成。稳定后才解冻和恢复，故原P1无限无入口与后续P2迟到清理影响新宿主两条触发均已修复。

本结论由独立探针实测得出，未以作者76/76、529unit或旧ce08 native回合作为当前通过依据。原失败、首修后残余、探针假设纠正及各快照均原样保留在下文和附件。当前hash的default app组合回归与正式候选/预算继续按各自证据记录，不与本次浏览器模块通过混用。

以下为历史发现和前次复查；其中open状态仅说明当时快照，以本节当前closed结论为准。

---

## 004 冻结修复的独立复验（2026-12-01，M4B）

冻结生产：Controller `ce08de96c8e9f6875c230f27eba355603bc3035db63b6a62022f7ae45313dd41`；DocumentDialogs `b0351dec1defc42e6326c1bda717cd1b1b37966714849e927dae17f3c3066040`。只读生产代码，独立1496端口浏览器；未启动native app。复验以Controller/Dialog/Leave/EditingRuntime/ProductReader/TextSession/BufferStore/SessionCoordinator/Rust main的独立hash为范围，相关源前后changed=[]；不把并行formatter工作算作004变更。

**原004永久等待触发已修复；独立相关20项通过，但下面新增组合交错仍为P2/open，004暂不完整关闭。**

### 004剩余交错 — P2 / open：已有dirty移除完成后产生的新reader clear未纳入窗口取消barrier，迟到清理销毁恢复后的编辑器并丢焦点

**步骤**：md已有dirty；激活other并编辑，再开始移除other，保留其真实dirty modal。窗口关闭开始，Controller通过pending/whenSettled等待人的决定；在modal选放弃，原移除操作提交CLOSE并因closing建立`readerTask = host.clear(...)`，将closeResources传输回包保持pending。窗口关闭的operations等待6s后出现恢复入口；用户选择取消退出，native模型确定false。当前cancel只等待最初捕获的closeReaderBarrier和本关闭actor的closePreviewCleanup，未等待先前排队移除后来创建的readerTask。

**实际双浏览器观察**：旧clear仍pending时，mutationsFrozen=false、退出面板隐藏、md编辑器已恢复；原生pending=null/canceled=[A]/allowed=false/仅false调用。此时输入额外内容并使CM保持焦点，再让旧closeResources返回。真实ProductReader.clear继续调用`workspace.setDocument(null)`，当时priorEditor=md；随后md重新setDocument。原恢复EditorView DOM断开、sameView=false、focused=false、activeElement=BODY。缓冲文本/revision/baseVersion完整保持，无pageerror、无迟到true、无源文件写入主张。用户正在继续输入时焦点被异步旧清理移走，违反“确定false后clear完成前不重建/迟到清理不动新宿主”的冻结修复契约。

**位置**：`src/app/controller.ts` 的close(documentId)在closing期间更新readerTask；requestEditingClose在waitCloseOperations前捕获closeReaderBarrier、仅operations成功后更新；cancelEditingClose只join此前捕获的barrier + closePreviewCleanup。`src/app/product-reader.ts` clear在await editing.clear后执行workspace.setDocument(null)，因barrier漏接而作用于新宿主。

**建议**：取消恢复必须纳入此前排队操作实际产生的reader clear；在最后一次原生false确认后/解冻前重新核对当前readerTask或使用单一受epoch约束的清理所有权barrier。不能因初始readerBarrier已完成就宣称后来clear完成。保持原生false先确认、same-Promise重试、过期true拒绝，不以简单跳过清理规避。

**完整独立证据**：`m4b-final-20261201/recheck-close-boundaries.mjs`，filter `existing-dirty-remove`；`extra-remove-clear-01.json`保留最初barrier错误状态，`extra-remove-clear-02.json`追加输入、view身份与焦点的迟到清理观察。两浏览器均reproduced，前后scoped hash完全一致。仅替换closeResources传输等待及native gate transport；真实Controller/Dialogs/Leave/BufferStore/reader均未复制或改写。

### 已独立通过的修复范围

- `cleanup-recheck-01.json`：Chromium/WebKit各baseline release、resource close，共4/4。6s可见恢复；baseline可保留原release责任后恢复新buffer；resource clear未完保持freeze和重试恢复，exact clear完成后才重建；迟到旧cleanup不继续true。
- `close-boundaries-result.json`内其他6项×2浏览器=12项通过：直接host.clear挂起重试只调用一次原work；precommit ownership超时取消后旧回包不再flush session；新gate在save_session中到达后最终async guard保留所有buffer；在beforeCommit最后await之后注入新gate，真实同步commit fence拒绝清空；已有dirty移除和随后window dirty modal各等待60秒，不计IPC超时、不被替换、不假授权；DocumentDialogs pending/whenSettled多观察者、替换/close/dispose只得到明确cancel并跟随当前决策。
- `operations-corrected-02.json`、`reader-corrected-01.json`：各2/2。挂起transfer同时也是reader barrier，因此确定false后继续freeze，实际任务完成后用户重试恢复（同ID幂等false）；独立初始读挂起在6s给入口，false后等旧read完再恢复，后台dirty md精确保留。

首轮probe对operations误假设“false后立即恢复”，对读次数误写>=3（实际启动只读活动md，因此第二次读即为目标），随后又对幂等false重试次数误假设为1；这些探针假设失败完整保留`close-boundaries-initial-assumptions.*`、`operations-corrected-01.*`，不计为产品缺陷，不放松freeze/ownership/原文不变的断言。最终相关20项独立通过与2个剩余交错复现分别记录，不用作者72/72或正常app15项替代本轮结果。

## RV02-PRODUCT-004 原始 P1 触发（历史；当前已修复，剩余 P2 见上节）：生命周期提交后等待 baseline 清理无界

**位置**：当前 `src/app/controller.ts:552–553` 的 `await host.clear()` / `await session.flushOwnership()` 均在 `nativeCloseIntent` deadline 外；`text-session.ts:139–142` 的 lifecycle `closed` 在 beforeCommit 已完成之后才触发 native baseline release，`:155–157` 的 flushOwnership 等待全部 cleanup Promise。

**独立复现**：真实 Controller/EditingRuntime/TextSession/LeaveCoordinator/BufferStore/product renderer，独立 Chromium + WebKit、1496 端口。打开两个 clean 文档并完成初始 session flush，仅将 `textClient.releaseBaseline` 的传输回包置为不返回，然后请求关闭。beforeCommit 正常通过；lifecycle 清空 buffers 并开始 release；Controller 停在第二次 flushOwnership。推进实际浏览器虚拟时钟 60,000ms 后两浏览器均：buffers=[]，editor=null，mutationsFrozen=true，退出面板仍“正在关闭…”，按钮=[]；原生模型 pending=requestId、allowed=false、finishClose 调用数=0。没有 pageerror；被审生产/fixture 指纹前后 changed=[]。

**影响**：原 RV02-PRODUCT-003 的 finish_close-only timeout 已修复，但真实清理 IPC 的未执行/丢回包可在发送 finish_close 之前重新造成同样的永久不可操作状态。此样本为 clean 文档，没有声称 dirty 丢失，没有声称已实测原生 IPC 断联。

**修复方向**：整个已提交关闭 actor（含 host.clear / baseline/resource cleanup）需要有界的可见恢复状态；保留 requestId/epoch 和未完成 cleanup 的所有权责任。取消须先由 Rust gate 确定 false，再安全恢复 UI；旧清理/旧 true 的迟到结果不得破坏恢复后的资源。不能仅 timeout 后自动解冻或跳过未确认所有权就退出。

**独立附件**：`review-m02-2d-attachments/m4b-final-20261201/product-probe.mjs`、`product-result.json`、`product-probe.txt`；case `003-post-lifecycle-baseline-release-no-reply` 两浏览器为 reproduced。独立 fixture 复制测试 transport、直接导入真实生产模块，没有复制产品实现；其余五个 case 各两浏览器通过。

## 原三项修复的本轮独立复验

- **001**：三个 queued owner 的 dirty 文档只 transfer 到最新 owner 后全部 ACK，正文/revision/dirty/baseVersion 不变；再让新 native registration 在首次 transfer pending 期间发生，旧 transfer 被正式 current-owner 模型拒绝后重新 list，队列仍全部消费且 store/native owner 一致。Chromium/WebKit 各两项通过。
- **002**：false 已执行但回包一直挂起，6s 后恢复入口出现；同 ID false 重试确定成功后解冻，dirty 完整保留。新 native gate 在旧 false ACK pending 期间到达时，旧 ACK 不能解锁新 gate；新 gate 确定 false 后才恢复。Chromium/WebKit 各两项通过。
- **003 原触发**：true 尚未执行且不回包，6s 出现“重试关闭/取消退出”；确定 false 后重建当前磁盘缓冲并恢复编辑；旧 true 迟到被 TOKEN_EXPIRED 拒绝，allowed=false。Chromium/WebKit 各一项通过。004 是 deadline 外的新增触发，未以原三项通过掩盖。
- **Rust gate**：exact production excerpt 通过 4 项独立测试：false 丢 ACK重放/旧 true拒绝，1000 次实际 Mutex true/false竞争，100次新 gate 与旧 false并发重放，缓存上限/伪造ID。excerpt/source hash 与真实 uuid 1.29.3依赖记录在 `native-gate/source-binding.json`。这是真实 Rust gate 方法验证，不是 `.app` IPC 实测；root 最新 default `.app`15项记录另保留，未冒充本轮独立运行。

## 磁盘确认的独立交错结果

`m4b-final-20261201/disk-confirm-probe.ts` 直接运行当前真实 TextSession/SaveCoordinator/BufferStore，独立构造带 current registration/精确baseline token和字节的native client；4/4通过，相关生产文件前后changed=[]。仅替换原生边界，不声称真实磁盘或IPC故障通过。

1. 已提交结果丢失/缓存淘汰后，以B读得授权快照，读取回包待返时又登记C并排队adopt、同时第二次核对。首次只ACK被保存快照，新输入仍dirty；新baseline从B正确transfer到C，第二核对不重复读取/ACK；后续save使用C+核对得到的baseVersion。
2. 授权核对读取待返时cancelSave先确认aborted；迟到matching读不会复活该事务或发布committed，verification baseline单独释放，原草稿和旧baseline不变。
3. 磁盘字节长度相同但有单字节差异，即使lease宣传digest相同仍拒绝ACK；当前草稿/预约/baseVersion完整保留，验证读baseline释放。
4. exact核对成功后旧baseline release回包失败，已确认保存和新baseline不被回滚，预约释放；cleanup异常有独立诊断。

另独立运行 `vitest run tests/save/text-session.test.ts -t 'confirms an evicted|retains an uncertain|preserves the draft and its reservation|does not perform a verification'`：4 passed / 10 skipped（明确只跑这4项，非全套）。结果与生产模块hash在 `disk-confirm-result.json`，回归输出在 `disk-confirm-author-regression.txt`。本轮静态读码也确认EditingRuntime的“核对磁盘结果”action绑定outcome.documentId，读取失败/不匹配只添该文档诊断，不将当前全局active当保存目标。

## 独立复现/复验入口

`m4b-final-20261201/product-probe.mjs` 是本轮001–004原始检查，结果已保留，勿覆盖。独立Vite仅1496端口、watch/HMR关闭；启动命令见下。生产修复后必须重启此自有server再运行新脚本，保证读取新模块，且结果写新的basename。

```sh
node node_modules/vite/bin/vite.js --config docs/0.2/implementation/review-m02-2d-attachments/m4b-final-20261201/vite.config.ts --host 127.0.0.1 --port 1496 --strictPort --bypass-lock
node docs/0.2/implementation/review-m02-2d-attachments/m4b-final-20261201/recheck-cleanup.mjs cleanup-fixed-result.json
node_modules/.bin/tsx docs/0.2/implementation/review-m02-2d-attachments/m4b-final-20261201/disk-confirm-probe.ts
/Users/newmac/.cargo/bin/cargo test --offline --manifest-path docs/0.2/implementation/review-m02-2d-attachments/m4b-final-20261201/native-gate/Cargo.toml
```

`recheck-cleanup.mjs` 是004修复后的预期断言，尚待作者交接后运行：分别让releaseBaseline/closeResources回包不返回，要求6s有恢复入口；确定false后恢复编辑，再让旧cleanup完成，要求新buffer/活动文档/可编辑态不变且无迟到true。当前004保持open，不以已编写复验脚本冒充关闭。

以下保留原 reviewer 的发现过程与历史指纹；原文中的 open / 进行中与本轮顶部状态不同时，以本轮独立结果及004未关闭结论为准。

---

# M02-2D 产品编辑链路独立审查（进行中）

2026-12-01。仅审当前产品实际代码；施工中入口不按缺陷报告。本轮尚未冻结，未作最终验收结论。原生 M2B 的 48 项独立复验见 `review-m02-2b.md`，此处不重复。

## RV02-PRODUCT-001 — P1 / open：系统多事件对同一文档登记后，Controller 接管旧 owner 阻塞整个打开队列

**位置**：`src/app/controller.ts:192`、`:479–483`（丢弃 `OpenAcceptance.latestRegistrations`）；`:393–396`（先把旧 envelope 的 registration 写回 store 并 transfer）。

**复现**：真实 Controller/EditingRuntime/TextSession/BufferStore 与产品 renderer，独立 Chromium、WebKit，端口 1486。先打开 md 并编辑成 dirty，再模拟两个已完成但未 ACK 的 OS-open envelope，均指向 md、各有独立 registration；原生 registry 此刻持有第二个 owner。transport 只在原 fixture 上加上正式 Rust 的最新 registration 检查。处理第一事件时 store 被改成旧 owner，transfer 被 TOKEN_EXPIRED 拒绝；两浏览器均剩余 2 条队列，store owner 与最新 native owner 不一致，dirty 草稿仍保留，无 pageerror。初始队列为空。

**原因与契约证据**：`src-tauri/src/open_events.rs:104–120` 原样返回各 envelope，不重写 registration；`registry.rs:155`/`:195` 每次注册新 owner 并覆盖 registry。`SystemOpenCoordinator` 已从完整 ready prefix 计算 `latestRegistrations`，但 Controller 构造回调仅转发 `canActivate`。`TextSession.adopt` 抛出后事件未完成 adoption，coordinator 因此不 ACK；重试仍先处理同一个旧 head。

**影响**：重复 Finder/Dock/系统打开已存在 dirty 文档可使所有后续系统打开停在 head；应用 store 与原生最新登记不一致，基线未转移。源文在本样本中未丢失。不能靠 ACK 未接管的旧事件绕过所有权确认。

**建议**：在处理任何 envelope 之前，按 coordinator 提供的最新登记合并每个文档的原生 owner，并确保所有正式接管/基线转移只使用该最新 owner。保持 envelope 的顺序与导航意图，保留目标 dirty/history/view；成功接管后再 ACK。补已缓存 dirty 文档、冷启动同身份多事件及 native list 期间又有新登记的用例。

**独立证据**：`review-m02-2d-attachments/probe.mjs`、`fixture.ts`、`probe-result.json`。fixture 复用作者 fixture，导入实际生产模块，仅 transport/控制点替换，不复制产品逻辑。探针前后所有纳入文件 hash 相同（changed=[]）。作者现有测试结果不计入本次独立结果。

## RV02-PRODUCT-002 — P1 / open：取消关闭已被原生执行但回包丢失后，界面无法恢复且重试永远使用过期 requestId

**位置（本探针指纹）**：`src/app/controller.ts:531–538` 只在 `finishClose(false)` 成功返回后解锁；`:500–502` 忽略 closing 期间新的原生关闭请求；`:524–528` 两个恢复按钮均重用旧 requestId。对应原生契约 `src-tauri/src/main.rs:311–334` 先清空 pending，再返回取消结果；重复同 ID 得 TOKEN_EXPIRED。

**可复现步骤**：打开 other/md，将 md 编辑为 dirty；以 requestId=review-cancel 请求关闭并在 dirty 弹窗点“取消”。模拟正式 `finish_close(false)` 的实际顺序：匹配 pending、清空 pending、随后丢失 IPC 回包（Promise reject）。Controller 进入退出失败面板。点“取消退出”再次发送已消费 ID，native 返回 TOKEN_EXPIRED；再点“重试保存”并在 dirty 弹窗取消，仍发送同 ID 并返回 TOKEN_EXPIRED。此后新 close-requested ID 也因 `closing=true` 被忽略。

**独立实际结果**：Chromium/WebKit 均记录 3 次 `finishClose(review-cancel,false)`：第一次 pending=review-cancel，第二/三次 pending=null；均未能关闭退出面板，调用 activate(other) 后 active 仍是 md，dirty 草稿保留、无 pageerror。此模型只替换 native finish transport，Controller/leave/workspace/buffers 全部为真实生产模块；不等同于实测原生 IPC 丢包。native 消费顺序由本轮源码静态确认。

**影响**：一次取消关闭回包丢失可使产品永久停留在退出失败界面，侧栏/编辑区 inert，新窗口关闭事件也不能恢复。此样本没有将 unknown 保存误判成功，没有丢弃 dirty。

**建议**：为关闭取消提供可重试、可确认的幂等结果（例如缓存已取消的 requestId；重试同一取消可以确认成功），并让 JS 在能确认 native 已取消/过期时完成本地解锁。恢复按钮与新 close request 需要单独的操作身份/状态协调，避免把所有新请求吞掉。不能简单把任意 finishClose 网络错误当作取消完成。

**证据**：`review-m02-2d-attachments/close-probe.mjs`、`close-probe-result.json`。两浏览器探针期间所有纳入文件 changed=[]。第一次脚本运行因宽泛 dialog locator 同时命中退出面板和 dirty modal 而中止，保留在 `close-probe-selector-error.json`，不计为产品失败；改用 `dialog[open]` 后上述两浏览器复现完整通过。

关键 SHA-256：

- `src/app/controller.ts`：`911de677f6c4d54a2ab739ce321c11fc61b4176e1d522c39fdda3e1a88e8b69f`
- `src/app/leave-coordinator.ts`：`d0194fb72087c157112f4d8d46766fc5ff428885fd2551cfb778e16db76459b5`
- `src-tauri/src/main.rs`：`7a6d25c10a69ba455385aba04da2552c2c85191ba376373f5a60d9bbb8e23189`

## RV02-PRODUCT-003 — P1 / open：未执行的 finish_close(true) 永不回包时，产品在已清空编辑器后永久冻结且没有恢复入口

**位置（本探针指纹）**：`src/app/controller.ts:514–516` 先设置 closeCommitted 并显示无按钮的“正在关闭…”；`:522–525` 清空 ProductReader、flushOwnership 后直接无界 await `finishClose(true)`。`:527–534` 的恢复入口仅在 reject 后出现。

**可复现步骤与实际证据**：真实产品模块打开 md，确认会话 flush 完成。替身只在 native transport 延迟 `finishClose(requestId,true)`，其 Promise 永不 resolve/reject，且请求尚未在模拟原生 gate 执行：pending 仍为该 ID、allowed=false，应用明确存活。Chromium/WebKit 都推进浏览器时钟 60,000 ms，心跳 interval 各实际执行 60 次，仍停“正在关闭…”，退出面板按钮为 []，buffers=[]、editor=null、mutationsFrozen=true、侧栏和工作区 inert。前后源码 changed=[]。这不是“原生已 exit 所以没有回包”的情况。

**影响**：一次未确认/未执行的关闭 IPC 挂起会使产品无限失去阅读与编辑界面，用户没有取消或重试入口。静态代码也没有该 await 的 deadline 或旁路恢复。样本使用 clean 缓冲，不假造 dirty 丢失。

**建议**：为 finish_close 等待增加有界的可见恢复状态，保持 close actor/请求身份；取消必须等原生确定取消同 requestId 后再恢复本地缓冲与输入。不能因 timeout 自动解冻或直接退出；也不能使旧 true 在取消确认后执行成功。补“native 未执行 + no reply”、取消 ACK 丢失、旧 true 晚到的共同回归。

**安全对照**：探针在完成缺陷观察后，绕过产品 UI 直接向 transport 模型执行确定的 false，再执行旧的延迟 true；后者按正式 Rust 的 requestId 契约被 TOKEN_EXPIRED 拒绝，allowed 保持 false。此对照只证明该可控模型没有用旧 true 偷渡退出，**不声称产品已具备取消恢复流程或实测原生 IPC 挂起**。

**save_session 永不回包独立结果**：同次两浏览器样本确认当前 beforeCommit 已有 6,000 ms session deadline。Promise 不返回时出现“重试保存/取消退出”；原 buffer 保留、freeze 解除；点取消后 native false 确认，退出面板隐藏。该路径未发现同类无入口缺陷，不把它与 finish_close 混报。

**附件**：`review-m02-2d-attachments/no-reply-probe.mjs`、`no-reply-result.json`。首次脚本对 save_session 使用“也会永久 freeze”的探针假设被真实代码推翻，原始观察保留 `no-reply-initial-expectation.json`；最终脚本按实际有界恢复预期验证通过，并独立保留 finish_close 缺陷结果。

关键 SHA-256：

- `src/app/controller.ts`：`6c654fbde9dd74b9384c561d77d5e5adee2ed5315d07dde59a07e6c835da38ad`
- `src/session/coordinator.ts`：`4e40fe8b56ffff872baf71e6d5a511925b973178dadc89469798b5cf2af131ae`
- `src-tauri/src/main.rs`：`7a6d25c10a69ba455385aba04da2552c2c85191ba376373f5a60d9bbb8e23189`

## 本轮源码指纹

完整前后指纹及操作输出在 `review-m02-2d-attachments/probe-result.json`。关键 SHA-256：

- `src/app/controller.ts`：`5a566bbec29263580216becdf3278de9a6c958906910b8c53845cffe2705aa28`
- `src/app/system-open-coordinator.ts`：`1f1bcd65034d45b241a13695d139011b6a8bddad79277ab87bb162bb65256eff`
- `src/app/text-session.ts`：`91c809ea421ac11760c621a2f1cf915dd74b0cb1763ba8ce3c8385a9502360a8`
- `src/app/editing-runtime.ts`：`5b43a446360b68955697d2fd99464c1a5caf130a8beefb19ef91ce364bfd1956`
- `src/app/product-reader.ts`：`90aa6de637bad66de8be7b332dfbf267d337ffde1a90997315798b5c541d40a6`
- `tests/product-editing/fixture.ts`：`0a2c5dd66d50aa85e40f60844929748c2504b771119b3282dc1b83826749ed8b`

## 已独立通过的其他边界

`review-m02-2d-attachments/boundaries.mjs` / `boundaries-result.json`：Chromium/WebKit 各 5 项，共 10 项通过，逐项前后 changed=[]：

- reselect 取消：目标与来源 dirty 文本、baseline 均保持，目标 group/view 保持，最新登记转移成功且无 releaseDocument；目标 undo 可返回 clean。
- unknown 保存：remove/window-close 均展示未确定结果，无 true finish、无 release，pending save 预约保持。
- reload 读取失败：完整 buffer projection（文本/revision/dirty/baseVersion）不变，undo 可用。
- close session 失败：冻结期间输入与 composition 被拒绝，新系统登记留队；确认取消后解冻并接管最新 owner，原 dirty 精确保留。
- 慢 text load → PDF → 原文档：加载期间旧编辑器解除挂载，快切后原 draft/mode 保持，未把原 view 写入慢文档。

## 待验边界

作者仍修改生产实现，001 正在自修；以上绑定各探针实际指纹，不作最终冻结通过声明。未跑本轮真实 default.app、系统键鼠、Finder/Dock、IME、真实原生 IPC 断联；已确认 no-reply 结论的故障注入层级为真实产品模块 + 可控 transport。
