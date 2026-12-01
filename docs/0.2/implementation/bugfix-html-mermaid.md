# HTML 应用壳与 Mermaid 双向连线预览修复

## 问题与结果

1. Keeway 的 `index.html` 只有一个空的 React 挂载节点，正文由本地 `assets/*.js` 生成。静态 HTML 清理器移除了脚本，因此原先没有正文。现在产品入口可识别这种空应用壳，在隔离网页中运行它明确引用的本地外部脚本，保留 CSS 和脚本相对图片路径。
2. `01-system-architecture.md` 的首个图含 `Client <--> Native`。Mermaid 前置检查把连接符中的 `<` 当作 HTML 拒绝。现在仅豁免 Mermaid 的反向、双向及继承连接符，HTML 标签、点击指令和文档控制的引擎配置仍被拒绝。附件 Markdown 图的内容没有修改。

## 本地网页边界

这是对 0.2 静态 HTML 路径的有限扩充。普通有正文的 HTML 继续走静态清理路径；空应用壳需明确引用本地外部脚本才能启用新路径。远程脚本、内联启动脚本、联网请求、工作线程和超出授权根目录的文件读取不在本次支持范围内。

```mermaid
flowchart TB
  Draft[HTML 草稿快照] --> Worker[Worker 检测空应用壳与清理结构]
  Worker --> Adapter[HTML Adapter]
  Adapter -->|真实父资源授权与草稿| Pages[原生 HtmlPreviews]
  Pages -->|可撤销网页 ID| Frame[opaque sandbox iframe]
  Frame -->|ff-html 本地资源请求| Pages
  Pages -->|类型、真实路径、字节预算校验| Broker[现有资源 Broker]
  Broker --> Root[已授权文档目录]
  Frame -->|有界预览与检索消息| Adapter
  Adapter -->|dispose 等待撤销| Pages
```

- `ff-html` 是应用内的资源协议，没有本地监听端口。网页 ID 与 native read/resource token 分离；资源授权只保留在原生端。
- 资源沿用单文件 20 MiB、文档总计 100 MiB、分块读取、路径与符号链接约束。仅新增 UTF-8 JS 资源类型；HTML 子页面和任意文本文件不作为资源提供。
- 网页使用独立源与 `sandbox="allow-scripts"`，不启用同源、弹窗或主应用 IPC。响应 CSP 仅允许本地预览资源和被动 data 图片/字体，禁止 connect、worker、frame、object、form 和 eval。
- 原生导航门禁阻止脚本借自身 iframe 跳转联网或重新进入具有权限的应用源。应用首次导航后仅接受 opaque 空页与本地预览导航。
- 脚本网页不注册或执行 native link intents。原有静态文档链接流程不变。
- Bridge 等待真实 DOM 内容再发布 ready；没有正文的失败预览不覆盖此前成功的正文。取消或切换会等待迟到的网页创建完成并撤销，再由调用方关闭父资源授权。

## 验证

2026-12-01，以下检查通过：

| 检查 | 结果 |
| --- | --- |
| 全仓 TypeScript / ESLint / Vite build / offline assets | 通过 |
| 全仓 JS/TS 单元测试 | 552/552 |
| 原生 Rust 单元测试 | 72/72 |
| Mermaid 产品回归（Chromium + WebKit，含附件原图） | 54/54 |
| 原静态 HTML、安全与资源回归（双浏览器） | 28/28 |
| 新本地网页隔离、交互、编辑/重载、取消与回收（双浏览器） | 10/10 |
| 原文件 Keeway React、图片与导航切换（双浏览器） | 2/2 |
| 已构建的 typed preview 回归（双浏览器） | 8/8 |
| 默认原生 handler + 真实 Controller/产品工厂/资源协议 | 8 项通过，进程正常退出 |

原生验证通过 LaunchServices 登记用户原 HTML 和独立合成样本，用正式 TextSession 保存独立报告。实际 Keeway 的 React 中文正文可检索；合成样本验证真实 CSS、脚本相对 SVG、按钮交互、opaque 源、无主应用 IPC、网络/worker/top 导航阻止、自身 iframe 的远程与应用源跳转阻止，以及切换后的重新预览。测试使用隔离调度入口，不把它称为物理操作或最终安装入口验收。用户 HTML 测试前后的 SHA-256 相同。

首轮新浏览器用例暴露失败网页会覆盖旧正文，已修复并回归。WebKit 夹具的 UTF-8 响应头、原文件正文断言、原生夹具的异步 worker 错误观测/切换中 stale search/异步 Quit 等待也已纠正；原始失败日志仍保留在 `test-results/bug-preview/`。

复跑：

```sh
npm run typecheck
npm run lint
npm run test:unit
cargo test --manifest-path src-tauri/Cargo.toml
npx playwright test --config tests/diagrams/playwright.config.ts
npx playwright test --config tests/html/playwright.config.ts
npx playwright test --config tests/local-html/playwright.config.ts
FAST_FILE_HTML_SAMPLE=/absolute/path/to/keeway/index.html npx playwright test --config tests/local-html/playwright.config.ts --grep 'original Keeway'
FAST_FILE_HTML_SAMPLE=/absolute/path/to/keeway/index.html node tests/local-html/native/run.mjs
```

原文件按环境变量显式指定，仅供读取，不复制到仓库。截图与原始执行记录在忽略目录 `test-results/bug-preview/`。先前 0.2 发布候选的验证记录保留，不替代本次产物的证据。

## 本次构建

修复代码提交：`8688e01`。新 macOS arm64 发布目录：`artifacts/0.2.0/05fdcff5f9eb/`；完整源指纹为 `05fdcff5f9eb8867694be5890ee4917f32b02a840287effa5a8936b93303c498`。

- 默认 release 应用与 DMG 均已生成，离线资产 253 项校验通过；安装包约 9.63 MiB，eager JS gzip 为 174,322 字节，均满足既有静态预算。
- 只读挂载 DMG、包内应用与隔离安装副本逐文件比对、`codesign --verify --deep --strict` 通过。
- 发布审计明确允许本次新增的两个主应用命令及 `ff-html` frame 来源，主应用的 script/connect 策略不放宽。审计工具 16 项自测通过，当前产物静态审计没有失败项。
- 签名公证、Gatekeeper 和最终正常入口的全部物理操作/性能验收没有在本次补测中建立；原有 unverified 项不改为 passed。真实 native 验证范围见上文。
