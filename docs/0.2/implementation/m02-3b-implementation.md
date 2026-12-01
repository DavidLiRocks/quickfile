# M02-3B 预览检索、PDF 工具与阅读版式完成报告

后续修正：HTML初交付overlay的结构选择器副作用已按 RV02-SEARCH-001 修复，当前实现/新指纹/13项单元与16项浏览器证据见 [修复报告](./m02-3b-search-001-fix.md)。下列原始批次证据保留，不替代该后续修正。

日期：2026-12-01（Asia/Shanghai）。共享分支 `codex/0.2-experience`。接入基于 M3A 检查点 `23bd9be`，root 后续授权释放 contracts/TextPreviewHost/MD/HTML/text adapters、HTML runner 与 markdown.css 的必要接入片段，并授予 renderer-registry optional 透传。M3B 未 commit/push/rebase，未撤销任何他人改动；未修改 Controller/CommandRouter/main/ProductReader/EditingRuntime/ReadingWorkspace/原生代码/package。

## 已实现

- `src/search/contracts.ts` 统一 `PreviewSearchTarget/Query/Result`，完整文档/rendererGeneration/bufferRevision/render requestId 加独立 search requestId、scope 绑定；仅当前结果对象可定位。旧查询、取消、clear、切文档、同 revision 新 render request、待更新/失败保留旧正文均拒绝旧定位。host 单独取消 retained body 的搜索而不销毁仍可阅读的正文。
- 字面匹配支持大小写选项，保留 UTF-16 偏移；对正则元字符实际转义，Unicode 大小写不用会改变长度的整串 lowerCase。32KiB 分片让出，查询最多1024字符、结果最多5000、文字最多5Mi字符、DOM最多50000节点；达到限额明确显示结果不完整。
- `PreviewFindPanel` 为独立固定浮层，标注“预览”或“PDF”，有上下处、当前序号/匹配数、大小写、Esc清理/焦点恢复。关闭中止搜索/导航并清除高亮；失败、无文字、不可见命中、版本过期均有明确状态；没有源文替换入口。
- Markdown 只索引已提交正文可见文本；支持跨 inline 文本节点，排除工具、行号、hidden/inert/aria-hidden、图表/图表源码。索引分批且缓存；正文变化失效，应用自身高亮覆盖层不会使索引失效。定位采用 Range 的真实 client rect，独立 pointer-events:none 覆盖层；无 mark 包裹。
- text/code 对当前真实阅读字符串（含格式化结果）搜索，定位只操作只读 CodeMirror 的 decoration/scroll effect；长文仍虚拟挂载。不使用预览偏移更改源文。
- HTML 新独立 `ff-preview-search` channel，仅 SEARCH/SEARCH_RESULT/NAVIGATE_MATCH/CLEAR_SEARCH。父端与 iframe 双向严格 schema、source、token、generation、完整stamp、wire requestId/操作类型、数量与频率限额校验；wire ID 独立生成，重复外部 requestId 不复用旧回复。取消/超时会向 iframe clear 实际任务；父端未就绪/超时不报成功。frame只回计数与导航状态，不导出正文/DOM。runner复用原nonce外部本地脚本；原 product-protocol、CSP、sandbox、资源/链接权限未扩大。覆盖层 inline important 属性抵抗作者 CSS 的点击覆盖，作者文字节点不改。
- PDF 复用原 AuthorizedRead/pdf.js 文档，逐页 getTextContent 建文本索引，缓存文字项位置，跨 item 命中包含 page/textItem/offset/endTextItem/endOffset。检索不调用 render，不挂全部 canvas/text layer；串行提取、逐页让出、可取消、每页10000 items/总1000页/总文字与结果限额。扫描件返回 no-text 并说明不支持OCR。导航先仅调度目标页，然后对已渲染文字层 Range 高亮；旋转页按真实范围定位，页码状态保持目标页边界。索引文字项映射采用二分查找，避免密集文字项×命中数线性扫描。
- PDF 真实 `command({type})`：previous-page/next-page/zoom-out/zoom-in/fit-width/go-to-page；非法页码和缩放/页边界明确拒绝。上报 `PdfPreviewStatus` 及可清理订阅。`showControls:false` 隐藏旧内部栏，默认保留 legacy fixture；产品 wrapper 已由 M2D 接线。
- `RendererRegistry` 使用可选方法 getter，在底层确实存在方法时才透传并保留 this；加载前、legacy缺失及dispose后为undefined。旧 RendererHost 提供 getSearchTarget/command/getPreviewStatus/subscribePreviewStatus；TextPreviewHost提供四字段校验后的 getSearchTarget。

接线接口与调用示例参见 [m02-3b-contracts.md](./m02-3b-contracts.md)。M2D已通过 ProductReader/EditingRuntime 接入工作区与全屏查找，相关文件仍归M2D，本报告不把独立fixture当成正式原生产物验收。

## F02-13 版式

