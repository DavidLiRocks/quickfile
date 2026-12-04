# QuickFile 0.3 品牌与更名

状态：初稿。日期：2026-12-02。对应 F03-01、F03-02。

## 1. 统一命名

产品名统一为 **QuickFile**，含义是快速进入、阅读与核对文档。对外说明应围绕“大量 AI 生成文档与报告的快速阅读和 review”，避免将产品描述成文件传输、文件加速下载或云盘。

命名必须覆盖产品展示和技术标识。不能只改侧栏文字而保留旧包、旧扩展、旧事件与构建产物。以下新标识作为本稿的实施基线：

| 范围 | 0.2 标识/形式 | 0.3 标识/形式 |
| --- | --- | --- |
| 产品、应用菜单、窗口、关于 | `Fast File` | `QuickFile` |
| npm 包、Cargo package、二进制、项目 slug | `fast-file` | `quickfile` |
| Rust 项目专属 snake_case 名称 | `fast_file` | `quickfile` |
| 主应用 bundle ID | `dev.fast-file.reader` | `dev.quickfile.reader` |
| Quick Look bundle ID | `dev.fast-file.reader.quicklook.markdown` | `dev.quickfile.reader.quicklook.markdown` |
| 扩展包、Swift module / executable | `FastFileQuickLook` | `QuickFileQuickLook` |
| 扩展 principal class | `FastFileQuickLook.PreviewViewController` | `QuickFileQuickLook.PreviewViewController` |
| 扩展 display name | `Fast File Markdown` 等 | `QuickFile` / `QuickFile Preview` |
| JS 项目专属 camelCase / PascalCase | `fastFile…` / `FastFile…` | `quickFile…` / `QuickFile…` |
| 构建 flag、环境变量 | `__FAST_FILE_…__` / `FAST_FILE_…` | `__QUICKFILE_…__` / `QUICKFILE_…` |
| Tauri 事件 | `fast-file:…` | `quickfile:…` |
| 本地 HTML 协议 | `ff-html` / `http://ff-html.localhost` | `qf-html` / `http://qf-html.localhost` |
| 扩展静态资产协议 | `ff-quicklook` | `qf-quicklook` |
| 项目专属 DOM、CSS、消息、资源前缀 | `ff-…` / `ff_…` | `qf-…` / `qf_…` |
| 项目偏好 key | `fast-file.…` | `quickfile.…`，新偏好以原生存储为准 |
| 日志 subsystem、队列、临时路径 | `dev.fast-file.…` / `fast-file-…` | `dev.quickfile.…` / `quickfile-…` |
| 应用、DMG、版本目录 | `Fast File.app`、旧名产物 | `QuickFile.app`、`QuickFile_0.3.0_…`、`artifacts/0.3.0/…` |

- 仓库/项目展示名和 slug 的目标为 QuickFile / `quickfile`；实际托管平台改名、重定向和远程 URL 在实施时记录，不能把当前开发目录的绝对路径写入产品。编写本稿不移动工作目录或更改 remote。
- 名称变化不更改 Markdown、PDF 等公开 UTI，不改第三方依赖名称、许可证归属、作者信息及用户文档内容。
- `ff` 仅在确认属于旧项目命名时替换，不能对所有字节或所有短词做盲目替换。

## 2. 更名清单与核查范围

