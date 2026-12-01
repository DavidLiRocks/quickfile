# M2 Markdown 实施交付

执行日期：2026-11-30。范围为 M-01–M-04 的 Markdown 模块；沿用磁盘上的 `RendererAdapter`、`AuthorizedDocument`、`RenderContext`、领域 `ViewState` 和大纲类型，没有修改 Host/Store/契约、原生层或全局配置。

## 接入入口

`src/renderers/markdown/index.ts` 导出 `createMarkdownAdapter(options?)` 和 `MarkdownAdapter`。返回实例满足 `RendererAdapter`，M1 的工厂在 `kind === 'markdown'` 时返回一个新实例即可。CSS 随模块导入。

```ts
import { createMarkdownAdapter } from './renderers/markdown';

const adapter = createMarkdownAdapter({
  resources: markdownResourceService, // M1/原生集成提供；可以暂不传
  diagrams: markdownDiagramService,  // M3 提供；可以暂不传
  onCurrentHeading: id => outlineUI.setCurrent(id),
});
```

上例 `outlineUI.setCurrent` 是调用方示意，不要求新建 Store。大纲本身由既有 Host 调用 `getOutline()` 取得；当前项可通过可选回调或具体实例的 `getCurrentHeadingId()` 取得，由通用大纲 UI 处理折叠祖先高亮。适配器自带同步开关；通用工具栏也可调用具体实例的 `setSyncEnabled(boolean)`。`invalidateLayout()` 可供外部主题/布局集成通知重测。

准备阶段仅通过授权对象的 `readRange()`，按最多 1 MiB 分段读取，无裸路径读取。`prepare` 完成解析，`mount` 批量插入预览，`restore` 可重复调用以跟上重载期间的最新位置。`capture` 同步读取最新两栏状态，不等待 Worker。`dispose` 幂等，可发生于准备、挂载、恢复或异步资源返回期间；晚到的租约自行释放。

## 已实现行为

- 默认每个适配器使用独立模块 Worker：严格 UTF-8（含 BOM）、CRLF/CR 归一、行起点索引、5 MiB/50,000 行限制。解析结果携带 documentId/generation，取消、释放或 15 秒解析看门狗会终止 Worker。
- markdown-it CommonMark preset，启用表格、删除线及只读任务列表。只识别 fence 首个语言词的图表注册，保留原始定义和源行，不实现引擎。
- h1–h6 标题树、跳级层级、重复及冲突 slug 去重、内容指纹块 ID。代码、图表和用户 HTML 标题不生成正文大纲。
- 预览前先在 Worker 中把用户 HTML 序列化为被动子集，剥除主动标签/属性/CSS/URL，再经主线程 DOMPurify 白名单；最终 DOM 只有内部资源 ID，用户 URL 不写入 href/src。用户 HTML 的任意作者样式和主动控件不保留。
- 源文是可选择复制的单个 pre 文本节点，固定行高、不折行、独立横向滚动；行号只创建视口及少量预读元素。源行内部从 0 开始，显示行号从 1 开始。
- 顶层源行块区间单调且不重叠；嵌套图表拆分父容器前后映射片段。以真实 DOM 边界测量，空白/引用定义间隙按邻块端点插值，零高度跳过、头尾哨兵钳制。没有用整篇滚动百分比替代块映射。
- 输入意图 epoch、程序写入序号/期望位置、单帧同步；wheel/touch/pointer/导航键支持立即接管。横向滚动不触发纵向同步，不依赖 scrollEvent.isTrusted 或固定时间锁。
- 同步关闭时分别保存位置；重新开启由最近输入栏驱动。大纲和同文档锚点在开关两种状态下均同时定位两栏。
- ResizeObserver、图片 load/error、字体、窗口/分栏及 M3 通知触发合帧重测，按最新驱动锚点恢复；关闭同步时分别保持两栏锚点。分隔线支持 pointer capture、键盘箭头及 Home/End、两侧 260px 最小宽度。
- Worker 预估节点预算，主线程插入前精确计数，并按每批 600 节点让出帧；单个大列表/表格也会拆分挂载。解码资源与 M3 输出共享 50,000 节点预算。

## M1 资源与链接接口

完整类型在 `src/renderers/markdown/services.ts`，并由 index 导出。`MarkdownResourceService` 包含：

```ts
image(document, relativeReference, signal)
  => Promise<{ url: string; decodedNodes: number; dispose(): void | Promise<void> }>
link(document, reference, signal)
  => Promise<{ commandId: string; dispose(): void | Promise<void> }>
activate(commandId, signal): void | Promise<void>
```

