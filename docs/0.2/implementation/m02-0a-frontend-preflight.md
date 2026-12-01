# M02-0A 前端预检与交接

日期：2026-12-01。范围 T00-02、T00-03、T00-06 前端。独立入口 `tests/editor/fixture.html`，未修改现有产品入口或原生代码。

代码与修复已并入调度提交 `b7632ae`；本报告补齐可审查的选型、命令、测量与交接边界。T00-02 的真实 IME 和 T00-06 的最终应用性能仍未通过本次预检，不能据隔离原型声明整个 M02-0 或产品 AC 完成。

已落盘的 T00-07 接口草案：

- `src/editor/buffers.ts`：`BufferStore.open/accept/apply/undo/redo/beginComposition/endComposition/capturePreview/captureSave/acknowledgeSaved/releaseSave/formatSource/releaseClean`。CM `EditorState` 为单一文本源；事务同时管理 EOL、bytes/lines、dirty、共享历史配额。历史不使用 CM 私有字段。
- `TextSnapshot`：`{documentId,bufferRevision,kind,language,text}`；kind/language 从文档能力初始化并随快照传递，不复制保存基线。
- `SaveSnapshot`：`{documentId,revision,baseVersion,bytes}`。仅持有原对象的保存调用方可 ACK 捕获快照；原生集成需保证每文档串行保存，并返回新的 baseVersion。
- `src/formatters/contracts.ts`：`FormatLanguage` 白名单和 `FormatRequest {stamp,language,text}`；stamp 包含 documentId、rendererGeneration、bufferRevision、requestId，`FormatReply` 成功返回临时文本/耗时，失败返回原因。`FormatterClient.format(request,signal)/dispose()` 杀 worker 实现取消和 3s deadline。
- 格式化预览不进入 BufferStore；显式源文格式化通过 `formatSource(id,capturedRevision,text)` 比较版本，并作为一个可撤销事务使用主导 EOL。组合期间禁止捕获保存/预览或接受格式化。

锁定候选：CodeMirror 6 最小模块；Prettier 3.10.1 standalone（Babel/Estree/TypeScript/PostCSS）；严格 JSON 原 token 格式化；saxes 6.0.0 验证 XML 并保留 raw slice；parse5 8.1.1 验证 HTML，仅调整 opening tag 内空白，保护所有文本和 raw-text；Ruff WASM 0.17.6（target py313）；gofmt WASM 0.7.3（上游 go.mod 为 Go 1.25.5、调用 go/format.Source）。均随包、无用户外装语言运行时，无用户代码执行或配置发现。

独立审查发现的 XML 空白保护及保存 ACK 配额问题已由[修复报告](./m02-0a-fixes.md)对应修复，002/003 已独立复查关闭。2026-12-01 11:43（Asia/Shanghai）本 chat 再次执行定向 Vitest **67/67**、对应 ESLint，exit 0；此前调度记录全库311项通过。未重复共享分支正在变化的 M1 全库基线。

明确未验证：真实 macOS 中文 IME、实际 WKWebView composition 顺序/原生菜单、安装产物、全进程 RSS、启动/完整输入到正文 P95。逻辑组合测试不算真实输入法证据；浏览器 WebKit 不等于 WKWebView。

## 当前预检结果与资源开销

执行环境：Darwin 27.2.0 / arm64 / Apple M6 / 24 GiB；Node 26.13.1、npm 11.20.0、Vite 8.4.0、Vitest 4.1.12、Playwright 1.65.1。浏览器 Chromium 159.0.8154.6、Playwright WebKit 27.2；UA 字符串不作为目标 macOS/WKWebView 版本证明。

| 命令（工程根目录） | 结果 / 范围 |
| --- | --- |
| `npm run dev:frontend-preflight` | 独立交互入口 `http://127.0.0.1:1452/tests/editor/fixture.html`；可选语言、源文/预览格式化、撤销/重做、切文档、取消 |
| `npm run test:frontend` | 67 项 passed，含真实 XML 属性/继承与在途保存预约的 20 项审查回归 |
| `npx eslint src/editor src/formatters tests/editor tests/formatters` | exit 0；不代表其他 chat 尚在实施文件的全库 lint 结果 |
| `npm run typecheck` | 本轮实现与修复验证时 exit 0；后续 M1 共享改动需各自重新验证 |
| `npm run test:frontend:browser` | 先构建独立资产再用 preview 服务测试；14 项 passed，0 skipped/failed/flaky，归档轮次 11:28–11:30 |
| `npm run budget:frontend-preflight` | 构建当前产品入口基线与“产品入口 + 独立编辑器”对照；遍历全部 JS/CSS/worker/WASM/PDF/图表/许可，输出逐文件 SHA-256、gzip 与 tar.gz |
| `node tests/editor/memory.mjs` | 已执行，保留早期 headless 诊断；不作为应用 RSS / 泄漏通过证据 |

