# M4：PDF 产品阅读器（P-01 / P-02）

日期：2026-11-30。实现范围是可接入 `RendererHost` 的 PDF 产品适配器及独立测试；没有修改产品入口、通用工具栏、NativeClient、package/锁文件、全局 Vite、spec 或 execution/review 记录。

## 交付与生命周期

- `src/renderers/pdf/adapter.ts` 导出 `createPdfAdapter(options?): PdfAdapter`，实现现有 `RendererAdapter` 的全部方法。页码、前后页、适宽、缩小/放大及 50%–200% 选择器均位于适配器顶部。
- `authorized-source.ts` 把 `AuthorizedDocument.readRange` 借给已有 `NativeRangeTransport`。初始读取 256 KiB；后续沿用现有 2 并发、每次 IPC ≤1 MiB、8 MiB LRU。没有整个文件的 JSON/base64 输入。`RangeSource.close()` 只取消自己的读取，不调用 Host 的 `resources.dispose()`、`AuthorizedRead.dispose()` 或 native end-read。
- `page-scheduler.ts` 保存最多 1000 页的尺寸/前缀高度索引，二分查页；首次用第一页估计其他尺寸，随后以一个后台读取任务渐进修正。修正、缩放和尺寸变化都按当前页/页内比例保持锚点。
- 只保留可见页及前后各最多两页的 canvas/text/link 层；页面渲染、文本和链接准备合计只有一个调度槽。离屏、缩放和 dispose 取消旧任务、监听及文本流，清零 canvas 并移除层。最小页占位与 viewport 元数据可以保留；PDF.js 自身 page proxy 的缓存通过 `cleanup()` 清除渲染内容，最终随 loading task 销毁。
- canvas 每页最多 8,000,000 像素，DPR ≤2，另限制单边 8192 像素；CSS 页面大小不随降采样改变。支持混合尺寸及旋转页。每页文本项上限 10,000，并预留整份活动阅读器的 50,000 DOM 节点预算；文字/链接层失败只降级该层，页面图像仍可读。
- mount 直接安排首屏，不以 IntersectionObserver 的可见回调作为就绪条件，适用于隐藏/inert 且有布局的 staging。restore 可重复及重叠调用，以最近意图为准；capture 同步读取当前坐标。短末页有必要的尾部空白以允许准确导航到该页顶部。
- prepare 和首屏 mount 各有 30 秒硬期限，失败返回 `PDF_TIMEOUT`。dispose 在任何阶段幂等，先取消页面任务/读取、observer 和 DOM，再最多等待 500 ms 的 PDF.js Terminate 确认，随后终止专属 worker 并撤销 Blob URL；不会等待一个失去响应的 worker 无限确认。迟到 RPC 有拒绝处理和代次/abort 检查。

## 大纲、目的地与链接

`outline.ts` 保留原生书签树、重复标题及稳定的树路径 ID。命名目标及 page ref 有解析缓存；支持 XYZ、Fit/FitB、FitH/FitBH、FitV/FitBV、FitR。`OutlineTarget.x/y` 是 PDF 用户坐标，定位使用实际 viewport 的裁剪、旋转转换，目的地里的缩放数值不覆盖读者选择的缩放。

无效目标保留条目并设 `target: null`，`getOutlineDisabledReason(id)` 返回说明。`getCurrentOutlineId()` 与 `onCurrentOutline` 返回不晚于当前页内位置的最近有效目标；多个条目具有同一目标时选择原树顺序第一个。尚未测量的坐标目标会在真实页面尺寸可用后加入当前位置计算。没有书签返回空数组，由 M1 现有大纲空状态显示“此 PDF 未提供大纲”。扫描件可显示，不生成 OCR 或推断大纲。

PDF.js 6.5.438 会把 URI、Launch、GoToR 及可恢复的 JavaScript URL 都归一成 `annotation.url`，仅检查最终 http(s) 不足以区分动作。因此 `worker-policy.ts` 从锁定的本地 `pdf.worker.mjs?raw` 构建专属模块 worker，在归一之前只接受 URI/GoTo。补丁点必须恰好出现一次，否则拒绝启动；依赖原有 Apache-2.0 许可头保留。没有文档字节进入 worker 源码。未修改 node_modules、预检 worker 或全局 worker 配置。禁用额外 renderer worker，CMap/标准字体/WASM 仅使用 `${BASE_URL}pdf/` 应用资源路径。

