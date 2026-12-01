# M02-1 独立实现审查（M1A / M1B）

日期：2026-12-01（Asia/Shanghai）。分支：`codex/0.2-experience`。初审 HEAD：`ef56da44ad3f7d84625c9d827964d4dc132f7490`（当时为共享工作区未提交实现，初审以字节指纹为准）；修复复验提交：`9a3b3abe35e9dac91e39e649efb2ca4262c79dcf`。

最新结论：**RV02-M1-001、RV02-M1-002 均已在 `9a3b3abe` 的独立归档快照上复验通过并关闭。46 项浏览器检查、27 项定向单元测试全部通过；本次复验范围内无未闭环问题。** 本结论不覆盖复验期间已经开始修改的共享目录 M2D Controller/Shell，不构成完整产品或安装包验收。初审发现的 2 个 P2 及原始失败证据完整保留如下。审查仅写本页和专属附件，未修改生产源码、锁文件或 execution，未 commit。

## 修复独立复验：2026-12-01

读取作者 `m02-1b-review-fixes.md` 后，通过 `git rev-parse HEAD` 实际取得提交 `9a3b3abe35e9dac91e39e649efb2ca4262c79dcf`，标题 `feat: add compact reading lists and resilient layout interactions`，提交时间 12:13:44 +0800。使用该提交的 **git archive** 建立 `/tmp/fast-file-m1-recheck-9a3b3abe-evvy7rsr` 独立快照，node_modules 只通过 symlink 读取；Vite/Vitest cache、生成资源和运行目录均位于快照中。专用端口为 1477，未使用或停止作者 1466 服务。

复验过程中共享目录的 Controller/Shell 已进入 M2D 改造，因此所有执行均针对快照。快照 **972 个跟踪文件前后 SHA-256 全部相同**；新探针不替换初审附件。[提交、归档 SHA 与文件清单](./review-m02-1-attachments/recheck-9a3b3abe/snapshot.json)、[运行前指纹](./review-m02-1-attachments/recheck-9a3b3abe/fingerprints-before.json)、[运行后指纹（stable=true）](./review-m02-1-attachments/recheck-9a3b3abe/fingerprints-after.json)。

| 文件 | 被复验修复字节 SHA-256 |
| --- | --- |
| `src/app/controller.ts` | `2503631341f499c831380d1ca153df85b3a869636664914f403c9696b72fa656` |
| `src/ui/layout.ts` | `1b0ba4e986214d04f4e4f2729110557bb0fbf1517904a4f26ca2778a569668e3` |
| `src/ui/shell.ts` | `4e4db6e3e777d1ff19d4b06a7fffa99a92d61601514d45ff2200402144bd22d7` |

### RV02-M1-001：CLOSED / 独立复验通过

修复代码核查：Controller `112–115/140` 在 drop 接收时保存 epoch；`149–165` 在排队 picker 展示前及响应后核对意图，只对仍有效的取消/失败恢复 opener；`168–171` 使点击当前行也重申意图；`236–257` 使 accept/drop 采纳过期登记但不反向激活、不抢焦点，空列表有合法 fallback。

正确预期已直接作为断言验证：

- 早于箭头的 queued acceptBatch、尚未展示的 queued picker、已经开始的 picker、尚未 claim 的 queued drop、已经 claim 的 drop。较新选择始终保留 `other`，焦点留在 other 行，generation 不因过期批次增长。过期 queued picker 不展示原生对话框；其余成功登记仍加入列表。
- 点击当前行重申意图后，旧 picker 成功返回仍不切走。当前有效 picker/drop 正常激活最后成功项；取消 picker 仅恢复仍有效的 opener。
- 原独立两项失败用例保持原断言，现为 **2/2 通过**，`active=B`，旧 focus 恢复次数 **0**。
- 新增独立单元探针验证：过期 picker 拒绝只报错一次且不抢焦点；两个过期批次仍保留最新 registrationId、合法顺序及原 generation；**恢复前收到 drop，恢复后在 setWindowSize 尚未完成、pending drop 尚未 drain 时先发生新导航**，旧 drop 最终仍只接纳登记、不改变较新 active。
- 同时独立重跑作者 intent/ownership/Controller-order/window/command-router 定向回归，覆盖释放 owner、空列表 fallback 和 pending drop 的两个时点。

证据：[新的正确预期浏览器探针](./review-m02-1-attachments/recheck-9a3b3abe/browser.spec.ts)、[独立附加单元探针](./review-m02-1-attachments/recheck-9a3b3abe/unit-extra.test.ts)、[单元原始输出](./review-m02-1-attachments/recheck-9a3b3abe/unit.txt)。初审 `intent.test.ts`、`unit.txt` 和 `browser-probe.json` 未覆盖。

