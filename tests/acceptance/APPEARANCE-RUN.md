# Prepared AC34 native original-color check

Completed by root: run9b197835-465c-4d7c-a3da-ac8ba2800a71, exit0 and strict phase-pass1; four real PDF/HTML light/dark observations reviewed. Full raw/receipts and review are in `evidence/native-runs/9b197835-465c-4d7c-a3da-ac8ba2800a71/`. The two earlier focus/coordinate-observer failures remain archived unchanged in `evidence/appearance-attempts/`; they are not relabelled as passes or product color bugs. This page retains reproduction details only; no further run is requested in the frozen M7 delivery.

Use only `/private/tmp/fast-file-acceptance-v5-20261130/Fast File Acceptance.app/Contents/MacOS/fast-file`, expected SHA256 `35d2bd22840eeda99239b0bcc4fd612b94aecd25f55b12e5e1d24a6d2acd1c03`. Its existing Info.plist was read and confirmed **dev.fast-file.acceptance**, different from production **dev.fast-file.reader**. The runner and case enforce that identity/hash. It uses only the dedicated test session; it never reads, rewrites, seeds or restores the production session. The latter is already restored per `evidence/cua/production-session-restored-20261201.json`; do not reopen the user app.

Historical successful invocation (do not automatically rerun after freeze):

```sh
FAST_FILE_ACCEPTANCE_APP='/private/tmp/fast-file-acceptance-v5-20261130/Fast File Acceptance.app/Contents/MacOS/fast-file' \
FAST_FILE_ACCEPTANCE_MANIFEST='/var/folders/kk/kz_ttz6j7wg98y63l4lff9240000gn/T/fast-file-acceptance-EBIDFe/manifest.json' \
FAST_FILE_ACCEPTANCE_RESULTS='/private/tmp/fast-file-appearance-v5-20261201/retry-calibrated' \
FAST_FILE_ACCEPTANCE_PORT=4457 \
FAST_FILE_ACCEPTANCE_PHASE=appearance \
node tests/acceptance/run-native.mjs
```

No production permission, Rust, spec, package, input fixture or license is changed. The existing acceptance-only `core:window:allow-set-theme` invokes Tauri's window `set_theme` light/dark/null API; `matchMedia` is observed, never replaced. `null` restores system-following appearance in `finally`, including failure. Existing native focus hook ensures actual WK visibility. Closing/clearing in setup targets only this dedicated app.

The single case opens unchanged controlled `PDF-PLAIN` and `HTML-A`; it first checks their manifest hashes, including nested CSS/image/font and its original license. For each format it observes light, then dark:

- Shell media and computed background must actually change. The interior shell screenshot patch must switch from light to dark.
- PDF must commit a real page1 canvas and text layer. Raw canvas has white paper and black ink; canvas PNG hash stays identical between themes. **Actual WK composite screenshot** must retain white paper and ink, with no filter/blend/opacity applied by reader ancestors. Thus raw-canvas reads alone cannot hide a CSS inversion.
- HTML remains opaque (`sandbox=allow-scripts`, no same-origin access). Actual WK composite must contain white authored body, dark text, blue nested-CSS sentinel and gray local image under both shell appearances. No iframe introspection, private bridge call, navigation bypass or CSP relaxation. An unattached observer canvas decodes the returned screenshot for pixel counts; it does not alter product DOM or input.

The installed WDIO1.5.1 macOS screenshot implementation was read: it uses `WKWebView.takeSnapshotWithConfiguration`, not a DOM recreation; element screenshot merely returns a full snapshot, so the case cannot assume element-clipping or a native-titlebar offset. The actual prior screenshot is2360×1664, beginning withproductUI; oldfailureCSSgeometry was notsaved and isnotreconstructed. The revisedobserver records before/afterviewport/visualViewport/DPR/nativewindowrect, screenshotsize/aspect, and requires a uniquely matched existingtoolbarbottomedge across3xpositions plus visibleverticalshellborderchecks. It uses a uniformwidthscale and pixel-measuredytranslation only; never stretches theimage or hardcodesanoffset. Aspectincompatibility withoutverifiedmapping, ambiguity, layoutchange or outofbounds crops stillfails. Completefailedcomposites andgeometry are saved beside eachPNG beforeassertions. All screenshot attempts and their metrics are retained. A snapshot/opaque-frame observation failure fails the harness; it does not silently pass or relax CSP.

Outputs: `environment-appearance.json`, `webview-appearance.json`, `appearance-N30*.json`, `phase-appearance.json`, all `appearance-N30-{format}-{theme}-*.png`, plus `appearance-observations-{runId}.json` including native-system restoration. Preserve failures/calibration attempts rather than overwrite or relabel. The v5 app is older than69009; this check is explicitly a v5 functional observation to combine with current69009 narrow/layout evidence and the shared original-color implementation, not current69009 release/performance evidence. Successful actual execution and evidence review have now closed AC34 by the stated versioned combination. Originalcase/phase receipts still say subcase-only; wholeAC closure is explicit in ac-review.json. Botholdrawruns remainunchanged.

Reviewed actual metrics: CSS1180×800 / PNG2360×1664; unique shell borderrows126/127, yOffset0, verticalchecksverified. ShellRGB255/255/255→32/39/34. PDFwhitefraction0.9948591183/ink7130, rawcanvasSHA8237bbbc49f8a9e3d18e555fc64b5b5410e547d5165a811df2a5794a7eb3d7b9 in both themes. HTMLwhitefraction0.9414252628/ink42222/blue2410/gray62048 identical, opaqueallow-scripts preserved. Systemappearance restorationtrue. Nativev5 functional evidence only, no69009formalbinary/performance equivalence.
