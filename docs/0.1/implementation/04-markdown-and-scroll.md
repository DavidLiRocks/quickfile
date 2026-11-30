# 04 Markdown、源行映射与双向滚动

## 1. 解析与呈现流水线

```mermaid
flowchart LR
    Bytes["限额 UTF-8 字节"] --> Worker["Parser Worker"]
    Worker --> Tokens["markdown-it token + map"]
    Tokens --> Outline["标题树 / 稳定锚点"]
    Tokens --> Blocks["不重叠块区间"]
    Tokens --> HTML["安全 HTML 中间结果"]
    Tokens --> Diagram["图表占位与源行"]
    HTML --> Clean["用户 HTML 清理 / URL 去主动化"]
    Clean --> Preview["分批挂载预览 DOM"]
    Blocks --> Map["BlockMap"]
    Preview --> Measure["ResizeObserver / rAF 测量"]
    Diagram --> Measure
    Measure --> Map
    Source["只读源文 / 行号"] --> Sync["ScrollCoordinator"]
    Map --> Sync
    Sync --> Preview
```

解析器保留 CommonMark 语义和表格/任务列表/删除线支持。图表识别仅作用于 fence token；代码中的 `#`、HTML 标签或图表 label 不能生成正文标题。

初次解析和块模型构建放在 worker，worker 无 DOM。用户原始 HTML 使用结构化预处理去除主动元素及资源 URL 后，才交由主应用 DOMPurify；不能先把带外部图片/iframe 的用户字符串挂入 DOM 再清理。

## 2. 源文组件

0.1 默认使用一个 `<pre>` 文本节点显示正文，`white-space: pre`、固定行高、禁止自动折行；横向独立滚动，用户可选中文本和复制。旁侧行号只渲染可见行及少量预读行，避免为 50,000 行制造同等数量的元素。

逻辑行列表在 worker 中由原始文本生成，保留换行边界索引；显示时把 CRLF 归一成 LF，但不修改磁盘文件。UTF-8 BOM 只影响解码，不显示为正文字符。

初始行高 20 CSS px，最终以组件实际 computed style 为准，源文纵向坐标可以直接计算：`sourceY(line, ratio) = (line + ratio) * lineHeight`。顶内边距在统一坐标转换中扣除。

若 5 MiB/长单行的真实 WKWebView 压测显示文本布局不可接受，再替换为分段文本或行虚拟化；替换必须保留复制、水平滚动和源行定位语义，不能静默截断源文。此项是实现策略分支，不修改容量 spec。

## 3. 块模型

```ts
interface SourceRange { startLine: number; endLineExclusive: number }
interface BlockRecord {
  id: string;
  source: SourceRange;
  kind: 'heading' | 'paragraph' | 'list' | 'table' | 'code' |
        'diagram' | 'html' | 'image' | 'other';
  previewNodeId: string;
  previewTop: number;
  previewHeight: number;
  measurementRevision: number;
}
```

- 内部源行采用 0 起始、尾行不含的区间。只存非重叠、单调块，不把父列表和所有子项同时加入同一条插值索引。
- 首先选择顶层可见块；存在嵌套图表时，以图表为独立块，拆分其父容器的前后映射片段。DOM 实际嵌套可以保留，映射记录不得互相覆盖。
- 不渲染的引用定义、空白和被过滤 HTML 形成间隙，使用前后最近有效块的边界插值；零高度块跳过。文档头尾补虚拟哨兵。
- 独立滚动停在间隙时，持久化相邻块边界与间隙内比例，沿用 `RatioAnchor` 字段编码虚拟 gap 锚点。不能只存全文比例或借另一栏的源行恢复，否则远处图片尚未解码造成总高度变化时，会丢失这栏的独立位置；相邻块缺失时才用源行/全文比例回退。
- 图表围栏整体是一个块，包含代码围栏行区间；图内节点不映射为源行。
- 块 ID 由类型、规范化内容指纹及重复出现序号生成；同一内容重排可能改变重复项匹配，不能仅靠 ID 恢复。持久化还保留附近源行/比例回退。
- 标题另建 slug 与重复序号，便于现有 `#anchor` 解析；应用内部 ID 与用户自带属性分开命名，并在清理后注入。

首次 DOM 挂载采用计数预算和分批插入；预览及已解码图表复杂度共同遵循 50,000 节点限制。插入预算超出时停止准备阶段，不能先卡死页面再显示超限。

## 4. 双向映射算法

源栏滚动时，在源坐标系中二分查找当前视口上缘所在的块。若块源起点/高度为 `s0/hs`，预览起点/高度为 `p0/hp`：

