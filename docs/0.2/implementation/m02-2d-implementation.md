# M02-2D 产品接线实施与验证

日期：2026-12-01（Asia/Shanghai）。作者交接报告，独立复查状态另见 review-m02-2d.md；不表示全部 54 项 AC 通过。

## 当前冻结结论（PRODUCT-004 后）

Controller `eb3c2820df1298c9e4f8debcc08992987935d6ccdb2ffe7fbdc124264501ca5e`，DocumentDialogs `b0351dec1defc42e6326c1bda717cd1b1b37966714849e927dae17f3c3066040`。作者产品回归 **76/76**，Chromium/WebKit各38项，无 skipped/unexpected/flaky，全部 pageerror 断言通过。M4B 未参与生产实现的独立复查 **22/22**，已在 `review-m02-2d.md` 正式关闭 PRODUCT-004；001/002/003 及磁盘精确确认也按该独立报告记录。

最终 default **0.2.0** 产品图谱回合 `tests/product-editing/native/evidence/product004-final1/result.json` 的状态是 **failed / Poll timed out**，不能引用历史15项通过作为当前hash的完整原生实证。最终hash实际通过10项前段检查及host字节核对，随后停在测试前端故意暂扣 true、尚未向原生发起的阶段；真实 cleanup 已全部 ACK，详情见下文。当前hash的原生全屏、暂扣 true 的6秒恢复和最终正常退出记 **unverified**。所有失败、临时报告最终快照、stderr与构建参数均保留。生产保持冻结，最终普通入口 release 由 root 另行构建、审计。

本线程在004最终源码上重新执行 `npm run typecheck` 和 `npm run lint`，均 exit 0；为避免干扰 root 正式 release，本次未重写 dist、版本或 scripts。76项原始 JSON/文本、最终源码哈希与检查记录位于 `m02-2d-attachments/product004/`。下文早期54项/529 unit/15项 native 属于历史检查点，不能覆盖本节最新限制。

## 真实默认服务产品验证方案（执行前记录）

使用独占 `/tmp/fast-file-m2d-target`，唯一 `dev.fast-file.m2d-product-probe` bundle id，独立临时安装 .app 与该 id 下的测试会话目录。不使用 M2B target、不连接或终止其他进程。构建默认 features、默认 handler 和 main capability，测试前端仅额外提供调度代码，直接 import 真实 AppController、nativeClient/text/desktop clients、工作区与产品 renderer factories，不复制产品行为、不增加 Rust 测试命令、WebDriver 或 eval 权限。

通过真实 LaunchServices `open -a` 授权临时源文件和报告文件；所有读取、基线、重复登记、保存与报告回写使用正式服务。调度通过真实 EditorView 事务与产品公开方法/按钮推动，覆盖草稿重复登记、混合 EOL/BOM 精确保存、冲突或重载、dirty 离开取消、system queue 接管、真实系统全屏状态和窗口关闭门控。报告文件自身通过正式 TextSession.save 原子回写。host 侧核对实际源文件字节，并只清理由本脚本启动的隔离 app。

这项验证是默认原生服务 + 真实产品模块图谱的自动调度验证，不是最终正常入口安装版的物理键鼠、Finder 手选、菜单或 IME 验收；不把合成 DOM 输入称为 trusted physical keys。macOS 辅助功能不可用时不重复尝试物理 IME，不伪造结果。

## 首次接通检查点

- 已写先行契约并接通 EditingRuntime/ProductReader、Controller/CommandRouter/main/AppShell；M1B navigation epoch/activate:false、splitter end 清理保持。
- 真实 Controller 产品 fixture 首轮 16/18，关闭 session 失败恢复入口修正后定向 2/2；追加快速导航身份回归后 Chromium/WebKit 共 20/20 通过。
- 新产品 unit/regression 继续跑；旧 Controller object-create 单测兼容已修，14/14 通过。
- root 对施工快照独立测得 eager JS gzip 168,280 bytes，低于 204,800；这不是最终预算报告。

此节为首次接通历史检查点；最终命令、原始结果、默认 .app 限制及 review 修复状态见本文顶部与末节。

### 原生全屏实验条件补记

前四次默认服务产品图谱样本中，编辑/保存/重载前段均实际运行；全屏实验页面 `visibility:hidden`、`hasFocus:false`。第四次已记录真实 preview ready stamp 与当前文档/领域 generation/revision 完全一致，协调器进入 `entering`，未观察到 confirmed actual=true。该隐藏窗口实验失败保留为诊断证据，不据此推断正常用户可见窗口点击链路失败。后续样本在全屏前请求 LaunchServices 前置并显式等待 visible+focus；环境仍不满足则该项记 unverified，继续验证默认服务编辑与关闭链路，不伪造 ready 或物理操作。

