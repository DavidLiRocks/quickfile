# M5 HTML 产品阅读器实施记录

执行日期：2026-11-30。独立 review 后已补 M5-F01/F02 与资源诊断交接修复，复验记录见本文末尾；首交检查表保留为历史快照，不能据此推断严格父 CSP 已被首轮覆盖。范围为 H-01/H-02 的独立产品适配器，不将浏览器结果写成 WKWebView 产品验收，不更新 spec 或全产品 execution/review 记录。

## 交付入口与边界

`src/renderers/html/index.ts` 导出：

- `createHtmlAdapter(options?: HtmlAdapterOptions): RendererAdapter`。
- `HtmlResourceService`、`HtmlResourceBytes`、`createNativeHtmlResourceService(client)`。
- `HtmlLinkIntentService`、`HtmlLinkLease`、`createNativeHtmlLinkIntentService(client, openDocument)`。
- 可注入解析器的 `HtmlParseService` 与 `HtmlDocument`，用于确定性测试；产品默认采用真实 worker。

既有 `protocol.ts`、`frame-probe.ts` 和预检桥接协议保留。产品采用独立 `product-protocol.ts` / `product-bridge.ts`，由 `product-bridge-runner.ts` 随包 IIFE 入口执行，adapter 不再生成内联脚本。`bridge.ts` 仅移除 `popupBlocked` 的无用初始赋值，try/catch 两条路径及预检结果不变。未新增依赖；实际核对 parse5 8.1.1、css-tree 3.2.1、@types/css-tree 3.2.0。

本轮实现及测试写入 `src/renderers/html/**`、`src/workers/html.worker.ts`、`tests/html/**` 和本文。宿主、UI、原生、其他阅读器、全局构建与测试配置由协调方维护；产品 registry 接入留给 M6。

## H-01：解析、清理与资源

通过 `AuthorizedDocument.readRange` 读取，单块最多 1 MiB，验证每块长度。5 MiB 文件上限在读取前检查；worker 内 fatal UTF-8 解码，检查 50,000 行、50,000 节点及结构深度。应用策略/桥接/提示所需节点提前预留，SVG 实例及外部样式新增节点也计入预算。

parse5 AST 在任何用户内容进入浏览器 DOM 前完成清理：删除用户 script、noscript、base、meta（包括用户 CSP/refresh）、frame/object/embed、音视频等主动节点；移除事件、自定义应用属性、网络属性、表单动作、下载和导航属性。控件禁用，form 改为无动作 div。原始资源引用仅在受限服务中处理；不通过原始 HTML 挂 DOM 后再过滤。最终主应用再用 DOMPurify 做独立结构清理，然后构造 frame 文档。

CSS 采用 css-tree AST，处理 style 元素、style 属性和本地 stylesheet；外部 CSS 的依赖以其返回的 `resourceId` 为基址。支持递归 import、普通媒体条件，最大深度 8，按稳定资源 ID 去环。URL 经受限服务转换为已验证的被动 data 内容；远程/危险引用不交文件服务。CSS 转义函数名、Raw 恢复节点、image-set 等不支持的字符串资源函数采取丢弃并诊断的策略。

沿用 M0B 真实 WKWebView 已证实的 **data 图片/字体 + 内联重写 CSS** 回退：产品不尝试恢复 opaque frame Blob 加载，不放开 same-origin 或网络。独立产品路径不创建 Blob URL，因此没有产品 Blob 撤销表；已有预检 Blob 路径保留。

图片 MIME 集合为 PNG/JPEG/GIF/WebP/SVG，字体为 WOFF/WOFF2/TTF/OTF；校验实际签名、data 语法及解码后大小。SVG 在 worker 内非执行解析，保留被动图形子集，删除脚本、事件、样式、foreignObject、外部图像/链接、动画和 use；清理前遍历全部节点及深度，清理后以图片数据呈现，不混入父应用 DOM。每个 SVG 使用位置计入解码节点预算。

