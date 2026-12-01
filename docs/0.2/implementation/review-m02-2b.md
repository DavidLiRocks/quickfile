# M02-2B 正式原生接入独立审查

日期：2026-12-01（Asia/Shanghai）。依据 [正式契约](./m02-2b-contracts.md)、当前原生代码和后落盘的 [实施报告](./m02-2b-implementation.md)。仅写本报告及 [专属附件](./review-m02-2b-attachments/)，未修改生产代码、锁文件或已有证据；未占用实施方 target、运行实例、WebDriver/Vite 端口。

**结论：本轮实际覆盖范围内未确认新的可行动代码缺陷，未新增 RV02-NATIVE 问题。** 冻结副本中的 **48/48 原生服务测试独立通过**，包含本 chat 新增的 6 个实际文件/所有权交错测试。默认产品命令与权限、native-test 门控、菜单及关闭门控完成静态核对；真实 Cocoa/全屏/安装 IPC 没有在本 chat 重跑，证据层级如下分别记录。

## 1. 源码基线与复现方式

基线 HEAD 为 `b93ba01`，M2B 原生改动尚未提交，故结论绑定实际文件哈希而非 HEAD。完整 [指纹表](./review-m02-2b-attachments/native-fingerprints.json) 与 [冻结源码附件](./review-m02-2b-attachments/frozen-native-sources.tar.gz) 保留。

| 对象 | 本轮审定 SHA-256 |
| --- | --- |
| `src-tauri/src/main.rs` | `7a6d25c10a69ba455385aba04da2552c2c85191ba376373f5a60d9bbb8e23189` |
| `src-tauri/src/native02.rs` | `c5cf93315a13835d7981921cf17e8513c518b5907e43deeaa008034e3c240a56` |
| `src-tauri/src/broker.rs` | `40102c62d617cfa568a0d12b3b6937f675fce887674171d40e7ba8f3a64e6f24` |
| `src-tauri/src/save.rs` | `2f8e4a5d968f4d0fb977127e80d75a91de6d0c585aaf71285f917ec526d54395` |
| `src-tauri/src/text_read.rs` | `efb80b6ba5422d68f0d56033a27d9d71b44d664f12f71c8f99c92655f7e28961` |
| `src-tauri/src/registry.rs` | `a81bb4478344a76eea3edd81f665245c1ed4cd3da2efdb762739814cb1442dec` |
| `src-tauri/src/open_events.rs` | `3af7ad041e2d0a489e27edbec0b9804e0ac8d94527be3c2f77533563477a2912` |
| `src-tauri/src/fullscreen.rs` | `0dd95128658344004b5045162c816deb85299e9c16cbafaa7802456fd382301c` |
| `src-tauri/build.rs` | `9c16e761d791aee6533cfd6aab9083105030a653c28d0dfbfdcaffcc59e6fce6` |
| `src-tauri/capabilities/main.json` | `1a27375af8515599c0a25f34621b34777dfee80d0c7abd80e84563156834d81d` |
| `src-tauri/tauri.conf.json` | `4e6f89165a420d340c1e5850463e5fc43906db7bb17a5ee7b767b475a2f837af` |

[执行脚本](./review-m02-2b-attachments/run_native_review.py) 将上述源文件、实际 manifest 与相关 Rust 测试冻结复制到独立临时 Cargo 工程，使用自己的临时 target，直接编译未改写逻辑的 broker/save/text_read/registry/resources/links/open_events；只添加独立测试模块。没有执行原项目 build.rs 或启动 Tauri。

```sh
/usr/bin/python3 docs/0.2/implementation/review-m02-2b-attachments/run_native_review.py
/usr/bin/python3 docs/0.2/implementation/review-m02-2b-attachments/static_gate_review.py
```

运行结束与证据核对时，所有参与源码/契约/锁文件均与冻结哈希相同。编译和测试 [原始输出](./review-m02-2b-attachments/native-tests.txt) 包含完整测试名、实际编译过程、48 passed 与 `sourceChangesAfterFreeze: []`。

## 2. 独立实际文件/并发验证

本轮 48 项为冻结模块自带 42 项 + [独立所有权样本](./review-m02-2b-attachments/ownership_review.rs) 6 项，均由本 chat 执行；不是复述作者 64 项或桌面测试通过数。

| 验证主题 | 独立结果与实际断言 |
| --- | --- |
| 旧 owner 未提交事务 | 分别在重登记或 release 后，对 chunk/commit/query/原请求 retry/abort 执行 10 个组合。前四者收敛为确定 failed，abort 为 aborted；后续 query/commit/abort/retry 返回同一终态，源文件保持原字节，staging 清理 |
| 已提交旧 attempt 三元组 | rename 成功后重登记、以及 release 后再登记；旧三元组 query、commit、abort、完全相同 begin retry 均返回同一 committed，源文件 inode 不再变化。伪 owner 和旧 owner 的新 operation 无法授权新写入 |
| 基线精确 owner 清理 | transfer 后旧 release 不移除新 owner 基线；错误 document release no-op；正确 owner release 幂等；带活动 read lease 的旧 owner release 再 end 可回收。retain/transfer 不能通过伪 owner 修改授权 |
| 保存成功后新基线 | 返回基线属于保存 attempt 的原 owner；用错误 previous owner transfer 拒绝，用真实原 owner 转给当前 registration 后可开始新保存。旧 cleanup 不回收已转移基线 |
| TOCTOU/锁 | 独立 30 轮实际 register-vs-commit：只出现原文+failed 或新文+committed，query 与磁盘结果一致；另 30 轮 transfer-vs-release：结果与可 retain 状态一致，无被旧 cleanup 误删的成功转移 |
| 资源/登记/队列所有权 | 原子保存后独立资源 scope 仍可读；队列 accepted:false 和旧 owner release 不误删后来的 registration，ownerless release 不删 live 文档；精确当前 owner 释放后相关资源授权失效 |
| 既有保存负向回归 | 实际重跑现有同大小/mtime 冲突、权限/ACL/xattr、UTF-8/容量、分块/摘要、暂存替换/FIFO、取消提交交错、丢失 ACK、基线回收、资源根和链接测试 |
| Open queue | 实际重跑顺序 reserve/乱序 complete、按首项 ACK、重复 ACK、上限、特殊 URL/一次解码、早期 ready 与旧 owner 释放回归 |

