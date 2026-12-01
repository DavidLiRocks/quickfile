# M02-3A 文本预览内核接入契约

日期：2026-12-01；所有新产品入口独立于 Controller、磁盘保存与源文宿主。旧 RendererAdapter/PDF/fixtures 保留。

## 类型与工厂

`src/renderers/contracts.ts` 新增 `TextPreviewInput`、`TextPreviewAdapter`、`TextPreviewFactory`、`SourceViewport`。`TextSnapshot` 直接使用 `src/editor/buffers.ts` 已有不可变快照；`PreviewStamp` 使用 `src/formatters/contracts.ts` 全四字段。

```ts
interface SourceViewport {
  geometry(): {scrollTop:number; scrollLeft:number; clientHeight:number; scrollHeight:number; lineCount:number};
  lineToY(line:number): number;
  yToLine(y:number): number;
  scrollTo(y:number, x?:number): void;
  subscribe(listener:(event:'intent'|'scroll'|'layout')=>void):()=>void;
}
interface TextPreviewInput {
  readonly snapshot: TextSnapshot;
  readonly stamp: PreviewStamp;
  readonly resourceScopeToken: string;
  readonly sourceViewport?: SourceViewport;
  readonly formatting?: boolean;
  readonly wrap?: boolean;
}
interface TextPreviewAdapter {
  prepareText(input:TextPreviewInput, context:RenderContext):Promise<void>;
  mount(container:HTMLElement):Promise<void>;
  restore(state:ViewState):Promise<void>;
  capture():ViewState;
  getOutline():readonly OutlineItem[];
  navigate(target:OutlineTarget):Promise<void>;
  setInteractive?(enabled:boolean):void;
  dispose():Promise<void>;
}
type TextPreviewFactory = (kind:TextSnapshot['kind'], context:RenderContext)=>TextPreviewAdapter|Promise<TextPreviewAdapter>;
```

SourceViewport 行坐标为 **0-based 可带小数的逻辑行**，y 为源文滚动内容坐标（包含 CodeMirror padding/软换行）；lineCount 对应 EOF 行后的坐标。实现必须使用真实行几何，不能整篇比例。intent 只用于真实用户驱动（wheel、pointer、导航键），scroll 包含程序滚动，layout 代表宽度/换行/正文变化；订阅返回清理器。预览从不创建/销毁/更新 EditorHost；挂载准备期间不写 sourceViewport，提交后才开放同步。root 在 EditorHost 外包装该接口即可。

## TextPreviewHost

`src/app/text-preview-host.ts` 导出：

```ts
new TextPreviewHost({surface:RendererSurface, factory:TextPreviewFactory,
  onEvent:(event:TextPreviewHostEvent)=>void, debounceMs?:number});
activate(entry:DocumentEntry, generation:number, input:TextPreviewActivation):Promise<void>;
update(snapshot:TextSnapshot):Promise<void>; // 200ms 可取消防抖，取消的调用正常完成
reload(generation?:number):Promise<void>; // 当前快照立即重建，不读取磁盘
capture():ViewState|null;
navigate(target:OutlineTarget):Promise<void>;
clear(generation:number):Promise<void>;
dispose():Promise<void>;
isInteractive(documentId:string, generation:number):boolean;
```

`TextPreviewActivation = {snapshot,resources:ResourceScope,resourceScopeToken,sourceViewport?,formatting?,wrap?}`。generation 在 activate/clear 严格递增；reload 传参时也须递增。普通 update 不增加 generation，但每次产生唯一 requestId；四字段共同决定提交/事件效力。**resources 和 resourceScopeToken 是 caller 持有的独立 open_document_resources 权限**，绝不伪装内容 readToken。host 每次渲染创建子 scope 管理候选资源与图表；不销毁 caller 的父 scope。caller 应 await clear/dispose 后再关闭父 scope。普通编辑必须复用授权，不重读磁盘。

事件是 `{stamp:PreviewStamp}` 与以下联合：`pending {renderedRevision:number|null}`、`ready {outline}`、`failed {error,retainedBody,renderedRevision}`、`renderer {event:RendererEvent}`、`captured {viewState}`。stale = pending/failed 时 renderedRevision 与 requested stamp.bufferRevision 不同；即使同 revision 重试，旧 request 的 outline 也不可定位。旧正文可保留阅读，host.navigate/isInteractive 拒绝陈旧版本，旧异步事件不冒充新 revision。

工厂 `src/app/text-product-renderers.ts` 导出 `createTextProductRendererFactory({client, links?})`。client 仅需 resolveResource/readResource/registerLink/issueLinkGesture/resolveDocumentLink/openExternalLink；links 可注入 CommandRouter 提供的同型 native link facade；需要可信交互判断可通过 `interactive(context)` 和 `onLinkIntent()` 配置。无需引用 Controller。Markdown 只创建预览，HTML 处理当前 snapshot 的静态结果，text/code 使用虚拟只读 CodeMirror。格式化经 FormatterClient 真 worker，失败显示当前原文并发布带 stamp 的诊断，不改源文。

上述为先行接入契约；若实际导出需变化会及时修订并通知主线程。物理 IME、正式产物 P95/包体不以此契约或 fixture 冒充验收。

最终实现与验证见 `m02-3a-implementation.md`。工厂 options.links 额外接受 `(context:RenderContext)=>LinkClient`；其他冻结签名不变。本轮未增加 search，交接后由 M3B 接入可选能力。
