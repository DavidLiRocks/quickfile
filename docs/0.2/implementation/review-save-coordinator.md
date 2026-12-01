# 保存协调器独立审查

日期：2026-12-01（Asia/Shanghai）。范围仅 `src/app/save-coordinator.ts`、相关测试及 BufferStore/TextNativeClient 契约；尚未产品集成的能力不作缺陷。未修改生产代码。

**当前 RV02-SAVE-001/002 均已独立复验 closed。** 修复版 15/15 定向测试、14 个独立正确预期场景与定向 ESLint 通过。新指纹及逐项复查结果见末节；以下原发现、原始源码与输出保留为历史证据，不覆盖旧复现。

| 审查对象 | 原始 SHA-256 |
| --- | --- |
| `src/app/save-coordinator.ts` | `bfcfd73894b5a45cfcfaf8a7b941b993334e865fd22bd04fe7ca696935e0223b` |
| `tests/save/coordinator.test.ts` | `7e2a3a869673ddfcf53965d9ff646d12e98505169aac9ac3504b0c9a63a6653c` |
| 探针实际运行时 `src/editor/buffers.ts` | `5b8d0221938829e4aa7535f04fbfe1db56c68d3a766e39c56114625c519ae243` |
| `src/native/text-client.ts` | `86a51b87d290ac2a79718f73167f9b2a069ccf39cf808e340f9cbf4025eba85b` |

## RV02-SAVE-001 — P2：并发对账/取消使确定终态倒退并阻塞后续保存

- 状态：**closed（2026-12-01 独立复查）**；以下为原始发现，修复证据见末节。
- 原位置：`src/app/save-coordinator.ts:60–76` 的 cancel/reconcile 未登记到 jobs；`142–154` 的 finish/uncertain 无当前尝试校验、无终态幂等保护。
- 复现一：保存成功但 commit 响应丢失，query 返回 unknown，形成 unresolved；并发调用两次 reconcile，两个查询分别返回同一合法 committed。第一个 ACK 成功并清理 unresolved，第二个重复 ACK 抛 `INVALID_SAVE_ACK`，catch 再调用 uncertain，把旧尝试重新写入 unresolved。
- 实际：BufferStore 已 clean，但 `hasUncertainResult('a')` 重新为 true；再编辑并保存只得到 uncertain，没有第二次原生 begin。之后再查同一 committed 仍重复 ACK 失败，协调器无法自行恢复。
- 复现二：unresolved 状态启动 reconcile，暂缓 pending 回复；随后 cancel 得到确定 aborted，释放 capture；再让旧 pending 到达。旧回复重新写入 unresolved，此时预约已经释放（undo 回旧内容后 dirtyBudgetBytes=0）。
- 预期：同文档的 reconcile/cancel/磁盘确认服从同一协调机制；同 attempt 的终态单调、重复确认幂等。旧 pending/unknown/异常不可覆盖已经确定的 committed/aborted 或新 attempt；成功快照至多 ACK 一次。
- 影响：合法响应交错会永久阻塞后续保存，或让“uncertain 必须持有预约”的不变量失效。未确认此样本导致磁盘数据丢失，不将其夸大为已发生覆盖。
- 建议：把对账与取消也纳入每文档 actor；按 attempt/operationId 校验结果所有权，终态缓存或其他幂等机制防止重复 ACK；confirmByDisk 不应绕过正在执行的对账/取消。
- 修复复查必须覆盖：重复 committed、committed 后迟到 pending/unknown、aborted 后迟到 pending、query/cancel/confirmByDisk 交错，以及旧回复不能清理或复活新尝试。

## RV02-SAVE-002 — P2：准备阶段同步异常在捕获后泄漏预约

- 状态：**closed（2026-12-01 独立复查）**；以下为原始发现，修复证据见末节。
- 原位置：`src/app/save-coordinator.ts:96–98` 在 try 外依次构造 binding、captureSave、operationId；operationId 工厂抛错时尚未进入释放路径。
- 步骤：提供合法 options.operationId，但其调用抛 `Error('operation id unavailable')`；编辑文档后 save；捕获该 Promise 拒绝后 undo 回旧 clean 内容。
- 实际：未发出原生 begin，jobs 已结束、unresolved 也为空；但 dirtyBudgetBytes=3，releaseClean=false。保存快照只存在于中途失败的局部表达式，调用方拿不到它来 release；后续成功保存也不能释放这一遗留捕获。
- 预期：同步准备失败返回受控失败并无遗留 capture；既未开始原生 I/O，就不应留下结果未知的预约。
- 影响：正常 clean 回收和总草稿预算被无原生保存对应的预约永久占用；调用方不能通过 reconcile/cancel 清理。
- 建议：先生成/验证 binding 与 operationId，再捕获快照；准备流程全部放入明确异常边界。凡 capture 后、原生开始前失败，必须释放已建立的 capture；返回已定义的 failed 结果。
- 修复复查必须覆盖：bindingFor 与 operationId 同步抛错、hash 拒绝、取消在准备阶段到达、没有原生请求且可 undo/releaseClean；成功路径预约与 unknown 路径仍保持。

## 独立证据与通过边界

