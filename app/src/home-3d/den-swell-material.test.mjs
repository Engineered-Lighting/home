import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from '../vendor/three-0.180.0/three.module.js';
import { createDenSwellClock, DEN_SWELL_PLATE_ID, DEN_SWELL_PRO_ID, DEN_SWELL_SOURCE_LABEL } from '../home-den-long-swell-clock.mjs';
import { createSwellPresentation, createSwellUniforms, measuredSwellVisibility, registeredSwellRegion, swellRadius } from './den-swell-material.mjs';

const references = {
    confirmed: true,
    floor: {normal: [0,0,1], offset_m: 0},
    walls: [[1,0,0],[0,1,0],[-1,0,-4],[0,-1,-3]].map(([x,y,offset_m]) => ({normal_xy: [x,y],offset_m})),
};
const labels = {content_revision: 'authored', labels: [
    {id: DEN_SWELL_PLATE_ID, status: 'suggested', box: {centre_m: [0,1,1]}},
    {kind: 'opening', box: {centre_m: [0,2,1], size_m: [1,.04,2], yaw_deg: 90}},
]};

test('binds the saved marker and registered aperture in room metres and rejects another revision', () => {
    const region = registeredSwellRegion(labels,'authored',references,DEN_SWELL_PLATE_ID);
    assert.deepEqual(region.origin,[0,1,1]);
    assert.deepEqual(region.face,region.origin);
    const box = { centre_m:[0,1,1], size_m:[.18,.03,.12], yaw_deg:-90 };
    const wallPlate = registeredSwellRegion({ ...labels, labels:[{id:DEN_SWELL_PLATE_ID,box}] },'authored',references,DEN_SWELL_PLATE_ID);
    assert.deepEqual(wallPlate.face,[.03*.502,1,1]);
    assert.deepEqual(region.walls[0],[1,0,0]);
    assert.ok(Math.abs(region.gaps[0][0]-1.475) < 1e-9);
    assert.ok(Math.abs(region.gaps[0][1]-2.525) < 1e-9);
    assert.equal(registeredSwellRegion(labels,'another',references,DEN_SWELL_PLATE_ID),null);
    assert.equal(registeredSwellRegion(labels,'authored',{...references,confirmed:false},DEN_SWELL_PLATE_ID),null);
    assert.equal(registeredSwellRegion({...labels,labels:[]},'authored',references,DEN_SWELL_PLATE_ID),null);
});

test('hover emits from the plate immediately, then draws the outgoing waves until exit or a registration change', () => {
    let time = 0;
    const clock = createDenSwellClock({now: () => time});
    const view = createSwellPresentation(createSwellUniforms(THREE),'authored',clock,DEN_SWELL_PLATE_ID);
    assert.equal(view.setHovered(true,labels,references),true);
    assert.equal(view.sourceLabel,DEN_SWELL_SOURCE_LABEL);
    assert.equal(view.uniforms.uSwellOrigin.value.w,1);
    assert.deepEqual(view.uniforms.uSwellRadii.value.toArray(),[0,-10,-10,-10]);
    time = 1390;
    view.update(references);
    assert.equal(view.uniforms.uSwellOrigin.value.w,1);
    assert.deepEqual(view.uniforms.uSwellRadii.value.toArray(),[swellRadius(.19),swellRadius(1.39),-10,-10]);
    assert.deepEqual(view.uniforms.uSwellGains.value.toArray(),[.18,1,0,0]);
    time = 5700;
    view.update(references);
    assert.equal(view.uniforms.uSwellGains.value.x,1,'recover when the opening pulse finds no body');
    assert.equal(view.uniforms.uSwellReceiverGain.value,0);
    view.setHovered(false);
    assert.equal(view.uniforms.uSwellOrigin.value.w,0);
    view.setHovered(true,labels,references);
    view.update({...references});
    assert.equal(clock.active,false);
    assert.equal(view.uniforms.uSwellOrigin.value.w,0);
});

test('a single scan pulse needs a qualified measured return and completes after its strike', () => {
    let time = 0, contact = null;
    const uniforms = createSwellUniforms(THREE);
    const view = createSwellPresentation(uniforms,'authored',createDenSwellClock({now: () => time}));
    assert.equal(view.setHovered(true,labels,references,2.4,DEN_SWELL_PLATE_ID,
        {once:true,getContact:() => contact}),true);
    uniforms.uSwellContact.value.set(.7,1,1,.6); // a previous layout's contact is unqualified
    function tick(until) { while (time < until) { time += 20; view.update(references); } }
    tick(620);
    assert.equal(uniforms.uSwellEchoGains.value.x,0);
    contact = new THREE.Vector4(1.8,1,1,.55);
    tick(1680);
    assert.ok(uniforms.uSwellEchoRadii.value.x > 0);
    assert.deepEqual(uniforms.uSwellEcho0.value.toArray(),contact.toArray());
    assert.equal(uniforms.uSwellRadii.value.y,-10);
    contact = null;
    tick(1700);
    assert.equal(uniforms.uSwellEchoGains.value.x,0,'expiry removes the in-flight return');
    tick(4800);
    assert.equal(view.active,false);
    assert.equal(uniforms.uSwellOrigin.value.w,0);
});

