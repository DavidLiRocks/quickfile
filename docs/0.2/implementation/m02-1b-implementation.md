# M02-1B UI 与交互实施

日期：2026-12-01。范围：T01-04–07。代码及本轮自动化验证已完成，待 root 派发独立 review；本报告不声明完整 0.2 或真实桌面 AC 通过。共享目录直接修改，无 commit/push。

## 实现与对接契约

AppShell 消费领域 Store 的 `order` / `documentGroups(state).reading`，没有另建文档顺序或活动状态。新增四个 UI 模块：

| 文件 | 负责内容 |
| --- | --- |
| `src/ui/filename-label.ts` | 实际尾部省略、独立原文宽度测量、300ms 延迟与 30px/s 单程滚动、字体/宽度重算、减少动态效果与拖动暂停 |
| `src/ui/icons.ts` | 列表与顶栏共用类型/语言图标，以及本地 SVG 操作图标 |
| `src/ui/sidebar-drag.ts` | 6px 阈值、ID 锚点落点、同组/跨组/空组、占位/ghost/插入线、边缘滚动、取消、尾随 click 抑制 |
| `src/ui/layout.ts` | preferred/effective 布局计算；两侧 pointer capture、跨 iframe 临时捕获层、rAF、取消、键盘/双击调宽 |

`ShellActions` 新增必填 `adjacent(direction: 'previous'|'next'): void` 与 `move({documentId,targetGroup,beforeId}): void`。Controller 已提供真实 Store 动作入口。直接构造 AppShell 的旧 fixture 需要实现/显式 no-op 这两个回调；`tests/diagrams/navigation-fixture.ts` 的调用方迁移由 root 完成。

`AppController.navigateAdjacent` / `move` 同步提交 `NAVIGATE_ADJACENT` / `MOVE_DOCUMENT`。`activate` 与 `pin` 亦同步提交，并保持 `Promise<void>` 调用兼容。列表选择不再等待 `operations`、旧读取或 session flush；持久化仍交给原来的单个 SessionCoordinator。新动作已加入持久化集合，NAVIGATE 已加入 renderer generation 驱动。

open/close/reselect/link 的注册/释放仍使用原来的队列。同步导航可在异步 reselect 等待时发生，因此新增返回后的 intent 检查：过期重选结果按与旧 link 相同的规则收回新注册、或为既有文档采纳最新 owner，不激活、不合并移除原条目。关闭 flush 完成后不再重复抢回焦点。CommandRouter 原有键盘/原生命令去重与 link facade 保留，无需改其源文件。

## 列表、焦点与顶栏

- 分组统一为“固定阅读”和“阅读列表”，保留稳定的行 DOM 身份；每行 36px、图标区 20px，完整名称/路径及读取状态进入可访问名称。
- 行操作 28×28px，常态 `display:none`，不预留宽度；hover/focus-within 时让出真实宽度。操作按钮与激活按钮为同级，icon 点击不排序、不激活。
- 溢出名称使用真正的 CSS 尾部省略。独立测量层避免 WebKit 将超宽 inline-block 直接裁切而不画省略号；动画仅移动显示文本，结束停住，离开复位。
- pointer 排序使用 `{documentId,targetGroup,beforeId}` 一次提交，不改变活动文档/正文焦点。拖动期间显露空固定组；无效落点、Escape、pointercancel 放弃临时状态。Escape 后直至真实 pointerup 的尾随 click 被抑制，避免 WebKit 误激活。
- Shift+F10/右键菜单提供组内上/下移、跨组、移除；组内边界禁用，移动后焦点跟随文档。
- 侧栏无修饰上下键按 pinned+reading 立即切换、首尾钳制并保持侧栏焦点；菜单/输入/正文/大纲/拖动不误消费。加载完成不重新聚焦正文。
- 中间顶栏 44px 单行“类型 icon + 名称 + 重载/大纲/全屏 icon”；收起 icon 移至左分割线。大纲顶部只有单行标题，无内部关闭入口。

## 布局与中间细线

LayoutState 的 `sidebarWidth` / `outlineWidth` 保存 preferred 宽度，effective 布局按窗口和当前单/双栏计算；先覆盖大纲，再在不足时临时收 sidebar，恢复空间后还原偏好。两侧拖宽 8px 命中、8px 键盘步长、Home/End、双击 228/216px，拖动与 28px 收起按钮命中独立。拖动途中只预览布局，松开才保存；Escape/pointercancel 恢复。

Markdown 中线改为 1 CSS px 布局线及总 6px 透明命中区，不另占宽，最小对照宽 521px，两侧各至少 260px。支持 pointer capture/临时捕获层、2% 键盘步长、Home/End、双击 50:50 与取消恢复，沿用原阅读锚点和源行映射。

