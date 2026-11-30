# M5 HTML 独立功能审查

审查日期：2026-11-30。初审确认 1 个 P1、1 个 P2；**修复后的独立复查已关闭 M5-F01 / M5-F02，无新增确认问题**，最新证据见文末。以下保留初审复现与版本记录：当时 26 个单元/预检测试、开发与编译产物的 Chromium/WebKit 各 14 个浏览器用例均通过，但没有覆盖下面两项。

本轮只新增本报告，未修改实现、测试、依赖、配置、规格或其他记录，未创建或消息其他 chat，未 push。补充检查以内联 Node/Playwright 调用当前模块和既有本地 fixture 完成，没有新增项目测试/探测脚本，也未访问外部资源。构建与浏览器产物沿用现有 `/tmp` 输出目录；自行启动的本地 fixture 服务已停止。

## M5-F01 · P1 · 继承产品父 CSP 后，内联 nonce 桥接无法执行，HTML mount 全部超时

- 位置：`src/renderers/html/adapter.ts:75–78`，尤其 77 行生成没有 src 的内联 script；`src/renderers/html/product-bridge.ts:106–107` 只提供内联函数字符串。产品策略依据为只读核对的 `src-tauri/tauri.conf.json:16–17`。
- 对应规格：implementation 05 §4/6 要求产品 frame 的最小应用桥接能完成 READY/定位；AC-16 的静态正文阅读、AC-18 的定位和 AC-25 的替换重载均依赖成功 mount。AC-30 的隔离策略不能通过放开用户 inline script 来换取兼容。
- 影响：在当前产品父脚本策略下，即使正文只有静态 h1/p，也不能完成 mount；随后 adapter 销毁 frame，Host 得到可恢复超时错误。不是资源服务/registry 未接入，也不是文档依赖作者脚本。

最小调用：在现有 `tests/html/fixture.html` 的响应上添加父 CSP header → 创建真实 `createHtmlAdapter({ bridgeTimeoutMs: 1000 })` → 对 `<h1>Static content</h1><p>Readable without author JavaScript</p>` 执行授权 prepare/mount。默认真实 parser Worker，不注入资源或用户脚本。分别测试无父 CSP、仅产品脚本策略、完整产品 CSP。1000ms 仅缩短本次超时观察，产品默认是 8000ms。

父策略对照：

```text
script-src 'self' 'wasm-unsafe-eval'
```

完整策略直接读取当前产品配置，未手写放宽：

```text
default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline' blob:; img-src 'self' blob: data:; font-src 'self' blob: data:; connect-src 'self' ipc: http://ipc.localhost; worker-src 'self' blob:; frame-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'none'
```

子 srcdoc 仍有自己的 `script-src 'nonce-<随机值>'`，且 `<script nonce="...">` 存在，但 srcdoc 继承的父 CSP 与子 meta 策略同时生效；子 nonce 不能放宽父策略对内联脚本的拒绝。

| 浏览器 | 无父 CSP | 父脚本策略 | 完整产品 CSP |
| --- | --- | --- | --- |
| Chromium | mounted=true，READY 到达 | mounted=false，HTML_BRIDGE_TIMEOUT | mounted=false，HTML_BRIDGE_TIMEOUT |
| WebKit | mounted=true，READY 到达 | mounted=false，HTML_BRIDGE_TIMEOUT | mounted=false，HTML_BRIDGE_TIMEOUT |

Chromium 控制台直接报告：`Executing inline script violates ... script-src 'self' 'wasm-unsafe-eval' ... The action has been blocked.` WebKit 报告：`Refused to execute a script because its hash, its nonce, or 'unsafe-inline' does not appear in the script-src directive of the Content Security Policy.` 两种受限父策略中，记录到的桥接均为 inlineBridge=true、bridgeExternal=false。

预期：在产品父 CSP 下，清理后的静态 HTML 仍能完成应用桥接与 mount，同时作者脚本继续禁用。实际：父策略阻断唯一应用桥接，两个浏览器都超时。建议改为与父 CSP 兼容的随包外部桥接路径，并继续保留子 frame nonce、opaque sandbox 和消息校验；不要通过为用户文档开放 unsafe-inline 脚本修复。已有 M0B 外部本地桥接路径可供实现方复用核对。

这是普通浏览器对**真实产品 CSP 字符串**的兼容性复现，尚未执行 Tauri WKWebView 产品安装包；报告不把该模拟写成已执行的原生运行结果。