图片接受相对引用及受限 `data:image` 候选（PNG/JPEG/GIF/WebP/AVIF/BMP/ICO/SVG），模块先拒绝网络 URL、其他协议、绝对路径、协议相对 URL 和控制字符；`../` 是否越过资源根由原生 realpath 授权校验决定。候选通过检查只表示交给服务校验，不表示已授权或内容安全。图片租约 URL 必须为服务创建的 `blob:`，原生集成须验证资源根、真实 MIME、解码后大小、单资源/文档字节预算和被动 SVG 清理；SVG 解码节点数通过 `decodedNodes` 累加。服务应响应取消，适配器还会释放取消后返回的租约。

普通链接先取得不透明 commandId，只有显式点击/键盘激活才调用 `activate`。协议策略、本地目标登记/打开和系统外链路由由统一 CommandRouter/原生提供；正文不会直接导航到原始地址。同文档 `#slug` 由适配器直接双栏定位。

未注入资源服务时图片保持无 src，外部/本地文档链接保持无 href，并发布局部诊断；不妨碍正文阅读。**尚未完成原生资源接入，未宣称完整资源 AC 或原生路径权限验收通过。**

## M3 图表接口

`MarkdownDiagramService.attach(placeholder, element, context)` 接收：

- placeholder：`{ id, language, source, sourceLine, endLineExclusive }`，源文保留、围栏整体映射。
- element：已有稳定高度占位 DOM；未提供 M3 服务时显示语言、待加载说明和源码。
- context：`{ documentId, generation, signal, layoutChanged(), reserveDecodedNodes(count) }`。

返回 `{ dispose(), prioritize?() }` 或其 Promise；异步返回时适配器仍检查生命周期并释放过期 handle。M3 在插入已清理输出前调用 `reserveDecodedNodes(count)`（替换该槽位之前的预留值），失败则块级降级；任何图形/源码/主题高度变化调用 `layoutChanged()`。M3 自行拥有可见队列、引擎、超时、清理和 SVG 安全策略；本模块没有重写四类引擎，也没有宣称图表 AC 已完成。大纲导航可提升目标图表 handle 的优先级，附近任务优先级仍由 M3 的调度器处理。

## 验证记录

独立浏览器配置位于 `tests/markdown/playwright.config.ts`，fixture 为 `tests/markdown/fixture.html`，无需改全局 Vite/Playwright 配置。执行命令：

```sh
npm run typecheck
npx vitest run tests/markdown
npx vitest run
npx playwright test -c tests/markdown/playwright.config.ts
```

已执行：全局 typecheck 通过；Markdown Vitest 24/24 通过；同次全仓 Vitest 88/88 通过；Chromium/WebKit 浏览器用例 18/18 通过（每引擎 9 项，12.4 秒）。真实布局样本覆盖实际 Worker、标题/表格/任务列表、不折行横滚/虚拟行号、双向接管和无反馈、同步开关、重复大纲/fragment、1600px 延迟本地图、同步关闭的独立重排、窗口/分隔线、重复 restore 与横向位置、晚到资源释放及恶意内容零外部请求。代码/表格/大图双向块内定位用 32 CSS px 阈值检查，标题定位和重排保持用 1–2px 阈值检查。

尚未验证：真实 Tauri WKWebView 的滚动条拖动/复制、5 MiB 极长单行和 50,000 行完整文本的目标设备布局/内存/时延、应用侧大纲折叠/外壳切换会话、原生真实资源与 M3 全矩阵/异步图表。Playwright WebKit 结果不能替代真实 WKWebView 验收；大文本容量边界目前有解码/行索引逻辑证据，不能当作目标端性能证明。

自查修复包括重复标题去重的平方级扫描、同步关闭时尚未执行的跟随帧、取消后晚到租约释放、Worker postMessage 异常的终止清理，以及测试 Promise 返回值的显式类型。仅修改了授权的模块、测试与本交付文档。

## 独立审查修复：M2-F01 / M2-F02

读取了 `review-m2.md` 的两个 P2 和复现证据，本轮只修改 M2 授权路径；现有 index 导出和资源/图表服务结构保持兼容。

M2-F01：新增 `isImageResourceCandidate` 路由检查，保留原有 `isRelativeImageReference` 的相对路径语义。受限被动 `data:image` 候选现在会到达已注入的 `resources.image`，仍由该服务校验 MIME/解码大小/SVG 并返回受控 Blob，adapter 不直接设置原始 data URL。浏览器回归使用本地 canvas 生成 1×1 PNG；确认服务收到 PNG 和 SVG 候选，服务拒绝的 SVG 无 src，其他 MIME 与远程地址不会进入图片服务，最终只有验证后的 PNG Blob 显示且无远程请求。

