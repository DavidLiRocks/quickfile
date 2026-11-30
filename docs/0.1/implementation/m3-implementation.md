# M3 图表产品集成交付

执行日期：2026-11-30。范围为 G-01–G-05 的 Markdown 图表产品模块、独立测试及本交付说明。M3 复用 M0 的四类引擎、真实模型计数和 SVG 策略，接入 M2 的现有 `MarkdownDiagramService`，不改 Markdown 映射、Host、原生、PDF/HTML、依赖或全局测试/构建配置。

## M1 接线入口

入口为 `src/renderers/diagrams/index.ts`。CSS 随服务模块导入。每个 RendererHost 持有一个 controller，每次激活仍创建新的 Markdown adapter：

```ts
import { createMarkdownAdapter } from './renderers/markdown';
import { createMarkdownDiagramService } from './renderers/diagrams';

const diagrams = createMarkdownDiagramService({ theme: 'system' });

function markdownFactory() {
  return createMarkdownAdapter({
    diagrams,
    resources: markdownResourceService, // M1 提供的真实授权资源服务
    onCurrentHeading: id => outlineUI.setCurrent(id),
  });
}

// 应用的显式主题选择可调用；跟随系统无需另接监听。
diagrams.setTheme('dark'); // 'light' | 'dark' | 'system'

// Host/应用最终释放时调用。切换文档由 M2 context.signal 和代次自动释放。
diagrams.dispose();
```

`markdownResourceService` 与 `outlineUI` 是调用方示意。controller 的 generation 使用既有 RendererHost 全局递增的激活代次；一个 controller 只管理一个活动文档。`attach` 同步返回 `{ dispose(), prioritize() }`，不等待模块、布局或图片解码；后续 Markdown 正文、大纲和 mount 不被整篇图表等待链阻塞。

公开导出：`createMarkdownDiagramService`、`MarkdownDiagramServiceController`、`MarkdownDiagramServiceOptions`、`DiagramServiceEvent`、`DiagramCommittedOutput`、`DiagramTheme`、`resolveDiagram`、`DiagramRoute`、`ENGINE_VERSIONS`、`DIAGRAM_CONFIG_VERSION`、`SVG_POLICY_VERSION`。`snapshot()` 提供队列/缓存/解码资源计数；可选 `onEvent` 提供带文档、代次、blockId、attempt 的状态与实际引擎耗时，回调异常不会影响阅读。引擎 factory seams 仅用于确定性生命周期测试，产品默认使用真实 M0 引擎。

## 可选实际输出观测

`MarkdownDiagramServiceOptions.onOutput?: (output: DiagramCommittedOutput) => void` 是同步只读回调，供专用验收前端直接核查实际 cleaned SVG；无需 fetch Blob、放宽 CSP 或增加原生权限。未传入时不创建观测快照、不维护历史、不改变调度/预算/解码/提交路径。

每次实际图片成功解码、写入查看器、最终节点预算接受并转为 ready 后，先重新检查 documentId/generation/attempt、取消 signal 和当前图片租约，再调用 `onOutput`。ready/onEvent 或 layout 通知中同步触发的取消也会阻止发布。缓存命中有同样的回调；预算失败、解码失败、离屏取消、旧代次/旧 attempt 和 dispose 后的迟到结果没有回调。回调抛出的同步异常被隔离，图表仍保持正常状态。

`DiagramCommittedOutput` 所有字段均为 readonly，运行时对象也 `Object.freeze`，只含原始值，不传出 DOM、Blob URL、资源能力或引擎模型：

```ts
{
  phase: 'committed';
  documentId: string; generation: number; blockId: string; attempt: number;
  engine: 'mermaid' | 'dot' | 'flow' | 'sequence'; theme: 'light' | 'dark';
  svg: string; width: number; height: number; // 与生成图片 Blob 完全相同的 cleaned SVG/固有尺寸
  decodedWidth: number; decodedHeight: number; // 实际 img 解码尺寸
  svgNodes: number; diagramType: string; cacheHit: boolean;
}
```

