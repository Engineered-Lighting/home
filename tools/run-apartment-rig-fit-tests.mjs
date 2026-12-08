#!/usr/bin/env node
/* Rig gestures and fit policy (APT-S04 fitting, APT-R01 pan, SPEC Gestures).
 *
 * Shift-drag and right-drag pan, two-finger pinch steps the zoom detents,
 * a second finger cancels an orbit, and a fit with keepPose refreshes the fit
 * without moving the owner's camera. Pure three.js; no WebGL. */

import * as THREE from "three";
import { attachInput, createRig, PINCH_STEP, ZOOM_FACTORS } from "../app/src/home-3d/rig.js";

let passed = 0;
function check(name, condition, detail = "") {
  if (!condition) throw new Error(`${name}${detail ? `: ${detail}` : ""}`);
  passed += 1;
  process.stdout.write(`PASS  ${name}\n`);
}
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

function fittedRig() {
  const camera = new THREE.PerspectiveCamera(35, 1366 / 768, 0.05, 200);
  const rig = createRig(camera);
  const box = new THREE.Box3(new THREE.Vector3(-4, 0, -3), new THREE.Vector3(4, 2.6, 3));
  rig.fitBounds(box, { dur: 0 });
  return { camera, rig, box };
}
function settle(rig, seconds = 1) { for (let t = 0; t < seconds; t += 0.05) rig.update(0.05); }
function fakeHost() {
  const listeners = new Map();
  return {
    listeners,
    clientWidth: 1000, clientHeight: 800,
    addEventListener(type, handler) { listeners.set(type, handler); },
    removeEventListener(type) { listeners.delete(type); },
    setPointerCapture() {}, releasePointerCapture() {},
    getBoundingClientRect() { return { left: 0, top: 0, width: 1000, height: 800 }; },
    fire(type, event) { listeners.get(type)?.(event); },
  };
}

/* ---- fit and owner pose ------------------------------------------------ */
for (const [zoom, direction] of [[0, -1], [ZOOM_FACTORS.length - 1, 1]]) {
  const { rig, camera } = fittedRig();
  rig.goTo({zoom, dur: 0});
  const radius = rig.currentRadius();
  const start = camera.position.clone();
  rig.bounceZoomLimit(direction);
  rig.update(0.16);
  check("the Den zoom limit gives four percent feedback at detent " + zoom,
    near(rig.currentRadius(), radius * (1 - direction * 0.04)) && camera.position.distanceTo(start) > 0);
  rig.update(0.16);
  check("limit feedback restores the exact camera and detent " + zoom,
    rig.zoomIndex() === zoom && near(rig.currentRadius(), radius) && camera.position.distanceTo(start) < 1e-9);
}
{
  const { rig, box } = fittedRig();
  check("a fresh fit is not an owner pose", rig.ownerPose() === false);
  rig.stepZoom(1, 0);
  settle(rig);
  check("a zoom step marks the owner pose", rig.ownerPose() === true);
  const radius = rig.currentRadius(), target = rig.state.target.clone(), zoom = rig.zoomIndex();
  const fitBefore = rig.state.fitDistance;
  rig.fitBounds(box, { dur: 0, keepPose: true, frame: { fovV: THREE.MathUtils.degToRad(30), aspect: 1.2 } });
  settle(rig);
  check("keepPose leaves the camera radius alone", near(rig.currentRadius(), radius), `${rig.currentRadius()} vs ${radius}`);
  check("keepPose leaves the orbit centre alone", rig.state.target.distanceTo(target) < 1e-9);
  check("keepPose leaves the zoom detent alone", rig.zoomIndex() === zoom);
  check("keepPose still refreshes the fit distance for later steps", !near(rig.state.fitDistance, fitBefore));
  check("keepPose keeps the owner pose", rig.ownerPose() === true);
  rig.fitBounds(box, { dur: 0 });
  check("an explicit fit returns to detent 0 and clears the owner pose", rig.zoomIndex() === 0 && rig.ownerPose() === false);
  rig.stepAzimuth(1, 0);
  check("an orbit step marks the owner pose", rig.ownerPose() === true);
  rig.snapHome(0);
  check("snapHome clears the owner pose", rig.ownerPose() === false);
  rig.stepElevation(-1, 0);
  check("a tilt against the lower stop is not an owner pose", rig.ownerPose() === false);
}
{
  const { rig, box } = fittedRig();
  const plain = rig.state.fitDistance;
  rig.fitBounds(box, { dur: 0, frame: { fovV: THREE.MathUtils.degToRad(35), aspect: 1366 / 768 } });
  check("a frame equal to the camera frustum fits identically", near(rig.state.fitDistance, plain, 1e-9));
  const shorter = 2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(35) / 2) * (768 - 80) / 768);
  rig.fitBounds(box, { dur: 0, frame: { fovV: shorter, aspect: 1366 / (768 - 80) } });
  check("a visible frame shortened by a toolbar inset fits from farther away", rig.state.fitDistance > plain,
    `${rig.state.fitDistance} vs ${plain}`);
}