保留单资源 20 MiB、文档唯一资源合计 100 MiB 的检查，同一稳定 ID 的别名共享 canonical 字节。另对 data 回退的重复嵌入设独立展开保护：编码字符合计最多 `ceil(100 MiB × 4/3) + 4096`，CSS 递归处理源码累计最多 100 MiB。该保护防止同一资源虽只计一次读取预算、重复写入 srcdoc 却无限膨胀；超出部分按资源/样式降级汇总诊断，不开放权限绕过。

## H-02：frame、桥接、位置与链接

iframe 固定 `sandbox="allow-scripts"`，使用 opaque origin。应用 CSP 是 head 中的第一个节点，仅携带随机 nonce 的随包外部应用桥接脚本可执行；样式仅内联，图片/字体仅 data；connect/frame/object/form/base 均禁止。frame 不接收 readToken、资源 token、文件路径、原始外链或本地文档引用。

消息集合为 frame → READY/POSITION/LINK/DIAGNOSTIC，parent → NAVIGATE/MEASURE。两端验证 source、随机 token、generation、方向、精确字段、内部 ID、有限比例及 requestId；字段本身有固定长度上限。父侧 POSITION 最多 30/s、LINK 最多 8/s、其他各 8/s；子侧命令最多 60/s，重复同一链接点击还受 250 ms 去重。opaque targetOrigin 使用 `*`，不以 `origin === null` 作为身份凭据。

h1–h6 建立跳级层次树；保留作者合法 id，不用其作为应用选择器。每个标题/正文块另有唯一内部 anchorId。重复原 id 的 fragment 映射到第一个目标；缺失 fragment 诊断。无标题正文仍有块锚点和全篇滚动比例。隐藏标题不作为可见当前位置。Mermaid 代码仅作为原始静态代码呈现，不接入图表引擎。

capture 同步返回最新 POSITION 缓存；restore 可反复调用，按块内比例定位并保留全文比例回退。图片/字体/尺寸重排会在用户未主动输入时重用恢复锚点，用户 wheel/touch/pointer/key 输入终止自动纠正。测量点缓存到重排时刷新，滚动上报采用定时节流。

READY 不依赖 rAF、IntersectionObserver 或显示状态，因此连接且有布局的隐藏 Host staging 可完成 mount/restore。真实 DOM 测试发现容器重挂载可能重建 iframe browsing context：产品在再次 READY 后重放缓存位置，屏蔽重放期间的初始空位置，避免 commit 后回到页首。

布局后无可见正文/被动图片时，frame 显示“没有可见的静态正文，文档可能依赖 JavaScript 生成内容”，并向主应用发布 empty 和诊断。读取、worker、frame 握手各阶段都可取消；worker 有 30 s 硬终止超时，frame/命令有默认 8 s 可恢复超时。dispose 幂等，终止 worker、取消等待与定时器、移除父消息监听/frame、释放链接租约，迟到链接租约自行释放。frame pagehide 断开 ResizeObserver 和桥接监听。重载原子替换/失败保留旧 frame 仍由 RendererHost 负责。

## M1/M6 接线

以下为接线示例，不是本轮对应用 registry 的修改：

```ts
import {
  createHtmlAdapter,
  createNativeHtmlResourceService,
  createNativeHtmlLinkIntentService,
} from './renderers/html';

const htmlResources = createNativeHtmlResourceService(client);
const htmlLinks = createNativeHtmlLinkIntentService(client, registered => {
  // 交现有主应用打开/登记 action，不由适配器修改 store 或自行打开窗口。
  openRegisteredDocument(registered);
});

// 在现有 renderer factory 的 html 分支创建每次运行独立的适配器。
const adapter = createHtmlAdapter({
  resources: htmlResources,
  links: htmlLinks,
  onCurrentHeading: id => updateCurrentHeading(id),
});
```

`HtmlResourceService.read(document, reference, baseResourceId, signal)` 只存在于可信主应用，返回拥有所有权、可转移的 ArrayBuffer。默认原生适配通过已落盘的 `resolveResource(readToken, reference, baseResourceId)` 获取 descriptor，再用 `readResource(resourceToken, offset, length, signal)` 按最多 1 MiB 精确范围读取。worker 只请求来源受限的相对引用；不直接读路径、不 fetch 本地文件、不调用 Tauri。原生真正的 realpath/root、符号链接、类型、累计预算防线仍由现有受限服务承担。Host/DocumentSource 保持 read lease 所有权，HTML adapter 不重复 endRead。