test('a nearer measured or held surface shadows only a closely aligned sample on the switch ray', () => {
    const frame = {n: 6, pos: [1,0,0, 1.2,0,0, 1.15,.04,0, 1.03,0,0, 0,1,0, 0,1.2,0],
        kind: [0,0,0,0,5,0], alpha:[1,1,1,1,1,1]};
    const exposed = new Float32Array(frame.n);
    measuredSwellVisibility(frame,{x:0,y:0,z:0},exposed);
    assert.deepEqual([...exposed],[1,0,1,1,0,0]);
    frame.alpha[4]=0;
    measuredSwellVisibility(frame,{x:0,y:0,z:0},exposed);
    assert.equal(exposed[5],1);
});

test('only a confirmed owner-placed Pro on the current Den scan can start its pulse', () => {
    const fixture = { id:DEN_SWELL_PRO_ID, kind:'other', made_by:'owner', status:'confirmed', on_wall:false,
        box:{centre_m:[2,2,.8], size_m:[.1,.1,.1], yaw_deg:0} };
    const document = { ...labels, home:'den', room_id:'den', labels:[...labels.labels,fixture] };
    const region = doc => registeredSwellRegion(doc,'authored',references,DEN_SWELL_PRO_ID);
    assert.deepEqual(region(document).origin, fixture.box.centre_m);
    assert.deepEqual(region(document).face, fixture.box.centre_m, 'return ends at the pick, independent of yaw');
    assert.equal(region({...document, labels:labels.labels}), null);
    assert.equal(region({...document, room_id:'another'}), null);
    assert.equal(region({...document, content_revision:'old_scan'}), null);
    assert.equal(region({...document, labels:[fixture,fixture]}), null);
    for (const change of [{status:'suggested'}, {made_by:'system'}, {kind:'opening'},
        {box:{...fixture.box, centre_m:null}}, {box:{...fixture.box, size_m:[.1,0,.1]}}]) {
        assert.equal(region({...document, labels:[{...fixture,...change}]}), null);
    }
});

test('source handover clears a returning echo and stale contact; a late leave cannot cancel the new source', () => {
    let ms=0;
    const clock=createDenSwellClock({now:()=>ms}), u=createSwellUniforms(THREE);
    const view=createSwellPresentation(u,'authored',clock,DEN_SWELL_PLATE_ID);
    const pro={id:DEN_SWELL_PRO_ID,kind:'other',made_by:'owner',status:'confirmed',on_wall:false,
        box:{centre_m:[2,1,.8],size_m:[.1,.1,.1],yaw_deg:0}};
    const doc={...labels,home:'den',room_id:'den',labels:[...labels.labels,pro]};
    assert.equal(view.setHovered(true,doc,references,2.4),true);
    u.uSwellContact.value.set(1,1,1,.44);
    while (ms<1000) {ms+=20;view.update(references);}
    assert.ok(u.uSwellEchoRadii.value.x>=0, 'an actual rendered return was in flight');
    assert.equal(view.setHovered(true,doc,references,2.4,DEN_SWELL_PRO_ID),true);
    assert.equal(view.sourceId,DEN_SWELL_PRO_ID);
    assert.deepEqual(u.uSwellAirFace.value.toArray(),[2,1,.8,1]);
    assert.deepEqual(u.uSwellRadii.value.toArray(),[0,-10,-10,-10]);
    assert.deepEqual(u.uSwellEchoGains.value.toArray(),[0,0,0,0]);
    assert.equal(u.uSwellContact.value.w,0);
    view.setHovered(false,null,null,null,DEN_SWELL_PLATE_ID);
    assert.equal(view.active,true);
    ms+=100;
    view.setHovered(true,doc,references,2.4,DEN_SWELL_PRO_ID);
    assert.ok(u.uSwellRadii.value.x>0, 'repeat activation of the same source preserves its clock');
    u.uSwellContact.value.set(2.5,1,.8,.44);
    while (ms<1850) {ms+=10;view.update(references);}
    assert.ok(u.uSwellEchoRadii.value.x>=0, 'measured contact also returns to the Pro');
    view.setHovered(true,doc,references,2.4,DEN_SWELL_PLATE_ID);
    assert.equal(view.sourceId,DEN_SWELL_PLATE_ID);
    assert.equal(u.uSwellReceiverGain.value,0);
    assert.equal(view.setHovered(true,doc,references,2.4,'l-unknown'),false);
    assert.equal(view.active,false);
    assert.equal(view.sourceId,null);
});

