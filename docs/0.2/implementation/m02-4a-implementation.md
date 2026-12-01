# M02-4A 独立前端协调模块交付

日期：2026-12-01（Asia/Shanghai），共享分支 `codex/0.2-experience`。先写 `m02-4a-contracts.md` 后实现；本线程仅写三个新增产品模块、`tests/system/**` 及本契约/报告。未改 Controller/main/shell/style/editor/renderers/Rust/package，未 commit/push/rebase，未撤销其他线程工作。

交付为 T04-01/03 的独立实现与可控交错验证，**不表示 M02-4 通过**。产品集成与正式 `.app` 验收仍由 root 完成。

## 交付接口

| 文件 | 行为 |
| --- | --- |
| `src/native/desktop-client.ts` | 默认 Tauri invoke/listen，可注入；typed list/ACK/get/set/fullscreen 与 open wake 监听。校验 payload、所有权字段、文档类型/语言、批次索引/顺序/容量、ReaderError、operationId；错误经 nativeFailure。 |
| `src/app/system-open-coordinator.ts` | listener 先安装，session gate 后 list；唯一 FIFO consumer；接管成功才 ACK true；显式安全放弃才 false；接管/ACK 失败保留，不假 ACK。pause/resume/dispose、ACK 丢回传、丢/合并唤醒、部分失败摘要、重复交付、序列回退保护。 |
| `src/app/fullscreen-coordinator.ts` | 注入 workspace，临时 preview-only、等待真实当前预览、NSWindow confirmed 后 active。最新意图、串行 setter/恢复、取消准备、revision 重验、切文档退出、系统绝对状态、一次 Escape、最新锚点、失败恢复/重试及 bounded IPC/query。 |
| `tests/system/**` | 初次 43 项，RV02-DESKTOP-001 修复后共 61 项；含可控 deferred Promise、fake timers 与一个真实计时器队列探针，另有 scoped tsconfig。 |

SystemOpenCoordinator 的 `OpenAcceptance` 提供 `navigation`、动态 `canActivate()` 及 `latestRegistrations`。navigation 在启动/唤醒、任何 await 前捕获，已观察事件跨 gate/pause/失败重试保持原 token，避免旧批次在箭头导航后重新获得激活权。latestRegistrations 是当前 list 每个身份最后的登记，用于连续重复打开提前换 owner 的情形；新一轮原生登记仍可能使 transfer 失效，须保留队首再试。

ACK 成功接管的 receipt 在 IPC reply 不确定时保留；重复交付只 ACK，不再次 accept。若下一次原生完整 ready-prefix list 已不含之前接管的队首，按原生队列语义可认定该 ACK 已实际消费，清理 receipt/navigation，避免持续失联回传累积无界记录。该推断依赖契约的唯一消费者和 native list 语义，未将它描述为物理系统实测。

## root 必须完成的集成

1. session gate 必须代表迁移/验证、Store/BufferStore 初始化与命令监听完成；不能以 DOM ready 代替。旧 drop consumer 不与新队列并行。关闭/退出门控开始调用 pause，取消关闭后 resume。
2. acceptBatch 对 eventId/registrationId 幂等处理，并明确返回 ownership disposition；不能把现有 `Promise<void>` 接口直接当作接管证明。重复 dirty 身份保留 buffer、历史、顺序、读位与 baseline，只按 2B 规则衔接/transfer owner。已被后续事件取代的 owner 须明确判为过期并接管最新 owner；中途失败不得 ACK false。
3. root 的用户箭头/激活维护导航 token；最终激活与读取提交前检查 canActivate。恢复元数据和同一系统批次的连续提交不能伪造新的用户意图。
4. root 持有 ReadingWorkspace/TextPreviewHost，实现 capture/showPreviewOnly/ensurePreview/activate/restore。ensurePreview 必须观察真正当前四字段 ready stamp 与完整正文，不可立即 resolve 或定时冒充；PDF 同样等待实际正文。restore 的异步实现须在应用旧焦点/选区/锚点前再次核对 target。
5. Snapshot 包含原 mode、侧栏/大纲 preferred/effective 状态、比例、选区、焦点与读位。全屏临时状态不覆盖 session 偏好。restore 使用退出时捕获的新锚点；sameDocument=false 不把旧文档焦点/选区/锚点应用到新文档。
6. 外部打开其他文档、picker、关闭当前项、退出前 await exit/workspaceChanged，返回 true 才继续。返回 false 时保留可达重试入口。DOM Escape 应先调用 handleEscape，再处理内部浮层；原生绝对退出事件也关闭浮层并恢复，支持 opaque iframe 的系统退出路径。

