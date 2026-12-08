# 02 状态、存储与接口契约

## 1. 持久化与升级兼容

0.3.1 的 `AppSettingsV1` 会校验字段集合。直接向 `settings-v1.json` 写新字段会影响回退。更新偏好由现有 Rust SettingsStore 管理单独的 `update-preferences-v1.json`，复用私有目录、文件锁、完整校验、条件写入与临时文件原子发布机制。通用设置页组合两个设置快照。缺少更新偏好文件时返回 `revision: 0, autoUpdate: true`。读取损坏或未来版本时暂停自动安装，通过设置反馈提供重读或明确重置。 [现有设置规格](../../specs/0.3/settings.md)

| 存储对象 | 结构与写入 |
| --- | --- |
| `update-preferences-v1.json` | `schemaVersion: 1`、`revision`、`autoUpdate`。保存请求携带 `expectedRevision` 与 `operationId`。不确定提交先重读 |
| `association-history-v1.json` | 按 UTType 保存上一个已确认的外部 handler 标识和必要的本机 URL 定位信息。系统请求待回读时保存精简意图和先前 handler，供重启后仅回读归并 |
| 更新安装记录 | 安装器持有单笔事务，记录目标、旧/新应用身份、阶段和恢复路径。临界区收到的 Finder 打开意图附在私有的短期接力记录中 |
| 会话 | 沿用 SessionSnapshot v2 的文档、顺序、布局和阅读位置。查询、应用版本提示、grep PID、阅读租约及下载进度为运行态 |
| `window-frame-v1.json` | macOS 主窗口外框的 `x`、`y`、`width`、`height`，单位为 AppKit 逻辑点。正常退出时原子发布。缺失或无效时使用首开布局 |
| `recent-generated-directory.json` | 保存多个目录的 ID、规范路径及文件系统身份，兼容早期单目录格式。文件候选 ID 与扫描结果仅在当前运行中使用 |

0.3.1 首次绑定记录只说明历史尝试，当前默认应用一律从 macOS 读取。更新下载候选和自动检查节流在运行期保留。未开始安装的包在应用终止后可清理，下次启动重新检查。

## 2. 跨边界调用

更新偏好命令已实现，准确形状和重试行为见[设置框架交接](settings-foundation.md)。其余为建议命令名，实施时同步 Rust 注册、Tauri ACL、TypeScript 客户端和契约夹具。主窗口专用命令校验窗口身份，设置页的候选标识与搜索租约均由 Rust 签发。

| 命令或事件 | 请求 | 应答与归属 |
| --- | --- | --- |
| `read_update_state` / `quickfile:update-state` | 主窗口订阅及重读 | 单调 `stateRevision`，已安装 `currentVersion`、候选版本、来源、进度和错误。先订阅再重读，用修订号消解乱序 |
| `check_app_update` | `operationId` | 复用当前检查。按版本与目标平台返回候选的本地 ID |
| `download_app_update` | `candidateId`、`operationId` | 请求进入单一下载任务。用户发起后归为手动，同一下载可从自动转为手动 |
| `read_update_preferences` | 无 | 返回已确认的 `schemaVersion`、`revision`、`autoUpdate`，或结构化读取错误 |
| `write_update_preferences` | `{ request: { expectedRevision, operationId, autoUpdate } }` | 返回同形状的已确认设置，或结构化拒绝。写入入口由更新协调器接入自动任务代次 |
| `request_update_restart` | `candidateId`、`operationId` | 核对已校验候选并发出 CloseGate 请求。返回关闭请求 ID |
| `list_file_associations` | `refreshId` | 返回平台生成的类型行、当前 handler、影响范围和可用操作 |
| `list_association_handlers` | `rowId`、`catalogRevision` | 返回能打开该 UTType 的系统应用及短期 `handlerId`，标记已安装的 QuickFile 和当前默认应用，每项绑定本次枚举版本 |
| `set_file_association` | `operationId`、`rowId`、`catalogRevision`、`expectedHandler`、`target` | 回读报告关联状态。目标为 QuickFile、先前 handler 或本次候选 ID |
| `start_list_search` / 搜索 Channel | `requestId`、关键词、目标总数和首批文档身份 | 启动查询。Channel 发送目标分段请求、结果、PDF 任务、文本队列终态和查询终态 |
| `append_list_search_targets` | 查询 ID、所请求的偏移和文档身份 | 只接受当前查询请求的一个分段，每段最多 8,192 项 |
| `read_list_search_pdf` / `push_list_search_pdf_text` | 查询 ID、PDF lease、范围或提取批次 | 对照原生任务及文档所有权。限制范围与批次大小，回传匹配或继续处理 |
| `finish_list_search_pdf` / `cancel_list_search` | 查询 ID，PDF 完成状态或取消意图 | 释放对应的任务、租约与子进程。取消可重放 |
| `finish_close` | 既有请求 ID 和退出意图。扩展应答携带完成结果 | 核对关闭请求及设置/会话准备结果。安装许可只在原生 CloseGate 内生成 |
| `list_recent_generated_directories` / `add_recent_generated_directory` / `delete_recent_generated_directory` | 列出目录，打开原生目录选择器，或提交已登记目录 ID | 返回持久化的目录列表，取消选择返回空值。配置变化使旧候选失效 |
| `list_recent_generated` / `open_recent_generated` / `open_document_path` | 读取扫描结果、提交本轮候选 ID、或提交绝对路径或本地文件 URL | 列表返回目录、文件和部分结果标记。打开通过原生命令验证并返回批量登记进度 |

