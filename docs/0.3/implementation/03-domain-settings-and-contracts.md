# 03 领域模型与接口契约

状态：M03-0已落地独立DTO/校验与对照fixture；原生服务及产品接线仍待后续任务。冻结细则见 M03-0契约（历史开发记录已归档）；代码为 `src/contracts/v03.ts` 与 `src-tauri/src/contracts03.rs`，现有类型以链接代码为准。对应 F03-01、F03-03–09、F03-11、F03-12。

## 1. 持久状态与运行态

图 D03-06：模型关系与所有权。

```mermaid
classDiagram
    class DocumentStore {
        activeDocumentId
        orderRevision
        readingOrder
        metadataById
    }
    class SessionSnapshotV2 {
        schemaVersion
        documents
        viewState
        layout
    }
    class BufferStore {
        bufferRevision
        baseVersion
        dirty
        editorState
    }
    class AppSettingsV1 {
        revision
        theme
        locale
        split
    }
    class ActiveBinding {
        activationEpoch
        registrationId
        watchId
    }
    class OutlineRuntime {
        initialized
        explicitExpansion
        focusedId
        currentId
    }
    DocumentStore --> SessionSnapshotV2: 合法快照
    DocumentStore --> BufferStore: 文档绑定
    DocumentStore --> ActiveBinding: 唯一活动项
    DocumentStore --> OutlineRuntime: 文档运行态
    AppSettingsV1 --> DocumentStore: 只提供应用偏好
```

SessionSnapshot 仍为 v2，保留原 mode、阅读锚点及 legacy splitRatio；新增运行态不塞入会话。内部可用 Map/有序 ID 索引优化 Store，对外快照序列化仍按原形状，必须同步 Rust/TS 校验而不偷偷升级 schema。

## 2. 设置契约

```ts
type SupportedLocale = 'en' | 'zh-Hans' | 'zh-Hant' | 'ja' | 'ko'
  | 'de' | 'fr' | 'es' | 'pt-BR' | 'it' | 'ru' | 'ar' | 'hi' | 'id';
type SplitPreference = { mode: 'minimum' }
  | { mode: 'ratio'; sourceRatio: number };
interface AppSettingsV1 {
  schemaVersion: 1;
  revision: number;
  theme: 'auto' | 'light' | 'dark';
  locale: 'auto' | SupportedLocale;
  split: SplitPreference;
}
interface WriteSettingsRequest {
  operationId: string;
  expectedRevision: number;
  value: Omit<AppSettingsV1, 'revision'>;
}
```

原生采用 compare-and-set：期望 revision 不符返回 SETTINGS_REVISION，成功由原生递增并返回完整已提交值。前端的 desiredSequence 另行递增、只保留最新意图，不能将本地序号当磁盘 revision。比例必须有限且 0 < ratio < 1，布局再按最小宽度夹取；未知 schema 拒绝写回并保留原文件。

设置大小设有界读取（实现初值 64 KiB），超限归损坏/诊断，不扩大单文档限制。schema、数值/枚举及未知字段在 Rust/TS 两侧验证。

## 3. 活动绑定与提示

```ts
interface ActiveBinding {
  documentId: string;
  registrationId: string;
  activationEpoch: number;
}
interface WatchHandle extends ActiveBinding { watchId: string }
interface WatchSnapshot {
  binding: WatchHandle;
  sequence: number;
  state: 'watching' | 'unavailable' | 'stopped';
  latestHint: 'changed' | 'missing' | null;
}
interface FileChangeHint { binding: WatchHandle; sequence: number }
```

watch sequence 是每绑定单调递增提示序号，不是磁盘版本。`quickfile:file-change` 仅唤醒；`get_active_watch_state` 返回权威快照，激活/恢复时查询并做实际磁盘核对。无路径/正文随事件泄露，不能凭伪造事件获得读写权限。

## 4. 原生命令新增面

| 命令 | 输入/输出 | 权限与幂等 |
| --- | --- | --- |
| `read_app_settings` | 无路径 → SettingsReadResult | 只读应用自有目录，附配置诊断与可写状态 |
| `write_app_settings` | WriteSettingsRequest → 已提交设置 | operationId 去重、revision CAS，单写入队列 |
| `set_active_watch` | operationId + 全局activationEpoch + binding/null + expected handle/null → SetWatchResult | 原生先拒绝旧epoch；stop精确CAS当前handle；重复操作返回原结果 |
| `get_active_watch_state` | 无参 → WatchControlState | 返回全局已接受epoch及当前snapshot/null，不枚举文件列表 |
| `probe_active_document` | handle + requestId + generation + displayedDiskRevision + forceCandidate → ProbeResult | 从 broker 私有路径读取/验证当前目标，不接受任意路径 |
| `adopt_document_probe` | AdoptProbeRequest → AdoptProbeResult | expected handle + probeToken + diskRevision + sequence CAS，登记/旧baseline owner转移原子完成 |
| `release_document_probe` | operationId + documentId + probeToken → ProbeOperationResult | 候选/读租约释放幂等；已采用baseline归TextSession，不被晚到清理释放 |
| `get_document_probe_result` | operationId + documentId → ProbeOperationResult | 丢ACK后查询终态；新登记不能掩盖旧操作已提交结果 |
| `transfer_text_baseline`（扩展现有） | TransferBaselineRequest → TransferBaselineResult | operationId精确去重，仅转移owner、不改变旧基线内容 |
| `get_text_baseline_owner` | documentId + baseVersion → BaselineOwnerState | 过期/unknown后精确恢复owner；null不授权写入，不创建/续期基线 |
| `get_text_baseline_transfer_result` | operationId + documentId → TransferBaselineResult | 恢复transfer丢ACK后的实际owner，unknown不等于失败或成功 |

