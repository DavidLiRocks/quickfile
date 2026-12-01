# M6 独立集成审查：只读准备

2026-11-30（Asia/Shanghai）。**当前确认两项 P2：M6-F01、M6-F02，均待 M6 修复。** 这是 M6 尚在开发时的源码与纯逻辑准备审查；没有启动 GUI、浏览器、native driver 或系统打开操作，不能据此宣布集成通过。

本次仅维护本报告，不修改实现、依赖、配置、工程测试或其他报告。M2-F01/F02、RN-01/RN-02、M4-F01 已关闭；M3 三项及 M5 父 CSP/media 问题已有独立 owner，本报告不重复登记。

## M6-F01 · P2 · 本地链接绕过操作队列，较早排队的切换会覆盖较新的打开结果

- **精确位置**：`src/main.ts:11–12` 将链接打开结果直接送入 `acceptBatch`；`src/app/controller.ts:192–196` 同步激活登记结果，而 `151–156` 的 activate 要等待 `241–243` 的已有 operations。两条用户操作路径不共享顺序。
- **对应需求 / AC**：F-06 的活动文档切换、product §4.4 本地链接按打开流程处理；AC-02、AC-05、AC-19。后发生且已成功登记的本地链接打开，不应被此前尚未执行的切换反向覆盖。
- **最小前提**：当前 A，另外打开 B/C；关闭后台 B 的会话 flush 暂未完成。A 仍是可交互正文，链接服务的 Host liveness 检查可以合法通过。
- **最小调用顺序**：`close('B')` 进入 flush 等待 → 用户先调用 `activate('C')`（排在该等待之后）→ 用户再从仍可读的 A 打开本地 D，原生登记成功后的产品回调直接调用 `acceptBatch(D)` → 此时活动项已为 D → 较早的 flush 完成，队列中的 C 才执行。
- **预期**：最终活动项为 D；C 的切换意图早于已经接纳的 D 打开，不得随后覆盖它。B 被关闭，D 条目保留。
- **实际**：纯 Controller 调用得到 `afterNewerLink = D`，flush 结束后 `final = C`，剩余条目 `[C,A,D]`。没有新的用户操作却从 D 切到 C。

**纯逻辑 oracle**（调用真实 Controller/DocumentStore 方法；UI、Host、native 和 flush 为替身，不操作 DOM/GUI）：

```ts
// 已初始化实例；store = register(['C', 'B', 'A'])，当前 A。
// coordinator.flush 第一次返回 gate.promise，后续立即成功；
// Host capture 返回 null，activate/clear 等仅记录，不加载格式模块。
const closingB = app.close('B');
await ticks(); // 关闭 B 已改变 store，正在等待第一次 flush。
const earlierSwitch = app.activate('C');
app.acceptBatch({
  successes: [{ inputIndex: 0, document: registration('D') }], failures: [],
}); // 复用 main.ts 的真实本地链接接纳方式。
expect(app.getSnapshot().activeDocumentId).toBe('D');
gate.resolve();
await Promise.all([closingB, earlierSwitch]);
expect(app.getSnapshot().activeDocumentId).toBe('D'); // 当前实际为 C。
```

已直接转译当前源码执行相同调用，输出：

```json
{"afterNewerLink":"D","final":"C","expectedFinal":"D","documents":["C","A","D"]}
```

**修复后 oracle**：上述最终 D 断言通过；B 的关闭和待写快照不丢失。让本地链接的 store 提交与已排队操作采用一致的顺序，或用意图版本阻止更早的排队切换覆盖更新的接纳结果。不能仅延长时间窗口或移除链接 liveness 检查。

## M6-F02 · P2 · 过期本地链接的登记结果被丢弃，但新增原生条目没有回收

- **精确位置**：`src/app/command-router.ts:39–40`，native resolve 成功后直接执行 check；check 失败会丢失 result，既不交给 store，也没有回收结果的路径。
- **原生语义依据**：`src-tauri/src/links.rs:101–124` 取得来源目录并构造目标后调用 finish_registration，成功返回已登记的 RegisteredDto，不是一次无副作用查询。`src-tauri/src/broker.rs:39–44` 的 RegisteredDocument 持有 parent Dir；`src-tauri/src/registry.rs:288–293` 的 release 才移除登记/lease。这里没有运行或推测实际 FD 数量，持有关系来自源码。
- **对应需求 / AC**：设计 01 §6 要求旧任务迟到的资源自行释放，文件登记引用必须有所有者和回收时机；AC-05、AC-32、AC-36 的取消与释放部分。
- **最小调用顺序**：A 的链接已授权并进入 `links.resolveDocumentLink` → 用户切走/关闭 A，context.signal 被取消 → 在途 native 操作完成本次新 D 的登记并返回 → facade 的后置 check 抛 AbortError。
- **预期**：D 不抢占新活动文档；若 D 是本次新增、尚未被任何 store 条目接纳的登记，必须回收。已有目标 D 的登记不能被误释放。
- **实际**：旧结果确实没有交给 store，但从 facade 到两种调用方（Markdown/HTML service）都拿不到该 result，也没有 release 调用；本次新增 D 留在原生 registry，直到另有清理或应用退出。反复取消不同本地目标会遗留登记及其目录句柄所有权。

**纯逻辑 oracle**（真实 CommandRouter；假 native resolve 模拟已完成登记的副作用）：

```ts
const nativeRegistered = new Set<string>();
const releaseCalls: string[] = [];
const client = {
  resolveDocumentLink: () => gate.promise,
  async releaseDocument(id: string) {
    releaseCalls.push(id); nativeRegistered.delete(id);
  },
};
const links = router.links(client, context, () => !abort.signal.aborted);
const pending = links.resolveDocumentLink('read-A', 'link-D', 'gesture');
abort.abort();
nativeRegistered.add('D'); // 在途 native 登记成功，晚到完成。
gate.resolve(registration('D'));
await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
expect(nativeRegistered.has('D')).toBe(false); // 当前仍为 true。
```

已直接转译真实 facade 执行，观察为：

```json
{"delivered":false,"remainingNativeRegistrations":["D"],"releaseCalls":[]}
```

**修复后 oracle**：旧任务仍不触发 UI 打开；本次新增、无人接纳的 D 被释放，且只释放一次。必须区分“本次新增登记”与“已打开目标的已有登记”，后者在取消时保持可用；不要不加区分地释放任何返回 ID。可通过明确登记结果所有权/接纳事务实现，本报告不改接口或代实现。

## 当前证据与后续边界

- 两项复现均为实际源码的纯逻辑调用，依赖使用替身；它们验证的是当前调用顺序和副作用所有权，不冒充真实 browser/native 运行。
- 已运行现有 domain 独立配置：`./node_modules/.bin/vitest run --config tests/domain/vitest.config.ts`，当前 **7 文件、67/67 通过**（14:35:20，828 ms）。这些测试未覆盖上面两个交错，不能据其通过关闭本报告问题。
- 当前 `npm run typecheck` 退出码 0，无诊断。未运行任何浏览器、GUI、WDIO/native driver、Rust 构建/测试、系统浏览器或退出应用命令。
- 另用真实模块的纯逻辑调用核查了保留正文失败重载后的链接可用性、新正文替换后旧链接/迟到 gesture 拒绝、取消 lazy loader 后迟到 adapter 释放一次；均通过，限于该替身环境。
- M6 交付后仍需独立真实浏览器集成复查；原生菜单/快捷键回声、焦点、窗口关闭与菜单退出 flush、真实 session 重启及资源释放均未在本轮标为通过。

## 可复现版本

两项纯逻辑复现实际加载的关键源码 SHA-256：

```text
c5aa3dba714e444902f030b9631dd8a8eae37aceb05880a7ce38ad502b127766  src/app/controller.ts
10c3b1f784e28068f7b1579d25d48baa6a8d470e1c2e0e3689a938cbd910184a  src/app/document-store.ts
2d6b3551484e836bd9ccb22737b3b55a2672ba4d190f7f4ae13aa4132cb31e88  src/app/command-router.ts
4540a0e753b8a4eb098d52e4b54c946b634f9afdf5376bffd6ccba35e6833577  src/main.ts
bc875dca4b80e4af4091cf23d69fe2530230bdccc3b72c0bd39f1d6ab10e1421  src-tauri/src/links.rs
d95f5ebc0145402ccf0573a61a2ff24ade1bafbcb04a66c4f50bcd3b4aeaf083  src-tauri/src/broker.rs
e120a277a1055bcb020cad1b6ec5df0df5fa74d8e0704b66614da0f1036612d0  src-tauri/src/registry.rs
```

M6 正在并行开发，首次读取的 controller/document-store/host 已发生改动；本报告发现只针对上面明确记录并已执行复现的版本。审查过程中观察到恢复错误保留、reselect 保存失败后的释放已被 M6 修改；对最新版本的纯 Controller 调用分别核查通过，没有将旧版本问题登记为新发现。

## 准备范围补记（14:37–14:39）

