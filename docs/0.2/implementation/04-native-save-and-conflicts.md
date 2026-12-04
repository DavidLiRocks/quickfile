# 04 原生文件接口、保存事务与冲突

对齐日期：2026-12-02。正式实现为 `src/native/text-client.ts`、`src/app/save-coordinator.ts`、`src-tauri/src/text_read.rs`、`src-tauri/src/save.rs`。

## 1. 文件与资源边界

现有 Broker 的登记包含规范化路径、目录 capability、最终文件名、fileRef 和 registrationId；读取租约同时持有文件、资源根、链接和资源计数。0.2 保留身份与目录边界，已实现文本读取与保存服务，并解耦“源文件读取”与“预览附属资源”。

文本读取必须把返回的原始字节与同一版本的摘要绑定：原生在受限大小内读取到不可变暂存，做前后文件状态检查，计算 SHA-256，再返回元数据与基线。不能先散读文件、随后对另一个版本取摘要作为编辑基线。

资源作用域独立引用已登记文档所在目录；文本缓冲区无需长期占用原始读租约。原子保存废止旧内容租约后，当前预览读取同目录被动资源仍有合法作用域；不能因为保存重命名导致所有图片突然失效。

## 2. 已实现 IPC 契约

下表命令已在正式 handler/capability 中注册；变更时 TS、Rust、权限生成与测试替身须同批更新。保留现有 PDF 范围读取接口。

| 命令 | 输入 | 输出/职责 |
| --- | --- | --- |
| `begin_text_read` | documentId、registrationId、generation | readToken、字节数、可写性、baseVersion、摘要/元数据；暂存严格上限的同版本字节 |
| `read_document_bytes` | readToken、offset、length | 复用二进制响应；每段 ≤ 1 MiB；文本租约读不可变暂存 |
| `end_document_read` | readToken | 结束内容读取；释放原始字节暂存 |
| `open_document_resources` | documentId、registrationId、generation | resourceScopeToken；只授权当前登记目录内被动资源与受限链接 |
| `close_document_resources` | resourceScopeToken | 释放作用域及其资源/链接 token |
| `begin_document_save` | SaveBeginRequest | saveToken；建立每文件保存事务，校验类型、所有权、容量和基线有效性 |
| `write_document_save_chunk` | saveToken、offset、二进制内容 | 确认连续写入位置，限制总量与单段大小 |
| `commit_document_save` | saveToken | SaveResult；复核磁盘、flush、原子替换并更新登记与基线 |
| `abort_document_save` | saveToken | 清理尚未提交的暂存；已提交则返回确定结果，不能撤回磁盘变更 |
| `get_document_save_result` | saveOperationId、documentId、registrationId | 完整 SaveResult 状态；用于 IPC 中断后的确认 |

```ts
interface SaveBeginRequest {
  documentId: string;
  registrationId: string;
  saveOperationId: string;
  bufferRevision: number;
  baseVersion: string;
  byteLength: number;
  sha256: string;
  overwriteConflictToken: string | null;
}

// SaveResult 的判别状态；完整字段见 src/native/text-client.ts。
// 每项都包含 documentId / saveOperationId。
type SaveStatus = 'pending' | 'committed' | 'conflict' | 'failed' | 'aborted' | 'unknown';
// pending: saveToken / receivedBytes
// committed: bufferRevision / baseVersion / sha256 / durabilityWarning
// conflict: conflictToken / disk；failed: ReaderError
```

SaveSnapshot 的 baseVersion 必须来自最近读取/保存的精确磁盘基线。重复打开同路径时新登记的元数据不能替换 dirty 缓冲区的该基线；同 ID 的登记所有权更新需显式转移基线授权，不能让前端任意指定路径。

二进制分块通过 Tauri raw request body 与固定元数据头或经验证的二进制 envelope 传入；不使用 JSON 数字数组或整份 base64。`createTextNativeClient` 提供 beginSave/writeSaveChunk/commitSave/abortSave/querySave；`SaveCoordinator` 编排快照、摘要、分块与结果确认，UI 不直接编排上传。