规范化 Result 统一为成功 DTO 或现有 ReaderError。批次另冻结get_open_batch_segment/ack_open_batch_segment/cancel_open_batch/get_open_batch_state及Bulk DTO，完整分段/入口/ACK/计时责任见M03-0契约。候选读租约复用分块传输协议但PDF必须不可变快照；新命令不创建通用文件访问 API。所有 token 长度/UUID、整数范围/绑定身份在边界验证，capabilities 仅允许主窗口；扩展没有这些命令。

## 5. 探测与准备结果

```ts
type ProbeResult =
  | { status: 'unchanged'; stamp: WatchHandle; diskRevision: string }
  | { status: 'candidate'; stamp: WatchHandle; probeToken: string;
      diskRevision: string; identityChanged: boolean; contentSha256: string;
      expiresInMs: number; lease: ProbeLease }
  | { status: 'unavailable'; stamp: WatchHandle; error: ReaderError };

interface ProbeLease {
  kind: 'text' | 'pdf'; readToken: string; baseVersion: string | null;
  generation: number; byteLength: number;
}
interface ReloadGuard {
  binding: WatchHandle;
  requestId: string;
  observedSequence: number;
  expectedBuffer: BufferVersion | null; // PDF 为 null
  capturedDiskRevision: string;
}
```

diskRevision 为原生不透明版本，至少覆盖文件身份/元数据/内容摘要，不能用 TS `Fingerprint(size, modifiedMs)` 代替。candidate 在确认合法前不覆盖当前登记、缓冲区或可见产物；其基线/读 lease 归准备任务所有，失败必须释放。候选30s绝对有效期，绑定最多一份；text上限5MiB/PDF上限100MiB，PDF baseVersion为null，readToken必须指向不可变完整快照，不能沿用仅校验size/mtime的旧range lease。

提交前若有新 hint，先重核对候选是否仍为最新；hint 本身不证明内容变了。文件快照只承诺读取核验时刻的一致性，不能承诺用户看到时磁盘从不再写入；后续事件继续推动核对。

## 6. 统一提交屏障

图 D03-07：异步结果提交条件。

```mermaid
flowchart TD
    Result["读取或解析结果返回"] --> Active{"绑定和活动 epoch 仍一致"}
    Active -->|否| Release["释放候选 不改当前状态"]
    Active -->|是| Buffer{"缓冲版本未变且无组合输入"}
    Buffer -->|否| Recheck["保留输入 记录待核对"]
    Buffer -->|是| Save{"保存已确定且无在途预约"}
    Save -->|否| Wait["等待原保存结果并重新核对"]
    Save -->|是| Dirty{"存在未授权丢弃的草稿"}
    Dirty -->|是| Conflict["保留编辑基线 标记外部更新"]
    Dirty -->|否| Disk{"候选磁盘版本核对通过"}
    Disk -->|否| Recheck
    Disk -->|是| Commit["同步提交缓冲和状态 再提交同版本预览"]
```

复用 `BufferStore.captureVersion/matches/prepareFromDisk/commitLifecycle`，不以 `buffers.open()` 重建已有文档。已有 `TextSession.prepareReload/releasePrepared/replaced` 的基线责任继续保留；新增可取消准备和带 guard 的内部方法，不能从外部协调器绕开私有串行通道直接提交。

同一 JS 同步临界段先验证、再交换状态并发布。异步原生登记可能先完成，若此时 buffer 已变化必须保留草稿并 adopt 合法新登记但不推进编辑基线；后续 save 仍冲突，绝不把跨进程提交声称为无中断的单一事务。具体见 [05](05-file-watch-and-reload.md)。

## 7. 错误、事件与资源归属

现有 ReaderError scope 限 document/resource/diagram/session；本版设置/迁移诊断先归 session，监视归 document，不暗增未被 native client 接受的新 scope。新增错误码建议：SETTINGS_REVISION、SETTINGS_WRITE_FAILED、SETTINGS_VERSION、MIGRATION_INCOMPLETE、WATCH_UNAVAILABLE、PROBE_STALE；所有用户文案通过 messageKey/参数本地化。

每个新句柄必须有 acquire/transfer/release 三项记录。prepared baseline 仅成功交换后归 TextSession；未知保存结果的预约不能在 finally 释放。旧 generation 不得发布 outline/currentHeading/诊断到新文档；释放可重复，晚到分配自行清理。

## 8. 契约冻结检查点

T03-002 通过独立契约模块与对照fixture冻结新增 DTO、命令白名单、设置 schema 和调用方迁移清单；T03-024/027 进一步冻结探测租约/原子替换保存协议。Rust/TS fixture 对照测试涵盖未知枚举、非法 revision、错误绑定、重复 operationId 和晚到响应。文件改名或类型字段调整同时更新本文和全部调用方。

## 9. M03-0补充与已知基线限制

采用/释放/transfer的operationId、候选30s TTL、回执5min保留、重复请求冲突、terminal查询及owner恢复详见 m03-0-contracts（历史开发记录已归档）。命令表是后续目标白名单；本轮没有向Tauri注册新命令/权限。TS/Rust均拒绝未知字段/枚举、不安全整数/UUID、无效设置比例与错误绑定。

已复现两项现有产品限制：PDF range在相同size/恢复mtime后接受新字节，可能跨range拼版本；`transfer_text_baseline`成功后同请求重试返回BASE_EXPIRED。对应 `tests/m03-0/native-baseline.rs`，通过仅表示重现。T03-025/028实现不可变PDF快照；T03-025/027实现采用/transfer幂等回执及结果查询，T03-029验证实际FS和丢ACK整链。
