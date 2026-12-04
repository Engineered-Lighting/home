# Retiring the previous Victoria Den layout

The review stack leaves the original layout available. The decision to change the default or remove it belongs to the owner. These are separate changes.

## Changing the default

In [den-layout-setting.js](app/src/design-system/den-layout-setting.js), change **one line** from `const defaultEnabled = false;` to `const defaultEnabled = true;`. The browser continues to honor an explicit stored `0` or `1`. The setting applies to the unified Victoria Den. Echo, classic Home and Setup keep their existing entry paths.

## What removal would delete

| Candidate in the old Victoria presentation | What still uses it |
|---|---|
| The old room header, Controls / Camera / Chat navigation, fixed side panel and peek sheet in [home-app.jsx](app/src/home-app.jsx) | Echo’s unified Home, Victoria with the setting off, setup, and fallback after a Den module load error. A Victoria-specific removal must keep these callers working. |
| The legacy chat presentation, including `HomeChatSurface`, header, feed and `InputRow` | Echo and classic Home. The opt-in Den draws its own transcript and composer. Both presentations use the real session, slash-command dispatcher, voice, action confirmation and private-review handlers. |
| The separate Victoria camera tab and inspector containers | The new camera detail hosts the original perception surface. Room tools also hosts original inspector controls. Removing those containers without preserving the underlying components would remove features from the new layout. |
| Legacy scan controls, label placement, fixture inspector and aim editor | The optical mapping and operator workflows, geometry, picking, camera gates, model, authenticated write boundary, readback, and undo history are still in use. The new scan reuses those implementations. |
| The layout chooser and `Previous Home` path | The chooser provides rollback per browser. The old layout also serves as fallback when a new UI module cannot load. Decide the replacement rollback and recovery path before deleting either. |
| Old layout screenshots and regression tests | They establish present-day parity and cover Echo, classic, credential setup, native action lifecycles and room tools. Retire only assertions whose last supported caller has been removed. |

## Evidence for the decision

The [phase reports and full feature map](FINAL-REPORT.md) identify what was exercised against synthetic services. Review the phone keyboard with a real mobile keyboard, and the transcript, graph and receiver announcements with a screen reader. The current Victoria registration cannot certify a camera flight. Replacement hardware awaits operator approval after optical verification. The owner can keep the default off while deciding whether those available states meet day-to-day needs.
