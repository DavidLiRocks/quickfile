# M3 图表产品层独立审查

日期：2026-11-30（Asia/Shanghai）。最新结论：**M3-R01/R02/R03 均已独立复查关闭；38/38 逻辑、46/46 浏览器产品回归及独立 TypeScript 检查通过。C002 的 2/2 浏览器回归、C003 所在的 4/4 单元测试通过，两项可关闭。** 下方保留首次发现及其冻结快照；修复复查证据见文末。Playwright WebKit 不等于 WKWebView。

新增 optional onOutput、验收 probe 及 ea66… 候选 dist 的定向审查，以及 AC46 test-only 故障接线审查见文末：均未确认新增 P1/P2。各轮独立执行、他方提供结果与未测边界分别记录。

本轮只新增本报告；未修改源码、测试、共享配置、依赖或其他记录。依据图表支持矩阵、实施设计 06、AC-38–49，审查另一任务交付的 registry/queue/service/viewer/cache/index、diagram.css、产品辅助 visibility/output、tests/diagrams，以及必要的 M2 接口调用点。底层 runner/model/worker/SVG policy 曾由本 reviewer 实现，本报告**不将这些底层代码计为独立审查**。未把尚未执行产品 WKWebView 集成视为模块缺陷。

## 发现

### M3-R01 [P2] 隐藏暂存阶段已投递 IntersectionObserver 后，发布可见不会重新调度

