# M02-0B 原生预检：可运行服务与桌面原型

日期：2026-12-01。交付为 `native-02` feature 隔离原型，包含可复用真实磁盘服务和独立 WKWebView 桌面壳。调度已另行接入 typed text client（`d6c0039`）；产品 BufferStore/SaveCoordinator/Session v2/正式预览尚未集成。默认构建不注册新增 IPC，也不打包本测试壳；不能据原型通过宣称产品 AC 或完整 M02-0 通过。

## IPC 契约草案

全部名称采用 Tauri camelCase 参数，仅 `main` 本地 WebView 有能力；文档 iframe 不获 IPC 权限。PDF 保留原 `begin_document_read/read_document_bytes/end_document_read`。

- `begin_text_read({documentId, registrationId, generation})` → `{readToken, documentId, generation, sizeBytes, writable, baseVersion, disk:{size, modifiedNs, sha256}}`。原始 UTF-8/BOM 字节为不可变快照；摘要对应同一份字节，前后检查 dev/inode、size、mtime、ctime。5 MiB、50,000 行；NUL/二进制控制符、非法 UTF-8 拒绝。`read_document_bytes({readToken, offset, length})` 返回二进制，单段 ≤1 MiB；`end_document_read` 幂等释放快照及未持有的基线。BufferStore 在结束读取前必须调用 `retain_text_baseline({documentId, registrationId, baseVersion})`，在重载成功/丢弃/关闭时调用 `release_text_baseline(...)`。retain 幂等，最多 128 个缓冲区持有基线；读租约结束不能回收该 dirty 基线。保存成功主动回收旧版本的所有基线与内容租约，返回的新基线已持有。重复登记只转移授权，不改变摘要。
- `open_document_resources({documentId, registrationId, generation})` → `{resourceScopeToken, documentId, generation}`；`close_document_resources({resourceScopeToken})`。资源/链接命令保留现有 `readToken` 参数名，传入独立 scope token（只作为能力句柄，不冒充内容租约）；统一 ResourceScope 包装在 TS 层完成。既有 PDF readToken 继续兼容。关闭内容快照或保存不会关闭此 scope；显式关闭 scope/释放所属文档才释放资源、链接、gesture。
- `transfer_text_baseline({documentId, previousRegistrationId, registrationId, baseVersion})`：重复登记仍产生新 owner；保存旧 dirty 缓冲区前显式将该基线授权转给当前 owner，保留原摘要，不从新登记 fingerprint 刷新 dirty 基线。旧 owner 保存请求拒绝，迟到 release 不删除新 owner。
- `begin_document_save({request:{documentId, registrationId, saveOperationId, bufferRevision, baseVersion, byteLength, sha256, overwriteConflictToken:null|string}})` → SaveResult。`baseVersion` 是进程内不透明 UUID，必须来自读取/保存。不得传路径。
- `write_document_save_chunk`：raw `Uint8Array/ArrayBuffer` invoke body；headers 为 `x-save-token` 和十进制 `x-save-offset`，顺序、非空、≤1 MiB，累计不超过声明长度。返回 SaveResult。禁止 JSON 数组/base64 上传正文。
- `commit_document_save({saveToken})` / `abort_document_save({saveToken})` → SaveResult；取消与提交共用事务互斥，rename 为提交点。
- `get_document_save_result({documentId, registrationId, saveOperationId})` → SaveResult。超时先查；unknown 不自动重写或清 dirty。

SaveResult discriminant 为 `status`：

```ts
type SaveResult =
 | {status:'pending'; documentId:string; saveOperationId:string; saveToken:string; receivedBytes:number}
 | {status:'committed'; documentId:string; saveOperationId:string; bufferRevision:number; baseVersion:string; sha256:string; durabilityWarning:string|null}
 | {status:'conflict'; documentId:string; saveOperationId:string; conflictToken:string; disk:{size:number; modifiedNs:string; sha256:string}}
 | {status:'failed'; documentId:string; saveOperationId:string; error:ReaderError}
 | {status:'aborted'|'unknown'; documentId:string; saveOperationId:string};
```

同一 operationId 的完全相同请求返回同一 token/结果；不同内容/版本拒绝。pending 不淘汰；空闲 60 秒后在下次 API 调用清理；终态最多 64 项/15 分钟。冲突 token 单次、60 秒，绑定文档、owner、旧基线与本次磁盘版本；覆盖再次遇变更仍冲突。不同 inode 拒绝 `FILE_REPLACED`，不借覆盖授权改写新目标。