| 层次 | 必须检查 |
| --- | --- |
| 前端 | `package.json` / lock、页面 title、品牌文案、空状态、错误文案、Quick Look 提示、全局对象、CSS/DOM 标识、worker/frame 消息与测试观察器 |
| 原生 | Cargo manifest / lock、Tauri 主配置及全部测试/预检配置、Info.plist、菜单/关于、事件发布订阅、协议注册及 URL 校验、临时文件和日志 |
| Quick Look | appex 文件名、Swift module、可执行文件、principal class、bundle ID、离线规则 ID、桥接对象及脚本调用、嵌入配置、签名与收据检查 |
| 资源和安全策略 | CSP 的 scheme/host、HTML frame 的协议和消息、导航 allowlist、CSS/资源路径、离线资产清单，不留两端名称不一致 |
| 工具链 | Vite、打包/签名/安装验证/预算/许可脚本、fixture 生成、测试启动参数、产物文件名、源指纹与审计断言 |
| 文档 | 根 README、文档入口、当前版本说明、使用与开发指令；历史规格/报告按 §4 保留 |
| 系统表现 | Dock、Finder 打开方式、默认应用选择流程、Quick Look 插件注册、安装包卷名、进程名及用户支持说明 |

实施前生成清单，实施后对项目自有的可执行源码、配置、脚本、活动测试和当前文案扫描 `Fast File`、`FastFile`、`fast-file`、`fast_file`、`FAST_FILE`、项目专属 `ff-` / `ff_` 等变体。发布包内的 plist、可执行标识和前端资产也要核查；目录重命名本身不构成通过。

## 3. 旧数据与系统身份迁移

### 3.1 存储与文档身份

