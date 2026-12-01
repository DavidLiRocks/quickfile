# M02-0B 原生证据

2026-12-01；隔离 arm64 debug .app，macOS 27.2.1。

- desktop.json：最终实际 WKWebView/LaunchServices/原生全屏，九项断言 passed；焦点在 opaque iframe 的原生 NSEvent Escape 产生一次退出意图。物理键盘/Finder UI/Dock 手拖未验证。
- checks.json 与对应 txt：default/native-02 各 51 项，fmt，default/native-02,native-test clippy -D warnings；全部退出 0。
- default-build.txt/default-isolation.json：默认构建通过；已列 feature 命令字符串与 handler/service 符号均不存在。
- source-manifest.json/build.json：源码和最终测试 .app 可执行文件 SHA-256；包含测试驱动，非正式发布候选。
- fullscreen.png/normal.png：本轮真实 WKWebView 的全屏/恢复画面；原生完成通知与 style 位另由代码和 desktop.json 核对，不能仅靠截图断定系统全屏。
- release 对照与全进程 RSS 未验证；详细策略、接口冻结和 M1 交接见 docs/0.2/implementation/m02-0b-native-preflight.md。
