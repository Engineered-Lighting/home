# Owner lighting contracts

A signed-in Home user can adjust one independently approved Den bulb or the approved group when occupancy is on, off or unknown. A confirmed single-bulb brightness or warmth change can be saved under Reading, Resting or Working. The stored setting comes from receiver readback. Undo removes that preference and makes no lamp call.

The gateway uses the separately enabled installed-control capability, a signed-in session, same-origin request checks, write opt-in, a server-held credential and a loopback upstream. The tracker accepts physical targets only when the witnessed mapping, current receiver identity, approval and readbacks agree. The receiver checks direct caller identity, entity permission, deadline, revision, wall holds and device capability. Replacements remain unavailable until the operator independently approves the new identity. The tray has no approval privilege.

The automation coordinator keeps its occupied-room rules. The owner endpoint is separate from scheduled decisions and virtual control. This branch saves and enumerates lessons in the existing durable format. Automatic scene selection on this main-based stack does not consume new lessons. The preference survives for use by compatible planners.

## Local verification

The tracker and lighting regression run passed 70 tests, the receiver passed six, and the gateway and coordinator-panel run passed ten. The existing lighting-brain gateway suite passed 59 checks, Home services passed 33, and security containment passed 19. The assembled receiver's registered manual service accepted an empty-room adjustment with a fake measured readback. The same receiver's automatic coordinator refused both empty and unknown rooms.

[Captured output](../../proof/den-contracts/backend-tests.txt) · [Assembled receiver checks](../../proof/den-contracts/receiver-results.txt) · [Receiver package prerequisites](../../ha-config/den-owner-lighting/README.md)

## Integration prerequisites

The current GitHub main branch does not contain Victoria's installed Home Assistant component. The reviewed two-file update assembles against the operator's matching source tree and verifies the pinned file hashes before writing a package. Installing that component, provisioning credentials, witnessing socket mappings and updating operator pins are separate operational actions. All checks for this branch used workstation fixtures or local replay.
