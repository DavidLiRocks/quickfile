# Windows x64 安装说明

目前交付 Windows 11 x64 验收候选。候选沿用仓库的应用版本。下载或收到
`QuickFile_<版本>_x64-setup.exe` 后，用随包的 `.sha256` 文件核对安装包，
并在 `build-receipt.json` 查看源码提交、目标架构、安装包和应用程序的签名状态。
最新版候选的构建与本机结果见[阶段 3 安装回滚与交接复验](stage-3-handoff-recheck.md)，
Explorer 与默认浏览器入口实测见[阶段 3 评审复验](stage-3-review-validation.md)。

```powershell
Get-FileHash -Algorithm SHA256 .\QuickFile_0.3.1_x64-setup.exe
```

安装程序为当前 Windows 用户安装 QuickFile。可从开始菜单启动，也可在
「设置 → 应用 → 已安装的应用」中查看版本及卸载入口。已安装的 Evergreen WebView2
可直接使用。缺少运行时时，安装程序需要联网下载微软的引导程序。运行时就绪后，
QuickFile 的本地阅读、编辑和保存可以离线使用。

在资源管理器中右键文件并从「打开方式」选择 QuickFile。快捷菜单由 Windows
推荐应用，完整列表可从「选择其他应用」打开。只打开这一次时，选择「仅一次」。
以后是否用 QuickFile 默认打开该类型，由 Windows 和用户的选择决定。
QuickFile 已运行时，文件会转交当前窗口。也可以从 PowerShell 向已安装的
`quickfile-reader.exe` 传入一个或多个文件路径，含空格的路径各自加引号。
相对路径以启动进程的工作目录解析。

升级或卸载时若 QuickFile 仍在运行，安装程序会提示正常退出后重试。静默安装和在
「已安装的应用」中登记的静默卸载命令 `QuietUninstallString` 都会在这种情况下返回
退出码 `1618`。首次安装可以选择目录，覆盖升级沿用已登记的安装目录。安装器暂存并核对
主程序和卸载器，再替换程序及提交登记。关键写入或替换失败时返回 `1603` 并回滚该次替换。
卸载程序按已登记的路径（含大小写）核对归属，再清理该目录的程序及对应登记。
普通卸载保留文档和 `%LOCALAPPDATA%\dev.quickfile.reader` 下的设置、会话等应用数据。保留应用数据时，
让卸载界面的「删除应用数据」复选框保持未选中。

原子保存实测范围为 Windows 11 x64 的本地 NTFS，依赖事务 NTFS（TxF）。当系统或卷
无法提供该事务时，QuickFile 报告保存失败并保留原件和编辑器草稿。实际保存场景和
故障回执见[阶段 2 验证记录](stage-2-validation.md)。

## 生成候选并验证

按[开发说明](../../development.md)准备锁定工具链。在已提交的工作区执行以下命令，
构建回执中包含 Git 源码提交和树、锁文件摘要、目标、功能、字节数、SHA-256 和签名状态。

```powershell
npm ci
.\scripts\windows-candidate.ps1
```

从 `artifacts/windows/` 安装回执对应的那一份包，按[验收标准](acceptance.md)记录
Windows 版本、WebView2 版本和实际结果。正式发布时使用同一文件及其校验文件。
