# M2 Markdown 独立功能审查

审查日期：2026-11-30，13:39–13:44（Asia/Shanghai）。结论：**确认 2 个 P2 问题，待 M2 修复后复查**。现有单元测试 24/24、Chromium/WebKit 布局用例 18/18 通过；补充边界复现分别在两个浏览器失败，见下文。

本轮项目内仅新增本报告；未修改源码、依赖、配置、工程测试、review-m1、execution 或其他记录，未创建或消息其他 chat，未 push。临时复现文件仅位于 `/tmp/fast-file-review-m2/`，复用现有 Markdown fixture，无外部资源访问或系统/网络探测。

## 可行动发现

### M2-F01 · P2 · 合法嵌入图片在资源服务校验前被拒绝

- 位置：`src/renderers/markdown/adapter.ts:343`；其调用的 `src/renderers/markdown/services.ts:44–46` 将全部 scheme 引用排除。
- 对应规格：product §4.4 支持嵌入式被动图片；architecture §3 要求 data URL 校验 MIME 和解码后大小。对应 AC-06 的 Markdown 内容支持、AC-28 的资源处理边界。
- 最小调用顺序：本地 canvas 生成一个合法的 1×1 PNG data URL → 文本 `![embedded](data:image/png;base64,...)` → 创建 adapter，**注入**带计数器的 `resources.image` 服务替身（返回该 PNG 的 Blob 租约） → 调用真实 `prepare`（默认 Worker）、`mount` → 等待异步资源处理。
- 预期：将允许参与校验的嵌入图片交给资源服务，验证 MIME/解码容量后取得受控 Blob 租约并显示；无效输入仍降级。资源服务不应在收到输入前就被绕开。
- 实际：parser 保留了该图片及完整 destination，生成一个带内部资源 ID 的 img；但 `isRelativeImageReference(dataURL)` 为 false，adapter 直接发布 `RESOURCE_UNAVAILABLE`。Chromium、WebKit 均得到 `imageServiceCalls = 0`、`imageCount = 1`、`hasSrc = false`。已注入的校验服务没有机会判断该合法图片，后续仅接入 M1 服务无法修复此阻断。
- 证据：一次性 Node 纯组件调用实际 parser/helper/adapter 资源路由得到同样结果；随后真实 Worker + DOM 组件复现也在两个浏览器确认，`expect(imageServiceCalls).toBe(1)` 均收到 0。PNG 由本地 canvas 生成，没有请求外部地址。
- 修复方向：为可校验的嵌入图片提供显式路由，与本地相对资源共同进入受控图片验证；保留 MIME、解码大小、SVG 被动化等要求。仅放宽字符串条件并直接写 src 不足以满足规格。

这项发现针对已有调用链的提前拒绝，不是把尚未完成的原生资源服务当作缺陷。

### M2-F02 · P2 · 高块收起导致浏览器钳制位置后，使用旧映射重新取锚点会跳离原阅读内容

- 位置：`src/renderers/markdown/adapter.ts:255–263`，尤其 259 行在布局已经变化后读取 scrollTop，再用旧 map 生成锚点；240–246 行的 ResizeObserver/load 进入这条路径。
- 对应规格：实施设计 04 §6 要求重测前保持阅读锚点，同步关闭时分别保持两栏；product §4.2 同步规则 5、9；AC-09、AC-42。
- 最小调用顺序：打开现有 `tests/markdown/fixture.html` → 将已有 `.ff-md-diagram` 槽位高度设为 12000 px 并等待测量 → 关闭同步 → `markdownFixture.navigate(4)` 到图表后面的 End 附近 → 在预览栏产生 pointer 意图并等待稳定 → 将同一槽位高度缩为 120 px → 等待现有 ResizeObserver 和 rAF 完成。该高度变化模拟注入图表服务收起图形/切换源码；没有要求实际 M3 引擎参与。
- 预期：保持原阅读内容。此例缩小 11880 px 后，将旧 scrollTop 减去 11880 px 即可合法保持原段落及 End 标题在视口中的偏移，且正好等于新 maxScroll；不存在无法实现的边界定位要求。
- 实际：浏览器先把过大的 scrollTop 钳制到新 maxScroll；259 行又用旧的高图表映射解释这个新数值，把原来位于图表后的段落锚点误认成图表内部。随后恢复到图表附近，End 标题跳到视口下方约 4.3 千 px。

| 浏览器 | 变化前 scrollTop / maxScroll | 变化后 maxScroll | 实际最终 scrollTop | End 标题视口偏移：前 → 后 |
| --- | --- | --- | --- | --- |
| Chromium | 18841 / 18841 | 6961 | 2739 | 126.921875 → 4348.921875 px |
| WebKit | 18855 / 18855 | 6975 | 2745 | 127.6875 → 4357.6875 px |

两个浏览器保存的 preview anchor 均从图表后段落变成 `ff-md-diagram-1vbx2bp-0`；保持位置的 32 px 断言分别得到 **4222 px、4230 px**。现有测试只覆盖延迟图片增高，未覆盖收缩引发的 scrollTop 自动钳制。

可直接在现有 fixture 上复现关键步骤：

```js
const slot = document.querySelector('.ff-md-diagram');
slot.style.height = '12000px';
await window.markdownFixture.settled();
window.markdownFixture.sync(false);
await window.markdownFixture.navigate(4);
document.querySelector('.ff-md-preview').dispatchEvent(
  new PointerEvent('pointerdown', { bubbles: true }));
await window.markdownFixture.settled();
slot.style.height = '120px';
await window.markdownFixture.settled();
```

