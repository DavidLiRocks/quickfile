# Fast File0.1 validation草稿

复核日期：2026-12-01（Asia/Shanghai）。**46passed / 0pending / 3failed；未宣布发布完成。**

passed表示下表原文明示功能场景已由所列实际native/CUA与独立组件证据组合充分覆盖；组件、预检、产品WKWebView与正式release各层边界保留，不将任一phase-pass自动等同整条AC。pending只列尚缺原文场景且无已知必要条件失败；failed表示已有必要条件实测失败，即使其他子项仍待测。AC35/36/49明确failed，不能藏在pending统计；不沿用准备模板额外增强条件。

当前已安装候选为 **69009fe1385c**，HEAD5345a3f（含16ad1e3 cleanup/gridfix及scope最后补修），exe683db58d…。已归档receipt/buildlog/source-inputs/offline-manifest/静态报告/安装证据；actualDMG6,202,564B、221assets、shellgzip22,281B、图表含CSSgzip2,313,971B，deepstrict和安装四文件hash一致由原记录确认。69009 RSS已停止采集并完整归档，3059条精确重现原report，RSS明确failed；新版P95尚无本版20样本，滚动长任务未录制，不沿用5c3c6a160样本。见evidence/candidate-current.json。

**当前69009：RSS failed（已测未达预算），两组三轮趋势未关闭；不可标为pending/null。** 归档完整新目录8文件、3059raw及原report/notes，receipt/installer evidence在releases/69009fe1385c。以下是当前版已测RSS：

| 当前69009 RSS场景 | phase | 稳定值B | MiB | 预算MiB | 采样峰值B | 结论 |
| --- | --- | --- | --- | --- | --- | --- |
| empty | stable | 269811712 | 257.312500 | 120 | 269860864 | failed |
| mixed-20 | round-1 | 1024950272 | 977.468750 | 300 | 1033633792 | failed |
| mixed-20 | round-2 | 1034895360 | 986.953125 | 300 | 1046233088 | failed |
| mixed-20 | round-3 | 1069285376 | 1019.750000 | 300 | 1078149120 | failed |
| mixed-20-with-10-diagrams | round-1 | 1196326912 | 1140.906250 | 300 | 1197588480 | failed |
| mixed-20-with-10-diagrams | round-2 | 1220640768 | 1164.093750 | 300 | 1222017024 | failed |
| mixed-20-with-10-diagrams | round-3 | 1229406208 | 1172.453125 | 300 | 1238269952 | failed |
| mixed-20-with-10-diagrams | reload | 1250197504 | 1192.281250 | 300 | 1260978176 | failed |

普通三轮增量9945088/34390016B；含图增量24313856/8765440B，均正增长，尚不能签署“无持续增长”。gap21475ms准确保留，发生在round3/action元数据期间，root记录第一UI操作前已重启采样；不覆盖间隙峰值。reload稳定1250197504B、采样峰值1260978176B。xctrace在CLI-only环境缺失，正式scroll长任务未录制，不以headless代替。

版本：nativev2/v3/v4/v5均为专用native-test产品入口，完整exeSHA见evidence/ac-review.json；v5为35d2bd22…，已测基线候选5c3c6a7d0484为arm64 release/default/custom-protocol，exe767aa6b5…。主机darwin/arm64，Node26.13.1，WK driverwebkit605.1.15；不从UA的Intel/10.15推断实际平台。

基线5c3c6a的正式DMG已实际隔离安装，root报告原始/挂载/安装4文件hash一致、deepstrictcodesign通过；221分发资源及testing/fault排除。签名adhoc，未公证。实际DMG6,201,959B，入口gzip22,267B，图表含CSS完整增量gzip2,313,940B；均见final-artifact.json。原测量属于该基线候选；69009已fresh构建安装并正在实际验证；下列计时/RSS表仍是5c3c6a基线，不继承为69009结论。

**历史5c3c6a专属计时，不能作为当前69009结果。** 已记录该旧正式安装版的外部单调时钟保守上界（包含CUA操作/观察开销，OS缓存未清空）：

