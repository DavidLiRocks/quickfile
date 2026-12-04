# Windows 阶段 3 验证记录

2026-12-05 在 Windows 11 Pro 25H2 x64（26200.9974）执行。工作区、隔离安装目录、
应用数据和文档夹具位于本地 NTFS。WebView2 Evergreen 已安装，实际运行版本为
158.0.4370.45。工具链为 Node.js 26.13.1、npm 11.20.0、Rust 1.100.1 和 Tauri CLI 2.11.5。

## 候选包

- 阶段基线 `b51f1707f0cde12073a9d4f5bbe98fb78cf03c44`。
- 构建提交 `1c3c7558175f76990556f97775bb440a2c8d5a4d`，Git 树
  `e7420872ac9d504cd56dcbd30f7a3026ff282d24`。后续提交补充验收文档。
- 文件 `artifacts/windows/1c3c7558175f-6443287afc22/QuickFile_0.3.1_x64-setup.exe`，
  11,513,321 字节，SHA-256
  `6443287afc22143f076687dadd2e6797ccb5fe529fe027d4da6636fb9e005981`。
  同目录有 `.sha256` 和 `build-receipt.json`。
- 版本沿用仓库的 `0.3.1`。目标为 `x86_64-pc-windows-msvc`，
  使用 `custom-protocol` 生产功能。安装包和已安装主程序的 Authenticode 均为 `NotSigned`。
