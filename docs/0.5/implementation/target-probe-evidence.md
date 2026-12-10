# T050-02 第三方分享目标探针

验证于 2026-12-10。实机为 macOS 27.2.1（`26B7131`，arm64），产品基线 `8c91902`。前台观察使用已安装的 QuickFile 0.4.0（`dev.quickfile.reader`），由独立 AppKit 探针和 CLI 驱动发起操作。0.5.0 分享入口尚无安装候选。Windows 11 x64 本轮无可用测试会话。 [#79](https://github.com/DavidLiRocks/quickfile/issues/79) · [接入通过条件](04-platform-adapters.md#4-探针证据与适配判定)

## 契约冻结依据

- 安装发现、`message_compose`、`agent_draft`、项目定位和 `agent_run` 可独立判定。发现记录绑定已核对的本机身份及分发变体。飞书和 Codex 的包名与实际身份均出现差异，`feishu://` 也由本机飞书包注册。生成计划时还需区分能确认的安装、会话限制及检测失败。
- 两个 Agent 动作均传入源文件绝对路径。项目目录是独立参数。正文保留用户消息和选区，以及两者的 Unicode、换行与缩进。Message 使用已保存文件版本的不可变附件。附件消费时点、大小限制、最大正文预算及目标回执仍需按实际适配路径验证。
- 进程启动、建立会话、任务接收及完成分别取证。Codex App Server 和 Pi RPC 可按请求标识核对接收结果，CLI 事件及终态单独解释。映射发生错误且可能已提交时保留操作状态，禁止自动重发。
- 本轮没有 Message 操作达到发布门槛。Codex、Claude Code 和 Pi 的 macOS CLI 本地协议验证通过，Pi 的扩展草稿亦有端到端合成样本。明确的测试账号、厂商鉴权与权限以及 0.5.0 候选集成仍待复验。Windows 各目标保留未验证状态。 [分享事务契约](03-contracts-and-handoff.md) · [安装候选验证](06-validation-and-release.md)

## Message

| 目标 | macOS 安装与可观察结果 | Windows 11 x64 的接口候选及复测前置 |
| --- | --- | --- |
| 飞书 | 本机 `Lark.app` 的 bundle ID 为 `com.electron.lark`，版本 `147.0.7727.149`、构建 `7727.149`，Developer ID 签名主体为北京飞书，Team ID 为 `XY6NLV7YTS`。可执行文件、`CFBundleName` 及英文显示名为 Feishu，简中显示名为飞书，同一包注册 `feishu://` 和 `lark://`。包中未发现分享扩展，文件、正文和混合分享选单均未列出它。飞书开放平台的上传文件及发送消息是服务端调用。 | 需安装中国版并记录签名、安装方式及包身份或已注册桌面应用，使用飞书测试组织帐号核对原生分享与收件人选择。国际 Lark 分发身份及操作分别核对。 [飞书下载](https://www.feishu.cn/download) · [上传文件](https://open.feishu.cn/document/server-docs/im-v1/file/create) · [发送消息](https://open.feishu.cn/document/server-docs/im-v1/message/create) |
| 微信 | `com.tencent.xinWeChat`，版本 `4.2.1`、构建 `270601`，Developer ID Team `5A4RE8SF68`。`pluginkit` 可查到 `com.tencent.xinWeChat.WeChatMacShare`，类型为 `com.apple.share-services`，包声明支持文件。AppKit 两种枚举实测均未列出该扩展，尚无撰写、附件或正文回执。需检查扩展开关、登录状态及分发变体，再用明确的测试帐号复测。 | 需安装官方客户端，记录官网与 Store 变体的实际身份，核对是否注册为支持文件和文本的分享目标，使用两个明确的测试帐号验证发送与取消。 [微信官网](https://weixin.qq.com/) · [微信开放平台](https://open.weixin.qq.com/) |
| 钉钉 | 本机未找到 `com.alibaba.DingTalkMac`、`com.laiwang.DingTalk` 或 `dingtalk://` 处理程序。Homebrew 官网投放清单列有 `DTShareExtension` 相关路径，当前主机无对应扩展回执。公开工作通知接口走企业应用服务端。需安装官网签名包并验证其实际扩展。 | 需官方桌面安装及测试企业、测试联系人，核对真实安装身份、组织策略和原生分享目标。 [客户端下载](https://www.dingtalk.com/) · [macOS 分发线索](https://formulae.brew.sh/cask/dingtalk) · [工作通知](https://open.dingtalk.com/document/development/asynchronous-sending-of-enterprise-session-messages) |
| Microsoft Teams | 本机未找到 `com.microsoft.teams2`、`com.microsoft.teams` 或 `msteams://` 处理程序。公开新聊天深链可以指定收件人和 `message`，文档列出的参数无本地附件字段。 | 需安装当前 Teams 并按工作／学校帐号和个人帐号分别核对包注册、深链及系统分享目标。深链正文和附件消费须分别观察，最后验证同一撰写可完成两者。 [Teams 新聊天深链](https://learn.microsoft.com/en-us/microsoftteams/platform/concepts/build-and-test/deep-link-teams#deep-link-to-start-a-new-chat) |
| Slack | 本机未找到 `com.tinyspeck.slackmacgap` 或 `slack://` 处理程序。文档化深链可定位工作区与对话，也可打开已有 Slack 文件的分享界面（要求 Slack 文件 ID）。合成本地文件与正文的交接无实机回执。 | 需安装官方客户端，核对网站安装与 Store 变体，使用有文件上传权限的测试工作区和明确的测试收件人，查证可处理两种格式的本地入口。 [Slack 深链](https://docs.slack.dev/interactivity/deep-linking/) |

Windows 桌面探针可对已知 HWND 调用 `IDataTransferManagerInterop::GetForWindow`、`ShowShareUIForWindow`，在 `DataRequested` 里设置 `DataPackage.SetStorageItems` 和 `SetText`。这些接口提供系统选单及载荷格式。每个目标仍需实测是否能定向到该目标及是否保留两个数据项，并区分打开、取消和发送回执。用 `Get-AppxPackage` 和 `Get-StartApps` 记录包身份及 AUMID，传统桌面安装读取已注册应用及签名可执行文件。CLI 同时核对 `Get-Command -All`、别名解析和可执行文件签名或分发包归属。Windows 入口的包身份和文件交接仍无实机证据。 [Windows HWND 分享接口](https://learn.microsoft.com/en-us/windows/win32/api/shobjidl_core/nn-shobjidl_core-idatatransfermanagerinterop) · [文件载荷](https://learn.microsoft.com/en-us/uwp/api/windows.applicationmodel.datatransfer.datapackage.setstorageitems) · [正文载荷](https://learn.microsoft.com/en-us/uwp/api/windows.applicationmodel.datatransfer.datapackage.settext)

### macOS 复现与发送验收

1. 对候选运行 `NSWorkspace.urlForApplication(withBundleIdentifier:)`，从返回包读取版本和显示名，用 `codesign -dv --verbose=2` 核对签名。需要确认 URI 归属时用 `NSWorkspace.urlForApplication(toOpen:)` 只查处理程序。运行 `pluginkit -m -A -v -p com.apple.share-services` 核对扩展注册。分发渠道根据实际获取包、签名和注册记录填写。此次微信和飞书核对到 Developer ID 包，原始下载方式未核实。
2. 以含中文和空格的路径写入合成附件 `分享 样本.txt`，字节为 UTF-8 的 `T050-02 文件 v1\n`，SHA-256 为 `cafc1e417d5a3ac28d548bd797cf68a908d5a498a7e98ca0b114c39e3c646816`。对 `[fileURL]`、`[text]` 和 `[fileURL, text]` 分别观察 `NSSharingServicePickerDelegate` 的 `proposedSharingServices`。本轮用有窗口的 AppKit 探针实测，三组候选仅有系统服务。独立的 `NSSharingService.sharingServices(forItems:)` 调用也只返回系统服务，该 API 已被标记弃用。微信和飞书均未出现。
3. 有测试帐号时，从 QuickFile 的两个入口各确认一次，核对目标出现真实附件且正文可编辑。从接收测试帐号下载附件、比对摘要，核对选区及用户消息，另测取消和系统分享返回时附件是否还需保留。当前未用任何真实通讯联系人，实收摘要、正文、取消回执及暂存租期均未验证。 [AppKit 分享选单](https://developer.apple.com/documentation/appkit/nssharingservicepicker) · [Message 验收](../../specs/0.5.0/acceptance.md#3-message)

## Agents

| 目标 | macOS 安装与身份 | 草稿和项目定位 | 后台、原路径与焦点 | Windows 11 x64 缺口 |
| --- | --- | --- | --- | --- |
| Claude Code | 初始未找到可执行文件。本轮临时 npm 前缀安装 `@anthropic-ai/claude-code@2.1.337`，核对 npm shim 及 `@anthropic-ai/claude-code-darwin-arm64` 原生可执行文件。 | 非交互会话的 `system/init` 列出合成项目 cwd。PTY 中确认合成 API 密钥后，位置参数在没有对话提交按键的情况下已产生模型请求。普通和项目内可编辑草稿待验证。 | `--print --verbose --output-format stream-json` 可用。样本读取原路径并通过 `Edit` 原路径保存。焦点通过。安装版也列出 `--bg`，其会话 ID、恢复及终态语义待另验。 | 需安装官方 Windows CLI，验证签名、直接启动和工作目录，测试登录、权限提示、回执和无控制台抢焦点。 [CLI 参考](https://code.claude.com/docs/en/cli-reference) · [非交互模式](https://code.claude.com/docs/en/headless) |
| Codex | 已注册官方桌面 `com.openai.codex`，包名 `ChatGPT.app`、版本 `26.1201.41126`、构建 `33981`、Developer ID Team `2DC432GLL2`。本机 npm CLI 为 `@openai/codex` 0.172.0（npm 的 Node shim 解析到 `codex-darwin-arm64`），桌面自带 CLI 为 0.174.0-alpha.17，本轮协议验证使用 npm CLI。 | 用与 `codex app [PATH]` 同样的 URL（`codex://threads/new?path=…`）交给已核实的 app，系统返回打开成功，合成项目名在桌面 AX 树中可见。此路由只传项目路径。PTY 复测中，CLI 的交互位置参数在任何编辑或确认前产生了模型请求。App Server `thread/start` 回传 cwd，未产生模型请求。可编辑正文和原文件路径同进桌面草稿仍待验证。 | `exec --json` 与 App Server stdio 均用本地模拟服务成功读写原路径。CLI 的同路径原子替换及焦点通过。常驻桌面 App Server 或桌面内项目会话的后台体验待验证。 | 需安装官方桌面与 CLI，取包身份及可执行文件证据。上游 Windows CLI 源码有同一工作区 URL 路由，仍需实测注册、已绑定项目、原路径、认证接收及无前台切换。 [macOS 路由](https://github.com/openai/codex/blob/rust-v0.172.0/codex-rs/cli/src/desktop_app/mac.rs) · [Windows 路由](https://github.com/openai/codex/blob/rust-v0.172.0/codex-rs/cli/src/desktop_app/windows.rs) · [App Server](https://learn.chatgpt.com/docs/app-server) |
| WorkBuddy | 本机在应用清单、注册查找和 CLI 路径中未找到。腾讯官网提供 macOS 与 Windows 客户端；实际 bundle ID、签名和版本待从厂商包获取。 | 厂商产品页有本地工作区与文件能力，未找到文档化的第三方预填草稿、项目路径入口和原路径编解码约定。 | 未找到公开的本地外部提交和可关联的任务接收／完成回执。原路径保存和焦点待验证。 | 两个平台均需官方安装包和明确可用的测试帐号，从厂商确认本地入口、项目选择、系统权限及回执。 [WorkBuddy 官网](https://workbuddy.qq.com/) · [腾讯云产品页](https://www.tencentcloud.com/products/workbuddy) |
| Pi | 初始未发现 `pi`。本轮临时 npm 前缀安装 `@earendil-works/pi-coding-agent@1.9.0`，经包内 CLI 在 Node 26.13.1 上执行。 | CLI 位置参数会调用 `session.prompt`。显式加载使用 `ctx.ui.setEditorText` 的扩展，经 PTY 在合成项目中预填原路径及多行正文，再键入 `EDIT79`。按 Enter 前模型请求数为 0，按 Enter 后模型收到编辑版并将样本保存回原路径。该路线依赖扩展及真实终端交接；普通草稿、默认终端启动与权限尚待 QuickFile 验证。 | `--mode rpc` 的关联响应实测为 `success: true`、`disposition: started`；内建工具原路径读写，`agent_settled(aborted: false)` 后验证磁盘内容。焦点通过。 | 需使用官方安装器或 npm 安装，验证 Node 和脚本入口的真实路径与可执行归属，再复验终端、扩展、非 ASCII 路径及后台焦点。 [Pi 安装与用法](https://github.com/earendil-works/pi/tree/main/packages/coding-agent) · [编辑器扩展 API](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md) · [Pi RPC](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc.md) |

### macOS CLI 样本与回执

在独立临时目录为每个 CLI 建立含空格和中文的合成项目及样本文件，创建隔离的模型配置指向仅监听回环的确定性模拟服务。发送原文件绝对路径，正文用不同标签分出用户消息和选区，第二行选区保留四个空格。服务分别按各 CLI 支持的 JSON/SSE 格式返回只读写该样本的工具调用。所有运行均使用合成凭据。项目 cwd 由进程工作目录或文档化的独立参数指定。v2 内容的 SHA-256 为 `0de52c0a8f01d20c5db521fb60a395bd6649f2743029b455fcde7d9dfa6a1928`。

另用只含 `/usr/bin:/bin:/usr/sbin:/sbin` 的 PATH 启动已解析的绝对入口。Codex npm shim 与 Pi npm 入口均报缺少 `node`，Codex 的原生二进制和 Claude Code 的 npm 入口正常返回版本。此探针模拟精简 PATH。Finder 启动的 0.5.0 候选进程环境待实测。

| 路线 | 复现与观测 |
| --- | --- |
| Codex CLI | 在已核实的二进制上运行 `codex --no-daemon exec --ignore-user-config --ephemeral --skip-git-repo-check --json --sandbox workspace-write -C "$project" -`，配置模拟 Responses 服务并通过 stdin 给入正文。模型请求中的原路径、Unicode、换行与缩进逐字匹配。工具先读取 v1 再用同目录文件原子替换为 v2，原路径读回通过。事件依次包括 `thread.started`、`turn.started`、`item.completed(command_execution, exit_code=0)` 与 `turn.completed`，退出码 0。期间的 `item.completed(error)` 是未配置模拟模型元数据的提示，任务仍完成。 [CLI JSON 事件](https://learn.chatgpt.com/docs/non-interactive-mode) |
| Codex App Server | 运行 `codex --no-daemon app-server --listen stdio://`。先发 `initialize` 和 `initialized`，再用 `thread/start` 指定 `cwd`、`ephemeral: true` 和 `sandbox: workspace-write`。返回同一项目 cwd，此时模型请求为 0。发送 `turn/start`，关联响应和 `turn/started` 为 `inProgress`，`turn/completed` 的状态为 `completed`。原文件已同路径替换。正式适配需验证版本、调用取消和断连后的只查询路径。 [版本化协议](https://github.com/openai/codex/blob/rust-v0.172.0/codex-rs/app-server/README.md) |
| Claude Code | 在合成项目内以 `--bare --print --verbose --output-format stream-json --no-session-persistence` 启动，限定工具为 `Read,Edit`，在合成配置里测试 `acceptEdits`。服务精确匹配原路径与正文，`system/init` 的 cwd 正确，其后有针对本轮的 `Read` 和 `Edit`，最后 `type: result`、`subtype: success`、`is_error: false`，退出码 0 且原路径内容变为 v2。初始 `system/init` 可用于识别会话，任务开始需要后续对应活动的证据。正式适配沿用目标权限设置。 [Claude Code 非交互模式](https://code.claude.com/docs/en/headless) |
| Pi RPC | 在合成项目内运行 `pi --mode rpc --no-session --agent-dir "$state"`，关闭默认扩展和上下文发现并选用模拟模型。向 stdin 写入带唯一 `id` 的 JSONL `get_state` 及 `prompt`。`get_state` 确认 RPC 可交互。`prompt` 的关联响应为 `disposition: started`，随即出现 `agent_start`、成功的 `read` 和 `write`、`agent_end` 和 `agent_settled`，磁盘同路径为 v2。判定时同时看 disposition 及终态错误。 [Pi RPC 生命周期](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc.md#run-lifecycle) |
| Pi 草稿 | 在有 PTY 的合成项目内运行 `pi --no-session --no-approve --no-extensions -e "$extension"`，用隔离配置指定测试模型。扩展在 `session_start` 中调用 `ctx.ui.setEditorText(draft)` 而不调用 prompt，再用 `ctx.ui.getEditorText()` 核对原值、项目 cwd 及编辑结果。按 Enter 前请求数为 0。按 Enter 后收到编辑版并读写原路径。 [Pi 扩展 API](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md) |

焦点探针先激活已安装的 QuickFile 0.4.0，再以无 TTY 的 pipes 启动 Codex CLI、Claude Code 打印模式与 Pi RPC 三个样本。约每 10 ms 读取 `NSWorkspace.frontmostApplication`，并监听激活通知及比较 QuickFile 的 AX 焦点窗口和控件。三轮分别取得 54、35、22 次采样，未观察到其他应用激活或焦点变化。App Server 和 Pi 交互终端不在这组采样内。

QuickFile 自身的活动文档刷新、同路径原子保存后重新绑定、未保存草稿保护由 #80 的基线探针负责；本轮文件验证终点是目标实际从原路径读到 v1 并在同一路径读回 v2。进入 0.5.0 候选验收时，需分别从两个分享入口发起，核对正在阅读的样本可见刷新、未保存草稿保留及前台状态。 [#80](https://github.com/DavidLiRocks/quickfile/issues/80) · [Agents 验收](../../specs/0.5.0/acceptance.md#4-agents)


### Claude Code 后台适配

macOS Apple Silicon 的发现扫描探测 `~/.local/bin/claude`、`/opt/homebrew/bin/claude` 和 `/usr/local/bin/claude`。检查解析后的可执行文件、Anthropic 签名和已验证 2.1.337 的 CodeDirectory 哈希。重复指向同一二进制的入口合并，其他已签名版本显示为受限。派发前重新核验安装身份。

适配器在原文件的父目录直接启动 `claude --print`。每次派发分配新会话标识，从标准输入传入一条 JSON 用户消息。原路径、消息和选区由结构化提示词的独立字段保存。后台派发沿用 Claude Code 现有鉴权及权限设置。与此次会话匹配的 `system/init` 之后，首个顶层 assistant `message_start` 确认接收，`result` 给出终态。初始化或者进程退出时尚无相应回执，结果保持待确认。Claude Code 可以在工具拒绝后正常结束对话，任务完成回执反映对话终态，文件是否修改由 QuickFile 的原路径刷新确认。

用已安装的签名 CLI 及回环合成服务执行下列可选检查。合成服务匹配原路径、选区和正文，触发真实的 `Read` 和 `Edit`。按临时配置允许写入时，源文件更新。显式拒绝 `Edit` 时，合成服务收到工具错误，源文件保留原样。

```sh
QF_TEST_CLAUDE_BIN=/absolute/path/to/claude npm run test:rust -- verified_claude_binary -- --ignored
QF_TEST_CLAUDE_BIN=/absolute/path/to/claude npm run test:rust -- real_claude_writes -- --ignored
```

在 macOS 27.2.1 Apple Silicon 上，用源码提交 `7af366c` 构建并签名独立调试包。通过 `open -a` 将合成 Markdown 打开到真实 WKWebView，从顶栏发现并派发 Claude Code。回环服务核对绝对路径及正文，源文件从 v1 写成 v2，QuickFile 的活动文档更新并保留活动文档身份。执行期间 13 次采样均保持 QuickFile 应用前台，结束时 WebView 保持焦点并显示任务完成。调试包可执行文件 SHA-256 为 `80331a36aa03588c1d929b580b5f7af29a1c6ddf460dbe79af485a52c2b6289b`。

签名发布候选仍需复测 Finder 启动环境、真实账号鉴权、焦点和可见刷新。可编辑草稿和 Windows 交接继续验证。

### 钉钉与 WorkBuddy 的 macOS 安装发现

本轮在 Apple Silicon 上静态检查官网分发包，核对签名和签名覆盖的版本字段。Share with 在每次展开时重新查询 Launch Services，以已签名的 bundle ID 和发行团队识别本机安装。

| 官网应用 | 签名 bundle ID | Developer ID Team | 应用短版本及构建 |
| --- | --- | --- | --- |
| 钉钉 Apple Silicon DMG | `com.alibaba.DingTalkMac` | `XN6U3EV979` | `9.0.15`，构建 `60835758` |
| WorkBuddy Apple Silicon ZIP | `com.tencent.workbuddy.mac` | `FN2V63AD2J` | `5.12.3`，官网更新版本 `5.12.3.45538627` |

钉钉 DMG 以只读方式挂载，用 `pkgutil --expand-full` 提取已签名的安装载荷。应用内含同团队签名的 `com.apple.share-services` 扩展，附带文件和可编辑正文的撰写流程待实机验证。WorkBuddy ZIP 与官网更新元数据的 SHA-256 完全一致，解包后核对主应用签名，草稿、项目定位和后台执行待实机验证。

以解包后的官网应用运行专项测试。测试验证一秒预算内的签名与版本读取，以及用户界面收到的受限能力。 [钉钉官网下载](https://www.dingtalk.com/download) · [WorkBuddy 官方 Apple Silicon 更新元数据](https://www.codebuddy.cn/v2/update?platform=workbuddy-darwin-arm64)

```sh
QF_TEST_DINGTALK_APP="/path/to/DingTalk.app" QF_TEST_WORKBUDDY_APP="/path/to/WorkBuddy.app" \
  npm run test:rust -- official_dingtalk_and_workbuddy -- --ignored
```

### Pi 后台执行

Apple Silicon macOS 的 Pi 1.9.0 官方独立发行包支持通过 `--mode rpc` 在原文件父目录后台运行。安装发现和派发复核发行文件摘要，后台执行可以独立于 Ghostty 使用。CLI 沿用用户 Pi 配置与权限。

QuickFile 通过 stdin 发送一条带操作 ID 的 JSONL 提示词。对应 `prompt` 的 `started` 响应确认接收。监控保持 stdin 开放，等待最后一轮 assistant 结果及 `agent_settled` 后关闭 stdin，让子进程退出。认证失败、无模型和退出前回执缺失均按目标的实际响应报告。

```sh
QF_TEST_PI_BIN=/absolute/path/to/pi npm run test:rust -- real_pi_rpc_waits -- --ignored
```

真实 CLI 回环测试逐字核对中文及空格路径、选区和消息。正常任务写回原文件，失败任务保留原始字节。使用独立签名调试包从真实 WKWebView 顶栏触发同一路径时，QuickFile 自动刷新当前文档并显示完成。派发期间七次采样均保持 QuickFile 前台，结束时仍有 WebView 焦点。调试包可执行文件 SHA-256 为 `a97863f86f6618a22c8286d1f6f9cbede5d5862e391e76e3c896fe5f47a824b2`。正式安装候选与 Windows 待验。 [Pi RPC 文档](https://github.com/earendil-works/pi/blob/v1.9.0/packages/coding-agent/docs/rpc.md)
