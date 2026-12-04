# 04 大纲、布局与侧栏交互

状态：待实施设计。对应 F03-03–05、F03-11、F03-12；依据[产品规格](../../specs/0.3/product.md)。

## 1. 组件与布局

```text
┌─────────────────┬────────────────────────────────────────┬─────────────────┐
│ QuickFile       │ 类型 / 完整路径 / Finder / 重载 / 大纲 │ 文档大纲        │
│ 打开文件        ├────────────────────────────────────────┤                 │
│                 │ 预览 | 源文 | 双栏      格式工具/保存  │ ▾ 一级 A        │
│ 固定阅读        ├────────────┬─┬─────────────────────────┤   ▸ 二级 B      │
│ 可见条目窗口    │            │ │                         │   二级 C        │
│                 │ 源文 260px │ │ 预览使用剩余宽度         │ ▾ 一级 D        │
│ 阅读列表        │            │ │                         │   ▸ 二级 E      │
│ 可见条目窗口    │            │ │                         │                 │
│ 空白可获焦点    │            │ │                         │                 │
└─────────────────┴────────────┴─┴─────────────────────────┴─────────────────┘
                               1px 布局线 / 6px 透明命中
```

保留 0.2 的单行顶栏/工具栏、侧栏 228 px、大纲 216 px、最小窗口 800×560。大纲覆盖优先、临时收侧栏其次，用户偏好与有效布局分离。PDF 只预览；可编辑类型按钮的 DOM/视觉/键盘顺序均为 preview/source/split。

## 2. 共享大纲模型

新增 `src/ui/outline-controller.ts` 与 `outline-tree-view.ts`，输入为现有 OutlineItem[]、文档/请求身份、当前标题 ID；输出为 navigate(target)、expansion change 与 focus change。组件不依赖 AppController、BufferStore 或原生 IPC。

```ts
interface OutlineState {
  initialized: boolean;
  explicitExpansion: ReadonlyMap<string, boolean>;
  focusedId: string | null;
  currentId: string | null;
}
// 无显式覆盖时：根分支展开，二级及更深分支收起。
const expanded = override ?? (treeDepth === 1);
```

treeDepth 按 children 递归计算，不直接用 H1/H2 数字。显式展开覆盖与默认值分开；全空 Map 不代表“尚未初始化”。空树完成一次合法提交，新出现的节点仍逐节点按深度取默认。

图 D03-08：展开状态与正文导航分开。

```mermaid
stateDiagram-v2
    [*] --> DefaultExpanded: 根分支
    [*] --> DefaultCollapsed: 深层分支
    DefaultExpanded --> ExplicitCollapsed: 用户收起
    DefaultCollapsed --> ExplicitExpanded: 用户展开
    ExplicitExpanded --> ExplicitCollapsed: 用户收起
    ExplicitCollapsed --> ExplicitExpanded: 用户展开
    ExplicitExpanded --> ExplicitExpanded: 同身份节点更新
    ExplicitCollapsed --> ExplicitCollapsed: 同身份节点更新
    ExplicitExpanded --> [*]: 节点删除
    ExplicitCollapsed --> [*]: 节点删除
```

箭头仅切换分支，标题 Enter/Space/点击仅定位；叶节点不提供折叠状态。收起父项保留后代显式状态，若焦点在隐藏后代则回父项。滚动跟随保留精确 currentId，展示层映射最近可见祖先，不自动撑开收起树。

主应用按 documentId 存运行态，隐藏/切换/同文档重载可恢复，重启/移除重开重置；Quick Look 按 requestId 重置。旧 ID 不可靠时不以 label 强行匹配重复标题。普通刷新复用存活行，避免按下到 click 之间更换命中节点。

## 3. 树键盘与可访问性

使用 tree/treeitem/group 和 roving tabindex。上下/Home/End 仅移动可见树焦点，右键展开/入首子项、左键收起/回父项；RTL 镜像左右语义，标题原文不翻译。精确 aria-level/expanded/disabled 与隐藏 group 同步。

渲染当前状态时仅当焦点原本在树内且目标消失才修复焦点；后台标题更新不从编辑器抢焦点。无跳转目标 PDF 分组可折叠，其标题导航禁用。文尾顶对齐失败仍保持请求章节高亮。

## 4. 侧栏区域焦点

图 D03-09：键盘事件归属和完整顺序导航。

