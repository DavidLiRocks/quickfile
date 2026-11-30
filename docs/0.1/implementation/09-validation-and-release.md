# 09 验证、性能与发布

## 1. 验证边界

本章是待执行的验证计划。当前交付是技术文档，不存在“功能已通过 49 项验收”的结论。

```mermaid
flowchart LR
    Logic["TS / Rust 确定性逻辑测试"] --> Browser["浏览器集成：DOM / 布局 / 交互"]
    Browser --> Native["真实 macOS WKWebView：IPC / 权限 / 打包"]
    Native --> Offline["断网安装与完整资源检查"]
    Offline --> Measure["发布构建：性能 / 体积 / 内存"]
    Measure --> Gate{"功能无未解决失败且预算已处理？"}
    Gate -->|"否"| Fix["修复或明确修订规格，再测受影响场景"]
    Fix --> Native
    Gate -->|"是"| Release["产物 / hash / manifest / validation"]
```

- TS 单元测试采用 Vitest，Rust 采用 `cargo test`，针对算法、边界和错误恢复，不追求无意义的覆盖率数字。
- 浏览器集成采用 Playwright，测试真实 DOM、滚动与 iframe；mock NativeClient 用于固定样本与可重现失败。mock 结果不能证明 Rust 权限安全。
- macOS 首发采用官方文档推荐的 WebdriverIO + `@wdio/tauri-service`、`driverProvider: 'embedded'`，通过 `tauri-plugin-wdio-webdriver` 驱动真实 WKWebView；按需使用 `tauri-plugin-wdio` 采集日志/IPC 测试。裸 `tauri-driver` 仍只覆盖 Windows/Linux，不能把两种方案混同。锁定组合在 T-01 验证。
- 嵌入式 WebDriver 和后端测试接口仅在专用测试 feature 构建启用，正式产物排除插件、测试端口和权限。系统文件选择器、OS 权限和安装体验若无法自动化，补人工记录；自动化中命令 mock 的场景不能当真实文件验证。
- 图表/文档功能以语义、位置、可读性和权限结果验收。截图可辅助，不能仅用一次像素快照证明同步滚动或任务取消正确。

## 2. 测试资源与证据

建议目录：`tests/fixtures/{markdown,pdf,html,diagrams,resources}`，大文件/超限文件由脚本确定性生成。fixtures manifest 记录 ID、生成方法、大小、行数/页数、许可和预期结果，不把私人文档作为默认样本。

每个 Mermaid 类型与兼容别名至少一个成功样本，五种 C4 分别列出；架构图覆盖内置图标与未知外部图标。跨格式场景使用明确的文档组合和阅读锚点，不能只写“打开若干文件”。

验证证据最小字段：`AC ID / 构建版本 / 锁文件摘要 / OS与WebView版本 / 样本ID / 操作步骤 / 预期 / 实际 / pass-fail / 证据位置 / 问题ID`。实际执行后生成 `docs/specs/0.1/validation.md`；本次不创建预填的通过报告。

## 3. AC 追踪与责任模块

下表每条 AC 都有落地模块和主要验证层；“任务”引用 [实施计划](./08-delivery-plan.md)，不是已经执行。

