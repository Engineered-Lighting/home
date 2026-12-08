import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { classifyAgentOrigin, parseAgentOriginBoundary } from "./agent-origin.mjs";
import { CLIENT_ADDRESS, homeLocatorFromEnv, proxyProtocolListener } from "./home-location.mjs";
import { createDenOpsStore, DEN_OPS_PREFIX, handleDenOps, loadDenOpsTokens } from "./den-ops-status.mjs";
import {
  hasBearer,
  hasLightingBrainCsrf,
  LIGHTING_BRAIN_PREFIX,
  lightingBrainProducerHeaders,
  lightingBrainRouteKind,
  lightingBrainSessionHeaders,
} from "./lighting-brain-route.mjs";
import { safeFile } from "./path-security.mjs";
import { readRadarResponse } from "./radar-receipts.mjs";
import { createPrecompiledManifestVerifier } from "./precompiled-jsx.mjs";
import { createContentPackHandler } from "./content-pack-route.mjs";
import { createLightingLayerHandler } from "./lighting-layer.mjs";
import { createEquipmentRegistrationGateway } from "./equipment-registration.mjs";
import { createPerceptionLabReadHandler, PERCEPTION_LAB_PREFIX } from "./perception-lab-route.mjs";
import { DEN_LIVE_BODY_PATH, DEN_LIVE_BODY_SCHEMA, DEN_LIVE_BODY_SCHEMA_HEADER, DEN_LIVE_PREFIX, DEN_RADAR_RECEIPTS_PATH, DEN_SITE, DEN_SOFA_BRIGHTNESS, DEN_INSTALLED_CONTROL, denLabelsRuntime,
  denFeedbackPath, denLabelsSaveProblem, denLiveEnabled, denLiveHeaders, denLiveResponseWaitMs, denLiveRouteKind, denLiveRuntime, denLiveUpstreamSuffix,
  denLiveWriteRefusal, installedGatewayAllowed } from "./den-live-route.mjs";
import { createServeLightingRelay, readServeCredential, SERVE_LIGHTING_PREFIX, serveHomeAdmission, serveHomeOrigin } from "./serve-home.mjs";
import { readInstalledSystemdKey } from "./den-sofa-credential.mjs";
import { REDACTED, hasBody, lookOnlyClient, lookOnlyEnabled, lookOnlyKind, lookOnlyPackIndex, lookOnlyRuntime } from "./look-only.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEN_LIVE_ENABLED = denLiveEnabled(process.env);
const sofaCredential = process.env.CREDENTIALS_DIRECTORY && readServeCredential(
  path.join(process.env.CREDENTIALS_DIRECTORY, "den-sofa-gateway-key.txt"), /^[a-f0-9]{64}$/);
const installedControls = envEnabled("HOME_WEB_DEN_INSTALLED_CONTROLS");
const installedCredential = installedControls && envEnabled("HOME_WEB_DEN_INSTALLED_WRITES")
  && (sofaCredential || readInstalledSystemdKey(process.env.CREDENTIALS_DIRECTORY));
const installedWrites = !!installedCredential;
const DEN_BODY_V2 = DEN_LIVE_ENABLED && envEnabled("HOME_WEB_DEN_BODY_V2");
const DEN_VIRTUAL = DEN_LIVE_ENABLED && envEnabled("HOME_WEB_DEN_VIRTUAL");
const DEN_CAPTION = DEN_LIVE_ENABLED && envEnabled("HOME_WEB_DEN_CAPTION");   // the live caption (docs/design/den-inference)
const DEN_PIPELINE = DEN_LIVE_ENABLED && envEnabled("HOME_WEB_DEN_PIPELINE");   // the pipeline through the room (same doc)
const SERVE_PORT = /^\d{1,5}$/.test(String(process.env.HOME_WEB_SERVE_PORT || "")) ? Number(process.env.HOME_WEB_SERVE_PORT) : 0;
const SERVE_ORIGIN_CONFIG = String(process.env.HOME_WEB_SERVE_ORIGIN || "").trim();
// At most this many den-live streams per look-only device, and in all: den-live serves 16, and signed-in Home needs some.
const LOOK_ONLY_STREAMS_PER_DEVICE = 2;
const LOOK_ONLY_STREAMS = 8;
const ROOT = path.resolve(__dirname, "..");
const APP_DIR = path.join(ROOT, "app", "src");
const FALLBACK_APARTMENT_DIR = path.join(APP_DIR, "assets", "apartment");
const precompiledJsx = createPrecompiledManifestVerifier(APP_DIR);

const HOST = process.env.HOME_WEB_HOST || "127.0.0.1";
const PORT = Number(process.env.HOME_WEB_PORT || 5181);
const APARTMENT_ASSETS_DIR = path.resolve(process.env.HOME_WEB_APARTMENT_ASSETS_DIR || path.join(ROOT, "app", "data", "apartment"));
const CONTENT_PACKS_DIR = path.resolve(process.env.HOME_CONTENT_PACKS_DIR || path.join(path.dirname(APARTMENT_ASSETS_DIR), "home-content"));
const LEGACY_BASIC_AUTH = (process.env.HOME_WEB_BASIC_AUTH || "").trim();
const AUTH_REQUIRED = /^(1|true|yes|on)$/i.test(String(process.env.HOME_WEB_AUTH_REQUIRED || "1"));
const defaultAuthRoot =
  process.env.APPDATA ||
  process.env.LOCALAPPDATA ||
  process.env.XDG_CONFIG_HOME ||
  (process.env.HOME ? path.join(process.env.HOME, ".config") : ROOT);
const AUTH_FILE = path.resolve(
  process.env.HOME_WEB_AUTH_FILE || path.join(defaultAuthRoot, "EngineeredLightingHome", "web-auth.json"),
);
const AUTH_COOKIE = "home_web_auth";
const PASSWORD_MIN_LENGTH = 12;
const allowInsecureAgentOrigins = process.env.NODE_ENV === "test" &&
  process.env.HOME_WEB_ALLOW_INSECURE_TEST_AGENT_ORIGINS === "1";
const agentOriginBoundary = parseAgentOriginBoundary(process.env.HOME_WEB_AGENT_ORIGINS, {
  allowInsecure: allowInsecureAgentOrigins,
});
const parsedNativeAgentOriginBoundary = parseAgentOriginBoundary(
  process.env.HOME_WEB_NATIVE_AGENT_ORIGIN,
  { allowInsecure: allowInsecureAgentOrigins },
);
const nativeAgentOriginBoundary = parsedNativeAgentOriginBoundary.valid &&
  parsedNativeAgentOriginBoundary.origins.length === 1
  ? parsedNativeAgentOriginBoundary
  : {
      configured: parsedNativeAgentOriginBoundary.configured,
      valid: false,
      origins: [],
      byHost: new Map(),
      error: parsedNativeAgentOriginBoundary.error || "multiple_origins",
    };
const PRIMARY_AGENT_ORIGIN = agentOriginBoundary.valid ? agentOriginBoundary.origins[0] : "";
const requestedServeOrigin = serveHomeOrigin(SERVE_ORIGIN_CONFIG);
const validServePort = SERVE_PORT > 0 && SERVE_PORT < 65536 && SERVE_PORT !== PORT;
const LOOK_ONLY_ENABLED = !SERVE_ORIGIN_CONFIG && lookOnlyEnabled(process.env) && validServePort;
const SERVE_ORIGIN = validServePort && requestedServeOrigin &&
  !agentOriginBoundary.byHost.has(requestedServeOrigin.host) &&
  !nativeAgentOriginBoundary.byHost.has(requestedServeOrigin.host)
  ? requestedServeOrigin : null;
const serveAuthorityTag = crypto.randomBytes(32).toString("hex");
const serveBridgeCredential = readServeCredential(process.env.HOME_WEB_SERVE_BRIDGE_CREDENTIAL_FILE, /^[a-f0-9]{32,256}$/i);
const serveLightingRelay = createServeLightingRelay({
  bffTarget: envTarget("HOME_WEB_AGENT_BFF_TARGET", "http://127.0.0.1:8097/api/agent"),
  credentialFile: process.env.HOME_WEB_SERVE_LIGHTING_RELAY_CREDENTIAL_FILE,
  sendJson,
});
if (SERVE_ORIGIN_CONFIG && !SERVE_ORIGIN) {
  console.warn("[serve-home] full Home disabled: configure a dedicated port and a separate exact HTTPS origin");
}
if (!agentOriginBoundary.valid) {
  console.warn("[agent-origin] HOME_WEB_AGENT_ORIGINS is missing or invalid; browser Agent routes are disabled");
}
if (!nativeAgentOriginBoundary.valid) {
  console.warn("[agent-origin] HOME_WEB_NATIVE_AGENT_ORIGIN is missing or invalid; native Agent routes are disabled");
}
const PROXY_RESPONSE_TIMEOUT_MS = Math.max(
  250,
  Number(process.env.HOME_WEB_PROXY_RESPONSE_TIMEOUT_MS || 5000) || 5000,
);
const PACKAGE_JSON = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  } catch {
    return {};
  }
})();
function readGitCommit() {
  try {
    return execFileSync("git", ["rev-parse", "--short=12", "HEAD"], {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "local";
  }
}

const BUILD_VERSION = process.env.HOME_BUILD_VERSION || PACKAGE_JSON.version || "0.1.0";
const BUILD_COMMIT = process.env.HOME_BUILD_COMMIT || process.env.GITHUB_SHA || readGitCommit();
// The asset version follows the served shell's content, not the process start
// time: a plain restart keeps it (no service-worker takeover or tab reload),
// while any changed file, including a patched file on a dirty checkout, bumps it.
function shellContentVersion(root) {
  const hash = crypto.createHash("sha256");
  const walk = (dir, rel) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const relative = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!rel && ["assets", "data", "node_modules"].includes(entry.name)) continue;
        walk(path.join(dir, entry.name), relative);
      } else if (entry.isFile()) {
        try {
          hash.update(`${relative}\0`).update(fs.readFileSync(path.join(dir, entry.name))).update("\0");
        } catch { hash.update(`${relative}\0unreadable\0`); }
      }
    }
  };
  walk(root, "");
  return hash.digest("hex").slice(0, 16);
}
const BUILD_ASSET_VERSION = process.env.HOME_WEB_ASSET_VERSION ||
  `${BUILD_COMMIT}-${shellContentVersion(APP_DIR)}`;
const STATIC_VERSIONED_CACHE = "private, max-age=31536000, immutable";
const STATIC_REVALIDATE_CACHE = "private, no-cache";
const APARTMENT_HEAVY_CACHE = "private, max-age=604800, stale-while-revalidate=86400";
const APARTMENT_METADATA_CACHE = "private, no-cache";
const STACK_TOKEN_PROXY_MARKER = "__home_web_gateway_stack_token__";
const DEFAULT_STACK_TOKEN_FILE = "/opt/home-ai-voice/.env";
const NATIVE_OAUTH_REDIRECT_URI = "http://127.0.0.1:43821/oauth/callback";
const NATIVE_OAUTH_CLIENT_METADATA = `<!doctype html><html><head><meta charset="utf-8"><link rel="redirect_uri" href="${NATIVE_OAUTH_REDIRECT_URI}"></head><body>Home Agent native OAuth client metadata.</body></html>`;
const NATIVE_AGENT_MAX_BODY_BYTES = 64 * 1024;
const NATIVE_AGENT_REQUEST_TIMEOUT_MS = 10_000;
const GATEWAY_HEADER_TIMEOUT_MS = 10_000;
const GATEWAY_REQUEST_TIMEOUT_MS = 120_000;

