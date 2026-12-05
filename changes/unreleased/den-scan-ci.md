---
title: Run Den controls checks independently in CI
target: internal
type: fixed
---

CI distributes the Den control test files across its existing workers and checks that each file ran exactly once. The scan and aim browser tests can load code compiled from the checked-out JSX while retaining their existing interaction deadlines.
