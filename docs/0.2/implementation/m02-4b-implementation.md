# M02-4B 验证准备与覆盖审计交接

日期：2026-12-01（Asia/Shanghai）。T04-04/05/07 准备与当前实际0.2.0候选 **6680fc92107a** 的只读静态审计已完成。M4B未构建产品、未启动default app、未覆盖主dist、未安装/挂载DMG、未改系统关联或用户会话；未commit/push/rebase。另按root授权完成PRODUCT-004独立复验。下方准备阶段段落保留历史上下文，当前状态以本节为准。

## 最终当前候选：6680fc92107a

完整sourceFingerprint：`6680fc92107ab4abd7ccfe7c6199dc3e2e28296da559a75764a5e447e6deef69`。冻结工具hash与fe906时一致，无生产/发布脚本修改；对新receipt/app/dist/DMG重新执行：主审计 **14 passed / 0 failed / 4 unverified**，details **11 passed / 0 failed / 1 unverified**。两者整体unverified/exit2，没有把未验边界吞成通过。完整结果、命令输出、receipt、安装记录、root预算快照、工具冻结与覆盖映射位于 `tests/acceptance-02/evidence/6680fc92107ab4abd7ccfe7c6199dc3e2e28296da559a75764a5e447e6deef69/`。

2026-12-01最终收尾：当前工具自测 **16/16 passed**，scoped ESLint exit0，coverage结构审计exit0、errors=[]，完整AC仍0passed/0failed/54unverified。下方准备阶段的13/13是同日更早的历史工具版本结果，未改写为16。coverage审计另保留历史M2B报告hash漂移：原报告后来追加取消ACK修复和13:26可见性诊断，旧报告映射仍仅为历史default原生探针范围，不提升当前候选；未把该漂移吞成最终验收通过。工具、coverage和本报告在此冻结，不再扩展检查或样本。

440条notice均有原文；22份补充文本/来源/hash/npm lock/Cargo VCS commit逐项绑定通过。Viz backend/provenance对应Graphviz16.1.0和Expat2.8.5 tar摘要及实际COPYING全文；上游下载/解包归root执行，M4B独立核对记录与实际发包字节。Prettier LICENSE及THIRD-PARTY-NOTICES、动态acorn chunk通过。253离线文件/图谱、48 literal引用、4外部worker、PDF内嵌raw worker和Python/Go原始WASM均通过；完整主probe标记集合无命中。

新候选的root实际DMG readonly mount→内容比较→隔离copy→strict codesign证据已独立绑定；M4B重新读取4实际副本文件hash，与本候选一致。签名为ad-hoc，无Team ID，不宣称Developer ID分发信任。静态预算与当前字节绑定：installer **10059888 bytes**、shell **174193 gzip bytes**、diagrams **2313213 gzip bytes**。当前无正常安装入口/真实WK全功能/物理IME/Finder/Dock/系统操作/IPC端口网络观察/P95/RSS/完整依赖增量结论；无公证票据、Gatekeeper未验，外置dist与内嵌资源相等仍未验。完整54 AC/254行为检查点全部unverified；29个当前candidateParts仅代表静态子项。旧native visible15项及hidden/timer回合不继承。

PRODUCT-004已在`eb3c2820` Controller / `b0351dec` Dialog范围独立关闭：22/22、pageerror0，保留原P1和残余P2失败证据。最终9源码hash与6680fc source-inputs逐项一致，记录`product004-source-scope-binding.json`；源码一致不等于安装运行已验。M4B自有1496 review Vite已停止，最终未发现该端口监听或活动Vite服务，不清理他人进程、不删除历史证据。

## 历史候选：fe9062737f57（superseded / failed）

全22许可补充、440条非空notice、Viz/Prettier及其他完整details子项通过；唯一实际静态失败为产品facade内`preflight_samples` literal（main-BbBvGCu-.js offset3800）。default Rust未开放该命令。原始主failed、完整details、当次root安装核对均保留在完整指纹目录。root最小修复0e65622后生成6680fc；本轮没有把fe906任何安装结果迁移到新产物。

## Candidate 42871f08835a static audit (superseded / failed)

Read-only actual receipt/app/dist/DMG audit found incomplete full license texts (21 mandatory npm/Cargo notice entries, plus one platform npm metadata-only entry whose inclusion remains unverified). A later same-rule scan of preserved assets also confirmed `preflight_samples`: the initial supplementary marker set omitted this primary marker. This was an audit omission; original evidence remains unchanged, `probe-scan-retrospective.json` supersedes its probe-exclusion passed claim, and the machine mapping is corrected failed. Detailed gap list: `tests/acceptance-02/evidence/42871f08835abd5d687bbabe408d6e82746641498bd2b5454a285980c6f1dd1f/static-audit-summary.md`. This candidate is historical/superseded; nothing transfers to a new candidate.

