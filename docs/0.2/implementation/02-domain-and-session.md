# 02 领域状态、显式顺序与会话迁移

对齐日期：2026-12-02。当前行为见实现现状（历史开发记录已归档）；本页类型摘要对应 `src/app/document-store.ts` 和 `src/domain/document.ts`。

## 1. 模型与关系

```mermaid
erDiagram
    SESSION ||--o{ DOCUMENT : restores
    SESSION ||--|| READING_ORDER : stores
    SESSION ||--|| LAYOUT_PREFERENCE : stores
    READING_ORDER ||--o{ DOCUMENT : references
    DOCUMENT ||--o| BUFFER : owns_runtime
    DOCUMENT ||--|| VIEW_STATE : remembers
    DOCUMENT ||--o| NATIVE_BINDING : authorizes
    BUFFER ||--o{ SAVE_SNAPSHOT : captures
    BUFFER ||--o{ PREVIEW_RESULT : derives
```

DocumentStore 只管理文档元数据与轻量状态，不存全文、编辑器 DOM 或预览产物。BufferStore 的 dirty 状态通过订阅投影到列表与工具栏，不随会话快照落盘。

```ts
interface DocumentState {
  documents: readonly DocumentEntry[];
  order: ReadingOrder; // pinnedIds / readingIds
  activeDocumentId: DocumentId | null;
  generation: number;
  activationOrder: number;
  addedSequence: number;
  pinOrder: number;
  pending: PendingLoad | null;
  layout: LayoutState;
}

interface LayoutState {
  sidebarVisible: boolean;
  outlineVisible: boolean;
  sidebarWidth: number;
  outlineWidth: number;
  windowWidth: number;
  windowHeight: number;
}

// Markdown / text / code 共用的位置与偏好字段；完整联合类型见 ViewState。
interface TextViewState {
  mode: 'source' | 'preview' | 'split';
  sourceLine: number;
  sourceLineRatio: number;
  sourceX: number;
  preview: RatioAnchor;
  previewX: number;
  splitRatio: number;
  wrap: boolean;
  codePreviewFormatting: boolean;
  syncEnabled: boolean;
  driver: 'source' | 'preview';
}
```

`DocumentEntry` 延续 spec 的 addedAt/addedSequence/groupJoinedAt/group，同时保留 displayName/displayPath、fileRef、registrationId、语言、加载状态及活动历史。文本模式字段按类型校验：HTML 无同步能力，格式化代码无可靠映射时 syncEnabled 不生效；PDF 使用现有专属 ViewState。

新条目一律默认 preview，位置为文首／PDF 第 1 页；已有条目保留 ViewState。分栏比例另有 `src/ui/reading-preferences.ts` 的全局 localStorage 偏好（初值 0.5）；每次进入 split 采用最后全局值，每文档 splitRatio 仍用于捕获/会话兼容。源码默认不折行，HTML 强制不折行。

布局偏好是持久化输入；`effectiveWidth/effectiveVisible/outlineOverlay` 由可用空间派生，不写回偏好。文本全屏临时显示预览，也不覆盖用户的 TextViewState.mode。

## 2. 状态动作与不变量

| 动作 | 事务内容 | 不得改变 |
| --- | --- | --- |
| REGISTER_BATCH | 按 inputIndex 处理，新条目逐一 unshift 到 reading；登记成功项中的最后一项激活 | 已有项的分组/位置/dirty 缓冲区 |
| ACTIVATE / NAVIGATE_ADJACENT | 同步更新活动 ID、活动序号与 generation；另行调度读取 | 两组数组及加入时间 |
| MOVE_DOCUMENT | 移出源数组后按目标锚点插入，必要时更新 group/groupJoinedAt | 活动项、文本、磁盘 |
| TOGGLE_PIN | 固定到 pinned 尾部，取消固定到 reading 首部 | 其他条目的相对顺序 |
| CLOSE | 离开保护通过后从 documents 和顺序数组原子移除，计算 MRU 候选 | 被取消操作对应的所有状态 |
| RELOAD / LOAD_READY / LOAD_FAILED | RELOAD 建立新 generation；正文候选准备及缓冲区原子替换由 TextSession/Runtime 完成，结果动作只提交状态 | 文档 ID、分组和顺序 |
| VIEW_CHANGED / LAYOUT_CHANGED | 仅存视图或用户布局偏好 | 正文、加入顺序 |

移动意图使用 `{documentId, targetGroup, beforeId: string | null}`，`beforeId=null` 表示目标组末尾。先从源组删除再解析目标锚点，避免同组向下拖时下标偏移；锚点不存在或不属于目标组则拒绝，不猜测新下标。拖到自身原位置为无操作。

每次 reducer 提交必须满足：两组互斥、无重复、无未知 ID，合集与 documents 相同；active 非空时必须存在；非空列表必须有合法 active。generation 与所有序号为安全整数，时间戳不承担唯一排序责任。

失效条目仍保留在顺序数组中，可以通过上下键选中并显示恢复动作。移除活动项的候选继续按活动历史选取，与列表展示顺序分离。

