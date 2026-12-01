# Fast File 0.1 独立验收入口

本目录维护验收输入、测试配置与证据工具。产品入口是 `index.html`；原生用例不导入 Store/Controller/Adapter，不替换 IPC、不挂假阅读器、不开放生产权限。当前整条AC复核为 **46passed / 0pending / 3failed**，见 `evidence/ac-review.json` 与 [validation草稿](./validation-draft.md)；AC35/36/49因69009必要RSS预算/无增长条件实测失败明确failed，其他未测子项独立保留；不得计入pending或宣称发布完成。AC34已由成功N30 v5 native-test原色 +69009实际窄窗/长名证据组合关闭，前两observer失败保留。版本与复现命令见 [APPEARANCE-RUN.md](./APPEARANCE-RUN.md)，不是要求继续重跑。整条schema支持passed/pending/failed，failed必须附实际失败条件/来源；status与coverage统计分别计数。

## 不占用原生应用的检查

从仓库根运行，使用已安装的 Node 26 和锁定依赖：

```sh
node tests/acceptance/check-coverage.mjs
node tests/acceptance/run-baseline.mjs
npx playwright test -c tests/acceptance/browser.config.ts
./node_modules/.bin/vitest run -c tests/html/vitest.config.ts
./node_modules/.bin/eslint tests/acceptance
```

`run-baseline` 复用 domain/Markdown/PDF/diagrams/预检逻辑测试，将测试前后文件 hash、锁文件 hash、实际计数和退出码写入 `results/baseline.json`。并行修改影响版本时退出 2，保留变化文件清单。验收工具 Node 测试（最新数量见性能小交付记录）验证的是验收工具：真实fixture身份/清单，以及审计工具对篡改、越界清单、测试入口、未列文件的拒绝能力；不能计作6项产品AC。

浏览器配置复用未修改的 Markdown/PDF/HTML 组件用例，使用独立 `/tmp` Vite cache。Markdown 端口1457；PDF既有测试在请求断言中固定1434，因此其项目使用1434。两个端口均 strict、禁止复用已有服务，忙时直接退出，不能终止占用方。只跑 Markdown 可使用 `--project=markdown-chromium --project=markdown-webkit`，但目前配置仍检查两个 server；需要完全避开1434时等待其空闲。Chromium/Playwright WebKit 的结果属于组件证据，不能称为 macOS WKWebView。

## 真实产品壳的协调配置与执行边界

当前build、GUI与4457由root执行，本chat只归档/分析，不启动应用。N01–N22的实际结果见 `evidence/native-intake.json`、`execution-notes.json` 与 `status-current.json`。历史准备记录保留；单个phase-pass不等于整条AC通过。

请求协调方在 M1 driver 检查结束、产品候选版本可交付后安排一个独占时段，并提供以下构建：

- `native-test` feature；合并本目录 `tauri.acceptance.conf.json`；独立应用名 `Fast File Acceptance`、标识 `dev.fast-file.acceptance`、产品 `index.html`。不修改 Rust commands，也不将该配置用于正式发布。
- 嵌入式驱动端口 **4457**（可通过 `FAST_FILE_ACCEPTANCE_PORT` 指定其他已分配端口）。无 Vite/dev/preview/canary 服务。禁止复用 M0 的4445、M1的4446或其 `.app`。
- 独立 Cargo target/构建产物目录；协调方构建时串行使用共享 `dist`。本目录运行器只消费已构建的 `.app`，不会触发 build、重写 `dist` 或抢占原生 Cargo 工作。
- 一并保存构建命令/日志、源版本或完整变更hash、构建当时的 `package-lock.json`/`Cargo.lock` hash。test feature 构建不能用作发布包体积/安装证据。

协调构建命令示例（由拥有共享构建目录的一方在约定时段执行；本轮没有执行）：

```sh
CARGO_TARGET_DIR=/private/tmp/fast-file-acceptance-target npm run tauri -- build --debug --bundles app --features native-test --config tests/acceptance/tauri.acceptance.conf.json
```

此命令继承生产 `npm run build`，会重建共享 `dist`。不能和预检/其他chat的构建同时跑；若需另一套frontendDist，由协调方提供完整构建配置后再使用。本目录没有新建构建脚本或调整全局Vite。

协调交付后，生成独立真文件集，将打印的manifest路径用于同一轮各phase：

```sh
node tests/acceptance/generate-fixtures.mjs
export FAST_FILE_ACCEPTANCE_APP='/private/tmp/fast-file-acceptance-target/debug/bundle/macos/Fast File Acceptance.app/Contents/MacOS/fast-file'
export FAST_FILE_ACCEPTANCE_MANIFEST='/实际生成目录/manifest.json'
export FAST_FILE_ACCEPTANCE_RESULTS='/private/tmp/fast-file-acceptance-evidence'
export FAST_FILE_ACCEPTANCE_PORT=4457
FAST_FILE_ACCEPTANCE_PHASE=md node tests/acceptance/run-native.mjs
FAST_FILE_ACCEPTANCE_PHASE=formats node tests/acceptance/run-native.mjs
FAST_FILE_ACCEPTANCE_PHASE=session-create node tests/acceptance/run-native.mjs
FAST_FILE_ACCEPTANCE_PHASE=session-restore node tests/acceptance/run-native.mjs
```

