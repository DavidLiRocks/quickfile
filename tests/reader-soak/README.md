# Reader batch, search and soak diagnostics (F / G / H)

Run on macOS with an unlocked test desktop, Node and Cargo versions from this repository, and Xcode command line tools. Prepare frontend assets first. Keep the desktop and machine free of other timing tests during each run. Use a new output directory for every command.

```sh
npm ci
npm run setup:frontend
mkdir -p test-results
node tests/reader-soak/build.mjs test-results/reader-build
node tests/reader-soak/run.mjs test-results/reader-build test-results/smoke smoke
node tests/reader-soak/run.mjs test-results/reader-build test-results/pilot pilot
node tests/reader-soak/run.mjs test-results/reader-build test-results/soak soak
node tests/reader-soak/report.mjs test-results/soak > test-results/soak/summary.json
```

The build uses a private copy of the native sources, a unique bundle ID, an ad hoc signature and a Vite transform that loads the driver only in the copy. It omits file associations, updater startup and folder agents. The main window gains permission to resize itself. The copy reports queue, subprocess, lease and cache counters and records completion of native shutdown. It exposes no new commands. Keep this test app local.

Each trial uses a new temporary root, synthetic files, a fresh profile and a new process. The launcher activates only the explicit test bundle, suppresses recent items and never sends global input. Keep it visible on the test desktop. Locking the screen or covering the window can suspend WebKit animation frames. Check the visibility and focus fields before using a timing result.

On a dedicated test desktop, an optional `QF_SOAK_FLOAT=1` at build time keeps the test window above normal windows for the lifetime of that instance. This affects the diagnostic bundle only. It leaves the system settings and WebKit scheduling policy unchanged.

The app closes via the normal window close request. A timeout fails the trial and leaves a stalled instance available for inspection. The runner retains the temporary directories identified in `trials.jsonl` for inspection. Remove those test directories after any investigation.

## Scenarios

Use the scenario as the third argument to `run.mjs`. An optional fourth argument repeats the scenario in independent processes.

- `smoke` runs one cycle. `pilot` runs at least 20 seconds. `soak` runs at least 30 minutes, followed by idle observations at 30 and 60 seconds. All three reopen the saved session in another process. The library contains 100 pinned and 900 reading entries with 950 text-based files (Markdown, HTML, plain text and code) and 50 four-page text-layer PDFs.
- Set `QF_SOAK_SECONDS` to extend the run beyond 1800 seconds. Check `main.visibility` separately from process completion. Its sampled visible time sums intervals of at most two seconds with visible observations at both ends, between pinning and the end of the loop. Occlusion, long gaps and missing records need investigation. Repeat with more time if sampled visible time falls short.
- Check `main.foreground` separately for continuous foreground evidence. It uses the same workload boundaries and two-second sampling limit. Each observation must confirm both visibility and focus. Hidden, unfocused or incomplete observations, clock reversals, gaps and repeated starts break the span. `longestMs` preserves a single observed stretch, including on interruption. `continuousMs` requires an unbroken run through the end marker. Neither duration verifies shutdown or successful reopening.
- Each cycle switches between formats, retains a draft across switches, verifies Undo, changes language and theme with an enlarged chart, verifies zoom and focus, alternates window sizes, searches, replaces the query, clears it, checks all expected results, and atomically replaces the last file. The run checks the active watch, exact group order, restored revision and final hashes of every file.
- `90` and `1000` use 64 KiB Markdown. `manual` selects row 255 as soon as the first segment is published. The final selection must remain active for 1.5 seconds before replacement. The 90-file run then visits 1, 2, 3 twice. `16` and `256` are single-file Markdown diagnostics in KiB. The default generated Markdown is a functional fixture. Use the dedicated external observer and original inputs for F timing comparisons.
- `memory` and `charts` each visit 20 mixed files once to warm up, repeat five times, then issue 100 rapid selections. The latter includes ten Mermaid diagrams. Both sample through idle at 30 and 60 seconds. The driver never requests garbage collection or recreates the WebView.

## Interpretation

Read `trials.jsonl` for the denominator. Each trial keeps `manifest.json`, native receipts in `events.jsonl`, driver observations in `actions.jsonl`, and resource group samples in `memory.jsonl`. The reopen process has its own directory. The action journal uses Node monotonic timestamps for writes and native Mach timestamps for observer receipts. Only subtract timestamps on the same clock.

Search starts at DOM input dispatch and includes the product debounce. Feedback and first matching rows include two animation frames. Text completion and the first PDF hit are IPC observations. Each cancellation requires a live PDF snapshot and grep process before input, an aborted signal and an idle native queue afterward. Earlier queries have disjoint match sets. A late visible match, an accepted event on an aborted signal, missing rows or unexpected incomplete results fail the trial.

The report sums sampled physical footprint across the app's resource coalition. Inspect membership, WebContent/GPU coverage and read failures in raw data before interpreting the peak. After six seconds of rest, the last 800 ms must have at least three readable samples to compute a stable point. Cache charges estimate retained payload only. The observed refresh time includes polling for the update receipt.

- In `memory.points`, compare `deltaMiB` (coalition) and `webDeltaMiB` (WebContent) at each cycle and idle mark against the first stable window. A missing reference leaves that delta unverified. WebContent comparisons require a single matching PID and process start time across all readable samples. Inspect `webCoverage` alongside the sample counts.
- In `memory.byViewport`, each window size has separate first and last 15 stable observations. The windows cannot overlap. Missing readings or hidden markers reduce the reported count and suppress the affected difference. Idle samples are excluded. The mixed run measures idle from the last write request, which precedes the final rest.
- The 50 ms heartbeat counts JS scheduling intervals over 150 ms. The report keeps boundaries and changes. Each `added` count is relative to the preceding sampled action at `from`, even if that action had no gaps. Check `newWorstMs` for a new lifetime maximum. A null maximum cannot establish the duration of a new gap. Compare with visibility and `slowestSwitch` before investigating a stall.

This is an instrumented diagnostic. Warm cycles within a process are correlated. Installed-app acceptance requires separate unmodified builds, independent trials per scenario, visible interaction endpoints and review of correctness and isolation.
