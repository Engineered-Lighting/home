import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import http from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { DEN_RADAR_RECEIPTS_PATH as route, denLiveRouteKind } from "../web-gateway/den-live-route.mjs";
import { lookOnlyKind } from "../web-gateway/look-only.mjs";
import { publicRadarReceipts } from "../web-gateway/radar-receipts.mjs";

const epoch = "a".repeat(32);
const value = { schema: "den-radar-receipts-1", state: "ready", epoch, cursor: 1, server_unix_s: 1795383101,
  receipts: [{ seq: 1, received_unix_s: 1795383100.123456 }] };

test("only the authenticated exact GET and source receipt clock are admitted", () => {
  assert.equal(denLiveRouteKind("GET", route.replace("/api/den-live", "")), "radar-receipts");
  assert.equal(lookOnlyKind("GET", route), null);
  assert.deepEqual(publicRadarReceipts({ ...value, private: {}, receipts: [{ ...value.receipts[0], xyz: [1, 2, 3] }] }), value);
  for (const override of [{epoch:""}, {cursor:-1}, {receipts:[{seq:2, received_unix_s:0}]}, {state:"off"},
    {receipts:[{seq:1}]}, {receipts:[...value.receipts,...value.receipts]}, {server_unix_s:undefined}])
    assert.equal(publicRadarReceipts({...value,...override}), null);
});

test("mounted read strips foreign headers and private payload, rejects unadmitted clients and malformed source", {timeout:35000}, async t => {
  let packet = value;
  const reads = [];
  const upstream = http.createServer((req,res) => {
    reads.push({url:req.url,headers:req.headers});
    res.writeHead(200, {"Content-Type":"application/json","Set-Cookie":"upstream=forbidden"});
    res.end(JSON.stringify(packet));
  });
  const listen = async server => { server.listen(0,"127.0.0.1"); await once(server,"listening"); return server.address().port; };
  const upstreamPort = await listen(upstream);
  t.after(() => {upstream.closeAllConnections();upstream.close();});
  const reservation=http.createServer();
  const port=await listen(reservation);
  await new Promise(resolve=>reservation.close(resolve));
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith("HOME_WEB_")));
  const child=spawn(process.execPath,["web-gateway/server.mjs"],{
    cwd:fileURLToPath(new URL("../",import.meta.url)),windowsHide:true,stdio:"ignore",env:{
      ...env,NODE_ENV:"test",HOME_WEB_HOST:"127.0.0.1",HOME_WEB_PORT:String(port),HOME_WEB_AUTH_REQUIRED:"1",
      HOME_WEB_BASIC_AUTH:"fixture-owner:fixture-password",HOME_WEB_DEN_LIVE:"1",
      HOME_WEB_DEN_LIVE_TARGET:`http://127.0.0.1:${upstreamPort}/api/den-live`
    }});
  t.after(async()=>{if(child.exitCode===null){const exit=once(child,"exit");child.kill();await exit;}});
  const base="http://127.0.0.1:"+port;
  for(let i=0;i<80;i++){
    try{if((await fetch(base+"/healthz")).ok)break;}catch{}
    await delay(75);
  }
  const headers={Authorization:"Basic "+Buffer.from("fixture-owner:fixture-password").toString("base64"),Cookie:"private=private"};
  for(const [suffix,opts,status] of [["",{},401],["?x=1",{headers},403],["?",{headers},403],
    ["",{method:"POST",headers},403],["",{method:"HEAD",headers},403],["",{headers:{...headers,Origin:"https://foreign.fixture"}},403]]){
    // fetch serializes an empty query as no query; use the request API for that byte-level case.
    const code=await new Promise((resolve,reject)=>{
      const req=http.request({hostname:"127.0.0.1",port,path:route+suffix,...opts}, res=>{res.resume();res.on("end",()=>resolve(res.statusCode));});
      req.once("error",reject);req.end();
    });
    assert.equal(code,status);
  }
  assert.equal(reads.length,0);
  packet={...value,raw_private:"hidden",receipts:[{...value.receipts[0],tracks:[{}]}]};
  const response=await fetch(base+route,{headers});
  assert.equal(response.status,200);
  assert.doesNotMatch(response.headers.get("set-cookie") ?? "", /upstream=forbidden/);
  assert.match(response.headers.get("cache-control"),/no-store/);
  assert.deepEqual(await response.json(),value);
  assert.deepEqual(reads.map(r=>r.url),[route]);
  assert.equal(reads[0].headers.authorization,undefined);
  assert.equal(reads[0].headers.cookie,undefined);
  packet={schema:value.schema,state:"unavailable",epoch:null,cursor:null,server_unix_s:null,receipts:[]};
  assert.deepEqual(await (await fetch(base+route,{headers})).json(),packet);
  packet={...value,receipts:[{seq:1}]};
  assert.equal((await fetch(base+route,{headers})).status,503);
  packet={...value,unexpected:"x".repeat(33000)};
  assert.equal((await fetch(base+route,{headers})).status,503);
});
