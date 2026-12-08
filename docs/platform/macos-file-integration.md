# macOS file integration

QuickFile declares Markdown (`md`, `markdown`) and PDF support. Open-with defaults and Quick Look extension selection are separate macOS mechanisms. Declaring an association or ranking it `Owner` does not change a user's default; including a preview extension does not guarantee macOS selects it over other installed providers.

## Installation and default opening

Use `bash scripts/install-macos.sh --app /path/QuickFile.app` or
`bash scripts/install-macos.sh --dmg /path/QuickFile.dmg` as the logged-in user.
The installer copies a verified app to `/Applications/QuickFile.app` and
preserves an existing app in a recoverable ZIP. The signed bundle declares
`QFFileAssociationPolicy=user-selected`. The receipt records
`defaultHandlerChange=not-requested`. Finder defaults are user-managed in
QuickFile 0.4.0. Normal startup preserves the defaults and ignores the
0.3.1 setup record for current state.

Final verification failure removes the exact new bundle and restores the
previous app when possible. If the destination changed independently, the
installer retains both the unknown destination and the prior tree for recovery.
The records and backup live in
`~/Library/Application Support/QuickFile Installer Backups/`.

The installer unmounts its source DMG after staging and verifies the exact
installed Quick Look extension. PlugInKit may retain a record for the detached
copy at the installer’s private mount path. The receipt counts any such
current-version records separately. Election requires an active, current
record at the verified installation path and rejects other physical copies.

After a successful `pluginkit -a`, the installer allows one delayed retry
when PlugInKit still finds no matches or only reports the verified previous
version at the same path. It checks the installed version, path, and provider
before enabling it, then reads them back with the enabled state. The receipt
records registration, election, and `actualDispatch=unverified`.

## File Associations in QuickFile Settings

The settings catalog resolves QuickFile’s shared extension list using
`UTType`, shows the associated scope, and reads system application URLs through
`NSWorkspace`. Launch Services’ combined default must agree with Finder’s
app identity and canonical path before QuickFile changes a type. The panel
also shows when role-specific viewing or editing apps differ.

An explicit selection in a formal release installed at
`/Applications/QuickFile.app` or `~/Applications/QuickFile.app` calls
`NSWorkspace.setDefaultApplication(at:toOpen:completionHandler:)` on the main
thread. macOS manages consent. An unissued change expires after 30 seconds. An
issued change with no callback stays pending, and a late callback can settle
the original request. A confirmed result requires both the OS callback and
readback of the selected physical app.

QuickFile records the prepared intent, the dispatch boundary, and any known
outcome in its private app-data directory. It retries saving a known outcome
when storage recovers. A matching Finder readback can reflect an independent
Finder change, so a request without a callback still blocks a second change
for the same type. QuickFile can settle a successful callback once the
readback agrees. An earlier external app can be selected again while the
same app remains an available candidate.

Local `.html` and `.htm` share one row with **System** and **QuickFile**
choices. QuickFile applies the folder rules as per-file defaults, including
subfolders, while skipping application bundles. The QuickFile background item
can apply these rules when the main app is closed. Returning to **System** or
removing a folder restores files covered only by that rule, including copies
that inherited its default, while preserving later manual choices. HTTP and
HTTPS URLs remain with the default browser. The rules and file association
history are independent of **Monitored Folders**, which only supplies the
Recently Generated list. [Installation guide](../installation.md#set-a-default-application)

## Preview scope

The extension advertises `net.daringfireball.markdown` and `com.adobe.pdf`. Markdown retains its offline WK renderer and shared outline. PDF uses native PDFKit with bounded read-only bytes (64MiB, 10,000 pages), a bounded bookmark tree (4,096 entries, depth64), a 216px outline and an overlay below 536px. It only navigates destinations within that PDF; external/remote/named actions and document editing are disabled. App-owned native PDF labels come from the existing 14 shared catalogs; system-owned PDFKit text follows the host. The extension still has only its existing sandbox/file-read/network-transport entitlements. Actual Finder/provider selection, grants, visible rendering and physical input require separate system-host evidence; build or metadata validation is not that evidence.

## Preview history, including a running main app

Successful previews handled by QuickFile's extension now enqueue bounded, atomic metadata records in the extension's own container. The main app does not have App Sandbox enabled; its formal release consumes this inbox after session restoration and polls it while running. New entries join through the normal Broker/Store/session CAS path, with durable event receipts before deletion. Existing entries and active reading/editing state are preserved, and passive arrivals do not foreground the application. No App Group or new entitlement is added.

The writer captures file identity from the preview's existing read descriptor, then writes on a utility queue after body commit. Main-app availability and disk synchronization do not delay the body completion callback. This is not a zero-overhead or termination-proof guarantee: an immediately killed extension, denied container access, full inbox or disk error can prevent a record. Bounds are 8 queued writes, 128 pending records and 8 KiB per record. Only QuickFile-handled previews can be recorded; the currently selected built-in PDF provider emits no QuickFile event. See [preview history](../preview-history.md) for the recovery protocol and validation limits.
