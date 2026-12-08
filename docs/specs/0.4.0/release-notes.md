# QuickFile 0.4.0

- QuickFile 启动后检查 GitHub 稳定版更新，浮层显示当前安装版本。默认在后台下载并校验，正常退出时安装。可在“设置 → 通用”关闭自动更新。
- 设置采用 macOS 系统设置风格，并沿用 QuickFile 主题。「文件类型绑定」显示 Finder 当前默认应用，Markdown 排在首位。可为本地 HTML 按目录设置逐文件关联，切回 System 时恢复原有选择。HTTP 和 HTTPS 链接继续使用默认浏览器。常规安装和更新保留已有默认应用。 [PR #60](https://github.com/DavidLiRocks/quickfile/pull/60)
- `⌘⇧F` 搜索固定阅读和阅读列表。空格分隔的任意关键词命中路径或已保存源文即可找到文件。支持搜索 PDF 文本层，并恢复 macOS 15 上的 PDF 阅读和检索兼容性。`⌘F` 查找当前文档。
- 按 `⌘O` 打开 macOS 文件选择器，按 `⌘⇧O` 打开「最近生成」。在「设置 → 监控文件夹」添加目录后，可按创建时间查看所有已添加目录合计最新的 90 份 Markdown、HTML 和 PDF。最近生成对话框的「按路径打开…」支持绝对路径和本地 `file://` URL。 [PR #58](https://github.com/DavidLiRocks/quickfile/pull/58)
- 主应用的 PDF 预览支持触控板双指缩放，重绘期间保留可见页面，倍率随阅读状态恢复。 [PR #62](https://github.com/DavidLiRocks/quickfile/pull/62)
- 本地 HTML 的隔离预览支持内联脚本和事件，也可在工具栏切回静态预览。Finder Quick Look 的 Markdown 大纲跳转更平滑，系统拒绝读取本地图像时可选取目录重试。 [PR #9](https://github.com/DavidLiRocks/quickfile/pull/9) · [PR #10](https://github.com/DavidLiRocks/quickfile/pull/10) · [PR #11](https://github.com/DavidLiRocks/quickfile/pull/11)
- “关于 QuickFile”提供项目仓库链接。 [GitHub](https://github.com/DavidLiRocks/quickfile)
- 主窗口首开按 14 英寸 MacBook Pro 的可用尺寸居中，后续启动恢复上次的大小和位置。

适用于 macOS 13+ 和 Apple Silicon。稳定版发布后，0.3.1 用户可下载 `QuickFile_0.4.0_aarch64.dmg` 升级，并从 0.4.0 开始接收后续稳定版更新。
