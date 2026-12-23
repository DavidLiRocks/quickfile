# 02 · Title bar and settings

## Title bar

```text
[File name]                       [History] [Last app | ▾]
                                             Messaging apps
                                             Feishu
                                             WeChat
                                             Microsoft Teams
```

This example shows three installed clients. The arrow opens one group in [discovery order](04-platform-adapters.md). Show the installed icon when available and the local share glyph otherwise. The shortcut rescans, then selects the last known messaging app or the first result. Read `quickfile.share.last-target.v1` only for a known messaging ID. A stale ID cannot add a menu row.

Cache app rows in the opted-in window until sharing is disabled or the window closes. On each opening, capture the current file and show cached rows or a confirmed empty state while a fresh scan runs. Show progress when there is no cache. Leave unchanged rows in place. Keep the last row for an app whose check failed and offer a retry. Remove apps confirmed absent. Only fresh results can drive the shortcut.

Disable the control for a missing file, pending registration or invalid owner. Cancel pending menu work on document change, dismissal or selection of an app. Keep file-only warnings visible for dirty documents. Preserve arrow-key navigation, Escape, focus return and the normal reading fullscreen tab order. A retry replaces the previous scan. Disabled clients explain the restriction.

Selecting text changes only the reader or editor. No floating share control, keyboard command, renderer listener or selection export is needed. A title-bar click always refers to the saved file, including while text is highlighted.

## Choosing a client

- **WeChat** uses the native one-file extension. When disabled, show directions and an action for the fixed System Settings destination. Offer manual recheck and refresh on return. A service check every 1.5 seconds for up to two minutes covers windows that keep focus. A successful check refreshes availability. The next explicit choice starts the share.
- **Feishu and Teams** use a native drag card. The menu explains the gesture and any unsaved changes. The user chooses the chat and drops the card. See [platform details](04-platform-adapters.md) for clipboard behavior.
- **Editable message** requires a verified capability. The dialog names the file and target, explains saved-file scope, starts empty and checks the UTF-8 byte limit. Keep the file binding if the active document changes. Cancel without submitting. On a definite rejection, keep the message for retry. An uncertain outcome offers only a status check for the original operation.

File-only actions stay in the menu during preflight and recovery. Prevent repeated confirmation while submitting. Give the application's quit and draft-recovery prompts priority over sharing.

## Settings and upgrades

**Settings → Share with** contains one switch, **Enable Share with (Beta)**. A new profile starts off. The [preference store](../../../src/settings/share-preferences.ts) waits for a confirmed write to enable sharing and removes controls immediately on opt-out. Surface persistence failures and allow retry. Keep the main and settings windows in sync through the shared revision.

The [native store](../../../src-tauri/src/settings/share_preferences.rs) preserves the enabled flag and revision in `share-preferences-v1.json`. It tolerates the former `executeImmediately` field on disk for upgrades. New writes and IPC use only the current contract. An upgrade cannot enable sharing from a retired preference.
