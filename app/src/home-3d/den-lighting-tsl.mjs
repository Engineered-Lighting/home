// The same registered Z-up receiver math used by pointcloud.js and den-display-pools.mjs.
import { Fn, If, Loop, vec3, abs, dot, exp, inverseSqrt, max, min, pow, select,
    smoothstep, sRGBTransferOETF } from 'three/tsl';

export function denCustomLightNode(point, normal, enabled, sources, axes, tints) {
    return Fn(() => {
        const sum = vec3(0).toVar();
        If(enabled.greaterThanEqual(0.5), () => {
            Loop({ end: 4, name: 'fixture' }, ({ fixture }) => {
                const source = sources.element(fixture);
                const ray = point.sub(source.xyz).toVar();
                const d2 = dot(ray, ray).toVar();
                If(source.w.greaterThanEqual(0.5).and(d2.lessThanEqual(100)), () => {
                    const dir = ray.mul(inverseSqrt(max(d2, 0.0001))).toVar();
                    const gain = abs(dot(normal, dir)).mul(0.60).add(0.40).div(d2.mul(0.55).add(1)).toVar();
                    Loop({ end: 8, name: 'channel' }, ({ channel }) => {
                        const index = fixture.mul(8).add(channel);
                        const axis = axes.element(index);
                        If(axis.w.greaterThan(0), () => {
                            const alignment = dot(dir, axis.xyz);
                            const lobe = select(channel.equal(7), smoothstep(0.978148, 0.994522, alignment).mul(2.5),
                                select(channel.equal(6), smoothstep(0.208, 0.866, alignment).mul(1.8),
                                    pow(max(0, alignment), 3).mul(0.85)));
                            sum.addAssign(gain.mul(tints.element(index).rgb).mul(axis.w).mul(lobe));
                        });
                    });
                });
            });
        });
        return sum;
    })();
}

export function denDisplayPoolsNode(point, bulbs, colors, target) {
    return Fn(() => {
        const sum = vec3(0).toVar();
        Loop(4, ({ i }) => {
            const lamp = bulbs.element(i);
            const delta = lamp.xyz.sub(point).toVar();
            If(delta.z.greaterThan(0).and(lamp.w.greaterThan(0)), () => {
                const pool = exp(dot(delta.xy, delta.xy).negate().div(delta.z.mul(0.50).add(0.42)))
                    .mul(min(1, delta.z.add(0.2)));
                sum.addAssign(sRGBTransferOETF(colors.element(i).rgb).mul(0.45).mul(pool).mul(lamp.w).div(0.85 * 2.4));
            });
        });
        If(target.w.greaterThan(0), () => {
            const offset = point.sub(target.xyz).toVar();
            sum.addAssign(vec3(95, 120, 155).div(255).mul(target.w.div(1.6 * 1.92))
                .mul(exp(dot(offset, offset).negate().div(0.24))));
        });
        return sum;
    })();
}
