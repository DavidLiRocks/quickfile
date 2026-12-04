# Windows 阶段 2 验证记录

2026-12-05 在 Windows 11 Pro 25H2 x64（26200.9974）的本地 NTFS 卷上执行。
工作区和原生保存夹具位于 E 盘，隔离应用数据位于 C 盘。使用 Node.js 26.13.1、npm
11.20.0、Rust 1.100.1（`x86_64-pc-windows-msvc`）和 WebView2 158.0.4370.45。

起点为 `8e03f0311cff3da052a4e281c50713b67de34dbb`。
生产验证构建对应代码 `cbc122b39f4581115f53a740b751d26cfd85f78e`，只覆盖了应用标识符
`dev.quickfile.windowsstage2.verification`，以便隔离会话、设置和 WebView2 用户目录。
未打包的生产程序大小为 14,861,312 字节，SHA-256 为
`067e04776288328564e68a7df01fc30cb5445c9e3541f74db92fd06b8169bcc2`。

## 编辑和监视

| 用例 | 实测结果 |
| --- | --- |
| ACWIN-08、12 | 原生测试通过。只读、文件及目录 ACL 拒绝、共享冲突分别返回错误。暂存文件存续期间，其他句柄无法读取、重命名或替换它。在发布点插入目录联接时，外部目录原样保留，原件仍从恢复文件核对。 |
| ACWIN-10 | 原生测试与生产界面通过。Markdown 保留 UTF-8 BOM 及混合 CRLF、CR、LF，固定字节由另一个进程读取核对。TypeScript 也完成了保存。NTFS 原生测试核对了受保护 DACL 的访问项和保护状态，以及 `Zone.Identifier` 流。 |
| ACWIN-11 | 生产界面通过。按一次 Ctrl+S，只提交当时的缓冲区版本。随后输入继续标记未保存。另一进程持有共享受限句柄时，保存和关闭确认中的保存均失败，草稿仍可撤销。释放句柄后，经关闭文档及退出确认均可保存。 |
| ACWIN-12、13 | 原生测试与生产界面通过。真实的占用、同尺寸且恢复修改时间的外部写入、相同字节但文件身份不同的替换，以及发布时外部抢先创建均已验证。外部新版本需要新的覆盖确认。暂存刷新、发布失败与发布回执丢失使用故障注入。核对了失败后的原件或恢复副本及重复查询的回执。 |
| ACWIN-14、15 | 原生测试与生产界面通过。活动文件原地改写、替换、改名后缺失和重建均能复查。手工从冲突提示重新加载磁盘版本。快速切换及迟到回执用例通过。自身保存按版本合并，紧随其后的外部写入仍可见。无磁盘写入时恢复窗口焦点也触发了复查。 |

暂存与原件保全均使用已校验的同目录文件句柄。保存将原件暂移到同目录恢复文件，
再通过单次无覆盖重命名发布已刷新的完整版本。两次重命名之间，其他进程可能短暂查不到
目标名。外部进程抢先占用该名称时保留外部版本，并保留 `.quickfile-recovery-*.bak`。
发布异常时先核对已安装的文件身份，并仅在名称空闲时恢复原件。原生探针观察到
`ReplaceFileW` 会沿被调包的暂存符号链接操作，因此采用了句柄重命名。
[Windows 句柄重命名](https://learn.microsoft.com/en-us/windows-hardware/drivers/ddi/ntifs/ns-ntifs-_file_rename_information) · [ReplaceFileW](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-replacefilew)

EFS 文件以只读方式打开以避免将内容写入明文暂存。额外数据流和扩展属性合计超过 5 MiB
时，保存会在替换前报错并保留原件。

## 会话、设置和窗口

| 用例 | 实测结果 |
| --- | --- |
| ACWIN-16 | 生产 WebView2 重启后恢复固定顺序、活动文档、双栏、阅读位置、深色主题和显式英文。损坏设置保留原始字节并恢复可用字段。未来版本原样保留，可以继续打开会话或仅本次使用设置后退出。原生测试另外覆盖设置文件共享冲突、写入失败和重试。 |
| ACWIN-17 | 在 96 DPI（100%）下，DWM 可见初始窗口边界等于含任务栏的工作区。自动语言根据 `zh-CN, en-US` 采用简体中文。生产界面验证了 Ctrl+O、Ctrl+S、Ctrl+F、Ctrl+Q 及阅读全屏进入和退出回执。Ctrl+Q 在源文编辑器聚焦且存在草稿时显示一次保存确认，干净会话可直接退出。 |

## 全量检查和验证边界

- `npm run check` 通过。Vitest 1,091 项通过，Node 140 项通过，7 项按平台条件跳过。
- `npm run test:rust -- --target x86_64-pc-windows-msvc` 通过 170 项，其中 Windows 保存用例 11 项。
- `npm run test:preview-regressions` 的 Chromium 和 WebKit 共 8 项通过，回执所列 253 个源文件散列均与这次验证代码相符。
- `npm run assets:verify` 核对 343 个离线文件及其 SHA-256。
- 默认应用标识与隔离应用标识的 Windows x64 生产构建均通过。WebView2 验证使用上述隔离产物。
- 附加的旧 `product-editing` 浏览器套件在英文界面找不到写死为中文的双栏按钮，等待编辑器超时。相同首例在阶段起点的独立源码副本中复现。本阶段实际编辑和重启依据生产 WebView2 探针。
- 实际设备只覆盖 100% 缩放和一套系统语言偏好顺序。系统语言偏好切换、多 DPI、物理断电和 Apple Silicon 原生回归待验证。

运行日志、摘要及生产程序存于工作区的 `test-results/windows-stage2/`。主要回执为
`webview2-full-receipt.json`、`rust-final.log`、`npm-final.log`、`preview-regressions.json`、
`production-final-build.log`、`production-default-build.log`、`quit-shortcut-final.log`
和 `product-editing-baseline.log`。
