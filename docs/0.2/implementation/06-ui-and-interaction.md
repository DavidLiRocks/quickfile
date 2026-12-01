# 06 界面结构、布局与交互设计

## 1. 工作区线框与组件树

```text
┌──────── Sidebar ────────┬────────── DocumentHeader：44 px ──────────┬── OutlineHeader ──┐
│ Fast File / 打开文件    │ 类型 icon  文件名…       重载 大纲 全屏  │ 文档大纲          │
│                        ├────────── ActionToolbar：40 px ──────────┤                   │
│ 固定阅读               │ 视图 │ 当前格式编辑/阅读工具 │ 保存 异常  │ 目录树            │
│ 类型  文件 A           ├───────────────────┬─┬────────────────────┤                   │
│ 类型  文件 B     pin × │ EditorHost        │ │ PreviewHost        │                   │
│                        ◀                   │ │                    │                   │
│ 阅读列表               │ 源文 / 独立滚动   │ │ 渲染 / 独立滚动    │                   │
│ 类型  文件 C…          │                   │ │                    │                   │
│ 类型  文件 D           │                   │ │                    │                   │
└────────────────────────┴───────────────────┴─┴────────────────────┴───────────────────┘
       hover/focus 才显示行操作                 ↑
                                   布局列 1 px，透明命中总宽 6 px
```

```mermaid
flowchart TB
    Shell["AppShell"] --> Sidebar["Sidebar / 两组 DocumentRow"]
    Shell --> Workspace["DocumentWorkspace"]
    Shell --> Outline["OutlinePanel / 单行标题 + Tree"]
    Shell --> Layers["LayerHost / Menu / Popover / Dialog"]
    Workspace --> Header["DocumentHeader / FilenameLabel"]
    Workspace --> Toolbar["ActionToolbar / 能力列表"]
    Workspace --> Body["ReaderBody / 单栏或对照"]
    Body --> Editor["EditorHost"]
    Body --> Splitter["轻量 Splitter"]
    Body --> Preview["PreviewHost"]
    Sidebar --> Row["类型 icon + FilenameLabel + RowActions"]
```

组件接收 view model 和动作回调，不读写原生文件。DocumentHeader 与 DocumentRow 复用 FilenameLabel 和类型图标配置。AppShell 保持稳定，不因活动文档或 pin 重排整个 DOM。

## 2. 布局算法与分隔线参数

| 参数 | 初值与边界 |
| --- | --- |
| 左栏 | preferred 228 px，180–420 px |
| 大纲 | preferred 216 px，180–400 px；覆盖模式不超过窗口宽减 320 px |
| 单栏正文 | 最小 320 px |
| 对照正文 | 两侧各最小 260 px + 布局线 1 px，总最小 521 px |
| 外侧栏分隔线 | 可见约 1 px、命中至少 8 px；键盘每步 8 px |
| 源文/预览分隔线 | 可见/布局均 1 px、命中总宽 6 px；键盘每步 2 个百分点 |

```mermaid
flowchart TD
    Input["窗口尺寸 / 视图 / 用户偏好变化"] --> Clamp["钳制偏好到合法范围，计算正文最小宽"]
    Clamp --> Fits{"双侧栏并列后正文可用？"}
    Fits -->|"是"| Inline["大纲并列；侧栏按偏好"]
    Fits -->|"否"| Overlay["大纲改右侧覆盖，限制覆盖宽度"]
    Overlay --> Left{"保留左栏后正文可用？"}
    Left -->|"是"| Keep["保留左栏"]
    Left -->|"否"| Hide["临时收起左栏，不改偏好"]
    Inline --> Ratio["按正文实际宽度钳制分栏比例"]
    Keep --> Ratio
    Hide --> Ratio
```

拖宽时按当前正文最小宽进一步限制可拖上界；空间不足不能拖到负宽或将内容挤没。自动收起/覆盖与用户显隐分开保存，空间恢复后重新计算。首次大纲显隐延续 0.1 的宽窗口默认策略，之后以用户偏好为准。

源文/预览采用等价 `minmax(260px, left) 1px minmax(260px, right)` 三列结构，6 px 命中区绝对定位居中叠放，不作为 grid column。禁止沿用旧 8 px 宽沟槽；hover/focus 只加深线色，不扩宽。不共享会把外侧栏宽度、步长强制套用的样式常量。

通用 Splitter 管理 pointer capture、rAF 批量更新、起始快照和取消。跨 iframe 时临时捕获层只在拖动期间存在；结束/取消/销毁均移除。中间线双击 50:50，外侧线双击 228/216；Home/End 到合法范围。每文档比例与用户栏宽在结束后持久化，途中只更新有效布局与测量。

## 3. 单行文件名与悬停操作