链接在 prepare 阶段只 register，获得可撤销的主应用 commandId；frame 仅收到 `ff-l-*`。同页链接由 adapter 导航，其他链接只有桥接验证的 `isTrusted` 点击才 activate。原生适配使用已落盘的 `registerLink` → `issueLinkGesture` → `resolveDocumentLink` / `openExternalLink`，本地注册结果交注入的主应用 open 回调。frame 无任意 URL RPC。未注入资源/intent 服务时正文仍可呈现，对应功能给出降级诊断。

主应用应把 RenderContext 的 outline/view/empty/diagnostic 事件接至现有状态与可展开诊断汇总；`onCurrentHeading` 应绑定当前运行，继续复用现有大纲折叠/祖先高亮规则。不要将本文示例当作 UI、registry 或原生验收已经接通。

## 实际验证与证据

环境：macOS 27.2.1 (26B7131)、arm64、Node 26.13.1、Playwright 1.65.1；锁定浏览器清单为 Chromium 159.0.8154.6 / WebKit 27.2。记录时 package-lock.json SHA-256：`b6f66ad3bcd82d39e4bb8d0d78d391a15e32cfc73b2a81177987f04b090e29df`（共享仓库锁文件后续可由协调更新）。

| 小交付 / 检查 | 命令或样本 | 实际结果 |
| --- | --- | --- |
| H-01 AST/CSS/字节/展开预算 | `tests/html/parser.test.ts` | 14 项通过 |
| H-02 消息与生命周期/原生门面 | `tests/html/protocol.test.ts`、`lifecycle.test.ts` | 11 项通过 |
| 预检协议兼容 | `tests/unit/html-protocol.test.ts` | 1 项通过；与 HTML 单测合计 26 项 |
| 独立开发浏览器 | `npx playwright test --config tests/html/playwright.config.ts` | Chromium/WebKit 各 7，合计 14 项通过 |
| 独立产品构建 | `npx vite build --config tests/html/build.config.ts` | 成功，输出 `/tmp/fast-file-m5-dist` |
| 编译产物浏览器 | `HTML_TEST_PREVIEW=1 npx playwright test --config tests/html/playwright.config.ts` | Chromium/WebKit 各 7，合计 14 项通过 |
| 全局类型检查 | `npm run typecheck` | 通过 |
| 全局 lint | `npm run lint` | 最终通过；期间发现的其他模块错误由协调方处理 |

浏览器样本实际覆盖：CSS 子目录 import 和图片/字体来源基址、data SVG 实际解码、字体 FontFaceSet 加载、opaque origin/父 DOM/IPC/网络/导航/弹窗隔离、用户 script/event/form/frame/refresh 清理、实际请求列表无远程/canary 请求、h1/h2 重复 id 和缺失 fragment、可信点击 intent、无标题比例回退、脚本空正文及隐藏正文提示、隐藏 staging、重复 restore、重挂载、读取/解析/mount 取消、伪造消息、真实 RendererHost 失败保留与成功重载定位。

测试字体复用已有 `/pdf/standard_fonts/LiberationSans-Regular.ttf`，测试 SVG/CSS 在 `tests/html/fixture.ts` 内确定性生成；测试注入的资源门面模拟 root/base 解析，不冒充 Rust 边界证据。浏览器输出目录为 `/tmp/fast-file-m5-playwright`，失败时保留 trace；最终通过运行不生成新的失败 trace。独立构建样本包含测试与 Host 代码，主样本 JS 56.58 kB（gzip 21.67 kB）、worker 383.03 kB；这些不是完整应用发布体积或 P95 性能结论。

自查修复包括：CSS 转义函数名的 URL 绕过、跳过子树时的深度计数、SVG 被移除子树的输入节点预算、重复资源别名的字节保留、data/CSS 展开膨胀、快速不同链接误节流、staging 重挂载后丢位置，以及晚到租约的回收。首轮失败未作为最终通过依据，修复后重跑相关层。

## 保留的未验证边界

