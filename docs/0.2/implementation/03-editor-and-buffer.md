# 03 编辑器、缓冲区与离开保护

对齐日期：2026-12-02。实际入口为 `src/editor/buffers.ts`、`src/editor/host.ts` 与 `src/app/text-session.ts`；验证范围见实现现状（历史开发记录已归档）。

## 1. 单一文本来源

已采用 CodeMirror 6 的 `EditorState` 作为当前缓冲区的权威不可变文本结构；BufferStore 保存它及配套 EOL 映射、磁盘基线、历史和版本。EditorHost 只维护一个活动 `EditorView`，切换文档时用 `setState` 并恢复位置，不把全文复制到第二个响应式 store。

以下是 BufferStore 已提供的核心 API 摘要，不是独立的 BufferService 接口；完整签名以源码为准：

```ts
// BufferHandle 包含 EditorState、eols、BOM、dominantEol、revision、
// byteLength、writable、baseVersion、dirty，以及类型和语言。
interface SaveSnapshot {
  readonly documentId: string;
  readonly revision: number;
  readonly baseVersion: string;
  readonly bytes: Uint8Array;
}
// BufferStore 的核心方法：
// open(DiskBufferInput), apply(id, TransactionSpec), undo(id), redo(id)
// capturePreview(id), captureSave(id), acknowledgeSaved(snapshot, baseVersion)
// captureVersion(id), prepareFromDisk(DiskBufferInput), replaceFromDisk(...), commitLifecycle(...)
// freezeMutations() -> releaseFreeze；未知保存结果保留捕获快照。
```

EditorState/EOL 映射/SaveSnapshot 等是应用内部类型，不经会话 JSON 序列化。dirty 依据当前可序列化内容与已保存快照是否相等，不能仅比较 revision；undo 回到已保存内容也产生新 revision，但应清除 dirty。

## 2. 原始字节与换行映射

编辑器内部按 LF 建模，序列化时使用独立 EOL 映射恢复字节风格，解决 CodeMirror 文本模型与混合换行保存的差异。

| 步骤 | 处理 |
| --- | --- |
| 读取 | 严格 UTF-8 解码；记录 BOM；每个原始换行记录 LF/CRLF/CR；拒绝 NUL/二进制伪装 |
| 展示 | EditorState 使用逻辑换行，原始缩进与空白保留；EolMap 按换行位置索引 |
| 普通编辑 | 未删除的原换行 token 随 ChangeSet 映射；插入的新换行使用主导风格，平局/空文件为 LF |
| 删除/合并行 | 被删除的换行从 EolMap 移除，其他换行不变；不自动给文件末尾补换行 |
| 显式全文格式化 | 新换行统一使用主导风格，作为单次可撤销事务；undo 同时恢复原 EolMap |
| 保存 | 由捕获的 EditorState + EolMap + BOM 生成精确 UTF-8 字节，校验字节/行数后传原生 |

对编码后的字节做摘要比较，以涵盖 BOM 和换行；摘要异步计算期间不能误显示已保存。可用增量文本标识快速判断“已发生变化”，精确清除 dirty 前必须完成等价验证。所有摘要结果同样携带 bufferRevision。

## 3. 编辑事务与撤销策略

```mermaid
sequenceDiagram
    participant E as EditorView
    participant B as BufferStore
    participant Q as Quota / EolMap
    participant H as BufferStore 内部历史
    participant P as EditingRuntime / TextPreviewHost
    E->>B: 提议事务（changes + selection）
    B->>Q: 计算字节、行数、换行与草稿总量增量
    alt 合法
        Q-->>B: 新状态与增量
        B->>H: 记录可逆文本/EOL/选区变更
        B->>B: 提交 EditorState，revision 递增
        B-->>E: 接受事务与选区
        B->>P: 最新快照通知
    else 超限或只读
        B-->>E: 拒绝整次变更，恢复有效选区并反馈
    end
```

为使文本、混合换行和跨文档总历史预算一致，采用 BufferStore 内部的应用级撤销历史，记录 CodeMirror ChangeSet / inverted changes、EOL delta 和前后选区；不再同时启用另一套独立 history。禁止读取/改写 CodeMirror 未公开内部历史字段。

- 同范围连续输入可按最多 500 ms 间隔合并成一组；IME 一次提交、粘贴、全部替换、格式化、工具插入各为一个原子撤销组。
- 撤销/重做走同一 `apply` 校验与版本更新，预览随之刷新。新编辑清空 redo；保存不清空可用历史；明确重载替换磁盘内容时重建基线和历史。
- 当前不启用另一套 CodeMirror history；正逆 ChangeSet、EOL patch 和选区由 BufferStore 一并维护，没有独立的 UndoManager 模块。
- 原生菜单 Undo/Redo、`beforeinput historyUndo/historyRedo` 与快捷键进入同一编辑命令。只拦截当前编辑器拥有的事件，系统文件对话框仍使用原生标准菜单行为。

## 4. 输入法与工具命令

组合输入期间暂缓预览与显式格式化提交，不替换整个 EditorState，不主动改变选区。组合结束后，作为一次提交校验容量并触发预览；若组合结果超限，撤回整次组合并反馈，不能留下半个字符或孤立代理项。容量验证需在目标 WKWebView 中实际验证 composition 事件顺序。

