# 07 · Document history

**F050-05** covers saves, text restore and read-only PDF history. A file's history belongs to its registered path and survives disabling sharing. Sharing a file reads a separate attachment snapshot and never calls a save operation.

## Storage and access

```text
<AppData>/.history/<canonical-source-path-uuid>/
  1/1.bytes
  1/metadata.json
  2/2.bytes
  2/metadata.json
```

Derive a stable UUID from the authorized normalized path using platform path semantics. A same-path atomic replacement retains history. Different paths remain separate. Keep the directory private and store original bytes, increasing version numbers, UTC millisecond timestamps and operation metadata. A UUID alone grants no access.

| Command | Request and behavior |
| --- | --- |
| `list_document_history` | Check `documentId` and `registrationId`. Return version number, save time and byte length. |
| `read_document_history` | Also require `version`. Validate the archived bytes using the native text rules and return text. |
| `begin_document_read` | A PDF history read adds `history: {registrationId, version}` to the document and generation. Verify length and digest. Reuse chunked reads and release without replacing the source watch baseline. |

All reads require the main window and a current registration. The client cannot supply a history path.

## Save order

```mermaid
flowchart TD
    Save[Manual save or explicit save after restore] --> Verify[Check registration, permissions and baseline]
    Verify --> Changed{Disk bytes would change?}
    Changed -->|No| Unchanged[Keep current version]
    Changed -->|Yes| Archive[Durably archive previous disk bytes]
    Archive -->|Failure| Stop[Preserve source and report failure]
    Archive -->|Success| Publish[Recheck source and publish atomically]
    Publish -->|Success| Refresh[Update active baseline and preview]
    Publish -->|Conflict or unknown| Recover[Resolve conflict or query original save]
```

At the broker's `commit_transaction` boundary, validate before archiving. Write and sync a temporary archive, publish it atomically and deduplicate by save operation. Archive publication and source replacement are separate filesystem operations. Handle a failed source publication through the existing transaction and conflict rules. Preserve a recoverable copy and avoid duplicate history on retry.

## Preview and restore

Refresh the menu when opened. Put the current version first, then order by descending timestamp and version number. Mark the displayed entry. Use arrow keys, Enter and Escape. Show local relative time for the first seven days and a short local date thereafter. Include the year across calendar years and expose the full time on hover.

For text, preserve line endings and BOM. Viewing another version and returning to current are undoable. Protect modified drafts. Only explicit save writes to disk. Ignore late responses for earlier selections or document registrations.

For PDFs, record a complete snapshot on open and after an accepted external update when the digest differs from the latest observation. A failed snapshot must not block opening the file. Intermediate changes between observations cannot be recovered. Show the latest matching snapshot as current only. Replace the visible preview only after a successful load. Returning to current reads the original file again. PDF versions are read-only.

![PDF history menu with a previous version selected](diagrams/pdf-version-history.png)
