# Phase 3 board comparisons

Each plate places the returned design on the left and the opted-in production Home app on the right. One image pixel represents one CSS pixel. The snapshots use the same viewport, vendored Geist fonts and reduced motion. The app opens Victoria through its normal site picker. A local fixture supplies receiver, socket and coordinator reports. [App harness](../../../../tools/design-system/tray-proof/app-shell.mjs)

The reference runner reads the original authored files from `den-canvas/project`, checks byte equality with their rendered-site copies, and fulfills requests for images, fonts and the board runtime locally. The JSON for each plate includes SHA-256 hashes of the authored files, source frame, selectors, measured values and pixel counts. [Reference runner](../../../../tools/design-system/tray-proof/authored-board.mjs) · [Capture and comparison](../../../../tools/design-system/tray-proof/compare-plate.mjs)

## Plates

The tray plate shows the entire screen. Component plates show the named element at its native size. The menu opens from each frame’s place button. The device and notice plates import the original board in its one-component mode at the app’s content width.

| Component | 1440 × 900 | 1180 × 820 | 390 × 844 |
|---|---|---|---|
| Tray and sheet | [sf7-1](tray-1440-plate.png) · [values](tray-1440.json) | [sf1-3](tray-1180-plate.png) · [values](tray-1180.json) | [sf8-3](tray-390-plate.png) · [values](tray-390.json) |
| Rows | [sf7-1](rows-1440-plate.png) · [values](rows-1440.json) | [sf1-3](rows-1180-plate.png) · [values](rows-1180.json) | [sf8-3](rows-390-plate.png) · [values](rows-390.json) |
| Fixture row | [sf7-1](fixture-row-1440-plate.png) · [values](fixture-row-1440.json) | [sf1-3](fixture-row-1180-plate.png) · [values](fixture-row-1180.json) | [sf8-3](fixture-row-390-plate.png) · [values](fixture-row-390.json) |
| Light detail | [sf7-2](detail-1440-plate.png) · [values](detail-1440.json) | [sf1-3](detail-1180-plate.png) · [values](detail-1180.json) | [sf1-4](detail-390-plate.png) · [values](detail-390.json) |
| Device block | [UiDeviceBlocks](device-blocks-1440-plate.png) · [values](device-blocks-1440.json) | [UiDeviceBlocks](device-blocks-1180-plate.png) · [values](device-blocks-1180.json) | [UiDeviceBlocks](device-blocks-390-plate.png) · [values](device-blocks-390.json) |
| Place menu | [sf1-2](navigation-1440-plate.png) · [values](navigation-1440.json) | [sf1-3](navigation-1180-plate.png) · [values](navigation-1180.json) | [sf1-4](navigation-390-plate.png) · [values](navigation-390.json) |
| Offline notice | [UiNotice](notices-1440-plate.png) · [values](notices-1440.json) | [UiNotice](notices-1180-plate.png) · [values](notices-1180.json) | [UiNotice](notices-390-plate.png) · [values](notices-390.json) |

The 21 comparisons measure 1,023 CSS values. 993 match and 30 differ. Every sampled RGBA color matches. Each original PNG, app PNG and per-pixel difference map is stored alongside its plate.

## Reading the differences

- **Role text.** The Light detail uses the owner’s minimum reading size of 12 px. Its authored role label uses 10.5 px. Changes to the label box and the heading geometry are measured below.
- **Camera row.** The authored button uses browser defaults on its outer element and explicit typography on the two text spans. The app’s shared Link button sets typography on the outer element. The label and metadata have the same computed face, size, weight, line height, tracking and color in both renders. The production capture shows Victoria’s reported camera state.
- **Place menu.** The prototype offers two places. The production menu retains the available Home sites and pages. The additional entries account for the taller menu and shift Victoria’s position. The table preserves the fractional trigger-width differences.
- **Device, fixture and Light content.** The mock receiver reports its channels, confirmed levels and binding status. The app shows a reported model only when that information is present. The fixture and decision boards carry their own example state and copy.
- **Offline notice.** The original one-component board draws the inline glyph, status and action. The app places them inside the 41 px notice slot. Corresponding glyph bounds and text and action typography are measured separately from the complete crop.
- **Tray surroundings.** Full-window captures include the room renderer, current rail and surrounding page. The interactive prototype supplies its own scan image and surrounding controls. The exact full-window comparison against the current app with the setting off is recorded separately. [Default-layout parity](../parity/setting-off-parity.json)

