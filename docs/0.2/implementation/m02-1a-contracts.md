# M02-1A 领域、类型与会话 v2 对接契约

日期：2026-12-01。范围：T01-01–03；本文先行冻结接口，实际实现和测试结果另见 `m02-1a-implementation.md`。不代表完整 M02-0 或产品 AC 已通过。

## 类型清单与能力

`src/domain/file-types.json` 是扩展名、四个准确文件名、语言和默认视图的唯一清单。TS `file-types.ts` 与 Rust registry 都读取它；选择器的扩展名也由它产生。语言为 `json/xml/javascript/jsx/typescript/tsx/css/python/go` 或 null。文件名匹配准确区分大小写，扩展名不区分大小写。

`DocumentKind = pdf | markdown | html | text | code`；`DocumentEntry.language` 始终存在，`RegisteredDocument.language` 兼容旧调用方可缺省，由清单补齐。`fileTypeForName`、`documentKindForName`、`capabilitiesFor` 供后续路由/工具栏使用。清单声明产品能力，renderer 是否可用仍由 `RendererRegistry.has` 判定；未登记 adapter 明确 unavailable。

PDF ViewState 延续原格式。Markdown/HTML 保留原阅读锚点，并新增必填 `mode/source|preview|split`、`wrap`、`splitRatio`、`codePreviewFormatting`。text/code 使用独立判别分支，包含 `sourceLine/sourceLineRatio/sourceX/preview/previewX/driver/syncEnabled` 与上述偏好。默认：MD split、HTML preview、text source、code split；code 不折行、格式化预览打开；其他文本软换行。HTML 无同步字段，原 anchor 不改名。

## 显式顺序和同步导航

`DocumentState.order = {pinnedIds, readingIds}`，两数组互斥且恰好覆盖 documents；`group` 必须一致。`documentGroups` 返回 `pinned/reading`，临时保留 `recent` 别名以便现有 shell 运行。唯一排序事实为 order，任何时间戳均不驱动展示。

- `REGISTER_BATCH` 按 inputIndex 升序逐项处理，新项逐个插到 reading 首位；最终成功项按既有规则激活。已有项只更新最新 registration 所有权与展示元数据，保留指纹基线、视图、分组、位置和加入元数据。
- `TOGGLE_PIN` 固定到 pinned 尾部，取消固定到 reading 首位。
- `MOVE_DOCUMENT {documentId,targetGroup,beforeId,at}`：beforeId 为目标组中插入点后的条目，null 为组末尾；同组/跨组一次同步事务，不改变 active；无效、过期或自锚点无操作。
- `NAVIGATE_ADJACENT {direction:'previous'|'next',at}`：按 `[...pinnedIds,...readingIds]` 立即更新 active/generation，首尾不循环；无 active 时 previous 取末项、next 取首项。UI 负责侧栏焦点、修饰键和菜单过滤。不可在异步加载后回写旧 active。
- `addedAt/addedSequence/groupJoinedAt/group` 持久化；`lastActivatedAt/lastActivatedOrder` 只服务关闭候选。`RESELECT_MERGE` 命中既有目标时保留目标位置/视图/基线，调用方先完成 dirty 离开保护。

## 会话 v2

TS/Rust IPC 与磁盘均升级 `schemaVersion:2`，快照增加 `order`；每文档增加 language、group、加入元数据。保留 pinnedAt/pinOrder 作为兼容元数据，不能再用它们排序。layout 延续 flat visible/window 字段，新增 `sidebarWidth:228`、`outlineWidth:216`，存 preferred width。宽度必须为有限正数；实际布局裁剪不写回偏好。

TS `parseSessionSnapshot` 接受严格 v2，也可迁移严格 v1（可显式传 migrationAt）；Rust 读取 session-v2.json，缺省才读 session-v1.json。v1 沿旧比较规则恢复可见顺序，缺 pinOrder 的旧规则也保留；一次迁移时间和确定序号只填补缺失历史，不随后排序。恢复使用 order 原样构造 store，不激活而重排。

Rust restore 在完整校验 v1 元数据和路径身份后，以 create_new 保留唯一命名的 v1 原字节备份（文件名含 SHA-256），再原子写 session-v2.json；源 session-v1.json 继续保留，已有备份不覆盖。此处即完成迁移落盘，重启不重复生成 migrationAt/序号。迁移后只写 v2。未来未知版本或损坏会话保留源文件和恢复副本并锁住写入，不能把空会话覆盖它们。revision 单写者/原子替换契约延续。

TS 纯迁移导出 `migrateSessionV1(value, migrationAt?)`，`parseSessionSnapshot(value, migrationAt?)` 同样可读旧 DTO；共享 golden fixture 为 `tests/fixtures/session/v1-order.json`，使用它时 TS 测试只将私有 path 替换为 null fileRef。原生选择器由清单取得全部扩展名，另有所有文件过滤项使四个准确文件名可选；后者仍由 registry 拒绝未知类型。

## root/UI 调用方迁移清单

1. Controller 持久化动作集合加入 MOVE_DOCUMENT、NAVIGATE_ADJACENT；侧栏箭头必须同步 dispatch 后启动加载，不能等待 flush/旧 activation 队列后才更新 active。
2. Shell 使用 `documentGroups(state).reading`，通过 order/ID 锚点提交 MOVE；焦点和键盘消费由 UI 处理；width 使用新增 preferred 字段。
3. Markdown adapter 的 capture 新增偏好（以原 state spread 保留）；HTML adapter 的事件更新/capture 同样保留 mode/wrap/splitRatio/codePreviewFormatting，避免阅读位置事件清掉偏好。
4. 工具栏按 `capabilitiesFor` 与实际 adapter/buffer 是否已接入决定可用性；禁止把 code/text 默认当 Markdown，禁止伪造适配器。
5. 测试手写 LayoutState 补 width；手写 text ViewState 补新增偏好。registration language 可缺省，原 PDF/MD/HTML 登记 fixture 可继续用。
6. `src/native/client.ts` 的旧 `ReadLease.kind` 联合还需由 root/native 接入者改为 `DocumentKind`；Rust begin_document_read 已可能回传 text/code，`AuthorizedDocument.kind` 已使用 DocumentKind。此为窄类型兼容点，不需要改变读取/保存命令。

新增 API 的精确签名以源码为准；本页后续如发生调整应同步更新。