已只读梳理 `controller`、`renderer-registry`、`product-renderers`、`command-router`、Host、NativeClient、Markdown/HTML 链接服务、SessionCoordinator，以及原生菜单/CloseGate/退出事件接线。没有运行 integration-shell 的 Playwright/WDIO 配置，也没有把其源码中存在的测试当作已执行证据。

除前述三个组合检查和 lazy loader 检查外，又用真实 Controller 的 requestClose/flush 方法、假的 Host/native/UI/写入通道核查：

1. flush 未完成时不调用 finishClose；同 requestId 重复 close 请求不重复退出；flush 完成后 finishClose(true) 一次，Host dispose 一次。
2. flush 拒绝时给出恢复动作，不调用 finishClose(true)；选择取消退出后 finishClose(false)、清除 closing 标记、保留当前阅读器且不 dispose Host。

两个纯逻辑组合均通过，**不包含真实原生窗口、菜单事件或磁盘写入**。该调用结束时 controller 已处于新的并行开发版本 `85dd7384…`，不能将这些局部断言扩展为该新版本的完整复查结论。

静态接线中，原生 request_close 复用 pending requestId；finish_close 验证 requestId 后才更新允许退出标记；窗口 CloseRequested 与应用 ExitRequested 都进入该请求链。菜单 open/close/pin 与前端快捷键进入 CommandRouter。以下仍须 M6 交付后的真实集成验证：

- 同一物理快捷键的原生/DOM 回声次序和延迟，以及 250 ms 跨来源合并在真实事件中的表现；当前 domain 用例只证明其给定输入序列，不能证明实际 Cmd+W 仅关闭一次。
- 菜单退出、关闭按钮、退出保存超时/失败/取消、重复退出和重启恢复；包括在途本地链接与退出的交错。
- 已知 M3/M5 修复后的正文提交、图表可见调度、HTML 真实父 CSP、焦点和资源释放。已知问题不在本报告重复登记。

本报告落盘后，M6 已继续修改相关核心文件，观察到下列新版本；**尚未针对它们关闭 M6-F01/F02**，两个 ID 的关闭需保留上述 oracle 的独立复查记录。

```text
85dd7384d0022b57ecfa7cf018c56454bd5fb990564044c21f97f77bbf84833c  src/app/controller.ts
71fceb50310554cacddcb3ebe18de5654fc165bc3a89d2187d50bed4891af1ee  src/app/command-router.ts
575adb263a59191625f7d5870d2b7b44c14abce71d476a6c882d32d4cdba1906  src/app/product-renderers.ts
5a2de42431187878bc6739177c6fb306647f14254f1f11a9351349f60948956a  src-tauri/src/main.rs
```

本轮既有测试版本：

```text
c28c7339202453051daceaf508a442f8ac8b85f94ecc3b81f70cd908471242ee  tests/domain/command-router.test.ts
871e1ba610b963e92af8fd3eda6448a5407df6b12382552250e45c2caf95191c  tests/domain/renderer-host.test.ts
8899eefdbfd78897648ffcaa24a46d1858d027dbb89cfda4edc7e7fdae4d87f0  tests/domain/native-source.test.ts
db52bf2edbdf50799eab65c91ca1c98d99cc902b328eadbeca410ad222c3362f  tests/domain/session.test.ts
4e2d88de7cde492c749ed23f0c93692aadfddaba1349d117eab0b1633bdc4a4e  tests/domain/vitest.config.ts
```

## 独立复查 R1 · 2026-11-30 14:42–14:45（Asia/Shanghai）

**当前状态：M6-F01 已关闭；M6-F02 部分修复、仍打开（P2）；新增 M6-F03（P2）。** 本轮仍未启动原生 app/GUI/native driver，不使用 4466。仅追加报告；真实 native 位置/退出/重启由 M6 继续执行。

### M6-F01：关闭

`activate` 在调用时记住 navigationIntent，出队时检查是否仍为最新；链接 begin 与 `acceptBatch` 推进意图版本。因此在原始顺序 `close(B) 等 flush → activate(C) 排队 → acceptBatch(D) → flush 完成` 下，旧 C 切换被丢弃，**最终活动项保持 D**，剩余 `[C,A,D]`。

独立用真实 Controller/DocumentStore 方法、假的 Host/UI/flush 重跑原 oracle，最终 D 断言通过；新增 `tests/domain/controller-order.test.ts` 的同一场景也实际通过。关闭此项不表示其他在途登记或释放路径已正确，见下两项。

### M6-F02：原迟到泄漏子例修复，但检查后接纳仍会误释放

修复有效的部分：router 为 native resolve 的迟到结果登记 discard，保护已有或清理前已被 store 接纳的目标，并用单次 disposal 避免重复释放。独立通过了三组真实 Controller + CommandRouter 调用：

| 场景 | 实际结果 |
| --- | --- |
| 取消来源后，迟到结果是无人接纳的新 D | 不交给 UI；release(D) 一次；scope 再 dispose 不重复 release。 |
| 迟到结果 D 从开始就已有 store 条目 | release 零次，D 保留。 |
| D 在 cleanup 出队检查前被 acceptBatch 接纳 | release 零次，D 保留。 |

**剩余问题精确位置：`src/app/controller.ts:62–64`**。在 store 中没有 D 时，检查后立即发出异步 `releaseDocument(D)`；该 IPC 尚未完成期间，`acceptBatch(D)` 仍可同步接纳同一 ID。释放调用没有 ownership token，原生按 identity 删除，无法区分此时已经接纳的 D。

最小调用顺序（真实 Controller 构造与 `configureLinks` 回调，native/UI/Source 为替身）：

1. 当前 A。旧 A 的本地链接 resolve 已在途，随后该链接 scope 取消；native 完成 D 登记，返回迟到结果。
2. router discard 出队，在此时的 store 查不到 D，调用 `releaseDocument(D)`；用 deferred 模拟该 IPC 已发出但尚未执行完成。
3. 另一个合法登记结果 `acceptBatch(D)` 在此期间到达；此时 D 已在 store，并可开始读取。
4. 旧 release 完成，按 ID 删除 D；再调用 reload。

独立执行输出：

```json
{"case":"F02 adoption after guard while release is pending","storeHasD":true,"registeredD":false,"released":["D"],"reloadFailures":["D"]}
```

**预期 / 修复 oracle**：第 4 步 D 的 store 与 native 登记仍一致，D 可 beginRead/重载；旧 scope 的 release 不得删除新接纳的所有权。现有修复的“释放前查一次 store”和“等待当前 pendingLinks 后延后一轮 timer”仅保护检查前的接纳，不能覆盖上述检查后的间隙。对应 AC-05、AC-19、AC-32/36；仍归 F02 的取消后登记所有权问题，不另建重复 ID。

### M6-F03 · P2 · 旧 close 在 flush 后无条件按 ID 释放，删除此间已重新打开的同一文档

- **精确位置**：`src/app/controller.ts:180–181`，close 等待 coordinator.flush 后，finally 无条件 `releaseDocument(documentId)`；`200–205` 的 acceptBatch 不等待该 close 完成。原生删除语义仍为 `registry.rs:288–293`，没有 ownership token。
- **对应需求 / AC**：F-06 关闭/重新打开、F-08；AC-03、AC-04、AC-19、AC-22，及 AC-32 的释放所有权。后台关闭不能随后删除一个已被重新接纳的文档。
- **实际最小顺序**：当前 A、后台 B → `close('B')` 从 store 移除 B，flush 暂未完成 → 用户在仍可交互的 A 中重新打开本地 B，native finish_registration 复用既有 ID/fileRef，产品回调执行 `acceptBatch(B)` → B 已成为活动项并可开始读取 → 旧 close 的 flush 完成，finally release(B) 删除 B 的原生登记/leases。
- **预期**：重开的 B 保持登记，后续 beginRead/重载成功。旧关闭只能回收它自己的旧所有权，不能使新条目失效。
- **实际**：真实 Controller 与 SessionCoordinator 调用、假的 native registry/Source 得到：活动项 B、store 中有 B，但 native registry 没有 B；随后 reload 的读取 oracle 失败。

```json
{"case":"close B then reopen B before flush settles","active":"B","storeHasB":true,"registeredB":false,"released":["B"],"reloadFailures":["B"]}
```

最小修复 oracle：

```ts
const closing = app.close('B');
await saveStarted; // B 已从 store 移除，首次 save/flush 仍 pending。
// 本次合法 native 登记复用了 B，返回给产品回调。
app.acceptBatch({ successes: [{ inputIndex: 0, document: registration('B') }], failures: [] });
await ticks();
saveGate.resolve();
await closing;
expect(app.getSnapshot().activeDocumentId).toBe('B');
expect(nativeRegistered.has('B')).toBe(true); // 当前 false。
await app.reload();
expect(beginReadFailures).not.toContain('B'); // 当前包含 B。
```

此例没有取消本地链接，也不依赖 F02 的 discard：它是 close 自身的独立释放路径。修复应保证所有按 ID 释放路径与新的接纳所有权一致，不能只修 local-link discard；还应覆盖新 B 在 release 已发出时接纳的间隙，避免退回 F02 的单次 store 检查竞态。

