# 0.2 验收覆盖索引

日期：2026-12-01（Asia/Shanghai）。当前实际 0.2.0 候选为 **6680fc92107a**；只读静态审计无 failed。54 个完整 AC / 254 个完整行为检查点仍全部 **unverified**。本文逐条引用规范原场景及细分检查点，不以静态子项、区间或文件存在推断完整通过。

机器索引：`tests/acceptance-02/coverage-plan.json`。契约：`m02-4b-contracts.md`。运行 `node tests/acceptance-02/audit-coverage.mjs` 仅校验覆盖文档结构及漂移。

## 当前候选：6680fc92107a

完整 sourceFingerprint：`6680fc92107ab4abd7ccfe7c6199dc3e2e28296da559a75764a5e447e6deef69`。M4B 用冻结的同一套工具重新读取实际 receipt/app/dist/DMG：主审计 **14 passed / 0 failed / 4 unverified**，details **11 passed / 0 failed / 1 unverified**；两者 exit2 表示整体 unverified。证据为 `tests/acceptance-02/evidence/6680fc92107ab4abd7ccfe7c6199dc3e2e28296da559a75764a5e447e6deef69/` 内的 `static-audit.json`、`static-audit-details.json`、`static-audit-summary.md` 和 `coverage-static-map.json`。

通过的静态子项包括：实际0.2.0/default/arm64/receipt/全部source-inputs；253离线文件、图谱、四个外部worker、48个literal资源引用、PDF内嵌raw worker、Python/Go WASM；完整probe标记扫描0命中；440条notice无空原文、22补充原文/锁/commit绑定、Viz Graphviz16.1.0/Expat2.8.5及Prettier/acorn；最小34权限/CSP、31扩展及gitignore/env关联tag；ad-hoc签名完整性。root对本份DMG实际readonly mount、内容比较、隔离copy和strict codesign的新记录已绑定，M4B重新读取全部4个实际安装副本文件hash，未继承旧候选安装结果。静态预算绑定实际253文件：installer **10059888 bytes**、shell **174193 gzip bytes**、diagrams **2313213 gzip bytes**。

当前候选有29个candidateParts，均明确仅为静态或安装副本完整性子项，**不提升完整检查点状态**。PRODUCT-004独立22/22复验的9份源码hash与本候选source-inputs一致，只建立源码范围映射。M4B未启动app、未挂载DMG、未改用户会话或默认关联。正常安装入口/真实WK运行、物理IME/Finder/Dock/系统操作、IPC/端口/网络观察、当前候选P95/RSS、依赖增量完整结论均未验；未公证，无stapled ticket，未做Gatekeeper评估，外置dist与Tauri内嵌资源逐字节对应仍未证实。旧visible15项及后续hidden/timer前提不足的native回合均不继承。

## 历史候选（均 superseded / static failed）

- **42871f08835a**：22条notice缺原文（21项mandatory失败，另1项平台包实际分发范围未验）；其前端也含`preflight_samples`。初始details遗漏此marker，原始报告保留；`probe-scan-retrospective.json`用冻结的完整主扫描集合对保留产物确认命中，覆盖索引已将原probe-exclusion子项更正failed。其余历史子项与安装结果只属于该旧候选，不能迁移。
- **fe9062737f57**：440条notice无空原文，22补充许可/Viz/Prettier均通过；唯一实际静态失败为`assets/main-BbBvGCu-.js`中的`preflight_samples`未用facade。default Rust未注册该命令，不据此宣称原生权限已开启。完整details和安装证据留在其完整指纹目录；后续6680fc产物已按相同规则重新审计。

后文逐AC缺口是原准备计划的历史操作目标；当前已完成的**静态子项**以本节及机器索引candidateParts为准，其余运行目标继续未验。所有原0.1未被明确取代的回归要求仍保留。

最终coverage结构审计exit0、errors=[]；历史M2B报告因随后追加取消ACK修复和可见性诊断而出现reportDrift，原hash及旧运行范围保留，不作为当前候选运行通过。当前工具自测16/16、scoped lint通过；同日准备阶段13/13仅为历史记录。至此冻结工具、索引与报告。

## 已执行的部分证据（与最终 AC 分开）

以下是既有报告中的实际结果，M4B 未重跑。这些报告绑定各自历史快照/fixture，不适用于最终候选；源报告后续变化会被审计标记。

| 证据 | 层级 | 状态 | 实测范围与限制 |
| --- | --- | --- | --- |
| [M0A](./m02-0a-frontend-preflight.md) | logic/browser | passed | 67 logic + 14 Chromium/WebKit preflight; prototype timings/assets only |
| [M0WK](./m02-0b-editor-wk-validation.md) | isolated-WK | passed | 20 isolated WK fixture checks; 0 composition events; no production CSP/product IPC |
| [M1A](./m02-1a-implementation.md) | logic/Rust | passed | 114 domain + 57 Rust; v2/order/migration; not installed UI |
| [M1B](./m02-1b-review-fixes.md) | browser/logic author rerun | passed | 74 browser + 22 focused unit + original 2 probes author rerun; independent recheck pending |
| [M2A](./review-m02-2a.md) | independent logic/browser | passed | 10 probes + 140 module unit + 14 browser per independent review; native transport replaced |
| [M2B](./m02-2b-implementation.md) | default-native isolated-probe | passed | 64 Rust each feature; 21 default runtime assertions + driver absence/quit; separate 9 test-shell checks; final product UI not exercised |
| [M3A](./m02-3a-implementation.md) | logic/browser | passed | 8 preview + 52 legacy MD + 28 HTML browser; no final install or final performance |


## 54 项逐场景索引

### AC02-01 — unverified

