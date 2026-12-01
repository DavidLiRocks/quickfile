# Formal release RSS handoff — 2026-11-30

Preparation only. Root owns CUA and process sampling. This handoff starts neither. Use the installed production candidate `5c3c6a7d0484`; never substitute the native-test app. Metadata is prepared at `/private/tmp/fast-file-rss-preparation-20261130/`: `metadata-base.json`, `active.json`, `fixtures.json`, and the atomic, non-UI `set-phase.mjs`.

The base copies all four identity fields from the completed formats `cua-jobs.json`: execution `7db92713-325d-499a-a72b-d8dc719d1976`, environment `99551921288d77fdd156a501da8681fa880e1e36972ce33aee9a65fd1f31ead9`, build `97194db582dbae7d8b4a9d36c188f0bb227961aefbf965e1603137970d8ec5cc`, fixture `fa124b9a31736b1c41f3a9e0d1333ab8246042ae698186275df74fa4c81119b8`. Do not run `release-series prepare` again for this batch.

1. Root launches the installed app with CUA, obtains its actual PID from the exact installed binary path, then runs the non-UI helper once and preserves its JSON. Inspect the actual app/WebKit members, observer separation, root birth and read errors. PPID=1 is not grounds to omit WebKit. Only after exclusive coalition membership is established may metadata set `coalitionMembershipReviewed=true`; the helper still verifies current root/birth/errors on each observation.

   ```sh
   /private/tmp/fast-file-coalition ACTUAL_ROOT_PID
   ```

2. Start a continuous observer for that PID, using the prepared `active.json` and a new output file. The initial phase is `ownership-review/action/false`; keep unverified samples in that phase. The following is a command template, not an executed measurement:

   ```sh
   node tests/acceptance/performance/coalition-series.mjs --watch /private/tmp/fast-file-coalition ACTUAL_ROOT_PID /private/tmp/fast-file-rss-preparation-20261130/active.json /private/tmp/fast-file-rss-preparation-20261130/rss.jsonl 2400
   ```

   It samples every 250ms plus helper time, and stops after 2400 observations or interruption. Record actual start/stop; an ended observer does not cover later actions. On app restart stop/restart the observer with the new actual PID. Never pool distinct process epochs to complete three rounds.

3. Atomically change metadata with the setter below, replacing `ACTUAL_CUA_OBSERVATION_REFERENCE` with the actual observation/evidence reference. `true` asserts the preceding manual coalition review, not readiness inferred from metadata. For empty, first observe the usable empty shell and zero documents with CUA, then:

   ```sh
   node /private/tmp/fast-file-rss-preparation-20261130/set-phase.mjs /private/tmp/fast-file-rss-preparation-20261130/active.json empty baseline settled - true ACTUAL_CUA_OBSERVATION_REFERENCE
   ```

   Leave it unchanged for at least 5 seconds **and at least three subsequent samples**. The setter writes a temporary file then renames it, creates a new `changeId`, and preserves the budget identity. A new settled `changeId` restarts the settling timer.

4. For `mixed-20` and `mixed-20-with-10-diagrams`, use the exact ordered lists in `fixtures.json` (20 documents each). Keep all three rounds in the same app process. Before opening/switching each round, set `phase=switch-1` (then 2/3), `stage=action`, anchor `-`. After visiting all 20 and actually returning to the same observed first document, mark `phase=round-1` (then 2/3), `stage=settled`, with the canonical anchor path below. Preserve action samples so sampled peaks include those windows. Do not use a `round-*` phase while intermediate documents are active: the summary checks the same anchor across **every** round row.

   ```sh
   node /private/tmp/fast-file-rss-preparation-20261130/set-phase.mjs /private/tmp/fast-file-rss-preparation-20261130/active.json mixed-20 switch-1 action - true ACTUAL_CUA_OBSERVATION_REFERENCE
   node /private/tmp/fast-file-rss-preparation-20261130/set-phase.mjs /private/tmp/fast-file-rss-preparation-20261130/active.json mixed-20 round-1 settled /var/folders/kk/kz_ttz6j7wg98y63l4lff9240000gn/T/fast-file-performance-WVgNzv/PERF-01.md true ACTUAL_CUA_OBSERVATION_REFERENCE
   ```

   The diagram scenario anchor is `/var/folders/kk/kz_ttz6j7wg98y63l4lff9240000gn/T/fast-file-performance-WVgNzv/ten-diagrams.md`. Actually render its ten diagrams via CUA before the settled observation. `activeDocumentId` here is an observed canonical fixture path label, not a private product ID. After each return wait 5s plus ≥3 samples. A final reload, if observed, uses separate `reload-action/action` then `reload-settled/settled` phases and remains in the same continuous log.

5. After stopping, preserve all raw helper/ownership/CUA records and summarize without changing the observer or ownership rules:

   ```sh
   node tests/acceptance/performance/report.mjs report tests/acceptance/evidence/performance/timings-completed.jsonl /private/tmp/fast-file-rss-preparation-20261130/rss.jsonl /private/tmp/fast-file-rss-preparation-20261130/report.json
   ```

