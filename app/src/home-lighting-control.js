(function(root) {
  "use strict";
  // Explicit cross-home lighting in the Home chat. HomeLightingIntent turns the
  // owner's words into a typed request; the review is an Agent-origin page
  // framed inline in the chat card (like the shared-preference review). Its
  // session, CSRF token and API calls never reach this page: Home sends only the
  // typed request and receives only results bound to this card's nonce, from
  // that exact frame and origin. At the owner's choice, a clear request is
  // carried out directly (after the one-time consent); unclear ones are asked.
  // A command naming no home goes to the home the owner is looking at (the
  // site of an attached room/fixture chip, else the home shown in the
  // Apartment view), else the home the owner is in (the gateway's
  // /api/home/location: device network, then phone zone), else the last home
  // acted on. That choice is a default target, never an authority.
  let active=null,located=null;
  let serveReceipts;
  const presentedByOwner = new WeakMap();
  const RECEIPTS_KEY = "home.serveLighting.pending.v1";
  const RECEIPT_TTL_MS = 24 * 60 * 60 * 1000;
  const OPERATION_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  const LAST_SITE="home.lastActedSite",LOCATION_TTL_MS=30000,LOCATION_TIMEOUT_MS=1500;
  // The card works out of sight; it appears only when the owner is needed: an
  // unconfirmed result to look up, or no answer within REVEAL_MS (for example
  // an expired Home Agent sign-in, which only the card can show).
  const REVEAL_MS=5000;
  const HOME={echo:"Los Angeles",victoria:"Victoria"};
  const SITES=["echo","victoria"], OPERATIONS=["on","off","brightness"];
  const RESULTS=["succeeded","failed","not_sent","unknown","pending"];
  const exact=(v,keys)=>v && typeof v==="object" && !Array.isArray(v) && Object.keys(v).sort().join()===[...keys].sort().join();
  const clean=v=>String(v).replace(/[\u0000-\u001f\u007f*_`[\]<>#]/g,"").slice(0,120);
  const quote=v=>`"${clean(v)}"`;
  function reset() {active?.cancel();active=null;}

  function lastActed() {
    try {const site=root.localStorage.getItem(LAST_SITE);return SITES.includes(site) ? site : null;} catch {return null;}
  }
  function remember(site) {
    try {if(SITES.includes(site)) root.localStorage.setItem(LAST_SITE,site);} catch {/* storage unavailable */}
  }
  async function locate() {
    if(located && Date.now()-located.at<LOCATION_TTL_MS) return located.value;
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),LOCATION_TIMEOUT_MS);
    try {
      const response=await root.fetch("/api/home/location",{credentials:"same-origin",cache:"no-store",signal:controller.signal});
      const body=response.ok ? await response.json() : null;
      const value=body && body.version===1 && SITES.includes(body.site) && ["network","phone"].includes(body.basis) ?
        {site:body.site,basis:body.basis,label:typeof body.label==="string" ? clean(body.label) : ""} : null;
      located={at:Date.now(),value};
      return value;
    } catch {return null;} finally {clearTimeout(timer);}
  }
  // choice: "auto" (default), or "echo"/"victoria" picked by hand in Home,
  // which wins over the view. context.viewSite: the home on screen, if any.
  async function resolveHome(choice,context) {
    if(SITES.includes(choice)) return {site:choice,basis:"manual",label:""};
    const viewSite=context && typeof context==="object" ? context.viewSite : null;
    if(SITES.includes(viewSite)) return {site:viewSite,basis:"view",label:"the home you're viewing"};
    const found=await locate();
    if(found) return found;
    const last=lastActed();
    return last ? {site:last,basis:"last",label:"last home used"} : {site:"echo",basis:"default",label:"location unknown"};
  }
  function homeNote(home) {
    if(!home) return "";
    if(home.basis==="view") return ` (You're viewing ${HOME[home.site]}.)`;
    if(home.basis==="network" || home.basis==="phone") return ` (You're in ${HOME[home.site]}.)`;
    if(home.basis==="last") return ` (I couldn't tell where you are, so I used ${HOME[home.site]}, the last home you used.)`;
    return "";
  }

  function clarification(c) {
    const home=HOME[c.site_id], names=c.candidates.map(clean).join(", ");
    return {
      unknown_light:`I couldn't find ${quote(c.target)} in ${home}.${names ? ` Lights there: ${names}.` : ""} Nothing was changed.`,
      ambiguous_light:`${quote(c.target)} matches more than one light in ${home}: ${names}. Which one? Nothing was changed.`,
      no_eligible_lights:`There are no lights I can switch in ${home} right now. Nothing was changed.`,
      not_dimmable:`${quote(c.target)} in ${home} can only be turned on or off. Nothing was changed.`,
      light_unavailable:`${quote(c.target)} in ${home} is unavailable right now. Nothing was changed.`,
      too_many_lights:"That is more than 16 lights at once. Name fewer lights. Nothing was changed.",
    }[c.reason];
  }
  function summary(status,results) {
    const verb=r=>r.operation==="brightness" ? `set to ${r.brightness}%` : `turned ${r.operation}`;
    const line=r=>`${clean(r.name)} (${HOME[r.site_id]}): ${r.status==="succeeded" ? verb(r) :
      r.status==="unknown" || r.status==="pending" ? "result not confirmed" : "not changed"}`;
    const head=status==="done" ? "Done." : status==="failed" ? "No lights were changed." : "Some lights were not changed.";
    return `${head} ${results.map(line).join("; ")}.`;
  }

  function pendingReceipts() {
    if (serveReceipts) return serveReceipts;
    serveReceipts = new Map();
    try {
      const saved = JSON.parse(root.sessionStorage.getItem(RECEIPTS_KEY) || "[]");
      for (const receipt of Array.isArray(saved) ? saved : []) {
        if (receipt && typeof receipt.id === "string" && OPERATION_ID.test(receipt.id) &&
            Number.isFinite(receipt.at) && Date.now() - receipt.at < RECEIPT_TTL_MS) {
          const scope=receipt.scope??'';
          if(scope===''||typeof scope==='string'&&/^[a-f0-9]{64}\.(echo|victoria)$/.test(scope)){
            serveReceipts.set(receipt.id, { id: receipt.id, at: receipt.at, scope });
          }
        }
      }
    } catch { /* This tab can still look up a live card. */ }
    return serveReceipts;
  }

  function saveReceipts() {
    try { root.sessionStorage.setItem(RECEIPTS_KEY, JSON.stringify([...serveReceipts.values()].filter(r=>r.scope!==null))); }
    catch { /* Storage may be disabled. */ }
  }

  function clearReceipt(id) {
    pendingReceipts().delete(id);
    saveReceipts();
  }

  function presentedReceipts(owner) {
    let receipts = presentedByOwner.get(owner);
    if (!receipts) {
      receipts = new WeakSet();
      presentedByOwner.set(owner, receipts);
    }
    return receipts;
  }

  function startServeCard(emit, parsed, home, receipt) {
    const card = root.document.createElement("div");
    const message = root.document.createElement("p");
    message.setAttribute("role", "status");
    const check = root.document.createElement("button");
    check.type = "button";
    check.textContent = "Check outcome";
    check.hidden = !!parsed;
    message.textContent = parsed ? "Switching lights…" : "The lighting result is not confirmed yet.";
    card.append(message, check);
    let busy = false;

    async function request(operation, payload) {
      if (busy) return;
      busy = true;
      check.disabled = true;
      try {
        const response = await root.fetch("/api/home/lighting/" + operation, {
          method: "POST", cache: "no-store", credentials: "omit", redirect: "error",
          headers: { "Content-Type": "application/json", "X-Home-Lighting-CSRF": "1" },
          body: JSON.stringify(payload),
        });
        const body = await response.json();
        if (!response.ok) {
          const definite = {
            409: "This lighting request ID was already used for another change.",
            413: "The lighting request was too large.",
            422: "The lighting request was refused.",
            429: "Lighting is busy. Nothing was sent.",
          }[response.status];
          if (definite && operation === "action") {
            clearReceipt(receipt.id);
            message.textContent = definite;
            check.hidden = true;
            return;
          }
          if (response.status === 404 && operation === "outcome") {
            message.textContent = "No lighting receipt is available yet.";
            check.hidden = false;
            return;
          }
          if (body?.error === "home_lighting_unavailable") {
            message.textContent = "Home lighting is unavailable.";
            check.hidden = operation === "action";
            if (operation === "action") clearReceipt(receipt.id);
            return;
          }
          throw new Error("lighting outcome unavailable");
        }
        const result = body?.version === 1 ? body.result : null;
        if (result?.status === "clarify" && result.clarification) {
          const wording = clarification(result.clarification);
          if (!wording) throw new Error("invalid lighting clarification");
          message.textContent = wording;
          clearReceipt(receipt.id);
          check.hidden = true;
          return;
        }
        if (result?.operation_id === receipt.id &&
            ["done", "partial", "failed"].includes(result.status) && Array.isArray(result.results)) {
          message.textContent = summary(result.status, result.results) + (parsed?.inferred ? homeNote(home) : "");
          const sites = new Set(result.results.filter(row => row.status === "succeeded").map(row => row.site_id));
          if (sites.size === 1) remember([...sites][0]);
          clearReceipt(receipt.id);
          check.hidden = true;
          return;
        }
        throw new Error("lighting outcome pending");
      } catch {
        message.textContent = "The lighting result is not confirmed yet.";
        check.hidden = false;
      } finally {
        busy = false;
        check.disabled = false;
      }
    }

    const lookup = { version: 1, operation_id: receipt.id };
    check.addEventListener("click", () => void request("outcome", lookup));
    emit({ kind: "personal-memory-review", text: "Lighting", mountReview(container) {
      if (container) container.appendChild(card);
      return () => { if (card.parentNode === container) card.remove(); };
    } });
    if (parsed) void request("action", { ...parsed.request, ...lookup });
  }

  function restorePending(addEvent,scope='') {
    if (root.HomeServe?.active !== true || typeof addEvent !== "function") return;
    const presented = presentedReceipts(addEvent);
    for (const receipt of pendingReceipts().values()) {
      if (receipt.scope!==scope || presented.has(receipt)) continue;
      presented.add(receipt);
      startServeCard(event => addEvent({ ...event, privateMemoryContext: true, ephemeralLighting: true }),
        null, null, receipt);
    }
  }

  // A scoped conversation always resolves "auto" to its known view site.
  // The Serve relay has its own transport when that home's HA socket is down.
  function canRunWithoutHA(text,viewSite) {
    if(!root.HG_WEB_MODE || root.HomeServe?.active!==true)return false;
    const intent=root.HomeLightingIntent?.parse(text,viewSite);
    return !!intent&&!intent.needsHome;
  }

  // Returns false when the command is not for this path, true when handled, or
  // a Promise of either while the default home is worked out.
  function run(text,options) {
    const parsed=root.HomeLightingIntent?.parse(text,null);
    reset();
    if(!parsed) return false;
    if(!parsed.needsHome) return start(text,parsed,options,null);
    if(!root.HG_WEB_MODE) return false;
    return resolveHome(options.homeChoice,{viewSite:options.viewSite}).then(home=>{
      if(!options.isCurrent()) return true;
      const resolved=root.HomeLightingIntent.parse(text,home.site);
      if(!resolved) {remember(home.site);return false;}
      return start(text,resolved,options,home);
    });
  }

  function start(text,parsed,options,home) {
    reset();
    const emit=event=>options.addEvent({...event,privateMemoryContext:true,privateCameraContext:true});
    emit({kind:"user",text});
    if(parsed.clarify) {emit({kind:"home",text:parsed.message});return true;}
    if(!root.HG_WEB_MODE) {
      emit({kind:"home",text:"Lighting in both homes currently requires authenticated Home web."});return true;
    }
    if (root.HomeServe?.active === true) {
      const receipt = { id: root.crypto.randomUUID(), at: Date.now(),
        scope: options.receiptScope===undefined?'':options.receiptScope };
      const pending = pendingReceipts();
      for (const [id, saved] of pending) {
        if (receipt.at - saved.at >= RECEIPT_TTL_MS) pending.delete(id);
      }
      if (pending.size >= 32) pending.delete(pending.keys().next().value);
      pending.set(receipt.id, receipt);
      presentedReceipts(options.receiptOwner || options.addEvent).add(receipt);
      saveReceipts();
      startServeCard(event => options.addEvent({ ...event, privateMemoryContext: true, ephemeralLighting: true }),
        parsed, home, receipt);
      return true;
    }
    let origin;
    try {
      const url=new URL(root.HG_AGENT_ORIGIN);
      if(url.protocol!=="https:" || url.origin!==root.HG_AGENT_ORIGIN || url.origin===root.location.origin) throw new Error();
      origin=url.origin;
    } catch {emit({kind:"home",text:"The trusted lighting review is not configured yet."});return true;}
    const request=parsed.request;
    const nonce=root.crypto.randomUUID().replace(/-/g,"");
    const frame=root.document.createElement("iframe");
    frame.src=origin+"/home-agent/lighting-review.html#"+nonce;
    frame.title="Lighting review";
    frame.referrerPolicy="no-referrer";
    frame.setAttribute("allow","");
    frame.style.cssText="display:block;width:100%;max-width:520px;height:0;border:0;border-radius:10px;background:#141a18;color-scheme:dark;opacity:0;transition:opacity .15s ease";
    let timer,deadline,revealTimer,done=false,loads=0,confirming=false,revealed=false,height=176;
    const reveal=()=>{
      if(revealed || done) return;
      revealed=true;frame.style.height=height+"px";frame.style.opacity="1";
    };
    const valid=()=>!done && options.isCurrent();
    const dispose=()=>{
      done=true;clearInterval(timer);clearTimeout(deadline);clearTimeout(revealTimer);root.removeEventListener("message",receive);
      frame.remove();
      if(active===handle) active=null;
    };
    const reply=message=>emit({kind:"home",text:message});
    const receive=event=>{
      const value=event.data;
      if(!valid() || event.origin!==origin || event.source!==frame.contentWindow || !value || value.version!==1 || value.nonce!==nonce) return;
      if(value.type==="home.lighting.size") {
        if(exact(value,["version","type","nonce","height"]) && Number.isInteger(value.height) && value.height>=48 && value.height<=640) {
          height=value.height;
          if(revealed) frame.style.height=height+"px";
        }
        return;
      }
      if(value.type!=="home.lighting.result" || typeof value.status!=="string") return;
      const status=value.status;
      if(["review_pending","confirming"].includes(status)) {
        if(exact(value,["version","type","nonce","status"]) && status==="confirming") confirming=true;
        return;
      }
      if(status==="clarify") {
        const c=value.clarification;
        if(!exact(value,["version","type","nonce","status","clarification"]) ||
            !exact(c,["reason","site_id","target","candidates"]) || !SITES.includes(c.site_id) ||
            !Array.isArray(c.candidates) || c.candidates.length>8 || !c.candidates.every(n=>typeof n==="string")) return;
        const message=clarification(c);
        if(!message) return;
        reply(message);dispose();return;
      }
      if(["done","partial","failed"].includes(status)) {
        const results=value.results;
        if(!exact(value,["version","type","nonce","status","results"]) || !Array.isArray(results) || !results.length ||
            results.length>16 || !results.every(r=>exact(r,["site_id","name","operation","brightness","status"]) &&
              SITES.includes(r.site_id) && typeof r.name==="string" && OPERATIONS.includes(r.operation) && RESULTS.includes(r.status))) return;
        reply(summary(status,results)+(parsed.inferred ? homeNote(home) : ""));
        const acted=new Set(results.filter(r=>r.status==="succeeded").map(r=>r.site_id));
        if(acted.size===1) remember([...acted][0]);
        dispose();return;
      }
      if(!exact(value,["version","type","nonce","status"])) return;
      const messages={
        pending:"The lighting result is not confirmed yet. Use Check outcome in the card; do not ask again.",
        not_permitted:"Lighting control between homes is not allowed yet. In the Home Agent panel, choose Review lighting control. Nothing was changed.",
        expired:"That request expired before it was sent. Nothing was changed; ask again to continue.",
        unavailable:"Lighting is unavailable right now. Nothing was changed.",
      };
      if(!messages[status]) return;
      reply(messages[status]);
      // A pending outcome keeps the card, now shown, so its lookup stays reachable.
      if(status==="pending") reveal();
      else dispose();
    };
    frame.addEventListener("load",()=>{
      // A reloaded or re-attached frame lost its nonce; never re-bind it.
      if(++loads===1 || done) return;
      if(valid()) reply(confirming ? "The lighting card closed after the request was sent. Lights may have changed; check them before asking again." :
        "The lighting card closed. Nothing was changed.");
      dispose();
    });
    const handle={cancel(){dispose();}};
    active=handle;root.addEventListener("message",receive);
    timer=setInterval(()=>{
      if(!valid()) {handle.cancel();return;}
      frame.contentWindow?.postMessage({version:1,type:"home.lighting.request",nonce,request},origin);
    },500);
    revealTimer=setTimeout(reveal,REVEAL_MS);
    deadline=setTimeout(()=>{
      if(valid()) reply(confirming ? "The lighting card timed out after the request was sent. Lights may have changed; check them before asking again." :
        "The lighting card timed out. Nothing was changed.");
      dispose();
    },300000);
    // The generic inline-review card (shared with preference reviews) mounts the frame.
    emit({kind:"personal-memory-review",text:"Switching lights…",mountReview(container) {
      if(done || !container) return ()=>{};
      if(frame.parentNode!==container) container.appendChild(frame);
      return ()=>{if(frame.parentNode===container && !done) frame.remove();};
    }});
    return true;
  }
  root.addEventListener("pagehide",reset);
  root.HomeLightingControl=Object.freeze({run,reset,resolveHome,restorePending,canRunWithoutHA});
})(window);