## 可复用实现与可冻结部分

- `src-tauri/src/text_read.rs`：受限 UTF-8 不可变快照、SHA-256、registrationId 授权、显式 retain/release/transfer 基线、目录独立作用域。`broker.rs/resources.rs/links.rs` 保留 PDF 原范围读取，同时统一检查独立资源 scope；内容 token、资源 scope、保存 token 分开解析，不能互换授权。
- `src-tauri/src/save.rs`：begin/raw chunk/commit/abort/query；每文件互斥、顺序及摘要检查、60 秒空闲回收、64 项/15 分钟终态结果、一次覆盖授权。同目录 `create_new`、0600 暂存、完整写入、元数据复制、`sync_all`、再次摘要/身份核对、原子 rename、目录同步。大文本 I/O 不持全局 Broker mutex，仅最后小范围检查/rename/内存更新持该锁。
- `src-tauri/src/open_events.rs`、`native02.rs`、`main.rs`：128 事件/256 输入的有界 FIFO、可重投 list、按序 ACK/NACK、登记所有权释放、仅本地 URL 一次解码。macOS `RunEvent::Opened` 可早于 setup，先保留事件，工作线程等待 Broker ready，再按接收顺序登记。前端 ready/migration 仍须在产品侧门控 list；唤醒不是事实来源。
- `src-tauri/src/fullscreen.rs`：调用系统窗口全屏，等待 `NSWindowDidEnterFullScreenNotification` / `NSWindowDidExitFullScreenNotification`，并从 NSWindow `styleMask` 验证实际 FullScreen 位。临时 observer 随请求释放，应用级两个 observer 同步系统窗口动作。`set_reader_fullscreen({operationId, fullscreen})` / `get_reader_fullscreen_state()` 返回 `{operationId, requested, actual, confirmed}`；事件 `fast-file:reader-fullscreen-state` 携同型绝对状态，系统动作的 operationId 为空，不应据事件再次 toggle。进入中冲突请求返回 `WINDOW_BUSY`，后续协调器须保留并串行处理退出意图。
- `src-tauri/tauri.native-02*.conf.json`：独立 bundle id、前端目录及精确 capability；类型关联仅在原型配置，PDF Viewer，文本 Editor，`LSHandlerRank=Alternate`。不设置任何系统默认关联。全部 31 扩展名与四个准确特殊文件名在 native-02 注册器支持；正式 manifest/前端选择器生成仍属于 T01-01。
- `tests/native-02/` 和 `scripts/preflight-native-02.mjs`：真实文件故障/元数据/竞态测试、独立 HTML/CSS/受限桥接 fixture、LaunchServices 冷/热打开、安装副本、实际 WKWebView、raw IPC、系统全屏与原生 Escape 注入。仅 `native-test` 构建提供固定 Escape 测试 IPC，无任意键码、路径或文档代码执行。

文本读取/基线/保存 DTO、raw body + 两个固定 header、typed SaveResult、资源 token 参数兼容方式可以冻结；与 `d6c0039` facade 一致。原生 OpenEvent/全屏 DTO 可复用，正式 session 优先级、dirty 去重所有权转移、布局/预览/离开保护协调尚未冻结为已集成行为。

## 元数据与提交语义

macOS 使用 `fcopyfile(sourceFD, stagingFD, null, COPYFILE_ACL|COPYFILE_STAT|COPYFILE_XATTR)`，不复制 DATA。验证 uid/gid/mode 未扩大；真实测试比较 0640 权限、所有者/组、自定义 xattr 与 ACL 行。原样 UTF-8 BOM、混合 CRLF/CR/LF、tab、无末尾换行、空内容与源文摘要由真实字节核对。inode/ctime 随原子替换变化；mtime 等 stat 信息沿用 copyfile 的平台策略。其他用户所有权、Finder tags/resource fork/特殊 BSD flags、网络卷/外接卷及 macOS 13 仍未逐项验证；元数据 API 失败即停止提交，不回退直接覆盖。非 macOS 当前安全返回 `SAVE_METADATA_UNSUPPORTED`，不宣称支持保存。

