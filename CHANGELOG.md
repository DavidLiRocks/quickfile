# Changelog

## 0.4.0 — Unreleased

- Check for stable GitHub Releases and support signed in-app updates on macOS.
  Automatic installation after a normal quit is opt-in.
- Manage Finder default file associations from Settings. Ordinary installation
  and updating preserve the user's existing default applications.
- Render inline JavaScript and CSS when macOS selects the QuickFile Quick Look
  extension for HTML or HTM. Set QuickFile as the default for individual local
  HTML files in Settings while preserving the default browser.
- Search both reading-list groups by filename, directory, and saved source.
  Space-separated keywords match with OR. Searchable PDFs use their text layer.
- Open Files (Command-O) shows up to 50 recent Markdown and HTML files from a
  remembered folder, newest first by creation time. Browse Files opens the
  macOS file picker. [PR #56](https://github.com/DavidLiRocks/quickfile/pull/56)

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
