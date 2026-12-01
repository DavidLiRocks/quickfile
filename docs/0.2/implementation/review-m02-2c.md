# M02-2C 阅读工作区独立审查

日期：2026-12-01（Asia/Shanghai）。分支 `codex/0.2-experience`；初审取样 HEAD 为 `ed70dbe99ccc1e809630e00774802f92604b3a37`，修复复验取样 HEAD 为 `b9314cf79f849cd9481a698492a710ea7a706603`。M2C 文件在取样时尚未提交，**两次审查分别以记录的 SHA-256 为版本依据**。

最新结论：**RV02-WORKSPACE-001–004 均已独立复验通过，状态 CLOSED。原独立复现及新增边界共 52/52 浏览器检查通过，10/10 单元、工作区依赖闭包 typecheck 通过；本次修复复验范围内无新发现或未闭环问题。** 初审 4 个 P2、失败日志与 trace 保留如下。本轮只写本页和专属附件，未改生产文件、锁文件或 execution，未 commit；root 的两张施工产品截图保持原字节。该结论不替代 SEARCH-001 的独立复验或后续产品统一测试。

## 修复独立复验：2026-12-01

读取作者修复说明及 `tests/workspace/evidence/review-after-manifest.json`，将当前 src、tests/workspace 和必要配置复制到新快照 `/tmp/fast-file-m2c-recheck-06y62gah`。仍用专用 1478 端口，Vite/Vitest cache 位于快照内，node_modules 仅经 symlink 读取。**167 个输入文件运行前后完全一致；7 个 M2C 生产文件与作者修复冻结清单逐一相同，交付复验结果时共享目录中的这 7 个文件也仍相同。**

修复字节：

| 文件 | 复验 SHA-256 |
| --- | --- |
| `src/ui/reading-workspace.ts` | `27c610f18034bab53088b51abcec33df8ecccd1f77312fd483ec94e4d58a8d96` |
| `src/ui/reading-splitter.ts` | `a6a6cb02b8b2f886901f7cb22bf0ab8b29f5fa168ee76de027d69a89048e0c07` |
| `src/ui/source-search.ts` | `7b0907424e8f53e7275461f84091fb508a9cf7dd2a5ae5e0967e6337f431c516` |

其余 4 个 M2C 生产文件与初审指纹相同。全量证据：[新快照起始指纹](./review-m02-2c-attachments/recheck-repairs/reviewer-snapshot-start.json)、[结束指纹及原附件保留检查](./review-m02-2c-attachments/recheck-repairs/reviewer-snapshot-end.json)、[作者冻结清单副本](./review-m02-2c-attachments/recheck-repairs/author-review-after-manifest.json)。

复验沿用原正确预期，不改断言：原 reviewer.spec.ts 原字节复制为 [original.spec.ts](./review-m02-2c-attachments/recheck-repairs/original.spec.ts)，原 8 项现 **8/8 通过**；原真实键盘与 WebKit 事件脚本也复制到新附件目录执行，原失败输出未覆盖。

| 原 ID | 状态及独立复验结论 |
| --- | --- |
| RV02-WORKSPACE-001 | **CLOSED**。当前正向/反向主选区重新解析命中；真实方向键选 HELLO 后替换得到 `hello FOUND hello`，两浏览器 correct=true。非匹配非空选区拒绝、折叠光标从当前位置解析、一次替换一次 undo 均通过。独立新增 Promise gate 使选区在导航 await 后再次改变，最终提交正确拒绝，revision=0，原文未改 |
| RV02-WORKSPACE-002 | **CLOSED**。原 WebKit 首次模式 click 现在立即进入 source，第二次仍为 source；pointerup/lostcapture 正常清理。pointercancel/lostcapture、切文档、第二次拖动、取消后 dispose 等作者回归独立重跑通过；新增“取消后先缩窄至 521px 工作区再松鼠标”仍保留 preferred=.7 / effective=.5，首次按钮可用；不先按 Escape 而直接在拖动中 dispose，外部按钮首次 click 也有效 |
| RV02-WORKSPACE-003 | **CLOSED**。原更多菜单 Enter 同步偏好用例返回可见更多入口，未留隐藏 focus。直接编辑 Space、撤销 Enter、打开二级工具层并 Escape 返回入口的定向回归均独立通过。源码在关闭 overflow 菜单时恢复入口，再将焦点交给需要打开的新层 |
| RV02-WORKSPACE-004 | **CLOSED**。新问题到达及严重度重排不再销毁原恢复动作节点；回调会更新。独立追加两个同名动作，第二动作保留节点/焦点并执行其最新回调；原问题移除可在面板内 fallback；最后一条问题由当前动作清除时，浮层关闭并回到可见 owner；编辑器在面板外持有焦点时清除最后一条问题也不抢焦点 |

