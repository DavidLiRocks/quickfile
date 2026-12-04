# 05 实时预览、格式化、高亮与检索

对齐日期：2026-12-02。实际类型见 `src/renderers/contracts.ts`、`src/editor/buffers.ts` 和 `src/formatters/contracts.ts`；当前证据见实现现状（历史开发记录已归档）。

## 1. 输入契约与职责分离

PDF 继续采用 AuthorizedDocument 的范围读取。Markdown、HTML、泛文本、代码改从不可变文本快照输入，不通过伪造原生 readToken 或先写盘实现草稿预览。

```ts
interface TextSnapshot {
  documentId: string;
  bufferRevision: number;
  kind: 'markdown' | 'html' | 'text' | 'code';
  language: FormatLanguage | null;
  text: string;                   // 已解码的逻辑文本，不含 BOM
}

interface PreviewStamp {
  documentId: string;
  rendererGeneration: number;     // 活动文档/视图/主题等渲染环境变化
  bufferRevision: number;
  requestId: string;              // 同版本不同任务也可区分
}

interface TextPreviewInput {
  snapshot: TextSnapshot;
  stamp: PreviewStamp;
  resourceScopeToken: string;
  sourceViewport?: SourceViewport;
  formatting?: boolean;
  wrap?: boolean;
}
```

PDF 由 RendererHost 管理，文本由 TextPreviewHost 管理并调用独立的 TextPreviewAdapter.prepareText。`activate(entry,generation,{snapshot,resources,resourceScopeToken,sourceViewport?,formatting?,wrap?})` 接受父资源授权；`update(snapshot)` 防抖，`reload(generation?)` 只重建预览、不读磁盘。父 resources 由 Runtime 持有，host 每轮只管理子 scope；必须先 await clear/dispose，再关闭父授权。

EditorHost、通用操作工具栏和双栏分隔线由工作区统一维护；Markdown adapter 退出只读源文与外壳控制行的所有权，只管理 Markdown 预览与块映射。原只读源行滚动适配替换为 EditorHost 暴露的逻辑行坐标接口。

## 2. 实时流水线与提交规则

```mermaid
flowchart TB
    Edit["编辑/撤销事务"] --> Revision["bufferRevision 递增"]
    Revision --> Debounce["200 ms 防抖；IME 提交后启动"]
    Debounce --> Route{"类型能力路由"}
    Route --> MD["Markdown worker / 块映射 / 图表定义"]
    Route --> HTML["HTML 静态清理 / 受限本地应用壳"]
    Route --> Text["泛文本行模型"]
    Route --> Code["格式化临时结果 / 高亮行模型"]
    MD --> Check["校验完整 PreviewStamp"]
    HTML --> Check
    Text --> Check
    Code --> Check
    Check -->|"仍为当前版本"| Stage["受限准备与挂载 / 保持锚点"]
    Check -->|"已过期"| Drop["丢弃并释放资源"]
    Stage --> Commit["提交正文 + 大纲 + 当前诊断"]
    Commit --> Diagrams["可见图表异步调度；再次核对版本"]
```

- 每次新输入替换待处理快照；较旧任务取消。高亮/格式化 worker 只保留最新待处理项，不能把快速输入排成越来越长的队列。
- 已准备结果在挂载前、挂载后提交前均验证 stamp；准备中的 DOM inert 且不抢焦点。替换后释放旧结果；若在取消后分配新资源，仍须自释放。
- 普通正文在 200 ms 内触发更新，最终正文 P95 ≤ 500 ms；图表完成另记。UI 不为等待图表推迟大纲与正常文字提交。
- Markdown 修改后重建非重叠源行块映射，并与 EditorHost 的真实小数逻辑行坐标对齐，包含 padding、软换行和 EOF；延续双向驱动、间隙插值、重测及 ≤32 px 验收精度。preview 模式隐藏源文不提供有效几何，不能驱动预览滚动；新文档从文首开始，显式大纲目标保持到用户阅读意图释放。
- 同文档新预览合并旧阅读锚点与最新工作区 mode/wrap/split 等偏好，不能用准备时旧值覆盖用户操作。提交保持已挂载候选 DOM 的位置，避免重新插入使 HTML/Markdown 回到旧滚动点。
- 图表缓存键至少包含源内容、引擎/版本、主题与配置；修改一块可复用未变块，但每个结果仍校验当前文档、块和 revision。保留原并发 1、附近 20 张调度窗口及块级失败。
- 大纲与诊断带所属 revision。HTML 失败而保留旧预览时，记录 renderedRevision 与 requestedRevision，在预览角落用不占布局的状态标记及异常 icon 表达“预览尚未更新”；不能继续使用旧标题执行当前源文定位。
- 代码语法错误时展示当前原样高亮或纯文本，不保留旧格式化结果冒充最新。泛文本布局超复杂时降级不折行，源文仍可用。

