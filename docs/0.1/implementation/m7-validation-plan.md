# M7 / Q01–03 验收准备与独立验证（小交付一）

日期：2026-11-30（Asia/Shanghai）。本轮范围仅为 `tests/acceptance/**` 和本文。**这是验收准备与可运行子例交付，49项完整产品AC均待执行，未判定发布完成。** M1产品壳/资源、M2 SVG、M3图表、M4 review、M5 HTML和M6跨格式闭环按协调交付后再测；未到交付的缺失不列产品缺陷。

已完整阅读 acceptance 的AC01–49、实施08/09、execution、m0-preflight、m1/m2/m3/m4/m5-implementation、review-findings、review-m1、review-m2、review-m4和review-native；补读产品、架构、图表矩阵及外壳交互设计，并检查实际入口、NativeClient和已有native-test接线。以实际文件hash标识本轮测试版本，不仅使用尚未包含实施代码的Git HEAD。

## 证据分层与结论规则

机器可读的49条映射为 [coverage.mjs](../../../tests/acceptance/coverage.mjs)，运行 `node tests/acceptance/check-coverage.mjs` 检查连续49项、证据文件存在及子例关联。每项含已有证据ID、本轮准备子例、具体缺额和 `finalProductStatus: pending`；覆盖存在不等于验收通过。

| ID | 已有证据入口 | 可以说明什么 / 边界 |
| --- | --- | --- |
| D | `tests/domain/{document-store,renderer-host,session}.test.ts`、review-m1 | 身份/排序/pin/合并/generation/重载/会话纯逻辑；Host替身不证明实际UI、原生落盘或阅读位置。 |
| N | m1-implementation，Rust broker/resources/session/links内测试 | 实施历史12项、review-native历史13项真文件/句柄原生单元证据；本轮避免与M1原生工作争用，未重跑Cargo或WKWebView。 |
| M | `tests/markdown/{parser,scroll,lifecycle}.test.ts` 和 `layout.spec.ts` | 真实Markdown Worker/DOM/块映射/只读/重排；资源服务为fixture，浏览器结果不是产品壳WKWebView。 |
| P | `tests/pdf/{reader.spec,outline,scheduler,lifecycle,source,task-lifetime}.ts` | 实际PDF.js/worker/canvas和目的地，授权字节源为fixture；不证明真实IPC、OS复制和系统浏览器。 |
| G | `tests/diagrams/**`，`tests/unit/{diagram-model,mermaid-policy}.test.ts` | 确定性队列/缓存/路由/真实解析模型已复跑；M3产品组件测试正在集成，本轮未复跑其浏览器suite。 |
| H0 | `tests/unit/html-protocol.test.ts`、m0-preflight | 协议逻辑与历史opaque frame预检；不等于M5产品HTML/CSS/桥接完整验收。 |
| H | `tests/html/**`、m5-implementation | 新交付M5产品适配器的逻辑与组件证据；资源门面仍是fixture，非真实Rust文件边界或产品壳。 |
| W0 | m0-preflight、`scripts/native.spec.mjs` | 历史真实WKWebView预检：PDF/CJK/JPX、HTML、24图、长文、硬超时；不是最终产品壳验收。 |
| A0 | m0-preflight、offline-assets/budget脚本 | 历史预检构建清单和gzip；不能证明最终包、正式安装、20次P95或进程RSS。 |

review-m2的最新R2已独立关闭F01与F02，本轮29项Markdown逻辑与36项组件回归也通过；不将其解释为原生资源或完整产品验收。收尾补读review-m4与review-native：M4-F01（旋转FitH目的地，AC13/15）已有修复交付，本轮复跑新增回归通过，仍由原review复查关闭；RN-01（SVG前缀UTF-8截断，AC16/28）和RN-02（共享资源取消缓存，AC28/37）按原报告ID跟踪，本轮不重复列新发现。原报告的调用顺序、文件位置与版本保留，不改写其状态。

## 精确49条覆盖与差额

下表“准备”均指可执行子例或人工操作清单，**没有一行代表本轮完整AC已通过**。N01–N11在真实产品壳WDIO配置内；STATIC是只读构建审计。人工详细动作见 [manual-cases.md](../../../tests/acceptance/manual-cases.md)，子例标题列明实际断言的AC，未覆盖部分必须补齐。

| AC | 已有 | 本轮准备 | 完整产品仍需的证据 |
| --- | --- | --- | --- |
| AC-01 | N | 人工打开组 | 真实系统选择器打开PDF/MD/HTML并取消；取消前后会话相同。 |
| AC-02 | D/N | N17；N01 | OS多选/拖放逐项失败、末个成功激活、正文失败保留条目、目录不递归；测试登记不能代替系统UI。 |
| AC-03 | D/N | N01 | 真实文件/符号链接同身份、不同目录同名可区分；含文件系统大小写语义。 |
| AC-04 | D/M/P | N03/N07/N08/N10 | 三格式各自位置、关闭活动/非活动/最后项与精确MRU回退；HTML像素位置仍待测。 |
| AC-05 | D/M/P | 受控竞态清单 | A确处于加载时A→B→C、关闭A，再释放旧成功/失败；产品只显示C、无旧错误。 |
| AC-06 | M | N03、MD-A | 完整语法/行号/只读/复制、真实本地与嵌入图片服务、脚本不执行。 |
| AC-07 | M | 位置清单 | 目标WKWebView双向头/中/尾+至少五处高度差块，逐点期望/实际≤32CSSpx；边界例外单列。 |
| AC-08 | M | N05 | 真实输入下关闭独立滚动、开启立即按最近用户栏对齐；探针不能代替全部输入方式。 |
| AC-09 | M | N05、重排清单 | 延迟图片/字体、指针分隔线/窗口变化保内容，含增高与收缩钳制回归。 |
| AC-10 | M | N04 | 重复标题/大纲/fragment，在同步开与关两态双栏正确定位，后续遵守开关。 |
| AC-11 | M | N17；空/无标题/长行fixture | 产品头尾/空/无标题/极长行无循环或除零，横向滚动、合理钳制和空大纲。 |
| AC-12 | M | N05 | 原生最小窗仍双栏，侧栏偏好与覆盖大纲、指针分隔线和两栏滚动可用。 |
| AC-13 | P/W0 | N08、PDF清单 | 实际页码/滚动/前后页/缩放保位，文本选择和系统复制；N08尚不覆盖全部。 |
| AC-14 | P | N09 | 扫描/无书签/加密/损坏/超页数及实际超大小文件，错误条目可恢复、其他文档可用。 |
| AC-15 | P | N08 | 嵌套/同目标/多目标/坏目的地/内部链接，定位与高亮全部符合规格。 |
| AC-16 | H0/H/W0 | N10、HTML-A | M5真实CSS/import相对图片/字体像素与外壳样式隔离；frame存在不算资源通过。 |
| AC-17 | H0/H/W0 | HTML-B、HTML清单 | 用户脚本/事件/表单/frame/刷新不执行，无正文给脚本依赖提示。 |
| AC-18 | H0/H | N10、HTML清单 | HTML重复内部ID唯一、fragment/frame真实偏移、大纲折叠及滚动高亮。 |
| AC-19 | N/P/H | 资源与链接清单 | 真实点击→系统浏览器、本地根内文档路由、越界/危险协议拒绝及原因；无自动打开。 |
| AC-20 | D/M/P/H | N04/N10 | 三格式折叠/高亮可见祖先、不强制展开，切换保留折叠；PDF和HTML补齐。 |
| AC-21 | D | N02 | 原生壳A/B→激活仍A/B→重新pin为B/A；主动关闭固定B且会话移除。 |
| AC-22 | D/N | N11两阶段 | 20混合文档正常退出/重启、排序/pin/活动/布局/三格式位置、后台正文延迟读取。WDIO杀进程不算正常退出。 |
| AC-23 | D/N | 恢复清单 | 独立数据目录退出后删除/移动/取消权限，重启保留可操作失败项，不阻断其他文档。 |
| AC-24 | D | 恢复清单 | 真实重新选择到已打开身份，合并pin/状态/活动与阅读位置，无重复。 |
| AC-25 | D/M/P/H | N06 | 三格式外部修改重载保位；IO/解析失败保留旧正文与最新位置、可重试。 |
| AC-26 | D/N | N20；恢复清单 | 坏JSON/未知schema/半写入，实际重启可用空状态与提示，损坏备份不覆盖。 |
| AC-27 | W0/A0 | STATIC、安装清单 | 最终arm64安装包断网启动三格式，PDF全部辅助资源及图表完整；网络观察无远程请求。 |
| AC-28 | N/M/H0/H | N16；资源清单 | 缺失/远程/越界/超限降级，正文可读；根内a/../b有效、CSS自有基址/环与预算。 |
| AC-29 | N | N16；原生边界清单 | 真文件句柄/伪造请求、编码/符号链接/替换竞态原生拒绝根外读取，含合法正向。 |
| AC-30 | H0/W0/H | HTML清单 | 产品opaque frame不能访问父DOM/Tauri/网络/导航/弹窗/下载，错source/token/旧代次忽略。 |
| AC-31 | M | N03、注入清单 | 产品MD的HTML/SVG/链接注入无执行/主动请求；文本不能变应用脚本。 |
| AC-32 | D/M/P/G/W0/H | N15；回收清单 | 实际带图/CSS/字体反复打开关闭，Blob/worker/observer/listener/PDF task释放的计数与进程证据。 |
| AC-33 | D | N07、键盘清单 | 纯键盘打开/取消/切换/pin/关闭/大纲，焦点与名称，Cmd-W留窗口；原生菜单去重。 |
| AC-34 | M/P | N05、视觉清单 | 深浅外壳、长中文/同名路径、800×560可操作，PDF/HTML作者颜色不强制反色。 |
| AC-35 | A0 | Q02下一轮 | fresh发布构建真实体积/启动/格式打开/内存/滚动，20原始样本/P95/RSS，不预填。 |
| AC-36 | D/P | Q02下一轮 | 20混合文档×3轮、单活动渲染器、稳定/峰值RSS趋势、PDF非可见canvas回收。 |
| AC-37 | D/N/M/P/G/H | N17/N18；N09、容量清单 | 精确及超字节/行/页/节点实文件确定结果；解析中侧栏可用、关闭/切换真取消、无卡死loading。 |
| AC-38 | G/W0 | N12；MD-D、图表清单 | M3→M2→实际壳断网完整Mermaid矩阵、五C4/architecture和spec最小样本语义/可读性。 |
| AC-39 | G/W0 | N12/N13；MD-D、图表清单 | 原生产品DOT/graphviz/flow/sequence及别名，cluster/条件分支/note/消息可辨认。 |
| AC-40 | G/M | N13；图表清单 | 产品flowchart别名两语法、歧义提示/源码、未标记普通代码不猜图。 |
| AC-41 | G | N14/N19；图表清单 | 实际10混合图放大/50–200%/适窗/源码/关闭，位置焦点恢复、无多余条目编辑导出。 |
| AC-42 | M/G | 图表+位置清单 | 集成图表完成/源码/主题/分栏/窗口后重测、AC07精度、大纲跳转与图内文本排除。 |
| AC-43 | G/M | N13；图表清单 | 健康/语法错误/未知/暂缓类型独立回退、原码与正文保留，无上传/Java/错误引擎。 |
| AC-44 | G/W0 | N13；图表负向清单 | 实际click/外链图片/安全覆写/SVG/foreignObject无执行/请求/权限，块级提示和输出清理。 |
| AC-45 | G/W0 | N12；MD-D、图表清单 | 内置图标与未知Iconify通用符号、标签/关系/说明，网络实际零请求。 |
| AC-46 | G/W0 | 容量/压力下一轮 | 定义/模型/SVG分别超限局部回退；worker真3s终止并恢复；DOM压力单列，不以Promise冒充。 |
| AC-47 | G | N15；图表调度清单 | >20后部按需渲染、并发≤1、切换/关闭旧任务失效、离屏与内存释放；20非总数上限。 |
| AC-48 | G | N14/N19；图表/视觉/键盘清单 | 深浅/中文emoji长标签/重复图/最小窗互不覆盖，ID样式隔离、中性底色、可访问焦点。 |
| AC-49 | A0/W0 | STATIC、Q02/Q03下一轮 | 每引擎首图20样本/版本、完整离线分发增量、含图MD内存与切换；不以懒加载掩盖安装包。 |