M2-F02：新增 `LayoutAnchor` 保存与上次有效几何对应的逻辑阅读位置，同时保存源文 Y 与预览间隙的源行回退。滚动事件先检查内容/视口尺寸是否仍与测量一致；发生浏览器钳制时保留逻辑锚点，不用新 scrollTop 反推旧 map。重测先安装新 map，再解析缓存锚点恢复位置，最后按同步开关对齐。`capture` 和新输入意图会先处理未观察完的重排；新输入默认滚动发生后记录新位置，不会被旧恢复覆盖。该机制依赖模块自身 ResizeObserver、load 和尺寸检测，不要求 M3 增加 before 回调。

新增回归先在修复前执行，Chromium/WebKit 均复现 data 图片服务调用为 0，以及图表收缩导致约 4222/4230 CSS px 偏移。修复后最终执行结果：

| 命令/范围 | 实际结果 |
| --- | --- |
| `npx vitest run tests/markdown` | 原有 24 项及新增 3 项，27/27 通过。 |
| `npx playwright test -c tests/markdown/playwright.config.ts` | 原有 18 项及新增 16 项，Chromium/WebKit 合计 34/34 通过，21.7 秒。 |
| Markdown 范围 typecheck（与 review-m2 相同命令） | 退出码 0，无诊断。 |
| `npm run typecheck` | 退出码 2；仅报告 `tests/diagrams/fixture.ts:51,67,88` 的同步/Promise handle 类型，以及 `:95` 的 null/undefined 类型。未修改该非 M2 文件。 |

新增布局回归分别覆盖同步开启/关闭、图表槽位与图片从 12000px 缩至 120px 的自然 ResizeObserver 路径、真实图片 load 后内在高度缩小，以及重排后观察回调之前立即输入接管。标题偏移保持断言为 ≤2 CSS px，缓存块 ID 和源文独立位置同时验证。原有增高/分栏/窗口/双向反馈等用例本轮全部复跑。一次开发中复跑遇到编辑 fixture 触发 Vite HMR 重载，停止编辑后的最终完整复跑为上述 34/34。

这些结果用于复查两项修复，不替代原生资源验证、完整 M3 引擎和真实 WKWebView 验收。

### M2-F01 补充：Markdown SVG data 语法路径

复查发现第一次 data 候选修复只打通 adapter 与原始 HTML img 路径，markdown-it 默认 `validateLink` 在生成 token 之前仍会拒绝 `data:image/svg+xml`。此次将 parser 的 data URL 校验接到同一个受限 `isImageResourceCandidate`；其他协议保留 markdown-it 原校验，所有已解析地址仍在 transform 中移除并替换为内部资源 ID。没有直接把 SVG 或 data URL 写入 DOM，也没有改变资源服务契约。

新增逻辑回归先确认旧 parser 对合法 SVG 返回空资源列表；修复后覆盖内联/引用式 Markdown 图片、base64/百分号编码 SVG，以及 AVIF/BMP/ICO 候选。javascript、vbscript、HTML data MIME 仍不能产生链接或图片 token。新增浏览器用例使用真正的 `![...](data:image/svg+xml,...)` 语法，验证合法及含主动内容的 SVG 候选均进入受控服务；fixture 服务先限制解码长度和尺寸，再重建被动 SVG 后创建 Blob，原始作者标记不挂载。检查显示尺寸、Blob 清理结果、无内联 SVG/脚本/data src、无脚本执行和零远程请求；原生完整 SVG 清理仍由资源集成负责。

本次最终执行：`npx vitest run tests/markdown` 为 29/29 通过；完整 Markdown Chromium/WebKit 集成为 36/36 通过（22.0 秒）；全局 `npm run typecheck` 和与独立 review 相同的 Markdown 范围 typecheck 均退出 0。旧的 27/34 记录保留为上一轮执行证据，本段为 F01 剩余子例修复后的最新结果。等待独立复查确认关闭。

## 实际验收 N03 修复：独立预览位置在块间空白丢失局部锚点

基线为已提交 `524b0e1`。2026-11-30 的真实产品 WKWebView 验收 `tests/acceptance/md.native.spec.mjs:37–51` 报告：同步关闭，A 的 source=900 / preview=1300；切换 B（source=1800）再回 A 后 source=900 / preview=1182。读取了实际 `native-md.log`、MD-A 样本、失败 JSON 及截图：

