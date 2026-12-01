# M4 PDF 独立功能审查

审查日期：2026-11-30，13:57–14:01（Asia/Shanghai）。结论：**确认 1 个 P2 问题（M4-F01），待修复后复查**。现有 24 个 PDF 逻辑测试、4 个 transport 测试、开发/生产各 10 个浏览器用例均独立通过；补充旋转目标复现两浏览器均失败。

本轮 PDF 审查在项目内仅新增本报告，未修改源码、依赖、配置、工程测试或其他记录。临时功能复现位于 `/tmp/fast-file-review-m4/`，复用既有 PDF fixture 和样本；未操作或消息其他 chat，未 push。

## 可行动发现

### M4-F01 · P2 · 旋转页的 FitH 目标遗漏横向定位，跳转后指定目标仍在屏外

- **位置**：`src/renderers/pdf/adapter.ts:238`。`DestinationResolver` 对 FitH/FitBH 生成 `{ x: null, y: 指定值 }`，`destinationPoint` 已按 viewport 转换得到 CSS x/y，但 adapter 仅在原始 PDF `target.x !== null` 时设置 scrollLeft。旋转 90°/270° 后，指定的 PDF y 正对应 CSS 横向坐标，该条件遗漏了必须发生的横向滚动。
- **对应规格 / AC**：实施设计 05 §3 要求常用目的地使用真实 viewport 的旋转坐标转换；product §4.1 要求文档内部目标定位；AC-15，涉及缩放后的 AC-13。
- **最小调用顺序**：打开现有 `tests/pdf/fixture.html` 的 range 样本 → `pdfTest.zoom(2)` → 将阅读区 scrollLeft 置 0 → `pdfTest.navigate({ kind: 'pdf', page: 10, x: null, y: 732 })`。现有第 10 页为 `/MediaBox [0 0 612 792] /Rotate 90`；该 target 是 `[9, { name: 'FitH' }, 732]` 经现有 resolver 得到的合法表示。
- **预期**：保留读者缩放设置，并通过旋转后坐标使指定位置进入阅读视区。此页在 200% 下，PDF y=732 转换为横向约 1952 CSS px，需要横向滚动；合法的滚动范围足以使目标可见。
- **实际**：页码确实变成 10，但 scrollLeft 保持 0；两个浏览器都得到目标屏幕 x=1968，而阅读视区右缘为 1280，目标和附近文本仍在屏外。不是原生外链路由、shell 或不可达边界问题。

| Chromium / WebKit 的相同观察 | 结果 |
| --- | --- |
| 原目标 `{ x: null, y: 732 }` | scrollLeft=0，最大 scrollLeft=864；目标屏幕 x=1968，视区右缘=1280。 |
| 等价坐标对照 `{ x: 0, y: 732 }` | scrollLeft=864；目标屏幕 x=1104，已进入同一视区。 |

对于此页，viewport 左上原点的 PDF x 就是 0，因此两种输入的 `destinationPoint` 相同；实际差异仅来自 238 行对原始 x 是否为 null 的判断。临时测试的 `destinationX <= viewportRight` 断言在 Chromium/WebKit 均得到 1968 > 1280；加入等价坐标对照后重跑，两浏览器结果一致。

关键复现步骤可在已有 fixture 中直接执行：

```js
await window.pdfTest.zoom(2);
document.querySelector('.ff-pdf-scroll').scrollLeft = 0;
await window.pdfTest.navigate({ kind: 'pdf', page: 10, x: null, y: 732 });
// 此时目标仍在右侧屏外。
await window.pdfTest.navigate({ kind: 'pdf', page: 10, x: 0, y: 732 });
// 等价 PDF 坐标对照可将目标带入视区。
```

修复应根据旋转后的 viewport 轴应用指定目的地，不能用原始 PDF x 是否为 null 决定 CSS 水平轴是否需要定位。现有旋转用例验证了文字框位于页面边界内，但没有验证带 null 轴的旋转目的地进入阅读视区。

## 审查范围与证据

