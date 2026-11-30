# 0.1 实施追踪

启动日期：2026-11-30。依据 [实施计划](./08-delivery-plan.md) 推进；本页记录实际实施状态，设计文档中的原始估算不表示任务已完成。

## 执行约定

- 本 chat 负责调度、接口一致性、阶段验收和最终集成；实施 chat 共享当前项目目录。
- 按依赖启动后续阶段，不让尚未具备接口的阶段提前改写共享工程。
- 每个阶段必须实现、运行相关检查、自查并修复；随后由独立 review chat 审查实现与 spec 的差距，再回到对应阶段修复和复查。
- `package.json`、锁文件、原生入口和应用入口的写入在各阶段交接时明确归属，避免多个 chat 覆盖。
- 未执行的验收记为未验证；环境或库限制记为具体阻塞，不能用占位实现或跳过测试标成完成。
- 不部署、不推送远端、不伪造签名或公证。安装包按实际签名状态标注。

## 阶段看板

| 阶段 | 范围 | 实施 chat | 状态 |
| --- | --- | --- | --- |
| M0 | T-01–T-05：最小工程、环境、渲染/权限/预算预检 | [Fast File M0：技术预检与最小工程](thread://01a22ad1-2e11-7831-bf84-83f88c287696?hostId=local)；[Fast File M0B：离线渲染预检](thread://01a22adf-c559-7df2-be12-dc7eb9280c2c?hostId=local) | 工程及离线预检已交付；真实WKWebView预检通过，最终产品验收由M7执行 |
| M1 | B-01、N-01/02、S-01/02、U-01：共享基础 | [Fast File M1：共享基础与多文档外壳](thread://01a22adc-58ac-7db1-943d-882227484921?hostId=local) | 原生14/TS66测试及真实WKWebView create3/restore1通过；已交M6 |
| M2 | M-01–M-04：Markdown 对照阅读 | [Fast File M2：Markdown 对照阅读](thread://01a22ae8-eb7f-75f3-b20c-a98ffbf9277a?hostId=local) | 29逻辑/36浏览器通过；2项P2均修复并独立复查关闭 |
| M3 | G-01–G-05：四类图表 | [Fast File M3：Markdown 图表集成](thread://01a22af7-07da-7b72-ab9d-6aad93815924?hostId=local) | 3项P2均修复并独立复查关闭；38逻辑/46浏览器通过 |
| M4 | P-01/02：PDF 阅读 | [Fast File M4：PDF 阅读与大纲](thread://01a22af1-de1d-7be2-8eb1-0aebaa7b8009?hostId=local) | 旋转FitH定位P2已修复并独立复查关闭；25PDF/4transport及dev/compiled各14通过 |
| M5 | H-01/02：HTML 静态预览 | [Fast File M5：HTML 静态阅读与资源](thread://01a22b02-0fc1-7e50-87c2-e1ff224a116e?hostId=local) | 父CSP桥接P1、media条件P2均修复并独立关闭；31单元及dev/compiled各28浏览器通过 |
| M6 | U-02、S-03、N-03：跨格式集成 | [Fast File M6：跨格式集成与体验闭环](thread://01a22b16-aaaa-77c3-a981-574150102972?hostId=local) | 源已冻结；207TS/16Rust/18浏览器及native create3/restore1通过；独立F01/F02/F03关闭，Paste待正式CUA复验 |
| M7 | Q-01–Q-03：验收、性能和安装产物 | [Fast File M7：验收与发布验证](thread://01a22b07-846c-7732-9cb4-3583893f1f47?hostId=local) | 完整候选已接收，开始独立产品WKWebView/边界/性能和安装验收 |
| Review | 独立审查、问题复查 | [Fast File Review：独立审查与复查](thread://01a22ad1-880a-7570-b999-b80f9bff6939?hostId=local)；[Fast File M1 Review：状态与生命周期](thread://01a22aec-0830-7272-a85d-690abe3d55f8?hostId=local) | M1/M2/M4及原生复查已完成；M3/M5修复闭环进行中，M6待交付独立审查 |

## 交付记录

已初始化 Git 及规格基线提交，启动 M0。Rust 1.100.1 最小工具链已安装，Xcode Command Line Tools 已存在。独立 review 已完成检查清单，尚无阶段完成或功能验收通过记录。

M0 初审已报告：登记路径被替换为其他文件的符号链接或目录后，begin 仍可能签发读取引用。已交 M0 修复及回归验证。该 review 轮随后被系统内容检查中止（可能涉及网络安全风险），未完成检查不得计为通过；现有结果待整理入问题台账。

M1 先行范围仅为 `src/domain/`、`src/app/document-store.ts`、`src/app/renderer-host.ts`、`src/renderers/contracts.ts`、`src/session/`、`tests/domain/` 的模型与状态逻辑；不修改 M0 的原生工程、入口、适配预检或依赖文件。M0 完整交付后再移交其余基础功能。

原 M0 发生三次服务端流断开，review 续行发生提供商 503。为继续推进，T-01 的 Rust/Cargo 改为协调 chat 负责，渲染与前端构建交给 M0B；M1 保留原先纯逻辑路径。原 M0 未标记完成，也不继续并发写工程。

协调 chat 已修复登记读取问题，补充 capability 父目录、末级 nofollow、普通文件/容量检查及读取后指纹复核。实际执行 `cargo test --manifest-path src-tauri/Cargo.toml`：4 passed、0 failed，涵盖登记/range/token、非普通文件替换、普通文件显式重载和容量/格式。补齐 Tauri 应用图标后编译通过；固定 Rust 工具链缺失 cargo 二进制的问题已修复。仍待独立复查、native-test 构建及真实 WKWebView 验证，不能据此宣布整个 M0 通过。

后续原生检查：`cargo check --features native-test` 通过；生产 feature 的 `cargo clippy -- -D warnings` 通过。M1 已报告纯逻辑49项测试通过，正在收敛小交付；M2按已落盘契约只写 Markdown 模块，不改应用入口。M0B仍独占前端依赖与全局测试配置。

M1 纯逻辑交付最终为55项测试，协调 chat 以独立命令复跑通过。已解锁原生/产品外壳范围给M1；M0B使用独立preflight页面，仅继续渲染预检，不改产品入口或Rust。55项逻辑测试不是55项产品验收，AC仍须后续逐项执行。

## 协调发现的问题

| ID | 问题 | 处理状态 |
| --- | --- | --- |
| C-001 | 登记后文件路径变为符号链接/目录时仍可能签发读取引用 | 修复及原回归保留，独立native review确认，关闭 |
| C-002 | FrameEngine 同一frame的迟到布局结果缺乏请求关联，可能匹配下一次render | 独立重跑迟到结果关联浏览器回归2/2通过，关闭 |
| C-003 | PDF transport并发同范围缓存写入会重复累加cacheBytes，导致过早驱逐 | 独立重跑并发缓存计数回归及所在4项测试通过，关闭 |
| M2-F01 | 合法被动data图片在进入资源服务前被guard/parser拒绝 | PNG与SVG路径均修复，独立复查关闭 |
| M2-F02 | 图表收缩后浏览器先钳制scrollTop，按旧map取错阅读锚点 | 独立复查原复现偏移0，关闭 |
| RN-01 | SVG前512字节截断UTF8导致合法图片误拒 | 独立复查确认UTF8截断回归，关闭 |
| RN-02 | 取消请求的失败Promise污染共享资源缓存 | 独立复查确认取消/并发/重试回归，关闭 |
| M4-F01 | 旋转页FitH目的地跳转遗漏横向定位 | M4修复后，原复现与新增回归均独立通过，关闭 |
| M3-review-A | hidden staging仅恢复可见性后图表仍pending | 修复后独立重跑原复现与46项浏览器回归通过，关闭 |
| M3-review-B | 最小窗口图表fit仍双向溢出 | 修复后独立重跑原复现与46项浏览器回归通过，关闭 |
| M3-review-C | 主题切换关闭图表modal后WebKit焦点丢失 | 修复后独立重跑原复现与46项浏览器回归通过，关闭 |
| M5-F01 | 产品父CSP阻止HTML内联桥接，导致HTML_BRIDGE_TIMEOUT | 随包外部桥接修复；独立dev/compiled父CSP回归及M6真实WKWebView READY通过，关闭 |
| M5-F02 | style/link的media条件丢失，打印CSS隐藏屏幕正文 | style/link媒体条件原复现与新回归独立通过，关闭 |
| M6-F01 | 较早排队的切换覆盖较新的本地链接打开 | 独立复查原时序通过，关闭 |
| M6-F02 | 过期本地链接新建的原生登记未回收 | 统一事务及登记所有权修复，独立R2复查关闭 |
| M6-F03 | 关闭后台B的flush结束后释放已重开的B | 所有权与missing分支修复，独立R3实际入口/20组时序复查关闭 |
| M6-C01 | Host提交重插已连接候选，WK PDF恢复位置随后回顶 | M6真实WKWebView定位并修复，待完整原生/独立回归 |
| M6-C02 | 原生Edit菜单缺Paste，系统picker路径粘贴不生效 | root CUA实测确认；已补标准编辑菜单，待正式app CUA复验 |
| M7-T01 | RSS汇总可把不同环境/进程误拼成三轮 | 独立重放原复现及25工具回归通过，关闭；不是产品RSS结果 |
| M7-T02 | 发布审计未精确核验HTML入口及固定runner | 独立重放原复现及25工具回归通过，关闭；root离线核验同步加固 |

浏览器预检首轮由M0B报告8项集成通过（Chromium/Playwright WebKit），覆盖24图表样本、HTML、PDF range和CJK；不等同于目标WKWebView发布验收。

独立 `review-m1.md` 已完成：55个既有测试及2个纯逻辑组合用例通过，当前审查版本未确认P1/P2；原生、UI、实际格式渲染仍未在此报告验收。M2首轮18逻辑测试通过并修复重复标题平方级扫描。M4只新增PDF产品适配器/调度/大纲模块，range-transport与probe仍由M0B维护。

M2最终交付：24逻辑、18浏览器布局、当时全仓88单元与全局类型检查通过；后续由M1注入原生资源，由M3注入图表。独立review已派发。M1已形成新的native-test cargo check通过检查点，M0B继续真实WKWebView测试；JS API/CLI正对齐Rust的2.11系列。

M0B报告扩展真实WKWebView预检通过，包括CJK、JPX/WASM、长文、DOT约3003ms终止及资源检查；正式安装包预算仍待发布构建实测，DOM初次布局压力与普通交互预算分别记录。M1原生12项Rust测试通过，包含原4项回归；产品UI接线中。M2的最终review报告见review-m2.md，2项P2未复查关闭前不标阶段通过。

## 当前集成检查点

协调 chat 已独立执行一次全库 lint、typecheck 和单元测试（25文件、194项通过），以及正式前端构建和221个离线文件哈希核验；随后仍有在途改动，最终交付需重新验证。该次构建外壳 eager JS gzip 21,008字节，图表完整归属资源 gzip 2,312,920字节，均低于预算。安装包、20次P95、进程RSS、完整49项AC仍未完成，不能据此宣称发布通过。

生产依赖审计为0项；完整依赖树仍有WDIO9开发测试链的25项传递告警。当前tauri-service与WDIO9兼容，不能直接以WDIO10强制升级代替兼容验证；这些告警不进入产品资源，也不计作已解决。

M5父CSP问题已由独立浏览器对照和M6真实WKWebView分别证实。修复必须保留opaque隔离与产品CSP，使用随包可信桥接；不以放开用户脚本换取加载成功。最终HTML模块仍需独立复查与真实产品回归。

2026-11-30 后续检查点：全库 lint、typecheck、26文件200项单元测试通过。M3-R01/R02/R03与C002/C003均已独立复查关闭，见review-m3.md。许可证清单已补生产Rust依赖和vendored sequence完整声明，最终构建预算需重新测量。M5外部runner和media修复已落盘，父CSP浏览器/原生回归仍进行中。

M6候选已完成真实WKWebView create3/restore1（含正常退出与重启），最新独立登记所有权复查F01/F02/F03均关闭。root CUA已执行系统picker取消/打开、本地链接/同名条目、原生CmdW及CmdQ；具体证据和未测边界保存在test-results/cua/checkpoint-01.json。复制仅确认PDF文本真实选择，Paste修复后的系统剪贴板一致性仍待复验。M7工具T01/T02已独立关闭；完整产品AC与正式性能/安装测量继续执行。
