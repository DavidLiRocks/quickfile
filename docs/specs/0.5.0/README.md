# QuickFile 0.5.0 specification

**Share with** hands the saved file to a messaging app from the title bar. The user chooses the recipient and confirms sending in that app. Selecting text never starts a sharing flow. Document history works independently, including when sharing is off.

[Milestone 0.5.0](https://github.com/DavidLiRocks/quickfile/milestone/2) · [Sharing tracker #77](https://github.com/DavidLiRocks/quickfile/issues/77) · [Scope change #215](https://github.com/DavidLiRocks/quickfile/issues/215) · [Technical plan](../../0.5/implementation/README.md)

## Release goals

| Goal | Scope and evidence |
| --- | --- |
| Reading and interface | Keep file actions in the title bar and preserve focus, navigation, zoom and editing. See the [design decisions](../../design-principles.md). |
| Independent website | Retain the official website as a separate milestone goal. Website work has no dependency on file sharing. |
| Platform support | Retain Windows and Linux as platform goals. Track [Windows x64](../windows/README.md) separately. Verify each messaging integration on its own platform before listing it as available. |
| Message sharing | Preserve the opt-in [Beta](../0.4.1/README.md) and the [macOS file handoffs](../0.4.2/README.md). Keep one title-bar control and remove the selection entry point and all Agent integrations. |
| Document history | Preserve ordinary save, preview, restore and read-only PDF history. Sharing cannot write back to the source or create a version. |

## Requirements and acceptance

| ID | Requirement | Acceptance cases |
| --- | --- | --- |
| F050-01 | [Title bar and opt-in](requirements.md#title-bar-and-opt-in) | [AC050-01 and 02](acceptance.md#entry-and-file-ownership) |
| F050-02 | [Messaging app discovery](requirements.md#messaging-app-discovery) | [AC050-03](acceptance.md#discovery) |
| F050-03 | [Saved-file handoff](requirements.md#saved-file-handoff) and [recovery](requirements.md#cancellation-and-recovery) | [AC050-02](acceptance.md#entry-and-file-ownership), [04](acceptance.md#message-handoff), [07 and 08](acceptance.md#recovery-and-isolation) |
| F050-05 | [Document history](requirements.md#document-history) | [AC050-10 and 11](acceptance.md#document-history) |

F050-04 and AC050-05, 06 and 09 are retired. Their identifiers stay reserved for historical references. The [client matrix](../../0.5/implementation/04-platform-adapters.md) distinguishes implemented routes from outstanding candidate checks.
