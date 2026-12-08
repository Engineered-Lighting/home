---
title: Confirm Echo Park light changes more reliably
target: web
type: fixed
---

Echo Park controls use their live state feed before asking Home Assistant to read back a change. If Home Assistant loses the acknowledgment, Home reports the outcome as unknown and checks the current state without repeating the command.
