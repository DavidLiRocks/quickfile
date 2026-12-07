# 0.4.0 设置框架交接

## 0.3.1 基线

| 项目 | 核对结果 |
| --- | --- |
| 开发起点 | `origin/codex/0.4-integration` 的 `1df6cd0b0d150a8dc059a0b148e7664c754da2d3`，源码仍使用 0.3.1 版本号 |
| 发行基线 | `v0.3.1` 指向 `9cdbb9829bdf3a6805c0f6ef03d74328eca63e89`。正式 DMG 为 `QuickFile_0.3.1_aarch64.dmg`，19,334,108 字节，SHA-256 为 `f7ebb5d01c2298a1118c54da2e1e93c9187e76ed5aa02beba608287b7e4b5cf3` |
| 本机工具链 | macOS 27.2.1（26B7131）、arm64、Apple clang 21.0.0（Command Line Tools）、Rust/Cargo 1.100.1、Node 26.13.1、npm 11.20.0 |
| 菜单 | QuickFile 菜单有设置 `⌘,`、退出 `⌘Q`。文件菜单有打开、保存、关闭和固定。编辑菜单有原生路由的撤销和重做 |
| 正式数据 | `~/Library/Application Support/dev.quickfile.reader/` 下的 `identity-salt-v1`、`settings-v1.json`、`session-v2.json` 以及迁移记录。旧关联记录是 `~/Library/Preferences/dev.quickfile.reader.file-associations-v1.json` |
| 原安装机制 | DMG 拖放后由首次正式启动尝试关联。显式安装脚本核对签名，保留旧 app，调用关联专用入口并核对本应用 Quick Look 注册。系统分别决定文件 handler 和预览提供程序 |
| 原关闭机制 | 原生 `CloseGate` 发出关闭请求。渲染器处理设置、草稿和会话并回送 `finish_close`。阅读位置和文档顺序由原会话层保存 |