```text
test-results/acceptance/native-md.log
/private/tmp/fast-file-acceptance-20261130/evidence/md-N03_AC-04_AC-06_independent_real_Markdown_positions_survive_switching_with_source_read-only.json
/private/tmp/fast-file-acceptance-20261130/evidence/md-N03_AC-04_AC-06_independent_real_Markdown_positions_survive_switching_with_source_read-only.png
```

鉴于协调方发现验收 GUI 有外部操作，本次没有依赖该单次原生结果直接改实现，也没有操作验收 app。先在独立 Chromium/WebKit、独立端口 1432、固定 952×736 阅读容器中，用真实 `RendererHost` + `domRendererSurface` + 默认 Markdown Worker 复现 A→B→A。样本采用与验收 MD-A 相同的中文/emoji、重复标题、长代码和远处 1600px 图片结构；每次新适配器的图片服务受控延迟，第一次 A 已解码，返回 A 时尚未解码。**修改实现前两次重复均得到 Chromium 122px、WebKit 118px 偏移**，与原生偏差吻合。失败 trace 保留于 `/tmp/fast-file-m2-host-before-repeat`；这是稳定的组件/Host 复现，不依赖验收 GUI 状态。

根因在 `BlockMap.anchor()`：视口顶部位于段落之间的 12px margin 空白时，旧逻辑返回 `id=null`，只保留全文比例。切回时下方图片尚未解码，总预览高度暂时变小，于是 `restore` 用旧比例乘以较短全文高度，将 1300px 恢复到约 1180px。之后图片加载时保持的已是错误位置。顶部前方段落几何没有变化，不能解释为合法重排，更不能通过放宽 32px 验收阈值处理。Host 的捕获、切换和 staging/commit 行为正常，本次不修改 Host。

实现只修改 `src/renderers/markdown/block-map.ts`：将空白区表示为两个稳定块边界间的虚拟区间，使用现有 `RatioAnchor.id` 记录 `ff-md-gap:<前块ID>:<后块ID>`，ratio 表示该局部空白区内比例。头尾空白使用已有虚拟哨兵；恢复先解析邻块边界，只有邻块失效时才回退到附近源行/全文比例。普通块锚点格式保持原样，不更改 RendererAdapter、ViewState、Host/Store、原生会话 schema、资源或图表服务契约。现有 session 验证允许该内部 ID 字符串，单测通过真实 `parseViewState` 的 JSON 往返确认。历史 id=null 快照保留原比例回退，无法从其已丢失的信息反推独立预览局部位置；新 capture 会保存完整虚拟 gap 锚点。

新增 `tests/markdown/host-fixture.html` / `host-fixture.ts` 及布局回归：实际关闭同步，A 两栏设为 900/1300，B 源文设为 1800，再切回 A；分别覆盖最后意图来自预览、以及与 N03 相同的源文点击/只读 x 按键。回归在图片待解码与解码完成后都检查两栏。**独立 oracle**直接读取视口顶部前后两个段落的文本与 DOM 边界，先证明顶部确实处于空白区，再检查同一后续段落在视口中的偏移；不调用 BlockMap 计算期望值，不用 capture 自证。预览 scrollTop 和段落偏移均要求 ≤2 CSS px，源文仍精确为 900；没有修改 acceptance 测试或断言。

新增两项纯逻辑测试覆盖：独立双栏状态的实际 session JSON/schema 往返、远处图片引起的全文高度变化、邻块前方重排、头尾哨兵、邻块丢失与非法虚拟 ID 回退。此前 M2-F02 的高块收缩、立即接管，以及 F01 的 Markdown SVG 等回归本轮全部复跑。

| 最终执行 | 实际结果 |
| --- | --- |
| `npm run typecheck` | 退出码 0。 |
| `npx eslint src/renderers/markdown/block-map.ts tests/markdown/host-fixture.ts tests/markdown/layout.spec.ts tests/markdown/scroll.test.ts` | 退出码 0。 |
| `npx vitest run tests/markdown` | 3 文件，31/31 通过，204ms。 |
| `npx vitest run` | 27 文件，209/209 通过，1.03s。 |
| 修复后目标 Host 回归 `--grep 'real Host switches' --repeat-each=2` | 最初预览驱动版本 Chromium/WebKit 合计 4/4 通过，6.8s。 |
| `npx playwright test -c tests/markdown/playwright.config.ts --output=/tmp/fast-file-m2-position-full` | 最终包含预览/源文两种最近输入，Chromium/WebKit 各 20，40/40 通过，27.6s。 |
| `git diff --check` | 退出码 0。 |