阅读 product 的 PDF、位置恢复、大纲与资源释放规则、AC-13–15/20/22/32/36、实施设计 05，以及 `src/renderers/pdf/**`、`tests/pdf/**` 和移交的 `tests/unit/range-transport.test.ts`。核查了：

- PageIndex 混合尺寸与旋转尺寸修正、页内比例、适宽/固定缩放、页码校验及短末页尾部空间。
- 可见页加前后各最多两页的保留窗口、单槽渲染/文本/链接调度、canvas 像素/DPR/单边预算、离屏取消和回收。
- 文本层选择与坐标、原生书签树、重复/无效目标、命名目标缓存、内部导航和已注入外链意图。
- 有布局的隐藏 staging、反复及重叠 restore、用户意图版本、渐进尺寸读取、prepare/mount 取消和超时。
- 授权范围读取、借用 lease 所有权、迟到结果、销毁任务/专属 worker/Blob/监听/canvas。原生外链路由及完整 shell 的后续接入未列为 PDF 模块缺陷。

除 M4-F01 外，本轮未确认其他可行动 P1/P2；这不是完整 PDF 产品验收结论。

| 实际命令 | 结果 |
| --- | --- |
| `./node_modules/.bin/vitest run --config tests/pdf/vitest.config.ts` | 5 文件、24/24 通过；13:57:16 开始，314 ms。 |
| `./node_modules/.bin/vitest run tests/unit/range-transport.test.ts` | 1 文件、4/4 通过，317 ms。 |
| `./node_modules/.bin/tsc --project tests/pdf/tsconfig.json --noEmit --pretty false` | 退出码 0，无诊断。 |
| `./node_modules/.bin/playwright test --config tests/pdf/playwright.config.ts` | Chromium/WebKit 各 5 项，10/10 通过，7.6 s。 |
| `./node_modules/.bin/vite build --config tests/pdf/build.config.ts` | 退出码 0，Safari 16 目标构建成功，产物在 `/tmp/fast-file-m4-dist`；这是独立测试构建。 |
| `PDF_TEST_PREVIEW=1 ./node_modules/.bin/playwright test --config tests/pdf/playwright.config.ts` | 刚生成的生产构建中，两浏览器共 10/10 通过，8.4 s。 |
| `./node_modules/.bin/playwright test -c /tmp/fast-file-review-m4/playwright.config.mjs` | 两浏览器旋转目标可见性断言均失败；原复现与加入等价坐标对照的重跑均确认 M4-F01。 |

浏览器测试经命令授权启动本地 fixture。环境为 Node v26.13.1、Vitest 4.1.12、Playwright 1.65.1、darwin-arm64。现有浏览器用例实际覆盖了 200 页约 10 MiB 样本、首屏 range/IPC 大小、隐藏 staging、文本拖选、跳到 150 页后的旧 canvas 回收、缩放和尺寸变化、内部/外链输入、扫描/加密/损坏/超限、取消及 worker/Blob/canvas 释放。

## 未验证部分

未执行真实 Tauri WKWebView、binary IPC、原生权限、系统浏览器打开或系统剪贴板验收。大纲折叠祖先高亮和多文档会话恢复由应用集成验证；这里只核查 PDF 输出/读取位置和相关接口。

未测 20 个混合文档三轮切换的进程 RSS、真实 100 MiB/1000 页压力、P95 首屏、CJK/CMap/JPX/WASM 产品接入及发布包断网行为。分块请求、canvas 保留窗口和清零断言不等于证明整个 PDF.js 内存满足预算；Playwright WebKit 也不能替代产品 WKWebView。M0 预检历史结果不作为本轮独立执行证据。

## 审查版本

结束时 HEAD 为 `e2515a8a64ad50eeb85c690d3fa34a7ec7169bb5`；并行开发下以实际文件哈希标识本轮内容。以下实现和 PDF 测试的审查起止 SHA-256 一致。

