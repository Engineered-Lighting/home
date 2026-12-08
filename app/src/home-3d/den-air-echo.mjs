// A soft leading edge and a shorter, warmer falloff share one translucent surface.
function createCrestMap(THREE) {
    const width = 160, height = 80;
    const pixels = new Uint8Array(width * height * 4);
    for (let row = 0; row < height; row++) {
        for (let column = 0; column < width; column++) {
            const x = (column + .5) * 2 / width - 1;
            const y = (row + .5) * 2 / height - 1;
            const span = Math.max(0, 1 - x * x);
            const offset = y - (.12 - .48 * x * x);
            const spread = offset > 0 ? .105 + .10 * span : .23 + .20 * span;
            const body = Math.exp(-.5 * (offset / spread) ** 2);
            const crest = Math.exp(-.5 * ((offset - .07) / (.065 + .055 * span)) ** 2);
            const i = (row * width + column) * 4;
            pixels[i] = 255;
            pixels[i + 1] = Math.round(137 + 90 * crest);
            pixels[i + 2] = Math.round(36 + 124 * crest);
            pixels[i + 3] = Math.round(255 * span ** 1.45 * Math.max(.77 * body, crest));
        }
    }
    const texture = new THREE.DataTexture(pixels, width, height, THREE.RGBAFormat);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.needsUpdate = true;
    return texture;
}

// Local Z faces the switch. The center of the curved surface leads its sides.
export function createDenAirEcho(THREE, apartmentRoot, uniforms, visibilityAt) {
    const geometry = new THREE.PlaneGeometry(2, 2, 28, 12);
    const vertices = geometry.getAttribute('position');
    for (let i = 0; i < vertices.count; i++) {
        const x = vertices.getX(i), y = vertices.getY(i);
        vertices.setZ(i, -.74 * x * x - .20 * y * y);
    }
    geometry.computeBoundingSphere();
    const map = createCrestMap(THREE);
    const patches = Array.from({ length: 4 }, (_, index) => {
        const material = new THREE.MeshBasicMaterial({
            map, transparent: true, side: THREE.DoubleSide, depthTest: true, depthWrite: false, toneMapped: false,
        });
        material.forceSinglePass = true;
        const patch = new THREE.Mesh(geometry, material);
        patch.name = 'den-air-echo-' + index;
        patch.visible = false;
        patch.renderOrder = 2;
        patch.raycast = () => {}; // A pulse never takes the pointer away from the plate.
        patch.userData.surfaceVisibility = 1;
        apartmentRoot.add(patch);
        return patch;
    });
    const nextProbeMs = new Float64Array(patches.length);
    const flight = new THREE.Vector3(), side = new THREE.Vector3(), up = new THREE.Vector3();
    const roomUp = new THREE.Vector3(0, 0, 1), basis = new THREE.Matrix4();
    const { smoothstep, clamp } = THREE.MathUtils;

    function hide() {
        for (const patch of patches) {
            patch.visible = false;
            patch.userData.progress = null;
        }
        nextProbeMs.fill(0);
    }

    function update(nowMs, photoMode) {
        const origin = uniforms.uSwellOrigin.value, face = uniforms.uSwellAirFace.value;
        for (let i = 0; i < patches.length; i++) {
            const patch = patches[i], contact = uniforms['uSwellEcho' + i].value;
            const previous = patch.userData.progress;
            patch.visible = false;
            patch.userData.progress = null;
            const travel = uniforms.uSwellEchoRadii.value.getComponent(i);
            const gain = uniforms.uSwellEchoGains.value.getComponent(i);
            if (origin.w < .5 || face.w === 0 || contact.w <= 0 || travel <= 0 || gain <= 0) continue;
            const leg = Math.hypot(origin.x - contact.x, origin.y - contact.y, origin.z - contact.z);
            if (leg <= .08 || travel >= leg) continue;
            const phase = travel / leg;
            flight.set(face.x - contact.x, face.y - contact.y, face.z - contact.z);
            patch.position.set(contact.x, contact.y, contact.z).addScaledVector(flight, phase);

            // Transparent Photo splats do not supply opaque depth everywhere. Bound
            // the extra collision-proxy picks to one per 33 ms per active return.
            if (!photoMode) {
                patch.userData.surfaceVisibility = 1;
                nextProbeMs[i] = 0;
            } else if (previous == null || phase < previous || nowMs >= nextProbeMs[i]) {
                patch.userData.surfaceVisibility = visibilityAt(patch.position);
                nextProbeMs[i] = nowMs + 33;
            }

            flight.normalize();
            side.crossVectors(roomUp, flight);
            if (side.lengthSq() < .0001) side.set(1, 0, 0);
            side.normalize();
            up.crossVectors(flight, side).normalize();
            patch.quaternion.setFromRotationMatrix(basis.makeBasis(side, up, flight));
            const aperture = clamp(.235 + .27 * contact.w, .26, .46);
            const taper = (.70 + .30 * smoothstep(phase, 0, .12)) * (1 - .65 * smoothstep(phase, .73, 1));
            patch.scale.set(aperture * taper, aperture * .67 * taper, aperture * .55 * taper);
            const envelope = .98 * smoothstep(travel, 0, .09) * (1 - .35 * smoothstep(phase, .97, 1));
            patch.material.opacity = gain * envelope * patch.userData.surfaceVisibility;
            patch.userData.progress = phase;
            patch.visible = patch.material.opacity > .001;
        }
    }

    function dispose() {
        for (const patch of patches) {
            patch.removeFromParent();
            patch.material.dispose();
        }
        geometry.dispose();
        map.dispose();
    }
    return { hide, update, dispose };
}
