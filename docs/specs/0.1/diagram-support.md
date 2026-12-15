# Markdown 图表调研与 0.1 支持规范

- 调研日期：2026-11-30。
- 用户新增要求：Markdown 能展示架构图、flowchart 等图表，并调研常见嵌入格式后确定支持范围。
- 已确认取舍：轻量离线优先，内置浏览器可渲染方案；PlantUML 暂缓，不为 0.1 引入 Java 或图表服务。
- 状态：官方文档与包元数据调研；尚未完成渲染原型、兼容性或安装包实测。

## 1. 调研口径

以主流文档平台的官方集成说明、图表项目官方语法和运行方式作为依据，判断已有文档的兼容价值。这里的“常见”不代表经过统计的市场份额排行。

图表代码块属于 Markdown 渲染器扩展，不是 CommonMark 本身承诺的能力。必须区分三件事：代码块语言标识、块内图表语言，以及渲染引擎。特别是 Mermaid 的 `flowchart` 和 flowchart.js 不是同一种语法。

## 2. 候选格式与结论

| 格式/生态 | 官方资料中的采用与用途 | 嵌入方式 | 离线浏览器方案 | 0.1 决策 |
| --- | --- | --- | --- | --- |
| Mermaid | GitHub、GitLab、Typora 均有集成；覆盖流程、时序、实体关系及架构等图 [S1–S3] | `mermaid` 围栏代码块，块内写 `flowchart`、`sequenceDiagram` 等 | 本地打包 Mermaid JavaScript | **必须内置**，主要推荐格式 |
| Graphviz DOT | 通用图布局/依赖关系语言；Viz.js 项目提供浏览器 WASM 分发 [S4] | 本应用接收 `dot` / `graphviz` 围栏 | `@viz-js/viz`，无需系统安装 Graphviz | **必须内置**，补充结构和依赖图 |
| flowchart.js | Typora 明确支持的流程图扩展 [S3、S5] | `flow` 围栏，块内使用 `st=>start` 等 | flowchart.js + 本地 Raphaël 依赖 | **必须内置**，兼容已有 Markdown |
| js-sequence-diagrams | Typora 明确支持的时序图扩展 [S3、S6] | `sequence` 围栏，块内使用 `A->B: message` | 本地 JS/SVG 引擎及其依赖 | **必须内置**，兼容已有 Markdown |
| PlantUML / C4-PlantUML | GitLab 集成，适合 UML、组件与架构表达 [S2、S7] | 常见 `plantuml`，部分工具也接受 `puml`；块内 `@startuml` 等 | 官方本地方案需 Java，部分图另需 Graphviz | **暂缓**，按用户已确认的轻量方向处理 |
| D2 | 面向结构和架构的图表语言；官方已有 D2.js 浏览器 WASM [S8] | 本应用将 `d2` 视为候选扩展，非 CommonMark 标准 | `@d2lang/d2` + worker/WASM | **后续候选**；能离线运行，但与现有架构能力重叠，0.1 先控制引擎数量 |
| nomnoml | 轻量文本 UML，官方提供浏览器 Canvas/SVG 渲染 [S9] | `nomnoml` 为候选扩展标识 | nomnoml + graphre | **后续候选**，UML 基本需求先由 Mermaid 覆盖 |
| Kroki | GitLab 可配置的多种图表语言渲染服务 [S2] | 按服务配置接入多种语言 | 常规接入依赖远程/自托管服务 | **不接入**，与无服务、离线方向不符 |
| 图片嵌入 | 各类绘图工具均可预先导出被动图像 | `!说明（历史开发记录已归档）` 等 | 沿用 Markdown 本地图片能力 | **必须支持**；不等于原生支持图片来源的图表语言 |

GeoJSON/TopoJSON、STL 虽见于 GitHub 的 Markdown 扩展，但属于地图/三维模型，不属于本次架构与文档图表范围。Vega/Vega-Lite 等统计可视化暂不引入。draw.io/Excalidraw 的原始工程文件暂不解析，可读取其导出的本地图片。

### 依赖大小证据及其限制

读取 npm 官方 registry 的 `latest` 元数据得到如下快照 [S10]：

| 包 | 调研时版本 | `dist.unpackedSize` 约值 |
| --- | --- | --- |
| `mermaid` | 12.4.0 | 124.8 MiB |
| `@viz-js/viz` | 3.31.0 | 4.8 MiB |
| `@d2lang/d2` | 0.2.0 | 15.2 MiB |

