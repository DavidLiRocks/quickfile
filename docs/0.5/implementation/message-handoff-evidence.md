# Message 交接验证

涉及 AC050-02、AC050-04 和 AC050-07。[#85](https://github.com/DavidLiRocks/quickfile/issues/85) · [#79 探针](https://github.com/DavidLiRocks/quickfile/issues/79#issuecomment-7573291228)

## Teams 文件分享

2026-12-16，Apple Silicon，macOS 27.2.1（26B131），Microsoft Teams 个人版会话。Launch Services 只找到一个 `com.microsoft.teams2` 安装，签名团队为 `UBF8T346G9`，产品名为 `Microsoft Teams`，可执行文件为 `MSTeams`，版本为 `26304.1206.5384.1209`。`msteams://` 能定位客户端。下文的 AppKit 窗口探针在三种混合载荷中都没有列出 Teams。**已验证复制文件并切换到 Teams。个人账号的本人会话没有显示附件，尚未通过 AC050-04。** [#168](https://github.com/DavidLiRocks/quickfile/issues/168)

1. 在隔离预览版的顶栏和 Markdown 选区菜单分别点选 Microsoft Teams。两次菜单均收起，系统报告 Teams 在前台。没有弹出 QuickFile 发送框。首次试验中，`NSRunningApplication.activate` 返回失败，修复后在文件已复制时通过 `NSWorkspace` 打开同一路径，不传 URL 或收件人。
2. 每次剪贴板只有一项 `public.file-url`，指向独立的私有临时目录。两份 `QuickFile Teams 附件测试.md` 副本均与已保存的 369 字节样本一致，SHA-256 为 `75df54d44497e3fe9f8f1107fe10a456de93b5ac5f686f47695f72143d82e20d`。选中的部分正文没有写入剪贴板。
3. 收件人为空时，在 Teams 的新消息输入框按 ⌘V 后没有出现附件或文字。此时「操作和应用」菜单仅有格式和传递选项，没有附加文件入口。
4. 在个人账号的本人会话中测试同一文件，按 ⌘V 和使用菜单粘贴均没有出现附件或文字。另从访达复制该样本，在同一会话按 ⌘V，结果相同。访达除文件 URL 外还提供了纯文本和图标。
5. 本人会话的输入框保持为空，没有可移除的附件，没有发送消息。未核实 OneDrive 存储状态。测试工具仅在剪贴板仍是合成文件时恢复原内容。退出预览版后确认暂存副本已清理。

本轮仅覆盖上述个人账号、会话和文件类型。仍需在允许附加文件的会话中分别核对个人版与工作或学校版的粘贴和取消。不能从剪贴板写入成功推断 Teams 已收到文件。

运行 `npm run test:rust -- installed_teams -- --ignored` 可核对本机签名、版本和 QuickFile 提供的仅文件操作。独立剪贴板测试核对文件 URL、清理以及保留新复制的内容。Chromium 和 WebKit 覆盖顶栏和选区入口、未保存修改提示、取消预检、避免重复提交、查询原操作和未验证的客户端。

![Teams 文件分享菜单](diagrams/teams-file-share.png)

## 飞书文件分享

2026-12-16，Apple Silicon，macOS 27.2.1（26B131），飞书 147.0.7727.149（7727.149）。以下结果来自隔离的 QuickFile 0.5.0 预览版和已登录的本机飞书。

1. 分别从顶栏和 Markdown 选区菜单点选飞书。QuickFile 收起菜单，飞书切到前台并打开全局搜索面板。两次均确认搜索框已有输入焦点，无预填搜索词。剪贴板均只有一项 `public.file-url`，指向保留原文件名的私有临时副本。`QuickFile 飞书附件测试.md` 和两份副本均为 372 字节，SHA-256 均为 `038385a7f41bf408e30f861b9ffacb13b574cba2593b4334aeccc7822126b59c`。
2. 按 Esc 退出搜索，回到已打开的飞书本人会话，按 ⌘V。原生确认框显示一份同名附件、大小以及「发送」「取消」。两次都取消，确认没有新增消息或文字草稿。未实发，未验证收件或其他版本的客户端。
3. 前一轮验证了退出预览版时清理两份暂存副本。独立剪贴板测试覆盖仅写文件 URL、启动期间剪贴板变更及清理时保留新内容。`npm run test:rust -- installed_feishu -- --ignored` 包含本机签名和版本检查。
4. Chromium 和 WebKit 覆盖未保存修改提示、忽略选区、取消预检、防止重复提交、查询原操作及切换微信时隔离回执。

在同一台 Mac 上单独运行浮层模块，核对 AppKit 窗口的可见性、位置和焦点。简体中文浮层为 330 × 70 点，距可用区域顶部和右侧各 16 点，未成为键盘焦点，允许鼠标点击穿透。间隔约 0.4 秒再次触发，第一条立即消失，第二条显示约 3 秒。截图仅包含 QuickFile 自身视图。

![飞书文件分享菜单](diagrams/feishu-file-share.png)

![选择联系人或会话后粘贴附件的提示](diagrams/feishu-paste-hint.png)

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