报告写入后的哈希复核观察到 `tests/pdf/fixture.ts` 被并行修改为 `0f307e1f9b33276a285ba7ece57e04aeeb3450f2c323594d727af2feebc75824`；本报告的运行证据对应下表的 `58b5f...` 版本，不将变更后的 fixture 计作已测。此时 adapter、reader.spec 和其余所列文件哈希仍与本轮一致。

```text
9957daf27321d4db2c801f652cfd6cf0e39c8d0b76fc5df0fd0e4d472ad77789  src/renderers/pdf/adapter.ts
6215c8c15b1ebe9ad867b5a36801fdb725b98c6d714e0199451a90ab8839a5a3  src/renderers/pdf/authorized-source.ts
059de8c0a72c8b81ea4af60058127a4774c1eb59f36c5ce2074ec26412c12108  src/renderers/pdf/outline.ts
2499abe16e6c81845e21651db9f05c4db6ed40cc1120812f66fd55c0c3b9c33a  src/renderers/pdf/page-scheduler.ts
1f2ba79c60f92d3c31053a2b6f629cc8b41f106b7d76c0d9121f70462e535ca4  src/renderers/pdf/pdf.css
cf1e8903da5dc3d8a3d9f340a068d72b3068a9e250a493c9fec308157a579d94  src/renderers/pdf/probe.ts
73745b8412de548270f2105783d95488b00ef394b382265e07e94c8843630b29  src/renderers/pdf/range-transport.ts
74565bb8f16a1dc9374bcf332b7826581108befe28d4dadcfd7deae82da18794  src/renderers/pdf/task-lifetime.ts
35205dd1d42d7bfdfa7053fff01140c48313c1cbe0ebebc35f7eeaeee555c618  src/renderers/pdf/worker-policy.ts
5d9d6d319cc2a3a113150b7c79c1e40c49787e8ff3e451e73f8df9e212de0cc4  tests/pdf/build.config.ts
1276923498f88728531431585529f94f70ed106f726bce15d0ac7865f89e4793  tests/pdf/fixture.html
58b5f01159649adfb422c95aeb36d09f0b9d9f44a80b91cbf593951405d6b186  tests/pdf/fixture.ts
c88faa58a3cc488336eb40f77394ae3c7f220c3705146e3213d021af21a07249  tests/pdf/lifecycle.test.ts
6040533ece745f579de43fa63c62df2ec573dd63150776c9a906ac9231de964c  tests/pdf/outline.test.ts
27b0fc03af672bc11ebfbadbbcf2684d85e995d18869f0e57c767a7951e8301d  tests/pdf/playwright.config.ts
920ef72e32838506229f7784b90683191924ae1262fe5cca3aa54e45d0cd2472  tests/pdf/reader.spec.ts
e5eef134478a7400c1298ae51de13111b622afac5d63cbfa7db29c48a53d0878  tests/pdf/samples.ts
687cb98fc96fef5bc9a0bbbf62e6302715795bd034cdc896c9fd569c2ed7ab58  tests/pdf/scheduler.test.ts
fd07d0b0c3187a3c7703e708ec759d2f564d8acd4d818c277ff283ebd7adb8e6  tests/pdf/source.test.ts
b2a2fec093fcd73593beb2c7feb1bbd02268825c975c4f10d2c50462a0a52810  tests/pdf/task-lifetime.test.ts
712dd22e5978281d4db8cf3e466041a2cc6e6ec1c07a95f984b38660b0f4c714  tests/pdf/tsconfig.json
8e48efb15c75126241802773d8fbab591b467e373e3f648c930a8c7afbead59b  tests/pdf/vitest.config.ts
b9f8dbc5e4cb3e3619aaab3ea28dd92d79ce0fc58de93b871de25dd91b64f7e5  tests/unit/range-transport.test.ts
```

规格及最终临时复现 SHA-256：

