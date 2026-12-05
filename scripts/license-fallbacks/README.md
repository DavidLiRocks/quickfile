# Licenses omitted from published dependency archives

`scripts/licenses.mjs` reads these checked-in texts when a locked npm package or Rust crate does not contain its repository-level license. Builds do not fetch licenses over the network. An omitted text, version/integrity or source-commit mismatch, empty file, or SHA-256 mismatch fails the build.

Each manifest binds exact package names and versions to source commits, source URLs and text hashes. Cargo bindings must match the registry archive's `.cargo_vcs_info.json`. npm bindings must match `package-lock.json` integrity. Published package metadata supplies the npm `gitHead`; the canvas platform package shares the repository license at the corresponding parent release commit.

Canvas bindings cover every platform package in the lockfile, including Linux
and Intel macOS CI runners. Each uses its own archive integrity and the shared
license from the verified canvas release commit; no platform or version wildcard
is used. A missing package license still fails the build.

The Windows Cargo graph includes the WebView2 Rust bindings and the statically
linked WebView2 Loader. The Microsoft WebView2 SDK 1.0.3650.58 NuGet package
provides the loader license and notices. The manifest checks the x86, x64 and
ARM64 loader hashes against those SDK bytes as well as the notice text hashes.

The Viz wrapper's MIT license is supplemented with Graphviz 16.1.0's EPL-2.0 and Expat 2.8.5's license. The locked Viz backend provenance identifies the exact source archive SHA-256 values. Those archives were fetched for the preparation check, hash-verified, and their `COPYING` entries compared byte-for-byte with the checked-in texts. `npm/viz/backend-provenance.json` and `source-verification.json` record the binding. The archives themselves are not distributed here.

These supplements retain the upstream wording and copyright notices. They supplement package metadata, rather than changing a dependency's license. Updating dependencies requires checking the corresponding source and refreshing explicit bindings; no wildcard version fallback is used.
