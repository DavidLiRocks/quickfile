# M02-2A 独立编辑生命周期与离开保护实施报告

日期：2026-12-01（Asia/Shanghai）。分支 `codex/0.2-experience`，工作区 `/Users/newmac/Documents/code/fast-file`。本轮仅为独立模块实施与定向验证，供 root 独立 review；不宣称 M1、完整 M02-2、产品集成或 AC 全部交付。接口见 [m02-2a-contracts.md](./m02-2a-contracts.md)。没有 commit/push，没有编辑 execution。

## 实现范围

产品源码仅写入：

- `src/editor/buffers.ts`：生命周期查询/订阅、版本凭据、准备/替换磁盘内容、受保护关闭/clear/dispose、readonly 更新、活动 retain 与 clean LRU。
- `src/editor/host.ts`：单活动 view 的 mount/unmount/切换，按文档保留选区/滚动/软换行，保留初始语言与其他 EditorState 扩展，去重/移除宿主事件与快捷键，动态 readonly，组合边界与工具入口。
- `src/editor/commands.ts`：Markdown 标题、加粗、斜体、链接、无序/有序列表、引用、行内/块代码；HTML 标签包裹；通用插入、源文范围替换与版本化全文格式化。
- `src/editor/source-viewport.ts`：M3A SourceViewport 的真实逻辑行几何、滚动与订阅桥接，暴露为 `host.sourceViewport`。
- `src/app/leave-coordinator.ts`：纯业务 remove/reload/quit/close-window/reselect-merge 流程，保存/对话框/磁盘读取/提交均通过注入边界。

新增测试为 `tests/editor/{lifecycle.test.ts,commands.test.ts,lifecycle-host-fixture.ts,lifecycle-host.html,lifecycle-host.spec.ts,lifecycle-host.playwright.config.ts,lifecycle.tsconfig.json}`、`tests/save/leave.test.ts`。旧 BufferStore/formatter/SaveCoordinator 测试作为回归读取，没有修改。

没有修改 Controller/CommandRouter、UI/style、domain/store/session、NativeClient/Rust、`src/app/save-coordinator.ts`、package/锁文件；没有修改 editor 的 measure/memory/run-browser、旧 fixture 或归档证据。其他 chat 在共享目录的改动保留。

## 数据保护与接口要点

重复 open 保留原正文、权限和保存基线。重载先严格解码并建立候选 EditorState，成功后才进行最终替换；任何解码、容量或读取失败均不触碰旧文本/历史。替换使用调用方提供的新 kind/language/extensions/writable；registration 与原生 baseline 的 retain/transfer/release 继续归 TextSession/root 管理。

放弃凭据绑定 BufferStore 内的具体记录身份、revision、baseVersion；编辑、ACK、关闭后同 ID 重开均使旧凭据失效。凭据不能跨文档使用。close/clear/dispose/replace 任何路径都不能释放未解决保存预约或组合输入；整批生命周期先预检，再一次性应用。明确放弃通过 `discard: captureVersion(...)` 传入，但只有 LeaveCoordinator 收到用户本轮 discard 后才应授予，调用方不能拿自动捕获代替确认。

保存预约、BOM/EOL 序列化、dirty 内容等价判断及历史算法维持既有契约，EOL 文件未改。默认上限仍是单文档 5 MiB / 50,000 行、dirty 25 MiB、history 25 MiB。新增真实默认配额测试覆盖 5 个各 5 MiB dirty 正文刚好占满 25 MiB，以及跨文档超过 25 MiB 历史时整组淘汰；旧小配额预约、组合回退、EOL 样本继续通过。clean LRU 排除 dirty、组合、在途保存和活动 retain，关闭重开不会被旧 retain 释放器误解锁。

EditorHost 用独立 compartment 添加/移除宿主扩展，保留调用方的语言、字段与配置。滚动恢复使用 CodeMirror 公开 scrollSnapshot，避免直接写 scrollTop 后又被后续布局覆盖。内部配置/解绑被生命周期锁拒绝时不产生用户编辑失败通知。普通切换保留 dirty、撤销与选区，不进入离开流程。

