# M1 实施记录

日期：2026-11-30。本文只记录实际实现与验证，不代表整个 0.1 或 M0 已完成。

## 检查点一：领域及原生基础

- 领域 Store、RendererHost、会话 TS schema/coordinator：独立 Vitest 4 个文件、55 项测试通过。
- 原生保留 cap-std 固定父目录句柄、末级 nofollow、普通文件限制，以及 begin/read/end 接口；samples 接口最终限制在 native-test 模式。
- 新增原生系统多选、重新选择、逐项登记、真实路径去重、带本地 salt 的 SHA-256 稳定身份、30 秒单次拖放 token。
- 新增按 read lease 管理的资源解析与读取：根内 CSS 来源基址、路径/符号链接约束、MIME 特征、20 MiB 单项及 100 MiB 累计预算、重复资源只计一次、关闭 lease 使资源 token 失效。
- 新增原生会话单写者：拒绝低 revision/伪造引用、同目录临时文件与 sync/rename、坏文件保留独立备份、缺失条目保留、恢复重新签发引用。会话文件防御上限为 16 MiB，不限制侧栏条目数。
- Cargo 新增 rfd 0.15.4、serde_json、sha2 0.10、percent-encoding、url；未改变既有 Tauri 2.11.6/build 2.6.3/macros 2.6.3/utils 2.9.3 组合。未新增 Node 依赖。

已运行命令：

    cargo check --manifest-path src-tauri/Cargo.toml --features native-test --offline
    cargo test --manifest-path src-tauri/Cargo.toml --offline

结果：native-test check 通过；Rust 12 项测试通过（含原有 4 项），0 失败。原生资源及会话测试使用临时目录中的真实文件与句柄。

NativeClient/DocumentSource/ResourceScope 的本范围 TypeScript 严格检查通过。后续外壳和真实 WKWebView 的最终结果见下文。

## 接线约定

- DocumentStore 仅接受纯 action。Controller 在激活/关闭/合并前，通过 Host capture 同步保存旧位置，再派发 action。
- Host 使用 Store 的递增 generation；候选准备成功后才替换正文。重载保留旧正文，并在替换前恢复最新位置。
- AuthorizedDocument.readRange 保持既有签名。ResourceScope 兼容性新增可选 resolve(relativeUrl, baseResourceId?, signal?)，返回 URL、resourceId、MIME、大小及角色；已有只实现 own/dispose 的 scope 不受影响。
- nativeDocumentSource 适配原生 lease、范围校验、取消及资源释放。Adapter 不获取任意文件路径读取能力。
- SessionCoordinator 的 writer 接到 nativeClient.saveSession(snapshot)；native 命令同时校验独立 revision 参数与快照 revision。
- restoreDocumentState 接收 native restore 的 snapshot/references，只对活动文档发起 RELOAD，不刷新恢复的 MRU。
- 包/锁/Vite/全局测试入口仍由 M0B 维护；产品入口为 index.html/src/main.ts，预检入口 scripts/preflight.html 独立保留。

## 最终小交付：可运行 MD/PDF 外壳

本轮代码已停止扩展，供 M6 接管原生/外壳路径；不等待 HTML 或图表接入。不是 AC-01–49 全部通过记录。

已接入产品入口 index.html / src/main.ts，提供多文档固定/最近分组、稳定 pin/MRU、关闭回退、同名最短路径提示、公共工具栏、空/加载/错误/重载状态、侧栏/大纲布局、基本大纲折叠/定位/高亮，以及前端打开/关闭/pin 快捷键。窗口恢复尺寸受当前屏幕约束。

RendererRegistry.registerLoader(kind, loader) 在 prepare 时动态加载适配器，loader 接收 RenderContext；模块迟到时仍释放实例，不把格式模块并入外壳入口：

- Markdown：动态加载 renderers/markdown/index.ts 的 createMarkdownAdapter，注入真实原生/受控 data 图片服务与统一链接服务。
- PDF：动态加载 renderers/pdf/adapter.ts 的 createPdfAdapter，注入当前大纲与外链意图回调。外链再次检查可信用户事件、活动 ID/generation、signal，再执行原生 link/gesture 路由。
- HTML 未注册，明确显示阅读模块尚未接入；Markdown 图表未注入 M3 service，保留模块原有阶段占位。没有自行实现 HTML/图表引擎。