修改范围只有上述 Markdown 块模型、模块内测试/fixture 与本文。没有启动 native、占用 root 的 4457、改 Host/acceptance/全局配置或阈值、重建验收 app、提交或 push。交付后冻结本轮 M2 文件，待原 reviewer 独立复查及 root 重建后再跑真实产品 N03；当前固定验收 app 仍是修复前 snapshot，不能把本轮 Playwright 结果写成原生验收已通过。

## 实际验收 N18：DOM 前的行内排版复杂度保护

根协调转交的原生 v2 `native-boundaries-v2.log` 显示 N16/N17 通过、N18 在 exact 50,000 行后打开 exact 5 MiB 单段文本时 execute/screenshot 超时。读取了 `test-results/acceptance/boundary-hang-session.json`，活动项确为 `max-bytes.md`。root 对卡住期间 WebContent 100% CPU / RSS 583632 KiB 的观察仅作为其转交证据；teardown 后进程表只证明该专用 app 已退出，不把后表写成挂起时采样，也没有声称发出了实际 SIGTERM。本轮未启动 native、共享 build 或用户 GUI。

隔离 headless 分阶段实测（本轮开发环境，非发布 P95）：50,000 行样本保留全文，Chromium/WebKit Worker 准备约 13/24ms、挂载约 13/23ms，心跳最大间隔约 28/29ms。病理 5 MiB 单段 Worker 约 61ms 即完成，但两浏览器 mount 开始后 10 秒内未返回；分离 DOM 探针确认主要瓶颈是预览单一巨型自动折行段落，不是空行行号。源文 no-wrap pre 单独可完成，但该极长单行的物理宽度触及浏览器约 33,554,432 CSS px 上限；不把它当作已实现完整极端横向虚拟化。尝试每 512 字符 inline-block 分段仍有约 793ms/1728ms 的预览主线程长任务，故没有将简单分节点方案冒充可取消排版。

按 root 授权选择最小可恢复保护，不做无限期虚拟化扩展，不改变 5 MiB/50,000 行的文件上限，也不按源文单行长度拒绝代码。新增 `src/renderers/markdown/layout-budget.ts`，在**默认 parser Worker 返回结果之前、DOMPurify/正文 DOM 挂载之前**检查自动折行的可见行内单元：

| 模型预算 | 精确阈值和计量 |
| --- | --- |
| 单个行内排版单元 | 最多 65,536 个 UTF-16 单元；Markdown inline token 的可见文本序列，跨 em/link 等格式标签累计，软/硬换行作为空白。 |
| 单元中连续无常见断点的文本 | 最多 8,192 个 UTF-16 单元；此保守模型在空白、零宽空格、ASCII 连字符或斜杠处重置，不宣称实现了完整 Unicode 换行算法。 |
| 原始被动 HTML | 在模块自己的去 URL 被动序列化输出上计量，行内格式不重置，块边界分开；不是在原始作者 HTML 上用正则做安全清理。 |

fenced/indented code 与被动 pre 是 no-wrap，不应用上述自动折行单元预算；131,072 字符单行 code 本轮逻辑/真实 DOM 均验证成功。资源 data URL / 链接目的地址不计为可见字形，仍沿用其独立字节/MIME/安全规则。普通 25,500 字符带连字符源行继续可读/可横滚。相反，空白和标签不能把同一段文字拆开以绕过总 inline 预算。该策略会保守拒绝部分浏览器实际上可排的长段落，需要 root 显式记录“渲染复杂度保护”的产品/实施口径；不能暗中把它解释为文件超过 5 MiB。

阈值依据：在约 420px 预览宽度，Chromium 的连续 x 文本 25,500 / 65,536 / 131,072 单元布局约 342 / 1082 / 2195ms；8,192 单元约 36ms，WebKit 约 2ms。65,536 个带普通断点的单元约 Chromium 3.2ms / WebKit 1ms。这里只给定样本的单次校准证据，不承诺所有字体/字符组合或目标 WKWebView 均小于 100ms。

超预算通过 Worker 返回 `MARKDOWN_LAYOUT_LIMIT` 和 `{ limit, actual }`，主线程转为同码 `ReaderFailure`（document scope，retryable=false，messageKey 为 `error.markdown_layout_limit`）。limit/actual 只含数字，不带正文。Worker 正常终止、read lease 仍由 Host 管理；无超预算阅读 DOM、无持续 loading。明确的外壳友好文案和正式 acceptance fixture/错误 oracle 由 root 接线，本模块没有改通用 UI、acceptance 或 spec。

