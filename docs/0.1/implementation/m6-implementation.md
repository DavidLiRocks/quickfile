# M6 跨格式集成实施记录

日期：2026-11-30（Asia/Shanghai）。范围：U-02、S-03、N-03；只维护获授权的外壳/原生/领域路径、tests/integration-shell 与本文。不改格式模块及其测试，不改根 package/锁/Vite/scripts、execution、review 或 spec。

## 检查点 1：产品接线与首轮原生验证

- 产品入口使用 `registerProductRenderers` 动态加载 Markdown、PDF、HTML 和 `createMarkdownDiagramService`；HTML 复用已交付 `createNativeHtmlResourceService` / `createNativeHtmlLinkIntentService`，所有读取仍经 NativeClient/read lease。
- 每个 Markdown adapter run 持有自己的图表 controller，并登记在其 ResourceScope 中释放。替换式重载候选不会提前清理保留正文的图表；系统主题沿用 controller 的 system 监听。
- CommandRouter 接收原生菜单与前端快捷键，按 operationId 和跨来源回声去重；原生菜单不再把 CmdW 绑定窗口关闭。保留系统 Copy/Select All。链接门面按 Host 的实际 committed run 校验，可在失败重载后继续使用保留正文。
- 正在补齐的 UI：文档右键/键盘菜单、大纲父子左右键与 roving focus、覆盖面板 Escape/外部点击、具体资源诊断列表。

已执行：`npm run lint` 通过；首轮 `npm run test:unit` 26 文件 / 195 项通过；`cargo test --manifest-path src-tauri/Cargo.toml --locked --offline` 14/14 通过。新增测试夹具后 typecheck 曾有 fixture 类型错误，正在修复；不把早于新增夹具的通过套用到最终版本。

原生构建：`PATH=/Users/newmac/.cargo/bin:$PATH npm run tauri -- build --debug --bundles app --features native-test --config src-tauri/tauri.m6-test.conf.json` 成功。独立测试 app 为 `Fast File M6 Test.app`，identifier `dev.fast-file.m6-test`，embedded driver 端口 **4466**；不使用 M7 的 app/端口。测试权限仅在专用配置和 native-test feature 中，不添加生产测试入口。

原生首测：`npx wdio run tests/integration-shell/wdio.conf.mjs`，1 个 HTML 产品 READY 测试失败，`HTML_BRIDGE_TIMEOUT`，8 秒后正文候选释放。使用实际 `src/main.ts`、生产父窗口 CSP 与 Rust 文件登记/读取，没有 mock。构建为上述 debug app，WKWebView UA 由后续成功证据补录。

### 需 owner/协调接续的两个接口

1. HTML 产品 bridge 当前为 nonce 内联脚本，真实父 CSP `script-src self wasm-unsafe-eval` 下未完成 READY；需 M5 核实并改用随包产品 bridge runner，协调在 `prepare-assets` 接资源构建。保持 nonce/sandbox，不放宽用户脚本策略。后续由 M6 在同 app/端口重跑。
2. HTML `HtmlDocument.diagnostics` 目前只有 string code，远程/不受支持资源在 Worker 内就被过滤，不经过 NativeClient facade。宿主可为门面实际失败补具体 reference，但对 Worker 内拒绝拿不到资源名；需 M5 透传结构化 `{code, resourceLabel}`（同时保留旧接口兼容）。M6 再接展开汇总。

本检查点不代表三格式原生流程、系统选择器/OS 复制、关闭重启或完整产品验收通过。后续结果继续追加，不改写失败记录。

## 检查点 2：交互与独立 review 修复

- 外壳完成文档 hover/右键/ContextMenu/Shift+F10 菜单、菜单 Escape 焦点归还、pin/MRU 重排后按文档身份保留焦点、关闭后的 MRU 焦点。
- 大纲支持 roving tabindex、上下/Home/End、左右展开/进入子项/回父项、Enter；折叠按钮不跳正文；当前项折叠后高亮最近可见祖先。重载期间及失败后保留旧大纲。
- 800×560 维持 Markdown 两栏最小 260 px；大纲 overlay 的 Escape 和外部点击关闭；临时侧栏收起不覆盖偏好。主题跟随系统；图表 modal 的 CmdW 通过 owner cancel 清理，再归还触发焦点。
- MD/HTML 具体资源错误通过可展开 details 汇总。HTML 已接 M5 的 `onResourceDiagnostic`，显示 reference/reason 和可用的 CSS 来源名称；原生服务失败也补具体引用。M5 随包产品 bridge 现已接入，父 CSP 浏览器测试两引擎通过。Chromium 的 HTTP 测试上下文显式授予 `local-network-access`，仅用于 opaque frame 访问本机 fixture；未改变产品 CSP、sandbox 或网络策略。
- 恢复缺失/权限错误时保留原错误类型；重选合并在保存失败时也释放旧身份；关闭/退出捕获尚未完成的窗口 resize 防抖。退出保存失败可重试或取消，状态仍可恢复。