## root 提醒的悬挂 IPC 边界：实际测试与修复

此前 setter 直接 await IPC，静态上确有永久阻塞风险。本次加入下列实际可控样本（`tests/system/fullscreen-coordinator.test.ts`）：

- **两个 IPC reply 都悬挂**：enter/exit 分别返回永不完成的 deferred Promise；confirmed 空 operationId true/false 事件仍完成 enter 与一次 Escape，恢复只执行一次。随后旧 reply reject/resolve，状态仍 normal，Vitest 无 unhandled rejection。
- **悬挂 enter + workspaceChanged**：进入未回传即请求退出并改 current 到 B；匹配 `native-1/native-2` 事件驱动串行 true→false，A 从未 activate，restore 的 sameDocument=false；旧回传不能改写 B 的状态。
- **无 reply、无事件且 query 也悬挂**：fake timers 按注入的 20 ms setter/10 ms query 上限推进，任务有界结束，状态为 failed/actual=null/confirmed=false，未假报 normal，未提前 restore。
- **ensurePreview 同步触发 abort 后返回拒绝 Promise**：已 aborted 的分支仍为启动过的 Promise 安装 rejection handler，正常退出，Vitest 无未处理拒绝。

实现以当前 setter 的 confirmed 绝对事件或合法 reply 中先完成者收敛；只允许空 ID 或匹配当前 operationId 的事件完成这次等待。默认 setter 上限 12,000 ms、query 上限 3,000 ms。迟到 reply 仍有 Promise 处理器，但不能再次更新 coordinator。已取消/失败 enter 的补偿 exit 遇 busy 时保留退出意图，迟到空 ID enter 确认继续退出。

另实际覆盖：完整预览/系统确认前不 active、忽略 AbortSignal 的旧预览、快速 enter/exit/双击、operationId 去重、revision 改变重等、切文档两处边界、退出失败后最新锚点重采、系统绿按钮/菜单同步不 toggle、迟到查询/回传、未知原生状态、restore/activate/anchor hook 失败、失败监听重建、PDF null revision、观察者异常，以及系统打开 gate/FIFO/部分失败/接管中暂停/ACK 不确定/早晚导航/最新 owner/序列回退。

## 初次交付实际检查（修复前）

以下命令在最终代码上执行，均 exit 0：

| 命令 | 结果 |
| --- | --- |
| `npx vitest run tests/system` | 3 files，43 tests passed |
| `npx tsc --noEmit -p tests/system/tsconfig.json` | passed |
| `npx eslint src/native/desktop-client.ts src/app/system-open-coordinator.ts src/app/fullscreen-coordinator.ts tests/system` | passed |
| `npm run typecheck` | passed（全仓） |
| `npm run lint` | passed（全仓） |

早期全仓检查曾遇并行线程临时文件删除、产品编辑 fixture/Controller 尚未对齐及 PDF lint 错误；本线程未修改这些文件，最终重跑全仓已通过。没有运行完整单元回归、浏览器或安装版测试。

## RV02-DESKTOP-001 修复交付（待 root 独立复验）

root 的独立探针确认了 P2：ACK 已移除 E1、回复 Promise 永不完成时，原来的唯一 consumer 永久等候；E3 wake 与 pause/resume 也无法恢复。原有 43 项覆盖 reject，没有覆盖该悬挂。本次先保存[修复前原字节与指纹](../../../tests/system/evidence/rv02-desktop-001-before/fingerprints.json)再编辑，原始 coordinator SHA-256 与 root 探针一致；没有改 root 的 review 或原始 probe。

本轮唯一改动的产品源码为 `src/app/system-open-coordinator.ts`，DesktopClient/FullscreenCoordinator 和原 43 项测试保持原字节。契约新增可选 `listTimeoutMs` / `ackTimeoutMs`（默认各 3,000 ms），已有构造调用兼容。

