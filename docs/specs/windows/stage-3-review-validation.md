# Windows 阶段 3 评审复验

2026-12-05 在 Windows 11 Pro 25H2 x64（26200.9974）及已有 Evergreen WebView2
158.0.4370.45 的桌面执行。安装目录、应用数据和夹具位于本地 NTFS。
此前的包及结果见[阶段 3 验证记录](stage-3-validation.md)。
后续候选及两种预览超时的独立诊断见[阶段 3 预览复验](stage-3-preview-validation.md)。

## 候选与构建

- 评审基线为 `2b240546a35e96635b407ab6e51931fbf6451c78`。候选从
  `04d4d30a716e99e8a68a3ebfdcc7a0427efbcd0f` 构建，Git 树为
  `e6a0b45bb8fbd140b10990752396baeece6aa89c`。后续提交只补充文档。
- 候选位于 `artifacts/windows/04d4d30a716e-4110f2c52836/QuickFile_0.3.1_x64-setup.exe`，
  为 11,532,901 字节，SHA-256 为
  `4110f2c528362409651d7824e8d8ed6bc6c5bb7d43babf2d458997fb3607b299`。
  同目录存放 `build-receipt.json` 和 `.sha256`。
- 版本沿用仓库的 `0.3.1`。目标为 `x86_64-pc-windows-msvc`，功能为
  `custom-protocol`，工具链为 Node 26.13.1、npm 11.20.0、Rust 1.100.1、
  Tauri CLI 2.11.5。安装器与应用的 Authenticode 均为 `NotSigned`。