`review-m6.md` 的 M6-F01/F02 已实施修复、等待独立复查：

1. activate 在输入时记录用户意图版本；后接纳的本地链接/批次推进版本，旧排队切换不再反向覆盖。链接激活也推进意图/epoch，使旧 gesture/result 不能覆盖新操作。
2. native resolve 返回的登记结果立即取得 scope 清理所有权；过期结果先走幂等回收，再拒绝交付。回收等待在途链接结果，随后通过 Controller 队列检查 Store 是否已有该 ID；已接纳或已打开目标不释放，未接纳的新目标释放一次。

新增测试：真实 Controller/Store 的“close B 等待 flush → activate C 排队 → accept D → flush 放行”最终仍为 D；晚到新增 D 的释放，以及已打开 D 不释放。`npx vitest run --config tests/domain/vitest.config.ts` 最新为 8 文件 / 70 项全部通过。没有修改原有清理诊断断言；一次开发中误抑制 dispose 诊断已撤回，原测试重新通过。

最新浏览器：`npx playwright test --config tests/integration-shell/playwright.config.ts` **18/18 通过**，Chromium/WebKit 各 9，包含真实 Worker/四类产品工厂（图表样本为 Mermaid）、三格式位置/pin/模拟重启、树/菜单/modal/最小窗、具体资源/可信与合成链接、失败重载、重选合并、保存失败后取消/重试、生产父 CSP。浏览器 NativeClient 是受控替身，不作为 Rust 权限或 OS GUI 证据。

原生诊断发现测试窗口 `document.visibilityState=hidden`，导致 MD/PDF 的 rAF 工作暂停；新增 `native_test_focus` 只在 native-test feature 的 handler/build manifest 中注册，仅 M6 测试 capability 授予，测试先要求窗口 visible 后作布局断言。原生四类图表、modal CmdW、HTML READY/CSS/具体缺失资源已通过；三格式位置/正常退出重启仍在完成。

真实系统选择器和 OS CmdC 尚未验证：执行 AppleScript 读取辅助功能状态返回 false；这只说明当前 AppleScript 自动化能力不足，不推断其他 CUA 工具也不可用。官方 embedded driver 的 click/keys 在当前锁定版本里由 JS 生成，不能把它当作 OS 可信点击或系统剪贴板证据。

## 检查点 3：统一登记事务（替代检查点 2 的延迟回收方案）

独立复查指出原 Store guard + 异步 release 存在 TOCTOU，并新增 M6-F03。已移除依赖 setTimeout/等待窗口的登记回收方案。当前实现如下：

- `CommandRouter.links` 把本地链接 resolve 意图交给 Controller。`resolveLinkedDocument` 在与关闭/重选相同的 `operations` 队列内完成原生 resolve、检查用户意图与来源存活、最终 Store 接纳或失效回收；在这些步骤完成前不释放队列。
- 产品 Markdown/HTML facade 的 open 回调不再二次接纳；成功接纳由上述事务完成。公开 `acceptBatch` 也进入同一队列，内部 picker/drop/链接使用私有 `commitBatch`，避免重入等待自身队列。
- 原生登记新增运行时 `registrationId`。同 ID 再次登记产生新所有权 ID，原 fileRef 和稳定文档 ID 保持原语义。Controller 关闭/重选/过期回收携带所有权；原生在锁内比较后释放，旧关闭不能注销已在原生重新登记的目标。缺失记录与旧调用仍兼容不带所有权的释放。该 ID 通过恢复 references 返回，仅在内存持有，不进入会话文件或格式 frame。
- 取消结果若目标已在 Store，更新其运行时登记绑定而不激活/重载；新目标在事务内回收。这样现有条目不会持有已被更新登记替代的旧所有权。

新增实际回归：F01 排队切换/新接纳；F02 新目标取消回收/已有目标保护；F02 release 尚未完成时第二次 native resolve 必须尚未执行；F03 close 后 flush 等待期间重新从链接打开；原生 drop 已重登记同 ID 时旧 close 只释放旧所有权。Rust 真文件回归确认同 ID/fileRef 的两次登记具有不同 registrationId，旧 release 不影响 begin，新 owner release 后 begin 失败。

