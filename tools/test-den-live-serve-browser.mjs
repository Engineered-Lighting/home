import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import Core from '../app/src/home-equipment-registration.js';
import { initRegistration, readActiveBinding } from '../web-gateway/equipment-registration.mjs';
import { authoredDocument, installPack } from './fixtures/apartment-home-shell-fixtures.mjs';
import { measuredBodyEvent } from './fixtures/den-measured-body.mjs';
import { modelPipelineEvidence } from './fixtures/den-model-pipeline.mjs';
import { reportTrace } from './den-latency-report.mjs';
import { DEN_SWELL_PLATE_ID, DEN_SWELL_PRO_ID, DEN_SWELL_SOURCE_LABEL } from '../app/src/home-den-long-swell-clock.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const certDir = path.join(root, 'tools/shared-home/tests/fixtures/gateway_client');
const ca = fs.readFileSync(path.join(certDir, 'ca.pem'));
const denBase = '/api/den-live/v1/homes/den';
const relayCredential = 'a'.repeat(64);
const haToken = 'authored-server-ha-credential';
const golden = JSON.parse(fs.readFileSync(new URL('./den-live/fixtures/preview-f3.json', import.meta.url), 'utf8'));
const listen = server => new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => resolve(server.address().port));
});
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
// Part 1 enables the gateway's graph so ordinary Home can replay the owner stories. The extended model-stage
// and mobile renderer regression is opt-in via HOME_DEN_PIPELINE_SUITE=1.
const PIPELINE_SUITE = process.env.HOME_DEN_PIPELINE_SUITE === '1';
const denReplay = JSON.parse(fs.readFileSync(new URL('./fixtures/den-controls-recorded.json', import.meta.url)));

async function clickCoordinator(page, button, command) {
  const [response] = await Promise.all([
    page.waitForResponse(response => response.url().endsWith(denBase + '/coordinator/' + command)
      && response.request().method() === 'POST'),
    button.click(),
  ]);
  assert.ok(response.ok(), `${command} returned ${response.status()}: ${await response.text()}`);
}

let folder, upstream, relay, gateway, browser, origin, den, scene, ordinaryPort, servePort;
let previewPort = null;
const relaySockets = new Set();
const fake = { streams: new Set(), bodies: new Set(), sockets: new Set(), actions: [], ws: [], labels: null,
  bodyAvailable: true, bodyStreaming: true, bodySeq: 0, haOffline: false, inference: null, subject: null,
  eventIntervalMs: 200, bodyLeaseS: 1, modelPipeline: false, freezePipeline: false, pipelineEvidence: null,
  control: { on: false, stopped: false, stop_counter: 0 }, epoch: 'fixture-epoch', seq: 0 };

function json(res, value, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}
function labelDocument() {
  return { schema: 'den-room-labels-1', home: 'den', room_id: 'den', content_revision: den.revision,
    revision: 1, saved_at: null, labels: [{ id: 'l-authored', name: 'Reading table', kind: 'table',
      box: { centre_m: [1.4, 1.5, 0.4], size_m: [0.8, 0.6, 0.8], yaw_deg: 0 },
      on_wall: false, made_by: 'owner', status: 'confirmed', updated_at: null }] };
}
function fixtureIds() {
  return scene.equipment.filter(item => item.kind === 'mount' && item.position_m != null).map(mount =>
    scene.equipment.find(item => item.kind === 'fixture' && item.mounted_at_ref === mount.id)?.id ?? `${mount.id}-virtual-fixture`);
}
function spotEvent() {
  const now = performance.now() / 1000;
  const on = fake.control.on && !fake.control.stopped;
  const row = on ? golden.snapshot.fixtures.F3 : golden.stopped_snapshot.fixtures.F3;
  const ids = fixtureIds();
  return { ...golden.snapshot, site: 'victoria', epoch: fake.epoch, seq: ++fake.seq,
    sampled_mono: now, valid_until_mono: now + 1.5, ...fake.control, subject: fake.subject ?? golden.snapshot.subject ?? null,
    binding: { transform_id: 'authored-transform', scan_revision: den.revision,
      equipment_revision: scene.revision, equipment_digest: scene.digest },
    ...(fake.modelPipeline ? { path_lighting: fake.pipelineEvidence?.path ?? null } : {}),
    fixtures: Object.fromEntries(ids.map(fixture => [fixture, { ...row,
      last_move_trace_id: `${fake.epoch}/${fixture}/trace-1` }])) };
}
function openEvents(res, clients, write, headers = {}, first = '') {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', ...headers });
  res.write('retry: 500\n\n');
  if (first) res.write(first);
  clients.add(res);
  const timer = setInterval(() => write(res), fake.eventIntervalMs);
  res.on('close', () => { clearInterval(timer); clients.delete(res); });
}
function emitRoomFrame(out) {
  const now = Date.now() / 1000;
  const mono = performance.now() / 1000;
  // The coordinator and people stream can report several heartbeats for one source
  // capture. Keep that capture's original lease and frame identity on every repeat.
  if (fake.modelPipeline && (!fake.pipelineEvidence ||
      (!fake.freezePipeline && mono - fake.pipelineEvidence.path.evaluated_mono >= .6))) {
    fake.pipelineEvidence = modelPipelineEvidence({ nowMono: mono, scanRevision: den.revision,
      fixtureId: fixtureIds()[0], frameId: fake.seq + 1 });
    // Exercise evidence produced immediately before writing, still inside the clock interval at receipt.
    const forecast = fake.pipelineEvidence.track.motion_forecast;
    forecast.qualified_at_mono = mono - .001;
    forecast.remaining_freshness_s = forecast.valid_until_mono - forecast.qualified_at_mono;
    fake.pipelineEvidence.path.evaluated_mono = mono - .001;
  }
  const evidence = fake.modelPipeline ? fake.pipelineEvidence : null;
  const serviceRun = evidence?.frame.service_run_id ?? 'authored-run';
  const cameraEpoch = evidence?.frame.camera_epoch ?? 1;
  // With fake.inference, the fields the live caption reads (docs/design/den-inference/SPEC.md): Qwen's answer and
  // its facts, the seated flag and an identity. Without it, exactly what den-live sends today.
  // ageS keeps the answer that many seconds old in every event; without it, activity.at is fixed and the answer ages.
  const inference = fake.inference && { ...fake.inference, activity: fake.inference.activity && { ...fake.inference.activity,
    at: fake.inference.ageS != null ? now - fake.inference.ageS : fake.inference.activity.at } };
  const people = { schema: 'den-live-people-1', home: 'den', seq: ++fake.seq, transform_id: 'authored-transform',
    content_revision: den.revision, capture_ts: now, emitted_ts: now, mode: 'rgb', camera: { status: 'ok' },
    service_run_id: serviceRun, camera_epoch: cameraEpoch, ...(evidence ? { frame: evidence.frame } : {}),
    ...(inference ? { health: { qwen: { state: 'asking', why: null, last_reply_at: inference.activity?.at ?? null, reply_s_median: 1.6, asks_per_min: 28 },
      timings_ms: { fetch: { n: 30, p50: 182, p95: 260 }, detector_model: { n: 30, p50: 41, p95: 63 },
        detector_turnaround: { n: 30, p50: 57, p95: 82 }, lift: { n: 30, p50: 6, p95: 9 }, track: { n: 30, p50: 2, p95: 4 } },
      fps_in: 2.9, dropped_per_min: 1, lag_s_median: .42, transit_s_median: .15, occupancy: { effective: 'on', why: 'Frigate sees a person' } } } : {}),
    tracks: [{ track_id: 'authored-person', state: 'confirmed', xy_m: [1.2, 1.5], sigma_m: .1, age_s: 0,
        service_run_id: serviceRun, camera_epoch: cameraEpoch, association_revision: 1,
        association_status: 'confident', position_basis: 'stereo', current_obs_ids: ['authored-observation'],
        ...(evidence ? evidence.track : {}),
      ...(inference ? { seated: true, identity: inference.identity, activity: inference.activity } : {}) }] };
  if (fake.radarHousehold) people.health = { ...people.health, occupancy:{effective:'off',why:'No person detected on camera'} };
  if (evidence) {
    const observed = evidence.frame.capture_mono;
    people.health = { ...(people.health ?? {}), model_stages: { schema: 'den-model-stages-1', clock: 'producer_monotonic',
      sampled_mono: mono, stages: [
        { id: 'detector', role: 'detection', model_id: 'Ultralytics/YOLO26s', model_revision: 'authored-revision',
          state: 'running', configured: true, provisioned: true, loaded: true, device: 'cuda:0',
          queued: 0, running: 1, reason: 'ready', admission_scope: 'production', observed_mono: observed, valid_until_mono: observed + 1.5 },
        { id: 'motion-intent', role: 'motion_intent', model_id: 'facebook/V-JEPA-LM-8B', model_revision: 'evaluation-revision',
          state: 'provisioned', configured: true, provisioned: true, loaded: false, device: null,
          queued: 0, running: 0, reason: 'evaluating', admission_scope: 'bounded_trial', observed_mono: observed, valid_until_mono: observed + 1.5 },
      ] } };
  }
  const peoplePacket = 'event: people\ndata: ' + JSON.stringify(people) + '\n\n';
  const roomStatePacket = fake.roomSnapshot ? 'event: room_state\ndata: ' + JSON.stringify(fake.roomSnapshot) + '\n\n' : '';
  const spotPacket = fake.spotStreaming === false ? '' : 'event: spot_snapshot\ndata: ' + JSON.stringify(spotEvent()) + '\n\n';
  out.write(peoplePacket + roomStatePacket + spotPacket);
}

async function upstreamRequest(req, res) {
  let text = '';
  for await (const part of req) text += part;
  const body = text ? JSON.parse(text) : null;
  const { pathname } = new URL(req.url, 'http://fixture.local');
  if (previewPort && (pathname === denBase + '/stream' || pathname.startsWith(denBase + '/coordinator/virtual'))) {
    if (req.method === 'POST') fake.actions.push({ path: pathname, body, headers: req.headers });
    const host = '127.0.0.1:' + previewPort;
    const request = http.request({ hostname: '127.0.0.1', port: previewPort, path: pathname, method: req.method,
      headers: { host, ...(text ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) } : {}) } },
    response => { res.writeHead(response.statusCode, response.headers); response.pipe(res); });
    request.on('error', () => res.destroy());
    res.on('close', () => request.destroy());
    request.end(text);
    return;
  }
  // Replay the authored decision independently of any people, body, or spot event.
  if (fake.recordedCoordinator) {
    if (fake.installed && pathname === denBase + '/coordinator/installed-control') {
      if (req.method === 'GET') return json(res, fake.installed);
      assert.equal(req.headers['x-home-sofa-key'], 'b'.repeat(64));
      fake.actions.push({path:pathname,body});
      if (body.action === 'remember') return json(res,{status:'saved',preference_id:body.event_id});
      const target = fake.installed.targets.find(row => row.id === body.target);
      assert.ok(target && body.action === 'apply' && body.channel === 'brightness');
      target.brightness_pct = body.value; fake.installed.control_revision++;
      return json(res,{event_id:body.event_id,status:'confirmed',receipts:[{socket:target.id,status:'confirmed'}],
        lesson:{area:'sofa',activity:'reading',label:'Remember for sofa reading'}});
    }
    if (pathname === denBase + '/stream' || pathname.endsWith('/body-v2')) {
      return openEvents(res, fake.streams, out => out.write(': replay\n\n'));
    }
    if (pathname === denBase + '/coordinator/virtual') return json(res, fake.recordedCoordinator);
    if (fake.sofaControl && pathname === denBase + '/coordinator/sofa-brightness') {
      assert.equal(req.headers['x-home-sofa-key'], 'b'.repeat(64));
      if (req.method === 'GET') return json(res, fake.sofaControl);
      fake.actions.push({ path:pathname, body });
      if (body.action === 'apply') {
        const brightness = Math.round(body.brightness_pct * 2.54);
        for (const row of fake.sofaControl.sockets) row.brightness = brightness;
        return json(res, { ...body, status:'confirmed', can_learn:true,
          receipts:fake.sofaControl.sockets.map(row => ({ entity:row.entity, brightness, status:'confirmed', kelvin:3140 })) });
      }
      if (body.action === 'learn') {
        const apply = fake.actions.find(a => a.body?.action === 'apply' && a.body.event_id === body.event_id).body;
        const lesson = { preference_id:body.event_id, area:'sofa', activity:body.activity, brightness_pct:apply.brightness_pct };
        fake.sofaControl.preferences = [lesson];
        return json(res, {status:'saved', ...lesson});
      }
      return json(res, {error:'unexpected_gesture'},400);
    }
    if (pathname === denBase + '/coordinator/feedback' && req.method === 'POST') {
      fake.actions.push({ path: pathname, body });
      return json(res, { ok: true, event_id: body.event_id });
    }
  }
  if (pathname === denBase + '/stream') return openEvents(res, fake.streams, emitRoomFrame, {}, (fake.modelPipeline ? 'event: source_clock\ndata: ' + JSON.stringify({ schema: 'den-source-clock-1',
    clock_domain: 'producer_monotonic', server_mono: performance.now() / 1000 }) + '\n\n' : '')
    + 'event: spot_clock\ndata: ' + JSON.stringify({ epoch: fake.epoch, server_mono: performance.now() / 1000 }) + '\n\n');
  if (pathname === denBase + '/body-v2' && fake.bodyAvailable) return openEvents(res, fake.bodies, out => {
    if (fake.bodyStreaming) emitBody(out);
  }, { 'X-Home-Den-Body-Schema': 'den-live-body-2' },
  'event: body_clock\ndata: ' + JSON.stringify({ server_ts: Date.now() / 1000 }) + '\n\n');
  if (pathname === denBase + '/body') return json(res, { schema: 'den-live-body-1', private_fixture: true });
  if (pathname === denBase + '/body-v2') return json(res, { error: 'not_served' }, 404);
  if (pathname === denBase + '/labels') {
    if (req.method === 'GET') return json(res, fake.labels);
    fake.actions.push({ path: pathname, body, headers: req.headers });
    if (body.revision !== fake.labels.revision) return json(res, fake.labels, 409);
    fake.labels = { ...body, revision: body.revision + 1, saved_at: new Date().toISOString() };
    return json(res, fake.labels);
  }
  const virtual = denBase + '/coordinator/virtual';
  if (pathname === virtual) return json(res, { ...fake.control, snapshot: spotEvent(), settings: {},
    ...(fake.radarHousehold ? { physical_lighting:{ fresh:true,age_s:0,presence_pro:{
      source:'everything_presence_pro',status:'available',occupancy:true,static_presence:false,tracking_presence:true,
      active_target_count:1,active_slots_complete:true,targets_complete:true,targets:[{slot:1,x_mm:-3564,y_mm:3167}],
      coordinate_frame:'sensor',observed_at:Date.now()/1000 } } } : {}) });
  if (pathname.startsWith(virtual + '/')) {
    fake.actions.push({ path: pathname, body, headers: req.headers });
    const command = pathname.slice(virtual.length + 1);
    if (command === 'resume' && body.stop_counter !== fake.control.stop_counter) {
      return json(res, { error: 'stop_counter_changed' }, 409);
    }
    if (command === 'switch') fake.control.on = body.on;
    if (command === 'stop') { fake.control.stop_counter += 1; fake.control.stopped = true; }
    if (command === 'resume') fake.control.stopped = false;
    return json(res, { ok: true, ...fake.control });
  }
  if (pathname.startsWith('/internal/home/serve-lighting/')) {
    assert.equal(req.headers.authorization, 'Bearer ' + relayCredential);
    fake.actions.push({ path: pathname, body, headers: req.headers });
    if (pathname.endsWith('/action') && fake.dropLightingReply) return req.socket.destroy();
    return json(res, { version: 1, result: { version: 1, status: 'done', operation_id: body.operation_id,
      results: ['echo', 'victoria'].map(site_id => ({ site_id, name: 'Reading lamp', operation: 'on', brightness: null, status: 'succeeded' })) } });
  }
  if (pathname.startsWith('/api/services/')) fake.actions.push({ path: pathname, body, headers: req.headers });
  if (pathname === '/api/states') return json(res, []);
  return json(res, { error: 'fixture_unavailable' }, 404);
}

function emitBody(out, reason) {
  const frame = measuredBodyEvent({ revision: den.revision, captured: Date.now() / 1000 - 0.05,
    seq: ++fake.bodySeq, reason });
  if (frame.status === 'ready') frame.expires_ts = frame.capture_ts + fake.bodyLeaseS;
  out.write('event: body\ndata: ' + JSON.stringify(frame) + '\n\n');
}

