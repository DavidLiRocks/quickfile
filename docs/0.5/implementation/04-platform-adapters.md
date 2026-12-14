# 04 平台与目标适配

## 1. 平台发现与执行模型

| 对象 | macOS Apple Silicon | Windows 11 x64 |
| --- | --- | --- |
| 桌面客户端 | 用 Launch Services / `NSWorkspace` 确认目标 bundle ID 指向现存 app。记录应用版本和已验证的服务标识，按分发渠道维护变体。 | 核对包身份、AUMID 或已注册的桌面应用及可信安装路径。分别核对 MSIX、传统安装和按用户安装。 |
| 本地 CLI | 在已知厂商安装位置及已验证的用户工具目录解析候选。明确记录 Finder 启动的 QuickFile 与终端 `PATH` 的差异。 | 在已知安装位置、应用执行别名及已验证用户工具目录解析候选。验证 `.exe` 和包别名的实际归属。脚本或 shim 需先证明可无 shell 调用底层运行时。 |
| 原生消息交接 | 优先探测可识别目标的 `NSSharingService` 或该客户端提供的本地接口，可传文件及正文并让用户确认收件人。 | 优先探测客户端本地公开接口。Windows 分享面板探针核对 HWND 绑定、目标定向和附件加正文能否一起交接。 |
| Agent 后台入口 | 通过目标公开提供的非交互接口提交，创建过程保持 QuickFile 前台。 | 通过目标公开提供的非交互接口提交，安装候选实测无控制台或第三方窗口抢焦点。 |