后续协调方转交的 M6 结果：真实产品 WKWebView 已确认相同的 `HTML_BRIDGE_TIMEOUT`。这是协调方提供的独立产品运行证据，本报告作者没有亲自重跑该原生场景；本轮亲自执行的结果仍以上述双浏览器 CSP 对照为准。

## M5-F02 · P2 · style/stylesheet 的 media 条件被丢弃，打印样式会隐藏屏幕正文

- 位置：`src/renderers/html/parser.ts:11` 的属性白名单不包含 media；81–84 行清理 style 元素时移除该属性。外部 stylesheet 路径在 63–71 行把 link 替换成没有 media 的 style，同样丢失条件。
- 对应规格：product §4.3 要求常见静态 HTML、内联样式和本地 CSS 可读；implementation 05 §4/5 的结构化样式处理；AC-16、AC-17。此问题改变实际样式适用条件，能导致正文被隐藏，不只是像素差异。

两种最小输入：

```html
<style media="print">p{display:none}</style>
<p>Visible screen text</p>
```

```html
<link rel="stylesheet" href="print.css" media="print">
<p>Visible screen text</p>
```

第二例由注入的受限资源服务返回本地 `print.css`，内容 `p{display:none}`，descriptor 为一致的 text/css/style、精确字节数。没有远程依赖。调用真实 prepare/mount、真实 Worker，在屏幕媒体下检查正文 computed style、srcdoc 及事件。

预期：print 样式在屏幕上不生效，p 保持可见。实际：两例都序列化为无条件 `<style>p{display:none}</style>`，没有诊断；frame 中 p 的 display 为 none，body.innerText 只剩“没有可见的静态正文，文档可能依赖 JavaScript 生成内容。”，并发布 diagnostic/empty。Chromium、WebKit 两种输入均得到相同结果。

同时直接调用真实 `parseHtmlBytes` 确认条件已经在 parser 结果中丢失；`@import "a.css" screen and (min-width:600px)` 的对照仍正确生成媒体包装，说明问题具体位于 style/link 的 HTML 属性路径。建议保留经过结构化校验的 media 条件，或包装成对应的 @media；为两个入口增加屏幕不匹配和匹配媒体回归。

## 实际执行记录

环境为当前 darwin-arm64、Node 26.13.1、Vitest 4.1.12、Playwright 1.65.1；使用仓库已安装的 Chromium/WebKit。全部命令在共享工作区当前磁盘实现上执行。

| 检查 | 实际结果 |
| --- | --- |
| `npx vitest run --config tests/html/vitest.config.ts` | 3 文件，25/25 通过，250ms。 |
| `npx vitest run tests/unit/html-protocol.test.ts` | 1/1 通过；合计 26 项。 |
| `npx playwright test --config tests/html/playwright.config.ts` | Chromium/WebKit 各 7，14/14 通过，6.0s。 |
| `npx vite build --config tests/html/build.config.ts` | 成功，输出 `/tmp/fast-file-m5-dist`；worker 383.03kB，fixture 主 JS 56.58kB。这不是完整产品包体积。 |
| `HTML_TEST_PREVIEW=1 npx playwright test --config tests/html/playwright.config.ts` | Chromium/WebKit 各 7，14/14 通过，4.8s。 |
| `npm run typecheck` | 退出码 0。 |
| 补充 parser media 检查 | 两种 media=print 均被移除；CSS import 普通媒体条件对照保留。 |
| 补充真实 Worker/frame media 检查 | 两浏览器 × 两入口，均确认屏幕正文被误隐藏及 empty 提示。 |
| 补充父 CSP 对照 | 两浏览器 × 三策略，控制组均 READY；仅脚本/完整产品父策略组均 inline CSP 拒绝并超时。 |

预览监听及补充浏览器启动初次被沙箱分别以 listen EPERM / MachPort 权限错误拒绝；按工具审批流程获准后执行上表结果。没有通过修改配置绕过权限，也没有新增系统或外部网络权限探测。

## 审查覆盖与保留边界

实际阅读了 `src/renderers/html/**`、`src/workers/html.worker.ts`、`tests/html/**`、产品/架构/验收及实施 05/03/02。检查了 DOM 前 AST 清理、CSS 实际 resourceId 基址、import 深度/稳定 ID 去环、相对资源及 data MIME/签名/节点/字节/展开预算、正文大纲及重复原 ID、fragment 缺失、内部块/比例恢复、hidden staging 和重挂载重放、source/token/generation/schema 校验、可信点击 intent、取消后的迟到租约与销毁。

既有测试实际覆盖上述多数正常/拒绝路径，未在这些路径另行确认新的问题。这里的“未确认”不代表穷尽证明；F01/F02 是本轮能够给出调用、预期/实际和双浏览器证据的可行动发现。

