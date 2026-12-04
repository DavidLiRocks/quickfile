# Windows 阶段 2 验证记录

2026-12-05 在 Windows 11 Pro 25H2 x64（26200.9974）上执行。工作区、原生保存夹具、
生产程序和文档夹具位于 E 盘本地 NTFS 卷，隔离的应用数据位于 C 盘本地 NTFS 卷。
工具链为 Node.js 26.13.1、npm 11.20.0、Rust 1.100.1（`x86_64-pc-windows-msvc`）
和 WebView2 158.0.4370.45。

阶段起点为 `8e03f0311cff3da052a4e281c50713b67de34dbb`，独立评审针对
`022c2cd707dfa58bb2782b951dd5b4d5e1f2e5fb`。本轮生产构建对应源码
`5ac52da726c0fbf4c6584363e606cc7c931966f5`。构建时将应用标识符设为
`dev.quickfile.windowsstage2.atomic`，并在单独的 WebView2 用户目录中运行。
未打包的生产程序为 14,864,384 字节，SHA-256 为
`aea0491a2af870ea61cb13a0053cd6609072e1551fa0a9c72d56d23a2b4faabc`。

## 原子保存与原件保护

Broker 在经过身份校验的同一目录中创建事务内的 ASCII UUID 暂存文件，写入完整内容并
刷新，核对摘要后再发布。它以事务写句柄锁定当前目标，复核文档登记、父目录、目标身份和
磁盘基线，复制并核对该目标的安全描述符和支持保留的元数据。TxF 在事务结束前锁定目标
和目录路径。应用用 `SetFileInformationByHandle(FileRenameInfo)` 将已验证的暂存句柄
重命名到同一目录的授权路径，再通过一次 `CommitTransaction` 发布。兼容的普通读句柄在
提交前读到完整旧版本，提交后按原路径重新打开读到完整新版本。事务回滚通过原路径保留
旧内容和旧文件身份。未提交的事务由系统在最后一个事务句柄关闭时回滚。
[Windows 句柄重命名](https://learn.microsoft.com/en-us/windows/win32/api/winbase/ns-winbase-file_rename_info) ·
[TxF 目录和命名流规则](https://learn.microsoft.com/en-us/windows/win32/fileio/programming-considerations-for-transacted-fileio-) ·
[事务句柄关闭语义](https://learn.microsoft.com/en-us/windows/win32/api/ktmw32/nf-ktmw32-createtransaction)

提交回执异常时先查询事务结果，必要时尝试回滚。若仍无法确定，Broker 保留事务句柄、
发布前磁盘版本和候选文件身份。后续查询、重试和结束操作可以继续核对。没有事务结论时，
只有在授权路径同时核实候选文件身份和 SHA-256 才确认保存。提交后出现的外部改写仍可
由监视管线读取。事务结论缺失时，同字节、异身份的外部替换会进入冲突流程。
[事务结果查询](https://learn.microsoft.com/en-us/windows/win32/api/ktmw32/nf-ktmw32-gettransactioninformation)

在同一 NTFS 夹具中实测了普通替换候选。独占暂存句柄使 `ReplaceFileW` 返回共享冲突。
允许按名重开时，`ReplaceFileW` 沿被替换的暂存符号链接操作。带 POSIX 语义的普通句柄
替换在目标禁止删除共享时也返回共享冲突。开放删除共享后，外部写入者可以先换入不同的
目标身份，后续无条件替换会覆盖该外部版本。事务内的 Win32 句柄替换通过了相同的读、
写、替换和 ACL 竞争验证，因此本轮将它用于本地 NTFS 保存。
[ReplaceFileW](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-replacefilew) ·
[Windows 句柄替换和 POSIX 共享语义](https://learn.microsoft.com/en-us/windows-hardware/drivers/ddi/ntifs/ns-ntifs-_file_rename_information)

微软建议优先考虑 TxF 的替代方案，并提示未来系统可能移除相关 API。应用在保存时动态
检查事务 API 和卷能力，并使用原生错误回执处理事务提供程序不可用。`SAVE_ATOMIC_UNAVAILABLE`
说明当前系统或磁盘无法安全替换该文件。此路径保留原件及编辑器里的草稿，可继续读文件。
本轮用 `ERROR_RM_NOT_ACTIVE` 受控回执验证了这个拒绝路径。EFS 文件以只读方式打开，
额外数据流及扩展属性合计上限为 5 MiB。无法安全复制的流会在发布前返回错误。
[微软关于 TxF 的建议](https://learn.microsoft.com/en-us/windows/win32/fileio/deprecation-of-txf) ·
[卷事务能力](https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-getvolumeinformationbyhandlew)

## 编辑和监视

| 用例 | 实测结果 |
| --- | --- |
| ACWIN-08、12 | Windows NTFS 原生用例通过。外部句柄无法打开、改名或抢占事务内的暂存名。父目录移动和目标处插入目录联接均无法将保存转向未授权目录，原件及目录联接指向的文件均可核对。 |
| ACWIN-10 | 原生用例和生产 WebView2 保存通过。另一个进程逐字节读回 Markdown 的 UTF-8 BOM 和混合 CRLF、CR、LF，TypeScript 也完成了保存。原生用例核对受保护的 DACL、保存前更新的 DACL 和 `Zone.Identifier`。事务拒绝持有 `WRITE_DAC` 的旧句柄并阻止发布前取得新的权限写句柄。 |
| ACWIN-11 | 生产 WebView2 中一次 Ctrl+S 只提交当时的缓冲区版本，后续输入继续标记为未保存。真实共享和字节区间锁均显示占用诊断，保存失败后保留草稿及撤销。释放句柄后，从关闭及退出确认均可保存。 |
| ACWIN-12、13 | 原生用例覆盖只读、文件及目录 ACL、共享冲突、真实 `LockFileEx`、元数据与刷新失败、替换失败、事务不可用、回执丢失及结果不明。提交前失败后按原路径核对旧字节及身份。含 emoji、阿拉伯文和中文、绝对路径超过 260 个 UTF-16 码元的文件完成回滚和保存。竞争用例覆盖恢复修改时间的原地写入、同字节异身份替换、事务中阻止的外部替换、提交后外部抢先写入，及用新令牌确认覆盖。 |
| ACWIN-14、15 | 生产 WebView2 处理活动文件改写、替换、移走和重建，并从冲突提示手动加载磁盘版本。快速切换隔离了非活动文档。保存后紧随的外部改写可见，恢复焦点后在没有磁盘写入时也会复查。同文档交错的 Vitest 用例确认，保存前发出的 `unchanged` 回执在保存确认后到达时，重新按新版本探测，丢弃旧盘版本和可写状态。 |

## 会话、设置和窗口

| 用例 | 实测结果 |
| --- | --- |
| ACWIN-16 | 生产 WebView2 重启后恢复固定顺序、活动文档、双栏、阅读位置、深色主题和显式英文。损坏设置保留原字节并恢复可用字段。未来版本设置原样保留，可继续打开会话并用本次设置退出。原生用例另外覆盖设置文件共享冲突、写入失败和重试。 |
| ACWIN-17 | 在 96 DPI（100%）下，DWM 可见初始窗口边界等于含任务栏的工作区。自动语言根据 `zh-CN, en-US` 采用简体中文。验证了 Ctrl+O、Ctrl+S、Ctrl+F、Ctrl+Q 及阅读全屏进入和退出回执。编辑器聚焦且存在草稿时，Ctrl+Q 显示一次保存确认。干净会话下通过 Windows 键盘加速键单次退出。 |

## 检查结果与验证边界

- `npm run check` 通过。Vitest 1,092 项通过，Node 140 项通过，7 项按平台条件跳过。
- `npm run test:rust -- --target x86_64-pc-windows-msvc` 通过 174 项，其中 Windows 保存用例 15 项。
- `npm run test:preview-regressions` 的 Chromium 和 WebKit 共 8 项通过，回执所列 253 个源文件的 SHA-256 均与当时的验证代码一致。
- `npm run assets:verify` 核对 343 个离线文件及其 SHA-256。隔离应用标识的 Windows x64 生产构建通过，并用同一产物进行 WebView2 保存与重启验证。
- 实际保存环境为上述 Windows x64 和本地 NTFS。事务不可用通过原生故障回执验证。进程强制中断、物理断电、其他文件系统与 Windows 版本、系统语言偏好切换、多 DPI 和 Apple Silicon 原生回归本轮未实测。
- 阶段首轮的附加 `product-editing` 浏览器套件因英文界面与硬编码的中文选择器不匹配而超时，阶段起点的独立源码副本也复现了该问题。本轮界面证据来自生产 WebView2。

本轮运行证据和生产程序保存在工作区的 `test-results/windows-stage2-fix/`。
主要文件为 `supported-replace.log`、`txf-probe.log`、`txf-win32-rename.log`、
`txf-streams.log`、`rust-atomic-final.log`、`rust-final.log`、`npm-final.log`、
`preview-regressions.json`、`production-build.log`、`assets-verify.log`、`quit-shortcut-final.log` 和
`webview2-receipt.json`。阶段首轮的证据仍位于 `test-results/windows-stage2/`。

## 保存回执复审

复审起点为 `cec5fd6a13da779bb9a7710b89e0a3d864b52792`，本轮验证源码为
`7a0bb8feb7a4330ca845046ef3c4ea3cdb91ac30`。仍使用上述 Windows x64、E 盘本地 NTFS
和锁定的工具链。本轮产物使用单独的应用标识 `dev.quickfile.windowsstage2.receipts`。

- 事务管理器确认已回滚后，Broker 返回失败回执并释放保存预约，编辑器保留原草稿和基线，可直接保存重试。已确认的提交按同一操作重放，只确认原缓冲区版本。对应基线仍保留时，普通回执缓存到期后仍可查询。
- 用户结束待核实的操作时，Broker 先尝试确认事务结论。如果仍无法确认，就释放事务句柄和预约，返回 `unconfirmed`，前端保留草稿。带草稿重载、关闭或退出仍需明确放弃。等待回执期间出现的新编辑需要重新确认。
- 「核对磁盘」调用原生回执流程。同字节、异身份的外部文件会进入已存在的冲突和重新加载流程。重新登记后才查明旧提交时，新登记、文件身份和读租约照常有效，旧缓冲区可按原基线转移协议继续保存。
- 应用提交、复读和事务句柄关闭均移出 Broker 全局锁。提交和授权变更使用同一文档门锁，登记与基线在短临界区中更新。原生并发用例暂停提交，同时成功读取其他文本和 PDF。

Windows Rust 全量 180 项通过，其中 21 项是 NTFS 原生保存测试。首次核对失败用真实字节
区间锁和受控事务回执触发，分别核对实际回滚、实际提交、仍待核实和同字节外部替换。
原生测试还核对重新登记期间的租约、跨文档读取，以及提交回执重放后的新版本保存。
`npm run check` 通过，Vitest 1,095 项通过，Node 140 项通过、7 项按平台条件跳过。
Chromium 与 WebKit 各通过 6 项应用测试，使用真实应用界面和受控 IPC 回执验证关闭、
退出、重新加载、冲突和保存后继续编辑。测试夹具显式启用简体中文并使用当前按钮名称。

未打包的生产程序为 14,896,640 字节，SHA-256 为
`f454061fe76403b81bacb5b32389915c6867d053e46be7f6ab1b73d215681ea1`。
生产 WebView2 158.0.4370.45 通过专项冒烟，验证了初次保存、真实字节锁下失败以及释放后
重试保存、原生查询与结束回执的重放、取消关闭和显式放弃后关闭。关闭后从另一个进程
读回最后一次保存的完整内容。离线资源校验通过，共 343 项。
本轮复用上一轮的实机预览、会话和设置恢复证据，未重新执行整套预览或强制中断实验。

运行记录位于 `test-results/windows-stage2-receipts/`，原生、前端与浏览器证据分别是
`native-final.log`、`check.log`、`browser-final.log` 和 `browser-webkit.log`。生产构建
与运行回执为 `production-final.log`、`webview2-receipt.json` 和 `assets-verify.log`。

## 保存回执边界复核

从 `8f048ddfd3b120c30dafe6f2cae79cb8bdac01c2` 起修正以下边界。定向验证的源码为
`731043822af624dda452c296f47c2c9149083a1e`，环境仍为 Windows 11 Pro 25H2 x64
（26200.9974）及 E 盘本地 NTFS。

- 等待保存时撤销到干净状态，随后返回 `failed` 或 `aborted`，关闭和活动文档重载均停止。缓冲区保留原撤销历史，可重做刚才撤销的草稿。仍待核实的保存可沿用显式结束和放弃流程。
- 重登记指向已保存的同一文件身份和 SHA-256 时，核实旧提交会返回当前 `diskRevision`，并保留新登记和读租约。再次探测返回 `unchanged`。前端测试覆盖干净缓冲区和后续草稿。异身份的同字节替换及同身份的外部改写仍返回候选，后续保存进入冲突。
- 128 个受保留基线保护的提交回执和 64 个普通终态占满 192 个槽时，新操作优先清理最旧的普通终态。定向测试核对了保留回执、正在进行的操作及被回收回执的索引。

Windows NTFS 保存测试 23 项通过。Vitest 的关闭协调、文本会话和活动文档会话共
66 项通过，TypeScript 类型检查通过。日志为
`test-results/windows-stage2-receipt-boundaries/` 下的 `native.log`、`vitest.log`
和 `typecheck.log`。生产构建、实机冒烟及浏览器矩阵沿用上轮验证记录。