本轮最新：全仓 `npm run test:unit` 27 文件 **206/206** 通过（domain 为 **73/73**）；全局 typecheck/lint 通过；Rust **15/15** 通过。完整外壳 Chromium/WebKit **18/18** 通过，包含 PDF 恢复后再次离开的页码保存断言。原生正在对同一产品新构建执行 create/restore，结果追加在后。

另修复 Host 原子提交：候选已经连接 DOM，不再以 replaceChildren 拆下重插，而是保留候选连接并删除其他 surface。真实 WKWebView 旧行为出现“恢复时输入框第 7 页、再次离开保存却为第 1 页”；改后上一轮 native create 的四引擎/HTML/三格式位置/失败重载/正常退出 **3/3** 通过。此次最终事务改动后继续重跑，避免把旧构建结果当新构建证据。

待独立复查的关键源码 SHA-256：

```text
c0b3e4bd9bbdb91e550a3ba17a5dc990da392de10e3c1b977fb84f21b11a986b  src/app/controller.ts
66c8b90e7f7574f0039db5d526e64e624720f7962db240dcc75e2fdd9fa62a27  src/app/command-router.ts
e9cbb562142bc2164f88c0ec5f48e157b06ed858e5e2d65fb961c8e7078933fc  src/app/renderer-host.ts
62f4b76acbbb786e467a5307fcd21f205d4fca357b94381658c237ee55d1d594  src/app/product-renderers.ts
f40ffaa950f1f2cb7fa4bc2d339acf84794e41a3b5c369887d36dd1764639595  src-tauri/src/registry.rs
4ceb1f7afecbddac61d25f0b87ae016e62a02deb9deb7358431f142bfc0740b8  src-tauri/src/main.rs
17f87d958b529e8b47608a927046a536d09f2053df6e42096af0b6198fb6697e  src-tauri/src/session.rs
44cabcad850ace931817bab92e02aa0766e691a4f6edbda67e78d469d654efe9  tests/domain/controller-order.test.ts
```

## 产品候选交付 / M7 入口

当前产品入口仍为 `index.html` → `src/main.ts`，没有生产测试接口。三格式与图表完整接线位于 `src/app/product-renderers.ts`。原生测试配置/用例为 `src-tauri/tauri.m6-test.conf.json` 与 `tests/integration-shell/`；不修改/占用 M7 的 tests/acceptance 或 4457。

最终验证（2026-11-30，macOS 27.2.1 / 26B7131，arm64）：

| 层 | 实际命令 | 结果 |
| --- | --- | --- |
| TS | `npm run typecheck`、`npm run lint` | 退出 0 |
| 逻辑 | `npm run test:unit` | 27 文件，206/206 通过；含原 M1 66 项与新增事务测试 |
| Rust | `cargo test --manifest-path src-tauri/Cargo.toml --locked --offline` | 15/15 通过，含全部原 14 项 |
| Rust 静态检查 | `cargo clippy --manifest-path src-tauri/Cargo.toml --locked --offline -- -D warnings`、`cargo fmt --manifest-path src-tauri/Cargo.toml -- --check` | 通过 |
| 真浏览器 | `npx playwright test --config tests/integration-shell/playwright.config.ts` | 最新 18/18 通过，13.5 s；包括新增“越界链接显示具体引用与文件选择器动作”检查 |
| 产品 WKWebView | `npx wdio run tests/integration-shell/wdio.conf.mjs` | 统一事务/登记所有权版本 create 3/3 通过，4.1 s |
| 正常退出再启动 | `npx wdio run tests/integration-shell/wdio.restore.conf.mjs` | restore 1/1 通过，589 ms |
| 构建与离线文件 | `npm run build`、`npm run assets:verify` | 产品构建成功；221 个文件及 SHA-256 一致 |

native 用例实际调用 Rust 登记/读取/资源/保存/关闭：四类引擎产品图表可见；modal CmdW 先关闭图表；HTML 在生产父 CSP 下 READY、本地 CSS 与缺失资源具体提示；PDF 第 7 页、150% 缩放跨两次切换及退出/重启保留；MD 源行 65、pin、HTML Section 20 锚点恢复；删除 MD 后失败重载保留正文/大纲，恢复文件后重新加载成功；正常关闭测试 app 后 driver 停止。重启首先只有 HTML 阅读器，后台 MD/PDF 未挂载。native session 快照检查不包含 registrationId/token/正文。

证据实际目录（macOS os.tmpdir，不是 `/tmp`）：

```text
/private/var/folders/kk/kz_ttz6j7wg98y63l4lff9240000gn/T/fast-file-m6-native/
  fixture.json / create.json / restore.json
  diagrams.png / html.png / restored.png
```

