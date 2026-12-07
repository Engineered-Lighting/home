// Illustrative Den light in display RGB. Registered positions use the Z-up apartment frame.
export const DEN_DISPLAY_POOLS_GLSL = /* glsl */ `
vec3 denLampPool(vec3 point, vec4 lamp, vec3 color) {
    vec3 delta = lamp.xyz - point;
    if (delta.z <= 0. || lamp.w <= 0.) return vec3(0.);
    float pool = exp(-dot(delta.xy,delta.xy)/(.42+.50*delta.z))*min(1.,delta.z+.2);
    return color*(.45*pool*lamp.w/(.85*2.4));
}
vec3 denSpotPool(vec3 point, vec4 target) {
    if (target.w <= 0.) return vec3(0.);
    vec3 offset = point-target.xyz;
    return vec3(95.,120.,155.)/255.*(target.w/(1.6*1.92))*exp(-dot(offset,offset)/.24);
}
`;
