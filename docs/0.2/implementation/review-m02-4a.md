# M02-4A 独立审查：系统打开与全屏协调

日期：2026-12-01。调度线程检查实际独立模块，未改生产代码。作者已经修复静态审查中指出的全屏setter失联与预览同步abort拒绝路径。新增确认的RV02-DESKTOP-001已修复并独立复验关闭；当前61项系统测试及7项独立恢复场景通过，原43项测试与缺陷证据保留。

## RV02-DESKTOP-001 — P2：打开队列ACK失联使唯一消费者永久等待

状态：**closed（2026-12-01独立复验）**。以下为原始发现：`src/app/system-open-coordinator.ts`的consume中直接await listPendingOpenEvents / ackOpenEvent，缺少有界请求及不确定ACK收敛。精确源指纹与原始结果见[探针输出](./review-m02-4a-attachments/open-ack-probe.json)。

使用真实SystemOpenCoordinator与可控IPC边界：[独立探针](./review-m02-4a-attachments/open_ack_probe.ts)先list E1/E2，caller实际接管E1，native实际移除E1后让ACK回复Promise永不完成，再投递E3及唤醒，随后pause/resume。

实际：仅接管D1，list次数始终1，start和resume均未完成，没有错误通知；native仍有E2/E3。新的唤醒与恢复都返回同一个被阻塞actor。源代码没有超时或可由绝对队列事实完成等待的路径，因此该受控失联不会自行恢复。当前测试的“ACK丢失”采用已拒绝Promise，覆盖不到此交错。

预期：原生list/ACK请求有界；ACK不确定时保留caller接管receipt，经新的完整ready-prefix list或幂等重试确认，不能重复accept或错误ACK false。错误可见并有重试/恢复路径；新唤醒/pause/resume不能永远依赖失联Promise。不能给caller的长对话框/组合等待随意加超时并误判为未接管。

复查须覆盖：ACK已应用但reply悬挂、ACK未应用且悬挂、迟到回复、list悬挂、有/无后续唤醒、暂停/销毁、接管最多一次与FIFO。原始探针按观察到的错误状态断言，修复后应另用正确预期，不将原断言失效当产品回归。

## 已执行与边界

`vitest run tests/system`实际43/43通过，[原始输出](./review-m02-4a-attachments/system-tests-original.txt)。源码检查全屏等待真实预览、四字段/目标校验、系统绝对状态、未知状态与退出恢复、listener先于恢复、最新登记集合及ACK receipt。上述不能代表真实NSWindow/Finder或产品Controller已接线验收。

全屏的失联reply样本目前属于作者新增的受控测试，已在本次43项中独立重跑；最终修复后的源码指纹及新增针对队列样本会在本页追加。本轮没有操作Tauri实例、系统文件关联、物理键盘/IME或发布候选性能。

## 修复后独立复验

系统打开list/ACK默认3秒有界等待，暂停/销毁取消本地等待且不伪造native取消。caller接管不套用原生请求timeout。ACK不确定后主动重读完整ready prefix：已消失的已接管head可确认ACK，仍在队首则只幂等重试ACK。最多两次不确定尝试后返回控制，保留receipt供后续drain/resume/wake；迟到真实ACK可结束重试等待并唤醒后续消费。没有重复accept或ACK false兜底。

最终SystemOpenCoordinator指纹`d7e7993f87b34d93943d3b4075db40fbaf7258086365caca408bbfd5c8a0bb00`，在[独立正确预期探针](./review-m02-4a-attachments/open_ack_recheck.ts)执行前后相同，[结果7/7](./review-m02-4a-attachments/open-ack-recheck.json)。实际使用12ms本地上限、真实timer，覆盖ACK已应用/未应用悬挂、无新wake主动收敛、list悬挂/重试、pause/resume、dispose、迟到ACK，以及caller长等待不被错误截断。

`vitest run tests/system`独立重跑5文件61/61通过，[输出](./review-m02-4a-attachments/system-tests-fixed.txt)；模块TypeScript与定向ESLint exit 0。修复闭环仅对应以上实际模块/样本，仍不代表真实系统或最终产品AC通过。