const MIME = new Map([
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"],
  [".jsx", "text/plain; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".map", "application/json; charset=utf-8"],
  [".webmanifest", "application/manifest+json; charset=utf-8"],
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
  [".ico", "image/x-icon"],
  [".glb", "model/gltf-binary"],
  [".ply", "application/octet-stream"],
  [".spz", "application/octet-stream"],
  [".wasm", "application/wasm"],
]);

function envTarget(name, fallback) {
  return (process.env[name] || fallback).replace(/\/+$/, "");
}

function envEnabled(name) {
  return ["1", "true", "yes", "on"].includes(
    String(process.env[name] || "").trim().toLowerCase(),
  );
}

function parseEnvValue(value) {
  let text = String(value || "").trim();
  if (
    (text.startsWith('"') && text.endsWith('"')) ||
    (text.startsWith("'") && text.endsWith("'"))
  ) {
    text = text.slice(1, -1);
  }
  return text.trim();
}

function readStackTokenFile(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return "";
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const match = line.match(/^\s*STACK_TOKEN\s*=\s*(.*?)\s*$/);
      if (match) return parseEnvValue(match[1]);
    }
  } catch {
    return "";
  }
  return "";
}

// Single-owner convenience: the gateway may hold a long-lived HA token so the
// browser never asks for one. The page only ever sees HA_TOKEN_PROXY_MARKER;
// the gateway substitutes the real token on /proxy/ha REST and in the first
// (auth) websocket frame. The file must be private to the gateway user.
const HA_TOKEN_PROXY_MARKER = "__home_web_gateway_ha_token__";
const HA_TOKEN_MAX_BYTES = 4096;

function loadHaTokenProxy() {
  const disabled = { enabled: false, source: "none", token: "" };
  const file = String(process.env.HOME_WEB_HA_TOKEN_FILE || "").trim();
  if (!file || !envEnabled("HOME_WEB_ENABLE_LEGACY_HA_PROXY")) return disabled;
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > HA_TOKEN_MAX_BYTES) throw new Error("invalid");
    if (process.platform !== "win32" && (stat.mode & 0o077) !== 0) {
      console.warn("[ha-token] HOME_WEB_HA_TOKEN_FILE must not be readable by group or others; HA token proxy disabled");
      return disabled;
    }
    const token = fs.readFileSync(file, "utf8").trim();
    if (!/^[A-Za-z0-9._-]{20,4000}$/.test(token)) throw new Error("invalid");
    return { enabled: true, source: "file", token };
  } catch {
    console.warn("[ha-token] HOME_WEB_HA_TOKEN_FILE is missing or invalid; HA token proxy disabled");
    return disabled;
  }
}

function loadStackTokenProxy() {
  const direct = parseEnvValue(process.env.HOME_WEB_STACK_TOKEN || process.env.STACK_TOKEN || "");
  if (direct) {
    return {
      enabled: true,
      source: process.env.HOME_WEB_STACK_TOKEN ? "HOME_WEB_STACK_TOKEN" : "STACK_TOKEN",
      token: direct,
    };
  }
  const token = readStackTokenFile(process.env.HOME_WEB_STACK_TOKEN_FILE || DEFAULT_STACK_TOKEN_FILE);
  return token
    ? { enabled: true, source: "file", token }
    : { enabled: false, source: "none", token: "" };
}

const stackTokenProxy = loadStackTokenProxy();
const legacyHaProxyEnabled = envEnabled("HOME_WEB_ENABLE_LEGACY_HA_PROXY");
const haTokenProxy = loadHaTokenProxy();
const legacyVisionProxyEnabled = envEnabled("HOME_WEB_ENABLE_LEGACY_VISION_PROXY");
// Den activity-lighting ops monitors (AL-5) report here; Home shows a banner.
const denOpsTokens = loadDenOpsTokens(String(process.env.HOME_WEB_DEN_OPS_TOKENS_FILE || "").trim());
const denOpsStore = createDenOpsStore({
  staleS: Math.max(1, Number(process.env.HOME_WEB_DEN_OPS_STALE_S || 300) || 300),
});
// Default home for Home chat commands that name none (never an authority).
const homeLocator = (() => {
  try {
    return homeLocatorFromEnv(process.env, {
      haTarget: envTarget("HOME_WEB_HA_TARGET", "http://192.168.0.125:8123"),
      haToken: haTokenProxy.enabled ? haTokenProxy.token : "",
    });
  } catch (error) {
    console.warn(`[home-location] disabled: ${error.message}`);
    return homeLocatorFromEnv({ HOME_WEB_SITE_ZONES: "" }, { haTarget: "", haToken: "" });
  }
})();

async function handleHomeLocation(req, res) {
  if (req.method !== "GET") {
    sendJson(res, 405, { ok: false, error: "method_not_allowed" }, { Allow: "GET" });
    return;
  }
  sendJson(res, 200, await homeLocator.locate(req.socket[CLIENT_ADDRESS] || ""));
}

function rx(pattern) {
  return (suffix) => pattern.test(suffix.split("?")[0]);
}

const UUID_PATH = "[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const NATIVE_AGENT_ROUTES = Object.freeze([
  ["POST", /^\/native\/v1\/attestation\/challenge$/],
  ["GET", /^\/native\/v1\/snapshot$/],
  ["GET", /^\/native\/v1\/initiatives$/],
  ["POST", new RegExp(`^/native/v1/initiatives/${UUID_PATH}/claim$`, "i")],
  ["GET", /^\/native\/v1\/private-localities$/],
  ["POST", /^\/native\/v1\/private-localities\/(preview|confirm)$/],
  ["GET", new RegExp(`^/native/v1/places/${UUID_PATH}/descriptor-relationship$`, "i")],
  ["GET", new RegExp(`^/native/v1/places/${UUID_PATH}/parents/current-presence$`, "i")],
  ["POST", /^\/native\/v1\/memory-transactions$/],
  ["GET", new RegExp(`^/native/v1/memory-transactions/${UUID_PATH}$`, "i")],
  ["POST", new RegExp(`^/native/v1/memory-transactions/${UUID_PATH}/confirm$`, "i")],
  ["PUT", /^\/native\/v1\/preferences\/(location_memory|travel_greetings)$/],
  ["POST", new RegExp(`^/native/v1/facts/${UUID_PATH}/(correction-preview|retraction-preview|forget-preview)$`, "i")],
  ["POST", new RegExp(`^/native/v1/descriptor-(corrections|retractions)/${UUID_PATH}/confirm$`, "i")],
  ["POST", new RegExp(`^/native/v1/erasure-requests/${UUID_PATH}/confirm$`, "i")],
]);

function isNativeAgentRoute(method, suffix) {
  const parsed = new URL(suffix, "http://home.local");
  if (parsed.search) return false;
  const pathname = parsed.pathname;
  return NATIVE_AGENT_ROUTES.some(([allowedMethod, pattern]) =>
    method === allowedMethod && pattern.test(pathname));
}

const GROUNDED_VISION_CAMERA_PATH = "[a-z0-9_-]{1,64}";
const GROUNDED_VISION_IMAGE_PATHS = [
  new RegExp(`^/reason/${GROUNDED_VISION_CAMERA_PATH}/annotated\\.jpg$`, "i"),
  new RegExp(`^/reason_zoom/${GROUNDED_VISION_CAMERA_PATH}/(?:overview|detail)\\.jpg$`, "i"),
  new RegExp(`^/snapshot/${GROUNDED_VISION_CAMERA_PATH}/latest\\.jpg$`, "i"),
];

const GROUNDED_VISION_METADATA_PATHS = new Set([
  "/reason/latest",
  "/describe/latest",
]);

function hasOnlyCacheBuster(parsed) {
  if (!parsed.search) return true;
  const entries = [...parsed.searchParams.entries()];
  return entries.length === 1 && entries[0][0] === "cb" && /^\d{1,20}$/.test(entries[0][1]);
}

function isGroundedVisionResultRoute(suffix, method) {
  if (method !== "GET" && method !== "HEAD") return false;
  const parsed = new URL(suffix, "http://home.local");
  if (GROUNDED_VISION_METADATA_PATHS.has(parsed.pathname)) return !parsed.search;
  return GROUNDED_VISION_IMAGE_PATHS.some((pattern) => pattern.test(parsed.pathname)) &&
    hasOnlyCacheBuster(parsed);
}

function stripVisionAdapterResponseHeaders(headers) {
  delete headers["access-control-allow-credentials"];
  delete headers["access-control-allow-origin"];
  delete headers["set-cookie"];
  delete headers["www-authenticate"];
  headers["cross-origin-resource-policy"] = "same-origin";
  headers["x-content-type-options"] = "nosniff";
  return headers;
}

function groundedVisionResponseHeaders(headers, suffix) {
  const parsed = new URL(suffix, "http://home.local");
  stripVisionAdapterResponseHeaders(headers);
  if (GROUNDED_VISION_METADATA_PATHS.has(parsed.pathname)) {
    headers["content-type"] = "application/json; charset=utf-8";
    headers["cache-control"] = "no-store";
  } else {
    headers["content-type"] = "image/jpeg";
    // The sidecar rewrites these camera-scoped filenames after every look.
    // The app adds a unique numeric cache-buster, making that URL safe to
    // retain briefly without allowing a stale image to cross turns.
    headers["cache-control"] = parsed.searchParams.has("cb")
      ? "private, max-age=60, immutable"
      : "private, no-cache";
  }
  return headers;
}

function isVisionCompatibilityRoute(suffix, method) {
  const parsed = new URL(suffix, "http://home.local");
  if (method === "GET" || method === "HEAD") {
    if (/^(?:\/healthz|\/cameras|\/describe\/latest|\/reason\/latest)$/i.test(parsed.pathname)) {
      return !parsed.search;
    }
    return GROUNDED_VISION_IMAGE_PATHS.some((pattern) => pattern.test(parsed.pathname)) &&
      hasOnlyCacheBuster(parsed);
  }
  if (method === "POST") {
    return !parsed.search && /^\/(?:describe|describe_clip|reason|reason_zoom)$/.test(parsed.pathname);
  }
  return false;
}