## Differing CSS values

Each row groups widths with the same observed values. The JSON files also include the matching values, computed selectors and bounding boxes.

| Component and element | Property | Widths (px) | Board | App |
|---|---|---|---|---|
| Rows / Camera link | `font-size` | 1440, 1180, 390 | `13.3333px` | `13px` |
| Rows / Camera link | `font-weight` | 1440, 1180, 390 | `400` | `500` |
| Rows / Camera link | `line-height` | 1440, 1180, 390 | `normal` | `18px` |
| Rows / Camera link | `letter-spacing` | 1440, 1180, 390 | `normal` | `-0.065px` |
| Light detail / eyebrow | `width` | 1440, 1180, 390 | `35.703125` | `40.8125` |
| Light detail / eyebrow | `font-size` | 1440, 1180, 390 | `10.5px` | `12px` |
| Light detail / eyebrow | `letter-spacing` | 1440, 1180, 390 | `0.84px` | `0.96px` |
| Place menu / place | `width` | 1440, 1180 | `114.96875` | `114.65625` |
| Place menu / menu | `height` | 1440, 1180 | `68` | `525` |
| Place menu / menuItem | `y` | 1440, 1180 | `88` | `120` |
| Place menu / place | `width` | 390 | `122.96875` | `122.65625` |
| Place menu / menu | `height` | 390 | `84` | `665` |
| Place menu / menuItem | `y` | 390 | `156` | `200` |

## Pixel differences

Pink marks every changed RGBA pixel, including the part of the larger image outside its counterpart. Each number links to its difference image. The data filenames above give total compared pixels, bounds, native image dimensions and point samples.

| Region | 1440 px | 1180 px | 390 px |
|---|---:|---:|---:|
| Tray and sheet | [558,429](tray-1440-diff.png) | [469,587](tray-1180-diff.png) | [179,956](tray-390-diff.png) |
| Rows | [1,173](rows-1440-diff.png) | [1,173](rows-1180-diff.png) | [728](rows-390-diff.png) |
| Fixture row | [2,415](fixture-row-1440-diff.png) | [2,272](fixture-row-1180-diff.png) | [1,934](fixture-row-390-diff.png) |
| Light detail | [9,963](detail-1440-diff.png) | [11,365](detail-1180-diff.png) | [8,340](detail-390-diff.png) |
| Device block | [7,186](device-blocks-1440-diff.png) | [6,655](device-blocks-1180-diff.png) | [7,221](device-blocks-390-diff.png) |
| Place menu | [92,403](navigation-1440-diff.png) | [92,403](navigation-1180-diff.png) | [149,258](navigation-390-diff.png) |
| Offline notice | [10,588](notices-1440-diff.png) | [9,588](notices-1180-diff.png) | [10,862](notices-390-diff.png) |

## Owner geometry

All 29 assertions pass. The wide sidecar is 380 × 900 at x 1060. The narrow sidecar is 340 × 820 at x 840. The mid-detent phone sheet is 390 × 481 at y 363. D44 gives Back a 40 px row on desktop and 44 px on phone. D47 supplies a 24 px scrolling foot before the simulated zero safe-area inset. D48 contributes 15 px inside the sidecar’s 1 px edge and 16 px on the sheet. D50 gives the phone’s grabber a 20 px band with white ink at 45% opacity. The D57 notice slot measures 41 px at all three sizes. [Wide assertions](rules-1440.json) · [Narrow assertions](rules-1180.json) · [Phone assertions](rules-390.json)

To reproduce the captures, set `DEN_HANDOFF` to the extracted handoff folder containing `den-canvas/project`, `render-site` and `scan-render`. From the worktree run `node tools/design-system/tray-proof/compare-tray.mjs`. Append a viewport width to run one size.
