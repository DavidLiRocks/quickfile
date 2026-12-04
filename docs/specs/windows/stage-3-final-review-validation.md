# Windows 阶段 3 最终候选复验

2026-12-05 在 Windows 11 Pro 25H2 x64（26200.9974）、Evergreen WebView2
158.0.4370.45 及本地 NTFS 验证。测试使用同一账户、同一会话的中等完整性进程，
安装目录、文档和应用状态均为隔离测试数据。

## 候选标识

- 源码提交 `8b7b8e323e53d597450094d716784e86dd1e26ac`，Git 树
  `db137c32acac6c77038a7b90ced9b707393a1c8b`。构建后的提交补充验收与安装文档。
- 文件 `artifacts/windows/8b7b8e323e53-90360199ed0c/QuickFile_0.3.1_x64-setup.exe`，
  11,540,713 字节，SHA-256 `90360199ed0c636fdc40bd22089aeeb2e9c4451399200921d98edfd5e68cfdd9`。
  同目录含 `build-receipt.json` 和 `.sha256`。目标 `x86_64-pc-windows-msvc`，
  功能 `custom-protocol`，沿用仓库版本 `0.3.1`。安装器和程序的签名状态均为 `NotSigned`。
- 安装后的 `quickfile-reader.exe` 为 15,022,592 字节，PE 架构 `0x8664`，SHA-256
  `2cd73ee5e412f1b284ca21fcbb36986d62c2804bf682f2277a1bb1c4cdcbec2b`。
  在内存中复原 Tauri 的 NSIS 包类型标记后，程序摘要与回执中的未打包程序一致。

## 安装与退出

- 用第一轮实际安装包（`1c3c7558175f`，SHA-256
  `6443287afc22143f076687dadd2e6797ccb5fe529fe027d4da6636fb9e005981`）安装
  `quickfile.exe`，再从最终包传入另一 `/D` 目录覆盖升级。卸载登记和新程序留在原目录，
  另一路径没有安装。旧自有 `Applications\quickfile.exe` 的精确打开命令改为同目录的
  `quickfile-reader.exe`，保留了既有登记名称。另一轮预置同名便携登记，升级和卸载前后
  导出摘要一致。两轮均对照了 31 种扩展名的默认应用选择及关联值。
- 将升级后的卸载程序复制到另一隔离目录执行，返回 `1603`，原安装和登记保留。运行原目录
  登记的静默卸载命令成功，清理了自有入口。全新安装后复测普通卸载，设置、会话、身份盐及
  8 个文档和资源夹具的摘要保持一致。
- 交互安装停留在完成页时，第二个静默安装进程返回 `1618`，桌面快捷方式尚未写入。保留
  「运行 QuickFile」和「创建桌面快捷方式」两个选项并完成安装，向导退出，QuickFile 窗口
  正常出现，开始菜单和桌面快捷方式都指向该安装目录。同包 `/S /R` 也启动了安装版。
  窗口运行期间复测静默安装和登记的静默卸载，均返回 `1618`，应用进程和程序摘要一致。
- 应用有编辑草稿时，两次退出分支各启动两个常规发送进程，每批两个文件，并在等待期间重复
  发出两次原生关闭请求。选择取消后，原进程保留草稿，按序号 `2, 3, 4, 5` 持久化，两个
  发送进程均返回 `0`。选择保存并退出后，原进程正常退出，第一个等待进程接管，第二个
  发送进程转发并返回 `0`。新进程按序号 `6, 7, 8, 9` 持久化，草稿按字节保存。

## IPC 与实际预览

在中间候选 `41f93614a62d` 上中断首个内置脚本请求，WebView2 报告 Tauri 已切换到
`postMessage`。真实文档和授权资源的原生读取回执分别是 499 和 33 个字节的 JSON 数组，
两者的 SHA-256 都与各自的本地文件一致。最终包的两个客户端共用读取校验，核对预期长度、
既有 1 MiB 分段上限和数组字节值，正常的 `ArrayBuffer` 按原样使用。定向单测覆盖旧脚本
数组回执、合法二进制回退，以及长度不符、超限或非法字节等读取回执。

| 真实安装版的 IPC | PDF | 静态 HTML | 本地模块 HTML | Markdown 中的 Mermaid |
| --- | --- | --- | --- | --- |
| 默认传输，两个脚本均经默认 IPC 返回字符串 | 2/2 | 2/2 | 2/2 | 2/2 |
| 中断首个 IPC 请求，实测全局切换到 `postMessage` | 2/2 | 2/2 | 2/2 | 2/2 |

两组均加载本地文档；静态 HTML 使用授权 CSS 和图片，模块 HTML 的越界和远程测试图片
无法加载。两组内置脚本的 UTF-8 文本 SHA-256 与打包脚本及主窗口 CSP 一致。沙箱脚本
带 nonce，框架保持 opaque origin 并使用 `connect-src 'none'`。实测父窗口 DOM 访问
和探针额外插入的脚本都被拒绝。

## 本机检查与待验收

- `npm run check` 通过，Vitest 1,120 项，Node 143 项通过、7 项跳过。Windows
  `npm run test:rust -- --target x86_64-pc-windows-msvc` 通过 189 项。
  `scripts/windows-candidate.ps1` 运行锁定的生产构建并核对 344 个离线资产及摘要。
  体积检查通过，外壳 gzip 204,088 字节，图表资源 gzip 2,573,016 字节，安装器
  11,540,713 字节。相应上限为 204,800、8,388,608 和 26,214,400 字节。
- Explorer 打开方式的完整候选、系统转发、定位和外部浏览器的早期同包实测见
  [阶段 3 评审复验](stage-3-review-validation.md)。Windows 推荐菜单显示项由系统决定。
  历史本地模块 HTML 偶发在本轮定向测试中未复现，仍保留[前次实测记录](stage-3-preview-validation.md)。
- Windows 托管 CI、Explorer 跨窗口实体拖放、其他 DPI 与系统语言、缺少 Evergreen
  时的联网引导、Apple Silicon 实际 DMG、Finder 和 Quick Look 仍待对应环境验收。

本机证据目录为 `test-results/windows-stage3-final-review/`。构建与载荷为
`candidate-build.log`、`payload-hash.json`、`budget.json`，安装为
`shipping-{owned,portable}-upgrade/result.json`、`finish-interactive-*.json`、
`finish-auto-launch.json`、`install-shipping-uninstall.json`。退出证据为
`app-ordered-exit.json`，两种 IPC 为 `fixed-shipping-{normal,fallback}.json`，
中间候选的原始字节回执为 `fixed-binary-probe-fallback.json`。
