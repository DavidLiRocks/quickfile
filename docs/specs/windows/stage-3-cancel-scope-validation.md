# Windows 阶段 3 取消与系统入口复验

2026-12-05 在 Windows 11 Pro 25H2 x64（26200.9974）、Evergreen WebView2
158.0.4370.45 与本地 NTFS 验证。安装、应用状态和文档均使用隔离夹具。
升级失败回滚、卸载归属和首个 PDF 的前次验证见[阶段 3 安装回滚与交接复验](stage-3-handoff-recheck.md)。

## 候选标识

- 源码提交 `89692620a7b777bc13a687bd0f1f8f2046a6ac89`，Git 树
  `f1a37e75d2a0b161a48a94c411af3b241282c229`。构建后的提交补充文档。
- 文件 `artifacts/windows/89692620a7b7-2493fd97f7aa/QuickFile_0.3.1_x64-setup.exe`，
  11,544,609 字节，SHA-256 `2493fd97f7aa9cf6b1c5979688b2ce90a8e2cb5b3ee28d3d528f84188ed94355`。
  同目录含 `build-receipt.json` 与 `.sha256`。目标 `x86_64-pc-windows-msvc`，
  功能 `custom-protocol`，沿用 `0.3.1`，安装器和应用均未签名。
- 已安装的 `quickfile-reader.exe` 为 15,027,200 字节，PE 架构 `0x8664`，SHA-256
  `02d7d3247472cb278e6dfd2ac748036a42dc9115cd4cc5d6074b4467b75dd1ce`。
  在内存中复原 Tauri 的 NSIS 包类型标记后，与构建回执中的程序摘要一致。

## 取消与交接

原生层在停止批次时核对仍待确认的退出请求标识。只有批次确实为该次退出停止、
尚未提交任何分段，且对应退出已取消时，才允许原发送进程重新递交。
已有部分提交时继续报告结果不确定。普通关闭文档和主动取消产生终止回执。

| 最终候选实测 | 结果 |
| --- | --- |
| 关闭正在被同路径批次重新打开的文档 | 原生批次显示 `cancelled`、零提交。发送进程以 `1223` 退出。文档离开阅读列表和持久化会话，未重新出现。 |
| 直接取消尚未交付的批次 | 原生状态为 `cancelled`、零提交。发送进程以 `1223` 退出，文档未入列。 |
| 停止零提交批次后选择取消退出 | 实测请求带原生退出标识。同一个发送进程自动递交并返回 `0`，文件以序号 `9` 持久化，草稿仍在。 |
| 取消退出时已有三批等待 | 原进程保留草稿，三批均返回 `0`，六个文件按序号 `3` 至 `8` 持久化。 |
| 保存并退出后第三批启动 | 第三批发出时原进程已退出，接管进程尚未开窗，交接保留仍在。A 接管，B、C 转发并返回 `0`。六个文件按序号 `10` 至 `15` 持久化，草稿与预期保存字节一致。 |

## Explorer、默认浏览器与离线首开

- Windows Shell 完整候选列出了安装版 QuickFile 的 Markdown 和 PDF 处理程序。选择
  实际安装路径后，冷启动与运行中转发使用同一个安装版 PID。`.md` 在本机推荐菜单出现，
  `.pdf` 在完整候选中出现。真实 Explorer 的「打开方式」完整对话框显示 QuickFile，
  从右键子菜单点击 QuickFile 实际打开第三个文档，仍在同一 PID，用户默认关联保持一致。
- 点击在资源管理器中显示文件，实际 Explorer 选中获准的中文和表情路径。点击文档的本地测试
  链接时，系统默认浏览器 Chrome 请求了带完整查询参数的环回地址，文档窗口保持原地址。
  合成点击未发起该外部请求。
- 用新的空工作区在 WebView2 模拟断网后首次打开 PDF，画布直接显示。随后 PDF、静态 HTML、
  本地模块 HTML 和 Mermaid 各通过一次离线冒烟。普通卸载后设置、会话、身份盐与 28 个
  隔离文档及资源文件的摘要保持一致。

## 本机检查与待验收

`npm run check` 通过，Vitest 1,120 项，Node 144 项通过、7 项跳过。Windows Rust
192 项通过，包括普通取消和取消退出对应的两个定向用例。锁定的生产构建、344 个离线资产
校验和体积检查通过。外壳 gzip 为 204,156 字节，图表资源 gzip 为 2,573,085 字节。

历史本地模块 HTML 偶发仍见[前次诊断](stage-3-preview-validation.md)。跨窗口实体拖放、
托管 Windows CI、其他 DPI 与系统语言、缺少 WebView2 时的联网引导，以及 Apple Silicon
实际 DMG、Finder 和 Quick Look 仍待对应环境。

本机证据位于 `test-results/windows-stage3-cancel-scope/`。安装包与载荷为
`candidate-build.log`、`payload-hash.json` 和 `budget.json`。运行记录为 `app-ordered-exit.json`、
`fixed-cancel-scope-offline.json`、`system-shell-open-once.json`、
`system-shell-chooser-once.json`、`smoke-links.json` 和 `install-uninstall.json`。

## 交付前同包升级与回滚

用首轮实际安装包（`1c3c7558175f`）安装 `quickfile.exe`，再用本页候选覆盖升级。
暂存目录拒绝写入、旧「打开方式」登记拒绝写入、旧卸载器禁止删除共享三次均返回
`1603`。旧程序、卸载器、安装路径和登记保留。第三种情形观察到新程序创建后被撤回。

解除故障后，传入另一 `/D` 路径的覆盖升级成功，程序仍装在原目录。旧程序移除，旧版
自有「打开方式」入口指向新程序，31 种扩展名的默认关联保持一致。三次失败、成功升级和
普通卸载后，四个隔离文档（含安装目录内一个文档）及实机生成的设置、会话和身份盐的
SHA-256 均一致。复验前后安装包摘要一致。

证据位于 `test-results/windows-stage3-delivery-upgrade/fixed-candidate/`，汇总见
`delivery-recheck.json`，故障回执见 `failed-upgrades.json`，文件摘要见 `user-*.json`。
