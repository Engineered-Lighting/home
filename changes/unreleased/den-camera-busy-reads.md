---
title: Retry den camera reads when the gateway is busy
target: web
type: fixed
---

The Victoria den camera retries busy reads and checks camera details less often during recovery. After repeated browser timeouts, it asks the room to make a connection available until the viewer closes.