rename 成功是提交点；后续目录同步/回传故障返回 committed + durabilityWarning，并能按 operationId 查询。提交前失败不截断源文件；已提交后 abort 不能撤销。通用本地文件系统不提供跨进程 compare-and-rename，不能声称消除恶意同用户在最后身份检查与 rename 之间更换目录项的所有竞态。`sync_all`/目录同步已执行；未验证突然断电，不声称等价 `F_FULLFSYNC` 的电源故障保障。崩溃遗留暂存不扫描删除，进程内只清理仍指向本应用持有句柄的暂存名。

## 独立 review 修复与负向边界

`RV02-M0-004` 修复：暂存名每次用 no-follow、`O_NONBLOCK|O_NOCTTY` 打开，对实际句柄 fstat 检查普通文件及 dev/inode；提交前重验暂存字节摘要。普通替换、symlink、删除、原地改写均失败，源字节保持 old，结果确认一致；清理不误删替代文件。FIFO 的 commit/abort/Drop 均不等写端，限时测试返回，替代 FIFO 保留。额外修复文档/PDF 及资源打开的同类阻塞；资源/链接路径归一化采用 capability 内 metadata/readlink 遍历，再以 nonblocking/no-follow 内容打开及 fstat 授权，避免 macOS cap-std canonicalize 最终组件的阻塞 read-open。原有 root、CSS 相对路径、symlink、MIME、预算、链接 gesture 与 PDF 范围测试仍通过。

读取基线生命周期测试包含 600 次无持有读取 + 600 次 retain/end/release 重载，保留 dirty 基线仅一份；保存回收所有旧内容版本基线和内容租约，资源 scope 仍可读。空文件保存、70 个终态的淘汰、pending 不淘汰、相同大小/mtime 外改、覆盖授权后再变更、目标/父目录替换、权限改变、chunk/metadata/flush/rename 故障、取消与提交竞态、提交后 ACK 丢失均有真实文件测试。

## 测试命令与环境

环境：2026-12-01（Asia/Shanghai）；macOS 27.2.1 / Darwin 27.2.0 arm64，Mac18,1，24 GiB；rustc/cargo 1.100.1，Node 26.13.1，Tauri 2.11.6 / tauri-utils 2.9.3 / wdio-webdriver 1.5.1。新增直接引用 libc 0.2.191、objc2 0.6.5、objc2-foundation 0.3.2、block2 0.6.2，均原依赖图已有包，Cargo.lock 仅增加根依赖边，ObjC 依赖为 native-02 可选；MIT（libc MIT/Apache-2.0）。无新增 formatter sidecar，Python/Go 候选由 M0A 负责。

```sh
/Users/newmac/.cargo/bin/cargo test --manifest-path src-tauri/Cargo.toml --locked
/Users/newmac/.cargo/bin/cargo test --manifest-path src-tauri/Cargo.toml --locked --features native-02
/Users/newmac/.cargo/bin/cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
/Users/newmac/.cargo/bin/cargo clippy --manifest-path src-tauri/Cargo.toml --locked --all-targets -- -D warnings
/Users/newmac/.cargo/bin/cargo clippy --manifest-path src-tauri/Cargo.toml --locked --all-targets --features native-02,native-test -- -D warnings
node_modules/.bin/eslint tests/native-02 scripts/preflight-native-02.mjs
node scripts/preflight-native-02.mjs
# 仅供后续复现；本轮未执行 release 对照构建：
node tests/native-02/measure-release.mjs
```

实际运行使用独占 target（headless checks `/tmp/fast-file-native02-target`，桌面/发布测量 `$TMPDIR/fast-file-native02-target`），不启动 Vite、不修改主 dist、不争用原端口或他人 Cargo 产物。桌面驱动端口 4487。测试与测量原始记录在 `test-results/native-02/`，最终摘要与源码指纹归档到 `tests/native-02/evidence/`。`window_geometry.rs` 和 `execution.md` 未由本 chat 修改。

本轮最终结果：default Rust **51/51 passed**；native-02 Rust **51/51 passed**；fmt passed；default 与 native-02,native-test 的 all-targets clippy 均以 `-D warnings` passed；专用 JS ESLint passed；normal/default Cargo build passed；独立 `.app` 的九项原型断言 passed。命令、退出码、日志和源码/产物 SHA-256 见 `tests/native-02/evidence/`。不以原型断言替代物理键盘或产品 AC。

