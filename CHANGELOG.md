# Changelog

## Unreleased

## [0.4.5] - 2026-12-30

### Added

- Choose the number of visible heading levels in Markdown and HTML outlines.
- Show which monitored folders need attention and when the recent file scan
  reached its limit.

### Changed

- Resume Find at the last preview match and carry the query into Find and Replace
  in the source editor.
- Load PDF bookmarks separately from the first page. Offer source view when a
  dense Markdown document exceeds the node limit without a previous preview.
- Reuse rendered content when revisiting long Markdown reports and refresh
  individual paragraphs for compatible external edits.

### Fixed

- Restore PDF scrolling after a missed trackpad gesture end.
- Preserve embedded JSON in interactive HTML reports and omit a redundant
  document title from the outline.
- Recognize monitored folders after macOS remounts a volume.
- Preserve drafts and Undo history when cancelling quit during a pending read.
- Release cancelled searches and use the configured app name in the macOS menu.

[GitHub Release](https://github.com/DavidLiRocks/quickfile/releases/tag/v0.4.5) · [Release notes](docs/specs/0.4.5/release-notes.md) · [Release status](docs/release-status.md)

## [0.4.4] - 2026-12-25

### Added

- Open the macOS print panel from an interactive HTML report's Print button.
  The print snapshot supports up to 20 MiB and omits external resources and
  canvas drawings.
- Zoom documents from 50% to 200% with **Command-Plus** and **Command-Minus**.
  Each file in the sidebar keeps its zoom or PDF fit mode across restarts.
- Copy a saved file to the clipboard, or copy rendered HTML text and selectable
  text across all pages of a PDF.

### Changed

- **Command-0** resets zoom to 100%. Use **Option-Command-0** for the Markdown
  Body style.
- **Share with (Beta)** now shows known messaging apps while refreshing the
  list. Share saved files from the title bar.

### Removed

- Removed AI agent actions and sharing from text selections.

### Fixed

- Display native MathML formulas in local HTML previews.
- Keep the Markdown outline steady when switching files and focus the active
  document when entering macOS full screen.

### Security

- Switching saved HTML versions re-enables scripts, including when returning
  to **Current version**. Remote scripts can read the preview. Open only
  trusted reports and choose **Return to Static Preview** to stop scripts
  and remote loading for the selected version.

[GitHub Release](https://github.com/DavidLiRocks/quickfile/releases/tag/v0.4.4) · [Release notes](docs/specs/0.4.4/release-notes.md) · [Release status](docs/release-status.md)

## [0.4.3] - 2026-12-21

### Added

- Pin the document outline on the left and use Focus Mode independently of
  full screen. Quick Look offers floating outlines for Markdown and PDF.
- Follow absolute local Markdown links on macOS, including line numbers
  in code, plain text and Markdown files.
- Choose **Follow system** or **Direct** for update checks and downloads
  in the new Settings window.

### Changed

- Press **Command-K** to search the reading list. The toolbar adapts to the
  open file and view. Markdown tables and diagrams fit narrower windows.
- Edit HTML up to 50 MiB. Larger files open as paged, read-only source.
  A full read-only preview is available on request up to 200 MiB.
- Drag a saved file into Feishu from **Share with (Beta)**. The shortcut
  remembers the last target you chose.

### Fixed

- Keep the reading list in order when switching rows or navigating back
  and forward. Prevent the toolbar from flickering between files.
- Restore in-page navigation, sliders and live charts in HTML reports.
- Retry HTML folder scans when the background watcher fails to start.

### Security

- Interactive HTML previews can now load HTTPS assets, including remote
  scripts that can read the preview. Open only trusted HTML. Choose
  **Return to Static Preview** to stop scripts and remote loading.

[GitHub Release](https://github.com/DavidLiRocks/quickfile/releases/tag/v0.4.3) · [Release notes](docs/specs/0.4.3/release-notes.md) · [Release status](docs/release-status.md)

## [0.4.2] - 2026-12-17

### Added

- Preview earlier PDFs read-only. Choose **Current version** in PDF or text
  history to return to the current file. Recent entries show relative times.
  [#162](https://github.com/DavidLiRocks/quickfile/pull/162) · [#170](https://github.com/DavidLiRocks/quickfile/pull/170)
- With **Share with (Beta)** enabled on macOS, open WeChat sharing, paste a
  file in Feishu or drag a file card into Teams. Each receives a copy of the
  entire saved file, even from the selection menu. Confirm sending in the
  receiving app. [#161](https://github.com/DavidLiRocks/quickfile/pull/161) · [#163](https://github.com/DavidLiRocks/quickfile/pull/163) · [#167](https://github.com/DavidLiRocks/quickfile/pull/167)

### Changed

- On first use, the reading list expands once a second distinct file appears.
  The outline follows the document until you toggle it. QuickFile remembers
  manual sidebar choices. [#170](https://github.com/DavidLiRocks/quickfile/pull/170)
- Review release notes and installation progress in a dedicated macOS window.
  Skip a version or ask for a reminder in 24 hours. Automatic updates download
  before prompting. Manual downloads wait for your approval. [#159](https://github.com/DavidLiRocks/quickfile/pull/159)
- The macOS app icon has a lighter gradient background. [#164](https://github.com/DavidLiRocks/quickfile/pull/164)

### Fixed

- Restore slide buttons, keyboard shortcuts and outline navigation in interactive
  HTML presentations. [#155](https://github.com/DavidLiRocks/quickfile/pull/155)
- Render Mermaid comparisons and line breaks correctly and accept supported
  layout settings. [#157](https://github.com/DavidLiRocks/quickfile/pull/157)
- Keep Select All inside the Markdown preview and selection highlights within
  the text. [#158](https://github.com/DavidLiRocks/quickfile/pull/158)
- Follow macOS light and dark appearance changes without reopening the app.
  [#166](https://github.com/DavidLiRocks/quickfile/pull/166)

[GitHub Release](https://github.com/DavidLiRocks/quickfile/releases/tag/v0.4.2) · [Release notes](docs/specs/0.4.2/release-notes.md) · [Release status](docs/release-status.md)

## 0.4.1 — 2026-12-14

- Move back and forward between visited files from the macOS title bar.
- Align the document outline divider with the Markdown toolbar on macOS.
  [#151](https://github.com/DavidLiRocks/quickfile/issues/151)
- Render line breaks in Mermaid flowcharts and graphs while rejecting tags
  with attributes. [PR #153](https://github.com/DavidLiRocks/quickfile/pull/153)
- Preview saved document versions and restore one by saving it. QuickFile
  archives the previous disk contents before replacing a file.
- Opt into **Share with (Beta)** in **Settings → Share with**. It starts off
  on new installs and upgrades. Turning it off removes both the toolbar button
  and the text-selection control, including in open static HTML previews.
- Share a saved file and optional selected text with a supported messaging app
  or Agent. Agents work on copies and queue tasks for the same file. The
  **Execute immediately** preference is separate from the Beta switch.

[GitHub Release](https://github.com/DavidLiRocks/quickfile/releases/tag/v0.4.1) · [0.4.1 release notes](docs/specs/0.4.1/release-notes.md) · [Release status](docs/release-status.md)

## 0.4.0 — 2026-12-09

### Reading and opening files

- Search pinned and unpinned reading-list entries by filename, directory and
  saved source. Space-separated terms match with OR. Searchable PDFs use their
  text layer, with compatible PDF rendering and extraction on macOS 15. Search
  prioritizes visible rows and streams text results while PDFs are processed.
  Arrow-key navigation keeps focus in sync with the active row. [Integration PR #18](https://github.com/DavidLiRocks/quickfile/pull/18)
- Pinch to zoom desktop PDF previews from 50% to 200%. The reader anchors the
  zoom under the pointer, keeps the previous page visible while repainting and
  restores the zoom with the reading session. [PR #62](https://github.com/DavidLiRocks/quickfile/pull/62)
- Press Command-O for the macOS file picker. **File → Open Recently Generated
  Files** (Shift-Command-O) shows up to 90 recent Markdown, HTML and PDF files
  across folders added in **Settings → Monitored Folders**. The dialog offers
  **Browse files…** and **Open by path…** for absolute paths and local
  `file://` URLs. [PR #58](https://github.com/DavidLiRocks/quickfile/pull/58)
- Run inline scripts and event handlers in isolated local HTML previews, with
  a per-document option to switch to static preview. Native registration tests
  cover `.htm`, `.HTM` and `.html`. [PR #8](https://github.com/DavidLiRocks/quickfile/pull/8) · [PR #9](https://github.com/DavidLiRocks/quickfile/pull/9)
- Make Markdown outline navigation in Quick Look smoother. If macOS blocks
  access to local images, the user can select a folder and retry those images
  in the current preview. [PR #10](https://github.com/DavidLiRocks/quickfile/pull/10) · [PR #11](https://github.com/DavidLiRocks/quickfile/pull/11)

- Strike through missing reading-list files and offer **Close file** or
  **Reopen**. Selecting a replacement updates the original list position.
  An empty **Recently Generated** dialog links to **Monitored Folders**, which
  explains its purpose when empty. English titles use title case. [PR #64](https://github.com/DavidLiRocks/quickfile/pull/64)

### macOS settings, installation and updates

- Settings uses macOS-style tabs and follows the app theme. **File
  Associations** puts Markdown first, displays the current Finder default and
  supports refreshing the list. For local `.html` and `.htm`, folder rules set
  defaults per file and restore previous choices when disabled. HTTP and HTTPS
  links continue to open in the default browser. [PR #52](https://github.com/DavidLiRocks/quickfile/pull/52) · [PR #60](https://github.com/DavidLiRocks/quickfile/pull/60)
- Ordinary installation, first launch and updating preserve Finder defaults.
  The installer verifies the embedded Markdown/PDF Quick Look extension and
  retries its registration after replacing the app at the same path. [PR #47](https://github.com/DavidLiRocks/quickfile/pull/47)
- Check stable GitHub Releases for signed updates. Automatic download and
  installation during a normal quit are enabled by default and can be turned
  off in Settings. Update prompts show the installed and available versions and
  follow all 14 interface languages. The update flow protects drafts and late
  Finder open requests, and can restore the previous bundle after a failed
  replacement. [PR #42](https://github.com/DavidLiRocks/quickfile/pull/42) · [Release status](docs/release-status.md)
- Center the first main window within the usable screen area and restore its
  last normal size and position on later launches. The About panel links to
  the project repository. [PR #55](https://github.com/DavidLiRocks/quickfile/pull/55)

## 0.3.1 — 2026-12-04

- Fix long Markdown previews timing out during hidden Quick Look preparation.
- Render inline and display LaTeX offline in the reader and Quick Look, with
  bundled fonts, accessible MathML, isolated macros and bounded output.
- Hide outlines and skip reading-list history in compact Quick Look previews;
  admit one event only after a full preview is shown and its size is stable.
- Open the main window centered across the current screen's usable area,
  preserving reading state without restoring a smaller previous window size.
- Add complete-element document, native preview, size and window regressions,
  and the versioned specification under `docs/specs/0.3.1/`.

## 0.3.0

- Rename Fast File to QuickFile, with protected migration of existing data.
- Add hierarchical document outlines, source/preview/split reading modes, and
  automatic reload of the active file.
- Add appearance and language settings from the macOS application menu.
- Improve large reading lists, rendering cancellation, editor lifecycle, and
  offline preview compatibility.
- Remove the bulk-import status bar.
- Record successful QuickFile-handled previews without launching the main app;
  merge them at next startup or update a running reading list automatically,
  preserving the active document and existing editing state.
- Prepare macOS file associations and Markdown/PDF Quick Look integration.
- Add MIT licensing, contributor documentation, reproducible checks, and CI.

System integration and distribution status must be verified for the final
installer. Experimental measurements are not release acceptance results.

[0.4.5]: https://github.com/DavidLiRocks/quickfile/compare/v0.4.4...v0.4.5
[0.4.4]: https://github.com/DavidLiRocks/quickfile/compare/v0.4.3...v0.4.4
[0.4.3]: https://github.com/DavidLiRocks/quickfile/compare/v0.4.2...v0.4.3
[0.4.2]: https://github.com/DavidLiRocks/quickfile/compare/v0.4.1...v0.4.2