### R1 执行与边界

- 现有 domain 配置：**8 文件、70/70 通过**（14:42:05，827 ms）；`npm run typecheck` 退出码 0。新增测试覆盖 F01 和 F02 的原泄漏/预先接纳子例，没有覆盖本次两条失败交错。
- `./node_modules/.bin/playwright test -c tests/integration-shell/playwright.config.ts`：Chromium/WebKit 各 9 项，**18/18 通过，12.7 s**；包含真实格式 adapter、父 CSP、位置/图表/焦点及假的 native/session 服务。未启动 4466 或任何 native driver，不能把该结果记为真实原生集成通过。
- 本轮纯逻辑执行使用真实 AppController 构造及 configureLinks、真实 CommandRouter/DocumentStore/SessionCoordinator；DOM/Shell/renderer/native source 为替身。native registry 以 Set 模拟已读到的原生按 ID 删除语义，Source 的读取 oracle 要求登记存在；没有实际操作系统文件、FD 或 native app。F03 确认了协调提出的候选，不是仅凭源码猜测。
- 源码正在并行变化，浏览器套件结果是本轮实际运行证据；问题与关闭依据以纯逻辑执行中记录的以下精确源码为准。后续冻结版本仍需最终集成复查，不能把本轮 18 项套用为所有新编辑的全绿结论。

### R1 实际复现版本

```text
5551a97cfbc3aeb76593d72132622600d5bcdab79a9ed39476e55db3b719c9e3  src/app/controller.ts
bd27245ae32e4c2b90301387e9667aea7636eee51a2361c3bca4c68d1ee0abc4  src/app/command-router.ts
10c3b1f784e28068f7b1579d25d48baa6a8d470e1c2e0e3689a938cbd910184a  src/app/document-store.ts
fed13ffb96b412045f0f802ba07a21f41a2949c944b40932a2a4e36e190240d0  src/native/client.ts
e120a277a1055bcb020cad1b6ec5df0df5fa74d8e0704b66614da0f1036612d0  src-tauri/src/registry.rs
```

本轮开始时 controller 为 `85dd7384…`、command-router 为 `e15979d4…`；执行纯逻辑复现时已经读取上表新版本，并在执行后重复核对一致。新变化没有消除本次两个释放交错。

## 独立复查 R2 · 2026-11-30 14:54–15:03（Asia/Shanghai）

**当前状态：M6-F01 维持关闭；M6-F02 关闭；M6-F03 部分修复、仍打开（P2，missing 恢复项分支）。** 本轮未启动 GUI、浏览器或 native driver；没有使用 4466。以下是实际源码的纯逻辑结果，不是 WKWebView/原生资源实测。

### F01 不回归；F02 关闭

Controller 现在在同一 operations 队列内执行 native resolve 与最终接纳/丢弃，产品 Markdown/HTML 工厂的回调已改为不再二次 accept。既有条目的迟到结果由 `controller.ts:228` 用 `REGISTER_BATCH(..., activate:false)` 接纳最新 registrationId。因此补充候选“B 从 R1 轮换到 R2，但 discard 只跳过 release，关闭仍带 R1 而泄漏”在本次执行版本**不成立**。

独立用真实 AppController/CommandRouter/DocumentStore/restoreDocumentState 方法、假的 Shell/Host/native registry/flush 执行：

| Oracle | 实际结果 |
| --- | --- |
| 原 F01：close(B) 等 flush → 旧 activate(C) → 新 acceptBatch(D) | 最终 D，D 登记仍可读。 |
| 实际链接入口：close(B) 等 flush → 旧 activate(C) → beginLinkIntent/gesture/resolve(D) | D 的 native resolve 等待 close；旧 C 意图失效，最终 D。 |
| F02：新 D 的 resolve 在途后取消 | AbortError；只 release(D,R2) 一次，D 无残留。 |
| F02：已有 D/R1，取消的迟到 resolve 返回 D/R2 | 活动项仍为 A；此时不 release，store owner 更新为 R2；随后 close(D) 传 R2 并清理成功。 |
| F02：旧 discard release 尚在等待，此时从仍可交互正文发起新链接 D | 新 resolve 尚未执行；旧释放完成后才登记/接纳新 D，后续 close 清理成功。 |
| F02：旧 discard release 已发出，native drop 在此间将 D 轮换为新 owner | drop 的接纳排在队列后；旧 owner 的释放被 CAS 忽略，新 D 可读；新 D 再 close 能清理。 |

上述最后两项分别保留 R1 的“接纳前/释放等待中再接纳”时序，验证的是实际串行入口与带 owner 释放；没有用同步绕过新队列的 accept 冒充产品路径。对应 F02 的原泄漏与 TOCTOU 子例均已修复，故关闭 F02。

### F03：有效登记的原交错已修复，missing 条目仍可误删新登记

已通过的部分：正常 session 恢复的 B 从新 DTO 得到 R1；close(B) 等 flush 或 release 时，native drop 重新登记 B/R2，旧 release(B,R1) 不删除 R2，接纳后可读，随后 close(B,R2) 能清理。原本地链接重开 B 的 resolve 也确实等待 close 完整结束后才运行。重选同 ID 会更新 owner 且不释放该目标；重选到已有另一 ID 会接纳新目标 owner，释放旧源 owner，最后关闭目标能清理。运行时 registrationId 不写入 `sessionContent`，再次恢复时取新 references 中的 owner。

**剩余问题的精确位置**：

- `src-tauri/src/session.rs:427–431` 为 missing/恢复失败项保留路径，但返回的 registration_id 是 None；`src/session/snapshot.ts:36` 因此恢复成没有 registrationId 的条目。
- `src/app/controller.ts:171,180` 的 close 和 `:202` 的 reselect 仍将这个空 owner 传给 releaseDocument。
- `src-tauri/src/registry.rs:318–328` 只在 owner 为 Some 时执行匹配检查；None 会无条件删除该 ID 的 documents/missing/leases。

**最小实际入口顺序**（当前 A、恢复失败的后台 B；B 文件随后重新可用）：

1. 调用 `close('B')`。B 从 store 移除，旧 close 等待会话 flush；捕获到的 registrationId 为 undefined。
2. 用户拖入同一路径 B。原生 `main.rs:475–477` 先 register_batch，B 得到 R2，再发送 drop token。Controller 的真实 initialize/onDrop 回调将 claim/commit 排到旧 close 之后；本例没有从外部强行同步 accept。
3. 旧 flush 完成，finally 发出 `releaseDocument('B', undefined)`。原生 None 分支删除已登记的 B/R2。
4. 队列继续 claim/commit B/R2：store 现在确实有新 B 和 R2，但 native 已没有 B；reload 的读取 oracle 失败。原生 `broker.rs:101` 在此状态返回 DOCUMENT_NOT_REGISTERED。

独立执行实际 `initialize` 注册的 onDrop 回调（Host/原生 registry/flush 为替身），观察为：

```json
{"case":"missing close then native drop","active":"B","storeOwner":"R2-B","nativeOwner":null,"release":{"id":"B","owner":null},"lastRead":{"id":"B","allowed":false}}
```

**另一条独立释放路径同样失败**：当前 missing A，`reselect()` 将 A 合并到已有 B，等待 flush；此间 native drop 重新登记原路径 A/R2 并排队接纳。旧 reselect 的 finally 仍用 source.registrationId=undefined 释放 A，删除新 R2，最终重新接纳的 A 无法读取。

```json
{"case":"missing reselect then native drop source","active":"A","storeOwner":"R2-A","nativeOwner":null,"release":{"id":"A","owner":null},"lastRead":{"id":"A","allowed":false}}
```

也复放了新登记发生在旧 release 已发出、尚未完成期间的 missing close 子例，结果相同。无并发新登记时，missing close/reselect 的 reservation 能正常清理；不能通过完全跳过 missing 的回收掩盖本问题。

**预期 / 修复后 oracle**：两条实际入口最终接纳的新 B/A 保留其新登记，立即读取与 reload 均成功；旧 missing reservation 只能释放自身所有权，且无重开时最终能清理。不能只在 TS release 前查询一次 store，也不能依赖延迟窗口。此剩余分支仍属于 F03 的旧 close/reselect 误释放新登记，维持 **P2**，不重复新增 ID；对应 AC-03/04/22/23/24，以及设计 02 的登记所有权规则。没有把假 registry 的读取结果记为真实原生 beginRead 实测。

### R2 执行证据与未验证项

