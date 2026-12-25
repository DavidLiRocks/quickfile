# Windows x64 安装说明

目前交付 Windows 11 x64 验收候选。候选沿用仓库的应用版本。下载或收到
`QuickFile_<版本>_x64-setup.exe` 后，用随包的 `.sha256` 文件核对安装包。
[v0.4.1 的发布页](https://github.com/DavidLiRocks/quickfile/releases/tag/v0.4.1)另附 Windows x64 安装包与校验文件。
下方示例使用该版本。请核对实际下载的文件名和同版校验值。
[历史候选验证记录](validation.md)只覆盖其中列出的 0.3.1 构建，不能作为后续版本的同包验收结果。

```powershell
$file = 'QuickFile_0.4.1_x64-setup.exe'
$expected = ((Get-Content -LiteralPath "$file.sha256" -Raw).Trim() -split '\s+')[0]
if ((Get-FileHash -Algorithm SHA256 -LiteralPath $file).Hash -ne $expected) {
    throw 'SHA-256 mismatch'
}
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
无法提供该事务时，QuickFile 报告保存失败并保留原件和编辑器草稿。

## 生成候选并验证

按[开发说明](../../development.md)准备锁定工具链。在 Windows 上从干净的已提交工作区执行以下命令。

```powershell
npm ci
.\scripts\windows-candidate.ps1
```

安装包、`.sha256` 校验文件和 `build-receipt.json` 生成在
`artifacts/windows/<提交哈希前 12 位>-<安装包 SHA-256 前 12 位>/`，整个 `artifacts/` 目录由 Git 忽略，在本地保留。
构建回执记录源码提交、源码树、锁文件摘要、构建目标、功能、文件字节数、SHA-256 和签名状态。
从该目录安装候选包，按[验收标准](acceptance.md)记录 Windows 版本、WebView2 版本和实际结果。

## 发布到 GitHub Release

1. 同一份候选通过[发布验收](acceptance.md#同包发布记录)后，将源码及对应的 `v<版本>` 标签推送到 GitHub。
   标签应指向 `build-receipt.json` 中的 `source.commit`。若已发布的同名标签指向其他提交，使用新版本重新构建和验收。
2. 在该标签对应的 GitHub Release 上传验收时使用的 `QuickFile_<版本>_x64-setup.exe` 和同目录下的
   `QuickFile_<版本>_x64-setup.exe.sha256`。
3. 上传后从 Release 下载这两个文件，用 `Get-FileHash -Algorithm SHA256` 核对安装包与校验文件的摘要，
   并与本地构建回执核对安装包的字节数和 SHA-256。
