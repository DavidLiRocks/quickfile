# M02-3A 预览内核实施与交接

日期：2026-12-01（Asia/Shanghai）。范围：T03-01–04、T03-07 的独立内核；不宣称 Controller/工具栏/保存离开 UI、产品检索或完整 0.2 验收完成。共享 checkout `codex/0.2-experience`；本线程没有 commit/push/rebase，没有编辑 Controller/main/product-renderers/renderer-host/UI/style/domain/editor/native/Rust/package。

## 已实现

- `src/renderers/contracts.ts`：typed `TextPreviewAdapter.prepareText`、`TextPreviewInput`、`TextPreviewFactory`、外部 `SourceViewport`。直接消费 BufferStore 已有的 `TextSnapshot`，PDF 的 `RendererAdapter.prepare(AuthorizedDocument)` 保持原样。
- `src/app/text-preview-host.ts`：activate/update/reload/capture/navigate/clear/dispose/isInteractive；默认 200 ms 可取消防抖。每次输入以 documentId、rendererGeneration、bufferRevision、唯一 requestId 全四字段校验 prepare/mount/restore/commit 和发布；切文档/过期任务清理、迟到工厂分配自释放、相同 revision 的不同 request 互相废止。候选隐藏准备后同步提交；同文档失败保留旧正文。pending/failed 事件明确 requested stamp 与 renderedRevision；旧大纲定位/旧 renderer 事件失效。
- 每次候选拥有子 ResourceScope；父 scope 与真实 open_document_resources 授权由调用方持有，普通编辑不重开磁盘内容。clear/dispose 不擅自关闭父授权。显式 `ResourceAuthority = AuthorizedDocument | {documentId,resourceScopeToken}` 和 `resourceAuthorityToken` 兼容旧 service；从未生成假 AuthorizedDocument、内容 readToken 或 readRange。
- `src/app/text-product-renderers.ts`：Markdown、HTML、text/code 正式按需工厂；可注入 CommandRouter link facade、交互判断、link intent 和本地文档采用回调。Markdown 图表服务逐候选拥有并随取消释放，迟到图表只能作用于原候选 DOM；完整 stamp 在 host 发布边界校验。
- Markdown 的 prepareText/mount 只创建预览，没有旧源文、控制行、分隔线。原 prepare/fixtures 路径及 M1B 中线交付保持。BlockMap 新增可选真实 lineToY，把非重叠逻辑源块映射到外部 EditorHost 的 padding/软换行像素；沿用间隙插值、ResizeObserver、LayoutAnchor、双向输入驱动、导航/图表重测。外部 source 驱动时，不用旧绝对像素覆盖 CodeMirror 自己的阅读锚点；准备/陈旧期不移动源文。普通 update 不创建/销毁源文 EditorHost。
- HTML 从当前逻辑 snapshot 编码后走原 AST/清理/资源重写/opaque iframe/nonce bridge；保持原隔离消息协议。删除注入 body margin/background/color、img max-width、missing-image 最小尺寸等作者版式覆盖；不扩大 CSP/sandbox。
- `src/renderers/text-preview.ts`：独立只读 CodeMirror 预览、虚拟行和按需语言高亮。格式化结果仅进入预览 state；语法/引擎失败显示当前原文并由 host 发布所属 revision 诊断。仅当实际阅读字符串与源文相同才允许逻辑行联动，格式化改变阅读字符串后不伪造偏移映射。
- 复用既有通过预检的 FormatterClient 真 worker 与正式 engine：JSON/XML、JS/JSX/TS/TSX/CSS、Ruff WASM Python、gofmt WASM Go 和 HTML 共 10 类，本轮无需修改 formatter/package。取消真实终止 worker；预览不调用 BufferStore 修改/保存入口。

## 接入与所有权

精确调用保持 `m02-3a-contracts.md`。工厂最终 `links` 同时接受 LinkClient 或 `(context:RenderContext)=>LinkClient`，便于逐 run 注入 CommandRouter facade。`onLinkIntent`、`interactive`、`openDocument` 可选。