这些是 npm 包解压后的元数据，可能包含多种构建、源码、映射文件等，且不含完整传递依赖；**不能当作应用分发增量、gzip 体积或运行内存**。实际发布应只带使用到的浏览器产物，并对完整离线包实测。

Mermaid Tiny 官方明确移除了架构图、mindmap 等能力 [S11]，不能直接以 Tiny 替换后仍宣称满足本规格。采用正式 Mermaid 的按需加载能力，按支持矩阵裁剪和验证产物。

## 3. 0.1 必须支持的矩阵

所有“必须”均要求无需网络、额外安装或配置即可渲染。版本由实现时的锁文件固定，不跟随联网 `latest` 自动升级。

### 3.1 Mermaid

统一使用 `mermaid` 围栏，至少覆盖以下类型：

| 用途 | 块内图类型 |
| --- | --- |
| 流程、模块关系、分组架构 | `flowchart`、兼容 `graph`，支持 LR/TB 等方向和 subgraph |
| 时序 | `sequenceDiagram` |
| 类与状态 | `classDiagram`、`stateDiagram` / `stateDiagram-v2` |
| 数据结构 | `erDiagram` |
| 计划与概览 | `gantt`、`pie`、`timeline`、`journey`、`gitGraph`、`mindmap` |
| C4 架构 | `C4Context`、`C4Container`、`C4Component`、`C4Dynamic`、`C4Deployment` |
| 云/服务架构 | `architecture-beta` 的 group、service、edge、junction 和内置图标 |

- `architecture-beta` 在官方仍标为 beta [S12]。0.1 仍必须支持锁定版本的该语法，并保留兼容样本；不承诺兼容未来语法变更。
- C4 使用 Mermaid 自有的 C4 子集 [S13]，不能据此声称兼容任意 PlantUML/C4-PlantUML 文件、宏、include 或皮肤配置。
- 架构图必须支持内置 `cloud`、`database`、`disk`、`internet`、`server` 图标。不内置完整 Iconify 图标库，不在线取图标；未知外部图标应降级成通用符号并保留名称/标签和关系，不能让整图空白。
- 只保证表内类型和默认布局；外部布局插件、远程图标、自定义 JS、数学公式及手绘风格不在必须兼容范围内。其他图类型显示明确的未支持提示和源码。

#### QuickFile Mermaid 兼容契约（白名单与安全边界）

- **配置白名单**：支持 frontmatter `title`（`<= 256` 字符、无 `< > \r \n`）及 frontmatter `config:` / `%%{init: {...}}%%` 中的无害展示标量（`look: "classic"`、`flowchart.{rankSpacing, nodeSpacing, diagramPadding, padding, wrappingWidth, curve, useMaxWidth}`、`sequence.{actorMargin, boxMargin, messageMargin, diagramMarginX, diagramMarginY, width, height, mirrorActors, wrap, useMaxWidth}`、`state.{nodeSpacing, rankSpacing, padding, useMaxWidth}`、`er.{layoutDirection, entityPadding, minEntityWidth, minEntityHeight, useMaxWidth}`、`gantt.{barHeight, barGap, topPadding, leftPadding, useMaxWidth}`、`class/c4/architecture.useMaxWidth`）。当 `flowchart.rankSpacing` 或 `flowchart.nodeSpacing` 指定时，应用会自动切换内置 `dagre` 布局器使间距生效。所有安全关键项（`securityLevel: 'strict'`、`htmlLabels: false`、`theme`、`layout`、`maxTextSize`、`maxEdges`、`secure`、`themeCSS`、`themeVariables`、`fontFamily`、`elk`/外部布局器及原型键）一律由应用锁定或拒绝（`DIAGRAM_CONFIG_REJECTED`）。
- **换行与文本边界**：所有无属性 `<br>` 变体（`<br>`、`<br/>`、`<br />` 及空格/大小写变体）在策略层按图表能力分流处理：`flowchart`/`graph`、`sequenceDiagram`（仅限 `Note`/消息体）、`stateDiagram`/`stateDiagram-v2`、`erDiagram`、`mindmap`、`journey`、`C4*`、`architecture-beta` 保留并归一化为 `<br/>` 实现真实换行；`timeline` 归一化为 `<br>` 实现换行；`classDiagram`、`gantt`、`pie`、`gitGraph` 在 `htmlLabels: false` 下不支持换行，渲染前自动降级为空格以避免 SVG 残留 `<br>` 字面量。正文里的普通比较符号（如 `延迟 < 200ms`、`a<b`）及普通文本中的 `click` / `icon:` 正常放行。
- **永禁红线**：禁止任何非 `<br>` 的 HTML 标签（含 `<b>`、`<i>`、`<code>`、`<script>`、`<img>`、`</br>` 及带属性 `<br ...>`）、独立 `click` 回调语句、Markdown 图片 `![...](...)`、`icon(...)` 调用与 `@{ img: ... }` / `@{ icon: ... }` 属性块（`DIAGRAM_ACTIVE_CONTENT`）。

