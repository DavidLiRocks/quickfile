# M7 测量与发布审计工具独立审查

日期：2026-11-30（Asia/Shanghai）。最新结论：**M7-T01/T02/T03 均已独立复查关闭，工具检查证据见各复查段。正式产品计时、RSS、DMG、安装与 features 验收仍 pending。** 下文保留首次问题及冻结快照。本报告没有实测产品性能值，也不把工具自测通过或尚未执行的指标写成产品 AC 通过/失败。

只读审查当前 `tests/acceptance/performance/**` 与 `tests/acceptance/audit-release.mjs`，参考 spec architecture §5、AC-35/36/49、实施设计 09 的测量口径；必要时只读产品 readiness 调用点。仅新增本报告，没有修改 M7 文件、产品源码、配置或依赖，没有启动 GUI、AX observer、coalition helper、WDIO/native driver、浏览器或共享 build。验证只运行 Node 工具自测、语法检查、纯数据汇总和系统临时目录中的合成静态文件。

## M7-T01 [P2] RSS 汇总会把不同机器和进程拼成完整三轮

- 位置：`tests/acceptance/performance/model.mjs:94–123`，尤其 phase key 的 100–103 行、三轮 key/查找的 112–118 行。
- 调用：把同一 build、同一 scenario 的不同执行追加到一个 JSONL 后，`report.mjs report ... rss.jsonl` 调 `summarizeRss()`。phase 仅按 buildFingerprint/buildMode/scenario/phase 分组；三轮仅按 buildFingerprint/buildMode/scenario 查找。输入中即使已有 environmentFingerprint、rootPid、rootStartNs、resourceCoalition 或 processEpoch，也全部不参与分组/一致性检查。
- 实际确定性复现：三轮分别来自 `machine-1/2/3`、不同 root PID/出生时间/coalition，每轮三个合成 100 MiB、settledMs=5000、ownershipComplete=true 的记录，activeDocumentId 都为 doc-A。输出仍为三项 `budgetVerdict=within-budget`，并给出 `loops[0].complete=true, sameAnchor=true, deltaBytes=[0,0]`。**这些是合成值，绝不是应用 RSS 结果。** 即使总 fullAcVerdict 仍 pending，这个局部 complete 也不能证明同一应用连续三轮切换。
- 影响：跨机器稳定值可能被合并；跨进程重启可清空累积状态，却被标成同一进程的三轮趋势。该问题会污染 AC-35/36/49 的归属与趋势证据，不表示产品有内存泄漏。
- 建议：在采集记录中保留并强制核对一次执行/机器/fixture 身份；稳定 phase 不混合不同 root process epoch，三轮必须来自同一应用进程与同一环境。动态 helper 成员可以变化，不能把 helper PID 集合固定不变作为要求；根进程出生身份和执行身份需要稳定。缺失这些身份时保持 incomplete，不发明自动泄漏容差。

仓库根可直接重现，不运行系统采集器：

```sh
node --input-type=module - <<'NODE'
import { summarizeRss } from './tests/acceptance/performance/model.mjs';
const rows = [1, 2, 3].flatMap(round => Array.from({ length: 3 }, () => ({
  buildFingerprint: 'same-release', buildMode: 'release', scenario: 'mixed-20',
  phase: `round-${round}`, activeDocumentId: 'doc-A',
  environmentFingerprint: `machine-${round}`, processEpoch: `process-${round}`,
  rootPid: 100 + round, rootStartNs: String(round * 100),
  resourceCoalition: String(1000 + round), rssBytes: 100 * 1024 * 1024,
  settledMs: 5000, ownershipComplete: true,
})));
console.log(JSON.stringify(summarizeRss(rows), null, 2));
NODE
```

## M7-T02 [P2] 静态 audit 放过缺失的产品 HTML 和固定运行时文件

