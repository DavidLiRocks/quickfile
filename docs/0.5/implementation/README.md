# QuickFile 0.5.0 technical plan

The [product specification](../../specs/0.5.0/README.md) keeps the [opt-in Beta](../../specs/0.4.1/README.md) and [macOS file sharing](../../specs/0.4.2/README.md). The only sharing entry point is the title bar. QuickFile hands off a saved file to a messaging app. The receiving app owns the recipient and send action.

[Milestone](https://github.com/DavidLiRocks/quickfile/milestone/2) · [Sharing tracker #77](https://github.com/DavidLiRocks/quickfile/issues/77) · [Scope change #215](https://github.com/DavidLiRocks/quickfile/issues/215)

## Engineering goals

| Requirement | Technical work | Verification |
| --- | --- | --- |
| F050-01 | [Mount a single title-bar control and preserve the opt-in](02-ui-and-settings.md). Remove selection events, overlays and settings for task execution. | AC050-01, 02 |
| F050-02 | [Resolve five messaging clients](04-platform-adapters.md). Separate installation identity from the capabilities demonstrated on each platform. | AC050-03 |
| F050-03 | [Validate a single-use plan, capture the saved bytes and recover the original receipt](03-contracts-and-handoff.md). | AC050-04, 07, 08 |
| F050-05 | [Keep history in the normal save and read paths](07-document-history.md). Sharing cannot save results or change history. | AC050-10, 11 |

Read the [architecture](01-system-architecture.md), [delivery plan](05-delivery-plan.md) and [release checks](06-validation-and-release.md) together. The [diagram index](diagrams/README.md) links to the individual flows.

## Evidence

- [Reader and file watcher baseline](render-and-watch-probe.md)
- [Installation and identity probes](target-probe-evidence.md)
- [Client handoff observations and limitations](message-handoff-evidence.md)
- [Performance and reliability optimization implementation](08-performance-reliability-optimization.md)

These observations span several builds. Record the installed candidate and exact client version before promoting a capability to the release matrix.