来源：[docs/specs/0.2/acceptance.md:24](../../specs/0.2/acceptance.md#L24)；F02-01。

操作：依次加入 A/B/C，再激活 A/B、保存、重载；同时间戳再批量打开。

通过条件：名称为“阅读列表/固定阅读”；默认 C/B/A，同时间戳遵循输入次序；上述动作均不重排。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-01.01` 加入A/B/C及分组名称；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-01/01/result.json`。
- `AC02-01.02` 同时间戳批次输入序；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-01/02/result.json`。
- `AC02-01.03` 激活A/B不重排；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-01/03/result.json`。
- `AC02-01.04` 保存/重载不重排；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-01/04/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/domain/order-v2.test.ts`：adds in input order; anchor moves/pin edges; duplicate registration baseline; synchronous adjacent navigation。
- `tests/domain/document-store.test.ts`：native identity dedupe; MRU close fallback; stale success/error/view rejection; reselect target preservation。
- `tests/integration-shell/shell.spec.ts`：three adapters positions/restart; outline keys/collapse; command echo; overlay; CSP/reload/link behavior。

遗漏与实测目标：正式保存/重载及同时间戳批次重启。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-01/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-02 — unverified

来源：[docs/specs/0.2/acceptance.md:25](../../specs/0.2/acceptance.md#L25)；F02-01、F02-02。

操作：手动排成 B/A/C，再打开新 D、重复打开 A 和其符号链接，重启。

通过条件：新文件置顶为 D/B/A/C；重复项仅激活；重启保留显式顺序与分组。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-02.01` 手动B/A/C后新D置顶；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-02/01/result.json`。
- `AC02-02.02` 重复A及符号链接只激活；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-02/02/result.json`。
- `AC02-02.03` 重启两组/显式顺序；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-02/03/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/domain/order-v2.test.ts`：adds in input order; anchor moves/pin edges; duplicate registration baseline; synchronous adjacent navigation。
- `tests/domain/document-store.test.ts`：native identity dedupe; MRU close fallback; stale success/error/view rejection; reselect target preservation。
- `tests/domain/session-v2.test.ts`：v1 visible-order fixture migration; code/text preference and preferred width roundtrip; strict invalid snapshots。
- `tests/integration-shell/experience.spec.ts`：single-row/action width; 300ms/30px/s animation; ID anchored drag/cancel/edge scroll; keyboard order; width/split geometry/restart。

遗漏与实测目标：正式系统符号链接重复与磁盘会话恢复。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-02/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-03 — unverified

来源：[docs/specs/0.2/acceptance.md:26](../../specs/0.2/acceptance.md#L26)；F02-01、F02-02。

操作：按钮固定 A/B、取消 A、重新固定 A。

通过条件：固定按 A/B 后变 B，再变 B/A；取消时 A 在阅读列表首位，未改变其他条目相对位置。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-03.01` pin A/B顺序；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-03/01/result.json`。
- `AC02-03.02` unpin A到阅读首位；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-03/02/result.json`。
- `AC02-03.03` repin A到固定末尾；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-03/03/result.json`。
- `AC02-03.04` 其他条目相对序不变；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-03/04/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/domain/order-v2.test.ts`：adds in input order; anchor moves/pin edges; duplicate registration baseline; synchronous adjacent navigation。
- `tests/domain/document-store.test.ts`：native identity dedupe; MRU close fallback; stale success/error/view rejection; reselect target preservation。
- `tests/integration-shell/experience.spec.ts`：single-row/action width; 300ms/30px/s animation; ID anchored drag/cancel/edge scroll; keyboard order; width/split geometry/restart。

遗漏与实测目标：安装版按钮/分组落点。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-03/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-04 — unverified

来源：[docs/specs/0.2/acceptance.md:27](../../specs/0.2/acceptance.md#L27)；F02-02。

操作：两组分别拖到首/中/末，跨组拖入首/末及空组，拖到列表底部触发滚动。

通过条件：插入线和落点一致；跨组固定状态改变且只有一个条目；空组可投放；文档未被误激活；重启保留。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-04.01` 两组组内首/中/末；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-04/01/result.json`。
- `AC02-04.02` 跨组首/末/空组；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-04/02/result.json`。
- `AC02-04.03` 插入线与实际落点；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-04/03/result.json`。
- `AC02-04.04` 底部自动滚动；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-04/04/result.json`。
- `AC02-04.05` 不误激活且重启保留；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-04/05/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/domain/order-v2.test.ts`：adds in input order; anchor moves/pin edges; duplicate registration baseline; synchronous adjacent navigation。
- `tests/integration-shell/experience.spec.ts`：single-row/action width; 300ms/30px/s animation; ID anchored drag/cancel/edge scroll; keyboard order; width/split geometry/restart。

遗漏与实测目标：目标WK所有首中末/跨组组合和物理指针/重启。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-04/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-05 — unverified

来源：[docs/specs/0.2/acceptance.md:28](../../specs/0.2/acceptance.md#L28)；F02-02、F02-04。

操作：未超过阈值点击、拖出列表、Escape/指针取消；点击行操作 icon。

通过条件：点击只激活；取消恢复原分组/顺序；icon 不触发排序、激活或重复命令。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-05.01` 阈值内点击只激活；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-05/01/result.json`。
- `AC02-05.02` 拖出/ESC/pointercancel无变更；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-05/02/result.json`。
- `AC02-05.03` 取消后下一点击有效；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-05/03/result.json`。
- `AC02-05.04` icon命令一次且不激活/排序；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-05/04/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/integration-shell/experience.spec.ts`：single-row/action width; 300ms/30px/s animation; ID anchored drag/cancel/edge scroll; keyboard order; width/split geometry/restart。
- `tests/integration-shell/review-regressions.spec.ts`：RV02-M1-001 old accepted/picker batches retain newer selection; RV02-M1-002 cancel clears layout preview。

遗漏与实测目标：目标WK取消后首次点击及icon单次命令。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-05/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-06 — unverified

来源：[docs/specs/0.2/acceptance.md:29](../../specs/0.2/acceptance.md#L29)；F02-02。

操作：将系统文件拖入列表，与内部条目拖动交替操作；仅用键盘移动条目。

通过条件：外部文件按打开新增，内部只排序；上/下/跨组操作可用，边界禁用，焦点跟随稳定文档身份。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-06.01` 外部文件与内部拖动交替；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-06/01/result.json`。
- `AC02-06.02` 键盘上/下/跨组；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-06/02/result.json`。
- `AC02-06.03` 组边界禁用；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-06/03/result.json`。
- `AC02-06.04` 稳定身份焦点；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-06/04/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/integration-shell/experience.spec.ts`：single-row/action width; 300ms/30px/s animation; ID anchored drag/cancel/edge scroll; keyboard order; width/split geometry/restart。
- `tests/system/system-open-coordinator.test.ts`：FIFO/session gate; duplicate wake and ACK retries; owner adoption/navigation/pause interleavings; current file still under construction at indexing。

遗漏与实测目标：Finder外拖与内部手势交替/目标WK焦点。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-06/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-07 — unverified

来源：[docs/specs/0.2/acceptance.md:30](../../specs/0.2/acceptance.md#L30)；F02-03、F02-06。

操作：两组及顶栏打开各类型、同名不同目录、加载/失败/未保存条目。

通过条件：文件每项一行，行首对应类型 icon；无第二行路径/类型/时间；同名完整路径与状态可访问。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-07.01` 全类型单行/icon；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-07/01/result.json`。
- `AC02-07.02` 同名不同目录路径可区分；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-07/02/result.json`。
- `AC02-07.03` loading/failed/dirty可访问；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-07/03/result.json`。
- `AC02-07.04` 无第二行元数据；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-07/04/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/integration-shell/experience.spec.ts`：single-row/action width; 300ms/30px/s animation; ID anchored drag/cancel/edge scroll; keyboard order; width/split geometry/restart。
- `tests/workspace/workspace.spec.ts`：working component fixture for toolbar/diagnostics/source tools/split/dialog behavior; execution evidence pending。
- `tests/product-editing/product.spec.ts`：real Controller + TextSession + workspace + preview fixture; native transport substitute; integration in progress。

遗漏与实测目标：31扩展/四特殊名的真实loading/failed/dirty单行布局。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-07/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-08 — unverified

来源：[docs/specs/0.2/acceptance.md:31](../../specs/0.2/acceptance.md#L31)；F02-03、F02-06。

操作：长名默认显示，悬停文件名直至末尾，再移出/重新进入，调整栏宽后重复。

通过条件：默认只在末尾省略；约 300 ms 后以 30 CSS px/s 向左；完整尾部可见并停住；离开复位；宽度变化重新计算，无行/图标位移。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-08.01` 长中文/英文/emoji尾部省略；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-08/01/result.json`。
- `AC02-08.02` 300ms±100ms延迟；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-08/02/result.json`。
- `AC02-08.03` 30px/s±10%实测；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-08/03/result.json`。
- `AC02-08.04` 尾部停住/移出复位/重新进入；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-08/04/result.json`。
- `AC02-08.05` 调宽重算且行和icon不移位；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-08/05/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/integration-shell/experience.spec.ts`：single-row/action width; 300ms/30px/s animation; ID anchored drag/cancel/edge scroll; keyboard order; width/split geometry/restart。

遗漏与实测目标：实际WK尺寸/录屏计时、完整尾部与调宽重算（现测试部分读取动画timing，非全程实测）。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-08/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-09 — unverified

来源：[docs/specs/0.2/acceptance.md:32](../../specs/0.2/acceptance.md#L32)；F02-03。

操作：不溢出名称、移到行其他区域、开启减少动态效果、拖动期间悬停。

通过条件：不溢出及非名称区域不启动滚动；减少动态效果时使用完整名称提示；拖动期间不继续动画。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-09.01` 刚好不溢出不动画；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-09/01/result.json`。
- `AC02-09.02` 非文件名区域不动画；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-09/02/result.json`。
- `AC02-09.03` 减少动态使用完整提示；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-09/03/result.json`。
- `AC02-09.04` 拖动暂停动画；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-09/04/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/integration-shell/experience.spec.ts`：single-row/action width; 300ms/30px/s animation; ID anchored drag/cancel/edge scroll; keyboard order; width/split geometry/restart。

遗漏与实测目标：恰不溢出/非名称/拖动动画和系统减少动态。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-09/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-10 — unverified

来源：[docs/specs/0.2/acceptance.md:33](../../specs/0.2/acceptance.md#L33)；F02-04。

操作：对比行 hover 前后文件名可见宽度，再用 Tab 进入操作区。

通过条件：默认没有固定/移除按钮占位；hover/focus 时 icon 出现且不盖住文本；移出隐藏；可仅用键盘操作。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-10.01` idle按钮零占位；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-10/01/result.json`。
- `AC02-10.02` hover/focus显露让宽不遮字；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-10/02/result.json`。
- `AC02-10.03` 移出隐藏；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-10/03/result.json`。
- `AC02-10.04` Tab可操作；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-10/04/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/integration-shell/experience.spec.ts`：single-row/action width; 300ms/30px/s animation; ID anchored drag/cancel/edge scroll; keyboard order; width/split geometry/restart。

遗漏与实测目标：实际WK Tab/hover宽度与完整文件名边界。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-10/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-11 — unverified

来源：[docs/specs/0.2/acceptance.md:34](../../specs/0.2/acceptance.md#L34)；F02-04、F02-11。

操作：移除活动/后台/最后一个/已固定文件；移除 dirty 文件并取消。

通过条件：磁盘文件存在且字节不变；活动选择遵循最近使用；最后一项为空状态；取消不改任何条目、分组或缓冲区。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-11.01` 活动/后台/最后/固定移除；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-11/01/result.json`。
- `AC02-11.02` 选择按最近使用/空状态；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-11/02/result.json`。
- `AC02-11.03` 磁盘存在且字节不变；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-11/03/result.json`。
- `AC02-11.04` dirty取消保留条目分组buffer；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-11/04/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/domain/document-store.test.ts`：native identity dedupe; MRU close fallback; stale success/error/view rejection; reselect target preservation。
- `tests/save/leave.test.ts`：all five leave kinds cancel; partial saves; edits during dialog/commit; unknown reservation; prepare/finish-close freeze。
- `tests/product-editing/product.spec.ts`：real Controller + TextSession + workspace + preview fixture; native transport substitute; integration in progress。

遗漏与实测目标：真实磁盘无删除/无字节变化及dirty取消。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-11/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-12 — unverified

来源：[docs/specs/0.2/acceptance.md:42](../../specs/0.2/acceptance.md#L42)；F02-05。

操作：点击叠在左分割线的收起/展开 icon；在其旁边拖动。

通过条件：icon 不占中间顶栏位置；收起后入口可达；点击与拖宽互不误触，展开恢复用户宽度。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-12.01` 收起icon叠分割线；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-12/01/result.json`。
- `AC02-12.02` 展开入口可达；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-12/02/result.json`。
- `AC02-12.03` 按钮与拖宽不误触；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-12/03/result.json`。
- `AC02-12.04` 恢复用户宽度；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-12/04/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/integration-shell/experience.spec.ts`：single-row/action width; 300ms/30px/s animation; ID anchored drag/cancel/edge scroll; keyboard order; width/split geometry/restart。
- `tests/integration-shell/review-regressions.spec.ts`：RV02-M1-001 old accepted/picker batches retain newer selection; RV02-M1-002 cancel clears layout preview。

遗漏与实测目标：目标WK物理按钮/相邻拖线与偏好恢复。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-12/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-13 — unverified

来源：[docs/specs/0.2/acceptance.md:43](../../specs/0.2/acceptance.md#L43)；F02-05、F02-08。

操作：鼠标/键盘调宽左栏和大纲，越过 HTML iframe，拖到边界、取消、双击、重启。

通过条件：宽度实时变化且受范围约束；拖动连续；取消恢复；双击 228/216 px；键盘步长 8 px；保存后重启恢复。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-13.01` 左栏/大纲鼠标和8px键盘；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-13/01/result.json`。
- `AC02-13.02` 跨HTML iframe连续；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-13/02/result.json`。
- `AC02-13.03` 边界钳制/ESC/pointercancel；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-13/03/result.json`。
- `AC02-13.04` 双击228/216；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-13/04/result.json`。
- `AC02-13.05` 重启恢复；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-13/05/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/integration-shell/experience.spec.ts`：single-row/action width; 300ms/30px/s animation; ID anchored drag/cancel/edge scroll; keyboard order; width/split geometry/restart。
- `tests/integration-shell/review-regressions.spec.ts`：RV02-M1-001 old accepted/picker batches retain newer selection; RV02-M1-002 cancel clears layout preview。

遗漏与实测目标：两侧物理跨iframe、所有边界和重启，review1独立复查仍待更新。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-13/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-14 — unverified

来源：[docs/specs/0.2/acceptance.md:44](../../specs/0.2/acceptance.md#L44)；F02-05、F02-08。

操作：1180×800 与 800×560 间缩放，打开大纲及双栏，恢复大窗口。

通过条件：双栏不变上下；空间不足先覆盖大纲，再临时收侧栏；正文/控件可达；恢复时用户宽度与显隐偏好仍在。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-14.01` 1180x800到800x560往返；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-14/01/result.json`。
- `AC02-14.02` 先覆盖大纲再临时收侧栏；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-14/02/result.json`。
- `AC02-14.03` 双栏保持左右且正文可达；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-14/03/result.json`。
- `AC02-14.04` 恢复preferred宽度/显隐；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-14/04/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/integration-shell/experience.spec.ts`：single-row/action width; 300ms/30px/s animation; ID anchored drag/cancel/edge scroll; keyboard order; width/split geometry/restart。
- `tests/integration-shell/shell.spec.ts`：three adapters positions/restart; outline keys/collapse; command echo; overlay; CSP/reload/link behavior。
- `tests/workspace/workspace.spec.ts`：working component fixture for toolbar/diagnostics/source tools/split/dialog behavior; execution evidence pending。

遗漏与实测目标：产品全类型对照/真实窗口往返。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-14/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-15 — unverified

来源：[docs/specs/0.2/acceptance.md:45](../../specs/0.2/acceptance.md#L45)；F02-06、F02-08、F02-09。

操作：最窄布局与长名下检查中间顶栏、大纲顶部及工具栏；长列表滚动到底。

通过条件：各为单行；重载/大纲/全屏均为 icon 且可达；顶部不随内容被挤走；大纲内部不存在任何关闭入口。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-15.01` 最窄长名顶栏/大纲/工具栏单行；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-15/01/result.json`。
- `AC02-15.02` 重载/大纲/全屏icon可达；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-15/02/result.json`。
- `AC02-15.03` 长列表底部顶部不被挤走；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-15/03/result.json`。
- `AC02-15.04` 大纲内部无关闭入口；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-15/04/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/integration-shell/experience.spec.ts`：single-row/action width; 300ms/30px/s animation; ID anchored drag/cancel/edge scroll; keyboard order; width/split geometry/restart。
- `tests/integration-shell/shell.spec.ts`：three adapters positions/restart; outline keys/collapse; command echo; overlay; CSP/reload/link behavior。
- `tests/workspace/workspace.spec.ts`：working component fixture for toolbar/diagnostics/source tools/split/dialog behavior; execution evidence pending。

遗漏与实测目标：最窄产品工具栏、长列表与大纲无关闭入口。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-15/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-16 — unverified

来源：[docs/specs/0.2/acceptance.md:46](../../specs/0.2/acceptance.md#L46)；F02-08、F02-12。

操作：使用顶栏大纲 icon、覆盖模式点击外部/Escape；编辑增删标题后定位。

通过条件：大纲显隐可控；层级/高亮/折叠延续；当前版本标题定位正确，失效目标不跳错，编辑器不失焦。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-16.01` 顶栏大纲切换；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-16/01/result.json`。
- `AC02-16.02` 覆盖点击外部/ESC；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-16/02/result.json`。
- `AC02-16.03` 层级/高亮/折叠延续；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-16/03/result.json`。
- `AC02-16.04` 编辑标题后当前定位/失效拒绝；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-16/04/result.json`。
- `AC02-16.05` 编辑器不失焦；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-16/05/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/integration-shell/shell.spec.ts`：three adapters positions/restart; outline keys/collapse; command echo; overlay; CSP/reload/link behavior。
- `tests/preview/host.test.ts`：full stamp current revision; pending/retained failed body; stale candidate cleanup; resource scopes。
- `tests/preview/preview.spec.ts`：real EditorHost Markdown blocks <=32px; HTML unsaved sanitized opaque author-style preview; 50k lines; formatter worker routes。
- `tests/product-editing/product.spec.ts`：real Controller + TextSession + workspace + preview fixture; native transport substitute; integration in progress。

遗漏与实测目标：编辑后当前标题/诊断stamp、焦点和失效定位。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-16/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-17 — unverified

Candidate-only static parts (42871f is superseded; full AC remains unverified):

- `AC02-17.01` / `runtime-embedded-resources-performance-and-distribution-trust`: unverified; normal final installed runtime and complete performance remain unverified; no old visible native result inherited.

来源：[docs/specs/0.2/acceptance.md:47](../../specs/0.2/acceptance.md#L47)；F02-07。

操作：逐类型从源文/对照进入全屏；使用 icon、Escape、系统窗口操作退出。

通过条件：确实进入系统全屏；仅有渲染预览，列表/编辑器/顶栏/大纲隐藏；各退出方式恢复正常布局。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-17.01` 各类型源文/对照进入；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-17/01/result.json`。
- `AC02-17.02` native系统全屏确认；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-17/02/result.json`。
- `AC02-17.03` 只预览无外壳/源文；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-17/03/result.json`。
- `AC02-17.04` icon/ESC/系统退出恢复；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-17/04/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/system/fullscreen-coordinator.test.ts`：preview-ready/target revision; native absolute state/exit/cancel/restore interleavings; current file still under construction at indexing。
- `tests/native-02/product-runtime.mjs`：default native services via isolated probe: raw byte save, owner races, test command/emit denial, actual fullscreen, Quit gate。
- `tests/product-editing/product.spec.ts`：real Controller + TextSession + workspace + preview fixture; native transport substitute; integration in progress。

遗漏与实测目标：正式产品每类型每入口/系统绿钮退出，probe为隔离前端。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-17/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-18 — unverified

Candidate-only static parts (42871f is superseded; full AC remains unverified):

- `AC02-18.02` / `runtime-embedded-resources-performance-and-distribution-trust`: unverified; normal final installed runtime and complete performance remain unverified; no old visible native result inherited.

来源：[docs/specs/0.2/acceptance.md:48](../../specs/0.2/acceptance.md#L48)；F02-07。

操作：全屏中滚动、展开应用浮层/图表、聚焦 PDF 或 HTML iframe，再按 Escape；进出时检查焦点和阅读锚点。

通过条件：一次 Escape 退出全屏并收起应用浮层；退出保留全屏中的最新阅读位置、进入前选区及布局，不回到旧位置。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-18.01` 全屏滚动并展开应用/图表浮层；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-18/01/result.json`。
- `AC02-18.02` PDF焦点与HTML iframe一次ESC；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-18/02/result.json`。
- `AC02-18.03` 最新阅读锚点保留；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-18/03/result.json`。
- `AC02-18.04` 进入前选区/焦点/布局恢复；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-18/04/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/system/fullscreen-coordinator.test.ts`：preview-ready/target revision; native absolute state/exit/cancel/restore interleavings; current file still under construction at indexing。
- `tests/native-02/product-runtime.mjs`：default native services via isolated probe: raw byte save, owner races, test command/emit denial, actual fullscreen, Quit gate。
- `tests/pdf/reader.spec.ts`：200-page ranges/layers; page/zoom/anchors; bookmark/link; scanned/errors; cancel and font/filter teardown。
- `tests/html/reader.spec.ts`：local CSS paths/fonts; opaque frame; current source/token validation; hidden stage/reload; CSP; remote references rejected。

遗漏与实测目标：PDF/HTML物理焦点一次Escape，浮层/选区/最新锚点。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-18/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-19 — unverified

来源：[docs/specs/0.2/acceptance.md:49](../../specs/0.2/acceptance.md#L49)；F02-07、F02-12、F02-14。

操作：有未保存修改且预览待更新时进入全屏；加载失败时尝试进入；全屏中系统打开其他文件。

通过条件：使用最新缓冲区预览，不写盘；无可用预览禁用；打开其他文件先退出再处理；失败/取消无卡死全屏态。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-19.01` dirty且pending使用最新buffer；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-19/01/result.json`。
- `AC02-19.02` 进入全屏不写盘；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-19/02/result.json`。
- `AC02-19.03` 首次读取/预览失败禁用；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-19/03/result.json`。
- `AC02-19.04` 全屏系统打开先退出；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-19/04/result.json`。
- `AC02-19.05` 失败/取消不滞留；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-19/05/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/system/fullscreen-coordinator.test.ts`：preview-ready/target revision; native absolute state/exit/cancel/restore interleavings; current file still under construction at indexing。
- `tests/preview/host.test.ts`：full stamp current revision; pending/retained failed body; stale candidate cleanup; resource scopes。
- `tests/product-editing/product.spec.ts`：real Controller + TextSession + workspace + preview fixture; native transport substitute; integration in progress。
- `tests/system/system-open-coordinator.test.ts`：FIFO/session gate; duplicate wake and ACK retries; owner adoption/navigation/pause interleavings; current file still under construction at indexing。

遗漏与实测目标：产品最新dirty pending整链、加载失败及系统打开竞态。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-19/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-20 — unverified

来源：[docs/specs/0.2/acceptance.md:55](../../specs/0.2/acceptance.md#L55)；F02-09、F02-11、F02-15、F02-16。

操作：按文件类型逐一核对工具；切换视图、缩窄文档区域。

通过条件：原标签行已被单一工具栏替代；矩阵内工具有实际行为；不支持项不出现；更多浮层可达，保存/异常优先可见。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-20.01` 逐类型工具矩阵实际行为；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-20/01/result.json`。
- `AC02-20.02` 单工具栏替代旧标签行；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-20/02/result.json`。
- `AC02-20.03` 三视图切换；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-20/03/result.json`。
- `AC02-20.04` 窄区更多入口；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-20/04/result.json`。
- `AC02-20.05` 保存/异常优先且不支持项隐藏；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-20/05/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/workspace/workspace.spec.ts`：working component fixture for toolbar/diagnostics/source tools/split/dialog behavior; execution evidence pending。
- `tests/product-editing/product.spec.ts`：real Controller + TextSession + workspace + preview fixture; native transport substitute; integration in progress。
- `tests/pdf/reader.spec.ts`：200-page ranges/layers; page/zoom/anchors; bookmark/link; scanned/errors; cancel and font/filter teardown。

遗漏与实测目标：每类型每工具有真实能力，无禁用占位冒充。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-20/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-21 — unverified

来源：[docs/specs/0.2/acceptance.md:56](../../specs/0.2/acceptance.md#L56)；F02-10。

操作：一次制造多个缺失资源、代码语法错误、重载和保存失败，再修复。

通过条件：不出现横向异常栏；工具栏 icon 汇总计数；点击弹锚定浮层，可滚动/定位/重试；新问题不抢焦点，修复后移除。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-21.01` 多缺失资源/语法/reload/save问题；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-21/01/result.json`。
- `AC02-21.02` 无横向异常栏；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-21/02/result.json`。
- `AC02-21.03` icon计数与锚定浮层；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-21/03/result.json`。
- `AC02-21.04` 滚动/定位/重试；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-21/04/result.json`。
- `AC02-21.05` 新问题不抢焦点/修复移除；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-21/05/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/workspace/diagnostics.test.ts`：version/document diagnostic store contract; execution evidence pending。
- `tests/workspace/workspace.spec.ts`：working component fixture for toolbar/diagnostics/source tools/split/dialog behavior; execution evidence pending。
- `tests/product-editing/product.spec.ts`：real Controller + TextSession + workspace + preview fixture; native transport substitute; integration in progress。

遗漏与实测目标：产品多源同时失败/焦点/修复重试。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-21/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-22 — unverified

来源：[docs/specs/0.2/acceptance.md:57](../../specs/0.2/acceptance.md#L57)；F02-10、F02-12。

操作：浮层打开时切文件、快速编辑产生旧诊断回传；首次读取失败、全部打开失败。

通过条件：诊断不串文档/版本；阻断错误有正文空状态和动作；无活动文件时应用级摘要可见，不创建虚假文档。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-22.01` 浮层切文档隔离；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-22/01/result.json`。
- `AC02-22.02` 旧revision诊断拒绝；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-22/02/result.json`。
- `AC02-22.03` 首次读失败正文动作；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-22/03/result.json`。
- `AC02-22.04` 全部失败应用级摘要；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-22/04/result.json`。
- `AC02-22.05` 无虚假文档；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-22/05/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/workspace/diagnostics.test.ts`：version/document diagnostic store contract; execution evidence pending。
- `tests/preview/host.test.ts`：full stamp current revision; pending/retained failed body; stale candidate cleanup; resource scopes。
- `tests/workspace/workspace.spec.ts`：working component fixture for toolbar/diagnostics/source tools/split/dialog behavior; execution evidence pending。
- `tests/product-editing/product.spec.ts`：real Controller + TextSession + workspace + preview fixture; native transport substitute; integration in progress。

遗漏与实测目标：产品应用级全失败/版本倒序/跨文档浮层。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-22/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-23 — unverified

来源：[docs/specs/0.2/acceptance.md:58](../../specs/0.2/acceptance.md#L58)；F02-11、F02-15、F02-16。

操作：每个可编辑类型输入中文/英文/emoji、粘贴、选区、剪切、缩进、撤销重做、查找替换。

通过条件：内容及选区正确，输入法组合不丢字；全部替换/格式化可一次撤销；PDF 不出现编辑保存入口。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-23.01` 每可编辑类型中文/英文/emoji与物理IME；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-23/01/result.json`。
- `AC02-23.02` 粘贴/选区/剪切/缩进；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-23/02/result.json`。
- `AC02-23.03` undo/redo和独立选区；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-23/03/result.json`。
- `AC02-23.04` 查找替换/全部一次undo；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-23/04/result.json`。
- `AC02-23.05` PDF无编辑/保存；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-23/05/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/editor/buffers.test.ts`：byte-exact BOM/EOL; independent history/selection; logical composition; save snapshot ACK; stale formatting; exact quotas。
- `tests/editor/lifecycle-host.spec.ts`：real CM view selection/scroll/wrap/readonly; synthetic composition; padded fractional SourceViewport; trusted intent; async freeze。
- `tests/editor/commands.test.ts`：atomic Markdown/HTML insertion; multiple/backward selections; source replace revision and overlap guard; one undo。
- `tests/workspace/workspace.spec.ts`：working component fixture for toolbar/diagnostics/source tools/split/dialog behavior; execution evidence pending。

遗漏与实测目标：物理中文IME/剪贴板/菜单；Playwright与WDIO无真实composition证据。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-23/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-24 — unverified

来源：[docs/specs/0.2/acceptance.md:59](../../specs/0.2/acceptance.md#L59)；F02-09、F02-11、F02-12。

操作：Markdown 插入标题/加粗/列表/链接/代码；HTML 使用标签工具并保存。

通过条件：标准工具修改选区或插入合法源文，预览实时变化；HTML 保存原始编辑内容，未把清理后 DOM 写回源文。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-24.01` MD标题/粗体/列表/链接/代码；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-24/01/result.json`。
- `AC02-24.02` HTML标签工具；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-24/02/result.json`。
- `AC02-24.03` 选区或合法插入；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-24/03/result.json`。
- `AC02-24.04` 实时预览；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-24/04/result.json`。
- `AC02-24.05` 保存原始源文而非清理DOM；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-24/05/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/editor/commands.test.ts`：atomic Markdown/HTML insertion; multiple/backward selections; source replace revision and overlap guard; one undo。
- `tests/preview/preview.spec.ts`：real EditorHost Markdown blocks <=32px; HTML unsaved sanitized opaque author-style preview; 50k lines; formatter worker routes。
- `tests/product-editing/product.spec.ts`：real Controller + TextSession + workspace + preview fixture; native transport substitute; integration in progress。

遗漏与实测目标：产品工具与真实源文保存磁盘核对。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-24/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-25 — unverified

来源：[docs/specs/0.2/acceptance.md:60](../../specs/0.2/acceptance.md#L60)；F02-02、F02-11。

操作：两个 dirty 文件间切换、固定、拖动、切源文/预览，再回到原文件。

通过条件：正文、选区、撤销栈与 dirty 状态独立保留；磁盘无自动写入；撤销回到已保存内容时清除 dirty。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-25.01` 两dirty切换/pin/拖动/视图切换；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-25/01/result.json`。
- `AC02-25.02` 各buffer正文/选区/历史独立；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-25/02/result.json`。
- `AC02-25.03` 无自动写盘；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-25/03/result.json`。
- `AC02-25.04` undo回保存内容清dirty；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-25/04/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/editor/buffers.test.ts`：byte-exact BOM/EOL; independent history/selection; logical composition; save snapshot ACK; stale formatting; exact quotas。
- `tests/editor/lifecycle.test.ts`：strict prepared replacement; discard revision credentials; saved reservations; clean LRU; default 25MiB; async close freeze。
- `tests/editor/lifecycle-host.spec.ts`：real CM view selection/scroll/wrap/readonly; synthetic composition; padded fractional SourceViewport; trusted intent; async freeze。
- `tests/save/text-session.test.ts`：repeat dirty registration transfers original baseline; late load cleanup; exact mixed-EOL save; clean eviction。
- `tests/product-editing/product.spec.ts`：real Controller + TextSession + workspace + preview fixture; native transport substitute; integration in progress。

遗漏与实测目标：真实切换/pin/拖动/模式不写盘及历史选区。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-25/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-26 — unverified

来源：[docs/specs/0.2/acceptance.md:61](../../specs/0.2/acceptance.md#L61)；F02-12。

操作：各类普通文档持续输入后停止，不点击保存/重载；Markdown 修改图表。

通过条件：200 ms 内启动更新，正文时延符合预算；文字不等待图表；预览/大纲/诊断反映同一版本，不失焦或回文首。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-26.01` 每普通类型停止输入200ms内启动；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-26/01/result.json`。
- `AC02-26.02` 当前revision正文P95预算；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-26/02/result.json`。
- `AC02-26.03` 文字不等图表；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-26/03/result.json`。
- `AC02-26.04` 预览/大纲/诊断同版本；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-26/04/result.json`。
- `AC02-26.05` 焦点和阅读位置稳定；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-26/05/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/preview/host.test.ts`：full stamp current revision; pending/retained failed body; stale candidate cleanup; resource scopes。
- `tests/preview/preview.spec.ts`：real EditorHost Markdown blocks <=32px; HTML unsaved sanitized opaque author-style preview; 50k lines; formatter worker routes。
- `tests/editor/frontend.spec.ts`：real browser typing/BOM/EOL; all formatter routes; invalid Python/Go; exact 5MiB/50k; real worker termination。
- `tests/product-editing/product.spec.ts`：real Controller + TextSession + workspace + preview fixture; native transport substitute; integration in progress。

遗漏与实测目标：每类型至少20次安装版实际正文commit与版本/焦点/图表分离。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-26/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-27 — unverified

来源：[docs/specs/0.2/acceptance.md:62](../../specs/0.2/acceptance.md#L62)；F02-12、F02-16。

操作：慢解析/格式化/图表期间继续输入、切文档或关闭，再让旧任务返回。

通过条件：旧结果不能覆盖当前正文/大纲/诊断；无幽灵条目；临时任务/资源释放，可继续操作。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-27.01` 慢parse/format/diagram继续输入；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-27/01/result.json`。
- `AC02-27.02` 切文档/关闭后旧结果；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-27/02/result.json`。
- `AC02-27.03` 正文/大纲/诊断全stamp拒绝；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-27/03/result.json`。
- `AC02-27.04` 无幽灵条目；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-27/04/result.json`。
- `AC02-27.05` worker/iframe/Blob/监听释放；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-27/05/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/preview/host.test.ts`：full stamp current revision; pending/retained failed body; stale candidate cleanup; resource scopes。
- `tests/formatters/client.test.ts`：formatter complete stamp, cancellation/deadline, queued latest request and disposal。
- `tests/markdown/layout.spec.ts`：bidirectional actual block geometry <=32px; late image/shrink/anchor; source line map; capacity/sanitizer/resource cleanup。
- `tests/html/reader.spec.ts`：local CSS paths/fonts; opaque frame; current source/token validation; hidden stage/reload; CSP; remote references rejected。
- `tests/product-editing/product.spec.ts`：real Controller + TextSession + workspace + preview fixture; native transport substitute; integration in progress。

遗漏与实测目标：产品慢任务注入/关闭/切换资源计数和幽灵条目。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-27/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-28 — unverified

来源：[docs/specs/0.2/acceptance.md:63](../../specs/0.2/acceptance.md#L63)；F02-10、F02-12、F02-16。

操作：输入无效/不完整 JSON/XML/Python/Go，错误图表与超复杂 HTML，再修复。

通过条件：源文持续可编辑、可显式保存；当前代码高亮/纯文本降级；图表仅块级失败；HTML 旧预览有过期标记，修复后恢复。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-28.01` JSON/XML/Python/Go无效/不完整；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-28/01/result.json`。
- `AC02-28.02` 当前原文可编辑/显式保存；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-28/02/result.json`。
- `AC02-28.03` 代码当前原文高亮降级；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-28/03/result.json`。
- `AC02-28.04` 图表块级失败；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-28/04/result.json`。
- `AC02-28.05` 复杂HTML旧正文过期标记与修复恢复；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-28/05/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/formatters/formatters.test.ts`：JSON literal precision/key order; XML semantic whitespace/CDATA/entity; JS/TS/CSS/Python/Go/HTML preservation and idempotence。
- `tests/preview/preview.spec.ts`：real EditorHost Markdown blocks <=32px; HTML unsaved sanitized opaque author-style preview; 50k lines; formatter worker routes。
- `tests/markdown/layout.spec.ts`：bidirectional actual block geometry <=32px; late image/shrink/anchor; source line map; capacity/sanitizer/resource cleanup。
- `tests/html/reader.spec.ts`：local CSS paths/fonts; opaque frame; current source/token validation; hidden stage/reload; CSP; remote references rejected。
- `tests/product-editing/product.spec.ts`：real Controller + TextSession + workspace + preview fixture; native transport substitute; integration in progress。

遗漏与实测目标：产品无效源文真实保存及HTML过期诊断恢复。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-28/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-29 — unverified

来源：[docs/specs/0.2/acceptance.md:64](../../specs/0.2/acceptance.md#L64)；F02-12。

操作：修改 Markdown 图片/表格/图表高度，拖分隔线并双向滚动及大纲跳转。

通过条件：重建源行映射，保持阅读锚点；继续满足 0.1 块映射精度；格式化代码不伪造源行同步。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-29.01` 编辑图片/表格/图表高度；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-29/01/result.json`。
- `AC02-29.02` 调宽与双向滚动；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-29/02/result.json`。
- `AC02-29.03` 当前源行映射重建；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-29/03/result.json`。
- `AC02-29.04` 锚点及32px块精度；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-29/04/result.json`。
- `AC02-29.05` 大纲跳转/格式化无伪映射；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-29/05/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/markdown/layout.spec.ts`：bidirectional actual block geometry <=32px; late image/shrink/anchor; source line map; capacity/sanitizer/resource cleanup。
- `tests/editor/lifecycle-host.spec.ts`：real CM view selection/scroll/wrap/readonly; synthetic composition; padded fractional SourceViewport; trusted intent; async freeze。
- `tests/preview/preview.spec.ts`：real EditorHost Markdown blocks <=32px; HTML unsaved sanitized opaque author-style preview; 50k lines; formatter worker routes。

遗漏与实测目标：可编辑产品图片/图表晚到后块映射精度与锚点。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-29/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-30 — unverified

来源：[docs/specs/0.2/acceptance.md:65](../../specs/0.2/acceptance.md#L65)；F02-09、F02-11。

操作：PDF 文本/扫描件、HTML、Markdown、代码的源文/预览/全屏中检索；源文替换。

通过条件：搜索范围明确、上/下匹配与计数正确；PDF 扫描件无可检索文本时明确说明；替换只作用源文，不误用格式化预览偏移。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-30.01` PDF文本/扫描no-text；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-30/01/result.json`。
- `AC02-30.02` HTML/MD/代码源文/预览/全屏；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-30/02/result.json`。
- `AC02-30.03` 范围/大小写/上下处/计数；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-30/03/result.json`。
- `AC02-30.04` 切文档旧结果失效；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-30/04/result.json`。
- `AC02-30.05` 替换仅源偏移；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-30/05/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/workspace/workspace.spec.ts`：working component fixture for toolbar/diagnostics/source tools/split/dialog behavior; execution evidence pending。
- `tests/pdf/reader.spec.ts`：200-page ranges/layers; page/zoom/anchors; bookmark/link; scanned/errors; cancel and font/filter teardown。
- `tests/html/reader.spec.ts`：local CSS paths/fonts; opaque frame; current source/token validation; hidden stage/reload; CSP; remote references rejected。
- `tests/product-editing/product.spec.ts`：real Controller + TextSession + workspace + preview fixture; native transport substitute; integration in progress。

遗漏与实测目标：M3B尚施工；检索全类型各作用域/扫描no-text/旧结果和源替换。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-30/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-31 — unverified

Candidate-only static parts (42871f is superseded; full AC remains unverified):

- `AC02-31.01` / `full-offline-file-and-vite-graph-integrity`: passed; 253 actual files and Vite static/dynamic graph verified; this does not establish installed offline execution.
- `AC02-31.04` / `go-runtime-notices-and-python-go-offline-wasm`: passed; Ruff/gofmt actual WASM equals locked local source bytes; Go/TinyGo/LLVM notice hashes match; formatter runtime unverified.
- `AC02-31.04` / `prettier-embedded-notice-and-acorn-dynamic-chunk`: passed; acorn dynamic chunk present in actual format worker graph; exact Prettier LICENSE and bundled THIRD-PARTY-NOTICES preserved; not formatting correctness or P95.
- `AC02-31.05` / `app-plist-and-associations`: passed; actual Info.plist declares31 extensions + gitignore/env tags with Viewer/Editor/Alternate; no broad wildcard. Exact basename acceptance/Finder UI/default association unverified.

来源：[docs/specs/0.2/acceptance.md:71](../../specs/0.2/acceptance.md#L71)；F02-15、F02-16。

操作：断网打开矩阵全部扩展名和特殊名称，检查路由、图标、默认/恢复视图。

通过条件：类型识别一致；泛文本按原始文本显示；代码可编辑且高亮；无扩展名特殊文件不承诺关联；二进制不被允许保存为文本。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-31.01` 离线31扩展/4准确名；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-31/01/result.json`。
- `AC02-31.02` 路由/icon/default/restore；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-31/02/result.json`。
- `AC02-31.03` 泛文本原空白而非语义表格；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-31/03/result.json`。
- `AC02-31.04` 代码编辑/高亮；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-31/04/result.json`。
- `AC02-31.05` 二进制不可文本保存/特殊名无关联承诺；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-31/05/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/domain/order-v2.test.ts`：adds in input order; anchor moves/pin edges; duplicate registration baseline; synchronous adjacent navigation。
- `tests/editor/frontend.spec.ts`：real browser typing/BOM/EOL; all formatter routes; invalid Python/Go; exact 5MiB/50k; real worker termination。
- `tests/native-02/product-runtime.mjs`：default native services via isolated probe: raw byte save, owner races, test command/emit denial, actual fullscreen, Quit gate。

遗漏与实测目标：真断网产品所有样本路由/默认恢复/二进制禁止保存。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-31/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-32 — unverified

来源：[docs/specs/0.2/acceptance.md:72](../../specs/0.2/acceptance.md#L72)；F02-11、F02-16。

操作：每种代码开启/关闭格式化预览，再格式化源文、撤销、保存。

通过条件：预览格式化不改源文、不置 dirty、不写盘；显式源文格式化可撤销；保存的正是当前源文；二次格式化稳定。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-32.01` 每代码语言预览格式化开关；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-32/01/result.json`。
- `AC02-32.02` 预览不改源文/dirty/磁盘；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-32/02/result.json`。
- `AC02-32.03` 显式源文格式化一次undo；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-32/03/result.json`。
- `AC02-32.04` 保存当前源文；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-32/04/result.json`。
- `AC02-32.05` 二次幂等；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-32/05/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/formatters/formatters.test.ts`：JSON literal precision/key order; XML semantic whitespace/CDATA/entity; JS/TS/CSS/Python/Go/HTML preservation and idempotence。
- `tests/editor/frontend.spec.ts`：real browser typing/BOM/EOL; all formatter routes; invalid Python/Go; exact 5MiB/50k; real worker termination。
- `tests/preview/preview.spec.ts`：real EditorHost Markdown blocks <=32px; HTML unsaved sanitized opaque author-style preview; 50k lines; formatter worker routes。
- `tests/editor/commands.test.ts`：atomic Markdown/HTML insertion; multiple/backward selections; source replace revision and overlap guard; one undo。
- `tests/product-editing/product.spec.ts`：real Controller + TextSession + workspace + preview fixture; native transport substitute; integration in progress。

遗漏与实测目标：全代码语言正式产品保存与undo；预览不变脏无磁盘写。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-32/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-33 — unverified

来源：[docs/specs/0.2/acceptance.md:73](../../specs/0.2/acceptance.md#L73)；F02-16。

操作：JSON 大整数/键顺序，XML 混合内容/CDATA/外部实体，JSX/TSX/CSS、Python/Go 样本。

通过条件：JSON 无精度损失；XML 不改文本含义、不读外部实体；各语言语法/注释保留，符合各自格式化契约；不执行用户代码或联网。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-33.01` JSON大整数/键序/重复键边界；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-33/01/result.json`。
- `AC02-33.02` XML mixed/CDATA/xml:space/外部实体；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-33/02/result.json`。
- `AC02-33.03` JSX/TSX/CSS注释与语法；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-33/03/result.json`。
- `AC02-33.04` Python类型注解/Go泛型与import契约；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-33/04/result.json`。
- `AC02-33.05` 无执行/联网/外部配置；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-33/05/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/formatters/formatters.test.ts`：JSON literal precision/key order; XML semantic whitespace/CDATA/entity; JS/TS/CSS/Python/Go/HTML preservation and idempotence。
- `tests/editor/frontend.spec.ts`：real browser typing/BOM/EOL; all formatter routes; invalid Python/Go; exact 5MiB/50k; real worker termination。
- `tests/html/reader.spec.ts`：local CSS paths/fonts; opaque frame; current source/token validation; hidden stage/reload; CSP; remote references rejected。

遗漏与实测目标：安装版引擎/无外部实体读取/无联网/无代码执行。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-33/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-34 — unverified

来源：[docs/specs/0.2/acceptance.md:74](../../specs/0.2/acceptance.md#L74)；F02-12、F02-16。

操作：格式化无效语法、输入期间显式格式化返回、模拟超时/引擎加载失败。

通过条件：原文和新输入完整保留，给出定位或重试；无过期改写、无空操作假成功；Python/Go 无需额外安装工具。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-34.01` 无效语法保留原文；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-34/01/result.json`。
- `AC02-34.02` 输入期间格式化CAS拒绝；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-34/02/result.json`。
- `AC02-34.03` 3s超时真实终止；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-34/03/result.json`。
- `AC02-34.04` 引擎加载失败可重试；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-34/04/result.json`。
- `AC02-34.05` Python/Go无需PATH工具且无空成功；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-34/05/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/formatters/client.test.ts`：formatter complete stamp, cancellation/deadline, queued latest request and disposal。
- `tests/formatters/formatters.test.ts`：JSON literal precision/key order; XML semantic whitespace/CDATA/entity; JS/TS/CSS/Python/Go/HTML preservation and idempotence。
- `tests/editor/buffers.test.ts`：byte-exact BOM/EOL; independent history/selection; logical composition; save snapshot ACK; stale formatting; exact quotas。
- `tests/editor/frontend.spec.ts`：real browser typing/BOM/EOL; all formatter routes; invalid Python/Go; exact 5MiB/50k; real worker termination。

遗漏与实测目标：安装版负向引擎加载/超时及用户同时输入，无PATH工具。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-34/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-35 — unverified

Candidate-only static parts (42871f is superseded; full AC remains unverified):

- `AC02-35.05` / `runtime-embedded-resources-performance-and-distribution-trust`: unverified; normal final installed runtime and complete performance remain unverified; no old visible native result inherited.

来源：[docs/specs/0.2/acceptance.md:75](../../specs/0.2/acceptance.md#L75)；F02-11。

操作：点击保存/快捷键保存；保存中继续输入，再次保存；有语法错误时显式保存。

通过条件：首次仅确认捕获快照，新编辑仍 dirty；再次保存成功后清除；语法错误不阻止按源文保存；磁盘字节与快照相符。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-35.01` 按钮/快捷键保存一次；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-35/01/result.json`。
- `AC02-35.02` 保存中继续输入快照ACK；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-35/02/result.json`。
- `AC02-35.03` 再次保存清dirty；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-35/03/result.json`。
- `AC02-35.04` 无效语法源文可保存；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-35/04/result.json`。
- `AC02-35.05` 磁盘字节等于捕获快照；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-35/05/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/save/coordinator.test.ts`：captured attempt/queued save; conflict token/unknown/commit reconciliation; stale ACK ownership。
- `tests/editor/buffers.test.ts`：byte-exact BOM/EOL; independent history/selection; logical composition; save snapshot ACK; stale formatting; exact quotas。
- `tests/save/text-session.test.ts`：repeat dirty registration transfers original baseline; late load cleanup; exact mixed-EOL save; clean eviction。
- `tests/native-02/product-runtime.mjs`：default native services via isolated probe: raw byte save, owner races, test command/emit denial, actual fullscreen, Quit gate。
- `tests/product-editing/product.spec.ts`：real Controller + TextSession + workspace + preview fixture; native transport substitute; integration in progress。

遗漏与实测目标：安装版工具栏/菜单/快捷键重复与磁盘快照。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-35/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-36 — unverified

来源：[docs/specs/0.2/acceptance.md:76](../../specs/0.2/acceptance.md#L76)；F02-11。

操作：外部改写文件，包含大小/mtime 相同但内容不同的情况，再保存/取消/覆盖。

通过条件：检测内容冲突，默认不覆盖；取消保留缓冲区；仅本次明确覆盖才提交；重新加载丢弃修改前确认。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-36.01` 外改及同size/mtime冲突；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-36/01/result.json`。
- `AC02-36.02` 默认不覆盖；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-36/02/result.json`。
- `AC02-36.03` 取消保留buffer；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-36/03/result.json`。
- `AC02-36.04` 仅单次显式覆盖；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-36/04/result.json`。
- `AC02-36.05` reload丢弃前保护；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-36/05/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/save/coordinator.test.ts`：captured attempt/queued save; conflict token/unknown/commit reconciliation; stale ACK ownership。
- `tests/native-02/save.rs`：real disk conflict/digest/metadata/readonly/identity/write fault tests; feature test harness, not product UI。
- `tests/native-02/product-runtime.mjs`：default native services via isolated probe: raw byte save, owner races, test command/emit denial, actual fullscreen, Quit gate。
- `tests/product-editing/product.spec.ts`：real Controller + TextSession + workspace + preview fixture; native transport substitute; integration in progress。

遗漏与实测目标：UI真实冲突取消/一次覆盖/同size-mtime/重载保护。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-36/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-37 — unverified

Candidate-only static parts (42871f is superseded; full AC remains unverified):

- `AC02-37.01` / `runtime-embedded-resources-performance-and-distribution-trust`: unverified; normal final installed runtime and complete performance remain unverified; no old visible native result inherited.

来源：[docs/specs/0.2/acceptance.md:77](../../specs/0.2/acceptance.md#L77)；F02-04、F02-11。

操作：dirty 文档移除、重载、关闭窗口、退出；分别选保存、放弃、取消；批量保存部分失败。

通过条件：所有离开路径有一致保护；取消不丢内容；失败不继续丢弃失败文档；多个 dirty 项可逐项核对，已保存项结果明确。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-37.01` remove/reload/close-window/quit各save/discard/cancel；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-37/01/result.json`。
- `AC02-37.02` 每条离开一致保护；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-37/02/result.json`。
- `AC02-37.03` 批量部分失败停止；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-37/03/result.json`。
- `AC02-37.04` 成功项结果明确；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-37/04/result.json`。
- `AC02-37.05` unknown预约不能丢弃；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-37/05/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/save/leave.test.ts`：all five leave kinds cancel; partial saves; edits during dialog/commit; unknown reservation; prepare/finish-close freeze。
- `tests/editor/lifecycle.test.ts`：strict prepared replacement; discard revision credentials; saved reservations; clean LRU; default 25MiB; async close freeze。
- `tests/native-02/product-runtime.mjs`：default native services via isolated probe: raw byte save, owner races, test command/emit denial, actual fullscreen, Quit gate。
- `tests/product-editing/product.spec.ts`：real Controller + TextSession + workspace + preview fixture; native transport substitute; integration in progress。

遗漏与实测目标：真实窗口/AppleEvent退出整链全部选择；probe仅gate。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-37/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-38 — unverified

来源：[docs/specs/0.2/acceptance.md:78](../../specs/0.2/acceptance.md#L78)；F02-11。

操作：初始只读、编辑后改权限、文件移动/替换/符号链接变更、原子写失败。

通过条件：初始只读禁用改写；后续失败保留缓冲区、原文件不被截断；拒绝写入不同身份目标，临时文件正确清理。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-38.01` 初始只读禁写；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-38/01/result.json`。
- `AC02-38.02` 编辑后权限变化保留buffer；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-38/02/result.json`。
- `AC02-38.03` 移动/替换/最终及父symlink变更拒绝；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-38/03/result.json`。
- `AC02-38.04` 暂存创建/写/flush/rename失败原文件不截断；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-38/04/result.json`。
- `AC02-38.05` 临时清理不删除替代目标；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-38/05/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/native-02/save.rs`：real disk conflict/digest/metadata/readonly/identity/write fault tests; feature test harness, not product UI。
- `tests/native-02/product_ownership.rs`：real Broker/disk register/save/query races, stale baseline release and owner handoff。
- `tests/editor/buffers.test.ts`：byte-exact BOM/EOL; independent history/selection; logical composition; save snapshot ACK; stale formatting; exact quotas。
- `tests/native-02/product-runtime.mjs`：default native services via isolated probe: raw byte save, owner races, test command/emit denial, actual fullscreen, Quit gate。

遗漏与实测目标：default正式产品权限/身份/故障与磁盘未截断。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-38/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-39 — unverified

来源：[docs/specs/0.2/acceptance.md:79](../../specs/0.2/acceptance.md#L79)；F02-11、F02-15、F02-16。

操作：BOM、CRLF、混合换行、tab/空格、无末尾换行文件，局部编辑保存与显式格式化。

通过条件：普通保存保留未改行的字节风格、BOM、权限及末尾换行状态；格式化是明确可撤销的归一化动作，不静默改编码。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-39.01` BOM/LF/CRLF/CR/mixed；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-39/01/result.json`。
- `AC02-39.02` tab/space/无末尾换行；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-39/02/result.json`。
- `AC02-39.03` 局部编辑未改行风格；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-39/03/result.json`。
- `AC02-39.04` 权限/xattr/ACL实际比对；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-39/04/result.json`。
- `AC02-39.05` 显式格式化可撤销归一化；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-39/05/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/editor/buffers.test.ts`：byte-exact BOM/EOL; independent history/selection; logical composition; save snapshot ACK; stale formatting; exact quotas。
- `tests/save/text-session.test.ts`：repeat dirty registration transfers original baseline; late load cleanup; exact mixed-EOL save; clean eviction。
- `tests/native-02/save.rs`：real disk conflict/digest/metadata/readonly/identity/write fault tests; feature test harness, not product UI。
- `tests/native-02/product-runtime.mjs`：default native services via isolated probe: raw byte save, owner races, test command/emit denial, actual fullscreen, Quit gate。

遗漏与实测目标：安装版各样本局部保存实际metadata与磁盘核对。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-39/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-40 — unverified

来源：[docs/specs/0.2/acceptance.md:80](../../specs/0.2/acceptance.md#L80)；F02-11、F02-12、F02-15、F02-16。

操作：5 MiB/50,000 行边界、超限输入/粘贴/格式化、极长单行、草稿总量超限。

通过条件：合法样本可操作；超限拒绝整次变更并反馈，不截断/清空；无冻结；后台 dirty 文本不丢弃，保存后可释放配额。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-40.01` 5MiB正常分段/50k行各边界；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-40/01/result.json`。
- `AC02-40.02` 超限输入/粘贴/format整次拒绝；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-40/02/result.json`。
- `AC02-40.03` 极长单行响应/软换行降级；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-40/03/result.json`。
- `AC02-40.04` 25MiB dirty总量/历史预算；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-40/04/result.json`。
- `AC02-40.05` 后台dirty保留/保存释放配额；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-40/05/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/editor/buffers.test.ts`：byte-exact BOM/EOL; independent history/selection; logical composition; save snapshot ACK; stale formatting; exact quotas。
- `tests/editor/lifecycle.test.ts`：strict prepared replacement; discard revision credentials; saved reservations; clean LRU; default 25MiB; async close freeze。
- `tests/editor/frontend.spec.ts`：real browser typing/BOM/EOL; all formatter routes; invalid Python/Go; exact 5MiB/50k; real worker termination。
- `tests/markdown/layout.spec.ts`：bidirectional actual block geometry <=32px; late image/shrink/anchor; source line map; capacity/sanitizer/resource cleanup。
- `tests/preview/preview.spec.ts`：real EditorHost Markdown blocks <=32px; HTML unsaved sanitized opaque author-style preview; 50k lines; formatter worker routes。

遗漏与实测目标：正式产品所有容量事务、长单行响应与草稿释放，逻辑配额非RSS。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-40/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-41 — unverified

来源：[docs/specs/0.2/acceptance.md:86](../../specs/0.2/acceptance.md#L86)；F02-13。

操作：各类型宽/窄窗口及全屏，检查段落、长表格、代码长行、PDF 页面。

通过条件：Markdown/泛文本间距可读，符合版式初值；局部内容不撑宽应用；代码保留缩进；PDF 只改页外间距不改页内内容。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-41.01` 全类型宽/窄/全屏；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-41/01/result.json`。
- `AC02-41.02` MD/文本阅读间距；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-41/02/result.json`。
- `AC02-41.03` 长表格/长代码局部滚动；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-41/03/result.json`。
- `AC02-41.04` 代码缩进保留；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-41/04/result.json`。
- `AC02-41.05` PDF只页外间距；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-41/05/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/markdown/layout.spec.ts`：bidirectional actual block geometry <=32px; late image/shrink/anchor; source line map; capacity/sanitizer/resource cleanup。
- `tests/pdf/reader.spec.ts`：200-page ranges/layers; page/zoom/anchors; bookmark/link; scanned/errors; cancel and font/filter teardown。
- `tests/preview/preview.spec.ts`：real EditorHost Markdown blocks <=32px; HTML unsaved sanitized opaque author-style preview; 50k lines; formatter worker routes。
- `tests/workspace/workspace.spec.ts`：working component fixture for toolbar/diagnostics/source tools/split/dialog behavior; execution evidence pending。

遗漏与实测目标：安装版全类型窄宽/全屏截图与局部溢出尺寸。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-41/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-42 — unverified

来源：[docs/specs/0.2/acceptance.md:87](../../specs/0.2/acceptance.md#L87)；F02-13。

操作：有作者 margin/max-width/背景/字号及响应式 CSS 的 HTML，切深浅主题/全屏。

通过条件：文档自身静态样式生效；未注入通用阅读边距或反色；资源/脚本仍受原隔离规则限制，外壳不受文档样式污染。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-42.01` HTML作者margin/maxwidth/bg/font/responsive；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-42/01/result.json`。
- `AC02-42.02` 深浅主题和全屏；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-42/02/result.json`。
- `AC02-42.03` 无通用边距/反色覆盖；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-42/03/result.json`。
- `AC02-42.04` 本地CSS/图片正确；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-42/04/result.json`。
- `AC02-42.05` 隔离和外壳样式不污染；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-42/05/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/html/reader.spec.ts`：local CSS paths/fonts; opaque frame; current source/token validation; hidden stage/reload; CSP; remote references rejected。
- `tests/preview/preview.spec.ts`：real EditorHost Markdown blocks <=32px; HTML unsaved sanitized opaque author-style preview; 50k lines; formatter worker routes。

遗漏与实测目标：安装版主题/全屏作者样式及资源隔离。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-42/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-43 — unverified

Candidate-only static parts (42871f is superseded; full AC remains unverified):

- `AC02-43.01` / `root-dmg-contents-and-isolated-install-copy-evidence`: passed; root readonly-mounted this exact DMG, compared all4 bundle files and copied to isolated install; M4B independently verified receipt binding and complete installed file hashes; app not launched by M4B.
- `AC02-43.01` / `app-executable`: passed; actual thin arm64 executable hash matches receipt and0.2.0 version checks; no functional runtime verdict.
- `AC02-43.01` / `signature-integrity`: passed; codesign deep/strict verifies integrity; signature is ad-hoc, not Developer ID trust or notarization.
- `AC02-43.02` / `app-plist-and-associations`: passed; actual Info.plist declares31 extensions + gitignore/env tags with Viewer/Editor/Alternate; no broad wildcard. Exact basename acceptance/Finder UI/default association unverified.

来源：[docs/specs/0.2/acceptance.md:88](../../specs/0.2/acceptance.md#L88)；F02-14。

操作：安装发布产物后，在系统“打开方式”逐类型选择；为测试文件设默认应用后双击冷启动。

通过条件：全部声明扩展名可选择；冷启动恢复会话后处理请求，最后成功项激活；不强行更改其他默认关联。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-43.01` 正式arm64安装候选；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-43/01/result.json`。
- `AC02-43.02` 31扩展打开方式逐项可选；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-43/02/result.json`。
- `AC02-43.03` 仅明确测试文件用户默认双击冷启；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-43/03/result.json`。
- `AC02-43.04` 先恢复再消费系统请求；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-43/04/result.json`。
- `AC02-43.05` 最后成功项激活且不强改全局关联；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-43/05/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/system/system-open-coordinator.test.ts`：FIFO/session gate; duplicate wake and ACK retries; owner adoption/navigation/pause interleavings; current file still under construction at indexing。
- `tests/native-02/product-runtime.mjs`：default native services via isolated probe: raw byte save, owner races, test command/emit denial, actual fullscreen, Quit gate。

遗漏与实测目标：Finder逐类型打开方式/测试文件默认双击从未执行；不得本工具自动设默认。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-43/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-44 — unverified

来源：[docs/specs/0.2/acceptance.md:89](../../specs/0.2/acceptance.md#L89)；F02-01、F02-07、F02-14。

操作：应用运行时双击、打开方式、拖 Dock；重复打开已有 dirty 文件、全屏中打开新文件。

通过条件：复用并前置同一窗口；只激活已有项，位置和修改不变；新文件按加入规则插入；全屏先按规格退出。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-44.01` 运行中双击/打开方式/Dock；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-44/01/result.json`。
- `AC02-44.02` 复用前置同窗口；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-44/02/result.json`。
- `AC02-44.03` 重复dirty只激活不改位置/修改；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-44/03/result.json`。
- `AC02-44.04` 新文件加入规则；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-44/04/result.json`。
- `AC02-44.05` 全屏先确认退出；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-44/05/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/system/system-open-coordinator.test.ts`：FIFO/session gate; duplicate wake and ACK retries; owner adoption/navigation/pause interleavings; current file still under construction at indexing。
- `tests/system/fullscreen-coordinator.test.ts`：preview-ready/target revision; native absolute state/exit/cancel/restore interleavings; current file still under construction at indexing。
- `tests/save/text-session.test.ts`：repeat dirty registration transfers original baseline; late load cleanup; exact mixed-EOL save; clean eviction。
- `tests/native-02/product-runtime.mjs`：default native services via isolated probe: raw byte save, owner races, test command/emit denial, actual fullscreen, Quit gate。
- `tests/product-editing/product.spec.ts`：real Controller + TextSession + workspace + preview fixture; native transport substitute; integration in progress。

遗漏与实测目标：物理Dock/双击/打开方式、dirty重复与系统全屏退出整链。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-44/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-45 — unverified

来源：[docs/specs/0.2/acceptance.md:90](../../specs/0.2/acceptance.md#L90)；F02-14。

操作：多文件系统事件及重复投递，中文/空格/百分号/emoji/符号链接，夹带失效/超限/未知文件。

通过条件：一次消费、规范身份去重；合法路径准确；部分失败摘要不阻断其他项；路径从不作为命令执行。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-45.01` 多文件事件/重复投递一次消费；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-45/01/result.json`。
- `AC02-45.02` 中文/空格/百分号/emoji/symlink；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-45/02/result.json`。
- `AC02-45.03` 规范身份去重；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-45/03/result.json`。
- `AC02-45.04` 失效/超限/未知部分失败；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-45/04/result.json`。
- `AC02-45.05` 路径不执行命令；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-45/05/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/system/system-open-coordinator.test.ts`：FIFO/session gate; duplicate wake and ACK retries; owner adoption/navigation/pause interleavings; current file still under construction at indexing。
- `tests/native-02/product_ownership.rs`：real Broker/disk register/save/query races, stale baseline release and owner handoff。
- `tests/native-02/product-runtime.mjs`：default native services via isolated probe: raw byte save, owner races, test command/emit denial, actual fullscreen, Quit gate。

遗漏与实测目标：正式产品特殊路径、多批失败/ACK及命令惰性字符串。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-45/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-46 — unverified

来源：[docs/specs/0.2/acceptance.md:91](../../specs/0.2/acceptance.md#L91)；F02-01、F02-02、F02-05、F02-08、F02-11、F02-16。

操作：正常退出重启，检查两组顺序、宽度、显隐、模式、软换行、格式化预览开关、阅读位置。

通过条件：必须状态恢复；正文按需加载；全屏/浮层/动画不恢复；已处理的未保存内容无虚假 dirty。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-46.01` 两组顺序/宽度/显隐恢复；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-46/01/result.json`。
- `AC02-46.02` 模式/wrap/格式化开关/阅读位置；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-46/02/result.json`。
- `AC02-46.03` 后台按需正文；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-46/03/result.json`。
- `AC02-46.04` 不恢复全屏/浮层/动画；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-46/04/result.json`。
- `AC02-46.05` 已处理draft无假dirty；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-46/05/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/domain/session-v2.test.ts`：v1 visible-order fixture migration; code/text preference and preferred width roundtrip; strict invalid snapshots。
- `tests/integration-shell/experience.spec.ts`：single-row/action width; 300ms/30px/s animation; ID anchored drag/cancel/edge scroll; keyboard order; width/split geometry/restart。
- `tests/integration-shell/shell.spec.ts`：three adapters positions/restart; outline keys/collapse; command echo; overlay; CSP/reload/link behavior。
- `tests/product-editing/product.spec.ts`：real Controller + TextSession + workspace + preview fixture; native transport substitute; integration in progress。

遗漏与实测目标：正式v2磁盘会话正常退出重启且原会话隔离。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-46/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-47 — unverified

来源：[docs/specs/0.2/acceptance.md:92](../../specs/0.2/acceptance.md#L92)；F02-01、F02-02。

操作：用实际 v1 会话升级，含缺失旧顺序字段/失效文件；重复迁移；再测试损坏/未来 schema。

通过条件：原有可见顺序、pin、活动项保留；新增字段取默认；迁移幂等且保留备份；坏会话不覆盖唯一备份、不崩溃循环。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-47.01` 实际v1含缺顺序/失效文件；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-47/01/result.json`。
- `AC02-47.02` 可见序/pin/active保留及新增默认；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-47/02/result.json`。
- `AC02-47.03` 重复迁移幂等；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-47/03/result.json`。
- `AC02-47.04` 原字节唯一备份保留；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-47/04/result.json`。
- `AC02-47.05` 坏/未来schema不覆盖备份/崩溃循环；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-47/05/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/domain/session-v2.test.ts`：v1 visible-order fixture migration; code/text preference and preferred width roundtrip; strict invalid snapshots。
- `tests/domain/document-store.test.ts`：native identity dedupe; MRU close fallback; stale success/error/view rejection; reselect target preservation。

遗漏与实测目标：实际v1合成会话在产品升级、备份原字节与未来schema锁写。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-47/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-48 — unverified

Candidate-only static parts (42871f is superseded; full AC remains unverified):

- `AC02-48.01` / `full-offline-file-and-vite-graph-integrity`: passed; 253 actual files and Vite static/dynamic graph verified; this does not establish installed offline execution.
- `AC02-48.01` / `go-runtime-notices-and-python-go-offline-wasm`: passed; Ruff/gofmt actual WASM equals locked local source bytes; Go/TinyGo/LLVM notice hashes match; formatter runtime unverified.
- `AC02-48.01` / `all-notice-body-gaps`: failed; 21 mandatory npm/Cargo notice entries have no full license body; one additional npm metadata-only entry has unverified distribution scope; root remediating all22.
- `AC02-48.01` / `prettier-embedded-notice-and-acorn-dynamic-chunk`: passed; acorn dynamic chunk present in actual format worker graph; exact Prettier LICENSE and bundled THIRD-PARTY-NOTICES preserved; not formatting correctness or P95.
- `AC02-48.01` / `pdf-worker-distribution`: passed; PDF worker is embedded raw source used for Blob module worker; decoded actual bundle literal exactly matches local locked PDF.js source.
- `AC02-48.01` / `external-workers-literal-references-and-probe-exclusion`: passed; four external worker assets and48 literal references inspected; no known acceptance/native-test/WDIO markers; absence of known strings does not establish runtime IPC/ports/network isolation.
- `AC02-48.03` / `minimum-permission-source`: passed; frozen source main capability has34 explicit permissions and exact CSP, no global Tauri; actual default IPC/bridge rejection unverified.
- `AC02-48.04` / `minimum-permission-source`: passed; frozen source main capability has34 explicit permissions and exact CSP, no global Tauri; actual default IPC/bridge rejection unverified.

来源：[docs/specs/0.2/acceptance.md:98](../../specs/0.2/acceptance.md#L98)；F02-07、F02-11、F02-14–16。

操作：断网运行；编辑/重览含危险 HTML、越界资源、XML 实体、代码字符串的文件；伪造保存/桥接请求。

通过条件：所需引擎全部随包；无用户代码执行、越界读写或自动联网；隔离不因编辑/检索/全屏放宽。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-48.01` 正式包断网所有引擎可用；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-48/01/result.json`。
- `AC02-48.02` 危险HTML/越界资源/XML实体/代码仅数据；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-48/02/result.json`。
- `AC02-48.03` 伪造save/桥接权限拒绝；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-48/03/result.json`。
- `AC02-48.04` 编辑/检索/全屏不放宽隔离；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-48/04/result.json`。
- `AC02-48.05` 无自动联网/越界读写；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-48/05/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/html/reader.spec.ts`：local CSS paths/fonts; opaque frame; current source/token validation; hidden stage/reload; CSP; remote references rejected。
- `tests/markdown/layout.spec.ts`：bidirectional actual block geometry <=32px; late image/shrink/anchor; source line map; capacity/sanitizer/resource cleanup。
- `tests/formatters/formatters.test.ts`：JSON literal precision/key order; XML semantic whitespace/CDATA/entity; JS/TS/CSS/Python/Go/HTML preservation and idempotence。
- `tests/native-02/save.rs`：real disk conflict/digest/metadata/readonly/identity/write fault tests; feature test harness, not product UI。
- `tests/native-02/product-runtime.mjs`：default native services via isolated probe: raw byte save, owner races, test command/emit denial, actual fullscreen, Quit gate。
- `scripts/offline-assets.mjs`：existing complete dist file SHA256 plus Vite imports/dynamicImports and required categories verify。

遗漏与实测目标：正式候选静态+实际IPC/网络观测；default probe不是最终Controller/UI。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-48/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-49 — unverified

来源：[docs/specs/0.2/acceptance.md:99](../../specs/0.2/acceptance.md#L99)；F02-02–12。

操作：仅用键盘执行列表移动、icon 操作、拖宽等价操作、编辑保存、浮层和全屏退出；深浅主题/减少动态效果。

通过条件：控件有名称和焦点，行内操作可达，状态不只靠颜色；无非预期焦点陷阱；原生菜单与快捷键每次只执行一次。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-49.01` 键盘列表排序/icon/调宽等价；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-49/01/result.json`。
- `AC02-49.02` 编辑/保存/浮层/全屏退出；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-49/02/result.json`。
- `AC02-49.03` 名称/焦点/非仅颜色；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-49/03/result.json`。
- `AC02-49.04` 深浅主题/减少动态；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-49/04/result.json`。
- `AC02-49.05` 原生菜单/快捷键单次执行；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-49/05/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/integration-shell/experience.spec.ts`：single-row/action width; 300ms/30px/s animation; ID anchored drag/cancel/edge scroll; keyboard order; width/split geometry/restart。
- `tests/integration-shell/shell.spec.ts`：three adapters positions/restart; outline keys/collapse; command echo; overlay; CSP/reload/link behavior。
- `tests/editor/lifecycle-host.spec.ts`：real CM view selection/scroll/wrap/readonly; synthetic composition; padded fractional SourceViewport; trusted intent; async freeze。
- `tests/workspace/workspace.spec.ts`：working component fixture for toolbar/diagnostics/source tools/split/dialog behavior; execution evidence pending。
- `tests/system/fullscreen-coordinator.test.ts`：preview-ready/target revision; native absolute state/exit/cancel/restore interleavings; current file still under construction at indexing。
- `tests/product-editing/product.spec.ts`：real Controller + TextSession + workspace + preview fixture; native transport substitute; integration in progress。

遗漏与实测目标：物理菜单/快捷键/全屏ESC；系统主题/减少动态与全键盘录屏。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-49/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-50 — unverified

来源：[docs/specs/0.2/acceptance.md:100](../../specs/0.2/acceptance.md#L100)；F02-02、F02-03、F02-05、F02-08、F02-12、F02-16。

操作：录制普通输入、拖列表、调宽、名称动画；每类型采样输入到预览至少 20 次。

通过条件：P95 ≤ 500 ms；常规交互无 >100 ms 主线程长任务；图表另记最终耗时，不能仅测占位或防抖回调。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-50.01` 每类型普通100KiB约1000行>=20原样本；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-50/01/result.json`。
- `AC02-50.02` 最后输入到当前正文commit P95<=500ms；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-50/02/result.json`。
- `AC02-50.03` 启动<=200ms；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-50/03/result.json`。
- `AC02-50.04` 拖动/调宽/动画录制无>100ms长任务；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-50/04/result.json`。
- `AC02-50.05` 图表最终完成独立计时；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-50/05/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/editor/frontend.spec.ts`：real browser typing/BOM/EOL; all formatter routes; invalid Python/Go; exact 5MiB/50k; real worker termination。
- `tests/integration-shell/experience.spec.ts`：single-row/action width; 300ms/30px/s animation; ID anchored drag/cancel/edge scroll; keyboard order; width/split geometry/restart。
- `tests/product-editing/product.spec.ts`：real Controller + TextSession + workspace + preview fixture; native transport substitute; integration in progress。

遗漏与实测目标：未有最终candidate每类型>=20原始commit时延及主线程录制。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-50/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-51 — unverified

来源：[docs/specs/0.2/acceptance.md:101](../../specs/0.2/acceptance.md#L101)；F02-07、F02-11、F02-12、F02-16。

操作：20 文档三轮切换，包含 10 图 Markdown、代码格式化、dirty 缓冲区；重复进出全屏/重载。

通过条件：单活动预览；旧 worker/iframe/Blob/监听可释放；无持续增长趋势；草稿逻辑上限与实际进程 RSS 分开记录。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-51.01` 20混合文档三轮含10图/格式化/dirty；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-51/01/result.json`。
- `AC02-51.02` 单活动预览；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-51/02/result.json`。
- `AC02-51.03` 旧worker/iframe/Blob/监听释放；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-51/03/result.json`。
- `AC02-51.04` 反复全屏/reload资源趋势；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-51/04/result.json`。
- `AC02-51.05` 草稿逻辑配额与全进程RSS分列；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-51/05/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/editor/lifecycle.test.ts`：strict prepared replacement; discard revision credentials; saved reservations; clean LRU; default 25MiB; async close freeze。
- `tests/preview/host.test.ts`：full stamp current revision; pending/retained failed body; stale candidate cleanup; resource scopes。
- `tests/markdown/layout.spec.ts`：bidirectional actual block geometry <=32px; late image/shrink/anchor; source line map; capacity/sanitizer/resource cleanup。
- `tests/html/reader.spec.ts`：local CSS paths/fonts; opaque frame; current source/token validation; hidden stage/reload; CSP; remote references rejected。
- `tests/pdf/reader.spec.ts`：200-page ranges/layers; page/zoom/anchors; bookmark/link; scanned/errors; cancel and font/filter teardown。
- `tests/acceptance/performance/coalition-series.mjs`：existing coalition/process-group RSS collection; permissions/attribution completeness must be audited。

遗漏与实测目标：未有最终candidate三轮全部专属WebKit/worker进程趋势/资源计数。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-51/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-52 — unverified

Candidate-only static parts (42871f is superseded; full AC remains unverified):

- `AC02-52.01` / `all-notice-body-gaps`: failed; 21 mandatory npm/Cargo notice entries have no full license body; one additional npm metadata-only entry has unverified distribution scope; root remediating all22.
- `AC02-52.01` / `root-static-budget-current-candidate-binding`: passed; same-candidate root budget verified against actual253 files/gzip and installer hash:10072098 installer bytes;174205 shell gzip;2313213 diagram gzip; dependency deltas and P95/RSS unverified.
- `AC02-52.02` / `runtime-embedded-resources-performance-and-distribution-trust`: unverified; normal final installed runtime and complete performance remain unverified; no old visible native result inherited.
- `AC02-52.03` / `runtime-embedded-resources-performance-and-distribution-trust`: unverified; normal final installed runtime and complete performance remain unverified; no old visible native result inherited.
- `AC02-52.04` / `runtime-embedded-resources-performance-and-distribution-trust`: unverified; normal final installed runtime and complete performance remain unverified; no old visible native result inherited.

来源：[docs/specs/0.2/acceptance.md:102](../../specs/0.2/acceptance.md#L102)；全部。

操作：对本次最终发布产物测完整包体、全部子进程内存、冷启动及各格式打开/格式化耗时。

通过条件：有环境、样本、P95/原始记录及新增依赖增量；沿用预算，不沿用旧候选通过结果；超预算有明确未通过或已修订规格结论。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-52.01` 同最终candidate包体/新增依赖增量；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-52/01/result.json`。
- `AC02-52.02` 全部专属子进程RSS；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-52/02/result.json`。
- `AC02-52.03` 冷启动/各格式打开冷/热/格式化；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-52/03/result.json`。
- `AC02-52.04` 环境/原始样本/nearest-rank P95；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-52/04/result.json`。
- `AC02-52.05` 超预算failed或批准规格修订；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-52/05/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `scripts/offline-assets.mjs`：existing complete dist file SHA256 plus Vite imports/dynamicImports and required categories verify。
- `scripts/budget-report.mjs`：existing fresh-lock shell/diagram gzip and actual installer size report; root owns final execution。
- `tests/acceptance/performance/release-series.mjs`：existing release timing series entry; old version/sample assumptions require root review。
- `tests/acceptance/performance/coalition-series.mjs`：existing coalition/process-group RSS collection; permissions/attribution completeness must be audited。

遗漏与实测目标：无0.2.0最终receipt/安装包/当前预算原始记录；旧0.1内存失败不继承通过或失败。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-52/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-53 — unverified

来源：[docs/specs/0.2/acceptance.md:103](../../specs/0.2/acceptance.md#L103)；F02-17。

操作：选中文档、焦点留在侧栏，连续上下键跨两组；再测空组、全列表首尾、长列表、拖动后顺序、dirty 文档与焦点在编辑器/菜单时。

通过条件：按显示顺序立即激活，无需 Enter；跨组不排序，首尾不循环；目标自动可见且焦点留侧栏；快速按键不被旧加载反向覆盖；修改保留，编辑器/菜单箭头不误切文档。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-53.01` 侧栏上下即激活跨组；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-53/01/result.json`。
- `AC02-53.02` 空组/首尾不循环；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-53/02/result.json`。
- `AC02-53.03` 长列表目标可见焦点留侧栏；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-53/03/result.json`。
- `AC02-53.04` 拖后顺序/dirty/快速旧加载；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-53/04/result.json`。
- `AC02-53.05` 编辑器/菜单箭头不切文档；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-53/05/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/domain/order-v2.test.ts`：adds in input order; anchor moves/pin edges; duplicate registration baseline; synchronous adjacent navigation。
- `tests/integration-shell/experience.spec.ts`：single-row/action width; 300ms/30px/s animation; ID anchored drag/cancel/edge scroll; keyboard order; width/split geometry/restart。
- `tests/integration-shell/review-regressions.spec.ts`：RV02-M1-001 old accepted/picker batches retain newer selection; RV02-M1-002 cancel clears layout preview。
- `tests/product-editing/product.spec.ts`：real Controller + TextSession + workspace + preview fixture; native transport substitute; integration in progress。

遗漏与实测目标：正式可编辑产品dirty/编辑器/菜单焦点；快速箭头与旧系统打开独立复查。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-53/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

### AC02-54 — unverified

来源：[docs/specs/0.2/acceptance.md:104](../../specs/0.2/acceptance.md#L104)；F02-18。

操作：在各类对照视图测量中间分隔线，hover/focus 后鼠标和键盘调宽；跨 HTML iframe 拖动、取消、双击并重启。

通过条件：布局/默认可见线宽 1 px，透明命中总宽 6 px 且不额外占位；无宽色带；hover/focus 不引起布局变化；两栏各至少 260 px、总宽至少 521 px；拖动、2% 键盘步长、取消/复位、比例恢复和阅读锚点正常。

逐子场景（均 unverified；每个检查点的独立 sourceCoverage/具体路径/缺口见机器索引；not-evidenced 明确没有可替代的自动化证据）：

- `AC02-54.01` 各类型对照1px布局/6px透明命中；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-54/01/result.json`。
- `AC02-54.02` hover/focus无布局变化/无宽带；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-54/02/result.json`。
- `AC02-54.03` 两栏>=260总宽>=521；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-54/03/result.json`。
- `AC02-54.04` 鼠标跨iframe/2%键盘/取消/双击；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-54/04/result.json`。
- `AC02-54.05` 重启比例/阅读锚点；证据目标 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-54/05/result.json`。

现有具体测试及已审读行为（存在/映射状态 unverified，不代表执行）：

- `tests/integration-shell/experience.spec.ts`：single-row/action width; 300ms/30px/s animation; ID anchored drag/cancel/edge scroll; keyboard order; width/split geometry/restart。
- `tests/workspace/workspace.spec.ts`：working component fixture for toolbar/diagnostics/source tools/split/dialog behavior; execution evidence pending。
- `tests/preview/preview.spec.ts`：real EditorHost Markdown blocks <=32px; HTML unsaved sanitized opaque author-style preview; 50k lines; formatter worker routes。

遗漏与实测目标：所有产品对照类型（旧仅MD）真实WK几何/跨iframe/重启锚点。在 `tests/acceptance-02/evidence/<sourceFingerprint>/AC02-54/` 记录同一 candidate 的真实 WK/安装操作、样本哈希、必要磁盘字节/截图/录屏。

## 未替代的 0.1 回归

全部仍须在最终候选执行，状态 unverified。旧已通过记录不继承，旧内存失败作为风险背景而非本次实测。

- AC-01–05 identity/open/close/stale result parts
- AC-07–12 block mapping <=32px, anchors/sync/capacity
- AC-13–20 PDF bookmarks/ranges/virtualization/HTML static resources and isolation/outline
- AC-21 pin relative order/close, not old MRU display
- AC-22–32 lazy restore/corruption/boundaries/offline/worker and URL release
- AC-33–37 unchanged keyboard/theme/capacity/performance with current candidate
- AC-38–49 all four diagram engines, full Mermaid grammar matrix, 3s real termination, 10 diagram lifecycle/security/budget

明确被 0.2 替代的旧期望（不得据旧测试回退）：

| 旧期望 | 当前替代与仍保留内容 |
| --- | --- |
| MRU/recent activation display order | AC02-01–06/53 explicit addition and manual order; retain MRU close fallback |
| read-only Markdown source | AC02-23–29 editable source with save/leave protection; retain block mapping |
| fixed 528px split / fixed side widths | AC02-12–14/54 adjustable preferred geometry; retain no vertical stacking |
| outline internal close and old tabs/exception bar | AC02-15–16/20–22 icon toolbar and anchored diagnostics |
| no system file associations | AC02-43–45 Alternate 31-extension associations; no global default takeover |

## 冻结后执行入口

root 提供 sourceFingerprint、正式 build-receipt.json、.app、候选 dist、DMG 后开始。先做只读静态 audit；再在合成工作副本和隔离会话完成每项实际操作。正式 Finder/Dock/IME/全屏/保存必须用当前安装候选；性能复用既有 offline-assets/budget-report/performance 入口并由 root 统一测量。任何源码/依赖/配置/资源变化都需重新绑定候选并重跑受影响功能与完整预算。

每个 result.json 保存 checkpoint ID、passed/failed/unverified、candidate 指纹及 executable/installer hash、执行人/时间/OS/硬件/WebKit、样本 manifest hash、操作步骤、实际结果、原始证据路径与限制。不允许用截图覆盖整个 AC，也不允许用 source-inspected/test-authored 替代运行结果。