`create.json` 记录真实 WKWebView UA 为 `AppleWebKit/605.1.15`（UA 中兼容性的 Intel/Mac OS X 10_15_7 不代表真实架构/OS）。保存窗口 1180×736，是原生按当前屏幕工作区钳制后的实际值。800×560 两栏/overlay 由浏览器用例验证，未把它写作本次原生最小窗实测。

此前 native 失败记录保留：初版 HTML inline bridge 8 秒超时；后台测试窗口 rAF 暂停；测试输入后未等待异步页码/缩放完成；Host 重插候选导致 PDF 位置回顶。已分别通过 M5 external runner、test-feature focus、等待确定状态、Host 保持节点连接解决。候选提交修复后，以及统一事务/registrationId 改动后的最新 create/restore 均通过。native 完成后只追加了资源/链接错误的具体提示与批次文件名，相关浏览器 18/18 再次通过，未把这些提示宣称成额外 OS 点击测试。

构建复现（从项目根；先保证 Cargo 在 PATH）：

```sh
PATH=/Users/newmac/.cargo/bin:$PATH npm run build
npm run assets:verify
PATH=/Users/newmac/.cargo/bin:$PATH npm run tauri -- build --debug --bundles app --features native-test --config src-tauri/tauri.m6-test.conf.json
npx wdio run tests/integration-shell/wdio.conf.mjs
npx wdio run tests/integration-shell/wdio.restore.conf.mjs
```

M6 独立 app 位于 `src-tauri/target/debug/bundle/macos/Fast File M6 Test.app`，identifier `dev.fast-file.m6-test`，embedded 4466；create/restore 正常退出后已释放 GUI/端口。此为未签名测试构建，不是正式发布安装包。M7 构建生产版本应使用自己的正式配置和默认 feature，不能携带 `--features native-test` 或 M6 测试 capability。无需新增依赖或修改根 package/锁/Vite 接线；root 已负责随包 HTML runner 构建。

边界：官方 driver 的 click/keys 是 DOM 合成操作，native 用例中页码/缩放也显式派发应用控件事件，不冒充 OS 真实输入。系统选择器、可信用户点击后的系统浏览器/本地链接、OS CmdC、真实原生菜单/DOM 回声去重由后续 CUA/验收补证。20 文档 RSS、P95、发布安装包、签名公证与完整 AC-01–49 由 M7 执行。本记录不以模块测试替代这些验收。

修复等待独立复查的当前源码（提示完善后更新）：

```text
bd34c98b260af91c9c9cd648a625d5cb4d532f1ce764c5f946fa9e869df66c01  src/app/controller.ts
66c8b90e7f7574f0039db5d526e64e624720f7962db240dcc75e2fdd9fa62a27  src/app/command-router.ts
e9cbb562142bc2164f88c0ec5f48e157b06ed858e5e2d65fb961c8e7078933fc  src/app/renderer-host.ts
a182ce34a023680f43b99415dd7e06544ddd61ea7120ea248434fb66de97979a  src/app/product-renderers.ts
57e22675c7ba78e857f8606f5edcc77ce9b3504cac9a54db99fe5be816e09733  src/ui/shell.ts
b6f66ad3bcd82d39e4bb8d0d78d391a15e32cfc73b2a81177987f04b090e29df  package-lock.json
```

### 缺失占位所有权补充（15:05，自查）

恢复后的缺失条目没有 registrationId；直接使用旧的无条件释放会在“关闭缺失 B 等待保存、原生 drop 已重新登记 B”时误释放新 B。Controller 现明确传 `missing` 占位所有权；Rust 在锁内只移除 missing 记录，不触碰已登记文件和 lease。正常登记仍使用随机 UUID 所有权；旧接口的无条件释放兼容仅保留给未传所有权的旧调用。

新增 TS 检查 Controller 的缺失条目关闭参数；Rust 真文件测试先验证缺失占位可清理，再重建同路径文件并登记，确认旧缺失关闭不会影响新的 begin。最新全仓 **207/207**、Rust **16/16**、typecheck/lint 通过。未重启 4466 或 GUI，遵循协调当前 CUA 独占要求；本补充未加入前述 native 3+1 的通过声明，后续正式候选需由协调/M7 fresh build。

覆盖检查点 3 的以下最新 hash，其余不变：