修复方向：保留与旧几何对应的有效逻辑锚点，区分用户新输入和布局导致的位置钳制，再用新几何恢复。不能把布局已改写的 scrollTop 当成旧几何下的原阅读位置。

## 审查与实际执行证据

阅读了 product、acceptance、architecture、实施设计 04，以及 `src/renderers/markdown/**`、`src/workers/markdown.worker.ts`、`tests/markdown/**`。审查覆盖双向块映射与间隙/头尾、输入接管与同步开关、重复标题/slug/大纲、延迟图片与分栏重排、反复 restore、取消/释放、读取分段、UTF-8/行数/节点容量。图表引擎及原生资源服务按显式注入契约处理，没有把后续实现缺失列为问题。

| 执行项 | 实际结果 |
| --- | --- |
| `./node_modules/.bin/vitest run tests/markdown` | 3 个测试文件、24/24 通过；13:39:56 开始，250 ms。 |
| `./node_modules/.bin/playwright test -c tests/markdown/playwright.config.ts` | Chromium/WebKit 各 9 项，18/18 通过，12.6 s；沙箱禁止本地监听后，经命令授权重跑完成。 |
| Markdown 范围 typecheck，命令如下 | 退出码 0，无诊断。 |
| `npm run typecheck` | 退出码 2：`src/renderers/pdf/adapter.ts:104` 的 isEvalSupported 不属于 DocumentInitParameters；396 行 PageViewport 没有 convertToViewportRectangle。错误位于并行开发的 PDF 范围，本轮未修改，也未计作 M2 发现。 |
| 临时重排复现：`./node_modules/.bin/playwright test -c /tmp/fast-file-review-m2/playwright.config.mjs`（当时仅含重排用例） | 两个浏览器的保持位置断言均失败，数值见 M2-F02。 |
| 临时嵌入 PNG 组件复现：同配置加 `--grep 'embedded PNG'` | 两个浏览器的服务调用次数断言均失败，数值见 M2-F01；首次遇到其他 Vite 进程锁，待其结束后重跑，没有中断其他进程。 |

范围 typecheck 使用与项目相同的主要编译选项，并显式排除并行开发的无关入口：

```sh
./node_modules/.bin/tsc --ignoreConfig --noEmit --target ES2022 --module ESNext --moduleResolution Bundler --lib ES2022,DOM,DOM.Iterable --strict --skipLibCheck --isolatedModules --resolveJsonModule --esModuleInterop --types vite/client,node src/vendor/types.d.ts src/renderers/markdown/*.ts src/workers/markdown.worker.ts tests/markdown/*.ts
```

运行环境：Node v26.13.1、Vitest 4.1.12、Playwright 1.65.1、darwin-arm64。未重跑全仓 88 单元测试，因此该总数仅是 M2 交付记录的历史结果，不作为本轮独立执行证据。

## 未验证部分

未执行真实 Tauri WKWebView 集成，因此不确认目标端滚动条拖动、复制、5 MiB 极长单行/50,000 行布局与性能。应用侧大纲折叠祖先高亮、外壳窄窗协调、多文档会话切换、实际原生资源验证和完整 M3 图表矩阵仍需对应集成验证；本轮仅核查 Markdown 的已有接口与组件行为。Playwright WebKit 不能替代 WKWebView 验收。

## 文件版本

HEAD 为 `70caad9a9cd30dd250372bdedd66ab699513e892`；被审文件当时未跟踪，以下 SHA-256 标识实际审查内容。审查开始与结束重复读取，范围内源码和测试哈希一致。

```text
7d9e1a0af6a7c2aca76e819b83f866a8346f8c9061ace4ca89956bf26d00abde  src/renderers/markdown/adapter.ts
56265d1cb32053f6f4438d0831a4328f890c14c0acd02a460466c6d2faf67b86  src/renderers/markdown/block-map.ts
44d4607f3796cb6d2796011d7e0e329798c97ea0fdf233bd572145e43411c2a3  src/renderers/markdown/index.ts
f73b75b6073a961d6872a05a58a97c49174a5208cc554f656d3e6806c1ee3816  src/renderers/markdown/markdown.css
04655f008f9686cac93f3ccd9ab231b318f3cc215877e26ae1829707d61e106e  src/renderers/markdown/model.ts
5548a52bf6f6594e96de5be1f9dbb4db05b27a9db4ff986fc3c11fefc73d55f1  src/renderers/markdown/parser.ts
0e96655f87b6906fc13b02b100c2945f59573c72008ec35719fcb887cf769664  src/renderers/markdown/safe-html.ts
77ee6e8d95213509963ad4da5fe172b1b366d49aa931f3140fa6f9d80fe0f6cb  src/renderers/markdown/scroll.ts
11428572103fa0793cc4e74b6683ef3a6abdbbab00b9a9ccd20a48ff523802de  src/renderers/markdown/services.ts
559204d47fca3de46ce10fe40337a879275cdd101c362e0c8ad18463855afd0b  src/renderers/markdown/worker-client.ts
ad5531478cf1977bc7f29a6c9c1a93615a01a32965bd1c009371c44a9b079222  src/workers/markdown.worker.ts
186fce3277eb7756a3c090ed7e62e4e4adda8bf0266d3b7e236477adacf36621  tests/markdown/fixture.html
6dd11fc8d11f6d395b74d594e55a85857cacbf85384ab3ec036fcd17207cd431  tests/markdown/fixture.ts
3b7832a81357cd312718366a707c96a624616b51d67c079c7c9bbd6cf35dfa6f  tests/markdown/layout.spec.ts
60a744f6752b63392d363c84f5827ab4a0da170464e0c2ebf87b7f52c6b20447  tests/markdown/lifecycle.test.ts
3fd9847ba3e41dbb7aa7787e7f34bb846f18a17d425c533b345b84a6a8fa44c3  tests/markdown/parser.test.ts
df1904d21c7b015bd6cbde7c7751d50a48ac05d030e982cc6d29d8a9637d9a2c  tests/markdown/playwright.config.ts
fc89f932a55d5e3d8ff0f4dde67b80d7754dc6ba4c77fe120eff41666b79f3ee  tests/markdown/scroll.test.ts
```