### RV02-M1-002：CLOSED / 独立复验通过

修复代码核查：WidthSplitter `50–69` 取消时不再提交或保留 origin preview，统一走 end；Shell `99–104` 清除 previewLayout 并重算有效布局。`55–64/77` 处理取消后惰性捕获的真实释放、后续手势和 dispose。

独立浏览器探针在 **sidebar/outline × Escape/pointercancel × Chromium/WebKit** 全部通过。实测拖动跨过已加载的 HTML iframe 后取消：previewLayout 立即清空，shield 和 ff-interacting 立即消失，preferred/effective 回到原值；取消后继续持鼠标移动不再调宽；真实 pointerup 后 `hasPointerCapture=false`、`releasePending=undefined`。**随后的第一次图标点击即关闭面板**，领域 visible 与实际显隐一致，再展开、8px 键盘调宽、切文档均保持一致。

额外在 700px 临时窄窗验证 outline preferred=400、effective=380：两种取消均不把 preferred 改成 380；Escape 收起覆盖面板后图标可重新展开；恢复 1180px 后实际宽度恢复 400；紧接的第二次拖宽可正常提交为 376，没有旧 capture/listener 干扰。700px 为覆盖边界探针，不宣称改变产品 800px 原生窗口最小值。

WebKit 原始 capture 事件记录可见 `gotpointercapture → pointerup → lostpointercapture`，随后图标的 click 正常到达。事件、前后状态和实际截图均在 [逐项精简观测](./review-m02-1-attachments/recheck-9a3b3abe/recheck-summary.json)；[WebKit 取消后布局截图](./review-m02-1-attachments/recheck-9a3b3abe/webkit-cancel-recheck.png) 已人工查看。

### 复验命令、结果和限制

| 执行（cwd 为独立快照） | 实际结果 |
| --- | --- |
| `vitest run --configLoader native --config docs/0.2/implementation/review-m02-1-attachments/recheck-9a3b3abe/vitest.config.mjs` | **6 文件、27/27 通过**：原独立 2 项、独立新增 3 项、作者及既有定向 22 项；[日志](./review-m02-1-attachments/recheck-9a3b3abe/unit.txt) |
| `playwright test --config docs/0.2/implementation/review-m02-1-attachments/recheck-9a3b3abe/playwright.config.mjs`，`M1_RECHECK_OUTPUT` 指向本页附件目录 | **46/46 通过**，Chromium 23、WebKit 23，21.5s；独立新增探针 24 项 + 作者 review 回归 22 项；0 failed / 0 flaky / 0 skipped；[日志](./review-m02-1-attachments/recheck-9a3b3abe/browser.txt)、[原始 JSON](./review-m02-1-attachments/recheck-9a3b3abe/browser-results.json) |
| tracked source 指纹检查 | 972 文件前后相同，`stable=true` |

复现准备顺序为：git archive 该提交到独立目录 → 建立 node_modules 只读使用的 symlink → 将本次 recheck 探针按相同目录结构复制进去 → `node .../prepare-snapshot.mjs` → `node .../server.mjs` → 上表单元/浏览器命令。server.mjs 用 Vite API 的 `configFile:false` 与快照内 cacheDir，避免共享配置缓存或写共享 node_modules。

归档不包含正常 postinstall 生成的 HTML bridge/diagram runner/PDF 附件，第一次 setup 尝试因此出现 HTML bridge 404；watch:null 的服务在资源生成后也需重新启动。已在快照内从该提交源码补生成资源，[资源指纹](./review-m02-1-attachments/recheck-9a3b3abe/generated-assets.json)、[生成日志](./review-m02-1-attachments/recheck-9a3b3abe/setup-assets.txt) 留存，HTML smoke ready 后再执行最终测试。窄窗探针最初错误地尝试点击被覆盖面板挡住的顶栏图标，随后改用规格允许的 Escape 收起；对应 `setup-*` 与 `probe-overlay-dismissal-correction*` 日志保留，**均未计为产品失败或最终通过结果**。

本次不重跑全体 74 项作者浏览器、全库 typecheck、完整 M1 原生或真实 WKWebView 安装包；仅独立关闭 001/002。共享目录后续 M2D 改动应另按其提交和产品链路验证，不能继承本次固定提交的结论。

## 初审记录（保留原始发现与失败证据）

## 范围、依据和版本