没有完整 viewer UI、表单执行、脚本管理器、附件或文件启动入口。链接层只创建内部目的地和通过协议校验的 http(s) 控件，没有 href 或直接浏览器导航；外链必须来自真实鼠标/键盘激活并经过显式注入回调。合成点击不产生外链意图。

## 给 M1 / M6 的共享接入点

以下内容需要协调方接入共享路径，本次没有修改它们。

1. 在产品 `RendererRegistry.registerLoader('pdf', ...)` 中动态加载 `src/renderers/pdf/adapter.ts` 并返回 `createPdfAdapter(options)`；其 CSS 已由模块导入。Host 继续独占 `AuthorizedRead`/native lease 的释放。
2. 注入外链意图，类型为 `(intent: PdfExternalLinkIntent, signal: AbortSignal) => void | Promise<void>`。intent 包含 `{ documentId, generation, readToken, url, event: MouseEvent | KeyboardEvent }`。统一路由须再次校验活动代次和 `event.isTrusted`，用当前已有 NativeClient 的 `registerLink(readToken, url)`、`issueLinkGesture(readToken, linkId)`、`openExternalLink(readToken, linkId, gestureId)` 流程登记/打开，在每次 await 后检查 signal。适配器不会自行调用 shell、window.open 或 opener。未注入时点击给出“外部链接需要应用提供链接路由服务”。
3. 注入 `onCurrentOutline(id, { documentId, generation })` 到通用大纲高亮逻辑。M6 负责按代次拒绝旧回调，折叠目标时高亮最近可见祖先。共享 RendererEvent 尚无当前大纲事件，本次没有扩展它。坏目标的现有 null target 与可选说明接口可直接使用。
4. 通用错误字典至少补充 `PDF_ENCRYPTED`（当前版本不支持加密 PDF，请重新选择文件）、`PAGE_LIMIT`（PDF 超过 1000 页）、`PDF_LOAD_FAILED`、`PDF_TIMEOUT`；`FORMAT_INVALID`/`FILE_TOO_LARGE` 继续使用共享文案。局部提示使用 `PDF_READ_FAILED`、`PDF_PAGE_FAILED`、`PDF_OUTLINE_FAILED`、`PDF_PAGE_SIZE_FAILED`、`PDF_TEXT_LIMIT`、`PDF_TEXT_FAILED`、`PDF_LINK_LIMIT`、`PDF_LINKS_FAILED`、`PDF_LINK_FAILED`、`PDF_NAVIGATION_FAILED`，适配器阅读区内已有中文说明。Host 继续提供重新加载/重新选择/关闭动作。
5. 全局 Vitest 的 test include 可由协调加入 `tests/pdf/**/*.test.ts`；未加入前使用本目录独立 config。全局 build/preflight 模式无需修改：本样本在 `tests/pdf/samples.ts` 中即时生成，不依赖 `dist/samples`，不会把样本加入产品入口。本目录 `/tmp` 构建只是独立测试产物。
6. 本适配器 worker 的源码作为 PDF 懒加载 JS chunk 的数据打包；已有预检 min worker、CMap、字体、WASM 路径继续保留。正式离线清单需覆盖产品 PDF chunk；CSP 需保留已有 `worker-src 'self' blob:`。

## 样本与已执行验证

`tests/pdf/samples.ts` 可重复生成：200 页约 10 MiB（嵌套、重复、坏书签，内部/URI/JS/Launch/GoToR 链接，混合尺寸和旋转页）、无书签文本、只有图像的扫描件、密码加密、1001 页；损坏输入与超过 100 MiB 的 metadata 边界由 fixture 单独提供。200 页样本把页面字典集中布局，避免“通过后部 page ref 遍历前置页面字典”本身读遍所有内容区间。真实 PDF 的结构可能要求 PDF.js 请求大量乃至全部区间；transport 分块与渲染层上限不等于整个 PDF.js 内存上限。

2026-11-30 本机执行：

