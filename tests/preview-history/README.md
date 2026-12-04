# Preview history regressions

`npx vitest run tests/preview-history/coordinator.test.ts` uses the real immutable
DocumentStore and SessionCoordinator. Only the native inbox is doubled. It covers
live polling, startup merge, existing owner/position/group preservation, empty
selection, failed persistence, replay after a later user close, missing files,
work bounds and close/dispose continuation fences.

`npm run test:rust -- preview_history` uses private temporary files and the real
Broker/SessionStore. It checks inode/device replacement, normal registration
ownership, session receipt persistence, corrupt/oversized/symlink records, and a
normal bulk batch staged before passive arrival. The passive claim must yield
without invalidating the normal batch's Expected::Absent CAS.

`HistoryTests.swift` compiles with `quicklook/PreviewViewController.swift` and the
AppKit/Quartz/WebKit/PDFKit frameworks, target arm64-apple-macosx13.0 and module
QuickFileQuickLook. Pass a new owned temporary directory to the executable. It
writes its own Markdown fixture and inbox; tests coalescing, type/lock-symlink
rejection, stamped identity and writing after source access is gone. It does not
pretend a standalone binary has the extension's sandbox/container permissions.

Installed validation must separately use the actual extension and formal app:
preview with the main app stopped; verify a durable extension-container record
and no main launch; launch normally and verify session merge/ACK; preview a
second real document with the app running and verify automatic membership plus
unchanged current document/view/group. Never seed or overwrite user session JSON.
Use only an actually selected provider; PDF built-in previews do not exercise
this code. Keep raw validation in ignored local output and archive it outside
the checkout after delivery.

Size admission: only successful, presented content at least 536×400 logical
points may produce an event, after 200 ms of stable layout. The hidden 900×700
preparation bounds and compact preview panes must not create events. Run
`node tests/quicklook/installed-size.mjs` with the installed app closed to check
real compact, short, full and compact-again views through public QLPreviewView.
The probe checks the extension's actual inbox and removes only its own synthetic
event after verification; review its screenshots separately for outline display.
