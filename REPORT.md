# Phase 1 · Home design-system foundations

[Pull request #467](https://github.com/Engineered-Lighting/home/pull/467) targets `main` from `codex/den-design-system-foundations`. The isolated checkout started at `2a837e341233150744612c38a7961232b5501dc6`.

Revision 5 supplies **485 namespaced CSS properties**. Base UI 1.9.0 loads on Home’s existing React 18.3.1 runtime. The desktop and phone screenshots matched before and after on both the Controls screen and the connection preferences dialog.

## What shipped

The canonical JSON was copied from the returned package and matched SHA-256 `21f008cc06dc8ebb97fb247bf92555f7a95d17d67acb8d31261ae55b265ce167`. Generation is deterministic. An intentional stale-sheet test returned exit 1 and preserved the file. The legacy stylesheet stays active on existing screens. The base commit had no uses of the new `--ds-` namespace.

The named spike branch and the starting main commit had the same HEAD. The build recipe, vendor files and browser proof were present in the named spike worktree. I copied those artifacts, read the spike report and checked the locked rebuild against its digest. The bundle weighs 315,549 bytes raw, 106,770 bytes with gzip -9, and 90,756 bytes with Brotli 11. Its SHA-256 is `19a96703bb51485d18e683171971148cbc570d38d2cf418521664bef7e663c6d`.

Start the developer specimen with `npm run dev:foundations` and open `http://127.0.0.1:5181/`. Its files live under tools, outside the app’s production asset directory. The development entry returned HTTP 200, four unlisted paths returned 404, and production-mode startup was refused.

## Board comparison

The left pane is the published UiFoundations board. The right pane is the running specimen. Both use the bundled Geist and Geist Mono fonts so the comparison works offline. The board HTML matched the package copy at SHA-256 `66966d925710d96519a6f3a351c6dbe50ac54a15de6c0731715fb0e685ed72af`. Chromium 149.0.7827.55 returned **501 measurements and 0 value differences**. [Every recorded measurement](docs/design-system/phase-1/comparison.json).

| Subject | Compared values | 1440 px | 390 px |
|---|---|---|---|
| Palette | Four text colours and 20 contrast pairs. Eight neutral ladder steps with their alpha, composite and contrast. | [Desktop](docs/design-system/phase-1/comparison-1440-palette.png) | [Phone](docs/design-system/phase-1/comparison-390-palette.png) |
| Roles | Four role solids, all 48 ladder positions, 21 contrast pairs and the light-only rule. | [Desktop](docs/design-system/phase-1/comparison-1440-roles.png) | [Phone](docs/design-system/phase-1/comparison-390-roles.png) |
| Type | Family, size, line height, weight and tracking for the nine type/weight examples. | [Desktop](docs/design-system/phase-1/comparison-1440-type.png) | [Phone](docs/design-system/phase-1/comparison-390-type.png) |
| Spacing | The full spacing scale and the nested 2 px inset. The board omits the zero swatch. The specimen labels it. | [Desktop](docs/design-system/phase-1/comparison-1440-spacing.png) | [Phone](docs/design-system/phase-1/comparison-390-spacing.png) |
| Radius | Mark 4, inner 6, control 8, container 12 and full 9999 px. | [Desktop](docs/design-system/phase-1/comparison-1440-radius.png) | [Phone](docs/design-system/phase-1/comparison-390-radius.png) |
| Springs | Five spring durations, 40 progress samples per spring, and three reference curve definitions. | [Desktop](docs/design-system/phase-1/comparison-1440-springs.png) | [Phone](docs/design-system/phase-1/comparison-390-springs.png) |
| Fades | Four fade durations and easing functions. | [Desktop](docs/design-system/phase-1/comparison-1440-fades.png) | [Phone](docs/design-system/phase-1/comparison-390-fades.png) |
| Timing | Delays, thresholds and holds, including receipt lifetime. | [Desktop](docs/design-system/phase-1/comparison-1440-timing.png) | [Phone](docs/design-system/phase-1/comparison-390-timing.png) |
| Recipes | 0 ms press, 120 ms release, 32 px detail push and Back, NumberFlow timing, and a reduced busy pulse from 0.4 to 1 over 1 s each way. | [Desktop](docs/design-system/phase-1/comparison-1440-recipes.png) | [Phone](docs/design-system/phase-1/comparison-390-recipes.png) |

**Observed layout difference.** In a 390 × 844 touch viewport, the fixed 1,440 px board opens at 0.27083×. The responsive specimen opens at 1×. The section plates show details at native CSS size. Source and specimen use different labels and arrangements for the examples. The values in the measurement file agree. [Initial phone view](docs/design-system/phase-1/comparison-390-overview.png).

### Role colours and contrast

Ratios follow the source’s rounded 8-bit composites. Steps 3 and 5 are the background with the role colour in front. The last column uses step 8 as text on the panel.

| Role | Hex | Page | Panel | Raised | Step 3 | Step 5 | Glass over white | Step 8 on panel |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| you | #ffb45f | 11.95 | 11.26 | 10.00 | 9.68 | 7.65 | 6.87 | 4.54 |
| wrong | #ff625f | 7.16 | 6.75 | 6.00 | 6.12 | 5.24 | 4.12 | 3.03 |
| light | #ffddb0 | — | — | — | — | — | — | — |
| virtual | #b8d8ff | 14.30 | 13.49 | 11.98 | 11.30 | 8.68 | 8.23 | 5.29 |

Warm light has no text contrast target. The two unused role cells are owner-change step 12 and warm-light step 11. The original token data preserves those decisions. Red text over white-backed glass measures 4.12:1, below 4.5:1. The documented contrast values and intended roles remain available to the component phases.

### Motion

| Token | Duration | Comparison |
|---|---:|---|
| spring.control | 279 ms | All 40 curve samples matched. |
| spring.surface | 515 ms | All 40 curve samples matched. |
| spring.camera | 882 ms | All 40 curve samples matched. |
| spring.confirm | 368 ms | All 40 curve samples matched. |
| spring.reveal | 368 ms | All 40 curve samples matched. |

The reveal token follows confirm. Timing functions use CSS linear() samples. The JSON also carries the spring coefficients for future components that need to preserve velocity when interrupted. The specimen exercises the 19 individual spring, fade and timing examples in normal and reduced motion. It also checks press/release, push/Back, a local numeric readout and the reduced busy pulse. The board depicts the push, pressed and busy states. The numeric readout and the reduced pulse timing are checked against the written recipes.

## Existing app before and after

The baseline was extracted with git archive from the untouched starting commit. Playwright loaded the real Home shell and the same authored room and service responses on both revisions, with fresh browser contexts, fixed wall time, and reduced motion. The phone captures here use a 390 px viewport. The comparison decoded each full PNG and compared every RGBA pixel without masks. It also checked the new stylesheet and BaseUI.version on the post-change page. [Runtime and pixel checks](docs/design-system/phase-1/home-parity.json).

| Screen | Size | Baseline | Phase 1 | Changed pixels |
|---|---:|---|---|---:|
| controls | 1440 × 900 | [Before](docs/design-system/phase-1/home-before-controls-1440.png) | [After](docs/design-system/phase-1/home-after-controls-1440.png) | 0 |
| controls | 390 × 844 | [Before](docs/design-system/phase-1/home-before-controls-390.png) | [After](docs/design-system/phase-1/home-after-controls-390.png) | 0 |
| preferences | 1440 × 900 | [Before](docs/design-system/phase-1/home-before-preferences-1440.png) | [After](docs/design-system/phase-1/home-after-preferences-1440.png) | 0 |
| preferences | 390 × 844 | [Before](docs/design-system/phase-1/home-before-preferences-390.png) | [After](docs/design-system/phase-1/home-after-preferences-390.png) | 0 |

## Local test output

| Run | Result |
|---|---|
| Token freshness | 485 generated properties match. The negative fixture detected staleness. |
| Token unit tests | 6 passed, 0 failed. [Assertions](tools/test-design-tokens.mjs) |
| Base UI build | The pinned build reproduced the committed bundle and license notices byte-for-byte. |
| Base UI browser proof | 18 checks passed. No page errors, console errors, external requests or WebSocket attempts. |
| Existing npm suites | All 14 local package-script runs exited 0, including the native-agent contract suites, gateway fixtures and Home 2. |
| Additional frontend checks | Bootstrap 153 passed, source contracts 8 passed, JSX parser 115 passed. The release-note check found the fragment. |
| Chromium comparison | 501 measurements matched. Four app captures had zero differing pixels. |

The existing Chat UI script ran its local static checks and reported its live browser-prompt case as skipped. The separate app parity and Base UI checks drove real headless Chromium against local fixtures. Live diagnostics, hardware, deployed hosts and release operations were outside this run. [Command output](docs/design-system/phase-1/test-results.txt).

## File inventory

| File | Purpose |
|---|---|
| [app/src/index.html](app/src/index.html) | Loads the namespaced sheet alongside the existing tokens and loads Base UI immediately after React DOM. |
| [app/src/design-system-tokens.css](app/src/design-system-tokens.css) | Generated custom properties. The stylesheet only declares variables on the root. |
| [design-system/tokens.json](design-system/tokens.json) | Verbatim revision 5 source, including semantic roles, recipe notes, reference composites and spring coefficients. |
| [tools/generate-design-tokens.mjs](tools/generate-design-tokens.mjs) | Generates the stylesheet deterministically and checks it for staleness without rewriting it. |
| [tools/test-design-tokens.mjs](tools/test-design-tokens.mjs) | Tests the source/stylesheet relationship, negative freshness check, colour ratios, motion samples, aliases and units. |
| [tools/run-touched-harnesses.mjs](tools/run-touched-harnesses.mjs) | Selects the vendor and token tests when the entry, vendor recipe or token files change. |
| [package.json](package.json) | Adds generate:design-tokens, check:design-tokens, test:design-tokens and dev:foundations. |
| [changes/unreleased/den-design-system-foundations.md](changes/unreleased/den-design-system-foundations.md) | Records phase one in the desktop change notes. |
| [app/src/vendor/base-ui-1.9.0/base-ui.min.js](app/src/vendor/base-ui-1.9.0/base-ui.min.js) | Pinned minified IIFE exporting the frozen BaseUI global. |
| [app/src/vendor/base-ui-1.9.0/LICENSE](app/src/vendor/base-ui-1.9.0/LICENSE) | Upstream Base UI MIT license. |
| [app/src/vendor/base-ui-1.9.0/THIRD_PARTY_NOTICES.md](app/src/vendor/base-ui-1.9.0/THIRD_PARTY_NOTICES.md) | Notices and licenses for bundled dependencies. |
| [app/src/vendor/base-ui-1.9.0/README.md](app/src/vendor/base-ui-1.9.0/README.md) | Provenance, digest, build sizes, React load order and overlay integration notes. |
| [tools/vendor-base-ui/build.mjs](tools/vendor-base-ui/build.mjs) | Builds the subset or compares a fresh build byte-for-byte against the vendor files. |
| [tools/vendor-base-ui/entry.mjs](tools/vendor-base-ui/entry.mjs) | Enumerates the included primitives and exposes their shared global. |
| [tools/vendor-base-ui/package.json](tools/vendor-base-ui/package.json) | Pins the recipe dependencies separately from the app. |
| [tools/vendor-base-ui/package-lock.json](tools/vendor-base-ui/package-lock.json) | Records the resolved recipe dependency tree and integrity digests. |
| [tools/vendor-base-ui/shims/react.cjs](tools/vendor-base-ui/shims/react.cjs) | Binds the bundle to the existing React global. |
| [tools/vendor-base-ui/shims/react-dom.cjs](tools/vendor-base-ui/shims/react-dom.cjs) | Binds the bundle to the existing React DOM global. |
| [tools/vendor-base-ui/shims/react-jsx-runtime.cjs](tools/vendor-base-ui/shims/react-jsx-runtime.cjs) | Provides the JSX runtime over React 18 createElement. |
| [tools/vendor-base-ui/spike.html](tools/vendor-base-ui/spike.html) | Isolated fixture that exercises focus, Escape, portals, slider input and the pinned primitives. |
| [tools/test-base-ui-vendor-browser.mjs](tools/test-base-ui-vendor-browser.mjs) | Runs the spike interaction, error and network checks in Chromium. |
| [tools/design-system/serve-specimen.mjs](tools/design-system/serve-specimen.mjs) | Serves the development specimen and its allowlisted assets on loopback. Production mode refuses startup. |
| [tools/design-system/specimen/index.html](tools/design-system/specimen/index.html) | Accessible document and section structure for the specimen. |
| [tools/design-system/specimen/specimen.css](tools/design-system/specimen/specimen.css) | Responsive specimen presentation using generated variables and local fonts. |
| [tools/design-system/specimen/specimen.js](tools/design-system/specimen/specimen.js) | Draws the token examples and exercises motion and reduced-motion behavior. |
| [tools/design-system/compare-specimen.mjs](tools/design-system/compare-specimen.mjs) | Compares the served design board, computed CSS and source values, exercises the demonstrations, and records paired screenshots. |
| [tools/design-system/compare-home.mjs](tools/design-system/compare-home.mjs) | Uses Home’s authored HTTP and WebSocket fixtures to capture the existing app from both revisions and compare decoded pixels. |
| [REPORT.md](REPORT.md) | Phase handoff and evidence index. |
| [docs/design-system/phase-1/comparison.json](docs/design-system/phase-1/comparison.json) | Canonical values, browser measurements and differences. |
| [docs/design-system/phase-1/home-parity.json](docs/design-system/phase-1/home-parity.json) | Image hashes, loaded runtime and per-viewport pixel counts. |
| [docs/design-system/phase-1/test-results.txt](docs/design-system/phase-1/test-results.txt) | Local test results and reproducible vendor digest. |

The comparison tables link each of the 19 board/specimen plates and each of the eight before-and-after Home screenshots.

## Limits and owner decisions

The design includes interaction rules for interrupted motion, gesture ownership, focus, inert state, confirmations, and release timing. CSS exposes the reusable values. The JSON preserves the behavioral rules for the components that will implement them in later phases. The development specimen demonstrates the timing in isolation.

No unresolved owner decision blocks phase one. The existing owner decisions in the returned design remain the reference for later phases.