- 本轮未运行产品 WKWebView、真实 Rust 文件权限/符号链接/gesture 打开、原生链接系统浏览器或安装断网验收；M0B 预检成功不能代替这些产品结果。
- 未接入产品 registry/UI，会话恢复、20 文档稳定内存、完整会话大纲高亮与折叠仍需 M6/后续验收。
- 未测 20 次 P95、完整应用包体积、100 MiB 资源内存峰值与长文性能预算。
- 静态 HTML 不保证在线浏览器像素一致；CSS import 的 layer()/supports() 条件及 image-set 等不支持语法会诊断降级；SVG 采用上述被动子集。用户脚本生成正文与 HTML 中的 Mermaid 不执行。
- 根外访问防线和原生数据源本身不由前端 mock 证明，独立 review 与 M6 原生测试仍需执行。


## 独立 review 修复交付：M5-F01/F02 与 M6 诊断交接

2026-11-30 阅读 `review-m5.md` 并修复其确认的 P1/P2。本节结果为修复实现方自查，等待独立复查，不改写审查结论。协调另报告 M6 真实 WKWebView 同样遇到原内联桥接超时；本轮未自行运行修复后的 WKWebView。

**M5-F01（继承父 CSP）：** 删除 `htmlBridgeSource` / 函数 toString 内联拼接。adapter 仅在最终清理后注入一个 classic external script：`/runtime/html-product-bridge.js`，携带应用随机 nonce 与有界 `data-ff-token` / `data-ff-generation`。用户提供的 script、nonce 和应用属性仍在 AST 阶段全部删除。独立 runner 通过 `document.currentScript` 校验配置，再调用既有受限桥接；runner 内无 IPC、eval 或应用主窗口依赖。opaque sandbox、子 CSP 及产品父 CSP 均不放宽。

协调方已确认主打包脚本及 offline manifest 分类接入，所需构建契约如下（本轮只编辑 HTML 范围，主脚本由协调修改）：

```text
entry: src/renderers/html/product-bridge-runner.ts
format: IIFE
name: FastFileHtmlProductBridge
target: safari16
outDir: public/runtime
fileName: html-product-bridge.js
emptyOutDir: false
runtime URL: /runtime/html-product-bridge.js
```

该产物不覆盖 M0B 的 `html-bridge.js`。测试专用 `runner-plugin.ts` 以相同入口构建无拆分 IIFE，在独立 dev server 真实提供此路径，在独立 build 输出同路径。父 CSP 回归由服务器直接写响应 header：一组是 `script-src 'self' 'wasm-unsafe-eval'`，另一组读取实际 `src-tauri/tauri.conf.json` 的完整产品 CSP；没有改成含 unsafe-inline 的脚本策略。两组都验证 READY、定位、恢复、真实 Host 失败/成功重载与用户脚本未执行。首个 Playwright 合成响应版本在 Chromium 触发 opaque → loopback 的 Local Network Access 拒绝；改用真实服务器 header 消除合成响应地址空间干扰，不更改浏览器 flags 或网络权限。

**M5-F02（HTML media 条件）：** style 和 link→style 两条路径均使用 css-tree `mediaQueryList` 结构化校验并保留 media 属性。空条件保持默认；非空但无效的条件转换为 `not all` 并诊断，避免失效条件变成无条件应用。单测覆盖 print、screen、带宽度条件及非法条件；浏览器覆盖两条路径 × 匹配 screen / 不匹配 print，检查段落实际可见性及未误报 empty。

**资源诊断交接：** `HtmlDocument.resourceDiagnostics` 新增结构化记录 `HtmlResourceDiagnostic { code, reference, baseResourceId, reason }`。原 `diagnostics: string[]` 保留兼容；详细记录按 code/reference/base 去重，不再将不同远程资源折叠成一个 code。图片、CSS url、CSS import、字体、CSS 不支持的资源函数及样式校验失败保留对应引用；data 正文改为“嵌入资源”，引用限长 8192。CSS 依赖失败带实际来源的 resourceId。内容仅在 worker→主应用链路，不进入 frame/桥接消息。