Other static subsets passed: exact0.2.0/arm64/default/receipt/source inputs at the initial snapshot; minimal34 permissions/CSP and31+2 association tags;253 offline files/Vite graph/48 literal references/four external workers; exact embedded PDF raw worker; Python/Go WASM; Go runtime texts; actual acorn chunk and Prettier embedded notices; ad-hoc signature integrity; root DMG mount+copy evidence independently bound to all4 actual installed file hashes. Existing root budget binding passed: installer10072098 bytes, shell gzip174205 bytes, diagrams gzip2313213 bytes. No current-candidate normal runtime, P95/RSS or complete dependency-delta result is established. No app was launched or DMG mounted by M4B.

Historical42871f coverage has25 candidate-scoped static parts, including the corrected probe-exclusion failure;54 complete AC/254 behavioral checkpoints remain unverified. PRODUCT-004 is independently closed at its source scope; the native hidden/timer-limited sequence does not inherit the earlier visible15 checks. New6680fc results are recorded separately above.

## 准备样本修正：FIXTURE-HTML-001（2026-12-01）

root 的独立 preview timing 暴露旧普通HTML样本不适用：填充空白/注释位于关闭body后，parse5归并成一个超过65536 inline units的流，实际HTML_LAYOUT_LIMIT使Chromium/WebKit各20次均无commit、P95=null。旧样本hash `4c8ef059a013fa8cd1669219b69b816dd52df2dd14cb239a393ff2527463d7e7`、原generator/manifest/准备记录和root原始timing脚本/结果均已归档到 `tests/acceptance-02/evidence/fixture-html-001/`；旧generated目录没有覆盖或删除。原完整性检查只验证了字节/容量，不足以证明“普通布局样本”适用。

已将HTML填充改到body内993个可见段落中，资源独立；其他11个ordinary路由内容未改。新corpus revision2目录为 `tests/acceptance-02/.tmp/fixtures-html-v2-20261201/`，119文件/31扩展/4特殊名；canonical `fixtures-manifest.json`和`fixture-preparation.json`已更新。新HTML仍精确102400字节/1000逻辑行，hash `201c5c1b7d62697e008660b6bae20774a360777796949d2bb43b77ada937f2ac`。实际生产assertHtmlLayout + parseHtmlBytes对原文及root同式20个newline变体全部通过，0资源调用、无parser诊断；源码预算/清理器前后hash一致。证据 `budget-recheck.json`。这只修复样本适用性，未生成新的产品时延/P95或安装通过结论。MD的NO_RESOURCE属于root诊断fixture资源client边界，未据此改生产或伪称完整安装能力。

## 覆盖结果

[覆盖索引](./acceptance-coverage-0.2.md) 与 `tests/acceptance-02/coverage-plan.json` 展开 **54 AC / 254 子场景检查点**。每条包含规范原操作/通过条件/来源行和哈希、具体 test 路径与已审读行为、逐检查点 sourceCoverage、当前遗漏及未来同 candidate WK/安装证据路径。

**最终 AC：passed 0 / failed 0 / unverified 54；254 个检查点全部 unverified。** 这表示未执行完整最终候选验收，不能理解为“产品无失败”。既有 M0A、隔离 WK、M1、M2A 独立复验、M2B default 原生探针、M3A 浏览器结果单列历史部分证据并绑定报告哈希。M2C/M2D/M3B/M4A 仍施工中的测试仅为源码映射，未填运行通过；M1B 作者修复回归不代替独立复查。

索引明确保留 0.1 PDF 范围/虚拟化/书签、MD ≤32px 块映射、四引擎及完整 Mermaid 矩阵、静态 HTML/资源/隔离、会话损坏/容量/离线/资源释放回归；列明 MRU 展示、只读 MD、固定宽度、内部大纲关闭/旧工具行、无系统关联被 0.2 替代。旧 0.1 内存失败保留风险背景，不继承为当前 0.2 的通过或实测失败。

`audit-coverage.mjs` 实测检查完整性、来源漂移、每检查点 sourceCoverage 和路径、状态聚合；若未来填 passed/failed，还要求同 candidate 的实际 installed-release/actual-WKWebView result、候选/fixture/raw attachment hash、环境/执行人/操作/观察。文件存在、作者报告、mock 层级和一张截图不能升级 AC。

## 合成 fixtures

生成器 `tests/acceptance-02/fixtures.mjs` 复用已有确定性 `tests/pdf/samples.ts`，不重复造 PDF 内核。当前准备 **119 文件 + 1 相对符号链接**，实际 corpus 在忽略目录 `tests/acceptance-02/generated/`（约 57 MiB），逐文件真实 hash/size/逻辑 lines/编码/BOM/EOL/mode/grammar/锁定引擎/预期已存 `tests/acceptance-02/fixtures-manifest.json`。`fixture-preparation.json` 记录真实生成目录和完整性结果。

包含全部31扩展和四准确名、大小写扩展与近似特殊名负向；空文本/CSV/YAML原空白、中文/emoji/长名/同名不同目录/惰性命令字符；JSON大整数/重复键、XML mixed/CDATA/xml:space/实体、Python3.13注解、Go1.25.5泛型；HTML作者样式/本地资源/危险源文；BOM/mixed EOL/无末尾换行/0444只读/同size外改种子/非UTF8/NUL。

