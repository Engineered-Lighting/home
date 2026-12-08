---
title: Retry room pack loading after a connection timeout
target: web
type: fixed
---

Home retries the room pack index once if a connection fails during startup. A successful retry opens the registered room in the same tab.