规格 SHA-256：

```text
d6396e1640b953c951d08591e338f0690d5b2f189551c51dda70a5e6d8fb97bc  docs/specs/0.1/product.md
8c1d36e60fe8eb792bf29ad892ae382ff0e15cd7dee3676a0df16aba6de4d4a3  docs/specs/0.1/acceptance.md
bd23a0913d1b896d076d1369583ca883ce45c2a3c616c757f0756583321dd42b  docs/specs/0.1/architecture.md
366b124000190c24e7aab97019f7a843677dc0d9018deb842ec00420e2b97144  docs/0.1/implementation/04-markdown-and-scroll.md
```

## 独立复查 R1 · 2026-11-30 13:52–13:55（Asia/Shanghai）

以下为当前状态；上文保留初审时的历史结论和证据。本次仅追加本节，没有修改实现、测试、配置或其他项目文件。

| ID | 复查状态 | 判断 |
| --- | --- | --- |
| M2-F01 | **部分修复，仍打开（P2）** | 原始 PNG 阻断已修复；补查发现合法 Markdown SVG data 图片仍在 parser 阶段被阻断，尚不能关闭“合法嵌入图片到可信服务”的完整调用链问题。 |
| M2-F02 | **已关闭** | 未修改的原始收缩复现在 Chromium/WebKit 均通过，标题偏移变化均为 0；新增图片/图表收缩、同步开关与新输入接管回归也全部通过。 |

### M2-F01：PNG 子例已修复，SVG 的 Markdown 语法路径仍阻断

审查 `services.ts:51–54`、`adapter.ts:366–372`：新增 `isImageResourceCandidate` 将允许的 data:image 候选交给已注入服务；adapter 仍要求租约 URL 以 blob: 开头，文档原始 data URL 不直接进入 src。未修改的原始 PNG 临时复现在两个浏览器均得到：`imageServiceCalls = 1`、`imageCount = 1`、`hasSrc = true`、`diagnostics = []`。新增工程组件用例进一步验证 PNG naturalWidth 为 1、DOM 使用 Blob 租约、无外部请求。这部分修复有效。

**剩余可行动子例**位于 `src/renderers/markdown/parser.ts:54–56`：仍直接采用 markdown-it 默认 URL 校验。对 `data:image/svg+xml`，parser 未生成 image token，因此后续 transform 和资源服务均无机会验证它。新增 helper 明确接收该 MIME，但不影响 parser 的前置拒绝；现有新增组件用例通过原始 HTML `<img>` 测试 SVG 候选，没有覆盖 Markdown 图片语法。

最小纯逻辑调用：

```ts
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>';
const url = 'data:image/svg+xml,' + encodeURIComponent(svg);
isImageResourceCandidate(url); // 实际：true
const parsed = parseMarkdownBytes(
  new TextEncoder().encode(`![embedded](${url})`).buffer);
parsed.resources.filter(r => r.kind === 'image').length; // 实际：0；预期：1
// 实际 chunks 是包含原始 ![embedded](data:...) 文本的 p，没有 img/资源 ID。
```

该最小 SVG 无脚本、外部引用或其他主动内容。预期仍是交给可信服务完成 MIME/解码大小/SVG 清理并返回 Blob，而非直接挂载 SVG。对应 product §4.4 的嵌入被动图片/SVG 规则、architecture §3、AC-06/AC-28，与 F01 的原始调用链边界一致。已直接转译并调用当前真实 parser/services 执行此纯计算用例，未访问外部资源；PNG 对照得到候选 true、image reference 1，SVG 得到候选 true、image reference 0，并输出了保留的 Markdown 字面量。此剩余问题不依赖原生服务是否已接入。

修复应让允许的嵌入图片在 Markdown 语法中也能成为待验证资源，保持服务校验和 Blob 输出要求；仅新增 adapter 侧候选规则尚不足以覆盖 parser 的这道前置判断。

### M2-F02：关闭依据

审查新增 `layout-anchor.ts` 及 `adapter.ts:210–222`、`278–286`、`331–335`：在几何仍有效时缓存两栏逻辑位置；几何变化或 scrollTop 已被钳制时，不用旧 map 解释新位置；重测后解析缓存锚点。新输入前先协调布局，再转移驱动权；无需 M3 before-change 回调，外部服务契约保持原状。

原始临时用例本身未修改（哈希见下表），重新执行得到：

| 浏览器 | 收缩前 → 后 scrollTop | End 标题偏移前 → 后 | 锚点 |
| --- | --- | --- | --- |
| Chromium | 18841 → 6961 | 126.921875 → 126.921875 px | 保持 `ff-md-paragraph-ixjl6o-0` |
| WebKit | 18855 → 6975 | 127.6875 → 127.6875 px | 保持 `ff-md-paragraph-ixjl6o-0` |