- 位置：`tests/acceptance/audit-release.mjs:34–42`。35 行只验证 Vite graph 中 `index.html` 的 isEntry，没有验证实际 `index.html` 文件属于 manifest；41–42 行对固定文件也使用 startsWith。
- 实际确定性复现：沿用现有 `harness.test.mjs:24–38` 的合成静态输入结构，所有保留文件的 bytes/hash 和 lock hash 均匹配。对两个独立副本分别：①移除 index.html 及其 manifest 行，仍保留 graph 的 index.html entry；②把 runtime/diagram-runner.js 及 manifest path 同时改为 runtime/diagram-runner.js.backup。两者都返回 **static-check-pass**（分别 8 和 9 assets）。第二种会以 `.backup` 前缀匹配替代实际 runner URL。
- 这不是要求静态 audit 证明原生安装或所有动态请求。缺少入口 HTML/指定 runner 是其当前声称检查的静态分发正确性，应该先拒绝。对应 AC-27/35/49 的离线资源证据，不能据目前的 pass 判断这些固定文件存在。
- 建议：生产入口 HTML 必须是实际 manifest entry；固定文件使用精确匹配，目录类别才使用目录前缀。增加这两个合成回归；保留现有篡改、测试入口、越界路径和未列文件拒绝断言。

本次合成输入保留在以下临时目录，实际复现命令为：

```sh
node tests/acceptance/audit-release.mjs /var/folders/kk/kz_ttz6j7wg98y63l4lff9240000gn/T/fast-file-m7-audit-review-lqWw96/missing-index /var/folders/kk/kz_ttz6j7wg98y63l4lff9240000gn/T/fast-file-m7-audit-review-lqWw96/lock.json
node tests/acceptance/audit-release.mjs /var/folders/kk/kz_ttz6j7wg98y63l4lff9240000gn/T/fast-file-m7-audit-review-lqWw96/runner-prefix /var/folders/kk/kz_ttz6j7wg98y63l4lff9240000gn/T/fast-file-m7-audit-review-lqWw96/lock.json
```

`baseline/` 是未改动的同结构对照，也为 static-check-pass。上述都是临时文本文件，不是候选 dist/应用/安装包；未改动共享 dist。

## 已核查版本的口径与保留为 pending 的证据

| 项 | 当前代码可支持的结论 | 不能据此宣称 |
| --- | --- | --- |
| 20 样本/P95 | `model.mjs:13–16/49–57` nearest-rank 为 ceil(20×.95)-1，即排序第 19 项；保留 raw/max，19 条 incomplete，失败记录/重复序号拒绝。timing 分组隔离 build、fixture、环境、observer、temperature 和 timingBound。 | Node 合成值不是产品的 20 次实测。各指标仍没有正式 release 原始样本。 |
| 四引擎 first-load | `release-series.mjs:27–39` 每 metric 连续 20 次调用外部 observer；AX 每次 LaunchServices 新建应用并正常退出；processEpoch 使用 PID+kernel start，模型对首图要求每样本 fresh process 和 includesEngineInitialization。请求前到图表 ready 的区间在结构上包含引擎加载，fixtures 分别为四种 ≤50 项样本。 | 仍需在隔离空会话账户实跑并证明没有恢复既有含图文档、没有提前初始化；标志 `--isolated-benchmark-account` 和 schema 布尔值本身不是 first-load 实测证据。未清空 OS cache，温度标签也没有作此声称。 |
| 时钟/AX 上界 | C root start 与 Swift end 都换算 mach_absolute_time ns，不做 WebView/native 跨时钟相减。审查期间更新后的 AX 已为 startup 标注 upper-bound，其他指标包含系统 Open 动作与 AX 观察开销。纯数据 20×2100 ms 的 upper-bound startup 汇总为 `upper-bound-over-budget-needs-exact-interval-review`。 | AX 观察完成时刻不是精确的内部 ready 瞬间；超出预算的上界不能直接定性产品失败。当前 AX criterion（文字、加载状态、图表 ready）是否在正式应用中可靠代表所需终点，仍需实际验证，未运行 observer。 |
| RSS coalition 归属 | `coalition.c` 区分 resource/jetsam coalition，累计同 resource coalition 成员的 resident_size；物理 footprint 单独保留，没有把它当 RSS。输出 rootStartNs、各成员出生时间；ownershipComplete 还要求显式 membership review、observer 不在同 coalition、根进程前后出生身份一致、无已识别成员 rusage 读取错误。手工 ps 路径做 KiB→byte 一次转换、去重及出生/command 匹配。 | 本轮没有执行 C helper/ps 采集，也没有证明真实应用 WebContent/GPU/worker 完整且专属地落在该 coalition。membership confirmation 是待执行的归属审查前置条件，不能由工具自测替代。RSS 汇总还有 T01 的身份混合问题。 |
| 稳定与峰值 | `rss.mjs:17–22`、`coalition-series.mjs:8–17` 均先等待 5s，再每次采集后等待 250ms；实际 cadence 还包含外部采集开销。新落盘 AX memory 分支也在每轮结束静置 5s 后采集。模型把这些观察中的 max 明确叫 observedPeakBytes。 | 这种 max 只覆盖采样窗口，**不覆盖此前文档切换/加载及重载双份资源的峰值**。完整动作窗口/重载峰值采集仍 pending；不能把 post-settle observedPeakBytes 改名为整个场景峰值。本轮不因这部分仍待接线而报产品缺陷。 |
| 最终 DMG/manifest | `artifact.mjs` 对 supplied dist 运行 audit、校验两个锁/manifest/可执行文件的 receipt hash，检查单 arm64 Mach-O，统计实际 supplied DMG 字节与 hash；以 Vite 图和完整 runner/DOT worker 归属 gzip，不把 npm unpackedSize 当分发大小。 | 尚无正式 release。UDIF koly footer 仅是轻量格式检查，未证明压缩方式；app 是否来自同一 DMG、安装后 bundled resources 是否与 manifest 一致仍需补证，工具也明确把 app/installer 一致性与安装运行列为 pending。 |
| features/构建归属 | artifact 的 release guard 在读取产物前拒绝 native-test/WDIO receipt；release-series 校验 executable hash。receipt 保留 buildLog、sourceFingerprint 和锁/hash 字段。audit 明确只输出 static-check-pass，最终 executable plugin/command/ports 排除仍在 pending。 | receipt.features 是构建方声明，非从最终二进制提取的特征证明；buildLog/sourceFingerprint 必须关联实际构建日志与源快照。未验证正式 features、签名/公证、监听端口或安装；没有运行 test-feature 应用来冒充 release 测量。 |