| 指标 | 样本 | P95 ms | max ms | 预算 ms |
| --- | --- | --- | --- | --- |
| startup | 20 | 700.418542 | 1430.444584 | 2000 |
| markdown | 20 | 849.940709 | 850.953958 | 1000 |
| html | 20 | 862.233541 | 864.230458 | 1000 |
| pdf | 20 | 719.465834 | 726.417750 | 2000 |
| diagram-mermaid | 20 | 919.530416 | 932.573000 | 2000 |
| diagram-dot | 20 | 825.341042 | 857.380917 | 2000 |
| diagram-flow | 20 | 805.590958 | 856.585667 | 2000 |
| diagram-sequence | 20 | 815.303250 | 849.203208 | 2000 |

HTML按8+5+7批经未修改associate严格关联，20唯一fresh进程、无歧义；仅record一次。原始20timed样本全保留，observer/pre-Open排除另列evidence/performance/observer-exclusions.json，未筛慢样本。启动保留root-cua-performance-20261130-v1；MD/HTML为v2，不跨时钟相减。

PDF/Mermaid各20 raw/associated/freshprocess严格一致、无排除无歧义，各record一次。PDF首样本实际canvas与textlayer、Mermaid首图实际architecture可见，后续对应ready由rootCUA观察。

DOT/flow各20raw/associated/freshprocess也严格一致、无排除无歧义，各record一次。每组首样本实际图可见、每次产品ready后结束。

sequence20同样严格关联成功，无排除、无歧义，仅record一次。正式8组共160/160计时样本已全部归档，均为含CUA开销的保守上界。**scroll待测；RSS完整原目录已归档，已测empty/普通mixed20/含10图mixed20与reload均超预算，趋势待review。** N28的3秒诊断不混入正式性能。

历史5c3c6a RSS已归档完整原目录10份文件（raw、gapnote、vmmap、原reports、metadata/setter），三份raw共3937条：首段2400、longidle/pilot285、新含图连续rerun1252。combined report按execution及全部进程/环境身份分组，普通三轮用94daceb5…，含图三轮/reload用7cd9e114…，即使同PID17507也不跨execution拼阶段。

| RSS场景 | phase | 稳定值B | MiB | 预算MiB | 结论 |
| --- | --- | --- | --- | --- | --- |
| empty | stable | 265994240 | 253.671875 | 120 | 超预算 |
| mixed-20 | round-1 | 1118339072 | 1066.531250 | 300 | 超预算 |
| mixed-20 | round-2 | 1126760448 | 1074.562500 | 300 | 超预算 |
| mixed-20 | round-3 | 1131511808 | 1079.093750 | 300 | 超预算 |
| mixed-20-with-10-diagrams | round-1 | 1008418816 | 961.703125 | 300 | 超预算 |
| mixed-20-with-10-diagrams | round-2 | 1065697280 | 1016.328125 | 300 | 超预算 |
| mixed-20-with-10-diagrams | round-3 | 1065828352 | 1016.453125 | 300 | 超预算 |
| mixed-20-with-10-diagrams | reload | 1092468736 | 1041.859375 | 300 | 超预算 |

普通三轮全量中位数增量8421376/4751360B（8.03125/4.53125MiB）；含图为57278464/131072B（54.625/0.125MiB）。原partial report仍按前1184条原样保留，其round3为1131610112B；全量首段新增79条round3样本后为1131511808B，相差-98304B，未按RSS筛样本。含图原report-ten由全部1252条精确重现。

**两组趋势待review，不宣称泄漏或通过。** 十图由root CUA逐一实际ready，离屏输出正常回收；错误“同时十图常驻”oracle记录为observer校准，无产品错误。第一段至第二段之间43827886ms缺口显式保留；old longidle/pilot只有round1、不构造完整三轮、不以其较低RSS代替正式rerun。所有resourcecoalition成员全计；vmmap诊断/footprint不替代RSS，不改预算。原始值与选择边界见evidence/performance/rss/combined-review.json。

上述160计时和RSS均属于5c3c6a基线，MD早释放、sharedDOMPurify.removed清空、PDFdestroy超时/font及sidebargrid补强已进入69009；其当前RSS已实测failed、当前版耗时/scroll仍缺，不复用基线表。

