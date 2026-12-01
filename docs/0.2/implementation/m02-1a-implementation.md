# M02-1A 实施报告：T01-01–03

日期：2026-12-01。状态：实际产品代码与必要测试已落盘，交 root 集成和独立 review；不代表完整 M02-1 阶段出口或产品 AC 通过。未 commit/push，未编辑 execution，未还原共享工作区的其他修改。

## 实际实现

- **统一类型**：`src/domain/file-types.json` 包含 31 个扩展名、4 个准确文件名、5 个 kind、9 种代码 language、图标/默认模式/格式化/大纲声明。TS 路由和能力读取此文件；Rust registry 直接 include 同一文件并缓存解析。默认构建也识别 text/code，不再仅在 native-02 feature 中识别。两个原生选择器使用同一扩展名列表；所有文件过滤项允许特殊文件名通过选择器，登记仍拒绝未知类型和目录。系统安装关联属于后续系统集成，本轮未改安装配置。
- **显式顺序**：DocumentState.order 是唯一展示来源；新项逐一加入 reading 首位；pin 到 pinned 末尾、unpin 到 reading 首位；MOVE_DOCUMENT 用目标组/beforeId 原子同组或跨组移动，无效/自锚点不操作。ACTIVATE、RELOAD、VIEW_CHANGED、恢复都不重排。NAVIGATE_ADJACENT 同步更新 active/generation，按两组合并序列跨组、首尾不循环。关闭候选继续按活动历史选择。
- **登记和重选**：重复登记更新运行时 registrationId 和 fileRef，保留既有 fingerprint、视图、加入元数据和顺序。重选命中既有目标时保留目标组/位置/视图/基线；无重复目标时将源位置映射为新 ID。dirty 离开保护与原生 baseline transfer 仍由后续 Controller/SaveCoordinator 接入者负责。
- **ViewState/layout**：MD/HTML 保留原有锚点字段，新增 mode/wrap/splitRatio/codePreviewFormatting；text/code 使用独立判别分支，不落入 Markdown 默认值。默认 MD split、HTML preview、text source、code split；code 不折行并开启格式化预览。layout 持久化 preferred sidebarWidth/outlineWidth。PDF 专属视图保持原结构。
- **TS/Rust v2**：IPC 和磁盘都使用 schemaVersion:2，增加 order、language/group/加入元数据与偏好；严格校验未知字段、类型与语言相容性、active、顺序覆盖/互斥、唯一安全 addedSequence、有限数值和必填偏好。保留有限阅读位置的既有钳制行为。正文、dirty、撤销、registrationId、token、全屏与浮层不持久化。
- **v1 迁移**：严格验证旧结构，按旧 comparePin/compareMru 和缺 pinOrder 的旧回退规则生成两组 ID 数组。一次 migrationAt 填补加入信息，稳定序号按合并可见序列生成；保留旧 active、锚点、模式及同步选择，宽度默认 228/216。Rust 在恢复时先 create_new 保存原始 v1 字节的唯一备份（文件名记录 SHA-256，内容直接使用本次读取的不可变字节），再原子写 session-v2.json，保留 session-v1.json 及此前备份。重复启动读取 v2，不重复迁移时间或序号。
- **损坏/未来版本**：保留源文件并尝试保存单独恢复副本，返回带 warning 的空恢复结果，同时将 SessionStore 设为不可写；所有 save 都拒绝，不能把空会话覆盖原文件。不从坏/未来 v2 回退到旧 v1 后覆盖它。迁移和正常保存沿用 revision 单写者、严格 ACK 和原子替换。
- **真实能力边界**：text/code 没有注册产品 renderer 的情况下仍明确 ADAPTER_UNAVAILABLE。本轮没有伪造编辑器、格式适配器、保存或格式化成功。二进制/UTF-8 的内容校验仍在已有原生文本快照与 BufferStore 解码边界，扩展名识别不构成内容安全或可保存性保证。

## 验证记录

以下均为本轮实际执行，未用旧 M0 结果替代。