## 实际执行与版本变化

```sh
node --test tests/acceptance/performance/model.test.mjs tests/acceptance/harness.test.mjs
node --check tests/acceptance/performance/release-series.mjs
node --check tests/acceptance/performance/coalition-series.mjs
node --check tests/acceptance/performance/artifact.mjs
node --check tests/acceptance/audit-release.mjs
```

工具自测首次 **17/17**，model/AX 更新后再次 **17/17**（0 fail/skip），四项 Node 语法检查退出 0。其余执行为 T01/T02 上列合成复现和 AX timingBound 的纯数据复核。未编译/运行 Swift/C observer，未运行格式/图表/启动性能、RSS、安装包测量命令；没有真实 P95、RSS 或最终构建预算结果可报告。

审查中 M7 仍在改文件：model 从初读 `34dcf56fa82f4067e03962d11f815ef2a0355731ad70ee748d81baa5904f0eaa` 更新为下表版本（新增 timingBound 分组/输出，已复核）；AX 从 `f98931dc7a213aff160dcf6bb7b9efaffb718c5513ea224189c007bd94827c73`，经过 `0224a3f7ef7a72d573642aec00133cf8dcd378494af3740299f115d52a886f30`，更新至下表版本（首启上界、系统 Open 确认与 memory 分支）。不把旧版 startup 漏标上界作为当前发现。AX 最新 memory 分支只读核查，不将未运行的新分支列为完整验证通过。

以下为本报告证据版本 SHA-256。T01 对应 model 下表版本，T02 对应 audit 下表版本，两项在复现前后均未变；表中的 AX/release-series 是已阅读的证据版本，后续外部变化另记于表后，不能视为最终候选工具已冻结。

