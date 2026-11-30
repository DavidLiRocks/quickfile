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
