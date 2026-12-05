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

Native validation:

```sh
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
On Apple Silicon, `release` runs the complete regression gate, builds the application and extension,
checks offline assets and budgets, and writes versioned artifacts, hashes, and
receipts below `artifacts/`. It does not by itself perform Developer ID signing or
notarization. Public release notes must state the actual distribution status.

The shell budget is measured from the real HTML entry and its static JavaScript
closure. Worker, diagram, and dynamic-feature assets are separately accounted for.
Performance comparison uses equivalent system WebKit rendering rather than
requiring the app to outperform the browser's own allocation behavior.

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