调度已运行 `node tests/editor/run-browser.mjs`：Chromium/WebKit 共14项通过，覆盖真实浏览器输入、独立选区/撤销、UTF-8/BOM/混合换行、全部10个语言路由的格式化/高亮/幂等、无效Python/Go、5 MiB/50,000行边界和真实worker终止。修复后同一命令重新构建并复跑，最终结果以归档的浏览器报告为准。

`node tests/editor/measure.mjs` 在2026-12-01 11:28（Asia/Shanghai）完成修复后的分发测量：新增资产gzip合计4,495,346字节，含许可的前端tar.gz由5,321,933增至9,830,681字节；现有外壳入口及同步依赖gzip为22,850字节。Ruff原始WASM10,125,268字节、gzip3,648,492字节；gofmt原始272,188字节、gzip131,583字节。该结果包含原有PDF/图表前端资产，但不是Tauri安装包，不据此认定25 MiB安装预算已通过。

对照分发全部原始资产为30,353,154字节，增加13,006,625字节；逐文件gzip合计9,801,934字节，增加4,495,346字节；整体tar.gz增加4,508,748字节。编辑器入口及同步依赖gzip为110,539字节，包含共享依赖，不能与外壳入口简单相加当作独立增量。原有外壳22,850字节低于200 KiB目标；正式入口尚未接入编辑器，此项不是未来集成后的保证。预检入口和故障worker全部计入对照，正式发布不得携带这些探针。

浏览器原型每语言20次“CM事务 → 150ms暂停 → 格式化worker → 只读CM DOM → 两帧”时延已记录；样本生成器、原始格式化冷/热数据、资源指纹和许可清单可复核。该计时是预检模型，完整产品要用实际200ms防抖和目标WKWebView重新测量。

所有普通性能样本恰为102,400 UTF-8字节、约1,000行。冷任务指销毁worker后的首个任务，仍可能命中浏览器磁盘/编译缓存；非进程冷启动。热任务20次，nearest-rank P95。下表单位ms，C/W分别为Chromium/WebKit：

| 路由 | 格式化冷 C/W | 格式化热 P95 C/W | 编辑至预览 DOM 原型 P95 C/W |
| --- | --- | --- | --- |
| JSON | 6.4 / 6 | 1.1 / 2 | 167.4 / 183 |
| XML | 6.6 / 8 | 1.4 / 2 | 167.3 / 183 |
| JavaScript | 57.2 / 61 | 20.6 / 22 | 184.2 / 195 |
| JSX | 49.3 / 55 | 22.1 / 20 | 184.2 / 200 |
| TypeScript | 91.2 / 94 | 25.3 / 26 | 199.2 / 201 |
| TSX | 92.2 / 85 | 31.3 / 31 | 200.6 / 205 |
| CSS | 57.3 / 59 | 34.3 / 28 | 200.9 / 205 |
| Python | 337.9 / 331 | 2.7 / 5 | 183.4 / 193 |
| Go | 33.7 / 22 | 2.7 / 3 | 183.5 / 184 |
| HTML | 38.7 / 34 | 16.9 / 11 | 200.0 / 189 |

5 MiB 单行样本的合法1字节插入、随后超限中文插入整次拒绝，两浏览器均通过；记录的原型编辑调用为53/50 ms，DOM各1行。50,000行样本DOM少于200行，额外换行整次拒绝。没有对所有交互录制主线程long-task，也没有对所有语言的5 MiB格式化完成时延作出通过结论。

Worker证明：真实无限循环worker在3,000ms deadline触发`terminate()`，测试断言完成时间在2,950–4,500ms；暖机后的真实Python/Go WASM大输入任务分别在取消后终止worker，后续可创建新worker。单活动任务+仅最新等待项；deadline包含加载/初始化。格式化失败使用当前原文只读高亮，显式改写在revision过期时拒绝。局部断网测试阻止所有非本地请求，全部路由成功且未观察到远程请求；JS/HTML危险代码仅保留为文本，未被执行。

[归档证据](../../../tests/editor/evidence/m02-0-20261201/manifest.json)保存包体、原型时延与早期headless进程诊断。headless内存采用浏览器root及当前后代，不涵盖独立XPC服务，也未绑定修复后源码指纹；只保留诊断背景，不能当0.2产品RSS或泄漏通过证据。正式Ruff预构建WASM的完整transitive SBOM/可重建链仍是发布资产审计项，当前已记录npm版本、完整性、许可证及Go/TinyGo/LLVM说明。

早期Chromium诊断的三轮合计RSS从595,376增至612,256、638,112 KiB，释放正文后638,176 KiB；有增长，不能据逻辑资源释放声称不存在泄漏。WebKit父子进程采样约124 MiB且缺少可能的独立XPC归属，同样不能对照120/300 MiB应用预算。最终需要原生进程归属、平台基线、稳定期和峰值的同构建重测。