## 实施结果与独立 review 修复

- main 明确启用 editing/text/desktop；没有 editing 参数的旧 fixture 保留只读模块。ProductReader 隔离旧 PDF 二进制与新文本 snapshot，候选只改 previewRoot，源文唯一 EditorHost 在外。快速切换同步进入新文档等待空态或已有 buffer，capture 验证源文身份，未把 A 视图记到等待中的 B。
- 重复登记只采用最新 native owner/transfer 基线，不重读 dirty；system ready prefix 同身份多个 envelope 使用 latestRegistrations，保留 inputIndex 与加入顺序。ACK 等待 adoption；退出全屏失败抛错留队，未假接管。普通 switch/pin 不询问，remove/reload/reselect-merge/窗口关闭共用 LeaveCoordinator。
- 保存/撤销入口统一；仅源文真实焦点拥有文档 Undo/Redo，跨 native/DOM 回声合并。保存期间可编辑、重复保存串行最新内容。未知结果 query/cancel/正式授权磁盘精确核对均按 documentId 归属；磁盘不匹配保持预约。冲突覆盖 token 仅用一次；冲突 reload 的放弃凭据只绑定用户看到的 BufferVersion，新编辑不能沿用。
- 关闭 beforeCommit 冻结 mutations/登记 UI，6 秒 session deadline；生命周期提交后 clear 预览及父 scope、flushOwnership 后才调用 native finish。finish true/false 均有 6 秒 deadline，超时只显示恢复按钮。取消确认前保持 freeze；同 ID 原生 false 幂等 ACK 才解锁；closeRequestId/epoch 拒绝旧 gate 的迟到 ACK/timeout 改动新 gate。已有排队 remove 完成后取消退出，会恢复最新 active 的 dirty buffer，未留旧 editor。
- 预览查找、PDF 页码/翻页/缩放使用 M3B 真实 optional capability，经 lazy registry 透传；PDF 产品隐藏旧重复工具栏。全屏只在当前 ready stamp 匹配时进入，准备中 revision 变化通过取消/重等当前版本，退出恢复布局/源文选区/焦点。原生物理全屏状态的实测限制见下文。

独立报告 `review-m02-2d.md` 的 PRODUCT-001/002/003 均已由作者修正并补定向产品回归；是否关闭以独立 reviewer 更新该报告为准，本页不代写独立结论。002 的原生取消幂等由 M2B 所有者补入 CloseGate；本线程未修改 Rust。

## 当前实际验证

| 命令/样本 | 本线程实际结果 |
| --- | --- |
| `npx playwright test --config tests/product-editing/playwright.config.ts` | 最终 Chromium/WebKit 共 **76/76**（原54 + PRODUCT-004追加22）；05:16:40Z开始，37.7秒。覆盖 reader/operations/清理挂起、动态取消屏障、迟到 ACK 与新 gate、人的 modal 思考时间；完整断言 pageerror=[]。模拟 composition 不等于物理 IME |
| `npx playwright test --config tests/integration-shell/playwright.config.ts` | 修复 legacy retained reload body 的 link generation 兼容后完整 **74/74**；保留 M1B 两项 review 回归 |
| `npx vitest run --environment node` | PRODUCT-004首轮完整 **54 文件 / 529 tests passed**（包含其他线程已落测试，本线程执行的历史全仓快照）；root后续550项按root证据归属 |
| `npm run typecheck` / `npm run lint` | PRODUCT-004最终冻结hash上本线程重新执行均 exit 0；早期并行formatter TS2367失败保留，不作为本次结果 |
| `npm run build` | PRODUCT-004首轮快照 exit 0，正常 main/worker/offline 资产构建；并行formatter性能最终变更后的正式release由root另行构建。已知 vendor fs/path externalization 与大 lazy chunk 提示不作为功能通过证据 |
| 正常 main eager JS gzip(level9) | 精确值见 `m02-2d-attachments/budget.json`，204,800 bytes 上限；未修改预算 |
| 默认服务 `.app` 产品图谱 | PRODUCT-004前历史15项通过另存；最终0.2.0/eb3c回合 `product004-final1` **failed / Poll timed out**，前段10项实测通过，故障暂扣true后的计时恢复/最终退出未完成，不计全图谱通过 |