建议 root 的 N18 分开验证：exact 5 MiB 正常块样本用 `# Bounded exact byte limit\n\n` 后接每段 `'word '.repeat(1000)+'\n\n'`，最后按剩余字节补有断点文本，保持精确 5,242,880 字节；病理样本仍使用原始 `# Byte limit\n` + 连续 x，预期为可恢复 MARKDOWN_LAYOUT_LIMIT，条目可关闭/切换。不能再以病理样本必须 mdReady 作为唯一容量 oracle，也不能删除对冻结/侧栏响应的检查。

模块内 `capacity-fixture` 使用实际 Worker/adapter，计时并提供独立关闭/切换按钮。回归验证 50,000 行与 exact 5 MiB 正常段落的完整 source textContent（无截断）、病理 5 MiB 在 prepare 返回明确错误且 DOM 数为 0、错误后正常长行可打开、关闭释放，以及在 mount 让出事件循环时通过按钮正常 click 中断并切到短文。为避免 Playwright 稳定性等待使快任务已结束，挂载中断测试在页面定时器首次观察到 mount 时派发普通控件 click，并验证实际记录到了 mount 被中断；没有伪称 OS 可信输入。

修复后另做 2 浏览器 × 5 样本测量，原始 JSON 在 `/tmp/fast-file-markdown-capacity-measurements.json`：

| 样本 | Chromium | WebKit |
| --- | --- | --- |
| 50,000 行 | ready，sourceLines=50000；mount 21.6ms，心跳最大 31.2ms。首次 Worker 冷模块约 357ms。 | ready，sourceLines=50000；prepare 22ms / mount 21ms，心跳最大 36ms。 |
| exact 5 MiB、2099 有界正常行 | ready，sourceUnits=5242880；prepare 101.5ms / mount 379.3ms，心跳最大 254.5ms。 | ready，sourceUnits=5242880；prepare 88ms / mount 605ms，心跳最大 259ms。 |
| 原始 exact 5 MiB 单段 | 约 38ms 确定 error；MARKDOWN_LAYOUT_LIMIT，limit=65536 / actual=5242867，无阅读 DOM。 | 约 57ms 确定同码 error、同 detail，无阅读 DOM。 |
| 131,072 字符 fenced code | ready，prepare 10.9ms / mount 5ms，保留全文和横滚。 | ready，prepare 12ms / mount 7ms，保留全文和横滚。 |
| 普通 25,500 字符带断点长行 | ready，prepare 11.4ms / mount 2.2ms，横滚宽度大于视口。 | ready，prepare 12ms / mount 4ms，横滚宽度大于视口。 |

这解决了病理样本无限阻塞和确定结果问题；exact 上限正常样本仍有约 255ms 主线程心跳间隔，不能写成常规交互性能预算或 WKWebView/发布性能已通过。完整极长单行虚拟化、超出浏览器物理宽度的字符定位仍未实现，也没有以静默截断解决。

## 实际验收 N12：末尾大纲导航跨源栏钳制和异步图表重排

M3 只读隔离复现确认：末尾第 24 个 sequence 通过大纲点击时，源栏滚动在末尾较早位置钳制，预览在 dot/flow 附近，最后块未进入视口；同步关闭对照可达。完整矩阵前 23 图的实际 SVG labels/解码不是此缺陷根因。只提升图表优先级不能解决预览滚动被同步拉回。

修复限定 M2 `adapter.ts`：`navigate()` 建立带 intent epoch 的逻辑 `{ blockId, sourceY }` 目标。同步或测量在导航保持期间按此目标分别定位两栏，不从被钳制的 source.scrollTop 反算预览。图片/图表/尺寸变化后继续应用同一目标；wheel/touch/pointer/导航键的新阅读意图先终止保持，restore/dispose 也清理，避免抢回用户位置。大纲 blockId 是 heading ID，因此按该标题源行到下一标题之间查找第一图表，调用其现有 `prioritize()`；迟到 attach 也能提升该目标。M3 接口、引擎与 Host 均不改。

新增 `navigation-host-fixture` 使用真实 RendererHost、默认 Markdown Worker、真实 M3 `createMarkdownDiagramService` 和原 24 样本矩阵，没有末尾补白。测试只点击 Host 路由的大纲按钮到 sequence；确认源栏确实已达 max、目标仍在预览视口且图片已解码、标题附近真实图表 handle 收到 priority。随后让前方块自然改变高度，确认仍保持目标；再在预览产生新阅读意图回到顶部、再次重排，确认不被旧导航抢回。同步开/关均覆盖，测试没有调用 scrollIntoView 或直接设置目标位置来代替大纲动作。

