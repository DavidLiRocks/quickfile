# M02-0A 前端预检与交接

日期：2026-12-01。范围 T00-02、T00-03、T00-06 前端。独立入口 `tests/editor/fixture.html`，未修改现有产品入口或原生代码。

已落盘的 T00-07 接口草案：

- `src/editor/buffers.ts`：`BufferStore.open/accept/apply/undo/redo/beginComposition/endComposition/capturePreview/captureSave/acknowledgeSaved/formatSource/releaseClean`。CM `EditorState` 为单一文本源；事务同时管理 EOL、bytes/lines、dirty、共享历史配额。历史不使用 CM 私有字段。
- `TextSnapshot`：`{documentId,bufferRevision,kind,language,text}`；kind/language 从文档能力初始化并随快照传递，不复制保存基线。
- `SaveSnapshot`：`{documentId,revision,baseVersion,bytes}`。仅持有原对象的保存调用方可 ACK 捕获快照；原生集成需保证每文档串行保存，并返回新的 baseVersion。
- `src/formatters/contracts.ts`：`FormatLanguage` 白名单和 `FormatRequest {stamp,language,text}`；stamp 包含 documentId、rendererGeneration、bufferRevision、requestId，`FormatReply` 成功返回临时文本/耗时，失败返回原因。`FormatterClient.format(request,signal)/dispose()` 杀 worker 实现取消和 3s deadline。
- 格式化预览不进入 BufferStore；显式源文格式化通过 `formatSource(id,capturedRevision,text)` 比较版本，并作为一个可撤销事务使用主导 EOL。组合期间禁止捕获保存/预览或接受格式化。

锁定候选：CodeMirror 6 最小模块；Prettier 3.10.1 standalone（Babel/Estree/TypeScript/PostCSS）；严格 JSON 原 token 格式化；saxes 6.0.0 验证 XML 并保留 raw slice；parse5 8.1.1 验证 HTML，仅调整 opening tag 内空白，保护所有文本和 raw-text；Ruff WASM 0.17.6（target py313）；gofmt WASM 0.7.3（上游 go.mod 为 Go 1.25.5、调用 go/format.Source）。均随包、无用户外装语言运行时，无用户代码执行或配置发现。

初次检查：`npm run typecheck` 通过；独立 Vitest 45 测试通过。后续独立审查发现 XML 空白保护及保存 ACK 配额问题，已由[修复报告](./m02-0a-fixes.md)对应修复，002/003 已独立复查关闭；当前定向67项、全库311项通过。

明确未验证：真实 macOS 中文 IME、实际 WKWebView composition 顺序/原生菜单、安装产物、全进程 RSS、启动/完整输入到正文 P95。逻辑组合测试不算真实输入法证据；浏览器 WebKit 不等于 WKWebView。

## 当前预检结果与资源开销

调度已运行 `node tests/editor/run-browser.mjs`：Chromium/WebKit 共14项通过，覆盖真实浏览器输入、独立选区/撤销、UTF-8/BOM/混合换行、全部10个语言路由的格式化/高亮/幂等、无效Python/Go、5 MiB/50,000行边界和真实worker终止。修复后同一命令重新构建并复跑，最终结果以归档的浏览器报告为准。

`node tests/editor/measure.mjs` 在2026-12-01 11:28（Asia/Shanghai）完成修复后的分发测量：新增资产gzip合计4,495,346字节，含许可的前端tar.gz由5,321,933增至9,830,681字节；现有外壳入口及同步依赖gzip为22,850字节。Ruff原始WASM10,125,268字节、gzip3,648,492字节；gofmt原始272,188字节、gzip131,583字节。该结果包含原有PDF/图表前端资产，但不是Tauri安装包，不据此认定25 MiB安装预算已通过。

浏览器原型每语言20次“CM事务 → 150ms暂停 → 格式化worker → 只读CM DOM → 两帧”时延已记录；样本生成器、原始格式化冷/热数据、资源指纹和许可清单可复核。该计时是预检模型，完整产品要用实际200ms防抖和目标WKWebView重新测量。

[归档证据](../../../tests/editor/evidence/m02-0-20261201/manifest.json)保存包体、原型时延与早期headless进程诊断。headless内存采用浏览器root及当前后代，不涵盖独立XPC服务，也未绑定修复后源码指纹；只保留诊断背景，不能当0.2产品RSS或泄漏通过证据。正式Ruff预构建WASM的完整transitive SBOM/可重建链仍是发布资产审计项，当前已记录npm版本、完整性、许可证及Go/TinyGo/LLVM说明。

## 后续对接

- SaveCoordinator必须持有捕获快照直到确定保存结果；成功调用acknowledgeSaved，确认未提交才releaseSave，unknown/超时保留预约并查询。
- 读取接口先retain原生基线再endRead；文档关闭/重载后释放不再使用的原生基线，保留dirty旧基线。
- FormatterClient仅提供临时格式化结果；显式源文改写必须校验bufferRevision。工作区接管工具栏、侧栏焦点与当前PreviewStamp，原型fixture不进入正式入口。
- 原生输入法、实际产品WKWebView、原生菜单及最终性能仍在后续集成验收中闭环，未将环境缺口标为通过。
