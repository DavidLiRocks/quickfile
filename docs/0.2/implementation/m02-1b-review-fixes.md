# M02-1B：RV02-M1-001 / 002 修复交接

日期：2026-12-01（Asia/Shanghai）。本轮源文件已冻结，Controller/Shell 可交由 root 协调原 reviewer 复验与 M2D 接线。作者回归已通过，原独立审查状态仍等待 reviewer 更新；未 commit。

## RV02-M1-001

修改 `src/app/controller.ts`：picker、acceptBatch 和 native drop 在接收意图时捕获同一 navigation epoch；pending drop 在恢复期间也保留 receipt epoch。过期的排队 picker 在显示原生对话框之前退出；已返回的成功登记批次仍被采纳并续接 registrationId，使用 `activate:false` 保留较新的选择和焦点。空列表由最后成功项建立合法默认选择，但过期结果不抢焦点。

当前 picker 正常激活最终成功项；取消/失败只有在 epoch 仍有效时才恢复 opener。点击当前行也重申导航意图，防止旧 picker 覆盖该选择。保留原登记队列、关闭 release owner 及 link/reselect 生命周期。

## RV02-M1-002

修改 `src/ui/layout.ts` / `src/ui/shell.ts`：WidthSplitter 明确调用 `end()` 清理临时状态；取消不再调用 `preview(origin)`，而是清除 Shell.previewLayout 并依据当前领域状态重算 effective 布局，不提交或覆盖 preferred 宽度。

WebKit 实测从 Escape 直接释放 pointer capture 会吞掉原 pointerup，使下一次按钮 click 错投给分隔线。因此取消后停止所有调宽、移除临时覆盖层并立即清除布局预览，同时保留惰性的 capture 至真实 pointerup/lostpointercapture；后续释放、下一次手势与 dispose 都清理监听。取消后首次显隐、键盘调宽、切文档以及 400px 偏好被窄窗覆盖面板裁为 380px 的恢复均有正确预期回归。

## 实测

| 命令/范围 | 结果 |
| --- | --- |
| `npx playwright test --config tests/integration-shell/playwright.config.ts` | **74/74 通过**，Chromium 37 + WebKit 37，约 41.3s；其中新增 review 回归 22 项，原外壳/三格式回归 52 项 |
| `npx vitest run tests/ui/controller-intent.test.ts tests/domain/controller-order.test.ts tests/domain/controller-window.test.ts tests/domain/command-router.test.ts` | **22/22 通过**；新增意图/所有权回归 10 项 |
| `npx vitest run --config docs/0.2/implementation/review-m02-1-attachments/vitest.config.ts docs/0.2/implementation/review-m02-1-attachments/intent.test.ts` | 原 review 的两个失败断言 **2/2 通过**，活动项 B、旧 focus 恢复次数 0；此为作者复跑，不替代 reviewer 复验 |
| `npx vitest run --reporter=json --outputFile=/tmp/fast-file-m1-review-fix-unit.json` | 共享目录当次 **45 文件、441/441 通过** |
| 定向 ESLint（Controller、layout、Shell、tests/ui、fixture、review-regressions） | 通过 |
| 全库 typecheck | 本轮 review-regressions 字段 union 报错已修；最后运行仍有并行 editing-runtime / product-editing / system-open 测试合流错误，未修改其所有者文件，也未等待其合流 |

新增回归分别验证：排队 acceptBatch / picker / native claim 前后出现新箭头，恢复前的 pending drop，当前成功正常激活，取消 picker 焦点，既有/新 registrationId 保留且不误 release，空列表默认选择；两侧 × Escape/pointercancel × 两浏览器取消后立即显隐、8px 调宽及切文档，另测 preferred 被裁剪后取消与恢复。fixture 仅增加可控 picker/drop gate，未改原断言以屏蔽回归。

## 冻结指纹

| 源文件 | SHA-256 |
| --- | --- |
| `src/app/controller.ts` | `2503631341f499c831380d1ca153df85b3a869636664914f403c9696b72fa656` |
| `src/ui/layout.ts` | `1b0ba4e986214d04f4e4f2729110557bb0fbf1517904a4f26ca2778a569668e3` |
| `src/ui/shell.ts` | `4e4db6e3e777d1ff19d4b06a7fffa99a92d61601514d45ff2200402144bd22d7` |

[源码与测试前后指纹（stable=true）](./m02-1b-review-fix-attachments/source-fingerprints.json)、[74 项浏览器逐项结果](./m02-1b-review-fix-attachments/browser-results.json)、[单元摘要](./m02-1b-review-fix-attachments/unit-summary.json)。指纹稳定结论限于列出的 6 个修复/测试文件，不覆盖并行修改的 renderer/editor/system 模块。

本轮没有修改 MD/HTML renderer、domain/store/session、NativeClient、Rust 或编辑模块。真实安装包/WKWebView 物理输入及原生对话框内输入未验；picker 意图竞态使用可控 native fixture，不声称能在原生模态对话框内点击后台侧栏。独立复验由 root 派原 M1 reviewer 执行。
