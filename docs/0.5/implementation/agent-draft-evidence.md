# Agent 可编辑草稿验证

此记录覆盖 T050-08。测试载荷使用临时目录中的合成文件、原文件绝对路径、保留缩进的选区和独立消息。用于定位项目的路径与分享文件路径分别传入。 [任务 #84](https://github.com/DavidLiRocks/quickfile/issues/84) · [第三方目标探针](target-probe-evidence.md)

| 目标 | 已实测的客户端行为 | 实施缺口 |
| --- | --- | --- |
| Codex macOS 26.1201.41126 | 传入合成项目和 `prompt` 后，出现可编辑草稿。继续省略或传空项目路径，客户端沿用刚打开的项目。亦在 `codex://new` 上复现。 | 需要可信的普通对话交接，避免让其他项目取得原路径。已知项目和普通对话需分别验证。 [#97](https://github.com/DavidLiRocks/quickfile/issues/97) |
| Pi 1.9.0、Ghostty 1.4.0 | Apple Silicon macOS 的官方独立发行包支持普通对话及受信任 Git 项目的草稿。公开编辑器扩展逐字读回原路径和正文。PTY 的合成回环模型按 Enter 前收到零请求，用户编辑并确认后读取及写回同一绝对路径。 | 尚待正式发布包及 Windows 客户端验收。 |
| Claude Code | 交互位置参数在编辑之前触发请求。 | 需要公开的可编辑草稿能力。 |
| WorkBuddy | 已核对公开产品资料。 | 需要公开的草稿入口和项目参数，以及实际客户端。 |
| Windows 11 x64 | 仍待已安装环境验证。 | 覆盖普通及项目内草稿、点击发送前零派发、原路径写回和 QuickFile 刷新。 |

下列探针只操作合成草稿。Codex 探针会打开桌面窗口，需要当前进程已有 macOS 辅助功能权限。Pi 探针启动受控 Ghostty 实例，并在独立目录核对预填回执。

```sh
xcrun swift tests/acceptance/agent-draft/AgentDraftProbe.swift codex
xcrun swift tests/acceptance/agent-draft/AgentDraftProbe.swift pi \
  "$QF_PI_NODE" "$QF_PI_CLI" "$PWD/tests/acceptance/agent-draft/pi-probe.mjs"
```

`QF_PI_NODE` 和 `QF_PI_CLI` 分别是测试环境中 Node 可执行文件与 Pi 启动脚本的绝对路径。先对 Swift 文件运行 `xcrun swiftc -typecheck`，并对扩展运行 `node --check`，可在无目标客户端的开发环境验证语法。

## macOS Pi 普通对话适配

QuickFile 检查 `~/.local/bin/pi`、`/opt/homebrew/bin/pi`、`/usr/local/bin/pi` 的实际可执行文件。当前能力匹配 Apple Silicon 的 Pi 1.9.0 官方发行包。将完整发行包解压后，在上述任一位置链接其中的 `pi`。原生检查核对可执行文件、伴生原生模块和 WASM 的发行摘要，并核对 Ghostty 1.4.0 的签名、Bundle ID 与版本。已识别的 Pi 在缺少匹配的终端时显示为能力受限。 [Pi v1.9.0 发行包](https://github.com/earendil-works/pi/releases/tag/v1.9.0) · [Ghostty 1.4.0](https://ghostty.org/docs/install/release-notes/1-4-0)

每次打开菜单重新发现本机安装。提交前核对 Pi 与 Ghostty 的当前身份，再通过 Launch Services 打开 Ghostty 的单独实例。普通草稿在根目录启动 Pi，保留原文件绝对路径，项目上下文使用 Pi 的普通对话。QuickFile 通过随机私有目录内的本机套接字传送原路径、选区和消息。发送前核对对端进程的可执行路径及已验证发行文件的当前文件戳。Pi 扩展调用编辑器 API 预填，确认读回内容后回执。草稿载荷留在内存中。短期扩展文件和套接字随交接结束或超时释放。 [Pi 扩展 API](https://github.com/earendil-works/pi/blob/v1.9.0/packages/coding-agent/docs/extensions.md)

2026 年 12 月 10 日在 macOS 27.2.1 arm64 的独立调试 QuickFile 中，产品 WKWebView 的顶栏与选区入口分别获得真实 Pi 编辑器回执。随后对原路径写入合成 v2，QuickFile 预览显示更新。另在真实 Pi PTY 与回环模型中发送编辑后的草稿并验证同路径写回。

可在安装匹配版本后运行以下检查。第一条使用已安装终端和 Pi 发行包检查原生发现预算。第二条使用临时合成路径打开终端，验证多行草稿与进程目录。环境变量 `QF_PI_BINARY` 指向解压后 Pi 可执行文件的绝对路径。

```sh
cargo test --locked --manifest-path src-tauri/Cargo.toml --bin quickfile \
  real_pi_distribution_and_terminal_resolve_within_the_discovery_budget -- --ignored
xcrun swift tests/acceptance/agent-draft/AgentDraftProbe.swift pi \
  "$QF_PI_BINARY" "$PWD/tests/acceptance/agent-draft/pi-probe.mjs"
```

## macOS Pi 项目定位

QuickFile 从登记的原文件位置向上查找最近的 Git 工作树。只有同一个 Pi 配置目录的 `trust.json` 明确记录信任该工作树，且对原文件目录适用的最近记录允许时，才把工作树作为 Pi 进程的工作目录。常规 Git 工作树、Git worktree 与子模块的 `.git` 文件走同一规则。缺少明确映射时使用普通对话。工作目录独立传入，草稿中的原文件绝对路径保持原值。项目和普通路线都以公开编辑器 API 预填，用户可在 Pi 内修改并确认发送。 [Pi 项目信任](https://github.com/earendil-works/pi/blob/v1.9.0/packages/coding-agent/docs/security.md)

原生端在向已验证的 Pi 进程传输草稿前重新核对工作树和信任记录。编辑器扩展仅在预期目录中接收草稿并回执。实机用官方 Pi 1.9.0 和签名 Ghostty 1.4.0 核对多行草稿和两种工作目录。另用带 TTY 的真实 Pi 进程连接回环模型，覆盖项目工作目录和 `/` 普通回退。两次均在用户编辑并按 Enter 前收到零请求，确认后从原文件路径读到合成 v1 并在同一路径写回 v2。正式安装候选需从 QuickFile 顶栏和选区分别复验项目定位及写回刷新。