| AC | 主要检查 | 责任任务 | 验证层 |
| --- | --- | --- | --- |
| AC-01 | 三格式打开和取消 | N-01、M/P/H、Q-01 | 原生 + 集成 |
| AC-02 | 批量混合输入、逐项失败 | N-01、U-01 | Rust + 原生 |
| AC-03 | 路径去重、符号链接、同名 | N-01 | Rust + 原生 |
| AC-04 | 切换/关闭/阅读位置 | S-01、M-04、P-02、H-02 | 集成 + 原生 |
| AC-05 | 快速切换和旧结果 | S-01 | 单元 + 集成 |
| AC-06 | Markdown 语法、只读和清理 | M-01–02 | 单元 + 集成 |
| AC-07 | 双向滚动与块精度 | M-03 | 单元 + 集成 + WKWebView |
| AC-08 | 同步开关与接管 | M-03 | 集成 |
| AC-09 | 图片/分栏/窗口重测 | M-03 | 集成 + WKWebView |
| AC-10 | 标题/大纲/锚点双栏导航 | M-04 | 集成 |
| AC-11 | 空/无标题/长行/边界 | M-01–03 | 单元 + 集成 |
| AC-12 | 窄窗与覆盖大纲 | U-02、M-02 | 集成 + 原生 |
| AC-13 | PDF 页码/缩放/选择 | P-01–02 | 集成 + WKWebView |
| AC-14 | 扫描/无书签/坏/加密/超限 | P-01–02 | 适配器 + 原生 |
| AC-15 | PDF 书签与目的地 | P-02 | 单元 + 集成 |
| AC-16 | HTML/CSS/图片/字体 | H-01 | 集成 + WKWebView |
| AC-17 | HTML 主动内容与空正文 | H-01–02 | 集成 + WKWebView |
| AC-18 | HTML 标题和内页定位 | H-02 | 集成 |
| AC-19 | 外链/本地链接/危险协议 | N-03、P-02、H-02 | Rust + 原生 |
| AC-20 | 大纲折叠/当前项 | M-04、P-02、H-02、U-02 | 单元 + 集成 |
| AC-21 | pin 顺序与关闭 | S-02、U-01 | 单元 + 集成 |
| AC-22 | 20 文档会话与位置 | S-03 | 原生 |
| AC-23 | 缺失/移动/权限失效 | S-03、N-01 | Rust + 原生 |
| AC-24 | 重新选择与条目合并 | S-02–03 | 单元 + 原生 |
| AC-25 | 外部修改与重载失败 | S-03、M/P/H | 集成 + 原生 |
| AC-26 | 坏 JSON/schema/半写入 | S-02 | Rust + 原生 |
| AC-27 | 完整断网阅读 | N-03、Q-03 | 发布安装包 |
| AC-28 | 资源缺失/根内回退/超限 | N-02、H-01、M-01 | Rust + 集成 |
| AC-29 | 路径/编码/符号链接越界 | N-02 | Rust + 原生负向验证 |
| AC-30 | iframe 权限与伪造消息 | H-02 | 集成 + WKWebView |
| AC-31 | Markdown HTML/SVG 注入 | M-01 | 单元 + 集成 |
| AC-32 | Blob/worker/监听回收 | N-03、M/P/H/G | 集成 + 原生性能 |
| AC-33 | 快捷键与键盘访问 | U-02 | 集成 + 原生 |
| AC-34 | 主题、长名、最小尺寸 | U-02 | 视觉 + 原生 |
| AC-35 | 发布基线预算 | Q-02 | 发布性能测量 |
| AC-36 | 20 文档循环无增长 | Q-02、P-01、S-01 | 原生内存测量 |
| AC-37 | 容量边界与可取消 | N-02、M/P/H、Q-02 | 单元 + 压力 + 原生 |
| AC-38 | Mermaid 全矩阵离线 | G-02 | 引擎契约 + WKWebView |
| AC-39 | DOT/flow/sequence | G-03–04 | 引擎契约 + WKWebView |
| AC-40 | 显式别名与歧义 | G-01 | 单元 + 集成 |
| AC-41 | 放大/源码/焦点 | G-05 | 集成 + 原生 |
| AC-42 | 图表完成后的滚动 | G-05、M-03 | 集成 + WKWebView |
| AC-43 | 错图/未知/暂缓格式 | G-01–05 | 集成 |
| AC-44 | 图表主动内容与配置 | G-02–04 | 单元 + 负向集成 |
| AC-45 | 内置/外部图标降级 | G-02 | 集成 + 离线观察 |
| AC-46 | 输入/模型/SVG/超时 | G-01–04 | 单元 + worker + 压力 |
| AC-47 | 大于20张图调度/取消 | G-01、G-05 | 集成 + 原生内存 |
| AC-48 | 主题/长标签/重复图/键盘 | G-05、U-02 | 集成 + 视觉 |
| AC-49 | 图表首图/体积/内存 | Q-02 | 发布性能测量 |

`M/P/H/G` 表示对应任务组参与，不是遗漏任务 ID；每次实际执行应填写具体实现负责人和构建版本。

## 4. 有价值的自动化

| 层 | 必须覆盖的确定性逻辑 | 集成补充 |
| --- | --- | --- |
| 领域 | 去重、pin/MRU、合并、generation 丢弃、状态恢复 | 快速切换、关闭与重载竞态 |
| 持久化 | schema、revision、单写者、原子替换失败恢复 | 窗口正常退出与再启动 |
| 原生 | 路径边界、符号链接竞态、range 溢出、过期 token、预算去重 | 真文件/权限/拖放/系统浏览器 |
| Markdown | 区间拆分、间隙插值、头尾/零高、标题树 | 布局、滚动接管、重排精度 |
| HTML | AST/URL/CSS 清理、消息 schema/source/token | opaque frame、字体、锚点和 CSP |
| 图表 | 路由、模型计数、配置、SVG 策略、队列状态 | 全矩阵语义/可读性、超时与焦点 |

原生边界测试必须针对真实文件句柄和根目录，不用 mock 代替关键路径检查。浏览器权限与网络负向验证用本地测试端点计数/请求拦截，记录没有实际请求；仅看到“图片没有显示”不能证明没有联网尝试。

## 5. 性能口径与测量

目标原样继承 spec，不在实施文档中悄悄提高预算：