现有宿主 `diagnostic` 事件已带 `ReaderError.detail.resourceLabel`（展示限长 1024）和明确 code，结构化资源错误统一保留 resource scope，即使原错误 code 是 INVALID_UTF8/FILE_CHANGED。相同 code 已有详细记录时，不再额外发布无引用兜底通知，现有 M6 汇总可直接显示每个引用。新增可选 `HtmlAdapterOptions.onResourceDiagnostic` 回调提供完整 reason/base 上下文，供需要更详细说明的主应用使用：

```ts
createHtmlAdapter({
  resources: htmlResources,
  links: htmlLinks,
  onResourceDiagnostic(diagnostic) {
    // 当前运行绑定的主应用汇总；不得转发给 iframe。
    // diagnostic.reference / diagnostic.baseResourceId / diagnostic.reason
  },
});
```

导出入口同时导出 `HtmlResourceDiagnostic`。可注入旧解析器只返回原 diagnostics 时仍正常处理；默认 worker 始终返回详细记录。已有 M6 资源服务错误包装可继续使用，无需改变 NativeClient 方法名。

| 修复后检查 | 实际结果 |
| --- | --- |
| `npm run typecheck` | 通过 |
| `npm run lint` | 通过 |
| `npx vitest run tests/html tests/unit/html-protocol.test.ts` | 4 文件，共 31 项通过（HTML 30 + 预检兼容 1） |
| `npx playwright test --config tests/html/playwright.config.ts` | Chromium/WebKit 各 14，共 28 项通过 |
| `npx vite build --config tests/html/build.config.ts` | 成功，包含独立 `runtime/html-product-bridge.js`（约 5.47 kB） |
| `HTML_TEST_PREVIEW=1 npx playwright test --config tests/html/playwright.config.ts` | Chromium/WebKit 各 14，共 28 项通过 |

新增样本同时确认多个远程图片/CSS/字体的具体引用能到主应用、同 code 的不同引用均保留、CSS 相对失败保留基址、data 正文不出现在诊断中；页面请求记录没有 filtered.invalid 的实际请求，srcdoc 中也不保留这些资源 URL。没有以资源服务 mock 或 Playwright WebKit 代替修复后的原生权限/真实 WKWebView 产品验收。主应用正式 build/offline-assets 与 WKWebView 复验由协调/M6 执行。

## 稳定 native v2 N10 复核：末尾标题钳制与当前位置 oracle

2026-11-30，协调提供稳定 v2 的 N10 失败记录后执行独立 headless 调查。未启动 native/GUI，未改 HTML 产品、RendererHost、父 CSP 或验收测试。结论：本轮证据未确认 HTML 位置恢复缺陷；`End HTML` 的固定 `aria-current` 断言与既定视口上缘语义不符，须由验收方改为独立几何/实际保存位置 oracle，而不是延长超时或降低阈值。

读取的稳定证据：

- `/private/tmp/fast-file-acceptance-v2-20261130/evidence/formats-N10_AC-16_AC-18_AC-20_AC-04_product_HTML_mounts_opaque_frame_and_real_outline_position_survives_format_switchi.{json,png}`，runId `317519a1-2985-4824-85b5-593e5bc61dae`，实际失败为 5 s 的 aria-current 等待超时。截图中 End HTML 在视口底部可见，上缘是第一个 Repeat 章节的段落，对应大纲正高亮第一个 Repeat；没有沿用此前外部文档污染的作废结果。
- `test-results/acceptance/native-formats-v2.log`：N08/N09 通过，N10 在 `formats.native.spec.mjs:57` 的固定 End HTML 高亮断言超时。
- 实际样本 manifest `/var/folders/kk/kz_ttz6j7wg98y63l4lff9240000gn/T/fast-file-acceptance-zFGGcb/manifest.json`。HTML-A SHA-256 为 `3117c0fc0eaf4890c07f81c877e80064bc64cc3d4fe3d4fce382ca3e46c90ab4`。

调查在独立 HTML fixture 中注入同一 manifest 的 HTML-A、MD-A 和 HTML 的真实本地 CSS/PNG/字体字节，运行真实 `RendererHost`、当前 `domRendererSurface`、产品 HTML/Markdown adapter、真实解析 worker 与随包 external bridge；只有授权来源与资源 IO 使用测试注入。使用当前完整产品 CSP，由测试服务器真实 header 提供，阅读区域取 736×736 CSS px（对应稳定 1180×800 窗口的正文区域）。通过 Playwright 对 opaque frame 的特权测试访问读取真实 DOM 几何，没有向产品桥接增加测量 RPC，也没有开放 same-origin。