## 本次两项修复的最终回归与交接

| 执行 | 实际结果 |
| --- | --- |
| `npx vitest run tests/markdown` | 35/35 通过（原 31 项及新增 4 项复杂度边界/Worker 错误链路）。 |
| `npx vitest run` | 最终共享磁盘 28 文件，216/216 通过，1.11s。 |
| `npm run typecheck` | 退出码 0。 |
| `npx eslint src/renderers/markdown src/workers/markdown.worker.ts tests/markdown` | 退出码 0。 |
| `npx playwright test -c tests/markdown/playwright.config.ts --output=/tmp/fast-file-md-final-capacity-navigation` | Chromium/WebKit 各 24，48/48 通过，35.9s；含原 40 项及新增容量/真实 Host 导航 8 项。 |
| 原封不动运行 M3 `npx playwright test -c tests/diagrams/navigation-repro.config.ts --output=/tmp/fast-file-m2-eof-navigation-final` | 两浏览器 × 同步开/关，4/4 通过，19.5s；每项按实际大纲依次到达 24/24 图，最后 sequence 可见且已解码。 |
| `git diff --check` | 退出码 0。 |

开发中曾有一次 fixture 热重载导致上下文销毁、一次控件稳定性等待使挂载已完成但测试误称中断、一次新 Host fixture 误用旧 fixture 的 settle helper；均修正后完整重跑，上表只列最终结果。未把这些测试问题归咎产品或扩大超时。

当前修改仅在授权 Markdown/worker/tests 及本文。未运行 native、未修改 M3 复现/期望、Host、通用 UI、acceptance、spec、全局配置或共享 dist；所启本地服务均已停止。交 root 接明确错误文案/复杂度规格与 N18 分支 oracle，并重建后在稳定独占 GUI 中回归 N12/N18；headless 结果不代签目标 WKWebView 通过。M2 本次修改可作为合并/原 reviewer 复查检查点。

## M2-F03 小修：被动 HTML 实体按可见文本计入布局预算

读取独立 `review-m2.md` R4 的 M2-F03：`<div>` 中 2,000 个 `&` 被序列化成 `&amp;` 后误按 10,000 个单元计数，1,400 个双引号和跨 em 的相同正文也被误拒。先补回归确认旧版失败，再仅修改 `assertPassiveHTMLLayout` 的文本计数，并由 parser 注入已锁定 markdown-it 的 `utils.unescapeAll`。只对文本片段内匹配的实体引用调用该 decoder，解码一次后送入既有预算；不对整个文本执行 Markdown 反斜杠解转义，不递归解码双重编码，也不把解码后的 `<` 重新当作标签解析。raw HTML 清理、输出的安全转义、DOMPurify、HTML 模块和两个阈值均未改。

新增两项逻辑回归覆盖原始 ampersand、显式 named/decimal/hex 实体、原始双引号、十个 em 的原审查 oracle；解码后 8,192/65,536 单元边界及首个超限；编码空格、tab、连字符、斜杠、零宽空格的断点；双重编码不被当作空白断点、可见反斜杠不消失，以及 emoji 两个 UTF-16 单元。parser 的真实清理输出仍检查为 `&amp;` / `&quot;`，未为通过预算移除安全转义。

最终执行：`npx vitest run tests/markdown` **37/37 通过**（380ms）；全局 typecheck、三处修改文件的 ESLint 及 `git diff --check` 均退出 0。此为纯 Worker 计量小修，未重跑 native、未启动 GUI/本地服务或共享构建，也未重复整轮浏览器；此前 v3 native phase 通过是协调方提供的修复前 guard/导航运行结果，不能当作本小修已在 native 验证。源码再次冻结交 root 最后 build 及原 reviewer 复查。

## dispose 提前断开大型引用与 DOMPurify 诊断清理

2026-12-01 按 root 的只读审查建议做生命周期小修。原版本移除了 DOM、清空了节点 Map，但 adapter 仍直接持有 parsed、DOM 字段和块映射直到整体 GC；目前没有全局持续持有 disposed adapter 的证据，因此本次不标注为已证明的内存泄漏，也不声称已改善真实产品 RSS。root 正式 RSS 稳定期内仅编辑、读代码；收到其明确允许后才执行下列定向验证，未运行 GUI/native、共享 build 或新的 RSS 测量。