/* ---- pan ---------------------------------------------------------------- */
{
  const { rig, camera } = fittedRig();
  rig.stepZoom(1, 0); rig.stepZoom(1, 0);
  settle(rig);
  const before = rig.state.target.clone();
  check("pan starts unlocked", rig.panStart() === true && rig.isPanning());
  rig.panMove(120, 0, 800);
  const moved = rig.state.target.clone().sub(before);
  camera.updateMatrixWorld(true);
  const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
  check("a rightward pan drag moves the centre left, so the room follows the cursor", moved.dot(right) < 0,
    `dot=${moved.dot(right)}`);
  check("pan stays on the floor plane", near(moved.y, 0));
  rig.panEnd();
  check("an interior pan is kept and marks the owner pose", rig.state.target.distanceTo(before) > 0.01 && rig.ownerPose());
  rig.panStart(); rig.panMove(-100000, 100000, 800); rig.panEnd();
  const b = rig.homeTarget(); // fitted centre lies inside the box
  check("an interior pan is clamped to the fitted bounds", Math.abs(rig.state.target.x) <= 4 + 1e-9
    && Math.abs(rig.state.target.z) <= 3 + 1e-9, JSON.stringify(rig.state.target));
  check("the fitted centre is unchanged by panning", near(b.x, 0) && near(b.z, 0));
  const panned = rig.state.target.clone();
  rig.stepAzimuth(1, 0);
  check("an orbit step keeps the panned centre", rig.state.target.distanceTo(panned) < 1e-9);
}
{
  const { rig } = fittedRig();
  const home = rig.homeTarget();
  rig.panStart(); rig.panMove(400, 0, 800);
  const offset = rig.state.target.distanceTo(home);
  check("an overview pan previews with resistance and a cap", offset > 0 && offset <= 0.12 * rig.state.fitDistance + 1e-9,
    `offset=${offset}`);
  rig.panEnd();
  settle(rig);
  check("an overview pan springs back to the fitted centre", rig.state.target.distanceTo(home) < 1e-9);
  check("an overview pan is not an owner pose", rig.ownerPose() === false);
}
{
  const { rig } = fittedRig();
  rig.stepZoom(1); // a 350 ms tween in flight
  rig.update(0.1);
  check("a pan started mid-tween lands the tween first", rig.panStart() && !rig.isTweening());
  rig.panEnd();
}