const routes = [
  {
    prefix: "/api/agent",
    env: "HOME_WEB_AGENT_BFF_TARGET",
    target: envTarget("HOME_WEB_AGENT_BFF_TARGET", "http://127.0.0.1:8097/api/agent"),
    allow: (suffix, method) =>
      rx(/^\/(auth\/(start|callback|session|logout)|v1\/)/)(suffix) ||
      isNativeAgentRoute(method, suffix),
    ws: false,
  },
  {
    // Den lighting brain (AL-1) on this host's loopback. Auth is decided in
    // handleLightingBrain before proxyHttp: session (+ CSRF for overrides),
    // or a producer bearer for POST .../events only.
    prefix: LIGHTING_BRAIN_PREFIX,
    env: "HOME_WEB_LIGHTING_BRAIN_TARGET",
    target: envTarget("HOME_WEB_LIGHTING_BRAIN_TARGET", "http://127.0.0.1:8101/api/lighting-brain"),
    allow: (suffix, method) => lightingBrainRouteKind(method, suffix) !== null,
    ws: false,
  },
  {
    // Den people, labels and coordinator on loopback. Body v2 and virtual
    // controls use distinct upstream paths without passing caller credentials.
    prefix: DEN_LIVE_PREFIX,
    env: "HOME_WEB_DEN_LIVE_TARGET",
    target: envTarget("HOME_WEB_DEN_LIVE_TARGET", "http://127.0.0.1:8111/api/den-live"),
    allow: (suffix, method) => denLiveRouteKind(method, suffix) !== null,
    ws: false,
    enabled: DEN_LIVE_ENABLED,
  },
  {
    prefix: "/proxy/ha",
    env: "HOME_WEB_HA_TARGET",
    target: envTarget("HOME_WEB_HA_TARGET", "http://192.168.0.125:8123"),
    allow: rx(/^\/api\/(websocket$|states(?:\/|$)|services\/|conversation\/process$|camera_proxy|camera_proxy_stream|tts_proxy\/|extended_openai_conversation\/)/),
    ws: true,
    enabled: legacyHaProxyEnabled,
  },
  {
    prefix: "/proxy/metrics",
    env: "HOME_WEB_METRICS_TARGET",
    target: envTarget("HOME_WEB_METRICS_TARGET", "http://192.168.0.100:8092"),
    allow: (suffix) => {
      const pathOnly = suffix.split("?")[0];
      if (/^\/(healthz|metrics)$/.test(pathOnly)) return true;
      return envEnabled("HOME_WEB_ENABLE_CONTENTFUL_METRICS_PROXY") &&
        /^\/(conversations\/(stream|recent|event)|traces?\/|traces$)/.test(pathOnly);
    },
    ws: false,
  },
  {
    prefix: "/proxy/vllm",
    env: "HOME_WEB_VLLM_TARGET",
    target: envTarget("HOME_WEB_VLLM_TARGET", "http://192.168.0.100:8000"),
    allow: rx(/^\/(health|healthz|v1\/(models|chat\/completions|completions))/),
    ws: false,
    enabled: envEnabled("HOME_WEB_ENABLE_LEGACY_VLLM_PROXY"),
  },
  {
    prefix: "/proxy/vision-results",
    env: "HOME_WEB_VISION_TARGET",
    target: envTarget("HOME_WEB_VISION_TARGET", "http://192.168.0.100:8091"),
    allow: isGroundedVisionResultRoute,
    transformResponseHeaders: groundedVisionResponseHeaders,
    ws: false,
  },
  {
    // This production natural-look compatibility surface remains available
    // during migration, but it is no longer a generic legacy adapter proxy:
    // isVisionCompatibilityRoute pins every method and pathname.
    prefix: "/proxy/vision",
    env: "HOME_WEB_VISION_TARGET",
    target: envTarget("HOME_WEB_VISION_TARGET", "http://192.168.0.100:8091"),
    allow: isVisionCompatibilityRoute,
    transformResponseHeaders: stripVisionAdapterResponseHeaders,
    ws: false,
    enabled: legacyVisionProxyEnabled,
  },
  {
    prefix: "/proxy/intelligence",
    env: "HOME_WEB_INTELLIGENCE_TARGET",
    target: envTarget("HOME_WEB_INTELLIGENCE_TARGET", "http://192.168.0.100:8095"),
    allow: rx(/^\/(healthz|api\/|lighting|memory|episodes|decisions|experiments|proposals|readiness)/),
    ws: false,
    enabled: envEnabled("HOME_WEB_ENABLE_LEGACY_INTELLIGENCE_PROXY"),
  },
  {
    prefix: "/proxy/supervisor",
    env: "HOME_WEB_SUPERVISOR_TARGET",
    target: envTarget("HOME_WEB_SUPERVISOR_TARGET", "http://home-app.taild52a15.ts.net:8093"),
    allow: rx(/^\/(healthz|api\/(stack|services)\/)/),
    ws: false,
    enabled: envEnabled("HOME_WEB_ENABLE_LEGACY_SUPERVISOR_PROXY"),
  },
  {
    prefix: "/proxy/bridge",
    env: "HOME_WEB_S2S_TARGET",
    target: envTarget("HOME_WEB_S2S_TARGET", "http://192.168.0.100:8094"),
    allow: rx(/^\/(healthz|rooms|s2s)/),
    ws: true,
    enabled: envEnabled("HOME_WEB_ENABLE_LEGACY_BRIDGE_PROXY"),
  },
  {
    prefix: "/proxy/tracker",
    env: "HOME_WEB_TRACKER_TARGET",
    target: envTarget("HOME_WEB_TRACKER_TARGET", "http://192.168.0.100:8098"),
    allow: rx(/^\/(healthz|ws\/tracks|tracks|calib\/|apartment_model|model|seed-model|frame)/),
    ws: true,
    enabled: envEnabled("HOME_WEB_ENABLE_LEGACY_TRACKER_PROXY"),
  },
  {
    prefix: "/proxy/video-labeler",
    env: "HOME_WEB_VIDEO_LABELER_TARGET",
    target: envTarget("HOME_WEB_VIDEO_LABELER_TARGET", "http://192.168.0.100:8099"),
    allow: rx(/^\/(healthz|api\/video-labeler\/)/),
    ws: false,
    enabled: envEnabled("HOME_WEB_ENABLE_LEGACY_VIDEO_LABELER_PROXY"),
  },
  {
    prefix: "/proxy/frigate",
    env: "HOME_WEB_FRIGATE_TARGET",
    target: envTarget("HOME_WEB_FRIGATE_TARGET", "http://192.168.0.125:5000"),
    allow: rx(/^\/(api\/|clips\/faces\/)/),
    ws: false,
    enabled: envEnabled("HOME_WEB_ENABLE_LEGACY_FRIGATE_PROXY"),
  },
];

function routeSummary() {
  return routes.filter((route) => route.enabled !== false).map(({ prefix, env, target, ws }) => {
    let host = target;
    try {
      const parsed = new URL(target);
      host = `${parsed.protocol}//${parsed.host}`;
    } catch {
      host = target;
    }
    return { prefix, env, target: host, ws: !!ws };
  });
}

function gatewayHealth() {
  return {
    ok: true,
    service: "home-web-gateway",
    version: BUILD_VERSION,
    commit: BUILD_COMMIT,
    assetVersion: BUILD_ASSET_VERSION,
    host: HOST,
    proxyResponseTimeoutMs: PROXY_RESPONSE_TIMEOUT_MS,
    port: PORT,
    auth: {
      enabled: authState.enabled,
      source: authState.source,
      required: AUTH_REQUIRED,
    },
    stackTokenProxy: {
      enabled: stackTokenProxy.enabled,
      source: stackTokenProxy.source,
    },
    haTokenProxy: {
      enabled: haTokenProxy.enabled,
      source: haTokenProxy.source,
    },
    agentOriginBoundary: {
      configured: agentOriginBoundary.configured,
      valid: agentOriginBoundary.valid,
      count: agentOriginBoundary.origins.length,
    },
    nativeAgentOriginBoundary: {
      configured: nativeAgentOriginBoundary.configured,
      valid: nativeAgentOriginBoundary.valid,
      count: nativeAgentOriginBoundary.origins.length,
    },
    apartmentAssetsDir: APARTMENT_ASSETS_DIR,
    denOpsStatus: { enabled: denOpsTokens.enabled, monitors: denOpsTokens.monitors.length },
    routes: routeSummary(),
    ts: new Date().toISOString(),
  };
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || "").split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    try {
      out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
    } catch {
      // Ignore malformed attacker-controlled pairs instead of rejecting the
      // entire request or terminating the async server callback.
    }
  }
  return out;
}

function timingSafeStringEqual(a, b) {
  const got = Buffer.from(String(a || ""));
  const expected = Buffer.from(String(b || ""));
  return got.length === expected.length && crypto.timingSafeEqual(got, expected);
}

function parseBasicPair(value) {
  const raw = String(value || "");
  const idx = raw.indexOf(":");
  if (idx <= 0) return null;
  const username = raw.slice(0, idx).trim();
  const password = raw.slice(idx + 1);
  if (!username || !password) return null;
  return { username, password };
}

function hashPassword(password, salt = crypto.randomBytes(18).toString("base64url"), iterations = 210000) {
  const hash = crypto.pbkdf2Sync(String(password), salt, iterations, 32, "sha256").toString("base64url");
  return { kdf: "pbkdf2-sha256", iterations, salt, hash };
}

function loadAuthState() {
  if (!AUTH_REQUIRED) {
    return { enabled: false, source: "tailscale", username: "" };
  }
  try {
    if (fs.existsSync(AUTH_FILE)) {
      const data = JSON.parse(fs.readFileSync(AUTH_FILE, "utf8"));
      if (data?.username && data?.password?.salt && data?.password?.hash) {
        return {
          enabled: true,
          source: "file",
          username: String(data.username),
          password: data.password,
        };
      }
    }
  } catch (err) {
    console.warn(`[auth] ignoring unreadable auth file ${AUTH_FILE}: ${err.message}`);
  }
  const legacy = parseBasicPair(LEGACY_BASIC_AUTH);
  if (legacy) {
    return { enabled: true, source: "env", ...legacy };
  }
  console.warn("[auth] authentication is required but no valid credential source exists; gateway is fail-closed");
  return { enabled: false, source: "unconfigured", username: "" };
}

let authState = loadAuthState();

function verifyCredentials(username, password) {
  if (!authState.enabled) return true;
  if (!timingSafeStringEqual(username, authState.username)) return false;
  if (authState.source === "env") return timingSafeStringEqual(password, authState.password);
  const p = authState.password;
  const candidate = hashPassword(password, p.salt, p.iterations || 210000).hash;
  return timingSafeStringEqual(candidate, p.hash);
}

function authCookieValue() {
  if (!authState.enabled) return "";
  const fingerprint = authState.source === "env"
    ? `${authState.username}:${authState.password}`
    : `${authState.username}:${authState.password.salt}:${authState.password.hash}`;
  return crypto.createHash("sha256").update(`home-web-session:v2:${fingerprint}`).digest("base64url");
}

function setAuthCookie(res) {
  // 400 days, the longest cookie browsers keep. The value is a hash of the
  // password record, so only a password change signs every browser out.
  res.setHeader("Set-Cookie", `${AUTH_COOKIE}=${encodeURIComponent(authCookieValue())}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=34560000`);
}

function clearAuthCookie(res) {
  res.setHeader("Set-Cookie", `${AUTH_COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`);
}

function writePassword(username, password) {
  const record = {
    version: 1,
    username,
    password: hashPassword(password),
    updatedAt: new Date().toISOString(),
  };
  fs.mkdirSync(path.dirname(AUTH_FILE), { recursive: true });
  fs.writeFileSync(AUTH_FILE, JSON.stringify(record, null, 2), { encoding: "utf8", mode: 0o600 });
  authState = loadAuthState();
}

function hasValidAuth(req) {
  if (!authState.enabled) return { ok: !AUTH_REQUIRED, setCookie: false };
  const cookies = parseCookies(req.headers.cookie);
  if (cookies[AUTH_COOKIE] === authCookieValue()) return { ok: true, setCookie: false };

  const auth = String(req.headers.authorization || "");
  if (!auth.startsWith("Basic ")) return { ok: false, setCookie: false };
  let decoded = "";
  try {
    decoded = Buffer.from(auth.slice("Basic ".length), "base64").toString("utf8");
  } catch {
    return { ok: false, setCookie: false };
  }
  const pair = parseBasicPair(decoded);
  const ok = !!pair && verifyCredentials(pair.username, pair.password);
  return { ok, setCookie: ok };
}

const SERVE_ADMITTED = Symbol("serveAdmitted");
function browserAdmitted(req) {
  return req[SERVE_ADMITTED] === true || hasValidAuth(req).ok;
}

function radarReceiptAdmitted(req) {
  return req[SERVE_ADMITTED] === true || (authState.enabled && hasValidAuth(req).ok);
}

function denBodyIngress(req) {
  return req[SERVE_ADMITTED] === true || (LOOK_ONLY_ENABLED && lookOnlyClient(req) !== null);
}

function requireAuth(req, res) {
  if (req[SERVE_ADMITTED] === true) return true;
  const auth = hasValidAuth(req);
  if (auth.ok) {
    if (auth.setCookie && res) setAuthCookie(res);
    return true;
  }
  if (res) {
    sendUnauthorized(req, res);
  }
  return false;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function sendJson(res, status, body, headers = {}) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...headers,
  });
  res.end(JSON.stringify(body));
}

function sendNativeOauthClientMetadata(req, res) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { Allow: "GET, HEAD", "Cache-Control": "no-store" });
    res.end();
    return;
  }
  const body = Buffer.from(NATIVE_OAUTH_CLIENT_METADATA, "utf8");
  res.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": "public, max-age=300",
    "Content-Security-Policy": "default-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  });
  res.end(req.method === "HEAD" ? undefined : body);
}

function wantsHtml(req) {
  return String(req.headers.accept || "").includes("text/html");
}

function sendUnauthorized(req, res) {
  const parsed = new URL(req.url, "http://home.local");
  const pageRequest = req.method === "GET" && !parsed.pathname.startsWith("/proxy/") && parsed.pathname !== "/healthz";
  if (pageRequest || (req.method === "GET" && wantsHtml(req))) {
    sendAuthPage(req, res, { mode: "login", status: 401 });
    return;
  }
  sendJson(res, 401, { ok: false, error: "authentication_required" });
}