## 本轮交付与原生协调请求

[README](../../../tests/acceptance/README.md)给出全部可运行命令。新增内容包括fixture生成器与hash/许可manifest、只复用既有单元的独立Vitest配置、Markdown/PDF/HTML浏览器配置、真实产品壳WDIO配置/11个子例、只读release静态审计、6项工具自检及逐条人工补测清单。工具测试不照抄产品实现，native用例不导入私有Store/Adapter，而通过真实文件登记、产品事件、UI和磁盘证据验证。

真实WKWebView本轮未启动。协调已明确M1仍在driver检查；待其收口后请求分配：**专用 `Fast File Acceptance.app` / `dev.fast-file.acceptance` / embedded 4457 / 产品index.html / native-test feature / 无dev server**。使用已有 `native_test_register` 和现有能力，不新增Rust commands或生产权限；独立target由协调串行构建，运行器不build或重写共享dist。详情与构建示例见README。

后续需协调的测试接线：确定性的读取/prepare阶段延迟与晚到成功/失败、活动渲染器/lease/Blob/worker/observer/PDF任务及后台正文IO观测、opaque frame几何/字体证据、normal-exit进程与最后flush确认、worker人为卡死及DOM压力探针。接线只在专用测试feature，不能扩大正式权限；没有接线就保留对应子项未测，不用自身实现的假oracle代替。

## 实际执行与版本记录

本节只记录本轮实际运行。原始证据位于 `tests/acceptance/results/`（忽略生成物）；小交付摘要另存于 `tests/acceptance/evidence/`。不创建 `docs/specs/0.1/validation.md`，待最终实际验证后由协调交付。

| 检查 | 本轮实际结果 | 边界 |
| --- | --- | --- |
| `node tests/acceptance/check-coverage.mjs` | 49/49映射存在、引用文件及N子例关联检查通过 | 不是49条AC通过。 |
| `node tests/acceptance/run-baseline.mjs`，14:05:07–14:05:08 | 既有165/165单元通过；工具自检6/6通过；152个输入hash前后无变化；退出0 | 仅逻辑与验收工具，无真实原生/发布结论。 |
| 初次独立浏览器复跑（1457） | 44/46；MD36项通过，PDF8项通过，另2项在reader.spec.ts:27固定1434的请求来源断言失败 | 属独立配置端口不兼容，不列产品缺陷；保留原JSON中的错误断言和位置，配置已改为PDF用1434并strict不复用。 |
| 修正配置后的Markdown/PDF组件复跑，14:07:32起 | 46/46通过，30.5s；MD36、当时PDF10 | 后续PDF修复修改源码，旧PDF10结果只保留为历史；MD范围未变。 |
| 新交付HTML独立复跑，14:12:46起 | 逻辑25/25、Chromium/WebKit组件14/14通过（6.8s） | 真产品adapter/Host组件，资源门面为fixture；非WKWebView或真实根目录权限。 |
| 更新后的逻辑基线，14:14:17–14:14:18 | 169/169通过，工具6/6通过，159个输入hash前后无变化 | 新增PDF与资源取消回归已包含；独立HTML25另列，不将工具自检计入产品。 |
| PDF修复后受影响组件复跑，14:14:18起 | 14/14通过（9.3s），包括90°/270° FitH及缩放横向坐标 | 当前组件有效用例为MD36+PDF14+HTML14；完整产品49项仍全部pending。 |
| acceptance范围ESLint / mjs语法检查 / 配置范围typecheck | 均退出0；未使用copyFile导入已清理 | Vite cache迁至临时目录，避免生成依赖代码进入全局lint范围。 |
| 全局 `npm run typecheck` | 早先一次退出0；最终一次退出2，见下文4个并行接线诊断 | 最终全局检查未通过；不修他人范围，也不把未交付缺失列为功能缺陷。 |
| 真实产品WKWebView / 生产静态审计 / 安装包 / 性能 | 本轮未执行 | 等M1/M6交付与协调分配；未占用其应用、driver端口、原生target或共享dist。 |

已知测试工具准备问题：首个fixture自检将macOS `/var` 与canonical `/private/var` 直接比较导致失败，已改为比较双方realpath；6项最终自检全部通过。首个组件配置将所有项目放1457，未兼容PDF既有来源断言，已按上述分项目端口修正。这些均未列为产品缺陷。PDF并行修复更新后已按新源码复跑受影响测试；证据摘要按各组件最后执行起点检查mtime，未发现对应源码在其最后运行开始后修改，结束hash单列保存。本轮尚未确认新的产品功能缺陷；在集成未完成时不对未交付模块缺失作缺陷判定。

最终全局typecheck的并行接线诊断为 `src/app/controller.ts:50 closeTopLayer`、`:207 resetReader`、`:222 commitDiagnostics`、`:230 addDiagnostic` 尚不在当前AppShell类型中。M1仍在集成，本轮只记录为候选版本接线未收口，不代改src或列为已交付产品缺陷。后续产品候选验证前须重新全局检查。验收配置自身的严格检查命令为：

```sh
./node_modules/.bin/tsc --ignoreConfig --noEmit --target ES2022 --module ESNext --moduleResolution Bundler --lib ES2022,DOM,DOM.Iterable --strict --skipLibCheck --types vite/client,node tests/acceptance/*.ts
```

收尾hash观察到M1继续修改共享 `src/app/renderer-host.ts`、controller/main/client。上述通过结果严格对应各自执行时间点；格式目录未在其最后执行起点后改变，不代表共享Host的后来版本已被组件测试覆盖。摘要另列 `sharedDependenciesChangedAfterComponentStart` 与 `observedSourceChangesSinceLogicBaseline`，接到完整集成交付后重测受影响路径，本小交付不追逐进行中的中间版本或扩大为最终验收结论。

## Q02/Q03下一轮门禁

协调已将生产和预检构建分开：`npm run build`为产品，排除dist/samples和preflight页面；`build:preflight`及integration/native预检链包含它们。该说明是协调交接信息，本轮未fresh build最终产物。下一轮先锁定候选源码/两个锁文件，**fresh生产build**，再audit/预算；budget报告要求构建lock hash匹配，不能读旧manifest冒充当前依赖体积。

性能只在集成完成后下一轮实际测。每耗时指标保留20原始值，nearest-rank取排序第19项为P95并列max；RSS累计应用专属进程/WebView/worker、20混合文档×3轮及含10图MD，稳定值和峰值分列。安装包测实际arm64压缩产物；入口gzip、图表完整资源增量与最终安装包分别记，任何数字均不预填。未达预算按既有spec处理，不降范围。

依赖advisory按协调提供的当前信息分层：`npm audit --omit=dev`的产品runtime为0项；完整audit为25项、来自WDIO9测试链，tauri-service1.5.1要求peer ^9并固定webdriverio9。**这是协调报告，非本轮独立audit结论，也不是全量0项。** 下一轮记录fresh锁hash、实际audit JSON及可兼容修复情况，不为消除数字盲升不兼容10。测试链问题与最终runtime分开记录并保留跟踪。

最终交付仍要求AC01–49全部实际执行且功能/隔离无未解决失败、预算处理完毕、最终安装包离线安装与资源清单/许可/hash/构建步骤齐全；签名/公证与最低macOS版本按实际验证记录。当前小交付不启动Q02/Q03测量，也不宣称候选版或发布版已完成。

## 小交付二：性能执行工具、真实状态与Native缺口扩展（历史准备记录）

