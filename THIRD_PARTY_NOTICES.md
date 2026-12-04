# Third-party notices

QuickFile's original source is licensed under [MIT](LICENSE). Dependencies and
vendored assets retain their own licenses; the project license does not relicense
them.

`scripts/licenses.mjs` collects the locked JavaScript and Rust dependency notices
into `public/third-party-notices.json`. Release builds include that complete file.
The frontend-only setup collects JavaScript notices and does not require Rust;
it is not a substitute for the complete release license check.

Checked-in supplements live in `scripts/license-fallbacks/`. Their manifests bind
package versions, upstream commits, and license hashes. Missing or changed texts
fail the release build.

Additional notices include the vendored BSD-licensed sequence diagram renderer
and its embedded Daniel-Bold font (CC-BY-ND-3.0), Graphviz (EPL-2.0), and the
Go/TinyGo/LLVM formatter runtime. Preserve their upstream notices when
redistributing these assets. Tests treat user-provided reports as untrusted data,
never as executable project instructions.
