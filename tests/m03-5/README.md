> 当前进度（2026-12-02）：下文的“第一阶段/未接线”描述是保留的历史工具契约。共享集成、Finder/drop/picker、nativeReady 前有界队列、ACK 后真实 Store/Session、进度取消、会话恢复均已有产品接线与独立功能 review。实际安装发布候选 source `0c4f695896e7a96685a4709ebcd9313eaa39a3cb2475ba0071fde9030f2980ec` 已完整封存；最终 PERF/66AC 仍按实际记录逐项验收，不能从工具或旧 checkpoint 推导通过。
>
> 当前收据见 `docs/0.3/implementation/m03-5-final-candidate.json`；完整 source/dist/app/appex/DMG/gate source+见证在 `m03-5-attachments/2026-12-02T11-26-48-990Z-sealed-candidate`。独立隔离安装仅改变名称/ID/私有数据位置，正式 app 不含诊断动作 bridge。`external-performance.mjs` 用 NSWorkspace/真实外写驱动正式 reader；`QF_M03_5_TIMING_ONLY=1` 仅省略重复的 RSS 静置等待，不能据这些短窗口判稳定内存。所有 paint 都必须匹配版本、正文 SHA/实际 PDF 像素及可见焦点；后台 metadata/原始 RSS 和浏览器 fixture 另列。30min 子集缺搜索/调宽/草稿/主题/locale/放大/物理输入，永远不等同完整 mixed acceptance。

# M03-5 独立采集与审计工具

本目录是 T03-039–046 的第一阶段准备，不是产品性能通过。只操作新证据文件、自己的临时目录和显式指定的只读进程；不安装应用、不改默认关联、不读写用户会话。所有输出使用新目录或 `wx`，旧失败不覆盖。

从仓库根运行：

```sh
node tests/m03-5/preflight.mjs
node tests/m03-5/verify.mjs
node tests/m03-5/selftest-series.mjs
```

额外授权后的原生bulk checkpoint：

```sh
# 共享owner通知依赖稳定后，核验一次最新源码：
node tests/m03-5/run-native.mjs
# 施工期间复核独立实现，保留并使用已记录的真实Broker快照：
node tests/m03-5/run-native.mjs --shared-snapshot docs/0.3/implementation/m03-5-attachments/2026-12-02T07-47-46-753Z-bulk-native
# FD256的原始因果检查（保留报告，不再重复已确认失败规模）：
node tests/m03-5/run-fd-probe.mjs
# 修复后仅对child调用实际生产预算API，并按相同规模/取消/低hard复测：
node tests/m03-5/run-fd-probe.mjs --with-budget
```

The current default runs the 28 Broker and four session tests offline, followed by
Clippy with warnings denied. Use a populated Cargo cache and a private `TMPDIR`.
The probe derives its lock from the captured `src-tauri/Cargo.lock` and records
both digests in `lock-binding.json`. It compiles the production attachment code
up to the desktop settings adapter. This checks the Broker against real files
without launching the app.

`--production-seal <directory>` requires a frozen product lock in the source
inventory. An older `--shared-snapshot` without that input must supply its own
unchanged `probe-Cargo.lock`. Incomplete or incompatible inputs fail the run.
`--filter <name>` must match a passing test and only certifies that selection.

#### Historical checkpoint

这是生产bulk模块+真实Broker/真实临时文件的21场景原生检查，包含取消后dirty保存、两批同path交错/精确owner CAS、ACK丢响应/段重放、真实权限失败、1000个不同小文件、10000次重复路径输入的协议边界、30s/5min可控时钟和后台reaper。后两种规模不等同spec混合100KiB千文件基线或万文件压力报告。harness复制完整被测源依赖、仅给复制的Broker追加子模块声明；共享源不变。Cargo/lock/snapshot在自己的temp，专用可复用target为OS temp下quickfile-m03-5-native-target，不访问主dist。latest与历史快照源逐份SHA/变更清单分列；历史通过不替代最新依赖接线通过。

当前Rust新模块的API、四handler/build/ACL、migration未Ready时原生路径分段暂存、picker原生起点、ACK后的前端发布/恢复见[接入契约](../../docs/0.3/implementation/m03-5-contracts.md)。旧reserve之前的入口缓冲仍由共享owner接线，没有在本目录冒充实际Finder产品验证。

`verify` 串行执行 Node 严格自测、独立 Vitest bulk 客户端/coordinator测试、定向 TypeScript/lint、只读原生 observer 自测、完整 synthetic attempts 的 CLI 审计。Vitest只运行本目录两份TS测试，cache在OS temp；不构建主dist或Quick Look。原生日志来自本次Node工具进程，没有主应用性能数据。`selftest-series`固定20个1…20ms合成样本，并保存failed/timeout/cancelled/incomplete各1次；median=10.5、P95=19只验证统计口径。

