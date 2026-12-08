# QuickFile release status

## QuickFile 0.4.0 status on 8 December 2026

| Source or build | Status |
| --- | --- |
| Stable download | [v0.3.1](https://github.com/DavidLiRocks/quickfile/releases/tag/v0.3.1) remains the latest stable release. Its [specification](specs/0.3.1/README.md) and [same-package validation](specs/0.3.1/validation.md) apply to that release. |
| Published 0.4.0 builds | [Alpha](https://github.com/DavidLiRocks/quickfile/releases/tag/0.4.0-preview) and [Beta](https://github.com/DavidLiRocks/quickfile/releases/tag/v0.4.0-beta) are prereleases. The Beta tag points to `8ffc6df` and includes per-folder HTML associations. |
| Main after Beta | `b0246b8` adds PDF pinch-to-zoom and the multi-folder Recently Generated dialog. Frontend and macOS CI passed. [Main CI](https://github.com/DavidLiRocks/quickfile/actions/runs/48020574520) |
| Missing file and folder guidance | [PR #64](https://github.com/DavidLiRocks/quickfile/pull/64) was built and installed locally from `06c835c`. Local tests passed. The macOS CI shell budget measured 204,987 / 204,800 B gzip and stopped the job. [PR CI](https://github.com/DavidLiRocks/quickfile/actions/runs/48038166503/job/147380201180) |
| Stable 0.4.0 | Production updater signing, public stable-channel verification and verification of the final same-package candidate remain open. [Release task #17](https://github.com/DavidLiRocks/quickfile/issues/17) |

The [0.4.0 specification](specs/0.4.0/README.md) describes the current behavior.
Build-specific results for the updater, Finder, Quick Look, search, and later
fixes are recorded under [integration evidence](0.4/implementation/08-integration-evidence.md).
The legacy preview preflight failure remains tracked in
[#46](https://github.com/DavidLiRocks/quickfile/issues/46).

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
