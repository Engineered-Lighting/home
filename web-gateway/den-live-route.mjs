// The live Den service binds loopback. The measured body uses the trusted
// tailnet listener. Virtual controls use separate upstream paths.
import { REGISTRATION_ROUTE } from "./equipment-registration.mjs";

export const DEN_LIVE_PREFIX = "/api/den-live";
export const DEN_LIVE_HOME = "den";
export const DEN_LIVE_BODY_SCHEMA = "den-live-body-2";
export const DEN_LIVE_BODY_SCHEMA_HEADER = "x-home-den-body-schema";
export const DEN_SITE = /^\/api\/apartment\/v1\/sites\/([a-z0-9][a-z0-9-]{0,63})\//.exec(REGISTRATION_ROUTE)[1];
export const DEN_LABELS_CSRF_HEADER = "x-home-den-labels";
export const DEN_LABELS_MAX_BYTES = 65536;
export const DEN_LIVE_CSRF_HEADER = "x-home-den-live-csrf";
export const DEN_LIVE_WRITE_MAX_BYTES = 65536;
// A person's change for the coordinator to learn from, and its hand-back (den-manual-1): small, and virtual only.
export const DEN_MANUAL_MAX_BYTES = 8192;

const HOME = "/v1/homes/den";
export const DEN_LIVE_BODY_PATH = DEN_LIVE_PREFIX + HOME + "/body";
export const DEN_RADAR_RECEIPTS_PATH = DEN_LIVE_PREFIX + HOME + "/radar-receipts";
export const DEN_LIVE_BODY_UPSTREAM_PATH = DEN_LIVE_BODY_PATH + "-v2";
const COORDINATOR = HOME + "/coordinator";
const FEEDBACK = COORDINATOR + "/feedback";
const HUE_SOCKETS = COORDINATOR + "/hue-sockets";
const FIXTURE_EFFECTS = COORDINATOR + "/fixture-effects";
const SCENE_POLICY = COORDINATOR + "/scene-policy";
export const DEN_INSTALLED_CONTROL = COORDINATOR + "/installed-control";
export const DEN_SOFA_BRIGHTNESS = COORDINATOR + "/sofa-brightness";
export function denLiveResponseWaitMs(method, suffix, fallbackMs) {
  // These owner writes wait for physical readback before returning a receipt.
  const measuredWrite = method === "POST" && (suffix === DEN_INSTALLED_CONTROL || suffix === DEN_SOFA_BRIGHTNESS);
  return measuredWrite ? 55_000 : fallbackMs;
}
export function denFeedbackPath(suffix) {
  return [FEEDBACK, FEEDBACK + "/undo", FEEDBACK + "/report", FEEDBACK + "/correct", HUE_SOCKETS, DEN_SOFA_BRIGHTNESS, FIXTURE_EFFECTS, SCENE_POLICY, DEN_INSTALLED_CONTROL].includes(suffix);
}
const READ = new Set([HOME + "/state", HOME + "/stream", HOME + "/labels"]);
// A recorder may recover missed room revisions through the regular Home read path.
const ROOM_HISTORY = /^\/v1\/homes\/den\/state\?room_run=[A-Za-z0-9._-]{1,128}&after_room_revision=(?:0|[1-9][0-9]{0,14})$/;
const MANUAL_WRITES = new Set(["manual", "manual/resume"].map(operation => COORDINATOR + "/" + operation));
const COORDINATOR_WRITES = new Set(["switch", "settings", "learned/clear", "desk", "stop", "resume", "manual", "manual/resume",
  "feedback", "feedback/undo", "feedback/report", "feedback/correct", "hue-sockets", "sofa-brightness", "installed-control"]
  .map(operation => COORDINATOR + "/" + operation));

export function denLiveRouteKind(method, suffix) {
  if (method === "PUT") return suffix === HOME + "/labels" ? "labels" : null;
  if (method === "POST") return COORDINATOR_WRITES.has(suffix) ? "coordinator-write" : null;
  if (method !== "GET") return null;
  if ([FEEDBACK, HUE_SOCKETS, DEN_SOFA_BRIGHTNESS, FIXTURE_EFFECTS, SCENE_POLICY, DEN_INSTALLED_CONTROL].includes(suffix)) return "private-feedback";
  if (READ.has(suffix) || ROOM_HISTORY.test(suffix)) return "read";
  if (DEN_LIVE_PREFIX + suffix === DEN_RADAR_RECEIPTS_PATH) return "radar-receipts";
  if (suffix === HOME + "/body") return "body";
  if (suffix === COORDINATOR) return "coordinator";
  return null;
}