12种文本/格式化路由各有**精确100 KiB / 1000逻辑行**普通样本。容量样本将5 MiB正常分段、50,000行、极长单行、各自超限、六个5MiB草稿总量分别准备，避免把字节合法当作行数合法。20混合文档内含10图MD和四引擎；另有200页约10MiB书签PDF、无书签和扫描件。v1 case collection、实际v1 schema、损坏/未来schema均为合成模板；执行时需绑定工作副本及明确隔离会话。

生成器拒绝覆盖现存目标。固定样本没有制造真实磁盘权限变化/移动/写故障；这些是冻结后的工作副本操作计划，未记为passed。恰好不溢出名称要用实际字体/尺寸产生；完整Mermaid支持矩阵和PDF加密/损坏/超限等原0.1回归继续复用旧专属样本，未伪称这119个文件替代全部旧回归。

## 发布静态 audit

`tests/acceptance-02/audit-release.mjs` 接受显式 `--receipt/--app/--dist/--dmg/--out`。只读输入；不启动/安装app、不挂载DMG、不注册关联、不改app-data、不构建；唯一报告写入为显式out。缺正式输入返回 **unverified / exit 2**，错误候选返回 failed / exit1。

已复用已有 `tests/acceptance/audit-release.mjs` 的offline hash/graph/category检查；没有修改旧acceptance。消费root更新的version1 `languageAssets`，校验Python Ruff/Go gofmt分发WASM真实字节、锁定版本与manifest一致，不重复实现offline-assets生成时node_modules原始WASM匹配。notice核对锁定直接依赖，以及root `9b51ff6` 引入的Go/TinyGo/LLVM三份文本和sha256。

静态检查还包括：0.2.0 package/Tauri/Cargo及root locks一致；release/default features与构建命令；source-inputs hash/当前源码hash/完整生产输入inventory；receipt中实际executable/dist/DMG哈希与路径；thin arm64 Mach-O及实际bundle清单/额外可执行文件架构；已知native-test/WDIO/探针字符串及文件；最小34权限/CSP/main范围；实际Info.plist的31扩展+gitignore/env两个tag、Viewer/Editor/Alternate角色。README/LICENSE没有精确basename关联键；四特殊名原生精确接受边界需另外产品负向实测，工具不扩大关联。

`codesign`和可用的本地`stapler`记录实际输出/退出码，ad-hoc明确标识；无有效staple保留unverified，不伪造公证。工具不做可能联网的spctl评估。静态字符串无命中只证明扫描范围，不等于原生IPC拒绝实测。

报告强制保留以下unverified：app内嵌资源是否等于外置dist、未挂载DMG是否含同一app、实际权限/IPC/监听端口、Finder/Dock/IME/全屏/保存/全系统离线网络观察、当前候选完整P95/RSS及功能AC。root继续负责正式`npm run release`、offline-assets/budget-report和完整性能测量；本工具不生成或沿用旧性能数据。

## 准备阶段实际验证（2026-12-01较早记录）

完整命令/退出码/输出hash见 [`tests/acceptance-02/evidence/preparation/checks.json`](../../../tests/acceptance-02/evidence/preparation/checks.json)。这些是准备工具结果，全部与产品验收分开。

| 实际命令 | 结果 |
| --- | --- |
| `node tests/acceptance-02/audit-coverage.mjs` | exit0，54 AC / 254检查点结构完整；最终54仍unverified |
| `node tests/acceptance-02/fixtures.mjs --verify tests/acceptance-02/generated` | exit0，119文件/31扩展/4特殊名及集合/字节/mode复核通过 |
| `node --test tests/acceptance-02/audit-tools.test.mjs` | **13/13 passed**；合成候选自测：完整性、假通过拒绝、源码/receipt漂移、测试feature、遗漏WASM/notice/worker引用、权限/CSP扩大、关联扩大、sidecar架构与隐藏测试文件 |
| `node_modules/.bin/eslint tests/acceptance-02/*.mjs` | exit0 |
| `node tests/acceptance-02/audit-release.mjs --out tests/acceptance-02/release-preparation.json` | **exit2，unverified**；无正式候选，未执行app检查 |

工具自测中的Mach-O/UDIF/WASM header仅为人工构造的拒绝/绑定逻辑测试数据，不是可运行产品或正式构建；即使静态测试项通过，整体明确保持unverified。未运行全库单元/浏览器或Cargo测试，避免施工期间重复/争用构建。

## 后续门槛

等待root通知主流程冻结并给出sourceFingerprint、0.2.0正式receipt、app、dist、DMG。先执行只读静态audit，再按254检查点补适用产品实测；关键物理IME/Finder/Dock/系统绿钮/iframe一次Escape不得用自动化替身补成通过。任何代码/依赖/资源/配置变化使候选失效，重建并重跑相关功能与完整预算。证据模板和命令见 `tests/acceptance-02/README.md` / `result-template.json`。