WebKit 在 fr 比例恰好落到 minmax 最小边界时实测会留下未分配空白，因此第一内容列使用测量后的 CSS px、末列用 fr 填满，仍保持 1px 中线与两侧最小值。窗口收窄只钳制 effective 比例；取消保留 preferred 比例，键盘从当前 effective 比例前进。新增测试同时断言三列总和恰好填满正文。

Markdown 的 readState/capture 与 HTML 的 position/restore/capture 均保留 `mode/wrap/splitRatio/codePreviewFormatting`，避免阅读事件抹掉新增偏好。HTML 现阶段仍是原静态单预览，新增 HTML 源文对照属于 M3。

## 命令、结果与证据

| 命令 | 本轮结果 |
| --- | --- |
| `npx playwright test --config tests/integration-shell/playwright.config.ts` | **52/52 通过**；Chromium 26、WebKit 26，约 32.5s |
| `npx vitest run` | **37 文件、347/347 通过**（共享目录当次快照，含并行模块当时的测试） |
| `npm run typecheck` | 通过；上下游 fixture 合流后全库通过 |
| `npx eslint src/ui src/app/controller.ts src/renderers/markdown/adapter.ts src/renderers/html/adapter.ts tests/integration-shell` | 通过 |
| `git diff --check` | 通过 |

新增 `experience.spec.ts` 每浏览器 15 项，覆盖读取/会话保存双阻塞下的同步连续导航、跨组/首尾/修饰键/菜单过滤、36px/零占位/类型 icon、300ms/30px/s/reduced-motion、拖动阈值/空组/取消/无效/边缘滚动、菜单排序、两侧键盘/取消/默认/收起命中、窄窗 preferred 恢复、中线 1px/6px/2%/取消/复位/布局填满、HTML iframe 捕获层、重启、code/text unavailable 和过期 reselect。

原 `shell.spec.ts` 每浏览器 11 项继续覆盖 MD/PDF/HTML 独立阅读位置与重启、大纲键盘/折叠/高亮、原生/键盘去重、图表浮层关闭、800px 布局/深色、资源与可信链接、失败重载保留正文、HTML 生产 CSP、重选合并和退出保存失败。只更新 0.2 明确改变的菜单名称、目标身份合并期望；长列表增至 30 个单行条目以持续覆盖溢出，顶部焦点断言改为目标行可见，不要求 nearest 滚动恰好到 scrollTop=0。

[浏览器结果、每项状态与本次 UI 文件 SHA-256](./m02-1b-attachments/browser-results.json)。最终截图已人工查看，确认实际尾部省略、单行控件和细中线：[Chromium](./m02-1b-attachments/shell-chromium.png)、[WebKit](./m02-1b-attachments/shell-webkit.png)。这些测试运行真实产品 Shell/Controller/三格式 adapter，NativeClient 由 fixture 提供，不是安装包验证。

## 边界与未验项

1. Markdown 仍是旧只读源文+预览，保留对照状态/同步滚动控制区；编辑、保存、实时预览、完整能力工具栏/统一诊断浮层属于 M2–M3。旧资源诊断展示尚保留，未宣称 T03-05 完成。
2. 原生系统全屏属于 M4；入口明确禁用并说明“尚未接入”。code/text 尚无 adapter 时显示 ADAPTER_UNAVAILABLE，未借用 Markdown 渲染。未扩大 Rust 权限或调用预检全屏接口。
3. 本 chat 未改 domain/store/session、Rust、NativeClient、editor/formatter、package/锁文件，也未改 tests/domain/editor/formatters。同步导航仅消费已冻结领域动作。
4. 尚待真实 WKWebView/安装包的物理 pointer、跨 iframe 调宽、原生菜单和系统减少动态效果验证；Playwright WebKit 不替代这些证据。dirty 缓冲区切换/移除保护与编辑选区需 M2 产品接入后验证。
5. 独立 review 由 root 派发。后续具体发现回本 chat 修复，不将本轮自动化通过等同独立 review 已通过。

## 独立 review 修复补记（2026-12-01）

RV02-M1-001 / 002 已完成代码修复和作者定向回归，新增浏览器 22 项，最终外壳套件 74/74 通过。源文件已冻结供 root 协调复验与 M2D 接线；原 review 状态由独立 reviewer 更新。具体逻辑、代码 SHA-256、命令、未验点见[修复交接报告](./m02-1b-review-fixes.md)。上文 52/347 是初次交付证据，后续修复以新报告对应指纹为准。