- 现有 domain 独立配置实际 **8 文件、73/73 通过**（15:02:06，1.07 s）；`npm run typecheck` 退出码 0，无诊断。原报告的 72 是交付方当时的数量，本轮只记录实际执行的 73。
- 临时纯逻辑脚本 `/private/tmp/fast-file-review-m6-r2.mjs` 用 Node/TypeScript 直接加载源码，执行上述 18 组时序；其中 13 组满足产品 oracle，5 组确认 missing 分支的错误状态（含通过真实 initialize/onDrop 回调分别复核 close/reselect 的 2 组）。脚本中的“confirmedResidual”断言是确认故障存在，**不能计作产品用例通过**。未在工程中新增测试或改实现。
- native 仅只读核对登记、恢复、drop 和 release 语义；没有运行 Rust 构建/测试、实际文件打开、退出或原生 driver。此轮没有重新跑 integration-shell，R1 的 18 项结果不能套用为新版本的浏览器通过记录。
- Host“不重插已连接 candidate”的实际 WKWebView 回归仍未独立验证。后续须按 PDF/Markdown/HTML 的“恢复 → 离开 → 保存 → 重回”检查真实 viewport、capture 和持久化结果，不能仅凭页码输入框曾显示 7 宣布修复。菜单/快捷键回声、真实退出/重启也仍待交付后的独立集成审查。

### R2 实际复现版本（SHA-256）

以下 Controller/Store/Router/snapshot/domain hash 是临时脚本实际加载时记录的内容 hash，执行后再次核对一致；native 为相同时段只读核对版本。

```text
bd34c98b260af91c9c9cd648a625d5cb4d532f1ce764c5f946fa9e869df66c01  src/app/controller.ts
66c8b90e7f7574f0039db5d526e64e624720f7962db240dcc75e2fdd9fa62a27  src/app/command-router.ts
a182ce34a023680f43b99415dd7e06544ddd61ea7120ea248434fb66de97979a  src/app/product-renderers.ts
733bc4402d5a1069cc4071b6c3708c94dca8b69088e19cfa5eb79c57eb4a9b41  src/app/document-store.ts
217ff77f4d49ea5626677f84531c39ac21b4db63b104906cbd1c8c83c9c36320  src/domain/document.ts
b13dcf5a8b4367caffc125294e19d0712ff1caf902181d60908a66824997c0ed  src/session/snapshot.ts
ceb171a5521ef0283bc075d0bfea4819536ffe5b320132b6c52bcb07d53676d0  src/native/client.ts
f40ffaa950f1f2cb7fa4bc2d339acf84794e41a3b5c369887d36dd1764639595  src-tauri/src/registry.rs
17f87d958b529e8b47608a927046a536d09f2053df6e42096af0b6198fb6697e  src-tauri/src/session.rs
4ceb1f7afecbddac61d25f0b87ae016e62a02deb9deb7358431f142bfc0740b8  src-tauri/src/main.rs
b32da95216c637dd54a72ad8dbd3e2f9168857874baa6bb90020a06f114fd99c  src-tauri/src/broker.rs
44cabcad850ace931817bab92e02aa0766e691a4f6edbda67e78d469d654efe9  tests/domain/controller-order.test.ts
25d38f2784f01691623d93e2e0836fc4047da462dac8b680bbf377962b2b91bc  tests/domain/command-router.test.ts
4e2d88de7cde492c749ed23f0c93692aadfddaba1349d117eab0b1633bdc4a4e  tests/domain/vitest.config.ts
ba2121394ed357324829cd922d295f2e10ba28b3a7820ba96c0f73bcca074cd5  /private/tmp/fast-file-review-m6-r2.mjs
```

审查开始时 controller 是 `c0b3e4bd…`，加载复现时已为上表 `bd34c98b…`；最终结论只对应实际加载并复核的版本。F03 的 missing 残余已落盘，等待 M6 修复后保留上述两条入口及 release 等待时序再次复查。

## 独立复查 R3 · 2026-11-30 15:07–15:10（Asia/Shanghai）

**M6-F03 关闭；M6-F01/F02 维持关闭。** R2 的 missing close/reselect 两条实际入口、flush/release 等待交错均已满足原产品 oracle；本轮没有新增可行动发现。此结论只关闭上述三个具体问题，不代表产品完整验收通过。

### 最终修复与原 oracle

本轮开始时读到 `'missing'` 所有权哨兵方案；M6 随后将终版收敛为：`registry.rs:344–346` 在锁内把 **None owner 仅解释为 missing 占位清理**，删除 missing 记录后立即返回，不接触 documents/leases。有 UUID 时才比较当前 registration_id，并按匹配结果回收正文登记。按 ID 无条件清理的 `release` 留在 `#[cfg(test)]` 方法中，生产 IPC 仍调用 release_owned。Controller close/reselect 继续传 DTO 的 registrationId；恢复失败项的 undefined 因而安全映射到 None。以下结论对应终版 None 语义，而非最初哨兵版本。

保留 R2 的输入与操作顺序，用临时脚本直接调用真实 Controller.initialize 注册的 onDrop 回调；native registry/Host/Shell/flush 为替身，release 替身与上述终版语义一致。没有同步绕过队列接纳目标。

| 实际入口与交错 | flush 完成/旧 release 完成后的结果 | 最终回收 |
| --- | --- | --- |
| missing B 的 close 等 flush，native drop 登记 B/R2 并排队 | store B/R2 与 native B/R2 一致；reload 的读取 oracle 成功。 | 再 close(B) 携 R2，登记与对应 lease 清理。 |
| missing B 的 close 已发 release、尚在等待，此时 native drop B/R2 | 新 B 与已存在的新 lease 保留；排队接纳后可读。 | 新 B 显式 close 后清理。 |
| missing A reselect 合并到已有 B，flush 等待期间 native drop 原路径 A/R2 | 旧源清理不删除新 A；最终 A/R2 可读。 | 再 close(A,R2) 清理。 |
| missing A reselect 的源 release 已在等待，此时 native drop A/R2 | 新登记与 lease 保留；最终接纳、reload 成功。 | 新 A 显式 close 后清理。 |

两条入口的代表输出（每条均独立执行 flush/release 两种延迟；这里只展示旧占位清理完成、最终显式关闭之前的状态）：

```json
{"operation":"close","active":"B","storeOwner":"R2-B","nativeOwner":"R2-B","oldReleaseOwner":null,"lastRead":{"id":"B","allowed":true},"newReadPreserved":true,"eventuallyCleaned":true}
{"operation":"reselect","active":"A","storeOwner":"R2-A","nativeOwner":"R2-A","oldReleaseOwner":null,"lastRead":{"id":"A","allowed":true},"newReadPreserved":true,"eventuallyCleaned":true}
```

另重跑 R2 的正常恢复 B/R1 → 重开 B/R2、实际本地链接重开、同 ID/合并到已有 ID 的 reselect，以及无重开时 missing reservation 的清理；均通过。registrationId 仍不进入持久化内容，恢复使用新原生 DTO 中的运行时 owner。临时纯逻辑调用中，旧 missing 清理后已存在的新 lease 保留；Rust 终版同样在清理 missing 后提前 return，没有执行 lease 删除分支。

### F01/F02 不回归与执行证据

- 重跑 F01 的原 acceptBatch 顺序与真实 beginLinkIntent/gesture/resolve 顺序，最终均为最新 D；更早排队的 C 未覆盖 D。
- 重跑 F02 的迟到新目标单次释放、已有 D/R1 的迟到 R2 不激活但更新 owner、随后 close(D,R2) 最终清理，以及 discard release 等待期间的新链接/native drop；均通过。
- 临时 `/private/tmp/fast-file-review-m6-r3.mjs` 共 **20 组纯逻辑时序满足产品 oracle**；保留 R2 临时文件不变，终版脚本按当前 Rust None 语义重跑。审查中间曾遇到实现从哨兵改为 None、替身尚未同步的版本交错；该中间运行不用于产品缺陷或关闭结论。
- `./node_modules/.bin/vitest run --config tests/domain/vitest.config.ts`：**8 文件、74/74 通过**（最终运行 15:09:21，1.11 s）。`npm run typecheck` 退出码 0，无诊断。
- `/Users/newmac/.cargo/bin/cargo +stable test --manifest-path src-tauri/Cargo.toml --locked --offline broker::registry::tests::`：最终运行 **3/3 通过，13 项过滤**；包括 missing 占位清理后新登记仍能真实 broker.begin、旧 UUID 释放不删除新登记、登记/drop claim。只运行已有 Rust 单元测试，没有启动原生窗口或 driver；不将过滤项记为通过。

### R3 版本与边界

本轮源码只读，仅追加本报告；没有修改实现、依赖、配置或工程测试。以下 SHA-256 对应终版实际加载的 TS 与最终 Rust 测试时只读核对的源码。开始时的 Controller `50d52fc1…` / registry `85c6aef2…` 是中间哨兵方案，已由下表 None 语义版本替代。

