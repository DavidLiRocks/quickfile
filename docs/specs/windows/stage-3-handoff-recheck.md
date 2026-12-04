# Windows 阶段 3 安装回滚与交接复验

2026-12-05 在 Windows 11 Pro 25H2 x64（26200.9974）、Evergreen WebView2
158.0.4370.45 和本地 NTFS 上执行。安装目录、应用状态和文档均为隔离夹具。
前一候选的安装完成页与 IPC 传输结果见[阶段 3 最终候选复验](stage-3-final-review-validation.md)。

## 候选标识

- 构建提交 `43f5c43cc92f369f62b8b285b772fda377c5af7b`，Git 树
  `223e9045c02524262383d257f18f1295c5260eae`。构建后的提交补充文档。
- 文件 `artifacts/windows/43f5c43cc92f-9313a5dbf891/QuickFile_0.3.1_x64-setup.exe`，
  11,542,782 字节，SHA-256 `9313a5dbf8910bceb91349e0fce19d2ce29766bb22565b8cb0d37d7befe649d8`。
  同目录含 `build-receipt.json` 和 `.sha256` 文件。目标 `x86_64-pc-windows-msvc`，
  功能 `custom-protocol`。候选沿用仓库版本 `0.3.1`，安装器和程序均未签名。
- 已安装的 `quickfile-reader.exe` 为 15,024,128 字节，PE 架构 `0x8664`，SHA-256
  `24c0da80ea9e917539690ee10bce5766f02e7cac168c92bb0ad2d01e5eff388c`。
  在内存中复原 Tauri 的 NSIS 包类型标记后，应用摘要与构建回执一致。

## 升级失败与卸载归属

安装器在原安装目录下暂存并核对两个可执行文件。原文件的备份保留到关键文件替换和
当前用户注册表事务都成功。旧 `quickfile.exe` 在登记提交后移除。失败时回滚登记和
已经完成的文件替换，恢复过程遇到进一步的文件错误时保留备份并报告位置。
[Windows 注册表事务接口](https://learn.microsoft.com/en-us/windows/win32/api/winreg/nf-winreg-regcreatekeytransactedw)

使用第一轮实际安装包 `1c3c7558175f` 安装 `quickfile.exe`，用最终包执行三种失败夹具。

| 故障条件 | 实测回执与结果 |
| --- | --- |
| 旧安装目录拒绝创建暂存文件 | 返回 `1603`，旧程序、卸载器和登记保持 |
| 旧打开命令的注册键拒绝写入 | 返回 `1603`，事务中已准备的登记未发布 |
| 旧卸载器以禁止删除共享的方式打开 | 返回 `1603`，观察到新程序文件创建后被撤回 |

三次均比对旧程序、卸载器、卸载登记和「打开方式」登记的摘要，也核对了 31 种文件的
默认关联。释放文件句柄和恢复测试 ACL 后重试成功，升级仍位于原目录。另一路径复制的
卸载器和仅改变登记路径大小写的卸载调用均返回 `1603`。实际同名便携登记复验保持一致。
全新安装的普通卸载返回 `0`，设置、会话、身份盐及 8 个文档和资源夹具的摘要一致。

## 三批次进程交接

- 取消退出时，原进程保留草稿，三批的六个文件按入列序号 `2, 3, 4, 5, 6, 7` 持久化。
  三个常规发送进程均返回 `0`。重复发出两次原生关闭请求，只有一份确认。
- 单独让原生批次在任何文件交付前被取消。关闭确认取消后，同一个发送进程自动重新递交，
  回执为 `0`，文档以序号 `8` 进入阅读列表，原编辑草稿仍在。
- 保存并确认退出时，先接收 A、B，再在原进程正常退出、首个等待进程尚未开窗时发出 C。
  此时同用户同会话的交接保留仍在。A 接管，B、C 正常转发并返回 `0`。六个文件依次以
  `9, 10, 11, 12, 13, 14` 持久化，原草稿与预期保存字节一致。

## 离线首个 PDF

中间候选 `7123691a0fc9` 的空工作区第一次收到 PDF 时，在线和 WebView2 模拟离线均曾
看到阅读列表已激活，画布已生成，但预览容器被隐藏。空工作区的异步清理在 PDF 激活后
仍重置阅读区。修复后清理只在该操作仍是最新意图时重置阅读区。

最终包在全新的空工作区中先从原生入口转发单个 PDF，再转发其余本地文档。WebView2
模拟断网、以及拦截外部 HTTP(S) 并模拟离线状态两组，首个 PDF 均直接显示。两组各轮换
两次 PDF、静态 HTML、本地模块 HTML 和 Markdown 中的 Mermaid，各为 `2/2`。

Chromium 先复现新用例失败，修复后 Chromium 和 WebKit 共通过 8 个首个 PDF、空会话和
恢复会话的冷启动，以及运行中打开用例。两端已有的「返回来源」用例原本因可访问名称中
的双向隔离符定位超时。本机用实际可访问名称重跑，两端均通过链接打开和滚动位置恢复。

## 本机检查与待验收

`npm run check` 通过，Vitest 1,120 项，Node 144 项通过、7 项跳过。Windows Rust 190 项
在本轮最终 Rust 源码上通过。锁定的生产构建及 344 个离线资产摘要通过。体积检查通过，
外壳 gzip 为 204,097 字节，图表资源 gzip 为 2,573,026 字节，安装器为 11,542,782 字节。
历史本地模块 HTML 偶发仍见[前次诊断](stage-3-preview-validation.md)。托管 Windows CI、
实体跨窗口拖放、其他 DPI 与系统语言、新机的 WebView2 联网引导和 Apple Silicon 实际
DMG、Finder 与 Quick Look 仍待对应环境。正式发布另行安排。

本机记录位于 `test-results/windows-stage3-handoff-recheck/`。安装和失败证据为
`shipping-failed-upgrades/` 与 `shipping-portable-upgrade/`，进程证据为
`app-ordered-exit.json`，离线证据为 `fixed-shipping-pdf-offline.json` 和
`fixed-shipping-external-offline.json`。中间候选的失败为 `fixed-handoff-early-pdf-*.json`。
普通卸载为 `install-uninstall.json` 和 `shipping-fixtures-after-uninstall.json`。
候选构建与程序校验为 `final-candidate-build.log`、`payload-hash.json` 和 `budget.json`。