每个phase独立启动和释放测试应用。运行器校验 `.app` 的bundle标识与路径；spec还拒绝预检页面，检查真实Tauri入口。md/formats会通过UI关闭这个专用验收应用中的既有条目。session两阶段必须使用同一fixture、结果目录和应用标识；不可重生成manifest后直接运行restore。

N01–N22只覆盖其实际执行的子场景。原生文件登记入口复用已有 `native_test_register`，会走真实Broker和产品拖放事件，但**不能证明系统选择器或OS拖放UI已测**。scrollTop定位探针也不证明真实触控板/滚动条输入。每个case输出 `case-pass/fail`，始终保留 `fullAcVerdict=pending-all-required-subcases`。`reading` 已在settings白名单，root的证据计划已接入N21/N22。

普通phase的WDIO teardown会终止测试进程。session-create/restore明确调用已有native-test request-close，经过产品正常关闭gate并等待端口消失；root的create已有正常退出phase-pass，restore的高度每次减少32px是已确认待修复产品问题。系统菜单退出仍按root CUA实际操作另记。HTML用例验证真实frame挂载、产品大纲及跨格式位置反馈，不能通过父页面读srcdoc证明opaque文档的CSS/字体/像素位置。独立几何/截图证据与native一致性断言分层保留，不放宽sandbox。

## 输入与证据

生成器只写新建临时目录，manifest包含ID/相对路径/字节/hash/生成法/许可/预期。涵盖三份独立长MD、重复标题/大纲、长源行/空/错误编码、合法图片、同名/符号链接、嵌套CSS图片字体、HTML主动内容、20个混合文档、200页约10MiB/扫描/加密/坏/1001页PDF和24图表矩阵。PDF复用 `tests/pdf/samples.ts`；不复制产品实现。嵌套CSS引入的字体保留原始Liberation许可。

可选CJK fixture仅在现有 `public/samples/cjk.pdf` 存在时复制；缺失不会伪造CMap证据。资源越界/竞态/超累计预算、延迟加载、MD精确容量及性能标准样本仍见覆盖差额，不声称已全部生成。

下一轮收到fresh生产候选静态目录后，可只读审计：

```sh
node tests/acceptance/audit-release.mjs /实际候选/dist /实际构建/package-lock.json
```

检查文件/hash/清单/依赖图、测试与preflight入口排除、PDF/runner/许可类别。它不构建、不打开应用，也不把静态通过升格为离线安装、最终二进制测试插件排除或性能通过。每条人工执行结果使用 `evidence-template.json`，保留实际/预期/环境/样本/问题ID。总覆盖以 `coverage.mjs` 和实施文档49行表为准。

## 第二次小交付新增入口

性能与正式release/测试feature边界、CUA观测契约、非UI进程watcher、coalition RSS、20样本统计及安装包测量见 [performance/README.md](./performance/README.md)。Swift AX UI草稿已停用归档，正式release所有UI动作只由root CUA执行。

原生功能新增phase：`diagrams`（N12–15：24矩阵/别名与错误/适窗键盘/CmdW/>20lazy与切换）、`boundaries`（N16–18：真实原生资源边界/错误/精确容量）、`theme`（N19，专用窗口native light/dark/system，图表覆盖）、`session-corrupt`（N20，损坏/schema/半写入三次独立启动）。这些phase的实际执行证据按run/版本索引于evidence；本chat仅准备/导入，root负责native执行。

专用acceptance配置已加入既有native-test focus能力；每case前必须置前并观测visible/focused，避免后台WK暂停造成假超时。`session-state.mjs`只在专用test app停止后准备其会话损坏输入；按运行器的同一个results目录保存expected，逐种运行session-corrupt后恢复原会话，不能操作生产identifier。新生成的fixture manifest才包含新增64图/别名/资源/容量样本，旧manifest不可直接运行新phase。

49条真实状态快照为 `evidence/status-current.json`，由 `node tests/acceptance/status.mjs` 生成；组件历史通过、review关闭、协调报告的M6 smoke与M7独立未执行分开记录。

当前checkpoint04已闭环AC09/12/27：69009实际800×560/长中文名/拖divider/两侧滚动/overlayEscape，受限reader进程链启动读取三格式及辅助资产；不称全OS断网。原用户session已经恢复，禁止再触碰。appearance phase expected[30]已由root实际完成run9b197835…/phase-pass1，完整归档13原始输出+3receipt；v5 native-test不同于69009正式二进制。输入/许可/生产权限未改。

本轮已冻结，最终证据/源码文件hash清单见 `evidence/delivery-freeze.json`。所有native实例由root确认已结束、用户session已恢复且未触碰；本chat不再扩展用例或执行GUI/build/native。AC35/36/49必要RSS/无增长条件failed，当前69009计时20系列和真实scroll长任务仍未测，不能沿用旧5c3c6a160times。