```text
t = clamp((sourceScrollTop - s0) / max(hs, epsilon), 0, 1)
expectedPreviewTop = p0 + t * hp
previewScrollTop = clamp(expectedPreviewTop, 0, previewMaxScroll)
```

预览驱动时反过来查找 `p0/hp`，按同一进度映射回 `s0/hs`。间隙由邻块端点插值；目标首尾钳制。每一栏的内边距和真实滚动容器需要换算到同一逻辑起点，不使用整个文档滚动百分比代替块对应。

高度特别大的图片/代码块只能提供块内相对定位，不承诺图片像素与某一源字符精确对应。验收仍使用 spec 的 32 CSS px 规则及明确列出的边界例外，不能扩大例外来掩盖普通段落错位。

```mermaid
flowchart TD
    Input["wheel / touch / 键盘 / 滚动条操作"] --> Intent["更新驱动栏与 intentEpoch"]
    Intent --> Scroll["scroll 事件进入单个 rAF"]
    Scroll --> Program{"是否匹配未被新意图打断的程序滚动？"}
    Program -->|"是"| Done["更新可见状态，不反向同步"]
    Program -->|"否"| Enabled{"同步开启？"}
    Enabled -->|"否"| Save["只保存当前栏位置"]
    Enabled -->|"是"| Lookup["二分查找块与块内进度"]
    Lookup --> Target["设置目标栏预期位置和写入序号"]
    Target --> Apply["即时设置 scrollTop 并钳制"]
    Apply --> Done
```

## 5. 驱动权与反馈循环

不能用 `scrollEvent.isTrusted` 区分用户滚动和 `scrollTop` 写入：浏览器产生的程序滚动事件同样可能是可信事件。

`ScrollCoordinator` 记录 `{ driverPane, intentEpoch, programmaticWriteSeq, expectedTargetTop }`。用户 wheel、触摸、导航键、拖动滚动条的 pointer 意图更新 epoch；每次跟随写入关联当前 epoch。随后目标栏的 scroll 若接近期望位置且没有新意图，则不向回传播。

- 用户在目标栏开始操作时立即撤销旧写入的抑制，不用固定 100 ms 锁定阻止接管。
- 同步使用即时定位，不叠加 smooth scrolling；滚动批处理每帧最多一次，横向滚动不触发纵向同步。
- 同步关闭时仍记住最近驱动栏。再次开启后从该栏当前位置对齐；没有用户意图时默认源栏。
- 大纲/锚点导航设置独立 navigation epoch，同时定位两栏；完成后不更改开关。
- 所有回调检查 generation，卸载取消 rAF 和输入监听。

## 6. 异步高度变化

`ResizeObserver`、本地图片 load、图表完成/源码切换、字体完成、窗口/分栏调整都标记 measurement dirty。只在同一 rAF 批量读取布局，避免一次插入触发多轮同步测量。

处理顺序：捕获驱动栏的块锚点 → 等待本轮布局 → 重测改变块及其后位置 → 恢复驱动栏锚点 → 同步目标栏。同步关闭时分别捕获和恢复两个锚点。期间若发生新用户输入，旧恢复请求失效，以新锚点为准。

大图完成导致预览上方变高时，保留的是当前内容附近的阅读位置，不是原有 `scrollTop` 数字。主题变化只使图表重渲染时，也采用相同规则。

## 7. 大纲、资源与错误

- 从 heading token 建栈：弹出级别不低于当前标题的节点，再挂到最近低级父项；跳级不补标题。重复标题用序号去重。
- 当前项由最近用户操作栏的视口上缘计算；第一标题之前无高亮。被折叠时高亮最近可见祖先。
- 点击大纲经 `navigate()` 找到源行和预览块；lazy 图表/图片附近优先完成必要测量后再做最后一次锚点修正，不连续平滑跳动。
- 图片、普通链接使用统一 ResourceResolver/CommandRouter；渲染 HTML 中只有内部资源/链接 ID，没有直接可执行路径。
- 主解析失败可以保留左侧原文和错误，不能标记完整 `ready`；图表错误只影响图表块，资源错误只影响资源。三类错误不得混为“整个 Markdown 打不开”。

## 8. 实现验证点

优先用确定性纯函数验证块区间、二分查找、插值、间隙、钳制与标题树；浏览器验证真实高度、输入接管与重排；真实 WKWebView 验证滚动条、长文本及复制。

测试样本同时包含开头/结尾标题、嵌套列表图表、空白/引用定义、大图片、表格、长代码、重复标题和同步关闭后的两栏独立位置。覆盖 AC-06–12、AC-20、AC-42，不写只重复计算公式而不检查边界和真实布局的测试。
