# Chat transcript

Each plate shows one synthetic question submitted through the production composer. The isolated Home Assistant socket returns the answer through the existing intent pipeline. The authored UiChat board receives the same words and observed time. Each comparison covers the scroll surface, gutters, time line, owner bubble and reply.

| Window | Board / Home scroll area | Matched measurements | Changed pixels | Evidence |
| ---: | --- | ---: | ---: | --- |
| 1440 px | 379 × 772 / 379 × 772 px | 38 / 38 | 381 / 292,588 | [Plate](chat-transcript-1440-plate.png) · [Measurements](chat-transcript-1440.json) · [Pixel diff](chat-transcript-1440-diff.png) · [Owner checks](chat-transcript-1440-owner.json) |
| 1180 px | 339 × 692 / 339 × 692 px | 38 / 38 | 381 / 234,588 | [Plate](chat-transcript-1180-plate.png) · [Measurements](chat-transcript-1180.json) · [Pixel diff](chat-transcript-1180-diff.png) · [Owner checks](chat-transcript-1180-owner.json) |
| 390 px | 390 × 294 / 390 × 328 px | 37 / 38 | 30,896 / 127,920 | [Plate](chat-transcript-390-plate.png) · [Measurements](chat-transcript-390.json) · [Pixel diff](chat-transcript-390-diff.png) · [Owner checks](chat-transcript-390-owner.json) |

The board’s phone composer reserves 34 px for its depicted home indicator. Home reads the actual safe-area inset, which measured zero in the 390 px Chromium replay. That leaves 34 additional pixels for the transcript. All three owner-rule checks recorded zero findings, horizontal overflows and visible scrollbars.

The production-shell regression exercises the blank conversation, accepted question, waiting indicator, first streamed words, Stop and a late response. A separate props fixture uses real transcript code to exercise the ten-minute gap, explicit outside provider, elapsed-time disclosure, original interactive event, receiver receipt action, Retry and detail link. The native assistant mock reports answer text; a confirmed physical action requires the corresponding receiver record. [Behavioral result](../tests/den-chat-transcript.test.mjs.txt)

With `DEN_HANDOFF` set to the returned handoff directory, run `node tools/design-system/tray-proof/compare-chat-transcript.mjs`. An optional width selects one plate.