新增回归覆盖两种同步状态下的图表/图片 CSS 高度收缩、图片实际 load 导致的自然高度收缩，以及收缩后立即由新输入接管；这些测试均未使用 M3 before-change 钩子，全部通过。原有双向块映射、延迟图片增高、分栏/窗口调整、位置恢复与取消释放用例也通过；本轮未确认 F02 修复引入的其他可行动回归。

### R1 实际执行结果

| 命令 / 核查 | 实际结果 |
| --- | --- |
| `./node_modules/.bin/vitest run tests/markdown` | 3 个文件、27/27 通过；13:52:10 开始，203 ms。 |
| `./node_modules/.bin/playwright test -c /tmp/fast-file-review-m2/playwright.config.mjs` | 原始两条用例 × 两浏览器，重跑 4/4 通过，2.7 s。首次 Chromium PNG 用例在 evaluate 期间被页面导航中断（没有得到产品断言结果）；另一次启动遇到 1433 端口仍占用，未终止其他进程，随后原配置/用例不变重跑完成。 |
| `./node_modules/.bin/playwright test -c tests/markdown/playwright.config.ts` | Chromium/WebKit 各 17 项，34/34 通过，21.4 s。 |
| 上文相同的 Markdown 范围 typecheck 命令 | 退出码 0，无诊断。 |
| `npm run typecheck` | **本次退出码 0，无诊断**；未遇到并行图表 fixture 或其他范围的阻断。 |
| 上述 SVG / PNG parser 对照 | SVG 候选被允许，但 Markdown image reference 为 0；PNG 为 1，确认 F01 的剩余前置阻断。 |

本次复查仍未执行真实 WKWebView 集成、原生资源校验及完整 M3 图表引擎矩阵；先前相应未验证范围继续有效。

### R1 文件版本

开始与结束时范围内源码/测试哈希一致。下列为相对初审新增或变化的文件，以及本次剩余子例所涉及但未变化的 parser；其余 Markdown 源码、worker 和测试配置与初审哈希相同。

```text
44a3ab101dbbaf2da0ebe217ee42506e204491cad09f5fb21f4fb7d3c09da167  src/renderers/markdown/adapter.ts
0ef2c3ef135d7782d1f46eca88f1cf9d3b5599bc62c185a5bc4d7b5d42cdb561  src/renderers/markdown/layout-anchor.ts
4f2100120fb8bc88ddda2fe09214200d26f8aac30605280700db1fa768c2fc20  src/renderers/markdown/services.ts
5548a52bf6f6594e96de5be1f9dbb4db05b27a9db4ff986fc3c11fefc73d55f1  src/renderers/markdown/parser.ts
1d23ec28827242a36966c36a0513d0681d30b26aea3032ed48f8e733f1a5515c  tests/markdown/fixture.ts
d7bad20c100c0f3c70555556724df3df5980386d37fdaf17c196f55cabae0d40  tests/markdown/layout.spec.ts
73e243de13632c3349158ffb923fba98a9762fd1bfc1afc844055e9470b298d8  tests/markdown/parser.test.ts
787f690efd8c54116d2c0633d3b202f0426ac7d872b0df35bb6d141d5f17313e  tests/markdown/scroll.test.ts
acdfaf80c93fcad4b826b69eef26783ff209efe485d72881dc5143dfd40b7f22  /tmp/fast-file-review-m2/playwright.config.mjs
eacadd773efd5c627cb0dc1ad32b87f81f87fad15cac57b0682c0273416ca916  /tmp/fast-file-review-m2/reflow.spec.mjs
```

## 独立复查 R2 · 2026-11-30 14:03–14:04（Asia/Shanghai）

本次在 M4 审查完成后核查 SVG 最后修复，仅追加本节，未修改实现或测试。当前状态：**M2-F01 已关闭；M2-F02 维持已关闭**。关闭结论限于两个已报告问题及下列版本，不表示产品完整验收通过。

### M2-F01 最终关闭依据

审查 `parser.ts:55–62`：parser 现在仅对 data: URL 使用已有的受限图片候选规则，其余 URL 保留 markdown-it 原校验。成功解析的图片仍经 transform 删除原始 URL、换成内部资源 ID；`adapter.ts:366–372` 仍调用显式注入的图片服务并仅挂载返回的 Blob 租约。没有放开原始 SVG/作者 URL 直接进入 DOM 的路径。

**复用 R1 原始最小调用**，同一个无主动内容的 1×1 SVG、同一 percent 编码 URL 和 `![embedded](url)`，直接转译并调用当前真实 parser/services，现得到：

```text
originalSVGCandidate: true
originalImageReferences: 1
opaqueImageNode: true
rawURLAttributes: false
```

实际资源为 `{ id: 'r0', kind: 'image', destination: 原 SVG data URL, label: 'embedded' }`，chunks 包含带 `data-ff-resource="r0"` 的 img，不含 src/href。R1 中“保持 Markdown 字面量、没有资源引用”的剩余阻断已消除。

同一次纯计算核查还验证了 inline/reference × base64/percent 的四种组合均生成正确图片引用；javascript、vbscript、data:text/html、data:image/html 四组对照在图片和链接语法中均未生成资源或 img/a。没有访问外部资源。

工程新增浏览器用例使用真实 Worker 和 Markdown SVG 语法：三张 SVG 图片均抵达受限 fixture 服务，清理后以 Blob 图像显示为 2×3；读取返回 Blob 内容确认是重构的被动 SVG。DOM 中没有内联 SVG、作者 script、data: src 或原始 href；无外部资源请求/作者脚本执行。该证据验证了 M2 的路由与消费边界；fixture 的受限 SVG 重构服务不代表原生通用 SVG 清理/MIME/解码大小校验已完成验收。

