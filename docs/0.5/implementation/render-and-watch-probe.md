# T050-01 · Reader and file watcher baseline

This historical run verifies native reading, selection and file ownership. Selection stays local to the reader. The current [sharing flow](01-system-architecture.md) does not use any of the observed selection data.

2026-12-10 在 macOS 27.2.1（26B7131）、Apple Silicon 验证。任务起点为 `codex/0.5.0-share-with` 的 `8c91902`。Node `26.13.1`、npm `11.20.0`、Playwright `1.65.1`、Rust `1.100.1`、Xcode `27.2`。探针使用合成文件。 [任务 #80](https://github.com/DavidLiRocks/quickfile/issues/80)

## 选区

| 表面 | Chromium 和 WebKit Playwright 实测 |
| --- | --- |
| CodeMirror | 在已挂载源文档按 `Cmd+A`，`EditorView.state.selection.main` 与 `doc.sliceString` 取回包含 `# 选区`、围栏和 `"  first\n    second\n"` 的完整源文。编辑视图的 `documentId` 与活动文件一致。 |
| Markdown | 对已提交预览的代码块建立 DOM `Range`。Chromium 返回 `"  first\n    second"`，WebKit 还包含末尾 `\n`，两者均得到非空的客户端矩形。切到另一份文档后，旧代码块卸载且父文档选区清空。 |
| PDF | 在已提交的 PDF.js 第一页文字层拖选。父文档选区含 `QuickFile`，首尾端点均落在该页 `.qf-pdf-text` 内。 |
| 静态 HTML | 通过正文内双击选中 `StaticSelection`。子文档可读该选区，嵌入页的 `contentDocument` 为 `null`，父窗口选区为空。 |
| 脚本 HTML | 通过正文内双击选中脚本生成的 `ScriptedSelection`。文档脚本也能通过 `selectAllChildren()` 将选区改为 `StaticSelection`。两种选区都只能在子文档读取。 |

The CodeMirror and preview observations describe normal copy behavior. A script can change a child frame's selection. Keep the frame isolated and reject selection messages in both directions. [Protocol tests](../../../tests/html/protocol.test.ts)

## 文件监视和登记

隔离的签名调试 `.app` 使用真实 WKWebView、`AppController`、Tauri IPC、Broker 和 macOS 文件监视。`open -n -a` 经 Launch Services 打开绝对路径含中文和空格的合成文件。独立 Node 进程对源文原路径直接写入或用同目录临时文件执行 `rename`，模拟 Agent 的磁盘保存。探针从现有文件监视入口观察结果。

| 场景 | 实测 |
| --- | --- |
| 干净的活动 A 原地更新 | 写入前后的 inode 相同。源文与 Markdown 预览自动更新，原登记保持有效。 |
| 干净的活动 A 被同路径原子替换 | `rename` 后 inode 改变。路径、文档 ID 和 `fileRef` 保持一致，JS 登记和原生监视切到同一新 `registrationId`，`watchId` 更新。模拟原生采用回执丢失后，仍能恢复回执并刷新。 |
| 有草稿的活动 A 遭到外部写入 | 收到 `EXTERNAL_CHANGED`，草稿和原编辑基线保留。显式放弃草稿后加载磁盘内容。另一项竞态探针也验证了原生采用之后、缓冲区换入之前的输入会保留草稿。 |
| 干净的 A 在 B 活动期间被原子替换 | B 收到后续写入并刷新时，A 缓冲区仍为旧内容。切回 A 后重新建立绑定、换到新登记并刷新源文和预览。 |
| 带草稿的 A 在 B 活动期间被原地写入 | 切回后出现 `EXTERNAL_CHANGED`，草稿、脏状态和原编辑基线保留。 |
| 活动 PDF 被更新 | PDF 页数缩减后页码夹到末页且缩放保留。损坏候选保留旧渲染，有效文件恢复后提交新渲染。 |

当前入口由 `AppController.watchDocument` 传入活动文档。`ExternalUpdateCoordinator.select` 用 `documentId`、`registrationId` 和新的 `activationEpoch` 建立监视并立即发起版本核对。原生 `start_active_watch` 通过 Broker 核验当前登记所有者，用已授权父目录和文件名监视同一路径。通知唤醒 `probe_active_document`，稳定候选经 `adopt_document_probe` 核对完整绑定、磁盘版本与监视序号。文本在 `TextSession.commitExternal` 再校验缓冲区版本和脏状态，PDF 在 staging 渲染成功后交换。 [前端监视](../../../src/app/external-update-coordinator.ts) · [原生监视与采用](../../../src-tauri/src/active_document.rs) · [文本提交](../../../src/app/text-session.ts)

原子替换后仍保留已退休的编辑基线。等待 `flushOwnership()` 后，`runtime.json` 的 `retiredBaselineStillOwned` 返回 `afterInPlace=false`、`afterAtomicReplace=true`、`afterInactiveAtomicReplace=true`。切回场景也复现，且该场景使用正常的原生回执。清理请求持有旧登记，原生采用已将旧基线转给新登记。正文刷新本身成功，残留占用原生基线配额。 [缺陷 #91](https://github.com/DavidLiRocks/quickfile/issues/91) · [修复 PR #92](https://github.com/DavidLiRocks/quickfile/pull/92)

在独立分支将修复 `9bc4a64` 叠加到探针后，用同一套隔离 WKWebView 流程复验。`retiredBaselineStillOwned` 的三个字段均为 `false`，原地写入、静默刷新、草稿保留和切回检查均通过，共 28 项行为检查。 [修复提交](https://github.com/DavidLiRocks/quickfile/commit/9bc4a64)

## 复现命令

在仓库根目录执行。原生探针需要 Apple Silicon macOS 的登录图形会话和可用的 Xcode 工具链。如需指定 Xcode，按本机路径设置 `DEVELOPER_DIR`。

```sh
npm ci
npx playwright install chromium webkit
npm run build:frontend
npx playwright test -c tests/product-editing/playwright.config.ts \
  -g 'The reader supports|file watching loads on demand|real text session keeps drafts'
npx playwright test -c tests/pdf/playwright.config.ts -g 'copies selectable text'
npx vitest run --config tests/m03-2/vitest.config.ts
npm run test:rust

probe_evidence=$(mktemp -d)
QF_M03_2_EVIDENCE="$probe_evidence" QF_M03_2_TARGET="$PWD/src-tauri/target" \
  node tests/m03-2/run-product.mjs
jq '{stage, retiredBaselineStillOwned, checks}' "$probe_evidence/runtime.json"
```

`build:frontend` 生成浏览器桥接与 Rust 测试需要的嵌入资产。实测 Product Playwright 8 项、PDF Playwright 2 项、活动文档 Vitest 46 项、Rust 297 项通过（3 项标记为忽略）、WKWebView 28 项行为检查通过。退役基线所有权为独立诊断字段。`npm run check` 也通过。原生探针首次启动超时，原因是旧探针未挂载 Finder 批量打开客户端，接入生产 `createBulkOpenEntry` 后通过。

## Current regression scope

Verify normal selection, copy, draft protection and external updates with sharing on and off. A selected range must never add a control or trigger discovery. The broker supplies a saved-file snapshot only after a title-bar action. [Snapshot tests](../../../tests/m03-2/snapshot.rs) · [Handoff](03-contracts-and-handoff.md#dispatch) · [Acceptance](06-validation-and-release.md)
