import assert from "node:assert/strict";
import test from "node:test";
import {
  DEN_INSTALLED_CONTROL, DEN_LIVE_PREFIX, denLiveHeaders, denLiveRouteKind, denLiveRuntime,
  denLiveUpstreamSuffix, denLiveWriteRefusal, installedGatewayAllowed,
} from "../web-gateway/den-live-route.mjs";
import { lookOnlyKind } from "../web-gateway/look-only.mjs";

const target = new URL("http://127.0.0.1:8111/api/den-live" + DEN_INSTALLED_CONTROL);
const admitted = { authenticated: true, sameOrigin: true, key: "fake-boundary", method: "POST", writes: true, target };

test("the installed manual path requires a signed-in owner session, permitted origin, and scoped gateway credential", () => {
  assert.equal(installedGatewayAllowed(admitted), true);
  assert.equal(installedGatewayAllowed({ ...admitted, writes: false, method: "GET" }), true);
  for (const changed of [
    { authenticated: false }, { sameOrigin: false }, { key: "" }, { writes: false }, { method: "PUT" },
    { target: new URL("https://fake.invalid") }, { target: new URL("http://user@127.0.0.1/") },
  ]) {
    assert.equal(installedGatewayAllowed({ ...admitted, ...changed }), false);
  }
});

test("only installed GET/POST are recognized; look-only, query variants and arbitrary subroutes are refused", () => {
  assert.equal(denLiveRouteKind("GET", DEN_INSTALLED_CONTROL), "installed-read");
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
  assert.ok(denLiveRuntime({ installedControls: true, installedWrites: true }).includes(DEN_LIVE_PREFIX + DEN_INSTALLED_CONTROL));
});