本次构建外壳入口 main JS 约 53.77 kB / gzip 17.91 kB；PDF 的约 2.73 MB JS 位于独立懒加载 chunk。这是一次实际构建值，不是完整发布体积或性能验收。

### 原生与会话接口

NativeClient 保留 samples/beginRead/readRange/endRead 名称；新增：

| TS 门面 | Rust 命令/行为 |
| --- | --- |
| pickDocuments / claimDrop / reselectDocument / releaseDocument | pick_documents / claim_drop_batch / reselect_document / release_document |
| resolveResource / readResource | resolve_resource / read_resource_bytes；后者仍为 binary IPC |
| registerLink / issueLinkGesture | register_link / issue_link_gesture；解析时只登记，gesture 5 秒单次有效 |
| resolveDocumentLink / openExternalLink | resolve_document_link / open_external_link；均要求 readToken、linkId、gestureId |
| restoreSession | restore_session，返回 snapshot、references、可选 warning |
| saveSession | save_session，原生校验独立 revision 与 snapshot.revision，再返回 committedRevision |
| setWindowSize / finishClose | restore_window_size / finish_close |
| onDrop / onClose | fast-file:drop-batch / fast-file:close-requested 事件 |

本地链接激活时仍从 lease 的固定目录句柄解析并打开根内受支持文件。外链只允许已登记 http/https，在 macOS 调用固定 /usr/bin/open，不使用 shell 或任意协议。

原生拦截窗口关闭和应用退出请求，生成不透明 requestId；Controller 等待现有操作、捕获阅读位置、flush 会话后确认退出。6 秒超时或失败显示重试、取消退出、直接退出，不自动覆盖失败状态。关闭条目或重新选择合并后，先 flush 最新会话，再释放源 ID 的原生引用，避免在途保存引用提前失效。

### 兼容性扩展

- AuthorizedDocument.readRange 与 RendererAdapter 方法签名保持兼容。
- ResourceScope 可选 resolve(relativeUrl, baseResourceId?, signal?) 返回 Blob URL、resourceId、MIME、角色、字节数和 decodedNodes。图片租约引用计数归零时释放 URL；文档 scope 最终兜底释放。
- RendererEvent 新增 current-heading，载荷为 id: string | null。M2/M4 回调通过各自 RenderContext.publish 转入 Host，沿用过期候选隔离和已提交正文的代次检查；没有修改适配器源码。
- MarkdownResourceService 实现 image、link、activate。data 图片只接受被动图片 MIME，校验编码、解码后 20 MiB 边界与内容特征；SVG 严格 UTF-8、清理主动/外部内容并计数节点，再生成 Blob。文件与 data 图片共同遵守文档预算。

### 生产与测试隔离

preflight_samples、native_test_register、native_test_request_close 仅在 native-test feature 编译/注册，生产 handler 与 main capability 不含这些权限。WDIO plugin 同样保持 feature 保护。生产 tauri.conf.json 已移除 resources/ → samples/ 映射；预检映射只在独立 native-test 配置保留。生产标题为 Fast File。

tauri.m1-test.conf.json 使用独立应用名 Fast File M1 Test、identifier dev.fast-file.m1-test、驱动端口 4446 和测试专用 capability；withGlobalTauri 仅在该测试配置启用。本轮产物是未签名 debug 测试应用，不是正式安装交付。

### 独立 review 两处 P2 的修复

- RN01：SVG sniff 不再把 512 字节处截断的合法 UTF-8 当错误；完整文件另做严格 UTF-8 校验。新增真实 SVG 文件测试，刻意让中文多字节字符跨第 512 字节，同时验证真正非法 UTF-8 被拒绝。
- RN02：资源缓存改为每 key 一个共享读取任务、每消费者单独取消。最后一个 pending 消费者取消时只移除该任务；失败也按任务身份移除缓存。新增取消后重试/旧字节迟到、并发一方取消另一方成功、失败后重试三项测试，不清空其他资源。

