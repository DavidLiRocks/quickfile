# RV02-SEARCH-001 修复与自验报告

日期：2026-12-01。作者自验已通过，审查项仍交 root 独立复验后关闭；不修改 root 的 review-m02-3b.md 状态。

## 问题与修复

确认原实现的问题：给 HTML body 追加固定 overlay，仍然改变 `body > p:last-child` 和全局结构选择器。未包裹文字不足以保证作者版式不变。

HTML 现在使用 `src/search/html-range-highlight.ts` 的 `HtmlRangeHighlight`：支持时在 CSS Highlight registry 注册 Range，用独立构造的 adopted stylesheet 只设置该随机命名 highlight 的背景色。没有新增 body/html/head 子节点、属性或 style 元素。清理时仅移除自己持有的 highlight 和 stylesheet，保留其他 stylesheet。CSS API/构造样式表不可用时进入矩形回退。

回退从 opaque frame 发送有限 Range client rects，`src/search/html-parent-highlight.ts` 的 `HtmlParentHighlight` 仅在父应用创建 overlay，矩形裁在 iframe 和父应用可见范围内；完全不修改作者 DOM。Range rects已包含作者body grid/transform/zoom，父端再换算 iframe 的位置/缩放。捕获嵌套滚动、窗口/visualViewport resize、字体与尺寸变化，矩形消息最高约30次/秒。

原 `src/search/range-highlight.ts` 保持不变，仍只供 Markdown/PDF 的应用自有正文区域使用。独立复验应走实际 HTML bridge 或 `HtmlRangeHighlight`，而非继续将仅供应用 DOM 的通用 `RangeHighlight` 直接用于作者 body。

## 有限协议与权限

仍只有 SEARCH/SEARCH_RESULT/NAVIGATE_MATCH/CLEAR_SEARCH；SEARCH_RESULT 增加严格 `operation:'geometry'` 分支，导航回执含 geometry。schema拒绝额外字段、非有限/负数/越界坐标、超过200个rect、超过32768的viewport和无效sequence。父端完整校验 source、token、generation、stamp、当前search wire requestId、navigation requestId、match index及递增sequence；clear/切版本后即刻废止旧几何。旧 navigation/link product-protocol 不变。

父端只读取自己的iframe元素和有限消息，不读取opaque frame DOM；无任意eval、通用代码执行或新资源/磁盘权限。原HTML CSP、sandbox、nonce runner保持原有策略。公开 PreviewSearchTarget/PreviewFindPanel/Host API 不变，产品接线无需变化。

## 冻结证据与指纹

专属证据目录：`tests/search/evidence/rv02-search-001/`。

- `before-source-fingerprint.json` 在修改前冻结。原通用 RangeHighlight SHA-256 为 `568f3569959cf36e4313294e578ca373be137f889d9cb0f40a748d5e9b50a03d`，与 root 原探针一致；原探针也原样复制为 `root-author-layout-probe.json`。
- `after-source-fingerprint.json` 列出修后搜索源码/HTML入口及相关测试的逐文件哈希；聚合为 `f9674c94f488d693f7e29f4e7bd0e1a70b9c126facc7e839e229fcbb94a352e8`。原通用 RangeHighlight 的哈希仍相同，HTML调用路径已替换。
- `chromium-css-layout.json`、`chromium-rects-layout.json`、`webkit-css-layout.json`、`webkit-rects-layout.json`：各含原样本、全局:last-child、body grid+transform+zoom的高亮前/中/清理后DOM、几何及SHA-256。每组DOM SHA均完全一致，实际截图像素有高亮变化且清理后与原截图逐字节相同。
- 四组 `*-before.png` / `*-highlight.png` 为真实绘制截图，没有用mock高亮代替。

| 原样本观测 | Chromium CSS / 回退 | WebKit CSS / 回退 |
| --- | --- | --- |
| 段落 top | 60 → 60 → 60 | 60 → 60 → 60 |
| computed margin-top | 60px → 60px → 60px | 60px → 60px → 60px |
| body 子节点数 | 1 → 1 → 1 | 1 → 1 → 1 |
| 作者DOM SHA-256 | 前/中/后相同 | 前/中/后相同 |
| 高亮绘制/清理 | 真实像素变化/恢复 | 真实像素变化/恢复 |

## 最终验证

| 检查 | 结果 | 证据 |
| --- | --- | --- |
| 搜索单元，含有限geometry schema、伪造source/token/stamp/request与取消 | 13通过 | unit-final.txt |
| 搜索/版式与本修复浏览器 | Chromium8 + WebKit8，共16通过 | browser-final.txt |
| 原HTML隔离、资源、样式/旧桥协议回归 | Chromium14 + WebKit14，共28通过 | html-regression-built.txt |
| 原HTML单元回归 | 32通过 | html-unit.txt |
| typed preview/SourceViewport/离线formatter回归 | Chromium4 + WebKit4，共8通过 | preview-regression-built.txt |
| 全仓typecheck及本线程typecheck | 通过 | typecheck-all.txt / typecheck-owned.txt |
| 本线程lint及全仓源码lint（排除生成test-results） | 通过 | lint-owned.txt / lint-source-all.txt |

回退测试通过浏览器 init script 仅禁用测试环境 Highlight 构造器，执行同一个真实 bridge。单独验证嵌套滚动20px、父iframe缩放.85与窗口resize后的rect对齐误差<2px；错误nav request、revision、token、generation、match index及旧sequence消息均不能移动高亮，clear后重放也不恢复高亮。

原样本专属 fixture 将同一个可信 defer runner 放在head，使测试 body确实只有一个p，避免产品runner原有script子节点掩盖:last-child回归；生产HTML文档构造与权限未为测试而改变。初跑测试试图从opaque frame替换parent.postMessage，被真实同源隔离拦截；现改在父端只读记录消息，没有放宽隔离，该失败保留在 browser-initial.txt。

复跑：`npx vitest run --config tests/search/vitest.config.ts`、`npx playwright test --config tests/search/playwright.config.ts`；旧桥固定构建回归使用 tests/search/html-regression-built.config.ts（先按原HTML build config生成 /tmp/fast-file-m02-html-m3b），typed使用 tests/search/preview-regression.config.ts。

本轮未运行原生WKWebView安装产物或物理输入验收。自验结果不代替root独立复验结论。未commit/push/rebase，未修改 Controller/main/工作区/原生或package，未撤销他人改动。
