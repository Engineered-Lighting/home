# Scan fixtures and labels

The six comparison plates pair the authored ScanFirst fixture and label imports with the mounted Home shell. Each width has a board crop, app crop, difference image and JSON measurements. All 72 sampled properties matched across 1440, 1180 and 390 px. The checks cover the 9 × 13 px installed bulb, name, socket number, confirmed value, Undo and the 12 px status glyph.

The backgrounds differ visibly. The board uses per-bulb photographic bakes from its fixed camera. The running app projects a qualitative floor wash from the registered socket through the live camera, using the apartment renderer’s standard 60° downward footprint. The test room contains authored geometry. Its surfaces and its device bodies differ from the photographed den. Each JSON records the exact changed-pixel count and bounds.

The mouse and touch frame runs start with a confirmed 40% reading, catch the projected ring, and preview 60%. The mock receiver sees its first write on release. On the phone the finger holds for 420 ms to arm and keeps its final value for at least 100 ms. The failure frames retain the last confirmed brightness. Their frame IDs, command histories and screenshots live in the sibling `frames` directory.

The mounted keyboard checks cover N and P between devices, keyboard preview and Escape, send on key-up, local Undo, retry, and focus return. Phone checks measure the 44 px fixture target and hit-test the receipt action. Closing the tray transfers an unresolved physical failure to the room label. A retry from that label speaks in the room.

Run `node --test tools/design-system/tests/den-scan-fixtures.test.mjs` for the geometry and mounted-input tests. Run `node tools/design-system/tray-proof/scan-frames.mjs level` and `node tools/design-system/tray-proof/scan-frames.mjs phone` for the interaction evidence. Set `DEN_HANDOFF` to the extracted design folder and run `node tools/design-system/tray-proof/scan-fixture-plates.mjs` for the visual comparisons. All three runners use local replay data.