重新下载时可用 `gh release download v0.3.1 --repo DavidLiRocks/quickfile --pattern 'QuickFile_0.3.1_aarch64.dmg*'` 并核对旁置的 SHA-256 文件。本次只读挂载该 DMG，将 app 复制到隔离目录，用 `diff -qr` 核对文件，用 `codesign --verify --deep --strict` 验证 ad-hoc 签名，并确认 app 标识 `dev.quickfile.reader`、版本 0.3.1、最低系统 13.0、arm64 和内嵌 `QuickFileQuickLook.appex`。正式路径、运行时和 Finder 的历史证据见 0.3.1 验证记录。 [官方 DMG](https://github.com/DavidLiRocks/quickfile/releases/tag/v0.3.1) · [0.3.1 验证记录](../../specs/0.3.1/validation.md) · [安装机制](../../platform/macos-file-integration.md)

## 更新偏好

- Rust `SettingsStore::read_update_preferences()` 和 `write_update_preferences(request)` 共享已有私有目录、磁盘锁和原子发布。单独存储 `update-preferences-v1.json`。缺失时返回 `{ schemaVersion: 1, revision: 0, autoUpdate: false }`，一次同值写入也无需创建文件。已有的设置和会话继续使用原包格式。
- 主窗口 IPC 为 `read_update_preferences` 和 `write_update_preferences`。写入参数在 `request` 内，包含 `autoUpdate: boolean`、`expectedRevision: number` 与小写 UUID v4 `operationId`。读取和写入成功均返回 `UpdatePreferencesV1`。写入先核对修订号，变更确认后修订号加一。进程内回执支持相同请求重放，同一 ID 改参数返回 `OPERATION_REUSED`。并行写入导致版本变化时返回 `SETTINGS_REVISION`。
- JSON 损坏或包含不支持的字段时返回 `UPDATE_PREFERENCES_CORRUPT`。未来版本返回 `SETTINGS_VERSION`。原始文件保留，读取失败时通用页允许重读。发布重命名后若目录同步未确认，返回 `SETTINGS_UNCERTAIN`，下一次成功重读会先确认目录同步。 [原生存储](../../../src-tauri/src/settings/update_preferences.rs) · [原生 IPC](../../../src-tauri/src/settings_commands.rs) · [共用契约夹具](../../../tests/fixtures/v04/update-preferences.json)
- `nativeUpdatePreferencesPort(invoke)` 是默认注入的 TypeScript 端口。测试或其他集成可提供 `UpdatePreferencesPort` 的 `read()` / `write(request)`，构建一个 `UpdatePreferences` 并交给 `SettingsDialogOptions.updatePreferences`，或通过 `AppControllerOptions.loadUpdatePreferences` 延迟提供。服务在窗口中跨设置打开和关闭保留。每次重新打开重读已确认值，进行中的读写复用同一请求。切换期间保持上次确认状态。显式重试先重读，若目标已确认即可结束，否则用新修订号及操作 ID 写入。
- 已发出的交互写入加入现有设置 flush。每轮持久化等候复用关闭流程的 6 秒期限，等待时可取消退出，超时后可重试或取消。取消和超时结束本次关闭等待，后台仍可确认已提交的设置写入。回执只有在关闭请求和代次都有效时才能推进该次退出。明确的写入失败继续通过原有选择回调提供重试、仅本次会话或取消，更新流程可通过该回调识别仅本次会话。单独读失败时的普通关闭可继续。 [前端端口和状态](../../../src/settings/update-preferences.ts) · [关闭设置 flush](../../../src/settings/exit.ts)
- 提供安装许可的流程需要另外核对两类已持久化设置和会话，处理仅本次会话、读失败和未确认写入。更新协调器在已校验的关闭自动更新请求到达原生入口后立即废止自动任务代次，随后尝试持久化。持久化失败仍须保留本次运行的停用，开启则以最新确认和代次为准。重放旧请求不能重新驱动运行态。 [更新退出协议](03-app-updater.md#4-退出与安装的交接)

## 文件类型绑定页

`AppControllerOptions.createFileAssociationsPanel` 与 `SettingsDialogOptions.createFileAssociationsPanel` 接收同一工厂签名 `(host: HTMLElement, i18n: I18nService) => FileAssociationsPanel`。在设置对话框第一次挂载时构建一次。工厂把内容放进已配对的 `tabpanel`，取得同一语言服务并继承主题变量。未注入工厂时，绑定页显示本地化的不可用提示。

`FileAssociationsPanel.refresh({ reason, signal })` 在选择绑定标签（`shown`）和该页可见时窗口恢复焦点（`window-focus`）触发。适配器应在异步回读后检查信号，再更新行。后续刷新、离开标签和关闭设置会废止上一次读取。适配器负责系统操作回调、操作状态提示及其触发的回读。窗口销毁时调用 `dispose()`，可在此注销事件和释放面板持有的资源。对话框支持方向键、Home/End、Tab 和 Shift+Tab，并在关闭时归还焦点。 [设置对话框接口](../../../src/settings/dialog.ts) · [绑定功能实施设计](04-file-associations.md)

## 验证与后续任务

| 命令或路径 | 结果 |
| --- | --- |
| `npm run check` | 类型检查、lint、1,123 项 Vitest 和 146 项 Node 测试通过 |
| `npm run build:frontend`、`npm run assets:verify`、`npm run budget:report` | 生产前端构建、离线资源和 shell/图表预算通过 |
| `npm run test:rust` | 227 项通过。包括共享正反夹具、并行修订冲突、写入回执、故障恢复、损坏与未来版保留、0.3.1 文件内容校验 |
| `M034_EVIDENCE_DIR="$PWD/test-results/m04-settings-browser" node tests/m03-4/browser.mjs` | Chromium 与 WebKit 通过真实编辑器草稿、键盘与焦点、绑定面板注入和失效、更新开关确认及重试 |
| `node tests/m03-5/run-settings-exit-built.mjs` | Chromium 与 WebKit 各 10 个生产前端场景通过。使用原生 IPC 替身验证无文档设置、偏好重读、回执被扣住时的等待和超时、取消后迟到的确认或拒绝，以及显式重试 |
| 隔离标识的 macOS 调试包、原生 WKWebView | 验证默认关闭、键盘打开设置、实际 IPC 写入、私有文件权限、进程重启后重读、关闭开关、回执重放及拒绝多余字段。持有真实设置锁时可取消或超时重试。释放锁后偏好写入完成，已撤销或超时的关闭等待不会恢复 |

复现关闭等待时，在启用 `native-test` 的隔离 app 中打开设置，以另一进程持有该测试数据目录的 `.settings-v1.lock` 排他锁，然后切换自动更新并请求退出。等待界面应立即提供取消，约 6 秒后提供重试和取消。先保持锁并取消，再释放锁，核对偏好可落盘且应用仍运行。再用另一次关闭验证超时后释放锁仍需显式重试。 [问题 #30](https://github.com/DavidLiRocks/quickfile/issues/30)

实际更新源、下载、验签、取消任务和安装由 T040-07–09 验证。系统关联命令、关联历史、Finder 和安装时 handler 保留由 T040-10–11 接入。搜索命令、事件和资源所有权由 T040-12–14 接入。正式路径上的两段升级、最低目标系统、VoiceOver 和实际 Finder 双击归 T040-15–16 验收。 [任务与退出条件](06-delivery-plan.md) · [验收映射](07-validation-and-release.md)