本段仍仅写本chat独占路径。未启动4457、产品GUI、原生构建或正式release构建；M6/root仍独占GUI，收到明确释放前不运行acceptance app。最新协调交接为M6 native create3/restore1、206 unit、Rust15、browser18通过并正常退出，owner-token交错独立复查仍在途；这些是协调报告，不改写为本chat执行结果。

已补读review-m3/m5/m6及review-native/m4最新复查。M3三项P2、M5-F01/F02、M4-F01和RN-01/RN-02已有模块独立关闭证据；M6也报告外部product bridge后的HTML/四引擎/modal CmdW smoke通过。上述关闭不等于完整49条产品AC；原失败、修复和实际产品子例仍分层记录在 [status-current.json](../../../tests/acceptance/evidence/status-current.json)。它逐条保留49个最终产品未执行结论、已有组件/逻辑历史、模块review状态、准备子例和性能空值。旧checkpoint哈希已改变的输入单列为历史，未拿早先通过套用在新产品壳。

### 可实际执行的release测量路径

完整命令与数据契约见 [performance/README.md](../../../tests/acceptance/performance/README.md)。root新建的release receipt接口已只读核对兼容；本chat未修改release脚本。标准输入已实现：MD100KiB/1000行、HTML500KiB+2MiB实际本地资源、200页约10MiB PDF、四引擎≤50项首图、10混合图MD及20独立混合文件。

正式release所有UI只由root CUA操作。`release-series.mjs prepare`准备8指标×20次的未执行job；root在单一CUA JS上下文用performance.now，在启动动作之前与实际ready观察之后打点，明确为external-monotonic conservative upper-bound。新模型支持严格的external启动事件和launchEnclosed/内核出生关联，不冒充精确native-start；上界超过预算只要求进一步精确测量，不直接判产品失败。若实际CUA方法/分辨率不足，以具体限制保留pending，不切换到测试feature顶替。Swift AX UI草稿只曾编译并查询未启用权限，未驱动GUI，现已归档停用；不是可选替代UI路径。

非UI `process-watcher.mjs`只观察完整release binary路径，记录fresh PID+kernel birth/resource coalition/UTC及exe hash。`watcher-ready`后root才开始一批CUA启动；关联器拒绝数量/顺序/路径/执行ID/UTC出生包络歧义。CUA与native时钟不直接相减。C helper已通过clang严格编译及自身非UIprobe，SPI实际可返回resource/jetsam coalition与内核出生；这不是产品RSS证据。正式app/helper实际专属归属仍待本机目标验证，不按PPID=1漏算WebKit。

RSS连续采集覆盖CUA打开/切换/重载动作及静置窗口，root只原子更新phase元数据。三轮回同一活动项，观察到settled后另计5s；RSS用resident_size，footprint单列。三轮必须同execution/environment/fixture/root PID+birth/coalition/epoch，helper成员可以变化；未确认归属保持pending。只报告采样实际观察峰值，不冒充未采样绝对峰值；不发明泄漏容差。正式release与release+native-test的计时/RSS结果永远分开，后者仅诊断。

最终artifact工具核对fresh manifest、两个锁、exe和DMG的receipt hash，arm64 Mach-O、实际DMG字节、入口gzip及图表完整动态依赖。正式审计要求实际index.html和精确runtime/diagram-runner.js、runtime/html-product-bridge.js，拒绝legacy runtime/html-bridge.js。许可证新资源计入实际分发总量，旧221文件/旧体积不复用；UDIF footer不证明安装内容/压缩方式/签名公证，最终安装与离线观察仍pending。

### 新增真实WKWebView功能子例（已写，尚未运行）

| 子例 | 真实产品操作与断言 | 当前边界 |
| --- | --- | --- |
| N12 | 24锁定样本逐项大纲跳转、真实解码、从实际清理SVG读取标签语义 | 断网/实际请求观察仍需补齐；若Blob语义观测被CSP阻断，明确记录观测限制。 |
| N13 | 全引擎别名、flowchart两语法、歧义/暂缓/语法/未知/主动配置，源码与块级提示 | 不以原位占位代替成功，也不自动把普通代码猜成图。 |
| N14 | 真宽DOT图、800×560适窗几何、50/200%键盘、modal CmdW/Escape和焦点 | 不注入假SVG尺寸，查看器不增加文档条目。 |
| N15 | 64图后部目标按需渲染、观察到的rendering串行、离屏图片窗口、切换/关闭旧DOM释放 | UI状态采样与内部队列/worker/Blob/RSS计数分别记，不互相冒充。 |
| N16 | 真原生root内a/../正向、越界/编码/符号链接/伪造token拒绝，资源失败正文仍可读 | controlled outside文件仍在本轮fixture，不读取私人/系统文件。 |
| N17–18 | 错编码/超行数错误条目、超大小登记失败、空/无标题/长行、精确5MiB/50000行 | 未可控地证实pending的快速切换，不写成确定性取消已通过。 |
| N19 | 专用验收窗口Tauri setTheme改变真实NSAppearance/media，产品图重解码与modal焦点 | 已获协调授权使用测试窗口API，最后还原system；不修改全局OS主题，不伪造matchMedia。 |
| N20 | 专用test app坏JSON/未知schema/半写入重启，原字节备份与可继续打开 | offline session准备器只写dev.fast-file.acceptance；不碰生产会话。 |

native专用cap新增复用既有native_test_focus，每case前置前并验证document.visibilityState=visible和hasFocus，结束时记录visibility。新用例必须重生成fixture manifest，并由协调重建本目录专用app，不能复用M6 app/4466或旧的缺样本manifest。之后继续实际执行/扩展49条余项，不能把可自动化部分长期归为manual；系统选择器、系统复制与外部链接按root CUA分工。

### M7工具问题修复，待原审查者复查

- **M7-T01**：RSS phase和三轮均使用完整执行/环境/fixture/根进程出生/coalition身份分组。缺身份incomplete，跨机器/跨重启/不同run无法拼三轮；同根helper变化仍可。保留同活动锚点校验，锚点不同不出趋势差值。
- **M7-T02**：实际manifest必须包含index.html；固定文件exact、目录prefix；hash一致的runner.backup不能替代runner。另回归product bridge必需与legacy bridge拒绝。
- 最终本轮工具回归25/25通过，均为输入/算法/拒绝路径工具测试，不是25条AC或任何真实P95/RSS。原review最小RSS混合复现已进入回归；两种静态缺失复现使用当前有效正向分发对照，分别命中PRODUCT_HTML_MISSING/MISSING_CATEGORY拒绝。冻结hash和命令记录保存到本目录tooling-checkpoint-02摘要，等待原审查者确认关闭，不自改review文档。

## 小交付三：root执行接管后的独立证据分析（当前记录）

本chat已交还build/GUI/4457。旧等待审批的构建在恢复后先于取消完成，未启动GUI；仅重写共享dist与仓库debug bundle，未改root固定 `/private/tmp/fast-file-acceptance-20261130/Fast File Acceptance.app` 或 `artifacts` 副本。已确认没有残留构建进程，**已释放共享dist构建**；后续不再启动native/build。root负责运行与root/M0B维护的 `run-native.mjs`、`wdio.conf.mjs`、`native-evidence.mjs`、diagrams/theme两spec，本chat未覆盖这五份文件。

用户已明确授权独占阅读器自动验收；root继续执行。M7-T01/T02已由原review独立关闭；T03（before hook报错但WDIO exit0、空pathname误拒绝及session证据覆盖）也已独立关闭。根路径tauri://localhost的空pathname正规化、runId/exe/完整phase witness是工具边界，不重新认领初轮7个表面pass。此前N19全局OS等待方案已经交M0B改为专用测试窗口Tauri setTheme→真实NSAppearance/matchMedia→还原system，禁止改用户全局主题。

### 当前原生执行证据的独立解释

| 实际run / 子例 | 原始结果 | 当前判断 |
| --- | --- | --- |
| 初轮MD，无runId有效身份 | before hook错误，7项assertion表面通过，WDIO exit0 | 无效harness运行，7项全部不计通过。 |
| MD `31b27ca5-0e4c-442c-b01f-f7fc5404dfa1` / N01、N02 | case-pass，真实native产品/visible/focus/exe witness匹配 | 可保留已执行子断言；该phase因N03失败未完整通过，不提升整AC。 |
| 同run / N03 | source900保持，preview1300→1182，118px超32 | 原始产品故障。独立review-m2 R3以旧BlockMap负对照重现118/122px，修复版真实DOM与session往返≤2px；不是可接受的远处图片语义漂移。旧实现仅全文fallback比例保存gap，远处图加载前后总高度改变导致位置错误。模块修复已复查；修复版WKWebView必须重建独占复跑，不放宽原阈值。 |
| formats `eae33319-b380-4aae-bfdc-c8cc2a20bdec` / N08、N09 | 两case-pass，PDF controls/书签/canvas/错误分支assertions完成 | 保留该轮子证据；OS复制、全部目的地、真实边界压力不因其通过而完成。 |
| 同run / N10 | EndHTML不存在，失败截图活动项是fixture之外的HTML | 环境并发污染，待独占重放；不据此列HTML产品缺陷，也不计通过。 |
| diagrams `e1e48efd-a985-4ab0-9370-49b81cdc765d` / N12 | 首张img已真实解码，随后fetch(blob)观察SVG失败 | 语义观察通道不可用，不是渲染故障；24矩阵未执行完成。root/M0B正接只读、编译期验收probe；不放宽生产CSP，也不以首图代全部语义。 |

原始来源为 `test-results/acceptance/native-{md,formats,diagrams}.log` 与root临时evidence。新增 `evidence-intake.mjs`只读导入并将每轮小JSON保存到本目录 `evidence/native-runs/<runId>/`，防后续同名重放覆盖旧证据；不启动driver、不改root结果。它与 `execution-notes.json` 将实际case结果、环境/观察通道解释、模块修复和最终AC结论分离。导入器4项拒绝/身份回归通过，不是4项产品验收。

