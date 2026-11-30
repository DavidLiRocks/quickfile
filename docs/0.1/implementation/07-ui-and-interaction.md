# 07 界面组件与交互设计

## 1. 界面组件

```mermaid
flowchart TB
    App["AppShell"] --> Sidebar["DocumentSidebar：228px"]
    App --> Main["ReaderWorkspace"]
    App --> Outline["OutlinePanel：216px / overlay"]
    Sidebar --> Open["OpenButton / DropHint"]
    Sidebar --> Pinned["固定分组 / DocumentRow"]
    Sidebar --> Recent["最近打开分组 / DocumentRow"]
    Main --> Toolbar["DocumentToolbar"]
    Main --> Host["RendererMount / 空状态 / 错误"]
    Host --> Single["PDF 或 HTML 单阅读区"]
    Host --> Split["MarkdownSplitView"]
    Split --> Source["源文 / 行号 / 独立滚动"]
    Split --> Divider["可拖动分隔线"]
    Split --> Preview["预览 / 图表 / 独立滚动"]
    App --> Overlay["ContextMenu / DiagramDialog / Toast"]
```

组件只接收 view model 和回调，不读取 Rust 文件或格式私有状态。DocumentRow 以 `documentId` 为稳定键；切换格式不重建整个外壳，不因 pin 或 MRU 重新排序丢失键盘焦点。

## 2. 布局计算

主布局采用 CSS Grid；侧栏 228 px，大纲非覆盖时 216 px，其余给阅读区。Markdown 两栏最小各 260 px，分隔线初始 8 px，工具栏高度初始 44 px；这些是实现初值，视觉调试可微调但不能破坏最小可用范围。

```mermaid
flowchart TD
    Size["窗口 / 侧栏 / 大纲状态变化"] --> Narrow{"窗口宽度小于 1100px？"}
    Narrow -->|"是"| Overlay["大纲打开时采用覆盖面板"]
    Narrow -->|"否"| Inline["按用户偏好占固定列"]
    Overlay --> Space{"Markdown 阅读区至少 528px？"}
    Inline --> Space
    Space -->|"否"| Collapse["临时收起侧栏，保留偏好"]
    Space -->|"是"| Keep["保留可用布局"]
    Collapse --> Clamp["钳制分栏比例到两侧最小宽度"]
    Keep --> Clamp
```

- 窗口默认约 1180×800，最小 800×560；首次大纲显隐按 spec 判断，后续以持久化偏好为准。
- 区分 `preferredSidebarVisible` 和因空间不足的 `effectiveSidebarVisible`，临时收起不能覆盖用户偏好；空间恢复后还原。
- 分隔线 pointer capture，rAF 更新布局；拖动结束再持久化，途中通知块映射重测。键盘左右箭头每步 2%，Home/End 到合法边界。
- 大纲 overlay 有关闭按钮，点击外部或 Escape 关闭；不覆盖所有阅读入口。Markdown 不转为上下布局。

## 3. 工具栏与视图状态

| 格式 | 主要控件 | 行为 |
| --- | --- | --- |
| 公共 | 文件名、重新加载、大纲开关、侧栏开关 | 长名省略并提供路径 tooltip；局部资源问题汇总入口 |
| PDF | 上一页、当前页输入/总页数、下一页、缩放/适宽 | 无效页码不触发导航，缩放保存页内锚点 |
| Markdown | 同步滚动开关 | 每文档保存；源文与预览标题清晰 |
| HTML | 公共控件 | 不出现运行脚本、导航地址栏等浏览器能力 |
| 图表块 | 放大、查看源码、失败时重试 | 只操作当前块，不新增左侧文档 |

加载动画只表示正在进行的操作；初始错误显示可执行动作。重载有独立轻量状态，失败后旧内容仍可读。资源诊断汇总为“有 N 个资源未加载”，展开列原因及显示名，避免一次缺图触发一次弹窗。