- 新运行目录由 `dev.quickfile.reader` 决定，不继续向旧 bundle 的数据目录写入。旧路径字符串只允许存在于明确的迁移适配器和其测试中。
- 首次启动时，先判断新目录是否已有有效会话或已完成的初始化记录；有则以新数据为准，不把旧数据反复合入，也不因新列表为空而再次导入旧列表。
- 新目录未初始化且旧目录存在时，校验并迁移会话、两组顺序/固定状态、活动文档、阅读位置、模式、两侧栏布局及文档身份所需的 `identity-salt-v1` 等元数据。旧目录和备份保留，迁移提交采用临时文件加原子替换。
- 所有读/资源/保存 token、registrationId 和运行时 IPC 引用重新签发；不能将旧进程能力当作可继续使用的授权。新进程必须验证文件仍可访问。
- 升级后双栏采用源码 260 px 新默认，旧比例不导入；0.2 的折叠状态没有跨启动持久化，沿用 0.3 一级默认。其余合法会话内容不得因更名丢失。
- 迁移不包含旧进程内未保存草稿。安装升级前应通过旧版本正常退出/离开保护处理草稿，不能声称能恢复旧版本尚未提供的崩溃草稿。
- 数据不存在时使用新安装默认值。旧会话损坏、未来版本或迁移失败时保留原始字节并给出可重试诊断；不能覆盖唯一备份或先标记成功再提交数据。失败后的本次使用与后续重试策略见[技术 §6](architecture.md#6-设置持久化与更名迁移)。

### 3.2 系统注册与升级安装

- 主应用与 appex 一起更名和签名；主应用只嵌入 `QuickFileQuickLook.appex`，新 bundle ID 必须属于新宿主 ID 前缀。主应用、扩展及 receipt 的版本一致为 0.3.0。
- 新 bundle ID 会影响 LaunchServices、系统打开方式、隐私授权及 Quick Look 选择。必须实际安装验证，不能假设改名后系统自动保留默认关联。
- 按用户明确要求，安装时请求将 `.md`、`.markdown`、`.pdf` 的默认打开方式设为 QuickFile；系统若要求确认，由用户完成系统提示。结果必须读回核验，未确认、拒绝或超时不能视为成功。后续普通启动不重复覆盖用户后来选择的默认项；配置成功后支持冷/热双击打开和 Dock 拖入。
- 升级交付说明需要处理旧应用与扩展副本：先正常退出旧应用，安装新应用，核对数据迁移后按安装方式移除旧版；不删除旧用户数据。真实验证时记录旧插件停用/新插件启用状态，确认 Finder 空格使用新扩展。
- 应用内不静默删除旧 app 或调用全局缓存清理来掩盖注册问题。构建/测试副本不能作为活跃旧 provider 干扰最终验收，按既有可恢复归档流程处理。

## 4. 允许保留旧名的位置

全面更名针对当前运行与交付；以下属于必要的兼容或事实记录：

1. 单向迁移旧路径/key/bundle 的代码、fixture，以及针对这段兼容的测试。
2. `docs/specs/0.1`、`docs/specs/0.2`、历史实施/review 报告、原始日志、哈希和构建收据中的版本事实；当前导航应标明其历史/基线身份。
3. “原名 Fast File”等升级说明和旧到新映射表。
4. 第三方内容或用户文件中恰好相同的文本。

所有扫描例外应列出确切路径、命中项与理由，使用可审查的最小 allowlist。不得将整个生产源码目录或全部测试排除。新运行协议、事件及发布资源不提供旧名别名；存储兼容通过单向迁移完成。

## 5. QuickFile icon 设计与生成（F03-02）

2026-12-04 定稿输入更新：采用用户提供的 `QuickFile-brand-assets.zip`。
蓝色层叠文档、折角与白色闪电作为品牌识别；独立图标用于应用与扩展，简化稿用于
favicon，横向 Logo/Banner 用于文档。现阶段不再等待图像生成服务重新创作。
原件、哈希、透明留边规则与再生成入口见[品牌说明](../../branding.md)。
源码和图标输入已接入；随后完成重新打包、实际安装与 macOS 系统图标读回，见[发布状态](../../release-status.md)。

### 5.1 设计方向

- 为 QuickFile 创作新的应用 icon，不只换旧图标标题。主意象是文档/报告与快速阅读，可用页形、层次化文字线条和具有 Q 识别性的轮廓组合。
- 形成一个清晰主图形，缩小后仍能识别；速度感以简洁路径或视觉节奏表达，避免密集小字、复杂文档截图、叠加多个徽章和依赖完整单词的识别方式。
- 不用聊天气泡/机器人作为主意象，不将产品误导为 AI 聊天或文件传输工具。颜色需与现有阅读界面协调，并能在浅/深 Dock 背景上辨认。
- 遵循 macOS 应用 icon 的安全区和材质表现；应用资产与窗口内的单色操作 icon 分开。最终定稿说明主轮廓、色板和小尺寸简化方式。

### 5.2 生成与定稿流程

当前采用用户提供的视觉定稿，保留原始包身份、各文件原件和 SHA-256，再按应用、
favicon、Logo 与 Banner 的实际用途选择素材。独立应用稿先清除近透明噪点，等比留边
生成 1024 母版，再输出多尺寸原生资源；不拉伸图形或重绘其视觉内容。
原先等待生成工具和比较三个新候选的步骤由本次明确提供的素材替代，不补造 prompt
或未执行的生成记录。

### 5.3 资产与验证

| 交付项 | 要求 |
| --- | --- |
| 设计记录 | 用户提供的原包身份、原件、选定理由、母版来源、使用说明；仅实际生成时记录 prompt |
| 母版 | 至少 1024 × 1024 PNG，无水印、无意外边缘；透明区/底板按定稿明确保留 |
| macOS | 完整 iconset / `.icns`，覆盖 16/32/128/256/512 pt 的 1×/2×资源；小尺寸必要时单独简化 |
| 当前打包配置 | 新的 32×32、128×128、128×128@2x PNG、`.icns`、`.ico`；审查已有其他平台资产，仍保留的发布资产同步更新 |
| 前端品牌资源 | 实际使用的网页 icon、空状态/关于/品牌图片与定稿一致；文件类型图标不因此替换成应用 icon |
| 预览与清单 | 浅/深背景及 16/32/64/128/256/1024 尺寸对比图，资产路径与 SHA-256 |

必须检查实际打包配置、包内资源及安装后的 Dock/Finder/关于显示。icon 更新的验证记录区分系统缓存问题与包内资产错误，不以仓库中新增 PNG 宣称已经替换安装版。Windows/Linux 图标格式的更新不代表这些平台已完成产品验收。
