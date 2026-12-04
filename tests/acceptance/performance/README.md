# 正式release性能与RSS执行方案

当前69009正式RSS已完成：3059条，8稳定阶段全部超预算，**RSS failed**；三轮趋势未关闭。完整原raw/report/gapnotes及复核见 [69009fe1385c/rss-review.json](../evidence/performance/69009fe1385c/rss-review.json)。empty257.3125MiB；普通977.46875→986.953125→1019.75MiB，含图1140.90625→1164.09375→1172.453125MiB；reload1192.28125MiB。gap21475ms明确保留，不宣称连续峰值。当前版本计时没有20样本结果，scroll因CLI-only缺xctrace尚无长任务录制。

当前69009构建/静态/安装证据独立归档于 `../evidence/releases/69009fe1385c/`，当前状态 `../evidence/candidate-current.json`。该目录不含appbinary/DMG副本；只有小型receipt/log/sourceinputs/manifest/报告。完整新RSS目录已停止并归档，current report明确failed。旧160timingrows与旧RSS保留在performance-5c3c6a-baseline.json，不能套用新版。

全部UI操作与完成观察由 **root的CUA** 执行，本chat仅轻量处理数据。Swift AX草稿只曾编译和查询“不弹窗”的权限（返回false），从未驱动选择器/键鼠/产品GUI；已移到 `archive/*.txt`，不是后续运行入口。

## 构建边界与当前接口

- 正式预算：root的 `npm run release` 生成默认features、arm64、非debug应用；无WDIO、globalTauri或测试辅助命令。已只读核对 `scripts/release.mjs` 的receipt，所需buildMode/features/sourceFingerprint/buildLog、两个lock、manifest、exe及installer hash均兼容本目录artifact测量器。
- `release + native-test`：只用于实际产品WKWebView功能、取消/资源计数等诊断。即使优化级别相同，耗时和RSS仍标为 `diagnostic-only-test-feature`，不代替正式预算。
- 当前外部release路线不要求新增生产权限或辅助命令。root先验证CUA单一JS上下文的 `performance.now()`、fresh启动与AX/图像完成观察能力。若工具延迟太大，保留上界及精度限制；上界超预算不能直接判产品失败，不用test-feature填补。
- M6测试构建必须主动 `native_test_focus` 并记录visible/focus；本目录专用cap已加入 `allow-native-test-focus`，每个native case前检查 `document.visibilityState === visible && document.hasFocus()`。正式release没有这条命令，由root CUA保证前台可见。

## 输入与20次采样

```sh
node tests/acceptance/performance/fixtures.mjs
node tests/acceptance/performance/report.mjs plan /private/tmp/m7-measurement-plan.json
```

生成器只写新的临时目录。MD精确100KiB/1000逻辑行，无图；HTML精确500KiB，实际加载PNG/字体/CSS合计2MiB（CSS注释填充在manifest明确披露）；PDF复用既有生成器，200页约10MiB。四引擎首图均≤50模型项；另有10混合图MD、20个不同真实文件身份的混合集合及含图替换集合。字体原许可保留，所有输入字节/hash/生成法入manifest。

root取得fresh正式release receipt后准备160个未执行job：启动/MD/HTML/PDF/四引擎各20次。下面命令不打开应用：

```sh
node tests/acceptance/performance/release-series.mjs prepare /实际/build-receipt.json /实际/manifest.json '/实际/QuickFile.app' /private/tmp/m7-release-series
```

`cua-jobs.json`包含同一executionId、环境指纹、fixture hash和明确终点：空壳打开按钮可用；MD双栏及指定标题可读；HTML正文和本地CSS/图片/字体可见；PDF首屏绘制且有必要文本层；首图必须真正解码可见并有“图表已就绪”，不能以围栏占位或解析结束代替。每次fresh进程、空会话前置条件、无提前加载该图表引擎；每样本保留实际CUA步骤/截图或工具项引用、失败、冷热标签。OS缓存不宣称清空。

root在**同一CUA JS上下文**用performance.now，在getApp/launch之前和观察ready之后打点。ns以 `String(BigInt(Math.round(ms * 1e6)))` 转换，start/end的clock ID必须相同。启动使用 `clockBasis=external-monotonic-upper-bound`、事件 `external-launch-requested → shell-observed-ready`、`timingBound=upper-bound-CUA-launch-through-ready`、`launchEnclosed=true`；格式/图表则是相应的请求→可见终点，标明CUA动作/观察开销上界。UTC只关联进程身份，不参与耗时相减。

## 非UI进程身份watcher

```sh
xcrun clang -std=c11 -Wall -Wextra -Werror tests/acceptance/performance/coalition.c -o /private/tmp/quickfile-coalition
node tests/acceptance/performance/process-watcher.mjs '/实际/QuickFile.app/Contents/MacOS/quickfile' /private/tmp/quickfile-coalition /private/tmp/m7-processes.jsonl 实际executionId
```

