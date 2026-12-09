# Victoria installed-light receiver

The manual service `den_lighting.adjust_installed` accepts owner adjustments for verified, operator-pinned bulbs in an occupied, empty or unknown room. The receiver advertises this with `installed_manual_without_presence_v1` when it has a configured writer ID and at least one matching available bulb. It still checks the direct HA user's entity permission, physical identity, deadline, epoch, visit, control revision, competing controls and measured readback. The occupancy state must come from a configured primary presence integration. An unavailable sensor can report unknown.

The `installed_relative_dim_v1` capability enables a `dim` channel with an integer reduction in percentage points. The receiver uses each approved bulb’s measured level and leaves off bulbs and bulbs already at their minimum alone. It keeps power and colour unchanged and confirms each bulb through physical readback. A wall-off hold still blocks a dim write to its socket.

## Local checks

The receiver test suite runs from a fresh checkout with Python 3.11 or later.

```shell
python -B -m unittest discover -s ha-config/den-owner-lighting -v
```

## Assemble the receiver

The two files under `receiver/` update Victoria receiver revision `e670ce9758c8473396bc5613f424323971501367`. Assembly requires an operator copy of that revision's `ha-config/custom_components/den_lighting` source directory. `upstream.json` pins the complete runtime content for that revision. The builder checks each source file, preserves the original service registration and writes a new archive. The package contains the component's runtime sources. Site configuration and identities stay with the operator.

```shell
python -B ha-config/den-owner-lighting/build_receiver.py PATH_TO_UPSTREAM_COMPONENT packaged-receiver.zip
python -B ha-config/den-owner-lighting/check_upstream.py PATH_TO_UPSTREAM_COMPONENT
```

The second command runs the actual assembled service registration and coordinator policy against an in-memory HA host. It checks absolute and relative brightness adjustments in an empty room and automatic decisions in occupied, empty and unknown rooms.