已读 `docs/specs/0.2/` 全部规格，以及 implementation 的 `02-domain-and-session`、`06-ui-and-interaction`、`m02-1a-contracts`、`m02-1a-implementation`、`m02-1b-implementation`。逐段检查实际 domain/store、TS/Rust session、registry、Controller、Shell、布局/拖动/文件名、MD/HTML capture。对 v1 缺 pinOrder 的回退额外读取了 HEAD 的旧 TS 校验和 Rust 校验实现，确认其规则是任一固定项缺序号时，整组按 pin 时间及 ID 重建，再生成显式数组。

编辑/保存/实时预览、完整工具栏与诊断浮层、HTML 源文对照、原生系统全屏的产品接入属于后续阶段；本轮不将这些缺失列为 M1 缺陷。code/text 未注册 adapter 时明确 unavailable 的边界也正确保留。`ReadLease.kind` 的 root 扩型已在当前源码中看到。

审查初始与后续并行收尾确有变动，不能共用一个“通过”结论：

- [初始全量指纹](./review-m02-1-attachments/fingerprints-start.json) 记录 11:51 左右开始时状态；该状态不是最终被测指纹。
- [浏览器探针](./review-m02-1-attachments/browser-probe.json) 包含实测前后 SHA-256，`stable:true`；两个 findings 均针对此版本。
- [单元指纹](./review-m02-1-attachments/unit-fingerprints.json) 含最终运行前后全部 src/domain-test 指纹。该次仅 `src/editor/host.ts` 在运行中变化，它未被本组测试导入；本次 M1 运行依赖和发现涉及的 Controller、Store、session、UI 均稳定，`m1ScopeStable:true`。不据此声明并行 M2/editor 版本通过。
- [原生指纹](./review-m02-1-attachments/native-fingerprints.json) 是复制到独立临时 Cargo 项目的实际字节；原生记录末尾 `SHARED_SOURCES_CHANGED_DURING_FROZEN_RUN []`。使用独立 `/tmp/fast-file-review-m1-native-target`，无 Tauri 运行实例、无共享 target/锁文件写入。

交付前再次检查时，后续并行阶段已开始修改 `broker.rs/registry.rs`，以及 editor/renderer service 和 `renderers/contracts.ts`；这些变动发生在上述测试后。[交付时指纹](./review-m02-1-attachments/fingerprints-final.json) 和 [被测版本与交付版本差异](./review-m02-1-attachments/tested-vs-delivery.json) 记录这一点。**41 项原生通过结论只属于 native-fingerprints 对应的冻结字节，不覆盖后来的 broker/registry；单元结果也不替代后续接口版本的 typecheck。** 两个发现直接涉及的 Controller、layout、Shell 字节在本轮浏览器测试至交付时仍未变化。

关键实测 SHA-256：

| 文件 | SHA-256 |
| --- | --- |
| `src/app/controller.ts` | `c48628e10f06f02637e252596ddef52a2eb79a4595376cc50339bbcf42e577a0` |
| `src/app/document-store.ts` | `e575f6f729a148f40666faf91b427a963910e61f976562b9e6de05a68de6e885` |
| `src/ui/layout.ts` | `ff3162d8c4b52e36b13840c8f2c621e2779ed8d028bf49a56d57ff493161f5f3` |
| `src/ui/shell.ts` | `2fbdb2cb803770d4357990ca2c209b57611ecde23a0b59266cc0fb633a3275c1` |
| `src-tauri/src/session.rs` | `1cb8b714fbe1be47f6796290a2a2bbc0008cdb49c0fdfb92139ccdbb3e27ff31` |
| `src/renderers/markdown/adapter.ts` | `93a0e11b0ef04d1c7e459d56ee64369435620fc4c1e0bffd02e6294be51df0ac` |

## RV02-M1-001 — P2：排队的打开批次覆盖更新的导航意图

**状态：CLOSED。已在修复提交 `9a3b3abe` 的独立快照上复验通过，见上文；以下为初审触发、影响及原始失败证据。**

位置：`src/app/controller.ts:219–228`（`acceptBatch` 和 `commitBatch`）；同类 picker 路径在 `148–154`，外部 drop 路径在 `112–115` / `139`。`acceptBatch` 只在入队时递增 intent，执行提交时没有核对捕获的 intent；`commitBatch` 总以默认 `activate:true` 登记并把焦点移到活动行。同步箭头只保护 RendererHost generation，无法阻止后续旧批次重新 dispatch 激活。picker 另会在 finally 无条件恢复打开前的焦点。

