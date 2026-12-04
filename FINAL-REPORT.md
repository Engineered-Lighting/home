# Victoria Den review stack

## Pull requests and setting

Review and merge in this order if the owner approves. Each PR targets the branch immediately above it in the table.

| Order | Pull request | Base |
| --- | --- | --- |
| 1 | [Owner lighting contracts #469](https://github.com/Engineered-Lighting/home/pull/469) | `main` |
| 2 | [Phase 3 · Controls and tray #470](https://github.com/Engineered-Lighting/home/pull/470) | `codex/den-owner-lighting-contracts` |
| 3 | [Phase 4 · Scan and room interactions #471](https://github.com/Engineered-Lighting/home/pull/471) | `codex/den-ui-tray` |
| 4 | [Phase 5 · Chat and retirement review](https://github.com/Engineered-Lighting/home/compare/codex%2Fden-ui-scan...codex%2Fden-ui-chat) | `codex/den-ui-scan` |

The phase 3 branch includes the foundation and control commits from #467 and #468. Those PRs are already represented in this stack.

**The new layout defaults off.** Open `/den-layout.html` on the app’s origin, enable **Use the scan-first Den layout**, return to Home and choose Victoria. To switch back, open **Victoria Den → Den layout**. The preference, `home.den.scanFirst.v1`, belongs to the browser profile. [Setting implementation](app/src/design-system/den-layout-setting.js)

## Gate results

| Change | Result and evidence |
| --- | --- |
| Owner lighting | 70 tracker and lighting tests, 6 receiver tests, 10 gateway and panel tests. The existing gateway, services and security suites passed 59, 33 and 19 checks. A signed-in user can adjust approved bulbs when occupancy is on, off or unknown. The automation path still requires qualifying occupancy. Wall holds, device identity, permissions and receiver readback still apply. Save records one confirmed brightness or warmth dimension under the owner's corrected activity. Undo removes the preference. [Backend report](docs/den-owner-lighting/REPORT.md) |
| Phase 3 | 73 design-control tests. All 27 recorded screen states passed owner-rule checks. Across 21 plate pairs, 993 of 1,023 measured properties matched and 29 layout assertions passed. All 15 applicable package scripts and 11 additional checks passed. The six full-window setting-off comparisons had zero changed pixels. [Story recordings](docs/design-system/phase-3/stories/) · [Three-width visual comparisons and differences](docs/design-system/phase-3/visual/README.md) · [Parity](docs/design-system/phase-3/parity/) |
| Phase 4 | 81 design-control tests. The 37 recorded states cover 25 numbered frames, the phone overview and 11 additional story moments. The 21 plate pairs matched 381 of 414 properties. All 15 package suites and 11 supplementary checks passed, plus 16 static chat checks. Six setting-off comparisons had zero changed pixels. [Frame, owner-rule and difference index](docs/design-system/phase-4/gate-index.json) · [Visuals](docs/design-system/phase-4/visual/README.md) · [Parity](docs/design-system/phase-4/parity/) |
| Phase 5 | All 14 owner stories and all 25 numbered scan frames plus the phone overview ran on the final source. The 70 recorded states had zero owner-rule findings. All 90 design-control tests, 15 applicable package suites, 11 supplementary checks and 16 static Chat checks passed. Six unmasked setting-off comparisons had zero changed pixels. The 12 Chat plate pairs matched 321 of 327 computed properties. [Screen and board index](docs/design-system/phase-5/gate-index.json) · [Suites](docs/design-system/phase-5/tests/) · [Parity](docs/design-system/phase-5/parity/) |

All three phases used the production app shell with local synthetic inputs, a software WebGL renderer and 1440, 1180 and 390 px viewports. The setting-off gate compares two complete, unmasked screens per size against the phase 2 baseline. Independent screenshot properties, raster differences and operator-dependent states are available in the linked records. The test setup has no connection to the household backend. Physical device tests, deployment jobs, cloud-model diagnostics and manual accessibility acceptance were outside these runs.

## Feature map

| Earlier Home feature | Where it is available in the review stack |
| --- | --- |
| Home selection, theme, preferences, connection and original Home | The place menu retains Homes, Previous Home, Preferences or connection, theme and the Den layout setting. Switching to Echo restores its existing shell. |
| People, Intelligence, Perception Lab, Bench, Metrics, Video labeler, Lights / Travel Mode and Simulation | The place menu calls the original app openers when those features are available. An active Lab recording still has a visible link back to Lab. |
| Socket and group power, brightness and warmth | Controls shows installed socket rows and group actions. The registered room marks open the same guarded controls. Delivery and failure receipts stay with the initiating control. |
| Saving and undoing a preference | Controls or Light lets the owner select the actual activity after a confirmed adjustment. A separate preference Undo preserves the current lamp level. |
| Coordinator outcome, reasons, light list, records, history and copyable technical information | Controls → Light contains Why, Lights, History and Technical details. The room graph links to the corresponding station. History shows decisions observed during the current visit. Standing D52 feedback shows its availability. |
| Operator tools, holds, installed diagnostics and original fixture inspector | Place menu → Room tools hosts the existing controls with their original capability and permission checks. |
| Hue mapping, identify, assign, verify and replace | Fixture → Device → Set up socket uses the existing optical witness mechanism when advertised. The new identity waits for operator approval after verification. |
| Installed EL-1 motors, channels and commissioning | Device shows available hardware capabilities. Mixed installed EL-1 commissioning and unadvertised head channels are unavailable. |
| Virtual fixture power, spot, downlight, six zones, aim and undo | Virtual mode manipulates registered local model geometry and channels. The scene bridge issues zero receiver commands. Original Aim Library, placement, provenance, model metadata and diagnostics remain in Room tools. |
| Desk or sofa tools, registration, calibration, private export and setup | The place menu retains Setup and Room tools. Existing installation and identity checks still apply. |
| Camera picture, analyzer, live sources, age, pose/body, evidence and Lab sessions | The final Controls row opens the existing camera panel. The registered lens can open the same panel. Flight requires an authoritative calibrated camera transform. |
| Scan modes, layers, survey points, camera return, orbit, pan, fit, zoom, model and dollhouse | The existing 3D room still renders and picks the scene. View and the corner controls change its layers and viewpoints. The original toolbar and operator tools remain available where applicable. |
| Fixture picking, floor pools, sensor pulse, person and inference | Registered marks expose the relevant detail. A pulse is illustrative. A head-to-graph line needs a current, qualified 3D joint. Each station derives its value and freshness from its own source. |
| Chat, unread, provider and model commands, streaming, Stop, Voice, approvals and private review | The Chat tab contains the transcript and composer. Chat menu includes copy, confirmed clear and Commands. Six everyday choices lead to the existing catalogue. Original handlers present rich approvals, protected actions, private review and provider settings. Each home's opted-in conversation and draft are scoped to its verified session. |
| Fixed side panel, phone Camera tab and peek sheet | A closable desktop tray and half/full phone sheet host Controls, details and Chat. Back restores the invoking surface. The phone composer remains above the open keyboard and preserves the unsent draft. |

[Original feature inventory](docs/design-system/phase-3/FEATURE-MAP.md) · [Removal dependencies and default-setting change](RETIREMENT.md)

## Owner stories recorded on the final stack

| Story | Observed result |
| --- | --- |
| s01 | Four individual readbacks. The owner switched front left off, increased rear-right brightness and adjusted front-right warmth. |
| s02 | Saved the confirmed reading adjustment, then removed the lesson without changing the lamp. |
| s03 | Saved a confirmed reading level from the other socket. |
| s04 | Corrected Resting to Reading before saving rear-right brightness. A separate Working warmth lesson preserved the earlier lesson. |
| s05 | Opened rear-left hardware facts and copied its mapped entity ID. |
| s06 | Reviewed four installed Hue targets and the unavailable installed EL-1 head controls. |
| s07 | Opened Why, reported evidence, visit history and technical facts. The existing backend cannot replace a standing D52 answer. |
| s08 | Captured blank Chat, a streamed reply, draft, intervening Light detail, Back and return after closing the tray. |
| s09 | Hid the graph, used the scan, and opened the same decision through Controls. |
| s10 | Opened the original camera and analysis panel with truthful source availability. |
| s11 | Confirmed installed desk warmth, aimed virtual head 03 at registered Floor, and returned with all four installed values and lessons intact. |
| s12 | An unconfirmed level retained the prior readback. An explicit retry received independent confirmation. |
| s13 | Operated phone detents, warmth, Installed and Virtual, connection loss and reconnect. |
| s14 | Removed the old assignment, witnessed and verified the replacement, and reached **Waiting for operator approval**. |

[Story screenshots and action records](docs/design-system/phase-5/stories/) · [Scan-carried stories 04, 09 and 11](docs/design-system/phase-5/frames/)

## Scan frames

| Frames | Recorded behavior |
| --- | --- |
| sf1-1 through sf1-5 | Empty, occupied and reading observations, including 1180 and 390 px views. |
| sf2-1 through sf2-4 | A projected fixture, 40% to 60% release, independent success and unconfirmed retry. |
| sf3-1 through sf3-3 | A virtual head selected and aimed against actual registered collision geometry. |
| sf4-1 | Two virtual zones painted independently. |
| sf5-1 through sf5-3 | Registered switch sensor, pulse and Presence Pro location. |
| sf6-1 and sf6-2 | Registered camera mark and the original picture panel with unavailable viewpoint. |
| sf7-1 and sf7-2 | Four fixture rows, followed by the shared confirmed lighting decision. |
| sf8-1 through sf8-5 and sf-phone | Actual 420 ms touch hold, ring pickup, sensor, half sheet, guarded camera panel, local retry and closed-sheet overview. |

The [frame index](docs/design-system/phase-5/gate-index.json) links each action to its PNG and machine-readable record.

## Departures and owner questions

- **Replacement authorization, story 14.** The owner's December 4 decision supersedes tray approval in the story. Two optical witnesses verify the mapping. The new identity remains **Waiting for operator approval**, styled from *Not verified* in `device-blocks.md`, until the existing operator configuration approves it. Device and receiver authorization remain independent of tray state. No contract 3 was added.
- **Learning.** The main-based contracts persist a corrected task with receiver-confirmed brightness or warmth. The current main-based autonomous planner does not consume new lessons. Should a separately reviewed planner consume these records? The receiver packaging step requires the operator’s matching, pinned source version. No operator configuration or installation was performed.
- **Unavailable backend capabilities.** Should a later contract support a standing replaceable D52 answer or advertise installed EL-1 head channels and mixed commissioning? The affected screens state their availability. Historical reports, virtual model commands and comfort ratings have different meanings.
- **Projection and observations.** The authored board uses an illustrated scan. The real renderer projects registered targets, includes transparent hit controls and picks real surfaces. The replay has a Floor and no registered sofa. Its XY person observation has no qualified head joint. Supplying a registered sofa or measured 3D joint would enable those specific depictions. Victoria's camera calibration gate requires an authoritative lens pose to enable flight. The original picture panel remains reachable.
- **Visual differences.** Phase 3 keeps all eligible place-menu destinations and sizes device and evidence details to actual content. Phone hit areas and readable type follow the owner decisions. The phase 4 graph uses the required 12 px role type where the board uses 10.5 px. The Phase 5 board depicts an enabled voice control and a 34 px phone safe area. The replay has disabled voice and a zero browser inset. The TextField specification supplies the everyday `/why` description. The per-property records list every additional mismatch, including positions, tracking and rasterization. [Tray differences](docs/design-system/phase-3/visual/README.md) · [Scan differences](docs/design-system/phase-4/visual/README.md) · [Chat controls](docs/design-system/phase-5/visual/CHAT-COMPOSER.md) · [Transcript](docs/design-system/phase-5/visual/TRANSCRIPT.md)
- **Chat transport.** The native text pipeline has no exactly-once replay or remote-cancellation receipt. A submitted request with an ambiguous outcome requires explicit retry. Stop ignores late delivery. Chat waits for verified Home sign-in when the web gateway cannot establish the current authority. Shared Lab debug history does not receive scoped conversation text. Provider attribution, event links and answer details use fields returned by their producer.
- **Lighting and camera replies.** The current Chat path presents lighting operations through Home’s existing guarded lighting result and review. The native assistant does not attach an independently verified fixture readback, retry or undo token to free-text replies. Should a future producer supply that correlation for an inline Chat receipt? The tray and scan already show independently confirmed fixture receipts. Broad camera and whole-home lighting questions show an unavailable state when their answer cannot be tied to the selected home.
- **Human acceptance and retirement.** Please verify announcement timing and reading order with VoiceOver and NVDA, the phone keyboard opening and dismissing, iOS focus zoom and pinch, and actual microphone availability under the owner's trusted settings. Decide whether to make the layout the default and, separately, when to retire the old Victoria presentation. Echo, classic Home, Setup, fallback, and the original camera and operator surfaces still use parts of it. [Retirement review](RETIREMENT.md)