function readRequestJson(req, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > maxBytes) {
        reject(new Error("request body too large"));
        req.destroy();
      }
    });
    req.on("end", () => {
      if (!raw.trim()) {
        resolve({});
        return;
      }
      try {
        if (String(req.headers["content-type"] || "").includes("application/x-www-form-urlencoded")) {
          resolve(Object.fromEntries(new URLSearchParams(raw)));
        } else {
          resolve(JSON.parse(raw));
        }
      } catch {
        reject(new Error("invalid request body"));
      }
    });
    req.on("error", reject);
  });
}

function sendAuthPage(req, res, { mode = "login", status = 200 } = {}) {
  const authed = hasValidAuth(req).ok;
  const activeMode = authed && mode !== "login" ? "account" : "login";
  const username = authState.username || "marcelo";
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Home Access</title>
  <style>
    :root {
      color-scheme: dark;
      --bg: #050607;
      --panel: #101215;
      --panel-2: #15191e;
      --line: #2a3037;
      --text: #f4f7fb;
      --muted: #89919b;
      --accent: #d59622;
      --danger: #f06a61;
    }
    * { box-sizing: border-box; }
    html, body { min-height: 100%; margin: 0; }
    body {
      display: grid;
      place-items: center;
      background: var(--bg);
      color: var(--text);
      font: 14px/1.45 Inter, ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif;
    }
    main {
      width: min(430px, calc(100vw - 36px));
      border: 1px solid var(--line);
      background: var(--panel);
      padding: 28px;
    }
    .brand { margin-bottom: 28px; }
    .brand h1 { margin: 0; font-size: 24px; font-weight: 650; letter-spacing: 0; }
    .brand p {
      margin: 3px 0 0;
      color: var(--muted);
      font: 10px/1.4 "Geist Mono", "SFMono-Regular", Consolas, monospace;
      letter-spacing: .22em;
      text-transform: lowercase;
    }
    .tabs { display: flex; gap: 8px; margin-bottom: 20px; }
    .tab {
      border: 1px solid var(--line);
      background: var(--panel-2);
      color: var(--muted);
      padding: 8px 11px;
      font: 11px/1 "Geist Mono", "SFMono-Regular", Consolas, monospace;
      letter-spacing: .12em;
      text-transform: lowercase;
    }
    .tab.active { color: #0d0f12; border-color: var(--accent); background: var(--accent); }
    label {
      display: block;
      margin: 15px 0 6px;
      color: var(--muted);
      font: 10px/1 "Geist Mono", "SFMono-Regular", Consolas, monospace;
      letter-spacing: .18em;
      text-transform: lowercase;
    }
    input {
      width: 100%;
      border: 0;
      border-bottom: 1px solid var(--line);
      border-radius: 0;
      background: transparent;
      color: var(--text);
      padding: 10px 0;
      outline: none;
      font: inherit;
    }
    input:focus { border-color: var(--accent); }
    button {
      width: 100%;
      margin-top: 22px;
      border: 1px solid var(--accent);
      background: var(--accent);
      color: #0d0f12;
      padding: 11px 14px;
      cursor: pointer;
      font: 11px/1 "Geist Mono", "SFMono-Regular", Consolas, monospace;
      letter-spacing: .14em;
      text-transform: lowercase;
    }
    button.secondary {
      border-color: var(--line);
      background: transparent;
      color: var(--muted);
    }
    .msg { min-height: 20px; margin-top: 14px; color: var(--muted); font-size: 12px; }
    .msg.error { color: var(--danger); }
    .row { display: flex; gap: 10px; }
    .row button { flex: 1; }
    .hidden { display: none; }
    a { color: var(--accent); text-decoration: none; }
  </style>
</head>
<body>
  <main>
    <div class="brand">
      <h1>home</h1>
      <p>engineered lighting</p>
    </div>

    <section id="loginPanel" class="${activeMode === "login" ? "" : "hidden"}">
      <div class="tabs"><div class="tab active">sign in</div></div>
      <form id="loginForm">
        <label for="username">username</label>
        <input id="username" name="username" autocomplete="username" value="${escapeHtml(username)}" required />
        <label for="password">password</label>
        <input id="password" name="password" type="password" autocomplete="current-password" required autofocus />
        <button type="submit">enter home</button>
      </form>
      <div id="loginMsg" class="msg"></div>
    </section>

    <section id="accountPanel" class="${activeMode === "account" ? "" : "hidden"}">
      <div class="tabs"><div class="tab active">account</div></div>
      <form id="changeForm">
        <label>username</label>
        <input value="${escapeHtml(username)}" disabled />
        <label for="currentPassword">current password</label>
        <input id="currentPassword" name="currentPassword" type="password" autocomplete="current-password" required />
        <label for="newPassword">new password</label>
        <input id="newPassword" name="newPassword" type="password" autocomplete="new-password" minlength="${PASSWORD_MIN_LENGTH}" required />
        <label for="confirmPassword">confirm password</label>
        <input id="confirmPassword" name="confirmPassword" type="password" autocomplete="new-password" minlength="${PASSWORD_MIN_LENGTH}" required />
        <button type="submit">change password</button>
      </form>
      <div class="row">
        <button id="openHome" class="secondary" type="button">open home</button>
        <button id="logout" class="secondary" type="button">sign out</button>
      </div>
      <div id="changeMsg" class="msg"></div>
    </section>
  </main>
  <script>
    const loginForm = document.getElementById("loginForm");
    const changeForm = document.getElementById("changeForm");
    const loginMsg = document.getElementById("loginMsg");
    const changeMsg = document.getElementById("changeMsg");

    function setMsg(el, text, error) {
      el.textContent = text || "";
      el.className = "msg" + (error ? " error" : "");
    }

    async function postJson(url, body) {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body || {}),
      });
      let data = {};
      try { data = await res.json(); } catch {}
      if (!res.ok || data.ok === false) throw new Error(data.error || "request failed");
      return data;
    }

    loginForm?.addEventListener("submit", async (event) => {
      event.preventDefault();
      setMsg(loginMsg, "checking...", false);
      try {
        await postJson("/auth/login", {
          username: loginForm.username.value,
          password: loginForm.password.value,
        });
        location.href = "/";
      } catch (err) {
        setMsg(loginMsg, "that username or password did not work", true);
      }
    });

    changeForm?.addEventListener("submit", async (event) => {
      event.preventDefault();
      const next = changeForm.newPassword.value;
      if (next !== changeForm.confirmPassword.value) {
        setMsg(changeMsg, "new passwords do not match", true);
        return;
      }
      setMsg(changeMsg, "saving...", false);
      try {
        await postJson("/auth/change-password", {
          currentPassword: changeForm.currentPassword.value,
          newPassword: next,
        });
        changeForm.reset();
        setMsg(changeMsg, "password updated", false);
      } catch (err) {
        setMsg(changeMsg, err.message === "password_too_short" ? "use at least ${PASSWORD_MIN_LENGTH} characters" : "could not change password", true);
      }
    });

    document.getElementById("openHome")?.addEventListener("click", () => { location.href = "/"; });
    document.getElementById("logout")?.addEventListener("click", async () => {
      await postJson("/auth/logout", {});
      location.href = "/auth";
    });
  </script>
</body>
</html>`;
  res.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(html);
}

async function handleAuthRoute(req, res, parsed) {
  if (req[SERVE_ADMITTED]) {
    if (parsed.pathname === "/auth/status" && req.method === "GET") {
      return sendJson(res, 200, { ok: true, authEnabled: false, authenticated: true, authorityTag: serveAuthorityTag,
        username: null, lookOnly: false, access: "serve" });
    }
    if ((parsed.pathname === "/auth" || parsed.pathname === "/auth/") && ["GET", "HEAD"].includes(req.method)) {
      res.writeHead(303, { Location: "/", "Cache-Control": "no-store" });
      return res.end();
    }
    return sendJson(res, 404, { ok: false, error: "not_found" });
  }
  if (parsed.pathname === "/auth" || parsed.pathname === "/auth/") {
    sendAuthPage(req, res, { mode: hasValidAuth(req).ok ? "account" : "login" });
    return;
  }

  if (parsed.pathname === "/auth/status" && req.method === "GET") {
    const auth = hasValidAuth(req);
    // Bind private camera context to the existing authenticated identity.
    // Domain separation keeps this opaque identifier distinct from the cookie;
    // a credential change invalidates both without storing another field.
    const authorityTag = authState.enabled && auth.ok
      ? crypto.createHmac("sha256", authCookieValue()).update("home-camera-context-authority:v1").digest("hex")
      : null;
    // lookOnly: this device may read the den's live view without signing in (look-only.mjs).
    const lookOnly = !auth.ok && isLookOnlyDevice(req);
    sendJson(res, 200, {
      ok: true,
      authEnabled: authState.enabled,
      authenticated: auth.ok,
      authorityTag,
      username: authState.username || null,
      lookOnly,
      ...(lookOnly ? { lookOnlySite: DEN_SITE } : {}),
    });
    return;
  }

  if (parsed.pathname === "/auth/login" && req.method === "POST") {
    if (!authState.enabled) {
      sendJson(res, 503, { ok: false, error: "authentication_unconfigured" });
      return;
    }
    let body;
    try {
      body = await readRequestJson(req);
    } catch {
      sendJson(res, 400, { ok: false, error: "invalid_request" });
      return;
    }
    if (!verifyCredentials(body.username, body.password)) {
      sendJson(res, 401, { ok: false, error: "invalid_credentials" });
      return;
    }
    setAuthCookie(res);
    sendJson(res, 200, { ok: true, username: authState.username });
    return;
  }

  if (parsed.pathname === "/auth/logout" && req.method === "POST") {
    clearAuthCookie(res);
    sendJson(res, 200, { ok: true });
    return;
  }

  if (parsed.pathname === "/auth/change-password" && req.method === "POST") {
    if (!hasValidAuth(req).ok) {
      sendJson(res, 401, { ok: false, error: "authentication_required" });
      return;
    }
    let body;
    try {
      body = await readRequestJson(req);
    } catch {
      sendJson(res, 400, { ok: false, error: "invalid_request" });
      return;
    }
    const next = String(body.newPassword || "");
    if (next.length < PASSWORD_MIN_LENGTH) {
      sendJson(res, 400, { ok: false, error: "password_too_short" });
      return;
    }
    if (!verifyCredentials(authState.username, body.currentPassword)) {
      sendJson(res, 401, { ok: false, error: "invalid_current_password" });
      return;
    }
    try {
      writePassword(authState.username, next);
    } catch (err) {
      sendJson(res, 500, { ok: false, error: "password_write_failed", detail: err.message });
      return;
    }
    setAuthCookie(res);
    sendJson(res, 200, { ok: true, username: authState.username });
    return;
  }

  sendJson(res, 404, { ok: false, error: "not_found" });
}

function cleanHeaders(reqHeaders, target) {
  const headers = { ...reqHeaders };
  headers.host = new URL(target).host;
  if (/^Basic\s/i.test(String(headers.authorization || ""))) delete headers.authorization;
  delete headers.cookie;
  delete headers["proxy-authorization"];
  return headers;
}

function isSupervisorStackApi(route, suffix) {
  if (route.prefix !== "/proxy/supervisor") return false;
  const parsed = new URL(suffix, "http://home.local");
  return /^\/api\/(stack|services)\//.test(parsed.pathname);
}

function proxyHeaders(reqHeaders, route, suffix, method) {
  if (route.prefix === "/api/agent" && suffix.startsWith("/native/")) {
    // Native ingress is a bearer-authenticated semantic protocol, not a
    // generic header tunnel. In particular, discard cookies, gateway Basic,
    // client-asserted principal/actor headers, forwarding headers, and request
    // IDs before BFF whoami derives the principal independently.
    const headers = { host: new URL(route.target).host };
    if (/^Bearer\s/.test(String(reqHeaders.authorization || ""))) {
      headers.authorization = reqHeaders.authorization;
    }
    for (const name of [
      "accept",
      "content-type",
      "content-length",
      "dpop",
      "user-agent",
    ]) {
      if (reqHeaders[name] !== undefined) headers[name] = reqHeaders[name];
    }
    return headers;
  }
  if (route.prefix === DEN_LIVE_PREFIX) return denLiveHeaders(reqHeaders, route.target, method);
  if (route.prefix === LIGHTING_BRAIN_PREFIX) {
    return lightingBrainRouteKind(method, suffix) === "producer"
      ? lightingBrainProducerHeaders(reqHeaders, route.target)
      : lightingBrainSessionHeaders(cleanHeaders(reqHeaders, route.target));
  }
  const headers = cleanHeaders(reqHeaders, route.target);
  if (route.prefix === "/api/agent" && !suffix.startsWith("/native/")) {
    const agentCookies = String(reqHeaders.cookie || "")
      .split(";")
      .map((value) => value.trim())
      .filter((value) =>
        value.startsWith("__Host-home_agent=") ||
        value.startsWith("__Host-home_agent_oauth="));
    if (agentCookies.length) headers.cookie = agentCookies.join("; ");
  }
  if (route.prefix === "/proxy/vision-results" || route.prefix === "/proxy/vision") {
    // Vision routes authenticate at the gateway boundary. They never forward
    // a caller credential (including an unrelated browser Bearer token) to
    // the untrusted vision adapter.
    delete headers.authorization;
  }
  if (route.prefix === "/proxy/ha" && haTokenProxy.enabled) {
    headers.authorization = `Bearer ${haTokenProxy.token}`;
    // Keep websocket frames uncompressed so the auth frame can be rewritten.
    delete headers["sec-websocket-extensions"];
  }
  if (route.prefix === "/proxy/supervisor") {
    delete headers.authorization;
    if (isSupervisorStackApi(route, suffix) && stackTokenProxy.enabled) {
      headers.authorization = `Bearer ${stackTokenProxy.token}`;
    }
  }
  return headers;
}

function findRoute(urlPath) {
  return routes.find((route) => route.enabled !== false &&
    (urlPath === route.prefix || urlPath.startsWith(route.prefix + "/")));
}

function findDisabledRoute(urlPath) {
  return routes.find((route) => route.enabled === false &&
    (urlPath === route.prefix || urlPath.startsWith(route.prefix + "/")));
}

function sendCapabilityDisabled(res, capability) {
  sendJson(res, 404, {
    ok: false,
    error: "capability_disabled",
    capability,
  });
}

function routeSuffix(route, reqUrl) {
  const parsed = new URL(reqUrl, "http://home.local");
  const suffixPath = parsed.pathname.slice(route.prefix.length) || "/";
  return `${suffixPath}${parsed.search}`;
}

function buildTargetUrl(route, suffix) {
  const base = new URL(route.target);
  const parsed = new URL(suffix, base);
  const basePath = base.pathname.replace(/\/+$/, "");
  const suffixPath = parsed.pathname.startsWith("/") ? parsed.pathname : `/${parsed.pathname}`;
  parsed.pathname = `${basePath}${suffixPath}`;
  return parsed;
}

function fileEtag(stat) {
  return `"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
}

