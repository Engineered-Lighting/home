---
title: Spread touched-surface CI across 24 workers
target: internal
type: changed
---

Pull requests now distribute the touched-surface test plan across 24 workers. Each worker has ten minutes, and the required aggregate verifies that their receipts cover every planned check exactly once.

The touched workers use the Ubuntu 24.04 runner image to keep browser dependency and renderer setup on a consistent Linux release.
