# RV02-PREVIEW-001 预览 worker 所有权与性能修复

日期：2026-12-01（Asia/Shanghai）。生产五文件已冻结；root 已独立核验并在 review-preview-performance.md 关闭本项代码缺陷与已复现诊断差额。此报告仅记录浏览器诊断，不继承为最终安装 WKWebView、RSS 或包体门槛通过。

## 修复与所有权

原 `createTextLinePreview()` 为每个 revision 创建 FormatterClient，旧 adapter 的 abort/dispose 会终止已经空闲的 worker。现在 `createTextProductRendererFactory` 持有一个客户端；它仍延迟到首次格式化才创建真实 Worker，没有全局缓存。`TextPreviewFactory` 保留 callable 签名并新增可选 `claimHost():void`、`dispose():void|Promise<void>`：产品工厂拒绝被第二个 Host 认领，Host.clear/文档与语言切换保留空闲 worker，最终 Host.dispose 幂等地释放 factory 服务一次。普通无 hook 的测试工厂仍兼容。

`createTextLinePreview({formatter?:Pick<FormatterClient,'format'>})` 接受借入客户端。每个 adapter 独立持有 formatTask AbortController；run 取消或 adapter.dispose 只中止该任务，不 dispose 借入客户端。已完成请求的 abort 监听由原 FormatterClient 解除，所以旧 adapter 释放不杀暖 worker；活跃取消、超时或 supersession 仍由原客户端真正 terminate，之后新请求重建。独立无参数 adapter 保留自己客户端的释放责任。factory 的异步模块加载前后均检查其寿命，dispose 后不允许晚加载创建服务。

200ms 防抖、最新待处理任务、完整四字段 stamp、正文提交前后校验、源文 CAS 与只读预览搜索维持原行为。未修改 formatter/client.ts、Controller、EditingRuntime、原生、package 或 release 脚本。

## 剩余瓶颈与小范围引擎优化

单独复用后，WebKit Python P95 从682ms降到336ms，JS/JSX仍为528ms（Chromium580.5/565.9ms）。真实 Worker 的独立阶段记录 `stage-profile.json` 证明仅一个 Worker ID跨revision/语言复用：Babel对同一合法100KiB注释密集样本本身约315–356ms，回复后实际挂载约2–3ms；加200ms防抖必然越过500ms。没有把这一失败差额隐藏成成功。

按root新增授权，`src/formatters/engine.ts` 仅对JS/JSX优先使用锁定 Prettier 3.10.1 内置 `prettier/plugins/acorn`，同一 estree printer和原缩进/引号/行宽/分号/换行/禁止嵌入语言格式化配置。Acorn发生带loc的SyntaxError时回退原Babel；不吞打印或引擎错误。Babel仍支持装饰器、Flow、do proposal等原能力；两种解析均拒绝的语法错误继续返回SYNTAX。未替换Prettier版本、未新增依赖、未做newline/空白预处理或输入近似缓存，也不执行作者模块。

单元/真实worker用例对照标准module/import attributes/top-level await、ES2023+、private fields、optional chaining、regex、template/tagged template、unicode/bigint、shebang、注释、prettier-ignore、真实嵌套JSX、Babel特殊语法回退和无效输入；输出与锁定旧Babel逐字节相同并幂等。两个canonical大样本的完整102400字节也逐字节对照旧Babel，测试副本在tests/search/fixtures/performance，硬断言1000行与原输入哈希，不依赖可清理的外部临时目录。

Acorn插件实际构建为151556字节离线chunk。`parser-offline-assets.json` 记录acorn/babel/estree/format.worker哈希；现有offline-assets.mjs遍历所有输出并校验哈希，worker动态块没有豁免。root已补scripts/licenses.mjs以纳入Prettier的THIRD-PARTY-NOTICES.md并核验原文含acorn-jsx许可证；本线程未改其脚本。正式build/最终包体仍由root统一验收。

## 20次事务最终重测

使用实际 built preview fixture、BufferStore/EditorHost/TextPreviewHost，每类型先完成一次reset再做20次全量源文事务；计时从事务前performance.now至该revision的ready事件，**包含200ms防抖，不将额外settled RAF计入终点**。P95沿用原脚本20样本的第19个排序值。每次校验提交revision与当前buffer一致、同一EditorView保留。

