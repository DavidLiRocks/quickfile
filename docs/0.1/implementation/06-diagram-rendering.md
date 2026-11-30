# 06 Markdown 图表引擎设计

## 1. 范围与输入

严格实现 [图表支持矩阵](../../specs/0.1/diagram-support.md#3-01-必须支持的矩阵)：Mermaid（含表内全部类型、C4 与 architecture-beta）、Graphviz DOT、flowchart.js、js-sequence。PlantUML、D2、nomnoml 明确回退源码，不接图表服务。

```mermaid
flowchart TD
    Fence["Markdown fence + 源行区间"] --> Route["语言与显式别名路由"]
    Route --> Detect["语法识别 / 配置白名单"]
    Detect --> Parse["只解析模型，统计节点与边"]
    Parse --> Limits{"定义与模型均在限额内？"}
    Limits -->|"否"| Fallback["块级错误 + 原始代码"]
    Limits -->|"是"| Queue["可见优先队列 / 并发 1"]
    Queue --> Engine["本地引擎布局"]
    Engine --> Clean["SVG 结构清理 / 复杂度校验"]
    Clean --> Image["Blob 图片 / 放大视图"]
    Image --> Measure["重测 Markdown 块高度"]
    Engine -->|"失败 / 超时"| Fallback
```

围栏语言首词不区分大小写；`dot/graphviz`、`sequence/sequence-diagram` 分别归一。`flowchart` 别名按首个有效语句区分 Mermaid `flowchart/graph` 与 flowchart.js 节点声明，无法确定时不试着执行两个引擎。识别扫描使用词法规则忽略注释/空白，不误把字符串内的 `=>` 当声明。

## 2. 适配器接口

```ts
type DiagramEngineId = 'mermaid' | 'dot' | 'flow' | 'sequence';

interface DiagramRequest {
  documentId: string;
  generation: number;
  blockId: string;
  source: string;
  language: string;
  theme: 'light' | 'dark';
}

interface DiagramModel {
  engine: DiagramEngineId;
  diagramType: string;
  itemCount: number;
  edgeCount: number;
  normalizedSource: string;
  warnings: string[];
}

interface DiagramEngineAdapter {
  readonly id: DiagramEngineId;
  readonly version: string;
  parseAndValidate(request: DiagramRequest, signal: AbortSignal):
    Promise<DiagramModel>;
  render(model: DiagramModel, context: DiagramContext): Promise<string>;
  dispose(): Promise<void>;
}
```

`render()` 只返回 SVG 字符串，不直接挂入正文。`DiagramContext` 含主题、受控测量容器、任务 ID/signal，不含文件系统、openURL 或任意 fetch 回调。

## 3. 引擎策略与技术阻塞点

| 引擎 | 执行位置 | 需要适配的接口 | 不能依赖的假设 |
| --- | --- | --- | --- |
| Mermaid | 本地模块 + 隔离 DOM 测量区；可脱离 DOM 的解析优先放 worker | 类型检测、配置收敛、分类型数据库/解析适配、SVG 导出 | `mermaid.parse()` 返回语法有效不代表给出全部模型计数 |
| DOT | 独立 worker + `@viz-js/viz` WASM | DOT AST/模型预检、`renderString`、超时终止 | 不能先昂贵布局再从 SVG 数节点作为唯一上限 |
| flow | 隔离 iframe 内 Raphaël + flowchart.js | parse 后遍历节点和边，drawSVG 前约束选项 | 不能把 URL 字段直接传给绘图库执行 |
| sequence | 隔离 iframe 内 js-sequence + Snap.svg 等 | parse 后统计参与者/消息/note，simple 主题 | 不能保留远程 WebFont 加载 |

模型预检是 M0 必做原型：

- Mermaid 对矩阵内各类图读取解析模型的节点/消息/任务计数，分别适配；这些内部结构可能不稳定，必须锁定版本和契约样本。
- DOT 使用语法完整的 tokenizer/parser 构建受限 AST，子图边展开需要计数；不能用 `->` 数量估算真实边数。优先复用许可兼容的解析库，若无可靠库再实现 spec 覆盖子集并明确测试。
- flow/sequence 使用上游 parser 返回模型；如果缺少独立解析入口，封装锁定版本构建，而非把用户输入直接送布局。
- 解析模型不可获得时，该引擎不能以“有超时”代替预检要求。M0 输出应明确可用 API 或最小补丁；无法满足则记录阻塞并修正设计，不能悄悄删类型。

初始安全配置由应用固定：Mermaid strict、禁用 HTML labels/startOnLoad、锁住安全键、默认布局；只接受标题及明确无害的展示项。架构图未知外部图标在语法模型中映射为内置通用符号并汇总名称，不全局字符串替换代码，避免破坏相同文本标签。

这些控制应在适配层形成配置对象，不复制文档任意 frontmatter 到 `mermaid.initialize()`。同一引擎的全局配置与任务队列串行更新；取消任务后清除其临时数据库/配置，防止下一张图继承上张图的状态。

## 4. 状态与调度

```mermaid
stateDiagram-v2
    [*] --> pending: 发现图表围栏
    pending --> unsupported: 非支持引擎或类型
    pending --> validating: 进入可见任务窗口
    validating --> error: 语法 / 模型超限
    validating --> queued: 预检成功
    queued --> rendering: 占有唯一布局槽
    rendering --> ready: SVG 清理成功
    rendering --> error: 失败 / 超时 / SVG 超限
    queued --> pending: 离屏降优先级
    ready --> pending: 主题变化 / 缓存回收
    error --> pending: 用户重试
    pending --> cancelled: 文档切换
    validating --> cancelled: 文档切换
    queued --> cancelled: 文档切换
    rendering --> cancelled: 取消任务
    ready --> cancelled: 文档卸载
    cancelled --> [*]
```

状态机是内部细化；UI 对应 spec 的 pending/rendering/ready/error/unsupported。任务 key 为 `{documentId, generation, blockId, attempt}`，重试增加 attempt。无效代次的成功/失败消息均丢弃。

- IntersectionObserver 判断预览可见与邻近块；最多保留 20 个待处理任务，不代表最多显示 20 张图。
- 优先级依次为用户导航目标、可见块、邻近块；离屏不启动新布局。滚动到后面时新候选替换低优先待处理项。
- 预检和布局不得让多个大引擎并行抢占资源；初版整个图表管线工作槽为 1。
- DOT worker 任务从开始执行计算时计 3 s，不把队列等待算超时；首次模块加载另计首图耗时与失败。超时终止 worker，下次重建。
- DOM iframe 与主页面可能共用线程，sandbox 没有硬中断保证。先用严格模型预算和锁定样本压力测试；不能把删除 iframe 或 Promise.race 当强制终止证明。如果仍持续阻塞，升级执行隔离原型（如无 IPC 的独立 WebView）并记录内存与打包代价，评审后调整实现计划。

## 5. 容量与缓存

定义容量直接沿用 spec：32 KiB、1000 行、200 项、400 边；SVG 2 MiB、10,000 节点，总文档复杂度 50,000 节点。输入字节/行数在 parse 前检查，模型计数在布局前，SVG 字节/节点在挂载前。

图表缓存初始预算 16 MiB SVG 源字节，按 LRU 淘汰，并受活动文档资源预算控制。额外记录 SVG 维度与估计解码像素，大尺寸图按适合视口栅格化的浏览器行为实测，不以压缩 SVG 小就判定内存小。只为可见及少量相邻图保留 Blob/图片对象；离屏保留高度、hash 和状态，可以重渲染。

缓存 key 包含源文 hash、引擎/版本、主题、固定配置与清理策略版本；清理策略升级使旧缓存失效。0.1 只做内存缓存，不在磁盘保存图表定义或 SVG。

## 6. 渲染期和输出隔离

引擎运行前阻止外部图片、Iconify 拉取、include、自定义 JS、click/URL、字体加载和自带配置越权。限制不能只在最终 SVG 上做，因为布局时已经可能触发资源请求。

DOM 引擎在应用生成、无原生 API 的测量 iframe 中运行，样式与全局依赖留在 iframe。使用随包脚本和显式 CSP/nonce，导入模块与 opaque origin 的组合先在 M0 验证；遇到模块加载限制时采用构建好的单文件引擎 runner，而不是开放跨域或启用用户脚本。runner 只接收源码模型、主题和任务 token。

最终 SVG 采用专门策略：保留路径、文字、marker、clipPath、受限样式及内部 `#id` 引用；删除 script、事件、foreignObject、外部 href/url、链接和动画。内部样式 ID 必须局部有效，允许颜色与路径属性，不接受任意资源引用。

清理后作为 `image/svg+xml` Blob 图片呈现，不把上游任意 SVG 放入外壳 DOM。清理若移除了导致图表语义不可读的结构，应块级失败并记录引擎兼容问题，不能交付一张空图当成功。

## 7. 阅读交互与 Markdown 协作

图表容器记录 sourceRange/blockId；占位初始高度 180 CSS px，已有测量高度优先。ready、错误回退、源码切换、主题变化都只更新该块，通知 Markdown 的布局事务保存/恢复锚点。

放大视图复用已清理 Blob 引用，默认适合窗口，提供 50%–200% 缩放及滚动；modal 使用焦点锁、Escape 关闭、关闭返回触发按钮。源码通过文本节点显示，按钮与失败重试都有可访问名称。大纲只包含 Markdown 正文标题，图表标题和节点不会变成章节。

验收优先把 spec 的全部最小样本做成单独 fixture，再覆盖深浅主题、重复图和混合图长文；验证语义与可读性，不以跨引擎像素一致为目标。具体 AC 与任务见 08、09。