```text
b27b344cbcd596dc34b8c2da418658cd7e26448d8782fd38e9240d7f77849357  src/app/controller.ts
66c8b90e7f7574f0039db5d526e64e624720f7962db240dcc75e2fdd9fa62a27  src/app/command-router.ts
a182ce34a023680f43b99415dd7e06544ddd61ea7120ea248434fb66de97979a  src/app/product-renderers.ts
733bc4402d5a1069cc4071b6c3708c94dca8b69088e19cfa5eb79c57eb4a9b41  src/app/document-store.ts
217ff77f4d49ea5626677f84531c39ac21b4db63b104906cbd1c8c83c9c36320  src/domain/document.ts
b13dcf5a8b4367caffc125294e19d0712ff1caf902181d60908a66824997c0ed  src/session/snapshot.ts
0de61fad23051f2cc3a7dfdbca04fd5d5f45d8b9507d60c12428a55c1e40d5b0  src/native/client.ts
02715919fd7604b492235d73a6761da50bd1dd61ab4ed838c04077122e94efa5  src-tauri/src/registry.rs
17f87d958b529e8b47608a927046a536d09f2053df6e42096af0b6198fb6697e  src-tauri/src/session.rs
1e6a5b9d14c9c3bd77154efb7c502ddd280d75e5d02b6bb7e372fa21750ca808  src-tauri/src/main.rs
b32da95216c637dd54a72ad8dbd3e2f9168857874baa6bb90020a06f114fd99c  src-tauri/src/broker.rs
94b3cc30d432264cd1cbbed171504d5a4d2215e7da15457f9db10597bcf1a9e9  tests/domain/controller-order.test.ts
25d38f2784f01691623d93e2e0836fc4047da462dac8b680bbf377962b2b91bc  tests/domain/command-router.test.ts
4e2d88de7cde492c749ed23f0c93692aadfddaba1349d117eab0b1633bdc4a4e  tests/domain/vitest.config.ts
cc5ecbe84283655e3830e3476d07ae59f48bdf1f5f84c9c33022b5c2c489a2cb  /private/tmp/fast-file-review-m6-r3.mjs
```

本轮没有 GUI/CUA/浏览器/native driver 操作，没有占用 4466。协调方告知的 PDF 页 7/150%、picker、可信本地链接、Cmd+W/Cmd+Q 结果属于协调方实测，不转记为本 reviewer 已独立执行。Host candidate 连通性与三格式“恢复 → 离开 → 保存 → 重回”的完整 WKWebView 独立回归、原生 Paste 菜单修复仍不在本轮通过范围。

## 测试观测接线短审 · 2026-11-30 15:39–15:42（Asia/Shanghai）

**限定结论：所读版本的测试观测接线未发现可行动功能或生命周期问题；正式产物隔离仍须构建后扫描确认。** 仅审 Vite flag、main 动态入口、ProductRendererObserver、acceptance probe、M3 的 optional onOutput 接点和 release 环境清理，没有执行 build/GUI/浏览器/native，也未改实现或其他报告。此节不构成任何完整产品 AC 验收结论。

- `vite.config.ts:8` 仅在 `FAST_FILE_ACCEPTANCE_BUILD === '1'` 时定义 true；`main.ts:11` 仅 true 分支动态导入 observer。未发现其他运行时静态导入 observer 的入口；其依赖为 type-only。release 脚本在子进程执行 frontend build 之前删除该 flag，后续 build/tauri 子进程都使用同一个清理后的 env。源码具备正式 false 分支消除的前提，**本轮没有查看最终正式包，不能仅凭 env 清理宣称 observer chunk/probe global 已不存在**；由 root 的 false 构建与静态产物扫描完成该证据。
- product-renderers 的 observer 参数可选；无 observer 时保留原 diagram service/adapter 路径，不注册 probe。每个 service 的 dispose 及 observer 返回的清理函数都交给同一 context.resources；Host disposeRun 先 abort，再释放 adapter/read scope。probe 在 abort 时删除该 document/generation 的 runs/outputs，scope dispose 再移除 abort listener 并幂等清理，未调用 controller.dispose、改 DOM 或向产品发回操作。
- 只读审查 M3 `service.ts:285–294`：onOutput 位于真实清理/预算预留、图片 decode、viewer 挂载和 ready 状态通知之后；再次检查当前 generation/attempt/signal、同一 lease、ready 与 image.isConnected，才发布冻结的标量/string 快照。cache hit 走同一提交出口；onOutput/onEvent 异常均被 service 隔离。已读取新增三个 observer 浏览器用例，但**本轮未运行这些浏览器用例**，不把其存在记为执行通过。
- 临时纯逻辑脚本直接转译并调用真实 `createAcceptanceObserver`，用假的只读 controller、window/document 和真实 AbortController 检查：64项淘汰、恰好4MiB边界、超限省略、同 key 替换记账、活动文档选择、未登记/已取消 run 的迟到输出忽略、返回输出副本、只读 global、abort/dispose 幂等清零，以及 abort listener 移除。均通过；controller.dispose 调用数为0。4MiB 是保留 SVG 字符串按 UTF-16 的计账上限，64 是保留输出项上限，不是应用总内存承诺。
- 同一纯检查执行真实 Vite config 的定义表达式（不调用 plugin/build）：flag 未设置、`0` 均为 false，`1` 为 true；静态确认 release 的删除顺序及 spawn 传递清理后 env。`npm run typecheck` 实际退出0，无诊断。

观测解释边界：`snapshot.maxActive` 当前取各 run **单独 active 数的最大值**，不是同时存活 run 的 active 总和；它不能单独证明全应用并发≤1。probe 的 outputs 是本 run 已提交结果的有限历史，不能单凭其存在证明图像当前仍可见或仍持有 lease；原生测试仍须结合实际 ready/decoded/visible DOM 和生命周期检查。这里记录指标的实际含义，不将未执行的全局并发、RSS 或原生验收登记为通过。

关键版本 SHA-256（开始与结束核对一致）：

```text
cba2816c47607f75d7b76c11c31a513db0d29345d04391a38eedbe782f7d47ee  vite.config.ts
d03dc2ab8a6318173928032362d5981031638291558bb24688ffa469a6d7514e  src/main.ts
6bf83d898c0f6f501c167b4be16dafa8411ba4c1610834fe9a1a7483a9ae2e57  src/testing/acceptance-observer.ts
3775991bd10d40c4f4defd7e1e23e49d1aac46f54dc742b48ed28167615f35d1  src/app/product-renderers.ts
ae7d474a17a0b6ece264902f5793c263007e6a819361c61279db8373e4c9c828  scripts/release.mjs
4ef9f580cc5a8ace11ed723c3e1c994d794afb09e940eba9cc95047fcc270879  src/renderers/diagrams/service.ts
60e589207a9d887f47b11ecc0839a9dc6edb82e5f44ba0398630049d3e586df4  src/build-flags.d.ts
1647ee9143a4e6934765e88d47df0bb64226868d7e49c05b68decbba79fd0b25  /private/tmp/fast-file-review-acceptance-observer.mjs
```

## 窗口内容区恢复短审 · 2026-11-30 18:28–18:30（Asia/Shanghai）

**限定结论：当前换算公式、原生接线和空会话初始化未发现可行动问题；真实连续重启仍待 root 的严格证据。** 仅只读源码、安装依赖、README/交付记录，运行独立纯Rust与领域测试；未启动 GUI/native、未使用4457、未编译共享产品或Cargo target。

核对 `window_geometry.rs:68–104` 与 `main.rs:305–357`：实测 chrome=`(outerPhysical−innerPhysical)/windowScale`；monitor 工作区单独除以 monitorScale，未混用两种 scale。先从工作区扣除 chrome，再对保存的 CSS/WebView viewport 作下限800×560及屏幕上限钳制。普通 inner setter 直接请求viewport；macOS Visible/Overlay 的 FullSizeContentView setter请求 `viewport+chrome`，minimum_setter采用同一换算，没有固定32px常量。零chrome不补偿；过小工作区/非有限测量返回错误，不偷偷降低viewport下限。

独立阅读已安装官方依赖源码，确认该特殊路径有实现依据：tauri-runtime-wry 2.11.4 的 Visible/Overlay 开启 fullsize_content_view，Transparent 不开启；SetSize/SetMinSize分别进入Tao set_inner_size/set_min_inner_size。macOS runtime的inner_size对本产品单WebView测量WKWebView frame；Tao 0.35.3的setter最终进入NSWindow.setContentSize，monitor工作区来自NSScreen.visibleFrame。因而本修复没有把所有平台setter误称为outer size接口，也没有给Transparent/普通平台套用标题栏补偿。

`controller.ts:132–135` 对初始空会话与有文档会话均调用 setWindowSize；revision>0的空会话保留其layout，首次revision0按默认layout初始化。flush仍从window.innerWidth/innerHeight记录CSS尺寸，不把outerHeight写进session。应用setSize异步完成后的最终真实viewport及屏幕钳制由resize/flush更新；模型测试不能证明这一真实事件时序。

本 reviewer 实际执行：

- `/Users/newmac/.cargo/bin/rustc +stable --edition 2021 --test -D warnings src-tauri/src/window_geometry.rs -o /private/tmp/fast-file-review-window-geometry-tests`，随后运行该独立二进制：**8/8通过，无告警**。覆盖1/1.25/2 scale、0/28/32/48实测差值、普通setter、零差值/无monitor、工作区钳制/最小值/非法值及三轮往返模型。
- `./node_modules/.bin/vitest run --config tests/domain/vitest.config.ts`：**9文件、77/77通过**，18:29:11，1.02s；包括真实initialize的空会话恢复与flush CSS尺寸3项。没有将模型三轮当作真实三次重启。
- 本轮与布局审查同次 `npm run typecheck` 退出0，无诊断；未运行新的native session验收。

