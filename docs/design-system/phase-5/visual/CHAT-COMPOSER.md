# Chat composer and Commands

The `chat-view`, `chat-menu` and `chat-commands` plates compare the production Victoria tray or sheet with the authored UiChat one-mode import at 1440, 1180 and 390 CSS pixels. UiChat imports UiTextField for the writing box. Each plate has the board, mounted crop, pixel difference and a JSON record of computed styles, geometry and board source hashes. The app uses the local HA and fixture replays.

| Component | Properties checked at each width | 1440 differences | 1180 differences | 390 differences |
| --- | ---: | ---: | ---: | ---: |
| Composer and text field | 28 | 1 | 1 | 3 |
| Chat menu | 16 | 0 | 0 | 0 |
| Commands detail | 27 | 0 | 0 | 0 |

The three composer states at each width include owner checks for the visible tray, the portalled menu and the native writing field. Each of the nine records has zero rule findings, horizontal overflows and visible scrollbars. Across these nine plates and the three transcript plates, 321 of 327 measured properties match. The [verification log](../tests/visual-verification.txt) records the 364 owner-rule samples, per-plate pixel differences and checked image digests.

The trusted app configuration in the replay disables voice. Its disabled microphone is #808080 at all widths. The board depicts an available microphone in #ededed. The component test enables a mocked voice toggle and checks the pressed state, Escape and the absence of typed input from voice.

The phone board includes a 34px home-indicator inset. Chromium supplies a zero bottom safe-area inset in the 390px window. The resulting resting composer has 16px bottom padding and a 76px total height, compared with 50px and 110px on the board. The field itself is 52px tall in both. The production input uses the specified 13px text at all three widths.

The Commands row for `/why` uses “How the last reply was routed” from text-field §4.3 and UiTextField. UiChat's static Commands specimen uses “answer” in the same position. The full command listing comes from the app's current catalogue, including its descriptions and existing mobile filtering. The per-pixel JSON includes text rasterisation and the differing surface behind the menu's rounded corners.

Run `node tools/design-system/tray-proof/chat-composer-plates.mjs` with `DEN_HANDOFF` pointing to the extracted design handoff. A single width can be passed as an argument. The nine mounted and field-model regression results, including the wait for verified Home identity, are in `../tests/composer.txt`. Real iOS keyboard animation, iOS focus zoom and the spoken command list in VoiceOver and NVDA require human verification.
