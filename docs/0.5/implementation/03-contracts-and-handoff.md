# 03 · IPC and handoff

## Wire contract

The [TypeScript validator](../../../src/contracts/v05-share.ts), [Rust contract](../../../src-tauri/src/share/contracts.rs) and [shared fixtures](../../../tests/fixtures/v05/share-handoff.json) define schema version 1. Each [command](../../../src-tauri/src/share/commands.rs) accepts one JSON `request` from the main WebView. Reject unknown fields, targets, actions, obsolete task data and selection payloads. Use lowercase UUID v4 values for the operation, scan, plan and registration IDs. The document ID is a 64-character lowercase hex string.

| Command | Request fields | Reply |
| --- | --- | --- |
| `discover_share_targets` | `scanId` | Matching scan ID, installed targets and per-target failures. Omit absent clients. |
| `prepare_share` | `targetId`, `documentId`, `registrationId` | Single-use `planId`, `expiresInMs` and the freshly checked target. |
| `submit_share` | `planId`, `operationId`, `action`, `message` | Operation receipt. |
| `get_share_status` | `operationId` | Current receipt for the original owner. |
| `share_target_icon` | `targetId` | An installed app icon when available. |
| `share_wechat_service_available`, `share_open_wechat_settings` | Empty object | macOS service state or completion of one fixed settings action. |

Each client advertises exactly one `message_compose` capability. An unavailable action has a reason. An available action declares UTF-8 message and optional encoded payload limits, receipt kind and query support. The global message maximum is 64 KiB. A smaller target limit takes precedence. File-only routes accept only an empty message. The frontend never sends draft text, selected text, a file path or a client path as an attachment.

## Dispatch

```mermaid
sequenceDiagram
    participant UI as Title bar
    participant S as ShareService
    participant B as Broker
    participant A as Messaging adapter
    UI->>S: Discover with a fresh scan ID
    S->>A: Check installed identity and support
    S-->>UI: Targets and failures
    UI->>S: Prepare for the chosen target and registration
    S->>B: Verify ownership
    S->>A: Recheck client
    S-->>UI: Expiring plan
    UI->>S: Submit once with an operation ID
    S->>A: Compare current identity and capability with plan
    S->>B: Lock registration and capture saved bytes
    B-->>S: Admit after file and preference checks
    S->>A: Dispatch the encoded copy
    S-->>UI: Receipt
    opt Reply lost or still pending
        UI->>S: Query the original operation
        S-->>UI: Latest known status
    end
```

A plan binds the target and file registration to its owner. Claim the plan under the service lock before encoding. Repeating an identical operation returns the existing receipt. Changing its payload returns `OPERATION_REUSED`. Another operation cannot consume the same plan.

The [broker](../../../src-tauri/src/share_file.rs) verifies the pinned parent, name, file identity and size limit. Capture the immutable snapshot under the document lock, encode it and verify the source stamp again. Reserve dispatch under the settings lock so a concurrent opt-out can prevent admission. Release both locks before invoking an external app. Hold the copy through handoff and any adapter lease.

## Receipts and budgets

- `preparing` and `dispatching` are in progress. `rejected` carries a confirmed failure. A retry starts with a fresh plan.
- `handedOff` confirms a local handoff. Only a verified send receipt can produce `sent`. Current file routes report no send receipt.
- `unknown` or a missing reply permits a status query using the original ID. Never resend automatically. Query a vendor only if the adapter supports it.
- Limit active plans to 64 with a lifetime of 120 seconds. Store up to 256 receipts in memory. Reap inactive receipts after 15 minutes. Keep in-flight and unresolved operations protected against eviction.
- Use four probe workers with a one-second deadline per probe. Limit discovery to three concurrent probes across scans so a cached choice can start preflight during a refresh. Use four handoff workers with a ten-second dispatch deadline and a two-second status deadline. Return a busy error when capacity is exhausted.