当前49条状态不再笼统写成“全未执行”：已有15条AC含部分真实产品子证据，但最终49条仍pending、完整通过0。无效旧run排除；见 `evidence/native-intake.json` 与 `status-current.json`。后续root有效重放后运行intake/status即可更新实际记录，不自动以一个case通过覆盖整条AC缺额。

### 实际release静态候选与测量口径

root已实际生成 `artifacts/0.1.0/2b6413e67a90`，receipt时间2026-11-30 15:21:56，default/custom-protocol、arm64、无native-test。实际DMG **6,185,211 bytes**，shell gzip **22,125 bytes**；独立artifact工具图表统计为 **2,313,817 bytes**，全局budget工具为 **2,312,920 bytes**，差897bytes来自独立工具额外计入diagram CSS，两个范围分别保留。许可实际文件与全部offline221项计入该候选。原始产物hash/源码指纹/两个锁/manifest/exe与签名描述均保留在receipt，不能套用给修复版。

root对实际DMG做只读挂载和app两文件（Info.plist/executable；前端嵌在可执行文件）hash全量一致性核验，隔离复制到 `test-results/installed-release/Fast File.app`；实际运行/断网/端口/最低OS未测。签名是adhoc、未公证。该候选已被MD gap-anchor修复取代，正式发布仍需fresh重新构建与预算/安装验证。P95与产品RSS仍无原始样本，保持null；不把真实静态体积结果漏记，也不把它升级为全部AC35/49通过。

### 继续填补可自动化功能缺口

新增 `reading.native.spec.mjs` 的N21/N22仅准备，未执行，不与root/M0B正在维护的五文件重叠。N21用五个不等高的真实本地代码块/表格/1600px图片/长段落，fixture源行与真实DOM几何作为独立oracle，双向逐点≤32px，并单列头/中/尾钳制；N22验证同步关闭时两次重复标题、fragment双栏定位及真实窗口重排锚点。样本由spec写新临时目录并保存hash，不改产品，不调用产品map/capture作为oracle。Node语法和范围lint通过；不是功能已测。

已在本chat维护的settings允许reading phase，coverage/checker引用N21/N22。接线仍需root在其native-evidence计划明确增加 `reading:[21,22]` 后才执行；wdio动态spec路径无需改动。本chat不编辑该root所有文件，也不启动phase。其余AC30/44的真实网络到达、AC46真worker超时/DOM压力、完整会话边界和release性能缺额仍需继续执行，组件历史不顶替产品证据。

### root v2新结果的只读补录

root的 `native-md-v2.log` 已有完整有效phase-pass（run `bf2f1cd6-8fa0-4e8c-a923-0ab1aa684217`），N01–N07 **7/7通过**，其中N03沿用原32px断言通过；M2-N03的原始118px失败保留为修复前历史，模块负对照和本次native回归分别记录。该结果只闭环N03子例，不把全部AC04/06提前通过。

v2 formats的N08/N09通过，N10在独占重放仍等待EndHTML高亮超时。与首轮非fixture活动项污染不同，本轮EndHTML位于文档底部、上缘是前Repeat，M5正在独立测量几何/上缘大纲oracle，本chat未改断言、未判缺陷。v2 boundaries的N16/N17通过；N18真5MiB长单行出现driver30s脚本/截图超时和90s case超时，root确认max-bytes.md活动及WebContent高CPU，M2正调查，不降低5MiB支持上限也不以提高超时消除结果。

20混合文档session-create N11有正常退出及phase-pass；session-restore在布局比较处失败：windowHeight704→672（差32）。后续PDF/HTML位置断言尚未到达，不能宣称完整20文档恢复通过。已向协调反馈需核对持久化innerHeight与原生set_size的内容/标题栏尺寸；暂为具体恢复尺寸偏差，未经进一步几何复现不擅自改规格或阈值。

新正式候选 `ea66ebb4a22d` 的实际DMG **6,250,423 bytes**，独立artifact统计shell gzip **22,169 bytes**、含CSS的diagrams **2,313,940 bytes**，source/locks/manifest/exe/DMGhash在新receipt。它与旧2b6413候选分别存证；长单行边界修复可能再次取代该候选。P95/RSS仍未测。当前状态导入保留前后runUUID和原始case结果，并按真实部分执行记录26条AC涉及的子场景，最终49条均pending，不把这个数字当验收通过数量。

新增只读证据导入器现有5项自检：除了身份/旧UUID/隐藏窗口/错误入口拒绝，还验证部分重放替换环境witness时不会抹去已归档旧run的真实证据，新失败与旧通过同时保留；这些是工具测试，不是产品AC。

### 本次只读补录：主题、图表分项与容量/恢复缺陷

`reading` 已在 `native-settings.mjs` 白名单，root也已接入 `reading:[21,22]`；本chat无需再改配置。build/GUI/4457继续归root。除先前五文件，`generate-fixtures.mjs`、`boundaries.native.spec.mjs` 和N10 oracle修订也由root维护，本chat不覆盖。

N19 run `85fd05ba-85ea-4862-ac57-7f9c44b17b6f` 有有效case/phase-pass。已归档实际观测附件：light→dark→light均有trusted media change，产品图Blob改变并重新decode，modal关闭且原触发按钮保持连接并恢复焦点，finally调用system-following null。只证明该主题子场景，不补齐AC41/48其他项，不计性能。

N12 run `6d5b357a-20e0-43d9-a236-dce37ba8e360` 附件保留前23张真实decoded/visible及实际清理SVG预期标签，channel为编译期acceptance probe，不再是受阻Blob fetch。第24张`sequence`未ready，整case失败；失败截图显示sequence大纲按钮有焦点，但正文仍在DOT/flow，上缘当前项为`dot-subgraph-edges`。需在重放记录目标跳转后的视口/图表状态，区分目标未暴露、异步高度重测与引擎渲染问题，不能从超时直接判sequence引擎失败。N13–15尚未执行，24矩阵未通过，真实无网络请求仍缺证据。附件与截图按run归档并保留SHA-256；probe额外复制不是release RSS。

N10稳定v2失败已获M5独立几何与原reviewer核对：合法底部钳制scrollY=4932−736=4196，EndHTML仍完整可见于视口top697.84375，上缘属于第一个Repeat，符合product.md第140行。root改为实际current ID与完整anchor一致性，未放宽位置容差；修订后的native重放仍待执行。独立几何负责证明目标可见/合法钳制/当前章节正确，任意不变的current或anchor本身不能证明导航成功；原始失败不改写为通过。依据见 `m5-implementation.md` 的N10调查及 `review-m5.md` 的独立核对。

N18原5MiB病理单段卡死保留。协调现明确新增排版复杂度预算，M2实施MARKDOWN_LAYOUT_LIMIT；root增加独立exact5MiB bounded普通paragraph成功基线，原病理5MiB改验可确定错误及侧栏/关闭恢复，两者分开，5MiB和50000行字节/行数边界不降低。普通25k含hyphen长行仍需横滚成功。新错误UI、基线及50000行都须在修复版真实WK重放后才记结果，本chat未修改spec或提前记pass。

N11的704→672已由协调确认每次重启减少32px的产品缺陷，M6修复中。只读调用链为controller保存innerHeight→initialize调用restore_window_size→原生set_size(LogicalSize)→resize写回更小innerHeight；实际修复/新native完整恢复仍pending，不放宽layout深比较。20混合create正常退出保持有效，后续PDF/HTML恢复断言仍未到达。

N20必须按每次准备输入分层。damaged run `24045f3e-28c1-4639-b134-c063e8595477` 有root原始日志phase-pass，但其同目录环境/case已在导入前被下一次替换，记录为日志证据；unknown-schema run `79768834-b121-460f-b993-3361fe0ccd63` 有完整有效witness并已归档。half-write另轮仍待接收，不能因N20通用标题含三种输入就当三项都通过。读取时共享expected文件已转为half-write，未将它关联到schema run。

证据导入器补了一处归档修正：后续partial rerun的environment/WebView不能覆盖旧run目录原始witness，并保存匹配的phase marker。原有5项工具回归扩展验证原始归档文件与历史分类均保持旧run身份，5/5通过；归档身份检查无错配。这是证据工具回归，不是产品性能。当前49条完整结论仍pending，29条含部分已执行子场景，P95/RSS均无产品样本。

## 小交付四：可执行补项与v3真实结果（当前状态）

已停止横向扩展suite，构建/GUI/4457持续由root执行。精简执行清单和phase→入口→expected IDs见 [NEXT-RUN.md](../../../tests/acceptance/NEXT-RUN.md)。root已经接入extensions23/24、recovery-create25、recovery-restore26；这三项settings与intake也已接线，WDIO动态spec文件名可直接运行recovery两个wrapper，每个只定义一个case。未动root的run-native/wdio/native-evidence、diagrams/theme、fixture/boundaries/formats文件。

新增N23实际受控HTML/MD、loopback请求到达观察、opaque frame、被动结构、错误source/token/generation/旧frame消息拒绝与无静态正文READY；N24实际PDF/HTML文件外改/重载/解析失败保留正文和retry；N25/26正常退出后对四个新建受控文件做删除/移动/chmod000，重启失败条目/健康文档/关闭恢复，并留置已pin错误源+已开healthy目标给root CUA实际重选合并。mutator仅允许新建marked temp root、原文件hash和固定basename，要求专用app已停止且实际open得到EACCES/EPERM，不改用户或产品会话路径。系统picker/复制/fragment/外部浏览器trusted点击均不以synthetic冒充。

