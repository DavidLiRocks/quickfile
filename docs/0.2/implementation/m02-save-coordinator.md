# 保存协调模块实施检查点

2026-12-01，调度在 `src/app/save-coordinator.ts` 实施独立保存业务模块，供 M02-2 产品接入。当前不触碰 Controller、工具栏或原生权限，不代表用户已能在产品界面保存。

## 实际行为

- 按 documentId 串行提交源文；同一文档重复保存合并为“前次确认后如仍dirty，再保存最新快照”，不同文档互不阻塞。
- 捕获 SaveSnapshot 后计算SHA-256，以1 MiB以内raw chunks调用typed TextNativeClient。pending进度、documentId/operationId、最终revision/hash/baseVersion均校验。
- 成功仅ACK捕获版本；保存期间输入保持dirty。冲突、确定失败或确定取消只释放捕获预约，不放弃当前正文。
- begin/commit回执丢失或15s请求超时先query；pending/unknown继续保留快照与预算预约，不自动重新写入。reconcile或cancel得到确定结果后才能解决。
- result已从原生缓存淘汰时，可用调用方新取得、已retain的授权读快照调用confirmByDisk；必须同文档、摘要及逐字节相同才推进读到的新基线。不同内容不假装保存完成，新读基线的生命周期仍归上层管理。
- 展示回调失败不改变已确认的磁盘状态；未知结果存在时禁止启动另一份保存。leave流程仍由后续接入者调用保存/确认并保护退出。

## 独立审查修复

原有11项测试后，独立审查探针发现两项需要修复的状态问题（问题编号以独立报告为准）：

1. 两次并发reconcile可能对同一快照重复ACK，或旧pending回调把已aborted/committed状态改回uncertain。现reconcile加入文档job；Attempt缓存确定终态，重复确认幂等；取消挂起查询可通过已知token取得确定结果，迟到query不能覆盖终态或删掉新保存job。
2. operationId工厂在capture之后抛错会漏掉预约清理。现binding/opId及校验全部先于capture；准备阶段错误返回受控failed，不留下预约。

confirmByDisk不得穿过正在运行的对账/保存job同步ACK。新增回归分别覆盖双查询、abort后新保存与旧pending交错、准备工厂失败、磁盘确认与query竞争；当前15项定向测试与定向lint通过，独立复查尚待记录。

## 对接约束与待集成

SaveCoordinator当前依赖真实BufferStore及受限SaveClient接口；构造时提供捕获文档的bindingFor和结果展示回调。成功结果应触发会话指纹/dirty UI更新，不重新读盘或重新挂载编辑器。对未知保存先reconcile；必要的授权重读由上层显式安排，不可在结果未知时无条件releaseSave。

普通切换/固定/排序不取消保存，不使用完成时的全局active作为目标。关闭/重载/退出由LeaveCoordinator等待结果并重新检查dirty；明确重选/登记所有权转移时，上层还需按原生基线契约转交授权。真实磁盘、权限、CSP、产品按钮与退出集成属于后续实施验收。