```text
d6396e1640b953c951d08591e338f0690d5b2f189551c51dda70a5e6d8fb97bc  docs/specs/0.1/product.md
8c1d36e60fe8eb792bf29ad892ae382ff0e15cd7dee3676a0df16aba6de4d4a3  docs/specs/0.1/acceptance.md
cb2159e14a54fc7f97fef52c367b7415c959de2b26e5c5260efbe1633a4fb0a8  docs/0.1/implementation/05-pdf-and-html.md
19ea33a71f2ac3996a220def94b704b192d2b8ae41ff23b0bdc195460614609e  /tmp/fast-file-review-m4/coordinates.spec.mjs
eb50b59d335b733fdbb57fce93c8b08df93dd646ddcf95c9cb552c20778440c5  /tmp/fast-file-review-m4/playwright.config.mjs
```

## 独立复查 R1 · 2026-11-30 14:12–14:15（Asia/Shanghai）

**当前状态：M4-F01 已关闭。** 本次复用了未修改的原始坐标复现，核查矩阵轴选择、90°/270°、null 轴与缩放横向位置回归，未确认其他可行动 P1/P2。上文保留初审历史证据；本次在项目内仅追加本节，未修改实现、依赖、配置、测试或其他报告。

### 原始问题关闭依据

审查 `outline.ts:97–100` 和 `adapter.ts:236–240`：新增 `destinationHorizontalCoordinate` 根据 viewport 仿射矩阵中 PDF x/y 对屏幕 x 的分量，判断哪个已指定 PDF 轴需要驱动水平定位。90°/270° 的 PDF y-only 目标现在会应用转换后的横坐标；不指定屏幕横轴的目标返回 null，adapter 保留原 scrollLeft。

原始 `/tmp/fast-file-review-m4/coordinates.spec.mjs` 和 config 均未修改，哈希与初审一致；原始 range 样本第 10 页仍使用 `/Rotate 90`、相同 MediaBox 和默认内容。复查运行 **2/2 通过**，两个浏览器均得到：

| Chromium / WebKit 的相同结果 | 原始 `{ x: null, y: 732 }` | 显式 `{ x: 0, y: 732 }` 对照 |
| --- | --- | --- |
| scrollLeft / 最大值 | 864 / 864 | 864 / 864 |
| 目标屏幕 x / 视区 | 1104 / [0,1280] | 1104 / [0,1280] |
| 阅读状态 | page=10、pageRatio=0、固定 200% | 相同坐标位置 |

初审的目标 x=1968 超出视区问题已消除，原目标与等价坐标对照一致，不依赖 native 外链或 shell 接入。

### 回归核查

- 逻辑测试检查 0°/90°/180°/270° 的真实形式仿射矩阵：FitH/FitBH 和 FitV 的指定 PDF 轴正确映射到屏幕横轴；两个 PDF 轴均为 null 时不设置横向位置。对照数值与矩阵转换一致。
- 浏览器用例分别使用原 90° 样本（PDF y=732）和新增的独立 270° 样本（PDF y=60），在 200% 下确认目标实际进入视区，且页码/页内位置/缩放正确。
- 两个旋转样本均验证 PDF x-only、y=null 的目标不重置已有的水平阅读位置，避免通过“所有目的地一律写 scrollLeft”修复原问题而引入回归。
- 审查 `adapter.ts:245–255` 的缩放修正：在改尺寸前记录视区中心对应的页内横坐标，重排后恢复，超出可达范围时由滚动容器钳制。浏览器验证 200%→175%→200% 的页内水平坐标保持、转为适宽后 scrollLeft=0，以及 pageRatio 保持。
- `capture`/`restore` 仍只有 kind/page/pageRatio/zoom 字段；新增浏览器断言验证字段未扩展。已有隐藏 staging、混合尺寸、文本选择、旧 canvas 回收、书签/链接、重叠恢复及取消释放用例全部通过。

### R1 实际执行证据