### R2 实际执行证据与回归范围

| 命令 / 核查 | 实际结果 |
| --- | --- |
| `./node_modules/.bin/vitest run tests/markdown` | 3 个文件、29/29 通过；14:03:18 开始，209 ms。包含新增内联/引用式 SVG 与协议对照。 |
| `./node_modules/.bin/playwright test -c tests/markdown/playwright.config.ts` | Chromium/WebKit 各 18 项，36/36 通过，22.7 s。包含真实 SVG 组件、PNG、F02 收缩/输入接管和既有映射/恢复/释放回归。 |
| 与前文相同的 Markdown 范围 typecheck 命令 | 退出码 0，无诊断。 |
| `npm run typecheck` | 退出码 0，无诊断；本次无并行模块类型阻断。 |
| R1 原始 SVG 最小调用及四组合/四协议对照 | 全部断言通过，原始 SVG 的 image reference 从 0 变为 1。 |

`adapter.ts` 与 `layout-anchor.ts` 自 R1 没有变化；36 个浏览器用例再次覆盖同步开/关、图表/图片自然收缩及新输入接管，未确认 F02 回归。本次修复边界审查未确认其他可行动 P1/P2。真实 WKWebView、应用外壳和原生资源服务等先前未验证范围继续保留。

### R2 文件版本

本次开始与结束时全部 Markdown 范围哈希一致。相对 R1 仅以下四个文件变化；其余源码、worker、布局锚点和配置保持 R1 版本。

```text
053e532e2bb59962097dba059664908e3968831510b65dafb5393bfb88e156a5  src/renderers/markdown/parser.ts
eb75ddeaf4bc2d42befbec6effbfa9f6f8f62a167501daa12640aabab8886fc0  tests/markdown/fixture.ts
7a53a120dd2426a008fee8908db84478ae9c6ce449e1da19e2c654d30ae09c9e  tests/markdown/layout.spec.ts
3ea9c97e003647c5d0ed5749928665d95d4ef26338c8fbe4ba7084978dfa5626  tests/markdown/parser.test.ts
```
## 独立复查 R3 · M2-N03 · 2026-11-30 15:32–15:37（Asia/Shanghai）

**M2-N03 本轮模块修复复查通过，未发现新增可行动问题；M2-F01/F02 维持关闭。真实 WKWebView 的产品 N03 验收尚未由本 reviewer 复跑。** 本次仅追加报告，未改实现、依赖、配置、工程测试、Host/schema/验收阈值，未启动 GUI/native driver、未重建共享 dist 或操作用户正在使用的阅读器。

### 原故障与独立 DOM oracle

审查 `block-map.ts:37–52,58–70`：原来预览顶部处于块间空白时只有全文 fallbackRatio；现保存相邻稳定块边界构成的 `ff-md-gap:<before>:<after>` 区间，首尾空白用空边界。解析要求原有的非空邻块仍存在；否则按附近源行或旧全文比例回退。parser 生成的块 ID 不包含冒号，不与该虚拟格式冲突。普通块、空 map 和历史 id=null 的处理保留。此改动没有改变同步驱动权、公开状态结构或 session schema。

复用真实 Host fixture 的原顺序：A 图片已加载 → 关闭同步 → source=900/preview=1300 → B/source=1800 → 返回 A（远处 1600px 图片尚未加载）→ 再加载图片。既有新增用例分别以预览、源文为最近输入；源文还检查只读 x 键不修改内容。其位置断言读取视口前后的真实段落边界，不用 BlockMap/capture 的计算结果作为预期值。

为确认此 DOM oracle 确实能抓住原问题，另在临时独立 headless 套件中把浏览器请求的 BlockMap 模块替换为 **当前 Git HEAD 的未修复原文件**，其他 Host/adapter/fixture 保持现状；只在临时目录转译与路由，不覆盖工程文件。相同原顺序得到：

| 旧版负对照 | source | preview 变化 | 相同后续段落的 DOM 偏移变化 |
| --- | --- | --- | --- |
| Chromium | 保持 900 | 1300 → 1178 | +122 px |
| WebKit | 保持 900 | 1300 → 1182 | +118 px |

因此该核查没有用实现函数自证正确，也没有靠放宽阈值规避原 N03。

### 会话、首尾 gap、删除回退与独立双栏

临时套件直接使用现有公开 fixture 和真实 session/store 方法；期望值来自段落/标题 DOM 边界或受控首尾空白的 DOM 几何，未调用 BlockMap.resolve/sourceToPreview 计算期望值。

- **完整 session 往返**：真实 Host capture → DocumentStore 的 VIEW_CHANGED → sessionContent → JSON → parseSessionJson → restoreDocumentState（新 fileRef/owner）→ 全新页面/Host/Worker → restore。分别保留 source/preview 两种 driver；同步关闭。图片待加载与加载完成后，两个浏览器均为 **source=900、preview=1300**，同一后续段落在视口中的偏移均为 **5.8125px**，与保存前相同。再次离开到 B、保存并返回 A，位置仍保持。这里验证 JSON/schema/前端恢复链路，不冒充真实磁盘退出重启。
- **leading gap**：受控首空白从 1000px 变为 1600px，保存的中点位置在两浏览器均从 500px 正确恢复到 800px；源文独立保持 900px。
- **trailing gap**：根据最后一块底部和全文实际 DOM 高度保存尾空白中点，随后增大尾空白；恢复位置相对新 DOM 中点误差为 Chromium **0.180px**、WebKit **1.118px**，均 ≤2px；源文保持 900px。
- **邻块删除 fallback**：分别删除保存 gap 的前块、后块，重新测量并 restore；源文保存为 `## Parent` 的实际行 4（80px），预览按附近源行回退到该标题。两个浏览器、两个删除方向的标题 DOM 顶部偏差均为 **0.1875px**，源文仍为 80px。没有拿 `resolve` 的输出与自身比较。
- 既有 scroll 逻辑用例进一步覆盖远处图片高度变化、前置内容重排、首尾哨兵、邻块缺失时的全文比例回退、格式错误虚拟 ID；此次实际运行通过。现有两栏接管/同步开关、F02 收缩与新输入接管、F01 SVG 路由回归也全部复跑通过。

