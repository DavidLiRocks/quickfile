# QuickFile

![QuickFile — fast local reading and review](docs/assets/brand/banner.png)

Fast local reading and review of documents, AI-generated reports, and code.
QuickFile is a desktop application built with Tauri 2.

[简体中文](README.zh-CN.md) · [Contributing](CONTRIBUTING.md) · [Documentation](docs/README.md)

## Features

- PDF, Markdown, HTML, plain text, and common programming languages.
- Reading and pinned lists, hierarchical outlines, and region keyboard navigation.
- Preview, source, and split views for Markdown and HTML. Code and plain text open directly in a single editor.
- Explicit saving, draft protection, and undo/redo.
- Automatic updates for the currently open file.
- Offline diagrams and LaTeX formulas, formatting, preview search, and source search/replace.
- Automatic/light/dark appearance and 14 interface languages.
- macOS file associations and a bundled Quick Look preview extension.

Use **Command-K** to search the reading
list by path or saved source, and **Shift-Command-O** to open recent Markdown,
HTML and PDF files from **Settings → Monitored Folders**. **Command-O** opens
the macOS file picker. PDF previews also support trackpad pinch-to-zoom.
See the [0.4.0 changelog](CHANGELOG.md#040--2026-12-09) for details.

Right-click the filename to copy its path or reveal it in Finder. The second
toolbar adapts to the file and view: **Source**, **Split View**, **Preview**.
PDF has separate **Fit Width** and **Fit Page** buttons. Each file remembers its zoom mode.

Hover over the short lines to the left of the preview and click a heading to jump
to it. Use the pin in the floating outline to keep it on
the left. It uses the existing margin first, sharing space with the text only
when necessary. Click again to return to the short lines.

In Markdown or HTML source, press **Option-Command-K** (**Ctrl+K** on Windows) to insert a link.
In the source editor for HTML or supported code files, choose **Format → Format Source**
or press **Option-Shift-F** (**Alt+Shift+F** on Windows). You can undo the whole
change in one step. The file on disk changes only when you save.

## New in QuickFile 0.4.2

Preview older PDFs in version history and choose **Current version** to return.
The reading list opens when you add a second file on a fresh install. The outline
follows the document. QuickFile remembers your manual sidebar choices.

**Share with (Beta)** stays off by default. Enable it in **Settings → Share with**
to use WeChat sharing, paste an attachment in Feishu, or drag a file card into
Teams. All three share the entire saved file, even from a selection. Choose the
recipient and confirm sending in the other app.

See the [release notes](docs/specs/0.4.2/release-notes.md#english) for HTML
slides, Markdown selection, Mermaid, appearance and update improvements.

## Interactive HTML previews

QuickFile opens local HTML with scripts enabled in an isolated preview. Choose
**Return to Static Preview** in the toolbar to stop scripts for that file for the
rest of the app session. To resume, choose **Enable HTML Scripts** and confirm.
Editing the source or loading an external change switches the current preview
to static mode.

## Install

The supported release target is **macOS 13+ on Apple Silicon**. Download the
[notarized 0.4.2 DMG](https://github.com/DavidLiRocks/quickfile/releases/download/v0.4.2/QuickFile_0.4.2_aarch64.dmg)
or update from 0.4.0 or 0.4.1 in the app.
Follow the [installation guide](docs/installation.md) for application installation,
default-file setup, and Quick Look troubleshooting.

Starting with 0.4.0, installation and first launch preserve Finder defaults.
Choose a default app in **Settings → File Associations**. macOS controls Quick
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

Full-size Quick Look previews handled by QuickFile can join the reading list
without launching the app.
A running app updates the list automatically while preserving the current reader;
a closed app merges queued records at next startup. See
[preview history and its limits](docs/preview-history.md).
Compact Quick Look previews hide the outline and do not create reading-list
events. The main window opens centered on first launch and restores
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