```text
50d52fc1b10ea025893c07cec39eefd8d664deb95336f8e3c2a87113dbce306b  src/app/controller.ts
85c6aef2090dd3c5c8305dad8ff3bd346c97c081b269a7200364a4a9aa54c315  src-tauri/src/registry.rs
67b9622e0d3050b63b59ab7463aacd1fcf3bedb11ac974b784df3a7a1bb33fe9  tests/domain/controller-order.test.ts
```

### F03 R2 与原生编辑菜单（15:09）

按独立 R2 的 missing 原例进一步收紧协议：取消上一节特殊 `missing` 字符串方案。生产 `release_owned(None)` 在锁内**只能清理 missing tombstone，不能删除任何已登记文档/lease**；正常生产登记 DTO 在两个构造入口都生成必需 UUID，恢复成功的 reference 返回该 UUID。无条件按 ID 清理仅存在于 `#[cfg(test)] Broker::release`，不再是生产 None-owner 的兼容行为。这覆盖 missing close/reselect，也保护其他遗漏 owner 的调用。原 missing 真文件测试改为直接走 None 分支，TS 回归确认缺失项关闭不删除重新登记的目标。

已读取 review-m6 R2：F01、F02 已独立关闭；F03 的 missing 分支交本次方案复查。最新全仓 207/207、domain 74/74、Rust 16/16、全局 typecheck/lint 通过。

root CUA 在上一轮 app 上实际通过原生 CmdO、系统 picker Cancel 后保留 PDF7 页、Go To Folder 打开项目 README、真实用户点击 README 本地链接、同名路径区分、CmdW 只关活动文档；PDF7 页 150% 截图与选中文本由 AX 确认。这是 root 报告的 CUA 证据，本 chat 没有将它改写为自己执行的测试。OS CmdC 的剪贴板结果当时尚未验证。

root CUA 新确认自定义编辑菜单缺少 Paste，系统 picker 输入框 CmdV 无效。现补齐 Tauri 标准 Undo/Redo、Cut/Copy/Paste/Select All；正文组件仍为原只读 pre/PDF text layer/静态 HTML，无正文写入或保存入口。已重新构建专用 M6 app（同前述命令），构建成功；未启动 GUI/native driver，已交 root CUA 复验系统粘贴与 PDF CmdC → Paste，一律等待实际结果，不先记通过。

本次最新 hash：

```text
b27b344cbcd596dc34b8c2da418658cd7e26448d8782fd38e9240d7f77849357  src/app/controller.ts
02715919fd7604b492235d73a6761da50bd1dd61ab4ed838c04077122e94efa5  src-tauri/src/registry.rs
1e6a5b9d14c9c3bd77154efb7c502ddd280d75e5d02b6bb7e372fa21750ca808  src-tauri/src/main.rs
94b3cc30d432264cd1cbbed171504d5a4d2215e7da15457f9db10597bcf1a9e9  tests/domain/controller-order.test.ts
```

## M6 源码冻结 / 最终 ready

2026-11-30，收到独立 R3 正式结论：M6-F03 关闭，M6-F01/F02 维持关闭；独立复查记录包含 20 组时序、74 domain、Rust 定向 3 项及 TS 检查。以 review-m6.md 的实际执行范围为准，不将其扩展为全部发布验收。

M6 产品源现在冻结，仅在验收反馈后修改。当前静态状态：全局 typecheck/lint、207 项单元、domain 74 项、Rust 16 项、production clippy、fmt 检查通过；最新专用 app 已在严格 None-owner 及完整标准编辑菜单之后成功重建，221 个离线文件核验通过。build 已结束，没有本 chat 的 Cargo/WDIO/Playwright 进程任务占用 debug target、GUI 或 4466；M7 可开始其专用 acceptance app 构建，root 可开始正式 arm64 release。

现有可运行测试 bundle 为 `src-tauri/target/debug/bundle/macos/Fast File M6 Test.app`；不要把后续会被其他配置覆盖的 `src-tauri/target/debug/fast-file` 视为该专用 bundle 的固定版本。最终关键源码 hash 使用上一节 b27b344c / 02715919 / 1e6a5b9d / 94b3cc30 版本。

按照协调指令，不再重复整轮 native create/restore。已有三格式+四引擎产品 WKWebView create 3/3、restore 1/1 证据仍保留其构建边界。新 Paste 菜单和 PDF CmdC → Paste 的 OS 结果由 root 在正式 release 上 CUA 复验；本 chat 不提前计通过。M7 的完整 49 项、RSS/P95、安装/分发与签名状态不属于本记录的通过结论。

## 验收反馈：窗口恢复累计缩小（2026-11-30）