11:43核验归档7份文件全部匹配manifest SHA-256；预算报告里的`src/editor`、`src/formatters`、package/lock与全部实际源码指纹仍匹配。唯一变化项为被测量脚本误收入sources列表的后续生成浏览器JSON（先测量、再运行浏览器覆盖生成报告）；它不属于构建输入。后续归档应将生成证据排除出源码指纹列表。

## 锁定依赖、语法与许可

完整锁定图、npm integrity与许可证原文见[dependencies.json](../../../tests/formatters/dependencies.json)；样本字节数、hash、预期与工具来源见[fixture manifest](../../../tests/formatters/fixtures/manifest.json)。表内同组版本一一对应：

| 部件 | 精确版本 | 语法/行为范围 | 许可 |
| --- | --- | --- | --- |
| CM state/view/commands/language/search | 6.7.6 / 6.44.2 / 6.11.2 / 6.13.1 / 6.7.3 | 公开EditorState/ChangeSet；应用历史，不启用CM history；Tab/搜索/快捷键进入编辑事务 | MIT |
| CM json/xml/javascript/css/python/go/html | 6.0.2 / 6.1.0 / 6.2.5 / 6.3.1 / 6.2.1 / 6.0.1 / 6.4.12 | 源文与只读预览共用语言配置、虚拟行、纯文本兜底 | MIT |
| Lezer json/xml/javascript/css/python/go/html | 1.0.3 / 1.0.6 / 1.5.7 / 1.3.9 / 1.1.20 / 1.0.1 / 1.3.13 | 以这些grammar版本为高亮支持边界，未宣称通过各语言完整规范一致性测试 | MIT |
| Prettier standalone及Babel/Estree/TypeScript/PostCSS插件 | 3.10.1 | JS/JSX与TS/TSX分路由；固定2空格、80列、LF、semi；embedded formatting关闭；不发现目录配置/插件 | MIT |
| 自有JSON + saxes / xmlchars | 自有原型 / 6.0.0 / 2.2.0 | 严格JSON token，不经Number/object重序列化；XML namespace良构校验、DTD明确拒绝、mixed/CDATA/真实xml:space保护 | 项目源码 / ISC / MIT |
| HTML parse5 | 8.1.1 | HTML5解析和文本模型校验；仅调整起始标签内部空白，保留pre/textarea/script/style、属性与所有文本；不确定结构失败而非危险改写 | MIT |
| Ruff WASM | 0.17.6 | 固定target Python 3.13，包含函数/类/注解及泛型样本；仅format，无import执行、配置发现、宿主Python依赖 | MIT；预构建WASM传递Rust SBOM仍待发布审计 |
| gofmt WASM | 0.7.3 | 上游Go 1.25.5 `go/format.Source`、TinyGo 0.40.1；常见声明/泛型；无goimports/构建/下载 | npm封装MIT；Go/TinyGo BSD条款及LLVM Apache-2.0 WITH LLVM-exception文本随分发 |

Ruff WASM SHA-256：`aee635cd86fd718af224d460e786422a76eeae4c59719eb89f6925f9514d39e1`；Go WASM：`24da2e1b76c0ed5e4e3652aab25525ddce2fad95853a519b1e7750df45911c86`。逐文件清单确认本次Vite分发WASM与上述npm源WASM的大小和SHA-256一致；Vite终端kB显示是舍入值，精确字节取JSON清单。Go上游tag对应commit `8bc25083fcd29d64c8b9575634aa9f99fa4efc26`；两者采用npm预构建产物，本地未复建或签名，不把上游声明当成本地可重现构建证明。

## 后续对接

- SaveCoordinator必须持有捕获快照直到确定保存结果；成功调用acknowledgeSaved，确认未提交才releaseSave，unknown/超时保留预约并查询。
- `dirtyBytes`为实际已接受dirty正文；`dirtyBudgetBytes`额外包含相对任一在途保存候选可能变dirty的当前正文，UTF-8/BOM/EOL精确计数，每正文只计一次。保存中撤销成旧clean仍占预约额度，其他文档的超限新编辑在提交前拒绝；成功ACK只推进已预约的基线，不拒绝已提交保存、不丢正文、不伪造clean。观察bytes但不发起保存的调用方必须releaseSave；pending期间releaseClean拒绝回收。组合输入暂存以组合前正文保留额度，结束整次检验。
- 读取接口先retain原生基线再endRead；文档关闭/重载后释放不再使用的原生基线，保留dirty旧基线。
- FormatterClient仅提供临时格式化结果；显式源文改写必须校验bufferRevision。工作区接管工具栏、侧栏焦点与当前PreviewStamp，原型fixture不进入正式入口。
- 原生输入法、实际产品WKWebView、原生菜单及最终性能仍在后续集成验收中闭环，未将环境缺口标为通过。
- 本原型不实现原生保存队列/结果对账、EditorHost滚动锚点/软换行复杂度保护、全文替换UI、生产PreviewCoordinator防抖及Markdown/HTML产品接入。后续实施沿用这些接口并补齐真实UI/原生样本；不把后续任务的缺失记成当前已经通过。