应用更新相关命令以候选 ID 定位进程内的对象。文件关联的 `rowId`、`handlerId` 只可指向系统已枚举的项目。搜索命令通过文档标识访问 Broker 持有的路径和只读授权。渲染器不得提交可替换的更新源、校验密钥、安装位置、可执行命令或额外文件路径。

## 3. 搜索请求与事件形状

```ts
type SearchTarget = { documentId: string; registrationId?: string }

interface StartListSearch {
  requestId: number
  terms: readonly string[]
  targetCount: number
  targets: readonly SearchTarget[]
}

interface AppendListSearchTargets {
  requestId: number
  offset: number
  targets: readonly SearchTarget[]
}

type SearchOutcome = { documentId: string } & (
  | { status: 'matched'; source: 'path' | 'content' }
  | { status: 'unmatched' }
  | { status: 'incomplete'; reason: string }
)

type SearchEvent = { requestId: number; seq: number } & (
  | { type: 'targetsNeeded'; offset: number }
  | { type: 'results'; rows: SearchOutcome[] }
  | { type: 'pdf'; documentId: string; leaseId: string; sizeBytes: number }
  | { type: 'textFinished' }
  | { type: 'finished' }
)
```

活文档要求 `registrationId` 与 Broker 当前所有者一致。仅路径项要求 Broker 中确有会话恢复预留项，该分支只读元数据。事件按请求 ID 和递增序号归并，每个原生请求对每目标最多发布一个最终结果。列表成员或登记身份改变后整批旧结果失效。全量已完成时，保存或外部更新可用新请求仅查询受影响目标，结果在相同 UI 查询代次内替换这些条目的旧状态。全量进行中改动时，可按最新范围重启。终态对应当前原生请求，部分结果由各目标状态汇总。所有目标段沿用同一请求 ID。原生逐段请求并扫描路径，收齐后让正文文本池和单 PDF 队列分别推进。

## 4. 幂等、回读和错误

| 场景 | 规则 |
| --- | --- |
| 写设置或绑定应答丢失 | 相同操作 ID 与参数返回已有进度、回读或已知结果。同 ID 不同参数拒绝。未确认绑定回读当前系统值 |
| 关闭、重启或取消重复提交 | 相同关闭请求只消耗一次，取消和安装提交以同一个原生门控状态排序。已取消请求不能授予安装 |
| 订阅或搜索状态过期 | 旧 `stateRevision` 与旧搜索请求不得覆盖新状态。窗口销毁撤销当前的搜索 Channel 和 PDF 租约 |
| 系统或 IO 错误 | 复用稳定错误码与本地化 `messageKey`，详情可携带可重试性或受影响数量。应用可显示本地路径供识别，诊断与发布证据不写原文、查询词或完整私有路径 |

建议错误码按操作归属定义，如 `UPDATE_SIGNATURE_INVALID`、`UPDATE_DESTINATION_READONLY`、`ASSOCIATION_OUTDATED`、`ASSOCIATION_PENDING_READBACK`、`LIST_SEARCH_PARTIAL`。技术详情和界面状态分开，用户关闭设置或提示后仍可从菜单或下次打开界面取到最新状态。