默认产物隔离复核发现 Tauri 会保留上一 feature 构建的 ACL 描述符；它们没有 default grant/handler，但会留下测试命令字符串。`build.rs` 现仅清理本项目已知、当前 feature 禁用的自动描述符，不删用户 capability。最终 default 可执行文件无所列 native-02/test 命令字符串及原型服务/handler 符号，正式 capability 无新增授权、`withGlobalTauri=false`、仍使用 `../dist`；默认安装产品 IPC 没有另开窗口人工调用。原型壳、驱动和固定 NSEvent helper 不属于 default 入口。

## 安装、WKWebView 与产品边界

通过的是独立 `.app` 经 ditto 安装至合成样本临时目录后，由 `/usr/bin/open -a` 通过 LaunchServices 发真实冷/热文件事件；不是只读启动参数。中文/空格/百分号/emoji、重复身份、部分失败、同进程单窗口、原型内 dirty 文本保留均经过实际 WKWebView。plist 核对 31 扩展名和 Editor/Viewer/Alternate；Finder “打开方式”逐项 UI、设默认后双击、物理 Dock 拖入及强制多实例仍未验证。未抢占默认应用，未触碰用户源文件/原会话。

系统全屏由 AppKit 完成通知和原生 style 位确认后才切 preview-only CSS；退出靠同一窗口 native API/通知恢复。HTML fixture 是 opaque sandbox，Tauri 不可见；父端校验 frame/protocol/token/generation/精确消息形状，伪造退出拒绝。一次原生 NSEvent Escape 注入到该测试窗口，焦点确在 iframe 内按钮，桥接只收到一次退出意图，系统实际退出且外壳恢复。Swift CGEvent 外部注入因 `AXIsProcessTrusted=false` 无法执行，因此真实物理键盘/人工输入、PDF 焦点、图表/浮层优先级、进入动画中退出、系统绿钮实操及最新锚点/选区恢复仍未验证。自动化权限没有加入正式构建，原生注入 helper 只在 `native-test`。

产品 BufferStore/SaveCoordinator/冲突 UI/离开保护、HTML sanitizer 实时渲染、PDF 真实预览、session v2 恢复优先级、系统打开期间 dirty 保护及全屏最新预览/布局恢复未接入此壳，仍为未验证；原型 Map 保留 dirty 不等于产品保存协调器通过。正式 app/capability/类型生成须在后续阶段成组接入。

## T00-06 原生测量边界

桌面 timings 为单样本：LaunchServices 发起到驱动和 bridge ready 的启动代理计时；5 MiB raw 上传+提交总耗时。不等于产品冷启动/输入预览 P95。RSS 为 app 及可追踪后代，独立归属 WebKit XPC/GPU/网络进程不在当前 ps 后代合计，不能判定 120/300 MiB 全进程预算通过。最终 20 文档三轮、资源趋势、完整 sidecar/编辑器/语言资产、正式候选 DMG 与性能 P95 均未验证。提供 `measure-release.mjs` 和两个隔离配置供后续比较相同 HTML 的 baseline/native-02 release 壳；本轮按交接要求未再启动 release 对照构建，结果为未验证。当前 debug 工件含驱动，其字节数不用于完整 25 MiB 发布预算。


本轮最终单样本：启动代理计时 979.07 ms；5 MiB raw 上传+提交 357.98 ms；app 可追踪后代 RSS 117456 → 132144 KiB（不含独立 WebKit XPC）。这些数据不是产品 P95 或完整进程 RSS 通过结论。

## M1 交接

从此交接点让出 `src-tauri/src/session.rs`、`registry.rs` 及选择器类型清单，不再由本 chat 改动。session.rs 未修改。registry.rs 稳定的原型改动为 feature 下文本/代码矩阵、四个准确特殊名、scope/基线释放；M1 可迁入共同 manifest，并保留 registrationId/迟到释放不变量。正式 picker 仍为原 PDF/MD/HTML 选择器，本轮未扩展，属于 T01-01。

原生已启动的必要测试/构建均完成；剩余为未执行的 release 对照、最终完整包体/全部 WebKit XPC RSS、Finder/Dock/物理键盘人工验证及产品集成。调度已通知 RV02-M0-004 的 FIFO 独立复查通过；本报告不替代独立 review 的关闭记录。未执行 commit/push/rebase，由调度统一提交。