新增边界源码为 [boundaries.spec.ts](./review-m02-2c-attachments/recheck-repairs/boundaries.spec.ts)。原键盘复现的实际/期望：[keyboard JSON](./review-m02-2c-attachments/recheck-repairs/reviewer-keyboard.json)；WebKit 首次 click 的新事件记录：[splitter JSON](./review-m02-2c-attachments/recheck-repairs/reviewer-splitter-webkit.json)。

本次实际执行：

| 命令/范围 | 结果 |
| --- | --- |
| `playwright test --config docs/0.2/implementation/review-m02-2c-attachments/recheck-repairs/playwright.config.mjs` | **52/52 通过**，Chromium 26 + WebKit 26，17.2s；原独立 8 项 + reviewer 新增 12 项 + 作者修复定向 32 项，0 unexpected/flaky/skipped；[原始日志](./review-m02-2c-attachments/recheck-repairs/browser.txt)、[原始 JSON](./review-m02-2c-attachments/recheck-repairs/browser-results.json)、[逐项观测摘要](./review-m02-2c-attachments/recheck-repairs/summary.json) |
| 原 reviewer-keyboard.mjs / reviewer-splitter-webkit.mjs | 键盘两引擎得到正确替换；WebKit afterFirstClick.mode=source，不再需要第二次点击；脚本日志分别为 [keyboard.txt](./review-m02-2c-attachments/recheck-repairs/keyboard.txt)、[splitter-webkit.txt](./review-m02-2c-attachments/recheck-repairs/splitter-webkit.txt) |
| 快照工作区单元 `vitest run --configLoader native --config .../recheck-repairs/reviewer.vitest.config.mjs` | **10/10 通过**；[日志](./review-m02-2c-attachments/recheck-repairs/unit.txt) |
| 快照 `tsc --noEmit --project tests/workspace/tsconfig.json` | exit 0，输出无诊断；[日志](./review-m02-2c-attachments/recheck-repairs/typecheck.txt) |

源码静态复核与运行结果一致：SourceSearch 在导航、单项替换及提交前核对主选区和 revision；ReadingSplitter 对取消后的惰性 capture 维护独立释放清理；更多工具的焦点恢复使用可见 owner；诊断按稳定 issue/action 身份复用 DOM、更新回调，并在原节点消失时选择可见 fallback，外部 owner 不受影响。

本轮没有重跑作者完整 68 项工作区套件或全库测试；已单独重跑其中 32 项修复回归，并用 reviewer 原样本和边界补足。SEARCH-001、Controller/EditingRuntime 主链、真实 WKWebView/IME/安装包与统一产品回归仍由各自任务验证，不能继承本次组件快照结论。

## 初审记录（保留原始失败证据）

## 审查边界与冻结版本

已读 `m02-2c-contracts.md`、最终 `m02-2c-implementation.md`、0.2 UI/检索/诊断设计与相关产品验收。审查范围是 ReadingWorkspace、SourceSearch/分片索引、ReadingSplitter、DiagnosticStore 和 DocumentDialogs；只读取 EditorHost/BufferStore/源文命令/formatter 作为组件契约依赖，未接管 Controller/EditingRuntime 主链 generalreview。

实际代码和 `tests/workspace` 被复制到独立 `/tmp/fast-file-m2c-review-2wybaiz8`，node_modules 通过 symlink 读取，Vite/Vitest 使用快照内独立 cache，浏览器专用端口 **1478**。未使用作者 1463 或 M2D 1484 服务。快照 164 个输入文件前后不变；期间共享目录改动集中在 system-open/Controller/EditingRuntime/ProductReader 及作者 Vite cache 配置，**没有改变这次发现涉及的 M2C 生产字节**。

最后将被测 7 个 M2C 生产文件与作者 `tests/workspace/evidence/manifest.json` 的最终冻结清单逐个比较，全部相同。因此本页的 findings 针对作者最终交付字节，不是修复 count 或 syncEnabled 之前的施工版本。