| 命令/层级 | 结果与证据范围 |
| --- | --- |
| `npx tsc --project tests/pdf/tsconfig.json --noEmit --pretty false` | 通过，覆盖 PDF 产品模块、既有 PDF transport/probe、领域契约及 PDF 测试 |
| `npx vitest run --config tests/pdf/vitest.config.ts` | 5 文件、24 项通过：窗口/优先级/并发/释放、坐标/混合尺寸、像素/DPR/极端长宽、输入、目的地缓存/错误/重复目标、授权通道取消、prepare/密码/超限、超时与失去响应 worker 的销毁 |
| `npx vitest run tests/unit/range-transport.test.ts` | M0B 既有 4 项通过，含并发重复区间记账修复，未修改 transport/probe |
| `npx playwright test --config tests/pdf/playwright.config.ts` | Chromium + Playwright WebKit，共 10 项通过；真实 DOM/canvas/text layer 与本地专属 worker，mock 授权二进制 readRange |
| `npx vite build --config tests/pdf/build.config.ts` | Safari 16 目标的独立测试构建通过，产物在 `/tmp/fast-file-m4-dist`；fixture JS 约 2.74 MB、gzip 约 635 kB，CSS 约 3.2 kB；这不是正式应用体积或性能预算结果 |
| `PDF_TEST_PREVIEW=1 npx playwright test --config tests/pdf/playwright.config.ts` | 独立生产构建预览中 Chromium + Playwright WebKit 共 10 项通过，验证 minify/打包后的 worker 源码策略、Blob worker、本地资源与相同阅读交互 |

DOM 验证包含：隐藏 staging 首屏就绪，200 页样本首屏读取少于总大小三分之一、单次 ≤1 MiB，鼠标拖选可复制文本，跳到第 150 页后旧 canvas 被回收，50%/200%/适宽保持页内锚点，旋转文字框与页面边界，非法页码、前后页、重复及重叠 restore、窗口变宽/变窄、短末页、键盘内部/外链、合成外链拒绝、主动动作不出现为链接、扫描/加密/损坏/超限分支、prepare/mount 中取消、所有专属 worker/Blob URL/页面 canvas 释放。测试观察到的请求仅为本机应用资源及 Blob，没有 CDN/文档外部 URL 自动请求。

## 验证边界

- Playwright WebKit 是浏览器引擎集成测试，不能当成 macOS 产品 WKWebView、Tauri binary IPC、原生权限或系统复制/浏览器打开的验收。
- 协调消息告知 M0B 已在真实 WKWebView 验证 200 页 range、CJK/CMap、JPX/WASM；这里保留该来源说明，没有把预检结果记为本产品适配器的验收。
- 产品入口接入后的真实 WKWebView 首屏/文本选择/旋转/恢复/外链、CSP 下 Blob worker、CJK/CMap、JPX/WASM、100 MiB/1000 页实文件、20 文档循环 RSS、P95 首屏及发布包断网验收，仍由 M6/M7 执行。超过大小 metadata 的拒绝已测，不代表已做 100 MiB 内存压力测量。
- 全仓 `tsc --noEmit` 在本次并行编辑期间先后出现其他模块临时错误；最后一次观测为 `src/renderers/diagrams/service.ts:241` 的 TS2367。PDF 独立检查通过，没有跨所有权范围修复他人文件。全仓 `git diff --check` 的最后结果另有他人维护的 `.gitignore` 末尾空行提示，本次未修改该文件。

自查已修复：页顶小数取整回退页码、未编辑输入框 blur 重置位置、内部链接键盘事件被冒泡意图取消、重叠恢复覆盖、resize 取消旧渲染后的首屏等待、极端长宽 canvas 超预算、辅助文字/链接失败阻断可读页面、失去响应 worker 令销毁永久等待、全局文本测量缓存及迟到 RPC 的回收。没有修改 execution/review 记录。

## M4-F01 修复交付，待独立复查

2026-11-30 根据 `review-m4.md` 的 P2 发现修复实际适配器，未修改该独立审查报告。

- `outline.ts` 新增 `destinationHorizontalCoordinate`，使用 viewport 仿射矩阵的 PDF x/y 对屏幕 x 的分量判断指定轴。90°/270° 的 FitH/FitBH 即使 PDF x 为 null，也会应用由 PDF y 转换出的横向定位；旋转后的 PDF x-only 目标则保留未指定的屏幕横向位置。0°/180° 的 FitH 不额外重置 scrollLeft，FitV 仍按转换后的 x 定位。
- `adapter.ts` 的 navigate 使用转换后的横轴，setZoom 保存并恢复视区中心对应的页内横向坐标，受浏览器真实滚动边界钳制。既有 `ViewState` 的 kind/page/pageRatio/zoom 字段与 restore 契约保持不变，没有增加横向持久化字段。
- 原 200 页样本第 10 页的 `/Rotate 90`、MediaBox 和默认内容保持原样，原审查复现直接通过。另增加独立 270° 样本及回归，不以改动原复现样本替代实现修复。

新增的两个浏览器用例在修复前运行，两浏览器均失败（4/4）：旋转 FitH 的 scrollLeft 仍为 0；200%→175% 时视区中心页内坐标从 346.5 漂到 396。修复后新增用例 4/4 通过，验证 90°/270° 目标实际进入视区、未指定横轴不被重置，以及可达滚动范围内缩放前后的横向页坐标保持一致。