function serverFrame(socket, data) {
  const payload = Buffer.from(JSON.stringify(data));
  assert.ok(payload.length < 126);
  socket.write(Buffer.concat([Buffer.from([0x81, payload.length]), payload]));
}
function upgrade(req, socket) {
  assert.equal(req.url, '/api/websocket');
  fake.sockets.add(socket);
  socket.on('close', () => fake.sockets.delete(socket));
  const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  serverFrame(socket, { type: 'auth_required', ha_version: '2026.11' });
  let buffered = Buffer.alloc(0);
  socket.on('data', chunk => {
    buffered = Buffer.concat([buffered, chunk]);
    while (buffered.length >= 6) {
      if (buffered[0] !== 0x81) return socket.destroy();
      const length = buffered[1] & 127;
      const offset = length === 126 ? 4 : 2;
      if (length === 127 || buffered.length < offset + 4) return;
      const size = length === 126 ? buffered.readUInt16BE(2) : length;
      if (buffered.length < offset + 4 + size) return;
      const mask = buffered.subarray(offset, offset + 4);
      const bytes = buffered.subarray(offset + 4, offset + 4 + size);
      const msg = JSON.parse(Buffer.from(bytes.map((n, i) => n ^ mask[i % 4])).toString());
      buffered = buffered.subarray(offset + 4 + size);
      fake.ws.push(msg);
      if (msg.type === 'auth') serverFrame(socket, { type: !fake.haOffline && msg.access_token === haToken ? 'auth_ok' : 'auth_invalid', ha_version: '2026.11' });
      else if (msg.type === 'ping') serverFrame(socket, { type: 'pong', id: msg.id });
      else serverFrame(socket, { type: 'result', id: msg.id, success: true, result: [] });
    }
  });
}
function request(url) {
  return new Promise((resolve, reject) => {
    const transport = url.startsWith('https:') ? https : http;
    const req = transport.get(url, { ca, timeout: 1000 }, res => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', part => { data += part; });
      res.on('end', () => resolve({ status: res.statusCode, data, headers: res.headers }));
    });
    req.on('timeout', () => req.destroy(new Error('readiness timeout')));
    req.on('error', reject);
  });
}
async function unusedPort() {
  const server = net.createServer();
  const port = await listen(server);
  await new Promise(resolve => server.close(resolve));
  return port;
}
// Each worker runs its own Serve cases under the touched runner's 180 s limit.
// Part 1 owns previous-layout timing and the managed HA WebSocket. Part 2 covers mobile Stop and the label editor.
// Part 3 exercises cross-home Chat recovery. Part 4 covers the gateway contracts and real producer trace.
// Part 5 checks default-layout timing on desktop and phone.
// Parts 6–10 cover the production radar, tracker, camera and Controls replays.
const PART = globalThis.HOME_DEN_SERVE_PART ?? 1;
const inPart = (part, ...args) => { if (part === PART) test(...args); };