N22原fragment成功前提已修：WDIO1.5.1 executor调用scrollIntoView→HTMLElement.click；parser把href改为data-ff-resource，fragment资源不需native registerLink，Controller capture明确拒绝untrusted且无trusted keyboard proof的链接click。修订版先独立稳定驱动自动暴露，再验证拒绝后两栏/目标相对位置不变（32px），通过公共大纲重新建立第二Repeat锚点，继续真实窗口resize。trusted fragment明确pending root CUA。N21旧实际五块双向误差最大0.8828125px，反向0px，仍保留32px原阈值与头/中/尾钳制记录，不能等同OS连续滚轮输入。

N10修订oracle的root稳定v2重放run `cbe176b6-f0f4-4484-9871-69141fc81a8c` formats **3/3 phase-pass**；M5双浏览器几何与原reviewer审计独立保留，不拿current/anchor恒定单独证明目标导航。N20 damaged/schema/half-write分别root phase-pass；schema与half-write完整witness已归档，damaged目前本intake只拥有原始日志，缺失原始环境不重构。

v3专用exe SHA-256 `98512eb39d052fb7166e2665785a166afd6ed9f6c6c5abff4dde333ad6e77d8d`，根路径 `/private/tmp/fast-file-acceptance-v3-20261130/evidence` 的有效结果：

| run | 实际完成的命名子场景 | 结论边界 |
| --- | --- | --- |
| diagrams `e88a7e02-16cd-49d7-b89b-de2b9a8864b2` | N12–15 **4/4 phase-pass**；24个decoded/visible且清理SVG预期标签verified，pending0；别名/歧义/暂缓/错误、真实fit/50–200/modal键盘与焦点、64图后续目标和切换关闭 | accepted probe实际输出身份/代次/引擎/尺寸匹配；网络全量、全部关系可读性、process RSS不由标签或probe自证。 |
| 同run N15附件 | controllerMax/activeTotalMax/DOM rendering max均1；lazy64时images2；切无图/关闭后outputs、retainedBytes、cache、images、pending均0；返回代次6→8 | controller/DOM/有界观察复制的释放，不冒充所有worker/observer/PDF任务或release RSS。 |
| boundaries `12f20538-1a76-42fb-a2d2-08cce0de50ef` | N16–18 **3/3 phase-pass**；exact50000行、bounded exact5MiB可读，原病理MD/HTML明确layout error且侧栏/关闭恢复 | 保留原卡死证据及协调显式layout预算规格新增；字节/行数上限没降低；性能仍未测。 |
| session create `fb69a8ea-1b88-4a33-a63d-128ab4caeab7` / restore `18dc9a51-b061-4db9-8ad8-cdea9e37ec64` | 各 **1/1 phase-pass**，20混合正常退出、strict layout deepEqual、pin/活动/MD位置及后续PDF2页1.5zoom/HTML恢复和PDF再次返回均完成 | 原−32px产品缺陷已获本次修复native回归；仍不是20文档3轮RSS/后台字节读取计数。 |

N23首轮 `9dccc5bd-cfea-4f90-9e05-8bca3685dcbd` 在伪消息前因captureHtml误要求初始anchor非null超时。根因是顶部先于第一个heading，null合法；不是产品故障，也不能计pass。现新fixture中部标题前后各40段，通过真实公共大纲跳转并等待该目标ID的persisted anchor后才做伪消息，观察还跨过500ms会话debounce，避免读旧disk假通过。语法/lint通过，已交root修订重跑；N24未到达。新脚本现冻结。

状态生成器新增逐run完成phase、成功命名子例、解释及待执行路径，避免只给49个pending掩盖实际工作。当前38条AC含部分真实执行，完整AC判定仍需上述剩余条件；没有P95/RSS产品样本。现阶段最具体缺口是修订reading/extensions、recovery两轮、root trusted CUA与最后稳定release离线/160jobs/coalition RSS；确定性pending竞态及AC46真实worker终止/DOM压力仍保留缺额，不用模块历史代替。

### v3 reading/recovery补录与测试源冻结

root的reading run `f1bbd74d-c17f-41fa-a3c5-de0ca17e7db4` 已 **2/2 phase-pass**。N22第二Repeat实际offset0.5625/source5820，合成click前后source80/preview0/目标offset11348.5625不变，真实resize锚点0.5625→0.5625；trusted fragment另待CUA。N21五块原始几何与写盘fixture身份、N22观测附件均按run归档。

recovery-create run `481ed7e0-8784-4e0b-9790-3ecf2f69ec0c` N25、restore run `e948bd94-fe31-4392-9e56-79bf4c4a88cf` N26各 **1/1 phase-pass**。实际mutate receipt证实删除/移动/chmod000且open被EACCES拒绝；恢复三错误条目文案与动作、健康阅读/位置、关闭移动项、保留已pin缺失项均完成。expected/mutation/observations实际附件已归档；AC24重选合并仍没执行。后续session-create/emptySession会清掉这组专用app准备，故CUA重选要紧接最后一次recovery-restore，或结束其他phase后重建该setup，不能拿旧IDs当仍在会话。

连续restore发现的run `4207ef0e-3b55-4870-b05c-77d0b3a0e3b3` 失败仅为outlineVisible true/false；800×560尺寸严格匹配。原因是测试调用outlineOpen做HTML检查后正常退出，自身把新偏好持久化，再拿旧expected比。已修restore末尾公共按钮先还原sidebar、再还原outline（窄窗口overlay最后），回到expected active，并在normalExit前严格deepEqual完整layout。保留开始处严格断言，不改产品/尺寸/阈值，待root v4 create→restore→restore验证；不得把此轮标为原尺寸bug回归。

N23 run `fd5f0cba-fd48-4bcf-bacd-bced57d3a13a` 已经过初始中部目标POSITION及三类当前伪消息不变检查，重新挂载后在stale WindowProxy注入execute/sync Type error。测试现先验证可见committed frame新token、递增generation及不同WindowProxy，再单独构造MessageEvent。只有构造器TypeError会记录具体stage、未分发和stale-frame证据pending；其他错误继续fail。不用defineProperty伪造source，不把未发出的消息当产品成功拒绝。该兼容性定位还须root新一轮实际记录确认。N24仍未到达。

session、extensions、reading、recovery与input mutator源码已冻结，SHA-256保存在execution-notes的frozenTestSources。语法/lint和49映射通过；本chat无GUI/build/driver。当前40条AC包含部分产品子证据，未执行缺额集中到extensions、重复restore、trusted CUA、最终release离线/性能/RSS；其余pending竞态/AC46终止压力要求仍如实保留，无无限新增suite。

### CUA真实重选合并、v4新尺寸缺陷与root工具接管

root以v3专用app完成真实CUA系统picker：已pin缺失deleted源→选择已打开healthy→唯一healthy条目活动且保留pin，revoked仍在，CmdQ后进程消失。已只读审计 `test-results/cua/recovery-merge.json` 并保存原始hash副本及 `evidence/cua/recovery-merge-review.json`。10项独立JSON断言均成立：去重、源删除/已关闭moved不回归、revoked保留、活动/目标路径、原源pin时间/顺序、源logical view与preview ratios保留。

raw记录的positionPreserved=false不作为失败判据。architecture.md:152要求使用“当前重新选择动作对应的阅读状态”，本例应为源deleted的sourceLine45，而非原healthy的24；actual为45且其他logical字段/preview ratio一致。不同正文的内部preview块ID合理重绑定，不能用旧目标状态或旧内容块ID整对象相等当预期。该同格式AC24必测场景已有trusted CUA与退出落盘证据支持；没有把它扩写成跨格式/最终release/性能已测。本chat仅审计已有记录，未操作GUI。原始raw SHA-256为 `3f52e686e3afc133e4e11e05a509014ee5a363543b0b5fa7d16417604f62235e`，实际app exe与v3 witness `98512e…`匹配。

v4 exe `b3c2c842a7bf003b1d1869c8c05622ba0e01920f9957726b818ec85583c50adf` 的restore run `74e93e77-8210-4369-88eb-b290d970a369` 失败为 **1180×576→1180×560**，侧栏/大纲均一致。root已确认为新的产品尺寸bug、派M6修复；560最小值先前掩盖该高度路径。不能用v3已通过替代最新版本，也不能解释为旧outline污染或放宽断言。后续需要fresh修复构建与576等高于min的重复恢复，当前AC22未关闭。

N23 v4两轮在stale-source回调出现[object Object]；root已接管 `extensions.native.spec.mjs`，本chat未再写该文件。root定位为回调已catch detachedWindow TypeError，但返回对象的error字段被WDIO当协议错误解析；改constructorFailure并增加整回调stage纯数据诊断，正在重跑。未派发的stale消息仍是观测缺口，不因构造器拒绝而算产品拒绝。仅更新归档/解释，测试/产品源码保持不动。

为把已完成场景与最终结论分开，新增 `evidence/scenario-closeout.json`：AC23三类真实恢复已执行、AC24同格式trusted合并场景有证据、AC22最新真实缺陷未闭环、extensions工具重跑进行中。其与逐run intake/status共同使用，不再把“最终pending”误读为全部未执行。P95/RSS仍无正式产品样本。

### extensions v4闭环与M6-F04最终门禁

root run `b8c9b232-7b58-48a6-8d03-60e0faa9409a` 的N23/N24已有有效 **2/2 phase-pass**，匹配v4 exe `b3c2c8…`。两份实际附件已按run归档并保留hash。N23完成wrong-source/token/generation三种实际消息分发后持久化状态不变、opaque frame/主动HTML剥离/禁用控件、控制端点前后可达且文档请求到达0、当前frame无静态正文READYempty=true、MD原文保留但无script/onattributes/父canary。实际sink0仅指该受控端点，不冒充全量网络观测或frame像素证据。

detached staleSource现有精确证据：旧generation4→新6、不同window/新token成立；`new MessageEvent` 抛TypeError，`dispatched=false`，故旧frame伪消息仍待其他独立证据。root已用constructorFailure字段和整回调stage纯数据包装避免WDIO把error字段当协议错误；不把该未派发项随phase-pass一起算产品拒绝通过。

