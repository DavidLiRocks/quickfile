# M03-3 定向验证

在仓库根运行 `node tests/m03-3/run.mjs --report <专属结果路径>`。脚本冻结 src/quicklook/测试/原件及依赖清单到临时目录，隔离构建正文/worker/离线runner与生命周期故障注入页；Swift编译和既有文件边界测试也在快照运行。不会写 dist/public/dist-quicklook，不改用户安装或provider。

`node tests/m03-3/native.mjs <run-result.json>` 使用相同快照/生产controller和构建资产建立独立临时WK宿主，逐图检查固定ChatKit三图、环境更新、失败释放和Swift A→B→A。这不是系统Finder或扩展沙箱。

`node tests/m03-3/bundle.mjs <run-result.json>` 重用同一Swift二进制与4个生产资产，组装隔离appex、ad-hoc签名并调用既有inspectQuickLook核验；不会安装或注册。

测试本身变动但生产资产不变时，`node tests/m03-3/recheck.mjs <run-result.json> webkit` 先核验原快照/全部资产hash，再冻结新browser脚本，只复查指定浏览器，保留原失败。正式全跑默认两浏览器。资源观测仅排除调用栈精确识别的Playwright内部observer；应用observer仍要求归零。asset Blob与worker分别记账，Vite inline worker在worker realm的自撤销bootstrap URL不算图片URL。

结果范围见专属implementation报告。物理Escape/Space、真实Finder provider沙箱、系统Open/默认应用、实际安装全屏和权限行为留T032联合验收；浏览器和独立WK不得替代。

RV03-M3-001 修复回归：`node tests/m03-3/fix-reentrant.mjs --report <专属结果路径>` 仅冻结/编译生产 Swift，复用并校验原阶段同hash Web资产，不重建或广跑浏览器。原样 reviewer 探针运行22秒；新增真实WK探针覆盖关闭重入/观察重装、prepare取消重入、A→B→A、文件/进程失败重入、真实20秒watchdog及重复关闭。watchdog仅在隔离测试app内暂时替换index为不发送ready的静态页，B准备前恢复原件；不改原候选资产、生产Swift timeout或宿主completion同步语义。未安装/注册provider。

边界专项：`node tests/m03-3/fix-boundary.mjs --report <结果路径>` 用冻结原阶段依赖叠加扩展自有修复，仅验证两浏览器/DPR1和2的535/536/537及分数内容宽、布局与键盘/导航/observer释放。随后 `node tests/m03-3/fix-reentrant.mjs --assets-report <边界结果.json> --report <联合结果.json>` 将同一sealed Web产物用于生产Swift/WK复查，避免不同候选结果混用。