| 命令 | 实际结果 |
| --- | --- |
| `npx vitest run --config tests/domain/vitest.config.ts` | 12 文件、114 测试通过；包括本轮新增 order-v2/session-v2，以及已有 store/session/controller/window/renderer 测试 |
| `npm run test:unit` | 当前共享工作区 37 文件、347 测试通过 |
| `$HOME/.cargo/bin/cargo test --manifest-path src-tauri/Cargo.toml --no-default-features` | 57 测试通过 |
| `$HOME/.cargo/bin/cargo test --manifest-path src-tauri/Cargo.toml` | 默认 features，57 测试通过 |
| `$HOME/.cargo/bin/cargo test --manifest-path src-tauri/Cargo.toml --features native-02` | 57 测试通过 |
| `$HOME/.cargo/bin/cargo clippy --manifest-path src-tauri/Cargo.toml --no-default-features --all-targets -- -D warnings` | 通过 |
| `$HOME/.cargo/bin/cargo clippy --manifest-path src-tauri/Cargo.toml --features native-02 --all-targets -- -D warnings` | 通过 |
| `$HOME/.cargo/bin/cargo test --manifest-path src-tauri/Cargo.toml --features native-02 session::` | 最后备份摘要/不可变原字节调整后，10 项会话测试再次通过 |
| `npx eslint src/domain src/app/document-store.ts src/session ...`（本轮 domain tests 与兼容 fixture 的明确路径） | 通过 |
| `npm run lint` | 通过 |
| `$HOME/.cargo/bin/cargo fmt --manifest-path src-tauri/Cargo.toml -- --check` | 通过 |
| `git diff --check` | 通过 |
| `npm run typecheck` | 最终复验通过；此前失败仅为 root 已补齐的 diagrams ShellActions adjacent/move 兼容点 |

共享 fixture `tests/fixtures/session/v1-order.json` 同时供 Rust/TS 消费，冻结显式 pin 顺序、缺 pinOrder 回退、活动序号/时间/ID 平局、旧 active 与阅读位置。原生实际临时目录测试另覆盖 v1 原字节保留、既有备份保留、原子 v2 写入、重复恢复不改磁盘、不兼容 v2 优先及锁写、缺失路径重发引用、TS/Rust text/code/HTML 偏好和宽度恢复、非法快照不能替换已提交文件。

本轮首次测试曾因旧测试断言 MRU 排列/源条目覆盖目标视图而失败；按 0.2 规则更新断言后通过。原生共享 fixture 的 migrationAt JSON 整数/浮点表示断言曾失败，改为数值比较后通过。native-02 的严格 clippy 首次指出旧 queue_drop helper 在该生产 feature 中不使用，已将其编译条件限定为旧默认拖放/测试 feature，复验通过；读取/保存/系统 IPC 未改变。终端 PATH 首次找不到 cargo，后续均使用 `$HOME/.cargo/bin/cargo` 执行。

## root 集成与未验证项

精确 API 与调用方迁移见 `m02-1a-contracts.md`。Controller、Shell、CommandRouter、CSS、MD/HTML capture 本轮由 UI chat 所有，本 chat 未修改。类型扩充还有 `src/native/client.ts` 的 ReadLease.kind 窄联合待 root/native 接入者改为 DocumentKind。

root 接管跨模块 fixture 的消息到达前，本 chat 已仅补齐 `tests/diagrams/{limits-fixture,navigation-fixture}.ts`、`tests/html/fixture.ts`、`tests/markdown/{host-fixture,navigation-host-fixture}.ts` 的 schema2/DocumentEntry 必填字段；消息后已停止修改这些文件。ShellActions no-op 由 root 补齐。

未在本轮运行安装包选择器的物理操作、系统关联、真实侧栏跨组焦点/拖动/调宽、WKWebView 重启持久化或最终性能测量；这些不能由纯逻辑和 Rust 临时目录测试代替。M0 的真实中文输入法、部分物理系统操作与最终性能未验项仍保留。本轮不声明 text/code 编辑/预览、全屏或系统事件产品链路完成。独立 review 发现项回来后继续在本归属内修复。

最终交接：源码已冻结，停止扩展范围，供 root 建立 M1 检查点和派发独立 review。
