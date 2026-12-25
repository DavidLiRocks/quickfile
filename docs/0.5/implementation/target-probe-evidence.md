# T050-02 · Messaging client probes

The [original probe #79](https://github.com/DavidLiRocks/quickfile/issues/79) ran on Apple Silicon, macOS 27.2.1, on 2026-12-10. The observations below include later distribution checks from [#82](https://github.com/DavidLiRocks/quickfile/issues/82). See [client observations](message-handoff-evidence.md) for file and clipboard tests. Evidence for a signed installer alone establishes neither a working handoff nor delivery.

## macOS identity evidence

| Client | Bundle ID | Developer Team ID | Version observed | Distribution or restriction |
| --- | --- | --- | --- | --- |
| Feishu | `com.electron.lark` | `XY6NLV7YTS` | 147.0.7727.149 | Product and binary `Feishu`, build 7727.149. International Lark requires separate evidence. |
| WeChat | `com.tencent.xinWeChat` | `5A4RE8SF68` | 4.2.1 | Check the signed `com.tencent.xinWeChat.WeChatMacShare` extension separately. |
| DingTalk | `com.alibaba.DingTalkMac` | `XN6U3EV979` | 9.0.15 | [Official Apple Silicon DMG](https://www.dingtalk.com/download), build 60835758. Discovery only. |
| Microsoft Teams | `com.microsoft.teams2` | `UBF8T346G9` | 26304.1206.5384.1209 | Product `Microsoft Teams` and executable `MSTeams`. [Official package](https://go.microsoft.com/fwlink/?linkid=2249065). |
| Slack | `com.tinyspeck.slackmacgap` | `BQR82RBBHL` | 4.53.304 | [Official Apple Silicon DMG](https://slack.com/ssb/download-osx-silicon). Discovery only. |

The original AppKit picker did not establish an editable message plus attachment for any target. A registered app link can focus a client without supporting a local attachment. Server APIs and workspace file IDs give no evidence for a desktop compose session.

## Reproduction

Use the signed client versions above for the installed probes. Supply extracted official apps for the distribution tests. These checks inspect identity and capability without sending a message.

```sh
npm run test:rust -- installed_wechat -- --ignored
npm run test:rust -- installed_feishu -- --ignored
npm run test:rust -- installed_teams -- --ignored
QF_TEST_DINGTALK_APP="/path/to/DingTalk.app" \
  npm run test:rust -- official_dingtalk_application_is_discovery_only -- --ignored
QF_TEST_TEAMS_APP="/path/to/Microsoft Teams.app" QF_TEST_SLACK_APP="/path/to/Slack.app" \
  npm run test:rust -- official_mac_message_clients_match_verified_capabilities -- --ignored
```

During [#215](https://github.com/DavidLiRocks/quickfile/issues/215), the installed WeChat and Feishu checks passed. The Teams probe found one signed installation at `26334.2006.5488.1498` and failed the supported-version assertion before dispatch. [#168](https://github.com/DavidLiRocks/quickfile/issues/168) tracks the candidate retest. Do not infer that a newer signed version implements the same behavior.

## Windows x64

[The package evidence](message-handoff-evidence.md#windows-x64-的-slack-与-teams-安装发现) covers the Teams and Slack direct packages and Slack Store identity. The [AppModel probe](../../../src-tauri/src/share_discovery/windows.rs) checks actual registration. Verify install, removal, multiple Slack distributions and upgrade in one process on a Windows desktop. Record missing client identity separately from a confirmed absence. No Windows file or message route is enabled.