before(async () => {
  assert.ok(fs.existsSync(chromium.executablePath()), 'install the pinned Playwright Chromium');
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'home-serve-browser-'));
  const packs = path.join(folder, 'packs'), registration = path.join(folder, 'registration');
  // The equipment store refuses a folder others can read (POSIX only), as on LA.
  fs.mkdirSync(packs); fs.mkdirSync(registration, { mode: 0o700 });
  den = installPack(packs, 'victoria');
  // A review can supply a locally archived room scan and survey for screenshots.
  // The standard suite uses the self-contained renderer fixture.
  const archive = process.env.HOME_DEN_TEST_ROOM_ARCHIVE;
  if (archive) {
    const directory = path.join(packs, den.site, den.revision);
    for (const name of ['mesh.glb', 'points.ply']) {
      const bytes = fs.readFileSync(path.join(archive, name));
      const asset = den.manifest.assets[name];
      Object.assign(asset, { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
      fs.writeFileSync(path.join(directory, asset.path), bytes);
    }
    fs.writeFileSync(path.join(directory, 'content-pack.json'), JSON.stringify(den.manifest));
  }
  const other = installPack(packs, 'echo');
  fs.writeFileSync(path.join(packs, 'index.json'), JSON.stringify({ schemaVersion: 1,
    packs: [den, other].map(row => ({ manifest: row.manifest, active: true, baseUrl: row.base })) }));
  const binding = readActiveBinding(packs);
  const document = archive
    ? { ...JSON.parse(fs.readFileSync(path.join(archive, 'equipment-after.json'))).registration, binding, revision: 0 }
    : authoredDocument(binding, Core);
  scene = initRegistration(registration, document, { contentPacksDir: packs });
  fake.labels = archive
    ? { ...JSON.parse(fs.readFileSync(path.join(archive, 'labels.json'))), content_revision: den.revision }
    : labelDocument();
  upstream = http.createServer((req, res) => upstreamRequest(req, res).catch(error => {
    if (!res.headersSent) json(res, { error: error.message }, 500);
    else res.destroy();
  }));
  upstream.on('upgrade', upgrade);
  const target = 'http://127.0.0.1:' + await listen(upstream);
  ordinaryPort = await unusedPort();
  servePort = await unusedPort();
  relay = tls.createServer({ cert: fs.readFileSync(path.join(certDir, 'server.pem')),
    key: fs.readFileSync(path.join(certDir, 'server-test-only.key')) }, client => {
    const upstreamSocket = net.connect(servePort, '127.0.0.1', () => {
      upstreamSocket.write('PROXY TCP4 100.101.102.103 100.64.0.2 ' + client.remotePort + ' 443\r\n');
      client.pipe(upstreamSocket); upstreamSocket.pipe(client);
    });
    upstreamSocket.on('error', () => client.destroy());
    client.on('error', () => upstreamSocket.destroy());
    client.on('close', () => upstreamSocket.destroy());
  });
  relay.on('connection', socket => {
    relaySockets.add(socket);
    socket.on('close', () => relaySockets.delete(socket));
  });
  origin = 'https://localhost:' + await listen(relay);
  const haFile = path.join(folder, 'ha-token'), relayFile = path.join(folder, 'relay-token');
  fs.writeFileSync(haFile, haToken, { mode: 0o600 }); fs.writeFileSync(relayFile, relayCredential, { mode: 0o600 });
  fs.writeFileSync(path.join(folder, 'den-sofa-gateway-key.txt'), 'b'.repeat(64), {mode:0o600});
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(HOME_WEB_|HOME_CONTENT_|HOME_AGENT_|STACK_TOKEN$)/.test(key)));
  Object.assign(env, { NODE_ENV: 'test', CREDENTIALS_DIRECTORY:folder, HOME_WEB_HOST: '127.0.0.1', HOME_WEB_PORT: String(ordinaryPort),
    HOME_WEB_SERVE_ORIGIN: origin, HOME_WEB_SERVE_PORT: String(servePort), HOME_WEB_AUTH_REQUIRED: '1',
    HOME_WEB_AUTH_FILE: path.join(folder, 'missing-auth.json'), HOME_WEB_BASIC_AUTH: 'fixture:ordinary-auth-required',
    HOME_CONTENT_PACKS_DIR: packs, HOME_WEB_EQUIPMENT_REGISTRATION_ENABLED: '1',
    HOME_WEB_EQUIPMENT_REGISTRATION_ROOT: registration, HOME_WEB_EQUIPMENT_REGISTRATION_ORIGIN: origin,
    HOME_WEB_DEN_LIVE: '1', HOME_WEB_DEN_BODY_V2: '1', HOME_WEB_DEN_VIRTUAL: '1', HOME_WEB_DEN_PIPELINE: PART !== 2 || PIPELINE_SUITE ? '1' : '0',
    HOME_WEB_DEN_INSTALLED_CONTROLS: [3,8].includes(PART) ? '1' : '0', HOME_WEB_DEN_INSTALLED_WRITES: [3,8].includes(PART) ? '1' : '0',
    HOME_WEB_DEN_LIVE_TARGET: target + '/api/den-live', HOME_WEB_ENABLE_LEGACY_HA_PROXY: '1',
    HOME_WEB_HA_TARGET: target, HOME_WEB_HA_TOKEN_FILE: haFile,
    HOME_WEB_SERVE_LIGHTING_RELAY_CREDENTIAL_FILE: relayFile, HOME_WEB_AGENT_BFF_TARGET: target + '/api/agent' });
  const targets = ['METRICS', 'VLLM', 'VISION', 'INTELLIGENCE', 'SUPERVISOR', 'S2S', 'TRACKER', 'VIDEO_LABELER', 'FRIGATE', 'LIGHTING_BRAIN'];
  for (const name of targets) env['HOME_WEB_' + name + '_TARGET'] = target;
  gateway = spawn(process.execPath, [path.join(root, 'web-gateway/server.mjs')], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = '', problem;
  for (const stream of [gateway.stdout, gateway.stderr]) stream.on('data', chunk => { logs = (logs + chunk).slice(-8000); });
  // Up to 30 s: a gateway's first start after a checkout switch reads every freshly written file, and on a busy
  // machine that ran past the old 5.5 s (connect ECONNREFUSED). An exit still fails at once.
  for (let i = 0; i < 300 && gateway.exitCode === null; i++) {
    try {
      const health = await request('http://127.0.0.1:' + ordinaryPort + '/healthz');
      const shell = await request(origin + '/');
      if (health.status === 200 && shell.status === 200 && shell.data.includes('window.HomeServe')) { problem = null; break; }
      problem = 'health=' + health.status + ' shell=' + shell.status;
    } catch (error) { problem = error.message; }
    await delay(100);
  }
  assert.ok(gateway.exitCode === null && problem === null, 'gateway/HTTPS relay readiness: ' + problem + '\n' + logs);
  browser = await chromium.launch({ channel: 'chromium', headless: true,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-background-networking'] });
});
after(async () => {
  await browser?.close();
  gateway?.kill();
  gateway?.stdout.destroy(); gateway?.stderr.destroy();
  for (const socket of relaySockets) socket.destroy();
  relay?.close();
  for (const socket of fake.sockets) socket.destroy();
  for (const res of [...fake.streams, ...fake.bodies]) res.destroy();
  upstream?.closeAllConnections();
  upstream?.close();
  if (folder) fs.rmSync(folder, { recursive: true, force: true });
});

async function openHome(mobile, { latency = false, deviceScaleFactor = 1, previousLayout = false, graph = false, viewport } = {}) {
  // The service worker is blocked, as in the other Home browser suites: its one takeover reload per build otherwise lands
  // at an unpredictable point in a case and aborts whatever it was doing.
  const context = await browser.newContext({ ignoreHTTPSErrors: true, hasTouch: mobile, isMobile: mobile, serviceWorkers: 'block',
    deviceScaleFactor,
    viewport: viewport ?? (mobile ? { width: 390, height: 844 } : { width: 1366, height: 768 }) });
  await context.route('**/*', route => {
    const url = route.request().url();
    return url.startsWith(origin + '/') || /^(data|blob):/.test(url) ? route.continue() : route.abort();
  });
  await context.addInitScript(({ previousLayout, graph }) => {
    if (!graph && localStorage.getItem('home.den.pipeline') === null) localStorage.setItem('home.den.pipeline', 'off');
    localStorage.setItem('home.perf.backgroundWarmup', 'off');
    localStorage.setItem('apartment3d.prewarm', 'off');
    localStorage.setItem('apartment3d.site', 'victoria');
    if (previousLayout) localStorage.setItem('home.den.scanFirst.v1','0');
  }, { previousLayout, graph });
  const page = await context.newPage();
  await page.goto(origin + '/?apartmentRedesign=1&worldZoom=off' + (latency ? '&den-latency=1' : ''), { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.HomeServe?.active === true && !!window.HomeLightingControl);
  return { page, context };
}

inPart(6, 'ordinary Home shows radar occupancy while Frigate visual asking is off', {timeout:120000}, async () => {
  const initial=fake.actions.length;
  fake.radarHousehold=true;
  const {page,context}=await openHome(false,{graph:true,previousLayout:true});
  try {
    const card=page.locator('.home-den-pipeline-card[data-node="occupancy"]');
    await card.getByText('Occupied',{exact:true}).waitFor({timeout:80000});
    await card.getByText('EP Pro · 1 active',{exact:true}).waitFor();
    await card.click();
    const inspector=page.locator('[data-den-node-inspector="occupancy"]');
    await inspector.getByText('Technical details',{exact:true}).click();
    await inspector.getByText('Frigate visual-ask gate',{exact:true}).waitFor();
    await inspector.getByText('off',{exact:true}).waitFor();
    await inspector.getByText('No person detected on camera',{exact:true}).waitFor();
    await inspector.getByRole('button', { name: 'Place Presence Pro', exact: true }).click();
    await page.getByRole('complementary', { name: 'Den labels' }).waitFor();
    await page.waitForFunction(() => window.HomeDenLabelsView?.status().open);
    assert.equal(await inspector.count(), 0);
    assert.equal(fake.actions.length,initial);
  } finally { await context.close(); fake.radarHousehold=false; }
});

inPart(7, 'edit the installed Presence Pro in the scan, save its pose and restore ordinary Home', {timeout:180000}, async () => {
  const { checkLabelWorkbench } = await import('./den-label-workbench-check.mjs');
  const { checkProPoseGestures } = await import('./den-live/check-pro-pose-gestures.mjs');
  const previous = fake.labels, actionsBefore = fake.actions.length;
  const original = structuredClone(previous);
  const seat = original.labels.find(label => label.kind === 'seat') || original.labels[0];
  const [x, y] = seat.box.centre_m;
  const pro = {id:DEN_SWELL_PRO_ID, name:'Everything Presence Pro', kind:'other',
    box:{centre_m:[x, y, 1.1], size_m:[.12, .12, .12], yaw_deg:0},
    on_wall:false, made_by:'owner', status:'confirmed', updated_at:null};
  fake.labels = {...original, labels:[...original.labels.filter(label => label.id !== pro.id), pro]};
  fake.radarHousehold = true;
  const { page, context } = await openHome(false, {graph:true, previousLayout:true, viewport:{width:1440, height:900}});
  const panel = page.getByRole('complementary', {name:'Den labels'});
  const field = name => panel.getByRole('spinbutton', {name, exact:true});
  const edit = async () => {
    await page.locator('.home-den-pipeline-card[data-node="occupancy"]').click();
    await page.getByRole('button', {name:'Edit Presence Pro location'}).click();
    await field('Facing (°)').waitFor();
  };
  const set = async (name, value) => {
    const input = field(name);
    await input.fill(String(value));
    await input.press('Tab');
  };
  try {
    await page.getByRole('button', {name:'Mesh view',exact:true}).click();
    await page.waitForFunction(() => window.__APT_ENGINE?.modes?.mode === 'mesh');
    if (process.env.HOME_DEN_TEST_ROOM_ARCHIVE) {
      await page.getByRole('button', {name:'zoom in',exact:true}).click();
      await page.getByRole('button', {name:'zoom in',exact:true}).click();
    }
    await edit();
    await checkProPoseGestures(page);
    await set('X (m)', x + .1);
    await set('Y (m)', y - .1);
    await set('Height (m)', 1.35);
    await set('Facing (°)', 90);
    await panel.getByRole('button', {name:'Undo', exact:true}).click();
    assert.equal(Number(await field('Facing (°)').inputValue()), 0);
    await set('Facing (°)', 45);
    assert.equal(fake.actions.length, actionsBefore, 'changing the draft sends no requests to the coordinator');
    const output = process.env.HOME_DEN_STORY_SHOTS;
    for (const [width, height] of [[1440,900],[844,390],[390,844]]) {
      await checkLabelWorkbench(page, {width, height, output});
    }
    await page.setViewportSize({width:1440, height:900});
    // A refreshed Home bundle must recover a browser draft without writing it to the room.
    await page.reload({waitUntil:'domcontentloaded'});
    await edit();
    assert.equal(Number(await field('Facing (°)').inputValue()), 45);
    assert.equal(fake.actions.length, actionsBefore);
    await panel.getByRole('button', {name:'Save', exact:true}).click();
    await page.waitForFunction(() => window.HomeDenLabelsView.status().save.state === 'saved');
    const saved = fake.labels.labels.find(label => label.id === pro.id);
    assert.deepEqual(saved.box, {...pro.box,centre_m:[x + .1,y - .1,1.35].map(n => Number(n.toFixed(3))),yaw_deg:45});
    assert.deepEqual(fake.labels.labels.filter(label => label.id !== pro.id), original.labels.filter(label => label.id !== pro.id));
    assert.equal(fake.labels.revision, original.revision + 1);
    await panel.getByRole('button', {name:'Close Labels'}).click();
    const graph = page.locator('.home-den-pipeline-card[data-node="occupancy"]');
    await graph.waitFor();
    await page.getByRole('tab', {name:'Controls',exact:true}).waitFor();
    await page.reload({waitUntil:'domcontentloaded'});
    await edit();
    assert.equal(Number(await field('Facing (°)').inputValue()), 45);
    assert.equal(Number(await field('Height (m)').inputValue()), 1.35);
    assert.deepEqual(fake.actions.slice(actionsBefore).map(action => action.path),[denBase + '/labels']);
  } finally {
    await context.close();
    fake.labels = previous;
    fake.radarHousehold = false;
  }
});

inPart(8, 'the ordinary Home shell routes a human adjustment to one installed socket and keeps virtual controls independent', {timeout:120000}, async () => {
  const initial = fake.actions.length;
  fake.recordedCoordinator = denReplay.coordinator;
  fake.installed = {schema:'den-installed-control-1',available:true,visit_id:'occupied',epoch:'wall',mapping_revision:'e'.repeat(64),control_revision:3,
    preferences:[], targets:['01','02','03','04'].map(n=>({id:'victoria-den-mount-'+n,label:'Socket '+n,sockets:['victoria-den-mount-'+n],
      available:true,on:true,channels:['power','brightness','kelvin'],brightness_pct:30,kelvin:3200,min_kelvin:2200,max_kelvin:6500}))};
  const {page,context}=await openHome(false,{previousLayout:true});
  try {
    await page.getByRole('tab',{name:'Controls',exact:true}).click();
    const panel=page.getByRole('region',{name:'Den fixture controls'});
    const target=panel.getByRole('slider',{name:'Socket 02 brightness'});
    await target.waitFor({timeout:45000});
    const virtual=page.locator('#apt-home-panel-controls [data-victoria-virtual-fixtures]').first();
    await virtual.waitFor({state:'attached'});
    assert.equal(await virtual.isVisible(),false);
    await panel.getByRole('button',{name:'Virtual',exact:true}).click();
    assert.equal(await virtual.isVisible(),true);
    await panel.getByRole('button',{name:'Installed',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('input[aria-label="Socket 02 brightness"]')?.disabled === false);
    await target.focus(); await target.press('ArrowRight');
    await panel.getByRole('button',{name:'Remember for sofa reading'}).click();
    await panel.getByText('Preference saved.',{exact:true}).waitFor();
    assert.deepEqual(fake.actions.slice(initial).map(a=>a.body.action),['apply','remember']);
    assert.equal(fake.actions[initial].body.target,'victoria-den-mount-02');
    if (process.env.HOME_DEN_M4_SCREENSHOT) {
      await page.locator('#apt-home-panel-controls').evaluate(el => { el.scrollTop = 0; });
      await page.locator('.apt-home-panel').screenshot({path:process.env.HOME_DEN_M4_SCREENSHOT});
    }
  } finally { await context.close(); fake.recordedCoordinator=null; fake.installed=null; }
});

inPart(10, 'ordinary Home Controls switches socket worlds and saves a confirmed sofa reading level', {timeout:120000}, async () => {
  const initial = fake.actions.length;
  fake.recordedCoordinator = { ...denReplay.coordinator, sofa_brightness_supported:true };
  fake.sofaControl = { available:true, visit_id:'trial-visit', mapping_revision:'c'.repeat(64), epoch:'trial-wall', control_revision:2,
    activity:'reading', activities:['reading','napping'], preferences:[], sockets:[
      {id:'victoria-den-proposed-fixture-02',entity:'light.front_right',label:'Front right',brightness:76},
      {id:'victoria-den-mount-03-virtual-fixture',entity:'light.den_rear_right',label:'Rear right',brightness:76}] };
  const {page,context} = await openHome(false,{previousLayout:true});
  try {
    await page.getByRole('tab',{name:'Controls',exact:true}).click();
    const panel=page.getByRole('region',{name:'Den socket controls'});
    const virtual=page.locator('#apt-home-panel-controls [data-victoria-virtual-fixtures]');
    const level=panel.getByRole('slider',{name:'Sofa brightness'});
    await level.waitFor({timeout:80000});
    await panel.getByRole('button',{name:'Virtual sockets'}).click();
    await virtual.waitFor();
    assert.equal(await level.count(),0);
    await panel.getByRole('button',{name:'Installed sockets'}).click();
    await level.waitFor();
    assert.ok(await virtual.isHidden());
    assert.equal(fake.actions.length,initial);
    await level.press('ArrowRight');
    await panel.getByText('Both bulbs confirmed.').waitFor();
    await panel.getByRole('button',{name:'Remember for sofa reading'}).click();
    await panel.getByRole('button',{name:'Undo saved preference for sofa reading'}).waitFor();
    const changes=fake.actions.slice(initial);
    assert.deepEqual(changes.map(a=>a.body.action),['apply','learn']);
    assert.ok(changes.every(a=>a.path===denBase+'/coordinator/sofa-brightness'));
    assert.equal(changes[0].body.event_id,changes[1].body.event_id);
  } finally {
    await context.close(); fake.sofaControl=null; fake.recordedCoordinator=null;
  }
});

inPart(10, 'normal Den hides virtual spots and walking receivers locally while the coordinator keeps running', { timeout: 120000 }, async () => {
  const initial = { ...fake.control }, actions = fake.actions.length;
  fake.control = { ...initial, on: true, stopped: false };
  const { page, context } = await openHome(false, { deviceScaleFactor: 0.5, previousLayout:true });
  const details = page.locator('[data-den-node-inspector="coordinator"]');
  const toggle = details.getByRole('checkbox', { name: 'Show virtual spotlights in 3D' });
  const openSpot = async () => {
    await page.getByRole('button', { name: 'Why', exact: true }).click();
    await details.locator('summary').filter({ hasText: /^Simulated spot/ }).click();
  };
  const freshSpot = () => page.waitForFunction(() => window.HomeDenLiveView?.status()?.spot?.fixtures.some(row => row.on),
    null, { timeout: 45000 });
  const waitVisibility = visible => page.waitForFunction(expected => {
    const overlay = window.__APT_ENGINE?.overlay, fixtures = overlay?.virtualFixturesReadback()?.fixtures || [];
    const group = overlay?.virtualFixturesGroup;
    return group?.visible === expected && fixtures.length && fixtures.every(({ fixture_id }) => {
      const receiver = overlay.walkingFloorReceiver(fixture_id);
      let parent = receiver?.mesh;
      while (parent && parent !== group) parent = parent.parent;
      return parent === group && (expected || receiver.read() === null);
    });
  }, visible);
  try {
    await freshSpot();
    await openSpot();
    assert.equal(await toggle.isChecked(), true);
    await toggle.uncheck();
    await waitVisibility(false);
    await freshSpot();
    assert.equal(await page.evaluate(() => window.HomeDenLiveView.status().spot.on), true);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await freshSpot();
    await waitVisibility(false);
    await openSpot();
    assert.equal(await toggle.isChecked(), false, 'the hidden view survives a reload and new live frames');
    fake.spotStreaming = false;
    await page.waitForFunction(() => !window.HomeDenLiveView.status().spot);
    await toggle.check();
    await waitVisibility(true);
    assert.ok(await page.evaluate(() => window.__APT_ENGINE.overlay.virtualFixturesReadback().fixtures
      .every(row => !row.state.spotlight.on)), 'showing the layer cannot resurrect an expired spot');
    fake.spotStreaming = true;
    await freshSpot();
    assert.equal(fake.actions.length, actions, 'the display switch sent no equipment or coordinator command');
    assert.equal(fake.control.on, true);
  } finally {
    fake.spotStreaming = true;
    fake.control = initial;
    await context.close();
  }
});

inPart(1, 'previous-layout desktop and phone timing exports join exact body and spot draws through GPU completion',
  { timeout: 120000 }, t => checkTiming(true, t));
inPart(5, 'default-layout desktop and phone timing exports join body draws through GPU completion and isolate Virtual spot draws',
  { timeout: 120000 }, t => checkTiming(false, t));

async function checkTiming(previousLayout, t) {
  const initial = { ...fake.control }, firstAction = fake.actions.length;
  const initialInterval = fake.eventIntervalMs, initialLease = fake.bodyLeaseS;
  // Give hosted software rendering a complete frame before the next packet supersedes it.
  // This checks correlation and expiry using the installed producer's supported two-second lease.
  fake.eventIntervalMs = 1000; fake.bodyLeaseS = 2;
  fake.control = { ...fake.control, on: true, stopped: false };
  try {
    for (const mobile of [false, true]) {
      const started = performance.now(), viewport = mobile ? 'phone' : 'desktop';
      const phase = name => t.diagnostic(`${viewport}, ${Math.round(performance.now() - started)} ms: ${name}`);
      // Keep full logical desktop/phone layouts while bounding software-renderer pixel work.
      phase('opening room');
      const { page, context } = await openHome(mobile, { latency: true, deviceScaleFactor: 0.5, previousLayout });
      try {
        // The previous room draws the coordinator's modeled spot mesh. Den's
        // isolated Virtual view draws its own output, so the live spot packet
        // must never get credit for the independent preview.
        const kinds = previousLayout ? ['body', 'spot'] : ['body'];
        if (!previousLayout) {
          phase('selecting Virtual');
          await page.locator('.den-mode [data-value="virtual"]').click();
          await page.waitForFunction(() =>
            window.HomeDS?.DenScanBus?.get().mode === 'virtual' &&
            window.__APT_ENGINE?.overlay?.virtualFixturesReadback?.()?.visible === true);
        }
        phase('waiting for GPU timing evidence');
        await page.waitForFunction(({ kinds, previousLayout }) => {
          const rows = window.HomeDenLatency?.snapshot().entries || [];
          return kinds.every(kind => rows.some(row => row.kind === kind && row.phase === 'gpu_completed')) &&
            (previousLayout || rows.some(row => row.kind === 'spot' && row.phase === 'unavailable'));
        }, { kinds, previousLayout }, { timeout: 60000 });
        const state = await page.evaluate(() => window.HomeDenLatency.snapshot());
        assert.equal(state.presentation_observed, false); assert.equal(state.physical_commands, false);
        assert.ok(state.entries.every(row => Number.isFinite(row.at_ms) && Number.isFinite(row.unix_ms)));
        if (!previousLayout) {
          assert.ok(state.entries.some(row => row.kind === 'spot' && row.phase === 'applied' && row.lit));
          assert.equal(state.entries.some(row => row.kind === 'spot' && ['submitted', 'gpu_completed'].includes(row.phase)), false,
            'a local preview draw does not witness a coordinator packet');
        }
        for (const kind of kinds) {
          const completed = state.entries.find(row => row.kind === kind && row.phase === 'gpu_completed');
          const identity = kind === 'body' ? 'run_id' : 'epoch';
          assert.equal(completed[identity], kind === 'body' ? 'authored-run' : fake.epoch);
          const same = state.entries.filter(row => row.kind === kind && row[identity] === completed[identity] && row.seq === completed.seq);
          assert.deepEqual(same.map(row => row.phase), ['received', 'decoded', 'scheduled', 'applied', 'submitted', 'gpu_completed']);
          assert.equal(same.find(row => row.phase === 'submitted').frame_id, completed.frame_id);
          assert.ok(completed.gpu_completed_at_ms >= completed.frame_submitted_at_ms);
        }
        phase('matched timing evidence; exporting trace');
        const timingHost = previousLayout ? page : await openDenRoomTools(page);
        const [download] = await Promise.all([page.waitForEvent('download'), timingHost.getByRole('button', { name: 'Save timing', exact: true }).click()]);
        assert.equal(download.suggestedFilename(), 'home-den-latency.json');
        const exported = JSON.parse(fs.readFileSync(await download.path(), 'utf8'));
        assert.doesNotMatch(JSON.stringify(exported), /position_mm|target_m|shoulder|track_id|private/);
        const report = reportTrace(exported);
        assert.equal(report.visible_paint_observed, false);
        assert.equal(exported.schema, 'home-den-latency-1');
        const capture = report.kinds.body.capture_estimate;
        assert.equal(capture.qualified, false);
        assert.ok(capture.clock_mapping.samples > 0, 'completed body draws include their bootstrap clock interval');
        assert.equal(capture.clock_mapping.invalid_samples, 0);
        assert.ok(capture.clock_mapping.setup_round_trip_bound_ms.p50 >= 0);
        assert.ok(capture.clock_mapping.uncertainty_at_receive_ms.p50 >= 5);
        phase('verified downloaded trace');
      } catch (error) {
        const diagnostics = await Promise.race([page.evaluate(() => {
          const trace = window.HomeDenLatency?.snapshot(), den = window.HomeDenLiveView?.status();
          const engine = window.__APT_ENGINE, overlay = engine?.overlay, canvas = engine?.renderer?.domElement;
          const fixtureState = overlay?.virtualFixturesReadback?.(), scope = overlay?.coordinatorSpotScope?.();
          const rect = canvas?.getBoundingClientRect(), bodyRoot = engine?.apartmentRoot?.getObjectByName('home-apartment-body-owned');
          const counts = {}, reasons = {};
          for (const row of trace?.entries || []) {
            const key = row.kind + '/' + row.phase;
            counts[key] = (counts[key] || 0) + 1;
            if (row.reason) reasons[row.reason] = (reasons[row.reason] || 0) + 1;
          }
          const boot = window.__bootState, perf = window.__homePerf?.snapshot();
          return {
            loaded: !!trace, pending: trace?.pending, dropped: trace?.dropped_entries,
            counts, reasons, recent: trace?.entries.slice(-12), hidden: document.hidden, ready_state: document.readyState,
            backend: engine?.rendererBackend, engine: !!engine, mode: engine?.modes?.mode,
            canvas: canvas ? { connected: canvas.isConnected, width: rect.width, height: rect.height,
              top: rect.top, left: rect.left, visibility: getComputedStyle(canvas).visibility,
              owner: canvas.parentElement?.dataset?.aptSpatialOwner ?? null,
              frame: engine.renderer.info?.render?.frame, calls: engine.renderer.info?.render?.calls } : null,
            den: den ? { mounted: den.mounted, stream: den.stream, events: den.events, banner: den.banner,
              body: den.body ? { stream: den.body.stream, mounted: den.body.mounted, frames: den.body.frames,
                reason: den.body.reason, since_s: den.body.since_s, last_paint_age_s: den.body.last_paint_age_s,
                points: den.body.layer?.points, presence: den.body.layer?.presence, webgpu: den.body.layer?.webgpu } : null,
              spot: den.spot ? { epoch: den.spot.epoch, seq: den.spot.seq, generation: den.spot.generation,
                deadline_left_ms: den.spot.deadline - performance.now(), fixtures: den.spot.fixtures?.length } : null } : null,
            overlay: overlay ? { owned: overlay.denSpotSnapshotOwned, status: fixtureState?.status,
              reason: fixtureState?.reason, visible: fixtureState?.visible, fixtures: fixtureState?.fixture_count,
              scope_generation: scope?.generation, scope_fixtures: scope?.fixture_ids?.length,
              held: overlay.virtualFixtureHandHolds?.().length } : null,
            body_root: bodyRoot ? { visible: bodyRoot.visible, children: bodyRoot.children.slice(0, 8).map(child => ({
              name: child.name, visible: child.visible, count: child.count ?? child.geometry?.drawRange?.count,
              opacity: child.material?.uniforms?.uOpacity?.value })) } : null,
            boot: boot ? { done: boot.done, loaded: boot.loaded, total: boot.total, current: boot.current, phase: boot.phase,
              failed: !!boot.failed } : null,
            jsx: { compiled: perf?.bootFiles?.filter(row => row.phase === 'precompiled').length,
              transformed: perf?.bootFiles?.filter(row => row.phase === 'transform').length,
              apartment: perf?.bootFiles?.filter(row => row.file === 'home-apartment.jsx').map(row => ({ phase: row.phase, ms: row.durationMs })).slice(-4) },
          };
        }), delay(3000).then(() => ({ evaluation_timeout: true }))]);
        throw new Error(error.message + '\nTiming: ' +
          JSON.stringify({ viewport: mobile ? 'phone' : 'desktop', previousLayout, ...diagnostics }), { cause: error });
      } finally { await context.close(); }
    }
    assert.equal(fake.actions.length, firstAction, 'timing and local downloads create no upstream writes');
  } finally { fake.control = initial; fake.eventIntervalMs = initialInterval; fake.bodyLeaseS = initialLease; }
}

async function startPreview(config) {
  const child = spawn(process.env.PYTHON || 'python', ['-B', 'tools/den-live/test_sofa_browser_backend.py'],
    { cwd: root, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-8000); });
  const lines = createInterface({ input: child.stdout });
  const command = value => child.stdin.write(JSON.stringify(value) + '\n');
  const closed = new Promise(resolve => child.once('close', resolve));
  child.stdin.on('error', () => {});
  command(config);
  try {
    for await (const line of lines) {
      if (!line.startsWith('{')) continue;
      const ready = JSON.parse(line);
      if (Number.isInteger(ready.port)) {
        return { port: ready.port, command, closed, stop: async () => {
          command({ command: 'close' });
          const timeout = setTimeout(() => child.kill(), 5000);
          try { await closed; } finally { clearTimeout(timeout); }
        } };
      }
    }
  } catch (error) { stderr += '\n' + error.message; }
  child.kill();
  throw Error('Python preview did not start\n' + stderr);
}

inPart(1, 'full Serve shell and managed HA WebSocket on a fresh desktop and phone', { timeout: 120000 }, async () => {
  for (const mobile of [false, true]) {
    const { page, context } = await openHome(mobile);
    try {
      // The handshake shares the browser's six HTTP/1.1 connections to this host with the shell's boot requests (and the
      // JSX compiles in the browser here), so a socket opened mid-boot can wait well past 5 s for one. Let the apartment
      // engine come up first, then give the handshake 15 s.
      await page.waitForFunction(() => !!window.__APT_ENGINE, null, { timeout: 60000 });
      assert.equal(await page.locator('[data-look-only], input[placeholder="paste token"], iframe[src*="lighting-review"]').count(), 0);
      const auth = await page.evaluate(() => fetch('/auth/status').then(response => response.json()));
      assert.equal(auth.access, 'serve');
      assert.deepEqual(await context.cookies(), []);
      const pong = await page.evaluate(() => new Promise((resolve, reject) => {
        const socket = new WebSocket('wss://' + location.host + '/proxy/ha/api/websocket');
        const timer = setTimeout(() => { socket.close(); reject(new Error('HA handshake timed out')); }, 15000);
        socket.onerror = () => { clearTimeout(timer); reject(new Error('HA WebSocket failed')); };
        socket.onmessage = ({ data }) => {
          const value = JSON.parse(data);
          if (value.type === 'auth_required') socket.send(JSON.stringify({ type: 'auth', access_token: window.__HOME_WEB_HA_TOKEN }));
          if (value.type === 'auth_ok') socket.send(JSON.stringify({ type: 'ping', id: 83 }));
          if (value.type === 'pong') { clearTimeout(timer); socket.close(); resolve(value.id); }
        };
      }));
      assert.equal(pong, 83);
      assert.ok(fake.ws.some(value => value.type === 'auth' && value.access_token === haToken));
    } finally { await context.close(); }
  }
  assert.equal((await request('http://127.0.0.1:' + ordinaryPort + '/')).status, 401);
});

inPart(4, 'label CAS, exact virtual controls and body rollback gate through the browser origin', { timeout: 90000 }, async () => {
  const initial = { ...fake.control };
  const { page, context } = await openHome(false);
  try {
    const results = await page.evaluate(async base => {
      const labelUrl = base + '/labels';
      const original = await fetch(labelUrl).then(r => r.json());
      const edit = { ...original, labels: original.labels.map(label => ({ ...label, name: 'Book table' })) };
      const put = () => fetch(labelUrl, { method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Home-Den-Labels': '1' },
        body: JSON.stringify(edit) });
      const call = (command, body) => fetch(base + '/coordinator/' + command, { method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Home-Den-Live-CSRF': '1' }, body: JSON.stringify(body) });
      const save = await put(), stale = await put();
      const on = await call('switch', { on: true });
      const stop = await call('stop', {});
      const stopped = await stop.json();
      const rejected = await call('resume', { stop_counter: stopped.stop_counter - 1 });
      const resumed = await call('resume', { stop_counter: stopped.stop_counter });
      const off = await call('switch', { on: false });
      return [save.status, stale.status, on.status, stop.status, rejected.status, resumed.status, off.status];
    }, denBase);
    assert.deepEqual(results, [200, 409, 200, 200, 409, 200, 200]);
    assert.ok(fake.actions.filter(row => row.path.startsWith(denBase)).every(row => !row.headers.authorization && !row.headers.cookie));
    fake.bodyAvailable = false;
    const downgraded = await page.evaluate(async path => { const r = await fetch(path + '/body'); return [r.status, await r.text()]; }, denBase);
    assert.equal(downgraded[0], 503);
    assert.ok(!downgraded[1].includes('den-live-body-1'));
  } finally { fake.bodyAvailable = true; fake.control = initial; await context.close(); }
});

for(const previousLayout of [true,false])inPart(3, 'cross-home card works during HA outage and recovers a lost reply on reload · '+(previousLayout?'previous layout':'Den phone'), { timeout: 120000 }, async () => {
  fake.haOffline = true;
  // Keep the same desktop/phone CSS geometry while limiting the scan's
  // software-renderer work across the three cold page loads.
  const { page, context } = await openHome(!previousLayout,{previousLayout,deviceScaleFactor:0.5});
  let phase = 'open chat';
  let blockAuth = false, deniedAuth = 0;
  page.setDefaultTimeout(15_000);
  try {
    const command = 'Turn on the reading lamp in both homes';
    async function showChat() {
      if(!previousLayout){
        // Wait for the registered Victoria workspace before using its chat.
        // The previous shell can appear briefly during the room's first load.
        await page.locator('.apt-home-shell[data-den-design="on"]').waitFor({timeout:45000});
        const tray=page.getByRole('dialog',{name:'Controls',exact:true});
        if(!await tray.isVisible())await page.getByRole('button',{name:'Controls',exact:true}).click();
        await tray.getByRole('tab',{name:/^Chat/}).click();
        if(blockAuth) {
          await tray.getByText('Waiting for Home sign-in verification', {exact:true}).waitFor();
          await page.waitForFunction(() => window.HomeCameraQuery?.readAuthority() === null);
          assert.ok(deniedAuth > 0, 'the first verification failed through the served browser');
          assert.equal(await tray.locator('[data-den-chat-composer] textarea').count(), 0);
          assert.equal(await tray.getByRole('button', {name:'Check outcome'}).count(), 0);
          blockAuth = false;
        }
        await page.locator('[data-den-chat-composer] textarea').waitFor();
        return;
      }
      // The previous shell can present its tabs before the registered room
      // has taken ownership. Verify the mounted room before activating Chat.
      await page.waitForFunction(() => window.__APT_ENGINE?.siteId === 'victoria' &&
        document.querySelector('.apt-home-stage [data-home-apartment-view="1"] canvas')?.isConnected, null, { timeout: 45000 });
      const tab = page.getByRole('tab', {name:'Chat',exact:true});
      await tab.focus();
      await tab.and(page.locator(':focus')).waitFor();
      await page.keyboard.press('Enter');
      await page.locator('#apt-home-tab-chat[aria-selected=true]').waitFor();
      await page.getByRole('combobox', {name:'Command input'}).waitFor();
    }
    await showChat();
    await page.evaluate(() => localStorage.setItem('hg-prefs', JSON.stringify({
      endpoint: 'https://stale.invalid/ha', token: 'authored-stale-token', s2sBase: 'wss://stale.invalid/bridge'
    })));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!window.HomeLightingControl && window.HomeServe?.active);
    await showChat();
    phase = 'wait for HA outage status';
    if(previousLayout)await page.locator('[data-home-managed-ha="unavailable"]').waitFor();
    else{
      // A room-wide outage notice replaces the composer's duplicate status in
      // the Den. Check the effect on a real draft in either presentation.
      const ordinary='What is happening in the Den?';
      const field=page.locator('[data-den-chat-composer] textarea');
      await field.fill(ordinary);
      await page.waitForFunction(()=>document.querySelector('[data-den-chat-composer] [aria-label="Send message"]')?.matches(':disabled,[aria-disabled=true]'));
      assert.equal(await field.inputValue(),ordinary);
    }
    assert.equal(await page.locator('input[placeholder="paste token"]').count(), 0);
    assert.equal(await page.getByText(/use \/token|bad token/i).count(), 0);
    async function send() {
      const input = previousLayout?page.getByRole('combobox', { name: 'Command input' }):page.locator('[data-den-chat-composer] textarea');
      await input.fill(command);
      if(previousLayout)await input.press('Enter');
      else await page.getByRole('button',{name:'Send message'}).click();
    }
    phase = 'send lighting command';
    await send();
    phase = 'wait for lighting result';
    await page.getByText(/Done.*Reading lamp.*Los Angeles.*Reading lamp.*Victoria/).waitFor();
    assert.equal(await page.locator('iframe[src*="lighting-review"]').count(), 0);
    await delay(1250);
    phase = 'simulate a lost action response';
    fake.dropLightingReply = true;
    await send();
    await page.getByRole('button', { name: 'Check outcome' }).waitFor();
    const actions = fake.actions.filter(row => row.path.endsWith('/serve-lighting/action'));
    const outcomes = fake.actions.filter(row => row.path.endsWith('/serve-lighting/outcome')).length;
    const lost = actions.at(-1).body.operation_id;
    phase = 'reload and look up the lost action';
    if(!previousLayout) {
      blockAuth = true;
      await page.route(origin + '/auth/status', route => {
        if(!blockAuth)return route.fallback();
        deniedAuth++;
        return route.fulfill({status:503,json:{error:'temporary_verification_failure'}});
      });
    }
    await page.reload({ waitUntil: 'domcontentloaded' });
    // As after the first reload: the shell must be up before its Chat tab can be clicked.
    await page.waitForFunction(() => !!window.HomeLightingControl && window.HomeServe?.active, null, { timeout: 45000 });
    await showChat();
    await page.getByRole('button', { name: 'Check outcome' }).click();
    await page.getByText(/Done.*Reading lamp.*Los Angeles.*Reading lamp.*Victoria/).waitFor();
    assert.equal(fake.actions.filter(row => row.path.endsWith('/serve-lighting/action')).length, actions.length);
    assert.equal(fake.actions.filter(row => row.path.endsWith('/serve-lighting/outcome')).length, outcomes + 1);
    assert.equal(fake.actions.at(-1).body.operation_id, lost);
  } catch (error) {
    const chat = await page.locator('[data-home-chat-surface]').innerText({ timeout: 1500 }).catch(() => '');
    const diagnostic = phase + ': ' + error.message + '\nChat: ' + chat.slice(-1500) +
      '\nFake lighting calls: ' + fake.actions.filter(row => row.path.includes('/serve-lighting/')).length;
    assert.fail(diagnostic);
  } finally { fake.haOffline = false; fake.dropLightingReply = false; await context.close(); }
});

async function openDenRoomTools(page) {
  await page.getByRole('button', { name: 'Victoria Den', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Room tools', exact: true }).click();
  const tools = page.getByRole('dialog', { name: 'Controls', exact: true });
  await tools.getByRole('heading', {name:'Room tools'}).waitFor();
  return tools;
}

// SwiftShader on a busy runner can slow this case well past its usual minute. If it still times out, the abort puts the
// fake back and closes this case's browser at once, so the cases after it don't inherit paused streams or a Stop.
function mobileBodyDrawn(page, bodyVisible, previewVisible=bodyVisible, labelsVisible=bodyVisible) {
  return page.waitForFunction(([body, preview, labels]) => {
      const engine = window.__APT_ENGINE, host = engine.renderer.domElement.closest('[data-home-apartment-view]');
      return engine.apartmentRoot.getObjectByName('home-apartment-body-owned')?.visible === body
        && engine.apartmentRoot.getObjectByName('home-apartment-people-owned')?.visible === preview
        && host.querySelector('.apt-body-labels')?.hidden === !labels;
    }, [bodyVisible, previewVisible, labelsVisible], { timeout: 8000 });
}

inPart(10, 'the previous room Layers and plate hover preserve the visible body without renewing a retained frame', { timeout: 120000 }, async t => {
  const firstAction = fake.actions.length;
  const { page, context } = await openHome(true, { previousLayout:true });
  const live = () => page.evaluate(() => window.HomeDenLiveView.status());
  try {
    await page.waitForFunction(() => window.HomeDenLiveView?.status()?.body?.layer?.points > 0, null, { timeout: 60000 });
    await page.waitForFunction(() => window.HomeDenLiveView.markers().length === 1, null, { timeout: 10000 });
    const keepBody = page.getByRole('checkbox', { name: 'Body', exact: true });
    const bodyDrawn = (...args) => mobileBodyDrawn(page, ...args);
    await page.evaluate(() => { document.querySelector('[data-home-apartment-view]').dataset.oakCameraRoom = '1'; });
    const openLayers = () => page.getByRole('button', { name: 'Layers', exact: true }).click();
    const closeLayers = () => page.getByRole('button', { name: 'Close layers' }).click();
    await openLayers();
    assert.equal(await keepBody.isChecked(), true);
    await keepBody.uncheck();
    await bodyDrawn(false);
    assert.equal((await live()).body.layer.trackId, 'authored-track');
    assert.equal(await page.evaluate(() => window.HomeDenLiveView.markers().length), 1);
    const bodyConnection = [...fake.bodies][0];
    await page.evaluate(() => {
      const room = document.querySelector('[data-home-apartment-view]');
      room.dataset.denSwellRoom = '1';
      room.dataset.denSwellHover = '1';
    });
    await bodyDrawn(false);
    await keepBody.check();
    await bodyDrawn(true);
    await closeLayers();
    assert.deepEqual([...fake.bodies], [bodyConnection], 'display layers reuse the authorized camera stream');
    await t.test('a plate hover projects onto the visible retained camera pose without making it fresh', async () => {
      const hover = active => page.evaluate(on => {
        const room = document.querySelector('[data-home-apartment-view]');
        if (on) room.dataset.denSwellHover = '1';
        else delete room.dataset.denSwellHover;
      }, active);
      const projection = (presentation, projected) => page.waitForFunction(([expected, active]) => {
        const root = window.__APT_ENGINE.apartmentRoot.getObjectByName('home-apartment-body-owned');
        const material = root?.getObjectByName('body-recording')?.material;
        return window.HomeDenLiveView.swellBodyPresentation() === expected
          && material?.uniforms.uSwellHeldProjection.value === active
          && material.uniforms.uSwellBodyFresh.value === (expected === 'live');
      }, [presentation, projected]);
      function occupancy(seq, value) {
        const sampled = Date.now() / 1000 - 0.2;
        const receipt = { schema: 'den-body-occupancy-1', site: 'victoria', home: 'den',
          source: 'binary_sensor.inovelli_vzm32_sn_occupancy', epoch: 'd'.repeat(32), seq, occupancy: value,
          sampled_ts: sampled, expires_ts: sampled + 15 };
        bodyConnection.write('event: occupancy\ndata: ' + JSON.stringify(receipt) + '\n\n');
      }
      try {
        await hover(true);
        await projection('live', false);
        fake.bodyStreaming = false;
        occupancy(1, 'on');
        emitBody(bodyConnection, 'pose_unavailable');
        await projection('last_measured', true);
        const held = (await live()).body;
        assert.equal(held.layer, null);
        await hover(false);
        await projection('last_measured', false);
        await hover(true);
        await projection('last_measured', true);
        assert.equal((await live()).body.frames, held.frames);
        occupancy(2, 'off');
        await projection('empty', false);
        assert.equal((await live()).body.frames, held.frames);
        fake.bodyStreaming = true;
        await projection('live', false);
      } finally {
        fake.bodyStreaming = true;
        await hover(false);
      }
    });
    await page.evaluate(() => { document.querySelector('[data-home-apartment-view]').dataset.oakPreviewActive = '1'; });
    await bodyDrawn(true, true);
    await page.evaluate(() => { delete document.querySelector('[data-home-apartment-view]').dataset.oakPreviewActive; });
    await bodyDrawn(true);
    await page.evaluate(() => { delete document.querySelector('[data-home-apartment-view]').dataset.oakCameraRoom; });
    await bodyDrawn(true);

    await page.reload({waitUntil:'domcontentloaded'});
    await page.waitForFunction(() => window.HomeDenLiveView?.status()?.body?.layer?.points > 0, null, { timeout: 60000 });
    await page.evaluate(() => { document.querySelector('[data-home-apartment-view]').dataset.oakCameraRoom = '1'; });
    await bodyDrawn(true);
    await openLayers();
    assert.equal(await keepBody.isChecked(), true, 'the body preference survives reload');
    await keepBody.uncheck();
    await bodyDrawn(false, false);
    await closeLayers();
    await page.evaluate(() => { delete document.querySelector('[data-home-apartment-view]').dataset.oakCameraRoom; });

    assert.equal(fake.actions.length, firstAction, 'body and overlay visibility caused no writes');
  } finally { fake.bodyStreaming=true; await context.close(); }
});

inPart(2, 'the mobile Den draws a face-free figure, and Stop holds the visible spot through replay, restart and reload', { timeout: 240000 }, async t => {
  const initial = { ...fake.control }, initialEpoch = fake.epoch;
  const firstAction = fake.actions.length;
  const restore = () => { fake.control = initial; fake.epoch = initialEpoch; fake.bodyStreaming = true; fake.spotStreaming = true; };
  const { page, context } = await openHome(true);
  t.signal.addEventListener('abort', () => { restore(); context.close().catch(() => {}); }, { once: true });
  const panel = page.locator('[data-den-coordinator]');
  const button = command => panel.locator(`[data-den-coordinator-${command}]`);
  const tools = page.getByRole('dialog', { name:'Controls', exact:true });
  const openCoordinator = async () => {
    if (!await panel.isVisible()) {
      const open = tools.getByRole('button', { name:'Lighting coordinator', exact:true });
      if (!await open.isVisible()) await openDenRoomTools(page);
      await open.click();
    }
    if (!(await panel.evaluate(details => details.open))) await panel.locator(':scope > summary').click();
  };
  const live = () => page.evaluate(() => window.HomeDenLiveView.status());
  const waitForSpot = (on, timeout = 15000) => page.waitForFunction(lit => {
    const engine = window.__APT_ENGINE, spots = engine?.overlay?.virtualFixturesReadback()?.fixtures || [];
    const virtual = window.HomeDenLiveView?.status()?.spot;
    return spots.length && spots.every(row => row.state.spotlight.on === lit)
      && virtual?.fixtures?.every(row => row.on === lit);
  }, on, { timeout });
  const readDrawn = () => page.evaluate(() => {
    const overlay = window.__APT_ENGINE?.overlay;
    const roots = overlay?.virtualFixturesGroup?.children || [];
    return roots.map(root => root.getObjectByName('robotic-spotlight')?.userData.channel?.on);
  });
  try {
    await page.waitForFunction(() => window.HomeDenLiveView?.status()?.body?.layer?.points > 0, null, { timeout: 60000 });
    assert.equal((await live()).body.layer.trackId, 'authored-track');
    assert.ok((await live()).body.last_paint_age_s > 0);
    // With the body feature on, the body, its label and the label's ring carry the person: the people layer's floor
    // marker (disc, ring, arrow) is never drawn in the den, so nothing can flicker under them (design A).
    const markerShown = () => page.evaluate(() => window.__APT_ENGINE?.apartmentRoot?.getObjectByName('person-authored-person')?.visible ?? null);
    await page.waitForFunction(() => window.HomeDenLiveView.markers().length === 1, null, { timeout: 10000 });
    assert.equal(await markerShown(), false, 'no floor marker under the body');
    const view = page.getByRole('button', { name:'View', exact:true });
    const keepBody = page.getByRole('group', { name:'Layers', exact:true }).getByRole('checkbox', { name:'Body', exact:true });
    const openLayers = () => view.click();
    const closeLayers = () => page.keyboard.press('Escape');
    const bodyDrawn = (...args) => mobileBodyDrawn(page, ...args);
    const bodyConnection = [...fake.bodies][0];
    await openLayers();
    assert.equal(await keepBody.isChecked(), true);
    await keepBody.click();
    assert.equal(await keepBody.isChecked(), false);
    await bodyDrawn(false);
    assert.equal((await live()).body.layer.trackId, 'authored-track');
    assert.equal(await page.evaluate(() => window.HomeDenLiveView.markers().length), 1);
    await keepBody.click();
    assert.equal(await keepBody.isChecked(), true);
    await bodyDrawn(true);
    await closeLayers();
    assert.deepEqual([...fake.bodies], [bodyConnection], 'the redesigned View reuses the authorized camera stream');
    assert.equal(fake.bodies.size, 1);
    assert.equal(fake.streams.size, 1);
    fake.bodyStreaming = false;
    for (const connection of fake.bodies) emitBody(connection, 'ambiguous');
    await page.waitForFunction(() => {
      const status = window.HomeDenLiveView?.status();
      return status?.body?.reason === 'ambiguous' && status.body.layer?.points === 0 && status.layer?.tracks === 1;
    });
    await delay(600);   // a few frames into the gap
    assert.equal(await markerShown(), false, 'a gap in the body frames never brings the floor marker back');
    fake.bodyStreaming = true;
    await page.waitForFunction(() => window.HomeDenLiveView?.status()?.body?.layer?.points > 0);
    await page.waitForFunction(() => window.HomeDenLiveView?.status()?.coordinator?.kind === 'running');
    const dark = await readDrawn();
    assert.ok(dark.length && dark.every(on => on === false));
    await openCoordinator();
    await clickCoordinator(page, button('switch'), 'switch');
    await waitForSpot(true);
    assert.ok((await readDrawn()).every(on => on === true));
    await tools.getByRole('button', { name:'Room tools, back', exact:true }).click();
    await tools.getByRole('button', { name:'Lighting evidence', exact:true }).click();
    const lightDetails = page.locator('[data-den-node-inspector="coordinator"]');
    await lightDetails.locator('summary').filter({ hasText: /^Simulated spot/ }).click();
    assert.match(await lightDetails.locator('[data-den-coordinator-why]').innerText(), /wrists.*trace-1/);
    await page.keyboard.press('Escape');
    await tools.getByRole('heading', { name:'Room tools', exact:true }).waitFor();
    await openCoordinator();
    const lit = (await live()).spot.fixtures[0];
    assert.deepEqual([lit.pan_deg, lit.tilt_deg, lit.level, lit.keep_lit_token, lit.move_decision_id],
      [-45, 30, 200 / 254, 7, golden.decision_id]);
    fake.spotStreaming = false;
    await page.waitForFunction(() => {
      const status = window.HomeDenLiveView?.status();
      const rows = window.__APT_ENGINE?.overlay?.virtualFixturesReadback()?.fixtures || [];
      return !status?.spot && status?.layer?.tracks === 1 && rows.length && rows.every(row => !row.state.spotlight.on);
    });
    fake.spotStreaming = true;
    await waitForSpot(true);
    const preStop = spotEvent();
    await clickCoordinator(page, button('stop'), 'stop');
    await waitForSpot(false);
    for (const stream of fake.streams) stream.write('event: spot_snapshot\ndata: ' + JSON.stringify({ ...preStop, seq: ++fake.seq }) + '\n\n');
    await delay(400);
    assert.ok((await readDrawn()).every(on => on === false));
    fake.epoch = 'fixture-restarted';
    for (const stream of fake.streams) stream.end();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.HomeDenLiveView?.status()?.spot?.epoch === 'fixture-restarted', null, { timeout: 60000 });
    await bodyDrawn(true);
    await openLayers();
    assert.equal(await keepBody.isChecked(), true, 'the body preference survives reload');
    await keepBody.click();
    assert.equal(await keepBody.isChecked(), false);
    await bodyDrawn(false, false);
    await closeLayers();
    assert.ok((await readDrawn()).every(on => on === false));
    const other = await context.newPage();
    try {
      await other.bringToFront();
      await other.goto(page.url(), { waitUntil: 'domcontentloaded' });
      await other.waitForFunction(() => window.HomeServe?.active === true && !!window.HomeLightingControl
        && window.__APT_ENGINE?.siteId === 'victoria' && window.HomeDenLiveView?.status()?.mounted === true,
      null, { timeout: 60000 });
      await other.waitForFunction(() => !document.hidden && window.HomeDenLiveView?.status()?.spot?.stopped === true);
      const observed = await other.evaluate(() => window.HomeDenLiveView.status().spot.stop_counter);
      await page.bringToFront();
      await page.waitForFunction(() => !document.hidden && window.HomeDenLiveView?.status()?.coordinator?.kind === 'running');
      await openCoordinator();
      await clickCoordinator(page, button('stop'), 'stop');
      // The second tab submits its previously observed counter when the owner returns to it.
      await other.bringToFront();
      const staleResume = await other.evaluate(async ({ url, stop_counter }) => {
        const response = await fetch(url + '/resume', { method: 'POST', headers: {
          'Content-Type': 'application/json', 'X-Home-Den-Live-CSRF': '1',
        }, body: JSON.stringify({ stop_counter }) });
        return response.status;
      }, { url: denBase + '/coordinator', stop_counter: observed });
      assert.equal(staleResume, 409, 'a second tab cannot resume past a newer Stop');
      await page.bringToFront();
      assert.ok((await readDrawn()).every(on => on === false));
    } catch (error) {
      const otherState = await other.evaluate(() => ({ hidden: document.hidden, den: window.HomeDenLiveView?.status(),
        engine: !!window.__APT_ENGINE, ready_state: document.readyState,
        boot: window.__bootState ? { done: window.__bootState.done, loaded: window.__bootState.loaded,
          total: window.__bootState.total, failed: !!window.__bootState.failed } : null }));
      error.message += '\nOther tab: ' + JSON.stringify(otherState);
      throw error;
    } finally { await other.close(); }
    await clickCoordinator(page, button('resume'), 'resume');
    await waitForSpot(true);
    await clickCoordinator(page, button('switch'), 'switch');
    await waitForSpot(false);
    assert.ok((await readDrawn()).every(on => on === false));
    assert.equal(await panel.locator('[data-den-coordinator-desk]').count(), 0);
    assert.deepEqual(fake.actions.slice(firstAction).map(row => row.path), ['switch', 'stop', 'stop', 'resume', 'resume', 'switch']
      .map(operation => denBase + '/coordinator/virtual/' + operation));
  } catch (error) {
    error.message += '\nDen state: ' + JSON.stringify(await page.evaluate(() => window.HomeDenLiveView?.status() || null));
    throw error;
  } finally { restore(); await context.close(); }
});

inPart(7, 'explicit camera text opens once and labels still select in edit mode', { timeout: 75000 }, async t => {
  const previous = fake.labels, firstAction = fake.actions.length;
  const lensId = 'l-oak-d-pro-optical-origin';
  const ordinary = previous.labels[0];
  fake.labels = { ...previous, labels: [
    { ...ordinary, box: { ...ordinary.box, centre_m: [.4, 1.5, .4] } },
    { ...ordinary, id: lensId, name: 'OAK-D Pro lens', kind: 'other', box: { ...ordinary.box, size_m: [.1, .1, .1] } },
    { ...ordinary, id: DEN_SWELL_PLATE_ID, name: 'Wall switch', kind: 'other', status: 'suggested',
      box: { ...ordinary.box, centre_m: [2.15, 1.6, .4], size_m: [.14, .04, .12] } },
  ] };
  let context;
  try {
    context = await browser.newContext({ ignoreHTTPSErrors: true, serviceWorkers: 'block', hasTouch: true, viewport: { width: 1000, height: 650 } });
    const page = await context.newPage();
    // Run the real label and pipeline widgets over an authored room, without starting media or a scene renderer.
    await page.route(origin + '/camera-entry-test', route => route.fulfill({ contentType: 'text/html', body:
      `<link rel="stylesheet" href="/home-tokens.css"><script type="importmap">{"imports":{"three":"/vendor/three-0.180.0/three.module.js"}}</script>
      <main data-home-apartment-view="1" data-den-swell-room="1" data-oak-camera-room="1" data-oak-camera-access="1" style="position:relative;width:950px;height:600px">
      <div id="stage" style="height:100%;position:relative"><canvas width="950" height="600"></canvas></div></main>` }));
    await page.goto(origin + '/camera-entry-test');
    await page.evaluate(async scan => {
      const THREE = await import('three'), host = document.querySelector('#stage');
      const camera = new THREE.PerspectiveCamera(55, 950/600, .01, 100);
      camera.position.set(3, 3, 5); camera.lookAt(1.4, 1.5, .4); camera.updateMatrixWorld();
      const engine = { siteId: 'victoria', contentRevision: scan, apartmentRoot: new THREE.Group(),
        camera, renderer: { domElement: host.querySelector('canvas') } };
      const { createPicking } = await import('/home-3d/picking.js');
      engine.picking = createPicking(camera, host);
      window.__APT_ENGINE = engine;
      window.HomeDenLabels = { site: 'victoria', labels: '/api/den-live/v1/homes/den/labels' };
      await import('/home-den-labels-view.mjs');
      const { attachDenPipeline } = await import('/home-den-pipeline-layer.mjs');
      window.entryPipeline = attachDenPipeline({ engine, host, markers: () => [] });
      window.entryPipeline.setOn(true);
    }, den.revision);
    await page.waitForFunction(() => window.HomeDenLabelsView?.status()?.load === 'ok');
    await t.test('only a mouse hover on the registered visible plate controls Long swell', async () => {
      const plate = await page.evaluate(async id => {
        const e = window.__APT_ENGINE, { Vector3 } = await import('three');
        window.swellCalls = [];
        e.setDenSwellHover = (active, doc, sourceId) => window.swellCalls.push({ active, revision: doc?.revision, sourceId });
        e.modes = { mode: 'mesh' };
        window.entryPipeline.setOn(false);
        e.apartmentRoot.updateMatrixWorld(true);
        const label = window.HomeDenLabelsView.labels().find(l => l.id === id);
        const point = new Vector3(...label.box.centre_m).project(e.camera);
        const rect = e.renderer.domElement.getBoundingClientRect();
        return { x: rect.left + (.5 + point.x / 2) * rect.width, y: rect.top + (.5 - point.y / 2) * rect.height };
      }, DEN_SWELL_PLATE_ID);
      const cue = page.locator('.home-den-swell-source');
      const cameraCue = page.locator('[data-den-swell-body]');
      const hit = async () => {
        await page.mouse.move(2, 2);
        await page.mouse.move(plate.x, plate.y);
        await cue.waitFor({ state: 'visible' });
        assert.equal(await page.locator('main').getAttribute('data-den-swell-hover'), '1');
      };
      const inactive = async () => {
        await cue.waitFor({ state: 'detached' });
        assert.equal(await cameraCue.count(), 0);
        assert.equal(await page.locator('main').getAttribute('data-den-swell-hover'), null);
        assert.equal(await page.evaluate(() => window.swellCalls.at(-1)?.active), false);
      };
      await hit();
      assert.equal(await cue.textContent(), DEN_SWELL_SOURCE_LABEL);
      assert.equal(await cameraCue.textContent(), 'No camera points');
      assert.deepEqual(await page.evaluate(() => window.swellCalls), [{ active: true, revision: previous.revision, sourceId: DEN_SWELL_PLATE_ID }]);
      await page.evaluate(() => { window.__APT_ENGINE.denSwellSourceLabel = () => 'Authored source status'; });
      await page.getByText('Authored source status', { exact: true }).waitFor();
      for (const [presentation, caption] of [
        ['live', 'Live camera points'], ['last_measured', 'Last camera pose'], ['empty', 'No camera points'],
      ]) {
        await page.evaluate(value => { window.HomeDenLiveView = { swellBodyPresentation: () => value }; }, presentation);
        await cameraCue.filter({ hasText: caption }).waitFor();
        assert.equal(await cue.textContent(), 'Authored source status');
      }
      await page.evaluate(() => { delete window.HomeDenLiveView; });
      // Home's passive hover parallax rotates the camera slightly every frame after the mouse settles.
      await page.evaluate(() => {
        const e = window.__APT_ENGINE;
        e.displaySurfaceHit = () => { window.repickedAfterParallax = true; return null; };
        e.camera.rotateY(.0002); e.camera.updateMatrixWorld();
      });
      await page.waitForFunction(() => window.repickedAfterParallax);
      assert.equal(await page.evaluate(() => window.swellCalls.length), 1);
      await page.evaluate(() => { delete window.__APT_ENGINE.displaySurfaceHit; });
      await page.mouse.down(); await inactive(); await page.mouse.up();
      await page.touchscreen.tap(plate.x, plate.y);
      await page.waitForFunction(id => window.HomeDenLabelsView.status().tapped === id, DEN_SWELL_PLATE_ID);
      await inactive();
      await hit();
      await page.evaluate(() => { window.__APT_ENGINE.modes.mode = 'points'; }); await inactive();
      await hit();
      await page.evaluate(() => { const c = window.__APT_ENGINE.camera; c.position.x += .01; c.updateMatrixWorld(); }); await inactive();
      await hit();
      await page.evaluate(() => document.querySelector('main').removeAttribute('data-den-swell-room')); await inactive();
      await page.evaluate(() => document.querySelector('main').setAttribute('data-den-swell-room', '1'));
      await page.mouse.move(2, 2);
      await page.evaluate(() => {
        window.occludedPlatePick = false;
        window.__APT_ENGINE.displaySurfaceHit = () => { window.occludedPlatePick = true; return { point: [3, 3, 5] }; };
      });
      await page.mouse.move(plate.x, plate.y);
      await page.waitForFunction(() => window.occludedPlatePick);
      await inactive();
      await page.evaluate(() => { delete window.__APT_ENGINE.displaySurfaceHit; });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await hit();
      assert.equal(await cue.textContent(), 'Reduced motion');
      assert.equal(await page.evaluate(() => window.swellCalls.at(-1).active), false);
      await page.mouse.move(2, 2); await inactive();
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await page.evaluate(() => { const c = window.__APT_ENGINE.camera; c.position.x -= .01; c.updateMatrixWorld(); window.entryPipeline.setOn(true); });
    });
    await t.test('owner picks and saves the Pro origin before hovering either radar', async () => {
      const beforePlacement = structuredClone(fake.labels);
      await page.evaluate(() => { window.entryPipeline.setOn(false); delete window.__APT_ENGINE.denSwellSourceLabel; });
      const edit = page.getByRole('button', { name: 'Label objects in the den' });
      const close = page.getByRole('button', { name: 'Close Labels' });
      const place = page.getByRole('button', { name: 'Place Presence Pro' });
      const save = page.getByRole('button', { name: 'Save', exact: true });
      assert.equal(await page.evaluate(() => window.HomeDenLabelsView.proPlacementAction()), 'place');
      await edit.click(); await place.click();
      await page.getByText('Click the installed Everything Presence Pro in the scan', { exact: false }).waitFor();
      await page.getByRole('button', { name: 'Cancel placement' }).click();
      assert.equal(await save.isDisabled(), true);
      await place.click(); await page.keyboard.press('Escape'); await place.click();
      // A visible authored plane supplies an actual ray/scan intersection for the owner's click.
      const pick = { x: 300, y: 210 };
      const expected = await page.evaluate(async ({ x, y }) => {
        const e = window.__APT_ENGINE, { Plane, Vector3 } = await import('three');
        const plane = new Plane(new Vector3(0, 0, 1), -.9);
        e.displaySurfaceHit = (px, py) => {
          e.picking.pick([], px, py);
          const hit = e.picking.raycaster.ray.intersectPlane(plane, new Vector3());
          return hit && { point: hit.toArray(), normal: plane.normal.toArray() };
        };
        return e.displaySurfaceHit(x, y).point.map(v => Math.round(v * 1000) / 1000);
      }, pick);
      await page.mouse.click(pick.x, pick.y);
      await page.waitForFunction(id => window.HomeDenLabelsView.status().selected === id, DEN_SWELL_PRO_ID);
      await page.evaluate(() => window.__APT_ENGINE.apartmentRoot.updateMatrixWorld(true));
      await close.click();
      await page.waitForFunction(id => document.querySelector(`.home-den-labels-name[data-id="${id}"]`), DEN_SWELL_PRO_ID);
      await page.evaluate(() => { delete window.__APT_ENGINE.displaySurfaceHit; });
      await page.mouse.move(2, 2); await page.mouse.move(pick.x, pick.y);
      await page.waitForFunction(id => window.HomeDenLabelsView.status().hover === id, DEN_SWELL_PRO_ID);
      assert.equal(await page.locator('.home-den-swell-source').count(), 0, 'draft coordinates never drive a pulse');
      assert.deepEqual(fake.labels, beforePlacement);
      await edit.click(); await save.click();
      await page.waitForFunction(() => window.HomeDenLabelsView.status().save.state === 'saved');
      const pro = fake.labels.labels.find(l => l.id === DEN_SWELL_PRO_ID);
      assert.deepEqual(pro.box.centre_m, expected);
      assert.deepEqual({ name: pro.name, kind: pro.kind, by: pro.made_by, status: pro.status },
        { name: 'Everything Presence Pro', kind: 'other', by: 'owner', status: 'confirmed' });
      assert.deepEqual(fake.labels.labels.filter(l => l.id !== DEN_SWELL_PRO_ID), beforePlacement.labels);
      assert.equal(fake.labels.revision, beforePlacement.revision + 1);
      await close.click();
      assert.equal(await page.evaluate(() => window.HomeDenLabelsView.proPlacementAction()), 'edit');
      await page.evaluate(() => window.HomeDenLabelsView.beginProPlacement());
      await page.waitForFunction(id => window.HomeDenLabelsView.status().selected === id, DEN_SWELL_PRO_ID);
      await page.getByRole('button', { name: 'Move Presence Pro' }).click();
      await page.getByRole('button', { name: 'Cancel placement' }).click();
      assert.equal(await save.isDisabled(), true);
      await page.getByRole('button', { name: 'Move Presence Pro' }).click();
      // Moving onto a previously labelled surface uses the clicked surface and preserves the table's identity.
      const table = await page.evaluate(async id => {
        const e = window.__APT_ENGINE, { Vector3 } = await import('three');
        const mesh = e.apartmentRoot.getObjectsByProperty('isMesh', true).find(m => m.userData.labelId === id);
        const projected = mesh.getWorldPosition(new Vector3()).project(e.camera), rect = e.renderer.domElement.getBoundingClientRect();
        e.displaySurfaceHit = (px, py) => {
          const hit = e.picking.pick([mesh], px, py)[0];
          return hit && { point: hit.point.toArray(), normal: hit.face.normal.toArray() };
        };
        const x = Math.round(rect.left + (.5 + projected.x / 2) * rect.width);
        const y = Math.round(rect.top + (.5 - projected.y / 2) * rect.height);
        return { x, y, position: e.displaySurfaceHit(x, y).point.map(v => Math.round(v * 1000) / 1000) };
      }, ordinary.id);
      await page.mouse.click(table.x, table.y);
      await page.waitForFunction(id => window.HomeDenLabelsView.status().selected === id, DEN_SWELL_PRO_ID, { timeout: 3000 });
      assert.deepEqual(await page.evaluate(id => window.HomeDenLabelsView.labels().find(l => l.id === id).box.centre_m, DEN_SWELL_PRO_ID), table.position);
      await page.getByRole('button', { name: 'Undo' }).click();
      assert.deepEqual(await page.evaluate(() => window.HomeDenLabelsView.labels()), fake.labels.labels);
      await close.click();
      const plate = await page.evaluate(async id => {
        const e = window.__APT_ENGINE, { Vector3 } = await import('three');
        delete e.displaySurfaceHit; window.swellCalls = [];
        const label = window.HomeDenLabelsView.labels().find(l => l.id === id);
        const p = new Vector3(...label.box.centre_m).project(e.camera);
        const r = e.renderer.domElement.getBoundingClientRect();
        return { x: r.left + (.5 + p.x / 2) * r.width, y: r.top + (.5 - p.y / 2) * r.height };
      }, DEN_SWELL_PLATE_ID);
      const hover = async (point, id) => {
        await page.mouse.move(point.x, point.y);
        await page.waitForFunction(source => window.swellCalls.at(-1)?.sourceId === source && window.swellCalls.at(-1)?.active, id);
        assert.equal(await page.locator(`.home-den-labels-name[data-id="${id}"] .home-den-swell-source`).textContent(), DEN_SWELL_SOURCE_LABEL);
      };
      await hover(plate, DEN_SWELL_PLATE_ID); await hover(pick, DEN_SWELL_PRO_ID); await hover(plate, DEN_SWELL_PLATE_ID);
      assert.deepEqual(await page.evaluate(() => window.swellCalls.map(s => s.active ? s.sourceId : 'off')),
        [DEN_SWELL_PLATE_ID, 'off', DEN_SWELL_PRO_ID, 'off', DEN_SWELL_PLATE_ID]);
      await page.mouse.move(2, 2);
      await page.waitForFunction(() => document.querySelector('main').dataset.denSwellHover !== '1');
      await page.evaluate(() => window.entryPipeline.setOn(true));
    });
    await page.evaluate(() => {
      window.oakOpenCount = 0;
      window.oakPreview = {};
      window.addEventListener('home-den-oak-preview', event => { window.oakPreview[event.detail.source] = event.detail.active; });
      window.addEventListener('home-den-open-oak-camera', event => { event.stopImmediatePropagation(); window.oakOpenCount++; }, true);
      window.HomeDenLabelsView.setLayers({ surfaces: true, names: true });
    });
    const lens = page.getByRole('button', { name: 'Open OAK-D Pro live camera' });
    const rest = () => page.waitForFunction(id => !window.HomeDenLabelsView.names().some(row => row.id === id)
      && Math.abs(window.HomeDenLabelsView.looks()[id]?.opacity - .34) < .01, lensId);
    await rest();
    assert.equal(await lens.evaluate(el => el.tabIndex === 0 && getComputedStyle(el).pointerEvents === 'none'), true);
    await page.waitForFunction(id => window.HomeDenLabelsView.names().some(row => row.id === id), ordinary.id, { timeout: 4000 });
    // The camera looks at the lens center; its ordinary ten-centimetre OBB must win the real Three raycast.
    const center = await page.evaluate(() => {
      window.__APT_ENGINE.apartmentRoot.updateMatrixWorld(true);
      const r = window.__APT_ENGINE.renderer.domElement.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    await page.mouse.move(center.x, center.y);
    await page.waitForFunction(id => window.oakPreview.lens && window.HomeDenLabelsView.looks()[id]?.k > .95, lensId);
    await page.mouse.click(center.x, center.y);
    assert.equal(await page.evaluate(() => window.oakOpenCount), 1);
    await page.mouse.down(); await page.mouse.move(center.x + 30, center.y); await page.mouse.move(center.x, center.y); await page.mouse.up();
    assert.equal(await page.evaluate(() => window.oakOpenCount), 1);
    await page.mouse.move(2, 2);
    await rest();
    await page.evaluate(() => { const e = window.__APT_ENGINE; e.displaySurfaceHit = () => ({ point: e.camera.position.toArray() }); });
    await page.mouse.click(center.x, center.y);
    assert.equal(await page.evaluate(() => window.oakOpenCount), 1, 'nearer scan surface blocks the lens');
    await page.evaluate(() => { delete window.__APT_ENGINE.displaySurfaceHit; });
    await page.touchscreen.tap(center.x, center.y);
    assert.equal(await page.evaluate(() => window.oakOpenCount), 2);
    await page.mouse.move(2, 2);
    for (let i = 0; i < 20 && !(await lens.evaluate(el => el === document.activeElement)); i++) await page.keyboard.press('Tab');
    await page.waitForFunction(id => window.oakPreview.lens && window.HomeDenLabelsView.looks()[id]?.k > .95, lensId);
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => window.oakOpenCount), 3);
    await page.keyboard.press('Tab');
    await page.waitForFunction(() => window.oakPreview.lens === false);
    await page.evaluate(() => { window.HomeDenLabelsView.setLayers({ surfaces: false }); });
    await lens.waitFor({ state: 'detached' });
    await page.touchscreen.tap(center.x, center.y);
    assert.equal(await page.evaluate(() => window.oakOpenCount), 3, 'hidden labelled surfaces are not selectable');
    await page.evaluate(() => { window.HomeDenLabelsView.setLayers({ surfaces: true }); });
    const camera = page.locator('.home-den-pipeline-card[data-node="camera"]');
    await camera.hover();
    await page.waitForFunction(() => window.oakPreview.pipeline === true);
    await page.mouse.move(2, 2);
    await page.waitForFunction(() => window.oakPreview.pipeline === false);
    await page.keyboard.press('Tab'); await camera.focus();
    await page.waitForFunction(() => window.oakPreview.pipeline === true);
    await camera.press('Enter');
    assert.equal(await page.evaluate(() => window.oakOpenCount), 4);
    await page.locator('.home-den-pipeline-card[data-node="qwen"]').press('Space');
    await page.waitForFunction(() => window.oakPreview.pipeline === false);
    assert.equal(await page.evaluate(() => window.entryPipeline.status().open), 'qwen');
    await page.keyboard.press('Escape');
    const justOutside = await page.evaluate(({ id, center }) => {
      const e = window.__APT_ENGINE;
      let box;
      e.apartmentRoot.traverse(node => { if (node.userData.labelId === id) box = node; });
      let x = center.x;
      while (e.picking.pick([box], x, center.y).length) x++;
      return x;
    }, { id: lensId, center });
    const mouseEdge = justOutside + 3, touchEdge = justOutside + 11;
    await page.mouse.move(mouseEdge, center.y);
    await page.waitForFunction(() => window.oakPreview.lens === true);
    await page.mouse.click(mouseEdge, center.y);
    assert.equal(await page.evaluate(() => window.oakOpenCount), 5, 'just outside the visible box opens the lens');
    await page.mouse.move(2, 2); await rest();
    await page.evaluate(edge => {
      const e = window.__APT_ENGINE;
      e.displaySurfaceHit = x => x >= edge - 1 ? { point: e.camera.position.toArray() } : null;
    }, mouseEdge);
    await page.mouse.click(mouseEdge, center.y);
    assert.equal(await page.evaluate(() => window.oakOpenCount), 5, 'a foreground surface under the original pointer wins');
    await page.evaluate(() => { delete window.__APT_ENGINE.displaySurfaceHit; });
    await page.evaluate(({ x, y, id, lensId, plateId }) => {
      const e = window.__APT_ENGINE;
      let mappedBox, lens, plate;
      e.apartmentRoot.traverse(node => {
        if (node.userData.labelId === id) mappedBox = node;
        if (node.userData.labelId === plateId) plate = node;
        if (node.userData.labelId === lensId) lens = node;
      });
      const mapped = mappedBox.parent;
      const original = mapped.position.clone(), scale = mapped.scale.clone();
      const mappedAutoUpdate = mapped.matrixAutoUpdate;
      const lensDistance = e.picking.pick([lens], x - 8, y)[0].distance;
      e.picking.pick([], x, y);
      const ray = e.picking.raycaster.ray.clone();
      // A small object on the direct ray isolates its priority from what the nearby lens ray hits.
      mapped.matrixAutoUpdate = false;
      window.placeMappedObject = gap => {
        mapped.scale.setScalar(.05);
        mapped.position.copy(mapped.parent.worldToLocal(ray.at(lensDistance + gap, original.clone())));
        mapped.updateMatrix(); mapped.updateMatrixWorld(true);
        if (!e.picking.pick([mappedBox], x, y).length) throw Error('Expected a mapped object under the direct pointer');
      };
      window.placePlateAtMouseEdge = () => {
        const marker = plate.parent;
        const prior = marker.position.clone(), priorScale = marker.scale.clone(), backdrop = mapped.matrix.clone();
        const autoUpdate = marker.matrixAutoUpdate;
        // The label refresh can put the table back at its saved pose between pointer events.
        // Stage this marker directly on the tested ray and hold its fixture matrix for the real mouse move.
        marker.position.copy(marker.parent.worldToLocal(ray.at(lensDistance + 1.2, prior.clone())));
        marker.scale.setScalar(.20); marker.updateMatrix(); marker.matrixAutoUpdate = false;
        mapped.matrix.setPosition(10, 0, 0); e.apartmentRoot.updateMatrixWorld(true);
        if (e.picking.pick([lens,plate,mappedBox],x,y)[0]?.object !== plate) throw Error('Expected a direct physical plate hit');
        return () => {
          marker.matrixAutoUpdate = autoUpdate;
          marker.position.copy(prior); marker.scale.copy(priorScale); mapped.matrix.copy(backdrop);
          e.apartmentRoot.updateMatrixWorld(true);
        };
      };
      window.exposeMappedAsLight = () => { e.overlay = { pickObjects: () => [mappedBox] }; };
      window.restoreMappedObject = () => {
        mapped.matrixAutoUpdate = mappedAutoUpdate;
        mapped.position.copy(original); mapped.scale.copy(scale); mapped.updateMatrixWorld(true);
      };
      window.placeMappedObject(-1);
    }, { x: mouseEdge, y: center.y, id: ordinary.id, lensId, plateId: DEN_SWELL_PLATE_ID });
    await page.mouse.click(mouseEdge, center.y);
    assert.equal(await page.evaluate(() => window.oakOpenCount), 5, 'a foreground mapped object keeps the direct hit');
    await page.evaluate(() => window.placeMappedObject(.02));
    await page.mouse.click(mouseEdge, center.y);
    assert.equal(await page.evaluate(() => window.oakOpenCount), 5, 'a mapped object at essentially the lens depth keeps the hit');
    await page.evaluate(() => window.placeMappedObject(1.2));
    await page.mouse.click(mouseEdge, center.y);
    assert.equal(await page.evaluate(() => window.oakOpenCount), 6, 'a clearly deeper window can lie behind the lens selection margin');
    await page.mouse.move(2, 2); await rest();
    await page.evaluate(() => { window.undoPlateEdge = window.placePlateAtMouseEdge(); });
    await page.mouse.move(mouseEdge,center.y);
    await page.waitForFunction(() => document.querySelector('main').dataset.denSwellHover === '1');
    assert.equal(await page.evaluate(() => window.oakPreview.lens),false,'the lens margin leaves a direct switch hover intact');
    await page.mouse.move(2,2);
    await page.waitForFunction(() => document.querySelector('main').dataset.denSwellHover !== '1');
    await page.evaluate(() => window.undoPlateEdge());
    await page.evaluate(() => window.exposeMappedAsLight());
    await page.mouse.click(mouseEdge, center.y);
    assert.equal(await page.evaluate(() => window.oakOpenCount), 6, 'a direct light target keeps priority even against the backdrop');
    await page.evaluate(() => { delete window.__APT_ENGINE.overlay; window.restoreMappedObject(); });
    await page.mouse.click(touchEdge, center.y);
    assert.equal(await page.evaluate(() => window.oakOpenCount), 6, 'mouse targeting stays near the physical box');
    await page.touchscreen.tap(touchEdge, center.y);
    assert.equal(await page.evaluate(() => window.oakOpenCount), 7, 'a fingertip can select just beyond the mouse margin');
    await page.getByRole('button', { name: 'Label objects in the den' }).click();
    await page.locator(`.home-den-labels-tag[data-id="${lensId}"]`).press('Enter');
    assert.equal(await page.evaluate(() => window.HomeDenLabelsView.status().selected), lensId);
    assert.equal(await page.evaluate(() => window.oakOpenCount), 7);
    await page.evaluate(() => document.querySelector('[data-oak-camera-access]').removeAttribute('data-oak-camera-access'));
    await camera.press('Enter');
    assert.equal(await page.evaluate(() => window.oakOpenCount), 7);
    assert.deepEqual(fake.actions.slice(firstAction).map(action => action.path), [denBase + '/labels'], 'only the explicit label Save writes');
  } finally { fake.labels = previous; await context?.close(); }
});

inPart(2, 'the normal Den label editor saves a label and keeps a draft across a revision conflict', { timeout: 110000 }, async () => {
  const initial = fake.labels;
  const { page, context } = await openHome(false);
  const name = 'Table beside the sofa';
  try {
    await page.waitForFunction(() => window.HomeDenLabelsView?.status()?.load === 'ok', null, { timeout: 60000 });
    const tools = await openDenRoomTools(page);
    await tools.getByRole('button', { name: 'Label objects in the den' }).click();
    await page.locator('.home-den-labels-list [data-act="select"]').first().click();
    await page.locator('[data-field="name"]').fill(name);
    await page.locator('[data-field="name"]').press('Tab');
    fake.labels = { ...fake.labels, revision: fake.labels.revision + 1 };
    await page.locator('.home-den-labels-panel [data-act="save"]').click();
    await page.getByRole('dialog', { name: 'Labels changed elsewhere' }).waitFor();
    assert.equal((await page.evaluate(() => window.HomeDenLabelsView.labels()))[0].name, name);
    await page.getByRole('button', { name: 'Keep mine' }).click();
    await page.waitForFunction(() => window.HomeDenLabelsView?.status()?.save?.state === 'saved');
    assert.equal(fake.labels.labels[0].name, name);
    assert.equal(fake.labels.revision, initial.revision + 2);
  } catch (error) {
    error.message += '\nLabel state: ' + JSON.stringify(await page.evaluate(() => window.HomeDenLabelsView?.status() || null));
    throw error;
  } finally { fake.labels = initial; await context.close(); }
});

// The real den-live preview lives in the producer's own lane until it lands on main. Without it this case can't run
// here; it is qualified against the installed producer instead.
const producer = fs.existsSync(path.join(root, 'tools/den-live/test_sofa_browser_backend.py'));
inPart(4, 'the real coordinator trace, virtual spot and Stop agree through Full Home Serve', { timeout: 150000,
  skip: producer ? false : 'needs den-live (tools/den-live), which is not in this checkout' }, async () => {
  const firstAction = fake.actions.length;
  const { page, context } = await openHome(false);
  let preview = null;
  const traceRoot = path.join(folder, 'actual-preview');
  const traceRows = () => {
    const days = path.join(traceRoot, 'days');
    return fs.existsSync(days) ? fs.readdirSync(days).flatMap(day =>
      fs.readFileSync(path.join(days, day, 'coordinator-fixture_calls.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse)
        // Trace v2 opens each day file a run writes to with a run header; the receipt counts events only.
        .filter(row => row.kind !== 'run_header')) : [];
  };
  const button = name => page.locator(`[data-den-coordinator-${name}]`);
  async function waitForDark() {
    await page.waitForFunction(() => {
      const rows = window.__APT_ENGINE?.overlay?.virtualFixturesReadback()?.fixtures || [];
      return rows.length > 0 && rows.every(row => !row.state.spotlight.on);
    });
  }
  async function waitForLit() {
    await page.waitForFunction(() => {
      const sample = window.HomeDenLiveView?.status()?.spot;
      return sample?.fixtures?.some(row => row.on && row.motion_phase === 'settled');
    });
    return page.evaluate(() => window.HomeDenLiveView.status().spot.fixtures.find(row => row.on));
  }
  try {
    await page.waitForFunction(() => !!window.__APT_ENGINE?.overlay?.coordinatorSpotScope(), null, { timeout: 60000 });
    const geometry = await page.evaluate(() => {
      const overlay = window.__APT_ENGINE.overlay, scope = overlay.coordinatorSpotScope();
      return Object.fromEntries(scope.fixture_ids.map(id => {
        const d = overlay.virtualFixtureInteractionDescriptor(id);
        return [id, { aim_origin_m: d.display_origin_m, horizontal_world_reference: d.horizontal_world_reference,
          initial_cdeg: [0, -4500] }];
      }));
    });
    const site = await page.evaluate(() => window.__APT_ENGINE.siteId);
    preview = await startPreview({ state_dir: traceRoot, fixtures: geometry, site,
      binding: { transform_id: 'authored-transform', scan_revision: den.revision,
        equipment_revision: scene.revision, equipment_digest: scene.digest },
      target_m: [1.2, 1.38, .65], facing: [0, 1] });
    previewPort = preview.port;
    for (const stream of fake.streams) stream.end();
    await page.waitForFunction(() => window.HomeDenLiveView?.markers()?.some(row => row.track_id === 'synthetic-owner')
      || window.HomeDenLiveView?.status()?.spot?.epoch?.length === 32, null, { timeout: 20000 });
    await waitForDark();
    preview.command({ scene: 'reading' });
    const row = await waitForLit();
    const stamps = await (await page.waitForFunction(() => {
      const epoch = window.HomeDenLiveView.status().spot?.epoch, stamps = window.HomeDenPaintStamps || [];
      return stamps.some(stamp => stamp.epoch === epoch && stamp.lit === true) && stamps;
    })).jsonValue();
    assert.ok(stamps.length <= 600 && stamps.every(stamp => Object.keys(stamp).sort().join() === 'epoch,lit,paint_unix_ms,seq'
      && typeof stamp.epoch === 'string' && Number.isSafeInteger(stamp.seq) && typeof stamp.lit === 'boolean'
      && Number.isSafeInteger(stamp.paint_unix_ms)), 'the painted spot left cue-to-light paint stamps of four fields');
    const beam = await page.evaluate(id => {
      const root = window.__APT_ENGINE.overlay.virtualFixturesGroup.children.find(node => node.userData.fixture_id === id);
      return root.getObjectByName('robotic-spotlight').userData;
    }, row.fixture_id);
    assert.ok(beam.beam_origin_m?.length === 3 && beam.direction_unit?.length === 3);
    const rayError = point => {
      const vector = point.map((n, i) => n - beam.beam_origin_m[i]);
      const depth = vector.reduce((sum, n, i) => sum + n * beam.direction_unit[i], 0);
      return Math.hypot(...vector.map((n, i) => n - depth * beam.direction_unit[i]));
    };
    const error = rayError(row.target_m);
    assert.ok(error < .005, `rendered ray should cross the task target, got ${error} m`);
    assert.ok(rayError([row.target_m[0] + .5, ...row.target_m.slice(1)]) > .3, 'a nearby offset target misses the rendered ray');
    assert.equal(row.keep_lit_token, row.move_sequence);
    preview.command({ scene: 'standing' });
    await waitForDark();
    preview.command({ scene: 'reading' });
    await waitForLit();
    const tools = await openDenRoomTools(page);
    await tools.getByRole('button', { name: 'Lighting coordinator', exact: true }).click();
    const coordinator = page.locator('[data-den-coordinator]');
    if (!(await coordinator.evaluate(details => details.open))) await coordinator.locator(':scope > summary').click();
    await clickCoordinator(page, button('stop'), 'stop');
    await waitForDark();
    await page.waitForFunction(() => window.HomeDenLiveView?.status()?.spot?.stopped === true);
    let receipt, traces;
    for (let attempt = 0; attempt < 30; attempt++) {
      receipt = JSON.parse((await request('http://127.0.0.1:' + preview.port + denBase + '/test/receipt')).data);
      traces = traceRows();
      if (receipt.trace_event_index === traces.length
          && traces.filter(trace => trace.action === 'stop' && trace.outcome === 'encoded_only').length === Object.keys(geometry).length) break;
      await delay(40);
    }
    assert.deepEqual(receipt.writes, []);
    assert.equal(receipt.stopped, true);
    assert.equal(receipt.trace_complete, true);
    assert.equal(receipt.trace_event_index, traces.length);
    assert.equal(traces.filter(trace => trace.action === 'stop' && trace.outcome === 'encoded_only').length, Object.keys(geometry).length);
    await clickCoordinator(page, button('resume'), 'resume');
    await waitForLit();
    await clickCoordinator(page, button('switch'), 'switch');
    await waitForDark();
    assert.deepEqual(fake.actions.slice(firstAction).map(action => action.path), ['stop', 'resume', 'switch']
      .map(action => denBase + '/coordinator/virtual/' + action));
    traces = traceRows();
    assert.ok(traces.some(trace => trace.trace_id === row.last_move_trace_id && trace.outcome === 'encoded_only'));
    assert.ok(traces.some(trace => trace.action === 'stop' && trace.outcome === 'encoded_only'));
    assert.ok(traces.some(trace => trace.action === 'resume' && trace.outcome === 'encoded_only'));
  } catch (error) {
    error.message += '\nDen state: ' + JSON.stringify(await page.evaluate(() => window.HomeDenLiveView?.status() || null));
    throw error;
  } finally {
    await context.close();
    previewPort = null;
    await preview?.stop();
  }
});

// The dedicated model-pipeline wrapper selects this case from Part 1.
inPart(1, 'the pipeline runs through the room: camera to perception to Qwen to the light, and back onto the person', { timeout: 120000, skip: !PIPELINE_SUITE && 'set HOME_DEN_PIPELINE_SUITE=1' }, async () => {
  const initial = { ...fake.control };
  const previousLayout = process.env.HOME_DEN_TEST_PIPELINE_PREVIOUS_LAYOUT === '1';
  try {
    for (const mobile of [false, true]) {
      const now = Date.now() / 1000;
      fake.modelPipeline = true; fake.freezePipeline = false; fake.pipelineEvidence = null;
      fake.inference = { ageS: 1, identity: { kind: 'household', label: 'Sam', score: .93, at: now - 4 },
        activity: { word: 'reading', close_up: true, at: now - 1, facts: { held_object: 'book' }, basis: ['book_in_hands'] } };
      fake.control.on = true; fake.control.stopped = false;
      fake.subject = { track_id: 'authored-person', camera_epoch: 1, association_revision: 1, request_id: 'ask-1' };
      const { page, context } = await openHome(mobile, { previousLayout });
      const cards = () => page.evaluate(() => window.HomeDenLiveView?.status()?.pipeline ?? null);
      const tray = page.getByRole('dialog', { name: 'Controls', exact: true });
      const toggle = async (leaveToolsOpen = false) => {
        if (!previousLayout) await openDenRoomTools(page);
        await page.getByRole('button', { name: 'Pipeline', exact: true }).click();
        if (!previousLayout && mobile) {
          assert.equal(await tray.getByRole('slider', { name: 'Sheet height' }).getAttribute('aria-valuetext'), 'Half height');
        }
        if (!previousLayout && !leaveToolsOpen) await tray.getByRole('button', { name: 'Close controls' }).click();
      };
      const geometry = (settled = false) => {
        const rail = document.querySelector('.home-den-pipeline-rail').getBoundingClientRect();
        const gate = document.querySelector('.home-den-pipeline-card[data-node="occupancy"]').getBoundingClientRect();
        const host = window.__APT_ENGINE.renderer.domElement.getBoundingClientRect();
        const graph = document.querySelector('[role="toolbar"][aria-label="Inference graph"]')?.getBoundingClientRect();
        const graphBottom = graph?.height ? graph.bottom : null;
        const fit = { graphBottom, off: graphBottom == null ? 0 : Math.round(graphBottom - host.top + 12),
          on: Math.round(Math.max(rail.bottom, gate.bottom) - host.top + 12), railTop: rail.top,
          actual: window.__APT_ENGINE?.viewInsets?.()?.top };
        return !settled || (fit.actual === fit.on && fit.actual > fit.off + 40) ? fit : false;
      };
      try {
        await page.waitForFunction(() => window.HomeDenLiveView?.status()?.pipeline?.on === false, null, { timeout: 60000 });
        if (!previousLayout) await page.getByRole('toolbar', {name:'Inference graph'}).waitFor();
        const baseline = await page.evaluate(geometry);
        assert.equal(baseline.off, previousLayout ? 0 : mobile ? 72 : 80, 'room framing includes the visible graph and its clearance');
        await page.waitForFunction(top => window.__APT_ENGINE?.viewInsets?.()?.top === top, baseline.off);
        await toggle();
        await page.waitForFunction(() => window.HomeDenLiveView?.status()?.pipeline?.on === true);
        await page.waitForFunction(top => (window.__APT_ENGINE?.viewInsets?.()?.top ?? 0) > top + 40, baseline.off, { timeout: 5000 });
        if (mobile) {
          if (previousLayout) await page.waitForFunction(() => document.querySelector('.apt-home-shell')?.dataset.sheet === 'peek', null, { timeout: 5000 });
          else await tray.waitFor({state:'hidden'});
          await page.waitForFunction(() => {
            const box = node => document.querySelector('.home-den-pipeline-card[data-node="' + node + '"]')?.getBoundingClientRect();
            const gate = box('occupancy'), activity = box('qwen'), light = box('coordinator');
            return gate && activity && light && gate.top < activity.top && Math.abs(light.top - activity.top) < 2;
          }, null, { timeout: 5000 });
        }
        await page.waitForFunction(() => /%/.test(window.HomeDenLiveView?.status()?.pipeline?.simulated?.value ?? ''), null, { timeout: 60000 })
          .catch(async error => { console.log('pipeline status', JSON.stringify(await cards())); throw error; });
        const shown = await cards();
        const framed = await page.waitForFunction(geometry, true, {timeout:5000}).then(handle => handle.jsonValue())
          .catch(async error => assert.fail(error.message + '\nPipeline fit: ' + JSON.stringify(await page.evaluate(geometry))));
        assert.ok(framed.graphBottom == null || framed.railTop >= framed.graphBottom, 'pipeline cards clear the inference graph');
        assert.match(shown.cards.camera.value, /^2\.9 fps$/);
        assert.equal(shown.cards.occupancy.value, 'Occupied');
        assert.equal(shown.cards.perception.value, '1 person');
        assert.equal(shown.cards.qwen.value, 'Reading');
        assert.match(shown.cards.qwen.sub, /^\d+ s left$/);
        assert.equal(shown.cards.coordinator.value, 'No recorded decision');
        assert.match(shown.simulated.sub, /for Sam$/);
        if (!previousLayout) {
          assert.equal(await page.evaluate(() => window.HomeDenLiveView.status().forecast.beams.length), 0,
            'Installed never displays a virtual beam');
          await page.locator('.den-mode [data-value="virtual"]').click();
        }
        await page.waitForFunction(() => {
          const forecast = window.HomeDenLiveView?.status()?.forecast;
          return forecast?.forecasts.length === 1 && forecast.beams.length === 1;
        }, null, { timeout: 10000 }).catch(async error => {
          const rendered = await page.evaluate(() => {
            const live = window.HomeDenLiveView?.status();
            return {forecast:live?.forecast, spotPath:!!live?.spot?.path_lighting,
              capture:live?.spot?.frame?.frame_id, mode:window.HomeDS?.DenScanBus?.get?.().mode};
          });
          throw new Error(error.message + '\nForecast: ' + JSON.stringify(rendered), {cause:error});
        });
        await page.locator('.home-den-pipeline-card[data-node="perception"]').click();
        const pop = page.locator('[data-den-node-inspector="perception"]');
        await pop.getByText('Technical details', { exact: true }).click();
        await page.waitForFunction(() => document.querySelector('[data-den-node-inspector="perception"]')?.textContent.includes('facebook/V-JEPA-LM-8B'));
        const details = await pop.innerText();
        assert.match(details, /Ultralytics\/YOLO26s/);
        assert.match(details, /authored-revision/);
        assert.match(details, /cuda:0/);
        assert.match(details, /Production admitted/);
        assert.match(details, /Bounded trial \/ evaluation/);
        assert.match(details, /Not reported by model stage/);
        assert.match(details, /Detector model\s+41 ms p50 · 63 ms p95/);
        assert.match(details, /Detector round trip\s+57 ms p50 · 82 ms p95/);
        assert.ok(await pop.evaluate(el => el.scrollWidth <= el.clientWidth + 1),
          'long stage details fit inside the side panel');
        await page.keyboard.press('Escape');
        // The optional adviser is unloaded, while the independent geometric path remains visible.
        await page.waitForFunction(() => window.HomeDenLiveView.status().forecast.beams.length === 1, null, { timeout: 10000 });
        // The browser requests each new source only when it is ready to inspect the room.
        // Further heartbeats repeat the same capture/lease until it is observed or expires.
        fake.freezePipeline = true;
        const previousFrame = fake.pipelineEvidence.frame.frame_id;
        await page.exposeFunction('requestFrozenRoomFrame', () => {
          assert.ok(fake.streams.size, 'a connected authored room stream is required');
          fake.pipelineEvidence = null;
          for (const stream of fake.streams) emitRoomFrame(stream);
          const {frame,path} = fake.pipelineEvidence;
          return {id: frame.frame_id, leaseMs: (path.valid_until_mono - path.evaluated_mono) * 1000};
        });
        const admitted = await page.waitForFunction(previous => {
          if (window.HomeDenLiveView?.status()?.pipeline?.open) return false;
          const capture = window.__pipelineCapture ??= {id:null, seen:null, retryAt:0};
          if (capture.error) throw Error(capture.error);
          const result = window.HomeDenLiveView?.status()?.forecast;
          if (result?.forecasts.length === 1 && result.beams.length === 1) {
            const id = result.forecasts[0].binding.frame_id;
            if (id > previous && result.beams[0].source_motion.frame_id === id) capture.seen = id;
          }
          if (capture.id !== null && capture.id === capture.seen) return capture.id;
          if (performance.now() >= capture.retryAt) {
            capture.id = null;
            capture.retryAt = Infinity;
            window.requestFrozenRoomFrame().then(({id,leaseMs}) => {
              capture.id = id;
              capture.retryAt = performance.now() + leaseMs;
            }, error => { capture.error = error.message; });
          }
          return false;
        }, previousFrame, { timeout: 10000 });
        assert.equal(await admitted.jsonValue(), fake.pipelineEvidence.frame.frame_id);
        await page.waitForFunction(() => {
          const f = window.HomeDenLiveView?.status()?.forecast;
          return f?.forecasts.length === 0 && f.beams.length === 0;
        }, null, { timeout: 5000 });
        assert.equal((await cards()).cards.camera.state, 'live', 'fresh people heartbeats cannot renew expired evidence');
        fake.freezePipeline = false;
        await page.waitForFunction(() => window.HomeDenLiveView?.status()?.forecast?.beams.length === 1);
        fake.freezePipeline = true;
        const heldId = fake.pipelineEvidence.path.virtual_beams[0].fixture_id;
        await page.evaluate(id => window.__APT_ENGINE.overlay.holdVirtualFixtureForHand(id), heldId);
        await page.waitForFunction(() => window.HomeDenLiveView?.status()?.forecast?.beams.length === 0);
        await page.evaluate(id => window.__APT_ENGINE.overlay.releaseVirtualFixtureHand(id), heldId);
        await delay(250);
        assert.equal(await page.evaluate(() => window.HomeDenLiveView.status().forecast.beams.length), 0,
          'releasing a hold cannot replay its previous selected source');
        fake.freezePipeline = false;
        await page.waitForFunction(() => window.HomeDenLiveView?.status()?.forecast?.beams.length === 1);
        fake.control.stopped = true;
        await page.waitForFunction(() => window.HomeDenLiveView?.status()?.forecast?.beams.length === 0);
        fake.control.stopped = false;
        await page.waitForFunction(() => window.HomeDenLiveView?.status()?.forecast?.beams.length === 1);
        await page.waitForFunction(() => {
          const rail = document.querySelector('.home-den-pipeline');
          const wires = window.HomeDenLiveView?.status()?.pipeline?.wires ?? [];
          if (rail?.dataset.compact === '1') return !wires.includes('gate') && !wires.includes('flow');
          return wires.includes('gate') && wires.filter(wire => wire === 'flow').length === 3;
        }, null, { timeout: 10000 });
        assert.ok(!(await cards()).wires.includes('light'), 'the simulated beam cannot imply a physical light action');
        const shots = process.env.HOME_DEN_CAPTION_SHOTS;
        if (shots) await page.screenshot({ path: path.join(shots, `pipeline-${mobile ? 'phone' : 'desktop'}.png`) });
        if (mobile && !previousLayout) {
          const physicalLight = page.locator('.home-den-pipeline-card[data-node="coordinator"]');
          await physicalLight.focus();
          await physicalLight.scrollIntoViewIfNeeded();
          await page.waitForFunction(() => {
            const rail = document.querySelector('.home-den-pipeline-rail').getBoundingClientRect();
            const light = document.activeElement.getBoundingClientRect();
            const fixtureSwitch = document.querySelector('.den-mode').getBoundingClientRect();
            return document.activeElement.dataset.node === 'coordinator' &&
              light.top >= rail.top - 1 && light.bottom <= rail.bottom + 1 && light.bottom < fixtureSwitch.top;
          }, null, { timeout: 5000 });
        }
        await page.locator('.home-den-pipeline-card[data-node="qwen"]').click();
        await page.waitForFunction(() => window.HomeDenLiveView?.status()?.pipeline?.open === 'qwen');
        if (shots) await page.screenshot({ path: path.join(shots, `pipeline-${mobile ? 'phone' : 'desktop'}-open.png`) });
        if (mobile && previousLayout) {
          await page.waitForFunction(() => document.querySelector('.apt-home-shell')?.dataset.sheet === 'half');
          const physicalLight = page.locator('.home-den-pipeline-card[data-node="coordinator"]');
          await physicalLight.focus();
          await physicalLight.scrollIntoViewIfNeeded();
          await page.waitForFunction(() => {
            const rail = document.querySelector('.home-den-pipeline-rail').getBoundingClientRect();
            const light = document.activeElement.getBoundingClientRect();
            const toolbar = document.querySelector('.apt-ui-room-toolbar').getBoundingClientRect();
            return light.top >= rail.top - 1 && light.bottom <= rail.bottom + 1 && rail.bottom <= toolbar.top;
          });
          await page.getByRole('button', { name: 'Layers', exact: true }).click();
          await page.getByRole('button', { name: 'Close layers' }).click();
        } else if (mobile) {
          await tray.getByRole('region', {name:'Activity details'}).waitFor();
        }
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => window.HomeDenLiveView?.status()?.pipeline?.open === null);
        await toggle();
        await page.waitForFunction(top => window.__APT_ENGINE?.viewInsets?.()?.top === top, baseline.off, { timeout: 5000 });
        if (mobile && previousLayout) await page.waitForFunction(() => document.querySelector('.apt-home-shell')?.dataset.sheet === 'half', null, { timeout: 5000 });
        if (shots) await page.screenshot({ path: path.join(shots, `pipeline-${mobile ? 'phone' : 'desktop'}-off.png`) });
        if (mobile) {
          // Only the person's toggle moves the sheet. With the pipeline left on, a re-mount (the page hidden and shown, as
          // on an app switch) keeps the height they chose, and so does a page load.
          const sheet = () => page.evaluate(previous => previous ? document.querySelector('.apt-home-shell')?.dataset.sheet :
            document.querySelector('.ds-den-tray')?.dataset.detent,previousLayout);
          await toggle(true);
          if (previousLayout) {
            await page.waitForFunction(() => document.querySelector('.apt-home-shell')?.dataset.sheet === 'peek', null, { timeout: 5000 });
            await page.evaluate(() => window.dispatchEvent(new CustomEvent('home-sheet-detent', { detail: { detent: 'half' } })));
            await page.waitForFunction(() => document.querySelector('.apt-home-shell')?.dataset.sheet === 'half');
          } else {
            await tray.getByRole('slider', {name:'Sheet height'}).press('End');
            await page.waitForFunction(() => document.querySelector('.ds-den-tray')?.dataset.detent === 'full');
          }
          const chosen = previousLayout ? 'half' : 'full';
          await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
          await page.waitForFunction(() => window.HomeDenLiveView?.status()?.pipeline === null);
          assert.equal(await sheet(), chosen, 'hiding the page leaves the sheet where it is');
          await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
          await page.waitForFunction(() => window.HomeDenLiveView?.status()?.pipeline?.on === true, null, { timeout: 10000 });
          await delay(800);
          assert.equal(await sheet(), chosen, 'the re-mount with the pipeline on leaves the sheet where they put it');
          await page.reload({ waitUntil: 'domcontentloaded' });
          await page.waitForFunction(() => window.HomeDenLiveView?.status()?.pipeline?.on === true, null, { timeout: 60000 });
          await delay(800);
          assert.equal(await sheet(), 'half', 'a page load with the pipeline on keeps the sheet at its default');
        }
      } finally { await context.close(); }
    }
  } finally { fake.inference = null; fake.subject = null; fake.modelPipeline = false;
    fake.freezePipeline = false; fake.pipelineEvidence = null; Object.assign(fake.control, initial); }
});

inPart(6, 'Home shows a room revision received through the ordinary tracker stream', {timeout:90000}, async () => {
  fake.modelPipeline = true;
  // Each update is a newly produced revision. Time spent booting the browser
  // must not count against the life of evidence the tracker has yet to issue.
  function publishRoomRevision(revision, result) {
    const at = performance.now() / 1000;
    const observed = {observed_mono:at, expires_mono:at + 60};
    fake.roomSnapshot = {schema:'den-room-state-1', run_id:'browser-room', revision, as_of_mono:at,
      people:[], occupancy:'unknown', ...result(observed)};
  }
  const {page, context} = await openHome(false, {graph:true,previousLayout:true});
  try {
    publishRoomRevision(4, observed => ({workstation_activity:{...observed, source:'desk_input', word:'computer_work', basis:[]}}));
    const card = page.locator('.home-den-pipeline-card[data-node="qwen"]');
    await card.getByText('Desk input · actor uncertain', {exact:true}).waitFor();
    await card.click();
    await page.locator('[data-den-node-inspector="qwen"] details summary').click();
    await page.getByText('browser-room / 4', {exact:true}).waitFor();
    const initialRevision = fake.roomSnapshot;
    const person = {track_id:'p1', association_revision:2, zone:'desk', position_basis:'measured'};
    publishRoomRevision(5, observed => ({estimator:'m2_targeted', people:[{...person, ...observed,
      activity:{...observed, word:'other', visible_action:'Turning a small part', source:'qwen_targeted', current_task:true}}]}));
    await card.getByText('Turning a small part', {exact:true}).waitFor();
    await page.getByRole('definition').filter({hasText:'Turning a small part · Qwen targeted view'}).first().waitFor();
    publishRoomRevision(6, observed => ({estimator:'m2_targeted', people:[{...person, ...observed,
      activity:{...observed, word:'reading', source:'qwen_targeted', basis:['book_pages_open'], current_task:true}}]}));
    await page.getByRole('definition').filter({hasText:'Turning a small part → Reading · Qwen targeted view · pages open'}).first().waitFor();
    publishRoomRevision(7, () => ({estimator:'m2_targeted'}));
    await card.getByText('Activity unknown', {exact:true}).waitFor();
    const beforeReplay = await page.evaluate(() => window.HomeDenLiveView.status().events);
    fake.roomSnapshot = initialRevision;
    assert.ok(fake.streams.size, 'a connected authored room stream is required');
    for (const stream of fake.streams) emitRoomFrame(stream);
    // Each packet emits people before room_state. A second people event is
    // downstream of the replayed room revision on the same stream.
    await page.waitForFunction(count => window.HomeDenLiveView.status().events >= count + 2, beforeReplay);
    assert.equal(await page.evaluate(() => window.HomeDenLiveView.status().pipeline.room_state_id.revision), 7);
  } finally { await context.close(); fake.roomSnapshot = null; fake.modelPipeline = false; fake.pipelineEvidence = null; }
});

inPart(9, 'stories 07–09: recorded decision, Chat draft, room-width reflow and Layers in the Home workspace', { timeout: 180000 }, async () => {
  const output = process.env.HOME_DEN_STORY_SHOTS;
  if (output) fs.mkdirSync(output, { recursive: true });
  const actionsBefore = fake.actions.length;
  fake.recordedCoordinator = denReplay.coordinator;
  const reading = denReplay.coordinator.lighting_judgment.last_completed;
  const { page, context } = await openHome(false, { graph:true, previousLayout:true, viewport:{width:1440,height:900} });
  const shot = name => output && page.screenshot({ path: path.join(output, name + '.png'), animations: 'disabled' });
  const card = id => page.locator('.home-den-pipeline-card[data-node="' + id + '"]');
  const inspector = id => page.locator('[data-den-node-inspector="' + id + '"]');
  const light = card('coordinator'), decision = inspector('coordinator');
  const checkFocus = locator => locator.locator('css=:scope:focus').waitFor({ timeout: 3000 });
  const layers = page.getByRole('button', { name: 'Layers', exact: true });
  const checkbox = name => page.getByRole('checkbox', { name, exact: true });
  const chat = page.locator('#apt-home-tab-chat'), controls = page.locator('#apt-home-tab-controls');
  const draft = page.getByPlaceholder('Ask your home, or type /');
  const question = 'Would the other sofa light work here?';
  async function checkFive(columns) {
    const nodes = page.locator('.home-den-pipeline-card');
    const rows = await nodes.evaluateAll(elements => elements.map(el => {
      const rect = el.getBoundingClientRect();
      const value = el.querySelector('.home-den-pipeline-value');
      return { node: el.dataset.node, top: Math.round(rect.top), left: rect.left, right: rect.right,
        readable: el.scrollWidth <= el.clientWidth + 1 && value.scrollHeight <= value.clientHeight + 1 };
    }));
    assert.deepEqual(rows.map(r => r.node), ['occupancy', 'camera', 'perception', 'qwen', 'coordinator']);
    assert.ok(rows.every(r => r.readable), 'long outcomes remain readable');
    assert.equal(rows.filter(r => r.top === rows[0].top).length, columns);
    if (columns === 3) {
      assert.equal(rows[3].top, rows[4].top);
      assert.ok(rows[3].top > rows[0].top);
      assert.equal(await page.locator('.home-den-pipeline-input:visible').count(), 5);
    }
  }
  try {
    await light.getByText(/Kept/i).waitFor();
    assert.equal(await page.locator('.home-den-live-chip:visible').count(), 0);
    await page.getByRole('button', { name: 'Mesh view', exact: true }).click();
    await page.waitForFunction(() => window.__APT_ENGINE?.modes?.mode === 'mesh');
    if (process.env.HOME_DEN_TEST_ROOM_ARCHIVE) {
      const zoom = page.getByRole('button', { name: 'zoom in', exact: true });
      await zoom.click();
      await zoom.click();
    }
    const whyBounds = await page.getByRole('button', { name: 'Why', exact: true }).boundingBox();
    assert.ok(whyBounds && whyBounds.y >= 0 && whyBounds.y + whyBounds.height < page.viewportSize().height,
      'the first Controls viewport includes Why');
    await shot('07.1-s07-1');
    await light.press('Enter');
    await decision.getByText(reading.reason, { exact: true }).waitFor();
    assert.ok(await decision.getByText(/No matching bulb readback/i).isVisible());
    await shot('07.2-s07-2');
    const evidence = decision.locator('summary').filter({ hasText: /Why Qwen/ });
    await evidence.click();
    assert.ok(await evidence.evaluate(el => el.parentElement.open));
    await shot('07.3-s07-3');
    await evidence.click();
    await decision.getByRole('button', { name: 'Wrong lamp', exact: true }).click();
    await decision.getByText(/Noted for this decision/).waitFor();
    const change = fake.actions.slice(actionsBefore);
    assert.equal(change.length, 1, 'only a decision rating was submitted');
    assert.equal(change[0].path, denBase + '/coordinator/feedback');
    assert.equal(change[0].body.decision_id, reading.decision_id);
    assert.equal(change[0].body.label, 'wrong_bulb');
    await shot('07.4-s07-4');
    await page.keyboard.press('Escape');
    await decision.waitFor({ state: 'hidden' });
    await checkFocus(light);
    for (const id of ['occupancy', 'camera', 'perception', 'qwen']) {
      await card(id).press('Enter');
      const details = inspector(id);
      await details.waitFor();
      const technical = details.locator('details');
      assert.equal(await technical.evaluate(el => el.open), false);
      await technical.locator('summary').click();
      assert.ok(await technical.evaluate(el => el.open));
      if (id === 'camera') {
        await details.getByRole('button', { name: /What Qwen made of it/ }).click();
        await inspector('qwen').getByRole('button', { name: /What the lights did/ }).click();
        await decision.getByText(reading.reason, { exact: true }).waitFor();
        await page.keyboard.press('Escape');
        await checkFocus(card(id));
        continue;
      }
      await inspector(id).getByRole('button', { name: 'Back to Controls' }).click();
      await checkFocus(card(id));
    }

    await page.setViewportSize({ width: 1700, height: 1000 });
    await chat.click();
    await draft.fill(question);
    await checkFive(5);
    await shot('08.1-s08-1');
    await light.click();
    await decision.waitFor();
    assert.ok(await draft.isHidden());
    await shot('08.2-ChatInspector');
    await decision.getByRole('button', { name: 'Back to Chat' }).click();
    assert.equal(await draft.inputValue(), question);
    await checkFocus(light);
    fake.recordedCoordinator = denReplay.holdCoordinator;
    // This poll replays an earlier observation: a different decision with two wall-held bulbs.
    await light.click();
    const sockets = decision.locator('summary').filter({ hasText: /Sockets and who/ });
    await sockets.click();
    await decision.getByText(/front right/i).first().waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await draft.inputValue(), question);
    await checkFive(5);
    await shot('08.3-ChatHold');
    await page.setViewportSize({ width: 1180, height: 820 });
    await page.waitForFunction(() => document.querySelector('.home-den-pipeline')?.dataset.compact === '1');
    await light.click();
    await decision.getByText(denReplay.holdCoordinator.lighting_judgment.last_completed.reason, { exact: true }).waitFor();
    assert.ok(await draft.isHidden());
    await checkFive(3);
    await shot('08.4-ChatNarrow');
    await chat.click();
    assert.equal(await draft.inputValue(), question);

    await controls.click();
    fake.recordedCoordinator = denReplay.coordinator;
    await page.setViewportSize({ width: 1440, height: 900 });
    await layers.click();
    assert.ok(await checkbox('Inference graph').isChecked());
    const bodyAtStart = await checkbox('Body').isChecked();
    await checkbox('Body').setChecked(!bodyAtStart);
    await page.waitForFunction(expected =>
      window.__APT_ENGINE?.apartmentRoot?.getObjectByName('home-apartment-people-owned')?.visible === expected,
      !bodyAtStart);
    await checkbox('Body').setChecked(bodyAtStart);
    await page.waitForFunction(expected =>
      window.__APT_ENGINE?.apartmentRoot?.getObjectByName('home-apartment-people-owned')?.visible === expected,
      bodyAtStart);
    const labelsAtStart = await checkbox('Room labels').isChecked();
    await checkbox('Room labels').setChecked(!labelsAtStart);
    const labelVisibility = expected => page.waitForFunction(shown => {
      const stage = document.querySelector('.apt-home-stage');
      const names = [...stage.querySelectorAll('.home-den-labels-tag, .home-den-labels-name:not(.home-den-person-echo), .apt-ui-overlay-label')];
      return stage.dataset.denRoomLabels === (shown ? 'on' : 'off') && names.length > 0 &&
        (shown ? names.some(el => getComputedStyle(el).visibility === 'visible')
          : names.every(el => getComputedStyle(el).visibility === 'hidden'));
    }, expected, { timeout: 5000 });
    await labelVisibility(!labelsAtStart);
    await checkbox('Room labels').setChecked(labelsAtStart);
    await labelVisibility(labelsAtStart);
    await shot('09.1-s09-1');
    await checkbox('Inference graph').uncheck();
    await page.getByRole('button', { name: 'Close layers' }).click();
    await light.waitFor({ state: 'hidden' });
    await shot('09.2-s09-2');
    const why = page.getByRole('button', { name: 'Why', exact: true });
    await why.click();
    await decision.getByText(reading.reason, { exact: true }).waitFor();
    await shot('09.3-GraphHidden');
    await page.keyboard.press('Escape');
    await checkFocus(why);
    assert.equal(fake.actions.length, actionsBefore + 1, 'Layers and navigation caused no further writes');
  } finally {
    fake.recordedCoordinator = null;
    await context.close();
  }
});