| 文件 | SHA-256 |
| --- | --- |
| `src/ui/reading-workspace.ts` | `38e319d69fd75bde55613cb37a017a555da405a5547fba6b41f3679d96f0115a` |
| `src/ui/reading-workspace.css` | `024629a14d56ac92ef9da27677dcc036616ef5aaa196af1a58d761c41e9557fd` |
| `src/ui/reading-splitter.ts` | `6412b251076b2d699cfe5540e54a87f9b961bd97e5b54a5bc3024e901b0211bd` |
| `src/ui/source-search.ts` | `da57fbf1175107dd4e5f49ce406c4930a7c0b7c2770316a58ff4c59b3865f510` |
| `src/ui/source-search-task.ts` | `a187521083d71dafa1c2211f782ec1ebf04acca77e81d5b1c0fe942ad50dd513` |
| `src/ui/document-dialogs.ts` | `28e5e8ee2dbda8cb1bd4c3d4834d4cac9f961ba45f98b29a294fc45618934afa` |
| `src/app/diagnostic-store.ts` | `0c280635fe7754ce42941224a3204eff87139bf7d065f326610579d4e05b8292` |

[取样与既有截图指纹](./review-m02-2c-attachments/reviewer-snapshot-start.json)、[快照末次指纹/共享变动/截图保留检查](./review-m02-2c-attachments/reviewer-snapshot-end.json)。

## RV02-WORKSPACE-001 — P2：单项替换使用旧命中，忽略用户后来选择的匹配

**状态：CLOSED；修复后独立复验通过，见上文。以下为初审原始行为与证据。** 旧位置：`src/ui/source-search.ts:131–140`、`145–160`，关键选择分支是 **151 行**。

SourceSearch.navigate 更新 `this.selected`，但随后发生的 EditorView selection-only 变更不会使它失效。replace(false) 在 selected>=0 时直接取旧缓存下标，没有核对当前选区；revision CAS 只保护文本变化，无法保护同 revision 下用户移动的选区。因此“替换”会修改用户当前没有选择的另一处源文。

可重复步骤：

1. 打开 fixture 默认 md，正文含 `hello HELLO hello`；搜索 `hello`（不区分大小写），点击“下一处”选中第一处。
2. 让 `.cm-content` 获得焦点，用 `→` 折叠到第一处末尾，再 `→` 到第二处开头，连续 5 次 `Shift+→` 选择 **HELLO**。期间不修改正文，revision 仍为 0，查找面板仍打开。
3. 在“替换为”输入 FOUND，点击“替换”。
4. **实际**：`FOUND HELLO hello`；**预期**：`hello FOUND hello`。真实键盘后的当前源文选区为 `{anchor:17,head:22}`，实际却替换 11–16 的旧命中。

证据：[真实方向键复现脚本](./review-m02-2c-attachments/reviewer-keyboard.mjs)、[两引擎源文/选区/实际与期望 JSON](./review-m02-2c-attachments/reviewer-keyboard.json)、[日志](./review-m02-2c-attachments/reviewer-keyboard.txt)。初始独立负向样本另用可控 selection-only dispatch 选择第三处，也在两引擎替换了第一处，见 [原始逐项观测](./review-m02-2c-attachments/reviewer-observations.json)。

建议：单项替换提交前核对 EditorView 当前主选区是否仍等于缓存命中；失效时依据当前源文选区重新定位，或拒绝并明确要求重新选择。不要只增加文本 revision 检查。验证同 revision 选区切换、反向选区、非匹配选区，以及一次替换/一次 undo。

## RV02-WORKSPACE-002 — P2：WebKit 中线 Escape 取消后吞掉第一次按钮点击

**状态：CLOSED；修复后独立复验通过，见上文。以下为初审原始行为与证据。** 旧位置：`src/ui/reading-splitter.ts:49–63`，关键是 **55 行**在 Escape 路径立即 `releasePointerCapture`。

ReadingSplitter 取消时移除 pointerup 监听并立刻释放 capture。WebKit 的这一事件序列会丢失原拖动的 pointerup；用户接下来的首次按钮 pointerdown/up 虽在按钮上，click 却派给了旧分隔线。比例和 shield 看起来都已恢复，但第一次真实按钮操作无效。与 M1 外侧 WidthSplitter 的修复相比，这个独立中线实现仍保留了相同的错误释放时机。

复现：默认 md 对照视图，按住 `.rw-separator`，拖入右侧 opaque iframe 区域；按 Escape，再释放鼠标；随后点击“源文视图”。**首次点击后 mode 仍为 split，第二次点击才变 source**，原 splitRatio 保持 .5。