### 实际执行证据

| 命令 / 核查 | 实际结果 |
| --- | --- |
| `./node_modules/.bin/vitest run tests/markdown` | **3 文件、31/31 通过**，15:33:58，261ms。 |
| `./node_modules/.bin/playwright test -c tests/markdown/playwright.config.ts --output=/private/tmp/fast-file-review-m2-n03-existing` | **40/40 通过**，27.2s；Chromium/WebKit 各20，含两种最近驱动栏的原 Host N03 顺序。 |
| `./node_modules/.bin/playwright test -c /private/tmp/fast-file-review-m2-n03.config.mjs` | **14/14 断言通过**，15.1s：2 个确认旧故障的负对照 + 12 个验证修复版行为的 session/首尾/删除 DOM 用例。负对照不计为产品通过。独立 Vite 端口1439，headless，无原生窗口。 |
| `npm run typecheck` | 退出码0，无诊断。 |
| `./node_modules/.bin/eslint src/renderers/markdown/block-map.ts tests/markdown/host-fixture.ts tests/markdown/layout.spec.ts tests/markdown/scroll.test.ts` | 退出码0，无诊断。 |

本轮未重跑全仓209项，交付方的209项只作为其报告，不转记为本 reviewer 实际执行。原生 session 校验仅只读确认 `valid_id/validate_anchor` 接受此内部字符串格式；没有运行原生退出、磁盘保存/恢复或 WKWebView。产品原 N03 需要在修复版原生构建及独占窗口下复跑；此次 headless 结果不能直接关闭那一验收步骤。

### R3 可复现版本（SHA-256）

开始与完成时以下 Markdown/Host/session 关键文件 hash 一致；纯逻辑与浏览器均针对这些内容。旧版负对照单独记录，未覆盖工作区文件。

```text
234dd34af5f3cf80f539e612556f263ad0c1fda11911897b7f7bd0e8b634b3e5  src/renderers/markdown/block-map.ts
44a3ab101dbbaf2da0ebe217ee42506e204491cad09f5fb21f4fb7d3c09da167  src/renderers/markdown/adapter.ts
0ef2c3ef135d7782d1f46eca88f1cf9d3b5599bc62c185a5bc4d7b5d42cdb561  src/renderers/markdown/layout-anchor.ts
5b1ff071f5838f2f6c0d46c8bca4752b105293ae2d01591ea8ac8c1a2ee93274  tests/markdown/host-fixture.html
b010e32982a2c18641c8662761db8fecf950a2f64ab3a244d280a5559db510d3  tests/markdown/host-fixture.ts
d190e9e5b708163610594d6942532edc25fdd26be464cec7428b574ed03cbdef  tests/markdown/layout.spec.ts
9239794abf27e9ca402e1ce2142708466a75da1c83b6893ab9af7684bc30df1c  tests/markdown/scroll.test.ts
df1904d21c7b015bd6cbde7c7751d50a48ac05d030e982cc6d29d8a9637d9a2c  tests/markdown/playwright.config.ts
e9cbb562142bc2164f88c0ec5f48e157b06ed858e5e2d65fb961c8e7078933fc  src/app/renderer-host.ts
d9e938e200cad56b2779f104c73ba18e040aaefea89b232e48777d1b702fffe1  src/session/schema.ts
b13dcf5a8b4367caffc125294e19d0712ff1caf902181d60908a66824997c0ed  src/session/snapshot.ts
19659f321f0d9c4f111830d96f5b8fd0f386dda3aeab73605acdb9308fdf7995  docs/0.1/implementation/04-markdown-and-scroll.md
56265d1cb32053f6f4438d0831a4328f890c14c0acd02a460466c6d2faf67b86  /private/tmp/fast-file-review-m2-n03-before.ts
3781b17cba785076f3c0116f385502c99183c3701dcb7b5449c486e126f2b977  /private/tmp/fast-file-review-m2-n03.config.mjs
2a9678109ff6b836bd5d7807764d627b1ca56308bcc73c66eb039b2e4cda768c  /private/tmp/fast-file-review-m2-n03.spec.mjs
```

## 布局预算独立审查 R4 · 2026-11-30 18:24 起（Asia/Shanghai）

**新增 M2-F03（P2，待修复）**。本轮仅只读 Markdown/HTML 预算及错误链路，运行纯逻辑与独立 headless 用例；未改实现或工程测试、未启动 GUI/native、未重建共享 dist。先落盘此可复现问题，其他执行补记见后续。

### M2-F03 · P2 · 被动 HTML 按实体转义后的字符串计数，误拒绝预算内的普通正文