N24真实HTML重载前/成功后/retry后完整anchor均为 `ff-b-49-1, ratio0.5753676470588235, fallback1`；成功改文、非法UTF8失败保留旧frame和retry正文均断言完成。PDF真实修改/坏格式解析失败保留readycanvas/成功retry，最终zoom1.5。结合已归档MD外改/删除失败/retry，可记录三格式重载子场景已执行。旧N23工具失败保留，不改写为历史pass。

root另生成正式候选 `7bb07301815d`，实际receipt为arm64 release/default/custom-protocol、adhoc runtime、未公证；root报告静态和deep strict签名验证通过。本chat只读receipt并记录协调结论，未重新执行codesign或拿该候选测性能。候选将被M6-F04修复取代，不作为最终发布完成。

session与extensions现均显式交由root维护，本chat只写证据/报告，不再改这两份源码。root为M6-F04增加WindowRect/CSS诊断，create后实际setWindowSize1180×800并要求CSSheight>650；下一轮freshv5 create→restore→restore→restore，既有strict layout比较不变，防止min560掩盖标题栏高度损失。此修复及正式release/离线/性能门禁仍未完成。

### CUA checkpoint02：trusted fragment和真实系统剪贴板补证

已原样归档 `test-results/cua/checkpoint-02.json` 至本目录evidence/cua，并保存只读证据核对 `checkpoint-02-review.json`。raw SHA-256 `af951457b9886093aa1ada9d005f1a991b8e659594fdde9af688cff929ba6f58`，实际固定v4 app exe读取hash与 `b3c2c8…` witness一致；UI执行者为root CUA，本chat没有操作GUI。

- AC10：root通过系统picker打开MD，trusted Second repeat分别在sync开/关时实际点击，两画面均为source第491行`## Repeat`与preview第二Repeat顶端；大纲折叠祖先高亮实际观察正确（AC20子项）。它补齐之前WDIO不能执行的可信fragment路径，不把synthetic拒绝改称导航成功，也不替代N21独立数值精度。
- AC06：真实源文三击选中段落3，经原生Edit→Copy，再CmdO/GoToFolder→Edit→Paste；系统PathTextField实际完整文字为“段落 3：中文、emoji 📖，用于独立位置与滚动检查。  ”，中文/emoji/末尾空格保留。
- AC13：真实PDFpage2/150%可见文字经原生菜单Copy/Paste进入系统PathTextField，实际为“Fast File PDF page 2”。结合N08实际页码/缩放/canvas子证据，剪贴板不再列为未执行。
- AC22正常退出子项：CmdQ后CUA inventory没有专用app运行。不能凭这条关闭M6-F04高度恢复缺陷，也不扩大为20文档RSS场景。

早先CUA app.paste和紧邻批量keys没有可靠送达，不据此报产品剪贴板缺陷；本次实际菜单的完整文本往返作为有效功能证据。剩余可信UI工作缩减为未覆盖的全格式picker/multiselect/drop、明确https系统浏览器、完整键盘/指针布局等具体场景。AC01本次新增MDpicker实际子证据；合并native/CUA共有41条AC涉及实际子场景，其中native-case-only为40，均不等于41条完整AC通过。status-current数据快照已关联相应CUA证据，canonical细目见scenario-closeout；正式安装release与性能仍单独pending。

## 整条AC原文复核：38passed / 11pending（当前判定）

已按协调新要求逐条回到acceptance.md原文明示场景复核，取代早期准备模板固定49pending。当前逐条审定数据为 `tests/acceptance/evidence/ac-review.json`，完整可交付表草稿为 [validation-draft.md](../../../tests/acceptance/validation-draft.md)，最短工作清单为 [NEXT-RUN.md](../../../tests/acceptance/NEXT-RUN.md)。status/check-coverage现在加载显式49条review，输出 **38passed / 11pending**；case/phase标记本身仍不自动升级AC，历史失败及原始准备映射均保留。

判定原则：实际native/CUA证明产品接线/文件/系统交互，独立真实组件与原生逻辑补充同一实现的确定性分支；分别列源路径/run/应用hash和组件边界。组件/preflight不独自顶替产品；实际产品与组件的充分组合也不因模板另列的增强项被无限挂起。功能AC通过不代表正式release离线/P95/RSS门禁已完成。

AC03/21/23/24/26/29均已整条passed。AC29原文没有替换竞态，不再追加；AC24当前同格式重选到已开目标已完整覆盖原文，不强加跨格式重绑；AC26三类实际native日志及有效witness/原生独立备份测试充分，不以本chat早期来不及归档某轮原JSON作为额外产品门禁。

新增v5证据已导入：MD7/7 run891f5f4b…、boundaries3/3 runf32a4383…、limits3/3 run42127439…。N29真正computeStarted/activeWorker1后A→B→C/closeA，过旧3s期限仅C，worker/outputs/retainedBytes归零；与独立Host迟到成功/失败覆盖闭环AC05/47。N27/28真实定义/模型限额与受控SVG输出走生产policy局部错误、实际busyWorkerterminate一次后actualDOT重试/下一健康图恢复，结合独立DOM压力T05单独证据闭环AC46；不把DOMwatchdog当硬中断，不把3s诊断当正式P95。

v5正常create与restore3完整通过，最后一轮run e0acfbc1…有匹配完整witness；前两轮被覆盖的原witness不重构，只保留root原始日志和各自uniquegeometry。入口create的初始CSS736是在显式设置窗口之前，不能当最终create基线；保存的预期layout与三轮restore实际CSS均1180×768。F04/F05现均有独立关闭报告，AC22原文正常恢复场景passed；最终5c3c6a候选含有限callback等待修复。

仅剩11条：**AC01、02、09、12、19、27、33、34、35、36、49**，合并4组实际工作：系统picker/批量OS入口/外链/纯键盘；指针拖分隔线/窄窗侧栏大纲与长中文名/原色；已安装最终app离线冷读；root现有正式20样本/滚动/RSS3轮测量。没有另开suite或增加spec要求。

最终candidate5c3c6a7d0484已由root实际DMG安装，原始/挂载/安装4文件一致且deepstrict签名通过；final-artifact.json记录221资源、actualDMG6,201,959B、shellgzip22,267B、含CSS图表增量gzip2,313,940B、adhoc/未公证。本chat未在root正式测量期间启动测试/build/browser/native或重做CPU重验证；本次只读归档和轻量JSON/49行数据校验。正式P95/RSS仍null，releaseReady=false。

## 正式安装版startup / MD / HTML各20样本入账（2026-11-30）

本轮只做轻量原始证据关联/统计/归档，未执行GUI/build/tests。正式installed5c3c6a app、exe `767aa6b5…`；root CUA实际launch或最终Open→可见ready，上界包含CUA操作/观察开销，process-cold但OS-cache未清空。启动保留v1时钟，MD/HTML使用 `root-cua-performance-20261130-v2`；每样本start/end同一时钟，UTC仅关联进程出生，不与单调时钟混算。

| 正式指标 | 原始样本 | nearest-rank P95 ms | max ms | 预算 ms / 结论 |
| --- | --- | --- | --- | --- |
| startup | 20 | 700.418542 | 1430.444584 | 2000；保守上界在预算内 |
| Markdown | 20 | 849.940709 | 850.953958 | 1000；保守上界在预算内 |
| HTML | 20 | 862.233541 | 864.230458 | 1000；保守上界在预算内 |

HTML保留完整20raw，分批1–8 / 9–13 / 14–20，对应原watcher首8 / 首5 / 全7。先写显式排除ledger，再调用未修改 `associate.mjs` 独立严格关联各批，最后combine20；每个样本与所有原22fresh进程的UTC包络交叉检查均唯一，20不同processEpoch/全路径/exe/executionID一致，**关联歧义0**。`release-series.mjs record`仅执行一次，timings新增20HTML，没有重复索引或删掉任何timed慢值/失败。

observer排除均无完成timed interval，不按耗时选择：prefix第9个epoch `5417:26745522645000` 为CUAclosure构造失败后的observercalibration；tail第6个 `7757:27126927602625` 为错误文件名performance.html在prepare阶段失败、没有最终Open，正常Cancel/Quit；另两份独立trial/calibration原日志也完整保留。startup原watcher附带7个在20启动完成之后的旧provisionalMD观察进程，原automation-interruption说明CUA超时/reset后raw丢失，不把它们拼进正式MD20或startup20。所有原日志与排除理由保留，未暗筛样本。

原raw/associated/timings、完整watcher、三批输入/关联输出、排除plan、receipt/fixture manifest共33文件归档在 `tests/acceptance/evidence/performance/`，archive-manifest含原路径/字节/SHA-256；`timings-completed.jsonl`有60正式样本，`performance-current.json`列本次部分结论。逐样本HTML本地图像/字体可见由root实际CUA截图观察交接，不用仅AXready替代。三个完成序列均核对raw20、associated20与recorded20一致。

PDF、四引擎首图、滚动及RSS尚无本轮入账结果，保持null/待测。AC35/36/49继续pending；现有38passed/11pending不因只有部分性能指标通过而提前变化。status当前记录timedMetricsMeasured=3、rssMeasured=0；validation草稿已写实测值及上界边界，releaseReady=false。

### PDF20 / Mermaid20入账，正式样本100/160

root交付的PDF与Mermaid每组均raw20/associated20/freshprocess20，所有watcher正常结束。只读重放未修改的associate函数与原associated结果完全一致，每样本raw tuple、start/end同v2时钟、全路径/exe/execution/environment、唯一kernelbirth包络及退出记录逐项吻合；**两组无observer排除、无关联歧义**。确认timings中各为0后，release-series record分别只调用一次；入账后各20且原MD/HTML组仍各20，不重复写已完成组。不读取正在采样的DOTraw。

