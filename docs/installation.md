# Installing QuickFile on macOS

QuickFile targets macOS 13+ on Apple Silicon. Use the current release's published
DMG and verify its checksum. Local development builds may be ad-hoc signed;
strict signature validation does not imply Developer ID notarization.

## Install from the command line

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

Starting with QuickFile 0.4.0, the installer keeps the existing Finder defaults
and verifies QuickFile’s own Quick Look extension. The installation receipt
records the app replacement, default-handler request status, and Quick Look
registration and election separately. Records and the app backup live under
`~/Library/Application Support/QuickFile Installer Backups/`.

## Drag installation

Open the DMG, drag QuickFile into Applications, and launch it. QuickFile 0.4.0
preserves your Finder defaults on first launch.

## Set a default application

Open **QuickFile → Settings → File Associations**, choose an application for
the file type, and select **Apply**. Each row shows the scope and the app macOS
currently uses. Some types require a separate macOS confirmation. For a
read-only type or a special filename, Control-click the file in Finder and
choose **Open With**.

For a local `.html` or `.htm` file, use **Set QuickFile for One HTML File** in
QuickFile’s File Associations panel. You can also open a file once with
**Open With → QuickFile** in Finder. The shared HTML default is read-only in
QuickFile because a type-wide change can also change the default browser.
If an earlier build selected QuickFile as your browser, reselect your browser
under **System Settings → Desktop & Dock → Default web browser**.

## Quick Look

The explicit installer registers the exact installed extension and enables only
QuickFile's own provider. It rejects ambiguous copies of the same extension ID.
The bundled extension supports Markdown, PDF, and HTML. In Finder, select a file
and press Space. Markdown uses its offline renderer. PDF uses read-only PDFKit and
document bookmarks. HTML and HTM execute inline JavaScript and apply inline CSS in
an offline view of the selected file when the system chooses QuickFile. The
system may choose the built-in HTML preview, including when Finder opens HTML
files with QuickFile.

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

Use the command-line installer if you need explicit registration and
readback of the embedded Quick Look extension after replacing QuickFile.

## Previewed files and the reading list

Successful full-size previews handled by QuickFile record a small durable inbox without
launching the main app. A running app updates its reading list automatically;
a closed app merges pending records at its next launch. Current reader, existing
entries and edits are preserved. The built-in PDF preview does not emit QuickFile
events. See [preview history](preview-history.md) for bounds and failure cases.
