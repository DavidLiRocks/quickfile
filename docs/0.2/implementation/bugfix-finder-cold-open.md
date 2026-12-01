# Finder 冷启动打开文件的登记失效修复

## 问题

Fast File 未运行时，通过 Finder 的“打开方式 → Fast File”打开已存在于上次会话中的文档，可能出现 `REGISTRATION_EXPIRED` / `begin_text_read`，正文无法读取；应用已运行时打开正常。

冷启动的原生系统事件可在前端恢复会话前完成登记。旧实现按以下顺序触发问题：

1. LaunchServices 事件为路径登记 owner A，并把 A 放入待处理事件。
2. 会话恢复再次登记相同路径，生成 owner B，A 立即失效。
3. 前端恢复后接纳队列中的 A，调用 `begin_text_read` 被原生正确拒绝。重新加载仍携带 A，因此不能自行修复。

之前的独立原生探针使用新 bundle ID 和空会话，没有覆盖“队列文件同时出现在已保存会话”这个前提。

## 修复

`Broker::restore_binding` 使用专用恢复登记路径。若相同真实路径已经有有效运行期登记，在原生 registry 同一互斥锁的提交阶段复用其 `registration_id` 和 `file_ref`。恢复已有会话不再被当成新的打开意图；这避免先查后写的 TOCTOU，也不会把更旧 owner 重新恢复。

普通 Finder、文件选择器、拖放及引用链接登记仍生成新的 owner。路径身份、符号链接、格式、文件大小、资源读取与保存的当前 owner 检查不放宽。格式校验在恢复登记提交前完成，类型不匹配也不会替换当前登记。

界面补充 `REGISTRATION_EXPIRED` 的具体中文提示；正常冷启动路径通过修复登记时序恢复，不使用忽略错误、自动重试或伪造 owner。

## 验证

原始失败和修复后日志在忽略目录 `test-results/cold-open/`：

- 在原有真实 session roundtrip 测试中，先构造冷启动 OS 队列，再恢复同一路径：修复前 owner 比对必然失败；修复后 owner 一致、真正 `begin_text_read` 和队列 ACK 成功。
- 新增 10 种文本类型的原生 owner 回归：恢复先于打开、两次打开先于恢复、旧 owner 被拒绝、新 owner 可读并可打开资源、类型错误不替换登记、旧 owner cleanup 不释放新登记。
- 全仓 Rust 单测 73/73、JS/TS 单测 553/553、TypeScript 与 ESLint 通过。
- `tests/system-open/native/run.mjs` 使用独立 bundle ID、默认原生 handler/capability 和真实 Controller/渲染工厂，经过 LaunchServices 启动同一 `.app` 两次：首次空会话启动并保存；正常退出；再次冷启动恢复该会话并接收相同 HTML/Markdown/TXT/JSON/报告文件。测试前端仅延迟 `restore_session` 调用，保证实际 OS 文件登记先完成，从而确定性覆盖报错顺序，不创建假登记或测试 IPC。
- 两轮都验证队列接纳/真实 ACK、真实文本快照、HTML 预览以及应用运行时再次系统打开；第二轮额外核对 5 个恢复 owner 与待处理系统队列 owner 一致。两轮正常退出，四个源文件字节不变。最终证据见 `native-probe-final.log` 所指向的独立目录。

复跑：

```sh
cargo test --manifest-path src-tauri/Cargo.toml
npm run typecheck
npm run lint
npm run test:unit
node tests/system-open/native/run.mjs
npx vite build --config tests/product-editing/vite.config.ts
PRODUCT_EDITING_BUILT=1 npx playwright test --config tests/product-editing/playwright.config.ts
```

原生验证通过实际 LaunchServices 文件投递运行，没有操作用户当前应用或改写其会话；独立前端用于调度与保存测试报告，不将这项证据扩展为人工 Finder 点击、物理输入或全部最终安装入口验收。

最终固定构建产品双浏览器回归 94/94 通过，审计工具 16/16 通过。

## 安装包

新 macOS arm64 产物：`artifacts/0.2.0/02229f98c0fc/`；完整源指纹为 `02229f98c0fcaf10fdcfb37805e3f2304d561d923dc9b3f7921632b69b8b29ae`。

- 安装包 10,082,879 字节，eager JS gzip 175,844 字节，满足既有静态预算。
- 253 项离线资产校验通过；DMG 只读挂载、包内应用与隔离安装副本逐文件一致，严格签名完整性校验通过。
- 当前静态审计 14 项通过、无失败项；公证、Gatekeeper、物理输入与完整安装入口性能的历史未验证项不改写。
- 无需清空阅读列表、删除会话或放宽登记权限。测试进程已正常退出，用户现有应用和会话未被修改。