canonical目录为 `tests/acceptance-02/.tmp/fixtures-html-v2-20261201`，12类均精确100KiB/1000行。HTML SHA-256为 `201c5c1b7d62697e008660b6bae20774a360777796949d2bb43b77ada937f2ac`，其余11类与root修前输入逐字节相同。旧HTML padding样本未提交和旧所有诊断完整保留，没有用渲染限制豁免绕过样本。

| 类型 | Chromium 修前 → 仅复用 → 最终 P95 ms | WebKit 修前 → 仅复用 → 最终 P95 ms |
| --- | --- | --- |
| md | 261.7 → 247.8 → 249.1 | 276.0 → 276.0 → 268.0 |
| html | —（原样本未提交） → 267.6 → 262.6 | —（原样本未提交） → 270.0 → 269.0 |
| txt | 211.5 → 214.1 → 213.5 | 213.0 → 215.0 → 215.0 |
| json | 212.3 → 218.9 → 218.2 | 229.0 → 221.0 → 221.0 |
| xml | 226.2 → 219.2 → 216.7 | 232.0 → 222.0 → 221.0 |
| js | 586.8 → 580.5 → 214.2 | 550.0 → 528.0 → 218.0 |
| jsx | 592.4 → 565.9 → 222.0 | 556.0 → 528.0 → 213.0 |
| ts | 269.4 → 225.7 → 223.6 | 281.0 → 232.0 → 216.0 |
| tsx | 271.2 → 226.4 → 220.3 | 283.0 → 229.0 → 216.0 |
| css | 248.2 → 226.0 → 219.0 | 235.0 → 223.0 → 215.0 |
| py | 339.4 → 313.2 → 293.7 | 682.0 → 336.0 → 317.0 |
| go | 228.3 → 220.1 → 210.0 | 251.0 → 226.0 → 210.0 |

24组共480/480次当前revision提交、同一EditorView保留、24组P95均≤500ms。最终最大P95为WebKit Python317ms。Markdown每次仍带fixture未提供图片资源服务的原resource诊断（40/480次），已保留每条诊断原文；不能将此诊断实验称为完整Markdown资源验收。HTML和全部代码/文本类型最终样本无diagnostics。

原始root数据、仅复用仍失败的数据、第一轮Acorn结果及最终重测分别保存在 `root-before-preview-timing.json`、`preview-timing-reuse-only.json`、`preview-timing-acorn-initial.json`、`preview-timing-final.json`；比较摘要为 `timing-comparison.json`。没有覆盖原始 test-results/0.2-validation/preview-timing.json。新runner默认输出唯一时间戳的test-results目录，归档仅由本次报告收尾复制，后续运行不会自动覆盖历史作者证据。

root独立最终160/160（HTML/JS/JSX/Python×两浏览器×20）无diagnostics；Chromium P95为264.4/211.7/222.4/312.4ms、WebKit268/213/214/320ms，源码前后changed=[]，见root自己的review-preview-performance.md与final-independent-timing.json。本报告不覆盖其独立审查文件。

## 最终回归与真实worker验证

全部作者证据在 `tests/search/evidence/rv02-preview-001/`。

| 检查 | 结果 | 证据 |
| --- | --- | --- |
| 搜索/Host/factory生命周期与JS parser单元 | 34通过 | search-unit-final.txt |
| 原formatter/client回归 | 35通过 | formatter-unit-final.txt |
| 原typed preview Host回归 | 8通过 | preview-unit-final.txt |
| 真实worker复用/取消/超时及parser输出对照 | Chromium4 + WebKit4，共8通过 | worker-browser-final.txt |
| parser真实worker附加复跑与证据输出 | Chromium1 + WebKit1，共2通过 | parser-browser-final.txt |
| 原typed preview实际SourceViewport/全部离线语言 | Chromium4 + WebKit4，共8通过 | preview-browser-final.txt |
| 原搜索/HTML隔离高亮/版式 | Chromium8 + WebKit8，共16通过 | search-browser-final.txt |
| 全仓typecheck | 通过 | typecheck-final.txt |
| 全仓源码lint（仅排除生成test-results） | 通过 | lint-final.txt |