**触发与影响：** 会话写入等操作使登记队列暂时阻塞，较早的打开批次已经到达，而用户随后使用侧栏箭头或点击切到另一文档。队列恢复后旧批次仍激活自己的最后成功项，并把侧栏焦点移过去，覆盖用户较新的选择。这违背 implementation 02 §3 的“最新意图胜出”和 AC02-53 的连续导航要求。成功登记仍须保留；问题不要求丢弃新文件或误释放新 owner。

可重复浏览器步骤（真实 Shell/Controller，NativeClient 是可控 fixture）：

1. 在 fixture 打开 `md,other,html`，显示顺序 `html,other,md`，活动为 html。
2. 阻塞 `saveSession`，关闭后台 md，让 `close()` 停在 `coordinator.flush()`。
3. 将打开 pdf 的成功批次交给 `acceptBatch`，它排在 close 后面。
4. 焦点留在 html 行，按下箭头；立即得到 `active=other`。
5. 释放写入。较早的 pdf 批次提交后，**实测 active 和焦点均变为 pdf**。期望继续保留较新选择 other，同时正确接纳 pdf 的登记和列表条目。

证据：

- [独立 Controller 测试](./review-m02-1-attachments/intent.test.ts) 两项均在最终断言失败，`D != B`：待完成 picker + 新箭头，以及阻塞 close / 排队 acceptBatch + 新箭头。后者断言后台条目已移除，保证实际进入 close/flush 通道。picker 用可控 Promise 注入，不声称用户能在原生模态选择器内物理按侧栏箭头。
- [单元原始输出](./review-m02-1-attachments/unit.txt)：picker 还记录 `old focus restored:1`；两项属于同一个 intent 管理问题。
- [浏览器原始观测](./review-m02-1-attachments/browser-probe.json)：Chromium/WebKit 均为 `selectedBeforeResult:other`、`selectedAfterResult:pdf`、`focusedAfterResult:pdf`；[Chromium 截图](./review-m02-1-attachments/chromium-queued-open.png)、[WebKit 截图](./review-m02-1-attachments/webkit-queued-open.png)。

**建议修复：** 所有打开入口在接收用户/系统意图时捕获同一导航 epoch，队列执行和原生响应返回后均核对。过期成功登记按明确规则接纳/回收，避免默认激活与焦点恢复；复用现有 `REGISTER_BATCH activate:false` 时须正确处理空列表及新条目。不要只修 picker 而遗漏 `acceptBatch` / claimDrop。回归需包含较早批次晚提交、较新箭头、当前批次正常激活、取消 picker 焦点及 registrationId 所有权。

当前 `reselect()` 在 `203/209` 已使用 intent 检查；其旧结果只回收或更新登记 owner，不再反向切换 active。该旧问题不重复登记，本 finding 是仍未采用同一规则的打开批次。

## RV02-M1-002 — P2：取消两侧调宽后残留 previewLayout，遮蔽后续显隐和宽度操作

**状态：CLOSED。已在修复提交 `9a3b3abe` 的独立快照上复验通过，见上文；以下为初审触发、影响及原始失败证据。**

位置：`src/ui/layout.ts:49–54`，以及 `src/ui/shell.ts:99–104`、`178–185`。

WidthSplitter 结束时，包括取消，都会调用 `preview(origin)`；取消不调用 `commit`。Shell 的 preview 回调总是设置整份 `previewLayout`，只有 commit 和 resize 清除它。于是 Escape/pointercancel 后虽然宽度看似恢复，临时对象仍覆盖所有后续 `state.layout`。`renderLayout()` 优先读这个旧对象。

**触发与影响：** 拖动侧栏/大纲分隔线后 Escape 或 pointercancel，再按收起/大纲图标。领域状态和会话已保存 `visible:false`，实际面板仍可见；侧栏按钮继续显示“收起”，反复点击不能正常显隐。键盘调宽也可能从旧 effective 宽度推进，第一次按键清掉临时状态后才恢复正常。窗口 resize 或下一次成功的 splitter commit 才能清除残留。取消操作因此留下长期状态，UI 与下次恢复的布局不一致。

独立复现：

1. 1180×800、打开 md，侧栏 228、大纲 216。
2. 在对应分隔线 y=200 处拖动 40px，按 Escape 再释放鼠标；另一路通过 pointercancel 取消。
3. 点“收起侧栏”或顶栏“大纲”。
4. **实测** 对应 `layout.*Visible=false`，但面板 computed display 仍非 none，`previewLayout` 仍含旧 `*Visible:true`。期望取消后清除临时布局，后续显隐马上使用最新领域状态。