原始浏览器 JSON/文本、unit/typecheck/lint/build、预算与源文件 SHA-256 位于 `m02-2d-attachments/`。默认 .app 测试前端、启动脚本和每轮失败/最终结果位于 `tests/product-editing/native/`；构建 target 为独占 `/tmp/fast-file-m2d-target`，每次使用唯一 bundle id 与会话目录。历史通过轮正常退出；PRODUCT-004三个失败轮仅由host核对完整可执行文件路径后清理本轮自有进程，未把host终止算原生正常退出。

## 未验边界与预算归属

此前默认服务自动调度经 open/activate 后 WK 仍为 hidden/focus=false，对应 native fullscreen 明确记为 unverified，保留 4 次隐藏窗口全屏失败及 target/ready/native phase 时间线。PRODUCT-004前的12:45真实 CloseGate 对抗回合中，窗口曾实际 visible/focus=true，默认原生 fullscreen actual/confirmed=true、纯预览布局、合成 Escape 后恢复 normal 及同一 EditorView 身份均通过。这是历史实际系统状态验证，合成 Escape 仍不等于物理键盘验收；最终eb3c回合不能继承该通过结论。

物理中文 IME、实际 Finder“打开方式”/默认双击、物理原生菜单/按键、HTML iframe 物理 Escape、正常最终安装入口、最终 P95/RSS/DMG 包体不由本次自动调度证明。此前正常 main eager gzip(level9) 为 **172,728 / 204,800 bytes**，当时通过；最终性能模块与正式候选预算由 root/M4B 汇总，不能据本文说全部 54 AC 或 0.2 发布验收通过。pagehide/dispose 无自动写源文件路径。

12:41 的默认 .app 复跑（历史检查点）包含关闭 requestId/epoch/deadline、原生幂等 false 补丁，产品图谱八项检查与 host 磁盘字节核对通过，最终 `finish_close(true)` 观察到进程正常退出；该轮隐藏窗口的 nativeFullscreen 为 unverified。测试端未等待 closing=false 而提前回写报告的调度竞争已修正并保留 `post-review-probe-race-*` 失败证据，未放松生产 freeze。最终可见窗口组合对抗结果如下。

## 历史默认服务组合对抗回合（12:45，Asia/Shanghai；PRODUCT-004前）

在同一独占 target、全新 bundle id 下重建当前默认服务产品图谱，生产源码未改；真实 LaunchServices、保存服务和 CloseGate 完成 **15 项检查**。额外故障注入只在测试前端 transport：

1. false 先执行真实 Rust 取消，再丢弃 ACK。产品保持冻结并显示恢复入口，UI 重试同 ID false 获得真实幂等成功，原 dirty 内容与编辑能力恢复。
2. 下一次真实 Quit 建立真实 pending gate，测试 transport 暂缓 true，不向原生发起；6 秒后产品显示恢复入口且仍冻结。UI 调用真实 false 确定取消并恢复 reader，随后把旧 true 真正发给 Rust，得到 TOKEN_EXPIRED，未退出。
3. 再次真实 Quit 经明确放弃后正常 finish_close(true) 退出。host 检查源文件精确等于重载后的磁盘字节，没有取消退出自动保存。
4. 此次窗口 visible/focus=true，真实系统全屏确认进入、纯预览、合成 Escape 恢复和原 EditorView 身份保持通过。

这不是物理网络断联或物理键盘测试；它直接验证当前 TS 关闭 actor 与实际 Rust 幂等/迟到拒绝的组合。前次测试端阶段只有13ms而host轮询漏过的失败保留为 native-faults-handshake-*；host 改为读取持久 timeline 后本次全部通过，未放松产品 ready/freeze。最终结果 `tests/product-editing/native/evidence/result.json` 的 status、nativeFinishCloseExit、cancelDidNotSave、exactBomMixedEolSave 均为 passed。自有测试 app 已正常退出。

此处为12:45历史作者冻结点，之后响应PRODUCT-004独立review回派；本线程始终未commit/push/rebase。原独立 reviewer 因上游403无法继续，root将PRODUCT-001/002/003和confirmSaveByDisk复验交M4B；最终独立结论以该reviewer报告为准。

## PRODUCT-004 修复闭环与接口交接

原P1为生命周期已提交后无界等待 baseline release；独立复查又确认排队 remove 在close开始后新建reader clear的P2交错。最终修复覆盖后台operations/reader准备、fullscreen退出、precommit ownership/session、post-commit清理、finish/dispose各阶段的6秒可见恢复。超时不代表原生ACK、不解除freeze、不丢权限责任；清理重试持有同一真实Promise。beforeCommit在每个await后检查requestId/epoch，并在最终同步生命周期提交再次核验，旧session成功回包不能清新gate的buffers。

