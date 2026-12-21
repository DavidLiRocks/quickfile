# QuickFile

![QuickFile 品牌标识](docs/assets/brand/banner.png)

面向快速阅读、review 大量文档、AI 生成报告和代码的桌面应用。
基于 Tauri 2，主要阅读功能离线运行。

[English](README.md) · [贡献指南](CONTRIBUTING.md) · [文档](docs/README.md)

## 功能

- PDF、Markdown、HTML、泛文本与主流代码语言。
- 可排序的文件侧栏、层级大纲、上下键切换文件。
- Markdown 和 HTML 支持预览、源文和双栏；代码和纯文本直接在单栏编辑器中打开。
- 显式保存、草稿保护与撤销/重做。
- 只监听当前打开文件，外部修改后自动更新。
- 离线图表与 LaTeX 公式、格式化、预览搜索和源码查找替换。
- 自动/浅色/深色配色，14 种界面语言。
- macOS 文件关联与随包 Quick Look 预览扩展。

在侧栏点击文件、用上下键切换或选择搜索结果时，列表顺序保持不变，和后退（⌥←）、前进（⌥→）一样。
侧栏只在需要时滚动，让选中行完整可见。
从 Finder、文件选择器或文档链接打开未固定的文件时，文件加载成功后会移到「最近打开」首位。
「已固定」始终在上方，打开固定文件不会改变组内顺序。
你可以拖动文件调整顺序，重启 QuickFile 后仍会保留。关闭文件后，它会从侧栏消失。

按 **⌘K** 可按路径或已保存的内容搜索这两个分组。按 **⌘⇧O** 可查看
**设置 → 监控文件夹**中最近创建的 Markdown、HTML 和 PDF 文件。**⌘O** 打开 macOS 文件
选择器。PDF 预览还支持触控板双指缩放。 [0.4.0 更新记录](CHANGELOG.md#040--2026-12-09)

右击顶部文件名可以复制路径或在 Finder 中显示文件。第二排工具栏随文件类型和视图切换，
Markdown 和 HTML 按「源文、双栏、预览」排列。PDF 可单独选择「适合宽度」或「适合整页」，每个文件分别记住缩放模式。

在 Markdown 和 PDF 预览中，将鼠标移到正文左侧的短线上即可查看大纲。点击标题可跳转并收起大纲，也可以用图钉将它固定在左侧。

在 HTML 预览或双栏视图中，点击工具栏的「文档大纲」按钮，在预览区左侧打开大纲栏。
网页会为大纲让出空间，跳转后大纲保持展开。再次点击按钮，网页恢复全宽。
专注模式下，将鼠标悬停在右上角的退出按钮上，大纲按钮会出现在它左侧。

编辑 Markdown 或 HTML 源文时，按 **⌥⌘K**（Windows：**Ctrl+K**）可插入链接。
编辑 HTML 或支持格式化的代码时，选择**格式 → 格式化源文**，
或按 **⌥⇧F**（Windows：**Alt+Shift+F**）即可格式化全文。格式化可以一次撤销，保存后才会写入磁盘。

## 0.4.2 新功能

在版本历史中只读预览旧版 PDF，点击「当前版本」即可切回。首次使用时，打开第二个不同的文件后，左侧栏会自动展开。大纲按文档内容显隐，手动切换侧栏后会记住选择。

**分享（测试版）默认关闭**。在「设置 → 分享」开启后，可用微信共享文件，或将浮动文件卡片拖入飞书或 Teams 会话。即使从选区发起，这三个目标也只接收完整的已保存文件。请在目标应用内确认收件人并发送。

[0.4.2 使用说明](docs/specs/0.4.2/README.md) · [演示文档、Markdown、Mermaid、外观和更新改进](docs/specs/0.4.2/release-notes.md)

## HTML 交互预览

桌面应用可打开并编辑最大 50 MiB 的 HTML 文件。更大的文件默认按 64 KiB 分页显示只读源文，不运行脚本。文件不超过 200 MiB 时，可选择**加载完整预览**，此操作可能占用大量内存。超过 200 MiB 时仅支持分页查看源文。

QuickFile 打开本地 HTML 时，默认在隔离预览中运行脚本，支持滑块和动态 SVG 图表。
交互预览可通过 HTTPS 加载脚本、样式表、图片和字体。远程脚本能读取预览内容，
请只打开可信的 HTML。预览仍会阻止表单提交、嵌套网页和 `fetch` 等网络请求。
在工具栏选择**返回静态预览**即可停止脚本和远程加载，应用在本次运行期间会记住该文件的选择。如需恢复，选择**启用 HTML 脚本**
并确认。编辑源码或载入外部更新时，当前预览会切回静态模式。

## 安装

[QuickFile 0.4.3 release notes](docs/specs/0.4.3/release-notes.md)

支持 **macOS 13+ / Apple Silicon**。下载已通过 Apple 公证的
[0.4.3 DMG](https://github.com/DavidLiRocks/quickfile/releases/download/v0.4.3/QuickFile_0.4.3_aarch64.dmg)。
0.4.0–0.4.2 用户可通过应用内更新升级。
安装方式、默认打开关联和 Quick Look 排查见
[安装说明](docs/installation.md)。

从 0.4.0 起，安装和首次启动保留 Finder 默认应用。可在**设置 → 文件关联**
选择默认应用。Quick Look 的最终提供程序由 macOS 选择。
各版本须分别说明签名与公证状态，不应通过关闭 SIP 或 Gatekeeper 安装。

Windows 11 x64 已提供本地安装候选。参见 [Windows 安装与构建说明](docs/specs/windows/installation.md)。

## 开发

使用 `.node-version` 和 `package.json` 指定的 Node/npm 版本。
前端开发不强制安装 Rust：

```sh
npm ci
npm run dev
npm run check
npm run build:frontend
```

开发桌面应用还需要 Xcode Command Line Tools 和 `rust-toolchain.toml` 对应的
Rust 工具链，然后运行 `npm run tauri -- dev`。
完整构建运行 `npm run release`；它包含原件回归、离线资源与完整依赖许可证检查。

参见[开发说明](docs/development.md)、[贡献指南](CONTRIBUTING.md)和
[更新记录](CHANGELOG.md)。

## 当前边界

用 QuickFile 的 Quick Look 扩展完整预览文件时，新文件会自动加入「最近打开」的末尾，
已有文件的位置保持不变。预览不会打断当前阅读。如果主应用未运行，文件会在下次启动时加入。扩展不直接写主应用会话；
记录范围和后台持久化边界见[预览自动入列说明](docs/preview-history.md)。
完整预览中，Markdown 有至少两个标题或 PDF 有至少两个可跳转的内部书签时，
左侧会显示一组短线，橙色标记当前章节。悬停或点击短线即可展开大纲，移出或跳转后
自动收起。Quick Look 不提供固定功能。
小窗预览会隐藏大纲，也不会将文件加入侧栏。首次启动时主窗口居中，之后恢复上次普通窗口
的大小和位置。 [0.4.0 规格与验收](docs/specs/0.4.0/README.md)

源码仓库保留设计、可维护回归和必要样本，不包含本机中间构建、性能快照或测试安装包。
实际验证与未验范围见[发布状态](docs/release-status.md)。

## 许可证

QuickFile 原创代码采用 [MIT](LICENSE)。第三方依赖、字体与 vendored 代码保留其各自
许可证，详见[第三方声明](THIRD_PARTY_NOTICES.md)。

品牌素材的选择、用途与再生成方式见[品牌说明](docs/branding.md)。