证据：[专属 WebKit 事件探针](./review-m02-2c-attachments/reviewer-splitter-webkit.mjs)、[原始事件及两次点击后的 ViewState](./review-m02-2c-attachments/reviewer-splitter-webkit.json)：

```text
拖动: pointerdown(separator) → gotpointercapture → lostpointercapture
首次按钮操作: pointerdown(source button) → pointerup(source button) → click(separator)
再次按钮操作: pointerdown(source button) → pointerup(source button) → click(source button)
```

独立 Playwright 中该正确预期 Chromium 通过、WebKit 失败，见 reviewer-browser-results.json。建议取消时立即停止调宽、恢复预览和清除 shield，但将惰性捕获清理协调到真实 pointerup/lostcapture；覆盖 pointercancel、再次手势、切文档和 dispose 的清理。保留中线 1px/6px、2%/260px 参数，不能直接套外侧栏参数。

## RV02-WORKSPACE-003 — P2：“更多”直接命令执行后焦点留在隐藏菜单或丢到 body

**状态：CLOSED；修复后独立复验通过，见上文。以下为初审原始行为与证据。** 旧位置：`src/ui/reading-workspace.ts:218–219`，关联 `closeMore` 的 **411 行**。

工具点击包装器无论是否在更多菜单中，都 `closeMore(false)` 后执行命令。打开二级工具浮层的命令会另设焦点，但同步滚动、Markdown 直接编辑、撤销等直接命令没有后续 focus。键盘刚操作的按钮因菜单隐藏而不可见，焦点没有返回任何可见的工作区 owner。

复现：800×600 打开默认 md，打开“更多工具”；聚焦菜单内“同步滚动”，按 Enter。命令确实改变偏好、菜单已关闭。**Chromium 的 activeElement 仍为隐藏菜单中的同步滚动按钮，hiddenAncestor=true；WebKit 的 activeElement 变为 body**。此时没有可见键盘焦点，后续连续操作和 Escape 不再从原工具入口进行。

证据：[独立负向测试](./review-m02-2c-attachments/reviewer.spec.ts) 的 direct more-menu 场景，以及 [逐项观测](./review-m02-2c-attachments/reviewer-observations.json) 的 focus-after-command。测试断言期望返回更多入口；原始观测也证明不只是返回了另一个合理控件，而是实际停在隐藏控件/body。

建议：执行直接菜单命令时恢复更多入口或明确的编辑器焦点；会打开新浮层的命令将焦点交给新浮层。可统一安排在关闭菜单后再执行命令，但不能让异步控制更新重新把焦点移回隐藏按钮。验证键盘 Enter/Space 和直接编辑/偏好/撤销各类命令，避免只覆盖“标题级别 → 浮层 → 关闭”的正常路径。

## RV02-WORKSPACE-004 — P2：诊断浮层打开时新问题到达会销毁当前焦点

**状态：CLOSED；修复后独立复验通过，见上文。以下为初审原始行为与证据。** 旧位置：`src/ui/reading-workspace.ts:140–143`、`383–387`，关键是 **387 行**无焦点保留的 `replaceChildren`。

诊断订阅在浮层已打开时重建全部行与按钮。原先正在操作的按钮即使对应诊断仍存在，也被删除并换成新 DOM；焦点落到 body。诊断数据的文档/类别隔离本身正确，但 UI 更新违反新问题不能破坏当前焦点的要求，并中断异常恢复操作的键盘流程。

复现：

1. 给 md 增加 save 类问题及“重试保存”动作；点击异常图标打开浮层，初始焦点确实在“重试保存”。
2. 给同一文档增加独立 read 类问题，原 save 问题和动作保持有效。
3. **两浏览器实际 activeElement 均为 body**；“重试保存”按钮仍显示，但已是新节点并失去焦点。预期保留原问题/动作焦点，至少保持在合理的浮层焦点 owner。

证据：reviewer.spec.ts 的 arriving diagnostic 场景、reviewer-observations.json 的 focus-after-diagnostic；原始 trace/error-context 见专属附件。建议按稳定 issue ID 更新/复用行和动作节点，或在更新前记录当前诊断/动作身份并在仍存在时恢复；只有原节点确实失效才采用面板内 fallback。编辑器/侧栏原本持有焦点、浮层未打开时仍不得因新问题自动 focus。

## 执行结果与已核对边界

