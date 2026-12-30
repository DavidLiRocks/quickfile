# QuickFile

![QuickFile — fast local reading and review](docs/assets/brand/banner.png)

Fast local reading and review of documents, AI-generated reports, and code.
QuickFile is a desktop application built with Tauri 2.

[简体中文](README.zh-CN.md) · [Contributing](CONTRIBUTING.md) · [Documentation](docs/README.md)

## Features

- PDF, Markdown, HTML, plain text, and common programming languages.
- A sortable file sidebar, hierarchical outlines, and keyboard navigation.
- Preview, source, and split views for Markdown and HTML. Code and plain text open directly in a single editor.
- Explicit saving, draft protection, and undo/redo.
- Automatic updates for the currently open file.
- Offline diagrams and LaTeX formulas, formatting, preview search, and source search/replace.
- Automatic/light/dark appearance and 14 interface languages.
- macOS file associations and a bundled Quick Look preview extension.

Switching files in the sidebar keeps the list in order, whether you click a
row, use the arrow keys, or select a search result. Back and Forward (⌥← and
⌥→) work the same way. The sidebar scrolls only as far as needed to show the row.
Opening an unpinned file from Finder, the file picker, or a document link
moves it to the top of **Recently opened** once it loads.
**Pinned** stays above that list and keeps its own order. You can drag files
to reorder them. QuickFile remembers the order when you restart. Closing a
file removes it from the sidebar.

