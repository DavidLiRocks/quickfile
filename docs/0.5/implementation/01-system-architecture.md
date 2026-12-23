# 01 · System architecture

## Ownership

```mermaid
flowchart LR
    Settings[Share preference] --> Mount[Main window]
    Registry[Active file registration] --> Mount
    Mount --> UI[Title bar and message flow]
    UI --> Port[Typed native client]
    Port --> Service[ShareService]
    Service --> Probe[Installed client checks]
    Service --> Broker[Read saved file under document lock]
    Broker --> Snapshot[Immutable attachment]
    Snapshot --> Adapter[Verified messaging adapter]
    Adapter --> Client[Local messaging app]
    Adapter --> Receipt[Operation receipt]
    Receipt --> UI
    Editor[Explicit save] --> Save[Broker save transaction]
    Save --> History[Private version history]
```

| Owner | Responsibilities |
| --- | --- |
| [Main window](../../../src/share/mount.ts) | Subscribe to the preference, mount once per enabled window, supply the active registration and dirty flag, dispose on opt-out. |
| [Title bar](../../../src/share/share-ui.ts) and [flow](../../../src/share/flow.ts) | Own menu focus, discovery cancellation, the original document identity, optional message, one confirmation and recovery. |
| [Native port](../../../src/share/native-port.ts) and [IPC client](../../../src/native/share-client.ts) | Translate verified capabilities, validate replies and keep native identifiers separate from presentation strings. |
| [ShareService](../../../src-tauri/src/share/mod.rs) | Bind temporary plans to a main window and installation. Recheck access and opt-in, enforce limits and retain operation receipts. |
| [Broker](../../../src-tauri/src/share_file.rs) | Resolve the authorized directory and file, then capture a consistent copy of the saved bytes. |
| [Discovery and adapters](../../../src-tauri/src/share_discovery.rs) | Verify a local client and provide only evidenced actions. Own the temporary copy for the handoff lifetime. |

## Isolation and lifecycle

The reader owns selections, the editor owns unsaved buffers, and the broker owns disk access. No renderer supplies content to the sharing flow. The HTML bridge has no selection or sharing message. The main window cannot specify a command, executable, destination URL or arbitrary file path in a share request.

Menu dismissal aborts pending UI work. An admitted operation can finish after the menu closes. Its attachment stays alive until the adapter releases it. Closing a dialog never triggers a second dispatch. The editor and [history service](07-document-history.md) remain usable with sharing disabled or unavailable.

The release also tracks interface improvements, the independent website and Windows and Linux support. Their delivery does not depend on enabling any external client.