function normalizeEtag(value) {
  return String(value || "").trim().replace(/^W\//, "").replace(/^"|"$/g, "");
}

function clientHasFreshCopy(req, stat, etag) {
  const inm = String(req.headers["if-none-match"] || "");
  if (inm && inm.split(",").some((v) => normalizeEtag(v) === normalizeEtag(etag))) return true;
  const ims = req.headers["if-modified-since"];
  if (!ims) return false;
  const since = Date.parse(String(ims));
  return Number.isFinite(since) && Math.floor(stat.mtimeMs / 1000) <= Math.floor(since / 1000);
}

function serveFile(req, res, filePath, { cache = "no-store" } = {}) {
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("not found");
      return;
    }
    const type = MIME.get(path.extname(filePath).toLowerCase()) || "application/octet-stream";
    const etag = fileEtag(stat);
    const headers = {
      "Content-Type": type,
      "Content-Length": stat.size,
      "Cache-Control": cache,
      "ETag": etag,
      "Last-Modified": stat.mtime.toUTCString(),
    };
    if (clientHasFreshCopy(req, stat, etag)) {
      res.writeHead(304, {
        "Cache-Control": cache,
        "ETag": etag,
        "Last-Modified": stat.mtime.toUTCString(),
      });
      res.end();
      return;
    }
    res.writeHead(200, {
      ...headers,
    });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    fs.createReadStream(filePath).pipe(res);
  });
}

function jsString(value) {
  return JSON.stringify(String(value || ""));
}

function sendIndex(req, res, filePath, { lookOnly = false } = {}) {
  fs.readFile(filePath, "utf8", (err, html) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("not found");
      return;
    }
    const stackProxyRuntime = stackTokenProxy.enabled
      ? `window.__HOME_WEB_STACK_TOKEN_PROXY=true;window.__STACK_TOKEN=${jsString(STACK_TOKEN_PROXY_MARKER)};`
      : "window.__HOME_WEB_STACK_TOKEN_PROXY=false;";
    const haProxyRuntime = haTokenProxy.enabled
      ? `window.__HOME_WEB_HA_TOKEN_PROXY=true;window.__HOME_WEB_HA_TOKEN=${jsString(HA_TOKEN_PROXY_MARKER)};`
      : "window.__HOME_WEB_HA_TOKEN_PROXY=false;";
    const serve = req[SERVE_ADMITTED] === true;
    const den = DEN_LIVE_ENABLED
      ? denLiveRuntime({ bodyV2: DEN_BODY_V2 && denBodyIngress(req), virtual: DEN_VIRTUAL,
        coordinator: !serve || DEN_VIRTUAL, caption: DEN_CAPTION, pipeline: DEN_PIPELINE,
        householdFeedback: !lookOnly && (serve || (authState.enabled && sessionOk(req))), sofaBrightness: !!sofaCredential, installedControls, installedWrites }) + denLabelsRuntime()
      : "";
    const serveRuntime = serve
      ? `window.HomeServe=Object.freeze({active:true,bridgeManaged:${!!serveBridgeCredential && envEnabled("HOME_WEB_ENABLE_LEGACY_BRIDGE_PROXY")}});`
      : "";
    const runtime = `<script>window.__HOME_BUILD_VERSION=${jsString(BUILD_VERSION)};window.__HOME_BUILD_COMMIT=${jsString(BUILD_COMMIT)};window.__HOME_ASSET_VERSION=${jsString(BUILD_ASSET_VERSION)};window.HG_AGENT_ORIGIN=${jsString(PRIMARY_AGENT_ORIGIN)};${stackProxyRuntime}${haProxyRuntime}${den}${serveRuntime}${lookOnly ? lookOnlyRuntime() : ""}</script>`;
    const body = html.includes("</head>") ? html.replace("</head>", `${runtime}\n</head>`) : `${runtime}\n${html}`;
    const etag = `"index-${Buffer.byteLength(body).toString(16)}-${BUILD_ASSET_VERSION}"`;
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Length": Buffer.byteLength(body),
      "Cache-Control": "no-store",
      "ETag": etag,
      ...(serve ? { "Content-Security-Policy": "frame-ancestors 'none'" } : {}),
    });
    if (req.method === "HEAD") res.end();
    else res.end(body);
  });
}

