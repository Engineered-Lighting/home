# Phase 4 board comparisons

Each JSON file gives the authored frame, viewport, source hashes and measured values for its board and app selectors. Each `-plate.png` places the two views together. Each `-diff.png` retains pixel differences for inspection. The [gate index](../gate-index.json) lists every measured difference by component and property.

| Component | 1440 px | 1180 px | 390 px |
|---|---|---|---|
| Fixture mark and pool | [Plate](../fixtures/scan-fixture-1440-plate.png) | [Plate](../fixtures/scan-fixture-1180-plate.png) | [Plate](../fixtures/scan-fixture-390-plate.png) |
| Label, readout and receipt | [Plate](../fixtures/scan-label-1440-plate.png) | [Plate](../fixtures/scan-label-1180-plate.png) | [Plate](../fixtures/scan-label-390-plate.png) |
| Aim | [Plate](scan-aim-1440-plate.png) | [Plate](scan-aim-1180-plate.png) | [Plate](scan-aim-390-plate.png) |
| Sensing | [Plate](scan-sensing-1440-plate.png) | [Plate](scan-sensing-1180-plate.png) | [Plate](scan-sensing-390-plate.png) |
| Camera | [Plate](scan-camera-1440-plate.png) | [Plate](scan-camera-1180-plate.png) | [Plate](scan-camera-390-plate.png) |
| Graph and corners | [Plate](graph-1440-plate.png) | [Plate](graph-1180-plate.png) | [Plate](graph-390-plate.png) |
| View menu | [Plate](view-menu-1440-plate.png) | [Plate](view-menu-1180-plate.png) | [Plate](view-menu-390-plate.png) |

The graph uses the owner’s 12 px minimum for the role text. The authored graph uses 10.5 px. The desktop/narrow label tracking follows the larger font and the folded phone label uses normal tracking. The remaining recorded differences concern the positions of scan targets in the registered test room and transparent hit controls over the rendered geometry. [Scene measurements](SCENE.md) · [Fixture and label measurements](../fixtures/README.md)