`dispose()` 在 abort 前安装同一个清理 Promise，保证 abort 回调同步重入时仍幂等。保留原清理回调及迟到资源的 `own()` 释放路径，提前清空 parsed、AuthorizedDocument、RenderContext、parser、全部 DOM 字段、块映射、标题位置和解码计数。清理闭包继续持有各自需要释放的对象，异步清理不依赖已清空的 adapter 字段。保留小型 ViewState 缓存，故 dispose 后同步 `capture()` 与 dispose 前最后一次 capture 一致；dispose 后 `getOutline()` 返回空数组。

同时将解析结果先接到局部变量，检查 generation/signal 存活后才写回 parsed，防止不响应取消的 parser 迟到返回而重新挂上全文。已 dispose 的实例再次 prepare 直接拒绝，不能重新保存输入/context。挂载中 current-heading 或 resource diagnostic 的同步回调可能触发 dispose，因此在其后检查存活；outline 发布前先保存 empty 布尔值，发布后确认仍存活才发 empty。迟到图片/链接/图表、字体就绪、观察器和帧回调的原存活守卫继续有效。

Markdown 唯一一处同步 `DOMPurify.sanitize()` 现用 `try/finally` 包围，成功和抛错都立即执行 `DOMPurify.removed.length = 0`。产品不读取该诊断数组；清理允许列表、策略参数、输出节点和资源契约均不变，不新增共享 wrapper，也未改 root 负责的 HTML/diagram 两处处理。

新增/扩展回归包含：保留已 dispose adapter 时大型所有者字段为空，capture 缓存保持、重复 dispose 返回同一个 Promise、再次 prepare 被拒绝、迟到 parser 不复活 outline；真实 DOM 取消后的迟到图片 lease 仍释放；正常 sanitize 仍剥除事件属性且 removed 为空，注入同步抛错后 removed 同样为空；分别在 current-heading、diagnostic、outline 同步回调中 dispose 后不访问释放字段、不追加后续事件。结构字段检查是确定的所有权检查，不代替 GC/RSS 断言。

| 本轮最终定向执行 | 实际结果 |
| --- | --- |
| `npx vitest run tests/markdown` | 3 文件，38/38 通过，591ms。 |
| `npm run typecheck` | 退出码 0。 |
| `npx eslint src/renderers/markdown/adapter.ts tests/markdown/lifecycle.test.ts tests/markdown/fixture.ts tests/markdown/layout.spec.ts` | 退出码 0。 |
| Markdown Playwright，grep `dispose is idempotent\|sanitizer diagnostic\|synchronous callbacks\|capture/restore supports\|real Host switches\|capacity guard refuses\|exact capacities\|malicious HTML` | Chromium/WebKit 各 9，18/18 通过，16.7s；输出 `/tmp/fast-file-md-disposal-final`。包括挂载中断、上限样本和真实 Host A→B→A。 |
| Markdown Playwright，grep `real Host EOF outline` | Chromium/WebKit 各 2，4/4 通过，7.3s；输出 `/tmp/fast-file-md-disposal-diagrams`。真实 M3 服务同步开/关、末尾导航/重排和最终 dispose。 |
| 授权修改文件 `git diff --check` | 退出码 0。 |

交接基线 HEAD 为 `58f04cb2ee16986cbf722edd964a10d3873a59cf`，工作区实际 SHA-256：

```text
a3cae58930e6132a5e6a83a6b39f3dac6b234d49cbde1f5262c74756c56f6d91  src/renderers/markdown/adapter.ts
08b97b1b5ac941b9cdc22723c8f97d683bb0a163a52719e9c12681059b2b9c67  tests/markdown/lifecycle.test.ts
04ed360aac8800152dc71ab0473f5e07ff3feef2943ffe824f965d4f06ba8dfe  tests/markdown/fixture.ts
b587bf42651ea8d8483409a21ee5a5b34fcf12f2e83c0b7bfdcd32c640c58970  tests/markdown/layout.spec.ts
```

限制与交接：外部不合作的 Promise 可以在其结束前继续持有局部闭包引用，当前只保证 adapter 的直接大引用更早释放、迟到返回不重新接回、对应 lease/handle 自行清理；不增加无法终止的服务取消保证。已 dispose 实例的大纲为空，仅保留捕获所需的小缓存；未改变有效生命周期内的 Host/RendererAdapter API。两次 headless 本地服务均随 Playwright 退出；本轮源码冻结交 root 统一新 candidate 构建及真实产品复测，不把这些定向 headless 结果写成 WKWebView/RSS 已通过。
