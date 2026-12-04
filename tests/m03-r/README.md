# Immutable original preview gate

Run from the repository root:

```sh
npm run test:preview-regressions
npm run test:preview-regressions -- --report /absolute/path/result.json
```

This is a required hook in `scripts/release.mjs`, retained for future versions.
It verifies the three original IDs/bytes/SHA/lines against both the manifest and
independent constants, runs a tamper test, tests the actual native relative-path
functions in a temporary Cargo project, and runs CSS/Mermaid/SVG unit cases.
It then freezes a private source copy, builds the actual product factory, Host,
ReadingWorkspace, HTML/Markdown workers and classic diagram/HTML runners, and
runs Chromium and WebKit. No main `dist`, `public`, Quick Look assets, original
fixture, installed application or user session is modified. Rust and the locked
dependencies must already be installed; native policy compilation is offline.

The complete originals exercise preview/source/split, all 449/44/13 headings,
native details, actual SVG/PNG/JPEG decoding, all three Mermaid diagrams, real
SVG text breaks, zoom/source controls, reload/revision replacement, clear/reopen,
diagnostics, no external requests and released workers/frames/Blob URLs. The
small hostile cases remain separate. Heading traversal leaves headroom for the
existing bridge message rate limits; its elapsed time is not a performance
measurement. Fixture contents are data: no attachment script, API or command is
executed.

The report binds source and built-asset fingerprints, manifest/fixture hashes,
execution ID, commands, browser JSON, screenshots, navigation/decode evidence and
explicit unverified layers. A failed or interrupted run does not pass. Release
also rechecks the tested input hashes after the final package build. Native
resource tests cover the real `relative_path`/`passive_path` functions with real
cap-std directories, encodings and symlinks; they do not prove Broker IPC/token
authorization. Playwright WebKit is a browser layer. Final installed WKWebView,
Finder Quick Look, native filesystem auto-update, P95/RSS and final build/appex
binding remain M03-2/M5 acceptance requirements.

`qf-preview-gate-v2` validates the raw, fresh Playwright report rather than only
its exit code. Exactly Chromium/WebKit × three originals plus the minimum
security scenario must actually pass once, with the expected SHA and per-case
execution nonce. Skipped, missing, interrupted, timed-out, retried or stale
attempts fail. Structured witnesses require every heading, all five Arm-Lite
images and all six browser/ChatKit diagram identities, real decode, modal/source
checks and released resources. The raw browser report is hashed and copied into
the release evidence. The result-contract tests cover forged counters, filtered
matrices, missing graphics and stale/missing witnesses.

Every executed first-party test, all `src`, this test directory, original files
and manifest, native path source/lock, package/lock and release consumer belong
to one shared input inventory. The three legacy test entry points run from the
frozen copy too. The release consumer rechecks that complete inventory, including
added/removed inputs, so changing an expectation after testing invalidates the
receipt. Dependency resolution uses the locked project node_modules shared with
the temporary source; the package lock is included in the receipt.

For a quick local unit-only diagnosis use `node tests/m03-r/unit.mjs`; that is
not the complete preview gate. Historical pre-fix M03-0 reports stay immutable;
the active original-parser assertions now require the corrected behavior.
