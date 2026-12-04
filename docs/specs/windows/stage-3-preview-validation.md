# Windows 阶段 3 预览复验

2026-12-05 在 Windows 11 Pro 25H2 x64（26200.9974）与 WebView2 Evergreen
158.0.4370.45 上执行。校验目录、安装位置和文档夹具均为隔离测试数据。

## 故障对照

将[阶段 3 评审候选](stage-3-review-validation.md)安装到隔离目录，以默认代理设置轮换
PDF、静态 HTML、本地模块 HTML、Mermaid。正常联网与 WebView2 模拟断网各 16 轮。

| 环境 | Mermaid | 静态 HTML | 模块 HTML | PDF |
| --- | --- | --- | --- | --- |
| 正常网络，默认代理设置 | 9/16 | 7/16 | 16/16 | 16/16 |
| WebView2 模拟断网，默认代理设置 | 10/16 | 6/16 | 16/16 | 16/16 |

两类故障分别记录。Mermaid 失败轮的 `about:srcdoc` 请求
`http://tauri.localhost/runtime/diagram-runner.js`，静态 HTML 失败轮请求
`http://tauri.localhost/runtime/html-product-bridge.js`。各轮均出现
`ERR_CONNECTION_REFUSED`，框架触发 `script-error`，正文框架可继续达到
`DOMContentLoaded`，对应的就绪信号缺失。该证据定位到 Windows 沙箱加载内置脚本的
入口，现有日志还无法确定浏览器内部漏接请求的具体条件。

## 修复与候选

Windows 安装版主窗口按两种固定标识从包内读取脚本，分别在首次使用时缓存。主窗口的
CSP 只为这两个新内联入口加入构建时生成的 SHA-256，沙箱继续依赖每个框架自己的 nonce。
两个框架保留 `allow-scripts`、opaque origin、`connect-src 'none'` 和消息来源校验。
用户本地模块 HTML 继续使用已有 `qf-html` 资源范围与页面生命周期。
[CSP 对本地文档的继承规则](https://www.w3.org/TR/CSP/#csp-inheriting-to-avoid-bypasses)

- 构建源码为 `80c4588ab9d491ea3ccbb9fdcf60558770a0fec1`，Git 树为
  `50033344ca7a1bcff3d6298b5357d9eef83158f2`。候选之后的提交补充文档。
- 文件为 `artifacts/windows/80c4588ab9d4-7a2f0a6909fe/QuickFile_0.3.1_x64-setup.exe`，
  11,536,225 字节，SHA-256 为
  `7a2f0a6909fe3c1baaa8e85df4393a92fe90dba47c3c59dc777ad61664bd815e`。
  同目录有 `build-receipt.json` 和 `.sha256`。目标 `x86_64-pc-windows-msvc`，
  功能 `custom-protocol`，安装器与程序均未签名，版本沿用仓库的 `0.3.1`。
- 已安装文件 `quickfile-reader.exe` 为 15,012,864 字节，PE 架构 `0x8664`，SHA-256 为
  `16eff619355153864378458ea94f36e9eb0a4380747c5b093e013773a826a52f`。在内存中复原
  NSIS 包类型标记后，摘要和构建回执中的未打包应用一致。

## 本机复验

同一包在普通 Windows 用户下全新安装。体积检查通过，外壳的 gzip 合计为
204,019 字节（上限 204,800），图表资源的 gzip 合计为 2,572,978 字节（上限 8,388,608），
安装器为 11,536,225 字节（上限 26,214,400）。生产构建核对 344 个离线资产及摘要。

| 环境 | Mermaid | 静态 HTML | 模块 HTML | PDF |
| --- | --- | --- | --- | --- |
| 正常网络，默认代理设置 | 16/16 | 16/16 | 16/16 | 16/16 |
| WebView2 模拟断网，默认代理设置 | 16/16 | 16/16 | 16/16 | 16/16 |
| 前次参数（模拟断网、`--no-proxy-server`、拦截 HTTPS） | 12/12 | 12/12 | 12/12 | 12/12 |
| 显式拦截两个旧脚本子框架请求的测试 | 4/4 | 4/4 | 4/4 | 4/4 |
| 新会话在模拟断网后首次打开预览 | 4/4 | 4/4 | 4/4 | 4/4 |

最后一组以全新的应用数据启动，仅载入 PDF。在断网后由同会话的原生发送进程交付其余
文件，收到成功回执，再首次加载两种沙箱脚本。记录中的框架均未请求两个旧 URL。
实测沙箱脚本内容的摘要匹配 CSP 和打包文件，nonce 存在，父窗口 DOM 访问和额外插入的
测试脚本均被拒绝。普通卸载保留了应用状态与 8 个文档及资源文件。

前端 `npm run check` 和 Windows `npm run test:rust -- --target x86_64-pc-windows-msvc`
通过，Rust 为 188 项。Chromium、WebKit 的 8 项原件预览回归及两端 Quick Look 浏览器
代理复测通过。按锁文件核对的 `aarch64-apple-darwin` 依赖及功能集合相同。

历史模块 HTML 偶发未在本轮重现，原记录保留。实际联网引导安装、跨窗口实体拖放、
不同 DPI 与系统语言、托管 Windows CI，以及 Apple Silicon 的实际 DMG、Finder 和
Quick Look 仍待对应环境验收。

证据保存在 `test-results/windows-stage3-preview-fix/`。旧包复现为 `baseline-normal.json`、
`baseline-offline.json`，候选为 `fixed-*.json`、`payload-hash.json`、`budget.json`、
`preview-regressions.json` 和 `quicklook-browser/results.json`。