按 root 提供的真实 v2 验收证据重新开放此项修复。`test-results/acceptance/native-session-restore-v2.log` 的严格 layout 比较为保存高度 704、恢复高度 672；原始 expected 在 `/private/tmp/fast-file-acceptance-v2-20261130/evidence/session-expected.json`。未修改验收断言、spec 或会话 schema。

核对安装的官方 API 源码后，不能把 `Tauri::set_size` 概括成外框 API：它在 tauri-runtime-wry 2.11.4 转到 Tao 0.35.3 的 `set_inner_size`，macOS 最终调用 `NSWindow.setContentSize`。关键差异是本产品默认 Visible 标题栏在 runtime-wry `title_bar_style` 中启用 `FullSizeContentView`，而同一 runtime 的 `inner_size` 测量 WKWebView frame。工作区来自 `NSScreen.visibleFrame()`。源码位置：runtime-wry `src/lib.rs:1201`、`:3526`、`:5410`、`src/monitor/macos.rs:8`；Tao `src/platform_impl/macos/window.rs:755` 与 `util/async.rs:87`。

修复保持会话 `windowWidth/windowHeight` 为 CSS/WebView 内容区逻辑尺寸。`restore_window_size` 测量实际 inner/outer physical size，以窗口 scale 换算标题栏/边框差值；工作区使用 monitor 自身 scale。macOS Visible/Overlay 的 setter 请求加上该实测差值，普通 inner setter 保持内容区语义。先从工作区扣除差值再钳制内容区；生产代码没有固定 32 常量。原例保存 704、测得差值 32 时请求 native content 736，目标 WebView 仍为 704。

原生最小尺寸也使用相同换算，保持 800×560 内容区；Controller 现在对空会话也调用该入口。屏幕工作区不足以同时容纳最小内容区和标题栏时返回窗口错误，不静默降低内容区下限。未覆盖 root 当前 bundle/icon/签名配置。

本轮实际执行：

| 命令 | 结果 |
| --- | --- |
| `npm run test:unit -- tests/domain/controller-window.test.ts` | 新增 3/3，通过空会话恢复及 flush 保存 CSS 尺寸断言 |
| `npm run test:unit -- tests/domain` | 9 文件，77/77 通过 |
| `npm run typecheck`、`npm run lint` | 退出 0 |
| `rustc --edition 2021 --test -D warnings src-tauri/src/window_geometry.rs -o /private/tmp/fast-file-m6-window-geometry-tests`，随后运行该二进制 | 8/8 通过，无告警 |
| `cargo fmt --manifest-path src-tauri/Cargo.toml -- --check`、`git diff --check` | 退出 0 |

Rust 用例覆盖 704 内容高度的连续三次保存/恢复**模型**、工作区钳制后的幂等性、800×560 下限、0/28/32/48 实测差值、1/1.25/2 缩放、普通 inner setter、零差值、无 monitor 和无效测量。该模块仅用标准库，可独立编译，不占共享 Cargo target；另用非 test 的模块入口以 `rustc -D warnings` 编译通过。

遵守 root 当前约束，本轮没有启动 GUI、native driver、Vite/浏览器或共享产品构建，也没有对更新后的 native command 执行完整 app 编译。源码已 ready，bundle 仍需 root 重建。本轮未将模型测试记为真实重启通过。交 root 的必要复验：原 704 例严格恢复为 704；随后连续三次正常退出/重启，每次比较 WebView 内容区和落盘 session 尺寸相等且无累计递减，同时检查外框尺寸不超过工作区、最小内容区为 800×560。已缩小的 672 快照无法推回原 704，应使用原始 expected 或重新建立明确基线，不放宽断言允许标题栏差值。

本次 ready 源码 SHA-256：

```text
dd6b72bbfc0ed73f7ab4f3bfce7d021477f8ef5aa0b132839507f15e9ee6a58c  src-tauri/src/main.rs
5b22f0af14e75f6b2bd0502c6591c3f8e698db03927ce35e6006ac2b92ae4a08  src-tauri/src/window_geometry.rs
38145b7cfc5c8a6682695192a040f87807cf5b5748c501ae5a8ddec4e71c89cc  src/app/controller.ts
a3bd351a03c647c337ad37c5234198939a3da67ae79296b6c2042d83897143f0  tests/domain/controller-window.test.ts
```

### v4 非最小窗反馈 / CSS 实测修正（2026-11-30 18:42）