工具只操作源文，单组插入/多范围替换/行前缀/格式化各为一次 undo。多选区保留方向；列表/标题排除恰好结束在下一行开头的行。代码分隔符避让已有反引号，块代码在行中选区两端补齐必要换行。HTML 拒绝注入属性的标签名与 void 元素包裹。没有磁盘动作，也没有新增产品查找浮层；查找替换使用调用方提供的源文范围与 expectedRevision。

LeaveCoordinator 先 reconcile 正在保存的目标，再只向用户列出即将丢弃的 dirty 集合。quit/close-window 在每轮等待后重新枚举全部 buffers；部分保存失败停止退出，已成功项保持 clean 与可撤销历史。对话框、保存、读取或异步 beforeCommit 期间发生的新输入重新验证，并重新提示。候选读取未采用时调用 releasePrepared；采用后通过 onReplaced/onClosed 交还旧基线清理责任。

unknown/uncertain/pending 或仍有预约时返回 blocked，保留正文和预约；不提供“忽略未知结果并丢弃”的捷径。调用方先经 SaveCoordinator 查询、授权磁盘核对或确定 abort 解决结果，再重试。没有无条件 finally releaseSave。

`beforeCommit` 可做 session flush；失败不调用 commit。最终 `commit(intent):true` 必须同步。BufferStore 在 callback 期间锁住目标，退出时锁住全局；领域同步 dispatch 引发 configure、旧 host.destroy、嵌套 close/clear/dispose 都不能改变已预检计划。退出的 close observers 也不能重建 buffer。callback 返回后只应用捕获的计划，callback 抛错保留缓冲区；外部领域动作的原子性由调用方负责。**异步 finish_close 期间的 UI/编辑/注册门控由 root 持有**，从 beforeCommit 前冻结直到确定完成/取消，不能将本模块同步锁当作整个异步关闭保护。

SourceViewport 使用 CodeMirror 每个逻辑行 block 的实际高度及高度图，包含 padding、软换行与 EOF，支持双向小数行坐标，未使用整篇百分比。离屏虚拟行遵循 CodeMirror 高度图，后续测量产生 layout 更新；不伪称全篇 DOM 已实测。scroll 包含程序滚动，intent 仅可信 wheel/pointerdown/导航键，订阅可清理，卸载释放 DOM 监听与 ResizeObserver。

## 验证命令与结果

仓库根目录执行，以下为实际执行结果。浏览器新输出写到独立 `test-results/m02-2a-host`，旧 fixture 回归输出写到 `test-results/m02-2a-preflight-regression`，不覆盖归档证据。

| 命令 | 结果 |
| --- | --- |
| `node_modules/.bin/vitest run --config tests/editor/vitest.config.ts` | exit 0，5 文件、100/100 通过，含旧 buffer/formatter 及新生命周期/工具测试 |
| `node_modules/.bin/vitest run tests/save/leave.test.ts tests/save/coordinator.test.ts` | exit 0，2 文件、40/40 通过；保存协调器实现及其测试保持他人所有权 |
| `node_modules/.bin/tsc --noEmit -p tests/editor/lifecycle.tsconfig.json` | exit 0，独立模块及对应单元/浏览器测试类型通过 |
| `node_modules/.bin/eslint src/editor src/app/leave-coordinator.ts tests/editor/commands.test.ts tests/editor/lifecycle.test.ts tests/editor/lifecycle-host-fixture.ts tests/editor/lifecycle-host.spec.ts tests/editor/lifecycle-host.playwright.config.ts tests/save/leave.test.ts` | exit 0，无诊断 |
| `node_modules/.bin/playwright test --config tests/editor/lifecycle-host.playwright.config.ts` | Chromium + WebKit，每种 7 项，共 14/14 通过 |
| `node_modules/.bin/playwright test --config tests/editor/playwright.config.ts --grep 'actual browser typing\|50,000 logical lines' --reporter=line --output=test-results/m02-2a-preflight-regression` | Chromium + WebKit，共 4/4 通过；旧 fixture 打字/独立历史/混合字节、50k 虚拟化及 5 MiB 整次拒绝回归 |
| `git diff --check -- src/editor` | exit 0 |