- 原生请求有界。`OPEN_LIST_TIMEOUT` / `OPEN_ACK_TIMEOUT` 经 nativeFailure/onError 发出；pause/dispose 立即结束正在进行的原生等待并清 timer。底层 IPC 不能撤回，但迟到的 resolve/reject 均有处理器。
- ACK timeout 后主动 fresh list，不依赖新 wake。已尝试 ACK 的已接管队首消失时，依据唯一 consumer + 完整 ready-prefix list 确认消费；仍在则只重发 receipt 中原 accepted 值，绝不再次 accept，不以 false 兜底。
- 同一轮同一队首最多两次超时 ACK，第二次后仍做最终有界 list 验证。持续未应用则结束本轮、保留 receipt 和可见错误，drain/resume/wake 可重新尝试；恢复 list 失败也保留 receipt，不伪造成功。
- 迟到真实 ACK 成功仅确认其原 receipt，可结束正在等待该 receipt 的重试，或唤醒已结束的 actor；暂停/销毁时不继续消费。旧 list 的迟到回传不能替代新的队列事实。超时/取消 list 的原导航 token 保留，避免重试获得后来箭头之前没有的激活权限。
- session gate、listener 和 caller acceptBatch 的合法长等待未加任意超时。caller 接管尚未完成时仍不 ACK；pause 不把长对话框误判为拒绝或安全放弃。

新增 18 项实际运行的验证：`tests/system/open-timeouts.test.ts` 有 17 项 fake-timer/deferred 样本；`tests/system/open-timeouts-real-timer.test.ts` 有 1 项真实计时器样本。覆盖如下：

| 实际样本 | 已断言结果 |
| --- | --- |
| ACK 已应用但悬挂，有/无新 wake | 自动重新 list 收敛，不重接管、不重发已消失的队首 |
| ACK 未应用且悬挂，有/无新 wake | FIFO 只重试原 true ACK，接管最多一次 |
| 连续两次 ACK 未应用、无回传 | 有界结束，2 个可见 timeout，receipt 保留；resume 可继续 |
| 第二次 ACK 已应用但也悬挂 | 最终 fresh list 仍确认消费并继续，不需第三次 ACK |
| 迟到成功/失败 | 成功释放同一 receipt 的重试或主动唤醒；失败不回滚/不重接管，无 unhandled rejection |
| list 悬挂及旧回传 | 有界可重试，旧结果不激活幽灵项；导航优先级保留 |
| 恢复 list 也悬挂 | 两个错误依序可见，后续 retry 不重接管 E1 |
| list/ACK 中 pause/dispose | 当前原生等待结束、timer 清零；暂停不消费下一项、销毁后迟到结果不重启 |
| caller 长等待 | fake clock 推进 60 秒仍等待接管，无 timeout、无 ACK、无 false 兜底 |
| root 原复现顺序（真实计时器） | E1/E2 的 native ACK 已应用但 Promise 不返回，投递 E3+wake，pause/resume；最终 E1/E2/E3 按序各接管/ACK 一次，队列为空，2 个 timeout 可见 |

真实计时器样本注入 20 ms 上限以执行有界等待，实际运行没有使用 fake timers；仍是合成 native 队列，不是 Cocoa/Finder 或真实产品集成测试。原 root 探针断言的是缺陷行为，保留原样，不把修复后不满足坏状态断言当作回归。

本轮完整运行日志与 exitCode 记录保存在 [after 证据目录](../../../tests/system/evidence/rv02-desktop-001-after)。系统模块共 5 files / 61 tests passed；scoped typecheck/lint 均 passed；全仓 `npm run typecheck` / `npm run lint` 也均实际 exit 0，记录在该目录的 `typecheck-full.json` 与 `lint-full.json`，不借用初次交付结果。修复不构成 M4 或物理系统验收；RV02-DESKTOP-001 的独立关闭由 root 复验决定。

## 仍未验证的系统/产品场景

上述测试注入了原生与 workspace hooks，没有证明 root 已实际接入，也没有运行真实 NSWindow 动画、Finder 冷/热打开、Dock、系统关联、iframe 物理 Escape、物理键盘/IME、dirty 基线跨产品链路、最终候选包性能/RSS。事件处理能力的可控样本不能冒充 `.app` 或 AC02-17–19/43–45/48–49 的实测，更不能作为 M4 阶段出口。