root回传的新native phasepass/严格高度一致属于其执行证据，尚未由本 reviewer检查原始记录；连续3次正常退出/重启需要比较每轮真实window.innerHeight与落盘layout一致、无递减，同时保留viewport下限和work area限制。这些验收状态不由本节提前关闭。

```text
5b22f0af14e75f6b2bd0502c6591c3f8e698db03927ce35e6006ac2b92ae4a08  src-tauri/src/window_geometry.rs
dd6b72bbfc0ed73f7ab4f3bfce7d021477f8ef5aa0b132839507f15e9ee6a58c  src-tauri/src/main.rs
38145b7cfc5c8a6682695192a040f87807cf5b5748c501ae5a8ddec4e71c89cc  src/app/controller.ts
a3bd351a03c647c337ad37c5234198939a3da67ae79296b6c2042d83897143f0  tests/domain/controller-window.test.ts
```

## M6-F04 · P2 · v4 原生恢复证据显示 native frame 与 CSS viewport 不等价 · 2026-11-30 18:36–18:40

**当前打开，待 M6 修复及真实复验。** 上一节仅源码/模型的“未发现”不能扩展为原生恢复通过：新证据说明公式采用的测量前提并未覆盖该 WKWebView 环境。本 reviewer 没有启动GUI/native/shared build；以下原生数据来自root的实际运行，本轮亲自执行的是文件/截图/安装源码核对。

### 确认的失败与版本身份

- `test-results/acceptance/native-restore-1-v4.log` 与对应case JSON，runId=`74e93e77-8210-4369-88eb-b290d970a369`：N11/AC-22严格layout比较，预期`1180×576`、实际磁盘layout=`1180×560`；sidebarVisible/outlineVisible均为true，只有高度不同。
- 首次读取的 `.../evidence/session-expected.json` 是revision820、高576，SHA-256=`08497b378072ff8457bbfd644bff79a35d10384a4eca8a5118fd100af77c2040`。审查中root继续复跑并覆盖该同名文件为560，故**此历史hash只标识首次读取版本，不把当前同名文件混当原576基线**。原失败log/case JSON仍保留576→560的明确差异。
- environment/build-info核对同一v4 executable SHA-256=`b3c2c842a7bf003b1d1869c8c05622ba0e01920f9957726b818ec85583c50adf`；本次不是把不同二进制的通过/失败混用。
- 原失败PNG为2360×1152物理像素；已读driver macOS源码，其截图经WKWebView.takeSnapshot获取，截图尺寸不能独自替代CSS viewport测量。此前只看到磁盘560时，曾考虑disk predicate可能取旧快照；下项同时记录的真实CSS证据进一步排除了“只看磁盘即可解释”的不足。

### 新增独立几何证据与源码定位

root随后复跑的同v4构建新增 `.../evidence/window-geometry-f2d88d32-5fec-40ec-8d6e-302eafc6a629.json`（18:38:40，**另一个create run，不能与原restore当成同一时刻**）：

```json
{"driverWindowRect":{"width":1180,"height":560},"css":{"innerWidth":1180,"innerHeight":528,"devicePixelRatio":2,"screen":{"availWidth":1512,"availHeight":888}}}
```

即原生frame高560时，实际阅读布局viewport只有528，低于修复声明的560内容下限。`src/session/schema.ts:131`又会把窗口高度钳至至少560，因而磁盘560可掩盖真实CSS528。root原v3仅800×560的通过不能证明非最小高度稳定，也不能从磁盘最小值推导内容区已正确。

**精确位置**：`src-tauri/src/main.rs:305,334–357`把Tauri inner/outer测量交给纯模型后直接set_size；`window_geometry.rs:63–65,87–95`把outer−inner差值同时作为CSSviewport到native setter的补偿，并作为最小值补偿。安装的tauri-runtime-wry 2.11.4 `inner_size` 实际读取WKWebView的NSView.frame；它不是JavaScript的window.innerHeight。Visible/Overlay启用FullSizeContentView这一源码事实仍正确，但不能据此断言frame与CSSviewport间没有额外差异。当前原生命令没有接收/核实真实CSSviewport，setter后也没有用CSS测量完成恢复后置条件。

**最小产品顺序 / 预期实际**：保存正常会话内容高576 → 正常退出 → 同构建正常重启 → N11在读取20条文档后比较layout。预期同屏条件下CSSviewport和最终落盘layout仍576；实际已确认磁盘写为560。另一次同构建直接几何采样确认frame560/CSS528，说明下限也未按内容区成立。对应AC-22窗口布局恢复、product布局与会话持久化要求。没有将相差16px凭空断言为标题栏恰好16px；原失败缺少调用前后native测量，精确数值来源仍需M6/root的配对几何记录。

**修复后oracle**：区分native frame/WKWebView frame/真实CSSviewport三者，按实际内容区闭环恢复；不同window/monitor scale、Visible/Overlay/普通setter仍使用各自正确单位，不能加固定32或放宽验收容差。至少以明显高于最小值的576/704建立新基线，正常退出重启连续3轮，每轮真实CSS尺寸与最终落盘相同、无递减；另测最小CSS800×560，不能只验证native frame或schema钳制后的560。保存前等待真实恢复稳定，最终退出快照也必须与恢复前基线匹配。

原测试仍有一个证据采样边界：restore的`disk(value=>value.documents.length===20)`并不等待本轮resize/保存revision，create预期也在normalExit之前取得。需结合真实CSS和正常退出后的最终disk保留严格结果，不能仅靠修改该predicate掩盖上面已见的CSS528；也不能凭一次旧disk差异就跳过几何验证。

本轮没有新增实现或工程测试，也没有把前8项纯Rust模型变成真实原生复现。原模型三轮每次人工设定`saved=setter−32`，能够证明给定假设下代数自洽，无法检测该frame/CSS差异；后续模型与真实checkpoint都须覆盖这一输入差异。

证据与审查版本：

```text
5b22f0af14e75f6b2bd0502c6591c3f8e698db03927ce35e6006ac2b92ae4a08  src-tauri/src/window_geometry.rs
dd6b72bbfc0ed73f7ab4f3bfce7d021477f8ef5aa0b132839507f15e9ee6a58c  src-tauri/src/main.rs
38145b7cfc5c8a6682695192a040f87807cf5b5748c501ae5a8ddec4e71c89cc  src/app/controller.ts
6f5181ff0afecb74b75303cb14d3a2809b6e32c56f727c1976ad7a47909d96e3  test-results/acceptance/native-restore-1-v4.log
35e31c6559ec9c09cfe576eb746a888e568d1cf7b30fd84aa9bdc8177528c5c0  /private/tmp/fast-file-acceptance-v4-20261130/evidence/environment-session-restore.json
3e50b3498efa893df6759473e456251d650d9371365300818062eb286e2fd91e  /private/tmp/fast-file-acceptance-v4-20261130/evidence/session-restore-N11_AC-22_20_mixed_references_retain_pins_layout_and_three-format_positions_across_normal_exit_restart.json
70ef5725a55655a1a4751b8ae1ca51a6c3055bcfe3c7affd14fa2fa0aa3ab1f2  /private/tmp/fast-file-acceptance-v4-20261130/evidence/window-geometry-f2d88d32-5fec-40ec-8d6e-302eafc6a629.json
5fdcc0bb327205380ab736c6e9ec7a9210ef63377d0198169d80f28ec0127424  tests/acceptance/session.native.spec.mjs
d9e938e200cad56b2779f104c73ba18e040aaefea89b232e48777d1b702fffe1  src/session/schema.ts
```

18:41补记：M6正在并行引入真实CSS viewport采样与新模型。已观察到新`window_geometry.rs`=`1266d404be3be312638ae1cc1b0a02ae637b3f42300e3f2bb9091793743a4e07`、`main.rs`=`2f97fb539cbab0b72156d7ae013916461cf5f8ba8401b13ac8edb5db538d4f95`；这些属于修复中版本，不是上表v4失败实现。其最终源码/测试与真实重启后置条件尚未在本节关闭，F04保持打开等待交付复查。临时只读检查未确认额外独立问题，不把并行编辑产生的中间状态登记为新缺陷。

## F04 新源码复查 / M6-F05 · P2 · CSS 测量回调无返回时无限等待 · 2026-11-30 18:46–18:50

**必要发现：新增M6-F05/P2打开。F04的新几何修正有针对性，纯Rust9项通过，但真实v5非最小窗三轮恢复未由本 reviewer核验，F04继续等待原生证据。** 本轮只读main/window_geometry与安装API，运行独立纯Rust，不启动GUI/native/shared build；不扩展审查其他模块。

### M6-F05 最小触发、位置和预期

