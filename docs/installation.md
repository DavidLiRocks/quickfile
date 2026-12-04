# Installing QuickFile on macOS

For the Windows 11 x64 candidate, see the [Windows installation guide](specs/windows/installation.md).

QuickFile targets macOS 13+ on Apple Silicon. Use the current release's published
DMG and verify its checksum. Local development builds may be ad-hoc signed;
strict signature validation does not imply Developer ID notarization.

## Install and configure defaults immediately

From a source checkout, run the installer as the logged-in user:

```sh
bash scripts/install-macos.sh --dmg /path/to/QuickFile.dmg
# Or an already built application:
bash scripts/install-macos.sh --app /path/to/QuickFile.app
```

The script verifies the formal bundle, stages it, backs up an existing app as a
recoverable ZIP, and installs `/Applications/QuickFile.app`. Quit an existing
QuickFile first; the script does not terminate it or alter its session/drafts.
No sudo or security-policy workaround is used. `/Applications` must be writable.

The installed native executable then runs its dedicated no-window association
setup. It registers this exact app and requests Markdown (`md`, `markdown`) and
PDF defaults through the supported asynchronous `NSWorkspace` API. macOS may ask
for confirmation before completing a request. Success requires completed requests
and actual type and viewer/editor/all handler readback. The installer returns nonzero when copying,
validation, setting defaults, or verification fails; do not treat a copied app as
proof that default setup succeeded.

A timed-out request is reported as incomplete. An already issued system request
cannot be cancelled by this installer and may still complete; do not immediately
repeat setup while a system confirmation is pending.

Backups and setup JSON are stored under
`~/Library/Application Support/QuickFile Installer Backups/`. User documents,
QuickFile sessions/settings, and migration data are not deleted.

## Drag installation

Open the DMG, drag QuickFile into Applications, and launch it once. A drag-copy
cannot run a postinstall hook: defaults are configured on the first normal launch,
not by the copy itself. A one-time marker prevents later launches from overriding
a default application the user subsequently chooses. Rerunning the explicit
installer represents a new request to configure defaults.

## Quick Look

The explicit installer registers the exact installed extension and enables only
QuickFile's own provider. It rejects ambiguous copies of the same extension ID.
The bundled extension supports Markdown and PDF content types. In Finder, select
a file and press Space. Markdown uses its isolated offline renderer; PDF uses
read-only PDFKit and document bookmarks. macOS chooses the actual provider among
installed extensions. Declaring support or setting the default open application
does not by itself prove provider dispatch.

In 0.3.1, compact previews hide the outline and its controls. A content area at
least 536 logical points wide and 400 points high is treated as a full preview,
which can display its outline. This is a size rule, not detection of the actual
keyboard or mouse gesture. The main application starts centered across the
screen's usable area while remaining a normal resizable window.

If a different provider appears, inspect the current QuickFile extension in
macOS extension settings and confirm that only the intended current application
is installed. Do not disable SIP, alter another provider's registration, or force
private generator selection. Current system-host results are stated in
[release status](release-status.md).

### Markdown preview falls back after replacing the app

A correct signature and default-open handler do not prove that the preview
extension is still registered. After an app replacement, check the exact
installed extension record:

```sh
pluginkit -m -A -D -v -v -i dev.quickfile.reader.quicklook.markdown -p com.apple.quicklook.preview
```

If it reports `no matches`, verify the installed bundle first, then register only
its own embedded extension:

```sh
codesign --verify --deep --strict /Applications/QuickFile.app
pluginkit -a /Applications/QuickFile.app/Contents/PlugIns/QuickFileQuickLook.appex
pluginkit -m -A -D -v -v -i dev.quickfile.reader.quicklook.markdown -p com.apple.quicklook.preview
```

The record must point to the exact `/Applications/QuickFile.app` extension.
A `+` record indicates an enabled own-provider election; another physical path
or a disabled record needs separate investigation, not a global cache reset or
changes to other providers. Close the existing preview panel and preview again.
Registration is distinct from actual dispatch: verify that Markdown rendering
really reaches QuickFile rather than treating a successful command as proof.

The normal first-launch default-open fallback is protected by a one-time
preference marker. It does not explicitly repair a missing Quick Look record on
every launch, so launching an already configured app is not a guaranteed repair.
The explicit installer performs registration and readback; a bare drag-copy
cannot run that installer step.

## Previewed files and the reading list

Successful full-size previews handled by QuickFile record a small durable inbox without
launching the main app. A running app updates its reading list automatically;
a closed app merges pending records at its next launch. Current reader, existing
entries and edits are preserved. The built-in PDF preview does not emit QuickFile
events. See [preview history](preview-history.md) for bounds and failure cases.