产品 `.ff-md-preview-only` 使用16px、1.7行高，阅读区水平32px/窄容器16px，正文最大宽800px居中，段距.9em，宽表格/代码局部滚动。legacy Markdown 对照样式维持原值；新旧源行同步几何回归均通过。text/code只读CM外壳分别20px/16px，窄容器16px、行高1.6，长代码行仅局部横向滚动。PDF页面外画布24px、页间16px，首次第一页实际可见顶部留白24px，未改页内内容。HTML沿用作者边距/尺寸/配色。

`tests/search/search.spec.ts` 实测宽/窄容器 padding、16px字号/27.2px行高、800px居中正文、14.4px段距、局部overflow、应用无横向溢出，以及PDF真实首屏24px留白和16px页间距。

## 验证与证据

全部专属证据在 `tests/search/evidence/`。最终代码输入逐文件 SHA-256 与聚合指纹在 `source-fingerprint.json`：

`28e64f4e9430eb75e5d6178210220cf2356ba2af6727a0c0daab5d968171428c`

指纹包括相关产品源码与 tests/search 配置/fixture，排除报告/输出以避免循环哈希；共享树还有其他线程修改，HEAD仅作为上下文，不替代工作树指纹。

| 检查 | 结果 | 证据 |
| --- | --- | --- |
| 搜索单元（字面/Unicode/取消/身份/限额/PDF映射/HTML伪造与超时/legacy代理） | 12通过 | unit-final.txt |
| 新搜索与版式浏览器 | Chromium5 + WebKit5，共10通过 | browser-final.txt |
| M3A typed preview（含真实SourceViewport≤32px、全部离线格式化语言） | Chromium4 + WebKit4，共8通过 | preview-regression-built.txt |
| legacy Markdown（源/预览同步、图片/图表重排、容量/取消/host） | Chromium26 + WebKit26，共52通过 | markdown-regression-built.txt |
| 原HTML隔离/资源/样式协议 | Chromium14 + WebKit14，共28通过 | html-regression-built.txt |
| 原PDF范围读取/选择/导航/生命周期 | Chromium8 + WebKit8，共16通过 | pdf-regression-built.txt |
| 领域回归 | 114通过 | domain-regression-final.txt |
| TextPreviewHost回归 | 8通过 | host-regression.txt |
| PDF单元回归 | 33通过 | pdf-unit-regression.txt |
| HTML单元回归 | 32通过 | html-unit-regression.txt |
| 全仓typecheck | 通过 | typecheck-final.txt |
| 本线程源码/tests专属lint | 通过 | lint-final.txt |
| 全仓源码lint（仅排除生成test-results） | 通过 | lint-source-all.txt |

复跑命令：

```sh
npx vitest run --config tests/search/vitest.config.ts
npx playwright test --config tests/search/playwright.config.ts
npx vite build --config tests/preview/vite.config.ts --outDir /tmp/fast-file-m02-preview-m3b
npx playwright test --config tests/search/preview-regression.config.ts
npx vite build --config tests/search/markdown-build.config.ts
npx playwright test --config tests/search/markdown-regression-built.config.ts
npx vite build --config tests/html/build.config.ts --outDir /tmp/fast-file-m02-html-m3b
npx playwright test --config tests/search/html-regression-built.config.ts
npx vite build --config tests/pdf/build.config.ts --outDir /tmp/fast-file-m02-pdf-m3b
npx playwright test --config tests/search/pdf-regression-built.config.ts
npm run typecheck
npx eslint src tests '*.config.ts' --ignore-pattern '**/test-results/**'
```

保留了开发态初跑原始失败：Vite依赖预构建/HMR导致execution context destroyed、容量fixture一次WebKit时序超时、并行Controller旧double曾失败而最终114全过。采用固定构建产物、冻结源码后原8/52/28/16完整通过。原typed preview的离线白名单锁定1463、PDF请求白名单锁定1434；专属回归配置最终保留这些端口，换端口产生的白名单失败也保留在 *port-mismatch.txt，未放宽测试安全断言。

默认 `npm run lint` 未通过：它扫入其他线程生成的 `tests/workspace/test-results/vite-cache/deps/*.js`，共9846条第三方代码错误（见lint-all.txt）；排除生成目录的全仓源码lint与本线程目标源码lint均通过。M3B未修改全局eslint配置或删除他人缓存。

## 真实边界

PDF.js 的单次 getTextContent RPC 没有 per-call AbortSignal；取消会立即结束调用方等待、停止后续页并丢弃晚结果，但已经发出的一个串行RPC可能完成后才释放。重复查询共享该次提取，不以Promise.race声称终止PDF worker。销毁仍走原PDF任务/worker释放流程。无OCR。

HTML静态正文重新布局时Range覆盖层会重测；正文DOM变更会废止索引/旧结果。达到容量/文字层不可用/桥超时明确呈现有限或失败，不把0结果当成功覆盖故障。

本轮未做正式原生WKWebView实机键盘/IME、真实大型PDF语料性能分位数、macOS系统全屏与产品窗口端到端验收或最终包体测量。浏览器WebKit与fixture证据不替代这些。由root基于最终代码继续独立review。