- **精确位置**：`src-tauri/src/main.rs:308–312` 的 `receiver.recv().await` 没有超时/取消边界；`:324` 的首次采样和`:388`的应用确认都调用它。`:387`的8次仅限制收到回复之后的重测数量，不能限制一次永不返回的callback。
- **最小顺序**：Controller.initialize恢复session → `controller.ts:134` await setWindowSize → eval_with_callback请求被接受（返回Ok），但WebView未交付回调且该callback仍被持有 → `viewport_size`一直pending。因此初始化永远不能走到`:137`活动项RELOAD及`:138`排队drop处理。相同情况发生在任意一次setter后的确认也会卡住该命令。
- **预期**：CSS测量无返回时在有限期限内返回WINDOW_FAILED，让现有Controller错误处理继续加载可读正文；迟到结果不再影响本次恢复。应用确认应有总等待边界，不能把8次响应计数当作超时保证。
- **实际**：代码只有channel收到值/发送者被drop才结束，无计时或外部取消路径。主WebView卡住而callback未释放时，8次循环本身尚未前进，命令不会返回失败。对应F-09可恢复错误、AC-22正常会话恢复的有限完成及系统设计的异步等待边界。该问题是新采样接线引入的等待回归，区别于F04的尺寸换算。

已从当前main原样提取完整viewport_size函数体到临时Rust harness（没有重写该函数的等待逻辑），注入只记录/保留callback且返回Ok的Webview替身，channel为可轮询替身。首次poll及25ms后再次poll均为Pending；8次循环还未开始。显式drop callback/sender后才返回WINDOW_FAILED。这个纯逻辑oracle验证函数的“无回复且sender仍活着”分支，不冒充真实WKWebView挂起或Tokio调度实测；源码上的无限recv是其结论依据。

```text
exact viewport_size body: eval accepted, callback retained without reply -> Pending; 8-attempt loop has not begun
explicit callback drop -> WINDOW_FAILED; no internal timeout path exists
```

### 几何及应用确认的限定结论

新模型用实际CSS observed_viewport与native inner/outer分别求fullsize/普通setter的补偿，保留monitor/window各自scale和工作区上限；读入528 CSS/560 frame时不再误认为无inset。现有9项Rust实际通过，覆盖560/576/704/800从528初态三轮模型、普通inner setter额外inset、不同scale/chrome及工作区钳制。只在CSS严格等于plan.viewport时返回成功，8次都有回复但不匹配会返回WINDOW_FAILED，未确认其他独立可行动问题。

不过`set_size`仅排队，8次eval是实际尺寸观察而非原生完成事件；本轮没有凭代码注释证明每次eval必然晚于Cocoa resize。应由root v5日志保留plan与applied及真实CSS/最终disk，验证实际生效顺序。这里不把潜在调度差异虚构为已发生的新缺陷，也不以模型绿签署真实三轮通过。

实际命令：`rustc +stable --edition 2021 --test -D warnings src-tauri/src/window_geometry.rs -o /private/tmp/fast-file-review-window-geometry-v5-tests`及运行该二进制，**9/9通过，无告警**；另编译/运行上面的临时无回调oracle。未运行Cargo全app编译、native或GUI。

```text
2f97fb539cbab0b72156d7ae013916461cf5f8ba8401b13ac8edb5db538d4f95  src-tauri/src/main.rs
1266d404be3be312638ae1cc1b0a02ae637b3f42300e3f2bb9091793743a4e07  src-tauri/src/window_geometry.rs
914d5f7647c8bf2f13244afd934364f28b9ed7acd244bae8bd300a0a9ea8aac6  /private/tmp/fast-file-review-viewport-wait.rs
```

## F04 原生证据复核关闭 · 2026-11-30 18:50–18:51（Asia/Shanghai）

**M6-F04 已关闭；M6-F05 保持打开，待其有限等待修复冻结复查。** 本 reviewer 亲自完成原始证据/测试/二进制身份的只读交叉核对，没有启动原生app或GUI；实际v5 native操作由root执行。关闭范围限于已报告的窗口内容区尺寸恢复损失，不等于全AC-22或全部平台验收通过。

v5固定executable SHA-256=`35d2bd22840eeda99239b0bcc4fd612b94aecd25f55b12e5e1d24a6d2acd1c03`。已直接读取该bundle的可执行文件计算摘要，匹配build-info及create/restore环境记录。`session-expected.json`基线revision1065、layout为sidebar=true/outline=true、**1180×768 CSS**；明显高于560下限，没有再依赖最小值钳制。create的最早geometry采样为736，位于测试显式setWindowSize(1180,800)之前；它不是保存后的基线，不能与768预期混为一次尺寸漂移。

| 正常restore轮次 | runId | 真实CSS viewport | driver原生frame | 结果 |
| --- | --- | --- | --- | --- |
| 1 | `84e2c0ef-692f-4525-a120-67488ec01af2` | 1180×768 | 1180×800 | N11完整case/phase-pass |
| 2 | `4dc06b1b-f1d4-40e3-bc9c-00a299efbca6` | 1180×768 | 1180×800 | N11完整case/phase-pass |
| 3 | `e0acfbc1-f8d6-4ce2-b913-89720efcc3ba` | 1180×768 | 1180×800 | N11完整case/phase-pass |

三轮geometry的DPR均为2，native/CSS相差32且CSS本身无递减；已用独立纯计算断言每轮CSS等于expected的width/height，并把geometry runId与各轮原始日志末尾phase-pass匹配。各轮屏幕availHeight888，800的frame未超过该工作区高度。

只读核对实际N11脚本，restore首先严格deepEqual完整layout；随后验证PDF页2/150%、HTML目标current、离开HTML后再次返回PDF仍为页2；最后回到原活动Markdown、恢复检测动作改变的sidebar/outline偏好，**正常退出之前再次strict deepEqual完整layout**，并走normalExit。三轮完整case通过意味着这两个尺寸检查及后续格式断言均已执行，未放宽高度或丢弃正常退出。每轮独立CSS几何也避免了仅用旧磁盘predicate自证恢复正确的问题。

源码关闭依据沿用已审的新几何main=`2f97fb53…`、window_geometry=`1266d404…`及纯Rust9项；本轮新增的是上述原生证据闭环。未运行新的native/GUI/shared build，未把尚未交付的F05超时路径算入成功。

证据SHA-256：

```text
82ce6beac818094f8ec0d1907f6810e559589d0fb741697e448ccc6325a70449  test-results/acceptance/native-restore-1-v5.log
5035ffd628cc2ce07f87fdb08b9bcf109befcb7aac8e8da32b8fffcd15b6ea41  test-results/acceptance/native-restore-2-v5.log
8d5a7c9d14cd36b00c3bc5fc941ab322467d985c0bc3f4199e0b00729d6df0ef  test-results/acceptance/native-restore-3-v5.log
aa6c034063d6acf35bc58225709581fbdf5e7af766d808a7c805c65d62f48660  /private/tmp/fast-file-acceptance-v5-20261130/evidence/session-expected.json
399c8a6d57f480438e2c3cca65afff8e219393cd6f27153ddeb353f94eaccfd3  /private/tmp/fast-file-acceptance-v5-20261130/evidence/window-geometry-84e2c0ef-692f-4525-a120-67488ec01af2.json
7d9b1c89f09640528b89e27884dadbf0b8d7ca8179bf7d609bd8e6c8c3d747f3  /private/tmp/fast-file-acceptance-v5-20261130/evidence/window-geometry-4dc06b1b-f1d4-40e3-bc9c-00a299efbca6.json
6ee0ef18d825f3fe6668fc82396ba05842463808c7f62a445188eaac0ef2d8fc  /private/tmp/fast-file-acceptance-v5-20261130/evidence/window-geometry-e0acfbc1-f8d6-4ce2-b913-89720efcc3ba.json
5fdcc0bb327205380ab736c6e9ec7a9210ef63377d0198169d80f28ec0127424  tests/acceptance/session.native.spec.mjs
```

## F05 有限等待独立复查关闭 · 2026-11-30 18:51–18:53（Asia/Shanghai）

**M6-F05 已关闭，F04维持关闭；本报告F01–F05均已分别完成其记录范围内的修复复查。** 不据此宣布全部产品AC或发布验收通过。本轮源码只读，未启动GUI/native/shared build，仅更新本报告。

只读核对新 `main.rs:297–319,330,394–401` 与 `window_geometry.rs:3–13`：restore入口只创建一次2秒绝对deadline；首次CSS采样和最多8次应用确认都传该同一Instant。阻塞的标准mpsc接收移入spawn_blocking，`receive_before`按**任务真正开始时到该绝对截止的剩余时间**调用recv_timeout；已过期时直接Timeout，不能用新一次采样重新给满2秒。channel断连、超时、JSON错误、blocking task失败均映射WINDOW_FAILED。等待不占WebView线程；callback只try_send，receiver超时释放后迟到回调得到Disconnected，不会写窗口或继续旧恢复。

复用原F05“eval接受但callback保持存活且不回”的分支，新增已有Rust回归实际使用标准mpsc sender不发送：在10ms测试截止返回Timeout；迟到try_send确实Disconnected。正常值能返回，后续采样即使有排队值也不能重启已过期的deadline。这验证的是实际receive_before函数，而非只根据8次循环猜测有界。2秒约束针对callback等待的同一恢复预算，不将其夸大为操作系统线程调度的严格墙钟上限。