| 命令 | 结果 |
| --- | --- |
| `./node_modules/.bin/vitest run --config tests/pdf/vitest.config.ts` | 5 个文件、25/25 通过；14:12:47 开始，335 ms。 |
| `./node_modules/.bin/vitest run tests/unit/range-transport.test.ts` | 4/4 通过，348 ms。 |
| `./node_modules/.bin/playwright test -c /tmp/fast-file-review-m4/playwright.config.mjs` | 原始复现两浏览器 2/2 通过，1.6 s；数值见上表。 |
| `./node_modules/.bin/playwright test --config tests/pdf/playwright.config.ts` | 开发模式两浏览器各 7 项，14/14 通过，9.1 s。 |
| `./node_modules/.bin/vite build --config tests/pdf/build.config.ts` | 当前版本 Safari 16 目标独立构建成功，产物在 `/tmp/fast-file-m4-dist`。 |
| `PDF_TEST_PREVIEW=1 ./node_modules/.bin/playwright test --config tests/pdf/playwright.config.ts` | 刚生成的生产构建中 14/14 通过，10.1 s。 |
| `./node_modules/.bin/tsc --project tests/pdf/tsconfig.json --noEmit --pretty false` | 退出码 0，无诊断。 |
| `npm run typecheck` | 退出码 0，无诊断。 |
| `./node_modules/.bin/eslint src/renderers/pdf tests/pdf` | 退出码 0，无诊断。 |

关闭结论仅针对本问题和已核查回归。真实 WKWebView、native/binary IPC、系统复制/外链、RSS、100 MiB/1000 页压力及性能预算等初审未验证范围继续有效，没有据此宣布完整产品通过。

### R1 文件版本

本轮开始与结束时，PDF 范围源码和测试哈希一致。相对初审变更的六个文件如下；其余 PDF 源码、transport 测试与测试配置保持初审版本。原始临时复现哈希再次核对一致。

```text
f9c10daeca87bce2cc6693690fd5c359863d25fb810779be23e9b5d02ebbcc7f  src/renderers/pdf/adapter.ts
1fcc154494f80bfbc7036fff980e5c405a7d02d70866f6ef6cc5b626889d26b7  src/renderers/pdf/outline.ts
177adefcec48822e3f23a3cd25131202016d4b9fd4ff37262ad99b1d02087ae1  tests/pdf/fixture.ts
a0fd0e37b24b3abeb9272d99ab6da8a6d37b802f8cf4012ce5ca2948bae480b3  tests/pdf/outline.test.ts
d76d68f97f1d8ae3fad65b593414a84ca69dd41d5b504d5079059ec4d659bc6d  tests/pdf/reader.spec.ts
5d56f7a4617c25e8f7a753875a7cf569a78d6a646e75a1b48d8f681d492ac733  tests/pdf/samples.ts
19ea33a71f2ac3996a220def94b704b192d2b8ae41ff23b0bdc195460614609e  /tmp/fast-file-review-m4/coordinates.spec.mjs
eb50b59d335b733fdbb57fce93c8b08df93dd646ddcf95c9cb552c20778440c5  /tmp/fast-file-review-m4/playwright.config.mjs
```

## Terminate 超时 DOM 资源补强独立复查 · 2026-12-01

**所审 PDF 补强通过，未确认新增可行动问题。** 原500ms宽限后的字体／filter清理缺口现有与worker回复独立的本实例finally释放路径；这项结论不证明此前约1.13GB RSS由该分支造成，也不证明新的发布RSS达标。

只读核对冻结的 adapter 与新 dom-resources，以及锁定PDF.js 6.5.438的FontLoader／DOMCanvasFactory／DOMFilterFactory：ownerDocument facade底层仍是原document；原生getter以target为receiver，透传DOM／FontFaceSet方法绑定真实target，createElement也直接调用target，未改全局原型。实际FontFace对象、style、adopted sheet和filter factory按**每次加载的scope**记录，未按documentId、字体名或全局DOM差集删除。FontLoader的push与filtered assignment所用形式均覆盖，过期赋值重读实际集合保留不属于本实例的sheet；关闭scope后拒绝新字体／sheet，迟到style禁用并微任务移除。