应用和 CLI 均按固定 `targetId` 收敛多个安装变体。发现时读取本机注册信息或已验证安装位置。已安装与会话可用分开记录。确认时重新核对候选身份和能力，系统主线程仅执行需要的 UI 调用。每个适配器维护版本范围、输入载荷、结果解释与部门或组织策略导致的受限状态。后台动作沿用目标的鉴权、审批和权限设置。 [macOS 分享服务](https://developer.apple.com/documentation/appkit/nssharingservice) · [Windows 桌面分享 HWND 接口](https://learn.microsoft.com/en-us/windows/win32/api/shobjidl_core/nn-shobjidl_core-idatatransfermanagerinterop)

### D050-07 目标动作决策

```mermaid
flowchart TD
    A["选定已安装目标"] --> B{"目标分组"}
    B -->|Message| C{"支持文件与正文交接"}
    C -->|支持| D["显示在目标应用中撰写"]
    C -->|不支持| E["显示不可用原因"]
    B -->|Agents| F{"设置已开启且目标支持后台"}
    F -->|是| G["显示立即执行"]
    F -->|否| H{"可打开预填对话草稿"}
    H -->|可用| I["显示打开对话草稿"]
    H -->|不可用| E
    D --> J["用户确认后派发当前动作"]
    G --> J
    I --> J
```

设置已开启而目标只有草稿能力时，草稿按钮同时说明后台不可用的原因。偏好待保存、目标需要登录或检测不完整时使用发送框的受限状态。 [交互和设置](02-ui-and-settings.md#4-设置与生效顺序)

## 2. Message 适配

| 目标 | 首轮探针 | 通过所需结果 |
| --- | --- | --- |
| 飞书 | 分别识别 macOS 与 Windows 的本地飞书客户端。检查系统分享目标或厂商支持的本地撰写入口。 | 用户可选联系人，已有指定文件与两段正文。飞书和 Lark 的身份及能力分别验证。 [飞书开放平台](https://open.feishu.cn/) |
| 微信 | 识别桌面微信，检查系统分享目标能否接受文件和文本并打开可编辑撰写流程。 | 本地帐号可以完成发送。微信开放平台需单独确认桌面端能力和适用客户端版本。 [微信开放平台](https://open.weixin.qq.com/) |
| 钉钉 | 检查已安装客户端的分享服务及其文档化的桌面撰写入口。 | 登录企业帐号后能选收件人并预填文件、选区及消息。企业权限阻断时可解释。 [钉钉开放平台](https://open.dingtalk.com/) |
| Microsoft Teams | 验证个人和工作版客户端注册。会话深链用来核对定位及预填正文。另验证同一操作能否交接实际附件。 | 确认客户端前台撰写、文件和文本与实际接收结果。 [Teams 深链](https://learn.microsoft.com/en-us/microsoftteams/platform/concepts/build-and-test/deep-link-teams) |
| Slack | 核对 `slack://` 定位工作区及目标会话的能力。另验证系统分享或公开桌面入口的文件与文本传输。 | 可核对发送方、收件人及附件内容。工作区定位单独记为能力。 [Slack 深链](https://docs.slack.dev/interactivity/deep-linking/) |

只有经过验证能在同一流程带入文件和可编辑正文的路线才声明 `message_compose`。仅可启动应用、打开会话或预填纯文本时，在目标能力记录中说明缺项。服务器 Bot、工作区 Web API 和通用系统分享面板可作为调研证据，其中缺少指定本地客户端交接或用户控制的路线无法满足本规格。

## 3. Agents 适配

| 目标 | 草稿与项目探针 | 后台与回执探针 |
| --- | --- | --- |
| Claude Code | 识别已安装 CLI。验证启动交互会话是否可填入可编辑文本，记录选定工作目录和文件引用的读取结果。 | Apple Silicon 的签名 CLI 2.1.337 可通过非交互 JSON 流接收任务并返回回执。Windows 待验。 [Claude Code 非交互模式](https://code.claude.com/docs/en/headless) · [实测记录](target-probe-evidence.md#claude-code-后台适配) |
| Codex | 区分桌面客户端、CLI 和已绑定项目。验证公开入口是否可创建未发送草稿并定位到明确项目。 | 非交互模式或 App Server 为候选。分别记录可用平台、协议版本、任务接收事件和终态。 [Codex 非交互模式](https://learn.chatgpt.com/docs/non-interactive-mode) · [Codex App Server](https://learn.chatgpt.com/docs/app-server) |
| WorkBuddy | 按实际安装包识别开发商、bundle ID 或 Windows 包身份。核对厂商是否提供本地对话及项目入口。 | 核对厂商是否提供保持后台的入口、文件读取和任务回执。 [WorkBuddy 产品页](https://www.codebuddy.ai/work) |
| Pi | 通过实际安装渠道核对 CLI 和运行时身份。验证交互启动是否能预填可编辑草稿及项目上下文。 | 验证厂商记录的打印或 RPC 模式、结构化输出以及任务开始和完成的区分。 [Pi coding agent](https://github.com/earendil-works/pi/tree/main/packages/coding-agent) |

每个 Agent 分别声明 `agent_draft`、`agent_run` 和项目定位能力。每项支持动作须能接收原文件的独立副本与消息。后台动作验证隔离目录输出并回收结果。草稿动作在支持产物回执时自动收取，也可提供由用户选择生成文件的导入流程。交互启动时，如果提供提示词会立刻发送，就只评估它与后台模式的契合程度。后台路径需要用户点击发送框里的确认动作才传入内容。遇到登录、审批或等待交互时使用已验证的状态和报错机制，不让原生适配器代替用户授权。

## 4. 探针证据与适配判定

每个目标按系统和分发变体记录一行。当前矩阵中的接入路线均待实机探针，公开文档说明用于选择探测方式。

| 记录项 | 所需证据 |
| --- | --- |
| 环境与身份 | QuickFile 构建、系统版本与架构、目标客户端版本及安装来源、可验证安装身份 |
| 运行限制 | 发现是否启动第三方进程，是否登录，是否依赖权限审批，是否保持前台 |
| 数据与交接 | 含中文、空格的文件名，Message 附件可读证明，Agent 副本读取、结果收取及 QuickFile 写回后刷新，选区换行与缩进，消息可编辑或作为任务输入 |
| 回执与中断 | 首个可确认结果、后续状态查询方式、取消与超时后的行为、附件消费时点 |
| 判定 | 分动作记录「支持」「已知受限」「未验证」「此平台未安装或未分发」，附复现步骤 |

系统分享入口、深链和 CLI 的具体参数由 M0 结果确定。若某目标的公开接口仅提供部分能力，文档记录该版本的实测限制，实施前确定 0.5.0 支持范围。 [实施前置](05-delivery-plan.md#2-阶段与工作项)

旧版探针记录用于确认已验证的程序身份与事件协议。实际交付能力需按 [文件输入和结果协议](07-agent-results-and-history.md#2-同文件任务和产物收取) 重新验证。
