# 0.4.0 阅读列表搜索验证

执行日期为 2026-12-07，环境为 Apple M6、macOS 27.2.1（26B7131）。实现 checkpoint 为 `32128ebb23c38ee59d49df24d4e164255196b690`，起点为 `1df6cd0b0d150a8dc059a0b148e7664c754da2d3`。所有样本均为合成文件，计时结果按运行层次记录。

| 验收项 | 核对结果 |
| --- | --- |
| AC040-12 | Chromium 和 WebKit 验证折叠侧栏后 `⌘⇧F` 可显示并聚焦搜索框，`⌘O` 仍触发文件选择，`⌘F` 仍查找活动源文。原生隔离包用系统打开事件加入合成文件。 |
| AC040-13 | 浏览器验证组合输入拦截、Unicode 空白分词、去重、清空和旧查询失效。Rust 使用系统 grep 验证任一词命中、中文、Unicode 大小写、字面点号、前导短横线、UTF-8 BOM 和空正文。 |
| AC040-14 | Rust 验证目录及含 LF 的文件名、HTML 注释、代码和长源文命中，列表外文件及过期登记不授予读取。浏览器验证虚拟视口外条目与两组顺序。 |
| AC040-15 | Rust 验证缺失占位路径、无权访问、无效 UTF-8、字节与行数超限、符号链接替换、PDF 租约中止。隔离 WKWebView 验证可提取 PDF、扫描件及解析失败，保留同批有效命中。 |
| AC040-16 | Chromium 和 WebKit 验证草稿只参与当前文档查找，确认保存和外部更新后搜索仅刷新受影响 ID。浏览器验证改词、删行、清空后旧结果失效，原生进程与租约的回收见下。 |
| AC040-17 | 浏览器验证结果按固定组和阅读组的源顺序显示，方向键只移动焦点，Enter 激活；过滤期间禁用排序拖拽，清空恢复滚动锚点，重启恢复源顺序。 |
| AC040-18 | 已运行系统 grep 逐 ID 对照、隔离优化构建 WKWebView 计时和原生取消探针。正式集成安装包及发布环境仍待验收。 |

实现 checkpoint 的单条 IPC 请求上限为 8,192 个目标。DocumentStore 的顺序校验检查所有文档各出现一次，Session v2 的 Rust 实现限制序列化大小为 16 MiB，两处均没有条目数上限。客户端将更长的列表分段，先对全部段扫描路径，再搜索各段未命中的源文。该 checkpoint 的客户端曾为各段分配单独原生查询。PR #31 复审后的传输改动和追加验证另见文末。 [DocumentStore](../../../src/app/document-store.ts) [会话文件](../../../src-tauri/src/session.rs) [传输单测](../../../tests/list-search/client.test.ts)

## 原生逐 ID 与资源探针

原生探针对 1,000 份约 16 KiB 的 UTF-8 源文，在本地 SSD 上逐文件调用系统 grep 生成参考 ID。以实际 Broker 授权和搜索调度分别运行零命中、稀疏、末尾和密集分布。每种分布 20 次，全部 ID 匹配参考，未出现重复 ID。此层计时从原生请求开始，包含已保存源文的授权读取及校验，未计入 WebView 的 250 ms 去抖、IPC 与绘制。

| 分布 | 匹配 ID | 首个路径 P95 | 首个正文 P95 | 全量 median / P95 / max |
| --- | ---: | ---: | ---: | ---: |
| 零命中 | 0 | — | — | 446.6 / 465.8 / 486.6 ms |
| 稀疏 | 100 | 4.1 ms | 61.4 ms | 551.0 / 599.8 / 606.0 ms |
| 末尾 | 1 | — | 466.5 ms | 397.1 / 466.5 / 500.1 ms |
| 密集 | 1,000 | — | 104.0 ms | 471.5 / 737.0 / 818.4 ms |

取消探针每次等待一份 4 MiB PDF 已取得租约且 grep 已启动，读取 1 MiB 后取消。观察到句柄、快照和 grep 回到基线，再开始下一轮。20 次取消的 median / P95 / max 为 **11.3 / 13.1 / 14.9 ms**。探针进程 FD 为 **4 / 8 / 4**（起始 / 观测峰值 / 最终），grep 峰值为 **1**，快照峰值为 **4 MiB**，进程峰值 RSS 为 **19,677,184 bytes**。此探针以正常本地 I/O 为条件；阻塞文件系统调用的实际退场时间仍待单列。 [原生测试和探针](../../../src-tauri/src/list_search/tests.rs)

```sh
npm run test:rust -- text_scale_probe -- --ignored --nocapture
npm run test:rust -- repeated_cancel_probe -- --ignored --nocapture
```