## 3. 跨组键盘导航与队列拆分

统一序列为 `pinnedIds.concat(readingIds)`，定位 active ID 后取相邻项并钳制首尾。单次按键完成状态与焦点更新后立即返回，不等待会话写入或正文解析。Controller 已将即时导航与 operations/会话 flush 拆开，下一次按键从同步更新后的 active 计算；`navigationIntent` 由 Controller 持有，不是 DocumentState 的序列字段。

保留三种协调通道：

| 通道 | 策略 |
| --- | --- |
| 纯导航/视图 | 同步 reducer，最新意图胜出；generation 拒绝迟到加载 |
| 文档保存/重载/移除 | 每个 documentId 串行，保存与离开保护互斥 |
| 会话写入 | SessionCoordinator 单写者，合并待写快照，不阻塞导航 |

选中文档后只把对应行滚动到可见，焦点留在侧栏；RendererHost 的加载成功回调不执行 focus。菜单、输入框及拖动拥有箭头时先处理；没有修饰键且焦点在侧栏才触发文档导航。

## 4. 会话 v2 的磁盘与 IPC 格式

前端 v2 快照包括 `schemaVersion/revision/documents/order/activeDocumentId/layout`。documents 保存类型、语言、加入元数据、活动历史和 ViewState。IPC 使用运行时 fileRef；原生写盘时转换成规范化路径，不能把旧 fileRef/registrationId 当成跨进程授权。

- 磁盘不保存 EditorState、正文、撤销、dirty、保存 token、资源 token、全屏、浮层或搜索结果。
- Rust/TS 都校验 kind/语言相容、数组不变量、有限数值和视图合法范围。宽度及位置按合法范围钳制，结构损坏不能靠随意补数组掩盖。
- 新增类型从统一类型清单生成或校验，避免 Rust 接收而 TS 恢复失败。
- 正常写入复用现有 revision 单写者和原子替换；确认值必须等于提交的 revision。失败保留最新待写快照，等待明确重试，不循环刷盘。

## 5. v1 迁移设计

```mermaid
flowchart TD
    Read["读取原会话字节"] --> Version{"schemaVersion"}
    Version -->|"2"| Validate["严格验证 v2"]
    Version -->|"1"| Old["验证旧 schema 与旧顺序回退规则"]
    Version -->|"其他/损坏"| Keep["保留源文件，返回恢复摘要"]
    Old --> Sort["按旧 comparePin / compareMru 还原可见顺序"]
    Sort --> Map["迁移类型、视图、偏好和稳定序号"]
    Map --> Backup["保留原始 v1 备份"]
    Backup --> Validate
    Validate --> Bind["重新登记路径，失败项保留引用"]
    Bind --> Restore["恢复列表；仅活动文档按需加载"]
    Restore --> Commit["首次 v2 完整快照原子写入"]
```

原生侧是 v1 磁盘迁移的执行者；前端保留纯迁移函数用于跨语言 fixture 契约验证，不在启动时重复迁移。用实际 `documentGroups/comparePin/compareMru` 的旧行为冻结 golden fixture，包括早期 pinOrder 缺失、相同时间戳和失效路径。

迁移新增值：同次 migrationAt 赋给存量 addedAt/groupJoinedAt，addedSequence 按确定次序生成；顺序数组才是展示事实。宽度为 228/216；迁移保留旧 Markdown 双栏、同步开关与比例，HTML/PDF 保持预览；这是旧会话兼容，新加入文件仍默认 preview。新 codePreviewFormatting 只对未来代码文档默认开启。

备份使用不覆盖的固定迁移记录或唯一名称，记录原文件摘要；备份未成功时不替换唯一 v1 文件。未知未来版本不降级写入空 v2；用户继续打开新会话时使用单独恢复路径，保留原始数据。再次读取已写 v2 不重复生成迁移时间或序号。

## 6. 恢复、重选与持久化时机

- 恢复先建立条目及顺序，再绑定有效原生引用；恢复与待打开队列冲突时，使用队列中的最新 registration owner，旧 restore 不得覆盖。丢失项仍保留其位置和恢复动作。系统待打开事件在此后处理，优先级见 07。
- 重新选择命中已有目标时保留目标的组、位置和缓冲区；源 dirty 先经离开保护。仅重绑定无重复身份的目标时才保留源位置并更换引用。
- 排序、固定、移除、激活、模式/显隐/宽度调整结束使用 immediate 更新；滚动位置使用现有 500 ms 防抖。箭头连按可以合并会话快照，不能丢掉最终顺序与 active。
- 退出先处理全部 dirty，再 flush 会话，最后确认原生关闭。会话保存失败与源文件保存失败分别表达，不把“阅读位置保存成功”当作“源文已保存”。

## 7. 实施验证点

对应 AC02-01–06、11、46–47、53。纯逻辑优先验证移动锚点、数组不变量、输入时间平局、激活不重排、跨组首尾、快速箭头和幂等迁移；真实窗口验证焦点不被预览抢走。覆盖当前登记所有权的迟到释放回归，不能删除后误释放刚重新打开的同路径文件。