/* ---- pointer input ------------------------------------------------------ */
{
  const { rig } = fittedRig();
  rig.stepZoom(1, 0); settle(rig);
  const host = fakeHost();
  const detach = attachInput(host, rig);
  const az = rig.azimuthIndex(), target = rig.state.target.clone();
  host.fire("pointerdown", { button: 0, shiftKey: true, clientX: 500, clientY: 400, pointerId: 1, pointerType: "mouse" });
  host.fire("pointermove", { clientX: 440, clientY: 380, pointerId: 1, pointerType: "mouse" });
  host.fire("pointerup", { clientX: 440, clientY: 380, pointerId: 1, pointerType: "mouse" });
  check("Shift-drag pans instead of orbiting", rig.azimuthIndex() === az && rig.state.target.distanceTo(target) > 0.01);
  const afterShift = rig.state.target.clone();
  host.fire("pointerdown", { button: 2, clientX: 500, clientY: 400, pointerId: 2, pointerType: "mouse" });
  host.fire("pointermove", { clientX: 560, clientY: 400, pointerId: 2, pointerType: "mouse" });
  host.fire("pointerup", { button: 2, clientX: 560, clientY: 400, pointerId: 2, pointerType: "mouse" });
  check("right-drag pans", rig.azimuthIndex() === az && rig.state.target.distanceTo(afterShift) > 0.01);
  let prevented = false;
  host.fire("contextmenu", { preventDefault() { prevented = true; } });
  check("the canvas context menu is suppressed for right-drag pan", prevented);
  host.fire("pointerdown", { button: 0, clientX: 500, clientY: 400, pointerId: 3, pointerType: "mouse" });
  host.fire("pointermove", { clientX: 440, clientY: 400, pointerId: 3, pointerType: "mouse" });
  host.fire("pointerup", { clientX: 440, clientY: 400, pointerId: 3, pointerType: "mouse" });
  check("a plain drag still orbits one detent", rig.azimuthIndex() !== az);
  detach();
  check("detach removes every listener", host.listeners.size === 0);
}
{
  const { rig } = fittedRig();
  const host = fakeHost();
  const steps = [];
  const detach = attachInput(host, rig, { onZoomStep: (direction, meta) => { steps.push([direction, meta.source]); rig.stepZoom(direction, 0); } });
  const az = rig.azimuthIndex();
  host.fire("pointerdown", { button: 0, clientX: 450, clientY: 400, pointerId: 11, pointerType: "touch" });
  host.fire("pointermove", { clientX: 430, clientY: 400, pointerId: 11, pointerType: "touch" });
  host.fire("pointerdown", { button: 0, clientX: 550, clientY: 400, pointerId: 12, pointerType: "touch" });
  const d0 = 120;
  const spreadTo = d => {
    host.fire("pointermove", { clientX: 490 - d / 2, clientY: 400, pointerId: 11, pointerType: "touch" });
    host.fire("pointermove", { clientX: 490 + d / 2, clientY: 400, pointerId: 12, pointerType: "touch" });
  };
  spreadTo(d0 * PINCH_STEP * 1.01);
  check("one PINCH_STEP of spread zooms in one detent through the host zoom path",
    steps.length === 1 && steps[0][0] === 1 && steps[0][1] === "pinch", JSON.stringify(steps));
  spreadTo(d0 * PINCH_STEP * PINCH_STEP * 1.01);
  check("two steps of spread reach detent 2", rig.zoomIndex() === 2 && steps.length === 2);
  spreadTo(d0 * 0.99);
  check("closing the pinch walks back down the same detents", rig.zoomIndex() === 0
    && steps.slice(2).every(([direction]) => direction === -1), JSON.stringify(steps));
  host.fire("pointerup", { clientX: 450, clientY: 400, pointerId: 11, pointerType: "touch" });
  host.fire("pointermove", { clientX: 700, clientY: 400, pointerId: 12, pointerType: "touch" });
  host.fire("pointerup", { clientX: 700, clientY: 400, pointerId: 12, pointerType: "touch" });
  settle(rig);
  check("the second finger cancelled the orbit and the finger left after a pinch never orbits", rig.azimuthIndex() === az);
  check("pinch walks the same five detents", rig.detentCount() === ZOOM_FACTORS.length && ZOOM_FACTORS.length === 5);
  host.fire("pointerdown", { button: 0, clientX: 500, clientY: 400, pointerId: 13, pointerType: "touch" });
  host.fire("pointermove", { clientX: 440, clientY: 400, pointerId: 13, pointerType: "touch" });
  host.fire("pointerup", { clientX: 440, clientY: 400, pointerId: 13, pointerType: "touch" });
  check("a one-finger drag after the pinch orbits again", rig.azimuthIndex() !== az);
  detach();
}