服务不额外保存这些快照，不提供第二套输出缓存。验收 probe 若保存 `svg`，须自行限定条数/字节并按当前 documentId/generation 过滤，在其 document scope 的 abort/dispose 中清空；过期快照是历史观测，不能表示图片仍在显示。controller 既有 `dispose()` 会释放 observer、图片、URL 与 SVG LRU；`snapshot()` 的 `blocks/images/decodedNodes/estimatedPixels/cacheBytes/cacheEntries` 可核查归零，不含调用方保存的快照内存。onOutput 不代替实际 img 解码/可见性验收。编译 flag、test-only probe 接线与 release 清 flag/无观测全局或 probe chunk 检查由根协调任务维护，本交付未修改这些路径。

本次观测接口交付已执行全局 TypeScript、图表范围 TypeScript、38/38 逻辑测试及 52/52 headless Chromium/WebKit 产品回归（各 26 项，38.4 秒，零跳过/零 flaky）。其中新增 6 项验证精确 cleaned SVG 与真实 Blob 一致、已解码/已连接图片、readonly/frozen 字段、缓存命中、回调抛错隔离、旧代次/attempt 不发布、ready 回调内取消不发布、文档预算拒绝，以及调用方随 scope 清空快照和服务资源归零。原有 46 项未传 onOutput，继续覆盖普通路径和三项 review 修复。未执行 GUI、native/CUA 或共享构建/dist，未修改 CSP/原生权限。

## 行为与容量

- 语言首词大小写不敏感，支持 mermaid、dot/graphviz、flow、sequence/sequence-diagram。flowchart 只按第一个有效语句的真实 Mermaid header 或 flowchart.js 声明识别；忽略前导空白/BOM/注释，不搜后文或字符串中的 `=>`。歧义、未标记和普通代码不猜测引擎。PlantUML/puml/D2/nomnoml 保留本地源码和明确说明。
- Registry 不限制 Mermaid 子类型；完整矩阵由现有引擎解析模型/计数，保留 C4、architecture-beta 与内置图标/外部图标说明。定义限制调用现有 `validateInput`，模型限制继续在真实引擎布局前执行。
- 全管线并发 1，待处理窗口最多 20，任意数量全文占位保持懒加载。只有可见块或用户显式优先目标可启动；导航目标优先，后台暂停。窗口重新扫描全文候选，不把 20 当作全文上限。取消后在底层操作收尾前保留工作槽。
- 每次重试、源码取消和主题失效推进 attempt。所有异步阶段检查 documentId、generation、signal、block 实例和 attempt；旧 attach 也不能覆盖更新代次。DOT 沿用 worker 的 3 秒 compute 硬超时；DOM 布局沿用 FrameEngine，dispose 是清理措施，不声称硬中断或独立线程。
- SVG 在产品输出边界再次清理、检查 2 MiB/10,000 节点，补全百分比 SVG 的固有尺寸，再作为 Blob 图片解码。解码节点、产品控件/源码节点和 modal 节点通过 M2 `reserveDecodedNodes` 共享文档 50,000 节点预算；拒绝后不创建图像。极端情况下连控件都无法容纳时只使用占位的单文本节点显示容量说明和源码。
- LRU 只存已清理 SVG 字符串，按 UTF-8 源字节最多 16 MiB；key 为精确源码 SHA-256、引擎/锁定版本、主题、固定配置和 SVG 清理策略版本。Blob/图片不存进缓存。可见图片及最多两张邻近图片保留解码租约，离屏保留高度与源文，可从缓存恢复或重渲染；释放时撤销 URL 并归还节点预算。记录固有尺寸和估计解码像素，不能把 SVG 源字节当作实际解码内存。
- 正文默认适宽，固定配色图始终使用中性白色图面；深浅主题作用于阅读控件和外壳，避免对 C4 等图强制反色。主题是缓存 key 的一部分，变化后逐块失效并重新通知 M2。当前 M0 FrameEngine 固定 default/simple 配色，M3 不通过作者配置或源码注入绕过安全键。
- 放大视图使用原有同一图片节点，保留原位高度，支持 50–200%、适窗、滚动、源码、Escape、焦点锁和归还触发按钮。源码仅为文本节点，图内标签不生成 HTML 标题，不进入正文大纲；无节点链接、回调、编辑、导出或远程服务。ready/源码/错误/主题替换均调用 M2 `layoutChanged()`。

