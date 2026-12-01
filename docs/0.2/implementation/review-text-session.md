# TextSession 生命周期独立审查

日期：2026-12-01（Asia/Shanghai）。限定 `TextSession`、其相关基线/资源生命周期与定向测试。仅写本报告和 [专属附件](./review-text-session-attachments/)，未改生产代码。

**RV02-TEXT-001/002 均已独立复查 closed。** 最终源指纹 `91c809ea…` 的 14 项定向测试、正确预期探针和 lint 通过，详见末节。以下原发现与指纹/证据保留，不覆盖旧样本。

| 被测对象 | 本次复现 SHA-256 |
| --- | --- |
| `src/app/text-session.ts` | `733f5759437b67aab6c80424485c476b3100a4846bf07c762a5c52517e9d98b5` |
| `tests/save/text-session.test.ts` | `4658cb31eddec8b3ad30c03270db16ec84b6edb67ed3dc656dcba308c6d31213` |
| `src/editor/buffers.ts` | `f7e830d4cbe03a887bafe4b6da48f75286208cea2ea12aa8988edb33afd7ad57` |
| 原生基线清理契约 `text_read.rs` | `efb80b6ba5422d68f0d56033a27d9d71b44d664f12f71c8f99c92655f7e28961` |

[复现探针](./review-text-session-attachments/text_session_probe.ts) / [原始输出](./review-text-session-attachments/text-session-probe.txt)。使用真实 TextSession/BufferStore，与明确模拟当前原生 owner 规则的纯内存基线表；不是实际 IPC 或 Rust 文件测试。所有参与指纹在本次执行内部前后相同，原始输出记录完整依赖指纹。

## RV02-TEXT-001 — P2：淘汰未服从文档 lane，打断在途 ensure/adopt

- 状态：**closed（2026-12-01 独立复查）**；以下是原始发现，修复记录见末节。
- 位置：`src/app/text-session.ts:43` 在已有缓冲区分支 await adopt 后无 buffer 存在性保护；第 58–63 行持有 owner 引用等待 transfer ACK；第 119–124 行 evictClean 同步绕过 lanes，也未排除其中的文档。
- 步骤：ensure A 建立 clean buffer 和 base-1/r1；重新登记为 r2，调用 ensure(A,r2)；让 native transfer 实际完成（base-1 已属 r2），延迟其 Promise ACK；此时调用 `evictClean([],0)`，随后释放 transfer ACK。
- 实际：淘汰删除 A buffer 和 baselines 项；清理仍使用旧 r1，当前原生按精确 owner 规则对已转移的 r2 基线做 no-op；之后 ensure 正常 resolve，但 `buffers.has('a')===false`，原生 base-1/r2 仍保留且 TextSession 已无所有者记录。
- 预期：ensure 完成时缓冲区应仍可用；正在读取/转移/保存/对账的文档应被 pin 或排除于淘汰，或淘汰进入同一 lane。不能通过要求每个外部调用方猜测内部在途 ID 来保证此类所有权操作安全。
- 影响：激活/绑定后续步骤可能遇 UNKNOWN_BUFFER，已转移基线成为孤立保留项。此样本不含保存、query、后台 commit，不是 M2B 正在处理的过期 save owner 问题；没有声称 dirty 正文丢失。
- 建议：evictClean 排除文档 lane 中的所有在途/已排队工作，或执行持有/串行化；对在途 ensure 成功条件做一致性检查。完成后可再按当前状态执行 deferred eviction，确保最终 release 使用已确认 owner。
- 复查要求：transfer 已提交但 ACK 未回、读取尚未返回、排队 save/reconcile 等情况下不得提前淘汰；结束后正常可淘汰且准确释放一次，不阻塞其他文档。

## RV02-TEXT-002 — P3：统计淘汰候选时覆盖真实 LRU

- 状态：**closed（2026-12-01 独立复查）**；以下是原始发现，修复记录见末节。
- 位置：`src/app/text-session.ts:120` 使用 `buffers.get(id).dirty` 统计候选；BufferStore.get 会增加 used 序号。随后第 122 行才按 used 执行 evictClean。
- 步骤：依次 ensure clean A/B/C/D/E，最后显式访问 A（应为最近访问）；调用 `evictClean([],3)`。
- 实际：候选扫描按 Map 插入顺序 get 全部条目，A 又被设为最旧，最后剩 C/D/E，最近用过的 A 被淘汰；正确 LRU 应先淘汰 B/C，保留 A/D/E。
- 影响：回到最近访问文档会多读盘/重新建立编辑器状态，违反设计 [03 编辑与缓冲区](./03-editor-and-buffer.md) 第 111 行的 clean 后台优先 LRU 规则。无已确认未保存数据丢失，因此按 P3 记录。
- 建议：以无访问副作用的元数据/listDirty/peek 统计数量；候选枚举不能修改底层 LRU 时钟。加入最近访问顺序与插入顺序不同的回归。

## 已知后端契约与通过边界

审查开始时口头契约为 release 需要最新 registration；M2B 随后已修改实际实现：**release 只接受精确基线当前 owner，允许旧 registration 的原 owner 清理未转移基线；对已转移给新 owner 的旧 cleanup 是 no-op。transfer 仍要求当前 registration。** 本探针按这个新实现重跑：prepared reload 在新登记后取消、迟到初始 load 被 supersede 的 cleanup 均通过，未把旧契约造成的失败报成 TextSession 缺陷。

