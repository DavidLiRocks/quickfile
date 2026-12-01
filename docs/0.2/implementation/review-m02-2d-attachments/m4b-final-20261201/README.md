# Independent M4B product review

Current conclusion: PRODUCT-004 **closed** on Controller `eb3c2820df1298c9e4f8debcc08992987935d6ccdb2ffe7fbdc124264501ca5e` / Dialog `b0351dec1defc42e6326c1bda717cd1b1b37966714849e927dae17f3c3066040`. The original residual probe passed unchanged in both browsers. Final independent regression is 22/22 with no pageerror or scoped source drift; see `product004-final-closure.json`, `close-boundaries-final-eb3c2820.json`, and `cleanup-final-eb3c2820.json`. The root-owned exact-hash default app rerun and final installed release acceptance are separate pending work. The paragraphs below preserve the earlier failure/recheck history and commands.

Original failing snapshot: `before.json`, `product-result.json`, `product-probe.txt`. Product tests import actual repository modules through the copied independent test transport fixture. Production files and author evidence were never edited. This review does not establish final installed acceptance.

Start a fresh private server after the author's next freeze (restart after source changes; HMR/watch are disabled):

```sh
node node_modules/vite/bin/vite.js \
  --config docs/0.2/implementation/review-m02-2d-attachments/m4b-final-20261201/vite.config.ts \
  --host 127.0.0.1 --port 1496 --strictPort --bypass-lock
```

The original `product-probe.mjs` reproduced PRODUCT-004 in Chromium and WebKit, with five other fix scenarios per browser passing. It writes its original evidence names, so preserve those files instead of rerunning it in place.

Run the prepared fixed-behavior test with a new evidence basename:

```sh
node docs/0.2/implementation/review-m02-2d-attachments/m4b-final-20261201/recheck-cleanup.mjs cleanup-recheck-01.json
```

The recheck independently holds `releaseBaseline` and `closeResources`. Both must expose bounded recovery without sending true. Baseline cleanup can remain pending after confirmed false while source recovers; resource host teardown may keep editing frozen until it finishes, but needs a bounded visible retry state. After exact old teardown finishes and the user retries recovery, original source must be editable. Late old cleanup must never clear that new view or continue the old true path.

Disk confirmation: `node_modules/.bin/tsx .../disk-confirm-probe.ts` ran four extra owner/cancel/byte/cleanup-failure interleavings against real TextSession/SaveCoordinator/BufferStore. `disk-confirm-author-regression.txt` is an additional independent execution of root's four newly authored tests, with ten unrelated tests explicitly skipped.

Rust gate: `native-gate/gate-from-production.rs` contains an exact excerpt of production CloseGate/CloseRequests/methods/constants, with source and excerpt hashes recorded in `source-binding.json`. The isolated harness uses real pinned uuid 1.29.3, and four independent tests exercise 1000 true/false races plus 100 new-gate/old-cancel replay races. `cargo test --offline --manifest-path .../native-gate/Cargo.toml` does not build or launch the product. Its target cache and Vite cache are ignored.

`review-summary.json` records current independent outcomes. PRODUCT-004 stays open until a frozen repair passes a fresh recheck. Source changes invalidate the earlier snapshot; raw old failures remain retained.

The first frozen repair (`ce08de96` Controller / `b0351dec` Dialogs) passed 20 independent checks, indexed in `product004-freeze-recheck-index.json`. `extra-remove-clear-02.json` preserves a residual P2: an earlier dirty remove creates a new `readerTask=host.clear` after the window actor captured its reader barrier; confirmed false unlocks early, and the old clear later destroys the restored EditorView and moves focus to BODY. Text/revision survive. This keeps finding 004 open without creating a new finding number.

After the author freezes the residual fix, restart the private server and supply the root-provided Controller hash:

```sh
M4B_REVIEW_CONTROLLER_SHA256=ROOT_SUPPLIED_HASH node docs/0.2/implementation/review-m02-2d-attachments/m4b-final-20261201/recheck-close-boundaries.mjs existing-dirty-remove extra-remove-clear-fixed-01.json
```

The residual recheck requires freeze and the visible recovery state to remain until the exact old clear settles. It then confirms that recovery really mounts the editable md, appends a new draft and checks unchanged bytes/revision, stable view identity and focus after late continuations. Use a new result basename each round. Other filters include `operations-owner-transfer`, `reader-deadline`, `new-native-gate`, `new-gate-after-last`, `human-dirty`, and `DocumentDialogs`. Initial probe mistakes (an early-unfreeze expectation, initial read count, idempotent false retry count) are preserved separately and do not count as product defects.