root 最新真实 v4 的 1180×576 → 1180×560 证明上一节修复不足，不能关闭。上一节纯模型把 native `inner_size` 当作 CSS viewport，未覆盖 WKWebView frame 本身也包含标题栏 inset 的情况；因此 outer−native inner 可能为零。root 实际只读证据 `window-geometry-f2d88d32-5fec-40ec-8d6e-302eafc6a629.json`（在 `/private/tmp/fast-file-acceptance-v4-20261130/evidence/`）记录 driver 窗口高 560、CSS innerHeight 528、DPR 2。最小会话值 560 还可能由 schema 下限钳制，不能据此宣称原生实际内容区 560。

本次只改 `src-tauri/src/main.rs`、`window_geometry.rs` 及本报告：现有 `restore_window_size` 改为 async，通过 Tauri 官方 `eval_with_callback` 在主 WebView 执行固定只读表达式 `[window.innerWidth, window.innerHeight]`，测量与会话实际保存相同的 CSS viewport。几何计划改用 outer−CSS（full-size setter）或 native inner−CSS（普通 inner setter），分别转换恢复请求与最小尺寸；工作区仍限制 outer frame。该读取不涉及用户文档 frame、用户脚本或文件路径，不新增生产测试入口，也不修改现有命令参数或 capability。非整数物理缩放允许至多 1 逻辑像素的 native/CSS getter 舍入差异；目标 viewport 的确认仍严格相等。

`set_size` 是排队调用，原生命令随后再次读取 CSS，最多 8 次异步主 WebView 回调，只有目标尺寸严格匹配才返回成功；未匹配返回 `WINDOW_FAILED`。没有使用睡眠或固定时间窗口推定成功。`native-test` feature 专有 stderr 增加 `[window-restore]` 的 saved/CSS/native inner/outer/scale/work-area/fullsize/plan 和成功后的 `[window-restore-applied]`，便于 root fresh build 定位；生产不输出该测试日志。

本轮实际命令与结果：独立 `rustc --test -D warnings` + 二进制 **9/9**；`npm run test:unit -- tests/domain` **77/77**；typecheck、lint、cargo fmt check、git diff check 均退出 0。连续三次模型现在从 root 的 560 native frame / 528 CSS 状态开始，并让 native inner=outer，分别恢复 560、576、704、800；576 应请求 608 native、观测 576 CSS，最小 setter 应为 592、观测 560 CSS。其余工作区、不同 scale/inset 与非 full-size setter 回归保持通过。

未启动 GUI、driver、浏览器或共享 build，尚未编译完整 app；交 root 重建后进行严格的 576（或明确 704）基线 create + 三次正常退出/重启，并同时检查实际 CSS 与磁盘 layout，不能再只看 schema 钳制后的数值。不要让最小窗掩盖非最小窗问题。若重建后失败，先保留上述两类 native-test stderr 与 CSS/driver rect 原始观测。

最新源 hash（覆盖上一节对应两项）：

```text
2f97fb539cbab0b72156d7ae013916461cf5f8ba8401b13ac8edb5db538d4f95  src-tauri/src/main.rs
1266d404be3be312638ae1cc1b0a02ae637b3f42300e3f2bb9091793743a4e07  src-tauri/src/window_geometry.rs
```

### F05 / 几何回调有限等待与最终冻结（2026-11-30 18:52）

独立 review 指出 `receiver.recv().await` 单次等待无界，8 次次数限制无法覆盖回调从未返回的情况。最小修复仅替换该等待：每次 restore 建立同一个 2 秒绝对截止时间，首次 CSS 读取和后续最多 8 次确认均使用它；`receive_before` 计算剩余时间并调用标准库 `recv_timeout`。等待放在 Tauri blocking worker，避免阻塞 WebView/async executor 线程。超时、接收端断开、回调解析失败或 worker 失败均沿用 `WINDOW_FAILED`；接收端退出后，迟到回调的非阻塞投递安全失败，不再影响后续恢复。没有新增依赖、权限或测试生产接口，几何方案保持不变。

新增必要 Rust 逻辑回归：正常回调返回尺寸；保留 sender 但不返回触发真实有限等待，随后迟到回调因 receiver 已关闭被丢弃；后续读取不能重新开启已耗尽的截止时间。新增 Controller 回归验证 `WINDOW_FAILED` 后仍激活恢复会话中的活动正文，不进入整个会话恢复失败分支。首次 TS 回归因测试 mock 只提供 reload、缺少初次加载使用的 activate 而失败；完善 mock 后通过，未为此修改产品行为。

实际验证：独立 `rustc --test -D warnings` 与执行 **12/12**；`npm run test:unit -- tests/domain` **78/78**；typecheck、lint、cargo fmt check、git diff check 通过。未执行 GUI、native driver 或共享构建，F05 更新后的完整 app 编译交 root final build。