## 4. 左栏、菜单与 pin

固定分组和最近打开分组都使用普通可聚焦条目，活动态加文本/图标标记并设置 `aria-current`。pin 图标常驻，关闭/切换 pin 的按钮可在 hover 或 focus-within 显示；不要把嵌套 button 放入另一个 button。

DocumentRow 可以是可聚焦容器，文件激活区与操作按钮为同级。右键菜单提供固定/取消、关闭；键盘 ContextMenu/Shift+F10 可打开，Escape 关闭并归还焦点。菜单不新增“关闭全部”等 spec 未定义动作。

文档去重/合并后保留活动焦点到最终条目；关闭当前行时优先聚焦被激活的 MRU 行，没有剩余行则聚焦“打开文件”。列表排序变动遵循键盘所指向的文档身份，不按变化后的数组下标误激活其他文件。

## 5. 大纲树

采用 tree/treeitem 语义和 roving tabindex：上下移动可见项，右键展开或进入子项，左键折叠或回父项，Enter 定位；标题长文本 tooltip 显示全文。大纲滚动与正文滚动各自独立。

自动高亮不是自动焦点：滚动正文只更新 current 状态，不抢走键盘；必要时让当前高亮项在大纲区域内可见，但用户正在大纲滚动时不强行滚回。点击折叠按钮只改变展开状态，不触发正文定位。

## 6. 快捷键与焦点规则

| 按键 | 动作 | 边界 |
| --- | --- | --- |
| Cmd/Ctrl+O | 打开文件 | 打开原生多选；取消不改状态 |
| Cmd/Ctrl+W | 关闭活动文档 | 有图表 modal 时先按 modal 关闭规则处理，不直接退出应用 |
| Cmd/Ctrl+Shift+P | pin/取消 pin | 无活动文档时禁用；不出现命令面板 |
| Tab / Shift+Tab | 控件遍历 | 无不可退出的焦点陷阱，modal 除外 |
| Escape | 关闭菜单/overlay/图表 modal | 处理最上层浮层一次，不级联关闭文档 |

原生应用菜单映射和前端键盘监听都进入同一个 CommandRouter，以操作 ID 去重，避免 Cmd+O 连开两个选择器。文本选择复制保持系统行为，不拦截复制键。原生对话框回到应用后恢复触发控件焦点。

## 7. 主题与可访问性

外壳跟随 `prefers-color-scheme`；Markdown 使用应用主题；PDF 和 HTML 保留作者配色，iframe 基础底色为中性可读色。C4 固定配色使用适合底色，不对 SVG 强制反色。

控件必须有可访问名称、可见焦点、至少可辨认的操作区域；不能只靠颜色区分活动/错误/pin。降低动画设置下避免平滑位移动画；本版本不引入会影响滚动对照的动画过渡。

图表图片使用作者可用标题或“某类型图表”的替代文本；提供源码切换供文本阅读。它不等于完整无障碍语义图形，0.1 不自动生成图表内容摘要。

## 8. 空状态和错误动作

| 状态 | 展示 | 可执行动作 |
| --- | --- | --- |
| 无文档 | 打开按钮、支持格式、拖放说明 | 打开文件 |
| 无大纲 | 对应格式的明确空状态 | 关闭大纲继续阅读 |
| 文件消失/权限失效 | 失败条目与原因 | 重试、重新选择、关闭 |
| 格式不支持/超限 | 文件名与具体限制 | 关闭或选择其他文件 |
| Markdown 主解析失败 | 左原文可读、右侧错误 | 重新加载 |
| 图表失败/暂缓格式 | 块级类型/原因/代码 | 查看源码、支持类型可重试 |
| 会话损坏 | 外壳可用，一次性恢复提示 | 继续使用/重新打开文件 |

错误动作通过 Controller 发意图，不能在组件内部另写一套文件打开或保存逻辑。关闭失败项同样要从会话移除，不能下次重启又出现。
