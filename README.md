# QuickFile

![QuickFile — fast local reading and review](docs/assets/brand/banner.png)

Fast local reading and review of documents, AI-generated reports, and code.
QuickFile is a desktop application built with Tauri 2.

[简体中文](README.zh-CN.md) · [Contributing](CONTRIBUTING.md) · [Documentation](docs/README.md)

## Features

- PDF, Markdown, HTML, plain text, and common programming languages.
- Reading and pinned lists, hierarchical outlines, and region keyboard navigation.
- Preview, source, and split views; explicit saving with draft and Undo protection.
- Automatic updates for the currently open file.
- Offline diagrams and LaTeX formulas, formatting, preview search, and source search/replace.
- Automatic/light/dark appearance and 14 interface languages.
- macOS file associations and a bundled Quick Look preview extension.

In the current 0.4.0 development build, use **Shift-Command-F** to search the reading
list by path or saved source, and **Shift-Command-O** to open recent Markdown,
HTML and PDF files from **Settings → Monitored Folders**. **Command-O** opens
the macOS file picker. PDF previews also support trackpad pinch-to-zoom.
See the [0.4.0 changelog](CHANGELOG.md#040--unreleased-stable-version) for details and pending changes.

## Interactive HTML previews

QuickFile opens local HTML with scripts enabled in an isolated preview. Choose
**Return to static preview** in the toolbar to stop scripts for that file for the
rest of the app session. To resume, choose **Enable HTML scripts** and confirm.
Editing the source or loading an external change switches the current preview
to static mode.

## Install

The supported release target is **macOS 13+ on Apple Silicon**. Download the
[0.3.1 DMG](https://github.com/DavidLiRocks/quickfile/releases/tag/v0.3.1) from
the project's Releases page. The [0.4.0 beta](https://github.com/DavidLiRocks/quickfile/releases/tag/v0.4.0-beta)
is available separately. Follow the [installation guide](docs/installation.md)
for application installation, default-file setup, and Quick Look troubleshooting.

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

The import status bar introduced during 0.3 development is removed. Successful
full-size previews handled by QuickFile can join its reading list without launching it.
A running app updates the list automatically while preserving the current reader;
a closed app merges queued records at next startup. See
[preview history and its limits](docs/preview-history.md).
Compact Quick Look previews hide the outline and do not create reading-list
events. In 0.4.0 the main window opens centered on first launch and restores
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