浏览器测试具体覆盖：配置/语言高亮/选区/横纵滚动/wrap 切换恢复；挂载卸载无重复键绑定；readonly 动态变化；外部事务与重载更新；逻辑 composition 时拒绝切换/工具/卸载及超限整体回退；最终 callback 内同步销毁旧 view 且预检计划不变；不等高软换行的分数行往返、padding/EOF；程序 scroll 与可信 intent 区分及订阅清理。

实现后自查修复了滚动恢复时序、close 接口 expected ID 不匹配、可变 caller operation 影响候选清理、退出观察回调重建 buffer、内部解绑误报 busy 等边界，并加入相应定向回归。独立审查仍应由 root 使用最终代码进行，本报告不替代独立 review 记录。

## 未验与后续接入

- composition 单元与浏览器样本是逻辑/合成事件测试。Playwright WebKit 不是实际 Tauri WKWebView；未声称真实中文输入法、物理剪贴板、原生编辑菜单通过。
- 未接 Controller、产品对话框、真实磁盘保存/重载、session 写盘和原生 finish_close。保存/对话框异步边界使用替身，核心 BufferStore 始终为真实实现。root 的 TextSession 持有保存协调器和原生基线，按契约接入。
- M3A 可使用 host.sourceViewport；真实 Markdown 块同步、预览/大纲、产品工具栏、搜索浮层、原生菜单去重由后续产品接入验收。
- 未执行最终发布构建、真实进程 RSS、安装产物或性能预算。配额是逻辑字节/历史验证，不代表实际内存测量。
- onClosed/onReplaced/releasePrepared 的资源清理由 root 可靠实现并诊断/重试；观察回调的异常不会反转已经完成的内容状态。

## M2D 异步关闭补充

按主集成请求新增 `freezeMutations():()=>void` 与 `mutationsFrozen`。独立引用计数冻结可跨任意 await；release 幂等，多个关闭持有者不会互相提前解冻。禁止新 open/文本 apply/accept/格式化/undo/redo/开始 composition/新 captureSave；仍允许查询、版本凭据、选区/配置、readonly 更新、已有 ACK/release 与最终生命周期关闭/替换。

新增单元验证多个 release 的次序与幂等、异步等待期间所有编辑入口拒绝、旧保存确认/清理不受阻、最终 replace/close/clear/dispose 可执行。新增 LeaveCoordinator 样本由 beforeCommit 持有冻结、commit 启动异步 finish_close，run 返回 completed 后仍不能新建 buffer，只有 finish 结果确定才解冻；session flush 失败由 onStopped 解冻且原 dirty 仍可继续编辑。此处原生 finish_close 为异步替身，不作为真实窗口验收。

补充后的最新单元结果为 editor/formatter 100/100、save/leave 40/40，模块 tsc 与 lint exit 0。root 按契约管理冻结作用域，并继续负责 Controller 注册门控与源文 UI readonly/inert；未知的原生关闭结果保持冻结直到对账。

最新浏览器结果为 Chromium + WebKit 每种 7 项，共 14/14 通过，新增真实键盘输入尝试在冻结期间被拒绝、DOM 与 BufferStore 保持一致、最终生命周期仍允许的样本。并行 Vite 占用项目 command lock 时，仅在本轮新建的独立浏览器配置中为不同端口 1454 使用 `--bypass-lock`，没有停止或复用他人的服务器。

交接前最近一次全仓 `npm run typecheck` 为 exit 2：并行新增 `src/app/editing-runtime.ts:7` 引用尚未存在的 `../ui/reading-workspace`，以及该依赖缺失引起的第 51–52 行参数隐式 any。此前 preview/integration-shell 的临时类型错误已消失。上述文件不在本轮独占范围，未修改；模块范围 tsc/lint 通过不能替代集成完成后重跑全仓检查。
