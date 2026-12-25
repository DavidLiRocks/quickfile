# 06 · Validation and release

## Automated coverage

Use the [product acceptance cases](../../specs/0.5.0/acceptance.md) as the checklist for [#87](https://github.com/DavidLiRocks/quickfile/issues/87). The matrix below identifies where to start. A browser fixture cannot establish support in an installed messaging app.

| Acceptance | Regression coverage |
| --- | --- |
| AC050-01 | [Settings](../../../tests/m05-share/share-preferences.test.ts), [native migration](../../../src-tauri/src/settings/share_preferences_tests.rs), [title bar and selection](../../../tests/product-editing/share.spec.ts), [HTML](../../../tests/product-editing/html-scripts.spec.ts) |
| AC050-02 | [Saved bytes and broker ownership](../../../src-tauri/src/share/tests.rs), dirty warnings, file switching and empty draft in the title-bar suite |
| AC050-03 | [Discovery](../../../src-tauri/src/share_discovery/tests.rs), [menu state](../../../tests/share/menu-discovery.test.ts), signed client checks and stale responses |
| AC050-04 | [File handoff](../../../src-tauri/src/share/tests/message.rs), [WeChat](../../../tests/share/wechat.test.ts), title-bar suite and [installed client evidence](message-handoff-evidence.md) |
| AC050-07 | Rust plan, duplicate, timeout and preference race cases, browser cancellation, retry, quit and status recovery |
| AC050-08 | [Shared negative fixtures](../../../tests/fixtures/v05/share-handoff.json), [wire validation](../../../tests/share/handoff.test.ts), [HTML protocol](../../../tests/html/protocol.test.ts), native main-window checks and permission review |
| AC050-10, 11 | Native archive, authorization, PDF snapshot and conflict tests, [history UI](../../../tests/product-editing/document-history.spec.ts), manual restore with sharing both on and off |

Run from the repository root after the [development setup](../../development.md).

```sh
npm run check
npm run build:frontend
npm run test:rust
npx playwright test --config tests/product-editing/playwright.config.ts \
  share.spec.ts document-history.spec.ts html-scripts.spec.ts product.spec.ts
QF_SETTINGS_RESULTS="$PWD/.cache/settings-exit" node tests/m03-5/run-settings-exit-built.mjs
```

Exercise Chromium and WebKit. Include keyboard focus, fullscreen, heading and menu translations, an RTL locale, scaling, dirty editor input, Undo and switching files. Confirm that startup does not scan external programs while sharing is off. Compare the packaged app's startup and reader behavior with its release baseline.

## Installed candidate

1. Record commit, build, package digest, OS, architecture, account type, signed client version, distribution and any policy restrictions. Run [the installation probes](target-probe-evidence.md) appropriate to that machine.
2. Test a clean profile and upgrades with sharing on and off. Check a removed shortcut, the single switch, restart, write failures and immediate opt-out.
3. Use a synthetic file with a known digest. Exercise every advertised route from the title bar twice, with and without selected text. Check saved bytes, filename, no selection capture, cancellation, retry, late reads and cleanup. Verify source and history remain unchanged.
4. Keep separate observations for discovery, local handoff, attachment in a chat, cancellation, send receipt and actual receipt by an authorized test recipient. Record the highest observed step for each route. Mark unverified versions and account types explicitly.
5. Revisit [Teams #168](https://github.com/DavidLiRocks/quickfile/issues/168) and [handoff #85](https://github.com/DavidLiRocks/quickfile/issues/85) before finalizing [the client matrix](04-platform-adapters.md). Keep unsupported clients disabled. Test platform packaging independently of messaging support.

## Release decision

[The delivery plan](05-delivery-plan.md) separates integration, installed verification and release. Attach the test results and known limitations to the corresponding issue. Reconcile the supported matrix, in-app guidance, specification and release notes against the same candidate. Record any deferred route and why. Omit all retired actions from the release checklist.