```text
7db3fb65e2b6a4e1a9d1c0d53d98d582cc13b46be31e4b8641eb51a4de04a94d  tests/acceptance/performance/model.mjs
33d6436ab0ba3b276767a2b604a4fcff196d55734b0ebe8c20bd5065ee8e9de4  tests/acceptance/performance/model.test.mjs
6b00893ca6f023ad55d400cfa8e02b7a1dc3442335729417f67a1db927578597  tests/acceptance/performance/release-ax.swift
51c3c2192911dbc87a3618aa07b974e0b3f212767be3007b1f5361d939f952c7  tests/acceptance/performance/release-series.mjs
9d663bf887617791457ce4456a4ca2e5e596ce31d67765607ab6f23aea9f0564  tests/acceptance/performance/coalition.c
02fca9cac692a68f587d93e24631f6b7f1b7671759c0271e22273c3963a39aaf  tests/acceptance/performance/coalition-series.mjs
b159a9f4457bea56ec5be97cdb7d18a2744a1aec3721e8eea053690229242868  tests/acceptance/performance/rss.mjs
9a144b4d599865cd514615ad428df91cfc51022685ea97d0d6a041e3c0818740  tests/acceptance/performance/fixtures.mjs
6f8e49ba1150f1a690c8b3ba7d47b90a983fc6d7d30ceadfbc06e41563ecefbe  tests/acceptance/performance/artifact.mjs
343857af7af9a59356a8016c6c1f536fc0b2cf2a7cf5ef8b2051ab86d796ab02  tests/acceptance/performance/report.mjs
4063104144a3f384988f454ef3b4072906cd89ade4ad3aa20f7511076e226cd2  tests/acceptance/performance/receipt.example.json
0a54a4a4becb8c32548179054fd1d43a3db4d8f4f55f622acb2c2cf313ed4847  tests/acceptance/audit-release.mjs
```

报告落盘前最后 hash 核对，M7 又更新了两份文件：`release-ax.swift` 为 `dc8a50defa9fec974ec39c645fdeb6c76ddc0747607fead8eb1684c295da8a9c`，`release-series.mjs` 为 `10abddd89e9aa4eb6900e1313056411307d90204c1ac193babff998b995155a8`。本段不追认这两份后续版本的完整审查/执行结果，等待其完成检查点。其余 10 份表内文件未变；T01 再次用包含不同 processEpoch 的上列合成输入确认仍返回 complete=true，T02 所涉 audit 也未变。

两项工具问题交协调分派 M7 修复；本 reviewer 未接管工具或补齐正式测量。

## T01/T02 修复独立复查（2026-11-30）

本轮只读复查两项修复及其回归，只更新本报告。没有启动 GUI/CUA、Swift AX、coalition helper、process watcher、driver、浏览器或 build；Node 子进程仅用于重跑原静态 audit CLI。Swift AX 禁止执行的约束继续遵守，GUI 可用不构成本轮性能证据。

### M7-T01：关闭

- 实际实现：`model.mjs:102–139` 将 executionId、environmentFingerprint、fixtureManifestSha256、rootPid、rootStartNs、resourceCoalition、processEpoch 同时纳入 phase 和三轮分组。稳定值与完整三轮都要求运行身份齐备；根 PID/出生/coalition 要有效，缺字段返回 pending-run-identity，不能通过三个部分组拼出稳定值。helper 成员列表不参与根进程身份分组。
- **原报告最小复现未改输入重跑**：原三轮数据被拆成三个运行组，全部 `complete=false, deltaBytes=null`；原输入缺 executionId/fixtureManifestSha256，三项 phase 均为 `stableBytes=null, budgetVerdict=pending-run-identity`。
- 为排除仅靠“缺字段”挡住旧复现，又给同一原输入补齐相同 executionId 和 fixtureManifestSha256：三个独立 phase 各自可以得到合成稳定值，但仍分属不同环境/根进程，三个 loop 全部 `complete=false, deltaBytes=null`，没有合并成一轮连续运行。
- 新增 `model.test.mjs:81–105` 实际通过：原最小复现；逐项只改变七个身份字段之一；不同 root 的各一个稳定样本不能合并成三个；同一根进程允许 exclusive helper 成员变化。保留的 `:73–79` 正向对照仍要求同一运行三轮 complete、真实记录的合成增长 delta 保留；活动锚点改变后 complete=false 且 delta=null，ownership 不全时稳定值为空。没有把所有输入都降为 incomplete 来让测试通过，也没有删掉有意义的趋势/锚点断言。

### M7-T02：关闭

- 实际实现：`audit-release.mjs:34` 精确要求 manifest 含真实 index.html，其 bytes/hash 和实际文件存在性已由前面同一 asset 检查覆盖；`:42–44` 仅对以 `/` 结尾的目录类别用前缀，固定 runner/product bridge/notices 文件使用 entries.has 精确匹配。
- **原报告保留的同一临时输入和 CLI 重跑**：baseline 仍退出 0、static-check-pass；missing-index 退出 1、`PRODUCT_HTML_MISSING`；runner-prefix 退出 1、`MISSING_CATEGORY:runtime/diagram-runner.js`。没有重建或调整这三份合成输入，也没有改共享 dist。
- 新增 `harness.test.mjs:60–68` 分别保留 graph entry 的缺 HTML、hash 一致的 runner.backup 两条最小回归通过；`:70–74` 还确认 legacy html-bridge.js 不能代替产品桥接。原有一致输入、篡改、测试入口、路径越界、未列文件的断言仍在，全部通过。

