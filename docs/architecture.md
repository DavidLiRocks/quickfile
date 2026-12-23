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
- [Share with (Beta)](specs/0.5.0/requirements.md#title-bar-and-opt-in) uses
  one window-level preference store. Confirmed opt-in mounts a title-bar
  control. Opt-out removes it immediately. Selections stay in the reader.
  The [native service](0.5/implementation/03-contracts-and-handoff.md)
  checks the preference under the settings lock before dispatch. Verified
  macOS routes hand a saved copy to WeChat, Feishu or Teams. The receiving
  app owns recipient selection and sending. Sharing leaves the source file
  and version history unchanged.
- The native history service records PDF snapshots when the reader opens a
  file or accepts an external change. Older snapshots are read-only. Returning
  to the current version reads the original PDF again.
- The main application coordinator persists the session, including both **Pinned** and **Recently opened**.
  A preview extension must not write that session file independently.
- Quick Look is a separate read-only sandboxed process. File association setup
  belongs to native installation/initial application setup, not document scripts.

See the [0.3 specification](specs/0.3/README.md) for detailed behavior and the
[preview-history assessment](preview-history.md) for the shared-storage boundary.
