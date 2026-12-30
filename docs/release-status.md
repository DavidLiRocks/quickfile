# QuickFile release status

## QuickFile 0.4.5 stable release on 30 December 2026

[QuickFile v0.4.5](https://github.com/DavidLiRocks/quickfile/releases/tag/v0.4.5) runs on Apple Silicon with macOS 13 or later.
The tag points to [`5113f20`](https://github.com/DavidLiRocks/quickfile/commit/5113f20e324a12c678586835e4f2657ac28bb27e), the merge of [PR #254](https://github.com/DavidLiRocks/quickfile/pull/254).
See the [release notes](specs/0.4.5/release-notes.md), [installation guide](installation.md)
and [release task #253](https://github.com/DavidLiRocks/quickfile/issues/253).

| Check | Result |
| --- | --- |
| Distribution | Apple accepted the Developer ID–signed DMG. The stapled ticket, app and Quick Look signatures, and Gatekeeper checks passed. The [DMG SHA-256](https://github.com/DavidLiRocks/quickfile/releases/download/v0.4.5/QuickFile_0.4.5_aarch64.dmg.sha256) is `deeda68220f45c8a1b233040ccab99779306423bea3eb677bfa5f46ab5a36e19`. |
| Stable channel | The public feed returned the [0.4.5 manifest](https://github.com/DavidLiRocks/quickfile/releases/download/v0.4.5/latest.json). All five downloads matched the local files byte for byte. The updater signature verified with the 0.4.4 public key and specified version 0.4.5. |
| Package contents | All 33 app files matched between the read-only DMG and signed update archive. The release build verified 384 offline assets. Initial JavaScript measured 204,156 bytes compressed against the 204,800-byte limit. |
| Local checks | Type checking, lint, 1,402 Vitest tests, 207 Node tests and 385 Rust tests passed. Eight Rust tests were ignored. Quick Look, document preview and all eight original-document scenarios passed. |
| Browser checks | Chromium and WebKit passed 276 reader and editor checks, 36 quit and recovery checks, 38 PDF checks, 60 Markdown checks, 20 recent file checks, 18 search checks and 30 HTML checks. Two optional external sample checks were skipped. |
| CI | The [release PR](https://github.com/DavidLiRocks/quickfile/actions/runs/52653610723) passed on Linux, macOS and Windows. Its file tree matches the release tag. See the [main](https://github.com/DavidLiRocks/quickfile/actions/runs/52655774305) and [tag](https://github.com/DavidLiRocks/quickfile/actions/runs/52656873205) runs for the merge commit. |

One Chromium test ran while the production build was regenerating the HTML
preview script. Vite reported the missing file. The full HTML suite passed
on rerun after the build finished, with no source changes.

Package checks used an isolated copy. They did not replace an installed app,
run a live upgrade or exercise Finder and system Quick Look dispatch.

## QuickFile 0.4.4 stable release on 25 December 2026

[QuickFile v0.4.4](https://github.com/DavidLiRocks/quickfile/releases/tag/v0.4.4) runs on Apple Silicon with macOS 13 or later.
The tag points to [`7d746a1`](https://github.com/DavidLiRocks/quickfile/commit/7d746a16eb7a6f76c84fc8ea16ae88fea6637554), the merge of [PR #227](https://github.com/DavidLiRocks/quickfile/pull/227),
and includes [interactive HTML printing](https://github.com/DavidLiRocks/quickfile/pull/225).
See the [release notes](specs/0.4.4/release-notes.md), [installation guide](installation.md)
and [release task #226](https://github.com/DavidLiRocks/quickfile/issues/226).

| Check | Result |
| --- | --- |
| Distribution | Apple accepted the Developer ID–signed DMG. The stapled ticket, app and Quick Look signatures, and Gatekeeper assessments passed. The [DMG SHA-256](https://github.com/DavidLiRocks/quickfile/releases/download/v0.4.4/QuickFile_0.4.4_aarch64.dmg.sha256) is `614fe93f9b4496b6ba912816547652f26057d8d68033963c0e739cbebab49e28`. |
| Stable channel | The public feed returned the [0.4.4 manifest](https://github.com/DavidLiRocks/quickfile/releases/download/v0.4.4/latest.json). All five public downloads matched the local distribution files byte for byte. The signed update archive verified against the same public key as 0.4.3 and the signature specifies 0.4.4. |
| Package contents | All 33 application files matched between the read-only DMG and the signed update archive. The build verified 383 offline assets. The initial JavaScript bundle measured 202,507 bytes compressed against the 204,800-byte limit. |
| Local checks | Type checking and lint passed. 1,319 Vitest, 193 Node and 377 Rust tests passed, with eight Rust tests ignored. Quick Look, document preview and all eight original-document browser scenarios passed. |
| Browser checks | Chromium and WebKit passed 236 reader and sharing checks, 28 PDF checks and 56 HTML checks including print requests and MathML. Two optional external sample checks were skipped. |
| CI | The [release PR](https://github.com/DavidLiRocks/quickfile/actions/runs/51701836049) passed on Linux, macOS and Windows. Its file tree matches the [release tag](https://github.com/DavidLiRocks/quickfile/actions/runs/51704254090). |

During additional WebKit checks, one Markdown copy test timed out on Select All.
The development server also logged intermittent ResizeObserver warnings.
All ten isolated repeats and six runs against the built fixture passed.

Package verification used an isolated copy. It did not replace an installed app,
run a live upgrade, submit a print job or test system Quick Look dispatch or message delivery.

## QuickFile 0.4.3 stable release on 21 December 2026

[QuickFile v0.4.3](https://github.com/DavidLiRocks/quickfile/releases/tag/v0.4.3) targets macOS 13 or later on
Apple Silicon. The tag points to [`63ee608`](https://github.com/DavidLiRocks/quickfile/commit/63ee608f2baff8df3de7dffb523c354a91090229), the merge of
[PR #200](https://github.com/DavidLiRocks/quickfile/pull/200). See the [release notes](specs/0.4.3/release-notes.md),
[installation guide](installation.md) and [release task #198](https://github.com/DavidLiRocks/quickfile/issues/198).

| Check | Result |
| --- | --- |
| Distribution | Apple accepted the Developer ID–signed DMG. The stapled ticket, app and Quick Look signatures, and Gatekeeper assessments passed. The [DMG SHA-256](https://github.com/DavidLiRocks/quickfile/releases/download/v0.4.3/QuickFile_0.4.3_aarch64.dmg.sha256) is `d8e734abfb3948d974da746a12d7c1f420f91100219d7d6d0720b6c970f2b9fa`. |
| Stable channel | The public feed returned the [0.4.3 manifest](https://github.com/DavidLiRocks/quickfile/releases/download/v0.4.3/latest.json). GitHub reported matching sizes and SHA-256 digests for all five assets. The updater signature binds the archive to 0.4.3 and verifies with the same public key as 0.4.2. |
| Package contents | All 33 app files matched between the read-only DMG and the signed update archive. The release build verified 383 offline assets. Initial JavaScript measured 203,752 bytes compressed against the 204,800-byte limit. |
| Local checks | Type checking and lint passed. 1,308 Vitest, 193 Node and 397 Rust tests passed, with 14 Rust tests ignored. Quick Look, document previews and all eight original-document browser scenarios passed. |
| Browser checks | Chromium and WebKit passed 110 reader and sharing checks on rerun, 18 sidebar reopen checks, 8 interactive HTML checks and 36 settings and update checks. |
| CI | The [release PR](https://github.com/DavidLiRocks/quickfile/actions/runs/50797721167) passed on Linux, macOS and Windows after a macOS retry. Its tested file tree matches the release tag. See the [main](https://github.com/DavidLiRocks/quickfile/actions/runs/50801676085) and [tag](https://github.com/DavidLiRocks/quickfile/actions/runs/50803118430) runs for the merge commit. |

All eight legacy `sidebar-visibility.spec.ts` cases failed at the same assertions
on the release branch and its base `6d2f0c2`. They expect the previous outline
panel, empty state or overlay. All 26 current floating-outline checks passed.

Package verification used an isolated copy. It did not replace an installed app,
exercise a live upgrade, or retest Finder, system Quick Look dispatch or message delivery.

## QuickFile 0.4.2 stable release on 17 December 2026

[QuickFile v0.4.2](https://github.com/DavidLiRocks/quickfile/releases/tag/v0.4.2) targets macOS 13 or later on
Apple Silicon. The tag points to [`47d0f92`](https://github.com/DavidLiRocks/quickfile/commit/47d0f928ce00f28d087d0833d33dd3ae62b5f381), the merge of
[PR #173](https://github.com/DavidLiRocks/quickfile/pull/173). See the [release notes](specs/0.4.2/release-notes.md),
[installation guide](installation.md) and [release task #171](https://github.com/DavidLiRocks/quickfile/issues/171).

| Check | Result |
| --- | --- |
| Distribution | Apple accepted the Developer ID–signed DMG. The stapled ticket, application and Quick Look signatures, and Gatekeeper assessments passed. The [DMG SHA-256](https://github.com/DavidLiRocks/quickfile/releases/download/v0.4.2/QuickFile_0.4.2_aarch64.dmg.sha256) is `e3cb09b558ab56a12220cea8217c412f9b20b9aaf730d1acd2615a8c3f17c373`. |
| Stable channel | The public stable feed returned the [0.4.2 manifest](https://github.com/DavidLiRocks/quickfile/releases/download/v0.4.2/latest.json). All five downloaded macOS assets matched the release files. The updater signature verified against the same public key as 0.4.1 and bound the archive to 0.4.2. |
| Package contents | The read-only DMG and signed update archive matched across 33 application files. The release build verified 375 offline assets. The initial JavaScript bundle measured 203,631 bytes compressed against the 204,800-byte limit. |
| Local tests | Type checking and lint passed. 1,249 Vitest, 190 Node and 372 Rust tests passed, with 14 Rust tests ignored. Across Chromium and WebKit, 84 reader and sharing tests, 8 sidebar tests and 34 update and exit checks passed. The release build passed Quick Look, document preview and all eight original-document browser scenarios. |
| [Release tag CI](https://github.com/DavidLiRocks/quickfile/actions/runs/50040219442) | The [release PR checks](https://github.com/DavidLiRocks/quickfile/actions/runs/50038306093) passed on Linux, macOS and Windows. The tag and tested PR head have identical file trees. Follow the tag run for platform results on the merge commit. |

The package checks used an isolated copy. They did not replace a user's app,
exercise a live upgrade, or retest Finder, system Quick Look dispatch or message
delivery. The Windows x64 installer on [v0.4.1](https://github.com/DavidLiRocks/quickfile/releases/tag/v0.4.1)
was added separately. The [Windows validation record](specs/windows/validation.md)
covers an earlier candidate. Windows installer acceptance is separate from CI.

## QuickFile 0.4.1 stable release on 14 December 2026

[QuickFile v0.4.1](https://github.com/DavidLiRocks/quickfile/releases/tag/v0.4.1)
ships for macOS 13+ on Apple Silicon from commit [`a0559c4`](https://github.com/DavidLiRocks/quickfile/commit/a0559c450e736401c343c7b0a94b7dfd2e36cce3).
It adds document history, file navigation and an opt-in [Share with (Beta)](specs/0.4.1/README.md).
The feature starts off for new installations and upgrades. See the
[release notes](specs/0.4.1/release-notes.md) for all changes.

| Check | Result |
| --- | --- |
| Distribution | Apple accepted the signed DMG. The stapled ticket and Gatekeeper assessments passed. The [DMG SHA-256](https://github.com/DavidLiRocks/quickfile/releases/download/v0.4.1/QuickFile_0.4.1_aarch64.dmg.sha256) is `c1e9bf6e81c9200e514fa61275e7c9cc63349f287af0af621ac2533d010a133f`. |
| Stable channel | The [0.4.1 manifest](https://github.com/DavidLiRocks/quickfile/releases/download/v0.4.1/latest.json) returned 0.4.1 at release. The five macOS assets matched the distribution files. The version-bound updater signature verified, and all 33 app files matched between the DMG and the update archive. |
| [Outline alignment #151](https://github.com/DavidLiRocks/quickfile/issues/151) | WebKit and Chromium showed a 0px difference in both title bar layouts at 800px and 1180px. |
| [Release tag CI](https://github.com/DavidLiRocks/quickfile/actions/runs/49305267129) | The frontend, macOS and Windows jobs passed on the tagged commit. |
| Local regression tests | All 74 targeted browser tests passed. The wider editor suite passed 250 of 288 tests. All 38 failures also reproduced on the earlier branch at `93362af` and involve UI labels, reading navigation or exit handling. |

The installed-system acceptance runs below apply to 0.4.0 only.

## QuickFile 0.4.0 status on 9 December 2026

| Source or build | Status |
| --- | --- |
| Download | [v0.4.0](https://github.com/DavidLiRocks/quickfile/releases/tag/v0.4.0) shipped for macOS 13+ on Apple Silicon. Apple notarized the Developer ID signed DMG. The release includes the DMG checksum and signed updater assets. |
| Update channel at release | The [0.4.0 manifest](https://github.com/DavidLiRocks/quickfile/releases/download/v0.4.0/latest.json), archive, version-bound updater signature and DMG matched the verified release candidate at `5622f5e`. [Release task #17](https://github.com/DavidLiRocks/quickfile/issues/17) |
| Same-package acceptance | The notarized candidate passed 0.3.1 migration, Finder, both Markdown Quick Look cases, system Simplified Pinyin and 180 measured search runs on isolated macOS 15.8.2 guests. [Acceptance run](https://github.com/DavidLiRocks/quickfile/actions/runs/48214107012) |
| Earlier releases | [v0.3.1](https://github.com/DavidLiRocks/quickfile/releases/tag/v0.3.1) remains available for download. [0.4.0 Alpha](https://github.com/DavidLiRocks/quickfile/releases/tag/0.4.0-preview) and [Beta](https://github.com/DavidLiRocks/quickfile/releases/tag/v0.4.0-beta) are prereleases. |

The [0.4.0 specification](specs/0.4.0/README.md) describes that stable release.
Build-specific results for the updater, Finder, Quick Look, search, and later
fixes are recorded under [integration evidence](0.4/implementation/08-integration-evidence.md).
The legacy preview preflight issue [#46](https://github.com/DavidLiRocks/quickfile/issues/46)
closed on 10 December after [PR #72](https://github.com/DavidLiRocks/quickfile/pull/72).

The following records apply to earlier 0.3.0 development builds.

## QuickFile 0.3 development build status (historical)

Validated locally on macOS Apple Silicon on 4 December 2026. This is an ad-hoc
signed development build; Developer ID notarization and public distribution have
not been performed.

## Delivered changes

- The import status bar, its layout inset, and its exclusive translations are removed.
  Import retirement, cancellation during close, and existing failure feedback remain.
- Installation configures `.md`, `.markdown`, and `.pdf` default opening through
  the supported asynchronous `NSWorkspace` API. Both callbacks and all three
  types' viewer/editor/all handlers resolved to `/Applications/QuickFile.app`.
  A separate fresh process confirmed those results.
- The installed Markdown/PDF Quick Look extension is registered and enabled.
  The earlier maintenance system requests for `.md` and `.markdown` reached QuickFile
  provider and committed their bodies. **The PDF request used the system's built-in
  preview path; QuickFile PDF provider dispatch was not observed.** This artwork
  package was checked for resource bytes, signatures and registration; system
  preview dispatch was not retested. Declaring and
  enabling an extension cannot guarantee macOS will select it.
- Original source is MIT licensed, with third-party licenses retained. Bilingual
  entry documentation, contribution/security guidance, CI, and maintained check
  commands are present.

## Checks actually performed

| Scope | Result |
| --- | --- |
| Complete TypeScript typecheck and lint | Passed |
| TypeScript unit tests | 1,073 passed |
| Node test suites, including installer fault tests | 139 passed |
| Final native Rust tests with private filesystem fixtures | 211 passed |
| Original document release regression gate | 8 browser scenarios and 40 module tests passed |
| Built Quick Look renderer | Chromium/WebKit checks passed |
| PDFKit component | Bookmarks, read-only actions, cancellation/reentry, layout and disposal passed |
| Full release build, offline resource hashes and size gates | Passed; 276 offline assets |
| Actual installer/default-open/readback | Passed; main window was not launched |

Three review findings were fixed and independently rechecked: close no longer
waits for an uncooperative reader; failed final installation verification restores
the previous app; timed-out default requests cannot later begin an unissued
system operation. A request already issued to macOS has no cancellation API and
may still complete after timeout, so that condition is reported explicitly.

The earlier branded build source fingerprint was
`74283903026c02fdf1b6cf2b76c240b87bddd5c43c7d40f625e15118c76b51fe`.
That earlier DMG SHA-256 was
`3f74bf27dc012e8267dba6e6a24955781276f047b2c27bb1b2a3e99a31854ee9`.
The newest final DMG and small receipts are retained under `artifacts/0.3.0/`;
the earlier package is archived outside the checkout.
Shell gzip size is 201,979 bytes; the DMG is 17,234,753 bytes.

## Remaining boundaries

Successful previews handled by QuickFile now enter a bounded extension-container
inbox without launching the main app. A running app updates its list automatically;
a closed app merges records after restoration at next launch. Installed checks
confirmed both paths, unchanged active document/group/view state, and acknowledged
inbox removal. See [preview history](preview-history.md) for bounds and durability
limits. The original-file Quick Look requests that did not complete a body remain
failed/unverified; they were not treated as successful history captures.

PDF support is implemented and component tested, but the system currently chooses
its built-in PDF preview. No private selection, competing-provider disabling, or
security-policy change was used to force dispatch.
Physical keyboard/IME, complete installed performance acceptance, and notarized
distribution are not inferred from component tests or historical measurements.

Historical evidence and this maintenance run's raw records are archived outside
the checkout. See [cleanup](cleanup.md). Formal QuickFile and legacy user data
were preserved; the protected session/settings/draft files remained byte-identical.

## Brand artwork update

The supplied brand artwork is now integrated into the application's native icon
inputs, Quick Look icon resources, sidebar/empty state, favicon and documentation.
The branded build has been repackaged and installed at `/Applications/QuickFile.app`.
Application and extension icon bytes match the supplied artwork derivatives; macOS
system icon readback shows the new image. Signature, installer and existing file
association checks passed, and the 12 protected user-data files stayed unchanged.
See [the brand guide](branding.md) for artwork and regeneration details.

## Preview-history update — 4 December 2026

The installed update is built from source fingerprint
`cca683ae33fd0289ab5ff5a6f556fb2827d93df8e201562dfe397010fbbb65fc`.
Its DMG SHA-256 is
`c752118a7984e2df7e2618be01c3ad83c89038d2f3692b2131721198c95af067`.
The previous artwork build's fingerprint and measurements above are historical.
The new release passed the original-document gate (8 browser scenarios and
40 modules), all 283 offline hashes, shell budget 202,727 / 204,800 bytes and DMG
budget (17,268,543 bytes). Complete checks passed: 1,084 TypeScript unit tests,
139 Node tests, full typecheck/lint and 219 isolated Rust tests. The Swift history
filesystem component and PDFKit lifecycle regression passed separately.

Actual installed extension requests for the preview-history guide and Chinese
README produced successful body and durable-inbox logs. With the main app stopped,
the first new record survived without modifying session bytes; normal launch then
merged it. While the same installed main process remained running, the second
record automatically joined the list. The previous active ID, group/order values
and persisted view state were unchanged; both records were acknowledged and removed.
The two real documentation files remain readable entries; no test session was
injected or rewritten. A utility write's local component sample was about 4 ms,
not a first-screen performance benchmark or zero-overhead claim.

Two ChatKit system-preview attempts did not reach body completion during their
bounded window. A separate existing-file preview was observed, but was not
attributed to those attempts. These prefixes remain in the archived raw evidence;
no successful capture or new PDF-provider dispatch is inferred from them. The
new history work starts after body commit, so a failed/incomplete preview does not
produce a new history event. No cause is asserted for those preview failures.


## Markdown preview registration repair — 4 December 2026

After the user reported previews falling back following installation, the actual
installed binaries still matched `cca683ae33fd`, and the strict nested signature
check passed. The system provider query returned `no matches`. Re-registering
only the exact installed QuickFile extension restored a `+` record at the
correct path. No new build, default-open setter, other-provider modification or
system-wide cache reset was needed. The precise cause of the lost record has
not been established from this observation.

Separate ordinary system requests for `.md` and `.markdown` then reached the
installed QuickFile extension, logged committed Markdown bodies, and persisted
the expected preview records. Probe-only records/files were removed after
capturing evidence; main-app session bytes remained unchanged. This is a new
Markdown dispatch check, not evidence of PDF dispatch or a guarantee that every
future drag replacement will preserve registration. The recovery steps and the
first-launch marker limitation are now explicit in the installation guide.