未执行真实产品 WKWebView、Rust 文件权限/符号链接/系统浏览器打开、安装断网验收、20 文档循环稳定内存、5MiB/50,000 行完整产品布局、100MiB 资源峰值、20 次 P95 或完整发布体积。原生服务门面与 mock 不能证明 realpath/root 边界；后续 registry/UI 接入也不计作本模块缺陷。Playwright WebKit 与带产品 CSP 的浏览器复现不能替代目标 WKWebView 验收。未改 M5 implementation 中的交付自述或全产品验收状态。

## 被审版本

读取时 HEAD：`cfc99c2dbea4f1a70557b40989c02abcb5f1e8c2`。模块当时未跟踪，以下 SHA-256 标识本轮实际读取和执行的主要文件：

```text
33f7b5755615303adf9547d75a680b847552f0cbed0975867cb7425295dfad90  src/renderers/html/parser.ts
420ac92f2dbeddf648e30af368fa7680c7fa4dd4e7faa680b448fe3a297f6f24  src/renderers/html/css.ts
e296adb7fdbabc49d4a1c051d1811d705b06b01c4b67e436269310258494437f  src/renderers/html/resources.ts
275a9c7dd7b139d8aad24efa1b1ad2ae73e01946eec3a90916fc03aa92a9f9dc  src/renderers/html/adapter.ts
7da245ff51d8083dffb7db2576cda3eb1cdd291b412d4a41a67da6c0189e73c3  src/renderers/html/product-bridge.ts
afbff51622bf292ca7dd32c023f113fab66f57e82db27f9ed2e9eaf5bd2f364a  src/renderers/html/product-protocol.ts
724a28cdd94d04224d0c68170a72d7a08d86808bbdc8fe7542d5fa706b957644  src/renderers/html/services.ts
49f9e2f061c7cca08c450f4eea3b2fbca4431abbd47a49cb8195f927a58357ed  src/renderers/html/worker-client.ts
0c9db2f13cfd5f326db8ac08632a1b176897511402f5db79767a5e080171a4e1  src/workers/html.worker.ts
fab24ea1f21fbaf528fbc570af065edccbe49e5b251a4d230614d42eccb4afe9  tests/html/reader.spec.ts
```

## 修复后独立复查（2026-11-30）

本次仍仅更新本报告，未改产品实现、测试、依赖或配置。读取修复及测试后，在实现方回归记录已通过的基础上独立执行下面的检查；未将实现方的自报结果算作本报告亲自执行证据。

| 问题 | 最新状态 | 关闭依据 |
| --- | --- | --- |
| M5-F01 / P1 | **已关闭（模块复查）** | adapter 改为 `/runtime/html-product-bridge.js` 外部经典脚本；在真实服务器响应的仅产品脚本 CSP 和完整产品 CSP 下，Chromium/WebKit 的 mount、定位、restore、Host staging/commit、重载成功保留位置及失败保留旧文均通过。frame 内恰好一个 script，有 src 和应用 nonce，textContent 为空，仍为 sandbox=allow-scripts、opaque origin；作者脚本未执行。 |
| M5-F02 / P2 | **已关闭** | style/link 两个入口均保留 AST 校验后的 media；原最小 print 输入在屏幕保持正文可见且不发布 empty，匹配的 screen 条件正常隐藏正文，无效条件保持 not all 并发布 CSS_MEDIA_INVALID，没有退化为无条件样式。 |

### F01 外部桥接与父 CSP

复查了 `adapter.ts:74–78`、新增 `product-bridge-runner.ts`、`product-bridge.ts`、实际 `scripts/prepare-assets.mjs` 接线和已生成的 `public/runtime/html-product-bridge.js`。runner 仅从应用脚本属性读取受限 token/generation，调用随包桥接与 validator，不使用 inline/eval，也没有给用户脚本放行。子 frame 脚本策略仍只有应用 nonce，父产品策略未为此放宽。

新增既有回归的 CSP 通过 `tests/html/runner-plugin.ts` 在真实 localhost 响应中设置；本轮检查到了响应头，而不是只把 CSP 当字符串放进测试。分别执行 `?parent-csp=product-script` 与 `?parent-csp=full-product`，两种策略包含 `script-src 'self' 'wasm-unsafe-eval'`。