## 隔离安装包计时

测试使用 `QuickFile Search Validation.app` 的优化构建、隔离 bundle ID 和实际 macOS WKWebView。候选取自 checkpoint 前的同一搜索实现，随后修正了同登记 ID 的外写刷新、设置焦点回退和退出时的输入停用。此数据用于分层验证搜索性能。正式 0.4.0 集成安装包仍需重跑。

使用同一组本地合成文件，每个场景 20 次。从有效输入事件到 DOM 状态或结果行可见计时，均含 250 ms 去抖。清空从输入事件计至下一动画帧。常规首批正文标记写入实际阅读列表视口内的文件，末尾标记写入实际列表最后一条。

| 千条目纯文本场景 | 首路径 P95 | 首正文 P95 | 全量 median / P95 / max |
| --- | ---: | ---: | ---: |
| 路径和正文各命中一件 | 332 ms | 360 ms | 619.5 / 812 / 913 ms |
| 稀疏 | — | — | 509.5 / 567 / 579 ms |
| 末尾 | — | 605 ms | 495 / 627 / 652 ms |
| 密集 | — | — | 610.5 / 677 / 697 ms |
| 零命中 | — | — | 638.5 / 708 / 709 ms |

纯文本输入反馈最慢场景的 P95 为 2 ms，清空为 16 ms。各阶段通过 UI 检查结果数，逐 ID 对照由原生探针执行。

| 950 文本与 50 份四页 PDF | median / P95 / max |
| --- | ---: |
| 首个 PDF 命中 | 349 / 381 / 391 ms |
| 文本队列终态 | 658.5 / 803 / 841 ms |
| 全量终态 | 830 / 1,032 / 1,199 ms |
| 清空反馈 | 12 / 14 / 15 ms |

混合库的文本队列使用独立 IPC 计时，模拟 250 ms 去抖并保留首个 PDF 租约，确认正文队列在 PDF 提取等待时仍可结束。IPC 取消后范围读取被拒的 P95 为 2 ms，完整进程和句柄回收由原生探针核对。另加入一份扫描件和一份损坏 PDF，原 51 个命中保留，损坏文件计作一项未完成。隔离包原始样本在工作树的 `test-results/list-search` 中，分别为 `native-text.json`、`native-pdf.json` 和 `native-mixed-queue.json`。

正式 0.4.0 发行包上的综合干扰、持续 RSS、真实输入法和替换安装验收尚待集成执行。

## 构建预算

`npm run build:frontend` 后执行 `npm run budget:report`。checkpoint 的首屏 JavaScript 为 **204,794 / 204,800 bytes gzip**，余量 **6 bytes**。随后的焦点回退和退出时输入停用修正为 **204,778 / 204,800 bytes**，余量 **22 bytes**。侧栏搜索控制、查询 IPC 客户端及 PDF 提取均为动态入口，PDF.js worker 只在有待提取的 PDF 时启动。安装器体积未测。合并其他 0.4.0 工作后需要对新启动图再跑预算。

## 回归测试

- `npm run check` 通过 TypeScript、ESLint、1,100 项 Vitest 和 146 项 Node 测试。
- `npm run test:rust -- -- --test-threads=1` 通过 225 项，另独立执行 2 项默认跳过的性能探针。
- 搜索侧栏和产品编辑用例在 Chromium 与 WebKit 验证。浏览器中的中文输入法使用合成组合事件，真实系统输入法候选交互仍待正式包手测。
- 扩展的旧浏览器套件未全量通过。原始基线 `1df6cd0` 复现了 RV02-M1-001 的箭头选中文档后行焦点断言失败。此次搜索结果的键盘焦点用例单独通过。

## PR #31 复审追测