function sendLegacyHomeQuarantine(req, res) {
  const body = Buffer.from(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Legacy Home UI quarantined</title>
<style>body{margin:0;background:#070909;color:#e9eeee;font:16px/1.55 system-ui,sans-serif}main{max-width:44rem;margin:12vh auto;padding:2rem}code{color:#b6d8cf}a{color:#83c8b8}</style></head>
<body><main><h1>Legacy Home web UI is quarantined</h1>
<p>The broad Home Assistant browser proxy is disabled by the Home Agent containment policy. Use the native Home Assistant app for device control or the dedicated Home Agent origin for governed memory.</p>
<p>An operator may temporarily enable <code>HOME_WEB_ENABLE_LEGACY_HA_PROXY=1</code> only for reviewed legacy access.</p></main></body></html>`, "utf8");
  res.writeHead(503, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(req.method === "HEAD" ? undefined : body);
}

// Re-verified against the sources on every request, so it is never cached.
function sendPrecompiledManifest(req, res) {
  const manifest = precompiledJsx.verifiedManifest();
  if (!manifest) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
    res.end("not found");
    return;
  }
  const body = Buffer.from(JSON.stringify(manifest), "utf8");
  res.writeHead(200, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": "no-store",
  });
  res.end(req.method === "HEAD" ? undefined : body);
}

function isApartmentMetadata(pathname) {
  return /\.(?:json|webmanifest)$/i.test(pathname);
}

function isApartmentHeavy(pathname) {
  return /\.(?:ply|spz|glb|wasm|jpg|jpeg|png|webp)$/i.test(pathname);
}

function appStaticCache(pathname, parsed) {
  if (pathname === "/index.html") return "no-store";
  if (pathname === "/home-service-worker.js") return STATIC_REVALIDATE_CACHE;
  if (pathname === "/site.webmanifest" || pathname.endsWith(".webmanifest")) return STATIC_REVALIDATE_CACHE;
  if (pathname.startsWith("/vendor/")) return STATIC_VERSIONED_CACHE;
  if (parsed.searchParams.has("v")) return STATIC_VERSIONED_CACHE;
  return STATIC_REVALIDATE_CACHE;
}

// Watchdog/liveness endpoint. Answered before auth so an external monitor can
// poll it on a locked-down (auth-required) gateway, and handled for both GET
// and HEAD. Logs at debug because the web-app watchdog hits it every ~5 min.
function handleHealthz(req, res) {
  console.debug(`[healthz] ${req.method} ${req.url}`);
  if (req.method === "HEAD") {
    res.writeHead(200, { "Cache-Control": "no-store" });
    res.end();
    return;
  }
  if (req.method !== "GET") {
    res.writeHead(405, { "Cache-Control": "no-store", Allow: "GET, HEAD" });
    res.end();
    return;
  }
  // Superset payload: the spec-required { status, commit, uptime } plus the
  // existing gatewayHealth() fields (routes, auth, stackTokenProxy) that the
  // readiness probe in run-web-gateway-stack-token-tests.js relies on. `commit`
  // is pinned to the asset version per spec, overriding gatewayHealth's
  // git-only commit.
  const body = {
    ...gatewayHealth(),
    status: "ok",
    commit: BUILD_ASSET_VERSION,
    uptime: process.uptime(),
  };
  sendJson(res, 200, body, { "Cache-Control": "no-store" });
}

function handleResetCache(req, res) {
  if (req.method === "HEAD") {
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end();
    return;
  }
  if (req.method !== "GET") {
    res.writeHead(405, { "Cache-Control": "no-store", Allow: "GET, HEAD" });
    res.end();
    return;
  }

  const freshTarget = `/?fresh=${encodeURIComponent(BUILD_ASSET_VERSION)}`;
  const body = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Resetting Home Cache</title>
  <style>
    :root { color-scheme: dark; }
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      background: #050606;
      color: #f4f7f8;
      font: 15px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    }
    main { width: min(30rem, calc(100vw - 3rem)); }
    p { color: #aeb8bd; }
    a { color: #9dccff; }
  </style>
</head>
<body>
  <main>
    <h1>resetting home cache</h1>
    <p id="status">clearing service worker and cached app assets...</p>
    <p><a href="${freshTarget}">open home</a></p>
  </main>
  <script>
    (async function () {
      const status = document.getElementById("status");
      try {
        if ("serviceWorker" in navigator && navigator.serviceWorker.getRegistrations) {
          const regs = await navigator.serviceWorker.getRegistrations();
          await Promise.all(regs.map((reg) => reg.unregister()));
        }
        if ("caches" in window && caches.keys) {
          const names = await caches.keys();
          await Promise.all(names
            .filter((name) => /^home-web-static-/.test(name))
            .map((name) => caches.delete(name)));
        }
        status.textContent = "cache cleared. loading the current build...";
      } catch (err) {
        status.textContent = "cache reset had a problem, trying a fresh load anyway...";
      }
      window.location.replace("${freshTarget}");
    })();
  </script>
</body>
</html>`;
  res.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function serveStatic(req, res, { lookOnly = false } = {}) {
  const parsed = new URL(req.url, "http://home.local");
  if (!lookOnly && parsed.pathname.startsWith("/assets/apartment/")) {
    const rel = parsed.pathname.slice("/assets/apartment/".length);
    const cache = isApartmentMetadata(parsed.pathname)
      ? APARTMENT_METADATA_CACHE
      : isApartmentHeavy(parsed.pathname)
        ? APARTMENT_HEAVY_CACHE
        : STATIC_REVALIDATE_CACHE;
    const configured = safeFile(APARTMENT_ASSETS_DIR, rel);
    if (configured && fs.existsSync(configured)) {
      serveFile(req, res, configured, { cache });
      return;
    }
    const fallback = safeFile(FALLBACK_APARTMENT_DIR, rel);
    if (fallback) {
      serveFile(req, res, fallback, { cache });
      return;
    }
  }

  if (parsed.pathname === "/home-agent") {
    res.writeHead(308, { Location: "/home-agent/", "Cache-Control": "no-store" });
    res.end();
    return;
  }
  const pathname = parsed.pathname === "/"
    ? "/index.html"
    : parsed.pathname === "/home-agent/"
      ? "/home-agent/index.html"
      : parsed.pathname;
  const filePath = safeFile(APP_DIR, pathname);
  if (!filePath) {
    res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("bad path");
    return;
  }
  if (pathname === "/index.html") {
    if (!legacyHaProxyEnabled && !req[SERVE_ADMITTED]) {
      sendLegacyHomeQuarantine(req, res);
      return;
    }
    sendIndex(req, res, filePath, { lookOnly });
    return;
  }
  if (pathname === "/precompiled/manifest.json") {
    sendPrecompiledManifest(req, res);
    return;
  }
  serveFile(req, res, filePath, { cache: appStaticCache(pathname, parsed) });
}

function nativeIngressError(status, code) {
  return Object.assign(new Error(code), { status, code });
}

function readNativeAgentBody(req) {
  const declared = req.headers["content-length"];
  if (declared !== undefined) {
    const text = String(declared);
    if (!/^(0|[1-9][0-9]*)$/.test(text)) {
      return Promise.reject(nativeIngressError(400, "native_body_length_invalid"));
    }
    if (Number(text) > NATIVE_AGENT_MAX_BODY_BYTES) {
      return Promise.reject(nativeIngressError(413, "native_body_too_large"));
    }
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    const wipe = () => {
      for (const chunk of chunks) chunk.fill(0);
      chunks.length = 0;
    };
    const cleanup = () => {
      clearTimeout(timer);
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("aborted", onAborted);
      req.off("error", onError);
    };
    const fail = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      req.pause();
      wipe();
      reject(error);
    };
    const onData = (chunk) => {
      size += chunk.length;
      if (size > NATIVE_AGENT_MAX_BODY_BYTES) {
        fail(nativeIngressError(413, "native_body_too_large"));
        return;
      }
      chunks.push(Buffer.from(chunk));
    };
    const onEnd = () => {
      if (settled) return;
      settled = true;
      cleanup();
      const body = Buffer.concat(chunks, size);
      wipe();
      resolve(body);
    };
    const onAborted = () => fail(nativeIngressError(400, "native_request_aborted"));
    const onError = () => fail(nativeIngressError(400, "native_request_invalid"));
    const timer = setTimeout(
      () => fail(nativeIngressError(408, "native_request_timeout")),
      NATIVE_AGENT_REQUEST_TIMEOUT_MS,
    );
    timer.unref();
    req.on("data", onData);
    req.on("end", onEnd);
    req.on("aborted", onAborted);
    req.on("error", onError);
  });
}

function rejectNativeIngress(req, res, error) {
  if (res.headersSent || res.destroyed) {
    res.destroy();
    return;
  }
  res.shouldKeepAlive = false;
  res.setHeader("Connection", "close");
  sendJson(res, error.status || 400, {
    ok: false,
    error: error.code || "native_request_invalid",
  });
  res.once("finish", () => {
    if (!req.destroyed) req.destroy();
  });
}

async function proxyNativeHttp(req, res, route, suffix, targetUrl) {
  let body;
  try {
    body = await readNativeAgentBody(req);
  } catch (error) {
    rejectNativeIngress(req, res, error);
    return;
  }
  const client = targetUrl.protocol === "https:" ? https : http;
  const headers = proxyHeaders(req.headers, route, suffix, req.method);
  headers["content-length"] = String(body.length);
  let bodyWiped = false;
  const wipeBody = () => {
    if (bodyWiped) return;
    bodyWiped = true;
    body.fill(0);
  };
  const upstream = client.request(targetUrl, {
    method: req.method,
    headers,
  }, (upstreamRes) => {
    const responseHeaders = { ...upstreamRes.headers };
    delete responseHeaders["content-security-policy"];
    delete responseHeaders["set-cookie"];
    delete responseHeaders.location;
    if ((upstreamRes.statusCode || 0) >= 300 && (upstreamRes.statusCode || 0) < 400) {
      upstreamRes.resume();
      sendJson(res, 502, { ok: false, error: "native_upstream_redirect_denied" });
      return;
    }
    res.writeHead(upstreamRes.statusCode || 502, responseHeaders);
    upstreamRes.pipe(res);
  });
  upstream.setTimeout(NATIVE_AGENT_REQUEST_TIMEOUT_MS, () => {
    upstream.destroy(new Error("native upstream timeout"));
  });
  upstream.once("finish", wipeBody);
  upstream.once("close", wipeBody);
  upstream.on("error", () => {
    wipeBody();
    if (res.headersSent || res.destroyed) {
      res.destroy();
      return;
    }
    sendJson(res, 502, { ok: false, error: "native_upstream_unavailable" });
  });
  upstream.end(body);
}

function handleLightingBrain(req, res, route) {
  const kind = lightingBrainRouteKind(req.method, routeSuffix(route, req.url));
  if (kind === "producer") {
    if (!hasBearer(req.headers)) {
      sendJson(res, 401, { ok: false, error: "lighting_brain_producer_token_required" });
      return;
    }
    proxyHttp(req, res, route);
    return;
  }
  if (!requireAuth(req, res)) return;
  if (kind === "override" && !hasLightingBrainCsrf(req.headers)) {
    sendJson(res, 403, { ok: false, error: "lighting_brain_csrf_required" });
    return;
  }
  proxyHttp(req, res, route);
}

function proxyHttp(req, res, route) {
  const suffix = routeSuffix(route, req.url);
  if (!route.allow(suffix, req.method)) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("proxy path not allowed");
    return;
  }

  const denKind = route.prefix === DEN_LIVE_PREFIX ? denLiveRouteKind(req.method, suffix) : null;
  const upstreamSuffix = denKind
    ? denLiveUpstreamSuffix(suffix, denKind, {
      bodyV2: DEN_BODY_V2, virtual: DEN_VIRTUAL, serve: req[SERVE_ADMITTED] === true,
    })
    : suffix;
  if (upstreamSuffix === null) {
    req.resume();
    sendCapabilityDisabled(res, "den_live_route");
    return;
  }
  const targetUrl = buildTargetUrl(route, upstreamSuffix);
  const nativeAgentRequest = route.prefix === "/api/agent" && isNativeAgentRoute(req.method, suffix);
  if (nativeAgentRequest) {
    void proxyNativeHttp(req, res, route, suffix, targetUrl);
    return;
  }
  const client = targetUrl.protocol === "https:" ? https : http;
  const radar = denKind === "radar-receipts";
  const sofa = denKind && suffix === DEN_SOFA_BRIGHTNESS;
  const installed = denKind && suffix === DEN_INSTALLED_CONTROL;
  const installedWrite = installed && req.method === "POST";
  if (installedWrite && !installedWrites) {
    req.resume();
    sendJson(res, 503, { ok: false, error: "installed_control_unconfigured" });
    return;
  }
  if (installed && !installedGatewayAllowed({
    authenticated: req[SERVE_ADMITTED] === true || (authState.enabled && sessionOk(req)),
    sameOrigin: labReadOriginAllowed(req), key: installedCredential, writes: installedWrites, method: req.method, target: targetUrl,
  })) {
    req.resume();
    sendJson(res, 403, { ok: false, error: "owner_control_unavailable" });
    return;
  }
  if (sofa && !sofaCredential) {
    req.resume();
    sendJson(res, 503, { ok: false, error: "sofa_control_unavailable" });
    return;
  }
  const upstreamHeaders = radar ? { Accept: "application/json" } : proxyHeaders(req.headers, route, suffix, req.method);
  if (sofa) upstreamHeaders["x-home-sofa-key"] = sofaCredential;
  if (installedWrite) upstreamHeaders["x-home-sofa-key"] = installedCredential;
  let receivedResponse = false;
  let responseTimer = null;
  const upstream = client.request(targetUrl, {
    method: req.method,
    headers: upstreamHeaders,
  }, (upstreamRes) => {
    receivedResponse = true;
    if (radar) {
      void readRadarResponse(upstreamRes).catch(() => null).then(payload => {
        clearTimeout(responseTimer);
        upstreamRes.destroy();
        if (res.destroyed || res.writableEnded) return;
        if (!radarReceiptAdmitted(req)) { sendUnauthorized(req, res); return; }
        sendJson(res, payload ? 200 : 503, payload ?? { ok: false, error: "radar_receipts_unavailable" },
          { "Cache-Control": "private, no-store", "Cross-Origin-Resource-Policy": "same-origin" });
      });
      return;
    }
    if (responseTimer) clearTimeout(responseTimer);
    if (denKind === "body") {
      const mime = String(upstreamRes.headers["content-type"] || "").split(";", 1)[0].trim().toLowerCase();
      if (upstreamRes.statusCode !== 200 || mime !== "text/event-stream"
          || upstreamRes.headers[DEN_LIVE_BODY_SCHEMA_HEADER] !== DEN_LIVE_BODY_SCHEMA) {
        upstreamRes.destroy();
        sendJson(res, 503, { ok: false, error: "den_body_unavailable" });
        return;
      }
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-store",
        "X-Accel-Buffering": "no",
        [DEN_LIVE_BODY_SCHEMA_HEADER]: DEN_LIVE_BODY_SCHEMA,
      });
      res.flushHeaders();
      upstreamRes.on("error", () => res.destroy());
      upstreamRes.pipe(res);
      return;
    }
    let headers = { ...upstreamRes.headers };
    delete headers["content-security-policy"];
    if (req[SERVE_ADMITTED]) {
      delete headers["set-cookie"];
      delete headers["www-authenticate"];
      delete headers["access-control-allow-origin"];
      delete headers["access-control-allow-credentials"];
      if (upstreamRes.statusCode >= 300 && upstreamRes.statusCode < 400 && headers.location &&
        !/^\/(?![\/\\])/.test(headers.location)) {
        upstreamRes.resume();
        sendJson(res, 502, { ok: false, error: "upstream_redirect_denied" });
        return;
      }
    }
    if (route.transformResponseHeaders) {
      headers = route.transformResponseHeaders(headers, suffix, upstreamRes) || headers;
    }
    if (route.prefix === "/proxy/frigate" && /^\/clips\/faces\//.test(suffix.split("?")[0])) {
      const ext = path.extname(targetUrl.pathname).toLowerCase();
      headers["content-type"] = MIME.get(ext) || headers["content-type"] || "application/octet-stream";
      headers["cache-control"] = headers["cache-control"] || "private, max-age=3600";
    }
    res.writeHead(upstreamRes.statusCode || 502, headers);
    upstreamRes.pipe(res);
  });

  upstream.on("error", (err) => {
    if (responseTimer) clearTimeout(responseTimer);
    if (res.headersSent || res.destroyed || res.writableEnded) return;
    if (radar) {
      sendJson(res, 503, { ok: false, error: "radar_receipts_unavailable" });
      return;
    }
    const timedOut = err?.code === "HOME_WEB_PROXY_RESPONSE_TIMEOUT";
    res.writeHead(timedOut ? 504 : 502, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(JSON.stringify({
      ok: false,
      error: timedOut ? "upstream response timeout" : err.message,
    }));
  });

  // A down optional sidecar must not monopolize one of the browser's small
  // HTTP/1.1 connection pool indefinitely. Limit the wait for response
  // headers, then clear the timer so healthy SSE/download responses may stay
  // open for as long as they need.
  const responseWaitMs = denKind ? denLiveResponseWaitMs(req.method, suffix, PROXY_RESPONSE_TIMEOUT_MS) : PROXY_RESPONSE_TIMEOUT_MS;
  responseTimer = setTimeout(() => {
    if (receivedResponse && !radar || upstream.destroyed) return;
    const err = new Error(`upstream response timeout after ${responseWaitMs} ms`);
    err.code = "HOME_WEB_PROXY_RESPONSE_TIMEOUT";
    upstream.destroy(err);
  }, responseWaitMs);
  responseTimer.unref?.();

  res.on("close", () => {
    if (responseTimer) clearTimeout(responseTimer);
    if (!res.writableEnded && !upstream.destroyed) upstream.destroy();
  });

  req.pipe(upstream);
}

