# QuickFile 0.4.0

- QuickFile 启动后检查 GitHub 稳定版更新，浮层显示当前安装版本。默认在后台下载并校验，正常退出时安装。可在“设置 → 通用”关闭自动更新。
- 设置采用 macOS 系统设置风格，并沿用 QuickFile 主题。“文件类型绑定”列出当前可绑定到 QuickFile 或已有 QuickFile 绑定的类型，Markdown 排在首位。下拉框显示 Finder 当前应用，可用刷新图标更新列表。常规安装和更新保留已有默认应用。
- 搜索框覆盖固定阅读和阅读列表中的文件。用空格分隔关键词，任意词命中路径或已保存源文即可找到文件。PDF 搜索可提取的文本层。`⌘F` 查找当前文档。
- 按 `⌘O` 打开「最近生成」。QuickFile 记住选定的文件夹，按创建时间显示最多 50 份近期的 Markdown 和 HTML 文件。可直接打开预览，也可通过「浏览文件…」使用系统选取器。 [PR #56](https://github.com/DavidLiRocks/quickfile/pull/56)
- “关于 QuickFile”提供项目仓库链接。 [GitHub](https://github.com/DavidLiRocks/quickfile)
- 主窗口首开按 14 英寸 MacBook Pro 的可用尺寸居中，后续启动恢复上次的大小和位置。

适用于 macOS 13+ 和 Apple Silicon。0.3.1 用户可从本发布页下载 `QuickFile_0.4.0_aarch64.dmg` 升级，此后在应用内接收更新。