独立系统诊断对照已归档：21行AppKit+单WKWebView、本地空HTML、无产品依赖，root实际CUA观察ready并退出。20样本全coalition RSS中位266567680B（254.21875MiB），native+WebContent+GPU核心中位169443328B（161.59375MiB），末样本169361408B（161.515625MiB）。包含MTLCompiler/XPC全部成员，未扣共享映射、未以footprint替代。该实测支持当前macOS27平台最小空WK基线与120MiB目标不相容的诊断解释；**不计产品ACpass、不自动改spec预算，产品优化仍继续**。source/plist/hash/raw见evidence/performance/diagnostics/bare-wk-20261201/baseline-report.json，未归档appbinary；该组不混入正式产品RSS/计时样本。

| AC | 结论 | 证据ID | 原文场景复核 / 仅剩必要工作 |
| --- | --- | --- | --- |
| AC-01 | passed | CUA1, CUA2, PERF | 正式installedapp实际系统picker分别打开MD/HTML/PDF各20次且可读（PDF首屏canvas/textlayer、HTMLimage/font）；既有trustedCUA实际Cancel保留PDF页码/缩放/会话，组合满足原文。 |
| AC-02 | passed | MD5, B5, RN, CUA3 | checkpoint03原始CUA证实OS列表Shift一次多选20混合格式/20唯一条目；组合nativev5 N01目录/不支持项逐项失败、最后成功项激活/目录不递归和N18正文错误条目保留闭环。 |
| AC-03 | passed | MD5, D, RN | N01同路径身份/符号链接归一，同名不同目录有3真实条目和a/b可区分路径；原生身份和重复重开逻辑补齐。 |
| AC-04 | passed | MD5, F2, S5, D | MD独立双栏位置、PDF/HTML跨文档恢复和20混合位置；非活动/活动/最后关闭及MRU规则由native关闭+独立store同一路径共同覆盖。 |
| AC-05 | passed | L5, D, CG | N29实际计算activeWorker1后A→B→C/closeA，越过旧deadline仍仅C且旧输出/worker归零；独立Host覆盖prepare迟到成功/失败不串文。 |
| AC-06 | passed | MD5, CUA2, CMD, E4 | MD-A语法、行号、只读双栏、原生源码复制；独立parser/真实DOM覆盖table/tasks/code/HTML，产品注入场景无脚本执行。 |
| AC-07 | passed | R3, CMD | 五个实际不等高code/table/image/paragraph块双向误差≤32，头/中/尾与钳制单记；独立真实DOM接管/稳定后views不循环补齐。 |
| AC-08 | passed | MD5, R3, CMD | N05关同步两栏独立并保留最近preview驱动，开启后立即重对齐；组件双方向驱动接管验证。 |
| AC-09 | passed | MD5, R3, CMD, CURRENT69009, CUA4 | 69009实际鼠标divider50→63后双向滚动：source段落27/preview27、preview段落48/source102，位置未回顶/长期错位；组合既有实际图后锚点、resize双栏≤32及独立真实DOM重测覆盖原文。  |
| AC-10 | passed | MD5, R3, CUA2, CMD | 重复标题大纲、同文fragment在同步开/关均定位正确两栏；native+trustedCUA+组件后续同步规则形成完整证据链。 |
| AC-11 | passed | B5, R3, CMD | 空/无标题、极长普通源行横滚、头尾钳制和中间行均实际执行；无异常循环/除零由实际稳定与映射边界逻辑补齐。 |
| AC-12 | passed | MD5, R3, CURRENT69009, CUA4 | 69009实际native restore800×560，截图校准尺寸；收侧栏仍双栏/toolbar/sync可用，覆盖大纲Escape关闭/按钮再开再Escape，divider真实拖动和双侧滚动均可用，无永久遮挡。  |
| AC-13 | passed | F2, CPDF, CUA2 | 实际PDF页码/非法值/缩放50/200/fit与位置，独立组件前后翻页/滚动/坐标保持，真实系统菜单文本复制成功。 |
| AC-14 | passed | F2, CPDF, RN | 真实扫描无书签、加密/损坏/超页数错误恢复；独立实际PDF组件和原生大小限制补齐超字节拒绝及其他文档继续读。 |
| AC-15 | passed | F2, CPDF, D | 真实嵌套/重复/无效书签及内部链接；独立PDF目的地/多目标/Fit旋转坐标和当前高亮补齐，invalid不跳错不卡住。 |
| AC-16 | passed | F2, E4, CHTML, RN | 独立真实HTML像素/CSS子路径image/font加载和opaque隔离，fullproductCSP外部runner复查；native实际本地IO/挂载/资源回退及外壳不污染共同覆盖。 |
| AC-17 | passed | E4, CHTML | 真实产品HTML用户script/on事件/form/frame/refresh剥离禁用；无静态正文当前frameREADYempty与组件可见脚本依赖提示共同覆盖。 |
| AC-18 | passed | F2, CHTML, MD5 | HTML重复/同名内部ID唯一、内页锚点和missing目标组件实际点击；产品EndHTML底部钳制/上缘current由独立几何与native切换恢复补齐；共享大纲层级折叠已native验证。 |
| AC-19 | passed | CUA3, CUA1, RN, CHTML, CPDF | root实际聚焦PDF https注释后Return，Safari准确URL https://example.com/reader、tab9→10并只关闭新增tab恢复9；先前可信本地范围打开/越界和危险协议拒绝与非点击策略独立证据组合满足原文。首次AXclick仅聚焦未记通过。 |
| AC-20 | passed | MD5, CUA2, F2, CHTML, CPDF, D | 共享Shell折叠/可见祖先/切换保持由native与CUA验证；三格式各自current定位由真实组件/原生反馈验证，store按document保留折叠；不要求新增每格式重复同一UI算法。 |
| AC-21 | passed | MD5, D | N02精确A/B→激活仍A/B→unpin+repin成B/A，关闭pinnedB且实际会话移除。 |
| AC-22 | passed | S5, REC3, CUA2, D | 20混合、pins/排序/active、三格式位置和布局；v5非最小窗口normalexit+restore3严格一致，后台只有activereader；独立Host懒加载补齐。F04/F05已独立关闭。 |
| AC-23 | passed | REC3, MERGE | 正常退出后actual delete/move/chmod000及EACCES，重启三类失败条目可操作、健康文档保持位置；close及真实系统重选均完成。 |
| AC-24 | passed | MERGE, REC3, D | 系统picker将pinned缺失源重选至已开healthy；唯一目标active、继承sourcepin和sourceLine45符合architecture152，旧源消失/其他条目保留。 |
| AC-25 | passed | MD5, E4, CMD, CPDF, CHTML | 三格式实际外改→reload；成功更新并保位，IO或parse失败旧正文/HTMLframe/PDFcanvas仍可读且retry成功。 |
| AC-26 | passed | COR2, RN | 损坏/unknownschema/halfwrite三次实际native均usableempty/提示/新文可读，保留相同原bytes备份；Rust独立三个uniquebackup补齐不覆盖。旧log/witness归档差异非新产品要求。 |
| AC-27 | passed | FINAL, F2, G3, CHTML, P0, CURRENT69009, CUA4 | 69009实际fresh空壳启动且核心reader进程链main/WebContent/Networking/GPU start/end均deny1网络；实际MD四引擎、本地HTMLnestedCSS字体图片、PDF-CJK日本語painted/selectable及JPX非空输出可读。nettop阅读仅headers、lsof前后无socket；系统XPC未全继承，不宣称全OS断网/零被阻止syscall。  |
| AC-28 | passed | B5, E4, CHTML, RN | 真实missing/remote/outside回退正文可读，native合法a/../b加载/越界拒绝；独立CSS基址/循环和20MiB/100MiB真实文件预算覆盖超限。 |
| AC-29 | passed | B5, RN | 真实Native IPC拒绝受控越界symlink、编码..和伪造readtoken，并有rootcontained正向；不把额外替换竞态列为此AC前置。 |
| AC-30 | passed | E4, CHTML, D | 真实opaque与native wrongsource/token/generation负例，独立frame实际parentDOM/IPC/network/topnav/popup拒绝及download清理；非当前source验证函数+实际不同window拒绝充分覆盖。detachedMessage构造器限制保留但不扩增原文门禁。 |
| AC-31 | passed | MD5, E4, CMD | 实际产品MD作者HTML/SVG/链接/代码文本保持被动，script/onattr/parentcanary0，控制sink0；独立恶意SVG和URL请求清理覆盖。 |
| AC-32 | passed | MD5, F2, E4, G3, CMD, CPDF, CHTML, CG, D | 真实反复挂载切换/关闭与native图缓存/worker输出清零，独立实际Blob/PDFworker/canvas任务释放和MD/HTMLobserver/listener清理共同覆盖；RSS趋势属于AC36，不额外加到本AC。 |
| AC-33 | passed | CUA3, MD5, CUA1, D | 实际完整纯键盘CmdO/GoTo打开MD+HTML→TabReturn pinHTML→TabReturn切MD→大纲DownSection1Return，源line51/previewSection1/焦点边框实际可见→CmdW关闭MD激活HTML→再次CmdW空会话；控件可访问名称/焦点证据组合闭环。早期Space/ShiftTab尝试不计通过。 |
| AC-34 | passed | MD5, T2, F2, CHTML, CUA3, CURRENT69009, CUA4, N30ATTEMPTS, N30 | N30 v5真实window light/dark四组合完整通过：shell实际RGB255→32/39/34，PDF复合白/黑字及两theme原canvasSHA相同，HTMLopaque白body/蓝CSS/灰image浅深像素相同；system外观恢复。结合69009真实800×560/长中文名/侧栏修复与既有重名身份/操作证据，按原文关闭AC34。 版本边界：v5 native-test外观 +69009实际窄窗/长名；非69009正式二进制外观/性能。 |
| AC-35 | failed | FINAL, PERF, CURRENT69009, PERF69009 | 69009 RSS已完整实测，empty269811712B及普通/含10图三轮和reload全部超预算，RSS明确failed。旧160timing仅5c3c6a，新版耗时未测；xctrace缺失，scroll未录。 处理69009已测RSS失败，完成实际scroll长任务录制和当前候选耗时证据；不换footprint、不沿用旧build指标。 |
| AC-36 | failed | S5, G3, CPDF, PERF, CURRENT69009, PERF69009 | 69009两组20文档三轮同PID/epoch/coalition已测，稳定RSS两组均上升，trend未关闭；21.475s watchergap真实保留，不能宣称无增长或直接归因产品泄漏。 审查并处理当前69009三轮增长趋势，结合oneactive/PDFcanvas实际证据收口；不把完整样本等同通过。 |
| AC-37 | passed | B5, L5, F2, CMD, CPDF, RN | 真实exact5MiB/50000line及over/error、MD/HTML排版保护/PDF页上限均确定可恢复；独立真实挂载中取消与nativependingWorker侧栏切换/close验证UI不中止/旧工作失效。 |
| AC-38 | passed | G3, CG, P0, FINAL | 产品WK24锁定样本包括全部C4/architecture原位decode/clean标签；同锁版本实际组件矩阵离线零远程/M0真实WK模型验证与最终完整随包资源证明无需联网。安装app冷启另由AC27执行，不要求重做所有24×操作组合。 |
| AC-39 | passed | G3, CG, P0 | 四引擎与全部别名实际产品ready；真实清理SVG标签/cluster/flowcondition/sequence-note与关系的组件+历史WK模型语义共同覆盖。 |
| AC-40 | passed | G3, CG | 两种flowchart定义按约定进入Mermaid/flow；歧义源码提示、deferred和普通未标记code不猜测均真实产品/组件断言通过。 |
| AC-41 | passed | G3, T2, CG | 10混合图真实组件可读/源码切换，native大图放大50–200/fit/CmdW/Escape/focus和无新增doc，组件滚动位置保持；共同覆盖通用viewer操作。 |
| AC-42 | passed | G3, R3, T2, CMD, CG | 实际图异步/主题/原生window/outline，加独立真实M2图↔源码/高图缩短及分栏重测锚点≤2、五块≤32；图内文字不入outline，非全比例自证。 |
| AC-43 | passed | G3, CG | 同一实际文件健康图/语法/unknown/PlantUML/D2/nomnoml独立source+reason，正文/健康图仍读；无网络上传/Java执行路径，由真实grammar路由及请求观察验证。 |
| AC-44 | passed | G3, CG, P0, E4 | 实际产品active定义局部拒绝，真实组件click/URL/image/init/frontmatter和恶意SVG/foreignObject独立清理且remote0，native清理输出/源码被动补齐。 |
| AC-45 | passed | G3, CG, P0 | 实际known架构图标与外部Iconify样本decode/标签关系保持；同锁WK外部icon→server/warning及零请求，productwarning呈现独立复查共同覆盖。 |
| AC-46 | passed | L5, CG, P0 | 实际定义/模型越限+受控SVGbyte/node输入走生产policy局部失败；真实busyWorker3s terminate1次、同块actualDOT retry及下一正常图成功；DOM压力单列M0同锁WK-T05，未冒充DOM硬终止或P95。 |
| AC-47 | passed | G3, L5, CG | 64图后续目标实际render，controller/DOM并发1，离屏image边界和切换close释放；N29证明真正计算中旧任务取消/过期无输出。 |
| AC-48 | passed | T2, G3, CG | 真实NSAppearance浅深切换+native最小窗modalkeyboard/focus，独立10混合中文emoji长标签/重复同图无ID冲突、中性底色/源码键盘/可访问名称覆盖。 |
| AC-49 | failed | FINAL, G3, PERF, CURRENT69009, PERF69009 | 69009含10图三轮1196326912/1220640768/1229406208B、reload1250197504B，RSS全部超预算明确failed；当前版引擎计时未测，旧四引擎80样本仅5c3c6a。 处理含图RSS失败/趋势，并给当前候选首次引擎渲染实测证据；禁止旧80图表耗时冒充69009。 |

