# Inference graph and View

The six plates compare the authored ScanFirst imports with the production Home shell. The browser received a synthetic, revision-matched den-live stream through its normal EventSource and a local fixture backend. Each JSON file records the source hashes, measured properties, screenshot hashes and pixel differences. Its four PNG siblings show the reference, app, pixel difference and side-by-side plate.

| Viewport | Graph and four corners | View menu |
| --- | --- | --- |
| 1440 × 900 | [48 of 50 measurements match](graph-1440.json) · [plate](graph-1440-plate.png) | [43 of 43 match](view-menu-1440.json) · [plate](view-menu-1440-plate.png) |
| 1180 × 820 | [48 of 50 measurements match](graph-1180.json) · [plate](graph-1180-plate.png) | [43 of 43 match](view-menu-1180.json) · [plate](view-menu-1180-plate.png) |
| 390 × 844 | [48 of 50 measurements match](graph-390.json) · [plate](graph-390-plate.png) | [43 of 43 match](view-menu-390.json) · [plate](view-menu-390-plate.png) |

All four resting corner boxes match at every width. The graph role uses the owner’s minimum 12 px type size. The board uses 10.5 px with 0.84 px tracking. The app retains the board’s proportional tracking on spaced cards, which computes to 0.96 px at 12 px. The joined phone strip uses normal tracking so “Perception” fits. The full-frame images also show different scene pixels because the app renders the replay’s actual 3D scan while the board uses its authored room image.

The full-shell keyboard test covers roving focus, Home and End, station entry and Escape, the five layer controls, the native room zoom limits, View help and focus return, and the phone’s four stations. Under reduced motion, both top corners move to 12 px as soon as the graph hides. Real screen-reader speech and device touch remain for human verification. [Graph and View test log](../tests/den-scan-chrome.test.mjs.txt)

The checked-in Base UI 1.9.0 bundle exports Toolbar. The pinned build reproduced the bundle byte for byte. Its gzip size is 122,441 bytes, an increase of 686 bytes from Phase 2. [Vendor browser test log](../tests/test-base-ui-vendor-browser.mjs.txt)