## 3. 格式化与高亮引擎选择

| 类型 | 当前引擎 | 约束与验证方法 |
| --- | --- | --- |
| JSON | 保留词法 token 与原数值字面量的严格 JSON 格式化器；CodeMirror/独立语法高亮 | 不经 JS Number 反序列化，不重排键；覆盖大整数、指数、转义、重复键与无效语法 |
| XML | 保留源位置的 XML tokenizer/parser + 空白敏感格式化器 | saxes 验证；raw slice 保留声明/CDATA/注释/属性；不解析外部实体或 DTD |
| JS/JSX/TS/TSX/CSS | Prettier 3.10.1 standalone；JS/JSX 优先 Acorn，特定 SyntaxError+loc 才回退 Babel；其余按锁定 parser/plugin | 锁定 parser、配置和版本；不读取目录配置/插件；不执行用户模块或 CSS 资源 |
| HTML | parse5校验的空白敏感格式化，仅安全开标签属性排版 | 保留 pre/textarea/script/style 与正文文本；不能可靠保护的结构明确不格式化 |
| Python | Ruff WASM `@astral-sh/ruff-wasm-web@0.17.6`，target py313 | 本地worker内加载固定资产；不使用用户Python、不读外部配置、不执行源文 |
| Go | `@wasm-fmt/gofmt@0.7.3` WASM，Go 1.25.5格式化实现 | gofmt等价；不运行goimports/构建/模块下载；Go/TinyGo/LLVM许可随包 |
| 泛文本 | 行模型 + 保留空白文本显示，不提供语义格式化 | YAML/CSV 等仍按文本，不伪装成支持格式化的代码类型 |

CodeMirror 语言模块用于编辑与按需高亮；只读代码预览使用相同语言配置、虚拟行与文本节点/受控 token spans。语言模块版本由 package-lock 锁定，Go 使用 @codemirror/lang-go。未知语法可退回纯文本，不能阻止保存当前源文。

HTML 格式化使用严格空白策略，输出后以 parse5 源位置/文本模型校验文本节点、注释与 raw-text 内容保持；不满足则拒绝源文改写。可只调整标签内部属性排版，禁止为“美化”在空白敏感位置增删正文空格。至少用普通成功样本验证真实格式化行为，不能将所有 HTML 都拒绝后声称支持。

M02-0预检后正式采用WASM路线，取代最初的原生sidecar候选。FormatterClient只接受白名单language与限额源文，固定本地worker/WASM，不接受可执行路径、任意参数、cwd或环境变量。源码、许可及语法矩阵见前端预检（历史开发记录已归档），产品接入见M3A报告（历史开发记录已归档）。

输出受单文件合法容量限制，超时3s、切文档或取消均真正终止worker。同步主线程函数不能靠Promise.race宣称已取消。每客户端保留一个活动任务与最新请求，避免快速输入累积格式化队列。产品工厂持有 FormatterClient，adapter 借用；成功任务之后保留暖 worker，活跃取消或超时才 terminate，host clear 不销毁工厂，最终 host.dispose 才释放。见 PREVIEW-001 修复（历史开发记录已归档）。

离线清单按锁定npm原始WASM的SHA-256校验实际分发文件，不能因顶层入口图未列出worker动态资产而漏包。Python和Go均为必需能力；当前候选完整包体静态预算已通过，详见实现现状（历史开发记录已归档）；安装 WKWebView 时延与 RSS 仍须按同一候选实测。

## 4. 两类格式化动作

```mermaid
sequenceDiagram
    participant U as 工具栏/预览调度
    participant B as BufferStore
    participant F as Formatter
    participant P as Preview
    U->>B: 捕获文本与 revision r
    U->>F: format(language, text, r)
    F-->>U: 输出、诊断与 r
    alt 格式化预览
        U->>P: 仅对仍当前的 r 展示临时输出
        Note over B: 不改文本、dirty 或磁盘
    else 显式格式化源文
        U->>B: compareRevision(r) 并提交单次事务
        alt 当前仍为 r
            B->>B: 文本/EOL/历史更新，revision + 1
        else 用户继续输入
            B-->>U: 拒绝旧结果并提示重试
        end
    end
```

格式化预览默认开，开关按文档恢复；源文格式化是明确编辑动作。JSON 键序/精度、XML mixed content 与 xml:space、注释和 CSS 声明顺序必须保留。Go 遵循 gofmt 自身的 import 排序，不额外组织导入或改写语义。

原样代码与泛文本可按逻辑行联动；格式化输出改变行结构后，只有格式化器提供经验证的偏移映射才开放同步入口。本版不强制所有格式化器实现 source map，也不使用整篇滚动百分比伪造源码定位。Markdown 的源行同步保持完整。

