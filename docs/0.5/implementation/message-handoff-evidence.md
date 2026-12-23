# Message 交接验证

涉及 AC050-02、AC050-04 和 AC050-07。[#85](https://github.com/DavidLiRocks/quickfile/issues/85) · [#79 探针](https://github.com/DavidLiRocks/quickfile/issues/79#issuecomment-7573291228)

## Teams 文件分享

2026-12-16，Apple Silicon，macOS 27.2.1（26B131），Microsoft Teams 个人账号。Launch Services 找到一个 `com.microsoft.teams2` 安装，签名团队为 `UBF8T346G9`，产品名为 `Microsoft Teams`，可执行文件为 `MSTeams`，版本为 `26304.1206.5384.1209`。AppKit 分享面板未列出 Teams。

### 文件卡片拖拽

1. 从隔离测试版的顶栏点选 Microsoft Teams，菜单收起，Teams 打开，QuickFile 没有弹出发送框。暂存副本保留 `QuickFile Teams 附件测试.md` 原名，与 369 字节合成样本逐字节一致。SHA-256 为 `75df54d44497e3fe9f8f1107fe10a456de93b5ac5f686f47695f72143d82e20d`。
2. 自动化只能定位主窗口，因此用独立测试窗口加载相同的 AppKit 文件卡片模块。卡片显示图标、文件名、拖动说明和关闭按钮。在卡片内松手后卡片保留。拖入 Teams 个人账号的本人会话，最初只出现 `Drop your files here`。重试后输入框内出现一份同名 Markdown 附件，卡片收起。尚不能断定首次拖动未完成的原因。
3. 点击 Teams 的 `Remove attachment` 后，确认消息输入框为空、没有附件，没有发送消息。另测点击卡片右上角关闭，暂存副本已清理。从测试版打开菜单到拖放、移除及关闭卡片，系统通用剪贴板的变更计数保持一致。
4. 仅验证了这个客户端、账号、会话和文件类型。未核实 OneDrive 存储、实际发送或收件。工作或学校账号、其他版本和 Windows 的实际文件分享仍待分别验证。

`npm run test:rust -- share_discovery::macos::file_handoff -- --include-ignored` 覆盖安装签名、文件 URL、仅允许向外拷贝的拖动操作、飞书剪贴板和本地化提示。Chromium 和 WebKit 覆盖顶栏及选区操作、未保存修改提示、取消预检、避免重复提交、查询原操作和未验证的安装。

![Teams 文件分享菜单](diagrams/teams-file-share.png)

![将合成文件拖入 Teams 会话的卡片](diagrams/teams-drag-card.png)

### 早期剪贴板试验

[#168](https://github.com/DavidLiRocks/quickfile/issues/168) 记录了此前的粘贴问题。使用 QuickFile 早期预览版或访达复制同一文件，在本人会话中粘贴均未出现附件。当前实现仅使用原生拖拽，不再为 Teams 写入系统通用剪贴板。

## 飞书文件分享

### 自动粘贴

2026-12-23，macOS，飞书 147.0.7727.149。飞书未注册系统共享扩展。使用合成 Markdown 文件测试直接打开，未见收件人选择器。只读检查确认飞书搜索框和聊天输入框的辅助功能结构不同，编辑菜单提供 `paste:`。退出搜索后焦点可回到原输入框，不能据此判定选中了新会话。

独立 AppKit 测试窗口模拟搜索和切换会话。新会话的空输入框收到一次粘贴，退出搜索回到原会话、切换到其他窗口或新会话有草稿时均未触发粘贴。独立剪贴板验证文件卡片的粘贴提示、剪贴板变更和重新复制。下图使用合成文件和隔离窗口。未向真实会话粘贴或发送附件，安装版授权、真实飞书会话切换和接收端内容仍待验证。

后续验证发现，飞书切到前台时可能只聚焦聊天页面或侧栏。只读探针从原窗口定位到聊天编辑器，并识别到一种占位提示布局，包含同组的四个静态标签、位于起点的空选区和已禁用的发送按钮。辅助功能信息无法可靠地把示例文件、所选会话和发送确认按钮绑定在一起，最终确认仍由用户完成。独立窗口验证从侧栏开始切换和取消。早期版本的独立剪贴板验证重新复制成功后立即关闭卡片，手动粘贴提示自动收起后文件 URL 仍可用。

### 附件确认与恢复

使用独立 AppKit 窗口、专用剪贴板和合成文件复测。测试窗口仅记录粘贴动作，发送和取消按钮没有绑定操作。用原生卡片核对选择、粘贴、确认、关闭和本地回执。覆盖独立弹窗、内嵌弹窗、中英文按钮、延迟弹窗、已有弹窗、文件名不符和缺少取消按钮。选择失败时可显式放入当前会话，尝试后未能核对时不重复粘贴。早期测试有过偶发未触发，真实飞书的确认框控件和不同客户端版本仍待验证。

![飞书自动粘贴](diagrams/feishu-auto-paste.png)

![未粘贴时可放入当前会话](diagrams/feishu-paste-here.png)

![未能确认时先核对附件](diagrams/feishu-unconfirmed.png)

![飞书手动粘贴与权限入口](diagrams/feishu-allow-paste.png)

### 分享途中授权

在独立 AppKit 窗口中模拟辅助功能权限变化，使用合成文件和专用剪贴板。原先点击「允许自动粘贴…」再授权会停在「放入当前会话」。修复后，返回测试客户端并选中其他会话，空输入框收到一次粘贴。搜索已打开时不会再次打开，取消搜索返回原会话时未粘贴。仅改变权限、关闭卡片或中途更换剪贴板内容时也未粘贴。这里模拟了权限查询和授权请求，未验证真实系统授权流程和飞书附件确认框。

![等待用户授权并返回飞书](diagrams/feishu-authorizing.png)

### 搜索结果与空输入框

只读检查已授权客户端的控件状态时，焦点曾从搜索输入框短暂转到同一搜索弹窗内的分组，随后才回到聊天窗口。原逻辑在分组获得焦点时已停止。空白编辑器的折叠光标也可能位于占位提示内部。观察到的另一个情况是返回聊天后输入框控件没有变化，单靠这一点无法推断收件人发生了变化。

在独立 AppKit 窗口和专用剪贴板中，分别模拟焦点转移和占位提示内部的空选区，旧版两次均未执行粘贴。修改后，两种情况单独出现或同时出现时，新输入框均收到一次粘贴。取消搜索、等待过长、草稿、非空选区以及复用原编辑器不会触发自动粘贴。焦点在页面上时，用户主动点击「放入当前会话」可以聚焦可见的空白输入框并粘贴一次。尚未在真实会话验证新版的附件确认框。

### 无需另行复制

在隔离 AppKit 窗口中复现了两种需要手动操作的情况。搜索关闭后，焦点短暂回到原输入框再切换，或新会话已经显示但焦点停在页面。修改前两种场景都停在「放入当前会话」。修改后两种场景都只在新会话触发一次粘贴。原会话、草稿和其他窗口未触发粘贴。

已授权路径将复制延后到确认新会话的空输入框之后。使用专用剪贴板预置合成文本，核对搜索期间保留原内容，放入附件后变成目标文件 URL。专用剪贴板在搜索期间改变时，原自动操作停止。点击「放入当前会话」后，检查专用剪贴板中的文件 URL 与暂存文件一致，测试接收窗口只收到一次粘贴，确认框匹配后卡片收起。初次复制失败时也验证了这一流程。

![剪贴板改变后一步放入](diagrams/feishu-restore.png)

![飞书菜单](diagrams/feishu-client-menu.png)

### 早期拖拽验证

2026-12-21，Apple Silicon，飞书 147.0.7727.149。使用独立的 QuickFile 0.5.0 预览版和 `QuickFile 飞书附件测试.md`。样本为 393 字节，SHA-256 为 `ed8d5a0611b9a56b56173969bcd6b73ca091728984c4889de332238166c867fa`。

1. 从顶栏菜单选择飞书。飞书切到前台，全局搜索框可直接输入。系统剪贴板只有一个本机文件 URL，文件名、大小和摘要与样本一致。已恢复测试前的剪贴板内容。
2. 自动化只能定位 QuickFile 主窗口。在独立测试窗口加载相同的 AppKit 卡片模块，核对文件名、图标、拖拽说明和关闭按钮。首次模拟拖动未完成交接，重试后本机测试接收窗口确认收到一份同名、同摘要的文件，卡片随之收起。未向真实飞书会话投放或发送文件。
3. 使用独立剪贴板复测。7 秒后卡片仍在，点击关闭后仍能通过文件 URL 读取样本。释放剪贴板持有的副本后临时文件消失。Rust 测试另覆盖拖拽和剪贴板的独立清理、共享副本计数、14 种语言的拖拽提示及本机飞书验签。
4. Chromium 和 WebKit 验证顶栏和选区只提示拖拽、未保存修改提醒、无附加选区或正文、取消预检和防重复提交。
5. 在蓝色背景上截取包含阴影的完整浮窗。修复前，卡片圆角外有矩形模糊边缘。对 AppKit 材质设置圆角遮罩后，同一背景下四角不再露出直角。另用浅色和深色背景复核飞书与 Teams 的共用卡片。

![飞书文件分享菜单](diagrams/feishu-file-share.png)

![拖入飞书会话的文件卡片](diagrams/feishu-drag-card.png)

2026-12-16 的上一轮验证覆盖了本人会话内的粘贴与取消。顶栏和 Markdown 选区交接后，飞书原生确认框均仅显示一份同名附件。两次均取消，未产生新消息或文字草稿。退出预览版后暂存副本已清理。

## 微信文件分享

2026-12-15，Apple Silicon，macOS 27.2.1（26B131），微信 4.2.1（270690）。本次范围为调起文件分享。下方历史记录中的混合载荷结果保留供对照。

1. 本机先前实测微信共享扩展关闭时无法交接，开启后可发现。使用合成样本 `微信 测试.md` 对照原文件与暂存副本，文件名一致，SHA-256 均为 `e052657cd86a22c5538139ac680dea7ab938cf59cfd4ecb1608562dfc56a4124`。已验证在微信内取消后的副本清理。
2. 去掉 QuickFile 确认框后，在隔离构建中从顶栏和选区菜单分别点选微信，两次都直接显示微信扩展 `com.tencent.xinWeChat.WeChatMacShare` 的 `Send to Chat` 与 `1 file(s)`。从选区分享时，暂存文件摘要与合成样本一致。未选择联系人或实际发送。此轮自动化未能操作隔离实例中微信扩展的取消按钮，已结束隔离实例并清理暂存样本。
3. 复测引导时保持系统开关开启，仅在隔离构建中模拟首次发现不可用。点击「打开系统设置」后系统定位到「登录项与扩展」的扩展列表，可见微信。检测到真实共享服务后菜单自动切换回文件分享项，没有自动提交。
4. Chromium、WebKit 覆盖两个入口直接分享、未保存提示、打开设置、自动及手动刷新、关闭菜单、失败恢复和未知回执。用 `npm run test:rust -- installed_wechat -- --ignored` 验证微信及扩展身份。

| 共享未开启 | 共享可用 |
| --- | --- |
| ![微信扩展引导](diagrams/wechat-sharing-settings.png) | ![微信文件分享菜单](diagrams/wechat-file-share.png) |

## 历史混合载荷验证

2026-12-10，Apple Silicon，macOS 27.2.1（26B7131）。探针直接调用 AppKit 和 Launch Services。

| 目标 | 观察结果 | `message_compose` |
| --- | --- | --- |
| 微信 | 4.2.1（270601、270627），`com.tencent.xinWeChat`，Team ID `5A4RE8SF68`。两个安装均注册了 `com.tencent.xinWeChat.WeChatMacShare`。文件、纯文本及混合载荷都没有列出该分享服务。`weixin://` 解析到微信。 | 受限。当前环境缺少可验证的附件及正文撰写入口。 |
| 飞书 | 147.0.7727.149（7727.149），`com.electron.lark`，Team ID `XY6NLV7YTS`，包内产品名及可执行文件名 `Feishu`。两种负载的单项及混合测试均未列出飞书。`feishu://` 与 `lark://` 都解析到该飞书安装。 | 受限。需要证明同一入口带入附件及可编辑正文。国际 Lark 需用其实际安装包单独验证。 |
| 钉钉 | 本机候选未找到，`dingtalk://` 无本地处理程序。 | 待目标客户端和具备会话权限的测试企业账号。 |
| Microsoft Teams | 本机候选未找到，`msteams://` 无本地处理程序。 | 待已登录的桌面客户端及测试租户验证附件交接。 |
| Slack | 本机候选未找到，`slack://` 无本地处理程序。 | 待已登录的桌面客户端及测试工作区验证附件交接。 |
| Windows 11 x64 | 本次未取得此环境的交互会话。 | 需具有已安装客户端的 Windows 11 x64 桌面会话，核对安装身份、HWND 分享面板及目标是否支持混合载荷。 |

### 复现 macOS 枚举

```sh
pluginkit -m -ADvv -i com.tencent.xinWeChat.WeChatMacShare
xcrun swift - <<'SWIFT'
import AppKit

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false)
defer { try? FileManager.default.removeItem(at: root) }
let file = root.appendingPathComponent("测试 附件.txt")
try Data("QuickFile #85 synthetic fixture\n".utf8).write(to: file)
let selection = "选区第一行\n    保留缩进"
let message = "正文第一行\n正文第二行"
let cases: [(String, [Any])] = [
    ("file", [file]),
    ("selection", [selection]),
    ("message", [message]),
    ("file+combined-text", [file, selection + "\n\n" + message]),
    ("file+selection+message", [file, selection, message]),
]
for (name, items) in cases {
    print(name, NSSharingService.sharingServices(forItems: items).map(\.title))
}
for scheme in ["weixin", "feishu", "lark", "dingtalk", "msteams", "slack"] {
    let appURL = URL(string: "\(scheme)://").flatMap {
        NSWorkspace.shared.urlForApplication(toOpen: $0)
    }
    print(scheme, appURL.flatMap(Bundle.init(url:))?.bundleIdentifier ?? "(unresolved)")
}
SWIFT
```

对照 #79 的带窗口分享面板结果。本机测试只枚举入口。正文编辑、接收方核对和发送回执需要已登录的测试账号、明确的测试收件人，以及可打开带文件和正文的撰写入口。

### 复现 macOS 窗口分享面板

在已登录的 macOS 图形桌面会话中，从仓库根目录运行下列命令。探针打开独立窗口，通过 `NSSharingServicePickerDelegate` 记录系统候选，过滤候选后关闭面板。探针使用临时合成文件和正文，不修改客户端或系统分享设置。

```sh
probe_dir=$(mktemp -d -t quickfile-message-picker)
xcrun swiftc -warnings-as-errors -parse-as-library tests/acceptance/MessageSharePicker.swift -o "$probe_dir/probe"
"$probe_dir/probe"
unlink "$probe_dir/probe"
rmdir "$probe_dir"
```

在 macOS 27.2.1（26B7131，arm64）上，附件加合并正文、附件加独立选区和正文，以及分别使用 `NSItemProvider` 提供附件和正文，三组均返回 AirDrop、Mail、Messages、Notes 等系统候选。三组都关闭了系统面板。微信（含 270627）和飞书都未出现在候选中，客户端撰写与取消仍待验证。 [#85 窗口复测](https://github.com/DavidLiRocks/quickfile/issues/85#issuecomment-7580699990)

微信公开分享与收藏的 OpenSDK 文档覆盖移动端。macOS 上可观察到深链注册和分享扩展，暂未找到能合并交接附件和可编辑正文的公开入口。飞书本机的 `feishu://` 和 `lark://` 注册提供定位证据，包声明的文件打开关联为 `.eml` 和 `.msg` Viewer。飞书开放平台列出的上传文件和发送消息是服务端接口。 [微信分享与收藏文档](https://developers.weixin.qq.com/doc/oplatform/Mobile_App/Share_and_Favorites/iOS.html) · [飞书上传文件](https://open.feishu.cn/document/server-docs/im-v1/file/create) · [飞书发送消息](https://open.feishu.cn/document/server-docs/im-v1/message/create)

### Slack 与 Teams 安装发现

[#82](https://github.com/DavidLiRocks/quickfile/issues/82) 在 Apple Silicon 上从官方分发包提取应用并复验签名及版本。QuickFile 每次扫描通过 Launch Services 获取本机应用路径，再通过 Security.framework 核对开发者身份和签名版本字段。早期探针仅验证安装。当前 Teams 的文件交接见[本机实测](#teams-文件分享)，Slack 仍为未验证。

| 分发 | 签名包标识 | Developer ID Team | 签名版本 |
| --- | --- | --- | --- |
| Slack 官网 Apple Silicon DMG | `com.tinyspeck.slackmacgap` | `BQR82RBBHL` | `4.53.304` |
| Microsoft Teams 官网 macOS PKG | `com.microsoft.teams2` | `UBF8T346G9` | `26304.1206.5384.1209` |

从官方下载文件提取应用后，可直接验证真实签名应用和返回的能力。Slack DMG 以只读方式挂载。Teams 安装包使用 `pkgutil --expand-full` 解开到临时目录。

```sh
QF_TEST_TEAMS_APP="/path/to/Microsoft Teams.app" QF_TEST_SLACK_APP="/path/to/Slack.app" \
  npm run test:rust -- official_mac_message_clients_match_verified_capabilities -- --ignored
```

本轮覆盖官网分发的静态验签。安装候选仍需验证已登录客户端、实际撰写与附件交接。 [Slack 官方下载](https://slack.com/ssb/download-osx-silicon) · [Teams 官方下载](https://go.microsoft.com/fwlink/?linkid=2249065)

### 安装候选复验

1. 记录 QuickFile 候选提交、安装包摘要、系统与目标分发版本。准备含中文、空格的无机密样本，记录 `shasum -a 256 '测试 附件.txt'`。
2. 分别从顶栏和选区启动分享。微信按上面的文件分享步骤验收。其他目标检查附件和可编辑的正文，选区入口还需逐行核对换行与缩进。确认目标无预设收件人。实发验收需各客户端内可唯一辨认的测试联系人或测试群别名。用户亲自选定测试收件人并确认发送。
3. 用测试接收方打开附件并核对摘要、正文和选区。再走一次取消，核对测试收件方无新内容。记录目标回执区分撰写、已发送与未知的依据。
4. 记录目标实际读取附件的时点、读取完成信号及迟读或回执超时行为，用该结果确定租约时长和释放条件。

### Windows x64 的 Slack 与 Teams 安装发现

QuickFile 用 AppModel 查询当前用户注册的主包，核对包名、发行者 ID、架构和四段版本，并排除开发模式注册和资源包。两个 Slack 发行渠道同时安装时，菜单显示一个 Slack 目标。任一渠道查询失败时，仍显示另一渠道已核实的安装。Slack 和 Teams 的撰写能力均为未验证。

| 分发渠道 | Package Family Name | 取证版本 |
| --- | --- | --- |
| Microsoft Teams 官网 x64 MSIX | `MSTeams_8wekyb3d8bbwe` | 26304.1215.5447.8183 |
| Slack 官网 x64 MSIX | `com.tinyspeck.slackdesktop_8yrtsj140pw4g` | 4.53.304.0 |
| Slack Microsoft Store x64 | `91750D7E.Slack_8she8kybcnzg4` | 4.53.292.0 |

Teams 与 Slack 的官网 MSIX 已通过静态检查。使用相应的可信根证书和 `osslsigncode` 核对文件内容、签名链及时间戳。Slack Store 的包身份和版本来自 Microsoft Store 目录。 [官网 MSIX 验证记录](https://github.com/DavidLiRocks/quickfile/commit/062f90c76149346e5295449be598e12ebe45c279) · [Microsoft Store 目录](https://displaycatalog.mp.microsoft.com/v7.0/products?bigIds=9WZDNCRDK3WP&market=US&languages=en-US)

在 Windows x64 上为当前用户安装表内三个包后，可以运行专项测试，核对实际注册查询及动作状态。

```powershell
npm run test:rust -- official_windows_message_installations_are_discovery_only -- --ignored
```

Windows 桌面安装验收、已登录客户端内的撰写和附件交接仍待验证。
