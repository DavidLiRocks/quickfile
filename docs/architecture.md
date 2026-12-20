# Architecture

QuickFile separates the desktop shell, editing state, untrusted document
rendering, and native filesystem ownership.

```mermaid
flowchart LR
  OS[Finder / system open] --> Native[Native registration and bounded file IO]
  Native --> Controller[Application coordinators]
  Controller --> Store[Document list / session]
  Controller --> Editor[BufferStore / CodeMirror / explicit save]
  Controller --> Host[Preview lifecycle and resource scopes]
  Host --> Workers[Markdown / HTML / code / PDF workers]
  Workers --> Surface[Isolated rendered surface]
  Native --> Save[Atomic save / conflict checks]
  QL[Quick Look extension] --> Read[Read-only granted file]
  Read --> QLView[Markdown WebKit / PDFKit]
```

- The main webview receives capability-scoped operations. Document HTML and
  diagrams do not get the native command API.
- Registration owner, baseline, revision, and cancellation guards keep stale work
  from publishing over a newer document or releasing a newer owner.
- BufferStore owns text, draft state, selection, and Undo history. Preview adapters
  own only their run's DOM, workers, and resource leases. Source editors are
  created on demand.
- A file watcher is active only for the current document. Saves use native atomic
  writes and version/conflict checks.
- [Share with (Beta)](specs/0.4.1/README.md) uses one window-level preference
  store. Confirmed opt-in mounts the toolbar and selection controls. Opt-out
  removes them and stops static HTML selection events. The native service
  checks the preference under the settings lock before dispatch. Agent tasks
  use file copies and the normal save and version-history checks for results.
  The [macOS file handoffs](specs/0.4.2/README.md) give WeChat, Feishu and
  Teams a copy of the saved file. The recipient and send action stay in the
  receiving application.
- The native history service records PDF snapshots when the reader opens a
  file or accepts an external change. Older snapshots are read-only. Returning
  to the current version reads the original PDF again.
- The main application coordinator persists the session, including both **Pinned** and **Recently opened**.
  A preview extension must not write that session file independently.
- Quick Look is a separate read-only sandboxed process. File association setup
  belongs to native installation/initial application setup, not document scripts.

See the [0.3 specification](specs/0.3/README.md) for detailed behavior and the
[preview-history assessment](preview-history.md) for the shared-storage boundary.
