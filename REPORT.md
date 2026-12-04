# Phase 3 · Den controls

[Pull request #470](https://github.com/Engineered-Lighting/home/pull/470) targets [backend PR #469](https://github.com/Engineered-Lighting/home/pull/469). This branch stacks on the two owner-lighting contracts. It includes the existing phase-one foundations and phase-two controls from PRs [467](https://github.com/Engineered-Lighting/home/pull/467) and [468](https://github.com/Engineered-Lighting/home/pull/468) because neither is in the backend base. The production change applies to the Victoria Den in the unified Home layout.

## Try the setting

Open `/den-layout.html` on the app’s own origin, enable **Use the scan-first Den layout**, return to Home and select Victoria. The setting applies to this browser profile. To switch back, use **Victoria Den → Den layout**. Profiles that have never selected a layout continue to open the existing Home screen.

## Gate evidence

| Gate | Evidence |
|---|---|
| Component fit and visual review | Three viewport sizes for each of tray, rows, fixture row, detail, device, navigation and notices. The side-by-side plates, pixel maps and computed-property comparisons are in [visual](docs/design-system/phase-3/visual/). |
| Owner rules | The tray uses the phase-two delivery and color tokens. Fixtures stay at verified readback until delivery. Virtual editing uses a local-only scene bridge. The visual gate records geometry, typography, gutters, disabled semantics and pointer targets. |
| Default layout | Two baseline states at 1440×900, 1180×820 and 390×844. Every full-window image matched the clean phase-two export at the same authored scan frame. [Exact pixel counts, renderer state and PNG hashes](docs/design-system/phase-3/parity/setting-off-parity.json) |
| Stories | Full production React shell, original 3D engine, local HTTP and WebSocket fixtures. The three run logs record owner actions and resulting command payload fields. [Controls](docs/design-system/phase-3/stories/controls.json) · [Details](docs/design-system/phase-3/stories/details.json) · [Phone](docs/design-system/phase-3/stories/phone.json) · [key moments](docs/design-system/phase-3/stories/) |
| Accessible operation | Browser tests exercise tab and arrow keys, Back, Escape, return focus, displacement of action buttons, live status, pointer gestures, phone detents and reduced motion. [Tests and output](docs/design-system/phase-3/tests/) |
| Existing suites | [Package scripts](docs/design-system/phase-3/tests/suites.txt) and [additional offline suites](docs/design-system/phase-3/tests/offline-contracts.txt) include the separate result for each command. Physical and live-model diagnostics were excluded. |
| Self-review | Fixed a modeled edit that could release the existing follower over the network, prevented stale reads from confirming writes, preserved separate operator approval and corrected phone target and drawer geometry. Re-ran the production replay and baseline comparison. |

The final browser and unit controls suite passed 73 of 73. All 27 recorded screen states passed the computed type, semantic ink, phone-hit and overflow checks. The board comparisons found 993 of 1,023 measured CSS values equal and passed 29 geometry assertions. Every measured difference has a linked image and explanation. [Board comparison table](docs/design-system/phase-3/visual/README.md) · [Owner-rule results](docs/design-system/phase-3/tests/owner-rules.txt) · [Chat draft and focus check](docs/design-system/phase-3/tests/chat-handoff.txt)

## Owner stories

| Story | Recorded outcome |
|---|---|
| 01 | Four individual readbacks, front-left power off, rear-right brightness up, front-right warmth. |
| 02 | A confirmed reading adjustment can be remembered. Removing the preference leaves the confirmed bulb level in place. |
| 03 | A confirmed adjustment to the other reading lamp can supply the taught brightness. |
| 05 | Rear-left Device shows socket facts and copies the entity ID from the mapper to the clipboard. |
| 06 | Current Hue channels display. A future installed EL-1 model or mixed installation needs its own advertised hardware capabilities. |
| 07 | Light → Why exposes evidence, History opens an observed decision, Technical details isolates provenance. A standing replaceable per-decision answer needs a matching feedback contract. |
| 10 | The camera row is the final Controls entry and opens the existing source. No age or observation is inferred from an unavailable feed. |
| 12 | An unconfirmed change kept its original level and a fresh retry was confirmed. |
| 13 | Phone detents, installed warmth, virtual mode, return to installed, outage and reconnect. |
| 14 | Removed the old assignment, identified the replacement, confirmed a first witness, verified a second flash and reached Waiting for operator approval. |

## Decisions, departures and owner questions

- Story 14 follows the owner’s December 4 decision. Optical verification can complete before the operator pins the new identity. The tray uses the closest Not verified block for the wait. A gateway without the existing mapping capability shows identification as unavailable.
- The installed contract supplies power, brightness and warmth. Should a future release add authenticated EL‑1 inventory, head channels and commissioning? These controls cannot be inferred from the socket number or from a virtual model.
- Should the owner commission a replaceable per-decision feedback answer for Why? The current main branch cannot persist the complete D52 answer. Corrected activity for an eligible brightness or warmth lesson already uses contract 2.
- Meeting the owner’s no-egress rule for modeled controls required a dedicated *local* scene method. Existing room tools preserve the prior controls for the original layout. The mock replay uses registered geometry and synthetic decisions. Real room pixels, personal history and device identity are outside this gate.
- The new place menu retains the original feature destinations. Its height depends on availability and can exceed the shorter board example. Live decision and device facts determine body height. See the per-property and full-image differences in the visual directory.
- Which Windows and phone screen readers should receive final acceptance, and does each announce a single meaningful receipt and return to the expected control? Browser role, focus and live-region checks do not answer the listening question.
- The [feature map](docs/design-system/phase-3/FEATURE-MAP.md) covers the old controls, coordinator, 3D tools, camera dock, Chat, settings and operator-only affordances.
