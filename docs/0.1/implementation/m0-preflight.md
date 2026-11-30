# M0 渲染预检 T-02–T-05

执行日期：2026-11-30。接续已有原型；本记录不覆盖 T-01，也不表示完整产品或 AC-01–49 已验收。原生 Broker、Rust 配置、产品外壳、领域/会话、Markdown/PDF 产品适配器由其他任务维护。

## 可复现入口与证据

- `npm run dev` 后访问 `/scripts/preflight.html`；独立代码为 `src/preflight.ts`、`src/preflight.css`。当前 `npm run build` 同时构建产品 `index.html` 和 M0 独立预检入口；预检按钮不进入产品页面。在正式发布构建还需排除预检页面/fixtures。
- `npm run test:unit` 默认收集 `tests/**/*.test.ts`，包含并行交付的 domain、markdown、PDF、diagrams 测试；`npm run test:integration` 使用已构建静态文件，执行 Chromium 和 Playwright WebKit。后者不是 WKWebView。
- `npm run test:native` 构建 `--debug --bundles app --features native-test --config src-tauri/tauri.native-test.conf.json`，通过官方 `@wdio/tauri-service` 1.5.1、`driverProvider: embedded` 启动 `Fast File.app/Contents/MacOS/fast-file`，不 mock IPC。测试复制样本只写测试 app 的 `Contents/Resources/samples`，不改 Rust 或 native 资源源目录。Cargo 路径使用 `os.homedir()`。
- 浏览器预览测试与 native build 串行运行：后者会重建 `dist`，同时运行可能使预览临时遇到资源 404。末轮曾据此重跑，串行检查全部通过。
- `npm run assets:verify` 校验文件 hash、锁文件 hash、Vite 静态/动态依赖图及 PDF/runner 类别；`npm run budget:report` 使用真实文件 gzip level 9。`--artifact /absolute/path/to.dmg` 才会计量安装包。
- 机器证据：`test-results/playwright.json`、`test-results/rendering-evidence.json`、`test-results/native-rendering.json`、`test-results/budget.json`。运行 `node scripts/preflight-report.mjs` 归并浏览器附件。Playwright 只清理 `test-results/playwright-artifacts`，不删除原生/预算记录。
- 环境：macOS 27.2.1 (26B7131)、arm64、Node 26.13.1、npm 11.20.0；Playwright 1.65.1 / Chromium 159 / WebKit 27.2。真实应用由嵌入式驱动报告 `webkit 605.1.15 macos`；UA 自带通用 Intel/10.15 字样，不据此推断主机架构或最低 macOS 版本兼容性。

## 已执行结果

2026-11-30 最后全局检查：typecheck 通过，默认单元/领域测试 104/104 通过；两浏览器引擎 24 项集成全部通过。后续并行产品模块加入后，以最后一次全局 typecheck/unit 输出为准。单元原始报告为 `test-results/unit.json`。

真实 WKWebView 已完整通过 1 个组合 spec：真实二进制 range PDF、CJK、JPX、HTML 隔离与资源回退、canary 零实际请求、全部 24 个图表样本、DOM 压力、5 MiB/50,000 行/延迟大图重排、DOT 3 秒硬超时。此前发现并修复了 JS/Rust minor 不一致、WDIO 不能直接 spawn `.app` 目录、测试返回对象顶层 `error` 字段被 embedded driver 误解的问题；最终使用 bundle 内实际二进制与 `outcome` 字段。

### T-02：PDF.js 6.5.438

本地独立 `pdf.worker.min.mjs`，`/pdf/cmaps/`、`standard_fonts/`、`wasm/` 全目录及上游许可进入 manifest。PDF 输入不使用网络 URL，`useSystemFonts: false`，不启用 viewer scripting/XFA。此版本已移除 `isEvalSupported` 参数，未用强制类型断言保留旧配置。

