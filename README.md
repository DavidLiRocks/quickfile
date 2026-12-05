# QuickFile

![QuickFile — fast local reading and review](docs/assets/brand/banner.png)

Fast local reading and review of documents, AI-generated reports, and code.
QuickFile is a macOS application built with Tauri 2 and system WebKit.

[简体中文](README.zh-CN.md) · [Contributing](CONTRIBUTING.md) · [Documentation](docs/README.md)

## Features

- PDF, Markdown, HTML, plain text, and common programming languages.
- Reading and pinned lists, hierarchical outlines, and region keyboard navigation.
- Preview, source, and split views; explicit saving with draft and Undo protection.
- Automatic updates for the currently open file.
- Offline diagrams and LaTeX formulas, formatting, preview search, and source search/replace.
- Automatic/light/dark appearance and 14 interface languages.
- macOS file associations and a bundled Quick Look preview extension.

## Interactive HTML previews

QuickFile opens HTML in static preview. For a file you trust, choose **Enable HTML
scripts** in the preview toolbar and confirm to run its scripts in an isolated
preview. Choose **Return to static preview** to stop the scripts immediately.

Permission applies only to the current content version while you are viewing
that file. Switching files, entering source-only view, closing or reopening the
file, editing the source, or loading an external update clears it. QuickFile
never saves this permission.

## Install

The supported release target is **macOS 13+ on Apple Silicon**. Download the
[0.3.1 DMG](https://github.com/DavidLiRocks/quickfile/releases/tag/v0.3.1) from
the project's Releases page. Follow the [installation guide](docs/installation.md)
for application installation, default-file setup, and Quick Look troubleshooting.

A DMG drag-and-drop operation cannot itself run a post-install hook. The install
script configures supported default types immediately; a normal drag install
completes setup on first launch. macOS controls Quick Look provider selection.
Build and signing status are stated with each release. Do not disable SIP or
Gatekeeper to install the application.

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
events. The main window opens centered across the usable screen area. See the
[0.3.1 specification and validation](docs/specs/0.3.1/README.md).

Source and maintained regression tests belong in the repository. Local build
snapshots, profiling traces, intermediate installations, and validation logs do
not. [Release status](docs/release-status.md) separates checks actually performed
from system, hardware, and distribution requirements.

## License

[MIT](LICENSE) for QuickFile's original source. Dependencies and vendored assets
retain their own licenses; see [third-party notices](THIRD_PARTY_NOTICES.md).

Brand artwork and asset usage are documented in [the brand guide](docs/branding.md).
