---
title: Run Den Serve Chat recovery in its own CI worker
target: internal
type: changed
---

The Den Serve browser suite runs its two cross-home Chat recovery scenarios in a third worker. The planner selects all three parts together and checks each result under the existing 180-second deadline.