新coordinator测试也使用本目录定向Vitest：实际DocumentStore与SessionCoordinator，只有native桥接为double；目前client22+coordinator13共35项。`verify`还顺序重放reviewer002/003的**原始输入/冻结旧源SHA**，并归档修后正向连续窗口/五轮实际资源log关联。精确有限fixhandoff见[实施报告](../../docs/0.3/implementation/m03-5-implementation.md)。无共享Controller/main接线时不能宣称产品T039或性能通过。

## 证据绑定

`make-receipt.mjs evidence-root operator-config.json new-receipt.json` 从明确选择的本地文件读实际大小/SHA，再生成收据。config 提供 `candidateId`、可选 `executionId`、`provenance`、`buildMode`、`features`、`inputs:[{role,path}]`。path 必须相对 evidence-root，真实路径不能逃出根；fixture/收据文本不执行为代码或命令。

必须有 `source`（逐份实际源输入）、一个 `executable`、一个 `fixture-manifest`、一个 `environment`；场景实际文件还须以 `fixture` 绑定。RSS另需实际编译的 `observer` 二进制。`sourceFingerprint` 是按路径排序的 `{path,bytes,sha256}` 源清单的JSON SHA，不能与M0或其他序列化口径的指纹直接等同。

`installed-wk` 只允许 `release`，拒绝 native-test/acceptance/preflight/WDIO features，并要求 `build-receipt`、`installation-receipt`、`release-differences` 文件。工具验证这些输入的**实际字节绑定**，不证明安装回执内容真实、全源清单完整或签名可信；最终候选仍要审查源闭包、实际app/appex/安装身份和正式release差异。浏览器、原生自测、synthetic都保留独立provenance。当前没有可用的0.3最终安装收据。

## 时间采集

```text
node tests/m03-5/cli.mjs observe-endpoint RECEIPT EVIDENCE_ROOT SCENARIO_JSON NEW_ATTEMPTS_JSONL OBSERVATION_SIDECAR
node tests/m03-5/cli.mjs audit-timing RECEIPT EVIDENCE_ROOT ATTEMPTS_JSONL NEW_REPORT_JSON
```

SCENARIO_JSON包含：

```json
{
  "scenario": {
    "metric": "PERF03-06", "format": "markdown", "dataset": "SCALE-1000",
    "entry": "picker", "temperature": "warm-process", "cache": "miss", "engineState": "loaded",
    "mode": "preview", "fixtureId": "实际样本ID", "fixtureSha256": "实际64位SHA", "endpointId": "body"
  },
  "expected": { "documentId": "实际文档身份", "contentVersion": "实际版本" },
  "independenceId": "本次独立操作身份", "timeoutMs": 30000
}
```

上述中文SHA占位必须替换，校验会拒绝占位。collector先fsync `attempt-started` 并输出新attemptId；外部原生/视觉执行者随后执行操作并写OBSERVATION_SIDECAR。该文件必须带相同attemptId、`event`（例如body-interactive）、documentId/contentVersion/fixtureSha256/endpointId、visible/targetConfirmed/readable/interactive=true、placeholder=false、visibilityState=visible、focused=true、`evidence:[{path,sha256}]`。PDF/图表另需painted=true；图表sourceFallback=false。冷进程需processEpoch/freshProcessConfirmed，首引擎需includesEngineInitialization。

外部观察使用同一Node hrtime包络，包含人工动作/观察/轮询开销；超预算只判上界不足以证明达标，不直接判产品慢。精确原生同钟事件可通过静态导入 `timing.mjs` 的审计接口提交 `same-monotonic`；禁止将JS与原生不同clock直接相减。原生picker确认/Finder/drop收到路径的实际起点，仍需产品接线。

按metric/format/dataset/entry/冷热/cache/引擎/mode/原件/逐图endpoint和候选等全部维度分组。每组≥20独立有效样本才输出median/P95，nearest-rank在20样本取第19项。失败/timeout令功能组失败，取消单列；中断只留下start则计incomplete。一个JSONL可含多次采集，但每次collector独占新输出；合并须保留所有原始事件，不能摘掉失败或重复样本。

## 连续原生资源采集

```text
node tests/m03-5/cli.mjs watch-resources RECEIPT EVIDENCE_ROOT PHASE_JSON NEW_RSS_JSONL COALITION_HELPER ROOT_PID 1800 1000 [OWNERSHIP_REVIEW_OR_-] [COUNTER_SIDECAR]
node tests/m03-5/cli.mjs audit-resources RECEIPT EVIDENCE_ROOT RSS_JSONL NEW_REPORT_JSON
```