- **精确位置**：`src/renderers/markdown/layout-budget.ts:35` 将 serializer 输出的文本片段直接累计；`:33` 送入 assertInlineLayout。parser 的 transform 在 passiveHTML 转义后调用它，因而计量的是 `&amp;`/`&quot;` 的编码字符，而非实际可见 UTF-16 文本。
- **对应规格/AC**：新增 architecture §5 的“单个行内区域65,536 UTF-16单元、连续文本8,192单元”；product F-03 的被动 HTML 子集与复杂度预算；AC-06、AC-37。转义不能把2,000个可见字形视为10,000个排版单元。
- **最小真实调用**：`parseMarkdownBytes(new TextEncoder().encode('<div>' + '&'.repeat(2000) + '</div>').buffer)`。输入仅2,011字节，实际文本2,000单元；没有长URL、图像、脚本或外部资源。
- **预期**：接受该普通被动 HTML，2,000 < 8,192，亦 < 65,536；保持原有安全转义。
- **实际**：抛 `MarkdownLayoutFailure('MARKDOWN_LAYOUT_LIMIT')`，detail=`{limit:8192,actual:8193}`，整篇不能打开。serializer 把每个 `&` 编成5字符 `&amp;`，累计到8,193个编码字符便触发；`<div>` 中1,400个双引号也因6字符 `&quot;` 同样误拒绝。

已直接转译并执行实际 parser/safe-html/layout-budget 的纯计算复现。对照：相同2,000个 `&` 的普通 Markdown 输入通过；HTML parser 中相同可见正文通过；十个 `<em>` 分段包裹的2,000个 `&` 仍误拒绝，表明不是 inline 格式允许重置预算的问题。显式 `&amp;` 作者输入也应按解码后的2,000字形计算，当前同样拒绝。

**修复后 oracle**：上述 raw/显式实体、inline格式分段的预算内文本通过，确实超过8,192/65,536个解码文本单元的输入仍在 Worker/DOM挂载前拒绝；不能通过放宽阈值、移除实体转义或放行未清理 HTML 处理此误计量。

本次复现加载 hash：

```text
a51943f9c4cf32dee3ea47cfc651f01e92ca3ced621a6bd45f685c2441f5446a  src/renderers/markdown/layout-budget.ts
c88845d03a8c1fd11aa9a316a582773f2c38006c4f5cfd779845f8bb46d8c3c3  src/renderers/markdown/parser.ts
0e96655f87b6906fc13b02b100c2945f59573c72008ec35719fcb887cf769664  src/renderers/markdown/safe-html.ts
```

### R4 执行补记与 F03 同轮复查 · 18:30–18:31

**M2-F03 现已关闭。** 审查期间 M2 将解码回调接入 `assertPassiveHTMLLayout`，仅对被动serializer文本中的单个字符引用解码一次后计数；不对整段文本运行可去反斜杠的unescapeAll，也不递归解码。原安全serializer输出未改。

独立保留原最小输入重跑，`<div>`中2,000个`&`、1,400个双引号、显式`&amp;`及十个em包裹的同一文本均接受。输出仍含`&amp;`/`&quot;`，没有因预算修复删除安全转义。新增工程逻辑用例实际通过：amp/numeric/hex表示的8,192个字形接受、8,193拒绝；解码后的空白/斜杠/连字符/零宽断点正确计量；累计65,536边界、不可递归解码的字面实体、保留反斜杠和补充平面字符UTF-16单位均保持拒绝边界。因此只关闭已实际修好的实体误计量ID，没有改变新的预算数值。

新预算错误链路只读核对并由既有逻辑测试验证：默认parser在Worker内检查，MARKDOWN_LAYOUT_LIMIT与数字limit/actual经Worker client重建为MarkdownLayoutFailure，adapter.prepare保留该document error且retryable=false；parser在finally清理。对应UI已接明确文案。没有把超预算输入换成FILE_TOO_LARGE，也没有把编码地址长度当作可见字形。普通36,000字符带连字符长行，以及131,072字符fenced/indented/passive pre代码的实际parser对照均通过；HTML pre的不同保守规则另记review-m5，不作为Markdown回归。

| 本 reviewer 实际执行 | 结果 |
| --- | --- |
| 初次 `./node_modules/.bin/vitest run tests/markdown tests/html` | 6文件66/66（MD35、HTML31），18:26:11，521ms；当时F03未覆盖。 |
| 实体修复后相同命令 | 6文件68/68（MD37、HTML31），18:30:28，488ms。 |
| `./node_modules/.bin/playwright test -c tests/markdown/playwright.config.ts --grep 'capacity guard|exact capacities|real Host outline' --output=/private/tmp/fast-file-review-layout-budget-navigation` | 仅匹配容量的4项，双浏览器4/4，5.8s：病理5MiB在prepare拒绝、无阅读DOM、错误后短文可读；50,000行/安全exact5MiB保留完整source，挂载中可取消。没有将未匹配的导航算进此命令。 |
| 同配置 `--grep 'real Host EOF' --output=/private/tmp/fast-file-review-eof-navigation` | Chromium/WebKit × sync on/off，4/4，6.0s。真实Host大纲点击后源栏虽到max，末图实际DOM仍可见/解码；前方重排保持目标，用户wheel接管后不被旧导航抢回。 |
| `./node_modules/.bin/playwright test -c tests/diagrams/navigation-repro.config.ts --output=/private/tmp/fast-file-review-m3-navigation-regression` | 原M3复现未修改，双浏览器×sync on/off，4/4，19.6s，依次真实大纲导航24图。 |
| `npm run typecheck`；针对MD/HTML新budget/parser的eslint | 最终均退出0，无诊断。 |

导航修复只读检查：逻辑target保存blockId/sourceY/intent epoch；重测和sync沿同一目标独立定位两栏，避免从被钳制的源栏坐标反推预览。新wheel/touch/pointer/导航键、restore/dispose清除该target；图表仅调用已有prioritize，不改M3契约。本轮未确认新增导航问题；4+4项浏览器为上述具体覆盖，不冒充完整48项或native N12。