- 行高初值 36 px，类型 icon 区 20 px；文件名 flex 项允许收缩并设置 min-width:0。路径、类型文字、时间、状态不能另起一行。
- 常态行操作区 `display:none` 或等价零布局宽度；hover/focus-within 后显示，并由该状态下的文件名区域让出按钮宽度。不要只把按钮 opacity 设为 0 而保留 flex 宽度。
- pin/移除按钮至少 28×28 px，有 aria-label/tooltip；所属组已表达固定状态，不额外常驻 pin。操作区与激活区为同级，避免 button 内嵌 button。
- FilenameLabel 的完整文本宽度用独立内层测量，可见宽度取让出操作区后的实际值；默认末尾省略。hover 名称 300 ms 后滚动，距离为 max(0, textWidth - viewportWidth)，时长为距离/30 s。
- 动画只作用于文本 translateX；到尾部停住，离开复位。ResizeObserver、字体、名称及操作区变化使旧动画失效；减少动态效果时只用全文提示。
- 拖动列表/分隔线期间暂停名称动画；非溢出、hover 行其他区域均不启动。完整名称和路径通过 tooltip 与可访问名称提供。

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> RowActive: 行 hover 或 focus
    RowActive --> Waiting: 文件名 hover 且溢出
    Waiting --> Scrolling: 300 ms
    Scrolling --> End: 已到文本末尾
    Waiting --> RowActive: 离开名称
    Scrolling --> RowActive: 离开名称或开始拖动
    End --> RowActive: 离开名称
    RowActive --> Idle: 行 hover 与 focus 都结束
```

## 4. 内部拖动排序

内部使用应用管理的 pointer 拖动，超过 6 px 才开始；操作按钮不参与。ghost、原位占位、目标组和插入线在 LayerHost 呈现，不借助操作系统文件拖动路径。

目标计算转换成 `{documentId,targetGroup,beforeId}`，交给 DocumentStore 一次提交。组为空时临时显示可投放区域；靠近滚动边缘按帧自动滚动并重算目标。无效落点/Escape/pointercancel 丢弃临时状态。拖动不调用 ACTIVATE，不触发保存/关闭。

Tauri 外部文件 Drop 继续走 broker 注册队列；不得将内部 ghost 解释成新文件。键盘排序通过 Shift+F10 菜单的上移/下移/跨组操作，不占用普通上下键。

## 5. 侧栏上下键与焦点设计

```mermaid
flowchart LR
    P1["固定 A"] -->|"下键"| P2["固定 B"]
    P2 -->|"下键跨组"| R1["阅读 C"]
    R1 -->|"下键"| R2["阅读 D"]
    R2 -->|"上键"| R1
    R1 -->|"上键跨组"| P2
    P2 -->|"上键"| P1
```

事件入口要求焦点位于左侧栏、无修饰键、未被输入框/菜单/浮层/拖动处理。以当前 active 为起点遍历拼接序列；立即激活目标并聚焦其行，无需 Enter。首尾钳制，跳过标题和空组，失效文档仍可选。

对已处理箭头 preventDefault，只把目标行 scrollIntoView nearest；正文不抢焦点。连续 key repeat 使用同步更新后的 active，加载异步结果不能倒退选择。focus owner 按 documentId 和区域记录，不按列表下标或渲染 DOM引用保存。

Tab 进入当前活动行；focus-within 显示行操作，继续 Tab 可访问 icon。离开侧栏后上下键恢复编辑/阅读/大纲本来语义。菜单拥有的上下键只移动菜单项，不切文档。移除或重选合并后焦点落到最终有效文档；空列表落到打开入口。

## 6. 单行顶栏、工具栏和大纲

DocumentHeader 始终为“类型 icon + 名称 + 重载/大纲/全屏 icon”；名称让出控件空间，不增第二行。左栏开关叠在侧栏分割线上，收起后保留左边界展开入口。

ActionToolbar 从能力表生成公共和专属命令，替代原源文/预览标题行。使用 ResizeObserver 计算单行容量，将次要工具放进更多菜单，视图/保存/异常优先保留。命令不支持则不展示，暂不可用则禁用并解释；状态与处理函数来源统一，不能只渲染按钮。

大纲顶部只有单行标题，不保留内部关闭按钮/菜单；中间顶栏的大纲 icon 是显隐入口。覆盖模式允许点击外部或 Escape 收起。树继续 roving tabindex、左右键折叠、上下键移动；更新当前章节只改变高亮，不抢编辑焦点。

## 7. 浮层、异常与可访问性

LayerHost 按 menu/popover/dialog 管理层级和焦点返回。异常浮层锚定工具栏 icon，最大高度初始取 min(360 px, 可用高度)，内部滚动；新问题只更新数量。原有 notice 横栏与资源 details 块移除。

首次读取失败仍在正文显示恢复空状态，保存冲突使用明确取舍对话框。保存失败有即时临时反馈与诊断，不能只换 icon 颜色。文件名 tooltip 不截获行点击，浮层打开后不因 pointer 离开 trigger 立刻消失。

非全屏 Escape 只处理当前最上层操作；全屏优先退出并收起应用浮层，见 07。图标使用统一轻量 SVG 注册表、受控本地资源和可访问名称；状态兼有文字/形状，焦点清晰，主题遵守 spec。

## 8. 验收重点

覆盖 AC02-04–19、20–22、41–42、49、53–54。截图/录屏与尺寸断言同时检查 1 px 布局、6 px 命中、常态操作零占位、30 px/s 名称滚动及窄窗口；浏览器测试之外，真实 WKWebView 验证跨 iframe 拖动、箭头焦点、原生菜单和减少动态效果。