Use **Command-K** to search both groups by path or saved content.
**Shift-Command-O** shows recently created Markdown, HTML and PDF files
from **Settings → Monitored folders**. **Command-O** opens
the macOS file picker. PDF previews also support trackpad pinch-to-zoom.
See the [0.4.0 changelog](CHANGELOG.md#040--2026-12-09) for details.

Right-click the filename to copy its path or reveal it in Finder. The second
toolbar adapts to the file and view: **Source**, **Split view**, **Preview**.
PDF has separate **Fit Width** and **Fit Page** buttons.

Use **Copy → Copy Plain Text** for the rendered text of an HTML page or the
selectable text across all PDF pages. Scanned pages require a text layer.
**Copy File** puts the saved file on the clipboard for pasting into Finder or
another app. Save your edits first if you want to include them.

When you restart QuickFile, each file in the sidebar keeps its own zoom level
or PDF fit mode. Closing a file and reopening it resets the zoom to 100% for
text documents or **Fit Width** for PDFs.

In the main macOS window, press `⌘+` (or `⌘=`) to zoom in and `⌘-` to zoom out.
The shortcuts, **View** menu, and PDF zoom buttons step through nine levels:
50%, 75%, 90%, 100%, 110%, 125%, 150%, 175%, and 200%. Trackpad pinch-to-zoom
remains continuous for PDFs. For non-PDF documents, the toolbar
shows the current percentage only when it differs from 100%. Hover over it for
**Reset to 100%**, or click it to reset immediately. `⌘0` also resets the zoom.
Both panes in Split view scale together, leaving
the sidebar and toolbars unchanged. PDF keeps its own zoom picker; 100% means
actual size, not Fit Width or Fit Page. In Markdown, `⌥⌘0` applies the Body style.

In Markdown and PDF previews, hover over the short lines to the left of the page.
Choose a heading to jump to it and close the outline, or pin the outline to keep
it open on the left.

In HTML preview or split view, click **Document outline** in the toolbar to open
a narrow column on the left of the preview. The page makes room for the outline,
which stays open between jumps. Click the button again to restore the full width.
In Focus Mode, hover over the exit button to reveal the HTML outline button next to it.

In Markdown or HTML source, press **Option-Command-K** (**Ctrl+K** on Windows) to insert a link.
In the source editor for HTML or supported code files, choose **Format → Format Source**
or press **Option-Shift-F** (**Alt+Shift+F** on Windows). You can undo the whole
change in one step. The file on disk changes only when you save.

## New in QuickFile 0.4.5

Choose **Show levels** in a nested Markdown or HTML outline to focus on the
main sections. Use **Command-F** to return to your last preview match. Choose
**Find and Replace** to continue the search in editable source.

PDFs can display pages while bookmarks load, and scrolling resumes after a
trackpad pinch even if the end of the gesture goes missing. The
[release notes](docs/specs/0.4.5/release-notes.md) also cover long Markdown
reports, embedded HTML data and monitored folders.

## Printing and sharing

Use an interactive HTML report's **Print** button to open the macOS print
panel. The snapshot can include up to 20 MiB of HTML. Check the print preview
for missing external resources or canvas drawings. HTML previews now display
MathML formulas, including fractions and roots.

**Share with (Beta)** stays off by default. Enable it in **Settings → Share with**
and use the title bar to share the saved file via WeChat or drag a file card
into a Feishu or Teams chat. Selecting text does not open sharing controls.
Choose the recipient and confirm sending in the other app.

## Interactive HTML previews

The desktop app opens and edits HTML files up to 50 MiB. Larger files open
as read-only source, one 64 KiB page at a time, with scripts disabled. Up to
200 MiB, choose **Load full preview** to open a read-only preview. This can
use substantial memory. Above 200 MiB only paged source is available.

QuickFile opens local HTML with scripts enabled in an isolated preview. Sliders
and live SVG charts can update as you interact with a report. The preview can
load scripts, stylesheets, images and fonts over HTTPS. Remote scripts can read
the preview contents, so open only HTML you trust. Form submissions, nested
frames and network calls such as `fetch` remain blocked.

Choose **Return to Static Preview** to stop scripts and remote loading. QuickFile
remembers this choice for the file during the session until you switch versions.
Selecting another version in **Version history**, including **Current version**,
starts a fresh interactive preview. To resume scripts on the same version,
choose **Enable HTML Scripts** and confirm.
Editing the source or loading an external change switches the current preview
to static mode.

## Install

The supported release target is **macOS 13+ on Apple Silicon**. Download the
[notarized 0.4.5 DMG](https://github.com/DavidLiRocks/quickfile/releases/download/v0.4.5/QuickFile_0.4.5_aarch64.dmg)
or update in the app from versions 0.4.0 through 0.4.4.
Follow the [installation guide](docs/installation.md) for application installation,
default-file setup, and Quick Look troubleshooting.

Starting with 0.4.0, installation and first launch preserve Finder defaults.
Choose a default app in **Settings → File associations**. macOS controls Quick
Look provider selection.
Build and signing status are stated with each release. Do not disable SIP or
Gatekeeper to install the application.

Windows 11 x64 is available as a local installation candidate. See the
[Windows installation and build guide](docs/specs/windows/installation.md).

## Develop

Use the Node/npm versions specified in `.node-version` and `package.json`.
Frontend contribution does not require Rust:

```sh
npm ci
npm run dev
```

For the desktop application, additionally install Xcode Command Line Tools and
the Rust toolchain in `rust-toolchain.toml`, then run:

```sh
npm run tauri -- dev
```

```sh
npm run check           # types, lint, TypeScript unit tests, Node unit tests
npm run build:frontend # frontend assets, without Cargo license collection
npm run release        # complete macOS build, regression gate, notices, receipts
```

See [development and architecture](docs/development.md) for browser/native checks,
security boundaries, and reproducible release commands.

## Project status

Files you preview in a full-size Quick Look window with QuickFile can appear
at the end of **Recently opened**. Previewing a file already in the sidebar
keeps its position. If QuickFile is running, the sidebar updates without
switching files. Otherwise, the files appear the next time you launch the app. See
[preview history and its limits](docs/preview-history.md).
In a full preview, hover over or click the short lines on the left to open the
outline. The orange line tracks your current section. The outline closes when
you move away or jump to a section and can’t be pinned in Quick Look.
It appears for Markdown files with at least two headings and PDFs with at least
two internal bookmarks. Compact previews hide the outline and don’t add files to the sidebar.
The main window opens centered on first launch and restores
its last normal size and position on later launches. See the
[0.4.0 specification](docs/specs/0.4.0/README.md).

Source and maintained regression tests belong in the repository. Local build
snapshots, profiling traces, intermediate installations, and validation logs do
not. [Release status](docs/release-status.md) separates checks actually performed
from system, hardware, and distribution requirements.

## License

[MIT](LICENSE) for QuickFile's original source. Dependencies and vendored assets
retain their own licenses; see [third-party notices](THIRD_PARTY_NOTICES.md).

Brand artwork and asset usage are documented in [the brand guide](docs/branding.md).