重新执行未改动的 `/tmp/fast-file-review-m4/coordinates.spec.mjs`：Chromium/WebKit 均通过。两个浏览器原目标 `{ page: 10, x: null, y: 732 }` 都得到 `scrollLeft=864`（最大值 864）、`destinationX=1104`、视区 `[0,1280]`，与显式 `{ x: 0, y: 732 }` 对照一致；页码 10、页内比例 0、200% 缩放均保留。

| 本次实际执行 | 结果 |
| --- | --- |
| PDF 独立 TypeScript 检查 | 通过 |
| `npx eslint src/renderers/pdf tests/pdf` | 通过 |
| PDF 独立 Vitest | 25/25 通过（原 24 项加 1 项 0°/90°/180°/270° 目的地轴映射） |
| 既有 range-transport Vitest | 4/4 通过 |
| 原独立审查临时复现 | 两浏览器 2/2 通过 |
| 开发模式 PDF Playwright 全量 | 两浏览器 14/14 通过，9.7 s |
| 独立 Safari 16 目标构建 | 通过，产物 `/tmp/fast-file-m4-dist` |
| 刚构建的生产预览 PDF Playwright 全量 | 两浏览器 14/14 通过，10.0 s |

本次没有新增 native/WKWebView、binary IPC、系统复制/外链或 RSS/P95 执行结果；上一节的集成验证边界仍然适用。

供复查的 SHA-256：

```text
f9c10daeca87bce2cc6693690fd5c359863d25fb810779be23e9b5d02ebbcc7f  src/renderers/pdf/adapter.ts
1fcc154494f80bfbc7036fff980e5c405a7d02d70866f6ef6cc5b626889d26b7  src/renderers/pdf/outline.ts
a0fd0e37b24b3abeb9272d99ab6da8a6d37b802f8cf4012ce5ca2948bae480b3  tests/pdf/outline.test.ts
d76d68f97f1d8ae3fad65b593414a84ca69dd41d5b504d5079059ec4d659bc6d  tests/pdf/reader.spec.ts
177adefcec48822e3f23a3cd25131202016d4b9fd4ff37262ad99b1d02087ae1  tests/pdf/fixture.ts
5d56f7a4617c25e8f7a753875a7cf569a78d6a646e75a1b48d8f681d492ac733  tests/pdf/samples.ts
```

## Terminate 超时后的字体／filter 清理补强（2026-12-01）

本轮补强响应独立审查提出的潜在缺口：锁定的 PDF.js `WorkerTransport.destroy()` 将 `fontLoader.clear()`、`filterFactory.destroy()` 放在 `Promise.all([...pageDestroy, Terminate]).then(success)` 分支；适配器原有 500 ms 宽限后终止 worker，并不能保证这个成功分支执行。该源码路径已核对；没有据此将 mixed 稳态约 1.13 GB 的 RSS 归因为泄漏，也没有声明本补强降低了 RSS。

### 方案与隔离边界

- 新增 `src/renderers/pdf/dom-resources.ts`。通过 `getDocument` 公开的 `ownerDocument` 参数传入每次加载独立的 facade，底层仍是当前 HTMLDocument，不创建 iframe，不修改 document/FontFaceSet 的全局方法。
- FontLoader 没有从 `PDFDocumentProxy` 公开提供的实例 getter，因此没有访问 `_transport`、`fontLoader`、私有字段或字体名前缀。facade 按实际 `FontFace` 对象记录本次加载经 `fonts.add()` 注册的字体，按实际 `<style>` 与 `CSSStyleSheet` 对象记录字体样式；字体与样式的清理不依赖 Terminate 回复。
- `adoptedStyleSheets` 仅处理锁定版 FontLoader 使用的公开 array.push／filtered-assignment 形式。清理赋值时重新读取真实集合，只移除本实例持有的 sheet；不会把过期快照覆盖到真实 document 上删除后来的其他实例样式。原实例清理晚于同文档新实例加载，也仅删除原实例的对象。
- 捕获 `PDFDocumentProxy.filterFactory` 的公开 getter 返回值，最终调用该实例的公开 `destroy()`。锁定版 `DOMFilterFactory.destroy()` 已核对可重复调用。捕获位于 loading promise 的 continuation，早于 `abortable` 丢弃迟到结果；scope 已关闭时收到的迟到 factory 立即清理。
- dispose 的 finally 在正常结束、500 ms 超时硬终止或 worker 清理抛错时都执行独立资源清理。同步 destroy 异常转入 allSettled，避免一个清理异常阻断其他资源释放。scope 关闭后忽略迟到字体／adopted sheet 注册；迟到创建的 fallback style 禁用并在当前栈后的微任务中移除。
- 不采用全局 fonts.clear、DOM 差集清扫、按 documentId／字体名前缀删除；不读取或释放 Host 的 native lease。候选失败只关闭候选 scope，retained 旧文仍持有自己的对象；旧实例最终释放不会清掉已提交的新实例。

