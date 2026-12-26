# Reader performance and reliability tasks

These task IDs follow the reader evaluation plan. They track the first implementation and the checks required before accepting a desktop build. Times below are proposed goals in milliseconds.

## Work queue

| Task | Implementation status | Next decision and acceptance test |
| --- | --- | --- |
| A1 / A2 · PDF loading | Bookmarks load independently. Worker and range failures interrupt pending page operations. Staged page restoration retains its 30 s deadline. A failed live worker leaves completed pages readable until replacement. | Trace native reads, worker startup, first paint, text and teardown on the original 100 and 1,000 page workloads. Require 20/20 usable within 10 s per size, P95 at most 2,000 and 3,000 respectively. Check middle and last pages, return from history and normal quit without forced cleanup. |
| B1 · Dense Markdown | Source fallback implemented for a node-limit failure with no retained preview. It uses the existing editor and remembers the document mode. Writability follows the original buffer. | Verify 20/20 full reads of the dense 1 MiB input. Check start, middle, end, search, copy and switching. Target median 2,000 and P95 3,000. |
| B2 · Dense Markdown preview | Open. The 50,000 node limit still applies. | Measure estimated and mounted nodes and largest block. Prototype bounded semantic sections. Verify references, tables, lists, math, anchors, resources and full-text search. Require 20/20 formatted previews, median 2,500 and P95 4,000. Count source fallback separately. |
| C1 / C2 · External refresh | After full parsing, a new disk revision can replace one sanitized paragraph in the current preview. Changes to block structure, resources or node counts still require a full mount. | Measure the native watcher and byte transfer separately from worker and layout. For 4 and 1 MiB target medians 1,500 and 700, P95 2,000 and 1,000. Verify the final revision after repeated writes and cancellation, including dirty drafts, Undo, history and saved-file handoff. Use a local handoff fixture. |
| D1 / D2 · First open | Strict UTF-8 decoding rejects surrogate encodings without a second UTF-16 scan. NUL checks and full staging before commit remain in place. | Compare first interaction and end-of-document readiness on 4 and 1 MiB inputs. Target medians 3,500 and 1,700, P95 4,500 and 2,200. Check restored anchors, outline jumps and media after layout. |
| E1 / E2 · Long document switching | Oversized inputs bypass cache accounting when the text alone exceeds the entry budget. Cache limits and identity checks are unchanged. | For 100 files of 1 MiB each visit 1, 2, 3 twice. Target first/repeat medians 650 and 350, P95 900 and 500. Measure admission, hits, repeated parsing and idle memory before trying a bounded index. Reject reuse across documents, revisions or disk versions. |
| F · Batch regression | Preserve lazy reading. | Verify 90 and 1,000 files, list order, selected item and active watch. Check the final item after the list settles. Include short documents and allow manual selection to win. |
| G / H · Stability and search | Open. | Exercise 30 minutes of mixed edits, switches, resizing and writes. Sample memory and leases through idle and reopen. Check search feedback within P95 100, first path within 500, first source result within 800 and cancellation within 500. Reject late results or lost edits. |

## Review boundaries

The [PDF failure screen](diagrams/reader-pdf-reload.png) shows the page limit and a reload action. The [Markdown source view](diagrams/reader-markdown-fallback.png) names the active mode and the reason the preview stopped. Both examples use synthetic documents.

- A stalled bookmark request can no longer hold the first page. The cause of the original desktop timeouts still needs a native trace. A stage deadline bounds one operation and does not guarantee a 10 s open.
- A retained preview stays marked stale. The source fallback leaves the preview failed. It does not write to disk or force a switch out of split view, composition or fullscreen preview.
- The Markdown shortcut uses sanitized paragraph text across inline markup. Adjacent scripts, ambiguous characters and embedded content keep native spacing. Large blocks still yield every 600 nodes. The existing per-document and total cache budgets stay at 1 MiB and 16 MiB.
- Keep browser diagnostics and installed-app measurements separate. For release checks use at least 20 independent runs per workload, build, entry path and cache state. Report attempts, misses, cancellations, median, nearest-rank P95 and maximum. Reject any wrong revision, truncation, data loss or forced quit regardless of timing.

## Reading a desktop PDF trace

Use the [performance observer](../../../src-tauri/src/performance_observer.rs) only for isolated runs with synthetic files. Pass `--quickfile-observe-root` and a newly created private directory named `quickfile-m03-5-observe-*` under the process temporary directory. The trace includes preview text. Keep it outside version control.

- `native-read` marks the file-open event, snapshot and history acquisition, byte-range reads and lease release. Its range offsets and lengths exclude read tokens and file paths.
- `pdf-stage` records the WebView side of range requests, worker readiness, document loading, first-page lookup, outline, paint, text extraction, text layout, position restoration and disposal. Match document ID, generation, page and range when comparing events. A page eviction can cancel work while the document remains open.
- Measure elapsed times within each clock. Native receipts include IPC overhead. Worker startup and document loading can overlap. Compare the first visible `body-interactive` receipt with the expected text and real canvas pixels, then exercise navigation, reload and quit. Preserve the ten-second result even when a later diagnostic succeeds.

## Local verification

Run these commands after the [frontend setup](../../../CONTRIBUTING.md). The browser suites need Chromium and WebKit.

```sh
npm run check
npm run build:frontend
npx playwright test -c tests/pdf/playwright.config.ts
npx playwright test -c tests/markdown/playwright.config.ts
npx playwright test -c tests/product-editing/playwright.config.ts reader-recovery markdown-typography markdown-refresh document-history reading-start reading-entrypaths
```

The [PDF reader tests](../../../tests/pdf/reader.spec.ts) delay real worker messages. The [workspace tests](../../../tests/product-editing/reader-recovery.spec.ts) exercise fallback, copy, search, retry and switching. The [typography tests](../../../tests/product-editing/markdown-typography.spec.ts) compare line rectangles against the default spacing policy. The [cache tests](../../../tests/m03-5/parse-result-cache.test.ts) verify that a rejected large revision does not retain the previous value.

The [B2 dense Markdown preview](dense-markdown-preview.md) documents the bounded implementation for repeated paragraphs, its remaining limits and the tests for full-document navigation and source fallback.
