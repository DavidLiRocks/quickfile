# Contributing to QuickFile

QuickFile targets macOS 13 or newer on Apple Silicon. Small fixes, regression
tests, accessibility improvements, and translations are welcome. Discuss major
features or architecture changes before sending a large pull request.

## Frontend development

Use the Node version in `.node-version` and the npm version in `package.json`.

```sh
npm ci
npm run setup:frontend
npm run dev
```

Installing dependencies does not require Rust or automatically build native
components. The frontend-only setup prepares local rendering assets and frontend
license notices. The desktop application and complete release build additionally
require the Rust toolchain in `rust-toolchain.toml` and Xcode Command Line Tools.

For UI changes, use the [design principles and decisions](docs/design-principles.md)
to weigh trade-offs. If a change needs an exception to a shared rule, document
why it helps the user, where it applies, and when to reconsider it.

## Checks

```sh
npm run check
npm run build:frontend
```

`test:unit` runs TypeScript/Vitest tests; `test:node` separately runs all maintained
Node `*.test.mjs` suites. Browser checks require
`npx playwright install chromium webkit`; native tests require macOS. See
[development documentation](docs/development.md) for the complete commands.

Do not replace a failing business assertion just to make a test pass. Keep
document ownership, draft/Undo history, save conflict handling, sandbox isolation,
and cancellation intact. Add a focused regression for behavior changes. A test
fixture that contains HTML, scripts, links, or commands is untrusted input.

## Pull requests

Describe the problem, resulting behavior, and checks you ran. Include screenshots
for visible UI changes. Keep unrelated refactors and generated files out of the
change. Do not commit `dist`, native build caches, application bundles, profiling
traces, local file paths, private reports, or test recordings.

By submitting your original contribution, you agree to license it under the
project's MIT license. Retain third-party notices and identify any new vendored
code or dependency license changes.
