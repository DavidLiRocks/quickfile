# M02-4A 桌面协调模块契约

日期：2026-12-01（Asia/Shanghai）。范围为 T04-01/03 独立前端模块；Controller/main/UI、真实 NSWindow/Finder 与安装版验收由 root 集成。本文不证明 M02-4 或任何物理系统 AC 通过。依据 `07-system-open-and-fullscreen.md`、`m02-2b-contracts.md`、`m02-3a-contracts.md`。

## DesktopClient

`src/native/desktop-client.ts` 导出 `createDesktopClient(call:Invoke=invoke, subscribe:DesktopListen=listen)`、`desktopClient`、`DesktopClient`。`DesktopListen = (event:string, handler:(event:{payload:unknown})=>void)=>Promise<()=>void>`，可注入，无新增 native 权限。

```ts
interface FullscreenState { readonly operationId:string; readonly requested:boolean; readonly actual:boolean; readonly confirmed:boolean }
interface OpenEventEnvelope { readonly eventId:string; readonly sequence:number; readonly origin:'system'|'drop'; readonly batch:RegistrationBatch }
interface PendingOpenEvents { readonly events:readonly OpenEventEnvelope[]; readonly failures:readonly string[] }
// client methods
listPendingOpenEvents():Promise<PendingOpenEvents>;
ackOpenEvent(eventId:string, accepted:boolean):Promise<void>;
getReaderFullscreenState():Promise<FullscreenState>;
setReaderFullscreen(operationId:string, fullscreen:boolean):Promise<FullscreenState>;
onOpenAvailable(handler:()=>void, onError?:(failure:ReaderFailure)=>void):Promise<()=>void>;
onFullscreen(handler:(state:FullscreenState)=>void, onError?:(failure:ReaderFailure)=>void):Promise<()=>void>;
```

命令和事件名精确匹配 2B 契约。结果在交付 caller 前验证 shape、容量、FIFO sequence、唯一 eventId/inputIndex、success 登记所有权、ReaderError、文档类型/语言及 fullscreen 关联 ID；非法结果走 `nativeFailure('IPC_PAYLOAD_INVALID', command)`，原生拒绝同样归一化。事件非法 payload 不调用 handler，由 onError 接收；监听建立失败 reject。success 的 registrationId 在此接口必需；list 不取得登记所有权。`accepted:true` 后 ownership 归 caller，false 会触发原生释放；facade 不自行作此决定。

## SystemOpenCoordinator<Navigation>

```ts
type OpenDisposition =
 | {readonly status:'accepted'; readonly ownership:'caller'}
 | {readonly status:'discarded'; readonly ownership:'queue'; readonly registrySafe:true};
interface OpenAcceptance<Navigation> {
 readonly eventId:string; readonly sequence:number; readonly origin:'system'|'drop';
 readonly navigation:Navigation;
 readonly latestRegistrations:readonly RegisteredDocument[];
 canActivate():boolean;
}
new SystemOpenCoordinator({client, restored:Promise<void>,
 captureNavigationIntent:()=>Navigation,
 isNavigationCurrent:(navigation:Navigation)=>boolean,
 acceptBatch:(batch:RegistrationBatch, options:OpenAcceptance<Navigation>)=>Promise<OpenDisposition>,
 onFailures?:(codes:readonly string[])=>void,
 onError?:(failure:ReaderFailure)=>void,
 listTimeoutMs?:number, ackTimeoutMs?:number});
start():Promise<void>; pause():void; resume():Promise<void>; drain():Promise<void>; dispose():void;
```

`start` 先 await listener 安装，再 await session gate，再主动 list；gate 必须代表 schema/迁移/Store/BufferStore/命令监听均完成。单实例唯一消费者；pause/关闭/退出时不开始下一个交接或 ACK，正在交接完成后记住结果；resume 继续 ACK，不重复采用。dispose 只停消费/清监听，不假 ACK/释放登记。禁止并行使用旧 drop consumer。

RV02-DESKTOP-001 修订：原生 list/ACK 各默认最多等待 3,000 ms，测试可分别注入正数上限。超时为 `OPEN_LIST_TIMEOUT` / `OPEN_ACK_TIMEOUT`，经 onError 可见。只约束原生请求；listener/session gate/caller acceptBatch 的合法长等待不套用该超时。pause/dispose 立即结束当前原生等待并清 timer，底层已发 IPC 无法撤回，仍观察其迟到结果；不会因此发送 false ACK。

