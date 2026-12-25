# 05 · Delivery plan

[Milestone 0.5.0](https://github.com/DavidLiRocks/quickfile/milestone/2) retains the interface and reading improvements, independent website, Windows and Linux goals. [#77](https://github.com/DavidLiRocks/quickfile/issues/77) tracks the Message sharing work. Document history stays in the ordinary save and preview regression suite.

## Dependencies

```mermaid
flowchart LR
    Base[Existing file and settings contracts] --> Scope[215 · Title-bar sharing only]
    Base --> Discovery[82 · Messaging discovery]
    Discovery --> Handoff[85 · Saved-file handoff]
    Teams[168 · Teams drag evidence] --> Handoff
    Handoff --> Regression[87 · Integration]
    Scope --> Regression
    History[135 and 136 · History regression] --> Regression
    Regression --> Candidate[87 · Installed candidate]
    Candidate --> Release[87 · Release decision]
```

## Remaining work

| Stage | Owner issue | Exit criteria |
| --- | --- | --- |
| M1 · Scope | [#215](https://github.com/DavidLiRocks/quickfile/issues/215) | One opt-in and one title-bar control. Remove Agent integrations, result processing, selection actions, IPC permissions and obsolete settings. Preserve the saved-file and history paths on upgrade. |
| M1 · T050-06 | [#82](https://github.com/DavidLiRocks/quickfile/issues/82) | Verify the five-client allowlist, signed identities, install changes and partial scans on each supported platform. Record unavailable actions. |
| M2 · T050-07 | [#85](https://github.com/DavidLiRocks/quickfile/issues/85) | Verify supported handoffs and cancellation in the installed candidate. Keep editable-message support disabled until evidenced. Resolve client limitations or document the release decision. |
| M2 · Teams | [#168](https://github.com/DavidLiRocks/quickfile/issues/168) | Verify one attachment by drag, cancellation, retry and unchanged clipboard. Separate personal and organizational account evidence. |
| M4 · T050-10 | [#87](https://github.com/DavidLiRocks/quickfile/issues/87) | Run contract, reader, localization, accessibility, preference upgrade, history and cleanup regressions. |
| M4 · T050-11 | [#87](https://github.com/DavidLiRocks/quickfile/issues/87) | Test installed packages and record the exact system, client and capabilities for each route. |
| M5 · T050-12 | [#87](https://github.com/DavidLiRocks/quickfile/issues/87) | Match the release notes and client matrix to candidate evidence. Record limitations and remaining issues. |

## Baselines and retired work

The original T050-01 through T050-05 issues cover [reader and watcher probes](https://github.com/DavidLiRocks/quickfile/issues/80), [client probes](https://github.com/DavidLiRocks/quickfile/issues/79), [IPC and attachments](https://github.com/DavidLiRocks/quickfile/issues/78), [UI](https://github.com/DavidLiRocks/quickfile/issues/83) and [preferences](https://github.com/DavidLiRocks/quickfile/issues/81). The current [requirements](../../specs/0.5.0/requirements.md) supersede older scope in those records. Preserve [history storage #135](https://github.com/DavidLiRocks/quickfile/issues/135) and [history UI #136](https://github.com/DavidLiRocks/quickfile/issues/136).

M3 and T050-08/09 are retired. [#84](https://github.com/DavidLiRocks/quickfile/issues/84), [#88](https://github.com/DavidLiRocks/quickfile/issues/88) and [#97](https://github.com/DavidLiRocks/quickfile/issues/97) were closed as unplanned and removed from the milestone. No Agent work gates integration or release. Keep the original IDs reserved for traceability.
