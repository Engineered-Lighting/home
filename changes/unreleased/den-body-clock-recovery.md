---
title: Recover the Den body view after a missed stream clock
target: web
type: fixed
---

The Den body view can resume drawing fresh camera measurements when the room canvas is briefly hidden during startup or an open stream misses its initial clock.

Save timing now includes the body connection state and counts of received, ignored, and invalid packets to help diagnose a missing figure.
