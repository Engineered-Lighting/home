# Base UI 1.9.0, Home's subset

`base-ui.min.js` is one minified IIFE of the Base UI parts Home uses. It sets
one global, `window.BaseUI`, and runs on Home's React 18.3.1 UMD globals.
Home loads the classic script immediately after React DOM in
`app/src/index.html`. The vendor proof and the core control specimens exercise the exported parts.

- **Package:** `@base-ui/react` 1.9.0, pinned exactly. The package was
  previously called `@base-ui-components/react`.
- **Global:** a frozen `window.BaseUI` holding `version`, plus `Slider`,
  `Switch`, `Toggle` (the items of a Toggle Group), `ToggleGroup`, `Tabs`,
  `Toolbar`, `ScrollArea`, `Drawer`, `Popover`, `Menu`, `Tooltip`, `Toast`, `Button`, `Checkbox`, `Select` and `Field`.
- **Licence:** MIT, Copyright (c) 2019 Material-UI SAS (see `LICENSE`). The
  bundle also contains MIT-licensed code from `@base-ui/utils`,
  `@floating-ui/*`, `reselect` and `use-sync-external-store`. Their texts are in
  `THIRD_PARTY_NOTICES.md`.

## Loading

Load it as a classic script after React:

```html
<script src="./vendor/react-18.3.1/react.production.min.js"></script>
<script src="./vendor/react-18.3.1/react-dom.production.min.js"></script>
<script src="./vendor/base-ui-1.9.0/base-ui.min.js"></script>
```

The bundle has no React of its own. Its `react`, `react-dom` and
`react/jsx-runtime` imports are shims over `window.React` and `window.ReactDOM`,
so the page keeps a single React. React 18's UMD build has no `jsx-runtime`, so
that shim rebuilds it over `createElement`. If the bundle loads before React, it
throws an error naming the missing file.

Window-global JSX uses the parts directly, for example
`<BaseUI.Slider.Root onValueCommitted={commit}>`.

## Size

| Build | Raw | gzip -9 | brotli 11 |
| --- | --- | --- | --- |
| This subset | 375,328 B | **126,505 B (126.5 kB)** | 106,712 B |
| Whole library, same build | 549,270 B | 182,271 B (182.3 kB) | 148,014 B |

- **sha256:** `b4289c286b35f50609607137d8c85290570afed936af9365137fb47f2cef63e8`.
- **Modules:** 601 in the subset, against 880 in the whole library.

What each part added to the original phase-one subset (gzip):

| Part | Adds |
| --- | --- |
| Menu | 21.3 kB |
| Drawer | 17.4 kB |
| Slider | 6.5 kB |
| Toast | 6.4 kB |
| Tooltip | 3.9 kB |
| Popover | 3.1 kB |
| Tabs | 2.9 kB |
| Switch | 1.0 kB |
| Toggle | 0.3 kB |
| Toggle Group | 0.3 kB |

The remaining 43.5 kB is popup, focus and positioning code shared between
parts.

## Rebuilding

The recipe lives in `tools/vendor-base-ui/`. It has its own `package.json` and
`package-lock.json`, pinning `@base-ui/react` 1.9.0 and esbuild 0.28.2, and is
separate from the root install. Run these from that folder:

```sh
npm ci
node build.mjs                # writes base-ui.min.js, LICENSE, THIRD_PARTY_NOTICES.md here
node build.mjs --check        # fails if these files differ from a fresh build
node build.mjs --report-full  # also sizes the whole library
```

The build is byte-reproducible, and `--check` passes after a clean `npm ci`.

- **Adding or dropping a part:** edit `entry.mjs`.
- **Upgrading:** bump `@base-ui/react` in `package.json`, rename this folder to
  match, rebuild and rerun the proof.
- **New React imports:** if Base UI imports any `react` or `react-dom` path
  other than the three shims, the build fails on purpose. Write a shim before
  you upgrade.

## Proof

Run `node --test tools/test-base-ui-vendor-browser.mjs`. It needs the root
`npm ci`, for Playwright. The test drives `tools/vendor-base-ui/spike.html`, an
unstyled page that loads Home's own React, Babel and `home-overlay.js`, using
real pointer and keyboard input. It checks that:

- A slider drag fires `onValueCommitted` exactly once, on release.
- A `modal={false}` Drawer leaves the page usable: no focus trap, no `inert`,
  and no scroll lock.
- Escape closes the Drawer, Popover, Menu and Tooltip. Focus returns to the
  trigger of the Drawer, Popover and Menu.
- The other parts work, with no errors and no network use.

`tools/run-touched-harnesses.mjs` runs the proof when this folder, the recipe,
React, Babel or `home-overlay.js` change.

## Before wiring it in

- **Escape:** `home-overlay.js` owns Escape with a capture-phase window
  listener. A Home layer under a Base UI popup takes the press, and the popup
  never sees it. While a Base UI popup is open, push a passive HomeOverlay layer
  whose `onEscape` returns `false`. Home then passes the press on, and Base UI
  closes the popup. The proof page's `TrayProof` shows this.
- **Stacking:** popups portal to `<body>`. `isolation: isolate` on `#root` keeps
  Home's own z-indexes inside `#root` below them. However, Home's panels that
  portal to `<body>` (z-index 1100 to 2100) still cover Base UI popups. Give
  the popups a container or z-index above those panels, or don't open the two
  together.
- **React 19-only APIs:** the built bundle references none. It uses
  `React.forwardRef` throughout, so refs work on React 18. It reads
  `React.version` to choose its React 18 paths for `inert` and element refs.
  The phase-two Select proof exercises its portal on this React 18 runtime. Recheck
  style insertion before adding ScrollArea.
