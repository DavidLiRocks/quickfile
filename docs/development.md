# Development and validation

## Toolchains

Use `.node-version`, npm's `packageManager` pin, and `rust-toolchain.toml`. Complete
macOS builds target Apple Silicon on macOS 13+. Rust and Xcode Command Line Tools
are necessary for native compilation, not for installing frontend dependencies.

```sh
npm ci
npm run setup:frontend
npm run dev
```

`setup:frontend` prepares PDF assets, diagram workers, and JavaScript license
notices. `npm ci` does not automatically run Cargo or compile the native app.
A complete release always re-collects JavaScript **and Rust** license notices.

### Windows 11 x64 desktop development

Use the pinned Node, npm and Rust versions with the x64 MSVC C++ tools, a
Windows SDK, and Microsoft Edge WebView2. Make Cargo available on PATH. Run
these commands from the workspace in PowerShell:

```powershell
npm ci
npm run setup:frontend
npm run check
npm run tauri -- dev
npm run tauri -- build --target x86_64-pc-windows-msvc --no-bundle -- --locked
npm run test:rust -- --target x86_64-pc-windows-msvc
```

The standalone executable is under `src-tauri/target/x86_64-pc-windows-msvc/release/`.
It uses its bundle identifier under Local AppData. For an isolated desktop
test, pass `--config` with a JSON override containing a unique `identifier`.
The x64 build collects Rust notices for its Tauri build target. When invoking
the license collector directly, use `node scripts/licenses.mjs --target <triple>`
to select a non-host target.

The Windows CI job builds the x64 NSIS installer and checks the offline asset
manifest. To archive the build from a clean, committed checkout with the same
installer command, run `.\scripts\windows-candidate.ps1`. The installer, SHA-256,
and source and payload receipt go under `artifacts/windows/`. Use the archived
installer for local acceptance. See the [Windows installation guide](specs/windows/installation.md).

## Maintained checks

```sh
npm run typecheck
npm run lint
npm run test:unit
npm run test:node
# All four:
npm run check
```

Vitest collects `tests/**/*.test.ts`. The separate Node runner discovers
`tests/**/*.test.mjs`, including audit tools and concurrency tests that Vitest does
not run. The legacy 0.2 audit tests use their explicit 0.2 capability fixture; they
do not treat the current 0.3 capability list as a historical artifact.

For browser tests:

```sh
npx playwright install chromium webkit
npm run test:preview-regressions
npm run test:quicklook
npm run test:experience
```

Browser WebKit is distinct from a real installed WKWebView. A passing component
fixture is not proof of macOS default handling, Quick Look dispatch, physical IME,
notarization, or installed performance. Keep those evidence scopes separate.

The native tests embed the frontend. On a fresh checkout, create `dist/` first.

```sh
npm run build:frontend
npm run test:rust
npm run tauri -- dev
```

The Rust runner creates and removes a private filesystem root for watch,
immutable-snapshot, and file-descriptor tests. A bare `cargo test` omits this
required isolation setup. The runner never launches the installed application.

Do not change global system settings, security policy, or another application's
processes as a shortcut for a test. Local test bundles and generated data must use
isolated identities and be removed after verification.

## Build and release

```sh
npm run build:frontend
npm run build
npm run build:quicklook
npm run assets:verify
npm run release
```

`build:frontend` omits the native license graph and is for frontend work.
On Apple Silicon, `release` runs the complete regression gate, builds the
application and Quick Look extension, checks offline assets and budgets, and
writes versioned artifacts, hashes, and receipts below `artifacts/`. To build a
local DMG, run `npm run tauri -- build --target aarch64-apple-darwin`.

The shell budget is measured from the real HTML entry and its static JavaScript
closure. Worker, diagram, and dynamic-feature assets are separately accounted for.
Performance comparison uses equivalent system WebKit rendering rather than
requiring the app to outperform the browser's own allocation behavior.

### Local signed builds

