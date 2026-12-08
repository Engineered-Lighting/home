import assert from "node:assert/strict";
import test from "node:test";
import {
  DEN_INSTALLED_CONTROL, DEN_LIVE_PREFIX, DEN_SOFA_BRIGHTNESS, denLiveHeaders, denLiveResponseWaitMs, denLiveRouteKind, denLiveRuntime,
  denLiveUpstreamSuffix, denLiveWriteRefusal, installedGatewayAllowed,
} from "../web-gateway/den-live-route.mjs";
import { lookOnlyKind } from "../web-gateway/look-only.mjs";

const target = new URL("http://127.0.0.1:8111/api/den-live" + DEN_INSTALLED_CONTROL);
const admitted = { authenticated: true, sameOrigin: true, key: "fake-boundary", method: "POST", writes: true, target };

test("only the existing measured lighting POSTs get time for a physical receipt", () => {
  for (const suffix of [DEN_INSTALLED_CONTROL, DEN_SOFA_BRIGHTNESS]) {
    assert.equal(denLiveResponseWaitMs("POST", suffix, 5_000), 55_000);
    assert.equal(denLiveResponseWaitMs("GET", suffix, 5_000), 5_000);
    assert.equal(denLiveResponseWaitMs("POST", suffix + "/", 5_000), 5_000);
  }
  assert.equal(denLiveResponseWaitMs("POST", "/v1/homes/den/coordinator/hue-sockets", 5_000), 5_000);
});

test("installed control stays on the admitted household origin and local producer, with a scoped key for writes", () => {
  assert.equal(installedGatewayAllowed(admitted), true);
  const read = { ...admitted, key: "", writes: false, method: "GET" };
  assert.equal(installedGatewayAllowed(read), true);
  for (const changed of [
    { authenticated: false }, { sameOrigin: false },
    { target: new URL("https://fake.invalid") }, { target: new URL("http://user@127.0.0.1/") }, { target: new URL("ftp://127.0.0.1/") },
  ]) {
    assert.equal(installedGatewayAllowed({ ...admitted, ...changed }), false);
    assert.equal(installedGatewayAllowed({ ...read, ...changed }), false);
  }
  for (const changed of [
    { key: "" }, { writes: false }, { method: "PUT" },
  ]) {
    assert.equal(installedGatewayAllowed({ ...admitted, ...changed }), false);
  }
});

test("only installed GET/POST are recognized; look-only, query variants and arbitrary subroutes are refused", () => {
  assert.equal(denLiveRouteKind("GET", DEN_INSTALLED_CONTROL), "private-feedback");
  assert.equal(denLiveRouteKind("POST", DEN_INSTALLED_CONTROL), "coordinator-write");
  for (const suffix of [DEN_INSTALLED_CONTROL + "/approve", DEN_INSTALLED_CONTROL + "?key=1", DEN_INSTALLED_CONTROL + "/"]) {
    assert.equal(denLiveRouteKind("POST", suffix), null);
  }
  assert.equal(lookOnlyKind("GET", DEN_LIVE_PREFIX + DEN_INSTALLED_CONTROL), null);
  assert.equal(lookOnlyKind("POST", DEN_LIVE_PREFIX + DEN_INSTALLED_CONTROL), null);
});

test("owner writes keep the normal CSRF/body limits and strip all caller credentials and forwarding headers", () => {
  const headers = { "x-home-den-live-csrf": "1", "content-type": "application/json", "content-length": "160" };
  assert.equal(denLiveWriteRefusal("POST", DEN_INSTALLED_CONTROL, headers), null);
  assert.equal(denLiveWriteRefusal("POST", DEN_INSTALLED_CONTROL, { ...headers, "x-home-den-live-csrf": "" }).status, 403);
  assert.equal(denLiveWriteRefusal("POST", DEN_INSTALLED_CONTROL, { ...headers, "content-length": "8193" }).status, 413);
  const forwarded = denLiveHeaders({ ...headers, "x-home-sofa-key": "fake-client",
    authorization: "synthetic", cookie: "session=test", origin: "https://example.invalid" }, target, "POST");
  assert.deepEqual(Object.keys(forwarded).sort(), ["content-length", "content-type", "host"]);
});

test("the explicit endpoint keeps its receiver path while the virtual manual and automation paths keep their rules", () => {
  for (const virtual of [true, false]) {
    assert.equal(denLiveUpstreamSuffix(DEN_INSTALLED_CONTROL, "coordinator-write", { virtual, serve: true }), DEN_INSTALLED_CONTROL);
  }
  assert.equal(denLiveUpstreamSuffix("/v1/homes/den/coordinator/manual", "coordinator-write", { virtual: false, serve: false }), null);
  assert.equal(denLiveUpstreamSuffix("/v1/homes/den/coordinator/manual", "coordinator-write", { virtual: true, serve: true }), "/v1/homes/den/coordinator/virtual/manual");
  assert.equal(denLiveRuntime().includes("installedControl"), false);
  assert.equal(denLiveRuntime({ installedControls: true, installedWrites: true }).includes("installedControl"), false);
  const runtime = denLiveRuntime({ householdFeedback: true, installedControls: true, installedWrites: true });
  assert.ok(runtime.includes(DEN_LIVE_PREFIX + DEN_INSTALLED_CONTROL));
  assert.ok(runtime.includes('"installedWrites":true'));
});
