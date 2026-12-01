# M02-3B 预览检索与 PDF 工具接线契约

日期：2026-12-01。M3B 只写 `src/search/**`、`src/renderers/pdf/**`、旧 `src/app/renderer-host.ts` 的可选协议及 `tests/search/**`。文本/MD/HTML adapters、TextPreviewHost 和 renderers/contracts.ts 保持 M3A 所有。本文先于实现提交到共享目录，最终验证见 m02-3b-implementation.md。

## 产品接线（M2D / root）

- `src/search/contracts.ts` 导出 `PreviewSearchTarget`、`PreviewSearchResult`、`PreviewSearchQuery`。target 有 `stamp:PreviewStamp`（已有四字段）、`scope:'preview'|'pdf'`、`search(query,signal?)`、`navigate(result,index,signal?)`、`clear()`。query 是 `{text,caseSensitive,requestId}`，search result 带完整 stamp/scope/query/requestId、有限 matches、status、truncated 与 searchedUnits/totalUnits。navigate 返回 `{accepted:true}` 或 `{accepted:false,reason}`，旧 result 不可定位。
- `src/search/panel.ts` 导出 `PreviewFindPanel`。构造 `new PreviewFindPanel(parent:HTMLElement)`（通常 document.body）；`open(target,returnFocus?:HTMLElement|null)` 返回 void；`close()` 清理高亮/请求并恢复焦点；`dispose()`。自有浮动 DOM/CSS，明确“预览”/“PDF”、字面大小写开关、上下处、匹配数/截断/无文字状态，Esc 关闭。没有替换源文入口。
- 工作区 `actions.findPreview(id)`：检查当前 id，然后 `const target = textHost.getSearchTarget() ?? pdfHost.getSearchTarget(); if(target) panel.open(target)`；缺 target 显示能力不可用，不报成功。切文档/模式/快照时 root 应 `panel.close()`。target 自身另有 current/stamp 校验，关闭与否均不能定位旧正文。全屏 Cmd/Ctrl+F 同样调用此动作。
- 旧 `RendererHost` 新增 `getSearchTarget():PreviewSearchTarget|null`、`command(command:PdfCommand):Promise<PreviewNavigationResult>`、`getPreviewStatus():PdfPreviewStatus|null`、`subscribePreviewStatus(listener):()=>void`。仅对当前 committed 且 generation 与 host 请求一致的 adapter 转发；pending/reload 中旧正文返回不可用。无 optional capability 返回明确 unsupported。
- `PdfCommand` 在 `src/search/contracts.ts`：`{type:'previous-page'|'next-page'|'zoom-out'|'zoom-in'|'fit-width'}` 或 `{type:'go-to-page',page:number}`。`PdfPreviewStatus`：`{documentId,generation,page,pageCount}`。订阅收到 null 时清空工作区页状态；有值调用 workspace.setPreviewStatus，勿覆盖其他 pending/stale 状态。
- PDF adapter options 新增 `showControls?:boolean`（默认 true，legacy fixture 不变）及 `onStatus?`；产品 wrapper 创建时传 `{showControls:false}` 即隐藏旧内部定位栏。host optional commands 不需要改 contracts.ts 或 Controller。

## M3A 最小接口协作（禁止本线程并发写 adapters）

M3B 提供以下独立模块；M3A 在其拥有文件导入并增加可选 `getSearchTarget?():PreviewSearchTarget|null`：

1. Markdown：提交时 `createDomPreviewSearchTarget({root:previewBody,stamp:input.stamp,isCurrent:()=>interactive&&!disposed,signal:context.signal})`；在 setInteractive(false)/dispose 清理。索引只取已提交正文可见文本，模块排除工具、行号、hidden、图表源码/图表节点。调用方可传 `exclude` selector 加上其专属工具节点。
2. text/code：`createTextPreviewSearchTarget({text:当前实际阅读字符串,stamp,isCurrent,signal,navigate:(from,to)=>…真实 CodeMirror selection/decorations + scrollIntoView…,clear:()=>…清高亮…})`。索引当前 formatted 字符串；不能当源文偏移。每次新 preview adapter 生命周期单独创建。
3. HTML：M3B 提供 `src/search/html-protocol.ts` 的独立有限 SEARCH/SEARCH_RESULT/NAVIGATE_MATCH/CLEAR_SEARCH envelope validator 与 `src/search/html-bridge.ts` 的 iframe runner、`src/search/html-target.ts` 的父端 target。M3A 将 runner 从已授权本地 bridge entry 调用，并由 HtmlAdapter 为每个当前 iframe/token/generation/stamp 创建 target；不能扩大 sandbox/CSP。单独 channel 保持旧 HTML 消息 validator 和隔离回归原样。parent target 严格校验 source===iframe.contentWindow/token/generation/requestId/stamp/scope，超时/限额可见。
4. TextPreviewHost：仅在 currentBody(committed) 时返回 adapter.getSearchTarget?.()，未提交/陈旧返回 null；四字段相等验证由 host 保证。M3B 无权写此 host；需要 M3A 加接口或 root 释放后再写。

没有新磁盘接口。PDF 索引复用现有 AuthorizedRead/pdf.js 文档；全文搜索不挂全量 canvas。扫描件返回 no-text，不做 OCR。异步取消和限额是实际行为；失败/截断在面板中可见。