资源迁移同时更新 `resolve_resource` 及链接登记/gesture/打开命令，使文本链路使用 resourceScopeToken。PDF 保留现有 readToken 调用兼容包装，原生内部统一检查对应资源作用域；`read_resource_bytes` 仍使用已解析的 resourceToken。前端 ResourceScope 负责包装差异，不把新 scopeToken 冒充旧内容租约。

## 3. 文件基线与权限

原生 baseVersion 关联 `{documentId, registration owner, canonical target, file identity, size, mtime, sha256}`，为不透明随机 token；内容摘要保证同大小/mtime 变更仍可发现。该 token 不持久化，不授权保存别的文件。

每次保存检查：

1. 登记仍存在且所有权有效；类型属于可编辑矩阵，不接受 PDF、资源文件、任意路径或 iframe 发起的请求。
2. 目录 capability 对应已登记的原父目录；最终组件不跟随新符号链接，目标仍为原文件身份的普通文件。
3. 原文件具备修改意图所需的写权限，父目录允许安全暂存与替换；不能仅因父目录可写就绕过原文件只读权限。
4. UTF-8/BOM、二进制标记、实际 byteLength、行数、摘要与声明一致；拒绝超量、乱序、重复偏移、截断或不同内容复用同 operationId。
5. 保存前与替换前复核真实路径、身份与当前内容。目标消失、变目录、换成不同文件或权限失效时中止，不静默重建。

初始 writable 是基于文件及父目录的能力探测结果，不是永久承诺；写盘时始终重新验证。原生 API 内部独立检查文本格式，不依赖前端按钮状态。

## 4. 保存时序与提交点

```mermaid
sequenceDiagram
    participant C as SaveCoordinator
    participant B as BufferStore
    participant N as SaveService
    participant F as 文件系统
    C->>B: 捕获版本 r 的完整字节
    C->>N: begin(baseVersion, r, size, hash)
    N->>F: 同目录独占创建随机临时文件
    N-->>C: saveToken
    C->>N: 按 offset 分块上传
    Note over B: 用户可继续输入，形成 r+1
    C->>N: commit(saveToken)
    N->>F: 复核身份/内容/权限并刷新临时文件
    alt 基线冲突
        N-->>C: conflict + 单次覆盖 token
        C-->>B: 保留缓冲区与 dirty
    else 允许提交
        N->>F: 同目录原子替换（提交点）
        N->>N: 更新登记身份、基线与结果记录
        N-->>C: committed(r, newBaseVersion)
        C->>B: 确认 r；r+1 若不同则继续 dirty
    end
```

临时文件以独占创建、最小必要权限写入；提交前复制目标必须保留的权限、ACL、平台扩展属性。macOS 元数据保留使用实际 API 原型验证，失败不得把它当作普通文本保存成功。保持目标所有者策略，不扩大访问权限。

刷新暂存数据后原子 rename/replace，同目录不跨文件系统。rename 成功是内容提交点；随后目录刷新或结果回传失败不能声称“文件未写入”。返回 committed 加明确耐久性警告或进入结果确认流程，而不是盲目重试覆盖。严格持久化能力及文件系统限制记录在原生验证报告。

源文保存原子替换会改变底层 file identity，但 documentId（规范化路径身份）不变；新身份由本次可信提交登记。旧内容读租约失效，独立资源作用域继续按目录边界工作。

## 5. 原生事务状态与清理

```mermaid
stateDiagram-v2
    [*] --> Receiving: begin
    Receiving --> Receiving: 顺序 chunk
    Receiving --> Validating: commit
    Validating --> Conflict: 内容基线变化
    Validating --> Failed: 身份/权限/内容校验失败
    Validating --> Committing: 校验通过
    Committing --> Committed: 原子替换成功
    Committing --> Failed: 替换前失败
    Receiving --> Aborted: 取消或过期
    Conflict --> [*]: 清理暂存，等待新覆盖事务
    Failed --> [*]: 清理暂存，记录结果
    Aborted --> [*]: 清理暂存
    Committed --> [*]: 保留轻量结果供确认
```

