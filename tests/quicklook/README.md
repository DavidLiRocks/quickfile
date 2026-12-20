# Quick Look 验证

先运行 `npm run build:quicklook`，再运行 `npm run test:quicklook`。浏览器检查使用实际构建的脚本、worker、图表引擎及 CSS，只替换 native 消息宿主，不能算成 Finder 验收。

Swift 边界检查（macOS CLT）：

```sh
mkdir -p test-results/quicklook
xcrun swiftc -parse-as-library -O -target arm64-apple-macosx13.0 -module-name QuickFileQuickLook -framework AppKit -framework Quartz -framework WebKit -framework PDFKit quicklook/PreviewViewController.swift tests/quicklook/FileTests.swift -o test-results/quicklook/file-tests
./test-results/quicklook/file-tests
xcrun swiftc -parse-as-library -O -target arm64-apple-macosx13.0 -module-name QuickFileQuickLook -framework AppKit -framework Quartz -framework WebKit -framework PDFKit quicklook/PreviewViewController.swift tests/quicklook/PresentationTests.swift -o test-results/quicklook/presentation-tests
./test-results/quicklook/presentation-tests
```

`NativeProbe.swift` 将同一个 controller 编入隔离 `.app`、在独立 WKWebView 中观察共享引擎；它不是系统扩展沙箱测试，也不能替代 Finder。正式 `build-quicklook.mjs` 不编译 tests 下文件。

预览内容宽至少 536、高至少 400 逻辑点时视为完整面板；其余为小窗。小窗不显示
大纲或开关，不写入阅读列表。两种尺寸都不预留工具栏和侧栏。完整面板中，Markdown
至少有两个标题（含嵌套标题）或 PDF 至少有两个可跳转的内部书签才显示左侧短线。
确认短线最多 40 条，当前章节橙色高亮随滚动更新。悬停约 100 ms、点击或键盘展开后，
浮层列出全部层级，当前项在可视区域内，不显示图钉。鼠标移出时自动收起，键盘导航时保留。
跳转、点击外部、按 Escape、切换文件或缩成小窗时关闭。检查开关浮层不改变正文宽度、
滚动位置或 PDF 缩放，并验证开启“减少动态效果”后直接定位。PDF 多书签测试见 `tests/platform/PDFPreviewTests.swift`。
列表记录需正文成功提交、视图实际出现且完整尺寸稳定 200 ms，只记录一次；隐藏
准备时默认的 900×700 尺寸不构成准入。Markdown 与 PDF 共用尺寸规则。
`PresentationTests.swift` 覆盖历史准入生命周期及 PDF 布局，浏览器检查覆盖小窗
初始挂载、宽/高分数边界、放大/缩小及正文 DOM 保留。

真实 Finder 检查应使用已安装的正式 app，确认 `pluginkit -m -v -i dev.quickfile.reader.quicklook.markdown` 指向该 app 的 `Contents/PlugIns`。在 Finder 选中合成 `.md` / `.markdown` 后按空格；检查正文、表格、滚动、四类图表、放大与系统打开按钮。不要用启动主应用的替身冒充系统宿主，或把候选之间的结果合并。

开发中若建立临时 provider，完成后移除其 PlugInKit 注册并归档测试 app，避免覆盖正式 provider。运行 release 后，先验证嵌入的清单和签名；归档 `.app` 后，路径绑定审计需要从对应 ZIP 恢复到 receipt 中的原路径，再次审计并重新归档。安装核对和 Finder 观察分别记录。

结果与限制见 [实施说明](../../docs/0.2/implementation/quicklook-markdown.md)。原始日志在本机忽略目录 `test-results/quicklook/`，当前候选摘要有哈希索引；未执行的物理输入、其他系统版本、全屏和性能保持未验证。