| 样本 | Chromium / Playwright WebKit | 真实 WKWebView |
| --- | --- | --- |
| 200 页，10,459,821 bytes | 文本/非白像素、worker 和本地标准字体请求通过 | 200 页，2364 暗像素，首页约 69 ms（单次） |
| CJK Type0 | 实际请求本地 packed CMap，抽取“日本語” | 抽取“日本語”，1111 暗像素 |
| 上游 `bug_jpx.pdf`，5451 bytes | 实际成功请求 `openjpeg.wasm` 且输出非白像素 | 解码输出 8192 暗像素 |

200 页样本首页使用初始 262,144 bytes 加一次 236,205 bytes range；未创建整份 PDF 的 JS 输入副本，初始 buffer 在 worker 接管后 byteLength 为 0。记录的是可观察 buffer/传输字节，不是应用 RSS 峰值。缓存另占最多 8 MiB，并不代表 PDF.js 总内存上限。

range transport 最多两个并发请求；每次 IPC read 不超过 1 MiB。PDF.js 合并请求必须收到从原 begin 开始的完整响应，不能把拆分 IPC 片段逐个冒充完整范围；必要的组装区记录 `maxResponseBytes`，超大合并请求仍可能增加临时内存。短读/非法范围 fail closed，失败停止后续队列，取消释放 lease，晚到字节不提交。初始读取失败也关闭 source。deferred 测试覆盖并发相同 key 的缓存记账：替换前扣旧大小，命中不重读，dispose 归零。

初版生成器把页字典与 52 KiB stream 交错，PDF.js 校验末页时需遍历所有散布页字典，实际读取了约 10.2 MB。最终固定样本集中存放页字典；这是输入布局差异，不能推断所有非线性 PDF 首页都只读约 0.5 MB。生成器只写 `public/samples`，不写 Rust 文件或 native 资源源目录。

### T-03：opaque HTML

三种实际引擎（Chromium、Playwright WebKit、真实 WKWebView）的结果一致：父页面创建的 Blob 图片、Blob stylesheet、Blob 字体在 opaque frame 中未成功加载，**Blob 路径不标为支持**。保留原始 `blobAttempt` 数据后，使用限额 data 图片/字体和重写后的内联本地 CSS，均成功加载，并恢复大纲锚点到约 1 px 内。

字体原始数据 139,512 bytes；base64 约增加三分之一，`inlineCssBytes` 实测 186,175 bytes，包含 data 字体后的真实序列化字节，而非 Blob URL CSS 的短字符串。字体内联上限 2 MiB；本预检只证明资源注入方案，完整 parse5/CSS 依赖解析、根目录授权和累计资源预算属于 M5/native Broker。

iframe 仅 `sandbox="allow-scripts"`，无 `allow-same-origin`；nonce 只授权随包桥接。用户 script、onerror、frame、fetch、popup、顶层导航均受阻，子 frame 无 Tauri 全局对象且无法访问父 DOM。消息验证 source/token/generation/version/schema/长度；错误来源、旧 generation、错 token、任意 OPEN 被拒绝。父页面仍负责最终 LINK/资源登记策略，本原型不实现 M5 完整阅读器。

本地 canary 服务真实到达请求数为 0。Chromium 会为被 CSP 拦截的图片发出 Playwright request 事件，不能把该事件当成已经联网；测试同时记录被拦尝试和服务端计数。复制 Tauri 父页面 CSP 的测试通过；Chromium 159 的 HTTP loopback 测试服务需单独授予 Local Network Access 权限，未改文档 CSP，打包应用没有 loopback 服务。

### T-04：四类引擎与布局前模型

锁定 Mermaid 12.4.0、Viz 3.31.0、lang-dot 1.0.6、flowchart.js 1.18.0、Raphaël 2.3.0、Underscore 1.13.8、vendored js-sequence-diagrams 2.0.1。DOM 引擎在无原生 API 的 opaque classic-IIFE runner 中运行，无动态网络模块；DOT 使用独立 WASM worker。

