# 04 · Platform adapters

## Client matrix

The [registry](../../../src-tauri/src/share_discovery.rs) lists five messaging apps. Installation and operation support are separate. Only the macOS versions below have a file route. No client currently qualifies for a combined attachment and editable message or a confirmed send receipt.

| Client ID | macOS Apple Silicon | Windows 11 x64 |
| --- | --- | --- |
| `feishu` | 147.0.7727.149 · search and drag card, optional local file paste | Identity unverified |
| `wechat` | 4.2.1 · signed one-file extension when enabled | Identity unverified |
| `dingtalk` | 9.0.15 · discovery only | Identity unverified |
| `teams` | 26304.1206.5384.1209 · drag card, personal account evidence limited to an isolated test | MSIX discovery only |
| `slack` | 4.53.304 · discovery only | Store and direct MSIX discovery only |

The local Teams installation at `26334.2006.5488.1498` is outside the verified version. Keep the action unavailable pending the [Teams retest #168](https://github.com/DavidLiRocks/quickfile/issues/168). Linux remains a separate milestone goal with no verified messaging adapter.

## Discovery

- [macOS](../../../src-tauri/src/share_discovery/macos.rs) queries Launch Services by bundle identifier, checks the signed identity and version with Security.framework and verifies product and executable names where required. Multiple candidate installations or a different version cannot enable a file handoff.
- [Windows](../../../src-tauri/src/share_discovery/windows.rs) checks registered main packages for the current user. Validate publisher, architecture, version and package path. Reject development and resource registrations. Merge Slack variants and keep a valid result if the other lookup fails.
- Recheck at menu open, preparation and submit. Never rely on a remembered target, a URL scheme or the presence of an icon to authorize dispatch. Keep local paths and installation fingerprints in the native process.

## File-only behavior

[WeChat](../../../src-tauri/src/share_discovery/macos/wechat.rs) checks the host and extension identities and the named AppKit service. Keep the clipboard untouched. When the extension is unavailable, return the actionable setup reason. Rechecking the service cannot hand off a file.

[Feishu and Teams](../../../src-tauri/src/share_discovery/macos/file_handoff.rs) use the same nonactivating card and a file URL for a copy-only drag. Keep the card after a cancelled drag. Release the card on successful drop, dismissal or expiry. Bound retained files to 16 with a 15-minute lease. Reject a new card while a drag is in progress.

Feishu opens a fixed search link and may put the staged file on the local clipboard if the change count is stable. Keep clipboard ownership separate from the card. Dismissing the card can leave the copy available for paste. Release only QuickFile's own clipboard data. Teams leaves the clipboard alone.

## Evidence required to extend support

Review [identity probes](target-probe-evidence.md) and [handoff observations](message-handoff-evidence.md). For an added route, test the signed installation, policy and login failures, exact attachment, cancellation and cleanup on the installed candidate. An editable-message route also needs user-editable text alongside the attachment in one compose session. Keep any unverified action unavailable and explain its limitation in the [release checks](06-validation-and-release.md).