- 位置：[service.ts:312](../../../src/renderers/diagrams/service.ts#L312)、[visibility.ts:18](../../../src/renderers/diagrams/visibility.ts#L18)；相关 service 行 129、207–216、305–320。
- 调用顺序：在已连接但继承 `visibility:hidden` 的容器中调用 M2 mount → M3 attach → 等待现有 `diagramFixture.settle()`（8 个 rAF，让初始 observer 投递）→ 只将祖先 visibility 改成 visible → 再 settle。未调用额外 prioritize，也未改几何位置。
- 原因：attach/初始 observer 把 `block.visible` 设为 false。默认 IntersectionObserver 检查几何交叉，未启用 visibility tracking，单改 CSS visibility 不会产生新的交叉事件；有 observer 时也没有补充 publication/可见性变更的 measure/reconcile。候选扫描直接使用保留的 false 值。
- 实际证据：复用现有 `tests/diagrams/fixture.html?fake` 和 **真实 M2 adapter** 挂载 `# Staged` + 一个 Mermaid fence；Chromium/WebKit 中恢复可见并等待 8 帧后均为 `{ calls: 0, state: 'pending', bodyVisible: 'visible', heading: 'Staged' }`。直接产品槽位补测位置为 x=16、y=32、648×190，全部位于视口内，仍为 pending；显式 `prioritize(0)` 后调用数立刻变成 1，排除了引擎失败和不在视口的解释。
- M2/Host 关联：现有 `domRendererSurface.stage()` 在 `renderer-host.ts:33–35` 创建连接的隐藏/inert 容器，commit 39–42 行才恢复样式；Host 在 mount/restore 后 commit，M2 在 `adapter.ts:138/379–388` 调 attach。因此该模块必须允许隐藏暂存跨帧后发布。**当前 M2 的快速 restore 可能在初次 observer 投递前完成，不能据此声称每次正常打开必现**；实测的是上述有延迟发布的合法生命周期组合。
- 影响 / AC：发布后的可见图表可能一直显示等待，违背 AC-38/39 的原位可用及 AC-47 的可见任务推进。
- 建议：为 publication/visibility 变化建立可靠的重新测量和调度入口，不能只依赖 threshold=0 的几何交叉事件；增加“隐藏挂载、跨帧、同几何发布”的现有产品夹具回归。

### M3-R02 [P2] 适合窗口被手动缩放的 50% 下限截断，最小窗口仍双向溢出

- 位置：[viewer.ts:123](../../../src/renderers/diagrams/viewer.ts#L123)，相关 scale 的 115–119 行。
- 调用顺序：使用现有 fake seam 解析成功的 1600×1200 SVG → 产品槽位 ready → 在规格最小窗口 800×560 点击“放大查看” → 点击“适合窗口”。
- 实际证据：Chromium/WebKit 结果一致：modal viewport client 为 **742×463**，图片仍为 **800×600**，标签为 `50%`，scrollWidth/Height 为 **832×632**。默认打开与再次点击适窗均如此。另在 M3 已有窄窗场景 680×520，viewport 为 622×423，图片同样仍为 800×600。
- 原因：fit 算出的比例继续交给 clamp 到 50–200 的 `scale()`。800×560 场景扣除 viewport padding 后，高度适窗需约 36%，因而被错误钳到 50%；这不是单纯滚动条容差。
- 影响 / AC：AC-41 和设计 06 要求的默认/按钮“适合窗口”不成立。固定 50–200% 缩放与适窗模式应分别处理；大图仍可滚动不等于适窗成功。
- 测试缺口：现有 `product.spec.ts:123–142` 检查手动 50/200%、滚动、range 与 output 一致及 Escape 焦点，但 133–134 行只比较百分比字符串，没有断言适窗后的实际图片落在 viewport 内。
- 建议：将 fit 模式与手动倍率下限分开，并确保显示比例/滑杆状态不误报；新增真实几何断言，保留手动 50–200% 约束。

### M3-R03 [P2] 主题重渲染关闭 modal 后，WebKit 焦点不能返回触发按钮

- 位置：[viewer.ts:75](../../../src/renderers/diagrams/viewer.ts#L75)、[service.ts:164](../../../src/renderers/diagrams/service.ts#L164)；相关 service 283–287、viewer 152–160 行。
- 调用顺序：同一文档图表 ready → 点击放大 → 保持 modal 打开时 `setTheme('dark')`（系统 theme change 使用相同 updateTheme 链路）→ 新 attempt 成功并恢复 ready。
- 原因：主题更新 release 当前图片，`removeImage()` 总是 `closeModal(false)`，主动禁用焦点恢复；关闭时又恰逢 expand 被禁用。重新解码完成后没有补充恢复逻辑。
- 实际证据：复用现有 fixture，无文档切换、无删除触发按钮。在 **Playwright WebKit** 中，重渲染完成后为 `{ dialogs: 0, focus: 'BODY', expandFocused: false, expandDisabled: false, state: 'ready' }`；Chromium 在同一次 800×560 补测最终恢复到 expand。先前观察到的关闭瞬间 BODY 状态不被误写为 Chromium 的持续失败。
- 影响 / AC：AC-41 的关闭后焦点返回与 AC-48 的主题/键盘焦点完整性；这里不把“主题变化必须保留 modal 打开”增加成额外需求，但若实现选择关闭，仍应恢复可用键盘位置。
- 测试缺口：已有测试只覆盖用户按 Escape 的正常关闭，以及未打开放大视图时的系统主题变化，没有覆盖 modal 中 theme invalidation。
- 建议：保留 modal 并替换图像，或在被主题更新关闭且同一块仍存活时，于触发按钮可用后恢复焦点；文档实际卸载仍可跳过。新增 WebKit 组合回归。

上述补测只使用现有本机 Vite 夹具、Playwright 页面操作和 fake engine seam，代码通过命令临时执行，未保存脚本或新增测试文件；没有系统、权限或公网边界探测。fake seam 用于尺寸/生命周期确定性，未将其当作引擎语法或模型计数的新证据。

## 已通过的现有检查及核查覆盖

独立运行：

```sh
npx vitest run -c tests/diagrams/vitest.config.ts
npx tsc --noEmit -p tests/diagrams/tsconfig.json
npx playwright test -c tests/diagrams/playwright.config.ts
```

结果：3 个逻辑文件 **38/38 通过**（160 ms）；独立 tsc 退出 0；Chromium/WebKit 各 18 个产品用例，合计 **36/36 通过**（33.1 s），无跳过。测试 JSON 为 `/tmp/fast-file-m3-playwright-report.json`，trace/附件目录为 `/tmp/fast-file-m3-playwright`。本轮未重新执行全仓 179 单元测试，不能把 M3 提供的该数量写成 reviewer 的独立执行结果。

| 核查 | 代码和现有实际证据 | 边界 |
| --- | --- | --- |
| 路由/矩阵/失败隔离 | 显式 info 首词、大小写、别名/歧义；真实 24 样本通过产品槽位生成 Blob，逐图检查标签/图片和大纲；语法/暂缓/未知块与正文相互独立。 | AC-38–40、43、45；底层语法本身不属本轮独立审查。 |
| 串行/可见优先/超过 20 | queue 去重并截取最多 20 待处理，active 仅 1，cancel 后等底层 promise 收尾才腾槽；70 任务逻辑回填、64 混合产品块、第 63 块实际渲染及离屏回收通过；导航优先于可见任务。 | AC-47；隐藏发布组合见 R01。 |
| 失效取消/迟到 | attach 检查全局递增 generation，同代不同 document 拒绝；异步 hash/render/decode 以 block 实例、attempt、signal 复核；源码/重试/后台/新文档下晚到成功和错误都不提交。 | AC-43、46–47；不把 DOM dispose/Promise 当硬终止。 |
| 缓存与回收 | SHA-256 key 含精确源文、engine/version、theme/config/SVG policy；UTF-8 字节 16 MiB LRU，只存字符串；可见图片及最多两张邻近图保留 Blob；dispose 归零，重复图片/theme 命中有产品用例。 | AC-47、49 的模块逻辑；未测发布 RSS/长期增长。 |
| 节点与输出预算 | output 重新清理、计算尺寸并限字节；mint Blob 前向 M2 reserve 实际 SVG/控件/源码/modal 节点；拒绝时局部错误，连控件也装不下则最小源码 fallback；theme 不复活已释放 viewer。 | AC-44、46；既有清理底层不重算为独立 review。 |
| 源码/放大/焦点 | 源码用 textContent；modal 移动同一图片，不重复 SVG 解码节点；正常 Escape/Tab 闭环、源码、手动缩放、文档 scrollTop 保持通过。 | AC-41、48；适窗和 theme 焦点见 R02/R03。 |
| M2 钩子/锚点 | attach 同步返回，晚到 handle 自行 dispose；source/ready/error/theme 调 layoutChanged，reserve 共享 50,000 节点；现有高图缩至源码/错误、尺寸变化后章节锚点误差 ≤2 px，大纲仅正文标题。 | AC-42；未修改 M2 或增设契约。 |

## 未作为缺陷的边界

- 未执行 M3 产品层真实 WKWebView 交互、安装包或 RSS/P95 测量；这是后续验收范围，不是模块已实现代码缺陷。Playwright WebKit 不等于 WKWebView。
- runner/worker 首次加载未包含在现有 parse/layout 指标中，未将其写成完整首图 P95 或 AC-49 预算通过。
- M3 当前采用中性白色图面，深浅主题下可读；不因其未把所有引擎改成深色图面而另报缺陷。

## 审查快照

复核 HEAD 为 `e2515a8a64ad50eeb85c690d3fa34a7ec7169bb5`。本段 M3 报告落盘、转入 RN 复查前，所审 M3 实现及测试起止 SHA-256 一致；visibility/output 作为 service 的产品层依赖一起阅读。问题行号对应以下冻结快照：

```text
79c18517499e2177ee9aaee0851b2b750bd187a00f8974c5f75b8b431a398a8a  src/renderers/diagrams/registry.ts
10b75ff655745341a020bb85fd9cc69fb3928aa4da88261e144f0b67f8ab5e29  src/renderers/diagrams/queue.ts
de01ee68229803cbe43c7d76fe5ea60f849d2426a1fbed934a5dc3cc297a7094  src/renderers/diagrams/service.ts
95df84eeabd9ec71d2c0625bde893bdbed9515bc001b56878ae695ffb0be8a16  src/renderers/diagrams/viewer.ts
d4fbb2306e2c3e201793892bcd9ce739c36745cdf1909d21e4a830f4d1f38d41  src/renderers/diagrams/cache.ts
dde03ed22a07ded2221caa7544dddb00955c67e529956190500e3ba24502067e  src/renderers/diagrams/index.ts
5fb81b46fb16a3ef96e912500d78848ba43c673bf3f95f1be60465fa3c0b1cbb  src/renderers/diagrams/visibility.ts
50d6c3b9dbef0fbcace8ba509be3b23b005885c7abef61279a0e0ee5e66842c0  src/renderers/diagrams/output.ts
231523cf51bdf1e3aa5a4431277193558e476947dabf430f8a42b258031ecb53  src/renderers/diagrams/diagram.css
9a8f23fff0268ba6eb456801af4ee5febfa38ecb382c22d98802aaea4adda1eb  tests/diagrams/cache.test.ts
e07c355cd791cddb8f5b560d10da44c5318c69ae69c87f5c84009fe984a5bb27  tests/diagrams/fixture.html
7f9910285cb344e5c093fcf5645cad58d40e99217dfa2372e8880d5a78973ded  tests/diagrams/fixture.ts
263d15cff40fed280ad4b9e0484c32f562a66f2fc27bed10c8f8f989ee433999  tests/diagrams/playwright.config.ts
1191af258e70bf08b2ac9fefa225a9d93f98db1c398c18683f879ee226665473  tests/diagrams/product.spec.ts
6dc60b22395a07240bb6279a8a39798e27703dd0c0c711f5e81c7f483f86b8a7  tests/diagrams/queue.test.ts
d7b155a135a19b488c19813481dce7f40b1463a37154cab29b9879e381880f4f  tests/diagrams/registry.test.ts
a1329e00071d9bed3df49e57e607c6db4aa39e3722a5ab775685c506b94097b3  tests/diagrams/tsconfig.json
ff2ca857b761a72fc002f7eee53e8558a5bd792ec56bfaace81a1a1a8ae5557e  tests/diagrams/vite.config.ts
7f453af9f74573d7064f59c1eea1ca7238aa8203b7922e64adb417620a436599  tests/diagrams/vitest.config.ts
```

三项发现交由协调分派给 M3；本 reviewer 未接管实现修复。

### 交接前观察到后续源码改动

RN 复查完成后的只读 hash 核对发现 M3 已有外部新改动，晚于本报告上列复现/测试快照：

```text
0f3bf8b83144dc4f2c34ee4e604ad3097f944c243e3061af2ddea01cf70ec6e1  src/renderers/diagrams/service.ts
2fb7b540d4c14a30224696d0f029745f315a86b68280809c25692bc616e1bd85  src/renderers/diagrams/viewer.ts
df2e9ec27b1abacd9e464201b0699a2cc9e9d62c10314c6f1b9036bf030eefed  src/renderers/diagrams/diagram.css
```

尚未对这批后续版本作修复复查，不据此关闭三项发现，也不把旧版行号/失败直接归于新版。待协调给出完成检查点后再复查；本轮结果以冻结快照为准。

## 修复独立复查（2026-11-30）

收到 M3 完成检查点后，只读核查当前磁盘实现、原三项调用顺序和新增回归；本轮仅更新本报告。没有修改实现、测试、共享配置、依赖或构建产物，没有启动 native/WDIO 或使用 4466。浏览器临时服务使用 1433（M3 套件）、1444（保留 C002 用例）、1445（原始调用顺序补测），测试后均已退出。临时配置和结果保存在系统临时目录，没有新增仓库脚本，也未进行系统/网络边界探测。

### M3-R01：关闭，隐藏发布可以重新调度

- 实际修复：`visibility.ts:31–61` 补充 ancestor-chain MutationObserver，观察 `style/class/hidden/inert` 和 childList，批量刷新祖先链并在 rAF 重新测量；`service.ts:127/312–313/330–333` 在 attach/成员变化时更新观察链，并随 group 销毁清理。保留几何 IntersectionObserver，没有使用连续轮询。
- 原始路径重跑：真实 M2 adapter 挂载到 `#reader` 的隐藏祖先下，等现有 settle 的 8 个 rAF；两种引擎均为 `calls=0, state=pending`。随后**只**将祖先 `visibility` 改为 visible，没有调用 prioritize、滚动、重新挂载或 resize；均自行产生 `calls=1`，同一 DOM 节点的 `[x,y,width,height]` 始终为 `[424,85.1875,356,194.375]`，resolve 后 ready。
- 新回归：`product.spec.ts:146–163` 使用真实 `domRendererSurface.stage()/commit()`，隐藏跨帧后提交，检查初始 pending/零 rendering、同一节点和完全相同的几何，再等真实 Mermaid ready 并检查标签；`:165–176` 只移除祖先 class，真实 DOT 自行 ready。两项在 Chromium/WebKit 全部通过。未通过额外优先级调用掩盖发布缺陷。
- 对应原 AC-38/39/47 问题已修复；关闭限于所报隐藏发布生命周期，不扩大为所有 CSS 动态布局性能验收。

### M3-R02：关闭，适窗使用真实可用尺寸

- 实际修复：`viewer.ts:118–138` 把 fit 比例与手动 50–200% clamp 分开，扣除 viewport padding，并随 ResizeObserver 重新适配。滑杆仍维持手动范围，output/`aria-valuetext` 显示实际适窗比例，避免把 35.9% 误报成 50%。
- 原始 1600×1200 fake 输出、800×560 窗口重跑：Chromium/WebKit 的默认打开和点击适窗均为 **35.9%**；图片 `[left,top,right,bottom] = [112.671875,84,687.328125,514.984375]`，位于可用 `[45,84,755,515]` 内；图片约 **574.656×430.984**，viewport 与 scroll 均为 **742×463**。随后缩至原窄窗 **680×520**，图片约 **521.328×390.984**，viewport 与 scroll 均为 **622×423**，适窗为 **32.6%**。四边及两轴范围都通过，未只比较百分比文本。
- 新真实 DOT 大图回归 `product.spec.ts:188–202` 在 **800×560**、再缩为 **680×480** 检查同样的四边约束和 `scrollWidth/Height <= clientWidth/Height + 1px`。附件中最小窗口图片约为 Chromium **573.563×430.953**、WebKit **573.672×431.031**；viewport/scroll 均 **742×463**。更小窗口分别约 **467.109×350.969**、**467.188×351.031**，viewport/scroll 均 **622×383**。WebKit 的边缘舍入误差小于 1px。
- 断言审查：原可访问性用例 `:123–144` 保留滑杆 min=50/max=200、手动 50%/200%、200% 双向溢出、源码切换、Tab/ShiftTab、Escape 焦点及文档滚动位置断言；原 range/output 文本相等检查改为实际几何 `fits` 检查，且检查 fit 按钮 pressed。fit 与手动倍率现已分开，该替换强化了 AC-41 行为验证。独立原始路径也确认手动 200% 仍双向溢出，再点 fit 才消除溢出。

### M3-R03：关闭，主题替换各异步阶段保留触发按钮焦点

- 实际修复：`service.ts:283–286` 仅对仍存活的块恢复焦点；`viewer.ts:75–78/166–175` 在释放图片而关闭 modal 时恢复到同一已连接 trigger。`:92–95` 使用 `aria-disabled` 保持按钮焦点，`:105–107` 在无图片时阻止激活；实际 dispose 仍使用不恢复焦点的销毁路径。
- 原始路径重跑：真实 Mermaid ready → 键盘打开放大 → dark/light 各切换一次 → 替换成功 ready。Chromium/WebKit 均 modal=0，`active=BUTTON, focused=true, connected=true`，焦点为原触发按钮，不是新建节点或 BODY。
- 新回归 `product.spec.ts:204–217` 用真实引擎检查成功后的同一 connected trigger；`:219–230` 用 deferred fake 控制主题替换，第二次 render 尚未完成时已经恢复焦点，reject 后进入 error 仍保留焦点，再按 Enter 不会无图重开放大框。这两条在 WebKit/Chromium 均通过，分别覆盖成功、待定和失败阶段。对应 AC-41/48 原问题关闭。

### 独立执行命令与结果

```sh
npx vitest run -c tests/diagrams/vitest.config.ts
npx tsc --noEmit -p tests/diagrams/tsconfig.json
npx playwright test -c tests/diagrams/playwright.config.ts
npx vitest run tests/unit/range-transport.test.ts
npx playwright test -c /var/folders/kk/kz_ttz6j7wg98y63l4lff9240000gn/T/fast-file-c002-review-OrKO3h/playwright.config.mjs -g 'late replies cannot satisfy'
```

结果：M3 **38/38** 逻辑通过，scoped tsc 退出 0，产品浏览器 **46/46** 通过（Chromium/WebKit 各 23；36.1 s；0 skip、0 unexpected、0 flaky）。原 18 项/引擎均仍在套件中，新增 5 项/引擎。范围 transport **4/4** 通过（342 ms），C002 **2/2** 通过（1.4 s）。没有把先前或他人的全仓测试结果计为本轮执行。

M3 JSON 及 `review-fit-geometry` / `review-theme-focus` 附件为 `/tmp/fast-file-m3-playwright-report.json`；独立原始三路径补测结果为 `/tmp/fast-file-m3-rereview-original.json`（临时 inline Node + Vite + Playwright UI 操作，未保存新测试脚本）。C002 的临时 JSON 为上述 config 同目录的 `report.json`。本轮初次启动 1445 被沙箱 `listen EPERM` 阻止，获准在沙箱外重跑后全部通过；该首次失败不记为产品失败。

C002 的临时配置只把现有 `tests/integration/preflight.spec.ts` 选为 testMatch，保留两个浏览器项目、单 worker、90 s timeout，baseURL 为 1444；webServer 命令为 `npx vite --config tests/diagrams/vite.config.ts --host 127.0.0.1 --port 1444 --strictPort`。本轮生产 dist 没有预检入口，因此以 dev 服务运行同一保留测试，没有重建共享 dist 或把该执行声称为发布资源验证。保留测试源码未改动。

### C002/C003：原预检修复的再验证，可关闭

两项原修复曾由本 reviewer 实施，本段是按协调要求核对保留实现/回归，**不计作另一作者代码的独立审查**。

| 项 | 当前实现与实际断言 | 结论 |
| --- | --- | --- |
| C002，FrameEngine 迟到响应串下一任务 | `frame-engine.ts:9–10/23–28/43–48` 每次 render 递增 requestId，同时核对 event.source、frame token、pending requestId；`runner.ts:17/68–73` 将 requestId 原样回传给 RESULT、ERROR 和 busy ERROR。timeout 清空 pending，dispose 清定时器、拒绝任务并撤监听。保留 `preflight.spec.ts:68–84` 用假 runner + Playwright clock：首任务 15 s watchdog；第二任务开始后，20 s 到达的首任务旧 RESULT 不能完成第二任务；25 s 到达的对应 RESULT 才返回 `new`。两浏览器均实际通过。动态回归覆盖迟到 RESULT；ERROR 共享同一 requestId 验收分支，未冒称另跑了迟到 ERROR 的 FrameEngine 测试。 | **关闭**。不将 watchdog/删除 iframe 当作 DOM 硬中断。 |
| C003，重复并发缓存 key 记账 | `range-transport.ts:36–42` 插入前减掉当时 Map 中同 key 的旧大小，然后增加新 copy；之后按真实字节 LRU 驱逐。保留 `range-transport.test.ts:8–20` 同时发两个 262144-byte 同范围请求、让两次 read 都在 await 中，再依次 resolve；两次请求完成后 `cacheBytes=262144`，第三次请求命中且 read 总次数仍为 2，dispose 后字节归零、close 仅一次。同文件剩余测试还实际覆盖两槽、1 MiB 拆分、8 MiB 驱逐/命中、取消及非法/短读，共 4/4。 | **关闭**。未声称合并了重复 in-flight I/O，修复的是缓存记账。 |

### 修复复查冻结快照

下列实现/测试在本轮开始与全部回归结束后 SHA-256 一致。registry/queue/cache/index/output 与首次审查快照仍相同；新行号仅对应本段快照。其他并行任务的源码变更未由本 reviewer 修改。

```text
0f3bf8b83144dc4f2c34ee4e604ad3097f944c243e3061af2ddea01cf70ec6e1  src/renderers/diagrams/service.ts
2fb7b540d4c14a30224696d0f029745f315a86b68280809c25692bc616e1bd85  src/renderers/diagrams/viewer.ts
313ff5670dbf117708cedc0530c49257990e66569ce793fc4c6731687131c9b9  src/renderers/diagrams/visibility.ts
df2e9ec27b1abacd9e464201b0699a2cc9e9d62c10314c6f1b9036bf030eefed  src/renderers/diagrams/diagram.css
a7ce43675d0bf8b5fb048a2add0dcb4bae56a5faf08c4ba2d2d9ad0c7c33f80f  tests/diagrams/product.spec.ts
2d05eeefb301ece1af0245321b4b19c6514e65600306af406a5213e61ea25b3a  tests/diagrams/fixture.ts
263d15cff40fed280ad4b9e0484c32f562a66f2fc27bed10c8f8f989ee433999  tests/diagrams/playwright.config.ts
e8975e90f4175066bd4109cf899463dd6df9640c0098da6f3a26c96ebb66e6f6  src/renderers/diagrams/frame-engine.ts
b65db27da3e0afec12d38da59520b47e10e1a6c5e7f7466ddea2465d64423d77  src/renderers/diagrams/runner.ts
73745b8412de548270f2105783d95488b00ef394b382265e07e94c8843630b29  src/renderers/pdf/range-transport.ts
b9f8dbc5e4cb3e3619aaab3ea28dd92d79ce0fc58de93b871de25dd91b64f7e5  tests/unit/range-transport.test.ts
37dc4bbd0799a4fbc347f9fe374fbcf32d69fe8410ba5bd69adec149d89ec55c  tests/integration/preflight.spec.ts
```

本轮无新增已证实缺陷，M3 三项 P2 和 C002/C003 可按上列范围关闭。未执行 WKWebView、native driver、全量发布构建或安装包/RSS/P95 预算验收；这些边界不因本轮浏览器通过而变更。

## optional onOutput / acceptance probe 定向独立审查（2026-11-30）

结论：**本轮范围未确认新增 P1/P2。** 只读审查 M3 新增的 service 回调及 3 个新用例×2 引擎、root 的 testing probe/接线和指定正式候选 `ea66ebb4a22d` 的已构建 dist。只更新本报告，没有修改实现/测试/共享配置，没有启动 GUI、浏览器、任何 driver 或 build。自身曾实现的底层引擎/清理与自身维护的 native 测试脚本不重复计作独立实现审查。

### 回调提交与生命周期

- `service.ts:23–53/271–294` 只在提供 onOutput 时创建回调快照，不建立第二份服务内历史。路径先接受解码节点预算、创建/解码图片、确认同一 lease 并写入 viewer，再走 ready 的最终预算检查。ready/layout/onEvent 回调可能同步取消、切代或 dispose，因此 `:285` 在这些通知之后再次执行 current（document/generation/attempt、两个 abort signal、block 实例）和 isCommitted（ready、当前 lease、图片仍连接）检查。
- 快照只包含 primitive 字段，Object.freeze 后传出：实际再次清理并用于本次 Blob 的 SVG 字符串、尺寸/解码尺寸、节点数、engine/theme、doc/generation/block/attempt、cacheHit；没有 DOM、资源 token 或可变模型引用。普通非缓存与缓存命中走同一图片提交段，cache hit 不复用旧任务身份。
- `:286–292` 隔离同步回调异常，回调之后仅继续正常资源 sweep。服务 dispose `:178–181` 取消队列、释放块/图片/URL/测量环境、清空原 SVG LRU；异步旧任务在 cache 写入和图片提交前后均有 current 检查，不会在 dispose 后重新发布。同步回调若主动调用正常的取消/切换接口，后续 sweep 面对的是已失效/已释放状态，没有再次提交旧图的步骤。接口明确要求同步 observer；本轮不把它解释为异步 Promise 错误处理 API。
- 此处“committed”是该图片当时完成提交的观测事实，不是“该图从此始终可见”。后续源码模式、离屏回收、主题失效都可能移除图片；验收消费者仍需检查当前 DOM ready、解码/可见性及身份，不能只凭历史回调判断当前显示成功。

### 新增 6 项浏览器证据审阅

本轮逐行阅读 `product.spec.ts:296–347` 和相关 fixture 控制。未删原 46 项，也没有用占位断言替代真实输出：

| 新用例（各 Chromium/WebKit 一次） | 保留的实质断言 |
| --- | --- |
| immutable cleaned commits/cache hits/throw | 两个重复块分别 cacheHit=false/true；doc/gen/block/attempt/engine/theme/尺寸正确；frozen 且 Reflect.set 失败；SVG 与对应实际 Blob 读取结果严格相等、script 已删除、节点数经清理；observer 抛错后仍 ready；dispose 后历史、images/decodedNodes/cacheBytes/blocks 均清零，mint/revoke 平衡。 |
| 旧 generation/attempt 与 ready 通知内取消 | 用忽略 dispose 的 deferred fake engine 分别送迟到旧代次、旧 attempt，回调 count 均不增加；当前 generation=2/attempt=2 才发出指定 SVG；onEvent(ready) 同步 abort 后 blocks=0，既有历史清空，不增加新 output。 |
| 节点预算拒绝 | 实际 SVG 超出文档预算，块进入 error，无 output、无 mint Blob。最终 ready 段预算/lease 检查也已静态核对；不冒称该用例单独动态覆盖了每一种 ready 回调重入。 |

读取 M3 已生成 `/tmp/fast-file-m3-playwright-report.json`：startTime `2026-11-30T07:40:04.889Z`，52 expected，0 skipped/unexpected/flaky，38.365 s；上述 6 个 result 均 passed。它是 **M3 的执行证据，本 reviewer 本轮只读审阅，未独立重跑 52 项**。报告 SHA-256 为 `114d595f36b428e65962486470af510d37802261b441cf0d748e64f197be502f`。

### root probe 接线、清理与计数边界

- `product-renderers.ts:30–36` 在 await lazy import 后先检查 signal，再为每个 adapter run 创建自己的 controller；controller dispose 和 observer release 均归 context.resources。`acceptance-observer.ts:38–43` 注册 run 的同步 abort 清理和资源 dispose 清理。Host `disposeRun()` 先 abort，之后才异步释放 adapter/read；ResourceScope 按逆序逐个执行清理，重复 clear 是幂等操作。
- probe 的 onOutput 仅接受仍在 runs 中的 doc/generation；同 block 覆盖先减旧字节。按 `svg.length*2` 保守计 SVG 字符串保留量，超 4 MiB 单项省略，累计超限或达到 64 条时逐项驱逐；abort/dispose 清对应 run 及其全部字符串，迟到回调不能重新插入已清 run。该字节数不包含 Map/对象/解析临时对象开销，**不是堆占用或正式 RSS**。
- `output(blockId)` 按当前活动 doc、仍保留的最高 generation 的 committed 记录返回一个副本；不是修改/调用 controller 的入口。该记录仍是有界历史，可能在同代主题新结果尚未提交或图片已离屏释放时代表较早 commit，消费者必须结合当前图像及 stamp 验证。没有把“历史记录存在”计为当前渲染通过。
- `snapshot.maxActive` 是各 **单 run** active 的历史最大值，不是同一瞬间所有 run 的并发总和。reload 准备期间可有旧/新两个 run；不能据 maxActive=1 推导总并发≤1。N15 的 activeTotalMax 另作采样记录，采样也不冒称覆盖全部瞬时峰值。
- 独立纯数据执行真实 `createAcceptanceObserver()`（Node 原生 TS stripping；临时内存 window/document/controller stub，无 DOM/GUI），**11 项检查通过**：活动文档与最新已提交代次选择、输出副本不能改历史、两个 active=1 时 maxActive 仍为 1、abort 后清理和拒绝迟到写、重复 dispose 幂等、64 条驱逐、重复 key 正确记账、4 MiB 字符串驱逐、超大项 omitted 及最终 run/output/retainedBytes 归零。这是 observer 算法与生命周期检查，不是原生渲染或 RSS 实测。

### ea66… 正式候选的静态排除证据

对已存在的 `artifacts/0.1.0/ea66ebb4a22d/dist` 只读检查，没有重建共享 dist：

1. auditRelease static-check-pass，221 assets；本轮另逐项读取 221 个文件并校验实际 bytes/SHA-256 与 offline manifest 一致，确认 manifest hash 匹配 build receipt，两个锁、实际 app executable 和实际 DMG hash 也匹配 receipt。此步骤建立本次所检查目录的候选归属，不代替安装验收。
2. 12 项 Vite graph entry 无 testing/acceptance-observer 模块，17 个 JS 及 HTML 扫描均无 `__FAST_FILE_ACCEPTANCE_PROBE__`、`acceptance-observer`、`createAcceptanceObserver`、`__FAST_FILE_ACCEPTANCE__`，无对应动态模块/global 定义或引用。audit 的目录遍历还验证了没有绕过 manifest 的额外文件。
3. `source-inputs.json` 的 fingerprint 为 `ea66ebb4a22d35e37e71f7b24386851072c95a4ece2808c6ea62f2eb882c93d9`；其中 main、testing observer、product-renderers、service、Vite 这五份源码 hash 与本轮审查版本一致。`main.ts:11–13` 仅在编译常量 true 时 dynamic import observer；Vite 只在 FAST_FILE_ACCEPTANCE_BUILD=1 时定义 true。当前候选实际产物已删除该分支。通用 optional onOutput API 留在服务代码中，不等于发布包启用了验收 probe。

关键产物指纹：

```text
e9c9bdc159f4058353a583aafe441d6f739c4e67357054503cb7198a0744aae5  ea66…/build-receipt.json
2752c9558d592c46f43fbb993495353c852bb7dad9b8f6f537b73e6fd41c5287  ea66…/source-inputs.json
27eaeef129b342bbda71af1984a9562f57434e7427a4bf017f16e6bdac0f39c9  ea66…/dist/.vite/manifest.json
eeac5a52d71623058dde3da55c909ea9ba1f3539eb38cfc21a6f4cc8b5ed8243  ea66…/dist/offline-assets.json
270deb6f086ad1e2a4ab1f7209e291f82a1be8437864eeaab5a960b5089bbbf4  ea66…/Fast File.app/Contents/MacOS/fast-file
ca403a9e040c42991208d69abe40ff215fa370ed938fb40096b3deaf0e6db3f1  ea66…/Fast File_0.1.0_aarch64.dmg
```

该结论是**指定候选前端 dist 的静态 probe 排除**；没有启动正式页面读取运行时 window，没有据此替代最终二进制 handler/plugin/端口、安装后资源、签名公证、离线网络或正式 RSS/P95 验收。其他修复生成的新候选必须重新检查，ea66… 也不因此获得最终发布通过。

### 本轮独立命令、快照与剩余原生边界

```sh
npx vitest run -c tests/diagrams/vitest.config.ts
npx tsc --noEmit -p tests/diagrams/tsconfig.json
node tests/acceptance/audit-release.mjs artifacts/0.1.0/ea66ebb4a22d/dist package-lock.json
```

结果：逻辑 **38/38**（120 ms），scoped tsc 退出 0，静态 audit 221 assets 通过；另执行上列只读 hash/marker 扫描和 11 项临时 inline Node observer 检查，没有保存新脚本。未运行 Playwright/WDIO/CUA/Swift AX、应用或 build。

以下实现/测试起止 SHA-256 一致：

```text
4ef9f580cc5a8ace11ed723c3e1c994d794afb09e940eba9cc95047fcc270879  src/renderers/diagrams/service.ts
6bf83d898c0f6f501c167b4be16dafa8411ba4c1610834fe9a1a7483a9ae2e57  src/testing/acceptance-observer.ts
3775991bd10d40c4f4defd7e1e23e49d1aac46f54dc742b48ed28167615f35d1  src/app/product-renderers.ts
d03dc2ab8a6318173928032362d5981031638291558bb24688ffa469a6d7514e  src/main.ts
cba2816c47607f75d7b76c11c31a513db0d29345d04391a38eedbe782f7d47ee  vite.config.ts
149fd8c1308c0a53810e20c296daa44404a05006ae9694f99659025538881f75  tests/diagrams/product.spec.ts
72ced53ae81ff4167a8072bf5d8fda66e931bbaefbca24d41403313969d9176d  tests/diagrams/fixture.ts
```

协调提供的原生进展为 N12 已完成 23/24 个 SVG 标签、末图 sequence 因产品大纲导航未进入 viewport 仍待 M2/M3 调查，N19 已通过原生 appearance/media/modal focus；它们不是本轮 reviewer 执行结果。本轮没有用 test scrollIntoView 掩盖该导航问题，没有把 23 项或 browser 52 项冒充原生全矩阵完成；导航、正式 RSS 和最终发布边界继续保留。

## AC46 test-only 故障接线独立审查（2026-11-30）

结论：**已审冻结版本未确认新增 P1/P2；可交 root 继续原生验收。** 范围为 `src/testing/diagram-limit-inputs.ts`、`acceptance-diagram-faults.ts`、`acceptance-dot-stall.worker.ts`、acceptance observer 改动、product-renderers 的 renderDot options Pick、`limits.native.spec.mjs` 的 N27/N28，以及 `tests/diagrams/limits*`。只更新本报告，不改产品、test、权限、CSP 或共享配置，没有启动原生 GUI/driver 或共享 build。必要浏览器检查使用独立 headless 服务，不接管用户前台应用。

### 精确选择与默认引擎

- `acceptance-diagram-faults.ts:29–43` 比较完整源码经过 trimEnd 后与固定常量是否相等，没有按任意注释前缀、子串或正则选择故障。归一化允许围栏末尾换行/空白；增加普通 DOT 注释、修改主体、前置其他内容均不满足完整比较。测试实际覆盖的近似 marker 是“固定源码后追加普通注释”，该输入调用正常 Graphviz、返回正常节点数且 fault records 为空；不把一个近似例子的通过写成所有字符串变体均动态覆盖。
- 只有 DOT 的 renderDot seam 被注入；其他 source 直接调用既有生产 renderDot，其他三引擎不变。`ProductRendererObserver.diagramOptions` 只扩展原 seam 的 Pick；main 的 observer 未启用时仍为 undefined，产品 factory 不会传入该 override。生产模型/输出预算及原 DOT worker 没有为这些用例放宽。
- 故障模块的工厂首先要求 `__FAST_FILE_ACCEPTANCE__`，没有可写全局开关、任意脚本执行、IPC、额外权限或外部资源。唯一全局 probe 仍只读；固定 marker 也只是验收构建的控制输入，不能解释为生产支持的图语法。

### 实际输入/模型与受控输出的证据区分

- `diagram-limit-inputs.ts:7–24` 的定义字节和行数分别真实跨越 32 KiB/1000 行，字节样本每行长度有界；模型例使用既有 DOT parser 验证 201 项和子图笛卡尔展开的 420 边。`limits-inputs.test.ts` 不以字符串 token 个数替代 parser 验证，三个控制 marker 本身实际解析为合法 2 项/1 边。
- SVG byte/node 两例走 `faults.ts:32–39`，先实际 parseDot，再提供固定 >2 MiB 或 >10,000 节点的 SVG 给**原生产输出清理/预算**。它们没有调用 Graphviz 生成超限 SVG，record、fixture 描述、headless/native 标题和 JSON scope 均明确写为 controlled-fault-injection / controlled-output-supplied-for-production-policy。健康间隔块及恢复块仍用真实 DOT；不把控制 SVG 计为引擎自然输出证据。
- N27 检查原源码和对应局部错误、无图像/无 committed output；紧随各错误的健康块必须 ready、已解码、在预览可见并有实际 DOT 标签，普通正文仍存在。N28 失败态不能拥有 output/decoded image；重试同一块和后续健康图都必须真实成功。附件始终 fullAcVerdict=pending-all-required-subcases，不把这些子例升格为完整 AC46。

### Worker 硬终止、恢复和清理

- 首次完整 stall marker 创建真实本地 module Worker；worker 发 READY，实际 parseDot 后经独立 MessagePort 发 COMPUTE_STARTED 回执，再进入无限循环。没有定时 reject、fake Worker 或同步主线程忙循环冒充 worker 计算。
- 控制器复用既有 `renderDotWithWorker(...,3000)`。该生产函数在收到 READY 后开启计算计时并 post source；主页面记录 ready/post，独立端口收到模型匹配的回执才写 computeStartedAt，包装平台 terminate **先真正调用 API、返回后再记** terminateCalls/terminatedAt 和活动计数。receipt 两端在 terminate 清理；message listener 在 finally 移除。消息/计时都在主页面 performance 时钟记录，不跨时钟相减；computeStartedAt 是收到回执的时间，不是 CPU 开始的内核时间。
- headless 的真实 stall 结果检查 READY≤POST≤COMPUTE_STARTED≤terminate、terminateCalls=1、activeInjectedWorkers=0、DOT_HARD_TIMEOUT；POST→terminate 位于 2990–6000 ms。它证明调用了真实平台终止并恢复交互/布局，不额外声称浏览器提供了独立线程退出确认。随后 stallConsumed 路径调用真实 renderDot，在同块 retry 得到可见图、预期标签和 actual-dot-success，再完成后一健康图。
- adapter run 的 abort 通过 service signal 到现有 Worker cleanup；observer 的 abort/dispose 清掉 run/output，资源 scope 再清 fault history。fault records 最多 16 条、只存元数据；无活动 worker 才重置 history/stallConsumed，避免清除仍在执行的观测记录。独立切换取消补测在实际 compute 回执之后切到 plain，再 dispose：Chromium/WebKit 均 activeInjectedWorkers=0、records=[]、stallConsumed=false、outputs=0、retainedBytes=0；dispose 后 runs=[]。未发现晚到写入复活旧 run 或无界 history。

### 实际独立执行

```sh
npx vitest run -c tests/diagrams/vitest.config.ts
npx tsc --noEmit -p tests/diagrams/tsconfig.json
npx playwright test -c tests/diagrams/limits-playwright.config.ts
node --check tests/acceptance/limits.native.spec.mjs
```

结果：图表逻辑 **41/41**（4 文件，169 ms），范围类型检查退出 0；新增 AC46 headless **6/6**（Chromium/WebKit 各 3，12.5 s）通过。定向 ESLint 对四份 testing 源、product factory、native spec 和 limits TS/MJS/config 全部退出 0。初次 glob lint 包含 HTML 时提示无匹配配置（0 errors），随后显式文件清单 lint 无 warning；不把忽略 HTML 的提示当静态检查成功覆盖了 HTML 语义。

6 项覆盖真实产品 Controller/lazy factory/M2/M3，只有文件 IO 是夹具 facade：输入/模型限制及健康图、显式受控 SVG 拒绝、真实忙 Worker terminate/同块真实重试，以及实际忙任务切文档取消和非精确 marker 正常 DOT。JSON/附件为 `/tmp/fast-file-ac46-headless.json`、`/tmp/fast-file-ac46-headless`。此外临时 inline Node+Playwright 在独立 1436 端口复用同一夹具补核实际忙任务切换及完整 dispose，结果为 `/tmp/fast-file-ac46-review-cleanup.json`。没有保存新仓库脚本；服务和浏览器均已结束。

补充检查首次因沙箱监听被拒绝而请求权限，随后工具返回了已完成的两引擎清理结果；协调要求不等待审批/重复 hash 后，本 reviewer 未重试或绕过审批、未新增检查阻塞收尾。这里仅计实际返回的完成结果，不据未完成请求虚报通过。

M3 同期重跑既有 52 项不计为本轮 reviewer 的独立执行。root 最新提供：v5 原生 N27/N28 已真实通过，N29 实际 pending 切换取消正在执行；本轮未运行或独立读取该新原生回合的所有原始证据，故这两项是协调交接结果，N29 保持执行中，不把 headless WebKit 当 WKWebView。

### 正式 release 排除边界

静态依赖搜索显示产品到 `src/testing/` 的唯一运行时入口仍是 `main.ts:11` 的编译常量动态 import；其下 observer→fault controller→固定输入/测试 worker 属于同一受控模块树，product factory 的 observer 类型 import 不形成运行时反向入口。flag=false 可剪掉整个 testing 子树，通用 renderDot seam 的类型扩展不强制加载故障代码。

本轮只读核对 root 加强的 `scripts/release.mjs`：manifest 的 testing/acceptance/preflight 模块 guard 仍在；其 JS 扫描遍历全部 offline manifest 的 `.js/.mjs` 资产，包含独立 worker，不只检查入口 chunk；遇到 `__FAST_FILE_ACCEPTANCE_PROBE__|FAST_FILE_AC46_|AC46_ACCEPTANCE_BUILD_REQUIRED|acceptance-dot-stall` 直接失败。该门禁覆盖本次故障选择常量、控制器 guard、全局 probe 与 worker 资产标识；实际正式候选仍须由 root 清 flag 构建并执行它。

**没有运行共享 release 构建，也没有把旧 ea66…/7bb… 候选的“无 probe”证据外推为新增 AC46 文件已在新候选 DCE。** root 正在构建的 v5 验收 app 本就需要此模块；验收故障/有界观测开销不是正式 RSS 证据。最终生产候选每个 JS/worker/manifest 的实际排除与 hash 由 root 当前发布流程记录。

### freeze 与证据版本

先读取在途文件并开始检查，后收到协调明确“M3 已 freeze 源码”检查点；freeze 后已有一次只读快照与初读四份 testing 源、factory/main/Vite/native spec 相同。按协调指示不再为重复 hash 等待审批，最终构建 hash 由 root 记录，不声称本 reviewer 对其后每份产物又做了一轮 hash。

```text
2482fb34292ff9dfe1525ef11d17f87d6888b874da73c9053ab89a4f2008414b  src/testing/acceptance-diagram-faults.ts
4be94cd9bdb983fae5ff0109995065a992c146c89f185dfbbf0cd04b4845cbba  src/testing/acceptance-dot-stall.worker.ts
6afc32095068dee8acf2d7bd2c66be3b265f05c85fe2cc737ebfaf7e691a0be1  src/testing/acceptance-observer.ts
826956cd4e0ffd1c1982b57ee10bcb25f5dbd98a844a014289240de555833316  src/testing/diagram-limit-inputs.ts
b56177085559ead1907d877061b59658ca6dcaec19bd179ad58752bb83799663  src/app/product-renderers.ts
d03dc2ab8a6318173928032362d5981031638291558bb24688ffa469a6d7514e  src/main.ts
cba2816c47607f75d7b76c11c31a513db0d29345d04391a38eedbe782f7d47ee  vite.config.ts
8ba31a7a185ba9bce9fdafdc2a6239f6f380655e93b2b56a104b70f01debc6a5  tests/acceptance/limits.native.spec.mjs
78de611f200e7c74c3303aac16d63ffc9dd287bef0f12489cfc5a7724d418a95  tests/diagrams/limits.spec.ts
e1718e1dbd5ce931761717ab25001a52161d5491dceeb0fb8d1fceaedb327e9c  tests/diagrams/limits-inputs.test.ts
f2f7990f7e4a691268aad92558f5573f696a19a540baa9609b50259321488dc8  tests/diagrams/limits-fixture.ts
bc40b97dff1847e0bf858f7b1eb2f746d41232d62e06d121389953820e035944  tests/diagrams/limits-fixtures.mjs
e39967643b69d26aab1f0641d19abe82a744da96c00b7f4df814a6ac67be6417  tests/diagrams/limits-playwright.config.ts
12b71a5b9a2b0e49bcd96ce975092f6b47974085d9dd652bb705dfde4ed190d0  tests/diagrams/limits-vite.config.ts
92947eb25a5144b80df51ce7fb128a520052f588774232f78963079eb286e544  scripts/release.mjs
```

本次只关闭这批 test-only 接线的独立 review，不额外修改或扩展生产范围；AC46 完整原生子场景、正式资源排除、性能/RSS 和发布总验收继续按各自证据推进。