function jsonFrameProblem(headers, maxBytes, typeError) {
  if (!/^application\/json(?:\s*;|$)/i.test(String(headers["content-type"] || "").trim())) return [415, typeError];
  const length = String(headers["content-length"] ?? "");
  if (headers["transfer-encoding"] !== undefined || !/^\d{1,6}$/.test(length)) return [411, "length_required"];
  if (Number(length) > maxBytes) return [413, "too_large"];
  return null;
}

export function denLabelsSaveProblem(headers) {
  if (String(headers[DEN_LABELS_CSRF_HEADER] || "").trim() !== "1") return [403, "den_labels_csrf_required"];
  return jsonFrameProblem(headers, DEN_LABELS_MAX_BYTES, "content_type");
}

export function hasDenLiveCsrf(headers) {
  return String(headers?.[DEN_LIVE_CSRF_HEADER] || "").trim() === "1";
}

export function denLiveWriteRefusal(method, suffix, headers = {}) {
  if (denLiveRouteKind(method, suffix) !== "coordinator-write") return { status: 403, error: "den_live_write_not_allowed" };
  const problem = hasDenLiveCsrf(headers)
    ? jsonFrameProblem(headers, MANUAL_WRITES.has(suffix) || denFeedbackPath(suffix) ? DEN_MANUAL_MAX_BYTES : DEN_LIVE_WRITE_MAX_BYTES, "json_required")
    : [403, "den_live_csrf_required"];
  return problem ? { status: problem[0], error: problem[1] } : null;
}

export function denLiveEnabled(env = process.env) {
  return ["1", "true", "yes", "on"].includes(String(env.HOME_WEB_DEN_LIVE || "").trim().toLowerCase());
}

export function installedGatewayAllowed({ authenticated, sameOrigin, key, writes, method, target }) {
  return authenticated && sameOrigin && (method === "GET" || (method === "POST" && !!key && writes))
    && (target.protocol === "http:" || target.protocol === "https:")
    && target.hostname === "127.0.0.1" && !target.username && !target.password;
}

export function denLiveUpstreamSuffix(suffix, kind, { bodyV2, virtual, serve }) {
  if (denFeedbackPath(suffix)) return suffix;
  if (kind === "body") return bodyV2 ? DEN_LIVE_BODY_UPSTREAM_PATH.slice(DEN_LIVE_PREFIX.length) : null;
  if (kind !== "coordinator" && kind !== "coordinator-write") return suffix;
  if (MANUAL_WRITES.has(suffix) && !virtual) return null;
  if (virtual) {
    if (suffix === COORDINATOR + "/desk") return null;
    return COORDINATOR + "/virtual" + suffix.slice(COORDINATOR.length);
  }
  if (serve || suffix === COORDINATOR + "/stop" || suffix === COORDINATOR + "/resume") return null;
  return suffix;
}

export function denLiveHeaders(reqHeaders, target, method = "GET") {
  const headers = { host: new URL(target).host };
  const names = method === "PUT" || method === "POST"
    ? ["accept", "user-agent", "content-type", "content-length"]
    : ["accept", "last-event-id", "user-agent"];
  for (const name of names) {
    if (reqHeaders[name] !== undefined) headers[name] = reqHeaders[name];
  }
  return headers;
}

const base = `${DEN_LIVE_PREFIX}/v1/homes/${DEN_LIVE_HOME}/`;
export function denLiveRuntime({ bodyV2 = false, virtual = false, coordinator = true, caption = false, pipeline = false,
  householdFeedback = false, sofaBrightness = false, installedControls = false, installedWrites = false } = {}) {
  return "window.HomeDenLive=Object.freeze(" + JSON.stringify({
    home: DEN_LIVE_HOME, site: DEN_SITE, state: base + "state", stream: base + "stream",
    ...(bodyV2 ? { body: DEN_LIVE_BODY_PATH, bodySchema: DEN_LIVE_BODY_SCHEMA } : {}),
    ...(coordinator ? { coordinator: base + "coordinator" } : {}),
    ...(householdFeedback ? { householdFeedback: true } : {}),
    ...(householdFeedback && installedControls ? { installedControls: true, installedWrites, installedControl: DEN_LIVE_PREFIX + DEN_INSTALLED_CONTROL } : {}),
    ...(householdFeedback && sofaBrightness ? { sofaBrightness: true } : {}),
    ...(virtual ? { virtual: true } : {}),
    ...(caption ? { caption: true } : {}),
    ...(pipeline ? { pipeline: true } : {}),
  }) + ");";
}

export function denLabelsRuntime() {
  return "window.HomeDenLabels=Object.freeze(" + JSON.stringify({ site: DEN_SITE, labels: base + "labels" }) + ");";
}
