# Den core controls · Phase 2

[Pull request #468](https://github.com/Engineered-Lighting/home/pull/468) targets [phase-one PR #467](https://github.com/Engineered-Lighting/home/pull/467). The new worktree is `C:\Claude\home-ds-phase2`. The requested local starting name, `feat/design-system-foundations`, points to PR #467’s actual commit `aa04ac569e08a5ee539c1b51e074b3aa9571cd70`. The remote base is `codex/den-design-system-foundations` and the head is `codex/den-design-system-controls`.

The seven components send through callbacks. The development host simulates readbacks, explicit failures, timeouts and late replies. The current Home Controls screen and connection preferences dialog produced zero changed pixels in four before/after comparisons.

## Components and entry points

Run `npm run dev:foundations` and follow **Core controls**, or open `http://127.0.0.1:5181/controls`. Each component also has a focused view under `/controls?only=button`, substituting its filename stem. The two simulation selectors apply to the interactive controls above each state gallery.

| Component | Files | React props and responsibility |
|---|---|---|
| Button | [JSX](app/src/design-system/button.jsx) · [CSS](app/src/design-system/button.css) · [Specimen](tools/design-system/controls/button.jsx) | kind, role, surface, size, layout, width, inGroup, hang, label, meta, ariaLabel, icon, chevron, iconOnly, href, corners, pressed, expanded, haspopup, shortcut, disabled, focusableWhenDisabled, busy, onPress, behavior, look. Optional busyIndicator lets peer commands share one clock. Hosts can also pass buttonRef, render, id, aria-controls and aria-describedby. |
| Switch | [JSX](app/src/design-system/switch.jsx) · [CSS](app/src/design-system/switch.css) · [Specimen](tools/design-system/controls/switch.jsx) | checked, confirmed, state, size, tone, label, stretch, ariaLabel, describedBy, onCheckedChange, disabled, id, ref, onFocus, onBlur, onKeyDown. The knob follows the request. The track follows the readback. |
| Slider | [JSX](app/src/design-system/slider.jsx) · [CSS](app/src/design-system/slider.css) · [Specimen](tools/design-system/controls/slider.jsx) | kind, role, size, power, disabled, state, reducedMotion, label, ariaLabel, min, max, step, value, pending, tracking, width, fill, onValueChange, onValueCommitted, onFocus, onBlur, onAnnounce, describedBy, ref. Brightness and reciprocal-Kelvin Warmth keep separate readbacks. |
| Segmented | [JSX](app/src/design-system/segmented.jsx) · [CSS](app/src/design-system/segmented.css) · [Specimen](tools/design-system/controls/segmented.jsx) | options, value, onValueChange, ariaLabel, role, size, surface, width, disabled, sending, state, stateOn, reducedMotion. A single sliding pill follows selection. |
| Choices | [JSX](app/src/design-system/choices.jsx) · [CSS](app/src/design-system/choices.css) · [Specimen](tools/design-system/controls/choices.jsx) | kind, options, value, onValueChange, question, required, line, busyOn, failedValue, undoBusy, retryBusy, lineBusy, failWords, reason, onUndo, onRetry, onHoldChange, disabled, size, state, stateOn, reducedMotion. Checkbox adds label, checked, indeterminate, onCheckedChange and surface. Select uses label, ariaLabel and open. |
| Text field | [JSX](app/src/design-system/text-field.jsx) · [CSS](app/src/design-system/text-field.css) · [Specimen](tools/design-system/controls/text-field.jsx) | variant, size, value, placeholder, label, state, busy, status, since, error, maxLines, mic, micPressed, commands, idBase, describedBy, fieldName, onValueChange, onSend, onCommit, onMicChange. onSend receives the draft and a stable client message ID for retries. |
| Status line | [JSX](app/src/design-system/status.jsx) · [CSS](app/src/design-system/status.css) · [Specimen](tools/design-system/controls/status.jsx) | text, tone, glyph, action, actionAria, surface, size, draw, lineId, reducedMotion, onHold, onAction, onEscape, className. The host owns its words, placement, lifetime, focus and announcement. |

Options use labels and stable values. Board import attributes with callbacks use their React camelCase spelling. The React exports are `HomeDS.Button`, `Switch`, `Slider`, `Segmented`, `Choices`, `TextField` and `Status`. Rendering one corresponds to a board’s `mode="one"`. The specimen supplies sheet mode. The required load order, styles and examples are in the [development entry](tools/design-system/controls-page.mjs). [Delivery clock](app/src/design-system/delivery.js) · [range and switch model](app/src/design-system/power-range-model.js) · [shared styles](app/src/design-system/controls.css) · [simulated host](tools/design-system/controls-host.jsx).

The pinned bundle adds Button, Checkbox, Select and Field to the phase-one Base UI exports. A locked rebuild produced SHA-256 `14c3987ee03447e269ee14466f5db5a087b3a15978c9e87332f04696974f8d69`, 360,606 bytes raw and 121,755 bytes gzip. The normal app JSX build now compiles the nested controls and the gateway verifies each control’s source checksum and output path. [Vendor recipe](app/src/vendor/base-ui-1.9.0/README.md) · [build and browser tests](tools/test-precompiled-jsx.mjs) · [change note](changes/unreleased/den-design-system-controls.md).

## Board comparison

The published boards have a fixed 1440 px canvas containing native desktop and phone examples. The paired images show the board at left and the live specimen at right. For every row below the JSON records selectors, width, property and both values. Measurements cover geometry, spacing, type, color and motion across 772 comparisons. 768 computed strings matched. The full galleries include states below the initial viewport. Open the [offline side-by-side gallery](docs/design-system/phase-2/all-states.html) from the checkout or use the individual PNGs below.

| Control | Measurements | Different strings | Side-by-side captures | Evidence |
|---|---:|---:|---|---|
| Button | 116 | 0 | [Desktop](docs/design-system/phase-2/button-1440.png) · [Phone](docs/design-system/phase-2/button-390.png) | [Values](docs/design-system/phase-2/button-comparison.json) · [Browser trace](docs/design-system/phase-2/button-lifecycle.json) |
| Switch | 134 | 0 | [Desktop](docs/design-system/phase-2/switch-1440.png) · [Phone](docs/design-system/phase-2/switch-390.png) | [Values](docs/design-system/phase-2/switch-comparison.json) · [Browser trace](docs/design-system/phase-2/switch-lifecycle.json) |
| Slider | 92 | 2 | [Desktop](docs/design-system/phase-2/slider-1440.png) · [Phone](docs/design-system/phase-2/slider-390.png) | [Values](docs/design-system/phase-2/slider-comparison.json) · [Browser trace](docs/design-system/phase-2/slider-lifecycle.json) |
| Segmented | 88 | 0 | [Desktop](docs/design-system/phase-2/segmented-1440.png) · [Phone](docs/design-system/phase-2/segmented-390.png) | [Values](docs/design-system/phase-2/segmented-comparison.json) · [Browser trace](docs/design-system/phase-2/segmented-lifecycle.json) |
| Choices | 120 | 0 | [Desktop](docs/design-system/phase-2/choices-1440.png) · [Phone](docs/design-system/phase-2/choices-390.png) | [Values](docs/design-system/phase-2/choices-comparison.json) · [Browser trace](docs/design-system/phase-2/choices-lifecycle.json) |
| Text field | 154 | 0 | [Desktop](docs/design-system/phase-2/text-field-1440.png) · [Phone](docs/design-system/phase-2/text-field-390.png) | [Values](docs/design-system/phase-2/text-field-comparison.json) · [Browser trace](docs/design-system/phase-2/text-field-lifecycle.json) |
| Status line | 68 | 2 | [Desktop](docs/design-system/phase-2/status-1440.png) · [Phone](docs/design-system/phase-2/status-390.png) | [Values](docs/design-system/phase-2/status-comparison.json) · [Browser trace](docs/design-system/phase-2/status-lifecycle.json) |

### Differences in the measured values

| Control and part | Width (px) | Difference and reason |
|---|---|---|
| slider · Requested value cap | 1440, 390 | `background-color` compares `rgb(124, 124, 124)` on the board with `color(srgb 0.486667 0.486667 0.486667)` in the specimen. Both captures yielded the same RGBA pixel, (124, 124, 124, 255). |
| status · Scan | 1440, 390 | The same black diagonal strokes are serialized in a different order. The scan outline and halo use the foundation token. Both complete CSS values appear in the [measurement table](docs/design-system/phase-2/status-comparison.json). |

## Interaction proof

The shared timing tokens are 200 ms before a busy glyph, a 500 ms minimum visible busy period, a 4 s timeout, an 8 s receipt and a 4 s neutral note. Each control’s trace above records its live specimen. Clock-driven tests step across the exact boundaries. Wall-clock measurements below include browser scheduling and rendering. [Clock unit tests](tools/design-system/tests/delivery.test.mjs).

| Live control | First visible busy glyph | First glyph visible for | Simulated timeout |
|---|---:|---:|---:|
| button | 209.7 ms | 500.5 ms | 4004.7 ms |
| segmented | 204.2 ms | 500.4 ms | 4005.3 ms |
| choices | 208.8 ms | 500 ms | 4001.9 ms |

- Switch updates its track on actual readback, including a superseded request’s successful readback. Its spinner can leave before 500 ms. Group `asked` stays quiet. Ctrl/Cmd+Z returns focus to the switch for Undo and the next activation retries a failure.
- Slider separates preview, queued requests and confirmed readbacks. Its release or key-up commits once. Undo and Try again return focus to the native range. The restoration note can pause under the pointer. Virtual warmth is unavailable.
- Choices restarts the full receipt or note window after its last pause clears. Ordinary receipts resume with their remaining time. The page-level shortcut selects the newest eligible receipt, preserves native text Undo, and restores focus to its sender.
- Text field keeps the draft until acknowledgment, retries unchanged text with the same ID, and retains keyboard focus. Desktop Enter sends. Phone Return inserts a line. The transcript’s simulated brightness command and Clear action supply Undo. Voice input in this fixture toggles local state.
- Status exposes contextual action names and a single outcome announcement. Its host demonstrates delayed busy, Undo, failed Retry, restored, virtual and offline cases. Keyboard, touch hit areas, reduced motion and Windows forced-colors behavior are exercised in Chromium.

## Existing screen parity

| Screen | 1440 × 900 | 390 × 844 | Changed pixels |
|---|---|---|---:|
| Controls | [Before](docs/design-system/phase-2/home-before-controls-1440.png) · [After](docs/design-system/phase-2/home-after-controls-1440.png) | [Before](docs/design-system/phase-2/home-before-controls-390.png) · [After](docs/design-system/phase-2/home-after-controls-390.png) | 0 at each width |
| Connection preferences | [Before](docs/design-system/phase-2/home-before-preferences-1440.png) · [After](docs/design-system/phase-2/home-after-preferences-1440.png) | [Before](docs/design-system/phase-2/home-before-preferences-390.png) · [After](docs/design-system/phase-2/home-after-preferences-390.png) | 0 at each width |

Each pair also has identical PNG SHA-256 hashes. The fixture uses the same mocked room, services, fonts and browser on both sides. These four captures establish parity for the states listed. [Per-image hashes and pixel counts](docs/design-system/phase-2/home-parity.json) · [repeatable harness](tools/design-system/compare-home.mjs).

## Test output and reproduction

The new combined controls suite reported `ℹ tests 50 ℹ pass 50 ℹ fail 0 ℹ skipped 0`. The 59 JSX sources compiled and passed the freshness check. All four compiler/loader tests passed. The workstation also ran the 15 existing offline package scripts, the affected browser and contract harnesses, the locked vendor rebuild, the normal JSX build and manifest freshness check, and the change-note gate. The full console output and command list are in [test-results.txt](docs/design-system/phase-2/test-results.txt). The legacy chat UI script records its own live-session skip.

Run `npm ci` and `npm run test:design-controls`; setting `DS_RECORD=1` writes lifecycle files. To reproduce board comparisons, serve the returned handoff’s render-site as its section 1 describes. Set `DEN_BOARD_URL` to the loopback board origin and `DEN_HANDOFF` to the handoff folder. Run the three [command](tools/design-system/compare-command-controls.mjs), [power and range](tools/design-system/compare-power-range.mjs), and [field and status](tools/design-system/compare-field-status.mjs) comparison scripts with Node, then [capture all gallery states](tools/design-system/capture-control-states.mjs). For app parity, run `node tools/design-system/compare-home.mjs <phase-one-app-src> --phase-2` against a clean export of the recorded base.

## Authority, departures and remaining verification

The implementation follows the December 4 owner decisions, including D52–D69, then each component spec, then the board. The paired gallery deliberately includes labels and a simulator outside component frames. These are development controls. The screenshot viewer preserves the published board’s native canvas and lets each pane scroll independently.

On the pinned library, an open `Autocomplete.Input` rendered as a textarea acquires `role="combobox"`. Text field §4.8 allows the fallback used here. A native `Field.Control` textarea owns its active option and announcements, and Base UI Popover handles positioning. The browser exposed a textbox named Message with six options. Manual listening sessions with NVDA and VoiceOver remain open before the composer is adopted on a production screen. [Pinned browser probe](docs/design-system/phase-2/text-field-autocomplete.json).

The design package leaves one phase-two preference with the owner. Which slash commands should the default list show? The implementation uses the recommended six commands, `/recap`, `/why`, `/cameras`, `/mute`, `/clear` and `/help`. Hosts may supply another list. The phase does not change deployed command routing.