Use the signing variables below with release notes for the version being built.
For 0.4.3, set `QUICKFILE_UPDATE_NOTES_FILE=docs/specs/0.4.3/release-notes.md`.
Run `npm run release` for a local signed build without submitting the DMG to
Apple. Verify `SHA256SUMS` in the printed artifact directory. The generated
`latest.json` references the archive under the versioned release URL.
Publish the manifest, matching archive and signature together. Generate the
public DMG checksum after stapling the notarization ticket.

### Developer ID release for direct distribution

Set up signing and notarization once on the Mac that builds the release.

1. In Keychain Access, install the team's **Developer ID Application**
   certificate and its matching private key in the login keychain. Import the
   password-protected `.p12` from the team, or install the `.cer` issued for a
   CSR generated on this Mac.
   Check the identity with `security find-identity -v -p codesigning`. If the
   certificate chain is incomplete, install the intermediate listed in the
   certificate's issuer, such as Developer ID - G2, from [Apple PKI](https://www.apple.com/certificateauthority/).
2. Generate an app-specific password for an Apple Account on the developer team.
   Run the command below and enter that password at its secure prompt. The
   profile is stored in the keychain. [Apple password setup](https://support.apple.com/en-us/102654)

   ```sh
   xcrun notarytool store-credentials quickfile-notary \
     --apple-id 'your-apple-account@example.com' --team-id 'TEAM_ID'
   ```

For a release, export the certificate fingerprint from `security find-identity`,
the updater's public key and private key path, and the UTF-8 release notes path.
`QUICKFILE_NOTARY_PROFILE` selects a different keychain profile when needed.

```sh
export QUICKFILE_APPLE_SIGNING_IDENTITY='CERTIFICATE_SHA1_FINGERPRINT'
export QUICKFILE_UPDATE_PUBLIC_KEY="$(cat /path/to/updater.key.pub)"
export QUICKFILE_UPDATE_PRIVATE_KEY_PATH='/path/to/updater.key'
export QUICKFILE_UPDATE_NOTES_FILE='/path/to/release-notes.md'
npm run release:notarize
```

For an inline updater private key, set `QUICKFILE_UPDATE_PRIVATE_KEY` in place
of the file path. For an encrypted key, set `QUICKFILE_UPDATE_PRIVATE_KEY_PASSWORD`.
The release script maps the `QUICKFILE_` settings to Tauri's variables. It uses
`APPLE_SIGNING_IDENTITY` as a fallback for the certificate and `TAURI_SIGNING_*`
as a group when the QuickFile updater key settings are absent.

`npm run release:notarize` invokes `npm run release -- --notarize`. The release
checks the identity and keychain profile before building. It verifies
the Developer ID signatures on the Quick Look extension, app, and DMG, submits
the DMG to Apple, and waits for `Accepted`. The script attaches the ticket,
validates it with `stapler` and Gatekeeper, then calculates the final DMG checksum.
Find the distribution artifacts below `artifacts/`, with `SHA256SUMS` and the
submission ID and status in `build-receipt.json`.

For a failed submission, use the submission ID from the build log with
`xcrun notarytool log SUBMISSION_ID --keychain-profile quickfile-notary`, using
the selected profile name if it differs. The release command prints the build
log path when notarization fails.

## Repository contents

`src/` is product TypeScript/CSS, `src-tauri/` native Rust, `quicklook/` the system
preview extension, `scripts/` build and maintenance tools, and `tests/` maintained
unit/component/native fixtures. Versioned `m03-*` test folders are legacy grouping
names; their regression assertions remain maintained.

Generated assets, logs, profiling traces, candidate app bundles, and machine-local
snapshots are not source. Outputs belong in ignored `test-results/`, `.cache/`, or
`artifacts/`, not in documentation folders. Do not add personal absolute paths to
reusable scripts or publish private reports as bug attachments.

## Cleaning generated files

Run `npm run clean` after stopping development servers and test processes. It
removes reproducible repository outputs, including native build caches and local
validation logs. It preserves `node_modules`, final `artifacts/`, installed apps,
and all user sessions/settings/documents. System test-installation cleanup is a
separate, explicitly scoped operation, not part of this command.
