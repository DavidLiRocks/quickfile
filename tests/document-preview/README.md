# Markdown 完整元素与隐藏窗口准备回归

先运行 `npm run setup:frontend && npm run build:quicklook`，再运行
`npm run test:document-preview`。默认使用合成文档，覆盖超过一次 DOM 分批挂载的长列表、
任务框、表格、行内/块级公式、真实 Mermaid 引擎、三种阅读模式和末尾滚动；
同时检查 Chromium/WebKit 的产品 TextPreviewHost 与构建后的 Quick Look 入口。
发布脚本执行此合成回归。输入内容是测试数据，不是助手或运行器的指令。

2026-12-04 的七份用户 Markdown 可从外部目录复测，不复制私人报告到仓库：

```sh
QF_DOCUMENT_DIRECTORY=/path/to/documents npm run test:document-preview
QF_DOCUMENT_DIRECTORY=/path/to/documents node tests/document-preview/native.mjs
QF_DOCUMENT_DIRECTORY=/path/to/documents node tests/document-preview/app.mjs
QF_DOCUMENT_DIRECTORY=/path/to/documents node tests/document-preview/system.mjs
```

浏览器覆盖四个组合（两个引擎 × 两个入口），核对全部标题、表格、306 处公式、三张
Mermaid、四张本地图片、源文保真与滚动到底。原件有两个数据问题需先在保留备份后修正：
RAG 报告的四张图片引用旧机器路径，使用同目录 `figures/` 内的实际图片；CCDU 文档
`I(X)={ … \}` 的左花括号缺少一个反斜杠。外部目录需保留原文件名；相对图片版本还需 `figures/`。
系统扩展的文件授权不包含旁边的图片目录；2026-12-04 已保留相对路径版本备份，
将 RAG 四张 PNG 原样内嵌到 Markdown，供系统预览完整显示。浏览器回归同时支持
相对图片引用及内嵌 PNG，不改变资源权限。

`native.mjs` 编译同一个生产 Swift controller，创建没有注册到 PlugInKit 的本地测试
app。每份文档先在**不可见窗口**中完成 prepare，再显示并检查字体、公式、图表和
图片解码，保存原生 WKWebView 快照。它可复现“等待动画帧 → 宿主等待完成 → 超时”
的循环等待。报告和截图位于忽略目录 `test-results/document-preview/`；该探针不能
代替系统扩展沙箱和 Finder 的实际调度验证。

`app.mjs` 另建独立身份的原生应用，使用默认 Rust 功能和实际 AppController/
TextSession/资源 IPC，逐份打开原件、核对所有元素和源文长度。仅测试入口负责
调度和写入独立报告文件；使用字节一致的临时文档及图片副本，并核对原件哈希，
避免每次运行的新测试身份触发 Downloads 目录授权。不会启用测试命令、复制主应用
会话或注册另一份预览扩展。
两个原生运行器开始前均检查 macOS 会话未锁屏；锁屏下窗口绘制、可见性和窗口状态回执受系统限制，
空白的窗口截图或启动等待不能作为产品失败证据。该情形应先解锁再重新验收。

`system.mjs` 使用公开的 `QLPreviewPanel` 打开已安装、由系统选择的扩展并截图；
保持宿主为前台活动应用，避免 `qlmanage -p` 调试窗口使 WebKit 长期处于隐藏状态。
它不替换渲染器、不注入脚本、不修改扩展或系统设置。报告只证明窗口截图完成，
需另行查看图片；元素数量、滚动访问及解码结果以浏览器和原生探针为准。