## 验证入口与状态

独立配置不改全局 Vite/Playwright/Vitest：

```sh
npm run typecheck
npx vitest run -c tests/diagrams/vitest.config.ts
npx tsc --noEmit -p tests/diagrams/tsconfig.json
npx playwright test -c tests/diagrams/playwright.config.ts
```

初次集成交付复跑：全局 TypeScript 与独立图表范围 TypeScript 检查通过；独立逻辑测试 38/38 通过；同次全仓逻辑测试 179/179 通过（24 个测试文件，1.25 秒）。产品浏览器 36/36 通过，Chromium/WebKit 各 18 项，32.1 秒，零跳过、零 flaky。后续 review/观测接口回归见上节，不能把该初次全仓数量当作最新执行结果。

测试覆盖 24 个锁定语义样本的真实产品槽位、别名与歧义、普通代码、未知/暂缓/语法错误、真实模型超限、主动资源/安全配置、SVG 二次清理、输出/文档预算、64 块混合长文懒加载/回收、缓存与主题、同步 attach、晚到成功/错误、重试、放大/焦点、图片解码期间离屏取消、后台恢复，以及高图变短源码/错误后的 M2 章节锚点保持。680×520 窄窗用 10 张混合中文/emoji/长标签图验证适宽、中性底色、键盘源码和系统主题变化；仅正文 Reader 进入大纲。

浏览器完整 JSON 报告为 `/tmp/fast-file-m3-playwright-report.json`，内含逐图 parse/layout 与 SVG 节点时序附件及窄窗深色截图；失败 trace 目录为 `/tmp/fast-file-m3-playwright`。独立 `tests/diagrams/vite.config.ts` 关闭文件监听和 HMR，避免共享工作区变更导致运行中的夹具重载；没有修改全局配置。该报告的 parse/layout 字段不包含 runner/worker 模块和 WASM 首次加载，不代替完整首图总时延、内存或安装包预算。

本轮 24 样本单次 `layoutMs` 最大值：Chromium 52.1ms、Playwright WebKit 83ms。该值只描述这批最小样本，不能代替限额压力、输入延迟 P95 或目标 WKWebView 结果。截图已读取检查，窄窗深色控件与中性图面中的中文/emoji 可辨认、无覆盖。

自查修复了整批 attach 反复扫描形成的平方级调度、离屏回收中途撤销解码图片导致的伪错误、容量极限降级后主题变化误重启已释放查看器、已就绪图的历史导航优先级残留，以及适窗缩放和 range 步进取整不一致。同步返回 handle、generation/attempt 校验、每次内容变化后的布局通知和解码前节点预算均有实际产品用例覆盖。M2 高图收缩场景使用其已交付的锚点修复，未增设 before-layout 契约。

M0 证据见 `m0-preflight.md`（四类引擎与真实 WKWebView 预检、离线产物和约 2.31 MB 图表 gzip）；该证据不能替代 M3 服务/查看器的真实 WKWebView 验收。M0 首次 DOM 布局最大输入间隔 210ms 的记录也不能被解释为 DOM 硬中断或全部交互预算通过。M3 尚未执行目标 WKWebView 产品交互、安装包/进程内存/反复文档切换测量及完整 AC-49 发布性能验收。