{
  const { camera, rig } = fittedRig();
  const initialAz = rig.azimuthIndex(), target = rig.state.target;
  const azimuth = () => Math.atan2(camera.position.x - target.x, camera.position.z - target.z);
  rig.setDenScanGestures(true);
  const origin = azimuth();
  for (const dx of [-31.25, -62.5, -93.75, -125]) {
    rig.dragPreview(dx, 0, 1440); rig.update(1/60);
    check(`Den held drag follows the room at ${dx} px`, near(azimuth()-origin, -dx/125*Math.PI/4));
  }
  const held = camera.position.clone();
  rig.dragRelease(-125, 0, -2); settle(rig);
  check("Den release keeps the last held camera pose for a full stop", rig.azimuthIndex() === initialAz+1 && camera.position.distanceTo(held)<1e-6);
  rig.dragPreview(250, 0, 390); rig.update(1/60); const twoStops = camera.position.clone();
  rig.dragRelease(250, 0, 0); settle(rig);
  check("two-stop phone drag lands where the room was held", camera.position.distanceTo(twoStops)<1e-6);
  const old = camera.position.clone(); rig.dragPreview(78,0,390); rig.dragCancel(); rig.update(1/60);
  check("interrupting a Den orbit returns to its last committed pose", camera.position.distanceTo(old)<1e-6);
  rig.setDenScanGestures(false); rig.dragPreview(-125,0,1000);
  check("the classic room retains its resisted preview", near(rig.state.previewAz,-125/1000*Math.PI*.35));
}
{
  const { camera, rig } = fittedRig();
  const host = fakeHost(), detach = attachInput(host,rig);
  rig.setDenScanGestures(true);rig.stepZoom(1,0);
  const initial = rig.currentRadius(), original = camera.position.clone();
  const touch = (type,id,x) => host.fire(type,{ type,button:0,pointerType:'touch',pointerId:id,clientX:x,clientY:310 });
  touch('pointerdown',1,400); touch('pointerdown',2,500);
  for (const d of [108,116,124]) {
    touch('pointermove',1,450-d/2);touch('pointermove',2,450+d/2); rig.update(1/60);
    check(`pinch previews a ${d}% spread before a detent changes`, near(rig.currentRadius(),initial*100/d) && rig.zoomIndex()===1);
  }
  touch('pointermove',1,380);touch('pointermove',2,520);rig.update(1/60);
  const heldRadius = rig.currentRadius(); const held = camera.position.clone();
  check("spread crosses a native detent without jumping to its radius", near(heldRadius,initial/1.4) && rig.zoomIndex()===2);
  touch('pointerup',1,380);
  check("the pinch settle begins from the rendered distance",near(rig.currentRadius(),heldRadius) && camera.position.distanceTo(held)<1e-6);
  touch('pointerup',2,520); settle(rig);
  check("the pinch settles to the selected native detent", near(rig.currentRadius(),initial*ZOOM_FACTORS[2]/ZOOM_FACTORS[1]));
  touch('pointerdown',3,380);touch('pointerdown',4,520);
  touch('pointermove',3,413);touch('pointermove',4,487);rig.update(1/60);
  touch('pointercancel',3,413);touch('pointerup',4,487);settle(rig);
  check("cancelling a pinch restores the pre-gesture zoom", rig.zoomIndex()===2 && near(rig.currentRadius(),initial*ZOOM_FACTORS[2]/ZOOM_FACTORS[1]));
  check("the completed zoom moved the actual camera", original.distanceTo(camera.position)>.1);
  detach();
}
{
  const { camera, rig } = fittedRig();
  const position = new THREE.Vector3(1, 2, 3), quaternion = new THREE.Quaternion();
  const projection = new THREE.Matrix4().makePerspective(-.08, .07, .05, -.06, .05, 200);
  const resized = new THREE.Matrix4().makePerspective(-.1, .09, .04, -.07, .05, 200);
  rig.flyToPose({ position, quaternion, fov: 50, dur: 400, projection });
  rig.updatePoseProjection(resized, 65);
  settle(rig);
  check("a resize during a camera flight lands with the updated projection", camera.projectionMatrix.equals(resized));
  rig.updatePoseProjection(projection, 50);
  rig.update(.016);
  check("a resized held camera keeps its pose", rig.cameraPoseSettled() && camera.position.equals(position) && camera.quaternion.equals(quaternion));
  check("a resized held camera applies the updated projection and inverse", camera.projectionMatrix.equals(projection)
    && camera.projectionMatrixInverse.equals(projection.clone().invert()) && camera.fov === 50);
  check("a held camera is not returning to the room", !rig.cameraPoseReturning());
  rig.returnToOverview(400);
  rig.update(.05);
  check("room picks can distinguish an active return from a held camera", rig.cameraPoseReturning() && !rig.inCameraPose());
  rig.updatePoseProjection(resized, 65);
  settle(rig);
  check("the room is selectable after the return finishes", !rig.cameraPoseReturning());
  check("a late frame resize leaves the return flight alone", !rig.inCameraPose() && camera.fov === 35);
}

process.stdout.write(`\n${passed} passed\n`);