`DocumentDialogs`仅新增只读 `pending` / `whenSettled()` 观察接口（root明确授权的必要契约扩展），没有自动选择或改写人的决策。真实composition及dialog思考时间不计IPC期限，已有dirty remove弹窗和随后window弹窗各等待60秒的样本保持原语义。

取消先更新epoch并获得当前requestId真实false确定ACK，再动态join当前排队operations、最新readerTask与本actor clear；任一Promise身份改变即循环并再次核验epoch。旧remove后来产生的clear实际完成前保持freeze/不重建。迟到资源ACK后显式重试才恢复；再输入并聚焦后的同一EditorView、焦点、dirty文本/revision保持，旧任务不发送true。旧baseline cleanup责任仍由TextSession保留，后续关闭仍等待它。独立22项原样证据见 `review-m02-2d-attachments/m4b-final-20261201/product004-final-closure.json`；作者76项原始结果见 `m02-2d-attachments/product004/product-browser-final.{json,txt}`。

## 最终0.2.0 default回合的实际结果与限制

三个PRODUCT-004原生失败轮分别保存在 `tests/product-editing/native/evidence/product004/`、`product004-retry1/`、`product004-final1/`，全部保持failed。前两轮属于ce08旧hash；final1属于eb3c/b035最终hash，bundleVersion=0.2.0，二进制SHA-256 `6d0f0cf8da92842a15f5d0aba837fc5fd2f098cd5163d92f90427f29ada6c863`。各轮 `runtime-last.json` 保存实际正式save写入的最后报告；没有用最终报告文件写入失败推断产品buffer恢复。

final1真实前段10项：严格UTF-8/BOM/混合EOL读取、EditorView dirty、LaunchServices重复登记保留草稿/基线、实际原子保存、单次token冲突覆盖、dirty remove取消、prepare/reload、真实false执行后丢ACK仍freeze、确定同ID false重试恢复原dirty、恢复编辑。host另核对BOM/混合EOL精确保存与覆盖后的源文件字节。

最后报告时间 `2026-12-01T05:22:45.853Z`，stage=`held-close-before-native`，closeRequestId=`28ab269c-805c-4597-8d2a-c5f2eed20995`，epoch=5、committed=true、frozen=true。operations/reader/barrier/previewCleanup/committedCleanup均fulfilled；真实release-baseline和close-resources均在05:22:45.845Z ACK，session在.841Z ACK。测试transport于.846Z暂扣`finishClose(true)`，尚未调用native；该阶段退出面板“正在关闭…”无按钮，deadline:finish-close仍pending。其后产品6秒恢复、测试20/45秒等待均未继续写出报告，host最终poll timeout并清理自有进程，stderr空。不能将未执行true描述为原生true回包丢失，也不能把已ACK的cleanup描述为挂起。

测试窗口初始与全屏前均实际hidden/focus=false；`open -a`、AppleScript activate成功返回不代表窗口可见。M2B随后只读原生会话观测（05:26:35Z）为screen locked、frontmost loginwindow、active displays=[]，说明本轮后续可见/聚焦实验前提不足；该观察晚于最后报告，不能直接证明05:22时的锁屏起点，也不足以单独证明WK定时器停滞机制。不再重复相同隐藏前提整轮，不为此修改已独立验证的生产deadline。当前hash的原生全屏、暂扣true后的恢复及最终正常退出保持unverified；浏览器76项、独立22项与历史可见15项分别记录。

M2B原始系统观测及来源已归档到 [visibility-diagnostic-20261201](../../../tests/native-02/product-evidence/visibility-diagnostic-20261201/README.md)，JSON SHA-256 `18fd816a7603b5f5311d6b29fe933566c3abe4a50cfd46ecb75e92413fcefa38`。final1汇总位于 `tests/product-editing/native/evidence/product004-final1/diagnosis.json`，产物256个文件的SHA-256单列在 `frontend-artifact-hashes.json`；未修改原failed result。最终只读进程检查未发现M2D app或native runner，独占native窗口已释放。

增强telemetry仅在测试frontend：报告使用独立的真实TextSession持有已经LaunchServices授权的报告文件，通过正式read/save API回写；产品buffers保持原freeze。观察closeWait返回原Promise，不伪ACK、不替换cleanup、不把readOnly改为Promise.resolve。生产普通入口不导入observer。此次原生前端构建同时处于M3B性能模块施工窗口，原始build参数/产物记录保留；正式release由root在所有生产冻结后重建，本文不宣称该探针包等同最终普通入口候选。