`task.promise.then()`捕获局部domResources，先登记公开filterFactory再交给abortable；已关闭scope收到迟到factory立即destroy，不能归入新实例。正常destroy、超时硬终止及独立worker清理抛错均进入finally，后一个清理不受前一个异常阻断。清理不调用Host资源scope或按名称删除其他实例字体。公开factory重复destroy的幂等性已按锁定依赖核对。

实际执行：

| 命令／范围 | 本 reviewer 结果 |
| --- | --- |
| `./node_modules/.bin/vitest run tests/markdown tests/html tests/pdf tests/diagrams` | 合计16文件144/144；包含PDF全部6文件、新dom-resources及生命周期回归。 |
| `./node_modules/.bin/vitest run tests/unit/range-transport.test.ts` | 4/4通过，328ms。 |
| `npm run typecheck` | 退出0，无诊断。 |
| `./node_modules/.bin/playwright test --config tests/pdf/playwright.config.ts --output /private/tmp/fast-file-review-cleanup-pdf` | Chromium/WebKit各8，16/16通过，13.6s。包括真实transfer-function PDF先确认字体／filter存在，再丢弃Terminate并确认它们释放、worker／URL／canvas清理。 |
| `./node_modules/.bin/playwright test --config /private/tmp/fast-file-review-cleanup/playwright.config.mjs` 的两项PDF参数场景 | Chromium/WebKit × 同ID／不同ID，4/4通过；同一命令另含2项HTML／SVG sanitizer检查，合计6/6、5.1s。 |

独立临时PDF oracle使用两份真实adapter及真实PDF.js，未用helper自己输出作唯一正确性：先挂载filtered旧PDF，尝试同ID的1001页候选且实际得到PAGE_LIMIT，逐对象确认旧FontFace和filter仍存在；再分别挂载同ID或不同ID的新PDF。仅丢弃旧worker的Terminate，旧dispose实际经过≥450ms宽限；旧字体／filter消失、新实例对象保持注册／连接，新实例随后能导航第2页，实际canvas暗像素>100且文本层含`Selectable offline text 2`。最终新实例dispose也清掉自己的对象，原baseline保持。两浏览器均无pageerror。这里验证真实adapter对象隔离；未假装该临时双实例替代整个产品Controller失败重载交互。

既有及新增unit另实际覆盖stale stylesheet assignment、同名不同FontFace、关闭后的add／style／factory、清理异常继续、迟到loading结果交回原scope。真实浏览器路径覆盖native方法brand check；旧版无FontFaceSet的完整FontLoader fallback和真实WKWebView仍未测。没有重建生产／共享dist、启动GUI/native、重跑RSS／P95、binary IPC或100MiB/1000页压力。M4-F01保持此前关闭，未扩大其关闭范围。

最终代码／测试版本（与M4冻结交付一致）：

```text
ca7fb8fcfba6aa7b14f2fff201b9e1c388ff8bec3ace24f5c2bc16d894bcb9d7  src/renderers/pdf/adapter.ts
5161777d7ae1104fcdcf8284c7fdc438b72781951074ed6a0292a03901ce8b33  src/renderers/pdf/dom-resources.ts
4cfabb034c7e330ea2392a5cb25212e92a772b16e29cfa64b64f9ab85c2610c0  tests/pdf/dom-resources.test.ts
285fda120e2430df3d5f8581814ed88e6dccc6e5f779d3201f7575045fc8c8d9  tests/pdf/lifecycle.test.ts
40efbf4198b9ca51715571e3f2fd0885dcf1bf527fb6b0c9732da67158686379  tests/pdf/reader.spec.ts
c5319a8f8660470601aedf0d9688a39f7e4ea27d79d8bedef6729163a852d9d0  tests/pdf/fixture.ts
```

临时oracle保留在`/private/tmp/fast-file-review-cleanup/oracles.spec.mjs`，最后加入资源scope复查用例后的hash为`68820197b39f2d4e37f27f98ad0b02c0f8488675629a1da59b04859cfea483ca`；后来只grep执行了scope两项，没有把新增scope算进此前6/6。