### 实际命令、结果与冻结版本

```sh
node --test tests/acceptance/performance/model.test.mjs tests/acceptance/harness.test.mjs
node --check tests/acceptance/performance/model.mjs
node --check tests/acceptance/audit-release.mjs
node --check tests/acceptance/performance/associate.mjs
```

结果为 **25/25 工具测试通过，0 fail/skip**（404.7 ms），三项语法检查退出 0。套件中的外部 CUA 上界/进程关联用例也是纯合成记录，没有实际启动 CUA、watcher 或应用。另用临时 inline Node 原样执行前文 RSS 复现，并对同一临时目录的三条 audit CLI 检查退出码/具体错误，结果如上。

本轮开始读取和全部检查结束后的以下 SHA-256 一致：

```text
bc0d71735da21b3d2aded95fa678b359a4c2afaed97954e08460285bd968fefa  tests/acceptance/performance/model.mjs
751af0b60222459e8ff22b1b0d1469c9aade8259ed26838904b2cc822551b2e2  tests/acceptance/performance/model.test.mjs
0c04f91de1341ff90ee74f780537c6024262af82cd57d7713e689b0262d55f0a  tests/acceptance/audit-release.mjs
2dbb32a50cff41664bf188d85f29967cad93506104b885833082a102ec449889  tests/acceptance/harness.test.mjs
a004fed7c77571d04e5e8562aa89ac84ea30d9f0996101818b66fb69b0a7f3a2  tests/acceptance/performance/associate.mjs
```

关闭范围仅是两项工具正确性问题。生产 20 次计时/P95、真实 coalition 归属、稳定/动作窗口峰值、最终 DMG/manifest/features 与安装证据没有在本轮执行，仍 pending；也未将其余并行新增工具视为已经完成独立审查。

## M7-T03 原生验收证据完整性修复复查（2026-11-30）

**结论：T03 可关闭，范围限于工具 guard 与当轮证据验收。** 本轮只读审查 `wdio.conf.mjs`、`run-native.mjs`、`native-evidence.mjs`，必要时核对 settings 的 exe hash 来源及各 spec 的计划用例编号。只更新本报告；没有修改 M7 测试源码、启动 GUI/浏览器/driver/Swift AX/build，也没有监听或连接 root 使用的 4457。

### 原错误与实际修复

- 原日志 `test-results/acceptance/native-md-initial-guard-error.log` 同时记录 `wdio.conf.mjs:23` 的 before-hook “Real product entry required” 异常和 **7 passing**；不能将这个日志的 passing 数升格为有效原生环境通过。
- guard 原路径可纯 Node 重现：`new URL('tauri://localhost').pathname === ''`；旧 `/\/(?:index\.html)?$/` 对空串为 false，修复后的 `pathname || '/'` 为 true。`wdio.conf.mjs:17–26` 在完成 foreground/visible/focused 前置条件、native/preflight/入口检查后才写 witness，并记录本轮 runId 与 exe hash。
- `run-native.mjs:21–39` 在每次调用生成新 UUID，写 environment，再通过子进程环境传给 WDIO；当且仅当子进程退出 0 **且** `validateNativeEvidence()` 接受，才写 phase-pass。异常路径 `:41–42` 令父进程 exitCode=1。settings 的 expected exe hash 来自实际所配置可执行文件字节，witness 和每条 case 都必须匹配该 hash。
- `native-evidence.mjs:10–30` 要求当前 runId 的 native=true/preflight=false/visible/focused witness、相同 exe、tauri://localhost 的精确产品根路径；之后严格核对当轮/当 phase 的全部计划编号，拒绝缺失、重复、额外或失败 case。这里没有依赖 WDIO 的 passing 数。
- `wdio.conf.mjs:30–40` 为 case JSON 和失败截图均加 phase 前缀。session-create 和 session-restore 的 N11 同标题不再覆盖。

### 无 GUI 的独立复现