| 样本 / 类型 | item / edge | 三引擎结果 |
| --- | --- | --- |
| Mermaid flowchart / graph | 6/4，2/1 | 全通过 |
| Mermaid sequenceDiagram | 3/3 | 全通过 |
| classDiagram | 2/1 | 全通过 |
| stateDiagram / stateDiagram-v2 | 3/2，各一例 | 全通过 |
| erDiagram | 2/1 | 全通过 |
| gantt / pie / timeline / journey | 2/0，2/0，2/2，3/0 | 全通过 |
| gitGraph / mindmap | 4/1，4/3 | 全通过 |
| C4Context / Container / Component | 2/1，4/2，3/1 | 全通过 |
| C4Dynamic / Deployment | 2/1，3/1 | 全通过 |
| architecture-beta（五种内置图标、junction） | 6/4 | 全通过 |
| architecture 未知 `logos:aws-lambda` | 2/1 | DB 映射为 server，保留标签和关系，有诊断，无网络取图 |
| DOT / 子图笛卡尔积边 | 6/4，8/6 | 全通过 |
| flow | 5/4 | 全通过 |
| sequence（simple、标题/note/返回消息） | 3/3 | 全通过 |

浏览器检查实际 SVG text 语义、模型数、节点数及 Blob 图片 decode，原生逐样本检查模型和图片 decode。Mermaid 通过锁定类型 DB 计数；state 额外遍历递归 parser AST 并结合 parser-produced graph，避免只看 root states 漏掉嵌套图。DOT 使用 Lezer 完整语法树，展开子图边并处理 strict/无向去重；严格边集超过 400 时直接退出，避免先创建庞大重复数组。flow 和 sequence 在上游 parse 后、drawSVG 前计数；已修复 sequence note 使用字符串 `Note` 而不是数字的契约错误。

32 KiB/1000 行在 parse 前检查；200 项/400 边在 layout 前；SVG 2 MiB/10,000 节点在呈现前检查。包含真实四引擎超模型及嵌套 state 超限负例。源配置只允许 scalar title；禁止文档 init/加载器/安全键/外部图片/icon/click。别名路由含大小写、info 首词和 flowchart 歧义，不猜测未标记代码。

SVG 使用 DOMPurify 加 css-tree 结构化清理，保留文字、路径、内部 marker/clip 引用，删除脚本、事件、foreignObject、图片、外链、动画、@规则和外部/转义 CSS url。结果作为 Blob image 使用；恶意样本保留可读文字和 marker，canary 无请求；超节点/字节样本失败。

FrameEngine 每个 RENDER/RESULT/ERROR 使用递增 requestId；source+frame token+requestId 同时匹配才消费。确定性假 runner 测试令第一条在 watchdog 后迟到、第二条仍在等待，验证旧响应不能满足新 promise；dispose 拒绝等待中的 ready/render。DOM watchdog 不宣称硬终止；忙中的 runner 显式回报 ENGINE_BUSY。

### T-05：压力与执行隔离决策

真实 WKWebView warmup 后的单次限额压力：

| 引擎 | 模型 | layout ms | 最大输入探针间隔 ms | SVG 节点 |
| --- | --- | --- | --- | --- |
| Mermaid | 200 项/199 边 | 191 | 114 | 2237 |
| flow | 200 项/199 边 | 74 | 161 | 1002 |
| sequence | 2 参与者/400 消息 | 122 | 210 | 1618 |

浏览器压力探针最大值曾为 118–266 ms；记录完整 samples，不把均值或单样本标为 P95。测试随后可继续 HTML/图表操作；未出现持续卡死。当前原型采用串行工作槽、严格模型上限、opaque runner；不将 iframe 删除或 Promise watchdog 当成硬中断，也不宣称常规交互已满足 100 ms 预算。M3 继续按真实 WebView 观测；若出现持续阻塞，独立无 IPC WebView 的执行隔离仍是必须评估的升级路径。