- 每个文档同一时刻一个保存事务。使用独立文件锁/互斥串行化自己的提交，不持全局 broker mutex 做磁盘 I/O，避免保存大文本阻塞 PDF/其他文档读取。
- 暂存 token 初始空闲过期 60 s，随合法 chunk/提交续期；界面切换不会取消已经提交的保存。取消只能在提交点前生效。
- operationId 重试幂等：相同请求返回原事务/结果，不重复创建多个替换；同 ID 不同摘要/版本拒绝。
- 初始保留最多 64 个终态结果、15 分钟 TTL；pending 不因结果缓存淘汰而丢失。UI 未确认结果时先查询，unknown 时重新读取当前文件摘要与该 SaveSnapshot 核对后再决定，不能直接把 dirty 清掉。
- 应用崩溃后只清理具有本应用标记且归属已确认的遗留暂存文件，不扫描删除用户目录的其他临时文件；无可靠归属则留待明确清理。草稿崩溃恢复仍不在本版本范围内。

## 6. 冲突与错误恢复

当前内容与 baseVersion 的摘要不同，且仍是可确认的原文件身份时，返回冲突摘要及一次性 conflictToken。用户可取消、重新加载并放弃当前修改，或明确覆盖本次磁盘版本。token 绑定具体 documentId、磁盘摘要/身份、预期原基线及有效期；提交覆盖前若磁盘再次变化，返回新冲突，不延续旧授权。

外部工具原子替换成不同身份、路径被重定向、文件丢失等按 FILE_REPLACED / FILE_MISSING / FILE_FORBIDDEN 处理；不把普通覆盖授权扩展为写入任意新目标。需要重选/重载时仍保留草稿，经过离开保护后再变更基线。

| 情况 | UI 与状态处理 |
| --- | --- |
| 读取失败或不支持编码 | 不建立可编辑缓冲区，给恢复动作；其他已打开文档继续可用 |
| 保存冲突 | 浮层/对话框说明磁盘与编辑基线；默认保留修改，不自动覆盖 |
| 写满/权限/暂存/替换失败 | 即时简短反馈 + 诊断；缓冲区/撤销完整，离开流程停止 |
| IPC 超时、取消与提交竞态 | 标记结果确认中，查询 operationId；确定结果前不释放缓冲区 |
| 明确重载失败 | 旧文本继续可编辑，不先清空再尝试读取 |
| 提交后资源或预览失败 | 磁盘保存结果保持 committed，单独报告预览/资源问题 |

ReaderError 继续使用受控 code 与可访问文案；冲突 token/结果摘要通过类型化结果返回，不能被现有 `nativeFailure()` 归一化时丢掉。错误 detail 仅加入白名单字段，不把任意异常栈或私有路径写入默认日志。

## 7. 验证点与剩余边界

主要覆盖 AC02-35–40、48、51。Rust 测试注入校验前/暂存中/替换前失败、相同大小/mtime 的外部修改、文件身份/符号链接变化、重复提交与取消竞态。安装产物验证实际权限、元数据、BOM/EOL、磁盘满或可控写失败、保存后重载与资源继续可读。

通用文件系统没有跨应用的比较并替换事务；本设计缩小外部同时写入的窗口并明确检测边界，不宣称完全消除任意外部程序的竞争写入。原生实施报告（历史开发记录已归档）记录该边界及平台原子替换行为，不能用应用内互斥冒充跨应用锁。

## 8. 其他相关原生能力

`retain_text_baseline` / `release_text_baseline` / `transfer_text_baseline` 管理跨读取与登记更新的基线所有权。`create_html_preview` / `close_html_preview` 与 `ff-html` 协议提供有限本地脚本网页预览；`reveal_document` 仅接受当前文档身份与 registrationId，由原生执行 Finder 定位。它们不接受 iframe 直接 IPC 或任意前端路径。HTML 分支和主动文档链接边界见 [05](./05-preview-formatters-and-search.md) 与 [07](./07-system-open-and-fullscreen.md)。