其他已验证控制组：重复登记仅转移原基线，保留 dirty 文本/EditorState/历史、不重读磁盘；重复 releasePrepared 只释放一次；成功 replaced 后只释放旧基线，closed 释放已采用基线。初始测试中保存成功后新 base 再转移的样本独立通过。[8 项定向测试输出](./review-text-session-attachments/text-session-unit.txt)。

```sh
node_modules/.bin/tsx docs/0.2/implementation/review-text-session-attachments/text_session_probe.ts
node_modules/.bin/vitest run tests/save/text-session.test.ts --environment node
node_modules/.bin/eslint src/app/text-session.ts tests/save/text-session.test.ts
```

`reconcile` 已进入 TextSession 的同文档 lane，`cancelSave` 直接向既有 actor 标记取消；本轮没有通过外部直接调用 `.saves.reconcile/confirmByDisk` 制造模块调用方不支持的用法。尚未集成部分、M2B 正在冻结的旧 attempt 终态 query/abort 契约，均不按缺失功能另开问题。

## 新增文本资源 scope 的同轮检查

只读检查 `src/app/text-resource-source.ts`（SHA-256 `ea408ab9d009ee0095f419c2478e7db9219ef9b83f21693f6aa2474250e28e5c`）与 `tests/save/text-resources.test.ts`（`e7c2e8af9d18366a6ca54e3e732ab05769c99e7f8bcdc12d49a8ed45e510d749`），未确认新增缺陷。

- 独立 native scope 与内容读取分开；dispose Promise 只创建一次，先释放子资源，再以 finally 关闭 native token；重复 dispose 不重复关闭。
- open 返回前取消、迟到返回、错误 document/generation 的路径会关闭已返回 scope；缺少 registration 在请求前拒绝。成功返回后的预览销毁与 dispose 仍由调用方负责，未以尚未接入的调用流程缺失开问题。
- 两模块相关测试本 chat 独立 **12/12 passed**（8 项 TextSession、4 项资源 scope；[原始输出](./review-text-session-attachments/text-session-resources-unit.txt)），四个源/测试文件定向 ESLint exit 0。两处 TextSession 缺陷未被这 12 项覆盖，仍以独立复现为准。

原报告交付时 TextSession 为上表 `733f5759…` 指纹，两个问题 open，原探针/日志保留。后续实际修复复查记录如下；代码问题关闭不等于完整 M2 数据保护或真实资源/IPC 集成验收。

## 修复后独立复查：001/002 closed

最终审定指纹：

| 对象 | SHA-256 |
| --- | --- |
| `src/app/text-session.ts` | `91c809ea421ac11760c621a2f1cf915dd74b0cb1763ba8ce3c8385a9502360a8` |
| `tests/save/text-session.test.ts` | `2481a268154d3b3a6b119d5a24c6203e87fd82ddad65ffb599418f46e864e58e` |
| `src/editor/buffers.ts` | `f7e830d4cbe03a887bafe4b6da48f75286208cea2ea12aa8988edb33afd7ad57` |

**001 closed**：`evictClean` 将显式 exclude 与 `lanes.keys()` 合并，排除所有同文档在途/已排队操作。独立原交错按正确预期运行：native 已转移 base-1 到 r2、ACK 仍悬挂时，淘汰不会删除缓冲区、不发 release；ACK 后 ensure 正常返回且 buffer 仍在；完成后的再次淘汰准确用 r2 释放 base-1，恰一次且不遗留原生基线。

**002 closed**：候选计数改用 `listDirty/list`，不再调用访问有副作用的 get；按实际访问顺序保留 A/D/E、准确释放 B/C。修复过程中本 chat 曾独立运行第一版（`78ea5376…`），实际 **13/14**，最后一个已完成 ensure 的 lane 多存活一个 microtask，造成只淘汰一项（A/C/D/E）。该失败 [原始输出](./review-text-session-attachments/text-session-fixed-unit.txt) 保留；最终版将 lane 条件清理放到返回 Promise 的 finally，保证 await ensure 结束即不再把已完成工作视为在途，同时保留 tracked 身份判断、不误删新 lane。该最终版本已消除多留一项的问题。

[正确预期复查探针](./review-text-session-attachments/text_session_recheck.ts) exit 0，执行原 transfer/LRU 样本及重复登记、候选释放、superseded load、replaced/closed 控制组；运行前后所有依赖指纹一致（[最终输出](./review-text-session-attachments/text-session-final-recheck.txt)）。探针使用当前精确基线 owner 的模拟原生表；不把它描述成真实 IPC 验收。

另独立执行 TextSession 10 项 + text resources 4 项，**14/14 passed**（[最终测试输出](./review-text-session-attachments/text-session-final-unit.txt)），四个源/测试文件定向 ESLint exit 0。资源 source 本轮无已确认新缺陷。

```sh
node_modules/.bin/tsx docs/0.2/implementation/review-text-session-attachments/text_session_recheck.ts
node_modules/.bin/vitest run tests/save/text-session.test.ts tests/save/text-resources.test.ts --environment node
node_modules/.bin/eslint src/app/text-session.ts src/app/text-resource-source.ts tests/save/text-session.test.ts tests/save/text-resources.test.ts
```

两个已登记问题已关闭；原始、失败修复中间版和最终通过证据均保留。后续产品集成、真实 native 读写/取消、所有权恢复与容量验收仍须另行验证，未据此声明完整 M2 完成。