ACK 超时仍保留已接管 receipt，并主动重新 list，不依赖下一次 wake。唯一消费者下，已尝试 ACK 的旧队首不在新的完整 ready-prefix list 中即可确认已消费；仍在则只以原 accepted 值幂等重试，不再 accept。每轮 drain 对同一队首最多两次超时 ACK，第二次仍做最终有界 list 验证；若仍未应用便结束本轮，保留 receipt/错误，后续 drain/resume/wake 可重试，避免无限自动重试。恢复 list 失败或悬挂同样有界报错，不从失联请求推断 ACK 成功。

迟到 ACK 成功只确认对应 receipt，可释放正在等待同一事件的重试，并在未暂停/销毁时唤醒新的有界 list；迟到失败不推翻已确认 ACK、不重复接管。旧 list 回传只属于原请求，超时或取消后不能作为新队列事实使用。pause/dispose 不对 caller 的接管 Promise 造超时；接管完成仍登记 receipt，暂停后不新发 ACK。

启动/唤醒时在任何 await **之前**捕获 navigation，首次 list 为整个已观察批次保留该 token，接受失败重试也不刷新它；root 在 acceptBatch 最终激活/读取提交前调用 `canActivate()`，其动态校验暂停/销毁和 root 当前 navigation token。root 箭头和用户激活必须维护该 token，单纯恢复元数据/同一批次提交不要伪造新用户意图；异步旧批次可登记但不能覆盖后来的导航。acceptBatch 不因 canActivate=false 放弃登记。多批 FIFO 顺序可在无新用户导航时激活最后成功项。

latestRegistrations 是本次 list 中每个 documentId 最后的登记；同文件可在前端采用旧事件之前已被后续原生事件换 owner，root 应以此衔接最新登记，按 eventId/registrationId 幂等接管。新一轮原生登记仍可能在交接中发生，使 transfer 返回 expired；此时保留队首，刷新 list 后重试，不假 ACK、不重读覆盖 dirty。

caller 的 accepted 必须表示每个 success 的 owner 已被接管，包括与 dirty 文档重复打开时 transfer 基线/资源所需的登记衔接；不读盘、不清 dirty、不重建已有 buffer。调用成功后才 ACK true。抛错/无效 disposition 保留队首，不发送 false。caller 必须以 eventId/registrationId 幂等处理“部分接管后抛错”；重试不得二次转移/释放。只有明确放弃且确认无采用引用、无基线/registry 危险时才返回 discarded。ACK 回传丢失重试只 ACK，不再 accept。队列失败摘要由 onFailures 展示（相同摘要去重），每批部分失败保留在 batch 交给 root 汇总，不伪造登记或解释路径。

## FullscreenCoordinator<Snapshot, Anchor>

```ts
interface FullscreenTarget { readonly documentId:string; readonly generation:number; readonly bufferRevision:number|null }
type FullscreenPhase = 'normal'|'preparing'|'entering'|'active'|'exiting'|'failed';
interface ReaderFullscreenStatus {
 readonly phase:FullscreenPhase; readonly desired:boolean; readonly actual:boolean|null;
 readonly confirmed:boolean; readonly active:boolean; readonly target:FullscreenTarget|null;
 readonly error:ReaderError|null;
}
interface FullscreenWorkspace<Snapshot, Anchor> {
 current():FullscreenTarget|null;
 capture(target:FullscreenTarget):Snapshot;
 showPreviewOnly(snapshot:Snapshot, target:FullscreenTarget):void;
 ensurePreview(target:FullscreenTarget, signal:AbortSignal):Promise<FullscreenTarget>;
 activate(snapshot:Snapshot, target:FullscreenTarget):void;
 captureAnchor(target:FullscreenTarget):Anchor;
 restore(snapshot:Snapshot, options:{target:FullscreenTarget; anchor:Anchor|undefined;
   sameDocument:boolean; reason:string}):void|Promise<void>;
 closeOverlays():void;
}
new FullscreenCoordinator({client, workspace, onState?:(status:ReaderFullscreenStatus)=>void,
 onError?:(failure:ReaderFailure)=>void, operationId?:()=>string,
 transitionTimeoutMs?:number, queryTimeoutMs?:number});
readonly state:ReaderFullscreenStatus;
start():Promise<void>;
enter(operationId?:string):Promise<boolean>;
exit(reason?:string, operationId?:string):Promise<boolean>;
toggle(operationId?:string):Promise<boolean>;
workspaceChanged():Promise<boolean>;
handleEscape():boolean;
whenSettled():Promise<void>;
dispose():Promise<boolean>;
```

