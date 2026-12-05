# Aim, sensing and camera board comparisons

The nine plates pair the original handoff board with the full Home workspace on the locally authored 4 × 4 m scan. The saved switch, owner-marked Presence Pro and lens boxes are bound to the replay’s content revision. The active model supplies fixture 03’s anchor. Each JSON contains the handoff hashes, exact selectors, computed values and unmasked viewport pixel difference.

| Component | Width | Hit target | Board / live centre offset¹ | Changed viewport pixels | Measurements |
| --- | ---: | --- | --- | ---: | --- |
| [aim plate](scan-aim-1440-plate.png) | 1440 | 24 × 24 px | 46, -256 px | 389,214 / 1,296,000 | [JSON](scan-aim-1440.json) · [diff](scan-aim-1440-diff.png) |
| [aim plate](scan-aim-1180-plate.png) | 1180 | 24 × 24 px | 42, -228 px | 323,789 / 967,600 | [JSON](scan-aim-1180.json) · [diff](scan-aim-1180-diff.png) |
| [aim plate](scan-aim-390-plate.png) | 390 | 44 × 44 px | 18, -103 px | 90,087 / 329,160 | [JSON](scan-aim-390.json) · [diff](scan-aim-390-diff.png) |
| [camera plate](scan-camera-1440-plate.png) | 1440 | 24 × 24 px | -90, 15 px | 380,740 / 1,296,000 | [JSON](scan-camera-1440.json) · [diff](scan-camera-1440-diff.png) |
| [camera plate](scan-camera-1180-plate.png) | 1180 | 24 × 24 px | -83, 18 px | 316,865 / 967,600 | [JSON](scan-camera-1180.json) · [diff](scan-camera-1180-diff.png) |
| [camera plate](scan-camera-390-plate.png) | 390 | 44 × 44 px | -52, 18 px | 81,577 / 329,160 | [JSON](scan-camera-390.json) · [diff](scan-camera-390-diff.png) |
| [sensing plate](scan-sensing-1440-plate.png) | 1440 | 24 × 24 px | 168, -337 px | 381,248 / 1,296,000 | [JSON](scan-sensing-1440.json) · [diff](scan-sensing-1440-diff.png) |
| [sensing plate](scan-sensing-1180-plate.png) | 1180 | 24 × 24 px | 152, -302 px | 317,187 / 967,600 | [JSON](scan-sensing-1180.json) · [diff](scan-sensing-1180-diff.png) |
| [sensing plate](scan-sensing-390-plate.png) | 390 | 44 × 44 px | 74, -136 px | 82,179 / 329,160 | [JSON](scan-sensing-390.json) · [diff](scan-sensing-390-diff.png) |

¹ Each pair has equal hit-target dimensions, so the centre and top-left offsets coincide. Offsets are live minus board. All nine targets matched the authored width, height, border radius and computed visibility. Their screen positions follow the admitted room projection. The component boards use a grey button background for invisible keyboard targets, while the workspace puts a transparent hit target over each drawn mark. Those three CSS properties account for the 27 differences among 63 checks. The large viewport pixel differences also include the authored-room geometry, missing household camera imagery and interface readbacks.

The aim plates show selection of a registered modeled head. The gesture frames separately exercise its prospective ray, accepted surface and local readback. The sensing plates show an illustrative pulse from the saved Presence Pro box across the admitted room points. The replay supplies occupancy and XY tracking without registered head-depth joints, so there is no body-contact silhouette or head-to-Perception stem in these captures. The camera plates show the saved optical-origin mark. Victoria’s existing pose guard requires a certified view before a camera flight or exact return can be exercised. Opening this mark leads to the original camera panel and its viewpoint status.

Fixture 03 landed on the authored mesh at (1.13, 3.25, 0.00) m. Fixture 02 painted zones 1 and 2 to 65% and 60%. The receiver recorded zero writes through these steps. The keyboard test covers preview until the initiating key is released, Escape cancellation, local Undo and Redo from the label and Aim page, and the 25 cm Shift+arrow move. Its available named destination is Floor. Sofa, Table and Desk require confirmed saved placements and a reachable matching collision surface. [Gesture frames](../frames/scene.json) · [Keyboard and drawer result](../tests/den-scan-scene.test.mjs.txt)

Reproduce with `DEN_HANDOFF` set to the returned handoff directory and `node tools/design-system/tray-proof/compare-scan-scene.mjs`. The optional width argument selects one viewport.
