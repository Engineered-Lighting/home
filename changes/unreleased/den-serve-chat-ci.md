---
title: Distribute Den Serve browser checks across bounded CI workers
target: internal
type: changed
---

The Den Serve browser suite runs its desktop and phone timing checks on separate workers for the default and previous layouts. The two cross-home Chat recovery scenarios share a worker. The gateway contracts and real coordinator trace also run together. The planner selects all five parts and checks each result under the existing 180-second deadline.
