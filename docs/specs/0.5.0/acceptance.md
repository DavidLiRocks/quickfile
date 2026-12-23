# QuickFile 0.5.0 acceptance

Run the checks below against the [requirements](requirements.md). Use [the release checklist](../../0.5/implementation/06-validation-and-release.md) to record platform and client evidence.

## Entry and file ownership

**AC050-01 · One entry point.** Start with a fresh profile, then upgrade profiles with sharing on and off. Check the single switch, delayed writes, failed writes, retry, restart and immediate opt-out. A retired preferred app cannot return as a shortcut. Verify title-bar keyboard access, menu focus return, Escape and no extra tab stop in reading fullscreen.

Select text in plain text, Markdown, source code, PDF text layers, static HTML and scripted HTML. Check selection and copy, typing and Undo. No share overlay, selection warning or target scan appears. Repeating the selection while toggling sharing must leave it local to the reader.

**AC050-02 · Saved bytes.** Edit file A without saving, select private text and share from the title bar. Verify the warning and an attachment identical to A on disk. The request must contain no separate selection or unsaved buffer. For a compose route, check that the field starts empty. Type a multiline message, switch to file B and verify the request still names A and includes exactly the typed message. Revoke A's registration and check that submission fails.

## Discovery

**AC050-03.** Open the menu before and after installing, removing or upgrading a messaging app in one process. Test a stale scan, timeout, partial failure and no installed apps. Check the single group, keyboard navigation, disabled reasons and retry. Only the five [listed targets](requirements.md#messaging-app-discovery) may be returned. A client update after preflight must invalidate the operation.

Delay a second check. Verify that the previous rows appear immediately without a progress message. Move focus to another app and finish the check. An identical result must leave the focused row in place. A changed list must retain focus on that app if present. Switch files and choose a cached row during refresh. Verify that preflight checks the new file and a late reply cannot replace the action or update the cache. A failed check must never trigger the shortcut from cached data.

## Message handoff

**AC050-04.** Use a saved sample with spaces and non-ASCII characters in its name. Repeat with text selected. Verify the same filename, extension and file digest in both runs.

| Route | Evidence required |
| --- | --- |
| WeChat | Disabled extension guidance, settings failure fallback, automatic and manual recheck, no automatic dispatch, direct one-file share, cancellation, cleanup and repeat invocation. |
| Feishu | Search focus, correct card, drag cancellation and retry, one attachment in the chat, optional paste after card dismissal, preservation of newer clipboard content and cleanup. |
| Teams | Card drag into an attachment-enabled chat, cancellation and retry, removal without sending, no clipboard writes and cleanup. Record personal and work or school accounts separately. |
| Editable message | Before enabling a route, verify the attachment and user-entered text together in the local compose UI. Check editing, cancellation and delivery to an authorized test recipient. Record unsupported combinations. |

Verify no preselected recipient, automatic send or invented delivery receipt. Record whether each observation proves discovery, local handoff, cancellation or actual receipt.

## Recovery and isolation

**AC050-07.** Cancel pending preflight with Escape, file change and opt-out. Exercise file replacement, login or policy refusal, exhausted attachment storage, repeated confirmation and timeout. A confirmed rejection permits a fresh attempt with the message intact. A lost reply permits only a status query for the same operation. Quit recovery takes precedence over the compose dialog.

**AC050-08.** Reject obsolete actions, target IDs, selection fields and task receipts at the contract boundary. Reject selection messages in both directions of the HTML bridge. Verify that previews cannot choose an external program or source path. Check that no task controls, conversation commands or result import remain. Compare source bytes and history before and after sharing.

## Document history

**AC050-10.** With sharing disabled, save two changes to the same path and inspect the archived bytes, numbering and timestamps. Reopen after restart and after atomic replacement. Check distinct paths, identical content, retry, cancellation, archive failure, conflict and unauthorized access.

**AC050-11.** Preview consecutive versions and return to the current version without touching disk. Check draft protection and Undo, then explicitly save a text version and verify that the previous disk version was archived. Replace a PDF externally, preview an older snapshot and return to current. Check duplicate suppression, failed loads and late responses after a document switch. Repeat with sharing enabled.