证据：[探针源码](./review-m02-1-attachments/browser-probe.mjs)、[JSON 结果](./review-m02-1-attachments/browser-probe.json)。Chromium/WebKit × sidebar/outline × Escape/pointercancel 共 **8/8 场景复现**。示例截图：[侧栏 Chromium](./review-m02-1-attachments/chromium-sidebar-Escape.png)、[大纲 WebKit](./review-m02-1-attachments/webkit-outline-pointercancel.png)。JSON 同时记录 preferredVisible=false 和 effectiveVisible=true，可排除仅截图误读。

**建议修复：** 给 splitter 明确的结束/取消清理回调，取消时清除临时 previewLayout，再基于当前 state 重算 effective，不应把 origin 写成仍然有效的临时快照。取消不提交/覆盖 preferred 宽度。复查需覆盖“取消后立即显隐/键盘调宽/切文档”，并在 preferred 宽度受窄窗裁剪时确认取消仍保留原 preferred 值。

## 实际验证结果与覆盖

| 检查 | 本轮实际结果及边界 |
| --- | --- |
| `python3 docs/0.2/implementation/review-m02-1-attachments/run_unit.py` | 14 文件，**116 passed / 2 failed**。114 个既有 domain 测试通过；新增 2 项独立模型/负向验证通过；2 个 intent 回归断言失败，均属于 RV02-M1-001。脚本正确返回 1，不能把本次视为全绿 |
| 独立顺序模型 | 3000 次确定性同组/跨组/空组/自锚点/未知 ID/过期锚点移动，逐次与独立数组模型比较；active 和 v2 可序列化不变量一致 |
| 独立 v2 负向样本 | 重复 addedSequence、运行时 registrationId/dirty 泄漏、语言与 kind 不符、ViewState kind 不符、缺 wrap、Infinity、未知/重复 order、非空 active=null、NaN 宽度、未来 schema 均拒绝；text/code 偏好/语言 roundtrip 保持 |
| `python3 docs/0.2/implementation/review-m02-1-attachments/native_probe.py` | 冻结真实原生服务源码，独立 Cargo 项目 / target，**41 passed / 0 failed**；[完整日志](./review-m02-1-attachments/native.txt)。包含实际 v1 原字节备份/既有备份不覆盖/幂等迁移、未来或坏版本锁写、v2 严格元数据/顺序、text/code/HTML 状态、迟到 release owner 保护。不是重新运行完整 Tauri 57 项，也不是安装包验收 |
| 专用 1477 端口浏览器探针 | Chromium 和 WebKit 均完成；8 项取消后显隐样本 + 2 项队列打开样本确认两个 findings。前后 UI 文件指纹一致。未停止/复用作者 1466 服务 |
| 现有源码与作者测试对照 | 核对新加入倒序、激活/重载不排序、pin/unpin 默认落点、关闭 MRU 分离、MOVE 原子锚点、即时跨组导航和 generation、空组/无效/ESC 拖动、单行/尾省略、300ms/30px/s、hover 操作零占位、preferred/effective、1px+6px/521px、临时跨 iframe 捕获层、MD/HTML capture 保留偏好。未据阅读源码宣称物理交互验收通过 |

作者最终报告的 347 TS、57 Rust、52 Chromium/WebKit 结果属于作者各自记录，本报告未将其当成本轮独立完整重跑结果。当前 reselect 过期响应、ReadLease.kind 扩型、WebKit 中线最小边界填满的修正已以本轮指纹为准，不借较早源码发现重复立项。

## 复现方式和后续复查

附件全部位于本页同级 `review-m02-1-attachments/`。浏览器探针使用：

```sh
npx vite --config tests/integration-shell/vite.config.ts --host 127.0.0.1 --port 1477 --strictPort --bypass-lock
node docs/0.2/implementation/review-m02-1-attachments/browser-probe.mjs
```

`--bypass-lock` 仅绕过 Vite 对同项目另一个 dev 进程的检查，端口独立，未终止作者服务。原生探针不写共享生产文件或锁文件。两项负向 Controller 测试应在修复后变绿；当前浏览器脚本记录已知错误状态，复查时应比较是否保留 newer active 和显隐一致。

后续原实施线程修复后，应重新记录发现涉及文件及依赖指纹，在新字节上重跑专属样本和相关回归，再更新每项状态；不能沿用本轮旧结果宣布新版本通过。真实 WKWebView 的物理 pointer/跨 iframe/原生菜单、安装包会话重启及性能预算仍未由本审查验证，不等同于发现新缺陷。