Snapshot 为 root 的 opaque 对象，包含原 mode、preferred/effective 侧栏/大纲、比例、选区、焦点返回目标及预览锚点。capture 不持久化；showPreviewOnly 为 source 模式临时提供预览挂载/等待 UI，同一预览 host，不显示旧文档/旧 revision 冒充就绪。ensurePreview **必须**等待当前 target 的完整正文真正发布（TextPreviewHost 四字段 ready stamp、PDF 相应正文完成），失败 reject；不能用 Promise.resolve/超时伪造。root 持有 ReadingWorkspace/TextPreviewHost 并实现等待，不要求该模块导入或改写它们。

准备可取消，所有 native setter 与恢复动作串行；每个 await 后重查 documentId/generation/revision。不同文档不继续 enter，revision 改变重等最新预览。已发 native enter 时退出意图保留至其收敛，再串行 exit。只有 confirmed actual=true 且 target 仍一致才 activate/active；promise 成功但 confirmed=false 不算成功。native 绝对事件同步实际值；系统绿按钮/菜单 true 触发当前文档准备并归一为阅读全屏，false 退出恢复，均不 toggle。事件观察优先于迟到的命令回传；重复 operationId 去重。

IPC reply 不是转换完成的唯一路径：当前 setter 的 confirmed 绝对事件（同 operationId 或系统空 ID）可以结束等待，后续失联/迟到 reply 不阻塞 Escape/exit/workspaceChanged，也不能再改写状态。默认 setter 等待上限 12,000 ms、query 上限 3,000 ms（测试可注入）；超时做有界 query，未知状态仍为 failed，不冒充退出成功。取消/失败 enter 后若补偿 exit 遇 busy，保留退出意图，迟到的空 ID enter 确认继续收敛 exit。启动过的 ensurePreview Promise 即使 signal 已 aborted 也必须安装拒绝处理。

root 在切文档/外部打开/关闭/退出前 await exit（或 workspaceChanged），返回 true 才继续；exit=false 表示系统状态未确认或恢复失败，保留可达重试入口。重复当前文档的系统打开可由 root 判定是否无需退出。不能用未经校验的旧 target 激活新文档。进入失败/取消恢复原布局/焦点/选区；退出恢复使用 captureAnchor 捕获的**最新**锚点。sameDocument=false 时 root 仅还原布局偏好，不能把旧焦点/选区/锚点应用到新文档。

handleEscape 同步返回是否消费：pending/active/actual 全屏时先 closeOverlays 并排队唯一 exit，root 应在内部浮层处理前调用并阻止本次事件。opaque HTML 的物理 Escape 由 NSWindow 的绝对退出事件同步恢复（无需跨域键盘读取）；若 root 有已验证的有限 iframe EXIT_FULLSCREEN 意图，也交给 handleEscape。原生对话框拥有 Escape 时由系统处理。真实 iframe 焦点/NSWindow 一次 Escape 仍需 root 的安装产物测试。

状态通知为同步只读快照；observer 抛错不改业务结果。恢复/activate hooks 失败显示 failed 和诊断，不报告 normal/active 成功。dispose 先尝试退出，失败不移除可重试监听；成功后卸监听。

## 验证边界

仅新增 `tests/system/**` 可控 Promise 单元测试与实际 typecheck/lint；不改 Controller/main/shell/style/editor/renderers/Rust/package，不 commit/push/rebase，不动其他线程改动。覆盖门控、丢唤醒、ACK 丢失/部分接管、导航、pause，及全屏准备/取消/双击/系统事件/失败/迟到结果交错。独立模块通过不等于 AC02-17–19/43–45/48–49 或 M4 阶段通过。
