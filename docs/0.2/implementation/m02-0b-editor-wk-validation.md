# M02-0B：实际 WKWebView 编辑器与 WASM 补充验证

2026-12-01（Asia/Shanghai），**20/20 passed**。复用 `test-results/native-02/build.json` 指定的既有 arm64 native-02,native-test debug .app；可执行 SHA-256 为 `038e4b4e440049edde80793f93a55a6267761e82232ebe2a66514aade3e29746`，与先前构建记录完全一致。未运行 Cargo/Vite 构建，未修改 Rust、registry/session、前端源、package、正式 CSP 或 capability。M1 同时产生的共享文件修改不属于本轮写入。

将已构建 `test-results/m02-production` 复制到私有临时快照并校验全部资产哈希，以 127.0.0.1:1454 仅服务该固定文件集合；4488 为现有嵌入驱动端口。`browser.url` 导航到 `/tests/editor/fixture.html` 成功，导航后驱动、模块 worker 和 WASM 均保持可用。未传入/打开用户文件，未调用文档或会话 IPC。

| 检查 | 实际结果 |
| --- | --- |
| 编辑与多文档状态 | WDIO 键盘插入得到 `Alphaabc中文`；单次撤销回 Alpha 且 dirty=false，重做恢复；Alpha/Beta 独立正文、选区、undo/redo 在切换后保持 |
| 原始字节 | UTF-8 BOM、CRLF/LF/CR 混合及 emoji、无末尾换行的内存保存快照精确往返 |
| 格式化/高亮 | JSON、XML、JS、JSX、TS、TSX、CSS、Python、Go、HTML 全部实际执行；只读 CodeMirror 有可见高亮 span；二次格式化幂等；预览不改源文/dirty |
| Python/Go WASM | Ruff 与 gofmt 的 .wasm 经专用本地服务返回 200；显式源文格式化可单次键盘撤销；语法错误保留原文本 |
| 取消/过期结果 | Python/Go 大任务返回 CANCELLED，实际 worker.terminate 各计 1 次；旧 revision 源文格式化被 CONTENT_CHANGED 拒绝 |
| 终止期限 | 真正阻塞的 worker 在 3000 ms 返回 TIMEOUT，terminate 计 1 次 |
| 清理 | 测试应用 SIGTERM 退出，静态服务关闭，4488/1454 均复查无监听 |

输入边界：WDIO 1.5.1 嵌入插件对 contenteditable 使用合成 keydown + `document.execCommand('insertText')`。本轮记录 keydown.isTrusted=false，浏览器产生的 beforeinput/input.isTrusted=true，composition 事件数为 **0**。因此它验证真实 WKWebView 的 DOM 编辑路径与中英文文本兼容性，**不代表物理键盘或中文 IME 组合/候选/选词已验证**。脚本初轮的 Key.Meta 常量及 Shift+小写 z 与该驱动事件语义不匹配，已改为 Key.Command 和 Shift+Z；未改产品实现，失败尝试原始记录一并保留。

部署边界：本轮是既有 WKWebView 导航到本地 HTTP 静态 fixture；页面没有 CSP meta，存在全局 Tauri 对象但没有调用原生 IPC。不能据此认定打包 tauri:// 页面在正式 CSP 下的编辑器/WASM 接入已通过。未覆盖产品预览/保存/离开保护集成、真实 IME、最终发布性能/RSS 或全系统断网观测。服务日志和资源 timing 只证明本地观察到的请求；不能充当全系统零外联证明。实际证据绑定静态资产哈希，不假定当前工作区后续修改已进入该已构建产物。

复现：

```sh
node tests/native-02/editor-wk.spec.mjs
node_modules/.bin/eslint tests/native-02/editor-wk.spec.mjs
```

需保留 build.json 对应 .app 与 m02-production 静态产物。脚本拒绝使用哈希已变化的二进制，也不会自动重建。证据：`tests/native-02/evidence/editor-wk/`（最终 JSON、输入事件、逐语言结果、worker 计数、WASM 请求、截图、退出记录及 manifest）。原始运行目录为 `test-results/native-02/editor-wk/`。未执行 Git 提交。
