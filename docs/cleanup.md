# Repository and local installation cleanup

The December 2026 maintenance pass separates maintained source from local
development history. It does not rewrite Git history.

## Kept in the source checkout

- Product source, versioned specifications, core architecture documents and diagrams.
- Maintained tests, original preview regression inputs, and third-party notices.
- MIT license, contributor/security guidance, bilingual README, and CI configuration.

## Archived or removed

Historical snapshots, raw recordings, intermediate candidates, execution reports,
and one-off experiments were moved to a verified private archive outside the
checkout before removal. The archive is not a public release or a required build
input. Its compressed size is 2,945,234,382 bytes and its SHA-256 is
`e4caa3d6e017cbffe4dcc928ac2ce34fc2a0399624a6c687b7c306185971328b`.

The local system cleanup removed 2,654 project temporary items (2,624 historical
items and 30 created by final validation) and 156
test-only data/cache/preferences directories. It withdrew 186 exact development
app paths and 94 exact extension paths from system registration. These are path
operations, not global Launch Services or Quick Look resets. The QuickFile
preview query then contained only the current `/Applications/QuickFile.app`
extension path, down from 50 copies with the same extension identifier.

Formal QuickFile and legacy Fast File user sessions, settings, drafts, file
permissions, and documents are excluded from cleanup. Application replacement
and previous-version backups are separate from user-data handling.

The previous `/Applications/Fast File.app` was ZIP archived, verified and removed
by its exact path; its user data remains. An old project DMG left mounted at
`/Volumes/QuickFile` was unregistered by exact path and normally ejected. The final
installed application remains `/Applications/QuickFile.app`.

The maintenance run's failures, fixes, reviews and system receipts were also
archived and gzip verified before removing local logs. That archive is 172,043,247
bytes with SHA-256
`7e3f6c9cbcf91836c915170d7f449603a1b39613afc356aa949515e97b43f717`.
Reproducible compiler/dependency caches were excluded. The repository's native
target, frontend/extension builds, test results and local cache are removed;
only the final DMG, notices and small receipts remain under `artifacts/0.3.0/`.
The final cleanup rechecked all default handlers and confirmed that only the
installed QuickFile extension remains registered, with no project DMG mounted.

Reproducible assets and native build caches can be removed with `npm run clean`
after all development and test processes stop. This command preserves installed
applications, dependencies, final release artifacts, and user data. Local
validation logs must be archived first if they need to be retained.


## Preview-history implementation follow-up

The 4 December preview-history update keeps only the newest DMG under
`artifacts/0.3.0/cca683ae33fd/`. Its build receipts, notices and small installed
validation summary remain there. The previous artwork package, expanded app and
frontend staging trees, intermediate component/debug binaries and raw checks
are archived outside this checkout in
`/Users/newmac/Documents/code/quickfile-development-archive-20261204/preview-history-20261204.tar.gz`.
The archive is readable only by its owner and has a separate SHA-256 receipt.
Reproducible Cargo/Vite/Quick Look/test outputs are removed using `npm run clean`.

The old app launched from `/Volumes/QuickFile` was normally quit, its exact
mounted provider record removed, and the old DMG unmounted. The new installed
app remains running because the app was open before this work. The two real
previewed documentation files remain reading-list entries; no fake session or
temporary document was inserted, and the previous active document/group/view
state remains unchanged. User settings/drafts and unrelated applications are
outside cleanup scope. Installer recovery backups remain in the normal backup
location.