## 5. 检索架构与作用域

```mermaid
flowchart TD
    Find["FindController / query + requestId"] --> Scope{"当前视图与类型"}
    Scope -->|"源文/对照"| Source["EditorHost 字面检索 / 源偏移"]
    Scope -->|"文本或代码预览"| Lines["当前阅读文本 / 格式化输出索引"]
    Scope -->|"Markdown 预览"| DOM["已提交正文文本节点索引"]
    Scope -->|"HTML 预览"| Bridge["iframe 内有限 SEARCH / NAVIGATE_MATCH"]
    Scope -->|"PDF"| PDF["按页 getTextContent；结果页按需挂载"]
    Source --> Result["匹配数 / 上下处 / 当前高亮"]
    Lines --> Result
    DOM --> Result
    Bridge --> Result
    PDF --> Result
```

- 统一查询仅做字面匹配与大小写选项；范围明确显示。切文档、视图或 revision 时废止旧结果；替换必须使用源文偏移并作为编辑事务提交。
- Markdown 只索引正文内容，排除工具、行号、隐藏内容；图像不做 OCR。文本节点索引分批建立，查找在 worker 或可让出的任务执行，不为每次输入全量测量 DOM。
- PDF 使用页文本提取索引，不为了搜索挂载所有 canvas/text layer；可取消逐页处理，结果包含 page/textItem/offset。定位匹配先挂载目标页，再计算当前文本层的范围；扫描件说明无可检索文本。
- HTML 在 opaque iframe 内执行有限搜索、计数和匹配定位；父端不注入任意代码、不导出原始 DOM。消息增加 SEARCH/SEARCH_RESULT/NAVIGATE_MATCH/CLEAR_SEARCH，带协议版本、requestId、token、generation 和限额。
- HTML 视觉高亮优先用不改变正文节点的 Range/highlight；WKWebView 不支持时用应用自有隔离覆盖层显示 client rects，pointer-events:none。不得以包裹 mark 标签或通用 CSS 改写作者排版，DOM重排后重测高亮。
- 全屏 Ctrl/Cmd+F 复用检索浮层，不显示完整工具栏；Escape 仍优先退出全屏并清理浮层。

## 6. 统一诊断模型

```ts
interface Diagnostic {
  id?: string;
  documentId: string | null;
  category: 'read' | 'edit' | 'parse' | 'format' | 'resource' | 'save' | 'system';
  severity: 'info' | 'warning' | 'error';
  code: string;
  message: string;
  requestId?: string;
  detail?: ReaderError['detail'];
  bufferRevision?: number;
  generation?: number;
  operationId?: string;
  location?: { line?: number; column?: number; resourceLabel?: string };
  actions?: readonly DiagnosticAction[];
}
```

按类别、code、位置/资源标识和版本去重；数量代表当前有效问题。文本解析/格式化问题在新版本完成时替换，保存错误在相应保存成功或明确处理后清除，不因无关输入把冲突隐藏。后台保存失败保存在该文档名下；即时反馈明确文件，不能切换活动项来显示它。

诊断详情通过工具栏锚定浮层呈现；阻断读取仍有正文失败空状态，图表保留块内源码/占位。新问题不自动展开浮层、不抢焦点；无文档时的打开失败进入应用级摘要。文档常驻异常横栏已由工具栏浮层替代；应用级打开失败、恢复或退出 notice 仍保留，不将所有 notice 一概移除。浮层可展开原因、代码、资源、operationId 与受控 detail。

## 7. 阅读版式与验证

Markdown、纯文本和代码使用各自 scoped CSS；PDF 只调页外画布间距。普通有正文 HTML 经过清理、资源重写和 opaque iframe，不执行文档脚本；空应用壳若引用受支持的本地外部脚本，则通过原生 HtmlPreviews/ff-html 独立源加载。后一分支 sandbox 仅 allow-scripts，无主 IPC、联网、worker、内联启动、嵌套 frame、表单和弹窗；资源仍限原目录，脚本页不接受 native 文档链接意图。两分支均保留作者布局，不注入通用 max-width/padding/margin/line-height 或深色反转；大纲只取静态解析标题，不承诺动态标题。见 HTML 修复（历史开发记录已归档）。具体数值沿用产品 spec，不在此另设一套设计参数。

主覆盖 AC02-16、20–22、26–34、41–42、48、50–51。语言引擎每类锁定成功/失败/边界样本；验证格式化幂等、JSON 大数精度、XML 文本语义、普通 HTML 源文保留脚本但静态预览不执行，空应用壳只执行受限本地外部脚本、Python/Go 断网与可终止性。预览时延按完整正文提交记录，不能只测防抖函数启动。