// Browser-to-server websocket frames are always masked. Parse exactly one
// frame from the front of `buffer`; null means more bytes are needed.
const HA_AUTH_FRAME_MAX = 16 * 1024;
function parseMaskedFrame(buffer) {
  if (buffer.length < 2) return null;
  const masked = (buffer[1] & 0x80) !== 0;
  let length = buffer[1] & 0x7f;
  let offset = 2;
  if (length === 126) {
    if (buffer.length < 4) return null;
    length = buffer.readUInt16BE(2);
    offset = 4;
  } else if (length === 127) {
    if (buffer.length < 10) return null;
    const big = buffer.readBigUInt64BE(2);
    if (big > BigInt(HA_AUTH_FRAME_MAX)) return { error: "too_large" };
    length = Number(big);
    offset = 10;
  }
  if (length > HA_AUTH_FRAME_MAX) return { error: "too_large" };
  if (!masked) return { error: "unmasked" };
  if (buffer.length < offset + 4 + length) return null;
  const mask = buffer.subarray(offset, offset + 4);
  const payload = Buffer.alloc(length);
  for (let i = 0; i < length; i += 1) payload[i] = buffer[offset + 4 + i] ^ mask[i % 4];
  return { fin: (buffer[0] & 0x80) !== 0, rsv: buffer[0] & 0x70, opcode: buffer[0] & 0x0f, payload, size: offset + 4 + length };
}

function encodeMaskedTextFrame(payload) {
  const length = payload.length;
  let header;
  if (length < 126) {
    header = Buffer.from([0x81, 0x80 | length]);
  } else if (length < 65536) {
    header = Buffer.from([0x81, 0x80 | 126, length >> 8, length & 0xff]);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  const mask = crypto.randomBytes(4);
  const body = Buffer.alloc(length);
  for (let i = 0; i < length; i += 1) body[i] = payload[i] ^ mask[i % 4];
  return Buffer.concat([header, mask, body]);
}

// Replace the token in HA's websocket auth message ({type:"auth"}), which is
// always the browser's first frame. Everything after it is piped unchanged.
function rewriteHaAuthFrame(frame) {
  if (!frame.fin || frame.rsv !== 0 || frame.opcode !== 1) return null;
  let message;
  try { message = JSON.parse(frame.payload.toString("utf8")); } catch { return null; }
  if (!message || typeof message !== "object" || message.type !== "auth") return null;
  return encodeMaskedTextFrame(Buffer.from(JSON.stringify({ ...message, access_token: haTokenProxy.token }), "utf8"));
}

function pipeWithHaAuth(socket, upstream, head) {
  let pending = head?.length ? Buffer.from(head) : Buffer.alloc(0);
  const fail = () => { socket.destroy(); upstream.destroy(); };
  const onData = (chunk) => {
    pending = Buffer.concat([pending, chunk]);
    const frame = parseMaskedFrame(pending);
    if (frame === null) {
      if (pending.length > HA_AUTH_FRAME_MAX + 14) fail();
      return;
    }
    if (frame.error) { fail(); return; }
    socket.off("data", onData);
    const rewritten = rewriteHaAuthFrame(frame);
    upstream.write(rewritten || pending.subarray(0, frame.size));
    const rest = pending.subarray(frame.size);
    if (rest.length) upstream.write(rest);
    pending = null;
    socket.pipe(upstream);
  };
  socket.on("data", onData);
  if (pending.length) onData(Buffer.alloc(0));
}

function proxyUpgrade(req, socket, head, route) {
  if (!route.ws) {
    socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
    socket.destroy();
    return;
  }
  const suffix = routeSuffix(route, req.url);
  if (!route.allow(suffix, req.method)) {
    socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
    socket.destroy();
    return;
  }
  const targetUrl = buildTargetUrl(route, suffix);
  if (req[SERVE_ADMITTED] && route.prefix === "/proxy/bridge" && suffix.split("?", 1)[0] === "/s2s") {
    targetUrl.searchParams.delete("token");
    if (serveBridgeCredential) targetUrl.searchParams.set("token", serveBridgeCredential);
  }
  if (targetUrl.protocol === "https:") {
    socket.write("HTTP/1.1 501 Not Implemented\r\n\r\nTLS websocket upstreams are not supported by this gateway");
    socket.destroy();
    return;
  }

  let connected = false;
  const upstream = net.connect(targetUrl.port || 80, targetUrl.hostname, () => {
    connected = true;
    const headers = proxyHeaders(req.headers, route, suffix, req.method);
    let request = `${req.method} ${targetUrl.pathname}${targetUrl.search} HTTP/${req.httpVersion}\r\n`;
    for (const [key, value] of Object.entries(headers)) {
      if (Array.isArray(value)) {
        for (const item of value) request += `${key}: ${item}\r\n`;
      } else if (value != null) {
        request += `${key}: ${value}\r\n`;
      }
    }
    request += "\r\n";
    upstream.write(request);
    upstream.pipe(socket);
    if (route.prefix === "/proxy/ha" && haTokenProxy.enabled) {
      pipeWithHaAuth(socket, upstream, head);
      return;
    }
    if (head?.length) upstream.write(head);
    socket.pipe(upstream);
  });
  socket.once("close", () => upstream.destroy());
  upstream.once("close", () => { if (!socket.destroyed) socket.end(); });
  upstream.on("error", () => {
    if (connected || socket.destroyed) socket.destroy();
    else socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
  });
}

function checkConfig() {
  const summary = {
    service: "home-web-gateway",
    version: BUILD_VERSION,
    commit: BUILD_COMMIT,
    host: HOST,
    port: PORT,
    appDir: APP_DIR,
    apartmentAssetsDir: APARTMENT_ASSETS_DIR,
    authEnabled: authState.enabled,
    authSource: authState.source,
    authRequired: AUTH_REQUIRED,
    authFile: AUTH_FILE,
    stackTokenProxyEnabled: stackTokenProxy.enabled,
    stackTokenProxySource: stackTokenProxy.source,
    haTokenProxyEnabled: haTokenProxy.enabled,
    haTokenProxySource: haTokenProxy.source,
    homeLocation: homeLocator.enabled,
    agentOriginBoundary: {
      configured: agentOriginBoundary.configured,
      valid: agentOriginBoundary.valid,
      origins: agentOriginBoundary.origins,
    },
    nativeAgentOriginBoundary: {
      configured: nativeAgentOriginBoundary.configured,
      valid: nativeAgentOriginBoundary.valid,
      origins: nativeAgentOriginBoundary.origins,
    },
    routes: routeSummary(),
  };
  console.log(JSON.stringify(summary, null, 2));
  return agentOriginBoundary.valid && (!SERVE_ORIGIN_CONFIG || !!SERVE_ORIGIN);
}

const contentPackHandler = createContentPackHandler({ contentPacksDir: CONTENT_PACKS_DIR, authenticate: browserAdmitted });
const lightingLayerHandler = createLightingLayerHandler({ contentPacksDir: CONTENT_PACKS_DIR, authenticate: browserAdmitted });
const equipmentRegistrationHandler = createEquipmentRegistrationGateway({
  env: { ...process.env, HOME_CONTENT_PACKS_DIR: CONTENT_PACKS_DIR }, authenticate: browserAdmitted, readOnly: true,
});

// Explicit, server-only Victoria read configuration. Never inherit the stack
// or record/admin token. Pin the CA at startup; reread only the bounded private
// read grant so a reviewed credential rotation does not enter renderer assets.
function readLabConfigFile(filename, maximum, secret = false) {
  if (!path.isAbsolute(filename || "")) throw new Error("lab_file_unavailable");
  let cursor = path.parse(filename).root;
  for (const part of filename.slice(cursor.length).split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, part);
    if (fs.lstatSync(cursor).isSymbolicLink()) throw new Error("lab_file_unavailable");
  }
  const fd = fs.openSync(filename, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const before = fs.fstatSync(fd);
    if (!before.isFile() || before.nlink !== 1 || before.size < 1 || before.size > maximum
      || process.platform !== "win32" && ((before.mode & (secret ? 0o077 : 0o022)) !== 0
        || before.uid !== process.getuid() && (secret || before.uid !== 0))) throw new Error("lab_file_unavailable");
    const bytes = Buffer.alloc(before.size);
    let offset = 0;
    while (offset < bytes.length) {
      const read = fs.readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (!read) throw new Error("lab_file_unavailable");
      offset += read;
    }
    const after = fs.fstatSync(fd);
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs || after.nlink !== 1)
      throw new Error("lab_file_unavailable");
    return bytes;
  } finally { fs.closeSync(fd); }
}
let denLabCa = null;
try { denLabCa = readLabConfigFile(process.env.HOME_WEB_DEN_LAB_CA_FILE, 65536); } catch { /* Missing configuration refuses at the route. */ }
const perceptionLabReadHandler = createPerceptionLabReadHandler({
  origin: process.env.HOME_WEB_DEN_LAB_ORIGIN, ca: denLabCa,
  credential: () => readLabConfigFile(process.env.HOME_WEB_DEN_LAB_READ_TOKEN_FILE, 1024, true).toString("utf8").trim(),
  authenticate: browserAdmitted, timeoutMs: 5000, maxConcurrent: 4,
});
function labReadOriginAllowed(req) {
  if (["same-site", "cross-site"].includes(req.headers["sec-fetch-site"])) return false;
  if (!req.headers.origin) return true;
  try {
    const origin = new URL(req.headers.origin);
    return ["http:", "https:"].includes(origin.protocol) && origin.origin === req.headers.origin
      && origin.host === String(req.headers.host || "").toLowerCase();
  } catch { return false; }
}

// The look-only view (look-only.mjs): a tailnet device with no session, reading the den's live view. Its handlers
// are the same read-only routes, admitting a request only while it's look-only and on the list.
// The session check, once per request: a wrong password is a slow hash, and look-only asks more than once.
const SESSION_OK = Symbol("homeWebSessionOk");
function sessionOk(req) {
  if (!(SESSION_OK in req)) req[SESSION_OK] = hasValidAuth(req).ok;
  return req[SESSION_OK];
}
function isLookOnlyDevice(req) {
  return LOOK_ONLY_ENABLED && lookOnlyClient(req) !== null && !sessionOk(req);
}
const lookOnlyAllowed = req => isLookOnlyDevice(req) && lookOnlyKind(req.method, req.url) !== null;
const lookOnlyStreams = new Map();
let lookOnlyStreamsOpen = 0;
// Serves a code file that holds private data through its redaction, or not at all.
function sendRedacted(req, res, pathname, redact) {
  const filePath = safeFile(APP_DIR, pathname);
  fs.readFile(filePath || "", "utf8", (err, text) => {
    const body = err ? null : redact(text);
    if (body === null) { sendJson(res, 503, { ok: false, error: "look_only_redaction_unavailable" }); return; }
    const bytes = Buffer.from(body, "utf8");
    res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8", "Content-Length": bytes.length, "Cache-Control": "no-store" });
    res.end(req.method === "HEAD" ? undefined : bytes);
  });
}
const lookOnlyPackHandler = createContentPackHandler({ contentPacksDir: CONTENT_PACKS_DIR, authenticate: lookOnlyAllowed,
  indexFilter: lookOnlyPackIndex });
