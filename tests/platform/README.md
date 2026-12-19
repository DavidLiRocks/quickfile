# Platform checks

`node tests/platform/metadata.mjs` checks the two QL content types, user-selected association policy, unchanged sandbox and 14 shared native PDF label catalogs. `bash -n scripts/install-macos.sh` only parses the installer; it does not install or set defaults.

`npm run test:rust -- platform_associations` runs the type grouping, private history,
callback state and dispatch-permit tests with a synthetic handler catalog. The
optional `npm run test:rust -- probe_current_types -- --ignored --nocapture` command
reads a local macOS catalog and reports UTTypes, default availability, agreement,
and candidate counts. It omits app names and paths.

`PDFPreviewTests.swift` compiles with `quicklook/PreviewViewController.swift` and the AppKit/Quartz/WebKit/PDFKit frameworks, module name `QuickFileQuickLook`, target `arm64-apple-macosx13.0`. In a separately authorized native window, run the resulting executable with one new output JSON path in an owned temporary directory. It creates/removes only `platform-owned-preview.pdf` beside that output. Checks cover PDF parsing/bookmarks/read-only permissions, internal action policy, invalid bytes, cancellation reentry A→B, compact/full layout, rail sampling, simulated hover, keyboard navigation, page tracking, dismissal and repeated disposal. This component probe does not prove system provider selection, sandbox grants or physical Finder interaction.

`node --test tests/platform/installer.test.mjs` executes a private installer copy with
test-owned directories and macOS API shims. It checks fresh and upgrade defaults,
recovery, Quick Look registration and election, ambiguous or missing provider
records, and package metadata. The fixture executable logs and changes simulated
defaults if invoked, so the tests catch an accidental app launch or legacy setter.
Real Finder consent and provider dispatch require an isolated macOS GUI user.