- 安装后的 `quickfile.exe` 为 14,911,488 字节，PE 架构为 `0x8664`，文件版本为 `0.3.1`，
  SHA-256 为 `a52bb3e109492147efacaa41042692086ce0354ecf43a293e38574e7e1750d03`。
  构建回执中的 `application` 摘要对应 Cargo 目录中的未打包程序。针对实际安装程序的
  只读字节比对确认，在内存中复原 Tauri 写入的 NSIS 包类型标记后，摘要和回执一致。
  [Tauri 2.11.5 打包源码](https://github.com/tauri-apps/tauri/blob/tauri-cli-v2.11.5/crates/tauri-bundler/src/bundle.rs)

## 系统入口与状态

| 用例 | 实测结果 |
| --- | --- |
| ACWIN-18 | `passed`。Explorer 右键「打开方式」菜单直接列出 QuickFile。冷启动恢复已固定的文档，再打开本次文件。运行中先最小化窗口，再从同一菜单选择第二个文件，原进程收到文件并激活文档。 |
| ACWIN-18 批次与草稿 | `passed`。第二进程在首进程启动约 100 毫秒后提交文件。两个批次均在恢复后入列，输入顺序对应持久化入列序号。启动进程和转发器使用不同工作目录时，相对路径按发送方目录解析。三项请求中第 2 项缺失时显示 `2: FILE_NOT_FOUND`，另外两项照常打开。大小写别名和重复请求保持同一条目与草稿，并打开了 359 字符的扩展长度路径。 |
| ACWIN-19 | `passed`。工具栏定位实际在 Explorer 选中 `links 中文 😀.md`。点击 Markdown 外链时，系统默认 Chrome 向测试环回服务请求完整 URL 和查询参数，WebView2 仍停留在文档窗口。脚本发出的非可信点击未访问环回服务。 |
| ACWIN-16 与 ACWIN-11 正常路径 | `passed`。覆盖升级后恢复主题、语言和固定列表。转发重复请求后草稿仍可编辑，通过退出确认中的「保存并继续」写回，UTF-8 BOM 和 CRLF 保持原样。进程退出后从独立进程读回，再重启并核对编辑器内容。 |

## 安装、检查与 macOS

隔离测试在确认测试帐户没有正式 QuickFile 注册项、安装目录及应用数据后开始。
同一构建提交用 `0.3.0` 配置覆盖生成低版本验证包。用该包安装和写入会话、设置，
再用上面的 `0.3.1` 候选包覆盖升级。核对已安装的应用版本、当前用户的「已安装的应用」
和开始菜单入口，以及三项数据文件（设置、会话、身份盐）的 SHA-256。
安装和升级前后比较全部 31 个扩展名的用户选择和类关联值，并核对 HTTP/HTTPS 默认浏览器。
用 `/S` 执行普通卸载。开始菜单和桌面快捷方式、卸载入口和 QuickFile 候选注册均已清理，
三项数据文件与 28 个文档及资源夹具的 SHA-256 保持一致。归档该轮生成的测试数据后，
从同一 `0.3.1` 候选包全新安装，用开始菜单快捷方式启动到空会话，再正常退出和卸载。
两轮卸载均保留对应测试数据，证据确认后将测试数据移到独立验收目录。

Windows 本地运行 `npm ci`、`npm run setup:frontend`、`npm run check`、
`npm run test:rust -- --target x86_64-pc-windows-msvc`、
`npm run tauri -- build --target x86_64-pc-windows-msvc --bundles nsis --ci -- --locked`
及 `npm run assets:verify`。生产构建核对了 343 个离线资产及其 SHA-256。
前端检查包括 TypeScript、ESLint、Vitest 1,117 项和 Node 141 项，7 项按平台条件跳过。
Rust 184 项通过。首次把前端与原生检查同时运行时出现计时用例超时。
先跑前端再跑 Rust 的复跑通过，Rust 本机使用 4 个测试线程。
原件预览回归在本机 Chromium 和 WebKit 各通过 4 项，锁定的原件字节通过核对。
GitHub Actions 的 `windows-2025` 作业待在托管 runner 上执行。

macOS 主配置、Apple Silicon 发布守卫、签名入口、Quick Look 工程、安装脚本和已有
macOS/Ubuntu CI 步骤均保持原路径。本机通过 macOS 配置守卫、Quick Look 元数据及
14 种 PDF 标签目录检查，并按锁文件解析 `aarch64-apple-darwin` 生产依赖图和生成目标
许可证清单。ACWIN-23 仍需 Apple Silicon 生成、安装实际 DMG，再验证 Finder 打开、保存、
独立 Quick Look、预览历史准入及阅读列表合并。

## 预览与剩余验收

从同一候选的已安装程序轮换打开 PDF、本地静态 HTML、本地模块 HTML 和 Markdown，
12 轮均完成。核对了 PDF 画布、静态 HTML 的 CSS 与已授权图片、受限图片和内联脚本、
`qf-html` 沙箱入口、Markdown 的 KaTeX、Mermaid 和文尾。另用 WebView2 会话模拟
断网，`navigator.onLine` 返回 `false`。两批共 10 轮，本地模块 HTML 各有一次未在
时限内显示正文。补采诊断记录到预览报告本地脚本未生成内容，远程图片请求被 CSP 拦截。
静态 HTML、PDF 与 Mermaid 的 10 轮均通过，离线编辑和 NTFS 保存也已实测通过。
目前的诊断尚未定位本地模块 HTML 的偶发失败根因。

本机已装 Evergreen，缺少 WebView2 时触发安装器下载仍需该运行时尚未安装的独立
Windows 环境。实体 Explorer 到 QuickFile 的跨窗口文件拖放待在实际 Windows 桌面
用鼠标复验。系统语言偏好切换和多 DPI 仍需相应桌面配置。正式 Release 的资产上传与
下载后校验属后续发布验收。

原始本机证据位于 `test-results/windows-stage3/`，包括 `candidate-build.log`、
`payload-hash.json`、`install-before.json`、`install-upgrade.json`、
`install-candidate-clean.json`、`clean-start-menu-session.json`、
`install-uninstall-after-upgrade.json`、`fixtures-after-uninstall.json`、`shell-cold.json`、
`smoke-shell-warm.json`、`smoke-candidate.json`、`smoke-links.json`、`links-verified.flag`、
`smoke-previews.json`、`smoke-offline.json`、`smoke-offline-diagnostic.json`、
`check-final.log`、`test-rust-final.log`、`preview-regressions.json`、
`platform-release-license.log` 和 `macos-cargo-check.log`。