checkpoint03原始root CUA receipt已归档并核hash：可信Return使Safari准确打开https://example.com/reader，tab9→10且仅关新增tab；纯键盘完整链含Section1源line51/预览/焦点边框，活动关闭后HTML保持。早期AXclick只聚焦、Space/ShiftTab返回picker均单列observer校准，不计通过。全20条关闭且CmdQ后inventory全stopped；原用户session已按恢复记录完成：2170B/mode600、恢复SHA相同、restoreRequired=false；原app未重开，本chat未读用户内容。checkpoint03当时新候选尚未build；现69009已安装，20sidebar底部激活保持toolbar的实际CUA复验通过，checkpoint04现已补足最小窗/长中文名；AC34现已由成功N30补齐真实深色PDF/HTML原色。

证据ID对应路径、runUUID、版本及边界：见evidence/ac-review.json的sources；本表是可交付validation内容草稿，最终提交时带齐该索引/原始记录。

最短剩余执行与失败处理

1. **功能场景已闭环，本轮冻结**：N30 run9b197835…在已签独立v5 native-test app实际四组合light/dark PDF/HTML通过；shell真实RGB255→32/39/34，PDF两theme原canvasSHA相同，opaqueHTML正文蓝/灰/白/黑像素相同，system外观恢复。结合69009checkpoint04窄窗/长名等闭环AC34；不据此冒称69009正式二进制外观或性能。前两observer失败raw完整保留。
2. **AC35/36/49 failed**：69009必要RSS预算/三轮无增长条件失败；不改预算、不判泄漏原因。当前版20样本耗时和正式scroll长任务仍未测，分别列待测子项，不能把整项回标pending。旧160仅5c3c6a。
3. 网络与session：AC27通过范围为实际reader进程链受限启动/本地读取；start/end核心四进程deny1，部分系统XPC未受限。nettop195完整header+1尾逗号行、0socket数据、CtrlC130，未覆盖启动阶段；6原actual事件不变，Mermaid以实际AX/截图引用且observedAt=null，不重构UTC。用户session已恢复，不得再读取或修改。

M6-F04/F05已按独立review关闭；源码优化、GUI/build由root协调独占，待新候选交付后按版本复核。v5前两次restore只保留实际日志/uniquegeometry，未重构被覆盖witness。历史工具/污染失败及修复前产品失败保留，当前判定按对应修复后的有效证据。

依赖advisory：先前协调报告runtime --omit=dev为0、全量25来自WDIO9测试链；这不是本次重新审计或全量0项声明。最终audit按实际锁与执行输出交付。

冻结交付：本轮不再扩展suite或运行GUI/build/native。最终46passed/0pending/3failed；失败AC35/36/49及未测当前timing/真实scroll保留。源码/证据与计划清单见evidence/delivery-freeze.json。