两处缺陷在审查基线 `32128eb` 和随后提交 `9a2f69f` 均可复现。修复后的浏览器用例在 Chromium 和 WebKit 覆盖列表下方连续键入、清空后恢复滚动，以及下一次查询重新取样视口。传输单测使用 17,000 项核对单查询 ID、分段上限、全量覆盖、路径先返回和取消后的迟到回调。 [#38](https://github.com/DavidLiRocks/quickfile/issues/38) [#39](https://github.com/DavidLiRocks/quickfile/issues/39)

Rust 回归在首段放置两份 PDF，将唯一正文命中放在第 8,193 项。持有第一份 PDF 租约期间验证末项已返回且文本队列已结束，再验证第一份释放后才会签发第二份租约。另一用例核对查询等待目标段时取消，迟到分段被拒且新查询可继续。 [原生回归](../../../src-tauri/src/list_search/tests.rs)

同一台 M6 的隔离优化构建通过 8,193 项真实 Tauri IPC 测试。每次扫描 8,192 项的首段和 1 项的尾段，每个 ID 都收到一次结果，且唯一命中的末项总在首份 PDF 租约仍可读时返回。20 次从 IPC 发起计时，结果行和文本完成的 median / P95 / max 均为 **1,063 / 1,338 / 2,028 ms**。释放测试持有的租约后，全量终态为 **1,069 / 1,344 / 2,033 ms**。此项不含 250 ms 输入去抖及 PDF.js 提取时间。

重新执行的 20 次原生取消探针为 **9.4 / 11.2 / 12.4 ms**（median / P95 / max），FD 起始、峰值、最终为 **4 / 8 / 4**，峰值 grep **1**。复审分支首屏 JS 为 **204,789 / 204,800 bytes gzip**，剩余 **11 bytes**。分层原始数据保存在本工作树的 `test-results/list-search-review`。

| 隔离 WKWebView 复测场景 | P95 |
| --- | ---: |
| 1,000 文档首个路径命中 | 319 ms |
| 1,000 文档首个常规正文命中 | 341 ms |
| 1,000 文档全量，最慢分布 | 672 ms |
| 950 文本与 50 PDF，首个 PDF 命中 | 406 ms |
| 混合库文本队列终态，含模拟去抖 | 653 ms |
| 混合库全量终态 | 1,050 ms |

各场景 20 次。纯文本和混合库的可见结果计入 250 ms 去抖，独立计时的文本队列也计入同样的等待。全量 UI 结果在隔离包验证，正式集成安装包仍需验收。复审分支通过 `npm run check`、5 项相关 Rust 测试和 Chromium / WebKit 各 3 项侧栏测试。

千条目原生探针的四个分布各复跑 20 次并逐 ID 对照，全部一致。原生层全量 P95 为零命中 465.5 ms、稀疏 1,212.0 ms、末尾 1,548.4 ms、密集 575.3 ms，计时从原生请求开始。

## 集成候选的隔离 WKWebView 复跑

2026-12-07 在同一 Apple M6 / macOS 27.2.1 宿主，以集成提交 `551785e98c83e7dcb698e8a322025397b4be6bf0` 编译 arm64 优化版。诊断包使用单独的 bundle ID 和临时数据目录，通过真实 WKWebView 和原生 IPC 运行。结果包含 250 ms 输入去抖。纯文本与混合共执行 161 轮，原生取消探针另执行 20 轮。

| 观测 | P95 |
| --- | ---: |
| 千条目纯文本，首路径 | 285 ms |
| 千条目纯文本，首正文 | 331 ms |
| 千条目纯文本，全量最慢分布 | 698 ms |
| 950 文本与 50 PDF，桌面诊断的独立文本队列 | 634 ms |
| 950 文本与 50 PDF，首个 PDF 命中 | 380 ms |
| 950 文本与 50 PDF，全部完成 | 781 ms |
| 混合库并发草稿编辑、列表滚动、切换 PDF，全量 | 932 ms |
| 本地 I/O 取消到原生回收 | 9.80 ms |

20 轮混合并发试验均在搜索终态前完成草稿编辑、滚动和切换 PDF，每轮返回预期的 51 项。编辑、滚动、切换选中及 PDF 画布反馈 P95 依次为 2、17、6、83 ms。隔离进程 RSS 的观测峰值为 133.8 MiB，直接 grep 子进程峰值 3。测量含批量登记，登记阶段观测到 1,038 个 FD，千项纯文本和混合搜索测量阶段结束后回到 20。取消探针 FD 起始 / 峰值 / 最终为 4 / 8 / 4，快照峰值为 4 MiB。RSS 仅归属主进程，未合并 WK 辅助进程。

原始记录保存在独立复审工作树 `test-results/search-integrated-rerun/runs/551785e98c83-2026-12-07T03-49-33-746Z/`，包含构建配置、可执行文件哈希、逐轮时延、资源和断言。实际安装包的系统结果另由 AC040-18 记录。 [GitHub 验收跟踪](https://github.com/DavidLiRocks/quickfile/issues/17)

## macOS 15 PDF.js 兼容性复测

真实 macOS 15.8.2 隔离安装用同一份 `551785e` DMG 验证了全部纯文本场景。混合查询返回 1 项，50 份 PDF 均报告正文未完成。PDF-only 查询返回 0 项且有 50 项未完成。 [原安装采集](https://github.com/DavidLiRocks/quickfile/actions/runs/47749925251)

macOS 15 的系统 WKWebView 探针使用生产 CSP、自定义 `tauri://localhost` 协议和需要追加范围读取的四页 PDF。Blob module Worker 成功启动，未记录 CSP 违规。modern 产物在 `getDocument` 请求后续字节时报告 `this._requestsByChunk.getOrInsertComputed is not a function`，切换 Worker 字体读取选项后故障一致。同版本 legacy 主模块和 Worker 均读取两段并成功提取第 2 页文本。 [根因探针](https://github.com/DavidLiRocks/quickfile/actions/runs/47750895412)

阅读器、列表检索及兼容性预检使用锁定 PDF.js 6.5.438 的配对 legacy 产物。包内 `pdf.d.mts` 为该入口重导出 PDF.js 类型。阅读器和搜索共享原有 Blob Worker 和被动动作筛选机制，生产 CSP 保持原值。Quick Look 的 PDF 预览使用 Swift PDFKit。组件探针核对了书签、只读权限、内部动作筛选、重入取消与释放。

macOS 15.8.2 的自定义协议扩展探针在 legacy 的两种 `useWorkerFetch` 设置下均提取了日文样本，并按预期渲染 JPX 样本的 8,192 个暗色像素，无 CSP 违规。单独从 Blob Worker 直接 fetch 探针字形 URL 仍返回 `Load failed`。Chromium 和 WebKit 的 HTTP 预检 6/6，通过标准字体、CJK packed CMap 及 JPX OpenJPEG WASM 检查；阅读器和搜索浏览器测试 18/18，覆盖第 2 页、范围读取、被动动作策略和资源释放。 [自定义协议资源探针](https://github.com/DavidLiRocks/quickfile/actions/runs/47751755950)

正式前端构建的 `npm run budget:report` 首屏 JS 为 204,144 / 204,800 字节（gzip）。`audit-tools` 17/17，正式 `dist` 的 `inspectOffline` 逐一核对 357 个资源、135 个字面引用和 177 项许可证记录。审计以发布 HTML 解析 Vite 打包入口，再求阅读器和列表检索的静态依赖交集。`assets/dom-resources-CG4uHuZw.js` 的已解码 Worker 与锁定 legacy 文件逐字节一致，为 2,436,164 字节，SHA-256 `8336aabf764cb08c818555a2fd2545e4fed10837146de927564875c93b3c4f83`。

## 已安装的兼容候选

在 macOS 15.8.2 VirtualMac2,1 用 arm64 测试签名 DMG 安装 `4724d27ea7ee04891df2621fcb04f557cd17dd15`。实际进程的二进制 SHA-256 为 `f0cbd76ca9b0debb435506f1e79e3687b683aa9c6c897d9b9897f57b19537c70`。测量从投递键盘事件前开始，包含 250 ms 搜索去抖。AX 读取首项或明确终态后记录时间，因此表中数值为外部观测上界。每个场景 20 轮，保留夹具和完整基线，纯文本及混合共 180 轮。样本清单 SHA-256 分别为 `5e20a943b97b3d1a6aed6ca5a611ce23e6cdb8012baa0acbb60d079afaaea2ac` 与 `9bdbc62930b6d72e58b7721e1d23d0d44cfc3a36a397da73a09aaf835bb2a427`。 [同包构建与两组原始样本](https://github.com/DavidLiRocks/quickfile/actions/runs/47752930299)

| P95 指标 | 1,000 纯文本 | 950 文本与 50 份四页 PDF |
| --- | ---: | ---: |
| 输入反馈，最慢场景 | 47.3 ms | 43.2 ms |
| 清空反馈，最慢场景 | 79.8 ms | 60.0 ms |
| 首路径 | 365.4 ms | 386.6 ms |
| 首正文 | 410.4 ms | 442.6 ms |
| 首 PDF | — | 748.0 ms |
| 全量，最慢场景 | 1,052.2 ms | 2,309.5 ms |

纯文本各场景达到验收阈值。两个混合场景完整返回预期的 51 和 50 项，无未完成文件。AX 提供当前结果的首项和完整计数，完整 ID 及原组序的逐项对照由 Rust、浏览器和隔离 WK 测试独立覆盖。隔离 WK 测试使用与候选相同的 PDF 代码，161 轮搜索全部通过，混合与并发编辑／滚动／切换 PDF 的全量 P95 分别为 714、762 ms，20 次原生取消回收 P95 为 9.84 ms。同一 DMG 也在系统简体拼音下通过真实窗口输入。硬件键码投递形成候选窗后，列表保持未过滤超过 1.36 秒。提交「季度」得到唯一预期路径，Escape 清空后恢复两条原始记录。 [已安装版系统拼音](https://github.com/DavidLiRocks/quickfile/actions/runs/47755898569)