Controller新增用例调用真实initialize，注入setWindowSize的WINDOW_FAILED拒绝后，实际记录showError一次、host.activate(A)一次，活动项仍A、不走“整个会话恢复失败”notice。故原来的初始化无限等待已变为可恢复失败，并能继续正文加载。几何核心模型与此前v5已核查版本一致；未改变strict applied==plan.viewport确认、窗口/monitor scale或补偿公式。

本 reviewer实际执行：

- `/Users/newmac/.cargo/bin/rustc +stable --edition 2021 --test -D warnings src-tauri/src/window_geometry.rs -o /private/tmp/fast-file-review-window-f05-tests`，运行独立二进制：**12/12通过，无告警**，含原9项几何及3项新接收边界。
- `./node_modules/.bin/vitest run --config tests/domain/vitest.config.ts`：**9文件、78/78通过**（18:52:06，908ms），含Controller窗口失败继续正文用例。
- `npm run typecheck`：退出0，无诊断。

本轮未模拟真实WKWebView卡死、未重新运行v5 native；F04的三轮原生尺寸证据仍保留其原构建身份。F05关闭依据是上述具体等待分支、真实接收函数及Controller恢复调用，最终新构建仍由root统一复验。

开始与完成一致的SHA-256：

```text
24397fb085677b9d24e1bce0d41eab2a30786245e7fa1956fdd0d92b6b0644dc  src-tauri/src/main.rs
098520b4cc2b08bd21e48f5d9f82d6a0ecbed7a6e7052f397a2979b13f17ad69  src-tauri/src/window_geometry.rs
38145b7cfc5c8a6682695192a040f87807cf5b5748c501ae5a8ddec4e71c89cc  src/app/controller.ts
16f8ed7e5f86bd4e31cf0a9618f4bc873e636249c0318ee2172b782728aef560  tests/domain/controller-window.test.ts
```

## 清理／壳层补强独立审查 · 2026-12-01

### 资源 SVG 清理入口仍保留 sanitizer 诊断节点

root 本轮在 MD、HTML adapter 与 diagram SVG sanitizer 加入的 `finally` 清理未覆盖 `src/resources/scope.ts:81–82`。真实 `NativeResourceScope.acquireImage()` 仍会通过这一入口清理 Markdown 的相对／data SVG；该入口共享同一个 DOMPurify 实例。

独立最小调用（无原生／外部资源）：用真实 NativeResourceScope、真实 AbortController 与空 client，通过 `acquireImage('data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" onload="void(0)"><rect width="10" height="10" fill="red"/></svg>'), signal)` 取得 lease，读取 Blob 确认 onload 已被移除，然后依次 `lease.dispose(); await scope.dispose()`。Chromium/WebKit 均观察到共享 `DOMPurify.removed` 在前后仍为2项：BODY element，以及 `{attribute:onload, from:svg}`。因此旧 SVG 元素仍由模块级 diagnostic 数组引用，scope/Blob 释放不解除这条引用；直到另一次 sanitize 重置数组。实际证据 `/private/tmp/fast-file-review-resource-sanitizer-oracle.json`。

这是**本轮清理补强的遗漏项**，建议同样仅给本同步 sanitize 加 `try/finally` 清诊断；不能删除 allowlist 或 SVG 功能，也无需改原生服务。该数组只保存最近一次清理结果，本轮没有证明它随20文档轮数累计，更没有把它认作1.13GB RSS来源。这里先交具体可行动入口，不将所有 renderer 清理或RSS记为已通过。完整本轮执行记录与冻结版本稍后追加。

### SVG scope 遗漏项补修复查：已关闭

root补齐后，独立重放同一个真实NativeResourceScope.acquireImage(data:SVG)输入。最终正确隔离的headless空白fixture中，Chromium/WebKit均确认：输出是Blob URL，SVG的onload已剥除且rect保留；真实Image.decode为10×10，decodedNodes=2；两次获取同一URL，第一份lease释放后第二份仍可fetch，最后一份释放后URL已撤销；重复lease/scope.dispose安全。**sanitize完成后和整个scope释放后，DOMPurify.removed均为0**。因此本项诊断引用残留已实际修好，不再作为未解决项。原生读取client为空，此用例不请求系统文件或外部资源。

`./node_modules/.bin/playwright test --config /private/tmp/fast-file-review-cleanup/playwright.config.mjs --grep 'real SVG resource scope' --output /private/tmp/fast-file-review-cleanup-scope-fixed`：**2/2通过，1.4s**。仅重放资源复现；收到最终补修后没有重复扩大其他测试。最初直接Node harness曾因沙箱监听EPERM拒绝；授权复跑的临时空白入口又被Vite默认fallback处理，产生无define的main入口诊断，该次只保留实际资源链“removed=2”的观测，不记为完整fixture通过。最终使用configureServer前置空白入口、显式false define及独立/tmp cache的上述Playwright fixture，不载入产品main，不存在该入口问题。

修前scope SHA-256为`25fd5ada6e47ef0f7acc5a19b502caf74b5eed1f1d03d592e6b4b1ca8c029cd2`；最终`scope.ts:81–85`仅相同策略的try/finally、hash为：

```text
cd346c9f0381891cc961f6950d8476f21f07a456c609e57a6e8c30a71d1bd929  src/resources/scope.ts
68820197b39f2d4e37f27f98ad0b02c0f8488675629a1da59b04859cfea483ca  /private/tmp/fast-file-review-cleanup/oracles.spec.mjs
15c864f08bb371aeb1374da4489d328ff0261c87cf38ed44a5796da372253462  /private/tmp/fast-file-review-cleanup/playwright.config.mjs
6e90f732e15c2358ffc1431538e966c604763b7258ded1befee4a0448a1f01af  /private/tmp/fast-file-review-cleanup/vite.config.mjs
```

### 20文档壳层布局与 renderer 补强范围

只读核对style.css三项约束：grid的唯一行使用minmax(0,1fr)，sidebar和其flex子document-list的min-height为0；列表已有overflow:auto得以收缩独立滚动。未删除列表项、格式功能或焦点行为，未改窗口最小尺寸／session schema。实际测试未用preventScroll掩盖普通focus引发的外层滚动。

本 reviewer最终**独跑** `./node_modules/.bin/playwright test --config tests/integration-shell/playwright.config.ts --output /private/tmp/fast-file-review-cleanup-shell-isolated`：**22/22通过，18.5s**。两浏览器的1512×855与800×560场景均通过：20条长同名混合文件，底部按钮普通focus／scrollIntoView、MD两栏滚动、PDF链接focus及连续阅读、返回列表首项后，toolbar.top=0、sidebar/shell高度=viewport，八个外层scrollTop均0，列表与实际阅读器内层分别可滚动。既有位置／pin／restart、outline键盘／collapse、context menu／modal focus、最小窗overlay、parent CSP／链接／失败重载、reselect、exit失败重试也通过。

首轮把MD和shell fixture并行启动，共享node_modules/.vite依赖缓存，结果为18通过／4失败；四份trace均有`504 Outdated Optimize Dep`，分别是带旧hash `v=9d975bbc` 的markdown-it／markdown-it-task-lists或parse5 Worker请求。没有把这些失败当成CSS／格式缺陷，也没有删断言；停止其他fixture后完整独跑得到上述22/22。原trace保留`/private/tmp/fast-file-review-cleanup-shell`，最终输出在`...-shell-isolated`，JSON reporter为`/tmp/fast-file-m6-browser.json`。后续临时oracle另用/tmp cache避免再次互相覆盖。

其他已实际执行的本轮证据：四范围unit合计144/144、transport4/4、全局typecheck退出0；MD定向22、HTML28、PDF16浏览器均通过；独立HTML／diagram sanitize成功与抛错共2项、真实同ID／不同ID双PDF实例隔离共4项通过。具体检查及版本已分别追加review-m2、m4、m5。本节不把M3完整浏览器套件、全仓unit或root自己的lint结果重述为本reviewer执行。

最终CSS及fixture版本：

```text
fa42d315b9bdfae69e498944c303634856e9259381d012c81e8bce2d6696d29e  src/style.css
737bbfbc5fe7a4a4909cba76f62da6de1ada5986eaa7230b769857581d553828  tests/integration-shell/fixture.ts
6aa8d2465e4b1e2e0481e006a06fe8d646454f1788e364ba942ada3afb42cdd9  tests/integration-shell/shell.spec.ts
```

**本轮范围内没有遗留的可行动发现，源码只读复查冻结。** 只更新各review报告及/tmp独立证据，未修改产品／工程测试／依赖，未启动GUI/native或共享构建。MD早断开引用、共享sanitizer诊断清理、PDF超时本实例资源释放及壳层布局的具体回归通过，不能替代root的新production构建／WKWebView／同PID coalition RSS采样。此前1,118,339,072→1,126,760,448→1,131,610,112B为协调方实际RSS观察，本reviewer没有改用footprint、证明其GC/OS归因或宣称内存预算达标；F01–F05保持此前分别关闭的范围。
