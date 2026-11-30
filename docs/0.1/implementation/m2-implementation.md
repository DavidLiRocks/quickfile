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