### 3.2 DOT、传统 flow 与 sequence

| 围栏标识 | 引擎与必须行为 |
| --- | --- |
| `dot`、`graphviz` | DOT 的 `graph` / `digraph`、节点、边、label、subgraph/cluster、rankdir、常用形状；默认只承诺 `dot` 布局 |
| `flow` | flowchart.js 的 start/end/operation/condition/inputoutput/subroutine、连线和 yes/no 分支 |
| `sequence`、`sequence-diagram` | js-sequence 的参与者、消息/返回消息、标题和 note；采用 simple 主题 |
| `flowchart` | 本应用提供的兼容标识：首个有效语句为 `flowchart`/`graph` 时按 Mermaid；符合 `名称=>类型` 声明时按 flowchart.js；不能确定时保留源码并提示，不静默猜测 |

语言标识大小写不敏感，保留原始源码；只匹配围栏 info string 的首个语言词。`flowchart` 和 `sequence-diagram` 的别名是本应用兼容约定，不宣称是所有平台通用标准。未标记围栏及普通代码不自动猜图。

## 4. 示例与可复制的最小样本

### Mermaid 流程/模块架构

```mermaid
flowchart LR
    Reader[Reader UI] --> Loader[Document Loader]
    Loader --> PDF[PDF.js]
    Loader --> MD[Markdown Renderer]
    Loader --> HTML[HTML Preview]
```

### Mermaid 原生架构图

```mermaid
architecture-beta
    group app(cloud)[Reader]
    service ui(server)[UI] in app
    service store(database)[Session] in app
    ui:R -- L:store
```

### Mermaid C4

```mermaid
C4Container
    Person(reader, "Reader")
    System_Boundary(app, "Fast File") {
        Container(ui, "Reader UI", "TypeScript", "Preview local files")
        Container(native, "Desktop shell", "Tauri", "Read files")
    }
    Rel(reader, ui, "Reads documents")
    Rel(ui, native, "Requests local files")
```

### Graphviz DOT

```dot
digraph Reader {
    rankdir=LR;
    UI -> Loader;
    Loader -> PDF;
    Loader -> Markdown;
    Loader -> HTML;
}
```

### flowchart.js

```flow
st=>start: Open
cond=>condition: Supported?
read=>operation: Read document
err=>end: Show error
done=>end: Ready
st->cond
cond(yes)->read->done
cond(no)->err
```

### js-sequence-diagrams

```sequence
Title: Open local document
Reader->Loader: Open file
Loader-->Reader: Document content
Note right of Reader: Render preview
```

## 5. 阅读交互与降级

1. 左侧保留图表定义原文；右侧在同一代码块位置原位显示图表。异步加载时显示有稳定高度的占位，不阻断附近正文和大纲。
2. 图表默认适合预览宽度；提供“放大查看”和“查看源码/返回图表”。放大视图支持 50%–200% 缩放、适合窗口和超出视口后的滚动，不增加编辑器或导出功能。
3. 一个图表围栏作为一个 Markdown 映射块；渲染完成、查看源码、切换主题后重新测量高度，维持最近用户操作栏的阅读锚点并同步另一栏。
4. 图表内部文本和节点不加入文档大纲；只按 Markdown 正文标题生成大纲。
5. 语法错误、未支持类型、超限和引擎失败都只影响该块：显示类型、简短原因和原始代码；其他图表、正文、目录与 pin 继续使用。允许对失败块主动重试。
6. 暂缓的 `plantuml` / `puml` / `d2` / `nomnoml` 保留代码并显示“当前版本未内置此图表引擎”；不自动上传到公开图表服务器，也不静默当作 Mermaid。
7. 图表只承担展示。节点 click 回调、链接、外部图片/图标、文件 include 和脚本均不执行或加载；需要可点击链接时在图表外使用普通 Markdown 链接。
8. 放大视图关闭后保留原文档位置；其键盘焦点回到触发按钮。系统主题切换后保证文字对比度，C4 等固定配色类型使用中性图表底色。

