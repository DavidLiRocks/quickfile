# Changelog

## 0.3.0 — Unreleased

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