静态调用链也核对：begin 的已记录三元组查询在重新 authorize 之前；未终态事务通过 reconcile_save_owner 撤销写资格，终态不被新登记撤销。commit 最后的 owner 判断、rename、新基线登记共用 registry mutex；retain/transfer 的检查与变更也在同一临界区。release 仅减权，不需旧 owner 仍为当前 registration，但精确基线 owner 必须一致。未发现这次正式去门控放松文件/资源范围。

仍明确保留外部文件系统边界：应用内锁只串行本应用登记/提交；暂存/目标最后检查与 rename、清理检查与 unlink 并不是跨应用 compare-and-replace。本报告不声称消除任意外部进程在最终检查后的竞争修改。

## 3. 正式 handler / build / 权限 / 菜单 / CloseGate

[静态检查脚本](./review-m02-2b-attachments/static_gate_review.py) 使用同一冻结附件，结果见 [static-gates.json](./review-m02-2b-attachments/static-gates.json) 与 [完整输出](./review-m02-2b-attachments/static-gates.txt)。

- **正式新 API 默认存在是正确行为**：product_handler 列出的 32 个命令与 build.rs 生成清单逐一一致；main capability 恰为 32 个显式命令 + event listen/unlisten，共 34 项，没有 event emit/通用路径/任意窗口权限。仅 `webviews:["main"]`，无 remote，正式配置只选 main，前端仍为 dist。
- native-test 的注册/请求关闭/聚焦/样本/键盘注入仍受 feature 控制，macOS 注入还要求 target_os；默认 handler 使用 `product_handler![]`，测试驱动插件仅在 native-test 加载。该静态检查没有重构源码，也没有把命令字符串当作运行权限。M0 的“20 个命令都不存在”结论不再适用于正式接入，更不会因正式 API 出现而开缺陷。
- Save/Undo/Redo/Quit 使用自定义菜单意图；没有同时保留 AppKit 预定义 undo/redo/quit selector。cut/copy/paste/select-all 仍为原生项。静态路由指向单一 command 事件，operationId 为每次意图独立 UUID；实际物理快捷键执行次数本 chat 未测。
- CloseRequested、ExitRequested、自定义 Quit 共用 CloseGate；macOS 新增 applicationShouldTerminate:，allowed=false 时 veto 并请求同一流程；安装时不覆盖既有 selector。finish_close 检查 pending ID，取消只清 pending，确认后才 allowed+exit。非 native-test 下 is_preflight 固定 false，兼容 native-02 标记不会关掉产品保护。
- 为避免把阅读代码当测试，本 chat 抽取原始 `request_close/finish_close` 函数体，仅替换 AppHandle 传输接口，在独立 rustc 小程序实际验证重复请求 ID、伪 ID、取消、取消后新 ID、确认退出和重复 finish。所有断言通过；这是门控记账逻辑测试，**不模拟实际 Cocoa delegate、AppleEvent 或 Tauri 退出事件**。
- 关联配置的 31 个 manifest 扩展 + env/gitignore 两个 tag 无重复、无 `*`/public.data，PDF Viewer、其他 Editor、均 Alternate。README/LICENSE 的准确 basename 关联不由这些扩展 tag 提供；正式 registry 的准确名称支持与 Finder 默认关联分别验证，未把配置存在当作系统关联通过。

## 4. 作者证据核对与本轮未验项

已只读审阅实施报告及 product-evidence：作者报告 default/native-test 各 64 项、桌面默认 21 项断言、native-test 9 项、AppleEvent Quit 与全屏等实测。本 chat **没有重跑这些 Tauri 构建、应用实例、系统事件或端口观测**，不把作者通过数计入本轮 48 项。

[证据比较](./review-m02-2b-attachments/evidence-comparison.json) 显示 product-contracts.json 的全部交集源码哈希与本轮冻结值一致；default/native-test/runtime 证据文件哈希另行登记，标记 `independentlyExecuted:false`。作者默认运行证据本次已有真实“测试命令 Command not found/ACL 拒绝”的记录，与 M0 只有 cfg/字符串扫描的旧证据层级不同；本轮仍只作来源明确的证据核对。

本 chat 未独立验证：完整 Tauri default/native-test 编译与生成 ACL、真正安装产品 UI 的 invoke、macOS delegate veto/取消后继续编辑、物理键盘/菜单/IME、Finder 手选/默认双击/物理 Dock、实际全屏动画/iframe Escape、发布资源包体/性能/RSS。非 macOS 的元数据保存保持安全失败策略，不据本机测试声称跨平台交付。

本轮没有确认需派修复的新问题，故不分配占位的 RV02-NATIVE 编号。结论是这些具体源码指纹下的代码与服务测试审查通过，不是完整 M2 或最终候选产品验收通过。

最终冻结交接后的再次核对：当前源码与本 chat 独立 48 项测试的全部参与指纹一致，作者最终 product-contracts 指纹的交集也全部一致，无需因冻结通知重复同一测试。[最终交接比较](./review-m02-2b-attachments/final-handoff-comparison.json) 已保留；作者 64/64、21 项与 9 项运行结果仍未计入本 chat 独立通过数。