root 同期提供 F04 v5 实测：非最小内容窗 **1180×768**，create 后连续三次正常退出/restore，严格 layout 完全相等，后续 PDF/HTML 位置断言通过。证据为 `test-results/acceptance/native-{create,restore-1,restore-2,restore-3}-v5.log` 及 `/private/tmp/fast-file-acceptance-v5-20261130/evidence`；这是协调执行的实际证据，不计作本 chat 自行测试。该 v5 构建尚不包含本节 F05 超时补丁。

M6 现再次冻结，等待独立 F05 复查与 root 最终构建反馈。当前源码 SHA-256：

```text
24397fb085677b9d24e1bce0d41eab2a30786245e7fa1956fdd0d92b6b0644dc  src-tauri/src/main.rs
098520b4cc2b08bd21e48f5d9f82d6a0ecbed7a6e7052f397a2979b13f17ad69  src-tauri/src/window_geometry.rs
16f8ed7e5f86bd4e31cf0a9618f4bc873e636249c0318ee2172b782728aef560  tests/domain/controller-window.test.ts
```

## 验收反馈：20 文档撑高壳层 / 独立滚动（2026-12-01）

按 root 真实 production CUA 反馈修复 toolbar/brand 被带出视口的问题。本轮产品修改严格限于 `src/style.css` 的三项约束：`.app-shell` 增加 `grid-template-rows:minmax(0,1fr)`，`.sidebar` 与 `.document-list` 增加 `min-height:0`。已有列表 `overflow:auto` 因而能在受约束的行内独立滚动，不再由其内容最小高度撑开 grid 的隐式 auto 行。未改格式模块、原生尺寸逻辑、spec 或验收脚本。

`tests/integration-shell/fixture.ts` 新增测试专用 20 条长同名/不同目录的混合文档批次，继续使用真实产品 shell 与 Markdown/PDF/HTML adapter。`shell.spec.ts` 新增 1512×855、800×560 两个场景，分别由 Chromium/WebKit 执行。先在原 CSS 运行，四项均失败；底部按钮普通 `.focus()` 的原始实测为：

| 内容视口 | 侧栏实际高度 | 列表 client/scroll 高度 | `#app.scrollTop` | toolbar 顶部 |
| --- | --- | --- | --- | --- |
| 1512×855 | 1548 | 1367/1367 | 693 | −693 |
| 800×560 | 1548 | 1367/1367 | 988 | −988 |

两个浏览器读数一致。`document.scrollingElement.scrollTop` 当时仍为 0，实际被滚的是 `overflow:hidden` 的 `#app`；因此回归同时检查 html/body/#app/shell/workspace/sidebar/reader-area/renderer-mount，不能只用 scrollingElement 掩盖问题。回归按实际 MRU 的 DOM 顺序选底部按钮，未用 `focus({preventScroll:true})` 绕过浏览器原生聚焦滚动。

修复后四项定向用例通过，最终完整 `npx playwright test --config tests/integration-shell/playwright.config.ts` **22/22** 通过（20.4 s），`npm run typecheck`、`npm run lint`、`git diff --check` 均退出 0。新场景分别检查初始、底部按钮 focus、底部 scrollIntoView、Markdown 源码滚轮、Markdown 预览末尾 heading scrollIntoView、PDF 外链 focus/scrollIntoView、PDF 连续阅读滚轮、返回首条 focus。各操作后 toolbar top=0、brand top=24，八个外层容器 scrollTop 均为 0；侧栏高度严格为视口高度。宽窗列表 clientHeight=674、scrollHeight=1367、底部 focus 后自身 scrollTop=693；最小窗为 379/1367、自身 scrollTop=988。Markdown/PDF 实际内层 scrollTop 均增长。

修复前后 JSON 证据保存在 `/private/tmp/fast-file-m6-shell-layout-before.json` 与 `/private/tmp/fast-file-m6-shell-layout-after.json`，包含各浏览器/窗口检查点的实际几何附件。测试仅启用 1466 的独立 dev fixture/headless 浏览器，未运行 GUI、native driver、共享产品构建或改动 dist。未将浏览器通过宣称为新 production WKWebView/CUA 通过；交 root fresh release 后复验原 20 文档点击路径。

本次交付 hash：

```text
fa42d315b9bdfae69e498944c303634856e9259381d012c81e8bce2d6696d29e  src/style.css
737bbfbc5fe7a4a4909cba76f62da6de1ada5986eaa7230b769857581d553828  tests/integration-shell/fixture.ts
6aa8d2465e4b1e2e0481e006a06fe8d646454f1788e364ba942ada3afb42cdd9  tests/integration-shell/shell.spec.ts
```
