# Agent 可编辑草稿验证

此记录覆盖 T050-08。测试载荷使用临时目录中的合成文件、原文件绝对路径、保留缩进的选区和独立消息。用于定位项目的路径与分享文件路径分别传入。 [任务 #84](https://github.com/DavidLiRocks/quickfile/issues/84) · [第三方目标探针](target-probe-evidence.md)

| 目标 | 已实测的客户端行为 | 实施缺口 |
| --- | --- | --- |
| Codex macOS 26.1201.41126 | 传入合成项目和 `prompt` 后，出现可编辑草稿。继续省略或传空项目路径，客户端沿用刚打开的项目。亦在 `codex://new` 上复现。 | 需要可信的普通对话交接，避免让其他项目取得原路径。已知项目和普通对话需分别验证。 [#97](https://github.com/DavidLiRocks/quickfile/issues/97) |
| Pi 1.9.0、Ghostty 1.4.0 | 公开编辑器扩展可预填并读回原路径和正文。显式绑定实际进程的 cwd 后，合成项目和独立普通目录均与预期相符。 | 需要在实际安装候选中确认 Pi、Node 与终端分发身份及交接生命周期。 |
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
