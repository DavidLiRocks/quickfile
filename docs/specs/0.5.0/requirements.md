# QuickFile 0.5.0 behavior

## Title bar and opt-in

**F050-01.** Settings → Share with has one switch, **Enable Share with (Beta)**. It starts off on a new installation. Preserve an existing explicit choice on upgrade. Show the control after confirmed opt-in and remove it immediately on opt-out.

The title bar contains a split control. The main button uses the last messaging app if it is still discovered, otherwise the first discovered app. The arrow opens the menu. Both paths check the current installation. Ignore obsolete stored targets. Disable sharing when no current file has a valid registration.

Selecting text in the editor, Markdown, code, plain text, PDF or HTML must leave the normal selection, copy and keyboard behavior intact. No floating button, hint, extra Tab stop or selection-dependent command appears. Sharing never reads the selection. Text the user types or pastes into a supported message field remains under their control.

## Messaging app discovery

**F050-02.** The only group is Messaging apps. The target list is Feishu, WeChat, DingTalk, Microsoft Teams and Slack. Hide absent clients and explain known restrictions for installed clients.

Check installed apps every time the menu opens. Show progress on the first check. On later openings, show the last list or confirmed empty state immediately while checking in the background. Keep focus on the same app if it is still listed. If a check fails, keep the previous entry for that app and offer a retry. A cached choice still requires a fresh check before handoff.

Installation, file handoff, editable message support and confirmed delivery require separate evidence. See the [platform matrix](../../0.5/implementation/04-platform-adapters.md). No command-line tools or AI clients participate in discovery.

## Saved-file handoff

**F050-03.** Share the entire current file as saved on disk. Preserve the filename, extension and bytes. Warn about unsaved changes before handoff. Menu inspection and settings guidance transfer no content. A compose dialog keeps the original file identity even if the active document changes.

| Client or capability | User action and result |
| --- | --- |
| WeChat on macOS | Choose WeChat to open its file sharing extension directly. For a saved file, the ready item shows only the app name. If the extension is off, offer System Settings, manual directions and a recheck. Refresh on return and require another explicit choice to share. Leave the clipboard unchanged. |
| Feishu on macOS | Open Feishu search and show a draggable file card. Allow a copy on the local clipboard when the clipboard has stayed unchanged during launch. Dragging remains available if copying fails. |
| Microsoft Teams on macOS | Open Teams and show a draggable file card. Keep the system clipboard unchanged. |
| Verified compose-capable route | Show the filename, saved-file notice and empty message field. On confirmation hand off the attachment and only the user's typed message. Preserve Unicode, indentation and line breaks. Keep this route disabled for unverified clients, including DingTalk and Slack. |

The three macOS file-only routes skip QuickFile's compose dialog. A cancelled drag can be retried and the card can be dismissed. Preserve newer clipboard content during cleanup. The receiving app owns recipient selection, review, final send and cancellation. Opening the app, displaying a card or handing off a file does not establish delivery.

## Cancellation and recovery

- Escape, a document switch or opt-out during file preflight cancels the pending action. Cancelling an unconfirmed compose dialog sends nothing.
- Recheck file access, registration, installation identity, capability and opt-in before dispatch. Explain failures and keep editable text for retry after a confirmed rejection.
- Prevent duplicate submission. If the outcome is unknown, query the original operation. Only show **Sent** after an explicit send receipt.
- The sharing feature cannot start background jobs, open AI conversations, import results, modify the source or create history entries.

## Document history

**F050-05.** Archive the previous verified disk bytes before replacing text through ordinary save or explicit save after restore. Keep path-based history across atomic replacements and restarts. Failed archiving leaves the original intact. Preview, cancellation, repeated confirmation and unchanged saves create no new versions.

Show the current version first, then saved versions newest first, breaking ties by descending version number. Protect unsaved edits, support Undo and require explicit save to commit a historical text version. Record distinct PDF snapshots on open and accepted external updates. PDF history is read-only. A failed preview keeps the last successful view. Access always requires the current file registration.