步骤：HTML-A 完成字体/图片加载 → 调用真实 Host navigate 到 End HTML → 独立记录几何、capture 与 Host 接收的 current-heading → 激活真实 Markdown adapter → 重新激活 HTML 并让 Host restore → 再次独立记录。Chromium 和 Playwright WebKit 两者均通过，且两者以下数值完全一致：

| 独立几何/产品反馈 | 跳转后、切换前 | Markdown→HTML 恢复后 |
| --- | --- | --- |
| `innerHeight` | 736 | 736 |
| `documentElement.scrollHeight` | 4932 | 4932 |
| `scrollY` / `maxScroll` | 4196 / 4196 | 4196 / 4196 |
| End HTML 文档坐标 top | 4893.84375 | 4893.84375 |
| End HTML 相对视口 top / bottom | 697.84375 / 710.84375 | 697.84375 / 710.84375 |
| Child 相对视口 top | 602.96875 | 602.96875 |
| 第二个 Repeat 相对视口 top | 644.875 | 644.875 |
| 上缘所属章节 / 产品 current-heading | 第一个 Repeat / `ff-a-1odmjai-1` | 第一个 Repeat / `ff-a-1odmjai-1` |
| capture.anchor.id | `ff-b-106-1` | `ff-b-106-1` |
| capture.anchor.ratio | `0.20394736842105263` | `0.20394736842105263` |
| capture.anchor.fallbackRatio | `1` | `1` |

几何解释：End HTML 位于文末，之后没有足够正文将其移到视口上缘；滚动在 `4932 − 736 = 4196` 处被底部钳制。末尾 Child、第二个 Repeat、End HTML 三个标题的 top 都仍大于 0。上缘所在章节仍是第一个 Repeat，因而高亮第一个 Repeat 是直接的阅读位置结果，不是把 End HTML 折叠后改亮祖先，也不是跳转失败。capture 保存的是上缘实际正文块及其偏移，不保证等于最近点击的大纲目标；native 只检查 anchor id 相同，不能推出当前章节就是点击的标题。

规格依据为 `docs/specs/0.1/product.md:140`：“Markdown/HTML 将阅读视口上缘所在章节作为当前章节；尚未到达第一个标题时不高亮。”其第 142 行的折叠祖先规则是呈现层规则，不改变这里的章节计算。AC-18/20 要求定位和高亮遵循该规则，没有规定到底部时强制选中最后标题。为满足固定 End HTML 断言而强制高亮点击目标、插入额外底部空白或改变当前章节规则，都会改变现有产品语义，本轮不这样修改。

可复查的独立输出：

- `/tmp/fast-file-html-n10-investigation/chromium.json`、`webkit.json`：完整前后 DOM 几何、capture、Host 事件及条目状态，两次运行没有 failed 事件。
- `/tmp/fast-file-html-n10-investigation/reproduce.patch`、`end-position.spec.ts`、`host-position.ts`：临时调查 harness 与断言源码。按协调“产品正确时只补报告”的交接，本轮将 harness 从共享工程恢复，保留在该独立证据目录，未修改正式 acceptance tests。
- 实际执行：`HTML_N10_MANIFEST=<上述 manifest> npx playwright test --config tests/html/playwright.config.ts end-position.spec.ts`，Chromium/WebKit 合计 2 项通过（3.2 s）。这是调查 harness 在位时的命令；重放需先在隔离副本应用保存的 reproduce.patch。原生 v2 记录保持失败，本文不是将 native N10 改判为通过。

建议验收方分别断言：目标标题已经可见且已达到合法底部钳制位置；切换前后实际保存位置及独立 scrollY/标题相对偏移一致；current-heading 等于视口上缘所属章节（折叠时 UI 高亮可见祖先）。若 native driver 无法读 opaque frame，至少不要以固定点击标签充当几何 oracle，应使用切换前实际 current-heading 与合法位置反馈，并保留 target WebView 的截图/几何补证。以上建议不通过延长 5 s 或放宽误差阈值解决。