父 scope 由 caller 在 await host.clear/dispose 后 dispose/closeResources；仅调用 update 不关闭它。父 scope.resolve 的缓存资源在父 scope 的预算/生命周期内存活。surface 提交后须使候选 div 高度占满根（现有 `.renderer-mount>div` 已满足；新工作区采用相同约束）。

pending/failed 的 requested stamp 与 renderedRevision 是 UI stale 提示数据；本模块禁止旧 outline 定位。可见角标/诊断浮层由产品工作区所有者接线。改变 formatting/wrap 等环境选项时使用新的 activate generation，普通 update 只替换快照。

本轮未扩展 search。M3B 的 `m02-3b-contracts.md` 已读；完成本交接后，可由 root 将 contracts/TextPreviewHost/MD/HTML/text adapters 所有权交给 M3B，一次接入 getSearchTarget 和独立检索模块，避免并发写入。

## 验证

- `npx tsc --noEmit -p tests/preview/tsconfig.json`：通过；专属范围包含正式工厂/host、MD/HTML/text 和其真实传递依赖。
- `npm run typecheck`：实施前段已通过多轮；后段共享树出现 M2D 的 editing-runtime/reading-workspace、product-editing fixture 及 system-open 测试尚未接合的错误。没有绕过或修改这些其他所有者文件。全局最终检查由 root 合并阶段负责。
- `npm run lint`：通过多轮；本轮文件及 tests/preview 的最终 scoped ESLint 也通过。
- `npx vitest run --config tests/preview/vitest.config.ts`：8/8。含完整 stamp/同 revision supersession、200 ms/cancel、迟到对象释放、父 scope 所有权、失败 stale 导航禁用、genuine resource token、HTML 精确当前快照。
- `npm run test:frontend`：98/98 editor/formatter 单测；`tests/html/vitest.config.ts`：32/32；`tests/domain/vitest.config.ts`：114/114（其中含旧 RendererHost）。
- `npx vite build --config tests/preview/vite.config.ts` 后 `FAST_FILE_PREVIEW_BUILT=1 npx playwright test --config tests/preview/playwright.config.ts`：Chromium/WebKit 共 8/8。真实 EditorHost/sourceViewport 的 Markdown 双向实际块边界误差 ≤32 px；不重建源文 EditorView；HTML unsaved revision、opaque/author-script 拒绝、作者 margin/color/img 最大宽、失败保留旧正文；50,000 行虚拟只读；9 语言 code+HTML 真实 worker/本地 WASM/parser 资产加载且源文/dirty/revision 不变、JSON 大整数仍精确。
- 原 `tests/html/playwright.config.ts`：Chromium/WebKit 28/28，覆盖资源重写、定位、staging、CSP/opaque/错误 bridge 消息等。
- 原 Markdown 开发服务器回归前轮 52/52；共享树施工期间重跑出现 2 次 Chromium dev 页面导航/初始化失败（没有滚动精度断言失败），保留原日志。为隔离 Vite HMR，新增专属 legacy-markdown build/preview config，测试脚本仍是原 `tests/markdown/layout.spec.ts`：最终 **52/52**，包含 ≤32 px、图片/图表晚到与缩小、EOF 导航、独立 gap 锚点恢复、取消/安全样本。
- `git diff --check`：本轮修改无空白错误。

原始结果见 `m02-3a-attachments/`。构建 fixture 的本地资产访问验证并不等于完整正式包断网/体积/时延验收。

## 未验证边界

未执行物理 IME、真实 WKWebView 手工操作、正式产物 P95/包体或真实原生保存/退出测试。本轮 Chromium/WebKit fixture 不替代这些验收。HTML stale 可见提示、源文工作区/工具栏与保存离开流程由其他线程集成；搜索移交 M3B。图表服务安全与生命周期保持已有边界，本轮不宣称新产品图表全量性能达标。