明确未验证：实际WKWebView的预算提示/侧栏响应、root新v3 N18、全仓216项、真实设备发布性能及RSS。约255ms心跳测量来自实施方，本轮没有将其重述为自己实测。HTML仍有独立F03待修，见review-m5。

最终相关版本（前面F03失败hash保留为历史）：

```text
915230e2ea476b7010301fd163fc27e36be93f84b12d16afddbf05396e9ed883  src/renderers/markdown/layout-budget.ts
8dfe38341e9cf6bb445d7be8cb2c3f88c73190f20018008edb9dc8cedc95d739  src/renderers/markdown/parser.ts
ec6e1c59592e94713a324802397bc0e234bc8a5eb14007af5c5b138fe90188c0  src/renderers/markdown/adapter.ts
aa6db762fa3641263ea2023594d610ed131f4481f95c8b5bd333bfc604527dd4  src/renderers/markdown/worker-client.ts
df02fa4a13b327d05776c5eadb3d62be3341828d364ae7f6c1caa168aecc352d  src/workers/markdown.worker.ts
1be44a246cabb8adcf3a25ec4d10a3acc73b211f4ce90933aa2d707982727789  tests/markdown/parser.test.ts
588d4b78b4286a34987076126f98e61bd092cdbd66e81ab266236d88e52ca408  tests/markdown/lifecycle.test.ts
6508196eca73703ee00048496fef22167df4f9ef4a0d65cb514a81a594bdd43b  tests/markdown/layout.spec.ts
500f9796a5e89b955e2780cf4e2d8dd7e43fd0e8f157389fd450b3cb536e91bc  tests/markdown/capacity-fixture.ts
f1e821403c5856c2910a86f38384a4ddd3eee19c1b256fb0282a9a569e1bf986  tests/markdown/navigation-host-fixture.ts
5ff5879fd2e0048bf09be7fe20b29106d9d52bf4ae103a1f36b2027810f62b94  /private/tmp/fast-file-layout-budget-rereview.mjs
```

## dispose／sanitizer 引用清理独立复查 · 2026-12-01

**本轮 MD 补强在所审生命周期范围内通过，未确认新增可行动问题。** 这不关闭真实 mixed RSS 门禁；此前高占用并未由源码审查证明为 MD 实例累计泄漏，本次也没有执行新的 RSS 采样。

检查 `adapter.ts:61–87,112–121,143–150,191–211,371–378` 及所有 cleanup／异步 continuation：dispose 在 abort 前安装幂等 Promise；事件移除闭包保存自己的 target，prepare 的父 signal 移除闭包保存局部 context，不依赖随后清空的实例字段。parsed 结果先保存在局部、存活检查后才写回；迟到 read/parser 不会重新挂上全文。图片／链接／diagram 的迟到 lease/handle 仍先交 own，再检查存活，故会自行释放；字体 ready、观察器／帧和资源错误回调仍有存活守卫。清理后的 capture 保留最后小型 ViewState，大纲和大型 parsed／DOM／map 所有者已断开。同步 heading/diagnostic/outline 回调触发 dispose 的新保护没有访问已清字段。

MD 的同步 sanitize 配置逐项与修前 diff 对照不变；只在 finally 清空共享 removed 诊断，不修改返回节点或策略。NativeResourceScope 的另一处 SVG sanitize 遗漏及其本轮补齐另记 review-m6 的资源节，不以本模块 finally 代签该服务。

本 reviewer 实际执行：

| 命令／范围 | 实际结果 |
| --- | --- |
| `./node_modules/.bin/vitest run tests/markdown tests/html tests/pdf tests/diagrams` | 16文件、144/144通过，710ms，包含MD新增清理、迟到parser与既有逻辑回归；这是四范围合计，不是144项MD。 |
| `npm run typecheck` | 退出0，无诊断。上述执行早于最后NativeResourceScope单独finally补丁。 |
| `./node_modules/.bin/playwright test --config tests/markdown/playwright.config.ts --grep 'dispose is idempotent\|sanitizer diagnostic\|synchronous callbacks\|capture/restore supports\|real Host switches\|capacity guard refuses\|exact capacities\|malicious HTML\|real Host EOF outline' --output /private/tmp/fast-file-review-cleanup-md` | Chromium/WebKit各11，22/22通过，19.2s。 |

浏览器实际确认保留已dispose实例时大字段为空、最后capture不变、迟到图片释放、成功／抛错sanitize后removed均0、三类同步回调dispose安全；并覆盖sync关闭的两栏独立位置／Host切换、末尾大纲与真实图表重排、病理预算拒绝及正常exact容量。未重跑完整MD浏览器套件，未启动GUI/native或共享build，未验证新发布包WKWebView、RSS、P95。

审查及测试完成后冻结版本：

```text
a3cae58930e6132a5e6a83a6b39f3dac6b234d49cbde1f5262c74756c56f6d91  src/renderers/markdown/adapter.ts
08b97b1b5ac941b9cdc22723c8f97d683bb0a163a52719e9c12681059b2b9c67  tests/markdown/lifecycle.test.ts
04ed360aac8800152dc71ab0473f5e07ff3feef2943ffe824f965d4f06ba8dfe  tests/markdown/fixture.ts
b587bf42651ea8d8483409a21ee5a5b34fcf12f2e83c0b7bfdcd32c640c58970  tests/markdown/layout.spec.ts
```