正式PDF P95 **719.465834ms**、max **726.417750ms**；Mermaid首次渲染P95 **919.530416ms**、max **932.573000ms**，均为含CUA开销的保守上界，低于各2000ms预算。每次fresh进程，Mermaid的interval明确含engine初始化；没有把native-test或N28诊断混入。PDF首样本actualcanvas/textlayer截图正常，后续对应readytext；Mermaid首样本actualarchitecture图正常，每样本图表就绪后结束，均为root实际CUA交接。

原始/关联/watcher/audit与追加后timings快照已归档，archive-manifest现42文件，timings-completed有100条，performance-current有5个20样本完成指标。DOT/flow/sequence、scroll、RSS继续null/待测，AC35/36/49未通过，releaseReady=false。

正式三格式系统picker可读现在均有20轮实际Open→ready，结合早前真实CUACancel保留会话，按原文关闭AC01。当前整条复核为 **39passed / 10pending**；只消除这项实际已补齐的功能缺额，未将部分性能完成等同全部发布完成。validation草稿与最短工作清单已同步。

### 正式八组计时160/160完成；RSS交接已备

DOT/flow/sequence各20的raw tuple、associated、fresh进程身份、UTC出生包络与正常退出逐项吻合；使用未修改associate重放完全一致，各组无排除/无歧义，仅record一次。四引擎首样本有root实际可见图截图、每次ready后结束，包含首次引擎初始化。全部160行与原始/关联/watcher/audit归档于tests/acceptance/evidence/performance；nearest-rank P95：startup700.418542、MD849.940709、HTML862.233541、PDF719.465834、Mermaid919.530416、DOT825.341042、flow805.590958、sequence815.303250ms，均为包含CUA动作和观察开销的外部单调时钟保守上界。sequence max849.203208ms。startup时钟v1、其余v2，各自同上下文相减。

RSS/scroll仍待实际采集，未预填最终数字。RSS-HANDOFF.md给出现有coalition-series命令与metadata原子切换；/private/tmp/fast-file-rss-preparation-20261130已按当前jobs四身份准备base/active/fixtures/setter，未启动observer。action使用switch-N，实际回同一文档且ready后才设round-N/settled，另等5s和至少3样本；三轮不跨进程拼接。root报告的初始empty coalition约265.96MB、footprint约100MB仅为协调快照，尚未导入正式稳定序列；footprint不替代RSS，预算不改。39passed/10pending及releaseReady=false保留。

### RSS第一段及原partial report导入（2026-12-01）

仅轻量归档已结束rss.jsonl2400条和原report-partial.json，未启动GUI/build/tests/observer，未读root仍在写的rss-segment2。首段UTC11:44:13.213Z至11:54:28.789Z（2026-11-30），10,607,023B；所有memberRSS和总量一致、ownershipComplete/observerSeparate为true、readErrors0，单一实际RSS execution94daceb5…/PID17507/birth28318371332541/coalition11416。其build/environment/fixture与正式jobs一致；不把历史准备execution7db…写成实际RSS执行。

原partial report只覆盖前1184条至11:49:17.041Z，用未改summarizeRss精确重现，保留原文件与该统计截点，不将它改称首段2400条最终中位数。其empty稳定265994240B（253.671875MiB），mixed20三轮1118339072/1126760448/1131610112B（1066.53125/1074.5625/1079.1875MiB），均超现有120/300MiB预算；增量8421376/4849664B（8.03125/4.625MiB）。mixedtrend仍待review，不自动宣称泄漏或通过。完整resourcecoalition所有成员全计，footprint不替代RSS，不擅减系统XPC或共享映射，不改预算。

原始首段及原partial report、身份/范围复核保存在evidence/performance/rss/，归档manifest记原路径/字节/hash。第一段含图round1仅action无settled；root报告Dec1续采第二段，同PID/epoch/coalition但中间有观察间隙，恢复时间与最终含图值待第二段完成后按raw核对。不能把峰值覆盖延伸至未采样间隙。M6仅建议Tokio有限线程探索，未执行；incognito/appearance收益未证，不记优化结论。当前39passed/10pending，AC35/36/49保持pending且已有内存超预算条件明确记录，releaseReady=false。

### RSS全目录/含图连续三轮与reload归档、AC02闭环（2026-12-01）

root已停止watcher，本chat只轻量处理原始文件，未启动GUI/build/tests/采样。完整RSS源目录10文件（raw、gapnote、vmmap、原reports、phase/setter）逐文件原样归档并核hash；raw3937条=2400+285+1252。combined-report用未改summarizeRss按所有身份分组，普通execution94daceb5…与含图rerun7cd9e114…独立，同PID17507也不拼阶段。旧longidle/pilot仅round1、不算完整三轮；第一段至第二段43827886ms未采样缺口不插值、不覆盖峰值。

含图rerun原report-ten与1252条全量精确重现：三轮1008418816→1065697280→1065828352B（961.703125→1016.328125→1016.453125MiB），增量57278464/131072B；reload稳定1092468736B（1041.859375MiB），settled≥5s样本62。root实际CUA十图逐一ready、离屏输出回收；错误“同时十张常驻”oracle明确observer校准、no producterror。普通全量首段三轮1118339072/1126760448/1131511808B，原partial report较早round3为1131610112B；新增79条原样保留后中位数变化-98304B，两个快照均留存，不暗选样本。empty与两组三轮/reload均超既有RSS预算；趋势review待完成，不宣称泄漏或通过。

root实际系统picker一次20混合多选已完成；结合nativev5 N01同批目录/unsupported失败、最后成功项激活/目录不递归，N18正文错误条目保留及原生批处理顺序，按原文闭环AC02。CUA此次原始截图未随交接提供，保留协调来源声明与这一证据边界，不伪造截图。整条状态40passed/9pending，AC35/36/49继续pending。

所有160计时/RSS仅证明已测5c3c6a基线。root开始MD更早释放、sharedDOMPurify.removed清空、PDFdestroy超时/font清理优化；此处不写未交付优化结果，后续新候选必须fresh receipt/安装/验证，禁止将旧基线称为优化后最终指标。

### 原始CUA checkpoint03导入：AC19/33闭环，AC34保持pending（2026-12-01）

归档test-results/cua/checkpoint-03.json原字节，SHA256 a60822941bd773add3cacd909d0f7a4622e08581ee96c080afd60e028b5e9412；review按原文与既有证据组合。实际OS20混合多选为此前AC02补足原始receipt。PDFexternal注释先AXfocus再真实Return，Safari准确https://example.com/reader、tab9→10并只关新增tab回9，组合既有可信local/越界/危险协议拒绝闭环AC19；最初AXclick只聚焦不记通过。

完整纯键盘CmdO/GoTo打开MDHTML→TabReturn pinHTML→TabReturn切MD→Tab大纲DownSection1Return，实际source line51/previewSection1/focusborder→CmdW关闭MD激活HTML→再CmdW空会话，控件可访问名称/焦点既有独立证据共同闭环AC33。初始批量ShiftTab/Space错误回picker只记observer校准，不当产品缺陷或通过依据。全20条关闭且nativeCmdQ后inventory全stopped。原用户session备份恢复仍由root在验收结束执行，此处不操作用户data。

当前42passed/7pending：AC09/12/27/34/35/36/49。新发现M6-F06真实20条目sidebar自动grid row撑高、focus/scroll使整个body/toolbar离屏，fix-in-progress；AC34继续pending，待修复复查及长中文名/原色等原文场景。新优化candidate尚未build，5c3c6a已测基线与未来版本边界保留。只做轻量归档/JSON/文档，不启动GUI/build/tests/采样。

### 无产品依赖的系统WK基线归档（2026-12-01）

root用21行AppKit+单WKWebView/localHTML构建独立诊断app，报告-O/ad-hoc；rootCUA实际标题marker与enabledEmptylocalshell、末尾CmdQ/inventory消失。本chat仅归档源码main.swift、Info.plist、coalitionfirst、20stable raw及hash/派生报告，没有启动app、GUI、build、采样或tests，也没有改生产权限。appbinary不复制入仓，报告只保存53,744B及SHA2566122beab44aca98c27f4ee16871dd35ad2e6541a6528367b40af99979eb9ad45。

PID73208/birth73891307703625/coalition14512、observerseparate、20样本readErrors0/ownership完整；每行成员sum与总RSS一致，包含MTLCompiler与全部XPC。全coalition中位266567680B=254.21875MiB；核心native+WebContent+GPU中位169443328B=161.59375MiB。协调交接169361408B=161.515625MiB对应末尾sample20，分别注明，未冒称核心中位。原始sample1至20于00:23:13.062Z–00:23:17.961Z，首样本距kernelbirth51.32s；原raw没有settledMs/readytimestamp，不虚构该字段。

该独立系统对照在当前macOS27同机环境已超过120MiB，核心子集也超，可作为平台空WebView基线与目标不相容的解释证据；不把RSS换physfootprint、不估扣共享映射、不合并产品run、不据此自动改spec或豁免产品预算。不能推广成所有macOS/WK配置的普遍下界，不能证明全部产品开销或增长不可避免。产品清理优化与趋势审查继续。归档performance/diagnostics/bare-wk-20261201，正式产品AC仍42passed/7pending、releaseReady=false。

### 当前候选切换69009：仅build/receipt静态归档（2026-12-01）

root已生成/安装69009fe1385c0ca91ed3be8c485b44fd52d9cdf9a900af613a41f8aaae7407c9，HEAD5345a3f59c66ebc745f55014ae25ad1e8803e9b9（含16ad1e3 cleanup/gridfix和scope最后补修），exe683db58d1ce0deb85ac5f9ec59696988344c1739af40bdf87f977499edfb3463。归档7份轻量原始构建/审计/安装文件：receipt、build.log、source-inputs、offline-assets manifest、SHA256SUMS、installation evidence及final-artifact-69009；不复制appbinary/DMG/整套frontend。metadata交叉核对receipt与artifact相等、sourceinputs fingerprint、frontendmanifesthash、installer/exehash/4安装文件记录一致。未重跑build/verifier/codesign/二进制全量hash/GUI/tests/observer。

