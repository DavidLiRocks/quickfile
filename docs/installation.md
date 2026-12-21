# Installing QuickFile on macOS

For the Windows 11 x64 candidate, see the [Windows installation guide](specs/windows/installation.md).

QuickFile targets macOS 13+ on Apple Silicon. Download the
[0.4.3 DMG](https://github.com/DavidLiRocks/quickfile/releases/download/v0.4.3/QuickFile_0.4.3_aarch64.dmg)
and its [SHA-256 checksum](https://github.com/DavidLiRocks/quickfile/releases/download/v0.4.3/QuickFile_0.4.3_aarch64.dmg.sha256).
Save both files in the same directory and run the command below. After it
reports `OK`, quit QuickFile, open the DMG and drag QuickFile into Applications.
Confirm replacement if you are upgrading.

```sh
shasum -a 256 -c QuickFile_0.4.3_aarch64.dmg.sha256
```

The published DMG is signed with Developer ID and notarized by Apple.
Local development builds may be ad-hoc signed.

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

Quit QuickFile, open the DMG, drag QuickFile into Applications, and launch it.
QuickFile preserves your Finder defaults on first launch.

## Set a default application

Open **QuickFile → Settings → File associations**, choose an application for
the file type, and select **Apply**. Each row shows the scope and the app macOS
currently uses. Some types require a separate macOS confirmation. For a
read-only type or a special filename, Control-click the file in Finder and
choose **Open With**.

For `.html` and `.htm`, the File associations panel offers **System** and
**QuickFile**. Choose **QuickFile** and add folders to apply a per-file default
to HTML in each folder and its subfolders. Allow the QuickFile background item
in **System Settings → General → Login Items & Extensions** if macOS requests
it. The item applies the rule to new HTML files while QuickFile is closed.
Web URLs continue to use the default browser.
File associations shows the number of confirmed files during the first scan.
Application bundles and their contents are skipped.

If macOS allows background access but the watcher fails to start, QuickFile
tries to restart it and scans the saved folders once while the app is open.
If the watcher stays unavailable, choose **Retry** to check for new files
and try to resume automatic monitoring. Your folder choices stay in place.

Choose **System** to restore the previous per-file choices or return files to
the shared system default. Removing a folder also restores files covered only
by that rule. This includes copies in the folder that inherited a QuickFile
association. QuickFile preserves subsequent manual changes. A disconnected
drive or a folder that needs permission can delay restoration.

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
keyboard or mouse gesture.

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

## Quick Look previews in the sidebar

When QuickFile’s Quick Look extension displays a full-size preview, the file
appears in **Recently opened**. If QuickFile isn’t running, the file appears
the next time you launch it. Previewing a file already in the sidebar won’t
change its position, pin status or edits. The built-in macOS PDF preview
doesn’t add files. See [preview history](preview-history.md) for details.

## First launch and updates

On first launch QuickFile centers its resizable main window and fits it within
the usable screen area. On later launches it restores the last normal window
size and position. If the previous display is unavailable, the window opens
within a connected display's work area.

Users of 0.4.0, 0.4.1 and 0.4.2 can update to 0.4.3 in the app.
In 0.4.3, open **Settings → General → Update connection** to choose
**Follow system** (including any system proxy) or **Direct** for future
update checks and downloads.

- With automatic updates enabled (the default), QuickFile downloads and
  verifies the update in the background, then offers to install it now or
  during a normal quit.
- Turn automatic updates off in **Settings → General** to read the release
  notes before choosing **Download Update**.
- Choose **Remind Me Later** for a 24-hour reminder or **Skip This Version**
  to dismiss the release. A manual update check shows skipped versions again.

**Share with (Beta)** defaults to off. Upgrading preserves a previously saved
choice. See the [0.4.3 release notes](specs/0.4.3/release-notes.md)
and [release status](release-status.md) for changes and verification results.
