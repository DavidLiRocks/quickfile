# Reader performance and reliability tasks

This series covers reader changes for 0.5.0. The checks below remain release criteria. All latency targets are in milliseconds.

## Work queue

| Task | Implemented behavior | Release checks and targets |
| --- | --- | --- |
| A1 / A2 · PDF loading | Bookmarks load separately. Worker and range failures interrupt pending page operations. A transient file change can trigger one fresh capture on initial PDF activation. The extra wait shares a ten-second window with the first capture. Staged page restoration retains its 30 s deadline. | Trace native reads, worker startup, first paint, text and teardown on the original 100 and 1,000 page workloads. Require 20/20 usable within 10 s per size, P95 at most 2,000 and 3,000 respectively. Check middle and last pages, return from history and normal quit without forced cleanup. |
| B1 · Dense Markdown | Source fallback implemented for a node-limit failure with no retained preview. It uses the existing editor and remembers the document mode. Writability follows the original buffer. | Verify 20/20 full reads of the dense 1 MiB input. Check start, middle, end, search, copy and switching. Target median 2,000 and P95 3,000. |
| B2 · Dense Markdown preview | Repeated paragraphs with simple inline formatting use a [bounded preview](dense-markdown-preview.md). Each layout pass samples source visibility once and preserves visible editor line heights. The 50,000-node limit still applies. | Measure estimated and mounted nodes and largest block. Verify references, tables, lists, math, anchors, resources and full-text search. Require 20/20 formatted previews, median 2,500 and P95 4,000. Count source fallback separately. |
| C1 / C2 · External refresh | After full parsing, a new disk revision can replace one sanitized paragraph in the current preview. Changes to block structure, resources or node counts still require a full mount. | Measure the native watcher and byte transfer separately from worker and layout. For 4 and 1 MiB target medians 1,500 and 700, P95 2,000 and 1,000. Verify the final revision after repeated writes and cancellation, including dirty drafts, Undo, history and saved-file handoff. Use a local handoff fixture. |
| D1 / D2 · First open | Strict UTF-8 decoding rejects surrogate encodings without a second UTF-16 scan. NUL checks and full staging before commit remain in place. | Compare first interaction and end-of-document readiness on 4 and 1 MiB inputs. Target medians 3,500 and 1,700, P95 4,500 and 2,200. Check restored anchors, outline jumps and media after layout. |
| E1 / E2 · Long document switching | A bounded index reuses repeated lines and rendered bodies. Reuse requires the same document, revision, disk version and full source text. Entries remain limited to 1 MiB each and 16 MiB total. | For 100 files of 1 MiB each visit 1, 2, 3 twice. Target first/repeat medians 650 and 350, P95 900 and 500. Measure admission, hits, repeated parsing and idle memory before trying a bounded index. Reject reuse across documents, revisions or disk versions. |
| F · Batch regression | The reader loads content on demand. The [native regression suite](../../../tests/m03-5/README.md) checks registration, cancellation and recovery against real temporary files. | Verify 90 and 1,000 files, list order, selected item and active watch. Check the final item after the list settles. Include short documents and allow manual selection to win. |
| G / H · Stability and search | Search cancellation releases subprocesses and PDF leases. Repeated Mermaid views can reuse a sanitized SVG for the same revision and theme. The [soak report](../../../tests/reader-soak/README.md) separates continuous foreground time from cumulative visibility. | Exercise 30 minutes of mixed edits, switches, resizing and writes. Sample memory and leases through idle and reopen. Check search feedback within P95 100, first path within 500, first source result within 800 and cancellation within 500. Reject late results or lost edits. |

## Results and limits

Each row summarizes a separate diagnostic build or test run. The native timings below use synthetic files on Apple Silicon. P95 uses the nearest rank. These results do not certify a distributed build.

| Area | Result | Limit |
| --- | --- | --- |
| PDF and source fallback [#232](https://github.com/DavidLiRocks/quickfile/pull/232) | Both 100-page and 1,000-page PDFs reached a usable first page in 20 of 20 launches per size. The source fallback passed 20 full reads, including search and copy. | One early 1,000-page run missed a later history check. In a separate WebKit and Rust diagnostic, a changing 100 MiB file recovered automatically but took 10.27 s to display. |
| Dense preview [#234](https://github.com/DavidLiRocks/quickfile/pull/234) | A fresh 20-run series displayed the formatted 1 MiB sample in all runs. Median time to the first paragraph was 1,841 ms and P95 was 1,899 ms. | An earlier series completed 19 of 20 runs before screen lock. The compact layout covers specific paragraph shapes. |
| Markdown refresh [#230](https://github.com/DavidLiRocks/quickfile/pull/230) | In 20 paired launches per size, median time from an external write to the new first paragraph fell from 524 to 466 ms at 4 MiB and from 339 to 334 ms at 1 MiB. | The same comparison showed slightly higher first-open medians for both sizes. |
| Revisits [#231](https://github.com/DavidLiRocks/quickfile/pull/231) | In a library of 100 reports of 1 MiB each, 20 processes per build completed 240 correct switches. Candidate median revisit time was 192 ms and P95 was 203 ms. | A later cache accounting change reduced insertion work. Its end-to-end effect on revisits remains unmeasured. |
| Mixed sessions [#233](https://github.com/DavidLiRocks/quickfile/pull/233) | A short run reopened 1,000 documents with 100 pinned. A separate run completed 62 cycles, 496 switches and 124 confirmed cancellations with no stale results. | Screen lock stopped the longer run after 8 min 41 s of continuous foreground observations. The 30-minute target, idle samples and final reopen remain unverified for that workload. |
| Quit recovery [#237](https://github.com/DavidLiRocks/quickfile/pull/237) | Cancelling quit preserves drafts, disk baselines and Undo while outstanding reads finish. Chromium and WebKit covered a late PDF retry during cancellation. | The browser tests use a simulated desktop transport. |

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