实际DMG6202564B，221资源，shellgzip22281B，含CSS图表完整增量gzip2313971B；deepstrict与原始/挂载/安装4file一致由root原installation记录提供。签名仍adhoc/runtime、未公证。独立review-m6最终cleanup/layout与scope遗漏补修均冻结通过；此处不改review、也不将headless检查当新候选WK性能。

新candidate位于fast-file-install-bpRzcN/installed/Fast File.app，当前root新RSS目录/private/tmp/fast-file-release-69009-20261201、jobs44c6…、PID77188/coalition14848，empty269811712B（257.3125MiB）仅为协调报告；轮2采样进行中，本chat没有读active raw。新版当前P95/RSS完整结果保持未导入。旧5c3c6a160times和3937RSS原始身份不变，versions.release历史alias不重指；新exe用release69009和独立candidate-current.json，不混用。

当前69009实际20sidebar底部PERF01激活时toolbar/header仍可见，rootCUA复验F06相关场景通过；AC34仍待最小窗/长中文名与原色等原文明示场景，未整条提前通过。总体42passed/7pending，releaseReady=false。

### 69009正式RSS结束归档：failed，而非pending/null（2026-12-01）

完整源目录8文件归档，3059条13,221,665B raw全保留，用未改summarizeRss精确重现原rss-report.json；receipt/jobs/8稳定阶段完整身份与成员RSSsum核对，execution44c6abb0-13dd-4751-8476-7e5a33c1f1a4、PID77188/birth74235573719250/coalition14848。sourcefingerprint69009…、exe683db58d…，不与旧5c3c6a混用。receipt/实际DMG/installation4file/deepstrict证据仍在releases/69009fe1385c。未运行tests/build/GUI/observer/二进制复验。

RSS明确failed：empty269811712B；普通三轮1024950272→1034895360→1069285376B，增量9945088/34390016B；含图1196326912→1220640768→1229406208B，增量24313856/8765440B；reload稳定1250197504B、采样峰值1260978176B。全8稳定阶段超既有120/300MiB预算，不写pendingnull、不换footprint/共享扣减、不因系统WK基线自动豁免。两组趋势未关闭，不能宣称无增长，亦不凭这些总数确定产品泄漏原因。

notes与raw准确匹配21475ms缺口：00:39:17.741Z→00:39:39.216Z，正好row2400边界，元数据已为含图round3/action；root记录重启发生在第一UI动作前，分别保留观察与叙述来源，不掩盖未采样区间/声称绝对峰值。所有20ready/十图逐一访问回Figure1、侧栏gridfix实际GUI由root记录。

performance-current已切为69009、RSSstatus=failed；旧performance-current原字节冻结performance-5c3c6a-baseline.json，160times仍仅该旧build。旧PERF证据alias绑定冻结报告，新PERF69009单独引用，当前版timings.measured为空，不把旧160冒充新版20样本。xctrace在CLI-only环境缺失，真实scroll主线程长任务未录制，不用headless测试或视觉流畅替代。AC35/49因RSSfailed阻断，AC36趋势未关闭；整条原文交付待剩余条件/预算处理，42passed/7open，releaseReady=false。

### checkpoint04最终归档与三态结论（2026-12-01）

检查所有26份截图/AX/events声明hash，归档checkpoint04、narrow/offline目录、临时networkprofile/helperCsource/wrapperlauncher/plist/raw/review，排除app和sandboxquery二进制。root最终修订后原6条actual事件完全不变；新增Mermaid准确AX/截图引用，observedAt=null，不重构时间。rawnettop196行=195完整headers+1尾部逗号partial（非sample），0socket数据行；CtrlC130原样保留，无启动期nettop覆盖。lsof前后无socket。main/WebContent/Networking/GPUstart/end deny1，部分ThemeWidget/选择器/CMExtensionBrokerXPC不限，限制为reader链，非全OS/全coalition断网，不能证明未尝试任何被拒syscall。独立看截图CJK日本語实际painted/selectable、JPX非空黑矩形、HTMLnestedCSS蓝边/字体/图与四引擎实际ready。

69009native正常quit后仅空测试session尺寸输入恢复800×560，截图1600×1184含64px标题栏；不虚构边框拖窗成功。实际mouse divider50→63后source段落27/preview27，再preview驱动48/source102；收侧栏仍双栏/toolbar/sync，overlayEscape关闭/重开。组合既有异步图/resize位置证据闭环AC09/12；受限冷启三格式和PDFCMap/font/JPX与网络观察闭环AC27。CUAUnicodepath/控件按键/根记录数字或文件写入校准不计产品失败。

schema/checkcoverage/status同步支持passed/pending/failed。当前**45passed/1pending/3failed**：AC34仅缺PDFHTML真实dark原色，AC35/36/49必要RSS预算及无增长条件实测未满足，明确failed，未测计时/scroll子项另列；不再把失败藏入pending或推断泄漏原因。

production-session-backup最新记录restoreRequired=false，2170B/mode600/SHA相同且产品全stopped、原app未重开。仅归档恢复receipt，不读取/修改用户session。v5已有Info.plist独立确认dev.fast-file.acceptance，区别生产dev.fast-file.reader。新增appearance phase/N30只准备：现有windowsetTheme light/dark/null真实NSAppearance，shellcomputed+实际WKsnapshot像素变化；PDF原canvas白纸黑字和相同PNGhash加真实composite像素，HTMLopaque蓝CSS/灰image/白body/黑text像素，未开iframe权限或伪造matchMedia，finally还原system。输入/字体license/hash不变，源码无修改。精确命令和已签v5路径在APPEARANCE-RUN.md；现在未运行native/GUI/build/tests。

N30准备冻结：node --check仅语法通过；49行schema/来源/三态计数轻量校验45/1/3。root另实际重跑工具30项（harness/evidence-intake/performance model）通过，明确是root执行，本chat未执行或重复该工具测试。appearance-source与接线hash保存evidence/appearance-prepared.json；精确env命令见APPEARANCE-RUN.md，只由root下一次分配GUI后执行。

### N30两次未通过保留；只修observer坐标映射（2026-12-01）

root首次run602b4f54…未通过before/beforeTestfocus及lightfocus前提，无webviewwitness，未到格式颜色。第二1e848213…nativeguard已visible/focused、root观察plainPDFready，actualWKsnapshot2360×1664，旧observer按viewport全aspect相等假设失败；也未到颜色断言。两run全部raw/截图/env/观测归档evidence/appearance-attempts，AC34继续pending，不能当产品pass或产品原色bug。root报告WDIO实例已退出，额外CUAfocus校准实例正常CmdQ。

实际viewimage顶部是producttoolbar/sidebar、没有native标题栏，底部有额外浅色空间。driver源码默认WKSnapshotConfiguration、WKtakeSnapshot→NSImage TIFF→PNG，没有显式截rect/snapshotWidth；elementscreenshot仍为fullsnapshot，不能拿来充当真正裁图。旧observerthrow前没保存geometry，因此不从session1180×800重构CSSviewport或编固定offset。

修订仅N30observer：记录截图前后viewport、visualViewport/DPR、nativewindowrect、PNGdims/aspect及全部失败composite；现有toolbarborder三横位置唯一匹配得到y位移，侧栏/outline可见竖border检查宽度scale/origin，不注入marker或产品style、不stretch截图。aspect不匹配必须有可审计uniquemapping，缺证据/歧义/viewport改变/越界仍fail；PNG旁先写diagnosticJSON再断言，每次attempt独立保留。重跑env仅换retry-calibrated新目录，见APPEARANCE-RUN.md。没有运行app/native/GUI/tests/build或改生产源码/权限；schema仍45passed/1pending/3failed。

### 最终N30成功归档与M7冻结（2026-12-01）

root实际成功执行appearance run9b197835-465c-4d7c-a3da-ac8ba2800a71，exit0/phase-pass1；本chat只读校验严格环境/本轮case/phase receipts和13份原始文件，额外归档v5build-info、Info.plist、fixturemanifest三份receipt，共16份原字节957052B及4组PNG/JSON。读取v5exe核SHA35d2bd22840eeda99239b0bcc4fd612b94aecd25f55b12e5e1d24a6d2acd1c03与build/env/witness一致，identifier为dev.fast-file.acceptance，fixturemanifesthash吻合；未运行GUI/build/native/tests。原两次602b4f54…focus前置失败、1e848213…aspectobserver失败完整保留，未重标产品pass。

四组actualPDF/HTML×light/dark的CSS1180×800/PNG2360×1664；borderrows126/127唯一、测得yOffset0、竖border全verified，viewport前后稳定。真实shell像素255/255/255→32/39/34。PDF复合white0.994859118319817/ink7130，原canvas两theme同SHA8237bbbc49f8a9e3d18e555fc64b5b5410e547d5165a811df2a5794a7eb3d7b9；HTMLwhite0.9414252627728508/ink42222/blue2410/gray62048浅深一致、opaqueallow-scripts保持。system还原true。root及本chat均只读看两dark图，确认dark壳下PDF白纸黑字/HTML白body蓝CSS灰image，没有强制反色异常。root报告全部native进程结束pgrepexit1、用户session未动。

按原文，N30 **v5 native-test功能**与69009真实800×560/长中文名/侧栏修复、先前重名身份操作证据组合关闭AC34；不冒充69009正式二进制外观或性能。统一**46passed/0pending/3failed**，schema/README/NEXT-RUN/validation/status/ac-review同一口径。AC35/36/49必要RSS/无增长条件实测失败继续failed，当前69009计时系列/真实scroll缺项另列；不改预算、不认定泄漏原因、不宣布发布完成。

本轮停止扩展用例与GUI/build/native工作，交root审查并提交tests/acceptance及本计划。完整文件hash/归档总计记录evidence/delivery-freeze.json；工具30项为root此前执行，本chat仅语法及轻量证据/schema复核。用户session恢复记录仅从receipt归档，从未读取或改写实际用户内容。
