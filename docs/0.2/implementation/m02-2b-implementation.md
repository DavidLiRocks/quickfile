# M02-2B 正式原生接入与验证

日期：2026-12-01（Asia/Shanghai）；分支 `codex/0.2-experience`。范围为 T02-02/T02-04 原生服务、必要所有权修复、原生菜单/关闭门控，以及提前提升系统打开队列/全屏 API。没有 commit/push/rebase，没有改 Controller/UI/editor/native TS/package 或 session。registry 沿用 M1A 的 manifest/类型/身份实现，仅按补充授权移除三处服务 cfg 并把旧测试 drop 队列入口限定为 test/native-test。

## 交付

- 先落盘 [m02-2b-contracts.md](./m02-2b-contracts.md)，明确全部命令 DTO、事件、基线与关闭所有权、root 的保存结果/transfer 接法。
- main 默认注册 15 个文本/保存/队列/全屏命令；build.rs 默认生成描述符；main capability 精确增加对应授权。PDF 及兼容 API 保留。`native-02` 变成兼容标记，不再控制产品服务编译；default feature 仍仅 custom-protocol。
- broker/save/text_read 从 feature 原型转为正常产品模块；macOS objc2 / Foundation / block2 成为正常平台依赖，wdio 仍 optional/native-test。依赖版本没有升级，Cargo.lock 不需要改动。
- 系统 cold/hot `RunEvent::Opened` 和真实窗口 drop 都进入同一 FIFO；队列在 Builder 层存在，Broker setup 后 ready。list/ACK 为事实来源，唤醒不携权威文档数据。旧 `claim_drop_batch` 保留兼容，测试 register 仍可发旧 drop-batch。
- 系统全屏默认管理服务与 AppKit observer，API 以原生通知/实际 style 位确认。固定 Escape 注入仍只在 native-test；诊断打印也仅测试构建。
- 原生菜单增加 Save；Undo/Redo 改成自定义意图，去掉 WebView/AppKit 的第二份系统 undo selector。cut/copy/paste/select-all、窗口预定义项与前端现有 PDF 查找保持。正式 CodeMirror/焦点路由由 root 集成；未将人工键盘/菜单点击标为已验。
- 修复实测发现的 macOS Quit 绕过：muda 预定义 Quit 会直接执行 terminate:，Tao 0.35 只有 willTerminate，不发可 veto 的 ExitRequested。Quit 改用自定义菜单；向本进程现有应用 delegate 添加缺失的 applicationShouldTerminate:，先发 CloseGate 再返回 NSTerminateCancel。已有实现则安装失败，禁止静默覆盖；finish_close(true) 才允许退出。真实 AppleEvent Quit 的取消路径已实测。

## 所有权修复与 root 接入

原生 register 在异步 DTO 返回前已更换 owner。此前 chunk/commit/abort/query 一律先 authorize 旧 owner，导致已提交结果因重复打开无法读取。现在保存记录的原始 `(documentId, registrationId, saveOperationId)` 只授予结果观察权；token 可结束自己的 staging，不能开启新文件授权。

未提交事务发现 owner 已失效便结束并返回确定 failed；commit 的末次 owner 检查和 rename 同锁，确保重复登记先发生则 failed，rename 先发生则 committed。已记录终态不再被新的登记撤销；query、commit、abort 与原请求 begin retry 可返回同一个 committed。终态保留仍为 64 项/15 分钟；未知/被淘汰结果仍须前端按既有 unknown 恢复规则处理，不能自动重写。

root 必须使用 attempt 捕获的 registrationId 查旧操作；failed 后保留 dirty 并转移原基线再重试新 operation。committed 的新基线属于该保存请求的原 owner；确认保存快照后，再从该原 owner 转移返回的 baseVersion 给当前登记。重复登记不得用新 fingerprint 更新 dirty 基线。本线程未改 TS。

retain/transfer 在同一 registry 锁中检查 current owner 并操作基线，消除检查与转移之间的第二次登记竞态。release 改为 cleanup-only：匹配精确 baseline token/documentId/baseline.owner 就可释放，即使该 owner 已不是当前登记；基线转移后旧 release、错误 document、错误 owner 与重复释放均为幂等 no-op。尚有 read lease 时先清 retained，end 时回收。独立资源 scope 的 close 继续只凭 token。