Stable RSS is the median of ≥3 observations after ≥5s at the same phase. Budgets: empty ≤120MiB; each mixed scenario ≤300MiB. RSS sums coalition resident memory; physical footprint remains a separately named observation. Peaks are sampled peaks, not an absolute unsampled peak. Review all three stable values/deltas and actual process ownership; the spec defines no numeric automatic leak tolerance. Renderer counters from test-feature runs remain separate diagnostic evidence. No RSS number or AC35/36/49 pass is prefilled by these templates.

## Initial coalition attribution review

Root reports an initial empty-app snapshot for PID17507/resource coalition11416: app≈113.6MB, WebContent≈52.2MB, GPU≈28.7MB, Networking≈8.6MB, Audio≈11.6MB, ThemeWidget≈32.4MB and two SetStore instances≈18.8MB combined; whole-coalition RSS≈265.96MB versus physical footprint≈100MB. These are coordinator-reported approximate values, **not imported stable samples**. Keep raw byte counts and explicitly convert MiB using 1,048,576 bytes.

| Member | Treatment under architecture §5 |
| --- | --- |
| Exact installed app executable | Required. |
| Its dedicated WebContent and worker processes | Required, including system-provided binaries. |
| Its dedicated WebKit GPU and Networking helpers | Include as processes serving the application's WebView; PPID=1 or a system path does not exempt them. |
| Audio / ThemeWidget / SetStore | Names alone do not establish dedicated ownership. Preserve complete executable path, PID, birth and coalition; review whether these are dedicated instances serving this app or shared system services. Keep all in the conservative whole-coalition result while attribution remains unresolved. |

The spec says application **and dedicated** WebView/worker RSS. A resource coalition supplies an accounting boundary, not independent proof that every generic XPC service is dedicated. Do not silently subtract uncertain services to achieve the target. If reporting a narrower exact-spec subtotal, retain the full coalition total beside it and give an individual membership rationale. Coalition11416 also appears across prior fresh launches; this does not prove contamination, but coalition identity alone is not a unique app process epoch. Existing root PID+kernel birth grouping must remain intact, and retained/cached helper lifetimes must remain visible.

RSS is per-process resident mappings. Summing RSS can count a shared resident framework, dyld cache or file-backed page in multiple processes; this is not a unique-physical-memory total. Physical footprint uses a different accounting policy and need not equal RSS; their difference cannot be attributed entirely to sharing from these fields alone. There is no justified blanket subtraction of system frameworks, clean pages or estimated shared bytes in this spec's summed-RSS result.

Even app+WebContent alone in this approximate snapshot sum to≈165.8MB, above 120MiB (=125,829,120 bytes), whether the reported MB were decimal or colloquial MiB. Excluding the remaining XPC names therefore cannot make **this snapshot** pass. If actual stable samples preserve that lower bound, record an empty-session budget miss and follow the existing optimization/budget-handling rule; neither a single initial snapshot nor an over-budget conservative superset alone replaces final stable attribution and measurement.

## Actual first segment imported — 2026-12-01

The preparation metadata above is historical, not the executed record. Root used a separate RSS execution `94daceb5-3c97-40aa-9e98-fa20b7926504` with the same build/environment/fixture fingerprints. Actual metadata and ownership review are embedded in every archived row at `../evidence/performance/rss/rss-segment1.jsonl`. The original supplied partial report is retained byte-for-byte and exactly reproduces from the first1184 of2400 rows; it is not relabelled a full-segment final report. Empty253.671875MiB and mixed20 three stable values1066.53125/1074.5625/1079.1875MiB exceed existing120/300MiB budgets. Count every coalition member; footprint is separate. Trend remains review-required, not a leak or pass claim. Segment1 ends2026-11-30T11:54:28.789Z during graph round1 action; no graph-settled sample is present. Root reports a Dec1 segment2 continuation with the same root epoch; active segment2 was not read by this import. Retain the observation gap and do not claim continuous action/peak coverage across it.

## Completed directory and separate ten-rerun imported — 2026-12-01

The full source directory is now archived under `../evidence/performance/rss/source-directory/` (10 original files, three raw logs totaling3937 rows). `combined-report.json` uses the unchanged identity grouping; `combined-review.json` explicitly selects ordinary execution94daceb5… and ten-rerun execution7cd9e114…. Old pilot/longidle remains incomplete, not pooled into the rerun. The observed interruption is43827886ms. Ten-rerun1252rows exactly reproduce the originalreport-ten, including three stable phases and reload with62settled samples ≥5s. Ten diagrams were observed individually ready with offscreen output reclamation; requiring simultaneous ten residency was an observer oracle error, not a product error. Full ordinaryround3 median is1131511808B; the earlier1184-row partialreport1131610112B remains archived unchanged. All memory budgets are missed; trends remain review-required. These are5c3c6a baseline results and do not validate the subsequently optimized candidate.