watcher只查完整binary路径，先记录baseline已有实例，输出 `watcher-ready` 后root才开始CUA fresh launches。新实例记录PID+内核出生时间、resource coalition、UTC观察包络和exe hash；不会启动、置前、终止任何应用。默认250ms等待，实际间隔还含ps/libproc开销；按Ctrl-C正常停止。`coalition --clock`也可读取外部mach-absolute时间，但不能与CUA的performance时钟直接相减。

root每个真实观测还记录连续launchSequence、executionId、binaryPath、launchRequestedUTC、readyObservedUTC、UIExecutor=`root CUA`、readinessConfirmed、cuaEvidence。将一批按顺序关联：

```sh
node tests/acceptance/performance/associate.mjs /实际/CUA-batch.json /private/tmp/m7-processes.jsonl /private/tmp/m7-associated.json
node tests/acceptance/performance/release-series.mjs record /实际/build-receipt.json /实际/manifest.json '/实际/QuickFile.app' /private/tmp/m7-release-series /private/tmp/m7-associated.json
```

关联要求fresh实例数量、路径、顺序、executionId一致且内核出生UTC包络与CUA启动观察相交；任何歧义直接拒绝，不静默挑子集。record再次核对exe hash，并拒绝缺失CUA真实操作/完成证据。20样本齐全才给nearest-rank P95（排序第19项）与max；少样本、失败、重复样本、跨时钟、首图缺初始化或重复进程身份均不会产生正式通过。

## 20文档三轮、空会话和重载峰值

root CUA操作正式release：先空会话；再打开20标准混合文件、循环切换3轮，每轮回同一活动文档；另做一个活动MD含10混合图的相同场景，以及重载临时双份资源。可自动验证的产品renderer/task/canvas计数另外在test-feature采集，不能让其后台开销进入正式RSS预算。

RSS首选libproc **resource coalition**，不按PPID树累加。C helper核对40-byte SPI ABI的实际返回；记录内核出生身份，RSS用 `ri_resident_size`，phys_footprint单列。未确认应用/WebContent/GPU/worker完整且专属归属、observer处于同一coalition、成员读取失败或PID复用时，ownershipComplete保持false。当前只对采集器自身做过非UI探针，未证明产品helper归属。

在正式GUI动作前启动连续采集（不会做任何UI动作）：

```sh
node tests/acceptance/performance/coalition-series.mjs --watch /private/tmp/quickfile-coalition 实际rootPID /实际/phase.json /private/tmp/m7-rss.jsonl
```

phase.json按 `phase.example.json` 填真实build/execution/environment/fixture身份。root在CUA动作前原子更新 `{phase:"round-1",stage:"action",changeId:唯一值}`；完成后更新stage=`settled`和新的changeId。采集器从首次观察到settled后计5秒，随后至少3条有效快照才计算该phase稳定中位数；仍保留动作期采样峰值。round-2/3同理，root PID+birth/coalition/epoch必须稳定，helper成员可以变化。`coalitionMembershipReviewed`只在实际归属审查后置true。

相同文件不能把不同execution/机器/fixture/进程拼成三轮；缺少身份保持pending。三轮显示实际稳定值与差值，无规格授权的自动“泄漏容差”。`observedPeakBytes`只是采样覆盖窗口内的峰值，不是未采样的绝对峰值。重载动作要纳入连续采集，不能只用静置后的max冒充重载峰值。

## 安装包、离线资源与许可证

```sh
node tests/acceptance/performance/artifact.mjs /实际/dist '/实际/QuickFile.app' /实际/installer.dmg /实际/build-receipt.json
node tests/acceptance/performance/report.mjs report /实际/timings.jsonl /实际/rss.jsonl /实际/performance-report.json
```

artifact先验证fresh manifest/实际index.html、精确product bridge/diagram runner、目录类别/hash和图依赖，拒绝legacy bridge、preflight和样本。再核对release receipt、arm64 Mach-O、两个lock/manifest/exe/installer hash，统计实际DMG字节、入口gzip和完整图表依赖；所有许可证文件也进入总分发字节。新265份Rust entries等许可证资源按**实际fresh产物**算，不复用旧221文件/旧体积。UDIF footer只验证容器特征，不证明压缩方式、安装内容或签名公证；app/DMG一致性、安装后离线/端口/features仍由最终实测完成。

`scripts/release.mjs`接口已只读检查兼容，本目录未改该脚本、未build正式产物。性能报告可对空输入输出unmeasured，绝不预填任何P95/RSS/安装包数值。工具回归是工具证据，不是产品性能通过。

## Separate system WK diagnostic

[bare-WK20261201](../evidence/performance/diagnostics/bare-wk-20261201/README.md) archives21lineAppKit/WK source, plist, hashes and20rawsamples; no appbinary. Fullcoalition RSSmedian254.21875MiB, coreapp/WebContent/GPUmedian161.59375MiB (tail161.515625MiB). On the tested macOS27 platform the minimal optimizedlocalHTML WK control already exceeds120MiB. It is diagnostic context for the budget mismatch, never a productACpass, a budgetchange, a pooled productmeasurement or proof that productoverhead is unavoidable. Productoptimization continues.
