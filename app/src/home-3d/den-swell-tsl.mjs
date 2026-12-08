/* Node renderer equivalents of the room and measured body material. Uniform references
 * point to the same engine-owned vectors as the classic and Spark shaders. */
import { Fn, If, float, vec3, vec4, mix, min, max, exp, dot, length, smoothstep, select } from 'three/tsl';

const boundary = Fn(([p,w,gap]) => {
    const d = dot(p.xy,w.xy).sub(w.z);
    const along = p.y.mul(w.x).sub(p.x.mul(w.y));
    const hole = d.lessThan(.17).and(along.greaterThanEqual(gap.x)).and(along.lessThanEqual(gap.y))
        .and(p.z.greaterThanEqual(gap.z)).and(p.z.lessThanEqual(gap.w));
    return select(hole,float(-1),d);
});

function signedEdge(p,u) {
    const edges=[0,1,2,3].map(i => boundary(p,u('uSwellWall'+i),u('uSwellGap'+i)));
    return min(min(edges[0],edges[1]),min(edges[2],edges[3]));
}

export function swellSurfaceNode(base, p, getUniform) {
    const u = name => getUniform(name, 'vec4');
    return Fn(() => {
        const result = vec3(base).toVar(), origin = u('uSwellOrigin');
        If(origin.w.greaterThan(.5), () => {
            const edge = signedEdge(p,u).toVar();
            const floor = u('uSwellFloor'), z = dot(p,floor.xyz).sub(floor.w);
            If(edge.greaterThan(-.045).and(z.greaterThan(-.105)).and(p.z.lessThanEqual(u('uSwellWall0').w)), () => {
                const wall = float(1).sub(smoothstep(.015,.17,edge));
                const range = length(p.sub(origin.xyz)), radii=u('uSwellRadii'), gains=u('uSwellGains');
                const sum=vec3(0).toVar(), weight=float(0).toVar(), trans=float(1).toVar();
                for (const key of ['x','y','z','w']) {
                    const r=radii[key], lag=r.sub(range), front=lag.lessThan(0);
                    const tight=lag.div(select(front,wall.mul(.022).add(.124),wall.mul(.038).add(.215)));
                    const broad=lag.div(select(front,wall.mul(.022).add(.228),wall.mul(.17).add(.51)));
                    const a=gains[key].mul(float(.643).sub(wall.mul(.095)))
                        .mul(exp(tight.mul(tight).negate()).mul(.70).add(exp(broad.mul(broad).negate()).mul(.30)));
                    const crest=mix(vec3(.24,.66,1),vec3(.12,.48,.91),smoothstep(.3,4.25,r));
                    const wake=mix(vec3(.13,.35,.75),vec3(.09,.25,.60),smoothstep(.5,4,r));
                    sum.addAssign(mix(crest,wake,smoothstep(.025,wall.mul(.12).add(.39),lag).mul(.94)).mul(a));
                    weight.addAssign(a); trans.mulAssign(float(1).sub(a));
                }
                const amount=min(float(1).sub(trans),float(.74).sub(wall.mul(.18)));
                const lit=base.mul(float(1).sub(amount.mul(.33))).add(sum.div(max(weight,.00001)).mul(amount.mul(.82)));
                const inside=smoothstep(-.045,-.012,edge).mul(smoothstep(-.105,-.06,z));
                result.assign(mix(base,lit,inside));
            });
        });
        return result;
    })();
}

export function swellBodyWeightNode(p,n,kind,getUniform) {
    const u = name => getUniform(name,'vec4');
    return Fn(() => {
        const result=float(0).toVar(), origin=u('uSwellOrigin'), normalLength=length(n);
        If(origin.w.greaterThan(.5).and(kind.lessThan(.5)).and(normalLength.greaterThan(.1)), () => {
            const delta=origin.xyz.sub(p), range=length(delta);
            const facing=smoothstep(.05,.70,dot(n,delta).div(max(normalLength.mul(range),.0001)));
            const lag=u('uSwellRadii').sub(range);
            const arrival=smoothstep(vec4(-.11),vec4(0),lag);
            const release=vec4(1).sub(smoothstep(vec4(.50),vec4(1.10),lag));
            const s=u('uSwellGains').mul(arrival).mul(release).mul(release);
            const floor=u('uSwellFloor');
            const inside=signedEdge(p,u).greaterThanEqual(0).and(dot(p,floor.xyz).greaterThanEqual(floor.w))
                .and(p.z.lessThanEqual(u('uSwellWall0').w));
            result.assign(select(inside,max(max(s.x,s.y),max(s.z,s.w)).mul(facing).mul(.93),float(0)));
        });
        return result;
    })();
}