`product_ownership.rs` 使用真实 Broker register 和真实磁盘，覆盖登记前后 chunk/commit/query、commit ACK 丢失再登记、旧 owner 不能开启新操作、基线摘要不刷新、迟到 release、活跃读租约取消回收、release/re-register 不复活事务，以及 20 次真实 register/commit 并发竞争。没有用纯 DTO mock 代替文件交错。

## 默认能力与测试隔离

`native_test_register/native_test_request_close/native_test_focus/preflight_samples/native_test_html_escape` 和 WebDriver 只在 native-test 编译。macOS 特有注入还要求目标为 macOS。默认 handler 和权限生成均不含测试命令；build.rs 继续清理跨 feature 构建留下的已知测试描述符。default main 仅 32 个显式产品命令与 event listen/unlisten，不开放 renderer emit、泛文件路径、通用窗口、WebDriver 权限。

`product-runtime.mjs` 构建并 ditto 安装真实 default-feature `.app`，用默认 main capability/handler，保持 withGlobalTauri=false。为能无 WebDriver 地观测 IPC，唯一的测试覆盖是独立 bundle id/name 与隔离探针前端；通过真实 LaunchServices 打开合成 source/report 文件，结果由正式原子保存 API 写回授权 report 文件。没有增加原生测试命令、IPC/eval 特权、测试 feature 或额外 CSP/capability。它是 default 原生运行验证，不是最终产品 Controller/UI 集成或最终候选验收。

运行证据包括：五个测试命令实际返回 Command not found；renderer 伪造原生命令事件被 ACL 拒绝；指定 WebDriver 端口没有监听；sandbox iframe 没有 Tauri internals；真实 raw 保存后字节精确一致，资源仍能读；系统全屏进出返回 confirmed 与绝对事件；真实重复系统打开在 rename 前得到 failed、rename 后旧操作 query 得到 committed；AppleEvent Quit 确实进入 CloseGate，取消后可继续保存 report，第二次 Quit 经 finish_close(true) 才真正退出。AppleScript 返回 -128 用户取消正是 NSTerminateCancel 的实际结果，不是自动化权限失败。

`product-native-test.mjs` 则正向构建 native-02,native-test 独立壳，实际注册/读取/raw 保存/5 MiB 分块/系统打开/注入 Escape，沿用已有桌面套件的九项断言。Swift 外部物理注入仍因 AXIsProcessTrusted=false 未验证；不能把自窗口 NSEvent 注入记成物理键盘通过。

## 关联配置

正式 tauri.conf.json 读取共享 manifest 后落地全部 31 个扩展名的对应配置；PDF Viewer，其余 Editor，全部 Alternate，不抢系统默认。另为 `.gitignore/.env` 提供 gitignore/env extension tags。LaunchServices 没有精确 basename 注册键，因此没有通过 `*`、空扩展或 public.data 冒充 README/LICENSE 精确关联；准确四个特殊名仍由原生 registry/picker 校验支持。`product-contracts.mjs` 检查 manifest 与配置无漂移，运行探针核对实际安装 Info.plist。

README/LICENSE、“打开方式”手选、用户设默认后的双击和物理 Dock 拖入均为 unverified。旧 native-02 baseline 配置现在同样获得正式服务，不能再拿它代表“无 0.2 服务”的性能基线；最终 release/RSS/P95/包体须由 M4 在当前正式候选重新测量。

## 实际检查与证据

测试/构建统一使用 `/tmp/fast-file-native02-target`，避免争用默认 target；探针前端位于独占临时目录，不修改主 dist，不启动 Vite。证据目录为 [product-evidence](../../../tests/native-02/product-evidence/)；最终源码 SHA-256 由 [product-contracts.json](../../../tests/native-02/product-evidence/product-contracts.json) 记录。实际最终检查全部通过：

| 检查 | 实际结果与证据 |
| --- | --- |
| `cargo test --manifest-path src-tauri/Cargo.toml --locked` | **64/64 passed**；default-test.txt |
| 同上加 `--features native-test` | **64/64 passed**；native-test-test.txt |
| `cargo fmt --manifest-path src-tauri/Cargo.toml -- --check` | passed；fmt.txt |
| `cargo clippy --manifest-path src-tauri/Cargo.toml --locked --all-targets -- -D warnings` | passed；default-clippy.txt |
| 同上加 `--features native-02,native-test`（放在 `--` 之前） | passed；native-test-clippy.txt |
| `node tests/native-02/product-native-test.mjs` | **9/9 桌面断言 passed**；native-test-runtime.json、native-test-runtime-build.json |
| 测试构建后 `node tests/native-02/product-runtime.mjs` | **21 项运行断言 + 无 WebDriver listener + 取消关闭/确认退出 passed**；product-runtime.json、product-runtime-build.json |
| `node tests/native-02/product-contracts.mjs` | **32 个正式 command / 34 个最小 permission / 33 个 extension tag / 默认生成 ACL 无测试残留 passed**；product-contracts.json |
| 独立产品探针 ESLint | passed；eslint.txt |