修复已自测；独立复查关闭 RN01/RN02 由协调方安排。

## 最终验证

| 实际命令 | 结果 |
| --- | --- |
| node node_modules/vitest/vitest.mjs run --config tests/domain/vitest.config.ts | 6 文件、66 项通过，0 失败；包含原 55 项及新增 NativeClient/资源/UI model 用例 |
| cargo test --manifest-path src-tauri/Cargo.toml --offline | 14 项通过，含原有 4 项和 RN01 真实文件回归 |
| cargo check --manifest-path src-tauri/Cargo.toml --features native-test --offline | 通过 |
| cargo clippy --manifest-path src-tauri/Cargo.toml --offline -- -D warnings | 生产配置通过 |
| npm run typecheck | 最终全局通过 |
| node node_modules/eslint/bin/eslint.js src/domain src/app src/ui src/resources src/native/client.ts src/main.ts src/renderers/contracts.ts src/session tests/domain | 本范围通过 |
| PATH=/Users/newmac/.cargo/bin:$PATH npm run tauri -- build --debug --bundles app --features native-test --config src-tauri/tauri.m1-test.conf.json --no-sign -- --offline | 成功生成 Fast File M1 Test.app；包含实际 MD/PDF 懒加载和离线资源清单 |
| npx wdio run src-tauri/tests/wdio.conf.mjs | 真实 macOS WKWebView create 3/3 通过，退出码 0 |
| npx wdio run src-tauri/tests/wdio.restore.conf.mjs | 独立应用重启 restore 1/1 通过，退出码 0 |

另运行过全局 npm run lint：当时失败项为 tests/acceptance/results 下生成的 Playwright trace JS，被全局 lint 扫入；本范围无错误。没有擅自修改全局 ignore 或其他 owner 的产物。

真实 native 四项覆盖：原生批量登记混入目录、符号链接去重、同名路径、多文档/pin/MRU/关闭回退、MD 本地与 data 图片实际解码、根内本地文档链接、切换位置保持、原生重载成功及失败保留正文、产品 PDF 三页样本的首屏 canvas、退出时立即捕获未防抖位置并 flush、进程退出后重新启动恢复 pin/活动项/阅读位置、关闭最后条目为空。

测试使用 native-test 专用入口登记本轮临时文件，然后进入正常 drop claim/Controller 流程；没有 mock 产品 IPC 或文件读取。测试明确选择唯一 main WebView，避免可选 companion wdio mock/focus plugin 的辅助接口警告。正常退出用例确认驱动端口关闭后才清除已结束 session 的 teardown 标记，解决框架向已退出应用 DELETE session 导致的假失败。

证据位于 test-results/m1-native/create.json、restore.json、fixture.json、shell.png、restored.png；截图已检查，无布局遮挡。早期驱动辅助接口和选择器失败不计为通过，以上为修正后的最终独立两轮结果。

## 留给 M6 / 后续验收的边界

- 系统多选与重新选择对话框、真实 OS 拖放事件入口尚未做人工交互验收；native 测试直接进入相同登记/claim 路径，不能代替原生对话框验证。
- 系统菜单 Cmd+Q/窗口按钮、原生菜单与前端快捷键去重、外链实际启动系统浏览器尚未逐项验收；本轮验证了同一关闭协议的 native 请求、flush 和真实进程退出。
- HTML/M3 图表 service 接入、完整 U02/S03/N03、跨格式 20 文档循环、缺失条目的真实重新选择合并、完整大纲键盘/菜单/焦点，交由 M6 接管。
- PDF 首屏只使用本轮三页样本，不代表复杂/加密/CJK/JPX/1000 页产品路径已完成真实 WKWebView 验收。
- 发布安装包、签名公证、离线安装、49 项 AC、P95/RSS/重载峰值、容量压力与完整资源样本均未完成本轮验证。没有以 debug 构建体积替代最终发布预算。

本轮未创建或消息其他 chat，未 push，未修改 execution/review-findings。后续所有权由协调方交给 M6。