[原始探针源码](./review-m02-0-attachments/save_coordinator_probe.ts) / [原始输出](./review-m02-0-attachments/save-coordinator-probe.txt)。探针采用真实 BufferStore、SaveCoordinator、SHA-256，以及可控 native client Promise，所有源指纹在这次执行内部前后相同；调度随后修改原文件，不改变已记录原版本结论。

探针同时验证通过：重复保存串行捕获最新正文并推进基线；conflict/aborted 确定终态释放；pending/unknown 保留预约；lost begin 能查回 token 后取消；展示回调抛错不影响 committed；confirmByDisk 拒绝其他文档、不同摘要或不同字节，只接受精确匹配。原有 11 项测试独立通过。上述通过不覆盖实际原生 IPC、窗口离开保护或产品集成。

```sh
node_modules/.bin/tsx docs/0.2/implementation/review-m02-0-attachments/save_coordinator_probe.ts
node_modules/.bin/vitest run tests/save/coordinator.test.ts --environment node
node_modules/.bin/eslint src/app/save-coordinator.ts tests/save/coordinator.test.ts
```

原探针对缺陷的观察结果断言，修复后其缺陷断言应失效，不能直接把退出失败当作产品回归；修复复查须另用正确预期。原始源码与输出保留，后续在同 ID 下追加新指纹和复查状态，不新写重复问题或 M0 清单。

## 修复版独立复查（2026-12-01）

| 对象 | 本次审定 SHA-256 |
| --- | --- |
| `src/app/save-coordinator.ts` | `f8125bfb6b4c4413f0242bba35a18aba07ad6db04e761b5a14406aff1d98d908` |
| `tests/save/coordinator.test.ts` | `f80ef9e8b6a5421ea3af0a198e0316a5ff012c6ce13d80dd0dcdeaf29f49e7c6` |
| `src/editor/buffers.ts` | `a8884b937294d78acbb31f5fb84c7332905e7b8cc00b1b25421e89221b031c27` |
| `src/native/text-client.ts` | `86a51b87d290ac2a79718f73167f9b2a069ccf39cf808e340f9cbf4025eba85b` |

已检查实际修复代码：`save-coordinator.ts:61–79` 将 reconcile/cancel 接入文档 job；第 155–170 行在 Attempt 上缓存确定终态，旧回复/异常返回该终态而不重复 ACK、释放或写回 unresolved；第 196、207 行仅在仍持有同一 job 时清理，避免旧 query 删除新保存 job；第 83–87 行禁止磁盘确认穿过活动 job。第 102–110 行把 binding/operationId 工厂置于 capture 之前并捕获准备异常；第 141 行清理 hash 等捕获后准备失败。

[修复预期探针](./review-m02-0-attachments/save_coordinator_recheck.ts)独立使用实际 BufferStore、SaveCoordinator、SHA-256 和可控 IPC Promise，14 个场景全部通过（[完整输出](./review-m02-0-attachments/save-coordinator-recheck.txt)）：

- **001 原始样本**：两次同时 reconcile 只发出一次 query；两个调用均得到 committed；实测 ACK 计数为 1，后续编辑保存正常发起新 attempt。
- **001 迟到结果保护**：已确认 abort 后启动新保存并刻意让其停在 commit；再分别送回旧 pending、unknown、committed、query 异常。四种情况均返回旧 aborted、无旧 ACK、不复活 unresolved，新 job 仍保持 active，随后新保存成功。
- **001 反向交错**：query 先确认 committed，取消请求仍在途；再分别返回取消的 pending、unknown、committed、异常。四种情况均保持 committed，ACK 仍为 1，无状态倒退。
- **001 磁盘确认边界**：对账活动时即使字节完全匹配也不修改基线；对账返回 unknown 后预约仍在；闲置时不同字节继续拒绝，精确匹配才确认一次。
- **002 原始及相邻失败**：operationId 工厂抛错、bindingFor 工厂抛错、hash Promise 拒绝均返回 `failed/SAVE_PREPARE_FAILED`；无原生 begin，无 unresolved/job 残留，正文与 undo 保留；undo 后 dirtyBudgetBytes=0、releaseClean 成功。
- **002 取消边界**：hash 正在等待时 cancel，随后 hash 返回，保存与取消均确认 aborted；不开始原生 I/O，无 capture 泄漏。

另独立执行相关定向测试 **15/15 passed**（[输出](./review-m02-0-attachments/save-coordinator-fixed-unit.txt)），保存协调器与该测试文件的 ESLint exit 0。所有四个源/测试指纹在独立探针执行内部前后相同，最终再次核对一致；未运行无关全库或重做 M0。

```sh
node_modules/.bin/tsx docs/0.2/implementation/review-m02-0-attachments/save_coordinator_recheck.ts
node_modules/.bin/vitest run tests/save/coordinator.test.ts --environment node
node_modules/.bin/eslint src/app/save-coordinator.ts tests/save/coordinator.test.ts
```

本轮未确认修复引入新缺陷，两个原 ID 均关闭。结论仅针对上述指纹的协调器逻辑，尚未产品集成、真实原生 IPC、磁盘故障与退出流程仍须分别验证；不把本次问题闭环写成产品保存验收通过。