final-checks.json 记录最后一次按 test → default 的顺序执行、完整命令、退出码和耗时；default/native-test 两种测试及 clippy 均为实际运行，不是符号扫描结论。默认运行探针 `.app` 的真实 executable SHA-256 与临时安装路径在 product-runtime.json；native-test 安装路径与结果在 native-test-runtime.json。日志、生成 ACL 检查和源码指纹可供独立 review 复验。

独立 review 由 root 指派，本线程不自行宣布 review 闭环。未验项：物理 IME、真实物理键盘/菜单、Finder 手选/默认关联/Dock、最终产品 UI/Controller/离开保护整链、最终安装候选性能和离线完整预算。非 macOS 保存仍安全返回不支持元数据保留，不据本机结果宣称跨平台保存通过。

## PRODUCT-002 必要修复补充：取消关闭 ACK 丢失

独立 `review-m02-2d.md` 发现取消已生效、IPC 回包丢失后，旧实现因 pending 已清空而把同 requestId 的 false 重试拒绝为 TOKEN_EXPIRED，导致 Controller 无法确认取消并解冻。本次仅修改 main.rs 的 CloseGate/两个调用点、其直接逻辑测试与本报告/契约；未改 TS、DTO、handler 列表、权限或其他原生服务。PRODUCT-003 的 TS deadline/取消重试由 M2D 负责。

CloseGate 现在在同一 Mutex 内维护 pending 与最多 64 项已明确取消的 ID。首次匹配的 false 原子清 pending 并记录取消；缓存命中的 false 幂等成功，不清除任何新 pending、不设置 allowed。缓存命中的 true 永远 TOKEN_EXPIRED，不能偷渡退出。伪 ID、未记录和已淘汰 ID 的 false/true 仍拒绝；没有将任意 TOKEN_EXPIRED 当成取消。成功 true 仍只授权当前匹配 pending，设置 allowed 后由原命令调用 app.exit；所有外部 DTO 与事件 payload 不变。

`tests/native-02/close_gate.rs` 直接调用生产 handler/OS-close 使用的同一 CloseGate 方法，覆盖取消 ACK 丢失重试、取消后迟到 true、新 pending 与旧 false 重试隔离、伪 ID、有界淘汰及并发取消重试。它是实际门控逻辑测试，不把可控测试中的“丢弃返回值”写成真实 IPC 丢包实测，也不继承前一轮 `.app` 指纹为本修复的运行证据。

本补充已实际执行：定向 CloseGate **6/6 passed**；default 与 native-test 完整 Rust tests 均 **70/70 passed**；fmt passed；default 与 native-02,native-test 的 all-targets clippy（`-D warnings`）均 passed。命令、退出码、完整输出和新源码指纹在 [close-gate-fix/checks.json](../../../tests/native-02/product-evidence/close-gate-fix/checks.json)，纳入源码/配置在检查期间 changed=[]。本次未启动新测试 `.app`，未将此前 21 项运行结果写成本修复的 IPC 丢包实测。

PRODUCT-002 状态保持待 root/generalreview 独立复验，作者不自行标记 closed；PRODUCT-003 的 TS 有界等待/取消重试不在本次修改内，最终产品全屏与物理交互仍 unverified。未 commit/push/rebase。

## M2D 可见性环境只读诊断附件

本线程在 2026-12-01 **13:26:35 +08:00** 的实际只读系统观测显示：会话锁屏、前台为 loginwindow、活动显示器列表为空，且无 M2D 应用在运行。原始 JSON 转存与来源、关联失败回合和验证建议见 [visibility-diagnostic-20261201](../../../tests/native-02/product-evidence/visibility-diagnostic-20261201/README.md)。该快照只证明该时刻状态，不能倒推此前各轮失败时均已锁屏；关联回合最后记录为 13:22:45.853，二者不是同刻证据。按 root 指令停止重复 native 回合并保留未完成项 unverified；本次归档未重新观测、未启动应用、未改生产或权限。