DOT 在 worker READY/初始化完成后启动 3 s 计算时钟，加载另有 15 s watchdog。人工 infinite-loop worker 在真实 WKWebView 约 3002 ms 被 terminate，随后普通 DOT 可重新创建 worker。此能力不延伸到 DOM 引擎。

长文 DOM 实验完整保留 5,242,880 bytes / 50,000 行源码，包含极长末行、水平和纵向滚动；预览分批挂载，延迟 1600×1200 本地图像后恢复测量锚点，原生误差 0.953125 px、1003 节点。该实验验证 DOM/重排选择，不替代 M2 的 Markdown 源映射/双向同步验收。

## 离线与体积

`dist/offline-assets.json` 包含资源路径、依赖版本/来源、用途、MIME、字节、SHA-256、required 标志与锁文件摘要；产品/预检合并构建当前 222 文件全部校验通过。`third-party-notices.json` 汇总生产依赖许可、vendored sequence 和其随源 Daniel-Bold 字体通知；simple 绘图使用本地系统 monospace，不加载 WebFont/CDN。

合并构建实测（最终数字以 `test-results/budget.json` 为准）：前端全部文件 23,819,796 bytes，逐文件 gzip 合计 4,993,043 bytes；产品 index 入口及全部 eager JS imports gzip 16,562 bytes（低于 200 KiB）；图表 runner + DOT worker 内嵌 WASM + 整个预检共享入口保守计量 gzip 2,310,930 bytes（低于 8 MiB），动态 chunks 逐项列在报告中。产品仍在后续接线，预算应在最终产品构建再测。未提供最终 arm64 发布安装包，25 MiB 安装包预算为 **未测量**，不能用前端 gzip 或 debug `.app` 冒充通过；未做正式签名/公证、原生 RSS 峰值、20 次 P95 或最低 macOS 13 安装验收。

## 交接接口与剩余边界

- M4：`RangeSource { size; read(offset,length,signal): Promise<ArrayBuffer>; close(): Promise<void> }`；`NativeRangeTransport(source,initial)`、`onFailure`、`dispose`，close 幂等由 transport 保证。`probePdf` 是预检，不是产品 adapter。PDF.js 6.5 参数与 viewport API 应按锁定类型使用。
- M3：`FrameEngine(container).render({engine,source})` / `dispose()`；`renderDot(source,signal?,timeoutMs=3000)`；`DiagramOutput { model,svg,parseMs,layoutMs,svgNodes }`。低层模型/清理/关联原型已修复，产品 queue/cache/viewer 由 M3 新模块接入；本轮不实现或覆盖它们。
- M5：复用已验证的 opaque nonce/桥接与 data/inline 资源方案；完整 HTML/CSS AST 和资源 Broker 尚不属于本原型。已锁 parse5 8.1.1、css-tree 3.2.1 / types 3.2.0。
- M2：markdown-it 15.0.3 自带公开 Token 类型，任务列表 2.1.1 使用本地最小声明；未保留冲突的 `@types/markdown-it` 14。
- 原生测试驱动和测试权限必须仅在 `native-test` 生效。已向协调报告生产 handler 中仍需移除 `preflight_samples` 注册，由 M1 修改 Rust；本轮未暗改。T-01 的权限/Broker/Cargo 结果由协调维护。
- 阶段全局 typecheck 先后被并行 M2/M4/M1 的中间类型/模块状态阻断；每次确切文件/错误均已反馈。最终交接消息必须报告最后一次实际 typecheck 结果，不把 scoped 前端构建通过写成全局类型检查通过。
- 协调复查项 C002（watchdog 后迟到响应串任务）及 C003（并发相同缓存 key 重复记账）均已修复并回归。末轮自查还补齐 DOT 拼接标识符与拼接主动属性名的语法处理；未通过正则数量代替 parser 模型。