此外，独立组件复现将初审的原最小输入放在完整产品父 CSP 下运行，实际记录均为 mounted=true、origin=null、sandbox=allow-scripts、scripts.length=1、该 script 有本地 src/nonce 且 inline 内容为 `""`。带入的作者 script 被删除，执行标记为 false。浏览器实际响应的 runner SHA-256 与 public 已生成文件完全相同：`fde2249c48ab712f680292413973443518ddf222f2818fe51147c5ad1a0f7cdd`。编译 fixture 输出的对应 runner 也核对了相同摘要，未只依赖测试插件的理论接线。

### F02 原最小输入与失配/匹配/无效条件

在完整产品父 CSP 下，对两个浏览器分别调用真实 Worker + `createHtmlAdapter`，注入仅返回 `p{display:none}` 的精确字节本地 CSS 服务，保留初审的单 p 正文样本，没有添加一个总是可见的标题来掩盖误空正文。

| 入口/条件 | Chromium 和 WebKit 的实际结果 |
| --- | --- |
| style media=print | 保留 print；p display=block；empty=false。 |
| link stylesheet media=print | 重写 style 保留 print；p display=block；empty=false。 |
| 两入口 media=screen | 保留 screen；p display=none；因样本确实无其他正文而产生 HTML_EMPTY，符合作者条件。 |
| 两入口 media="print; body{display:none}" | 重写 media=not all；p display=block；empty=false；CSS_MEDIA_INVALID。 |

补充组件检查合计为 2 浏览器 × 2 入口 × 3 条件，12 个组合全部符合预期。既有新增测试还覆盖带 min-width 的普通媒体查询及具体资源引用/原因诊断，未发现本轮修复引入新的可行动问题。

### 本轮亲自执行记录

| 检查 | 实际结果 |
| --- | --- |
| `npx vitest run --config tests/html/vitest.config.ts` | 3 文件，30/30 通过；最终复跑 210ms。 |
| `npx vitest run tests/unit/html-protocol.test.ts` | 1/1 通过；合计 31 项。 |
| `npm run typecheck` | 退出码 0。 |
| `npx playwright test --config tests/html/playwright.config.ts --output=/tmp/fast-file-review-m5-dev` | Chromium/WebKit 各 14，最终 28/28 通过，9.2s。 |
| `npx vite build --config tests/html/build.config.ts` | 成功；独立 fixture 输出在 `/tmp/fast-file-m5-dist`，包含外部 runner。 |
| `HTML_TEST_PREVIEW=1 npx playwright test --config tests/html/playwright.config.ts --output=/tmp/fast-file-review-m5-compiled` | Chromium/WebKit 各 14，最终 28/28 通过，8.0s。 |
| 上述完整父 CSP + 原最小输入的独立组件检查 | 12 个组合通过；实际 script 为外部且无 inline，实际 runner 与随包文件摘要一致。 |

测试输出使用独立 `/tmp` 目录，未覆盖实现方的浏览器结果目录。自行启动的 1436 本地 fixture 服务已经停止。复查中发现实现方最后补了详细诊断的 resource scope，重新读取该差异后，对最终 adapter 再执行开发、重建和编译产物整套回归；上表记录最终结果。构建过程只有当前 Vite 对未来 configLoader 的扩展名提示，无失败；未把该提示列作产品缺陷。

本次没有亲自运行**修复后的真实产品 WKWebView**；协调方此前转交的 WKWebView 证据确认的是初审旧实现的失败。两个模块问题可依上述独立回归关闭，修复后的原生产物仍应由 M6 回归，不能用 Playwright WebKit 代签该结果。原生资源权限、系统链接、容量/内存/性能与发布验收边界仍如前述，未提前标记完成。

本轮主要文件摘要（HEAD 仍为 `cfc99c2dbea4f1a70557b40989c02abcb5f1e8c2`）：

```text
a6ec24a7a423788cfd6631bd9ed4266d24de4c0bed0ffafc80978ab6f443b475  src/renderers/html/adapter.ts
33091a8f917344d1a448308248fa1740f3706951614f33db3fe582efbbe397b8  src/renderers/html/parser.ts
bb97464e3fa8e39e8bdcd77835e9d59e1e4be89d88c840a5c1cec21bb0016463  src/renderers/html/css.ts
1b645d92e9232d2e3d7ba466bb27376867a9d6cea4d4c31ba365dfc350f42e52  src/renderers/html/product-bridge-runner.ts
fde2249c48ab712f680292413973443518ddf222f2818fe51147c5ad1a0f7cdd  public/runtime/html-product-bridge.js
cae8b6d0aaf78f2d62b6c0220bb5968df454f89fdde59dccba1a7429b20ba302  tests/html/reader.spec.ts
3396e28ba553ed58eaa445e33eab851f65716874355f1a3935fe528d5d642ca8  tests/html/runner-plugin.ts
```