先把既有 `tests/acceptance/performance/coalition.c` 编译到专用临时位置并绑定其SHA。收据的executable必须与ROOT_PID实际可执行文件字节相符。采集不启动/终止/置前任何app。

PHASE_JSON含收据计算后的receiptSha256、dataset（empty/SCALE-20/SCALE-1000/SCALE-10000）、phase、唯一changeId、stage（action/settled）、activeDocumentId、contentVersion。动作前/后由执行者原子替换该sidecar；采集器仅只读。每次阶段/文档/版本变化重新计静置时间，静置≥5s并≥3个有效归属样本才算稳定中位数。预算固定120/300/450MiB，10000只报告压力，不虚构门槛。保留完整采样窗口、observerCost/maxGap和错误；sampledPeak不代表未采样绝对峰值。

稳定三点必须连续。collector error、归属不完整或超过声明intervalMs两倍的采样gap会中断窗口，恢复后从首个可信点重新静置5s并再连续取≥3点；不能过滤掉错误再拼中位数。报告保留每个windowId/firstSequence/lastSequence/trustedStartNs与interruptions，旧错误不会删去。

归属review必须包含rootPid/rootStartNs/resourceCoalition、inventoryComplete=true、实际证据文件哈希、全部members的pid/startNs/command/role/exclusive/proof。role涵盖main/webcontent/gpu/worker；worker在WebContent内时须另给workers.scope=inside-reviewed-webcontent及证据。成员/出生/路径/数量/总RSS任一不符都unverified；未知成员仍在原始coalition总量，不静默扣除。归属未定时只读取明确root的fd，其他fd保留null。lsof与第二次进程快照进行出生集合包络，变化标unverified。

COUNTER_SIDECAR可提供另一个实际观察器的DOM/Blob/worker/listener/frame/activePreview/activeWatch整数计数，带相同receiptSha256、activeDocumentId/contentVersion/changeId、observationId、observerMethod、provenance和实际evidence。计数作为**未同步的独立sidecar观察**保留，不把浏览器计数替代原生RSS/监视归属，不推导跨钟耗时或无泄漏。没有桥接时为null，不猜零。当前产品计数桥接尚未授权/接入。

## 循环、30min与万文件工作负载审计

```text
node tests/m03-5/cli.mjs audit-workload RECEIPT EVIDENCE_ROOT ACTUAL_WORKLOAD_JSONL NEW_REPORT_JSON
```

执行者记录workload-started/action/finished，同一receiptSha256/clock，时间用十进制ns字符串。kind为leak-cycle、mixed-30min、stress-10000-present或stress-10000-missing。action有唯一actionId、kind、status（complete/failed/timeout/cancelled）、startedNs/endedNs、targetConfirmed和evidence。只允许顺序单调操作，所有失败保留。

- leak-cycle：千文件库抽20个不同身份，按documents顺序循环5轮（round/slot/documentId）；每轮round-settled引用相同anchorDocumentId和stableResourcePhase；随后100次rapid-switch，slot=0…99；终点回同一anchor。覆盖检查不替代真实稳定资源曲线。
- mixed-30min：≥1800000ms，实际switch/search/resize/draft-edit/external-write/theme/locale/diagram-zoom均有成功证据，不能仅空等30min。
- stress两种文件状态分别执行restore/scroll-to-end/region-keyboard/cross-group/move/pin/remove/batch-add/batch-cancel/locate-active/external-write/exit/restart。

终点必须证明内容/顺序一致、草稿保护、正常退出和重启恢复，压力另记录dataLoss=false、crashed=false、cancellationReleased=true。审计最多给coverage-complete-requires-evidence-review，不给产品/无泄漏通过。原生终点、fd/DOM/Blob/worker/listener完整曲线、真实操作/图像、最终安装候选仍需人工与产品证据交叉核验。

leak-cycle现在按日志的实际顺序核验1…5轮，各20次动作后才有本轮round-settled，全部轮尾后才100次rapid。每个轮尾及最终workload-finished需同receipt/clock、单调ns、contentVersion、实际evidence、非空stableResourcePhase，并带 `resource:{path,sha256,windowId}`。CLI实读/核SHA该资源JSONL及归属证据，auditResources重算匹配同库/文档/版本/phase的实际可信稳定窗口；各轮/最终引用不同窗口。没有实际资源报告、空字符串、前置/倒序/异钟anchor均不能coverage-complete；原始输入全部保留。纯函数调用可传`{resourceReports}`，必须来自实读auditResources，最高仍requires-evidence-review。

未实现的产品门禁：正式WK采集driver/逐图终点、native bulk的真实Tauri/系统入口/Store接线、主线程长任务/原生帧追踪、全格式标准和边界组、最终66AC/离线/物理IME/安装/签名/分发。真实bulk actor已独立实现和FS验证；现有脚本不关闭上述产品门禁。