### 本轮实际验证

在协调通知 RSS 采样结束并许可验证后执行。没有运行 GUI、native、生产预览或共享 build；未生成新的 candidate。

| 定向检查 | 实际结果 |
| --- | --- |
| `npx tsc --project tests/pdf/tsconfig.json --noEmit --pretty false` | 通过 |
| `npx eslint src/renderers/pdf tests/pdf` | 通过 |
| `npx vitest run --config tests/pdf/vitest.config.ts` | 6 文件、33/33 通过；新增对象所有权、同文档候选失败／新旧 scope 隔离、stale stylesheet assignment、迟到字体／style／factory、超时 finally 与清理异常分支 |
| `npx vitest run tests/unit/range-transport.test.ts` | 4/4 通过 |
| 开发模式 PDF Playwright 全量 | Chromium/WebKit 共 16/16 通过，最终重跑 13.4 s；包含实际 transfer-function PDF 的字体／filter 硬终止断言 |
| `npx playwright test --config tests/pdf/playwright.config.ts --grep 'hard termination'` | 两浏览器 2/2 通过；含真实 PDF.js 字体和 SVG transfer filter |

新增 `filtered` 样本以 PDF ExtGState `/TR` 的指数插值函数触发真实 `DOMFilterFactory` 创建 SVG filter，默认样本没有启用该分支。硬终止测试在 fixture 的 Worker.postMessage 中仅丢弃被标记 worker 的 `Terminate` 请求，确认 dispose 经过约 500 ms 宽限后完成；已加载字体和 filter 均先确认存在，再检查清理后不再注册／连接，专属 worker 与 Blob URL 计数归零。另在真实 DOM 验证同字体名但不同 FontFace 对象的两份 scope、style／adopted sheet／filter 的对象隔离以及已关闭 scope 的迟到注册，不把 mock 断言作为 native 权限或完整 Host 重载验收。

### 风险与仍待协调复测

- ownerDocument facade 依赖公开 DOM API，以及锁定 PDF.js 对这些公开 API 的调用形式；PDF.js 升级时须保留 FontFaceSet 和 adoptedStyleSheets 的定向回归。`<style>` fallback 的资源回收已测，旧平台完整 FontLoader fallback 渲染仍待真实 WKWebView 验证。
- filterFactory 的析构使用公开实例 API，底层私有缓存的清理仍由 PDF.js 自己负责；没有扫描或清理其他 PDF 的 filter。独立清理异常会被汇总，adapter 继续完成其他释放；本轮没有模拟浏览器拒绝所有 DOM 删除操作时的进程级恢复。
- 尚未验证打包后 CSP/Blob worker、真实 WKWebView、二进制 IPC、系统外链／复制、failed-reload 完整应用交互或新的 RSS/P95。交由协调统一生成 candidate 复测；33+4 单元测试及 headless DOM 结果不能据此证明 RSS 已解决。

本轮代码／测试 SHA-256：

```text
ca7fb8fcfba6aa7b14f2fff201b9e1c388ff8bec3ace24f5c2bc16d894bcb9d7  src/renderers/pdf/adapter.ts
5161777d7ae1104fcdcf8284c7fdc438b72781951074ed6a0292a03901ce8b33  src/renderers/pdf/dom-resources.ts
4cfabb034c7e330ea2392a5cb25212e92a772b16e29cfa64b64f9ab85c2610c0  tests/pdf/dom-resources.test.ts
285fda120e2430df3d5f8581814ed88e6dccc6e5f779d3201f7575045fc8c8d9  tests/pdf/lifecycle.test.ts
c5319a8f8660470601aedf0d9688a39f7e4ea27d79d8bedef6729163a852d9d0  tests/pdf/fixture.ts
40efbf4198b9ca51715571e3f2fd0885dcf1bf527fb6b0c9732da67158686379  tests/pdf/reader.spec.ts
407ad9d49a30d878e371dda1b02afd4e10128466c8b38bb7799543e9b5375484  tests/pdf/samples.ts
```