```mermaid
flowchart TD
    Input["上下方向键"] --> Owner{"真实焦点位于侧栏"}
    Owner -->|否| Pass["交给正文 大纲或其他控件"]
    Owner -->|是| Exclude{"输入 组合 菜单 拖动 修饰键或已消费"}
    Exclude -->|是| Pass
    Exclude -->|否| Order["从 Store 取完整分组顺序和活动索引"]
    Order --> Choose["夹取相邻项或无活动时选首末"]
    Choose --> Activate["一次激活并立即显示选中反馈"]
    Activate --> Ensure["滚入可见区域 焦点保留侧栏"]
    Ensure --> Load["可取消地加载最后活动文档"]
```

容器设置真实可达焦点和可见样式，点击非交互空白/品牌/分组标题时聚焦容器；pointer handler 不抢普通按钮、文本选择、内部拖动和菜单默认行为。普通按钮上的上下键可导航，Enter/Space 保留动作，hover 不改变焦点。

起点使用 activeDocumentId。完整顺序为 pinnedIds + readingIds，首尾夹取不循环；无活动项时下选首项、上选末项；空列表直接返回。容器/按钮焦点不强制跳到条目，活动结果不触发正文 focus。

有焦点的行被窗口化回收前转移到容器；仅对支持 aria-activedescendant 的语义容器使用该属性，不为普通 region 添加无效角色组合。选中行/辅助状态报告当前文档，分组/位置/总量与完整数据一致。

## 5. 窗口化与逻辑拖放

采用单一滚动容器、固定 36 px 文档行、两组标题/空状态/占位高度模型。数据索引包含 row kind、documentId、group、logicalIndex 和 y-offset，二分查可见范围；初始 overscan 每侧 10–20 行，默认窗口同时挂载文档行不超过 200。

现有 SidebarDrag 依赖 DOM query rows 求落点，必须改为注入逻辑几何接口：`itemAtOffset(y)`、`groupAtOffset(y)`、`beforeIdAt(y, excludingId)`、`ensureVisible(id)`；不能只给当前 DOM 套一个虚拟容器。拖动自动滚动和插入线使用完整逻辑模型，空组/首末/跨组均可投放。

指针捕获宿主固定在容器或独立拖动层，不能随源行回收消失。悬浮 ghost 只在拖动期间存在，源行留逻辑占位。取消、Escape、pointercancel 恢复，不激活或重排；成功仅提交 MoveTarget 一次。

文件名动画/ResizeObserver/tooltip 随行挂载/释放，仅可见 hover 的溢出名称动画。行 view 的 `data-document-id` 和事件身份校验随复用更新，不能把旧闭包绑定到新文档。

## 6. 分栏偏好

图 D03-10：默认与手动比例的状态。

```mermaid
flowchart LR
    Initial["新安装或首次升级"] --> Minimum["minimum 源文 260 CSS px"]
    Minimum --> Manual["拖动或键盘调整"]
    Manual --> Ratio["ratio 保存用户偏好"]
    Ratio --> Clamp["窄窗仅夹取有效宽度"]
    Clamp --> Ratio
    Ratio --> Reset["双击或 Home"]
    Reset --> Minimum
    Minimum --> Resize["窗口变化 预览吸收余量"]
    Resize --> Minimum
```

设正文区域 W ≥521，contentWidth=W−1；minimum 源码为 260，预览为 W−261。ratio 按 sourceRatio×contentWidth 夹在 [260, contentWidth−260]。宽度单位 CSS px；W 不含左右栏，1 px 分隔布局/6 px 命中延续现有实现。

拖动中仅改变临时视图，确认后写设置，取消恢复策略和值；未移动的 pointerup 不将 minimum 转成 ratio。键盘左右每次 2 个百分点，Home 回 minimum，End 使预览最小。旧 localStorage/会话 splitRatio 不作为新权威源。

ResizeObserver 更新 sourceViewport、预览测量和 Markdown 映射，重排保留选区/语义锚点。继续保留跨 iframe 捕获、Escape 后等待物理松开的修复；HTML 始终不折行，源码焦点亮度不变。

## 7. 模块出口

T03-016–022 覆盖 Store 索引、区域焦点、虚拟行、逻辑拖放、共享树与分栏；AC03-07–19/56–60 和千文件 PERF03-04/05 联合验证。不能只测空列表/已聚焦单行，或因窗口化失去未挂载文档的键盘顺序。