- 已安装的 `quickfile-reader.exe` 为 15,001,088 字节，PE 架构 `0x8664`，
  SHA-256 为 `29546e1c898256d5387527e4a30a97dc24eb8b0cc4025501d204c1ed6fdbcc27`。
  在内存中复原 Tauri 的 NSIS 包类型标记后，程序摘要与回执中的未打包程序一致。
  [Tauri 打包源码](https://github.com/tauri-apps/tauri/blob/tauri-cli-v2.11.5/crates/tauri-bundler/src/bundle.rs)

## 安装、草稿与打开方式

- 在确定测试帐户没有正式安装和应用数据后全新安装候选。用同一修正源码、只覆写版本为
  `0.3.0` 的验证包安装和写入隔离测试状态，再用上述候选覆盖升级。候选版本、开始菜单入口、
  当前用户卸载入口、文件关联命令和 31 个受支持扩展名均核对通过。从开始菜单快捷方式
  启动，应用恢复了上次阅读会话。
- 应用有未保存草稿时，交互安装和卸载都显示提示，要求保存、退出后重试。分别在安全验证版
  升级到候选和候选已安装两种状态复测。静默安装及注册的 `QuietUninstallString` 返回
  `1618`。原进程、编辑器草稿、磁盘上的文档、安装文件与注册项哈希核对一致。
  交互卸载的 NSIS 外层启动器在启动子进程后返回 `0`，同时实测子进程提示并阻止了卸载。
  通过应用的正常退出流程保存，然后重试升级和普通卸载均成功。
- 比较全新安装、升级和普通卸载前后 31 类文件的用户默认选择、选择哈希、类值及 HTTP/HTTPS
  默认浏览器。预置的同名便携版 `Applications\quickfile.exe` 保持逐字节一致，普通卸载清除
  自己的 `Applications\quickfile-reader.exe` 登记、程序文件和快捷方式。设置、会话、身份盐和
  23 个文档与资源夹具的摘要在普通卸载前后相同。
- 实际 Explorer 的快捷推荐菜单列出便携版。Windows Shell 的完整候选枚举
  同时列出便携版和安装版，按安装路径选择后调用 Windows 的打开处理程序。含中文路径的
  冷启动和运行中转发在同一安装版进程（PID `8052`）激活两个文件，持久化顺序为 `5, 6`。
  [Windows Shell 候选枚举](https://learn.microsoft.com/en-us/windows/win32/api/shobjidl_core/nf-shobjidl_core-shassocenumhandlers)
- 应用的定位按钮在 Explorer 中选中了获准的 `links 中文 😀.md`。实际点击 Markdown
  外链后，默认浏览器向测试服务提交了完整 URL 和查询参数，WebView2 留在文档窗口；
  脚本合成点击没有发出该请求。

## 退出确认与批次

实测普通 Windows 桌面的同一账户、同一会话及中等完整性级别。一次冷启动的第二个发送者
在首个进程启动后 116 毫秒发出文件。旧会话恢复，两个批次的入列序号为 `10, 11, 12, 13`。
设置对话框暂停约 34.3 秒期间，两次打开等候回执。恢复后两次发送成功退出，含中文和表情
符号的文件按 `2, 3, 4` 持久化，第二个发送进程从独立工作目录传入相对路径。
正常退出确认期间，选择「取消」后原进程接收文件并保持草稿。选择「保存并继续」后原进程
正常退出，等候中的发送进程接管并按入列序号 `6, 7` 恢复和打开文件。发送方会区分完成、
拒绝、可重试和结果不确定。独立的保存退出夹具经字节比对保留 UTF-8 BOM 与 CRLF。

## 预览诊断

前一候选在 WebView2 模拟断网的 10 轮中，两次本地模块 HTML 标题未出现。一轮只记录到
选择器超时，另一轮状态提示本地脚本未生成正文（`HTML_SCRIPT_FAILED`）。原日志的裸
`404` 没有绑定请求 URL。

评审候选在正常网络及 WebView2 模拟断网时分别轮换 Markdown 与静态、模块 HTML 各
12 轮。三个预览均各通过 12 轮。随后用独立 WebView2 配置，按此前的顺序轮换
PDF、静态 HTML、模块 HTML、Markdown，并模拟断网、拦截 HTTPS。该组的模块 HTML
和 PDF 各通过 12 轮，静态 HTML 10/12、Mermaid 8/12。静态 HTML 的第 7、9 轮提示
桥接响应超时。Mermaid 的第 4、8 轮停在渲染中，第 11、12 轮报告渲染错误。

同候选记录了 `qf-html.localhost/<文档令牌>/__document__.html`、`local/app.mjs`、
`local/label.mjs`、`local/view.css`、`__qf_bridge.js` 及授权图片的 `200` 响应和
DOMContentLoaded 时标题已生成、桥接发出 `READY(empty=false)` 的顺序。越界测试图片
`http://qf-html.localhost/outside.svg` 返回 `404`。测试远程图片
`https://example.com/scripted-test.png` 被 CSP 拦截。两次旧候选模块 HTML 失败在新包的
36 轮中未重现，HTML/Mermaid 偶发超时仍待定位与验收。

## 本机检查与待验收

- Windows 本机通过 `npm ci`、`npm run setup:frontend`、
  `npm run check`（Vitest 1,117 项，Node 142 项通过及 7 项跳过）、
  `npm run test:rust -- --target x86_64-pc-windows-msvc`（187 项）、生产 NSIS 构建、
  `npm run assets:verify`（343 个离线文件）和本机 Chromium、WebKit 各 4 项原件预览检查。
  托管 `windows-2025` 作业仍待运行。
- macOS 签名、Apple Silicon 发布、Quick Look 配置和已有 CI 路径经差异核对。Windows
  本机通过 macOS 配置守卫与 Quick Look 元数据检查（含 14 种 PDF 标签目录）；
  `aarch64-apple-darwin` 生产依赖及功能与评审基线相同。现有许可证生成器读取 Cargo
  元数据时额外纳入了 `tokio-macros 2.7.2` 的 MIT 许可。Apple Silicon 的实际 DMG 安装、
  Finder、保存和 Quick Look 待在目标平台验收。
- 实体 Explorer 跨窗口拖放、不同 DPI 和系统语言、缺少 Evergreen 时的联网安装，以及
  Release 上传后下载校验仍待相应条件。

本机原始证据位于 `test-results/windows-stage3-review-fixes/`。构建与二进制为
`candidate-build.log`、`payload-hash.json`，安装和运行证据为 `install-*.json`、
`app-guarding*.json`、`interactive*.observed`、`app-forwarding.json`、`app-cold-startup.json`、
`system-shell-open-once.json`、`start-menu-launch.json` 和 `smoke-links.json`，预览为 `html-diagnostics*.json` 和
`preview-regressions.json`。