图表扩展仅用于 Markdown 围栏。HTML 内的 Mermaid 源码不额外执行或解析；HTML 中已经生成的被动图像仍遵循原有资源规则。

## 6. 容量、调度与兼容边界

- 单图定义不超过 32 KiB、1000 行；图模型最多 200 个节点/参与者/任务/条目、400 条边/消息。超出时块级回退；必须在昂贵布局前解析计数，不能通过宽松正则误数。
- 初始渲染窗口最多排队 20 个图表块，超出部分保留懒加载占位；进入视口后继续按需渲染，不限制整篇文档只能有 20 张图。后台及离屏块不得同时启动引擎。
- 同一时间只执行一个布局任务；优先可见块。大纲跳转时提升目标附近的任务优先级，关闭/切换文档时取消未完成任务并释放 worker、临时 DOM 和 Blob URL。
- 生成的 SVG 不超过 2 MiB、10,000 个节点，并受文档全局 50,000 节点上限约束。以图片展示的 SVG 仍需计入解码后的复杂度预算，不能绕过上限。
- worker 中运行的布局任务使用 3 s 超时并可终止；依赖 DOM 的渲染器不能仅用 `Promise.race` 宣称可中断，需要输入计数、分批调度及目标 WebView 上的压力测试。若仍能持续阻塞 UI，必须调整执行隔离方案后再验收。
- 新增引擎须分别锁定版本和记录许可及附属资源，避免同时引入多套同功能布局/绘图库。旧式图表只保证上述语义和 simple 样式，不保证不同编辑器的像素级一致。

## 7. 官方来源

以下来源均于调研日期读取；S3 的官网连接失败，改为读取其官方文档仓库原文。可变分支及 `latest` 元数据只是调研快照，实施时仍须以锁定版本验收。

- **S1**：[GitHub — Creating diagrams](https://docs.github.com/en/get-started/writing-on-github/working-with-advanced-formatting/creating-diagrams)，读取的[官方原文](https://github.com/github/docs/blob/main/content/get-started/writing-on-github/working-with-advanced-formatting/creating-diagrams.md)。
- **S2**：[GitLab — Markdown / Diagrams and flowcharts](https://docs.gitlab.com/user/markdown/#diagrams-and-flowcharts)。
- **S3**：[Typora — Draw Diagrams With Markdown 官方原文](https://github.com/typora/support.typora.io/blob/gh-pages/_posts/basic/2022-09-05-Draw%20Diagrams%20With%20Markdown.md)。
- **S4**：[Viz.js API](https://viz-js.com/api/)，说明 `@viz-js/viz` 的 Graphviz WASM 与 SVG 渲染接口。
- **S5**：[flowchart.js README](https://github.com/adrai/flowchart.js/blob/master/README.md)，说明语法与 Raphaël 依赖。
- **S6**：[js-sequence-diagrams 官方说明](https://bramp.github.io/js-sequence-diagrams/)，说明语法与 Snap.svg/Underscore 依赖。
- **S7**：[PlantUML — Getting started](https://plantuml.com/starting)，说明本地 Java 和部分图的 Graphviz 依赖。
- **S8**：[D2.js 官方 README](https://github.com/d2lang/d2/blob/master/d2js/js/README.md)，说明浏览器 WASM、worker 及 `@d2lang/d2` 包。
- **S9**：[nomnoml 官方 README](https://github.com/skanaar/nomnoml/blob/master/README.md)。
- **S10**：npm registry 元数据：[mermaid](https://registry.npmjs.org/mermaid/latest)、[@viz-js/viz](https://registry.npmjs.org/@viz-js/viz/latest)、[@d2lang/d2](https://registry.npmjs.org/@d2lang/d2/latest)。
- **S11**：[Mermaid 使用文档 / Tiny](https://github.com/mermaid-js/mermaid/blob/develop/packages/mermaid/src/docs/config/usage.md)、[Tiny README](https://github.com/mermaid-js/mermaid/blob/develop/packages/tiny/README.md)。
- **S12**：[Mermaid Architecture 官方语法](https://github.com/mermaid-js/mermaid/blob/develop/packages/mermaid/src/docs/syntax/architecture.md)。
- **S13**：[Mermaid C4 官方语法与限制](https://github.com/mermaid-js/mermaid/blob/develop/packages/mermaid/src/docs/syntax/c4.md)。
- **S14**：[Mermaid 官方配置 schema](https://github.com/mermaid-js/mermaid/blob/develop/packages/mermaid/src/schemas/config.schema.yaml)，说明 strict、htmlLabels、secure、文本/边数量限制。