| 指标 | 预算 | 事件/记录 |
| --- | --- | --- |
| arm64 压缩安装包 | ≤25 MiB | 最终安装产物字节，包含全部离线资源 |
| 外壳入口 JS gzip | ≤200 KiB | 构建产物依赖图，剔除 source map 但单列其他 chunk |
| 图表资源 gzip 合计 | ≤8 MiB | 每引擎+共享依赖+字体/WASM，去重后求和 |
| 冷启动 P95 | ≤2 s | 原生启动单调时钟 → 外壳可操作 |
| MD 打开 P95 | ≤1 s | 100 KiB/约1000行，不含图；请求 → 双栏可操作 |
| HTML 打开 P95 | ≤1 s | 500 KiB正文+2 MiB本地资源，请求 → 首屏可读 |
| PDF 打开 P95 | ≤2 s | 10 MiB/200页，请求 → 首屏含必要文本层可读 |
| 每引擎首图 P95 | ≤2 s | ≤50项，含首次引擎初始化到可见图片完成 |
| 空会话稳定内存 | ≤120 MiB | 应用专属进程与 WebView/worker 合计 RSS |
| 20文档/1活动稳定内存 | ≤300 MiB | 标准样本；额外含10图MD场景也记录 |
| 常规交互长任务 | 无 >100 ms | 排除首次解析/冷加载，后者单列仍不可持续卡死 |

每项耗时测 20 次，以排序后的第 19 个样本作为 nearest-rank P95，同时记录全部原始数据和最大值；不把平均值写成 P95。冷启动指应用进程未运行，不宣称清空 OS 文件缓存；样本次序与冷热资源情况明确记录。

前端使用 `performance.mark/measure` 记录 `open-requested / content-interactive / first-page-ready / diagram-visible`；原生计时与前端时钟不能直接相减，启动用握手或同源区间汇总。WebKit 不支持某些 Long Tasks API 时用性能录制和帧/输入延迟探针补充，不能把 API 不返回数据当作没有长任务。

内存样本运行 20 个混合文档循环切换 3 轮，每轮回同一活动文档，静置 5 s 后记录稳定值和峰值；额外记录重载临时双份资源峰值。区分 WebKit 系统共享进程和应用专属进程，避免漏算或重复累计。

超出预算先查看未用依赖、重复库、离屏 canvas、worker/Blob 泄漏和图表缓存；不把运行必需资源改为在线下载。优化完成后只重测受影响路径与关联预算；未达成时明确修订 spec 再发布。

## 6. 预期开发与构建命令

以下命令由 B-01 实现到 `package.json`/脚本后才有效，目前仓库尚无这些命令：

```text
npm ci
npm run typecheck
npm run lint
npm run test:unit
npm run test:integration
npm run test:native
cargo test --manifest-path src-tauri/Cargo.toml
npm run build
npm run assets:verify
npm run budget:report
npm run tauri -- build --target aarch64-apple-darwin
```

`test:native` 应先构建带专用 feature 的原生测试产物，再调用 WDIO 嵌入式驱动；不要让它指向最终分发应用。开发本地 dev server 只在开发构建存在，不进入运行时架构。发布时 Tauri 打包 Vite 静态产物，无 Node sidecar、HTTP 服务或 Java。

## 7. 离线资源与发布清单

构建脚本生成 `offline-assets.json`：资源相对路径、来源依赖/版本、用途、MIME、字节数、SHA-256、是否必需。至少包括：

- 外壳/格式适配器/图表引擎的 JS/CSS chunk、HTML bridge/runner。
- PDF.js worker、CMap、标准字体和锁定构建需要的 WASM。
- DOT WASM 与 worker，Mermaid 各必须类型的动态模块及内置图标。
- flow/sequence 的本地绘图库、所需字体及许可；不得保留远程 WebFont/CDN 配置。

`assets:verify` 检查所有运行时引用可在 manifest 找到、hash 匹配，无缺失 chunk；静态扫描远程 URL 只能作线索，最终还要对发布包断网运行并观察网络。正式产物额外检查没有 WDIO 插件、测试权限和监听端口。`budget:report` 使用实际文件 gzip 统计与最终安装包大小，npm unpackedSize 不能代替。

交付物包括 arm64 安装包、应用版本/构建标识、产物 hash、资源清单、第三方许可/通知、构建与安装步骤以及已执行 validation 报告。不承诺缺失凭据时已有签名/公证；未签名测试产物明确标注，正式分发按可用证书完成签名和公证。

发布门禁为 49 项验收全部执行且功能/隔离无未解决失败、性能预算达成或显式修订、目标机器完整离线安装验证通过。后续 Windows/Linux 使用独立的权限、路径和 WebView 验收，不在 macOS 0.1 报告中顺带声明支持。