function echoFixture() {
    let ms=0;
    const refs={...references,walls:references.walls.map((w,i)=>i===2?{...w,offset_m:-7}:w)};
    const uniforms=createSwellUniforms(THREE);
    const view=createSwellPresentation(uniforms,'authored',createDenSwellClock({now:()=>ms}),DEN_SWELL_PLATE_ID);
    view.setHovered(true,labels,refs,2.3);
    return {
        uniforms,view,
        advance(target,step=20) {
            while(ms<target){ms=Math.min(ms+step,target);view.update(refs);}
        },
        echoes(){
            return uniforms.uSwellEchoRadii.value.toArray().flatMap((radius,i)=>
                radius<0?[]:[{radius,source:uniforms['uSwellEcho'+i].value.toArray()}]);
        },
    };
}

test('the blue body contact gets its own beat before the warm return departs', () => {
    const f=echoFixture();
    f.uniforms.uSwellContact.value.set(3,1,1,.44);
    let contactMs=0;
    for (let t=10;t<=2500;t+=10) {
        f.advance(t,10);
        if (f.echoes().length) { contactMs=t; break; }
    }
    assert.ok(contactMs>0);
    f.advance(contactMs+140,10);
    assert.equal(f.echoes()[0].radius,0);
    f.advance(contactMs+210,10);
    assert.ok(f.echoes()[0].radius>0);
});

test('each return freezes the contacted camera surface and reaches the plate after its outgoing wave expires', () => {
    const f=echoFixture(),contact=f.uniforms.uSwellContact.value;
    contact.set(6,1,1,.44);
    f.advance(3000);
    assert.equal(f.echoes().length,0);
    f.advance(3650);
    const first=f.echoes()[0];
    assert.deepEqual(first.source,[6,1,1,.44]);
    contact.set(5.5,1,1,.31);
    f.advance(5100);
    assert.deepEqual(f.echoes().map(e=>e.source[0]),[6,5.5]);
    let arrived=false;
    for(let t=5120;t<=6800;t+=20){
        f.advance(t);
        arrived ||= f.echoes().some(e=>e.source[0]===6 && Math.abs(e.radius-6)<.07);
    }
    assert.ok(arrived,'the first far-room return crossed the receiver after 4.75 seconds');
    f.view.stop();
    assert.deepEqual(f.echoes(),[]);
});

test('a missing cloud, excluded opening or long frame gap cannot manufacture a reflection', () => {
    const f=echoFixture(),contact=f.uniforms.uSwellContact.value;
    f.advance(1600); // The first wave has already crossed this location.
    contact.set(1,1,1,.35);
    f.advance(1720);
    assert.deepEqual(f.echoes(),[]);
    f.advance(2050);
    assert.ok(f.echoes().length);
    contact.w=0;
    f.advance(2070);
    assert.deepEqual(f.echoes(),[]);
    contact.set(0,2,1,.35);
    f.advance(6500);
    assert.deepEqual(f.echoes(),[]);
    contact.set(2.5,1,1,.35);
    f.advance(11500,5000);
    assert.deepEqual(f.echoes(),[]);
});

test('overlapping catches take the stronger gain, and sustained hover continues to light the plate', () => {
    const f=echoFixture(), u=f.uniforms, contact=u.uSwellContact.value;
    contact.set(3.8,1,1,.45);
    f.advance(2400,10);
    const first = f.echoes()[0];
    assert.equal(first.source[0],3.8);
    assert.equal(u.uSwellEchoGains.value.x,1);
    contact.set(2.6,1,1,.45);
    f.advance(3100,10);
    assert.deepEqual(f.echoes().map(e=>e.source[0]),[3.8,2.6]);
    assert.deepEqual(u.uSwellEchoGains.value.toArray().slice(0,2),[1,.18]);
    const peaks=[];
    let peak=0;
    for (let t=3110;t<=10500;t+=10) {
        f.advance(t,10);
        const gain=u.uSwellReceiverGain.value;
        assert.ok(gain>=0 && gain<=1);
        if (gain>0) peak=Math.max(peak,gain);
        else if (peak>0) { peaks.push(peak); peak=0; }
    }
    assert.equal(peaks[0],1);
    assert.ok(peaks.includes(.18),'a faint follow-up has its own faint catch');
    assert.equal(peaks.at(-1),1,'continued hovering permits a new full-strength catch');
});

test('a later camera contact can light the plate, while losing the pose or skipping the flight cancels it', () => {
    for (const interruption of ['none','no body','frame gap']) {
        const f=echoFixture(), u=f.uniforms;
        f.advance(1500,10); // The first outbound pulse already passed this range.
        u.uSwellContact.value.set(1,1,1,.4);
        f.advance(2100,10);
        assert.deepEqual(f.echoes().map(e=>e.source[0]),[1]);
        assert.equal(u.uSwellEchoGains.value.x,.18);
        if (interruption==='no body') u.uSwellContact.value.w=0;
        const step=interruption==='frame gap' ? 900 : 10;
        f.advance(3000,step);
        if (interruption==='none') {
            assert.equal(u.uSwellReceiverGain.value,.18);
            u.uSwellContact.value.w=0;
            f.advance(3010,10);
        }
        assert.equal(u.uSwellReceiverGain.value,0);
        f.view.stop();
        assert.deepEqual(u.uSwellEchoGains.value.toArray(),[0,0,0,0]);
    }
});