| 本轮实际执行 | 结果 |
| --- | --- |
| 独立负向浏览器样本 `reviewer.playwright.config.mjs` | **8 项中 7 failed / 1 passed**：001/003/004 两浏览器失败，002 仅 WebKit 失败、Chromium 通过；[日志](./review-m02-2c-attachments/reviewer-browser.txt)、[原始 JSON](./review-m02-2c-attachments/reviewer-browser-results.json) |
| 真实键盘 selection-only 复现 | 两引擎均修改旧匹配，脚本如实 exit 1；输出保留 expected/actual |
| WebKit 两次模式点击与事件复现 | 首次 click 目标是旧 separator，第二次正确进入 source；事件记录如上 |
| 冻结快照中现有工作区浏览器测试 | **36/36 通过**，Chromium 18、WebKit 18，12.2s；[日志](./review-m02-2c-attachments/reviewer-positive-browser.txt)、[原始 JSON](./review-m02-2c-attachments/reviewer-positive-browser-results.json) |
| 冻结快照中工作区领域/检索单元 | **2 文件、10/10 通过**；[日志](./review-m02-2c-attachments/reviewer-unit.txt) |
| 冻结快照 `tsc --noEmit --project tests/workspace/tsconfig.json` | exit 0；[原始输出](./review-m02-2c-attachments/reviewer-typecheck.txt) 为空，没有诊断 |
| 冻结及既有附件检查 | 快照所有输入不变，7 个生产文件与作者最终 manifest 一致，两张 root 施工截图 SHA-256 未变 |

36 个正常场景通过与这 4 个发现并不冲突：其单项替换没有在搜索后移动源文选区；中线测试未断言取消后的第一下普通按钮 click；更多菜单的焦点路径覆盖了会打开新浮层的标题工具；诊断焦点路径覆盖了浮层关闭时到达问题。负向样本补足了这些状态组合。

明确不重复立项的已修问题：

- 匹配统计已有 50,000 下界上限并明确显示 `50,000+`，全部替换超过 5,000 禁用，不部分提交；查询 256 字符，分块 2,048，约 6ms 让出，旧 query/doc/revision/关闭任务可取消。5MiB 无匹配实测总时间 Chromium 235ms、WebKit 103ms，但最长连续片段分别约 **6.1/6ms**，事件循环 tick 24/13。总耗时不等于阻塞时长，未误报为长循环。100KiB 全部替换最终一次事务 14/16ms。[本轮原始性能观测](./review-m02-2c-attachments/reviewer-performance.json)，不是产品 P95。
- `captureView` 已合并最新 sourceLine 等位置并保留 mode/wrap/splitRatio/codePreviewFormatting/**syncEnabled**，正常偏好回归通过。
- 源文格式化当前 revision CAS 拒绝迟到输出，HTML 受保护原始段落/脚本保留且不执行，格式化预览不改正文；真实 JSON/HTML worker 路径通过。未将 root/M3 的 adapter 偏好实际应用责任列为 M2C 缺陷。
- DiagnosticStore 的 doc/category/revision/generation/requestId、位置去重、清空新类别不清后台 save，现有单元与代码核查一致。004 是面板 DOM 焦点问题，不是串文档保存错误。
- composing 拒绝切文档/隐藏源文/空状态/销毁，正文、dirty、baseline 和唯一 EditorView 保留；这些证据使用合成 composition 事件，不宣称物理中文输入法验收。
- 中线 1px 布局/6px 命中、260px 两侧与 521px 下界、2% 键盘步长、窄窗 preferred 保留正常；002 是取消后事件时序问题。
- DocumentDialogs unknown/uncertain/pending 只提供取消，Escape/关闭/任意 returnValue 不授权 discard/overwrite；决定与磁盘动作分离，焦点圈定及还原的正常路径通过。

## 复现与修复复查要求

服务脚本读取 reviewer-snapshot-start.json 中的绝对快照目录，在 1478 提供被冻结 fixture；未连接生产文件、原生保存或真实个人文档。

```sh
node docs/0.2/implementation/review-m02-2c-attachments/reviewer-server.mjs
node_modules/.bin/playwright test --config docs/0.2/implementation/review-m02-2c-attachments/reviewer.playwright.config.mjs
node docs/0.2/implementation/review-m02-2c-attachments/reviewer-keyboard.mjs
node docs/0.2/implementation/review-m02-2c-attachments/reviewer-splitter-webkit.mjs
```

修复交回后，应新建快照/指纹并用正确预期重跑 001–004，保留本轮原始失败记录。当前报告没有审查 M2D 主链、产品 PDF/HTML 检索、真实 WKWebView/IME/安装包、系统全屏或发布性能，不据本轮正常 fixture 通过宣布完整产品通过。