真实worker记录：5个revision只创建一个worker，空闲旧task signal abort/adapter dispose后它不terminate；200ms防抖内取消不post新消息；文档与语言切换继续用同一worker。实际post格式化消息后立即取消则terminate旧worker，旧任务0次新提交，新文档只能由新worker提交；最终Host.dispose两次后所有worker各terminate一次、live=0。另用同步死循环真实worker验证3秒deadline物理terminate，主线程仍持续tick。结果JSON在real-worker-observations目录，不使用mock worker替代浏览器证据。

root另对两个真实Host独立验证worker隔离：A四revision只复用A，B没有请求污染；A clear保留空闲worker，A dispose只终止A，B仍可update，B最终dispose后live0。详见root的review-preview-performance-attachments/isolation.json。root同时已独立对最终engine复验40项parser对照（有效输出逐字节相同，非法输入拒绝）。

## 冻结指纹与复跑

生产聚合SHA-256：`af310ef3983ee914df5c8ac9f2a330f6961fde20aad8596b0c98e2244ea17e79`。逐文件如下；client.ts列入指纹用于证明未改原客户端的实际取消机制。

| 文件 | SHA-256 |
| --- | --- |
| `src/app/text-product-renderers.ts` | `73ba3dae24d1a287a7bf48710a2025aa35c15846b059a23056d94881044e8d94` |
| `src/app/text-preview-host.ts` | `59c6f119e906840669287d4747c9c918eb72b18cba3f30c25e137971f08f4669` |
| `src/renderers/contracts.ts` | `dca117a905424d10407f75dde774c0144e78a2ce0147f72523e64ab989e658cb` |
| `src/renderers/text-preview.ts` | `f850b47a25e1ec20ee9104f8cd759ca56c1d0b508835a69bab41e7cfd43e96a1` |
| `src/formatters/engine.ts` | `dba359bb73843cb074201ddc138b6b9cf568b062681709cbb69dde35cd01fe17` |
| `src/formatters/client.ts` | `288819e5db08b9ce12d26a7da49db26ce7a0964e7f59e6e8383606dc0aa3407f` |

`before-source-fingerprint.json` 为修前冻结；`after-production-fingerprint.json` 为修后冻结。候选release采用后生产代码不再修改。无commit/push/rebase或撤销他人工作。

复跑命令：

```sh
npx vitest run --config tests/search/vitest.config.ts
npx vitest run tests/formatters/client.test.ts tests/formatters/formatters.test.ts
npx vitest run --config tests/preview/vitest.config.ts
npx vite build --config tests/search/preview-worker-build.config.ts
npx playwright test --config tests/search/preview-worker.playwright.config.ts
npx playwright test --config tests/search/playwright.config.ts
npx playwright test --config tests/search/preview-reuse-regression.config.ts
npm run typecheck
npx eslint src tests '*.config.ts' --ignore-pattern '**/test-results/**'
```

性能runner `tests/search/preview-timing.mjs` 支持PREVIEW_TIMING_BASE_URL、PREVIEW_TIMING_FIXTURE_DIR和PREVIEW_TIMING_OUTPUT；本次最终built目录 `/tmp/fast-file-rv02-preview-001-acorn-built`、隔离端口1495，worker fixture端口1497 strict/reuse=false，typed回归保留原离线白名单1463。不要复用root的1499服务或删除他方端口进程。

本实验未运行最终安装WKWebView、物理输入/IME、RSS/coalition或最终包体门槛，浏览器诊断P95合格不关闭这些AC。原源码CAS、cancel超时释放、HTML隔离与F02-13版式不因提速放宽。


## 最终阶段分解补记

最终实际worker阶段复测（每语言5次，作为分解诊断，不替代上面20次P95）已归档stage-profile-final.json。同一worker ID=1跨JS/JSX/TS/Python复用。

| 引擎/类型 | worker内部中位ms | ready总耗时中位ms | worker回复后到ready中位ms |
| --- | --- | --- | --- |
| chromium/js | 4.5 | 211.5 | 2.0 |
| chromium/jsx | 3.2 | 209.7 | 1.7 |
| chromium/ts | 4.6 | 210.8 | 1.7 |
| chromium/py | 80.1 | 287.4 | 2.2 |
| webkit/js | 4.0 | 212.0 | 3.0 |
| webkit/jsx | 4.0 | 211.0 | 3.0 |
| webkit/ts | 5.0 | 212.0 | 3.0 |
| webkit/py | 93.0 | 299.0 | 3.0 |
