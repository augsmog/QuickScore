# Production round simulation

Run this check on the exact source revision intended for production EAS distribution. A typical golfer’s four hours pass on a simulated clock. Assertions run at the tee, during play, after interruption and at settlement. The fast PR tests and ordinary branch pushes keep their existing schedules.

## Run a candidate

On GitHub Actions, dispatch **Production round simulation** on the candidate branch. Alternatively push a tag matching `production-candidate-*` on the candidate commit. Wait for the workflow to finish, including its artifact upload. A run on a neighbouring commit cannot authorize this release. On the CLI:

```sh
gh workflow run production-round-simulation.yml --repo augsmog/QuickScore --ref <candidate-branch>
```

To reproduce locally on Linux, install Node 22, Python 3, Git and Chromium for Playwright. Install PostgreSQL 16/17 server tools or start Docker with the `postgres:17` image available. From `scoresnap/`:

```sh
npm ci
npx playwright install chromium
python3 scripts/release/round_simulation.py --out /tmp/snapscore-round-evidence
```

Use a new empty output directory for each run. `CHROMIUM_PATH` selects an installed Chromium executable when needed. Keep ports 54892, 54399, 54400 and 54777 free. The release job creates fresh exports and an empty local database, then removes them on exit. It uses the checked-in public feature values from `eas.json`’s production profile. The solo app uses those feature settings unchanged and restores a synthetic organizer session from browser storage, without optional remote service credentials. The shared guest and compiled iOS exports use the local service address, synthetic public key and loopback website origin. The guest bundle uses the shipping public guest entry point. Each export records its test-specific environment differences. No live accounts, Apple keys, production data or paid services are required.

## What gets exercised

| Suite | Release evidence |
| --- | --- |
| Full checkout | TypeScript with `--noEmit`, the complete project Jest suite in one worker, and fail-closed distribution guard tests must pass before the simulated rounds start. These use stock project settings with their own fixtures. |
| Four-player organizer round | A seeded 18-hole card, hole navigation, early end, relaunch, resume, historical correction and final card through real app controls. |
| Short round and money | A deterministic nine-hole fixture, independent scores and game ledger, persistence through a fresh process and final settlement checks. |
| Paper scorer | The organizer opens scan from the round, uses the real text fallback and parser for the paper card, maps duplicate names, and exercises the review, correction, conflict, stale-data and commit/retry paths. The physical-camera lane is checked separately. |
| Existing mobile-web regressions | The regular returning-player scenarios and end/resume sheet check run against the same release-configuration solo export. |
| Guest scorer and spectator | The built public site, synthetic identities and a fresh PostgreSQL database exercise actual app RPCs, session recovery, conflicting edits, link revocation and authorized corrections. The shared paper-score case checks that a host’s reviewed changes reach the server after a retry and survive a refresh. The six database suites cover player links, score rules, review findings, account purge, end and resume. |
| iOS assets | Expo compiles the iOS JavaScript and assets with the production feature flags. The check also fingerprints both executed web exports. |

A failed command, missing required case or missing receipt fails the release job. The job retains `summary.json`, source SHA, flags, bundle SHA-256 values, test durations, per-suite logs and any captures for 30 days. A local run on uncommitted work reports `workingTreeDirty` and does not authorize distribution.

## When a player reports a problem

Ask for the app version/build (and OTA update if known), iPhone or browser, role, round state, group, hole, expected value and value shown. Use player aliases or initials. If a cropped screen is needed, redact names, emails, share links, watch codes and tokens. Keep the original card or comparison with the reporting group.

| Report | What support can do during the round |
| --- | --- |
| “Pat is missing on hole 6” | Open the round’s scorecard and select **Review hole 6** in the missing-score notice. Check the group and player, then have an authorized scorer enter the strokes confirmed by the group. An unplayed hole stays blank. If the ordinary host ended early and needs to correct the card, use **Resume round** first. |
| An offline score differs on another phone | Keep the guest session open and reconnect. Check for **Not sent yet**, a conflicting newer score, or a change waiting for approval. Compare the latest accepted value with the scorekeeper’s card. Have an authorized scorer submit the confirmed correction once and the host or authorized group scorer review it where prompted. Check both devices again. |
| A saved score or round changed while a scan was open | Return to the active round and correct group, then start a new review. Match each scanned row to the right player, including duplicate names. Compare flagged cells with the original card and latest saved scores, review the played holes and confirm once. |
| A Skins payout differs from the group’s calculation | Record the specific game variant, gross/net, field/group scope, unit amount, number of holes, first disputed hole and outstanding carry. Check the required scores/side inputs, ties and which later hole won the carry. Compare the per-player transfers with an independent scorecard calculation. **Leave settlement unconfirmed and escalate** if reconciled scores still produce different totals or money. Attach the redacted expected/actual figures and settings to the release incident. |

## Production boundary

The release coordinator uses `node scripts/release/distribute.cjs check` and the production build, submit or update commands in the [release runbook](RELEASE_RUNBOOK.md). The wrapper checks GitHub Actions for the newest eligible run of this workflow at the exact current SHA. A missing, pending, cancelled or failed run stops the command. The check requires GitHub CLI read access to the repository’s Actions runs. An existing EAS build must be provided by immutable ID and must identify this project, the tested SHA, a finished iOS store build and a production-equivalent profile. This check does not inspect or use EAS secrets during the simulation.

Direct EAS CLI calls, Apple’s manual submit/release controls, TestFlight-only testing and website publishing operate outside this repository wrapper. In particular, a manually promoted TestFlight build still needs the release coordinator to match its EAS commit and Apple build number to the intended version. An EAS build hash reflects its embedded code. Record any installed OTA update separately. Existing signing, TestFlight review, database deployment and owner approval steps remain in the release runbook.

Before allowing distribution, exercise the matching signed candidate on a physical iPhone. Confirm camera permission and a real photographed scorecard in outdoor light, correct a misread digit, background/kill/reopen during play, reconnect a second phone with a queued guest score, and verify the real native share sheet, large text, safe areas and VoiceOver. Record device, OS, build number, source SHA, OTA update ID if any, outcome and capture with the candidate. Browser simulation cannot certify these conditions, real weather, battery life or four hours of continuous radio/device operation.
