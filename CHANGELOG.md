# Changelog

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