const lookOnlyLightingHandler = createLightingLayerHandler({ contentPacksDir: CONTENT_PACKS_DIR, authenticate: lookOnlyAllowed });
const lookOnlyRegistrationHandler = createEquipmentRegistrationGateway({
  env: { ...process.env, HOME_CONTENT_PACKS_DIR: CONTENT_PACKS_DIR }, authenticate: lookOnlyAllowed, readOnly: true,
});
async function handleLookOnly(req, res, kind) {
  if (hasBody(req)) { req.resume(); sendJson(res, 400, { ok: false, error: "unexpected_body" }); return; }
  const pathname = new URL(req.url, "http://home.local").pathname;
  if (kind === "static" && REDACTED.has(pathname)) { sendRedacted(req, res, pathname, REDACTED.get(pathname)); return; }
  if (kind === "index" || kind === "static") { serveStatic(req, res, { lookOnly: true }); return; }
  if (kind === "pack-index" || kind === "pack") {
    if (!lookOnlyLightingHandler(req, res)) lookOnlyPackHandler(req, res);
    return;
  }
  if (kind === "registration") {
    if (!(await lookOnlyRegistrationHandler(req, res))) sendUnauthorized(req, res);
    return;
  }
  const route = findRoute(pathname);
  if (route && kind === "den-live" && pathname.endsWith("/stream")) {
    const device = lookOnlyClient(req), mine = lookOnlyStreams.get(device) || 0;
    if (mine >= LOOK_ONLY_STREAMS_PER_DEVICE || lookOnlyStreamsOpen >= LOOK_ONLY_STREAMS) {
      sendJson(res, 429, { ok: false, error: "look_only_stream_limit" }, { "Retry-After": "5" }); return;
    }
    lookOnlyStreams.set(device, mine + 1);
    lookOnlyStreamsOpen += 1;
    res.once("close", () => {
      lookOnlyStreamsOpen -= 1;
      const left = (lookOnlyStreams.get(device) || 1) - 1;
      if (left > 0) lookOnlyStreams.set(device, left); else lookOnlyStreams.delete(device);
    });
  }
  if (route && (kind === "den-live" || kind === "lighting-brain")) { proxyHttp(req, res, route); return; }
  if (kind === "den-live") { sendCapabilityDisabled(res, "den_live"); return; }
  sendUnauthorized(req, res);
}

if (process.argv.includes("--check")) {
  process.exit(checkConfig() ? 0 : 1);
}

const server = http.createServer({
  headersTimeout: GATEWAY_HEADER_TIMEOUT_MS,
  requestTimeout: GATEWAY_REQUEST_TIMEOUT_MS,
  keepAliveTimeout: 5_000,
  connectionsCheckingInterval: 1_000,
  maxHeaderSize: 16 * 1024,
  requireHostHeader: true,
}, async (req, res) => {
  const serve = SERVE_ORIGIN_CONFIG ? serveHomeAdmission(req, SERVE_ORIGIN) : null;
  if (serve === false) {
    req.resume();
    sendJson(res, 403, { ok: false, error: "serve_request_denied" });
    return;
  }
  req[SERVE_ADMITTED] = serve === true;
  const parsed = new URL(req.url, "http://home.local");
  const agentContext = classifyAgentOrigin(req.headers, agentOriginBoundary);
  const nativeAgentContext = classifyAgentOrigin(req.headers, nativeAgentOriginBoundary);
  const route = findRoute(parsed.pathname);
  const nativeAgentRequest = route?.prefix === "/api/agent" &&
    isNativeAgentRoute(req.method, routeSuffix(route, req.url));

  if (nativeAgentContext.agentHost) {
    if (!nativeAgentContext.originAllowed) {
      sendJson(res, 403, { ok: false, error: "native_agent_origin_mismatch" });
      return;
    }
    if (parsed.pathname === "/native-oauth-client" && !parsed.search) {
      sendNativeOauthClientMetadata(req, res);
      return;
    }
    if (nativeAgentRequest) {
      proxyHttp(req, res, route);
      return;
    }
    sendJson(res, 404, { ok: false, error: "native_agent_origin_route_denied" });
    return;
  }

  if (nativeAgentRequest) {
    sendJson(res, 404, { ok: false, error: "native_agent_origin_required" });
    return;
  }

  if (agentContext.agentHost) {
    if (!agentContext.originAllowed) {
      sendJson(res, 403, { ok: false, error: "agent_origin_mismatch" });
      return;
    }
    if (parsed.pathname === "/home-agent/" || parsed.pathname.startsWith("/home-agent/")) {
      serveStatic(req, res);
      return;
    }
    if (route?.prefix === "/api/agent") {
      proxyHttp(req, res, route);
      return;
    }
    sendJson(res, 404, { ok: false, error: "agent_origin_route_denied" });
    return;
  }

  if (
    parsed.pathname === "/native-oauth-client" ||
    parsed.pathname === "/home-agent" || parsed.pathname.startsWith("/home-agent/") ||
    route?.prefix === "/api/agent"
  ) {
    sendJson(res, 404, { ok: false, error: "agent_origin_required" });
    return;
  }

  if (parsed.pathname === "/healthz") {
    handleHealthz(req, res);
    return;
  }
  if (parsed.pathname === "/reset-cache") {
    handleResetCache(req, res);
    return;
  }
  if (parsed.pathname === "/auth" || parsed.pathname.startsWith("/auth/")) {
    await handleAuthRoute(req, res, parsed);
    return;
  }
  if (parsed.pathname === DEN_LIVE_BODY_PATH) {
    if (req.method !== "GET" || req.url !== DEN_LIVE_BODY_PATH) {
      req.resume();
      sendJson(res, 404, { ok: false, error: "route_not_found" });
    } else if (!denBodyIngress(req)) {
      req.resume();
      sendJson(res, 403, { ok: false, error: "tailnet_required" });
    } else if (!DEN_BODY_V2) {
      req.resume();
      sendCapabilityDisabled(res, "den_live_body");
    } else if (hasBody(req)) {
      req.resume();
      sendJson(res, 400, { ok: false, error: "unexpected_body" });
    } else {
      proxyHttp(req, res, route);
    }
    return;
  }
  // A look-only device reading a listed path. Anything else it asks falls through to the rules below, unchanged.
  const lookOnlyRead = isLookOnlyDevice(req) ? lookOnlyKind(req.method, req.url) : null;
  if (lookOnlyRead) {
    await handleLookOnly(req, res, lookOnlyRead);
    return;
  }

  if (parsed.pathname === SERVE_LIGHTING_PREFIX || parsed.pathname.startsWith(SERVE_LIGHTING_PREFIX + "/")) {
    await serveLightingRelay(req, res, serve === true);
    return;
  }

  if (parsed.pathname === DEN_OPS_PREFIX || parsed.pathname.startsWith(DEN_OPS_PREFIX + "/")) {
    await handleDenOps(req, res, {
      pathname: parsed.pathname,
      tokens: denOpsTokens,
      store: denOpsStore,
      sessionOk: requireAuth,
      sendJson,
    });
    return;
  }
  if (route?.prefix === LIGHTING_BRAIN_PREFIX) {
    handleLightingBrain(req, res, route);
    return;
  }

  if (!requireAuth(req, res)) return;
  if (parsed.pathname === DEN_RADAR_RECEIPTS_PATH && !radarReceiptAdmitted(req)) {
    sendUnauthorized(req, res);
    return;
  }
  if ((parsed.pathname === PERCEPTION_LAB_PREFIX || parsed.pathname.startsWith(PERCEPTION_LAB_PREFIX + "/")
      || parsed.pathname === DEN_RADAR_RECEIPTS_PATH)
    && !labReadOriginAllowed(req)) {
    sendJson(res, 403, { error: { code: "lab_origin_denied" } }); return;
  }
  if (perceptionLabReadHandler(req, res)) return;
  if (lightingLayerHandler(req, res) || contentPackHandler(req, res)) return;
  if (await equipmentRegistrationHandler(req, res)) return;
  if (parsed.pathname === "/api/home/location") {
    await handleHomeLocation(req, res);
    return;
  }
  const disabledRoute = findDisabledRoute(parsed.pathname);
  if (disabledRoute) {
    sendCapabilityDisabled(res, disabledRoute.prefix === DEN_LIVE_PREFIX ? "den_live" : `legacy_proxy:${disabledRoute.prefix.slice("/proxy/".length)}`);
    return;
  }
  if (route?.prefix === DEN_LIVE_PREFIX) {
    const suffix = req.url.slice(DEN_LIVE_PREFIX.length);
    if (denFeedbackPath(suffix) && !req[SERVE_ADMITTED] && !(authState.enabled && sessionOk(req))) {
      req.resume();
      sendJson(res, 403, { ok: false, error: "den_feedback_session_required" });
      return;
    }
    const kind = req.url.startsWith(DEN_LIVE_PREFIX + "/") ? denLiveRouteKind(req.method, suffix) : null;
    const problem = !kind ? [403, "den_live_path_not_allowed"]
      : req.method === "GET" && hasBody(req) ? [400, "unexpected_body"]
      : kind === "labels" ? denLabelsSaveProblem(req.headers) : null;
    const refusal = kind === "coordinator-write" ? denLiveWriteRefusal(req.method, suffix, req.headers) : null;
    if (problem || refusal) {
      req.resume();
      sendJson(res, problem?.[0] ?? refusal.status, { ok: false, error: problem?.[1] ?? refusal.error });
      return;
    }
  }
  if (route) proxyHttp(req, res, route);
  else serveStatic(req, res);
});

server.maxHeadersCount = 64;
server.maxRequestsPerSocket = 100;
server.setTimeout(GATEWAY_REQUEST_TIMEOUT_MS);

server.on("upgrade", (req, socket, head) => {
  // HTTP relinquishes upgraded sockets. A client reset must retire this
  // connection, rather than emit an unhandled error and terminate Home.
  socket.on("error", () => socket.destroy());
  const serve = SERVE_ORIGIN_CONFIG ? serveHomeAdmission(req, SERVE_ORIGIN, { upgrade: true }) : null;
  if (serve === false) {
    socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
    return;
  }
  req[SERVE_ADMITTED] = serve === true;
  const browserAgentUpgrade = classifyAgentOrigin(req.headers, agentOriginBoundary);
  const nativeAgentUpgrade = classifyAgentOrigin(req.headers, nativeAgentOriginBoundary);
  if (browserAgentUpgrade.agentHost || nativeAgentUpgrade.agentHost) {
    socket.write("HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain; charset=utf-8\r\n\r\ndedicated Agent origins do not permit websocket upgrades");
    socket.destroy();
    return;
  }
  if (!browserAdmitted(req)) {
    socket.write(`HTTP/1.1 401 Unauthorized\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nauthentication required`);
    socket.destroy();
    return;
  }
  const parsed = new URL(req.url, "http://home.local");
  const route = findRoute(parsed.pathname);
  if (!route) {
    const disabledRoute = findDisabledRoute(parsed.pathname);
    socket.write(disabledRoute
      ? "HTTP/1.1 404 Not Found\r\nContent-Type: text/plain; charset=utf-8\r\n\r\ncapability_disabled"
      : "HTTP/1.1 404 Not Found\r\n\r\n");
    socket.destroy();
    return;
  }
  proxyUpgrade(req, socket, head, route);
});

// Tailscale Serve terminates TLS and prepends a PROXY v1 line on this dedicated loopback port.
if (validServePort) {
  proxyProtocolListener(server, { required: true }).listen(SERVE_PORT, "127.0.0.1", () => {
    const mode = SERVE_ORIGIN ? "; full Home" : LOOK_ONLY_ENABLED ? "; look-only on" : "";
    console.log(`Serve listener (PROXY line required) on 127.0.0.1:${SERVE_PORT}${mode}`);
  });
} else if (lookOnlyEnabled(process.env)) {
  console.warn("Look-only stays off: it needs HOME_WEB_SERVE_PORT, the port Tailscale Serve forwards to with --proxy-protocol=1.");
}

// Tailscale Serve may prepend a PROXY protocol line naming the tailnet client.
proxyProtocolListener(server).listen(PORT, HOST, () => {
  console.log(`Home web gateway listening on http://${HOST}:${PORT}`);
  console.log("Use Tailscale Serve to expose this privately to your tailnet.");
  try { console.log(`App shell: ${precompiledJsx.describe()}.`); } catch (err) { console.warn(`App shell: precompiled JSX check failed - ${err.message}`); }
});