## 已释放接入与 lazy proxy（当前实际导出）

root 已于 M3A 检查点 `23bd9be` 后释放相关 adapters/host/contracts 的最小接入所有权给 M3B。现已直接接入 `TextPreviewHost.getSearchTarget()`；MD/HTML/text/code 均返回真实 target，不再需要 M3A 另写接口。`RendererRegistry.registerLoader` 的 getter 透传只在底层确有方法时暴露 optional capability，加载前/legacy/dispose 后为 undefined。`RendererHost` 暴露上文四个方法；M2D 可在构造 PDF host 后立即 `subscribePreviewStatus(status => ...)`，ready 后 `getSearchTarget()` 和 `command({type,...})`。接口名 `command`，没有额外 `forward` 对象。类型从 `src/search/contracts.ts` 导入。PDF 产品 wrapper 使用 `createPdfAdapter({showControls:false,...})`；其文件仍归 M2D，请由 M2D 传此选项。

## 并行集成检查发现（供 M2D/root）

12:18 的全仓 typecheck 已通过，search fixture 两处类型已修正。扩大运行 domain 回归时 `tests/domain/controller-window.test.ts` 3 项失败：其旧 host/shell doubles 缺新订阅/通知方法，initialize 落入 app-restore 的 RENDER_FAILED；其余 111 项（含 RendererHost）通过。Controller/tests doubles 归其他所有者，M3B 不修改。详见 `tests/search/evidence/domain-regression.txt`，请产品集成所有者收尾复查。

## F02-13 产品阅读版式（root 新增授权）

`markdown.css` 仅 `.ff-md-preview-only`：16px/1.7，预览水平32px（480px及以下容器16px），正文 max-width:800px 居中，段距.9em，代码/表格局部滚动；legacy 对照样式不改。text/code 的只读 CM 外壳内边距分别20px/16px，窄容器16px，行高1.6与虚拟化保留。PDF 外画布24px、页间16px，第一页初始scrollTop=0保留真实24px顶部留白，页内内容不变。新 `tests/search/search.spec.ts` 有宽/窄DOM几何断言；HTML原作者样式与安全限制原样保留。

## 最终验证状态补记

全仓 typecheck、领域114项已恢复通过；前述 Controller 测试替身并行失败不再存在。检索/版式12项单元、10项浏览器（两浏览器合计），原typed preview8、legacy MD52、HTML28、PDF16均通过，PDF/HTML/host单元分别33/32/8通过。`npm run lint` 的默认扫描会进入其他线程生成的 `tests/workspace/test-results/vite-cache/deps/*.js`，产生9846条第三方代码错误；本线程改动的目标源码lint通过。另已执行全仓源码lint、仅排除生成目录 `--ignore-pattern '**/test-results/**'`，结果记录在 tests/search/evidence/lint-source-all.txt。未改全局eslint配置或删除别人的缓存。最终报告见 m02-3b-implementation.md。


## RV02-SEARCH-001：HTML 绘制实现更新

公开 target/panel/host API 无变化。HTML bridge 不再给作者 body/html/head 添加overlay：`HtmlRangeHighlight` 使用 CSS Highlight+独立构造 stylesheet；不可用时仅回传最多200个viewport内有限rect，由父应用 `HtmlParentHighlight` 绘制。SEARCH_RESULT 的 navigate回执新增geometry；geometry更新按search/nav requestId、index及单调sequence校验。保留opaque/token/generation/完整stamp、频率/坐标/数目限额与旧桥协议。generic RangeHighlight继续仅供MD/PDF应用DOM，不再用于HTML。修复前指纹已冻结；后续报告与证据见 m02-3b-search-001-fix.md。需root独立复验后关闭审查项。

## RV02-PREVIEW-001：预览服务寿命（已冻结）

TextPreviewFactory 的原 callable 签名保留，新增可选 claimHost()/dispose()。createTextProductRendererFactory返回值须独占传给一个TextPreviewHost；第二个Host复用同一产品factory明确报TEXT_PREVIEW_FACTORY_ALREADY_OWNED。Host在构造时claim，clear/普通revision/切文档不销毁factory暖worker，最终dispose只释放服务一次。每个Host应各自调用createTextProductRendererFactory，不共享返回值。无hook的旧fixture工厂兼容。

TextLinePreview adapter借入factory独占的formatter，仅取消自身任务signal；完成任务跨revision复用worker，活跃取消/3秒超时保持真实terminate。无参数createTextLinePreview仍自持并释放client。格式化仍200ms防抖、完整stamp，源CAS不变。formatter/client.ts未修改。JS/JSX标准语法改为锁定Prettier内置Acorn+同estree printer，带位置的语法解析拒绝才回退原Babel，其他语言保持原能力。

最终作者24组×20事务480/480实际ready，全部浏览器诊断P95≤500ms；root已独立复验isolated hosts、40项parser及最终160次timing并关闭代码缺陷，不继承最终安装WK/RSS门槛。报告rv02-preview-001.md，完整原始样本/中间失败/最终指纹在tests/search/evidence/rv02-preview-001。生产五文件冻结；最终worker测试1497已释放，无需改产品接线。