1. **36 项合成路径检查通过。** 使用 `node --experimental-vm-modules --input-type=module` 临时 inline harness，直接读取/执行未改动的 WDIO config 模块；仅在 VM linker 注入合成 nativeSettings/browser，真实文件写入系统临时目录。没有导入 WDIO service 或创建浏览器。覆盖三种合法根 URL（无斜杠、`/`、`/index.html`）走完 before 并写正确 UUID/exe witness；native=false、preflight=true、预检路径的 before 均拒绝且不写 witness。
2. 同一 harness 调用实际 `validateNativeEvidence()`：八种 phase 的完整计划分别接受；**17 项负例**全部拒绝，包括缺 witness、旧 UUID、witness 错 exe、非原生/预检/隐藏/失焦、HTTP/错 host/错入口、缺 case/旧 case/错 phase/错 case exe/失败 case/重复编号/错误编号。旧 UUID 的遗留 case 不影响完整当前记录。两个 session phase 共用结果目录、同一个 N11 标题，各自验证通过且两个加前缀 JSON 都存在。36 是这些工具路径的检查数，**不是 36 个产品或原生用例**。
3. **5 项父运行器合成检查通过。** 直接在 VM 中执行未修改的 `run-native.mjs`，仅替换 spawn、net probe、nativeSettings；调用实际 evidence validator。没有真实子进程或 socket。实际 UUID 仍由原 crypto.randomUUID 生成，五次不同；environment 和传给子进程的 UUID 均核对一致。

| 模拟子进程/证据 | 父运行器结果 | phase-pass 文件 |
| --- | --- | --- |
| WDIO=0，缺 witness | exitCode=1 | 不写 |
| WDIO=0，旧 UUID witness | exitCode=1 | 不写 |
| WDIO=0，只有 6/7 个 md case | exitCode=1 | 不写 |
| WDIO=0，当前有效 witness + 7/7 | exitCode=0 | 写当前 UUID、cases=7，fullAcVerdict 仍 pending |
| WDIO=1，即使文件齐全 | exitCode=1 | 不写 |

原错误 guard 的最小命令（无任何 UI）：

```sh
node --input-type=module - <<'NODE'
import assert from 'node:assert/strict';
const pathname = new URL('tauri://localhost').pathname;
assert.equal(pathname, '');
assert.equal(/\/(?:index\.html)?$/.test(pathname), false);
assert.equal(/\/(?:index\.html)?$/.test(pathname || '/'), true);
NODE
node --check tests/acceptance/wdio.conf.mjs
node --check tests/acceptance/run-native.mjs
node --check tests/acceptance/native-evidence.mjs
```

三项语法检查退出 0。临时完整 hook/validator 输入为 `/var/folders/kk/kz_ttz6j7wg98y63l4lff9240000gn/T/fast-file-t03-review-T5jCxz`；父运行器五项输入/输出为 `/var/folders/kk/kz_ttz6j7wg98y63l4lff9240000gn/T/fast-file-t03-parent-review-Ke2L2z`。它们均为明确标记的合成工具数据，未写入真实 acceptance 结果目录。inline harness 未保存为仓库脚本。初版临时父 harness 的跨 VM realm Array 原型比较曾误报，改为 Array.from 后五项通过；未修改被审实现。

### 冻结快照与关闭边界

开始读取与全部检查结束后的 SHA-256 一致：

```text
e71e4da049b9086c366b3909c98670389a31a923c0a0bcc39fe35a07d07ab231  tests/acceptance/wdio.conf.mjs
a4369ee1e6652575113b4164eb365debb2e431680a2615c6daa27ac98cb7e31e  tests/acceptance/run-native.mjs
1e81f9f5f337a8183aa6d47be80664401a5bb7d2fa037ef52893580d3baefee7  tests/acceptance/native-evidence.mjs
b2838d13c2b463436f113ad63ad5021046d140d5ef8ada8815a42c9795db042b  test-results/acceptance/native-md-initial-guard-error.log
```

本 reviewer 没有实际运行 WDIO 或独立重跑 md；root 正在执行的真实重跑结果由其当轮 environment/webview/case/phase 证据另行判定。本段关闭的是“空 pathname 误拒绝、hook 错误后仍仅按 WDIO exit0 误报、session case 覆盖”这一工具完整性问题，不重认旧日志为有效原生通过，也不关闭任何尚待产品子场景或正式 release 性能/安装验收。