工具命令分为选区包裹、行前缀、整组选中行缩进、完整文本格式化和查找替换。所有命令生成编辑事务，不自行读写磁盘。Markdown 的加粗/链接/列表等及 HTML 包裹标签等通过同一事务保留选区。预览模式禁用需选区的工具；保存仍可以操作当前缓冲区。

源文查找使用编辑器的字面搜索能力，并与应用自有浮层绑定；替换定位始终取源文匹配，不能复用格式化预览的字符偏移。只读文件仍可选择、复制、检索和切换视图，修改命令在事务入口统一拒绝。

## 5. 状态与保存并发

```mermaid
stateDiagram-v2
    [*] --> Clean
    Clean --> Dirty: 接受编辑
    Dirty --> Clean: 内容回到已保存快照
    Dirty --> Saving: 捕获版本 r
    Saving --> SavingWithEdits: 保存中输入
    Saving --> Clean: r 提交且当前内容等于 r
    SavingWithEdits --> Dirty: r 提交但当前内容不同
    Saving --> Dirty: 失败或冲突
    SavingWithEdits --> Dirty: 失败或冲突
    Dirty --> Discarding: 用户明确放弃
    Discarding --> Clean: 磁盘替换完成
    Clean --> [*]: 移除或回收
```

`saving` 是附加操作状态，不冻结用户编辑；捕获的不可变 SaveSnapshot 在保存完成前计入内存测量。成功返回的新 baseVersion 要应用到该文档后续保存，不能只更新全局活动项。重复 Cmd+S 在当前保存进行时合并为“完成后如仍 dirty 再存最新快照”，不并发提交同一文件。

## 6. 容量与回收

- 单文件 UTF-8 正文（含 BOM）≤ 5 MiB、行数 ≤ 50,000；所有 dirty 正文合计 ≤ 25 MiB，撤销数据额外 ≤ 25 MiB。
- 在事务接受前计算逻辑预算。超过上限拒绝整次操作，包括粘贴/格式化/替换；先前合法内容保持。不能通过截断字符串或去掉末尾若干行“适配”限制。
- 字节数、行数及 EOL 开销按 ChangeSet 增量维护，仅对变动片段编码；不能每按一个键就在主线程序列化整份 5 MiB 文本。完整序列化/摘要仅在必要快照边界执行并携带版本，具体复制峰值纳入测量。
- dirty 正文不回收；clean 后台缓冲区优先 LRU 回收。全部历史共享预算，清理最早的已完成撤销组，当前事务不可被清理，UI 可说明历史边界。
- 历史预算计算包含正向/逆向插入文本与 EOL delta，不把结构共享当成零成本；实际 JS/RSS 另测。行索引、搜索缓存和保存快照也要列入内存分析。
- 编辑器源行虚拟化；源码默认不折行并允许横向滚动；HTML 在会话解析、工作区和 EditorHost 三层强制 wrap=false，其他文本可显式切换软换行。全文字符串只在必要的 worker/保存边界生成，离开活动预览后释放其副本。

## 7. 离开保护

`LeaveCoordinator` 接收 `{intentId, kind, targetDocumentIds}`，kind 为 remove/reload/close-window/quit/reselect-merge。普通激活、拖动、pin 和视图切换不调用该流程。

1. 等待目标文档正在提交的保存得到确定结果；列出仍 dirty 项。
2. 用户选择保存并继续、放弃、取消。批量退出支持全部保存/放弃全部；选择放弃仅授权本次目标集合。
3. 保存失败/冲突停止离开，已成功保存项保持 clean；用户可处理失败项后重试或取消。
4. 对话框期间冻结会丢弃内容的命令，源文件保存期间允许输入。关闭/退出真正提交前重新检查 revision；出现新修改时重新呈现仍 dirty 项，不能沿用旧“已保存”判断。
5. 放弃且重载时先准备新磁盘快照，成功后才替换当前缓冲区；重载失败保留原文及诊断。放弃且移除/退出时才释放对应缓冲区。
6. 全部内容处理完再 flush 会话、调用原生 finish_close；取消退出必须复位关闭门控并恢复焦点。

当前关闭保护已由 Controller、LeaveCoordinator、DocumentDialogs 与原生 CloseGate 接通。只有源文修改已保存或明确放弃后，才允许处理会话写入失败；无绕过 dirty 的“直接退出”路径。

关闭期间持有 mutation freeze、登记 gate 和 UI inert。准备、post-commit 清理及 finish_close 均有阶段 fence 和 6 s 有界等待；用户决策等待不计入 IPC deadline。requestId/epoch 隔离迟到结果，超时保留冻结并显示重试/取消。取消先得到原生 false 确定 ACK，再等待动态 operations/reader/preview cleanup 屏障稳定后重建；未完成的权限释放仍由 TextSession 持有。完整交错与独立复查见 M2D 契约（历史开发记录已归档）、产品审查（历史开发记录已归档）。

## 8. 验证与接口交接

主覆盖 AC02-23–25、35、37、39–40、49、51。M02-2 向 05 交付不可变 TextSnapshot 和编辑事务入口，向 04 交付字节精确的 SaveSnapshot；外部模块不可直接改 EditorState。必须用中文输入法、混合 EOL、保存期间输入与批量退出部分失败样本验证完整链路。
