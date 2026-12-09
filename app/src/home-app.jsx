/* Home — the main React app.
 *
 * Encapsulates: header, status bar, scrolling event feed, metrics strip,
 * input row, voice mode lifecycle, theme switching, and the scripted
 * demo player. Designed to live inside a fixed-size frame (default 420×720).
 */

const { useState, useEffect, useRef, useCallback, useMemo } = React;

/* ── helpers ─────────────────────────────────────────────────────────── */
function fmtTime(d = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/* Adds an id to each event for stable list keying */
let _id = 0;
const nextId = () => `e-${++_id}`;

/* ── Tauri-side ASR correction ───────────────────────────────────────
 * Mirrors HA-side PERSON_NAME_ALIASES (ha-config/extended_openai_conversation/
 * const.py). Applied to every event text rendered as a bubble (user echo,
 * AI response, perception caption) so the home app never visually shows
 * the forbidden spellings — even when the source skipped the HA-side
 * backstop (e.g., chat-tee SSE renders raw vLLM completions, parakeet
 * STT user-bubble echo bypasses the bridge correction, etc).
 * Whole-word case-insensitive; preserves possessives ('Marcello's' → 'Marcelo's')
 * because apostrophe is a non-word char that anchors \b.
 * Keep in sync with const.py PERSON_NAME_ALIASES + bridge ASR_CORRECTIONS. */
const ASR_ALIASES = {
  "marcello": "Marcelo",
  "marcella": "Marcelo",
  "marsello": "Marcelo",
  "marsella": "Marcelo",
  "marselo":  "Marcelo",
  "marsailo": "Marcelo",
  "marsaylo": "Marcelo",
  "marsailla":"Marcelo",
  "marsaila": "Marcelo",
};
const ASR_RE = new RegExp(
  "\\b(" + Object.keys(ASR_ALIASES).join("|") + ")\\b",
  "gi",
);
function applyAsrCorrection(text) {
  if (typeof text !== "string" || !text) return text;
  return text.replace(ASR_RE, (m) => ASR_ALIASES[m.toLowerCase()] || m);
}

function canonicalChatText(text) {
  return String(text || "").replace(/\s+/g, " ").trim();
}

function canonicalChatTextLoose(text) {
  return canonicalChatText(text)
    .toLowerCase()
    .replace(/[^\w'\s]+/g, " ")
    .replace(/\b(a|an|the)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const HOME_TRAVEL_MODE_CACHE_KEY = "home.lights.travelMode.state.v1";

function chatWordTokens(text) {
  const loose = canonicalChatTextLoose(text);
  return loose ? loose.split(" ").filter(Boolean) : [];
}

function isTokenSubsequence(shortWords, longWords) {
  if (!Array.isArray(shortWords) || !Array.isArray(longWords)) return false;
  if (shortWords.length < 5 || longWords.length < shortWords.length) return false;
  let j = 0;
  for (let i = 0; i < longWords.length && j < shortWords.length; i++) {
    if (shortWords[j] === longWords[i]) j++;
  }
  return j === shortWords.length;
}

function orderedTokenOverlapScore(a, b) {
  const aWords = chatWordTokens(a);
  const bWords = chatWordTokens(b);
  const minLen = Math.min(aWords.length, bWords.length);
  if (!minLen) return 0;
  const prev = new Array(bWords.length + 1).fill(0);
  const cur = new Array(bWords.length + 1).fill(0);
  for (let i = 1; i <= aWords.length; i++) {
    for (let j = 1; j <= bWords.length; j++) {
      cur[j] = aWords[i - 1] === bWords[j - 1]
        ? prev[j - 1] + 1
        : Math.max(prev[j], cur[j - 1]);
    }
    for (let j = 0; j <= bWords.length; j++) prev[j] = cur[j];
  }
  return prev[bWords.length] / minLen;
}

function isNearDuplicateChatText(a, b) {
  const aKey = canonicalChatTextLoose(a);
  const bKey = canonicalChatTextLoose(b);
  if (!aKey || !bKey) return false;
  if (aKey === bKey) return true;
  const minChars = Math.min(aKey.length, bKey.length);
  if (minChars >= 18 && (aKey.includes(bKey) || bKey.includes(aKey))) return true;

  const aWords = chatWordTokens(a);
  const bWords = chatWordTokens(b);
  const minWords = Math.min(aWords.length, bWords.length);
  if (minWords < 5) return false;
  if (isTokenSubsequence(aWords, bWords) || isTokenSubsequence(bWords, aWords)) return true;
  const score = orderedTokenOverlapScore(a, b);
  if (score >= 0.82) return true;
  const sameEdge = aWords[0] === bWords[0]
    || aWords[aWords.length - 1] === bWords[bWords.length - 1];
  return minWords >= 8 && sameEdge && score >= 0.72;
}

function splitChatClauses(text) {
  const parts = [];
  for (const line of String(text || "").replace(/\r\n/g, "\n").split(/\n+/)) {
    const matches = line.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [];
    for (const m of matches) {
      const trimmed = m.trim();
      if (trimmed) parts.push(trimmed);
    }
  }
  return parts;
}

function collapseNearDuplicateClauses(text) {
  if (typeof text !== "string" || !text) return text;
  const clauses = splitChatClauses(text);
  if (clauses.length < 2) return text;
  const kept = [];
  let changed = false;
  const isContainedFragment = (shortText, longText) => {
    const shortKey = canonicalChatTextLoose(shortText);
    const longKey = canonicalChatTextLoose(longText);
    if (!shortKey || !longKey || shortKey === longKey) return false;
    const shortWords = shortKey.split(" ").filter(Boolean).length;
    if (shortWords < 2 || shortWords > 10) return false;
    return longKey.length >= shortKey.length + 8 && longKey.includes(shortKey);
  };
  for (const clause of clauses) {
    let matched = false;
    for (let i = 0; i < kept.length; i++) {
      if (isContainedFragment(clause, kept[i])) {
        matched = true;
        changed = true;
        break;
      }
      if (!isNearDuplicateChatText(kept[i], clause)) continue;
      const clauseWords = chatWordTokens(clause).length;
      const keptWords = chatWordTokens(kept[i]).length;
      if (clauseWords > keptWords || clause.length > kept[i].length) {
        kept[i] = clause;
      }
      matched = true;
      changed = true;
      break;
    }
    if (!matched) {
      for (let i = kept.length - 1; i >= 0; i--) {
        if (isContainedFragment(kept[i], clause)) {
          kept.splice(i, 1);
          changed = true;
        }
      }
      kept.push(clause);
    }
  }
  return changed ? kept.join(" ") : text;
}

function collapseRepeatedAdjacentText(text) {
  if (typeof text !== "string" || !text) return text;
  const normalized = text.replace(/\r\n/g, "\n");
  const trimmed = normalized.trim();
  if (!trimmed) return text;

  const sameCanonical = (items) => {
    if (items.length < 2) return false;
    const first = canonicalChatText(items[0]);
    if (first.length < 8) return false;
    return items.every((item) => canonicalChatText(item) === first);
  };

  const paragraphs = trimmed.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  if (sameCanonical(paragraphs)) return paragraphs[0];

  const lines = trimmed.split(/\n/).map((p) => p.trim()).filter(Boolean);
  if (sameCanonical(lines)) return lines[0];
  if (lines.length > 1) {
    const kept = lines.filter((line, idx) => {
      const lineKey = canonicalChatText(line);
      if (lineKey.length < 12) return true;
      return !lines.some((other, otherIdx) => {
        if (otherIdx === idx) return false;
        const otherKey = canonicalChatText(other);
        return otherKey.length >= lineKey.length + 5 && otherKey.includes(lineKey);
      });
    });
    if (kept.length > 0 && kept.length < lines.length) {
      return collapseRepeatedAdjacentText(kept.join("\n"));
    }
  }

  const words = canonicalChatText(trimmed).split(" ").filter(Boolean);
  if (words.length >= 6 && words.length % 2 === 0) {
    const mid = words.length / 2;
    const first = words.slice(0, mid).join(" ");
    const second = words.slice(mid).join(" ");
    if (first.length >= 18 && first === second) return first;
  }

  const collapsedOverlap = collapseOverlappingWordRuns(words);
  if (collapsedOverlap) return collapsedOverlap;

  return text;
}

function normalizeChatEventText(text) {
  const corrected = applyAsrCorrection(text);
  const adjacentCollapsed = collapseRepeatedAdjacentText(corrected);
  const sentenceCollapsed = collapseRepeatedSentenceBlocks(adjacentCollapsed);
  const halfCollapsed = collapseRepeatedTokenHalves(sentenceCollapsed);
  return collapseRepeatedAdjacentText(collapseNearDuplicateClauses(
    halfCollapsed || sentenceCollapsed,
  ));
}

if (typeof window !== "undefined") {
  window.HomeNormalizeChatEventText = normalizeChatEventText;
}

// The legacy shared-model tee also broadcasts unattended camera analysis.
// Identify this producer, not JSON in general: real chat may legitimately use JSON.
function isBackgroundPerceptionTurn(entry) {
  if (["background:apartment-perception", "background:home-memory"].includes(entry?.source)) return true;
  const text = typeof entry?.user === "string" ? entry.user : "";
  if (text.startsWith("[background:home-memory]\n") || /^These are \d+ ordered full camera frames, numbered 0 through \d+, spanning /.test(text)
    && text.includes("All SIX observation fields are mandatory")
    && text.includes("These are full scene images, not tracked person crops.")) return true;
  // Older tee records lack producer provenance. Match the internal request
  // contracts for the second reasoning pass, including already-saved history.
  // Never classify a reply merely because it contains JSON or model metadata.
  let packet;
  try { packet = JSON.parse(text); } catch { return false; }
  if (!packet || typeof packet !== "object" || Array.isArray(packet)) return false;
  const visual = packet.visual_observation;
  if (!visual || typeof visual.observations !== "object"
      || !Array.isArray(visual.activity_hypotheses)) return false;
  const context = packet.context;
  if (context?.schema === "continuity-context/v1"
      && typeof context.job_id === "string"
      && typeof context.episode_id === "string"
      && Array.isArray(context.evidence)
      && Array.isArray(context.claims)
      && Array.isArray(context.frame_refs)) return true;
  return Object.keys(packet).length === 4
    && !!packet.device_reports && typeof packet.device_reports === "object"
    && !!packet.perception_reports && typeof packet.perception_reports === "object"
    && Array.isArray(packet.allowed_evidence_ids);
}

function markArchivedBackgroundPerception(events) {
  const isArchivedRequest = (event) => {
    if (event?.kind !== "voice" || !String(event.turnKey || "").startsWith("sse:")) return false;
    if (isBackgroundPerceptionTurn({ user: event.text })) return true;
    // Chat's old prose deduper can truncate/reorder raw scene JSON before it
    // reaches storage. Its internal schema and job metadata still identify the
    // SSE request; requiring valid JSON would leave those leaked turns visible.
    const text = typeof event.text === "string" ? event.text : "";
    return /"schema"\s*:\s*"continuity-context\/v1"/.test(text)
      && /"job_id"\s*:\s*"/.test(text)
      && /"episode_id"\s*:\s*"/.test(text)
      && /"read_versions"\s*:\s*\{/.test(text);
  };
  const background = events.filter((event) =>
    isBackgroundPerceptionTurn({ source: event?.source })
    || isArchivedRequest(event));
  const keys = new Set(background.flatMap((event) =>
    [event.turnKey, event.sourceTurnId].filter(Boolean)));
  const marked = new Set(background);
  // Preserve historical data, but remove these machine turns from conversation.
  // Match linked SSE turns only; never hide adjacent human messages or generic JSON.
  return events.map((event) => marked.has(event) || keys.has(event?.turnKey) || keys.has(event?.sourceTurnId)
    ? { ...event, kind: "diag", channel: "background-perception", backgroundPerception: true }
    : event);
}

function sanitizeChatEventForStorage(ev) {
  if (!ev || typeof ev !== "object") return ev;
  const next = ev.text
    ? { ...ev, text: normalizeChatEventText(ev.text) }
    : { ...ev };
  if (next.streaming) delete next.streaming;
  return next;
}

function collapseOverlappingWordRuns(words) {
  if (!Array.isArray(words) || words.length < 8) return "";
  let out = words.slice();

  for (let k = Math.min(Math.floor(out.length / 2), 48); k >= 3; k--) {
    const first = out.slice(0, k).join(" ");
    const next = out.slice(k, k * 2).join(" ");
    if (first.length >= 18 && first === next) {
      out = out.slice(k);
      break;
    }
  }

  for (let k = Math.min(Math.floor(out.length / 2), 48); k >= 3; k--) {
    const suffix = out.slice(-k).join(" ");
    const before = out.slice(0, -k);
    const prior = before.slice(-k).join(" ");
    if (suffix.length >= 18 && suffix === prior) {
      out = before;
      break;
    }
  }

  const collapsed = out.join(" ");
  return collapsed && collapsed !== words.join(" ") ? collapsed : "";
}

function collapseRepeatedTokenHalves(text) {
  const normalized = canonicalChatText(text);
  if (!normalized) return "";
  const words = normalized.split(" ").filter(Boolean);
  if (words.length < 8 || words.length % 2 !== 0) return "";
  const mid = words.length / 2;
  const first = words.slice(0, mid).join(" ");
  const second = words.slice(mid).join(" ");
  if (first.length >= 24 && first === second) return first;
  return "";
}

function collapseRepeatedSentenceBlocks(text) {
  if (typeof text !== "string" || !text) return text;
  const clauses = splitChatClauses(text);
  if (clauses.length < 4 || clauses.length % 2 !== 0) return text;
  const mid = clauses.length / 2;
  const first = clauses.slice(0, mid).join(" ");
  const second = clauses.slice(mid).join(" ");
  if (
    canonicalChatText(first).length >= 40
    && canonicalChatText(first) === canonicalChatText(second)
  ) {
    return first;
  }
  return text;
}

function mergeByWordOverlap(current, incoming) {
  const curWords = canonicalChatText(current).split(" ").filter(Boolean);
  const nextWords = canonicalChatText(incoming).split(" ").filter(Boolean);
  if (!curWords.length) return incoming;
  if (!nextWords.length) return current;

  for (let k = Math.min(curWords.length, nextWords.length, 64); k >= 3; k--) {
    const curTail = curWords.slice(-k).join(" ");
    const nextHead = nextWords.slice(0, k).join(" ");
    if (curTail.length >= 18 && curTail === nextHead) {
      return normalizeChatEventText(curWords.concat(nextWords.slice(k)).join(" "));
    }
  }
  return "";
}

function mergeByCharOverlap(current, incoming) {
  const cur = String(current || "");
  const next = String(incoming || "");
  if (!cur || !next) return "";
  const curKey = cur.toLowerCase();
  const nextKey = next.toLowerCase();
  for (let k = Math.min(cur.length, next.length, 96); k >= 8; k--) {
    if (curKey.slice(-k) === nextKey.slice(0, k)) {
      return normalizeChatEventText(cur + next.slice(k));
    }
  }
  return "";
}

function joinStreamingFallback(current, incoming, rawIncoming) {
  const cur = String(current || "");
  const next = String(incoming || "");
  const raw = String(rawIncoming || "");
  if (!cur) return next;
  if (!next) return cur;
  if (/^\s/.test(raw)) return `${cur}${/\s$/.test(cur) || /^\s/.test(next) ? "" : " "}${next}`;
  if (/^[.,!?;:)\]}]/.test(next)) return `${cur}${next}`;
  if (/[\s([{]$/.test(cur)) return `${cur}${next}`;
  if (!/\s/.test(next) && next.length <= 4) return `${cur}${next}`;
  return `${cur} ${next}`;
}

function mergeStreamingText(current, incoming) {
  const rawNext = applyAsrCorrection(String(incoming || ""));
  const cur = normalizeChatEventText(String(current || ""));
  const next = normalizeChatEventText(rawNext);
  if (!next) return cur;
  if (!cur) return next;

  const curKey = canonicalChatText(cur);
  const nextKey = canonicalChatText(next);
  const curLoose = canonicalChatTextLoose(cur);
  const nextLoose = canonicalChatTextLoose(next);
  if (nextKey === curKey) return cur;
  if (next.startsWith(cur) || nextKey.startsWith(curKey) || nextLoose.startsWith(curLoose)) return next;
  if (cur.endsWith(next) || curKey.endsWith(nextKey) || curLoose.endsWith(nextLoose)) return cur;
  if (curKey.includes(nextKey) || curLoose.includes(nextLoose)) return cur;
  if (nextKey.includes(curKey) || nextLoose.includes(curLoose)) return next;
  if (isNearDuplicateChatText(cur, next)) {
    return chatWordTokens(next).length >= chatWordTokens(cur).length ? next : cur;
  }
  const charOverlapped = mergeByCharOverlap(cur, next);
  if (charOverlapped) return charOverlapped;
  const overlapped = mergeByWordOverlap(cur, next);
  if (overlapped) return overlapped;
  return normalizeChatEventText(joinStreamingFallback(cur, next, rawNext));
}

function settleAssistantFinalText(current, finalText) {
  const cur = normalizeChatEventText(String(current || ""));
  const final = normalizeChatEventText(String(finalText || ""));
  if (!final) return cur;
  return final;
}

function readCachedTravelModeOn() {
  try {
    if (typeof window !== "undefined" && window.__HOME_TRAVEL_MODE_STATE === "on") return true;
    if (typeof localStorage !== "undefined") {
      return localStorage.getItem(HOME_TRAVEL_MODE_CACHE_KEY) === "on";
    }
  } catch (_) {}
  return false;
}

function serviceCallMayEnergizeLights(call) {
  if (!call || typeof call !== "object") return false;
  const domain = String(call.domain || "").toLowerCase();
  const service = String(call.service || "").toLowerCase();
  if (service !== "turn_on" && service !== "toggle") return false;
  if (domain === "light" || domain === "switch" || domain === "scene") return true;
  if (domain === "homeassistant") {
    const sd = call.service_data || {};
    const targets = [sd.entity_id, sd.area_id, sd.device_id].flat().filter(Boolean).join(" ").toLowerCase();
    return !targets || /\b(light|switch)\./.test(targets);
  }
  if (domain === "script") {
    const sd = call.service_data || {};
    const targets = [sd.entity_id, sd.area_id, sd.device_id].flat().filter(Boolean).join(" ").toLowerCase();
    return /light|lighting|living_lights|good_morning|return_home/.test(targets);
  }
  return false;
}

function shouldSuppressActionCardsForToolCall(name, parsed, travelModeOn = readCachedTravelModeOn()) {
  if (name !== "execute_services" || !travelModeOn) return false;
  const calls = Array.isArray(parsed?.list) ? parsed.list : [];
  return calls.some(serviceCallMayEnergizeLights);
}

function duplicateEventGroupKey(kind) {
  if (kind === "user" || kind === "voice") return "user";
  if (kind === "home" || kind === "external" || kind === "perception") return kind;
  return "";
}

function isRecentDuplicateEvent(prev, ev, lookback = 10, windowMs = 8000) {
  if (isRedundantPerceptionOfAssistant(prev, ev, lookback, windowMs)) return true;

  const group = duplicateEventGroupKey(ev?.kind);
  const target = canonicalChatText(ev?.text);
  if (!group || !target) return false;
  const now = new Date();
  const start = Math.max(0, prev.length - lookback);
  for (let i = prev.length - 1; i >= start; i--) {
    const e = prev[i];
    if (duplicateEventGroupKey(e?.kind) !== group) continue;
    // A locally-issued turn key is stronger than the legacy text/time
    // heuristic. Preserve an intentional repeated question in a new turn;
    // same-turn echoes still share the key and collapse.
    if (ev?.turnKey && e?.turnKey !== ev.turnKey) continue;
    if (canonicalChatText(e?.text) !== target) continue;
    if (!_withinWindow(e.time, windowMs, now)) continue;
    return true;
  }
  return false;
}

function perceptionAnswerText(text) {
  const normalized = normalizeChatEventText(text || "");
  const lines = normalized
    .replace(/\r\n/g, "\n")
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length >= 2 && /^[a-z0-9_ -]{2,32}$/i.test(lines[0])) {
    return lines.slice(1).join(" ");
  }
  return normalized.replace(/^[a-z0-9_ -]{2,32}:\s*/i, "");
}

function isRedundantPerceptionOfAssistant(prev, ev, lookback = 10, windowMs = 8000) {
  if (ev?.kind !== "perception") return false;
  // A perception event is also the transport for the camera artifact.
  // The caption often repeats the spoken answer verbatim, but dropping
  // that event also drops its segmented image. Only text-only perception
  // echoes are redundant; an event carrying an artifact must render.
  if (ev.snapshotUrl || ev.artifactUrl || ev.imageUnavailable) return false;
  const target = perceptionAnswerText(ev.text);
  if (!canonicalChatText(target)) return false;

  const now = new Date();
  const start = Math.max(0, prev.length - lookback);
  for (let i = prev.length - 1; i >= start; i--) {
    const e = prev[i];
    if (e?.kind !== "home") continue;
    if (!_withinWindow(e.time, windowMs, now)) continue;
    if (isNearDuplicateChatText(e.text || "", target)) return true;
  }
  return false;
}

function assistantTurnIdentityValues(ev) {
  if (!ev || typeof ev !== "object") return [];
  return [
    ["turn", ev.turnKey],
    ["run", ev.runId],
    ["source", ev.sourceTurnId],
  ]
    .filter(([, value]) => value !== null && value !== undefined && String(value).trim())
    .map(([field, value]) => `${field}:${String(value)}`);
}

function assistantEventsShareIdentity(a, b) {
  const aIds = assistantTurnIdentityValues(a);
  if (!aIds.length) return false;
  const bIds = new Set(assistantTurnIdentityValues(b));
  return aIds.some((value) => bIds.has(value));
}

function assistantEventTimesClose(a, b, windowMs = 8000) {
  const parse = (value) => {
    const match = String(value || "").match(/^(\d{2}):(\d{2}):(\d{2})$/);
    if (!match) return null;
    return ((+match[1] * 60 * 60) + (+match[2] * 60) + (+match[3])) * 1000;
  };
  const aMs = parse(a?.time);
  const bMs = parse(b?.time);
  if (aMs === null || bMs === null) return true;
  const dayMs = 24 * 60 * 60 * 1000;
  const diff = Math.abs(aMs - bMs);
  return Math.min(diff, dayMs - diff) <= windowMs;
}

function upsertAssistantTurnEvent(prev, incoming, lookback = 100) {
  const events = Array.isArray(prev) ? prev : [];
  if (!incoming || (incoming.kind !== "home" && incoming.kind !== "external")) {
    return incoming ? [...events, incoming] : events;
  }

  const nextEvent = {
    ...incoming,
    text: normalizeChatEventText(incoming.text || ""),
  };
  const start = Math.max(0, events.length - lookback);
  let currentTurnStart = start;
  for (let i = events.length - 1; i >= start; i--) {
    if (events[i]?.kind === "user" || events[i]?.kind === "voice") {
      currentTurnStart = i + 1;
      break;
    }
  }

  const matches = [];
  for (let i = start; i < events.length; i++) {
    const existing = events[i];
    if (existing?.kind !== nextEvent.kind) continue;
    const explicitIdentity = assistantEventsShareIdentity(existing, nextEvent);
    if (explicitIdentity) {
      matches.push(i);
      continue;
    }
    if (i < currentTurnStart) continue;
    if (existing.streaming) {
      matches.push(i);
      continue;
    }
    if (!assistantEventTimesClose(existing, nextEvent)) continue;
    const existingText = normalizeChatEventText(existing.text || "");
    if (isNearDuplicateChatText(existingText, nextEvent.text)) matches.push(i);
  }

  if (!matches.length) return [...events, nextEvent];

  const keepIdx = matches[0];
  const existing = events[keepIdx];
  const mergedText = nextEvent.streaming
    ? mergeStreamingText(existing.text, nextEvent.text)
    : settleAssistantFinalText(existing.text, nextEvent.text);
  const merged = {
    ...existing,
    ...nextEvent,
    id: existing.id,
    time: existing.time,
    text: mergedText,
    streaming: nextEvent.streaming === true,
    turnKey: nextEvent.turnKey || existing.turnKey,
    runId: nextEvent.runId || existing.runId,
    sourceTurnId: nextEvent.sourceTurnId || existing.sourceTurnId,
    convId: nextEvent.convId || existing.convId,
  };
  const duplicateIdxs = new Set(matches.slice(1));
  return events
    .map((event, idx) => idx === keepIdx ? merged : event)
    .filter((_event, idx) => !duplicateIdxs.has(idx));
}

function coalesceAssistantTurnEvents(events) {
  let coalesced = [];
  for (const event of Array.isArray(events) ? events : []) {
    if (event?.kind === "home" || event?.kind === "external") {
      coalesced = upsertAssistantTurnEvent(coalesced, event, Math.max(100, coalesced.length));
    } else {
      coalesced.push(event);
    }
  }
  return coalesced;
}

// Presentation-only unread state. Retain only current-feed identities, never
// message bodies or credentials. History replacement/prepending is not arrival.
function createApartmentChatUnreadTracker() {
  let initialized = false, previousScope, previousConversation = null;
  let previousIds = new Set(), notifiedIds = new Set(), unreadIds = new Set();
  return {
    sync({ events, scope, conversationId = null, visible = false }) {
      const rows = Array.isArray(events) ? events : [];
      const keyOf = event => typeof event?.id === "string" && event.id ? event.id : null;
      const qualifies = event => (event?.kind === "home" || event?.kind === "external"
        || event?.kind === "proactive" || event?.kind === "assistant")
        && !event.backgroundPerception && !event.onboarding
        && typeof event.text === "string" && event.text.trim().length > 0
        && (!event.convId || !conversationId || event.convId === conversationId);
      const ids = new Set(rows.map(keyOf).filter(Boolean));
      let lastRetained = -1;
      rows.forEach((event, index) => { if (previousIds.has(keyOf(event))) lastRetained = index; });
      // The initial server conversation id adopts the current turn; resetting
      // it would swallow the first reply arriving in that same React update.
      const adoption = previousConversation === null && conversationId !== null;
      const reset = !initialized || previousScope !== scope
        || (previousConversation !== conversationId && !adoption)
        || (previousIds.size > 0 && ids.size > 0 && lastRetained < 0);
      const nextNotified = new Set([...notifiedIds].filter(id => ids.has(id)));
      const eligibleIds = new Set(rows.filter(qualifies).map(keyOf).filter(Boolean));
      const nextUnread = new Set([...unreadIds].filter(id => eligibleIds.has(id)));
      rows.forEach((event, index) => {
        const id = keyOf(event);
        if (!id || !qualifies(event)) return;
        if (!reset && !notifiedIds.has(id) && (previousIds.has(id) || index > lastRetained)) nextUnread.add(id);
        nextNotified.add(id);
      });
      unreadIds = reset || visible ? new Set() : nextUnread;
      initialized = true; previousScope = scope; previousConversation = conversationId;
      previousIds = ids; notifiedIds = nextNotified;
      return unreadIds.size > 0;
    },
  };
}

function useApartmentChatUnread({ events, endpoint, token, conversationId, visible }) {
  const tracker = useRef(null);
  if (!tracker.current) tracker.current = createApartmentChatUnreadTracker();
  // Opaque identity avoids copying credentials into derived unread state.
  const scope = useMemo(() => ({}), [endpoint, token]);
  const [pageVisible, setPageVisible] = useState(() => typeof document === "undefined" || !document.hidden);
  const [state, setState] = useState({ scope, conversationId, unread: false });
  useEffect(() => {
    const update = () => setPageVisible(!document.hidden);
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  useEffect(() => {
    const unread = tracker.current.sync({ events, scope, conversationId, visible: visible && pageVisible });
    setState(previous => previous.scope === scope && previous.conversationId === conversationId && previous.unread === unread
      ? previous : { scope, conversationId, unread });
  }, [events, scope, conversationId, visible, pageVisible]);
  return !(visible && pageVisible) && state.scope === scope && state.conversationId === conversationId && state.unread;
}

function readViewportProfile() {
  if (typeof window === "undefined") {
    return { width: 1024, height: 768, mobile: false, phone: false };
  }
  const vv = window.visualViewport;
  const width = Math.round(vv?.width || window.innerWidth || 1024);
  const height = Math.round(vv?.height || window.innerHeight || 768);
  return {
    width,
    height,
    mobile: width < 700,
    phone: width < 480,
  };
}

function useViewportProfile() {
  const [viewport, setViewport] = useState(readViewportProfile);
  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    let raf = 0;
    const update = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => setViewport(readViewportProfile()));
    };
    window.addEventListener("resize", update);
    window.visualViewport?.addEventListener("resize", update);
    window.visualViewport?.addEventListener("scroll", update);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", update);
      window.visualViewport?.removeEventListener("resize", update);
      window.visualViewport?.removeEventListener("scroll", update);
    };
  }, []);
  return viewport;
}

/* ── Header ──────────────────────────────────────────────────────────── */
function HomeHeader({
  theme, onToggleTheme, voice, connection, sidecarOnline, bridgeOnline,
  bridgeHealth, visionSidecarOnline, visionHealth, frigateMetrics, cameraLabels,
  sim, muteState, onUnmuteClick, onOpenPeople, onOpenIntelligence,
  onOpenVideoLabeler, onOpenApartment, onOpenPerceptionLab, onOpenBench, benchVerified, onOpenLights, onOpenSimulationControls, aiStackState, metrics,
  serviceProfile, onOpenRemoteProfile, peopleButtonRef, mobile = false, unified = false,
  onExplainLastAnswer, onCopyTranscript, onNewConversation, conversationCopyState, conversationCopyDisabledReason,
  chatSourceLine = "",
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  // Phase 5: the header dropdown is an overlay layer — topmost-only Escape
  // closes it and focus lands on the first menuitem on open. trap:false so
  // Tab leaves the menu naturally; ArrowUp/Down/Home/End roam menuitems via
  // onMenuKeyDown on the menu container (menuitem buttons stay untouched).
  const menuRef = useRef(null);
  window.HomeOverlay.useOverlayLayer({
    key: "header-menu",
    active: menuOpen,
    onEscape: () => setMenuOpen(false),
    rootRef: menuRef,
    trap: false,
    initialFocus: "first",
  });
  const onMenuKeyDown = (e) => {
    const root = menuRef.current;
    if (!root) return;
    const items = Array.from(root.querySelectorAll('[role="menuitem"]'));
    if (!items.length) return;
    const idx = items.indexOf(document.activeElement);
    let next = null;
    if (e.key === "ArrowDown") next = idx < 0 ? items[0] : items[(idx + 1) % items.length];
    else if (e.key === "ArrowUp") next = idx < 0 ? items[items.length - 1] : items[(idx - 1 + items.length) % items.length];
    else if (e.key === "Home") next = items[0];
    else if (e.key === "End") next = items[items.length - 1];
    if (next) { e.preventDefault(); next.focus(); }
  };
  const isLive = voice.state !== "inactive" && voice.state !== "no-mic";
  // Phase B F0-08: surface sidecar/bridge offline as a warning pill.
  // sidecarOnline = false means SSE chat-tee is broken → assistant
  // replies won't reach the feed even if HA fires. bridgeOnline = false
  // means voice mode is broken (no identity/media events, no s2s WS).
  // Both null = unknown (first probe pending) — hide pill.
  const sidecarDown = sidecarOnline === false;
  const bridgeDown = window.homeVoiceEnabled?.() === true && bridgeOnline === false;
  // Tray v5: global header state is now layered. "online" means
  // core app + HA + bridge + sidecar all reachable. If HA is online
  // but a downstream is down, we show "degraded" (not "offline") so
  // the header doesn't contradict the drawer's live AI metrics.
  const isDegraded = connection === "online" && (sidecarDown || bridgeDown);
  const statusText =
    connection === "online" && !isDegraded  ? "online"     :
    isDegraded                              ? "degraded"   :
    connection === "connecting"             ? "connecting" :
    connection === "auth_invalid"           ? (window.HomeServe?.active ? "unavailable" : "bad token") : "offline";
  const showWarn = isDegraded;
  const warnText = sidecarDown && bridgeDown ? "voice + chat offline"
                 : sidecarDown ? "chat-tee offline"
                 : bridgeDown ? "voice bridge offline" : "";
  const iconBtn = {
    background: "transparent", border: "none", padding: 4, cursor: "pointer",
    color: "var(--hg-fg-3)",
    display: "inline-flex", alignItems: "center", justifyContent: "center",
    lineHeight: 0,
    minWidth: 24,
    minHeight: 24,
    boxSizing: "border-box",
  };
  const navChipBtn = {
    /* Explicit reset — never use the all-properties inline reset: at inline
       priority it defeats the .hg-focusable focus ring and .hg-mobile-touch
       target size (audit: keyboard focus was invisible app-wide). */
    appearance: "none",
    margin: 0,
    font: "inherit",
    textAlign: "inherit",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    border: "1px solid var(--hg-border)",
    color: "var(--hg-fg-1)",
    background: "rgba(138,190,255,0.055)",
    padding: mobile ? "0 8px" : "3px 8px",
    borderRadius: 5,
    fontFamily: "'Geist Mono', monospace",
    fontSize: mobile ? 9 : 9.5,
    letterSpacing: "0.08em",
    textTransform: "lowercase",
    cursor: "pointer",
    minHeight: mobile ? 38 : 28,
    flexShrink: 0,
    boxSizing: "border-box",
  };
  const hoverBright = (e) => { e.currentTarget.style.color = "var(--hg-fg-0)"; };
  const hoverWarn   = (e) => { e.currentTarget.style.color = "var(--hg-warn)"; };
  const unhover     = (e) => { e.currentTarget.style.color = "var(--hg-fg-3)"; };
  const chipMax = mobile ? "min(142px, 36vw)" : "none";
  const actionMenuItem = {
    appearance: "none",
    background: "none",
    border: "none",
    margin: 0,
    font: "inherit",
    color: "inherit",
    textAlign: "inherit",
    minHeight: mobile ? 40 : 36,
    padding: mobile ? "0 13px" : "0 12px",
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    color: "var(--hg-fg-1)",
    borderBottom: "1px solid var(--hg-border-soft)",
    cursor: "pointer",
    fontFamily: "'Geist Mono', monospace",
    fontSize: mobile ? 10 : 9.5,
    letterSpacing: "0.075em",
    textTransform: "lowercase",
    lineHeight: 1.1,
  };
  const actionMenu = (
    <span style={{
      position: "relative",
      display: "inline-flex",
      flexShrink: 0,
      zIndex: menuOpen ? 120 : "auto",
    }}>
      <button
        type="button"
        aria-label={mobile ? "Open mobile actions" : "Open app actions"}
        aria-expanded={menuOpen ? "true" : "false"}
        className="hg-focusable hg-mobile-touch"
        onClick={() => setMenuOpen((open) => !open)}
        style={{
          ...iconBtn,
          width: mobile ? 38 : 32,
          height: mobile ? 38 : 32,
          border: "1px solid var(--hg-border)",
          borderRadius: mobile ? 6 : 5,
          background: "var(--hg-input-bg)",
        }}
      >
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M3 4.5h10M3 8h10M3 11.5h10" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
        </svg>
      </button>
      {menuOpen && (
        <>
          <div
            aria-hidden="true"
            onClick={() => setMenuOpen(false)}
            style={{
              position: "fixed",
              inset: 0,
              zIndex: 79,
              cursor: "default",
              background: "transparent",
            }}
          />
          <div
            role="menu"
            ref={menuRef}
            onKeyDown={onMenuKeyDown}
            style={{
              position: "absolute",
              top: mobile ? "calc(100% + 6px)" : "calc(100% + 8px)",
              right: 0,
              zIndex: 80,
              width: mobile ? "min(218px, calc(100vw - 22px))" : 226,
              maxHeight: mobile ? "min(330px, calc(100dvh - 92px))" : "min(360px, calc(100vh - 86px))",
              overflowY: "auto",
              background: "var(--hg-bg-1)",
              border: "1px solid var(--hg-border)",
              borderRadius: 8,
              boxShadow: "0 16px 46px rgba(0,0,0,0.50)",
            }}
          >
            {serviceProfile && onOpenRemoteProfile && !mobile && (
              <button
                type="button"
                role="menuitem"
                aria-label="Remote profile"
                style={actionMenuItem}
                onClick={() => runMenuAction(onOpenRemoteProfile)}
              >
                profile - {serviceProfile.shortLabel}
              </button>
            )}
            {onOpenPeople && !mobile && <button type="button" role="menuitem" ref={peopleButtonRef} style={actionMenuItem} onClick={() => runMenuAction(onOpenPeople)}>people</button>}
            {onOpenApartment && !mobile && <button type="button" role="menuitem" style={actionMenuItem} onClick={() => runMenuAction(onOpenApartment)}>apartment</button>}
            {onOpenPerceptionLab && <button type="button" role="menuitem" style={actionMenuItem} onClick={() => runMenuAction(onOpenPerceptionLab)}>Perception Lab</button>}
            {onOpenLights && <button type="button" role="menuitem" style={actionMenuItem} onClick={() => runMenuAction(onOpenLights)}>{mobile ? "lights + travel mode" : "lights"}</button>}
            {onOpenIntelligence && !mobile && <button type="button" role="menuitem" style={actionMenuItem} onClick={() => runMenuAction(onOpenIntelligence)}>intelligence</button>}
            {onOpenVideoLabeler && <button type="button" role="menuitem" style={actionMenuItem} onClick={() => runMenuAction(onOpenVideoLabeler)}>video labeler</button>}
            {onToggleTheme && !mobile && <button type="button" role="menuitem" style={actionMenuItem} onClick={() => runMenuAction(onToggleTheme)}>{theme === "dark" ? "light mode" : "dark mode"}</button>}
            {sim?.active && onOpenSimulationControls && <button type="button" role="menuitem" style={actionMenuItem} onClick={() => runMenuAction(onOpenSimulationControls)}>simulation</button>}
          </div>
        </>
      )}
    </span>
  );
  function runMenuAction(fn) {
    setMenuOpen(false);
    fn?.();
  }
  const connectionStatusNode = (
    <span style={{
      display: "inline-flex",
      alignItems: "center",
      gap: 6,
      flexShrink: 0,
      minWidth: 0,
      maxWidth: mobile ? 86 : 150,
      overflow: "hidden",
      color: connection === "auth_invalid" ? "var(--hg-warn)"
        : isDegraded ? "var(--hg-warn)"
        : "var(--hg-fg-3)",
    }}>
      {/* Phase 1 bugfix: dot pulses ice-blue while a voice session is
          live (mic open OR speaking), while the adjacent label keeps
          the connection state readable in the quieter left header. */}
      <ConnectionDot state={isLive ? "live" : isDegraded ? "degraded" : connection} />
      <span title={isDegraded ? warnText : ""} style={{
        minWidth: 0,
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        fontFamily: "'Geist Mono', monospace",
        fontSize: mobile ? 8 : 10,
        letterSpacing: "0.12em",
      }}>{statusText}</span>
    </span>
  );
  if (unified) return <header className="apt-ui-chat-header">
    {chatSourceLine && <span className="apt-ui-chat-model" title={chatSourceLine}>{chatSourceLine}</span>}
    <span className="apt-ui-chat-source" title={sim?.active ? "Authored simulation; no hardware output" : warnText || `Home Assistant ${statusText}`}>
      {sim?.active ? "Simulation" : "Home Assistant"} <span className="apt-ui-badge" data-state={sim?.active ? "modeled" : statusText}>{sim?.active ? "authored" : statusText}</span>
    </span>
    {showWarn && <span className="apt-ui-chat-warning" role="status">{warnText}</span>}
    {muteState?.muted && <button type="button" className="apt-ui-button is-small" onClick={onUnmuteClick}>Muted · clear</button>}
    <span className="apt-ui-chat-header-actions">
      {onOpenRemoteProfile && <button type="button" className="apt-ui-button is-small" onClick={onOpenRemoteProfile}>Connection</button>}
      {onOpenBench && <button type="button" className="apt-ui-button is-small" onClick={onOpenBench}>Bench</button>}
      {actionMenu}
    </span>
    <window.HomeChatHeaderActions onExplain={onExplainLastAnswer} onCopy={onCopyTranscript}
      onNewConversation={onNewConversation} copyDisabledReason={conversationCopyDisabledReason} />
    {conversationCopyState && <span className="apt-ui-chat-copy-status" role="status">{conversationCopyState}</span>}
  </header>;
  return (
    <header
      data-tauri-drag-region
      style={{
        display: "flex", alignItems: mobile ? "center" : "baseline", gap: mobile ? 6 : 12,
        padding: mobile
          ? "calc(8px + env(safe-area-inset-top, 0px)) 10px 8px"
          : "16px 20px 14px",
        borderBottom: "1px solid var(--hg-border-soft)",
        background: "var(--hg-bg-0)",
        fontFamily: "'Geist Mono', ui-monospace, monospace",
        userSelect: "none",
        flexWrap: "nowrap",
        minWidth: 0,
      }}
    >
      <div data-tauri-drag-region style={{ display: "flex", flexDirection: "column", lineHeight: 1.05, pointerEvents: "none", minWidth: mobile ? 72 : "auto", flexShrink: 0 }}>
        <span style={{
          fontFamily: "'Geist', system-ui, sans-serif",
          fontSize: mobile ? 16 : 17, fontWeight: 500, color: "var(--hg-fg-0)",
          letterSpacing: "-0.02em",
        }}>home</span>
        {mobile && (
          <span style={{ marginTop: 4 }}>
            {connectionStatusNode}
          </span>
        )}
        {!mobile && <span style={{
          fontFamily: "'Geist Mono', monospace",
          fontSize: 8.5, letterSpacing: "0.24em",
          fontWeight: 500, color: "var(--hg-fg-4)", marginTop: 3,
        }}>engineered lighting</span>}
      </div>
      {!mobile && connectionStatusNode}
      <span style={{
        marginLeft: "auto",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "flex-end",
        gap: mobile ? 6 : 10,
        fontSize: 11.5,
        minWidth: 0,
        flex: "0 1 auto",
        flexWrap: "nowrap",
        overflow: mobile && !menuOpen ? "hidden" : "visible",
      }}>
        {/* Phase B F0-08: backend liveness warning pill. Only renders
            when HA itself is online but a downstream service (sidecar
            chat-tee OR bridge for voice) is unreachable. */}
        {showWarn && (
          <span role="status" title={warnText} style={{
            display: "inline-flex", alignItems: "center", gap: 5,
            border: "1px solid var(--hg-warn)",
            color: "var(--hg-warn)",
            padding: mobile ? "6px 7px" : "2px 7px",
            borderRadius: 2,
            fontFamily: "'Geist Mono', monospace",
            fontSize: 9,
            letterSpacing: "0.12em",
            textTransform: "uppercase",
            maxWidth: chipMax,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            boxSizing: "border-box",
            minHeight: mobile ? 30 : "auto",
          }}>
            <span style={{
              width: 6, height: 6, borderRadius: 999,
              background: "var(--hg-warn)",
              animation: "hgPulse 2s ease-in-out infinite",
            }} />
            {warnText}
          </span>
        )}
        {/* A-1 + F-18 (Addendum 27) — capability-flag chip. Derives
            per-capability health from buildStackList(aiStackState,
            metrics) and renders a precise impact chip ("vision offline
            · face captions + describe_clip unavailable") instead of
            the existing vague pills. Hidden when everything is ok.
            Color tracks worst status: offline = crit, degraded = warn.
            Tooltip lists every degraded/offline capability with its
            impact text. Mounted AFTER the existing showWarn pill so
            during a major outage (e.g., sidecar + vllm both down)
            both render: upstream first, capability detail second. */}
        {(() => {
          if (sim?.active) return null;        // sim mode: skip — fixture services may be empty
          if (!window.buildStackList || !window.summarizeCapabilityHealth) return null;
          let summary;
          try {
            let services = window.buildStackList(aiStackState, metrics);
            if (window.deriveRuntimeServiceHealth) {
              services = window.deriveRuntimeServiceHealth(services, {
                connection,
                sidecarOnline,
                bridgeOnline,
                bridgeHealth,
                visionSidecarOnline,
                visionHealth,
                frigateMetrics,
                cameraLabels,
              });
            }
            summary = window.summarizeCapabilityHealth(services);
          } catch { return null; }
          if (!summary) return null;           // all ok — hide
          const isCrit = summary.worst_status === "offline";
          const color = isCrit ? "var(--hg-crit)" : "var(--hg-warn)";
          return (
            <span role="status" title={summary.tooltip_text} style={{
              display: mobile ? "none" : "inline-flex", alignItems: "center", gap: 5,
              border: `1px solid ${color}`,
              color,
              padding: "2px 7px",
              borderRadius: 2,
              fontFamily: "'Geist Mono', monospace",
              fontSize: 9,
              letterSpacing: "0.12em",
              textTransform: "uppercase",
              cursor: "help",
              maxWidth: chipMax,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}>
              <span style={{
                width: 6, height: 6, borderRadius: 999,
                background: color,
                animation: isCrit ? "hgPulse 1.4s ease-in-out infinite" : "none",
              }} />
              {summary.chip_text}
            </span>
          );
        })()}
        {muteState?.muted && (
          <button
            type="button"
            onClick={onUnmuteClick}
            title={`Jarvis muted (${muteState.reason || "active"}) — click to clear manual/timer mute`}
            style={{
              appearance: "none",
              background: "none",
              margin: 0,
              font: "inherit",
              display: "inline-flex", alignItems: "center", gap: 5,
              border: "1px solid var(--hg-fg-3)",
              color: "var(--hg-fg-2)",
              padding: "2px 7px",
              borderRadius: 2,
              fontFamily: "'Geist Mono', monospace",
              fontSize: 9,
              letterSpacing: "0.12em",
              textTransform: "uppercase",
              cursor: "pointer",
              maxWidth: chipMax,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            <span style={{
              width: 6, height: 6, borderRadius: 999,
              background: "var(--hg-fg-2)",
            }} />
            muted · {muteState.reason || "active"}
          </button>
        )}
        {/* Simulation Mode pill — unmissable amber chip so the designer
            (or anyone) instantly knows the data is mocked. */}
        {sim?.active && (
          <button
            type="button"
            onClick={onOpenSimulationControls}
            aria-label="Open simulation controls"
            title="Simulation Mode - open controls"
            className="hg-focusable hg-mobile-touch"
            style={{
              appearance: "none",
              background: "none",
              border: "none",
              margin: 0,
              padding: 0,
              font: "inherit",
              display: "inline-flex",
              alignItems: "center",
              cursor: "pointer",
              minHeight: mobile ? 30 : 24,
              flexShrink: 0,
            }}
          >
          <span title="Simulation Mode — everything you see is mocked. Type /simulation off to exit." style={{
            display: "inline-flex", alignItems: "center", gap: 5,
            border: "1px solid var(--hg-warn)",
            color: "var(--hg-warn)",
            padding: "2px 7px",
            borderRadius: 2,
            fontFamily: "'Geist Mono', monospace",
            fontSize: 9,
            letterSpacing: "0.12em",
            textTransform: "uppercase",
            maxWidth: chipMax,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}>
            <span style={{
              width: 6, height: 6, borderRadius: 999,
              background: "var(--hg-warn)",
            }} />
            {mobile ? "sim" : `sim · ${sim.scenario || "—"}`}
          </span>
          </button>
        )}
        {/* Phase 1.5b: SEEN identity pill removed from header. The
            face-rec affordances live below now — name chip in the
            vision drawer, named perception line in the chat feed.
            The header stays clean. */}
        {onOpenPeople && mobile && (
          <button
            type="button"
            ref={peopleButtonRef}
            aria-label="Open people view"
            title="people - identities and relationships"
            className="hg-focusable hg-mobile-touch"
            onClick={onOpenPeople}
            style={navChipBtn}
            onMouseEnter={hoverBright}
            onMouseLeave={(e) => { e.currentTarget.style.color = "var(--hg-fg-1)"; }}
          >
            <span>people</span>
          </button>
        )}
        {onOpenApartment && (
          <button
            type="button"
            aria-label="Open apartment view"
            title="apartment - spatial command center"
            className="hg-focusable hg-mobile-touch"
            onClick={onOpenApartment}
            style={navChipBtn}
            onMouseEnter={hoverBright}
            onMouseLeave={(e) => { e.currentTarget.style.color = "var(--hg-fg-1)"; }}
          >
            <span>{mobile ? "apt" : "apartment"}</span>
          </button>
        )}
        {onOpenPerceptionLab && <button type="button" aria-label="Open Perception Lab" className="hg-focusable hg-mobile-touch" onClick={onOpenPerceptionLab} style={navChipBtn}>Perception Lab</button>}
        {/* The bench console. A link out, not an embed: the console is a
            safety-audited surface with its own eight test suites, and an
            iframe of it would be a hub client whenever Home is running -
            permanently satisfying the dead-man that exists to disarm a board
            nobody is watching. It opens in its own tab and stays itself. */}
        {onOpenBench && (
          <button
            type="button"
            aria-label="Open bench console"
            title={benchVerified
              ? "gimbal - the bench commissioning console on this machine"
              : "gimbal - opens the bench console on this machine, if one is running (cannot be checked from a https page)"}
            className="hg-focusable hg-mobile-touch"
            onClick={onOpenBench}
            style={navChipBtn}
            onMouseEnter={hoverBright}
            onMouseLeave={(e) => { e.currentTarget.style.color = "var(--hg-fg-1)"; }}
          >
            <svg width="12" height="12" viewBox="0 0 400 400" aria-hidden="true" style={{ marginRight: 5 }}>
              <circle cx="130" cy="230" r="38" fill="currentColor" />
              <rect x="192" y="130" width="76" height="200" rx="38" fill="currentColor" />
            </svg>
            <span>gimbal</span>
          </button>
        )}
        {!mobile && actionMenu}
        {IS_TAURI && (
          <>
            <button
              aria-label="Minimize"
              className="hg-focusable"
              onClick={winMinimize}
              style={iconBtn}
              onMouseEnter={hoverBright} onMouseLeave={unhover}
            >
              <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                <path d="M2 6h8" stroke="currentColor" strokeWidth="1" strokeLinecap="round" />
              </svg>
            </button>
            <button
              aria-label="Close"
              className="hg-focusable"
              onClick={winClose}
              style={iconBtn}
              onMouseEnter={hoverWarn} onMouseLeave={unhover}
            >
              <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                <path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" strokeWidth="1" strokeLinecap="round" />
              </svg>
            </button>
          </>
        )}
      </span>
    </header>
  );
}

const SPATIAL_CHAT_RAIL_WIDTH = "clamp(352px, 19vw, 388px)";

function SpatialModeRail({
  active,
  theme,
  opsVisible,
  onHome,
  onCameras,
  onPeople,
  onIntelligence,
  onPerceptionLab,
  onLights,
  onOps,
  onToggleTheme,
}) {
  const items = [
    { id: "home", label: "home", title: "Spatial home", onClick: onHome, tone: "var(--hg-ice)" },
    { id: "cameras", label: "cams", title: "Camera review", onClick: onCameras, tone: "var(--hg-ice-bright)" },
    { id: "people", label: "people", title: "People tracking", onClick: onPeople, tone: "var(--hg-ice)" },
    { id: "intel", label: "atlas", title: "Intelligence Atlas", onClick: onIntelligence, tone: "var(--hg-ice)" },
    { id: "perceptionLab", label: "lab", title: "Perception Lab", onClick: onPerceptionLab, tone: "var(--hg-ice)" },
    { id: "lights", label: "lights", title: "Lighting lab", onClick: onLights, tone: "var(--hg-warn)" },
    { id: "ops", label: "ops", title: opsVisible ? "Hide operational tray" : "Show operational tray", onClick: onOps, tone: "var(--hg-fg-2)" },
  ];
  const activeId = active || "home";
  const railBg = "rgba(2,4,7,0.34)";
  const railBorder = "rgba(184,216,255,0.065)";
  const itemBg = "rgba(255,255,255,0.018)";
  return (
    <nav
      aria-label="Spatial workspace"
      style={{
        position: "absolute",
        left: 16,
        top: 96,
        bottom: 96,
        width: 50,
        zIndex: 4,
        display: "flex",
        flexDirection: "column",
        alignItems: "stretch",
        gap: 4,
        padding: 4,
        border: `1px solid ${railBorder}`,
        borderRadius: 7,
        background: railBg,
        backdropFilter: "blur(18px)",
        boxShadow: "0 18px 52px rgba(0,0,0,0.30)",
      }}
    >
      {items.map((item) => {
        const isActive = item.id === activeId;
        return (
          <button
            key={item.id}
            type="button"
            className="hg-focusable"
            title={item.title}
            aria-pressed={isActive}
            onClick={item.onClick}
            style={{
              width: "100%",
              height: 37,
              border: `1px solid ${isActive ? item.tone : "transparent"}`,
              borderRadius: 5,
              background: isActive ? "rgba(138,190,255,0.09)" : itemBg,
              color: isActive ? "var(--hg-fg-0)" : "var(--hg-fg-3)",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: 4,
              cursor: "pointer",
              fontFamily: "'Geist Mono', monospace",
              fontSize: 9.5,
              lineHeight: 1,
              letterSpacing: "0.04em",
              textTransform: "lowercase",
              userSelect: "none",
            }}
          >
            <span style={{
              width: 5,
              height: 5,
              borderRadius: 999,
              background: isActive ? item.tone : "var(--hg-fg-4)",
              boxShadow: isActive ? `0 0 12px ${item.tone}` : "none",
              opacity: isActive ? 1 : 0.56,
            }} />
            <span>{item.label}</span>
          </button>
        );
      })}
      <div style={{ flex: 1 }} />
      <button
        type="button"
        aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
        className="hg-focusable"
        title={theme === "dark" ? "Light mode" : "Dark mode"}
        onClick={onToggleTheme}
        style={{
          width: "100%",
          height: 34,
          border: "1px solid transparent",
          borderRadius: 6,
          background: itemBg,
          color: "var(--hg-fg-2)",
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          cursor: "pointer",
        }}
      >
        {theme === "dark" ? <IconSun size={14} /> : <IconMoon size={14} />}
      </button>
    </nav>
  );
}

function SimulationControlsDialog({ open, sim, onClose }) {
  const scenarios = useMemo(() => {
    if (!open) return [];
    try {
      const rows = window.SimScenarios?.list?.() || [];
      return rows
        .map((s) => ({ id: String(s?.id || "").trim(), description: String(s?.description || "").trim() }))
        .filter((s) => s.id);
    } catch {
      return [];
    }
  }, [open, sim?.scenario]);

  // Overlay layer: topmost-only Escape + focus trap via HomeOverlay (no
  // per-dialog window keydown listener).
  const panelRef = useRef(null);
  window.HomeOverlay.useOverlayLayer({
    key: "sim-controls",
    active: !!(open && sim?.active),
    onEscape: () => onClose?.(),
    rootRef: panelRef,
    trap: true,
    initialFocus: "first",
  });

  if (!open || !sim?.active) return null;

  const current = sim.scenario || "healthy";
  const rows = scenarios.length ? scenarios : [{ id: current, description: "" }];
  const hasCurrent = rows.some((s) => s.id === current);
  const switchScenario = (id) => {
    if (!id) return;
    if (typeof sim.setScenario === "function") sim.setScenario(id);
    else sim.activate?.(id);
  };
  const scenarioButton = (active) => ({
    minHeight: 44,
    display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10,
    width: "100%",
    border: `1px solid ${active ? "var(--hg-warn)" : "var(--hg-border)"}`,
    background: active ? "rgba(245, 158, 11, 0.12)" : "transparent",
    color: active ? "var(--hg-warn)" : "var(--hg-fg-1)",
    padding: "7px 8px",
    borderRadius: 4,
    fontFamily: "'Geist Mono', monospace",
    fontSize: 10,
    letterSpacing: 0,
    cursor: "pointer",
    textAlign: "left",
  });
  const actionButton = {
    minHeight: 44,
    minWidth: 44,
    border: "1px solid var(--hg-border)",
    background: "transparent",
    color: "var(--hg-fg-1)",
    padding: "6px 9px",
    borderRadius: 4,
    fontFamily: "'Geist Mono', monospace",
    fontSize: 10,
    letterSpacing: 0,
    cursor: "pointer",
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Simulation controls"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose?.(); }}
      style={{ position: "fixed", inset: 0, zIndex: 90, pointerEvents: "auto" }}
    >
      <div
        ref={panelRef}
        className="hg-fade"
        onMouseDown={(e) => e.stopPropagation()}
        style={{
          position: "absolute",
          top: 48,
          right: 14,
          width: "min(380px, calc(100vw - 28px))",
          maxHeight: "min(620px, calc(100vh - 68px))",
          display: "flex",
          flexDirection: "column",
          gap: 10,
          overflow: "hidden",
          background: "var(--hg-bg-1)",
          border: "1px solid var(--hg-warn)",
          borderRadius: 6,
          boxShadow: "0 18px 50px rgba(0,0,0,0.45)",
          padding: 12,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <div style={{
            color: "var(--hg-warn)",
            fontFamily: "'Geist Mono', monospace",
            fontSize: 11,
            letterSpacing: "0.12em",
            textTransform: "uppercase",
          }}>simulation</div>
          <button
            type="button"
            aria-label="Close simulation controls"
            onClick={onClose}
            style={{ ...actionButton, padding: "4px 8px" }}
          >x</button>
        </div>

        <div style={{
          display: "grid",
          gridTemplateColumns: "1fr auto auto",
          gap: 6,
          alignItems: "center",
        }}>
          <select
            aria-label="Simulation scenario"
            value={hasCurrent ? current : ""}
            onChange={(e) => switchScenario(e.target.value)}
            style={{
              minHeight: 44,
              minWidth: 0,
              background: "var(--hg-bg-0)",
              color: "var(--hg-fg-0)",
              border: "1px solid var(--hg-border)",
              borderRadius: 4,
              padding: "6px 8px",
              fontFamily: "'Geist Mono', monospace",
              fontSize: 10,
            }}
          >
            {!hasCurrent && <option value="">{current}</option>}
            {rows.map((s) => <option key={s.id} value={s.id}>{s.id}</option>)}
          </select>
          <button type="button" onClick={() => sim.reset?.()} style={actionButton}>reset</button>
          <button type="button" onClick={() => { sim.deactivate?.(); onClose?.(); }} style={actionButton}>exit</button>
        </div>

        <div className="hg-scroll" style={{ overflowY: "auto", display: "grid", gap: 6, paddingRight: 2 }}>
          {rows.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => switchScenario(s.id)}
              style={scenarioButton(s.id === current)}
              title={s.description || s.id}
            >
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{s.id}</span>
              {s.id === current && <span aria-hidden="true">active</span>}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

function ConnectionDot({ state }) {
  const toneMap = {
    online: "live", live: "live",
    connecting: "pending",
    offline: "error",
    degraded: "warn",
  };
  return <StatusDot tone={toneMap[state] || "idle"} size={5} />;
}

/* ── WelcomeBanner — Phase 1 identity UX ─────────────────────────────
 *
 * Two trigger paths feed this:
 *   1. ARRIVAL — bridge fires {type:"presence", event:"arrived", display_name}
 *      via either WS or chat-tee SSE when person.<X> flips not_home → home.
 *      Always fires, ignores cooldown. The strongest signal.
 *   2. SESSION-START — when app boots with a recent high-confidence face
 *      identity (within 5 min) AND no recent welcome (welcomedAt > 2h ago).
 *
 * Both auto-dismiss after 8 seconds or after the user interacts.
 *
 * Time-of-day phrasing for greetings — only "Good morning" inside the
 * 6am-9pm window so we don't say "Good morning" at 3am.
 */
const WELCOMED_AT_KEY = "hg-welcomedAt";
function getGreeting(name) {
  const h = new Date().getHours();
  if (h >= 6 && h < 12) return `Good morning, ${name}.`;
  if (h >= 12 && h < 17) return `Good afternoon, ${name}.`;
  if (h >= 17 && h < 21) return `Good evening, ${name}.`;
  return `Hey ${name}.`;
}

/* (Removed) DebugPanel — its functionality moved into MetricsStrip
 * expanded view so trace + bridge health live next to GPU/VRAM/CPU
 * (single drawer, no floating overlay). See MetricsStrip for the
 * current implementation. */
// eslint-disable-next-line no-unused-vars
function _DebugPanel_REMOVED_({ metricsBase, bridgeHealth }) {
  const [summary, setSummary] = useState(null);
  const [latest, setLatest] = useState(null);
  const [err, setErr] = useState(null);
  useEffect(() => {
    if (!metricsBase) return undefined;
    let cancelled = false;
    const fetchData = async () => {
      try {
        const [sRes, lRes] = await Promise.all([
          fetch(`${metricsBase}/traces/summary?window=1h`, { cache: "no-store" }),
          fetch(`${metricsBase}/traces/latest?n=1`, { cache: "no-store" }),
        ]);
        if (cancelled) return;
        if (sRes.ok) setSummary(await sRes.json());
        if (lRes.ok) {
          const j = await lRes.json();
          setLatest(j.traces?.[j.traces.length - 1] || null);
        }
        setErr(null);
      } catch (e) {
        if (!cancelled) setErr(String(e.message || e));
      }
    };
    fetchData();
    const id = setInterval(fetchData, 5000);
    return () => { cancelled = true; clearInterval(id); };
  }, [metricsBase]);
  const fmtMs = (v) => (v == null || v === 0) ? "—" : `${Math.round(v)}ms`;
  const stages = [
    { key: "t_parakeet_done", label: "STT (Parakeet)" },
    { key: "t_pipeline_start", label: "pipeline start" },
    { key: "t_pipeline_intent_end", label: "pipeline end" },
    { key: "t_synth_start", label: "synth start" },
    { key: "t_synth_done", label: "synth done" },
    { key: "t_first_audio_sent", label: "ttfa" },
    { key: "t_done", label: "turn done" },
  ];
  return (
    <div className="hg-fade" style={{
      position: "fixed",
      top: 60,
      right: 12,
      width: 320,
      maxHeight: "calc(100vh - 84px)",
      overflowY: "auto",
      background: "var(--hg-bg-1)",
      border: "1px solid var(--hg-border)",
      borderRadius: 4,
      padding: 14,
      zIndex: 99,
      fontFamily: "'Geist Mono', monospace",
      fontSize: 10,
      lineHeight: 1.5,
      boxShadow: "0 8px 24px rgba(0,0,0,0.4)",
    }}>
      <div style={{
        textTransform: "uppercase",
        letterSpacing: "0.18em",
        color: "var(--hg-fg-3)",
        marginBottom: 10,
        borderBottom: "1px solid var(--hg-border-soft)",
        paddingBottom: 6,
      }}>debug · latency</div>
      {err && (
        <div style={{ color: "var(--hg-warn)", marginBottom: 8 }}>err · {err.slice(0, 60)}</div>
      )}
      {/* Bridge health snapshot */}
      {bridgeHealth && (
        <div style={{ marginBottom: 12 }}>
          <div style={{ color: "var(--hg-fg-3)", marginBottom: 4 }}>bridge</div>
          <div style={{ color: "var(--hg-fg-1)" }}>
            uptime {Math.floor((bridgeHealth.uptime_s || 0) / 60)}m ·
            {" "}rooms {bridgeHealth.rooms_loaded || 0} ·
            {" "}media {bridgeHealth.media_players_registered || 0}
          </div>
          <div style={{ color: bridgeHealth.warmup_complete ? "var(--hg-fg-2)" : "var(--hg-warn)" }}>
            warmup {bridgeHealth.warmup_complete ? "done" : "in progress"} ·
            {" "}ha {bridgeHealth.ha_connected ? "✓" : "✗"} ·
            {" "}tts {bridgeHealth.tts_engine || "—"}
          </div>
          {bridgeHealth.stale_media_integrations && bridgeHealth.stale_media_integrations.length > 0 && (
            <div style={{ color: "var(--hg-warn)" }}>
              ⚠ {bridgeHealth.stale_media_integrations.length} stale media
            </div>
          )}
        </div>
      )}
      {/* Last turn breakdown */}
      {latest && (
        <div style={{ marginBottom: 12 }}>
          <div style={{ color: "var(--hg-fg-3)", marginBottom: 4 }}>
            last turn · {latest.is_voice ? "voice" : "text"}{latest.cold ? " · cold" : " · warm"}
          </div>
          <div style={{ color: "var(--hg-fg-2)", marginBottom: 4, fontSize: 9 }}>
            {(latest.user_text || "").slice(0, 40)}
          </div>
          {stages.map(({ key, label }) => (
            <div key={key} style={{ display: "grid", gridTemplateColumns: "1fr auto", color: "var(--hg-fg-1)" }}>
              <span style={{ color: "var(--hg-fg-3)" }}>{label}</span>
              <span>{fmtMs(latest[key])}</span>
            </div>
          ))}
        </div>
      )}
      {/* p50 summary */}
      {summary && summary.stamps && (
        <div>
          <div style={{ color: "var(--hg-fg-3)", marginBottom: 4 }}>
            p50 / p90 (n={summary.count})
          </div>
          {stages.map(({ key, label }) => {
            const s = summary.stamps[key];
            if (!s) return null;
            return (
              <div key={key} style={{ display: "grid", gridTemplateColumns: "1fr auto auto", columnGap: 8, color: "var(--hg-fg-1)" }}>
                <span style={{ color: "var(--hg-fg-3)" }}>{label}</span>
                <span>{fmtMs(s.p50)}</span>
                <span style={{ color: "var(--hg-fg-3)" }}>{fmtMs(s.p90)}</span>
              </div>
            );
          })}
          {summary.ttfa_ms && (
            <div style={{
              marginTop: 8, paddingTop: 6,
              borderTop: "1px solid var(--hg-border-soft)",
              display: "grid", gridTemplateColumns: "1fr auto auto", columnGap: 8,
              color: "var(--hg-ice-bright)",
            }}>
              <span>ttfa (voice)</span>
              <span>{fmtMs(summary.ttfa_ms.p50)}</span>
              <span>{fmtMs(summary.ttfa_ms.p90)}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function WelcomeBanner({ identity, arrival, onDismiss }) {
  const [bannerText, setBannerText] = useState(null);
  const [bannerKey, setBannerKey] = useState(0);

  // Arrival path — always fires, regardless of welcomedAt cooldown.
  useEffect(() => {
    if (!arrival || !arrival.display_name) return;
    const name = arrival.display_name;
    const greeting = getGreeting(name);
    setBannerText(`Welcome back. ${greeting}`);
    setBannerKey((k) => k + 1);
    try {
      localStorage.setItem(WELCOMED_AT_KEY, String(Date.now() / 1000));
    } catch {}
  }, [arrival && arrival.ts, arrival && arrival.display_name]);

  // Session-start path — checks recent face match + cooldown on mount.
  useEffect(() => {
    if (!identity || !identity.name) return;
    if (identity.confidence_band !== "high") return;
    const ageS = (Date.now() / 1000) - (identity.ts || 0);
    if (ageS > 300) return; // 5 min freshness
    let welcomedAt = 0;
    try {
      welcomedAt = parseFloat(localStorage.getItem(WELCOMED_AT_KEY) || "0");
    } catch {}
    const cooldownExpired = (Date.now() / 1000 - welcomedAt) > 7200; // 2h
    if (!cooldownExpired) return;
    setBannerText(getGreeting(identity.name));
    setBannerKey((k) => k + 1);
    try {
      localStorage.setItem(WELCOMED_AT_KEY, String(Date.now() / 1000));
    } catch {}
    // Intentionally only runs on first match per mount — onMount semantics.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Auto-dismiss after 8 seconds.
  useEffect(() => {
    if (!bannerText) return;
    const t = setTimeout(() => {
      setBannerText(null);
      if (typeof onDismiss === "function") onDismiss();
    }, 8000);
    return () => clearTimeout(t);
  }, [bannerKey]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!bannerText) return null;
  return (
    <div
      key={bannerKey}
      role="status"
      style={{
        padding: "10px 20px",
        borderBottom: "1px solid var(--hg-border-soft)",
        background: "var(--hg-bg-0)",
        fontFamily: "'Geist Mono', ui-monospace, monospace",
        fontSize: 12,
        color: "var(--hg-ice-bright)",
        letterSpacing: "0.04em",
        display: "flex",
        alignItems: "center",
        gap: 10,
        animation: "hg-fade 320ms ease-out",
      }}
    >
      <span style={{
        width: 6, height: 6, borderRadius: 999,
        background: "var(--hg-ice-bright)",
        boxShadow: "0 0 6px var(--hg-ice-glow)",
      }}/>
      <span>{bannerText}</span>
    </div>
  );
}

/* ── Metrics: collapsed strip + expandable mini-dashboard ───────────── */
function Sparkline({ data, color = "var(--hg-fg-1)", height = 28, suffix = "" }) {
  if (!data || data.length < 2) return null;
  const w = 100, h = height;
  const min = Math.min(...data), max = Math.max(...data);
  const span = max - min || 1;
  const step = w / (data.length - 1);
  const pts = data.map((v, i) => `${(i * step).toFixed(1)},${(h - ((v - min) / span) * (h - 4) - 2).toFixed(1)}`).join(" ");
  const last = data[data.length - 1];
  return (
    <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" style={{ width: "100%", height, display: "block" }}>
      <polyline points={pts} fill="none" stroke={color} strokeWidth="1" vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={w} cy={h - ((last - min) / span) * (h - 4) - 2} r="1.5" fill={color} />
    </svg>
  );
}

function MetricTile({ label, value, suffix, history, color, accent }) {
  return (
    <div style={{
      padding: "10px 12px 8px",
      borderRight: "1px solid var(--hg-border-soft)",
      display: "flex", flexDirection: "column", gap: 4,
      minWidth: 0,
    }}>
      <div style={{
        fontFamily: "'Geist Mono', monospace", fontSize: 9, letterSpacing: "0.18em",
        textTransform: "uppercase", color: "var(--hg-fg-5)",
      }}>{label}</div>
      <div style={{
        display: "flex", alignItems: "baseline", gap: 3,
        fontFamily: "'Geist Mono', monospace", fontVariantNumeric: "tabular-nums",
      }}>
        <span style={{ fontSize: 16, color: accent || "var(--hg-fg-0)", fontWeight: 500 }}>{value}</span>
        {suffix && <span style={{ fontSize: 10, color: "var(--hg-fg-4)" }}>{suffix}</span>}
      </div>
      <Sparkline data={history} color={color || "var(--hg-fg-3)"} height={20} />
    </div>
  );
}

/* ── Metrics Tray v2 ────────────────────────────────────────────────────
 *
 * The previous Phase 2 implementation used a chaotic visual vocabulary
 * (BigBar with rainbow hues, StatusDotGrid, WaterfallTrace per-stage
 * hue rotation, MetricTile sparklines mixed in one drawer). Tray v2
 * replaces all of it with the strict primitives from home-metrics.jsx
 * (HmSection / HmMeterRow / HmTimelineRow / HmStatusLine / HmHealthDot
 * / HmEmptyState / HmMeterGroup). Single accent color, single bar style,
 * consistent typography, consistent spacing. Data subscriptions
 * (metrics, bridgeHealth, networkMetrics, visionHealth, hostMetrics,
 * traceSummary, lastTrace) are unchanged — only presentation is rewritten.
 */

/* Health-tone helper — distills a metric into ok/warn/crit/idle for
 * the section-header HealthDot and the collapsed view. */
function _toneFromPct(pct, warnAt = 70, critAt = 90) {
  if (pct == null || !isFinite(pct)) return "idle";
  if (pct > critAt) return "crit";
  if (pct > warnAt) return "warn";
  return "ok";
}

function _aiBoxTone(metrics, bridgeHealth) {
  if (window.homeVoiceEnabled?.() === true && !bridgeHealth?.ha_connected) return "warn";
  const vramPct = metrics.vramMax ? (metrics.vram / metrics.vramMax) * 100 : null;
  return _toneFromPct(vramPct);
}

function _homeTone(hostMetrics, frigateMetrics) {
  // If neither HAOS host nor Frigate stats are wired, the section is idle.
  if (!hostMetrics && !frigateMetrics) return "idle";
  if (!hostMetrics) return "ok"; // Only Frigate present — healthy by default.
  const max = Math.max(hostMetrics.cpu ?? 0, hostMetrics.ram ?? 0, hostMetrics.disk ?? 0);
  return _toneFromPct(max);
}

function _networkTone(networkMetrics) {
  if (!networkMetrics?.udm && (!networkMetrics?.switches || networkMetrics.switches.length === 0)) return "idle";
  const samples = [];
  if (networkMetrics.udm) {
    if (networkMetrics.udm.cpu != null) samples.push(networkMetrics.udm.cpu);
    if (networkMetrics.udm.mem != null) samples.push(networkMetrics.udm.mem);
  }
  for (const sw of networkMetrics.switches || []) {
    if (sw.cpu != null) samples.push(sw.cpu);
    if (sw.mem != null) samples.push(sw.mem);
  }
  if (!samples.length) return "ok";
  return _toneFromPct(Math.max(...samples));
}

function _aiStackDepHealthItem(aiStackOnline, aiStackState, statusError = null) {
  if (aiStackOnline === false) {
    return { label: "ai stack", state: "unreachable", tone: "crit" };
  }
  if (aiStackOnline !== true) {
    return { label: "ai stack", state: "unknown", tone: "idle" };
  }
  const overall = aiStackState?.overall;
  if (!overall) {
    if (statusError === "auth") {
      return { label: "ai stack", state: "auth failed", tone: "crit" };
    }
    if (statusError === "rate_limited") {
      return { label: "ai stack", state: "rate limited", tone: "warn" };
    }
    if (statusError) {
      return { label: "ai stack", state: "status unavailable", tone: "warn" };
    }
    return { label: "ai stack", state: "no token", tone: "idle" };
  }
  const tone =
    overall === "ready" ? "ok" :
    overall === "warming" || overall === "partial" ||
    overall === "starting" || overall === "stopping" ? "warn" :
    overall === "offline" || overall === "down" || overall === "error" ? "crit" :
    "idle";
  return { label: "ai stack", state: overall, tone };
}

function _escapeRegexPart(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function _cameraOccupancyRegex(cameraIds = []) {
  const ids = [...new Set((cameraIds || []).map((id) => String(id || "").trim()).filter(Boolean))];
  if (!ids.length) return null;
  return new RegExp(`^binary_sensor\\.(${ids.map(_escapeRegexPart).join("|")})_([a-z0-9_]+)_occupancy$`);
}

function _matchCameraOccupancyEntity(cameraIds, entityId) {
  const re = _cameraOccupancyRegex(cameraIds);
  const m = entityId && re ? String(entityId).match(re) : null;
  if (!m) return null;
  const label = m[2];
  if (label === "all") return null;
  const nice = label.replace(/_/g, " ").trim();
  return nice ? { camera: m[1], label: nice } : null;
}

function cameraLabelsFromStates(cameraIds, states = []) {
  const next = {};
  for (const s of states || []) {
    const match = _matchCameraOccupancyEntity(cameraIds, s?.entity_id);
    if (!match || s.state !== "on") continue;
    (next[match.camera] ||= new Set()).add(match.label);
  }
  return Object.fromEntries(
    Object.entries(next).map(([k, v]) => [k, [...v].sort()])
  );
}

function updateCameraLabelsFromEvent(cameraIds, prev = {}, ev) {
  const d = ev?.data;
  const match = _matchCameraOccupancyEntity(cameraIds, d?.entity_id);
  if (!match) return prev;
  const cur = new Set(prev?.[match.camera] || []);
  if (d?.new_state?.state === "on") cur.add(match.label);
  else cur.delete(match.label);
  const next = { ...(prev || {}) };
  if (cur.size) next[match.camera] = [...cur].sort();
  else delete next[match.camera];
  return next;
}

/* Tiny presentational footer for the External Reasoning provider —
 * shown under the AI Stack card in the AI tab when a key is configured.
 * Reads from window.__EXTERNAL_STATS (rolling 20-call buffer) so it
 * updates whenever MetricsStrip re-renders (~15s poll cycle). */
function _ExternalProviderFooter() {
  const stats = window.__EXTERNAL_STATS || [];
  const provider = window.openaiProvider;
  if (!provider) return null;
  const recent = stats.slice(-1)[0];
  const okCalls = stats.filter((s) => s.ok).length;
  const failCalls = stats.length - okCalls;
  // p50 latency over the OK calls.
  const okLats = stats.filter((s) => s.ok && typeof s.latencyMs === "number").map((s) => s.latencyMs).sort((a, b) => a - b);
  const p50 = okLats.length ? okLats[Math.floor(okLats.length / 2)] : null;
  let tone = "idle";
  if (recent) {
    if (!recent.ok && (recent.error === "auth_failed" || recent.error === "http_error")) tone = "crit";
    else if (!recent.ok)                                                                   tone = "warn";
    else if (Date.now() - recent.ts < 30 * 60 * 1000)                                       tone = "ok";
  }
  const color =
    tone === "ok"   ? "var(--hg-ice-bright)" :
    tone === "warn" ? "var(--hg-warn)"       :
    tone === "crit" ? "var(--hg-crit)"       :
                       "var(--hg-fg-5)";
  return (
    <div style={{
      fontFamily: "'Geist Mono', ui-monospace, monospace",
      fontSize: 9.5,
      letterSpacing: "0.06em",
      color: "var(--hg-fg-5)",
      padding: "4px 12px",
      background: "var(--hg-bg-1, rgba(255,255,255,0.02))",
      border: "1px solid var(--hg-border-soft)",
      borderRadius: 4,
      display: "flex",
      alignItems: "center",
      gap: 8,
      flexWrap: "wrap",
    }}>
      <span style={{ color }}>●</span>
      <span style={{ fontWeight: 600, letterSpacing: "0.12em", textTransform: "uppercase" }}>external</span>
      <span>·</span>
      <span>{provider.name || "openai"}</span>
      {p50 != null && (<>
        <span>·</span>
        <span>p50 <span style={{ color: "var(--hg-fg-2)" }}>{p50}ms</span></span>
      </>)}
      <span>·</span>
      <span>{okCalls} ok{failCalls > 0 ? ` · ${failCalls} fail` : ""}</span>
      {recent && !recent.ok && (<>
        <span>·</span>
        <span style={{ color: "var(--hg-warn)" }}>last: {recent.error || "fail"}</span>
      </>)}
    </div>
  );
}

/* ── MetricsStrip v4 ────────────────────────────────────────────────────
 *
 * Designed product surface. Status strip always visible, tabs with
 * pill-style active state, content composed from Cards. Each tab
 * answers ONE question.
 *
 *   NOW:     "what's happening in my house right now?"
 *   AI:      "is the model healthy?"
 *   HOME:    "where are people / what does HA see?"
 *   NETWORK: "is the network healthy?"
 *
 * Last voice turn lives in AI (it's historical, not "now").
 */
function MetricsStrip({
  metrics, metricsHistory, metricsBase,
  bridgeHealth, networkMetrics, visionSidecarOnline, visionHealth, hostMetrics,
  frigateMetrics,
  // Tray v5: connection-state signals threaded through so the AI tab's
  // dependency-health strip can render plain-language status for the
  // AI Box (sidecarOnline) and Bridge (bridgeOnline) without re-polling.
  connection = "offline",
  sidecarOnline = null,
  bridgeOnline = null,
  // AI Stack Control (Phase 1): the supervisor-driven umbrella status.
  // Both polled in home-app.jsx and passed down so the AiStackCard
  // doesn't duplicate the 15-s heartbeat. See home-ai-stack.jsx.
  aiStackOnline = null,
  aiStackState = null,
  aiStackStatusError = null,
  roomContext,
  voice, identity, media,
  recentPerceptions = [],
  cameraLabels = {},
  // Sim Mode: trace state is now controlled by HomeApp (lifted from
  // internal state) so simulation scenarios can inject mock traces.
  // In live mode the trace-poll effect below writes to these via the
  // setters provided as props.
  traceSummary = null,
  lastTrace = null,
  setTraceSummary = () => {},
  setLastTrace = () => {},
  // Addendum 16 F-2: callback fired with the FULL trace array on each
  // poll so HomeApp's lab writer can backfill missed traces (was: only
  // the most recent was passed via setLastTrace, dropping any trace
  // that landed between the 5 s polls).
  onTracesFetched = () => {},
  // Addendum 17: routing-log entries fetched from HA, used by HomeApp
  // to backfill EXTERNAL turns into the lab history. External turns
  // bypass vLLM entirely (sidecar never sees them), so without this
  // hook the lab undercounts conversation activity.
  onRoutingLogFetched = () => {},
  // Proactive-assistant coordinator UI state (home-proactive.jsx) — a
  // single status row in the AI tab. { phase, away, reason, room, ... }
  proactive = null,
  onProactiveAction = () => {},
  simActive = false,
  // Lab tab (Addendum 10) — buffer refs lifted from HomeApp + a tick
  // to trigger re-render on sample/turn append.
  labTurnsRef = { current: [] },
  labSamplesRef = { current: [] },
  labTick = 0,
  // HA token + endpoint — passed for diag-pane log streaming (future)
  // AND routing-log poll (Addendum 17, external-turn visibility).
  token = "",
  endpoint = "",
  dockMode = false,
  mobile = false,
}) {
  const TRAY_EXPANDED_KEY = dockMode ? "hg-spatial-tray-expanded-v1" : "hg-tray-expanded-v1";
  const TRAY_TAB_KEY = dockMode ? "hg-spatial-tray-tab-v1" : "hg-tray-tab-v1";
  const TRAY_VALID_TABS = new Set(["ai", "infra", "trace"]);
  const [expanded, setExpanded] = useState(() => {
    if (dockMode) return false;
    try { return window.localStorage.getItem(TRAY_EXPANDED_KEY) === "1"; }
    catch { return false; }
  });
  // Tray v5: `ai` is the most important tab — it answers "is the AI ready,
  // responsive, healthy" in 3 seconds. `now` was removed because once
  // perception/occupancy left the drawer, it duplicated `ai`'s dependency
  // strip. `home` was renamed `infra` because "home" clashes with the
  // app brand. Tab order: ai · infra · network.
  const [activeTab, setActiveTab] = useState(() => {
    try {
      const stored = window.localStorage.getItem(TRAY_TAB_KEY);
      return TRAY_VALID_TABS.has(stored) ? stored : "ai";
    } catch { return "ai"; }
  });
  const [diagOpen, setDiagOpen] = useState(false);

  // Drag-resizable tray body. Persisted to localStorage so it survives
  // reloads. Initial value reads from storage; clamped at use site.
  const TRAY_HEIGHT_KEY = dockMode ? "hg-spatial-tray-height-v1" : "hg-tray-height-v1";
  const TRAY_MIN_HEIGHT = dockMode ? 118 : 160;
  const TRAY_MAX_HEIGHT_VH = 0.85; // 85% of viewport
  const [trayHeight, setTrayHeight] = useState(() => {
    try {
      const v = parseInt(window.localStorage.getItem(TRAY_HEIGHT_KEY) || "", 10);
      if (Number.isFinite(v) && v >= TRAY_MIN_HEIGHT) return v;
    } catch {}
    return dockMode ? 138 : 340;
  });
  const trayDragStateRef = useRef(null);
  const onTrayHandlePointerDown = useCallback((e) => {
    e.preventDefault();
    // Capture pointer so dragging works outside the handle's bounds.
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch {}
    trayDragStateRef.current = {
      startY: e.clientY,
      startHeight: trayHeight,
      pointerId: e.pointerId,
    };
  }, [trayHeight]);
  const onTrayHandlePointerMove = useCallback((e) => {
    const st = trayDragStateRef.current;
    if (!st || st.pointerId !== e.pointerId) return;
    // Drag UP increases height (tray grows upward), drag DOWN shrinks it.
    const delta = st.startY - e.clientY;
    const maxH = Math.floor(window.innerHeight * TRAY_MAX_HEIGHT_VH);
    const next = Math.max(TRAY_MIN_HEIGHT, Math.min(maxH, st.startHeight + delta));
    setTrayHeight(next);
  }, []);
  const onTrayHandlePointerUp = useCallback((e) => {
    const st = trayDragStateRef.current;
    if (!st || st.pointerId !== e.pointerId) return;
    trayDragStateRef.current = null;
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch {}
    try { window.localStorage.setItem(TRAY_HEIGHT_KEY, String(trayHeight)); } catch {}
  }, [trayHeight]);
  useEffect(() => {
    try { window.localStorage.setItem(TRAY_EXPANDED_KEY, expanded ? "1" : "0"); } catch {}
  }, [expanded]);
  useEffect(() => {
    if (!TRAY_VALID_TABS.has(activeTab)) return;
    try { window.localStorage.setItem(TRAY_TAB_KEY, activeTab); } catch {}
  }, [activeTab]);

  // Shared adapter: /conversations/recent OR /conversations/stream entry
  // → trace with pre-built 2-stage breakdown (prefill / gen) derived
  // from ttft_observed_ms. Used by BOTH the 5s poll (warm-start +
  // SSE fallback) AND the SSE subscriber (real-time per Addendum 29
  // Change 1).
  const mapSidecarEntryToTrace = useCallback((e) => {
    const totalMs = e.upstream_ms || 0;
    const ttft = e.ttft_observed_ms || 0;
    const prefillMs = Math.min(ttft, totalMs);
    const genMs = Math.max(0, totalMs - prefillMs);
    // CRITICAL: use the sidecar's REAL wall-clock timestamp (e.ts is unix
    // seconds, e.t_request_started is monotonic seconds — we want e.ts).
    // Old code used `Date.now() - totalMs` which assumed the turn just
    // ended; but entries from /conversations/recent can be 30+ seconds
    // old. The mismatch put the turn's [startedAt, endedAt] window in
    // the wrong time slice, so real GPU samples (which have correct
    // wall-clock t) fell outside it and never aggregated into the per-
    // turn anchors. Result: GPU/CPU lines showed flat for turns that
    // really did use the GPU heavily. Fall back to Date.now() only when
    // ts is missing (very old / non-conformant entries).
    let tEnd;
    if (typeof e.ts === "number" && e.ts > 0) {
      tEnd = e.ts * 1000;            // sidecar ts is seconds
    } else {
      tEnd = Date.now();
    }
    const tStart = tEnd - totalMs;
    return {
      turn_id: e.id,
      user_text: e.user || "",
      // Change 5: dual-line tooltip needs both sides.
      assistant_text: e.assistant || "",
      // Change 4: pass tool_calls through so multi-round grouping can
      // splice tool segments between consecutive rounds.
      tool_calls: Array.isArray(e.tool_calls) ? e.tool_calls : [],
      t_done: totalMs,
      stages: [
        { label: "prefill", ms: prefillMs, startedAt: tStart,             endedAt: tStart + prefillMs },
        { label: "gen",     ms: genMs,     startedAt: tStart + prefillMs, endedAt: tEnd                },
      ],
      cold: false,
    };
  }, []);

  useEffect(() => {
    // Sim Mode: skip the real trace polling — fixtures are injected
    // directly via the lifted setters.
    if (simActive) return undefined;
    if (!expanded || !metricsBase) return undefined;
    if (activeTab !== "now" && activeTab !== "ai" && activeTab !== "trace" && !diagOpen) return undefined;
    let cancelled = false;
    const tick = async () => {
      try {
        // Sidecar-side: 2026-05-18 fix — sidecar exposes /conversations/recent
        // (not /traces/latest, which was a planned-but-never-shipped path).
        // /traces/summary also doesn't exist; we derive a minimal summary
        // from the entries client-side.
        // HA-side: routing log (every conversation, including external
        // which bypasses vLLM and produces no sidecar trace).
        const fetches = [
          tauriFetch(`${metricsBase}/conversations/recent?n=50`, { cache: "no-store" }),
        ];
        const wantRoutingLog = !!(endpoint && token);
        if (wantRoutingLog) {
          fetches.push(
            tauriFetch(
              `${endpoint.replace(/\/+$/, "")}/api/extended_openai_conversation/routing_log?tail=50`,
              { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" },
            ),
          );
        }
        const results = await Promise.all(fetches);
        if (cancelled) return;
        const [l, r] = results;
        if (l && l.ok) {
          const j = await l.json();
          const entries = Array.isArray(j.entries) ? j.entries : [];
          const traces = entries.map(mapSidecarEntryToTrace);
          // Derive a tiny summary so existing consumers of setTraceSummary
          // keep working (count + p50 of LLM ms is enough for the rail).
          if (traces.length > 0) {
            const llmMsList = traces.map((t) => t.t_done).sort((a, b) => a - b);
            const p50 = llmMsList[Math.floor(llmMsList.length / 2)] || 0;
            setTraceSummary({ count: traces.length, p50_llm_ms: p50, window_s: 3600 });
            setLastTrace(traces[traces.length - 1]);
            onTracesFetched(traces);
          }
        }
        if (r && r.ok) {
          const j = await r.json();
          const entries = Array.isArray(j.entries) ? j.entries : [];
          if (entries.length > 0) onRoutingLogFetched(entries);
        }
      } catch (e) {
        console.warn("[metrics] trace poll failed:", e?.message || e);
      }
    };
    tick();
    const id = setInterval(tick, 5000);
    return () => { cancelled = true; clearInterval(id); };
  }, [expanded, activeTab, diagOpen, metricsBase, simActive, endpoint, token, mapSidecarEntryToTrace]);

  // Addendum 29 Change 1: SSE subscription for real-time turn arrival.
  // The sidecar broadcasts every completion via /conversations/stream;
  // subscribing means new turns reach the lab tab within ~200ms of the
  // LLM call finishing instead of waiting up to 5s for the next poll.
  // The 5s poll above stays as warm-start (initial render) + SSE
  // fallback (reconnects on error with exponential backoff).
  useEffect(() => {
    if (simActive) return undefined;
    if (!expanded || !metricsBase) return undefined;
    if (activeTab !== "now" && activeTab !== "ai" && activeTab !== "trace" && !diagOpen) return undefined;
    // EventSource is available in WebView2; create once per (tab,base)
    // and tear down on cleanup. Don't use EventSource if it's missing
    // (older webviews, test envs): fall through to poll-only.
    if (typeof EventSource === "undefined") {
      console.warn("[trace-sse] EventSource not available — falling back to 5s poll");
      return undefined;
    }
    let cancelled = false;
    let es = null;
    let backoffMs = 1000;
    const maxBackoffMs = 30000;
    let reconnectTimer = null;
    const url = `${metricsBase.replace(/\/+$/, "")}/conversations/stream`;
    const connect = () => {
      if (cancelled) return;
      try {
        es = new EventSource(url);
      } catch (err) {
        console.warn("[trace-sse] EventSource ctor failed:", err?.message || err);
        return;
      }
      es.onopen = () => {
        backoffMs = 1000;
        if (typeof window !== "undefined") {
          window.__SSE_TRACE_CONNECTED = true;
          window.__SSE_TRACE_CONNECT_TS = Date.now();
        }
      };
      es.onmessage = (ev) => {
        if (cancelled) return;
        try {
          const entry = JSON.parse(ev.data);
          if (!entry || typeof entry !== "object") return;
          const trace = mapSidecarEntryToTrace(entry);
          // Track event-arrival timestamps so the autonomous probe
          // (AV29-1 cross-correlation) can detect missed turns.
          if (typeof window !== "undefined") {
            window.__SSE_TRACE_LAST_EVENT_TS = Date.now();
            window.__SSE_TRACE_EVENT_COUNT = (window.__SSE_TRACE_EVENT_COUNT || 0) + 1;
          }
          // Reuse the bulk handler so dedup + persistence are identical.
          onTracesFetched([trace]);
          // Also set lastTrace so consumers that watched the poll's
          // single-turn signal continue working.
          setLastTrace(trace);
        } catch (parseErr) {
          // Malformed event — ignore, but log once for diagnostics.
          console.warn("[trace-sse] parse fail:", parseErr?.message);
        }
      };
      es.onerror = () => {
        if (cancelled) return;
        if (typeof window !== "undefined") {
          window.__SSE_TRACE_CONNECTED = false;
          window.__SSE_TRACE_LAST_ERROR_TS = Date.now();
        }
        try { es && es.close(); } catch {}
        es = null;
        // Reconnect with exponential backoff. Poll path keeps running
        // in parallel so even sustained SSE outage doesn't block trace
        // updates entirely — they just slow back down to ~5s cadence.
        reconnectTimer = setTimeout(connect, backoffMs);
        backoffMs = Math.min(maxBackoffMs, backoffMs * 2);
      };
    };
    connect();
    return () => {
      cancelled = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      try { es && es.close(); } catch {}
      if (typeof window !== "undefined") {
        window.__SSE_TRACE_CONNECTED = false;
      }
    };
  }, [expanded, activeTab, diagOpen, metricsBase, simActive, mapSidecarEntryToTrace, onTracesFetched]);

  /* ── Derived state ───────────────────────────────────────────────── */
  const aiTone = _aiBoxTone(metrics, bridgeHealth);
  const homeTone = _homeTone(hostMetrics, frigateMetrics);
  const netTone = _networkTone(networkMetrics);

  const voiceState = voice?.state || "inactive";
  const aiPhrase =
    voiceState === "listening"   ? "listening"
    : voiceState === "transcribing" ? "transcribing"
    : voiceState === "thinking"  ? "thinking"
    : voiceState === "speaking"  ? "speaking"
    : voiceState === "ready"     ? "ready"
    : bridgeHealth?.warmup_complete === false ? "warming"
    : "idle";
  const aiIsTransient = ["listening", "transcribing", "thinking", "speaking"].includes(voiceState);

  const lastActivity = identity?.name && identity?.camera
    ? { name: identity.name, room: identity.camera.replace(/_/g, " ") }
    : null;
  const lastActivityAge = identity?.ts
    ? Math.max(0, Math.floor(Date.now() / 1000 - identity.ts))
    : null;

  let warnChip = null;
  if (bridgeHealth && !bridgeHealth.ha_connected) {
    warnChip = { text: "ha down", tone: "crit" };
  } else if (networkMetrics?.switches?.some((sw) => (sw.mem || 0) > 90)) {
    warnChip = { text: "switch ram high", tone: "warn" };
  }

  const ttfaP50 = traceSummary?.ttfa_ms?.p50 != null ? Math.round(traceSummary.ttfa_ms.p50) : null;
  const ttfaP90 = traceSummary?.ttfa_ms?.p90 != null ? Math.round(traceSummary.ttfa_ms.p90) : null;

  // Tray v6: network tab dropped — without app↔HA / app↔AI-box latency
  // or throughput instrumentation, the network tab was just UniFi device
  // CPU/RAM (low signal). AI Box / HAOS / Bridge reachability lives in
  // the AI tab's dep-strip now. UniFi diagnostics retained in /diag.
  // Lab tab tier — derive once so we can set the tab warn flag.
  const _labBaseline = window.computeBaseline
    ? window.computeBaseline(labTurnsRef.current)
    : { p50: null, hasBaseline: false };
  const _labTier = window.deriveLabTier
    ? window.deriveLabTier(metrics, aiStackState, lastTrace, _labBaseline)
    : { tier: "ready" };
  const _labWarn = _labTier.tier !== "ready" && _labTier.tier !== "warming";

  const tabs = [
    { id: "ai",      label: "ai",    warn: _labWarn },
    { id: "infra",   label: "infra", warn: homeTone === "warn" || homeTone === "crit" },
    { id: "trace",   label: "trace" },
  ];

  useEffect(() => {
    if (activeTab === "intel") setActiveTab("ai");
  }, [activeTab]);

  // Active room derived from identity. Falls back to last-active per
  // RoomContextStore if available.
  const activeRoom = identity?.camera || null;
  const activeRoomMedia = activeRoom ? media?.[activeRoom] : null;
  const roomContextRows = (() => {
    const rooms = roomContext && typeof roomContext.rooms === "object" ? roomContext.rooms : null;
    if (!rooms) return [];
    return Object.entries(rooms).map(([room, data]) => {
      const d = data || {};
      const personNames = Array.isArray(d.persons)
        ? d.persons.map((p) => p?.identity?.name || p?.name || "").filter(Boolean)
        : [];
      const occupant = d.occupant || d.identity || d.person || personNames.join(", ");
      const occupied = d.occupied === true || !!occupant;
      const mediaLabel = typeof d.media === "string"
        ? d.media
        : (d.media?.title || d.media?.app_name || null);
      return {
        room,
        occupant: occupant || (occupied ? "occupied" : ""),
        ageS: d.age_s ?? d.age_seconds ?? d.perception_age_seconds ?? null,
        media: mediaLabel,
      };
    }).sort((a, b) => {
      const ao = !!a.occupant;
      const bo = !!b.occupant;
      if (ao !== bo) return ao ? -1 : 1;
      return a.room.localeCompare(b.room);
    });
  })();

  /* ── Tab renderers ───────────────────────────────────────────────── */

  // Tray v5 helpers — formatting for the v5-redesigned cards.
  const fmtAge = (s) => {
    if (s == null || !isFinite(s)) return null;
    if (s < 60) return `${Math.round(s)}s ago`;
    if (s < 3600) return `${Math.round(s / 60)}m ago`;
    return `${Math.round(s / 3600)}h ago`;
  };
  const fmtUptime = (s) => {
    if (!s || !isFinite(s)) return null;
    if (s < 60) return `${Math.round(s)}s`;
    if (s < 3600) return `${Math.round(s / 60)}m`;
    return `${Math.round(s / 3600)}h`;
  };

  // Dependency-health states for the strip atop the AI tab. Plain-language
  // labels; tone drives the dot color and the value color.
  //   Model            → metrics.model + warmup status (was MODEL card, v6 folded here)
  //   AI Stack         → aiStackState.overall (NEW — umbrella status; see home-ai-stack.jsx)
  //   metrics-sidecar  → sidecarOnline / unknown / offline (RENAMED from "ai box")
  //   HAOS             → connection + bridgeHealth.ha_connected, with a degraded fork
  //   Bridge           → bridgeOnline + warmup_complete + uptime
  //   TTS              → bridgeHealth.tts_engine name when bridge healthy; else unknown
  //   Frigate          → frigateMetrics non-null OR camera labels flowing → online
  const depStates = (() => {
    const items = [];
    // Model — folded in from the old MODEL card. The state value is the
    // model name itself; tone reflects ready/warming/degraded/offline.
    let modelTone = "idle", modelState = "unknown";
    if (hasLiveModelName(metrics.model)) {
      modelState = metrics.model;
      if (window.homeVoiceEnabled?.() === true && bridgeOnline === false) modelTone = "crit";
      else if (bridgeHealth?.ha_connected === false) modelTone = "warn";
      else if (bridgeHealth?.warmup_complete === false) modelTone = "warn";
      else modelTone = "ok";
    }
    items.push({ label: "model", state: modelState, tone: modelTone });
    // AI Stack — umbrella status across vLLM / STT / TTS / sidecars on the
    // Ubuntu AI box, as reported by the stack-supervisor on :8093.
    // Distinct from the "metrics-sidecar" chip below (which reports only
    // the chat-tee :8092 liveness) — this is the whole-stack rollup.
    items.push(_aiStackDepHealthItem(aiStackOnline, aiStackState, aiStackStatusError));
    // metrics-sidecar (was "ai box" — renamed so it no longer overlaps
    // with the new "ai stack" umbrella; this chip is just the :8092
    // /healthz reachability check).
    if (sidecarOnline === true) items.push({ label: "metrics-sidecar", state: "online", tone: "ok" });
    else if (sidecarOnline === false) items.push({ label: "metrics-sidecar", state: "offline", tone: "crit" });
    else items.push({ label: "metrics-sidecar", state: "unknown", tone: "idle" });
    // HAOS
    const haUp = connection === "online";
    const bridgeSeesHa = window.homeVoiceEnabled?.() === true ? bridgeHealth?.ha_connected : haUp;
    if (haUp && bridgeSeesHa) items.push({ label: "haos", state: "connected", tone: "ok" });
    else if (haUp || bridgeSeesHa) items.push({ label: "haos", state: "degraded", tone: "warn" });
    else if (connection === "auth_invalid") items.push({ label: "haos", state: window.HomeServe?.active ? "unavailable" : "bad token", tone: "crit" });
    else items.push({ label: "haos", state: "offline", tone: "crit" });
    // Bridge — value carries uptime when warm, plain state otherwise
    const upStr = fmtUptime(bridgeHealth?.uptime_s);
    if (window.homeVoiceEnabled?.() !== true) items.push({ label: "bridge", state: "disabled", tone: "idle" });
    else if (bridgeOnline === false) items.push({ label: "bridge", state: "offline", tone: "crit" });
    else if (bridgeHealth?.warmup_complete === true) {
      items.push({ label: "bridge", state: upStr ? `warm · ${upStr}` : "warm", tone: "ok" });
    }
    else if (bridgeHealth?.warmup_complete === false) items.push({ label: "bridge", state: "warming", tone: "warn" });
    else items.push({ label: "bridge", state: "unknown", tone: "idle" });
    // TTS
    if (window.homeVoiceEnabled?.() !== true) items.push({ label: "tts", state: "disabled", tone: "idle" });
    else if (bridgeOnline === false) items.push({ label: "tts", state: "offline", tone: "crit" });
    else if (bridgeHealth?.tts_engine) items.push({ label: "tts", state: bridgeHealth.tts_engine, tone: "ok" });
    else items.push({ label: "tts", state: "unknown", tone: "idle" });
    // Frigate — proxy: stats sensors populated OR camera labels arriving in last 60s
    const labelsFlowing = cameraLabels && Object.keys(cameraLabels).length > 0;
    if (frigateMetrics || labelsFlowing) items.push({ label: "frigate", state: "online", tone: "ok" });
    else items.push({ label: "frigate", state: "unknown", tone: "idle" });
    return items;
  })();

  const renderAi = () => {
    // AI tab — migrated to display the 3 lab components: pressured
    // banner + 8-service grid + 4 resource pills. Composes the same
    // pieces HmLabTab used to render directly. The Lab tab now keeps
    // only the chart card + summary header + diag pane.
    if (!window.LabBanner || !window.LabStackList || !window.LabResPills
        || !window.deriveLabTier || !window.buildStackList) {
      return (
        <div style={{
          padding: "20px 0", fontFamily: "'Geist Mono', monospace",
          fontSize: 10.5, color: "var(--hg-fg-3)", textAlign: "center",
        }}>lab components not loaded</div>
      );
    }
    const _baseline = window.computeBaseline
      ? window.computeBaseline(labTurnsRef.current)
      : null;
    const _tier = window.deriveLabTier(metrics, aiStackState, lastTrace, _baseline);
    let _services = window.buildStackList(aiStackState, metrics);
    if (window.deriveRuntimeServiceHealth) {
      _services = window.deriveRuntimeServiceHealth(_services, {
        connection,
        sidecarOnline,
        bridgeOnline,
        bridgeHealth,
        visionSidecarOnline,
        visionHealth,
        frigateMetrics,
        cameraLabels,
      });
    }
    // Banner action dispatcher (e.g., 'stop ai models' on the pressured
    // banner) — delegates to HomeStackActions. Supervisor URL is the
    // metrics-sidecar host on port 8093.
    const _supervisorUrl = (() => {
      const base = metricsBase || metricsBaseFromEndpoint(endpoint);
      return supervisorBaseFromEndpoint(base, endpoint);
    })();
    const _stackToken =
      (typeof window !== "undefined" && window.__STACK_TOKEN) ||
      "";
    const _onBannerAction = async (verb) => {
      const HSA = window.HomeStackActions;
      if (!HSA || !_supervisorUrl || !_stackToken) {
        addEvent({
          kind: "system", tone: "warn",
          text: "stack supervisor not configured — set token via /stack-token",
        });
        return;
      }
      let result;
      if (verb === "stopStack")      result = await HSA.stop({ supervisorUrl: _supervisorUrl, stackToken: _stackToken });
      else if (verb === "start")     result = await HSA.start({ supervisorUrl: _supervisorUrl, stackToken: _stackToken });
      else if (verb === "restart")   result = await HSA.restart({ supervisorUrl: _supervisorUrl, stackToken: _stackToken });
      else if (verb === "freeGpu")   result = await HSA.freeGpu({ supervisorUrl: _supervisorUrl, stackToken: _stackToken });
      else return;
      if (result && !result.ok) {
        addEvent({
          kind: "system", tone: "warn",
          text: `${verb} failed: ${result.error || ("HTTP " + (result.status || "?"))}`,
        });
      } else if (result && result.ok) {
        addEvent({ kind: "system", text: `${verb}: dispatched`, tone: "ok" });
      }
    };
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        {window.ProactiveStatusLine && (
          <window.ProactiveStatusLine proactive={proactive} onAction={onProactiveAction} />
        )}
        {window.AiStackCard && (
          <window.AiStackCard
            aiStackOnline={aiStackOnline}
            aiStackState={aiStackState}
            aiStackStatusError={aiStackStatusError}
            /* Sim Mode: scenarios mock the supervisor via aiStackOnline /
               aiStackState; window.__STACK_TOKEN is real-infra config with no
               sim meaning, so treat the token as configured — otherwise the
               real "AI STACK NOT CONFIGURED / STACK_TOKEN" warning leaks into
               simulated snapshots. Dispatches stay safe: HomeStackActions
               goes through tauriFetch, which is blocked under __SIM_ACTIVE. */
            tokenConfigured={simActive || !!_stackToken}
            supervisorUrl={_supervisorUrl}
            stackToken={_stackToken}
          />
        )}
        <window.LabBanner banner={_tier.banner} onAction={_onBannerAction} />
        {window.LabStackPane
          ? <window.LabStackPane services={_services} metrics={metrics} />
          : <window.LabStackList services={_services} /> /* fallback if helpers missing */}
        <window.LabResPills metrics={metrics} />
      </div>
    );
  };


  // Tray v6: renderInfra cleanup pass.
  //   - Frigate CPU dropped: it's a per-thread sum (e.g. 341% = 3.41
  //     cores' worth) that overlaps the HAOS HOST CPU which already
  //     covers everything running on the LattePanda.
  //   - MEDIA INTEGRATIONS card dropped: low-signal under normal use.
  //     stale-media counts surface in the HA BRIDGE card as warn chips.
  //   - HAOS RAM falls back to absolute GB when System Monitor doesn't
  //     expose the `_percent` variant.
  //   - HAOS card spans two-up alongside FRIGATE; HA BRIDGE goes full
  //     width below so it doesn't leave dead space.
  const renderInfra = () => {
    const stale = bridgeHealth?.stale_media_integrations || [];
    const roomsLoaded = bridgeHealth?.rooms_loaded || 0;
    const mediaRegistered = bridgeHealth?.media_players_registered || 0;
    const heartbeat = bridgeHealth?.last_trace_age_s != null
      ? fmtAge(bridgeHealth.last_trace_age_s)
      : null;
    const uptime = fmtUptime(bridgeHealth?.uptime_s);

    // Bridge/API badge
    let bridgeBadge;
    if (window.homeVoiceEnabled?.() !== true) bridgeBadge = { text: "disabled", tone: "idle" };
    else if (!bridgeHealth) bridgeBadge = { text: "offline", tone: "crit" };
    else if (bridgeHealth.ha_connected === false) bridgeBadge = { text: "degraded", tone: "warn" };
    else if (bridgeHealth.warmup_complete === false) bridgeBadge = { text: "warming", tone: "warn" };
    else if (stale.length > 0) bridgeBadge = { text: `${stale.length} stale media`, tone: "warn" };
    else bridgeBadge = { text: "connected", tone: "ok" };

    // Non-default feature flags (chips, only when interesting)
    const flagChips = [];
    if (bridgeHealth?.dry_run === true) flagChips.push({ label: "DRY RUN", tone: "warn" });
    if (bridgeHealth?.voice_rewriter === true) flagChips.push({ label: "VOICE REWRITER", tone: "ice" });
    if (bridgeHealth?.direct_dispatch === true) flagChips.push({ label: "DIRECT DISPATCH", tone: "ice" });

    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        {/* Row 1: HAOS HOST + FRIGATE side-by-side, equal-height */}
        <div style={{
          display: "grid",
          gridTemplateColumns: "1fr 1fr",
          gap: 10,
          alignItems: "stretch",
        }}>
          <HmCard title="HAOS HOST"
                  badge={hostMetrics ? null : { text: "not set up", tone: "warn" }}>
            {hostMetrics ? (
              <div style={{
                display: "flex", flexDirection: "column", gap: 10,
                height: "100%",
              }}>
                {hostMetrics.cpu != null && (
                  <HmMetricCard label="cpu" value={hostMetrics.cpu} unit="%" max={100} viz="bar" />
                )}
                {/* RAM as bar (matches CPU). If only absolute GB is known
                    (the user's System Monitor exposes raw MB, not %),
                    fall back to a heuristic 32GB total — LattePanda
                    Sigma typically ships 16-32GB; if your box is 16GB
                    the bar will read ~75% (still legible). */}
                {hostMetrics.ram != null ? (
                  <HmMetricCard label="ram" value={hostMetrics.ram} unit="%" max={100} viz="bar" />
                ) : hostMetrics.ramGb != null ? (
                  <HmMetricCard
                    label="ram"
                    value={hostMetrics.ramGb}
                    unit={`/32 gb`}
                    max={32}
                    viz="bar"
                  />
                ) : null}
                {/* spacer pushes uptime to bottom so card matches Frigate height */}
                <div style={{ flex: 1 }} />
                {hostMetrics.uptime && (
                  <HmStatRow label="uptime" value={hostMetrics.uptime} />
                )}
              </div>
            ) : (
              <HmEmptyState
                message="enable system monitor"
                action={{
                  label: "how",
                  tooltip: "HA → Settings → Devices & Services → + Add Integration → System Monitor.\nSelect processor_use, memory_use_percent, disk_use_percent.\nRestart HA if entities don't appear within 60s.",
                }} />
            )}
          </HmCard>

          <HmCard title="FRIGATE"
                  badge={frigateMetrics
                    ? { text: `${Object.keys(frigateMetrics.fps || {}).length} cameras`, tone: "ok" }
                    : { text: "5 cameras", tone: "ice" }}>
            {frigateMetrics ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                {/* Coral TPU = the only Frigate-specific compute metric;
                    overall CPU lives on the HAOS HOST card. */}
                {frigateMetrics.coralMs != null && (
                  <HmStatRow label="coral inference"
                             value={`${(Math.round(frigateMetrics.coralMs * 10) / 10).toFixed(1)} ms`}
                             tone={frigateMetrics.coralMs > 15 ? "warn" : "default"} />
                )}
                {frigateMetrics.fps && Object.keys(frigateMetrics.fps).length > 0 && (
                  <div style={{ marginTop: 4 }}>
                    {Object.entries(frigateMetrics.fps).sort(([a], [b]) => a.localeCompare(b)).map(([cam, fps]) => (
                      <HmStatRow key={cam}
                        label={cam.replace(/_/g, " ")}
                        value={`${Math.round(fps * 10) / 10} fps`} />
                    ))}
                  </div>
                )}
                {frigateMetrics.uptime && (
                  <HmStatRow label="uptime" value={frigateMetrics.uptime} />
                )}
              </div>
            ) : (
              <HmEmptyState
                message="enable stats sensors"
                action={{
                  label: "how",
                  tooltip: "Drop tools/ha_packages/frigate_stats.yaml from HomeAIVoice repo into\n/config/packages/frigate_stats.yaml on HAOS.\nEnsure configuration.yaml has:\n  homeassistant:\n    packages: !include_dir_named packages\nRestart HA. Tray auto-picks up sensor.frigate_*.",
                }} />
            )}
          </HmCard>
        </div>

        {/* HA BRIDGE / API — full width below */}
        <HmCard title="HA BRIDGE / API" badge={bridgeBadge}>
          {!bridgeHealth ? (
            <div style={{
              fontFamily: "'Geist Mono', monospace",
              fontSize: 11, color: "var(--hg-fg-5)",
            }}>bridge unreachable</div>
          ) : (
            <div style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))",
              gap: "6px 18px",
              alignItems: "baseline",
            }}>
              {uptime && <HmStatRow label="uptime" value={uptime} />}
              {heartbeat && <HmStatRow label="heartbeat" value={heartbeat} />}
              <HmStatRow label="rooms" value={roomsLoaded} />
              <HmStatRow label="media players" value={mediaRegistered} />
              {flagChips.length > 0 && (
                <div style={{
                  display: "flex", flexWrap: "wrap", gap: 4,
                  gridColumn: "1 / -1",
                  paddingTop: 6, marginTop: 2,
                  borderTop: "1px solid var(--hg-border-soft)",
                }}>
                  {flagChips.map((c) => (
                    <span key={c.label} style={{
                      fontFamily: "'Geist Mono', monospace",
                      fontSize: 9, letterSpacing: "0.1em",
                      padding: "2px 6px",
                      border: `1px solid var(--hg-${c.tone === "warn" ? "warn" : "ice"})`,
                      color: `var(--hg-${c.tone === "warn" ? "warn" : "ice-bright"})`,
                      borderRadius: 2,
                    }}>{c.label}</span>
                  ))}
                </div>
              )}
              {stale.length > 0 && (
                <div style={{
                  gridColumn: "1 / -1",
                  paddingTop: 8,
                  marginTop: 4,
                  borderTop: "1px solid var(--hg-border-soft)",
                  minWidth: 0,
                }}>
                  <div style={{
                    fontFamily: "'Geist Mono', monospace",
                    fontSize: 9,
                    letterSpacing: "0.14em",
                    textTransform: "uppercase",
                    color: "var(--hg-fg-5)",
                    marginBottom: 5,
                  }}>stale media</div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
                    {stale.slice(0, 6).map((m, i) => {
                      const entity = String(m?.entity_id || "media").replace(/^media_player\./, "").replace(/_/g, " ");
                      const age = Number.isFinite(m?.age_hours) ? `${Math.round(m.age_hours)}h` : "stale";
                      return (
                        <span key={`${entity}-${i}`} style={{
                          display: "inline-flex",
                          maxWidth: "100%",
                          gap: 5,
                          alignItems: "baseline",
                          fontFamily: "'Geist Mono', monospace",
                          fontSize: 10,
                          color: "var(--hg-warn)",
                          border: "1px solid color-mix(in srgb, var(--hg-warn) 42%, transparent)",
                          borderRadius: 2,
                          padding: "2px 6px",
                          background: "rgba(255,180,80,0.045)",
                        }}>
                          <span style={{
                            minWidth: 0,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}>{entity}</span>
                          <span style={{ color: "var(--hg-fg-5)", flex: "0 0 auto" }}>{age}</span>
                        </span>
                      );
                    })}
                    {stale.length > 6 && (
                      <span style={{
                        fontFamily: "'Geist Mono', monospace",
                        fontSize: 10,
                        color: "var(--hg-fg-5)",
                        padding: "2px 0",
                      }}>+{stale.length - 6} more</span>
                    )}
                  </div>
                </div>
              )}
              {window.HmRoomRow && roomContextRows.length > 0 && (
                <div style={{
                  gridColumn: "1 / -1",
                  display: "flex",
                  flexDirection: "column",
                  gap: 2,
                  paddingTop: 8,
                  marginTop: 4,
                  borderTop: "1px solid var(--hg-border-soft)",
                }}>
                  <div style={{
                    fontFamily: "'Geist Mono', monospace",
                    fontSize: 9,
                    letterSpacing: "0.14em",
                    textTransform: "uppercase",
                    color: "var(--hg-fg-5)",
                    marginBottom: 2,
                  }}>room context</div>
                  {roomContextRows.slice(0, 8).map((r) => (
                    <window.HmRoomRow
                      key={r.room}
                      room={r.room}
                      occupant={r.occupant}
                      ageS={r.ageS}
                      media={r.media}
                    />
                  ))}
                </div>
              )}
            </div>
          )}
        </HmCard>
      </div>
    );
  };

  // Lab tab (Addendum 10) — time-aligned chart with stage trace +
  // GPU/VRAM/CPU/RAM. Delegates to window.HmLabTab (declared in
  // home-metrics-lab.jsx). Internal diag-pane toggle is local.
  const renderLab = () => {
    if (!window.HmLabTab) {
      return (
        <div style={{
          padding: "20px 0", fontFamily: "'Geist Mono', monospace",
          fontSize: 10.5, color: "var(--hg-fg-3)", textAlign: "center",
        }}>HmLabTab not loaded</div>
      );
    }
    const _supervisorUrl = (() => {
      const base = metricsBase || metricsBaseFromEndpoint(endpoint);
      return supervisorBaseFromEndpoint(base, endpoint);
    })();
    const _stackToken =
      (typeof window !== "undefined" && window.__STACK_TOKEN) ||
      "";
    return (
      <window.HmLabTab
        metrics={metrics}
        metricsHistory={metricsHistory}
        aiStackOnline={aiStackOnline}
        aiStackState={aiStackState}
        lastTrace={lastTrace}
        traceSummary={traceSummary}
        labTurns={labTurnsRef.current}
        labSamples={labSamplesRef.current}
        labTick={labTick}
        supervisorUrl={_supervisorUrl}
        stackToken={_stackToken}
        tokenConfigured={!!_stackToken}
        simActive={simActive}
        diagOpen={false}
        setDiagOpen={() => {}}
      />
    );
  };

  // Tray v6: renderNetwork removed entirely (see tabs[] comment above).
  // UniFi data still flows in via `networkMetrics` and is available in
  // the diagnostics modal for power-users. The function below is kept
  // disabled-by-default purely for the diag modal's reuse, but its
  // output isn't wired to any tab. Safe to delete in a later pass.
  // eslint-disable-next-line no-unused-vars
  const _renderNetwork_unused = () => {
    const allDevices = [
      ...(networkMetrics?.udm ? [{ ...networkMetrics.udm, name: "cloud gateway · UDM", isUdm: true }] : []),
      ...(networkMetrics?.switches || []),
    ];
    const worstMem = allDevices.length > 0
      ? Math.max(...allDevices.map((d) => d.mem || 0))
      : null;
    const worstMemTone = worstMem == null ? "idle"
      : worstMem > 90 ? "crit"
      : worstMem > 70 ? "warn"
      : "ok";

    // Reachability items — same plain-language vocabulary as the AI tab's dep strip
    const reachItems = [];
    if (sidecarOnline === true) reachItems.push({ label: "ai box", state: "online", tone: "ok" });
    else if (sidecarOnline === false) reachItems.push({ label: "ai box", state: "offline", tone: "crit" });
    else reachItems.push({ label: "ai box", state: "unknown", tone: "idle" });
    const haUp = connection === "online";
    if (haUp && (window.homeVoiceEnabled?.() !== true || bridgeHealth?.ha_connected)) reachItems.push({ label: "haos", state: "connected", tone: "ok" });
    else if (haUp || bridgeHealth?.ha_connected) reachItems.push({ label: "haos", state: "degraded", tone: "warn" });
    else reachItems.push({ label: "haos", state: "offline", tone: "crit" });
    if (window.homeVoiceEnabled?.() !== true) reachItems.push({ label: "bridge", state: "disabled", tone: "idle" });
    else if (bridgeOnline === true) reachItems.push({ label: "bridge", state: "online", tone: "ok" });
    else if (bridgeOnline === false) reachItems.push({ label: "bridge", state: "offline", tone: "crit" });
    else reachItems.push({ label: "bridge", state: "unknown", tone: "idle" });

    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        {/* Network Health — single compact card */}
        <HmCard title="NETWORK HEALTH"
                badge={worstMemTone === "warn" || worstMemTone === "crit"
                  ? { text: "watch", tone: worstMemTone }
                  : { text: "healthy", tone: "ok" }}>
          <HmDepHealthStrip items={reachItems} />
          <div style={{ marginTop: 10 }}>
            {networkMetrics?.clientsKnown > 0 && (
              <HmStatRow
                label="clients"
                value={`${networkMetrics.clientsOnline} / ${networkMetrics.clientsKnown}`}
                tone={networkMetrics.clientsOnline < networkMetrics.clientsKnown ? "warn" : "default"}
              />
            )}
            {worstMem != null && (
              <HmStatRow
                label="worst device mem"
                value={`${Math.round(worstMem)}%`}
                tone={worstMemTone === "warn" || worstMemTone === "crit" ? worstMemTone : "default"}
              />
            )}
            {allDevices.length === 0 && networkMetrics?.clientsKnown == null && (
              <div style={{
                fontFamily: "'Geist Mono', monospace",
                fontSize: 10.5, color: "var(--hg-fg-5)",
                marginTop: 4,
              }}>no unifi telemetry</div>
            )}
          </div>
        </HmCard>

        {/* UniFi diagnostics — collapsed by default. Background data. */}
        {allDevices.length > 0 ? (
          <details style={{
            background: "var(--hg-bg-1)",
            border: "1px solid var(--hg-border-soft)",
            borderRadius: 4,
            padding: "10px 12px",
          }}>
            <summary style={{
              cursor: "pointer",
              fontFamily: "'Geist Mono', monospace",
              fontSize: 10, letterSpacing: "0.16em",
              textTransform: "uppercase",
              color: "var(--hg-fg-4)",
              fontWeight: 400,
            }}>unifi diagnostics · {allDevices.length} devices</summary>
            <div style={{ marginTop: 10, display: "flex", flexDirection: "column", gap: 10 }}>
              {allDevices.map((d) => (
                <HmCard
                  key={d.name}
                  title={d.name.toUpperCase()}
                  badge={d.state && d.state !== "connected"
                    ? { text: d.state, tone: "warn" }
                    : { text: "connected", tone: "ice" }}
                >
                  <div style={{
                    display: "grid",
                    gridTemplateColumns: "1fr 1fr",
                    gap: 14,
                  }}>
                    <HmMetricCard label="cpu" value={d.cpu} unit="%" max={100} viz="bar" />
                    <HmMetricCard label="ram" value={d.mem} unit="%" max={100} viz="bar" />
                  </div>
                </HmCard>
              ))}
            </div>
          </details>
        ) : (
          <HmCard title="UNIFI">
            <HmEmptyState
              message="no unifi devices detected"
              action={{
                label: "how",
                tooltip: "HA → Settings → Devices & Services → + Add Integration → Unifi Network.\nGrant API access to your UDM / switches / APs.",
              }} />
          </HmCard>
        )}
      </div>
    );
  };

  const trayViewportHeight =
    typeof window !== "undefined"
      ? Math.round((window.visualViewport && window.visualViewport.height) || window.innerHeight || 760)
      : 760;
  const mobileTrayCap = Math.max(220, Math.min(320, Math.floor(trayViewportHeight * 0.36)));
  const trayBodyMaxHeight = dockMode
    ? Math.min(trayHeight, 124)
    : mobile
      ? Math.min(trayHeight, mobileTrayCap)
      : trayHeight;

  return (
    <div style={{
      borderTop: dockMode ? "0" : "1px solid var(--hg-border-soft)",
      background: dockMode ? "transparent" : "var(--hg-bg-0)",
      fontFeatureSettings: '"tnum"',
    }}>
      {/* DRAG HANDLE — only visible when tray expanded. Sits on the
          border between chat feed and tray; drag UP to grow the tray,
          DOWN to shrink. Width-100%, 6px tall, ns-resize cursor on
          hover so the affordance is discoverable. */}
      {expanded && (
        <div
          onPointerDown={onTrayHandlePointerDown}
          onPointerMove={onTrayHandlePointerMove}
          onPointerUp={onTrayHandlePointerUp}
          onPointerCancel={onTrayHandlePointerUp}
          onKeyDown={(e) => {
            // Phase 5 keyboard path: ArrowUp grows the tray, ArrowDown
            // shrinks it (matching drag direction); Shift = coarse step.
            if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
            e.preventDefault();
            const step = e.shiftKey ? 96 : 24;
            const delta = e.key === "ArrowUp" ? step : -step;
            const maxH = Math.floor(window.innerHeight * TRAY_MAX_HEIGHT_VH);
            setTrayHeight((h) => Math.max(TRAY_MIN_HEIGHT, Math.min(maxH, h + delta)));
          }}
          title="Drag to resize"
          aria-label="Resize metrics tray"
          role="separator"
          tabIndex={0}
          aria-orientation="horizontal"
          aria-valuenow={trayHeight}
          aria-valuemin={TRAY_MIN_HEIGHT}
          aria-valuemax={Math.floor((typeof window !== "undefined" ? window.innerHeight || 760 : 760) * TRAY_MAX_HEIGHT_VH)}
          style={{
            height: 6,
            width: "100%",
            cursor: "ns-resize",
            background: "transparent",
            position: "relative",
            touchAction: "none",
            zIndex: 2,
          }}
        >
          {/* Subtle 1px line that brightens on hover for visual feedback */}
          <div style={{
            position: "absolute", left: "50%", top: 2,
            width: 40, height: 2,
            transform: "translateX(-50%)",
            background: "var(--hg-fg-4)",
            borderRadius: 1,
            opacity: 0.5,
            pointerEvents: "none",
          }} />
        </div>
      )}
      {/* SUMMARY STRIP — always visible, ~34px */}
      <button
        onClick={() => setExpanded((x) => !x)}
        className="hg-focusable"
        style={{
          width: "100%",
          padding: mobile ? "6px 10px" : dockMode ? "7px 12px" : "8px 14px",
          background: "transparent",
          border: "none",
          textAlign: "left",
          cursor: "pointer",
          display: "flex", alignItems: "center", gap: mobile ? 8 : dockMode ? 10 : 14,
          fontFamily: "'Geist Mono', monospace",
          fontSize: mobile ? 10 : 10.5,
          color: "var(--hg-fg-3)",
          userSelect: "none",
          minHeight: mobile ? 32 : dockMode ? 32 : 34,
          overflow: "hidden",
        }}
      >
        {/* AI status group — v6.2: during transient voice states (listening,
            speaking, transcribing, thinking) we render the LiveWaveform +
            state word INLINE here. The standalone VoiceBanner is hidden in
            that case so there's just one persistent strip above the input
            row. Idle / ready / warming still show the plain phrase. */}
        <span style={{
          display: "inline-flex",
          alignItems: "center",
          gap: mobile ? 6 : 8,
          minWidth: 0,
          flex: mobile ? "1 1 auto" : "0 1 auto",
          overflow: "hidden",
        }}>
          <span style={{
            width: 6, height: 6, borderRadius: 999,
            background: aiIsTransient ? "var(--hg-ice-bright)" : "var(--hg-fg-3)",
            animation: aiIsTransient ? "hg-pulse-dot 1.4s ease-in-out infinite" : "none",
          }} />
          {aiIsTransient && (voiceState === "listening" || voiceState === "speaking") ? (
            <>
              <LiveWaveform
                source={voiceState === "speaking" ? "player" : "mic"}
                bars={14} height={8}
              />
              <span role="status" style={{ color: "var(--hg-ice)", fontWeight: 600 }}>{voiceState}…</span>
            </>
          ) : aiIsTransient ? (
            <span role="status" style={{ color: "var(--hg-ice)", fontWeight: 600 }}>{voiceState}…</span>
          ) : (
            <span style={{ color: "var(--hg-fg-1)", fontWeight: 600 }}>{aiPhrase}</span>
          )}
        </span>

        {/* Last activity */}
        {lastActivity && lastActivityAge != null && lastActivityAge < 600 && (
          <span style={{ display: mobile ? "none" : "inline-flex", gap: 4, color: "var(--hg-fg-3)", alignItems: "baseline" }}>
            <span style={{ color: "var(--hg-fg-4)" }}>·</span>
            <span style={{ color: "var(--hg-fg-2)" }}>{lastActivity.name}</span>
            <span style={{ color: "var(--hg-fg-4)" }}>in</span>
            <span style={{ color: "var(--hg-fg-2)" }}>{lastActivity.room}</span>
            <span style={{ color: "var(--hg-fg-5)" }}>
              · {lastActivityAge < 60 ? `${lastActivityAge}s` : `${Math.round(lastActivityAge / 60)}m`}
            </span>
          </span>
        )}

        {/* Warn chip */}
        {warnChip && (
          <span style={{
            color: warnChip.tone === "crit" ? "var(--hg-crit)" : "var(--hg-warn)",
            fontSize: mobile ? 9 : 9.5,
            letterSpacing: "0.12em",
            textTransform: "uppercase",
            border: `1px solid ${warnChip.tone === "crit" ? "var(--hg-crit)" : "var(--hg-warn)"}`,
            padding: "1px 6px",
            borderRadius: 3,
            fontWeight: 400,
          }}>{warnChip.text}</span>
        )}

        {/* Right cluster — minimalist headline metrics visible WITHOUT
            expanding the tray. Replaces the redundant `ha` dot (HA health
            already surfaces in the header warn pill).
            Shows whichever of these are available right now:
              · last voice turn total ms — most-recent latency
              · ttft (live LLM warmth signal)
              · vram % — memory pressure
              · gpu %  — only when actively spiking (>5%)
            All three feed into the chevron for a glanceable status row. */}
        <span style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: dockMode ? 10 : 14 }}>
          {!mobile && lastTrace?.t_done > 0 && (() => {
            const ms = Math.round(lastTrace.t_done);
            const sec = (ms / 1000).toFixed(ms >= 10000 ? 0 : 1);
            const tone = ms > 2500 ? "var(--hg-warn)" : "var(--hg-fg-1)";
            return (
              <span style={{ color: "var(--hg-fg-5)", display: "inline-flex", gap: 4 }}>
                <span>last</span>
                <span style={{ color: tone, fontWeight: 600 }}>{sec}s</span>
              </span>
            );
          })()}
          {!mobile && metrics.ttft != null && metrics.ttft > 0 && (
            <span style={{ color: "var(--hg-fg-5)", display: "inline-flex", gap: 4 }}>
              <span>ttft</span>
              <span style={{
                color: metrics.ttft > 200 ? "var(--hg-warn)" : "var(--hg-fg-1)",
                fontWeight: 600,
              }}>{Math.round(metrics.ttft)}</span>
              <span>ms</span>
            </span>
          )}
          {metrics.vram != null && metrics.vramMax && (() => {
            const pct = (metrics.vram / metrics.vramMax) * 100;
            const tone = pct > 90 ? "var(--hg-crit)" : pct > 75 ? "var(--hg-warn)" : "var(--hg-fg-1)";
            return (
              <span style={{ color: "var(--hg-fg-5)", display: "inline-flex", gap: 4 }}>
                {!mobile && <span>vram</span>}
                <span style={{ color: tone, fontWeight: 600 }}>{Math.round(pct)}%</span>
              </span>
            );
          })()}
          {!mobile && metrics.gpu != null && metrics.gpu >= 5 && (
            <span style={{ color: "var(--hg-fg-5)", display: "inline-flex", gap: 4 }}>
              <span>gpu</span>
              <span style={{
                color: metrics.gpu > 90 ? "var(--hg-crit)"
                     : metrics.gpu > 70 ? "var(--hg-warn)"
                     : "var(--hg-fg-1)",
                fontWeight: 600,
              }}>{Math.round(metrics.gpu)}%</span>
            </span>
          )}
          {/* F-19 (Addendum 27 P0): GPU temp pill. NVML temp from sidecar
              /metrics. Thresholds match the Lab tab's THRESHOLDS.temp
              (warn 78°C, crit 90°C — Addendum 12 calibration). Rendered
              only when the sidecar exposes gpu_temp_c. */}
          {!mobile && metrics.tempC != null && (
            <span style={{ color: "var(--hg-fg-5)", display: "inline-flex", gap: 4 }}>
              <span>temp</span>
              <span style={{
                color: metrics.tempC >= 90 ? "var(--hg-crit)"
                     : metrics.tempC >= 78 ? "var(--hg-warn)"
                     : "var(--hg-fg-1)",
                fontWeight: 600,
              }}>{Math.round(metrics.tempC)}°c</span>
            </span>
          )}
          <span style={{
            color: "var(--hg-fg-4)",
            transition: "transform 220ms cubic-bezier(.4,0,.2,1)",
            transform: expanded ? "rotate(180deg)" : "rotate(0deg)",
            display: "inline-flex", alignItems: "center", justifyContent: "center", width: 14, height: 14,
            marginLeft: 4,
          }}>
            <svg width="9" height="6" viewBox="0 0 9 6" fill="none">
              <path d="M1 1L4.5 4.5L8 1" stroke="currentColor" strokeWidth="1" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </span>
        </span>
      </button>

      {expanded && (
        <div style={{ animation: "hg-fade-up 220ms cubic-bezier(.4,0,.2,1)" }}>
          <HmTabs
            value={activeTab}
            onChange={setActiveTab}
            tabs={tabs}
            compact={dockMode}
            extra={
              <button
                onClick={() => setDiagOpen(true)}
                className="hg-focusable"
                title="diagnostics"
                style={{
                  background: "transparent", border: "1px solid var(--hg-border-soft)",
                  padding: "4px 8px",
                  cursor: "pointer",
                  color: "var(--hg-fg-3)",
                  fontFamily: "'Geist Mono', monospace",
                  fontSize: 11,
                  borderRadius: 4,
                  transition: "border-color 200ms, color 200ms",
                }}
              >diagnostics</button>
            }
          />
          <HmTrayBody maxHeight={trayBodyMaxHeight} compact={dockMode}>
            <div key={activeTab} style={{ animation: "hg-fade-up 160ms ease-out" }}>
              {activeTab === "ai"      && renderAi()}
              {activeTab === "infra"   && renderInfra()}
              {activeTab === "trace"   && renderLab()}
            </div>
          </HmTrayBody>
        </div>
      )}
      <HmDiagModal
        open={diagOpen}
        onClose={() => setDiagOpen(false)}
        bridgeHealth={bridgeHealth}
        visionHealth={visionHealth}
        traceSummary={traceSummary}
        lastTrace={lastTrace}
        networkMetrics={networkMetrics}
      />
    </div>
  );
}


function Sep() {
  return <span style={{ display: "inline-block", width: 14 }}> </span>;
}
function Num({ v, suffix }) {
  return <span style={{ color: "var(--hg-fg-1)" }}>{v}{suffix || ""}</span>;
}

function ServiceProfileInline({
  profile,
  onProfileChange,
  onOpenRemotePanel,
  onRemoteCheck,
  probeResults,
  running = false,
  compact = false,
}) {
  if (!window.HomeServices) return null;
  const profiles = window.HomeServices.profiles();
  const active = profile || window.HomeServices.getProfile();
  const results = Array.isArray(probeResults) ? probeResults : [];
  const failures = results.filter((r) => !r.ok).length;
  const summary = results.length
    ? `${results.length - failures}/${results.length} reachable`
    : "not checked";
  const btnBase = {
    border: "1px solid var(--hg-border)",
    background: "transparent",
    borderRadius: 4,
    padding: compact ? "5px 8px" : "6px 10px",
    minHeight: compact ? 40 : "auto",
    cursor: "pointer",
    fontFamily: "'Geist Mono', monospace",
    fontSize: compact ? 9 : 10,
    letterSpacing: "0.08em",
    textTransform: "uppercase",
    flex: compact ? "1 1 96px" : "0 0 auto",
  };
  return (
    <div style={{
      marginBottom: compact ? 18 : 24,
      borderTop: "1px solid var(--hg-border-soft)",
      borderBottom: "1px solid var(--hg-border-soft)",
      padding: compact ? "12px 0" : "14px 0",
      display: "flex",
      flexDirection: "column",
      gap: 10,
    }}>
      <div style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 10,
        fontFamily: "'Geist Mono', monospace",
        fontSize: compact ? 9.5 : 10.5,
        color: "var(--hg-fg-4)",
        letterSpacing: "0.12em",
        textTransform: "uppercase",
      }}>
        <span>connection profile</span>
        <span style={{ color: failures ? "var(--hg-warn)" : "var(--hg-fg-3)" }}>
          {running ? "checking" : summary}
        </span>
      </div>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        {profiles.map((p) => {
          const selected = active.id === p.id;
          return (
            <button
              key={p.id}
              type="button"
              className="hg-focusable"
              aria-label={p.label}
              title={p.label}
              onClick={() => onProfileChange?.(p.id)}
              style={{
                ...btnBase,
                borderColor: selected ? "var(--hg-ice)" : "var(--hg-border)",
                background: selected ? "rgba(138,190,255,0.08)" : "transparent",
                color: selected ? "var(--hg-fg-0)" : "var(--hg-fg-3)",
              }}
            >
              {p.shortLabel}
            </button>
          );
        })}
        <button
          type="button"
          className="hg-focusable"
          onClick={() => onRemoteCheck?.()}
          disabled={running}
          style={{ ...btnBase, marginLeft: compact ? 0 : "auto", color: running ? "var(--hg-fg-5)" : "var(--hg-fg-2)", cursor: running ? "default" : "pointer" }}
        >
          test
        </button>
        <button
          type="button"
          className="hg-focusable"
          onClick={() => onOpenRemotePanel?.()}
          style={{ ...btnBase, color: "var(--hg-fg-2)" }}
        >
          details
        </button>
      </div>
    </div>
  );
}

function RemoteProfileDialog({
  open,
  profile,
  probeResults,
  readiness,
  running,
  onClose,
  onProfileChange,
  onRemoteCheck,
  onDebugBundle,
  onCopyRecovery,
  onCopyServiceUrls,
  mobile = false,
}) {
  const [customValues, setCustomValues] = useState({});
  useEffect(() => {
    if (!open || !window.HomeServices) return;
    setCustomValues(window.HomeServices.getAll());
  }, [open, profile?.id]);
  // Overlay layer: Escape close (new with HomeOverlay adoption) + focus trap.
  const panelRef = useRef(null);
  window.HomeOverlay.useOverlayLayer({
    key: "remote",
    active: !!open,
    onEscape: () => onClose?.(),
    rootRef: panelRef,
    trap: true,
    initialFocus: "first",
  });
  if (!open || !window.HomeServices) return null;
  const profiles = window.HomeServices.profiles();
  const active = profile || window.HomeServices.getProfile();
  const services = window.HomeServices.services;
  const meta = window.HomeServices.meta;
  const urls = window.HomeServices.getAll();
  const resultsByService = new Map((probeResults || []).map((r) => [r.service, r]));
  const build = window.HomeServices.buildInfo();
  const travel = readiness?.profile?.id === active.id
    ? readiness
    : window.HomeServices.buildTravelReadiness(probeResults);
  const hostEntries = Object.values(travel.hosts || {})
    .filter((host) => host.total > 0)
    .sort((a, b) => {
      const order = { windows: 10, "ubuntu-ai": 20, "home-assistant": 30, "browser-gateway": 40 };
      return (order[a.id] || 99) - (order[b.id] || 99);
    });
  const statusColor = travel.status === "blocked" ? "var(--hg-crit)"
    : travel.status === "ready" ? "var(--hg-ice-bright)"
    : travel.status === "unknown" ? "var(--hg-fg-4)" : "var(--hg-warn)";
  const saveCustom = () => {
    try {
      window.HomeServices.setCustomServices(customValues);
      onProfileChange?.("custom");
    } catch (e) {
      console.warn("[services] custom save failed", e);
    }
  };
  const actionBtn = {
    border: "1px solid var(--hg-border)",
    background: "transparent",
    color: "var(--hg-fg-2)",
    borderRadius: 4,
    padding: mobile ? "7px 8px" : "7px 10px",
    cursor: "pointer",
    fontFamily: "'Geist Mono', monospace",
    fontSize: mobile ? 9 : 10,
    letterSpacing: mobile ? "0.07em" : "0.08em",
    textTransform: "uppercase",
    minHeight: mobile ? 44 : "auto",
    boxSizing: "border-box",
    lineHeight: 1.15,
  };
  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 120,
        background: "rgba(0,0,0,0.54)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: mobile ? 0 : 18,
      }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose?.(); }}
    >
      <div ref={panelRef} role="dialog" aria-modal="true" aria-label="Remote profile" style={{
        width: mobile ? "100vw" : "min(760px, 96vw)",
        height: mobile ? "100dvh" : "auto",
        maxHeight: mobile ? "100dvh" : "min(760px, 92vh)",
        overflow: "hidden",
        display: "flex",
        flexDirection: "column",
        background: "var(--hg-bg-0)",
        border: "1px solid var(--hg-border)",
        borderRadius: mobile ? 0 : 7,
        boxShadow: "0 22px 80px rgba(0,0,0,0.48)",
      }}>
        <div style={{
          padding: mobile
            ? "calc(9px + env(safe-area-inset-top, 0px)) 12px 9px"
            : "18px 20px 14px",
          borderBottom: "1px solid var(--hg-border-soft)",
          display: "flex",
          alignItems: "flex-start",
          gap: mobile ? 10 : 14,
        }}>
          <div style={{ flex: 1 }}>
            <div style={{
              fontFamily: "'Geist', system-ui, sans-serif",
              fontSize: mobile ? 15.5 : 19,
              fontWeight: 500,
              color: "var(--hg-fg-0)",
              marginBottom: mobile ? 3 : 4,
            }}>Remote access / Travel readiness</div>
            <div style={{
              fontFamily: "'Geist Mono', monospace",
              fontSize: mobile ? 9 : 10,
              color: "var(--hg-fg-4)",
              letterSpacing: mobile ? "0.055em" : "0.08em",
              lineHeight: 1.35,
            }}>
              {active.label} - v{build.version} - {build.commit} - travel {travel.status}
            </div>
          </div>
          <button type="button" onClick={onClose} className="hg-focusable" style={{
            background: "transparent",
            border: "none",
            color: "var(--hg-fg-3)",
            cursor: "pointer",
            fontFamily: "'Geist Mono', monospace",
            fontSize: 18,
            minWidth: mobile ? 44 : "auto",
            minHeight: mobile ? 44 : "auto",
            lineHeight: 1,
          }}>x</button>
        </div>

        <div style={{
          padding: mobile ? "8px 10px" : "14px 20px",
          borderBottom: "1px solid var(--hg-border-soft)",
          display: "flex",
          gap: mobile ? 5 : 8,
          alignItems: "center",
          flexWrap: "wrap",
        }}>
          {profiles.map((p) => (
            <button
              key={p.id}
              type="button"
              className="hg-focusable"
              onClick={() => onProfileChange?.(p.id)}
              style={{
                ...actionBtn,
                borderColor: active.id === p.id ? "var(--hg-ice)" : "var(--hg-border)",
                background: active.id === p.id ? "rgba(138,190,255,0.08)" : "transparent",
                color: active.id === p.id ? "var(--hg-fg-0)" : "var(--hg-fg-3)",
                flex: mobile ? "1 1 92px" : "0 0 auto",
              }}
            >
              {mobile ? (p.id === "tailscale" ? "tailscale" : p.label.toLowerCase()) : p.label}
            </button>
          ))}
          <button type="button" className="hg-focusable" onClick={() => onRemoteCheck?.()} disabled={running} style={{
            ...actionBtn,
            marginLeft: mobile ? 0 : "auto",
            flex: mobile ? "1 1 88px" : "0 0 auto",
            color: running ? "var(--hg-fg-5)" : "var(--hg-fg-2)",
            cursor: running ? "default" : "pointer",
          }}>{running ? "checking" : "test all"}</button>
          <button type="button" className="hg-focusable" onClick={() => onDebugBundle?.()} style={{ ...actionBtn, flex: mobile ? "1 1 88px" : "0 0 auto" }}>debug</button>
          <button type="button" className="hg-focusable" onClick={() => onCopyRecovery?.()} style={{ ...actionBtn, flex: mobile ? "1 1 88px" : "0 0 auto" }}>recovery</button>
          <button type="button" className="hg-focusable" onClick={() => onCopyServiceUrls?.()} style={{ ...actionBtn, flex: mobile ? "1 1 88px" : "0 0 auto" }}>urls</button>
        </div>

        <div className="hg-scroll hg-mobile-scroll" style={{
          overflowY: "auto",
          padding: mobile ? "10px 12px calc(18px + env(safe-area-inset-bottom, 0px))" : "12px 20px 18px",
        }}>
          <div style={{
            border: `1px solid ${statusColor}`,
            background: travel.status === "ready" ? "rgba(138,190,255,0.06)" : "rgba(255,184,77,0.05)",
            borderRadius: 6,
            padding: mobile ? "8px 10px" : "10px 12px",
            marginBottom: mobile ? 12 : 14,
            display: "grid",
            gridTemplateColumns: mobile ? "1fr" : "minmax(120px, 1fr) minmax(120px, 1fr) minmax(120px, 1fr)",
            gap: mobile ? 5 : 10,
            fontFamily: "'Geist Mono', monospace",
            fontSize: mobile ? 9.5 : 10,
            color: "var(--hg-fg-3)",
          }}>
            <div><span style={{ color: statusColor, textTransform: "uppercase" }}>{travel.status}</span></div>
            <div>{travel.counts.reachable}/{travel.counts.total} reachable</div>
            <div>{travel.checkedAt || "not checked"}</div>
          </div>

          {hostEntries.map((host) => (
            <div key={host.id} style={{ marginBottom: 16 }}>
              <div style={{
                display: "flex",
                alignItems: "baseline",
                justifyContent: "space-between",
                gap: 12,
                marginBottom: 6,
                fontFamily: "'Geist Mono', monospace",
                fontSize: 10,
                letterSpacing: "0.12em",
                textTransform: "uppercase",
                color: "var(--hg-fg-4)",
              }}>
                <span>{host.label}</span>
                <span style={{
                  color: host.status === "blocked" ? "var(--hg-crit)"
                    : host.status === "ready" ? "var(--hg-ice-bright)"
                    : host.status === "unknown" ? "var(--hg-fg-5)" : "var(--hg-warn)",
                }}>{host.status} - {host.ok}/{host.total}</span>
              </div>
              <div style={{
                display: "grid",
                gridTemplateColumns: mobile ? "minmax(0, 1fr)" : "128px minmax(260px, 1fr) 92px",
                columnGap: 10,
                rowGap: mobile ? 5 : 1,
                fontFamily: "'Geist Mono', monospace",
                fontSize: 10,
              }}>
                {(host.services || []).map((item) => {
                  const service = item.service;
                  const result = resultsByService.get(service);
                  const ok = result?.ok || item.ok;
                  const statusText = result
                    ? ok ? `${result.ms}ms` : (result.error || `HTTP ${result.status || "?"}`)
                    : (item.status === "ready" ? "ready" : "not checked");
                  const failed = result && !ok;
                  return (
                    <React.Fragment key={`${host.id}-${service}`}>
                      <div style={{
                        padding: mobile ? "10px 0 0" : "9px 0",
                        color: "var(--hg-fg-3)",
                        borderBottom: mobile ? "none" : "1px solid var(--hg-border-soft)",
                      }}>{meta[service]?.label || item.label || service}</div>
                      <div style={{
                        padding: mobile ? "2px 0 0" : "7px 0",
                        borderBottom: "1px solid var(--hg-border-soft)",
                        minWidth: 0,
                      }}>
                        {active.id === "custom" && services.includes(service) ? (
                          <input
                            value={customValues[service] || ""}
                            onChange={(e) => setCustomValues((cur) => ({ ...cur, [service]: e.target.value }))}
                            style={{
                              width: "100%",
                              boxSizing: "border-box",
                              background: "transparent",
                              border: "1px solid var(--hg-border-soft)",
                              borderRadius: 4,
                              color: "var(--hg-fg-1)",
                              padding: "5px 7px",
                              fontFamily: "'Geist Mono', monospace",
                              fontSize: mobile ? 16 : 10,
                            }}
                          />
                        ) : (
                          <span style={{
                            display: "block",
                            color: "var(--hg-fg-1)",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}>{urls[service] || item.url}</span>
                        )}
                        {failed && (
                          <div style={{
                            marginTop: 5,
                            color: "var(--hg-fg-4)",
                            whiteSpace: "normal",
                            lineHeight: 1.4,
                          }}>
                            {item.recoveryHint}
                            {item.diagnosticCommand && (
                              <div style={{ color: "var(--hg-fg-5)", marginTop: 3 }}>{item.diagnosticCommand}</div>
                            )}
                          </div>
                        )}
                      </div>
                      <div style={{
                        padding: mobile ? "0 0 10px" : "9px 0",
                        textAlign: mobile ? "left" : "right",
                        color: result ? (ok ? "var(--hg-ice-bright)" : "var(--hg-warn)") : "var(--hg-fg-5)",
                        borderBottom: "1px solid var(--hg-border-soft)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}>{statusText}</div>
                    </React.Fragment>
                  );
                })}
              </div>
            </div>
          ))}

          {(travel.risks || []).length > 0 && (
            <div style={{
              borderTop: "1px solid var(--hg-border-soft)",
              paddingTop: 10,
              marginTop: 2,
              fontFamily: "'Geist Mono', monospace",
              fontSize: 10,
              color: "var(--hg-fg-4)",
              lineHeight: 1.45,
            }}>
              {(travel.risks || []).map((item, idx) => (
                <div key={`${item.title}-${idx}`} style={{ marginBottom: 6 }}>
                  <span style={{ color: item.severity === "blocker" ? "var(--hg-crit)" : "var(--hg-warn)" }}>{item.title}</span>
                  <span> - {item.detail}</span>
                </div>
              ))}
            </div>
          )}

          {active.id === "custom" && (
            <button type="button" className="hg-focusable" onClick={saveCustom} style={{
              marginTop: 14,
              border: "1px solid var(--hg-ice)",
              background: "rgba(138,190,255,0.08)",
              color: "var(--hg-fg-0)",
              borderRadius: 4,
              padding: "8px 11px",
              cursor: "pointer",
              fontFamily: "'Geist Mono', monospace",
              fontSize: 10,
              letterSpacing: "0.08em",
              textTransform: "uppercase",
            }}>save custom profile</button>
          )}
        </div>
      </div>
    </div>
  );
}

/* ── First-run connection prompt ─────────────────────────────────────── */
function FirstRun({
  connection,
  endpoint,
  token,
  onConnect,
  availableModels,
  onPickModel,
  onSimulation = null,
  compact = false,
  serviceProfile = null,
  onProfileChange = null,
  onOpenRemotePanel = null,
  onRemoteCheck = null,
  serviceProbeResults = null,
  serviceProbeRunning = false,
  nativeSecure = false,
  onNativeAuth = null,
}) {
  const [url, setUrl] = useState(endpoint || webDefaultBase("HG_DEFAULT_HA_BASE") || "http://192.168.0.125:8123");
  // Start the token field empty when the last connection failed — a rejected
  // token shouldn't be pre-filled, or the user just retries the dead token.
  const [tok, setTok] = useState(
    (connection === "offline" || connection === "auth_invalid") ? "" : (token || "")
  );
  const [rememberHa, setRememberHa] = useState(() => {
    try { return window.HomeSecurity?.remembersHaLogin?.(window.localStorage) ?? true; } catch (_) { return false; }
  });
  const isConnecting   = connection === "connecting";
  const isOffline      = connection === "offline";
  const isAuthInvalid  = connection === "auth_invalid";
  const isPicking      = connection === "picking-model";

  useEffect(() => {
    const next = endpoint || webDefaultBase("HG_DEFAULT_HA_BASE") || "http://192.168.0.125:8123";
    setUrl(next);
  }, [endpoint, serviceProfile?.id]);

  if (isPicking) {
    return (
      <div style={{
        minHeight: "100%", display: "flex", flexDirection: "column",
        justifyContent: compact ? "flex-start" : "center",
        padding: compact ? "24px 22px 36px" : "48px 28px 56px",
      }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 28 }}>
          <StatusDot tone="live" size={5} />
          <span style={{ fontFamily: "'Geist Mono', monospace", fontSize: 10, letterSpacing: "0.16em", color: "var(--hg-fg-3)" }}>
            connected · {endpoint}
          </span>
        </div>
        <div style={{ fontFamily: "'Geist', system-ui, sans-serif", fontSize: compact ? 18 : 22, fontWeight: 500, color: "var(--hg-fg-0)", letterSpacing: "-0.02em", lineHeight: 1.2, marginBottom: 6 }}>
          Choose a model.
        </div>
        <div style={{ fontFamily: "'Geist', system-ui, sans-serif", fontSize: compact ? 12.5 : 13.5, color: "var(--hg-fg-3)", lineHeight: 1.55, marginBottom: 24 }}>
          {availableModels?.length ? `${availableModels.length} model${availableModels.length === 1 ? "" : "s"} found on your AI box.`
            : "no model list available — your home assistant will pick the configured agent's model"}
        </div>
        {availableModels?.length ? (
          <div style={{ display: "flex", flexDirection: "column", borderTop: "1px solid var(--hg-border)" }}>
            {availableModels.map((m) => (
              <button key={m.name} onClick={() => onPickModel(m.name)} className="hg-focusable" style={{
                display: "flex", alignItems: "baseline", gap: 14,
                padding: "12px 0",
                borderBottom: "1px solid var(--hg-border)",
                background: "transparent", border: "none", borderTop: 0, borderLeft: 0, borderRight: 0,
                borderBottomColor: "var(--hg-border)", borderBottomStyle: "solid", borderBottomWidth: 1,
                cursor: "pointer", textAlign: "left", width: "100%",
              }}
              onMouseEnter={(e) => e.currentTarget.style.background = "var(--hg-bg-1)"}
              onMouseLeave={(e) => e.currentTarget.style.background = "transparent"}>
                <span style={{ fontFamily: "'Geist Mono', monospace", fontSize: 13, color: "var(--hg-fg-0)", flex: 1 }}>{m.name}</span>
                <span style={{ fontFamily: "'Geist Mono', monospace", fontSize: 11, color: "var(--hg-fg-4)", minWidth: 42, textAlign: "right" }}>{m.ctx}</span>
              </button>
            ))}
          </div>
        ) : (
          <button onClick={() => onPickModel("")} className="hg-focusable" style={{
            background: "transparent", border: "1px solid var(--hg-ice)",
            color: "var(--hg-ice-bright)", padding: "8px 14px", cursor: "pointer",
            fontFamily: "'Geist Mono', monospace", fontSize: 10.5, letterSpacing: "0.16em", textTransform: "uppercase",
            alignSelf: "flex-start",
          }}>continue ↵</button>
        )}
      </div>
    );
  }

  if (nativeSecure) {
    return (
      <div style={{
        minHeight: "100%", display: "flex", flexDirection: "column",
        justifyContent: compact ? "flex-start" : "center",
        padding: compact ? "40px 22px 34px" : "48px 28px 56px",
      }}>
        <div style={{ fontSize: compact ? 18 : 22, fontWeight: 500, marginBottom: 8 }}>
          Sign in securely.
        </div>
        <div style={{ fontSize: 13, color: "var(--hg-fg-3)", lineHeight: 1.55, marginBottom: 24 }}>
          The desktop app uses Home Assistant OAuth in your system browser. Access and refresh tokens never enter this webview.
        </div>
        <button className="hg-focusable" onClick={() => onNativeAuth?.()} style={{
          alignSelf: "flex-start", padding: "9px 14px", cursor: "pointer",
          border: "1px solid var(--hg-ice)", background: "transparent",
          color: "var(--hg-ice-bright)", fontFamily: "'Geist Mono', monospace",
          fontSize: 10.5, letterSpacing: "0.12em", textTransform: "uppercase",
        }}>
          Open Home Agent
        </button>
      </div>
    );
  }

  const headline =
    isAuthInvalid ? "that token wasn't accepted" :
    isOffline     ? "couldn't reach that home assistant" :
                    "connect to your home";
  const subhead =
    isAuthInvalid ? "double-check the long-lived access token, then try again" :
    isOffline     ? (window.HG_WEB_MODE
                      ? "check the long-lived token and the local Home gateway connection"
                      : "check the url and token. direct browser connections may also require home assistant cors") :
                    "use a home assistant long-lived access token. the local web gateway avoids browser cors";

  const borderTone = (isOffline || isAuthInvalid) ? "var(--hg-warn)" : "var(--hg-border)";

  return (
    <div style={{
      minHeight: "100%", display: "flex", flexDirection: "column",
      justifyContent: compact ? "flex-start" : "center",
      padding: compact ? "40px 22px 34px" : "48px 28px 56px",
    }}>
      {compact && (
        <div style={{
          display: "flex", alignItems: "center", gap: 8,
          marginBottom: 18,
          fontFamily: "'Geist Mono', monospace",
          fontSize: 9.5,
          letterSpacing: "0.16em",
          color: "var(--hg-fg-4)",
          textTransform: "uppercase",
        }}>
          <StatusDot tone={(isOffline || isAuthInvalid) ? "warn" : "idle"} size={5} />
          setup
        </div>
      )}
      <div style={{ fontFamily: "'Geist', system-ui, sans-serif", fontSize: compact ? 18 : 22, fontWeight: 500, color: "var(--hg-fg-0)", letterSpacing: "-0.02em", lineHeight: 1.2, marginBottom: 6 }}>
        {headline}
      </div>
      <div style={{ fontFamily: "'Geist', system-ui, sans-serif", fontSize: compact ? 12.5 : 13.5, color: "var(--hg-fg-3)", lineHeight: 1.55, marginBottom: compact ? 22 : 28 }}>
        {subhead}
      </div>
      <ServiceProfileInline
        profile={serviceProfile}
        onProfileChange={onProfileChange}
        onOpenRemotePanel={onOpenRemotePanel}
        onRemoteCheck={onRemoteCheck}
        probeResults={serviceProbeResults}
        running={serviceProbeRunning}
        compact={compact}
      />
      <form onSubmit={(e) => { e.preventDefault(); onConnect(url, tok, { rememberHa }); }} style={{ display: "flex", flexDirection: "column", gap: 18 }}>
        <div>
          <label style={{ fontFamily: "'Geist Mono', monospace", fontSize: 9.5, letterSpacing: "0.18em", color: "var(--hg-fg-4)" }}>home assistant url</label>
          <div style={{ display: "flex", alignItems: "center", gap: 8, borderBottom: `1px solid ${borderTone}`, paddingBottom: 6, marginTop: 6 }}>
            <input
              value={url} onChange={(e) => setUrl(e.target.value)}
              placeholder="http://192.168.0.125:8123"
              autoCapitalize="off" autoCorrect="off" spellCheck={false}
              style={{
                flex: 1, background: "transparent", border: "none",
                fontFamily: "'Geist Mono', monospace", fontSize: 13,
                color: "var(--hg-fg-0)", caretColor: "var(--hg-fg-0)",
              }}
            />
          </div>
        </div>
        <div>
          <label style={{ fontFamily: "'Geist Mono', monospace", fontSize: 9.5, letterSpacing: "0.18em", color: "var(--hg-fg-4)" }}>long-lived access token</label>
          <div style={{ display: "flex", alignItems: "center", gap: 8, borderBottom: `1px solid ${borderTone}`, paddingBottom: 6, marginTop: 6 }}>
            <input
              value={tok} onChange={(e) => setTok(e.target.value)}
              placeholder="paste token"
              type="password"
              autoCapitalize="off" autoCorrect="off" spellCheck={false}
              style={{
                flex: 1, background: "transparent", border: "none",
                fontFamily: "'Geist Mono', monospace", fontSize: 13,
                color: "var(--hg-fg-0)", caretColor: "var(--hg-fg-0)",
              }}
            />
            <button type="submit" disabled={isConnecting || !url || !tok} className="hg-focusable" style={{
              background: "transparent", border: "none", padding: "7px 8px",
              minHeight: compact ? 34 : 32,
              boxSizing: "border-box",
              cursor: (isConnecting || !url || !tok) ? "default" : "pointer",
              color: (isConnecting || !url || !tok) ? "var(--hg-fg-4)" : "var(--hg-fg-1)",
              fontFamily: "'Geist Mono', monospace", fontSize: 9.5,
              letterSpacing: "0.16em",
            }}>{isConnecting ? "connecting…" : (isOffline || isAuthInvalid) ? "retry ↵" : "connect ↵"}</button>
          </div>
        </div>
        {window.HG_WEB_MODE && !nativeSecure && <label style={{display:"flex",gap:8,alignItems:"center",fontSize:12,color:"var(--hg-fg-3)"}}><input type="checkbox" checked={rememberHa} onChange={e=>setRememberHa(e.target.checked)}/>Remember on this browser</label>}
      </form>
      <div style={{
        marginTop: compact ? 20 : 28,
        paddingTop: compact ? 14 : 16,
        borderTop: "1px solid var(--hg-border-soft)",
        display: "flex",
        flexDirection: "column",
        gap: compact ? 7 : 9,
        fontFamily: "'Geist Mono', monospace",
        fontSize: compact ? 9.5 : 10.5,
        color: "var(--hg-fg-4)",
        lineHeight: 1.55,
      }}>
        <div><span style={{ color: "var(--hg-fg-2)" }}>token</span> profile / security / long-lived access tokens</div>
        <div><span style={{ color: "var(--hg-fg-2)" }}>browser</span> local web mode uses the same-origin /proxy/ha gateway; no HA cors change is needed</div>
        <div><span style={{ color: "var(--hg-fg-2)" }}>desktop</span> tauri avoids browser cors and keeps the token in app storage</div>
        {onSimulation && (
          <button
            type="button"
            onClick={onSimulation}
            className="hg-focusable"
            style={{
              alignSelf: "flex-start",
              marginTop: 3,
              background: "transparent",
              border: "1px solid var(--hg-border)",
              borderRadius: 4,
              color: "var(--hg-fg-2)",
              cursor: "pointer",
              fontFamily: "'Geist Mono', monospace",
              fontSize: compact ? 9.5 : 10.5,
              letterSpacing: "0.12em",
              padding: compact ? "9px 10px" : "6px 9px",
              minHeight: compact ? 40 : "auto",
              textTransform: "uppercase",
            }}
          >
            try simulation
          </button>
        )}
      </div>
    </div>
  );
}

/* Boot wordmark + light-cone — hoisted to module scope so both the static
 * in-feed BootBanner and the animated BootSequence render the exact same art.
 * Verbatim from the original BootBanner; the escaping is load-bearing. */
const BOOT_CONE = [
    "               \u00b7               ",
    "             \u00b7   \u00b7             ",
    "           \u00b7       \u00b7           ",
    "         \u00b7           \u00b7         ",
    "       \u00b7               \u00b7       ",
    "     \u00b7                   \u00b7     ",
    "   \u00b7                       \u00b7   ",
    " \u00b7                           \u00b7 ",
  ];
const BOOT_ART = [
    "    __                          ",
    "   / /_   ____   ____ ___   ___ ",
    "  / __ \\ / __ \\ / __ `__ \\ / _ \\",
    " / / / // /_/ // / / / / //  __/",
    "/_/ /_/ \\____//_/ /_/ /_/ \\___/ ",
];

/* The exact condition under which FirstRun (vs the chat feed) is the visible
 * surface — extracted verbatim from HomeApp's render gate so the gate,
 * routeOnboarding, and the boot focus effect can never disagree. */
function isFirstRunVisible(connection, events) {
  if (typeof window !== "undefined" && window.HomeServe?.active) return false;
  return connection !== "online" && connection !== "reconnecting";
}

function BootBanner({ metrics }) {
  // Refined wordmark + EL signature + calm system signature.
  // Lives at the top of the feed; scrolls up as the conversation grows.
  // The ASCII art uses Geist Mono and a faint light-cone preamble — a quiet,
  // McCall-style projection of light onto the wordmark.
  const cone = BOOT_CONE;
  const art = BOOT_ART;
  return (
    <div className="hg-boot" style={{
      padding: "56px 24px 36px",
      borderBottom: "1px solid var(--hg-border-soft)",
      fontFamily: "'Geist Mono', monospace",
    }}>
      {/* Cone of light */}
      <div style={{
        whiteSpace: "pre",
        fontSize: 9, lineHeight: 1.2,
        color: "var(--hg-fg-5)",
        textAlign: "center",
        marginBottom: 4,
      }}>{cone.map((l, i) => (
        <div key={i} style={{ opacity: 0.20 + i * 0.07 }}>{l}</div>
      ))}</div>

      {/* Wordmark */}
      <div style={{
        whiteSpace: "pre",
        fontSize: 11, lineHeight: 1.2,
        color: "var(--hg-fg-0)",
        textAlign: "center",
        fontWeight: 500,
      }}>{art.map((l, i) => <div key={i}>{l}</div>)}</div>

      {/* Brand signature */}
      <div style={{
        marginTop: 36,
        textAlign: "center",
        fontFamily: "'Geist Mono', monospace",
        fontSize: 10,
        letterSpacing: "0.28em",
        color: "var(--hg-fg-4)",
      }}>engineered lighting</div>
    </div>
  );
}

/* BootSequence — the animated boot logo. Plays on every launch — a calm,
 * unhurried type-in (~4s, skippable). Reuses BootBanner's exact styling so the
 * boot logo and the in-feed BootBanner are visually identical — this one just
 * types itself in. HomeApp owns the mode decision; this component is purely
 * presentational.
 *
 * Props: { mode, onComplete }
 *  - "animate"  — slow char-by-char reveal → sig fade → calm hold → onComplete()
 *  - "instant"  — full art immediately + a short calm hold → onComplete()
 *                 (the prefers-reduced-motion fallback)
 *  - "settling" — full art + a faint pulsing "connecting…" line; no onComplete
 *                 (HomeApp's settling effect owns the exit)
 */
function BootSequence({ mode, onComplete, className }) {
  // Boot timing — deliberately slow + relaxed. It plays every launch and it's
  // skippable (any key/click), so there's no rush. Tunable here.
  const STEP_CHARS = 2;          // chars revealed per tick
  const STEP_MS = 40;            // tick interval → ~3.3s to type the wordmark
  const ANIMATE_HOLD_MS = 900;   // calm hold after the sig fades in
  const INSTANT_HOLD_MS = 650;   // reduced-motion hold (no typing)
  const TOTAL = BOOT_ART.join("\n").length;
  const [revealed, setRevealed] = useState(mode === "animate" ? 0 : TOTAL);
  const [showSig, setShowSig] = useState(mode !== "animate");
  const doneRef = useRef(false);

  // Keep `onComplete` in a ref so `finish` is a STABLE callback. Without this,
  // if the parent passes an inline-arrow `onComplete` (new ref every render),
  // `finish` would change every parent render — the hold-timeout effects below
  // would re-run and clear+re-arm their setTimeout, so on a frequently
  // re-rendering parent the timeout never fires and the boot sequence hangs.
  const onCompleteRef = useRef(onComplete);
  useEffect(() => { onCompleteRef.current = onComplete; }, [onComplete]);

  const finish = useCallback(() => {
    if (doneRef.current) return;
    doneRef.current = true;
    const cb = onCompleteRef.current;
    if (cb) cb();
  }, []);

  // Char reveal — animate only. Cleared on unmount and on any mode change.
  useEffect(() => {
    if (mode !== "animate") return;
    const iv = setInterval(() => {
      setRevealed((r) => {
        if (r >= TOTAL) { clearInterval(iv); return r; }
        return Math.min(r + STEP_CHARS, TOTAL);
      });
    }, STEP_MS);
    return () => clearInterval(iv);
  }, [mode, TOTAL]);

  // Skip — any key/click jumps the reveal straight to the end (animate only).
  useEffect(() => {
    if (mode !== "animate") return;
    const skip = () => setRevealed(TOTAL);
    document.addEventListener("keydown", skip);
    document.addEventListener("click", skip);
    return () => {
      document.removeEventListener("keydown", skip);
      document.removeEventListener("click", skip);
    };
  }, [mode, TOTAL]);

  // Animate: once fully revealed → sig fades in, calm hold → onComplete().
  useEffect(() => {
    if (mode !== "animate" || revealed < TOTAL) return;
    setShowSig(true);
    const t = setTimeout(finish, ANIMATE_HOLD_MS);
    return () => clearTimeout(t);
  }, [mode, revealed, TOTAL, finish]);

  // Instant: a calm hold, then onComplete().
  useEffect(() => {
    if (mode !== "instant") return;
    const t = setTimeout(finish, INSTANT_HOLD_MS);
    return () => clearTimeout(t);
  }, [mode, finish]);

  // Map the global `revealed` count onto per-line reveal offsets. Each line is
  // always rendered full-width (revealed span + transparent unrevealed span)
  // so there's zero layout shift; the block cursor sits at the frontier.
  let offset = 0;
  const artLines = BOOT_ART.map((line) => {
    const start = offset;
    offset += line.length + 1; // +1 for the joining "\n"
    const n = Math.max(0, Math.min(line.length, revealed - start));
    const isCurrent = mode === "animate" && revealed >= start && n < line.length;
    return { line, n, isCurrent };
  });

  return (
    <div className={className} style={{
      flex: 1,
      display: "flex", flexDirection: "column",
      alignItems: "center", justifyContent: "center",
      background: "var(--hg-bg-0)",
      fontFamily: "'Geist Mono', monospace",
      animation: "hg-fade-up 600ms ease-out",
    }}>
      {/* Cone of light */}
      <div style={{
        whiteSpace: "pre",
        fontSize: 9, lineHeight: 1.2,
        color: "var(--hg-fg-5)",
        textAlign: "center",
        marginBottom: 4,
      }}>{BOOT_CONE.map((l, i) => (
        <div key={i} style={{ opacity: 0.20 + i * 0.07 }}>{l}</div>
      ))}</div>

      {/* Wordmark — typed in, zero layout shift */}
      <div style={{
        whiteSpace: "pre",
        fontSize: 11, lineHeight: 1.2,
        color: "var(--hg-fg-0)",
        textAlign: "center",
        fontWeight: 500,
      }}>{artLines.map(({ line, n, isCurrent }, i) => (
        <div key={i}>
          <span>{line.slice(0, n)}</span>
          {isCurrent && (
            <span style={{
              background: "var(--hg-fg-0)", color: "transparent",
              animation: "hg-caret-blink 1.05s steps(1) infinite",
            }}>{line.slice(n, n + 1) || " "}</span>
          )}
          <span style={{ color: "transparent" }}>
            {isCurrent ? line.slice(n + 1) : line.slice(n)}
          </span>
        </div>
      ))}</div>

      {/* Brand signature — fades in once the wordmark finishes */}
      <div style={{
        marginTop: 36,
        textAlign: "center",
        fontFamily: "'Geist Mono', monospace",
        fontSize: 10,
        letterSpacing: "0.28em",
        color: "var(--hg-fg-4)",
        opacity: showSig ? 1 : 0,
        transition: "opacity 450ms ease-out",
      }}>engineered lighting</div>

      {/* Settling — a faint, slowly-pulsing "connecting…" line */}
      {mode === "settling" && (
        <div style={{
          marginTop: 18,
          fontFamily: "'Geist Mono', monospace",
          fontSize: 9.5, letterSpacing: "0.18em",
          color: "var(--hg-fg-5)",
          animation: "hg-pulse-dot 1.6s ease-in-out infinite",
        }}>connecting…</div>
      )}
    </div>
  );
}

function SigRow({ label, value }) {
  return (
    <div style={{ display: "flex", alignItems: "center" }}>
      <span style={{ color: "var(--hg-ice)", marginRight: 10, fontSize: 7 }}>●</span>
      <span style={{ flex: 1, color: "var(--hg-fg-2)" }}>{label}</span>
      <span style={{ color: "var(--hg-fg-3)" }}>{value}</span>
    </div>
  );
}

/* ── Input row ───────────────────────────────────────────────────────── */
// Categories drive /help grouping + ordering. Each SLASH_CMDS entry
// carries a `category` field; the help renderer collects by category
// in the order defined here. Adding a new command? Pick the best-fit
// category from this list (or add a new one — keep the list small).
const SLASH_CMD_CATEGORIES = [
  { id: "connection", label: "connection",        desc: "set up + maintain the link to HA + the AI stack" },
  { id: "agent",      label: "ask the agent",      desc: "speak to the agent + steer routing" },
  { id: "vision",     label: "vision + cameras",   desc: "frigate, multi-frame describe, snapshots" },
  { id: "world",      label: "world + recap",      desc: "live state, recap, explainability" },
  { id: "voice",      label: "voice + audio",      desc: "TTS swap, mute, voice modes" },
  { id: "debug",      label: "debug + observability", desc: "search chat, see internals, route logs" },
  { id: "mode",       label: "modes + lifecycle",  desc: "simulation, demo, clear, proactive" },
  { id: "meta",       label: "meta",               desc: "list this list" },
];

const SLASH_CMDS = [
  // Phase 11 (palette order): everyday commands lead; setup/infra
  // (connection) sits at the end. /help output is unaffected — it groups
  // by `category` in SLASH_CMD_CATEGORIES order, not by array order.
  // ── everyday: lights, cameras, world ──────────────────────────
  { cmd: "/lights",     hint: "",           desc: "open the Living Lights tuning drawer — 'right now' status, quick warmth/brightness bias sliders, and grouped knobs for the cascade (ToD, working hours, asleep, gaming, movie, defaults). No long chat required.", category: "world" },
  { cmd: "/cameras",    hint: "",            desc: "show a thumbnail snapshot of every configured camera (from the M1 cache or live)", category: "vision" },
  { cmd: "/describe-clip", hint: "<camera> [frames] [interval_s]", desc: "watch a multi-frame clip from a camera and describe motion. e.g. /describe-clip kitchen, /describe-clip driveway 6 1.5", category: "vision" },
  { cmd: "/find-clips", hint: "<query>",    desc: "search Frigate clips via semantic-search CLIP (e.g. 'package on porch'). Returns recent matches with thumbnails.", category: "vision" },
  { cmd: "/world-state",hint: "[<room>|--raw]", desc: "open world-state drawer. <room> pre-filters to one room (click × to clear). '--raw' dumps full JSON inline instead.", category: "world" },
  { cmd: "/recap",      hint: "[hours]",    desc: "summarize recent home activity. e.g. /recap (last 6h) · /recap 24 (today) · /recap 168 (past week)", category: "world" },
  { cmd: "/look",       hint: "<camera> <question>", desc: "ask the vision model a spatial question about a camera — it reasons by 'pointing' (boxing what it sees), rendered as the paper's two-panel figure. e.g. /look kitchen what is on the counter", category: "vision" },
  { cmd: "/apartment",  hint: "prewarm|status", desc: "open the 3d apartment, or warm/check its cached scan assets before opening. alias: /3d", category: "vision" },
  { cmd: "/spatial",    hint: "",           desc: "open the light-footprint map — Addendum 38 Phase 1 calibration review: which lights illuminate which space", category: "vision" },
  { cmd: "/home2",      hint: "on|off",     desc: "toggle the Home 2 spatial layout: real apartment primary, chat docked on the right", category: "vision" },
  { cmd: "/labeler",    hint: "[base <url>]", desc: "open the video timeline labeler — review footage, edit segment labels. alias: /vl", category: "vision" },
  { cmd: "/why",        hint: "[conv-id]",  desc: "open explainability drawer — routing decision + tool calls + final text for the most recent (or specified) conv_id", category: "world" },
  { cmd: "/why-light",  hint: "<zone>",     desc: "explain the last lighting decision for a zone — current classifier state, recent manual overrides (last 24h), and the last few state transitions from the shadow log. Pass no zone to list available zones.", category: "world" },
  { cmd: "/help",       hint: "",           desc: "list commands grouped by category (click any entry to fill the input)", category: "meta" },
  // ── modes + lifecycle ─────────────────────────────────────────
  { cmd: "/simulation", hint: "[scenario | off]", desc: "enter design-review mode (no real services — mocked everything)", category: "mode" },
  { cmd: "/sim",        hint: "<scenario>", desc: "switch simulation scenario · /sim scenarios to list", category: "mode" },
  { cmd: "/proactive",  hint: "[mode on|off | test … | reset]", desc: "proactive-assistant status, mode overrides, and no-leave event tests", category: "mode" },
  { cmd: "/demo",     hint: "",        desc: "play the scripted demo conversation", category: "mode" },
  { cmd: "/clear",    hint: "",        desc: "clear the conversation", category: "mode" },
  { cmd: "/undo-clear", hint: "",      desc: "restore the conversation cleared this session", category: "mode" },
  // ── ask the agent ─────────────────────────────────────────────
  { cmd: "/agent", hint: "", desc: "open the governed Home Agent surface", category: "agent" },
  { cmd: "/ask",        hint: "<text>",     desc: "force external/general provider for this question (bypasses classifier)", category: "agent" },
  { cmd: "/local",      hint: "<text>",     desc: "force local home agent for this question (bypasses classifier)", category: "agent" },
  { cmd: "/route",      hint: "<text>",     desc: "show how the classifier would route this text (no dispatch)", category: "agent" },
  { cmd: "/external",   hint: "on|off|status|set-key", desc: "external provider config + auto-routing toggle", category: "agent" },
  { cmd: "/agent-tools", hint: "",            desc: "list every LLM tool the agent can call (grouped by capability)", category: "agent" },
  { cmd: "/model",    hint: "<name>",  desc: "switch active model", category: "agent" },
  // ── voice + audio ─────────────────────────────────────────────
  { cmd: "/mute",     hint: "[2h|30m|movie]", desc: "mute Jarvis (manual, or for a duration, or for a movie). 'Hey Jarvis, stop' works by voice.", category: "voice" },
  { cmd: "/unmute",   hint: "",        desc: "clear manual mute (TV-active + movie_mode auto-signals still apply)", category: "voice" },
  { cmd: "/voice",    hint: "<name>",  desc: "swap Kokoro TTS voice (e.g. am_eric, af_heart)", category: "voice" },
  { cmd: "/voices",   hint: "",        desc: "list popular voice names", category: "voice" },
  // ── debug + observability ─────────────────────────────────────
  { cmd: "/find",       hint: "<text>",     desc: "search past chat events for matching text", category: "debug" },
  { cmd: "/debug",    hint: "on|off|bundle",  desc: "show/hide diag events or export profile diagnostics", category: "debug" },
  { cmd: "/test",       hint: "classifier|external-privacy|external-suite", desc: "run built-in test suites and print a pass/fail summary", category: "debug" },
  { cmd: "/perf",       hint: "status|copy|lazy on|lazy off", desc: "inspect boot/load performance and toggle web feature lazy loading", category: "debug" },
  { cmd: "/route-log",  hint: "[tail]",     desc: "dump recent external-routing decisions as JSONL. alias: /routes", category: "debug" },
  { cmd: "/lab-dump",       hint: "",       desc: "dump labSamplesRef + labTurnsRef + anchor stats as JSON (Addendum 32 evidence-gathering for line-graph flatness bug)", category: "debug" },
  { cmd: "/lab-dump-watch", hint: "<sec>|stop", desc: "auto-dump every N seconds for 12 iterations (timing-window evidence)", category: "debug" },
  // ── meta ──────────────────────────────────────────────────────
  { cmd: "/about",    hint: "",        desc: "show version + repo info", category: "meta" },
  // ── setup / infra: connection ─────────────────────────────────
  { cmd: "/connect",  hint: "<url> [<token>]", desc: "connect to a Home Assistant endpoint", category: "connection" },
  { cmd: "/endpoint", hint: "<url>",   desc: "change endpoint url", category: "connection" },
  { cmd: "/forget-ha", hint: "", desc: "forget this browser’s saved HA login", category: "connection" },
  { cmd: "/token",    hint: "<token>", desc: "update the HA long-lived access token", category: "connection" },
  { cmd: "/stack-token", hint: "", desc: "disabled: stack credentials are server-side only", category: "connection" },
  { cmd: "/metrics",  hint: "<url>",   desc: "set the metrics-sidecar base url", category: "connection" },
  { cmd: "/s2s",      hint: "<url> | token <hex> | voice <name>", desc: "configure s2s bridge — url, token, or per-session voice override", category: "connection" },
  { cmd: "/profile",  hint: "status|lan|tailscale|custom", desc: "switch or inspect the active service profile", category: "connection" },
  { cmd: "/remote",   hint: "check", desc: "test every configured Home service endpoint", category: "connection" },
  { cmd: "/travel",   hint: "check|status|recovery|bundle", desc: "check travel readiness and copy recovery/debug details", category: "connection" },
];

function isMobileHiddenCommand(cmd) {
  return cmd === "/labeler" || cmd === "/vl";
}

function availableSlashCommands({ mobile = false } = {}) {
  return mobile ? SLASH_CMDS.filter((c) => !isMobileHiddenCommand(c.cmd)) : SLASH_CMDS;
}

function FeatureLoadingSurface({ open, title, status, error, onClose, onRetry, mobile = false, fullscreen = true }) {
  // Overlay layer: a dismissable fullscreen load gains Escape-to-close +
  // focus trap via HomeOverlay; the inline (non-fullscreen) variant stays a
  // plain status region.
  const panelRef = useRef(null);
  const overlayActive = !!(open && fullscreen && onClose);
  window.HomeOverlay.useOverlayLayer({
    key: "feature-loading",
    active: overlayActive,
    onEscape: () => onClose(),
    rootRef: panelRef,
    trap: true,
    initialFocus: "first",
  });
  if (!open) return null;
  const state = status?.state || "idle";
  const pending = state === "loading" || state === "idle";
  const panelStyle = fullscreen ? {
    position: "fixed",
    inset: 0,
    zIndex: 7600,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    padding: mobile ? "18px" : "32px",
    background: "rgba(0,0,0,0.86)",
    color: "var(--hg-fg-0)",
  } : {
    position: "relative",
    minHeight: mobile ? 220 : 320,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    padding: mobile ? "18px" : "32px",
    background: "rgba(0,0,0,0.72)",
    color: "var(--hg-fg-0)",
  };
  return (
    <div
      ref={panelRef}
      style={panelStyle}
      role={overlayActive ? "dialog" : "status"}
      aria-modal={overlayActive ? "true" : undefined}
      aria-live="polite"
    >
      <div style={{
        width: "min(420px, 100%)",
        border: "1px solid var(--hg-border)",
        background: "var(--hg-bg-1)",
        padding: mobile ? "18px" : "22px",
        boxShadow: "var(--hg-app-shadow)",
        fontFamily: "'Geist Mono', monospace",
      }}>
        <div style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 14,
          marginBottom: 14,
        }}>
          <div style={{ fontSize: 10, letterSpacing: 2.4, color: "var(--hg-fg-2)" }}>
            {title}
          </div>
          {onClose && (
            <button type="button" onClick={onClose} style={{
              border: "1px solid var(--hg-border)",
              background: "var(--hg-input-bg)",
              color: "var(--hg-fg-2)",
              padding: "8px 10px",
              fontFamily: "'Geist Mono', monospace",
              fontSize: 11,
              cursor: "pointer",
            }}>close</button>
          )}
        </div>
        <div style={{ fontSize: mobile ? 18 : 20, lineHeight: 1.35 }}>
          {pending ? "loading" : "could not load"}
        </div>
        <div style={{ marginTop: 10, color: error ? "var(--hg-warn)" : "var(--hg-fg-3)", fontSize: 12, lineHeight: 1.5 }}>
          {error || status?.error || (pending ? "pulling this feature module into the running app." : "the module request failed. retry when the local gateway is available.")}
        </div>
        {!pending && onRetry && (
          <button type="button" onClick={onRetry} style={{
            marginTop: 16,
            border: "1px solid var(--hg-ice)",
            background: "var(--hg-ice)",
            color: "var(--hg-bg-0)",
            padding: "9px 14px",
            fontFamily: "'Geist Mono', monospace",
            fontSize: 11,
            cursor: "pointer",
          }}>retry</button>
        )}
      </div>
    </div>
  );
}

function InputRow({ value, onChange, onSend, voice, onMicToggle, isStreaming, onStop, focusToken, mobile = false, theme = "dark", unified = false }) {
  const inputRef = useRef(null);
  const [sel, setSel] = useState(0);
  // HomeApp bumps `focusToken` to pull focus here (e.g. when the chat feed
  // becomes the live surface after boot). The `if (focusToken)` guard makes
  // the mount run (initial focusToken === 0) a no-op — InputRow is always
  // mounted, including behind the FirstRun form, so an unguarded focus()
  // would steal focus from FirstRun's endpoint field on every boot.
  useEffect(() => { if (focusToken) inputRef.current?.focus(); }, [focusToken]);
  const isSlash = value.startsWith("/");
  const firstTok = value.split(/\s+/)[0];
  const slashCommands = availableSlashCommands({ mobile });
  const matches = isSlash ? slashCommands.filter((c) => c.cmd.startsWith(firstTok)) : [];
  const showMenu = isSlash && matches.length > 0 && !value.includes(" ");
  const spatialMode = !!(typeof window !== "undefined" && window.__HOME_SPATIAL_MODE);
  const lightTheme = theme === "light";
  const menuSurface = lightTheme
    ? "var(--hg-bg-3)"
    : spatialMode ? "rgba(5,7,11,0.98)" : "rgba(8,10,14,0.985)";
  const menuSelected = lightTheme
    ? "rgba(31,79,168,0.11)"
    : "rgba(184,216,255,0.08)";
  const menuShadow = lightTheme
    ? "0 18px 42px rgba(60,50,30,0.20), 0 0 0 1px rgba(26,24,18,0.04)"
    : spatialMode ? "0 14px 34px rgba(0,0,0,0.42)" : "0 18px 48px rgba(0,0,0,0.44)";
  const inputSurface = "var(--hg-bg-0)";
  useEffect(() => { if (sel >= matches.length) setSel(0); }, [matches.length, sel]);

  const complete = (cmd) => {
    onChange(cmd + (slashCommands.find(c => c.cmd === cmd)?.hint ? " " : ""));
    inputRef.current?.focus();
  };
  const handleKey = (e) => {
    if (showMenu) {
      if (e.key === "ArrowDown") { e.preventDefault(); setSel((s) => (s + 1) % matches.length); return; }
      if (e.key === "ArrowUp")   { e.preventDefault(); setSel((s) => (s - 1 + matches.length) % matches.length); return; }
      if (e.key === "Tab")       { e.preventDefault(); complete(matches[sel].cmd); return; }
      if (e.key === "Enter" && matches[sel].cmd !== firstTok) { e.preventDefault(); complete(matches[sel].cmd); return; }
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (value.trim().length > 0) onSend();
    }
  };

  return (
    <div className={unified ? "apt-ui-composer" : undefined} style={{ position: "relative", flexShrink: 0 }}>
      {showMenu && (
        <div role="listbox" id="hg-slash-listbox" aria-label="Slash commands" style={{
          position: "absolute", bottom: "100%", left: mobile ? 8 : spatialMode ? 10 : 12, right: mobile ? 8 : spatialMode ? 10 : 12,
          maxHeight: mobile ? "min(270px, 36dvh)" : spatialMode ? "min(260px, 34vh)" : "min(420px, 46vh)",
          overflowY: "auto",
          background: menuSurface,
          border: "1px solid var(--hg-border)",
          borderRadius: spatialMode ? 7 : 8,
          marginBottom: mobile ? 6 : spatialMode ? 7 : 8,
          padding: mobile ? "4px 0" : spatialMode ? "4px 0" : "6px 0",
          fontFamily: "'Geist Mono', monospace", fontSize: mobile ? 11.5 : spatialMode ? 11 : 12,
          boxShadow: menuShadow,
          backdropFilter: lightTheme ? "none" : spatialMode ? "blur(14px)" : "blur(18px)",
          zIndex: 20,
          WebkitOverflowScrolling: "touch",
        }}>
          <div style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: mobile ? "4px 11px 6px" : spatialMode ? "4px 10px 6px" : "4px 12px 8px",
            color: "var(--hg-fg-4)",
            fontSize: mobile ? 8.5 : 9,
            letterSpacing: mobile ? "0.11em" : "0.14em",
            textTransform: "uppercase",
          }}>
            <span>commands</span>
            <span>{matches.length}</span>
          </div>
          {matches.map((m, i) => (
            <div key={m.cmd}
              role="option"
              aria-selected={i === sel}
              id={"hg-slash-opt-" + i}
              onMouseEnter={() => setSel(i)}
              onMouseDown={(e) => { e.preventDefault(); complete(m.cmd); }}
              style={{
                display: mobile ? "grid" : "flex",
                gridTemplateColumns: mobile ? "minmax(74px, max-content) minmax(0, 1fr)" : undefined,
                gridTemplateAreas: mobile ? "\"cmd hint\" \"desc desc\"" : undefined,
                alignItems: mobile ? "start" : "baseline",
                gap: mobile ? "2px 8px" : 10,
                minHeight: mobile ? 40 : "auto",
                padding: mobile ? "7px 11px" : spatialMode ? "6px 10px" : "7px 12px",
                background: i === sel ? menuSelected : "transparent",
                cursor: "pointer",
              }}>
              <span style={{
                gridArea: mobile ? "cmd" : undefined,
                color: i === sel ? "var(--hg-fg-0)" : "var(--hg-fg-1)",
                minWidth: mobile ? 0 : spatialMode ? 74 : 88,
                whiteSpace: "nowrap",
              }}>{m.cmd}</span>
              {m.hint && <span style={{
                gridArea: mobile ? "hint" : undefined,
                color: "var(--hg-fg-4)",
                minWidth: 0,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}>{m.hint}</span>}
              <span style={{
                gridArea: mobile ? "desc" : undefined,
                color: "var(--hg-fg-3)",
                marginLeft: mobile ? 0 : "auto",
                fontFamily: "'Geist', system-ui, sans-serif",
                fontSize: mobile ? 11 : spatialMode ? 10.5 : 11.5,
                lineHeight: mobile ? 1.25 : 1.2,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                maxWidth: mobile ? "100%" : spatialMode ? 150 : "none",
              }}>{m.desc}</span>
            </div>
          ))}
        </div>
      )}
      <div className={unified ? "apt-ui-composer-box" : undefined} style={{
          padding: mobile
            ? "6px 9px calc(7px + env(safe-area-inset-bottom, 0px))"
            : spatialMode ? "9px 12px 11px" : "10px 12px 12px",
        borderTop: "1px solid var(--hg-border)",
        background: inputSurface,
        display: "flex", alignItems: "center", gap: mobile ? 8 : 10,
        minHeight: mobile ? 50 : "auto",
      }}>
        <div style={{ flex: 1, display: "flex", alignItems: "center", gap: 8 }}>
          <input
            ref={inputRef}
            className="hg-focusable"
            aria-label="Command input"
            role="combobox"
            aria-expanded={showMenu}
            aria-controls="hg-slash-listbox"
            aria-activedescendant={showMenu ? "hg-slash-opt-" + sel : undefined}
            aria-autocomplete="list"
            placeholder={isSlash ? "" : unified ? "Ask your home, or type /" : "type or /command"}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={handleKey}
            style={{
              fontFamily: isSlash ? "'Geist Mono', monospace" : "'Geist', system-ui, sans-serif",
              fontSize: mobile ? 16 : isSlash ? 13 : 14,
              flex: 1, background: "transparent", border: "none",
              color: "var(--hg-fg-0)",
              caretColor: "var(--hg-fg-0)",
            }}
          />
          {isStreaming ? (
            <button
              aria-label="Stop generation"
              className="hg-focusable"
              onClick={onStop}
              style={{
                background: lightTheme ? "rgba(26,24,18,0.03)" : "transparent", border: "1px solid var(--hg-border)",
                padding: mobile ? "8px 10px" : "3px 8px", cursor: "pointer",
                color: "var(--hg-fg-2)",
                display: "inline-flex", alignItems: "center", gap: 6,
                fontFamily: "'Geist Mono', ui-monospace, monospace",
                fontSize: mobile ? 10 : 9.5, letterSpacing: "0.16em", textTransform: "uppercase",
                minHeight: mobile ? 40 : "auto",
              }}
              onMouseEnter={(e) => e.currentTarget.style.color = "var(--hg-fg-0)"}
              onMouseLeave={(e) => e.currentTarget.style.color = "var(--hg-fg-2)"}
            >
              <span style={{ display: "inline-block", width: 8, height: 8, background: "currentColor" }}></span>
              stop ⌘.
            </button>
          ) : value.trim().length > 0 && (
            <button
              aria-label="Send"
              className="hg-focusable"
              onClick={onSend}
              style={{
                background: lightTheme ? "rgba(26,24,18,0.03)" : "transparent", border: mobile ? "1px solid var(--hg-border)" : "none", padding: mobile ? "8px 10px" : 0,
                color: "var(--hg-fg-2)", cursor: "pointer",
                display: "inline-flex", alignItems: "center", gap: 4,
                fontFamily: "'Geist Mono', ui-monospace, monospace",
                fontSize: mobile ? 10 : 9.5, letterSpacing: "0.16em", textTransform: "uppercase",
                minHeight: mobile ? 40 : "auto",
                borderRadius: mobile ? 6 : 0,
              }}
              onMouseEnter={(e) => e.currentTarget.style.color = "var(--hg-fg-0)"}
              onMouseLeave={(e) => e.currentTarget.style.color = "var(--hg-fg-2)"}
            >{isSlash ? "run" : "send"} <IconSend size={11} /></button>
          )}
        </div>
        {/* v6: inline "tap mic to end" hint next to the mic button while
            a voice session is active. The VoiceBanner used to carry this
            hint on the right edge, but moving it here collapses the two
            persistent strips into one. */}
        {(voice.state === "listening" || voice.state === "speaking") && (
          <span style={{
            fontFamily: "'Geist Mono', ui-monospace, monospace",
            fontSize: mobile ? 9 : 9.5,
            letterSpacing: "0.12em",
            color: "var(--hg-fg-4)",
            whiteSpace: "nowrap",
            display: mobile ? "none" : "inline",
          }}>tap mic to end</span>
        )}
        <MicButton state={voice.state} onClick={onMicToggle} mobile={mobile} />
      </div>
    </div>
  );
}

/* VoiceModeButton + the /s2s on|off slash command + the persistent
 * `s2sMode` toggle were retired in Phase 1.5. Voice mode is now
 * always-available; tap the mic icon to enter a voice session, tap
 * again to end it. Bridge default voice is Chatterbox-Gianna; swap
 * voices per-session with /voice <name>. */

function MicButton({ state, onClick, mobile = false }) {
  const enabled = window.homeVoiceEnabled?.() === true;
  const isOff = state === "inactive";
  const isErr = state === "no-mic" || state === "error";
  const isListening = state === "listening";
  const isProcessing = state === "processing";
  const isSpeaking = state === "speaking";
  // Phase 1.5c: "active" = any non-idle/error state. The reactive
  // LiveWaveform replaces the static IconWaveLive so the icon pulses
  // with real audio whenever the session is open. Source flips to
  // "player" during the speaking state, "mic" during everything else
  // (listening picks up user voice, thinking/transcribing/ready show
  // a quiet idle pose since no audio is flowing).
  const isActive = !isOff && !isErr;

  const bg = (isListening || isSpeaking) ? "var(--hg-ice-glow)" : "transparent";
  const fg = isErr ? "var(--hg-warn)"
            : (isActive || isProcessing) ? "var(--hg-ice-bright)"
            : "var(--hg-fg-1)";
  const animation =
    isListening ? "hg-breathe 1.8s ease-in-out infinite"
    : isSpeaking ? "hg-speak 0.9s ease-in-out infinite"
    : "none";

  return (
    <button
      aria-label={!enabled ? "Voice disabled — type a message" : state === "inactive" ? "Start voice mode" : "Stop voice mode (" + state + ")"}
      disabled={!enabled}
      title={!enabled ? "Voice disabled — typed chat is available" : undefined}
      aria-pressed={state !== "inactive"}
      className="hg-focusable"
      onClick={onClick}
      style={{
        width: mobile ? 44 : 36, height: mobile ? 44 : 36,
        background: bg,
        border: `1px solid ${isErr ? "var(--hg-warn)" : (isListening || isSpeaking) ? "transparent" : "var(--hg-border)"}`,
        color: fg,
        display: "inline-flex", alignItems: "center", justifyContent: "center",
        cursor: "pointer", padding: 0, borderRadius: 999,
        position: "relative",
        transition: "background 240ms cubic-bezier(.4,0,.2,1), color 240ms, border-color 240ms",
        animation,
        flexShrink: 0,
      }}
    >
      {isProcessing ? (
        <svg width="16" height="16" viewBox="0 0 24 24" style={{ animation: "hg-rotate 1.1s linear infinite" }}>
          <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="14 60" strokeLinecap="round" />
        </svg>
      ) : isActive ? (
        <LiveWaveform source={isSpeaking ? "player" : "mic"} bars={5} height={11} />
      ) : (
        <IconMic size={15} />
      )}
    </button>
  );
}

/* ── Voice mode banner — quiet text strip above input ────────────────── */
/* VoiceBanner — visible status strip below the chat feed. Now supports
 * the expanded voice-mode state set (May 2026):
 *
 *   inactive     → banner hidden (voice mode off OR ready-idle and we
 *                  suppress the banner to reduce noise)
 *   ready        → "voice mode — tap mic to speak" (voice mode on, idle)
 *   listening    → mic capturing user speech (wave animation)
 *   transcribing → STT in flight (brief flash, ~200ms typically)
 *   thinking     → LLM is generating the response
 *   speaking     → TTS PCM streaming, audio playing back
 *   error        → mic denied / WS down / TTS down — tap to retry
 *
 * The bridge drives transcribing/thinking/speaking via
 * `{type: "state", state: "..."}` WS control messages on the s2s channel.
 * Listening/inactive are driven locally by the mic state. */
function VoiceBanner({ voice, onRetry }) {
  if (window.homeVoiceEnabled?.() !== true) return null;
  if (voice.state === "inactive") return null;
  // v6.2: transient states (listening / speaking / transcribing /
  // thinking) are now displayed inline in the MetricsStrip summary so
  // there's only one persistent strip above the input row. VoiceBanner
  // only renders for error / no-mic / ready states that genuinely need
  // a dedicated callout.
  if (voice.state === "listening" || voice.state === "speaking"
      || voice.state === "transcribing" || voice.state === "thinking") {
    return null;
  }
  const base = {
    padding: "6px 16px",
    borderTop: "1px solid var(--hg-border-soft)",
    display: "flex", alignItems: "center", gap: 8,
    fontFamily: "'Geist Mono', ui-monospace, monospace",
    fontSize: 11,
  };
  if (voice.state === "no-mic") {
    return (
      <div role="status" style={{ ...base, color: "var(--hg-warn)" }}>
        <StatusDot tone="error" size={5} />
        mic unavailable — using text
      </div>
    );
  }
  if (voice.state === "error") {
    return (
      <div role="status" style={{ ...base, color: "var(--hg-warn)" }}>
        <StatusDot tone="error" size={5} />
        <span>{voice.message || "voice error"}</span>
        <button
          className="hg-focusable hg-mobile-touch"
          onClick={onRetry}
          style={{
            marginLeft: "auto",
            background: "transparent",
            border: "1px solid var(--hg-warn)",
            color: "var(--hg-warn)",
            fontFamily: "'Geist Mono', monospace",
            fontSize: 10.5,
            letterSpacing: "0.16em",
            textTransform: "uppercase",
            padding: "2px 6px",
            borderRadius: 2,
            cursor: "pointer",
          }}
        >retry</button>
      </div>
    );
  }
  if (voice.state === "ready") {
    return (
      <div role="status" style={{ ...base, color: "var(--hg-fg-3)" }}>
        <StatusDot tone="ok" size={5} />
        <span style={{ letterSpacing: "0.12em" }}>voice mode</span>
        <span style={{ marginLeft: "auto", color: "var(--hg-fg-4)" }}>tap mic to speak</span>
      </div>
    );
  }
  if (voice.state === "transcribing") {
    return (
      <div role="status" style={{ ...base, color: "var(--hg-ice)" }}>
        <StatusDot tone="info" size={5} />
        <span>transcribing…</span>
      </div>
    );
  }
  if (voice.state === "thinking") {
    return (
      <div role="status" style={{ ...base, color: "var(--hg-ice)" }}>
        <span style={{
          display: "inline-block",
          width: 14, height: 4,
          background: "linear-gradient(90deg, var(--hg-ice) 0%, transparent 100%)",
          animation: "hg-breathe 1.6s ease-in-out infinite",
        }}/>
        <span>thinking…</span>
      </div>
    );
  }
  // Active states with wave: listening, speaking. The wave is now
  // driven by a real AnalyserNode (mic input during listening, player
  // output during speaking) — see LiveWaveform below.
  // v6: "tap mic to end" hint moved to InputRow next to the mic button.
  return (
    <div style={{ ...base, color: "var(--hg-ice)" }}>
      <LiveWaveform
        source={voice.state === "speaking" ? "player" : "mic"}
        bars={18} height={9}
      />
      <span>{voice.state}…</span>
    </div>
  );
}

/* LiveWaveform — Phase 1.5 item 6.
 *
 * Reads from window.s2sAnalysers.{mic|player} (set up in home-s2s.jsx)
 * each animation frame, and writes scaleY transforms to the bar spans.
 * Falls back to a neutral idle pose when the named analyser isn't
 * available yet (e.g. before the assistant has played any audio for
 * the speaking-state analyser to attach).
 *
 * Lightweight: 18 transforms per frame, no React re-render in the
 * loop (refs only). At 60fps that's ~1080 GPU-cheap composite-only
 * style updates per second. */
function LiveWaveform({ source = "mic", bars = 18, height = 9 }) {
  const refs = useRef([]);
  const heights = useRef(new Array(bars).fill(0.25));
  useEffect(() => {
    const buf = new Uint8Array(64);
    let raf = 0;
    const tick = () => {
      const a = (typeof window !== "undefined" && window.s2sAnalysers)
        ? window.s2sAnalysers[source] : null;
      if (a) {
        try { a.getByteFrequencyData(buf); }
        catch (e) { /* dead analyser */ }
        for (let i = 0; i < bars; i++) {
          // Sample lower frequency bins (speech sits below 4 kHz);
          // the upper bins are noise/silence on speech audio.
          const idx = Math.floor((i / bars) * 32);
          const v = buf[idx] / 255;
          heights.current[i] = heights.current[i] * 0.55 + v * 0.45;
          const el = refs.current[i];
          if (el) {
            el.style.transform = `scaleY(${0.2 + heights.current[i] * 1.1})`;
          }
        }
      } else {
        // Idle: settle bars towards a neutral resting pose so the
        // transition out of a session isn't jarring.
        for (let i = 0; i < bars; i++) {
          heights.current[i] = heights.current[i] * 0.85 + 0.25 * 0.15;
          const el = refs.current[i];
          if (el) {
            el.style.transform = `scaleY(${0.2 + heights.current[i] * 1.1})`;
          }
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [source, bars]);
  return (
    <span style={{
      display: "inline-flex", gap: 2, alignItems: "center",
      height, color: "var(--hg-ice)",
    }}>
      {Array.from({ length: bars }).map((_, i) => (
        <span key={i} ref={(el) => (refs.current[i] = el)} style={{
          width: 2, height,
          background: "var(--hg-ice-bright)",
          transformOrigin: "center",
          transform: "scaleY(0.25)",
          transition: "transform 60ms linear",
          borderRadius: 1,
        }}/>
      ))}
    </span>
  );
}

/* ── Event rendering switch ──────────────────────────────────────────── */
function EventRenderer({ e }) {
  switch (e.kind) {
    case "user":     return <UserMsg time={e.time} text={e.text} />;
    case "voice":    return <VoiceTranscript time={e.time} text={e.text} />;
    case "thinking": return <ThinkingLog time={e.time} text={e.text} />;
    case "tool":     return <ToolCall time={e.time} name={e.name} args={e.args} status={e.status} latency={e.latency} />;
    case "action":   return <ActionCard time={e.time} title={e.title} service={e.service} target={e.target} attrs={e.attrs} status={e.status} latency={e.latency} reason={e.reason} />;
    case "home":     return <HomeResponse time={e.time} text={e.text} streaming={e.streaming} />;
    case "system":   return <SystemEvent time={e.time} text={e.text} tone={e.tone} />;
    default: return null;
  }
}

/* ── The main App ────────────────────────────────────────────────────── */

const DEFAULT_METRICS = {
  model: "—", ttft: null, tps: null, e2e: null,
  gpu: 0, vram: 0, vramMax: 0, cpu: 0, ram: 0, ramMax: 0,
};

const CLEARED_METRICS = { ...DEFAULT_METRICS, model: null };

function emptyMetricsHistory() {
  return { gpu: [], vram: [], cpu: [], ram: [], ttft: [], tps: [] };
}

function emptyNetworkMetrics() {
  return { udm: null, switches: [], clientsOnline: 0, clientsKnown: 0 };
}

function hasLiveModelName(modelName) {
  const s = typeof modelName === "string" ? modelName.trim() : "";
  return !!s && s !== "\u2014" && s !== "\u00e2\u20ac\u201d";
}

// Phase 1.5: the AI box always serves the metrics-sidecar (port 8092)
// and the personaplex-bridge (port 8094). They do NOT run on HAOS.
// Earlier versions derived these from the HA endpoint hostname, which
// pointed fresh installs at HAOS:8092/8094 where nothing was listening
// and silently broke voice mode + identity UX. Default to the AI-box
// LAN IP; /metrics <url> and /s2s <url> still override per-install.
function metricsBaseFromEndpoint(_endpoint) {
  if (typeof window !== "undefined" && window.HomeServices) {
    const configured = window.HomeServices.get("metrics");
    if (configured) return configured;
  }
  if (typeof window !== "undefined" && window.HG_DEFAULT_METRICS_BASE) {
    return window.HG_DEFAULT_METRICS_BASE;
  }
  return "http://192.168.0.100:8092";
}

const HOME_SERVICE_BY_RUNTIME_KEY = {
  HG_DEFAULT_HA_BASE: "ha",
  HG_DEFAULT_METRICS_BASE: "metrics",
  HG_DEFAULT_VLLM_BASE: "vllm",
  HG_DEFAULT_VISION_BASE: "vision",
  HG_DEFAULT_INTELLIGENCE_BASE: "intelligence",
  HG_DEFAULT_SUPERVISOR_BASE: "supervisor",
  HG_DEFAULT_S2S_BASE: "s2s",
  HG_DEFAULT_TRACKER_BASE: "tracker",
  HG_DEFAULT_VIDEO_LABELER_BASE: "videoLabeler",
  HG_DEFAULT_FRIGATE_BASE: "frigate",
  HG_DEFAULT_APARTMENT_ASSET_BASE: "apartmentAssets",
};

function webDefaultBase(key) {
  const service = HOME_SERVICE_BY_RUNTIME_KEY[key];
  if (typeof window !== "undefined" && window.HomeServe?.active) return window[key] || "";
  if (typeof window !== "undefined" && window.HomeServices && service) {
    const configured = window.HomeServices.get(service);
    if (configured) return String(configured).replace(/\/+$/, "");
  }
  if (typeof window !== "undefined" && window[key]) {
    return String(window[key]).replace(/\/+$/, "");
  }
  return "";
}

function normalizeServiceUrlForCompare(value) {
  return String(value || "").trim().replace(/\/+$/, "").toLowerCase();
}

function siblingServiceBase(metricsBase, endpoint, key, port, fallback) {
  const configured = webDefaultBase(key);
  if (configured) return configured;
  const source = metricsBase || metricsBaseFromEndpoint(endpoint);
  try {
    const u = new URL(source);
    return `${u.protocol}//${u.hostname}:${port}`;
  } catch {
    return fallback;
  }
}

function intelligenceBaseFromEndpoint(metricsBase, _endpoint) {
  const configured = webDefaultBase("HG_DEFAULT_INTELLIGENCE_BASE");
  if (configured) return configured;
  try {
    const saved = localStorage.getItem("hg-intelligence-base");
    if (saved && !window.HomeServices) return saved.replace(/\/+$/, "");
  } catch {}
  return siblingServiceBase(metricsBase, _endpoint, "HG_DEFAULT_INTELLIGENCE_BASE", 8095, "http://192.168.0.100:8095");
}

function s2sBaseFromEndpoint(_endpoint) {
  const configured = webDefaultBase("HG_DEFAULT_S2S_BASE");
  if (configured) return configured;
  return "http://192.168.0.100:8094";
}

function visionBaseFromEndpoint(metricsBase, endpoint) {
  return siblingServiceBase(metricsBase, endpoint, "HG_DEFAULT_VISION_BASE", 8091, "http://192.168.0.100:8091");
}

function groundedVisionBaseFromEndpoint(metricsBase, endpoint) {
  const configured = webDefaultBase("HG_DEFAULT_GROUNDED_VISION_BASE");
  if (configured) return configured;
  return visionBaseFromEndpoint(metricsBase, endpoint);
}

function visionMediaUrlFromEndpoint(pathOrUrl, metricsBase, endpoint) {
  const raw = String(pathOrUrl || "").trim();
  if (!raw) return "";
  if (raw.startsWith("/proxy/")) return raw;
  if (/^https?:\/\//i.test(raw)) {
    try {
      const u = new URL(raw);
      const proxied = webDefaultBase("HG_DEFAULT_VISION_BASE");
      const isBrowserProxy = proxied && proxied.startsWith("/");
      const isVisionSidecar =
        u.port === "8091" ||
        /^192\.168\./.test(u.hostname) ||
        /^100\./.test(u.hostname) ||
        u.hostname === "localhost" ||
        u.hostname === "127.0.0.1" ||
        u.hostname === "engineeredlightingserver1" ||
        u.hostname.endsWith(".taild52a15.ts.net");
      if (isBrowserProxy && isVisionSidecar) {
        return `${proxied.replace(/\/+$/, "")}${u.pathname}${u.search}`;
      }
    } catch {
      return raw;
    }
    return raw;
  }
  const base = visionBaseFromEndpoint(metricsBase, endpoint);
  if (!base) return raw;
  return `${String(base).replace(/\/+$/, "")}/${raw.replace(/^\/+/, "")}`;
}

function groundedVisionMediaUrlFromEndpoint(pathOrUrl, metricsBase, endpoint) {
  const raw = String(pathOrUrl || "").trim();
  if (!raw) return "";
  const base = groundedVisionBaseFromEndpoint(metricsBase, endpoint);
  if (!base) return raw;
  if (/^https?:\/\//i.test(raw)) {
    try {
      const parsed = new URL(raw);
      return `${String(base).replace(/\/+$/, "")}${parsed.pathname}${parsed.search}`;
    } catch {
      return raw;
    }
  }
  if (raw.startsWith("/proxy/")) return raw;
  return `${String(base).replace(/\/+$/, "")}/${raw.replace(/^\/+/, "")}`;
}

function supervisorBaseFromEndpoint(metricsBase, endpoint) {
  return siblingServiceBase(metricsBase, endpoint, "HG_DEFAULT_SUPERVISOR_BASE", 8093, "http://192.168.0.100:8093");
}

// ─────────────────────────────────────────────────────────────────────
// Dedup-lookup helpers — pure predicates shared by:
//   1. SSE chat-tee handler (renders LOCAL turns via metrics-sidecar
//      broadcast of vLLM completions).
//   2. extended_openai_conversation.conversation.finished subscriber
//      (renders EXTERNAL turns + any other HA-routed turn the SSE feed
//      doesn't see).
// Both sources can fire for the same conversation_id with the same
// text, in either order, depending on race timing. These predicates
// catch the duplicate by exact text match within a bounded lookback
// window — keeping the dedup symmetric across fire orders.
// ─────────────────────────────────────────────────────────────────────
// Dedup helpers — used by every source that adds chat bubbles. Match
// by EXACT text + recent time window. The time window matters because
// the same question/answer can recur turn-to-turn (e.g., user asks
// "do you see me?" 5 times, agent returns the same canned phrasing
// each time — we MUST render all 5). The historical 20-event lookback
// without a time gate caused the 2nd+ identical answers to be eaten.
//
// 8s window catches the cross-source race (SSE + WS event firing for
// the same turn within ~1s) without folding distinct turns. Same
// window for user + assistant since the racing-source problem is
// symmetric.
function _withinWindow(eventTimeStr, windowMs = 8000, nowDate = new Date()) {
  // ev.time is fmtTime() output: "HH:MM:SS" 24h. We only care about
  // very recent (< windowMs) so reconstruct a Date for "today" and
  // compare. If parsing fails, conservatively return true (treat as
  // recent — preserves old dedup-by-count behavior as fallback).
  if (typeof eventTimeStr !== "string") return true;
  const m = eventTimeStr.match(/^(\d{2}):(\d{2}):(\d{2})$/);
  if (!m) return true;
  const d = new Date(nowDate);
  d.setHours(+m[1], +m[2], +m[3], 0);
  let diff = nowDate.getTime() - d.getTime();
  // Handle midnight wrap: if event "looks" like it's in the future,
  // assume it was yesterday and add 24h.
  if (diff < -windowMs) diff += 86400000;
  return diff >= 0 && diff <= windowMs;
}

function findRecentUserIdx(prev, text, lookback = 8, windowMs = 8000) {
  const target = canonicalChatText(normalizeChatEventText(text || ""));
  if (!target) return -1;
  const now = new Date();
  const start = Math.max(0, prev.length - lookback);
  for (let i = prev.length - 1; i >= start; i--) {
    const e = prev[i];
    if ((e.kind === "user" || e.kind === "voice") &&
        canonicalChatText(normalizeChatEventText(e.text || "")) === target &&
        _withinWindow(e.time, windowMs, now)) {
      return i;
    }
  }
  return -1;
}

function findRecentAssistantIdx(prev, text, kind = "home", lookback = 20, windowMs = 8000) {
  const target = canonicalChatText(normalizeChatEventText(text || ""));
  if (!target) return -1;
  const now = new Date();
  const start = Math.max(0, prev.length - lookback);
  for (let i = prev.length - 1; i >= start; i--) {
    const e = prev[i];
    if (e.kind === kind &&
        canonicalChatText(normalizeChatEventText(e.text || "")) === target &&
        _withinWindow(e.time, windowMs, now)) {
      return i;
    }
  }
  return -1;
}

function findRecentAssistantLikeIdx(prev, text, kind = "home", lookback = 20, windowMs = 8000) {
  const target = normalizeChatEventText(text || "");
  const targetKey = canonicalChatText(target);
  if (!targetKey) return -1;
  const now = new Date();
  const start = Math.max(0, prev.length - lookback);
  for (let i = prev.length - 1; i >= start; i--) {
    const e = prev[i];
    if (e.kind !== kind || !_withinWindow(e.time, windowMs, now)) continue;
    const existing = normalizeChatEventText(e.text || "");
    if (canonicalChatText(existing) === targetKey) return i;
    if (isNearDuplicateChatText(existing, target)) return i;
  }
  return -1;
}

function findPriorAssistantSameTurnIdx(prev, text, kind = "home", lookback = 60) {
  const target = normalizeChatEventText(text || "");
  const targetKey = canonicalChatText(target);
  if (!targetKey) return -1;
  const start = Math.max(0, prev.length - lookback);
  for (let i = prev.length - 1; i >= start; i--) {
    const e = prev[i];
    if (e?.kind === "user" || e?.kind === "voice") return -1;
    if (e?.kind !== kind) continue;
    const existing = normalizeChatEventText(e.text || "");
    if (canonicalChatText(existing) === targetKey) return i;
    if (isNearDuplicateChatText(existing, target)) return i;
  }
  return -1;
}

function findAssistantDuplicateIdx(prev, text, kind = "home", lookback = 60) {
  return findPriorAssistantSameTurnIdx(prev, text, kind, lookback);
}

function findActiveAssistantStreamingIdx(prev, kind = "home", lookback = 80) {
  const start = Math.max(0, prev.length - lookback);
  for (let i = prev.length - 1; i >= start; i--) {
    const e = prev[i];
    if (e?.kind === "user" || e?.kind === "voice") return -1;
    if (e?.kind === kind && e?.streaming) return i;
  }
  return -1;
}

function isDirectLightStateQuestion(text) {
  const t = String(text || "").toLowerCase().replace(/[^\w\s]/g, " ").replace(/\s+/g, " ").trim();
  if (!t) return false;
  if (!/\b(lights?|lamps?)\b/.test(t)) return false;
  if (!/\bon\b/.test(t)) return false;
  if (/\b(turn|switch|toggle|set|make|dim|brighten)\b/.test(t)) return false;
  return /\b(which|what|list|show|tell|are|currently)\b/.test(t);
}

function humanizeEntityId(entityId) {
  return String(entityId || "")
    .replace(/^[^.]+\./, "")
    .replace(/_/g, " ")
    .replace(/\b\w/g, (m) => m.toUpperCase());
}

function friendlyStateName(state, modelNames) {
  const entityId = state?.entity_id || "";
  const modelName = modelNames?.get?.(entityId);
  if (modelName) return modelName;
  return state?.attributes?.friendly_name || humanizeEntityId(entityId);
}

function isLightOrLampState(state, apartmentSwitchIds) {
  const entityId = state?.entity_id || "";
  const domain = entityId.split(".")[0];
  if (domain === "light") return true;
  if (domain !== "switch") return false;
  if (apartmentSwitchIds?.has?.(entityId)) return true;
  const haystack = `${state?.attributes?.friendly_name || ""} ${humanizeEntityId(entityId)}`.toLowerCase();
  return /\b(light|lamp|lamps|ambient)\b/.test(haystack);
}

// When the web gateway holds the HA token it hands the page only a marker,
// which it swaps for the real token on /proxy/ha. Home then connects without
// asking. The marker is never persisted and never sent anywhere but the proxy.
function withGatewayHaToken(prefs) {
  if (typeof window !== "undefined" && window.HomeServe?.active) {
    return { ...prefs, endpoint: window.HG_DEFAULT_HA_BASE,
      token: window.__HOME_WEB_HA_TOKEN_PROXY === true ? window.__HOME_WEB_HA_TOKEN : "",
      metricsBase: window.HG_DEFAULT_METRICS_BASE, s2sBase: window.HG_DEFAULT_S2S_BASE, s2sToken: "" };
  }
  if (typeof window === "undefined" || window.__HOME_WEB_HA_TOKEN_PROXY !== true ||
      typeof window.__HOME_WEB_HA_TOKEN !== "string" || !window.__HOME_WEB_HA_TOKEN ||
      prefs.token || prefs.endpoint !== window.HG_DEFAULT_HA_BASE) return prefs;
  return { ...prefs, token: window.__HOME_WEB_HA_TOKEN };
}

/* Phase 1 is UI composition only. URL links remain stronger than saved UI preferences. */
function resolveApartmentHomeLayout(search, storage) {
  const params = new URLSearchParams(search || "");
  const explicit = params.get("apartmentRedesign");
  if (explicit === "1") return "unified";
  if (explicit === "0") return "classic";
  const raw = String(params.get("layout") || params.get("view") || params.get("home2") || "").toLowerCase();
  if (["spatial", "home2", "2"].includes(raw)) return "spatial";
  if (["classic", "chat", "off", "1"].includes(raw)) return "classic";
  if (params.has("spatial2") || params.has("spatial-home") || params.get("home2") === "") return "spatial";
  try {
    const saved = storage?.getItem("home.apartmentRedesign.v1");
    if (saved === "0") return "classic";
  } catch (_) { /* Private browsing still has the default screen. */ }
  return "unified";
}
if (typeof window !== "undefined") window.HomeApartmentShell = { resolveLayout: resolveApartmentHomeLayout };

/* Remains mounted when its tab is hidden: drafts, feed, voice and action owners stay in HomeNormalApp. */
function HomeChatSurface({ children, unified, active, style }) {
  return <div className={unified ? "apt-home-chat" : undefined} hidden={unified && !active}
    data-home-chat-surface="1" style={unified ? undefined : style}>{children}</div>;
}

// The den stream owns the one coordinator poll and the associated DOM controls.
// Moving those elements between shell views must not start another poll or discard feedback.
function DenPanelMount({ element }) {
  const host = useRef(null);
  React.useLayoutEffect(() => {
    if (!element || !host.current) return;
    host.current.appendChild(element);
    return () => element.remove();
  }, [element]);
  return <div ref={host} />;
}

function subscribeDenWorkspace(notify) {
  window.addEventListener("home-den-workspace", notify);
  return () => window.removeEventListener("home-den-workspace", notify);
}
const readDenWorkspace = () => window.HomeDenLiveView?.workspace?.() ?? null;

function useDenFrame(active) {
  const [, setRevision] = useState(0);
  useEffect(() => {
    if (!active) return;
    const update = () => setRevision(n => n + 1);
    window.addEventListener("home-den-workspace-frame", update);
    return () => window.removeEventListener("home-den-workspace-frame", update);
  }, [active]);
}

function subscribeDenDecision(notify) {
  window.addEventListener("home-den-decision", notify);
  return () => window.removeEventListener("home-den-decision", notify);
}
function DenControlsDecision({ workspace }) {
  const card = React.useSyncExternalStore(subscribeDenDecision, workspace.lightCard, workspace.lightCard);
  return <section className="apt-den-latest" aria-label="Latest lighting decision">
    <div><span className="apt-ui-heading">Latest lighting decision</span>
      <strong>{card?.value || "No recorded decision"}</strong>
      {card?.sub && <small>{card.sub}</small>}</div>
    <button className="apt-ui-button is-small" type="button" onClick={event => workspace.openNode("coordinator", event.currentTarget)}>Why</button>
  </section>;
}

const denNeighbours = {
  occupancy: [["qwen", "What Qwen made of it"]],
  camera: [["perception", "What the room saw"], ["qwen", "What Qwen made of it"]],
  perception: [["camera", "See the camera input"], ["qwen", "What Qwen made of it"]],
  qwen: [["perception", "See the evidence"], ["coordinator", "What the lights did"]],
};
function DenNodeInspector({ workspace, selection, tab, close, navigate, embedded = false }) {
  useDenFrame(selection.id !== "coordinator");
  const root = useRef(null);
  const backButton = useRef(null);
  const previousId = useRef(selection.id);
  React.useLayoutEffect(() => {
    if (previousId.current !== selection.id) backButton.current?.focus();
    previousId.current = selection.id;
  }, [selection.id]);
  window.HomeOverlay.useOverlayLayer({ key: "den-node-inspector", active: !embedded, rootRef: root,
    trap: false, initialFocus: "first", onEscape: close, restoreTo: () => selection.opener });
  const id = selection.id;
  const info = workspace.nodeDetails(id);
  const proPlacement = id === "occupancy" && window.HomeDenLabelsView?.proPlacementAction?.();
  const decision = id === "coordinator";
  const title = decision ? "Lighting decision" : (info?.role || "Node") + " details";
  const origin = tab === "chat" ? "Chat" : tab === "camera" ? "Camera" : "Controls";
  return <section ref={root} className="apt-den-node-inspector" aria-label={title} data-den-node-inspector={id}>
    {!embedded && <header><button ref={backButton} type="button" className="apt-ui-button is-small" aria-label={"Back to " + origin}
      onClick={close}>‹ {origin}</button><small>Esc also goes back</small></header>}
    {decision ? workspace.decisionElement ? <DenPanelMount element={workspace.decisionElement} /> : <p>No recorded lighting decision is available.</p>
      : <article key={id}><small>{info?.system}</small><h2>{info?.value || "Awaiting observation"}</h2>
        <p>{info?.sub || "No supporting observation is available."}</p>
        {info?.activityDetails?.length > 0 && <dl aria-label="Activity evidence by person">
          {info.activityDetails.map(([who, evidence], i) => <React.Fragment key={who + i}>
            <dt>{who}</dt><dd>{evidence}</dd></React.Fragment>)}
        </dl>}
        {proPlacement && <button type="button" className="apt-ui-button is-small" onClick={() => {
          if (window.HomeDenLabelsView?.beginProPlacement?.()) close();
        }}>{proPlacement === "edit" ? "Edit Presence Pro location" : "Place Presence Pro"}</button>}
        <nav aria-label="Related nodes">{id === "camera" && workspace.canOpenCamera() &&
          <button type="button" className="apt-ui-button is-small" onClick={() => {
            close(); window.dispatchEvent(new Event("home-den-open-oak-camera"));
          }}>Open live camera</button>}{(denNeighbours[id] || []).map(([next, label]) =>
          <button key={next} type="button" className="apt-ui-button is-small" onClick={() => navigate(next)}>{label} ›</button>)}</nav>
        <details><summary>Technical details</summary><dl>{(info?.rows || []).map(([key, value], i) =>
          <React.Fragment key={key + i}><dt>{key}</dt><dd>{value}</dd></React.Fragment>)}</dl></details>
      </article>}
  </section>;
}

function ApartmentChatTurn({ group, density, unified, onConfirmAction, onCancelAction, onUndoAction, onControlAction, controlLifecycles, onWhy , aimBridge }) {
  const ChatEvent = window.EventContent;
  // Keep the same component and event path across layout switches. Remounting
  // an action or private review would discard its local lifecycle state.
  return <div className={unified ? "hg-fade apt-ui-chat-turn" : "hg-fade"} data-speaker={group.speaker}>
    <TurnHeader speaker={group.speaker} time={group.time} tone={group.speaker === "system" ? "system" : group.speaker} />
    <TurnBody density={density}>{group.events.map(event =>
      <div key={event.id} className={unified ? "apt-ui-chat-event" : undefined} data-kind={event.kind}>
        {event.kind === "apartment-aim-proposal" && window.AptChatAimCard ? <window.AptChatAimCard event={event} bridge={aimBridge} />
          : <ChatEvent e={event} onConfirm={onConfirmAction} onCancel={onCancelAction} onUndo={onUndoAction}
          onControlAction={onControlAction} lifecycle={controlLifecycles ? controlLifecycles.get(event.id) : undefined} onWhy={onWhy} />}
      </div>)}</TurnBody>
  </div>;
}

/* Chat bound to the room (APT-C02/C03), Apartment only. A strip under each
 * turn: chips for the lights and named aims a completed reply names, Show and
 * Adjust for an action card's light, the "About" a message carried and how a
 * Stop ended. It only highlights and selects through the room bridge and never
 * sends; the turn above keeps delegating every event to EventContent. */
function ApartmentChatRoomRefs({ group, room, bridge, bindings }) {
  const showTimer = useRef(null);
  useEffect(() => () => clearTimeout(showTimer.current), []);
  const api = window.HomeApartmentChatContext;
  if (!api) return null;
  const rows = [];
  const hover = ref => { try { return bridge?.hover?.(ref) === true; } catch (_) { return false; } };
  for (const event of group.events) {
    if (event.streaming) continue;
    if (["home", "assistant", "action"].includes(event.kind) && !bindings.has(event.id)) bindings.set(event.id, api.bindEvent(event, room));
    const binding = bindings.get(event.id) || null;
    if (event.kind === "user" && typeof event.about === "string") {
      rows.push(<p key={event.id + ":about"} className="apt-ui-chat-about">About {event.about}</p>);
    }
    if (event.stopped) rows.push(<p key={event.id + ":stopped"} className="apt-ui-chat-about">Reply cut short</p>);
    const refs = binding?.refs || [];
    if (refs.length) rows.push(<div key={event.id + ":refs"} className="apt-ui-chat-refs" role="group" aria-label="In the room">
      {refs.map(ref => {
        const reason = api.availability(ref, binding, room), selectable = !reason && ref.kind === "light";
        const note = reason || (ref.kind === "aim" ? "The named-aim inspector isn't available yet." : "");
        return <button key={ref.kind + ":" + ref.id} type="button" className="apt-ui-chat-chip" data-chat-ref={ref.kind}
          data-available={reason ? "false" : "true"} aria-disabled={selectable ? undefined : "true"}
          aria-description={note || undefined} title={note || "Show in the room"}
          onMouseEnter={() => { if (!reason) hover(ref); }} onMouseLeave={() => hover(null)}
          onFocus={() => { if (!reason) hover(ref); }} onBlur={() => hover(null)}
          onClick={() => { if (selectable) bridge?.select?.(ref); }}>{ref.label}</button>;
      })}</div>);
    const light = binding?.action;
    if (light) {
      const reason = api.availability(light, binding, room);
      const showReason = reason || (room?.siteId === "victoria" ? "Highlighting isn't available for Den lights yet." : "");
      rows.push(<div key={event.id + ":card"} className="apt-ui-chat-refs" role="group" aria-label={light.label}>
        <button type="button" className="apt-ui-button is-small" data-chat-card="show" disabled={!!showReason}
          title={showReason || `Highlight ${light.label} in the room`} onClick={() => {
            clearTimeout(showTimer.current);
            if (hover(light)) showTimer.current = setTimeout(() => hover(null), 2500);
          }}>Show</button>
        <button type="button" className="apt-ui-button is-small" data-chat-card="adjust" disabled={!!reason}
          title={reason || `Select ${light.label} and open its controls`} onClick={() => bridge?.adjust?.(light)}>Adjust</button>
      </div>);
    }
  }
  return rows.length ? <div className="apt-ui-chat-room">{rows}</div> : null;
}

function ApartmentChatContextChip({ label, onRemove }) {
  return <div className="apt-ui-chat-context" data-chat-context="about">
    <span>About {label}</span>
    <button type="button" className="apt-ui-button is-small" aria-label={`Don't include ${label}`}
      title="Don't include the selection" onClick={onRemove}>×</button>
  </div>;
}

/* The final word on a message that carries the About chip. It is never routed
 * on to memory, lighting control, cameras, the model or an external provider. */
function apartmentChatAboutReply(text, about, current) {
  let result;
  try {
    const api = window.HomeApartmentChatContext;
    result = api ? api.resolveAbout(text, about, current?.room || null, current?.bridge || null) : null;
  } catch (_) { result = null; }
  if (!result || typeof result.text !== "string") {
    result = { outcome: "refused", text: "The selection couldn't be used, so nothing changed." };
  }
  return result.outcome === "refused"
    ? { kind: "system", tone: "warn", text: result.text, chatContext: "refused" }
    : { kind: "assistant", text: result.text, chatContext: result.outcome };
}

function ApartmentHomeBar({ state, onFeature, onPreviousHome, onTheme, theme, simulationActive = false, recordingBanner = null, videoLabelerAvailable = true }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef(null);
  const firstItemRef = useRef(null);
  // Setup lives in the Home menu, and is never a dead item: when the home
  // can't open it, a press says why and the menu stays open.
  const [setupWhy, setSetupWhy] = useState(false);
  const setupBlocked = state?.canSetup === false && !state?.setupActive;
  useEffect(() => { if (!setupBlocked || !menuOpen) setSetupWhy(false); }, [setupBlocked, menuOpen, state?.siteId]);
  window.HomeOverlay.useOverlayLayer({ key: "apartment-home-menu", active: menuOpen,
    rootRef: menuRef, trap: false, initialFocus: firstItemRef, onEscape: () => setMenuOpen(false) });
  const run = action => { setMenuOpen(false); action?.(); };
  // APT-S02: every home that holds unsaved work keeps its mark, viewed or not.
  const parkedUnsaved = window.HomeApartmentData?.dirtySites?.() || [];
  const status = apartmentStatusRows(state);
  return <header className="apt-home-topbar">
    <span className="apt-home-wordmark">Home</span>
    <div className="apt-home-switcher" role="group" aria-label="Home">
      {!state?.sites?.length && <span className="apt-home-loading">Loading home…</span>}
      {(state?.sites || []).map(site => {
        const active = state?.siteId === site.id;
        const unsaved = active ? APARTMENT_UNSAVED_STATES.includes(state?.saveState) : parkedUnsaved.includes(site.id);
        return <button type="button" key={site.id} aria-pressed={active}
          disabled={!state?.selectHome} title={unsaved ? `${site.shortName} · unsaved work kept` : site.sceneAvailable ? site.shortName : `${site.shortName} · scene unavailable`}
          onClick={() => state?.selectHome?.(site.id)}>
          <span className="apt-home-site-dot" data-state={unsaved ? "unsaved" : site.sceneAvailable ? "available" : "unavailable"} />
          {site.shortName}{unsaved && <span className="sr-only">, unsaved work kept</span>}
        </button>;
      })}
    </div>
    <details className="apt-home-status"><summary aria-label="Home status">
      <span className="apt-home-status-dot" data-state={state?.phase || "loading"} />
      <span className="apt-home-status-summary">{state?.sourceLabel || "Loading room"}</span>
      <span className="apt-home-status-segment" data-optional="1">{status.find(row => row.key === "lights")?.title}</span>
      {state?.saveState && <span className="apt-home-status-save">{state.saveState}</span>}
    </summary>{/* APT-S02: one row per system, from the shared states (APT-F06). */}
      {window.HomeApartmentStatusRows ? <window.HomeApartmentStatusRows state={state} />
        : <div role="status"><p>{state?.sourceLabel || "Loading room"}</p></div>}
    </details>
    <div className="apt-home-top-actions">
    {recordingBanner}
    {simulationActive && <button type="button" className="apt-home-simulation"
      aria-label="Simulation active — open controls" title="Simulation: authored data, not live observations"
      onClick={() => run(() => onFeature?.("simulation"))}>
      <span className="apt-home-simulation-label">Simulation</span><span className="apt-home-simulation-short" aria-hidden="true">Sim</span>
    </button>}
    <div className="apt-home-menu" ref={menuRef}
      data-setup={state?.openSetup ? state.setupActive ? "on" : setupBlocked ? "unavailable" : "off" : undefined}>
      <button type="button" aria-label="Home menu" aria-expanded={menuOpen} aria-haspopup="menu"
        onClick={() => setMenuOpen(value => !value)}>Menu</button>
      {menuOpen && <><button className="apt-home-menu-dismiss" aria-label="Close Home menu" onClick={() => setMenuOpen(false)} />
        <div role="menu" aria-label="Home features" onKeyDown={event => {
          if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
          event.preventDefault();
          const items = Array.from(event.currentTarget.querySelectorAll('[role="menuitem"], [role="menuitemcheckbox"]'));
          const index = items.indexOf(document.activeElement);
          const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
            : (index + (event.key === "ArrowDown" ? 1 : items.length - 1)) % items.length;
          items[next]?.focus();
        }}>
          {state?.openSetup && <>
            <button type="button" role="menuitemcheckbox" className="apt-home-setup" ref={firstItemRef}
              aria-checked={state.setupActive ? "true" : "false"} aria-disabled={setupBlocked ? "true" : undefined}
              aria-describedby={setupWhy ? "apt-home-setup-why" : undefined}
              onClick={() => { if (setupBlocked) { setSetupWhy(true); return; } run(state.openSetup); }}>
              Setup<span className="apt-home-menu-check" aria-hidden="true">{state.setupActive ? "On" : ""}</span>
            </button>
            {setupWhy && <p id="apt-home-setup-why" role="status" className="apt-home-menu-note" data-apt-setup-unavailable="1">
              {state.setupUnavailableReason || "Setup isn't available for this home here."}</p>}
          </>}
          {[["perceptionLab", "Perception Lab"], ["metrics", "Metrics"], ["people", "People"],
            ["intel", "Intelligence"], ...(videoLabelerAvailable ? [["labeler", "Video labeler"]] : []), ["lights", "Lights / Travel Mode"],
            ["preferences", "Preferences / connection"],
            // As in the classic menu: simulation controls exist only inside simulation (/simulation starts it).
            ...(simulationActive ? [["simulation", "Simulation"]] : [])].map(([key, label], index) =>
            <button type="button" role="menuitem" key={key} ref={index === 0 && !state?.openSetup ? firstItemRef : undefined}
              onClick={() => run(() => onFeature(key))}>{label}</button>)}
          <button type="button" role="menuitem" onClick={() => run(onTheme)}>{theme === "dark" ? "Light theme" : "Dark theme"}</button>
          <button type="button" role="menuitem" onClick={() => run(onPreviousHome)}>Previous Home</button>
        </div></>}
    </div></div>
  </header>;
}

/* The Apartment's save states that still hold work not saved to the home:
 * edits, a save in flight or in conflict, and preserved local drafts. */
const APARTMENT_UNSAVED_STATES = ["unsaved", "saving", "conflict", "offline", "reviewed", "validation"];

/* APT-S02: one row per system for the home being shown. The rows come from
 * the shared data states (APT-F06, home-apartment-states.js); none are
 * computed here. Before the Apartment loads there are none. */
function apartmentStatusRows(state) {
  return window.HomeApartmentStates?.statusRows?.(state) || [];
}

/* APT-S05: the sheet handle. Drag moves between peek, half and full; a tap
 * cycles them and Arrow Up/Down steps one, so dragging is never required.
 * While dragging only the sheet follows the finger; the room refits once. */
const APARTMENT_SHEET_DETENTS = ["peek", "half", "full"];
function ApartmentSheetGrip({ detent, onDetent }) {
  // A mouse drag ends in a click on the handle; only that click is ignored.
  const dragRef = useRef(null), suppressClickUntilRef = useRef(0);
  const shell = target => target.closest(".apt-home-shell");
  const heights = root => { const h = root.getBoundingClientRect().height; return { peek: 150, half: h * .5, full: h - 52 }; };
  const finish = (event, commit) => {
    const drag = dragRef.current; dragRef.current = null;
    if (!drag) return;
    const root = shell(event.currentTarget);
    root?.removeAttribute("data-sheet-dragging"); root?.style.removeProperty("--apt-sheet-drag-height");
    if (!commit || !drag.moved || !root) return;
    suppressClickUntilRef.current = performance.now() + 350;
    const stops = heights(root), index = APARTMENT_SHEET_DETENTS.indexOf(drag.detent), travel = drag.start - event.clientY;
    // A short deliberate flick steps one detent; otherwise the nearest detent wins.
    let next = APARTMENT_SHEET_DETENTS.reduce((best, key) => Math.abs(stops[key] - drag.height) < Math.abs(stops[best] - drag.height) ? key : best, drag.detent);
    if (next === drag.detent && Math.abs(travel) >= 32) next = APARTMENT_SHEET_DETENTS[Math.max(0, Math.min(2, index + Math.sign(travel)))];
    onDetent(next);
  };
  return <button type="button" className="apt-home-sheet-grip" aria-label="Resize Home sheet" data-detent={detent}
    aria-keyshortcuts="ArrowUp ArrowDown" title={`Sheet: ${detent}. Drag, tap or use the arrow keys.`}
    onPointerDown={event => {
      const root = shell(event.currentTarget), panel = root?.querySelector(".apt-home-panel");
      if (event.button !== 0 || !root || !panel) return;
      event.currentTarget.setPointerCapture?.(event.pointerId);
      const height = panel.getBoundingClientRect().height;
      dragRef.current = { start: event.clientY, origin: height, height, detent, moved: false };
    }}
    onPointerMove={event => {
      const drag = dragRef.current;
      if (!drag) return;
      const root = shell(event.currentTarget), stops = heights(root);
      drag.height = Math.max(stops.peek, Math.min(stops.full, drag.origin + drag.start - event.clientY));
      if (!drag.moved && Math.abs(drag.start - event.clientY) < 6) return;
      drag.moved = true;
      root.setAttribute("data-sheet-dragging", "1");
      root.style.setProperty("--apt-sheet-drag-height", `${Math.round(drag.height)}px`);
    }}
    onPointerUp={event => finish(event, true)} onPointerCancel={event => finish(event, false)}
    onKeyDown={event => {
      if (!["ArrowUp", "ArrowDown"].includes(event.key)) return;
      event.preventDefault();
      const index = APARTMENT_SHEET_DETENTS.indexOf(detent) + (event.key === "ArrowUp" ? 1 : -1);
      onDetent(APARTMENT_SHEET_DETENTS[Math.max(0, Math.min(2, index))]);
    }}
    onClick={() => {
      if (performance.now() < suppressClickUntilRef.current) return;
      onDetent(APARTMENT_SHEET_DETENTS[(APARTMENT_SHEET_DETENTS.indexOf(detent) + 1) % 3]);
    }}>
    <span />
  </button>;
}

// A scoped conversation owns its pending requests. Only an accepted user turn can
// consume its draft. Recruiting a new home or credential never reuses a turn.
function createDenChatSession({home,changed,storage,draftKey,receiptScope=null,clock=window}) {
  let active=null,previous=null,retired=false,dispatch=null,online=false,visible=false,generation=0;
  const queue=[],clientIds=new Map();
  const timers=new Set();
  const session={key:home,receiptScope,events:[],draft:'',phase:'idle',failure:'',convId:null,anchor:null,cleared:null};
  const canSendOffline=text=>text.startsWith('/') || window.HomeLightingControl?.canRunWithoutHA?.(text,home)===true;
  try {session.draft=storage?.getItem(draftKey) || '';} catch {}
  function emit() {if(!retired)changed();}
  function setDraft(value) {
    if(retired)return;
    session.draft=String(value || '');
    if(session.phase==='failed'){session.phase='idle';session.failure='';}
    try {
      if(!session.draft || /^\s*\/\s*(?:token|connect|endpoint|stack-?token|s2s|external|service|profile)\b/i.test(session.draft))storage?.removeItem(draftKey);
      else storage?.setItem(draftKey,session.draft);
    } catch {}
    emit();
  }
  function setEvents(change) {
    if(retired)return;
    const next=typeof change==='function'?change(session.events):change;
    if(next===session.events)return;
    session.events=next.slice(-600);emit();
  }
  function addEvent(event) {
    if(retired || !event)return;
    const safe=event.text?{...event,text:normalizeChatEventText(event.text)}:event;
    setEvents(prev=>isRecentDuplicateEvent(prev,safe)?prev:[...(window.HomeCameraQuery?.retainImages(prev,safe)||prev),
      {id:nextId(),time:fmtTime(),...safe}]);
  }
  function clearTimer(id) {clock.clearTimeout(id);timers.delete(id);}
  function later(fn,ms) {const id=clock.setTimeout(()=>{timers.delete(id);fn();},ms);timers.add(id);return id;}
  function resetTurn(job,phase) {
    if(job!==active)return;
    active=null;job.fault=phase;job.cancelled=true;clearTimer(job.timer);job.cancel?.();
    if(phase && job.landed) {
      if(job.lightingSent) {
        addEvent({kind:'home',time:fmtTime(),turnKey:job.key,privateCameraContext:true,
          text:'The Den lighting change may still finish. Check the current levels in Controls before asking again.'});
      } else {
        const hasReply=session.events.some(e=>e.turnKey===job.key && ['home','external'].includes(e.kind));
        setEvents(prev=>[...prev.filter(e=>!(e.turnKey===job.key && e.kind==='thinking')).map(e=>
          e.turnKey===job.key && ['home','external'].includes(e.kind)?{...e,streaming:false,stopped:phase==='stopped',replyPhase:phase}:e),
          ...(!hasReply?[{id:nextId(),kind:'home',text:'',time:fmtTime(),turnKey:job.key,replyPhase:phase,stopped:phase==='stopped'}]:[])]);
      }
    }
    if(!job.landed) {
      if(phase==='stopped'){session.phase='idle';session.failure='';}
      else {session.phase='failed';session.failure="Couldn't send";}
      job.resolve(false);
    }
    emit();
  }
  function land(job) {
    if(job.landed || retired)return;
    job.landed=true;
    if(active===job) {
      clearTimer(job.timer);
      job.timer=later(()=>{if(active===job){resetTurn(job,'noReply');pump();}},30000);
    }
    if(!job.silent)addEvent({kind:'user',text:job.question || job.text,turnKey:job.key});
    for(const fn of job.waiting || [])setEvents(fn);
    job.waiting=[];
    if(session.draft.trim()===job.text)setDraft('');
    session.phase='idle';session.failure='';job.resolve(true);emit();
  }
  function pump() {
    if(active || retired || !visible || !queue.length || (!online && !canSendOffline(queue[0].text)))return;
    const job=active=queue.shift();previous=job;
    const valid=()=>!retired && active===job;
    const epoch=generation;
    function output(fn) {if(!retired && !job.cancelled && generation===epoch)fn();}
    const ctx={home,job,session,valid,land:()=>output(()=>land(job)),setCancel:fn=>{job.cancel=fn;},
      markLightingSent:()=>{
        if(!valid() || !visible)return false;
        land(job);job.lightingSent=true;clearTimer(job.timer);
        job.timer=later(()=>{if(valid()){resetTurn(job,'noReply');pump();}},62000);
        return true;
      },
      addEvent:event=>output(()=>{
        if(event.kind==='user')return;
        land(job);addEvent({...event,turnKey:job.key});
      }),
      setEvents:fn=>output(()=>{
        const update=prev=>{
          const known=new Set(prev.map(e=>e.id)),next=typeof fn==='function'?fn(prev):fn;
          return next.map(e=>e.turnKey || known.has(e.id)?e:{...e,turnKey:job.key});
        };
        if(job.landed)setEvents(update);else (job.waiting ||= []).push(update);
      }),conversationId:session.convId,
      setConversationId:id=>output(()=>{session.convId=id;}),
      fail:()=>output(()=>{resetTurn(job,job.landed?(job.partial?'cutOff':'noReply'):null);pump();}),
      partial:()=>{if(!valid())return;
        if(!job.partial){job.partial=true;job.thoughtMs=Date.now()-job.started;}
        clearTimer(job.timer);job.timer=later(()=>{if(valid()){resetTurn(job,'cutOff');pump();}},30000);},
      isVisible:()=>valid() && visible};
    job.started=Date.now();
    job.timer=later(()=>{if(valid()){resetTurn(job,job.landed?'noReply':null);pump();}},job.landed?30000:4000);
    Promise.resolve().then(()=>dispatch(job.text,ctx)).then(()=>{
      if(!valid())return;
      land(job);clearTimer(job.timer);active=null;emit();
    },()=>{if(valid())resetTurn(job,job.landed?(job.partial?'cutOff':'noReply'):null);}).finally(pump);
  }
  function submit(raw,clientId) {
    const text=String(raw || '').trim(),local=text.startsWith('/');
    if(clientId && clientIds.has(clientId))return clientIds.get(clientId);
    if(!text || retired || !visible || !dispatch || (!online && !canSendOffline(text)) || session.phase==='sending')return Promise.resolve(false);
    const accepted=new Promise(resolve=>{
      // Explicit provider aliases submit the question through the same acknowledged turn as ordinary chat.
      const question=local ? /^\/\s*(?:local|ask)\s+([\s\S]+)$/.exec(text)?.[1] : null;
      const job={text,question,key:'den-turn:'+nextId(),resolve,silent:local && !question};
      session.phase='sending';session.failure='';
      if(active)land(job);
      queue.push(job);emit();pump();
    });
    if(clientId){
      clientIds.set(clientId,accepted);
      accepted.then(ok=>{if(!ok && clientIds.get(clientId)===accepted)clientIds.delete(clientId);});
      if(clientIds.size>128)clientIds.delete(clientIds.keys().next().value);
    }
    return accepted;
  }
  return Object.assign(session,{setDraft,setEvents,addEvent,submit,canSendOffline,
    bind(callback,available,onScreen){dispatch=callback;const disconnected=online && !available;
      online=available;visible=onScreen;
      if(disconnected && active && !active.silent && !window.HomeLightingControl?.canRunWithoutHA?.(active.text,home))resetTurn(active,active.landed?(active.partial?'cutOff':'noReply'):null);
      if(onScreen)pump();},
    retry(event){if(!previous || retired || event?.turnKey && event.turnKey!==previous.key)return Promise.resolve(false);
      if(!previous.landed)return submit(session.draft);
      if(previous.lightingSent || !['noReply','cutOff'].includes(previous.fault) || active || !visible || !online)return Promise.resolve(false);
      const job={...previous,landed:true,partial:false,cancel:null,cancelled:false,resolve:()=>{}};
      setEvents(prev=>prev.filter(e=>e.turnKey!==job.key || e.kind==='user'));
      queue.push(job);emit();pump();return Promise.resolve(true);},
    stop(){if(active){resetTurn(active,'stopped');pump();}},
    clear(){generation++;if(active)resetTurn(active,'stopped');for(const job of queue.splice(0))job.resolve(false);
      session.cleared=session.events.filter(e=>e.service!=='home.clear_conversation' && !e.privateCameraContext);
      session.events=[];session.convId=null;session.phase='idle';session.failure='';previous=null;emit();},
    restore(){if(session.cleared){setEvents(session.cleared);session.cleared=null;}},
    setAnchor(anchor){session.anchor=anchor;},
    forgetPrivate(){session.cleared=null;if(session.events.some(e=>e.privateCameraContext))setEvents(prev=>prev.filter(e=>!e.privateCameraContext));},
    getWorking(){return !!active;},getActiveTurnKey(){return active?.key;},getQueued(){return queue.length;},
    dispose(purgeDraft=false){retired=true;if(purgeDraft){try {storage?.removeItem(draftKey);} catch {}}
      active?.cancel?.();active?.resolve(false);active=null;for(const job of queue.splice(0))job.resolve(false);
      for(const time of timers)clock.clearTimeout(time);timers.clear();session.events=[];session.cleared=null;session.convId=null;},
  });
}

function HomeNormalApp({ density = "airy", metricsStyle = "ticker", initialEvents, voiceOverride, themeOverride, autoplay = true }) {
  const viewport = useViewportProfile();
  const mobile = viewport.mobile;
  const videoLabelerAvailable = !mobile;
  const initialPrefs = useMemo(() => withGatewayHaToken(loadPrefs({
    endpoint: webDefaultBase("HG_DEFAULT_HA_BASE"),
    token: "",
    model: "",
    theme: "dark",
    metricsBase: webDefaultBase("HG_DEFAULT_METRICS_BASE"),
    // S2S experiment — full-duplex speech-to-speech via the
    // personaplex-bridge sidecar. Off by default; toggled per-window
    // with `/s2s on|off`. Existing HA voice pipeline keeps working
    // regardless of this flag.
    s2sMode: false,
    s2sBase: webDefaultBase("HG_DEFAULT_S2S_BASE"),
    s2sToken: "",       // BRIDGE_TOKEN — set via /s2s token <hex>
    s2sVoice: "",       // default voice prompt; empty = bridge default (NATM2.pt)
    kokoroVoice: "",    // Kokoro TTS voice — set via /voice <name>; empty = bridge default (am_eric)
    debugMode: false,   // Show internal diag events ([parakeet], [direct], [kokoro], etc.) in feed
  })), []);
  const initialEventsFromStorage = useMemo(
    () => {
      const restored = coalesceAssistantTurnEvents(
        markArchivedBackgroundPerception(initialEvents ? initialEvents : loadEvents()).map(sanitizeChatEventForStorage),
      );
      // Rehydrate the module-level id counter past any restored `e-N` ids.
      // The counter resets to 0 on reload while restored events keep their
      // old ids — without this, freshly minted ids collide with restored
      // ones and React list keys duplicate.
      for (const e of restored) {
        const m = /^e-(\d+)$/.exec(typeof e?.id === "string" ? e.id : "");
        if (m) _id = Math.max(_id, parseInt(m[1], 10));
      }
      return restored;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const initialConvId = useMemo(() => {
    try { return localStorage.getItem('hg-conversation-endpoint') === initialPrefs.endpoint ? loadConversationId() : null; }
    catch { return null; }
  }, []);

  const [theme, setTheme] = useState(themeOverride || initialPrefs.theme || "dark");
  useEffect(() => { if (themeOverride) setTheme(themeOverride); }, [themeOverride]);
  const [events, setEvents] = useState(initialEventsFromStorage);
  const [legacyInput, setLegacyInput] = useState("");
  const [voiceInternal, setVoiceInternal] = useState({ state: "inactive" });
  const voice = voiceOverride && voiceOverride !== "off"
    ? { state: voiceOverride }
    : voiceInternal;
  const setVoice = setVoiceInternal;
  // Surface voice.state on window so non-React readers (e.g., the metrics
  // poll's adaptive-cadence adapter) can sample it without prop-drilling.
  useEffect(() => {
    if (typeof window !== "undefined") window.__hav_voiceState = voice.state;
  }, [voice.state]);
  useEffect(() => {
    if (typeof window !== "undefined") window.__hav_viewport = viewport;
  }, [viewport]);
  const hasStoredHaCredentials = !!(initialPrefs.endpoint && initialPrefs.token);
  const [connection, setConnection] = useState(
    hasStoredHaCredentials ? "reconnecting" : "disconnected"
  );
  const [authenticatedHaSocket, setAuthenticatedHaSocket] = useState(null);
  const [endpoint, setEndpoint] = useState(initialPrefs.endpoint);
  const [token, setToken] = useState(initialPrefs.token);
  const [model, setModel] = useState(initialPrefs.model);
  const [metricsBase, setMetricsBase] = useState(initialPrefs.metricsBase);
  const [s2sBase, setS2sBase] = useState(initialPrefs.s2sBase || "");
  const [s2sToken, setS2sToken] = useState(initialPrefs.s2sToken || "");
  const [s2sVoice, setS2sVoice] = useState(initialPrefs.s2sVoice || "");
  const [kokoroVoice, setKokoroVoice] = useState(initialPrefs.kokoroVoice || "");
  const [debugMode, setDebugMode] = useState(!!initialPrefs.debugMode);
  const [serviceProfile, setServiceProfile] = useState(() => (
    window.HomeServices ? window.HomeServices.getProfile() : null
  ));
  const [remotePanelOpen, setRemotePanelOpen] = useState(false);
  const [serviceProbeResults, setServiceProbeResults] = useState(null);
  const [serviceProbeRunning, setServiceProbeRunning] = useState(false);
  const [serviceReadiness, setServiceReadiness] = useState(() => (
    window.HomeServices ? window.HomeServices.buildTravelReadiness() : null
  ));
  // Phase 1.5: `s2sMode` is transient session state, not persisted. The
  // VOICE pill + VoiceModeButton are retired; mic-tap is the single
  // entry point. Boots with s2sMode=false; flipped to true while a
  // voice session is active.
  const [s2sMode, setS2sMode] = useState(false);
  // Phase B F0-08: liveness of the metrics-sidecar (chat-tee SSE source
  // of truth) + the personaplex-bridge (voice + identity events).
  // null = unknown (first probe pending), true = healthy, false = down.
  // Polled every 15s; surfaces a warning pill in the header when down.
  const [sidecarOnline, setSidecarOnline] = useState(null);
  const [bridgeOnline, setBridgeOnline] = useState(null);
  // Phase 4A.9 Jarvis mute — composite state read from
  // binary_sensor.jarvis_muted_effective_2. Header pill renders when on.
  const [muteState, setMuteState] = useState({ muted: false, reason: "", until: "" });
  // Addendum 14 / Slice 3 — people overlay open state. Header button opens;
  // Escape or close button closes. Voice replies continue to flow into the
  // underlying chat feed while the overlay is open.
  const [peopleOpen, setPeopleOpen] = useState(false);
  const [intelligenceOpen, setIntelligenceOpen] = useState(false);
  const [perceptionLabIntent, setPerceptionLabIntent] = useState(null);
  const [perceptionLabOpen, setPerceptionLabOpen] = useState(() => {
    try { return new URLSearchParams(window.location.search).get("perceptionLabDemo") === "1"; } catch (_) { return false; }
  });
  useEffect(() => { if (perceptionLabOpen) ensureFeature("perceptionLab", "Perception Lab", "navigation"); }, [perceptionLabOpen]);
  useEffect(() => {
    const controller = window.HomePerceptionLabController;
    if (!controller || window.__SIM_ACTIVE || new URLSearchParams(window.location.search).get("perceptionLabDemo") === "1") return undefined;
    let stopped = false;
    const observe = (snapshot) => {
      if (!stopped && snapshot.activeSession) ensureFeature("perceptionLab", "Perception Lab", "recording-status");
    };
    const unsubscribe = controller.subscribe(observe);
    controller.refresh();
    controller.start();
    const timer = window.setInterval(() => { if (!window.__SIM_ACTIVE) controller.refresh(); }, 60000);
    return () => { stopped = true; unsubscribe(); window.clearInterval(timer); };
  }, []);
  // Addendum 27 / M5 — explainability drawer state. Stores the conv_id
  // whose routing-log entries the drawer renders, or null when closed.
  // Open via /why slash command or by clicking any kind:"home"/"action"/
  // "external" bubble while debugMode is on.
  const [explainConvId, setExplainConvId] = useState(null);
  // Addendum 27 / F-32 — world-state debug drawer open state.
  // Toggled via /world-state slash command. Reads from the existing
  // /api/extended_openai_conversation/world_state endpoint.
  const [worldStateDrawerOpen, setWorldStateDrawerOpen] = useState(false);
  // /lights drawer — Living Lights tuning surface. One panel with
  // "Right now" status + global bias knobs + cascade-priority sliders
  // for the 15 promoted constants (vacant baselines, ToD CT buckets,
  // movie/gaming/asleep ceilings). See home-lights.jsx.
  const [lightsOpen, setLightsOpen] = useState(false);
  // Per-room filter applied when /world-state <room> opens the drawer.
  // Cleared via the × chip in the drawer header.
  const [worldStateInitialRoom, setWorldStateInitialRoom] = useState(null);
  // Addendum 38 Phase 1 — /spatial light-footprint drawer open state.
  const [spatialDrawerOpen, setSpatialDrawerOpen] = useState(false);
  // /apartment — full-screen 3D apartment takeover (home-apartment.jsx).
  const [apartmentOpen, setApartmentOpen] = useState(false);
  // /labeler — full-screen video timeline labeler (home-video-labeler.jsx).
  // Mutually exclusive with the other full-screen surfaces (people /
  // intelligence / apartment) — opening one closes the rest, which kills
  // Escape-stacking and z-fights between fixed inset-0 overlays.
  const [videoLabelerOpen, setVideoLabelerOpen] = useState(false);
  useEffect(() => {
    if (!videoLabelerAvailable) setVideoLabelerOpen(false);
  }, [videoLabelerAvailable]);
  // S79: the active Simulation Mode header pill opens this local controls
  // dialog for switching scenarios, resetting fixtures, or returning live.
  const [simulationControlsOpen, setSimulationControlsOpen] = useState(false);
  // The bench commissioning console. It binds 127.0.0.1 by design - full
  // control of a machine that can move belongs to whoever is standing at its
  // port - so this is a way IN, never a proxy: the Home app offers the door
  // and the console stays the only thing behind it.
  //
  // Three states, not two, and the third is the interesting one. Over HTTPS on
  // the tailnet a fetch to http://127.0.0.1 is mixed content and the browser
  // blocks it before it leaves the page, so "no console here" and "cannot ask
  // from here" arrive identically as a rejected promise. Treating them the
  // same would hide the chip on the one machine that has a console. So: probed
  // and answered -> offer it; probed and refused -> hide it; unable to probe
  // -> offer it, and say in the tooltip that it has not been verified.
  const [benchConsole, setBenchConsole] = useState("down");
  // (The reachability probe effect lives below the useSimulation call so it
  // can early-return on sim.active — a poll before that hook initializes
  // would hit the temporal dead zone on `sim`.)
  const openBenchConsole = useCallback(() => {
    window.open("http://127.0.0.1:8765/", "_blank", "noopener");
  }, []);
  // Phase 0.5 "Thinking with Visual Primitives" — /look drawer state.
  // lookInitial seeds the drawer from the command args; its `nonce`
  // re-keys the drawer so a repeated /look re-runs cleanly.
  const [lookDrawerOpen, setLookDrawerOpen] = useState(false);
  const [lookInitial, setLookInitial] = useState({ camera: null, question: "", nonce: 0 });
  const [featureLoadTick, setFeatureLoadTick] = useState(0);
  const [featureLoadErrors, setFeatureLoadErrors] = useState({});
  const featureStatusFor = (feature) => {
    featureLoadTick; // render dependency for loader CustomEvent updates
    return window.HomeFeatureLoader?.status?.(feature) || { feature, state: "loaded" };
  };
  // Master plan F.3: full bridge /healthz snapshot for the DebugPanel
  // (only populated when debugMode is on to avoid wasted polls).
  const [bridgeHealth, setBridgeHealth] = useState(null);
  // AI Stack Control (Phase 1, read-only): liveness of the stack-supervisor
  // (:8093 — separate from the docker-compose stack so it survives `stack.sh
  // down`) and its aggregate status payload. Polled every 15s alongside
  // sidecar/bridge below. See home-ai-stack.jsx.
  const [aiStackOnline, setAiStackOnline] = useState(null);
  const [aiStackState, setAiStackState] = useState(null);
  const [aiStackStatusError, setAiStackStatusError] = useState(null);
  const aiStackHealthWarnRef = useRef("");
  // External Reasoning Fallback (see home-external.jsx + the plan at
  // ~/.claude/plans/keen-doodling-parasol.md): modal visibility for
  // `/external set-key`, and an AbortController ref shared across the
  // dispatch path so a new send/Esc cancels any in-flight external
  // stream. Stored in a ref (not state) because cancelling shouldn't
  // re-render — it just aborts the fetch.
  const [externalKeyModalOpen, setExternalKeyModalOpen] = useState(false);
  const currentExternalCtrlRef = useRef(null);
  // ID of the in-flight external assistant event we're streaming
  // chunks into. Carried so onChunk/onDone can target the right event
  // (rather than always mutating the last appended event, which
  // breaks if anything else appends mid-stream).
  const currentExternalEventIdRef = useRef(null);
  const lastSubmittedTextRef = useRef({ text: "", ts: 0 });

  useEffect(() => {
    const onFeatureLoader = () => setFeatureLoadTick((tick) => tick + 1);
    window.addEventListener("home-feature-loader", onFeatureLoader);
    return () => window.removeEventListener("home-feature-loader", onFeatureLoader);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const api = {
      closeOverlays: () => {
        setRemotePanelOpen(false);
        setPeopleOpen(false);
        setIntelligenceOpen(false);
        setExplainConvId(null);
        setWorldStateDrawerOpen(false);
        setLightsOpen(false);
        setSpatialDrawerOpen(false);
        setApartmentOpen(false);
        setVideoLabelerOpen(false);
        setSimulationControlsOpen(false);
        setLookDrawerOpen(false);
        setExternalKeyModalOpen(false);
        return true;
      },
      openApartmentForAudit: () => {
        const haBase = webDefaultBase("HG_DEFAULT_HA_BASE");
        if (haBase) setEndpoint(haBase);
        // Keep FirstRun out of the way without claiming HA is connected. The
        // live Apartment audit only needs tracker/assets/Frigate; setting
        // "online" here would start HA subscription effects with no socket.
        setConnection("reconnecting");
        setVideoLabelerOpen(false);
        setPeopleOpen(false);
        setIntelligenceOpen(false);
        setApartmentOpen(true);
        window.HomeFeatureLoader?.load?.("apartment", "audit").catch((e) => {
          console.warn("[feature-loader] apartment audit load failed", e?.message || e);
        });
        return true;
      },
    };
    window.__havUiDebug = api;
    return () => {
      if (window.__havUiDebug === api) delete window.__havUiDebug;
    };
  }, []);
  // Master plan Phase 2: live network metrics (Unifi via HA WS).
  // Currently surfaces UDM Cloud Gateway + 2 USW Flex switches + count
  // of Unifi-attached device trackers in `home` state.
  const [networkMetrics, setNetworkMetrics] = useState(emptyNetworkMetrics);
  // Vision-sidecar phash health.
  const [visionSidecarOnline, setVisionSidecarOnline] = useState(null);
  const [visionHealth, setVisionHealth] = useState(null);
  // Tray v2: HAOS host system metrics from HA's System Monitor integration.
  // Populated by a state_changed subscription that filters across the
  // multiple known entity_id patterns the integration uses.
  // Shape: { cpu, ram, disk, uptime } — all may be null until sensors exist.
  const [hostMetrics, setHostMetrics] = useState(null);
  // Frigate stats from /config/packages/frigate_stats.yaml REST scrape +
  // template sensors. Populated by a state_changed subscription on the
  // sensor.frigate_* family. Stays null when the package isn't installed
  // so the FRIGATE card shows the "enable stats sensors" empty-state.
  // Shape: { totalCpu, coralMs, uptime, fps: { living_room, kitchen, ... } }
  const [frigateMetrics, setFrigateMetrics] = useState(null);
  // Tray v3: per-room occupancy snapshot from bridge /rooms endpoint.
  // Shape: { rooms: { living_room: { occupant, age_s, media }, ... } }
  // The bridge already tracks this via RoomContextStore.
  const [roomContext, setRoomContext] = useState(null);
  // Phase 1 identity (May 2026) — drives the "seen by" header pill,
  // vision-tile name chip, and WelcomeBanner. Latest face match from
  // either the s2s WS or the chat-tee SSE stream.
  //   {name, camera, score, confidence_band, ts, first_seen_today} | null
  const [identity, setIdentity] = useState(null);
  // arrival event from person.<X> not_home → home. Fires WelcomeBanner
  // regardless of face state. Reset to null after the banner displays.
  //   {display_name, person, ts} | null
  const [arrival, setArrival] = useState(null);
  // Phase 2: per-room media state. Keyed by room name. Each entry is
  // {entity_id, state, app_name, title, artist, category, ts}.
  // Cleared per-entity on "media event=cleared" messages.
  //   { living_room: {...}, kitchen: {...} }
  const [media, setMedia] = useState({});
  // Phase 1.5 item 7: responsive wide-mode. At >=700px the layout
  // switches from portrait (single camera frame + tabs) to landscape
  // (camera carousel + wide chat). Tracks window.innerWidth so the
  // user can drag the Tauri window between modes live.
  const [wideMode, setWideMode] = useState(
    typeof window !== "undefined" && window.innerWidth >= 700
  );
  useEffect(() => {
    const onResize = () => setWideMode(window.innerWidth >= 700);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const [homeLayout, setHomeLayout] = useState(() => {
    let storage;
    try { storage = window.localStorage; } catch (_) {}
    return resolveApartmentHomeLayout(window.location.search, storage);
  });
  const unifiedHome = homeLayout === "unified";
  const spatialLayout = homeLayout !== "classic";
  const [shellTab, setShellTab] = useState("controls");
  const denWorkspace = React.useSyncExternalStore(subscribeDenWorkspace, readDenWorkspace, readDenWorkspace);
  const [denSelection, setDenSelection] = useState(null);
  const shellTabRef = useRef(shellTab);
  shellTabRef.current = shellTab;
  const [shellDetent, setShellDetent] = useState("half");
  const detentRef = useRef(shellDetent);
  detentRef.current = shellDetent;
  const inspectorRaisedSheet = useRef(false);
  const chooseShellDetent = useCallback(detent => {
    inspectorRaisedSheet.current = false;
    setShellDetent(detent);
  }, []);
  // A surface on the room can ask the phone sheet for a height: the den's pipeline lowers it to peek while it's on,
  // so the room has the screen, and puts it back after.
  useEffect(() => {
    const onDetent = event => { const detent = event.detail?.detent; if (APARTMENT_SHEET_DETENTS.includes(detent)) chooseShellDetent(detent); };
    window.addEventListener("home-sheet-detent", onDetent);
    return () => window.removeEventListener("home-sheet-detent", onDetent);
  }, [chooseShellDetent]);
  const [shellState, setShellState] = useState(null);
  const [metrics, setMetrics] = useState(CLEARED_METRICS);
  // Tray v3: rolling 40-sample history per metric for inline sparklines.
  // Pushed inside the same /metrics polling effect that updates `metrics`.
  const [metricsHistory, setMetricsHistory] = useState(emptyMetricsHistory);
  // Live Frigate-derived detection labels per camera, e.g.
  //   { kitchen: ["person"], driveway: ["car", "person"] }
  // Sourced from binary_sensor.{camera}_{label}_occupancy state_changed events.
  const [cameraLabels, setCameraLabels] = useState({});
  // Lifted from MetricsStrip so sim scenarios can inject mock traces.
  // In live mode the MetricsStrip's poll effect writes via these
  // setters (passed in as props).
  const [traceSummary, setTraceSummary] = useState(null);
  const [lastTrace, setLastTrace] = useState(null);

  // Simulation Mode: per-room camera-state map ("online-empty",
  // "offline", etc.) consumed by HomeVisionFrame's simulationSrc prop.
  // Stays null in live mode. See simulation-cameras.jsx.
  const [simCameraStates, setSimCameraStates] = useState(null);

  // Proactive-assistant coordinator UI state (see home-proactive.jsx).
  // The coordinator hook (called below) drives this; sim scenarios drive
  // it directly via the sim setters. ONE useState — render-stability.
  //   { phase, reason, room, person, away, sightingLevel, sinceTs }
  const proactiveIdleState = window.PROACTIVE_IDLE_STATE || {
    phase: "idle", away: false, reason: null, room: null, person: null,
    sightingLevel: "none", sinceTs: 0,
  };
  const [proactive, setProactive] = useState(() => (
    typeof window.loadProactivePending === "function"
      ? window.loadProactivePending(proactiveIdleState)
      : proactiveIdleState
  ));

  // Simulation Mode hook (see simulation.jsx). Reads URL params /
  // localStorage on boot; provides activate/deactivate/setScenario.
  // The hook writes synthetic data into the real setters below.
  const sim = window.useSimulation({
    setMetrics, setMetricsHistory,
    setBridgeHealth, setHostMetrics, setFrigateMetrics,
    setNetworkMetrics, setRoomContext, setVisionHealth, setVisionSidecarOnline,
    setTraceSummary, setLastTrace,
    setIdentity, setMedia, setCameraLabels, setSimCameraStates,
    setConnection, setSidecarOnline, setBridgeOnline,
    setAiStackOnline, setAiStackState,
    setVoice: setVoiceInternal, setEvents,
    // proactive deltas merge (a timeline step may patch just `phase`)
    setProactive: (val) => setProactive((prev) => ({ ...prev, ...val })),
  });
  const [denPreference, setDenPreference] = useState(() => window.HomeDenLayout?.read() === true);
  const [denReady, setDenReady] = useState(() => !!window.HomeDS?.DenWorkspace);
  const [denDrawerOpen, setDenDrawerOpen] = useState(false);
  const [denTranscriptVisible,setDenTranscriptVisible]=useState(false);
  const [,refreshDenChat]=useState(0);
  const denChatRegistry=useRef(null);
  const [denAuthority,setDenAuthority]=useState(null);
  // Simulation feeds authored events into the dedicated Simulation transcript.
  const denScopeEnabled=denPreference && unifiedHome && !sim.active;
  useEffect(()=>{
    if(!denScopeEnabled)return;
    let alive=true,registry=null,identity;
    const draftPrefix='home.den.chat.draft.v1.';
    function removeOtherPartitions(suffix) {
      try {for(const key of Object.keys(window.sessionStorage)){
        if(key.startsWith(draftPrefix) && (!suffix || !key.startsWith(draftPrefix+suffix+'.')))window.sessionStorage.removeItem(key);
      }} catch { /* Restricted storage is never required for conversation. */ }
    }
    function retire(purge) {
      for(const session of registry?.homes.values() || [])session.dispose(purge);
      registry=null;denChatRegistry.current=null;
    }
    async function start(tag) {
      if(!alive || tag===identity)return;
      identity=tag;retire(true);setDenAuthority(null);
      if(window.HG_WEB_MODE && !tag){removeOtherPartitions(null);return;}
      const next={homes:new Map(),endpoint,token,tag};
      registry=next;denChatRegistry.current=next;
      let suffix=null;
      try {
        const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([endpoint,token,tag])));
        suffix=Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
      } catch { /* Without a credential partition, drafts stay in memory. */ }
      if(!alive || registry!==next)return;
      removeOtherPartitions(suffix);
      let storage=null;
      try {if(suffix)storage=window.sessionStorage;} catch {}
      for(const home of ['echo','victoria'])registry.homes.set(home,createDenChatSession({home,storage,
        draftKey:draftPrefix+suffix+'.'+home,receiptScope:suffix&&suffix+'.'+home,changed:()=>refreshDenChat(v=>v+1)}));
      setDenAuthority(registry);
    }
    const authority=window.HomeCameraQuery;
    const unsubscribe=window.HG_WEB_MODE?authority?.subscribeAuthority?.(start):null;
    if(window.HG_WEB_MODE) {
      // Recheck before exposing a restored draft, even if the camera has a previous reading.
      authority?.validateAuthority?.().then(()=>start(authority.readAuthority()));
    } else start('native');
    return ()=>{alive=false;unsubscribe?.();retire(false);};
  },[denScopeEnabled,endpoint,token]);
  const scopedConversation=denScopeEnabled && denAuthority===denChatRegistry.current && denAuthority?.endpoint===endpoint &&
    denAuthority?.token===token ? denAuthority.homes.get(shellState?.siteId) : null;
  const scopedConversationRef=useRef(null);
  scopedConversationRef.current=scopedConversation;
  const input=denScopeEnabled?(scopedConversation?.draft || ''):legacyInput;
  const setInput=denScopeEnabled?(scopedConversation?.setDraft || (()=>{})):setLegacyInput;
  const visibleChatEvents=denScopeEnabled?(scopedConversation?.events || []):events;
  const wantsDen = denScopeEnabled && shellState?.siteId === "victoria" && !shellState.setupActive;
  const denLayout = wantsDen && denReady;
  useEffect(() => {
    const sync = () => setDenPreference(window.HomeDenLayout?.read() === true);
    window.addEventListener("storage", sync);
    window.addEventListener("den-layout-setting", sync);
    return () => { window.removeEventListener("storage", sync); window.removeEventListener("den-layout-setting", sync); };
  }, []);
  useEffect(() => {
    if (!wantsDen || denReady) return;
    let active = true;
    window.HomeFeatureLoader.load("denWorkspace", "owner setting")
      .then(() => { if (active) setDenReady(true); })
      .catch(error => console.warn("[den] Keeping the current layout because the new tray could not load", error));
    return () => { active = false; };
  }, [wantsDen, denReady]);
  const shellStateRef = useRef(null);
  shellStateRef.current = shellState;
  const hasDenWorkspace = unifiedHome && shellState?.siteId === "victoria" && !!denWorkspace;
  const inspectingDen = hasDenWorkspace && denSelection?.workspace === denWorkspace;
  useEffect(() => {
    if (!hasDenWorkspace || denLayout) return;
    const open = ({ detail }) => {
      if (!detail || (!denWorkspace.nodeDetails(detail.id) && detail.id !== "coordinator")) return;
      setDenSelection({ id: detail.id, opener: detail.opener, workspace: denWorkspace });
      if (detentRef.current === "peek") {
        inspectorRaisedSheet.current = true;
        setShellDetent("half");
      }
    };
    window.addEventListener("home-den-open-node", open);
    return () => {
      window.removeEventListener("home-den-open-node", open);
      inspectorRaisedSheet.current = false;
      setDenSelection(null);
    };
  }, [hasDenWorkspace, denWorkspace, denLayout]);
  useEffect(() => {
    if (!inspectingDen) return;
    denWorkspace.select(denSelection.id);
    return () => denWorkspace.select(null);
  }, [inspectingDen, denWorkspace, denSelection]);
  const closeDenNode = () => {
    const opener = denSelection?.opener;
    if (inspectorRaisedSheet.current && detentRef.current === "half") chooseShellDetent("peek");
    setDenSelection(null);
    requestAnimationFrame(() => window.HomeOverlay.restoreFocus(opener, "#apt-home-tab-" + shellTabRef.current));
    return true;
  };
  // Chat bound to the room (APT-C02/C03): Apartment only, read from the shell.
  const chatRoomBridge = unifiedHome ? shellState?.chatRoom || null : null;
  const chatRoom = chatRoomBridge && window.HomeApartmentChatContext
    ? window.HomeApartmentChatContext.normalizeRoom(chatRoomBridge) : null;
  const chatSelection = chatRoom?.selection || null;
  const chatSelectionKey = chatSelection ? [chatRoom.siteId, chatRoom.key, chatSelection.kind, chatSelection.id].join("|") : "";
  const [chatAboutRemoved, setChatAboutRemoved] = useState(false);
  useEffect(() => { setChatAboutRemoved(false); }, [chatSelectionKey]);
  const chatAbout = chatSelection && !chatAboutRemoved ? { ...chatSelection, siteId: chatRoom.siteId, key: chatRoom.key } : null;
  const chatAboutRef = useRef(null);
  chatAboutRef.current = chatAbout;
  // The home on screen, for Chat's "Auto" home: an attached About chip's home,
  // else the Apartment's selected home while the unified Home shell is open.
  const viewSite = chatAbout?.siteId
    || (unifiedHome && ["echo", "victoria"].includes(shellState?.siteId) ? shellState.siteId : null);
  const viewSiteRef = useRef(null);
  viewSiteRef.current = viewSite;
  const chatRoomRef = useRef(null);
  chatRoomRef.current = { room: chatRoom, bridge: chatRoomBridge };
  const chatBindingsRef = useRef(new Map());
  const [shellControlsHost, setShellControlsHost] = useState(null);
  const [shellCameraHost, setShellCameraHost] = useState(null);
  const [shellMetricsOpen, setShellMetricsOpen] = useState(false);
  const shellMetricsRef = useRef(null);
  window.HomeOverlay.useOverlayLayer({ key: "apartment-home-metrics", active: unifiedHome && shellMetricsOpen,
    rootRef: shellMetricsRef, trap: true, initialFocus: "first", onEscape: () => setShellMetricsOpen(false) });
  const chooseHomeLayout = useCallback((next) => {
    setHomeLayout(next);
    try {
      localStorage.setItem("home.apartmentRedesign.v1", next === "unified" ? "1" : "0");
      const url = new URL(window.location.href);
      ["layout", "view", "home2", "spatial2", "spatial-home"].forEach(key => url.searchParams.delete(key));
      if (next === "spatial") { url.searchParams.delete("apartmentRedesign"); url.searchParams.set("layout", "spatial"); }
      else url.searchParams.set("apartmentRedesign", next === "unified" ? "1" : "0");
      window.history.replaceState(null, "", url);
    } catch (_) { /* State still switches if storage/history are unavailable. */ }
  }, []);
  const setSpatialLayout = useCallback(next => chooseHomeLayout(next ? "spatial" : "classic"), [chooseHomeLayout]);
  const showShellTab = useCallback(tab => {
    setDenDrawerOpen(true);
    inspectorRaisedSheet.current = false;
    setDenSelection(null);
    setShellTab(tab);
    setShellDetent(value => value === "peek" ? "half" : value);
  }, []);
  const showShellControls = useCallback(() => showShellTab("controls"), [showShellTab]);
  // Aiming from the room keeps Chat open if it was open (APT-A02); the room
  // bar carries Set aim there. A phone sheet still rises from peek to half.
  const showShellAim = useCallback(() => showShellTab(shellTabRef.current === "chat" ? "chat" : "controls"), [showShellTab]);
  useEffect(() => {
    if (!unifiedHome) return;
    const resize = () => { if (window.innerWidth >= 600) setShellTab(tab => tab === "camera" ? "controls" : tab); };
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, [unifiedHome]);
  // Browser HTTP/1.1 limits can let optional offline-service polls queue ahead
  // of authoritative Apartment model reads and writes. While Apartment owns
  // the web surface, pause and abort only those optional HTTP/SSE consumers;
  // the HA and tracker WebSockets remain connected for live model data.
  const apartmentNetworkPriority = !!window.HG_WEB_MODE && (apartmentOpen || spatialLayout) && !shellMetricsOpen;
  const [spatialOpsDockOpen, setSpatialOpsDockOpen] = useState(true);
  useEffect(() => {
    if (typeof window !== "undefined") {
      window.__hav_setSpatialLayout = (next) => setSpatialLayout(!!next);
    }
    return () => {
      if (typeof window !== "undefined" && window.__hav_setSpatialLayout) {
        delete window.__hav_setSpatialLayout;
      }
    };
  }, []);
  const [availableModels, setAvailableModels] = useState(null);
  const [conversationId, setConversationId] = useState(initialConvId);
  const shellChatUnread = useApartmentChatUnread({ events:visibleChatEvents, endpoint:denScopeEnabled?endpoint+'|'+(shellState?.siteId || ''):endpoint, token,
    conversationId:denScopeEnabled?scopedConversation?.convId:conversationId,
    visible: (!denLayout || denDrawerOpen && denTranscriptVisible) && !(perceptionLabOpen || videoLabelerOpen || peopleOpen || intelligenceOpen || shellMetricsOpen
      || remotePanelOpen || externalKeyModalOpen || simulationControlsOpen || worldStateDrawerOpen
      || lightsOpen || spatialDrawerOpen || lookDrawerOpen || (apartmentOpen && !unifiedHome))
      && (!unifiedHome || (shellTab === "chat" && !(viewport.width < 900 && shellDetent === "peek"))) });
  // Lab tab (Addendum 10): rolling buffers for time-aligned chart.
  // refs (not state) to avoid re-render storms; labTick triggers
  // refresh when relevant. Per-turn samples on each LabTurn means
  // the 21-call history survives even when turns are minutes apart.
  //
  // Addendum 13 fix C.2: seed labTurnsRef from localStorage on mount
  // so the chart survives app restarts (until TTL = 6h). Opt-out by
  // setting localStorage.setItem('hg-lab-persist','off'). Persistence
  // logic lives in window.HomeMetricsLabHelpers.{loadLabTurnsFromStorage,
  // persistLabTurns}; pure-function tested in tools/run-lab-tests.js.
  const LAB_STORAGE_KEY = "hg-lab-turns-v1";
  const LAB_STORAGE_TTL_MS = 6 * 60 * 60 * 1000;
  const labTurnsRef = useRef((function () {
    try {
      if (typeof window === "undefined") return [];
      if (window.localStorage && window.localStorage.getItem("hg-lab-persist") === "off") return [];
      const H = window.HomeMetricsLabHelpers;
      if (!H || typeof H.loadLabTurnsFromStorage !== "function") return [];
      return H.loadLabTurnsFromStorage(window.localStorage, LAB_STORAGE_KEY, LAB_STORAGE_TTL_MS);
    } catch (e) { return []; }
  })());
  const labSamplesRef = useRef([]);
  const [labTick, setLabTick] = useState(0);

  // Addendum 32 Phase A: expose lab buffers + tick on window for
  // /lab-dump inspection. We expose the REF OBJECTS (not .current) so
  // external reads always see the live latest state without
  // triggering React re-renders. Mirrors the existing
  // window.__INFLIGHT_LAST_STUB pattern (home-app.jsx:3796).
  // window.__hav_lastAnchorStats is populated from inside
  // buildDenseStageAnchors (helpers.js) — the AR32-7 H9 probe.
  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    window.__hav_labSamplesRef = labSamplesRef;
    window.__hav_labTurnsRef = labTurnsRef;
    return () => {
      try { delete window.__hav_labSamplesRef; } catch {}
      try { delete window.__hav_labTurnsRef; } catch {}
    };
  }, []);
  useEffect(() => {
    if (typeof window !== "undefined") window.__hav_renderTick = labTick;
  }, [labTick]);

  // Addendum 29 Change 2 / AV29-4: periodic sweep evicts in-flight
  // stubs older than 60s (orphaned by silently-failed dispatches).
  // 5s cadence balances responsiveness against wakeup cost. Helper is
  // pure (tested via Node) so this useEffect is just a thin scheduler.
  useEffect(() => {
    const H = window.HomeMetricsLabHelpers;
    if (!H || typeof H.evictStaleInFlight !== "function") return undefined;
    const id = setInterval(() => {
      try {
        const before = labTurnsRef.current.length;
        const after = H.evictStaleInFlight(labTurnsRef.current, Date.now(), 60000);
        if (after.length !== before) {
          labTurnsRef.current = after;
          setLabTick((t) => t + 1);
        }
      } catch (e) {
        // Silent — eviction is best-effort.
      }
    }, 5000);
    return () => clearInterval(id);
  }, []);

  // Debounced persistence: after each turn write, schedule a save in 2s.
  // Multiple rapid turns collapse to one write. No write in sim mode.
  const labPersistTimer = useRef(null);
  const schedulePersistLabTurns = useCallback(() => {
    try {
      if (window.__SIM_ACTIVE) return;
      if (window.localStorage && window.localStorage.getItem("hg-lab-persist") === "off") return;
      const H = window.HomeMetricsLabHelpers;
      if (!H || typeof H.persistLabTurns !== "function") return;
      if (labPersistTimer.current) clearTimeout(labPersistTimer.current);
      labPersistTimer.current = setTimeout(() => {
        try { H.persistLabTurns(window.localStorage, LAB_STORAGE_KEY, labTurnsRef.current); }
        catch (e) { /* quota / serialization error — silent */ }
      }, 2000);
    } catch (e) {}
  }, []);

  // Lab turn writer: convert a single trace object → LabTurn + push to
  // labTurnsRef. Dedupes by turn_id (with a defensive secondary key on
  // t_done+user_text in case bridge omits turn_id). Returns true if a
  // new turn was appended, false if it was a duplicate. Pure-ish: the
  // only side-effect is the ref push + cap.
  const processTrace = useCallback((trace) => {
    if (!trace || !trace.t_done) return false;
    // Primary dedup: turn_id. Secondary (defense vs AR16-7): t_done +
    // user_text hash — collision window is microseconds-wide but worth
    // guarding against the rare same-ms / same-text edge.
    const turnId = trace.turn_id || `t-${trace.t_done}-${(trace.user_text || "").slice(0,16)}`;
    if (labTurnsRef.current.find((t) => t.id === turnId)) return false;
    // Idempotency under SSE/poll race: also check sidecar_ids on
    // already-grouped turns (AV29-18).
    if (labTurnsRef.current.find(
      (t) => Array.isArray(t.sidecar_ids) && t.sidecar_ids.indexOf(String(turnId)) !== -1
    )) return false;
    // Addendum 29 Change 3: multi-round grouping. Before creating a NEW
    // turn, see if this trace belongs to an in-flight turn (same
    // user_text within a 2.5s window). Multi-round tool-using turns
    // produce N sidecar entries with the same user text; the grouping
    // helper collapses them into one bar with N×(prefill+gen) stages
    // + tool segments spliced in by Change 4. Helper tests:
    // tools/run-lab-tests.js → "Addendum 29 Change 3" suite.
    const H = (typeof window !== "undefined" && window.HomeMetricsLabHelpers) || null;
    if (H && typeof H.findTurnToGroupInto === "function") {
      // Use the real wall-clock startedAt from the adapter's stages when
      // present (same fix as the new-turn path above — fixes off-by-up-to-
      // 30-seconds when /conversations/recent returns aged entries).
      let groupStartedAt;
      if (Array.isArray(trace.stages) && trace.stages.length > 0
          && Number.isFinite(trace.stages[0].startedAt)) {
        groupStartedAt = trace.stages[0].startedAt;
      } else {
        groupStartedAt = Date.now() - (trace.t_done || 0);
      }
      const traceForGroup = {
        turn_id: turnId,
        user_text: trace.user_text,
        assistant_text: trace.assistant_text || "",
        startedAt: groupStartedAt,
        t_done: trace.t_done,
        stages: trace.stages || null,
      };
      const groupTarget = H.findTurnToGroupInto(labTurnsRef.current, traceForGroup, 2500);
      if (groupTarget && typeof H.mergeTraceIntoTurn === "function") {
        // Addendum 29 Change 2: real trace arrived for an in-flight stub
        // → clear the flag so the renderer stops showing the pulsing
        // band and renders the real stages (which the merge below
        // appends).
        if (groupTarget.inFlight) {
          groupTarget.inFlight = false;
          if (typeof window !== "undefined") {
            window.__INFLIGHT_LAST_CLEARED_TS = Date.now();
          }
        }
        // Build the stages for the new round (same logic as the new-turn
        // path below, but only the stages portion).
        let newStages;
        if (Array.isArray(trace.stages) && trace.stages.length > 0) {
          newStages = trace.stages;
        } else {
          const startNew = Date.now() - (trace.t_done || 0);
          const sttN   = trace.t_parakeet_done || 0;
          const llmN   = Math.max(0, (trace.t_pipeline_intent_end || 0) - sttN);
          const synthN = Math.max(0, (trace.t_synth_done || 0) - (trace.t_pipeline_intent_end || 0));
          const audioN = Math.max(0, (trace.t_done || 0) - (trace.t_first_audio_sent || 0));
          newStages = [
            { label: "stt",   ms: sttN,   startedAt: startNew,                                    endedAt: startNew + sttN },
            { label: "llm",   ms: llmN,   startedAt: startNew + sttN,                              endedAt: startNew + sttN + llmN },
            { label: "synth", ms: synthN, startedAt: startNew + sttN + llmN,                       endedAt: startNew + sttN + llmN + synthN },
            { label: "audio", ms: audioN, startedAt: startNew + sttN + llmN + synthN,              endedAt: startNew + (trace.t_done || 0) },
          ];
        }
        H.mergeTraceIntoTurn(groupTarget, {
          turn_id: turnId,
          user_text: trace.user_text,
          assistant_text: trace.assistant_text || "",
          stages: newStages,
          // Change 4: pass tool_calls so the helper updates pending_tools
          // for the NEXT merge to splice them into the bar.
          tool_calls: Array.isArray(trace.tool_calls) ? trace.tool_calls : [],
        });
        return true; // counts as appended
      }
    }
    const total = trace.t_done || 0;
    // CRITICAL: prefer the adapter-supplied stages' real wall-clock
    // timestamps (sidecar wall-clock ts) over Date.now(). Without this,
    // turns that arrived 10+ seconds ago via /conversations/recent
    // poll get assigned a startedAt of "now-totalMs", which doesn't
    // overlap with the labSamplesRef wall-clock window — so GPU/CPU
    // samples DURING the real turn get filtered out and the per-turn
    // anchors render flat. Take startedAt/endedAt from the first/last
    // stage when present; only fall back to Date.now() when no stages.
    let startedAt, endedAt;
    if (Array.isArray(trace.stages) && trace.stages.length > 0) {
      const fs = trace.stages[0];
      const ls = trace.stages[trace.stages.length - 1];
      startedAt = Number.isFinite(fs.startedAt) ? fs.startedAt : (Date.now() - total);
      endedAt = Number.isFinite(ls.endedAt) ? ls.endedAt : Date.now();
    } else {
      startedAt = Date.now() - total;
      endedAt = Date.now();
    }
    // 2026-05-18: allow the adapter to pre-supply a stages array (typed
    // turns from /conversations/recent use this path with prefill/gen
    // stages derived from ttft_observed_ms). Voice turns coming from
    // the bridge with t_* fields take the legacy 4-stage build below.
    let stages;
    if (Array.isArray(trace.stages) && trace.stages.length > 0) {
      stages = trace.stages;
    } else {
      const stt   = trace.t_parakeet_done || 0;
      const llm   = Math.max(0, (trace.t_pipeline_intent_end || 0) - stt);
      const synth = Math.max(0, (trace.t_synth_done || 0) - (trace.t_pipeline_intent_end || 0));
      const audio = Math.max(0, (trace.t_done || 0) - (trace.t_first_audio_sent || 0));
      stages = [
        { label: "stt",   ms: stt,   startedAt: startedAt,                          endedAt: startedAt + stt },
        { label: "llm",   ms: llm,   startedAt: startedAt + stt,                    endedAt: startedAt + stt + llm },
        { label: "synth", ms: synth, startedAt: startedAt + stt + llm,              endedAt: startedAt + stt + llm + synth },
        { label: "audio", ms: audio, startedAt: startedAt + stt + llm + synth,      endedAt },
      ];
    }
    // Sample window: include samples ±3 seconds around the turn for
    // resource-line aggregation. The ±3s is "samples that surround
    // this turn", NOT "this turn was 6 seconds longer" — stage
    // durations remain honest. With the metrics poll at 750ms idle
    // / 250ms active, a 1-second typed turn at strict ±250ms window
    // catches 0-2 samples, leaving most stage sub-anchors to fall
    // back to synthetic baselines (the flat-line bug). ±3s catches
    // 6-12 samples, enough for stage-wide-fallback (see
    // buildDenseStageAnchors) to populate real anchors across most
    // stages.
    //
    // Previous behavior extended ±30s AND prepended an "ambient"
    // stage that lied about turn duration (made every bar look ~30s
    // wide). The lookback-only widening keeps bars honest while
    // resource lines get sufficient samples.
    const samples = labSamplesRef.current
      .filter((s) => s.t >= startedAt - 3000 && s.t <= endedAt + 3000)
      .map((s) => ({ ...s }));
    let effectiveTotal = total;
    let effectiveStartedAt = startedAt;
    // Change 4: seed pending_tools from this trace's tool_calls so the
    // NEXT round's merge can splice them as labeled segments between
    // this round's gen and the next round's prefill.
    const pendingTools = Array.isArray(trace.tool_calls)
      ? trace.tool_calls
          .map((tc) => tc && tc.function && tc.function.name)
          .filter((n) => typeof n === "string" && n.length > 0)
      : [];
    labTurnsRef.current.push({
      id: turnId,
      startedAt: effectiveStartedAt,
      endedAt,
      totalMs: effectiveTotal,
      stages, samples,
      transcript: trace.user_text,
      // Addendum 29 Change 5: dual-line tooltip needs both sides of the
      // conversation. assistant_text is empty for in-flight stubs +
      // tool-call-only rounds; tooltip renderer hides the line in those
      // cases (AV29-12).
      assistant_text: trace.assistant_text || "",
      // Change 3: track which sidecar IDs have been folded into this
      // turn so future SSE/poll deliveries with the same id don't
      // double-append (AV29-18). Seeded with the current trace's id.
      sidecar_ids: [String(turnId)],
      // Change 4: pending tool names awaiting their next-round signal.
      pending_tools: pendingTools,
      cold: !!trace.cold,
      slow: false, crit: false,
    });
    if (labTurnsRef.current.length > 32) {
      labTurnsRef.current = labTurnsRef.current.slice(-32);
    }
    return true;
  }, [labTurnsRef, labSamplesRef]);

  // Live-mode trace appender — called by both:
  //   (a) the lastTrace useEffect (back-compat, single trace per poll)
  //   (b) MetricsStrip.onTracesFetched (F-2: backfill from n=50 array)
  useEffect(() => {
    if (window.__SIM_ACTIVE) return;
    if (processTrace(lastTrace)) {
      setLabTick((t) => t + 1);
      schedulePersistLabTurns();
    }
  }, [lastTrace, processTrace, schedulePersistLabTurns]);

  // Addendum 16 F-2: bulk-traces handler. Fired by MetricsStrip with the
  // full sidecar buffer (cap 50) on each poll. Dedupes via processTrace
  // so re-seeing existing turns is a no-op. Persists once at the end.
  const handleTracesFetched = useCallback((traces) => {
    if (window.__SIM_ACTIVE) return;
    if (!Array.isArray(traces) || traces.length === 0) return;
    let appended = 0;
    for (const t of traces) {
      if (processTrace(t)) appended++;
    }
    if (appended > 0) {
      setLabTick((t) => t + 1);
      schedulePersistLabTurns();
    }
  }, [processTrace, schedulePersistLabTurns]);

  // Addendum 17: routing-log entries → slim LabTurns for EXTERNAL turns.
  // The sidecar only sees vLLM completions; external turns route to OpenAI
  // directly and produce no sidecar trace. Without this synthesis the lab
  // history undercounts conversation activity (visible as gaps where the
  // user asked general-knowledge questions). Dedup by conv_id against
  // labTurnsRef so we don't double-render turns the sidecar also captured.
  const processRoutingLogEntry = useCallback((entry) => {
    if (!entry || entry.dispatched !== "external") return false;
    const id = entry.conv_id || `r-${entry.ts}-${(entry.text || "").slice(0, 16)}`;
    if (labTurnsRef.current.find((t) => t.id === id)) return false;
    const tsMs = entry.ts ? Date.parse(entry.ts) : Date.now();
    if (!Number.isFinite(tsMs)) return false;
    const total = Math.max(0, entry.ext_latency_ms || 0);
    const endedAt = tsMs;
    const startedAt = endedAt - total;
    // Pseudo-stages for visual rhythm — the real data is one number
    // (round-trip latency). The split (5% / 90% / 5%) matches the
    // typical shape of an OpenAI call: brief prompt assembly, dominant
    // server-side processing, brief response decode. Purple shading
    // varies per stage so the bar reads as segmented like local turns.
    const reqMs = Math.round(total * 0.05);
    const recvMs = Math.round(total * 0.05);
    const apiMs = Math.max(0, total - reqMs - recvMs);
    const stages = [
      { label: "ext_req",  ms: reqMs,  startedAt,                            endedAt: startedAt + reqMs },
      { label: "ext_api",  ms: apiMs,  startedAt: startedAt + reqMs,         endedAt: startedAt + reqMs + apiMs },
      { label: "ext_recv", ms: recvMs, startedAt: startedAt + reqMs + apiMs, endedAt },
    ];
    labTurnsRef.current.push({
      id,
      startedAt, endedAt, totalMs: total,
      stages,
      samples: labSamplesRef.current
        .filter((s) => s.t >= startedAt && s.t <= endedAt + 250)
        .map((s) => ({ ...s })),
      transcript: entry.text,
      cold: false,
      slow: false, crit: false,
      route: "external",
    });
    if (labTurnsRef.current.length > 32) {
      labTurnsRef.current = labTurnsRef.current.slice(-32);
    }
    return true;
  }, []);

  const handleRoutingLogFetched = useCallback((entries) => {
    if (window.__SIM_ACTIVE) return;
    if (!Array.isArray(entries) || entries.length === 0) return;
    let appended = 0;
    for (const e of entries) {
      if (processRoutingLogEntry(e)) appended++;
    }
    if (appended > 0) {
      // Re-sort labTurnsRef by startedAt to keep history chronological
      // (routing-log entries can interleave with sidecar traces).
      labTurnsRef.current.sort((a, b) => (a.startedAt || 0) - (b.startedAt || 0));
      setLabTick((t) => t + 1);
      schedulePersistLabTurns();
    }
  }, [processRoutingLogEntry, schedulePersistLabTurns]);

  // (Sim injection useEffect lives below — needs `sim` after useSimulation
  // call; deferred until after that hook initializes.)

  useEffect(() => {
    if (!sim.active) setSimulationControlsOpen(false);
  }, [sim.active]);
  useEffect(() => {
    if (sim.active) return;
    if (typeof window.saveProactivePending === "function") {
      window.saveProactivePending(proactive);
    }
  }, [sim.active, proactive]);
  useEffect(() => {
    if (sim.active || connection === "online") return;
    setCameraLabels({});
    setNetworkMetrics(emptyNetworkMetrics());
    setHostMetrics(null);
    setFrigateMetrics(null);
    setRoomContext(null);
  }, [connection, sim.active]);
  // Bench-console reachability probe (state + rationale comment above, next
  // to `benchConsole`). Lives here so Simulation Mode can suppress it —
  // SIMULATION_MODE.md promises no real network calls while sim is active.
  useEffect(() => {
    if (sim.active) return undefined; // Sim Mode: no real reachability probes
    let live = true;
    const url = "http://127.0.0.1:8765";
    const canProbe = !(window.HG_WEB_MODE && window.location.protocol === "https:");
    if (!canProbe) { setBenchConsole("unprobed"); return undefined; }
    const probe = async () => {
      try {
        const f = (window.IS_TAURI || window.__TAURI__) && window.tauriFetch ? window.tauriFetch : fetch;
        const r = await f(`${url}/healthz`, { cache: "no-store" });
        const j = r.ok ? await r.json() : null;
        // The service name, not just a 200. Something else answering on 8765
        // would otherwise light a control that opens a page which is not the
        // console.
        if (live) setBenchConsole(j && j.service === "bench-console" ? "up" : "down");
      } catch {
        if (live) setBenchConsole("down");
      }
    };
    probe();
    const iv = setInterval(probe, 15000);
    return () => { live = false; clearInterval(iv); };
  }, [sim.active]);

  const feedRef = useRef(null);
  const timers = useRef([]);
  const rootRef = useRef(null);
  const peopleButtonRef = useRef(null);
  const streamingIds = useRef(new Set());
  const frigatePerceptionHintsRef = useRef([]);
  const haClientRef = useRef(null);
  const activeRunRef = useRef(null); // { id, cancel }
  const resetFeedScrollTop = useCallback(() => {
    if (typeof window === "undefined") return;
    window.requestAnimationFrame(() => {
      if (feedRef.current) feedRef.current.scrollTop = 0;
    });
  }, []);
  const closePeopleOverlay = useCallback(() => {
    setPeopleOpen(false);
    window.requestAnimationFrame(() => {
      peopleButtonRef.current?.focus?.();
    });
  }, []);

  /* ── First-run boot sequence ──────────────────────────────────────────
   * bootPhase: "logo" → "settling" → "ready". The animated BootSequence
   * plays on every launch (fast + skippable); routeOnboarding then teaches
   * the right next step without nagging returning users. */
  const [onboarding] = useState(() => loadOnboarding({ seenHelpHint: false }));
  const [bootMode] = useState(() =>
    (typeof window !== "undefined" && window.matchMedia
      && window.matchMedia("(prefers-reduced-motion: reduce)").matches)
      ? "instant" : "animate"
  );
  const [bootPhase, setBootPhase] = useState("logo");
  const [focusToken, setFocusToken] = useState(0);
  const onboardedRef = useRef(false);
  const focusedRef = useRef(false);

  useEffect(() => {
    if (!window.HomeServices) return undefined;
    return window.HomeServices.onChange(({ profile }) => {
      setServiceProfile(profile);
      if (!window.HG_WEB_MODE) {
        const ha = window.HomeServices.get("ha");
        const metrics = window.HomeServices.get("metrics");
        const s2s = window.HomeServices.get("s2s");
        if (ha) setEndpoint(ha);
        if (metrics) setMetricsBase(metrics);
        if (s2s) setS2sBase(s2s);
      }
    });
  }, []);

  // hg-fill-input listener — any component (currently HelpContent) can
  // dispatch a CustomEvent("hg-fill-input", {detail: "<command>"}) to
  // populate the chat input + focus it. Avoids prop-drilling setInput
  // through every event renderer. The user just clicks → command lands
  // in the input → they hit Enter.
  useEffect(() => {
    const onFill = (ev) => {
      const cmd = ev?.detail;
      if (typeof cmd !== "string" || !cmd) return;
      setInput(cmd);
      setFocusToken((t) => t + 1);  // bump focus token → InputRow useEffect focuses
    };
    window.addEventListener("hg-fill-input", onFill);
    return () => window.removeEventListener("hg-fill-input", onFill);
  }, []);
  // Stable callback — passed to BootSequence's onComplete. Must NOT be an
  // inline arrow: BootSequence keys effects off it, and an unstable ref would
  // churn its hold-timeout (see BootSequence). setBootPhase is stable.
  const handleBootComplete = useCallback(() => setBootPhase("settling"), []);

  /* Theme → DOM (+ keep the browser-chrome theme-color in sync) */
  useEffect(() => {
    if (rootRef.current) rootRef.current.dataset.theme = theme;
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "light" ? "#EFE9DC" : "#050606");
  }, [theme]);

  /* Auto-scroll to bottom on new events — but only while the reader is
   * pinned to the bottom (within 40px). Streamed tokens used to yank the
   * scroll position on every chunk; now scrolling up to read history
   * sticks until the user returns to the bottom. `bootPhase` is in the
   * deps because the feed div is unmounted during boot — on the → "ready"
   * transition we force a re-pin + scroll so returning users land at the
   * bottom of their history (this also fixes the mobile boot scroll). */
  const pinnedRef = useRef(true);
  const prevBootPhaseRef = useRef(null);
  const onFeedScroll = useCallback(() => {
    const el = feedRef.current;
    if (!el) return;
    pinnedRef.current = (el.scrollHeight - el.scrollTop - el.clientHeight) < 40;
  }, []);
  useEffect(() => {
    const becameReady = bootPhase === "ready" && prevBootPhaseRef.current !== "ready";
    prevBootPhaseRef.current = bootPhase;
    if (becameReady) pinnedRef.current = true;
    if (pinnedRef.current && feedRef.current) {
      feedRef.current.scrollTop = feedRef.current.scrollHeight;
    }
  }, [events, bootPhase]);

  /* Persist prefs whenever they change. Note: `s2sMode` is deliberately
   * NOT persisted — it's transient session state (Phase 1.5). The home
   * app always boots with voice mode inactive; mic-tap activates it. */
  useEffect(() => {
    savePrefs({ endpoint, model, theme, metricsBase, s2sBase, s2sVoice, kokoroVoice, debugMode });
  }, [endpoint, model, theme, metricsBase, s2sBase, s2sVoice, kokoroVoice, debugMode]);

  /* Persist events on change, throttled to at most one write per 500ms
   * (trailing edge). The full-array sanitize/coalesce map is too heavy to
   * run on every streamed token. The pending timer is never gated on
   * streaming state — the last change always leaves a timer that fires
   * within 500ms, so a hung run cannot starve persistence.
   * Onboarding-injected hints (`e.onboarding`) are session-scoped UI, not
   * chat history — filtered out so they never persist or stack across launches. */
  const lastPersistRef = useRef(0);
  useEffect(() => {
    const wait = Math.max(0, 500 - (Date.now() - lastPersistRef.current));
    const id = setTimeout(() => {
      lastPersistRef.current = Date.now();
      saveEvents(
        coalesceAssistantTurnEvents(
          events.filter((e) => !e.onboarding && !e.privateCameraContext && !e.ephemeralLighting).map(sanitizeChatEventForStorage),
        ),
      );
    }, wait);
    return () => clearTimeout(id);
  }, [events]);

  useEffect(() => {
    if (!events.some((e) => e.streaming)) return undefined;
    if (activeRunRef.current || currentExternalCtrlRef.current) return undefined;
    if (voice.state && !["inactive", "ready", "idle", "error"].includes(voice.state)) return undefined;
    const id = setTimeout(() => {
      if (activeRunRef.current || currentExternalCtrlRef.current) return;
      if (voice.state && !["inactive", "ready", "idle", "error"].includes(voice.state)) return;
      streamingIds.current.clear();
      setEvents((prev) => prev.map((e) => e.streaming
        ? { ...e, text: normalizeChatEventText(e.text || ""), streaming: false }
        : e));
    }, 1500);
    return () => clearTimeout(id);
  }, [events, voice.state]);

  /* Persist conversation_id whenever it changes */
  useEffect(() => {
    if(cameraEndpointRef.current !== endpoint) return;
    saveConversationId(conversationId);
    try { localStorage.setItem('hg-conversation-endpoint',endpoint || ''); } catch {}
  }, [conversationId, endpoint]);

  /* Feed grouping + windowing. Grouping is memoized (it used to re-run
   * inline in the JSX on every render), and only the last `feedWindowSize`
   * groups render — a "show earlier messages" control raises the window.
   * The window resets when the conversation changes. */
  const [feedWindowSize, setFeedWindowSize] = useState(120);
  useEffect(() => { setFeedWindowSize(120); }, [conversationId]);
  const feedGroups = useMemo(
    () => groupEventsBySpeaker(
      visibleChatEvents.filter((e) => !e.backgroundPerception && (debugMode || e.kind !== "diag"))
    ),
    [visibleChatEvents, debugMode],
  );

  /* Helpers to push events */
  const addEvent = useCallback((ev) => {
    // Apply ASR correction to bubble text so the rendered text never
    // shows forbidden spellings, regardless of source (SSE raw vLLM,
    // HA WS event, parakeet STT echo, etc).
    const corrected = ev?.text
      ? { ...ev, text: normalizeChatEventText(ev.text) }
      : ev;
    setEvents((prev) => {
      if (isRecentDuplicateEvent(prev, corrected)) return prev;
      const retained = window.HomeCameraQuery?.retainImages(prev, corrected) || prev;
      const next = [...retained, { id: nextId(), time: fmtTime(), ...corrected }];
      // In-memory cap: long sessions otherwise grow without bound.
      // Storage caps separately (200 on save); the live array keeps 600.
      return next.length > 600 ? next.slice(-600) : next;
    });
  }, []);

  useEffect(() => {
    if(sim.active || !window.HomeServe?.active)return;
    if(!denScopeEnabled)window.HomeLightingControl?.restorePending?.(addEvent);
    else if(scopedConversation?.receiptScope)window.HomeLightingControl?.restorePending?.(scopedConversation.addEvent,scopedConversation.receiptScope);
  }, [addEvent,denScopeEnabled,scopedConversation,sim.active]);

  const ensureFeature = useCallback(async (feature, label = feature, reason = "open") => {
    const loader = window.HomeFeatureLoader;
    if (!loader?.load) return true;
    const status = loader.status?.(feature);
    if (status?.state === "loaded") return true;
    setFeatureLoadErrors((prev) => ({ ...prev, [feature]: null }));
    setFeatureLoadTick((tick) => tick + 1);
    try {
      await loader.load(feature, reason);
      setFeatureLoadTick((tick) => tick + 1);
      return true;
    } catch (err) {
      const message = err?.message || String(err);
      setFeatureLoadErrors((prev) => ({ ...prev, [feature]: message }));
      setFeatureLoadTick((tick) => tick + 1);
      addEvent({ kind: "system", text: `${label} load failed - ${message}`, tone: "error" });
      return false;
    }
  }, [addEvent]);

  const prefetchFeature = useCallback((feature, reason = "idle") => {
    const loader = window.HomeFeatureLoader;
    if (!loader?.prefetch) return Promise.resolve(false);
    return loader.prefetch(feature, reason)
      .then(() => true)
      .catch(() => false)
      .finally(() => setFeatureLoadTick((tick) => tick + 1));
  }, []);

  useEffect(() => {
    if (bootPhase !== "ready" || !window.__HOME_LAZY_FEATURES_ENABLED || !window.HomeFeatureLoader) return undefined;
    const readWarmupFlag = () => {
      let raw = "";
      try { raw = new URLSearchParams(window.location.search || "").get("warmup") || ""; } catch (_) {}
      raw = String(raw || "").trim().toLowerCase();
      if (["0", "off", "false", "no"].includes(raw)) return false;
      if (["1", "on", "true", "yes"].includes(raw)) return true;
      try { raw = String(localStorage.getItem("home.perf.backgroundWarmup") || "").trim().toLowerCase(); } catch (_) { raw = ""; }
      if (["0", "off", "false", "no"].includes(raw)) return false;
      if (["1", "on", "true", "yes"].includes(raw)) return true;
      return true;
    };
    if (!readWarmupFlag()) {
      window.__HOME_BACKGROUND_WARMUP = {
        enabled: false,
        state: "disabled",
        reason: "warmup flag off",
        updatedAt: Date.now(),
      };
      return undefined;
    }
    const nav = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
    const saveData = !!nav?.saveData;
    const slowLink = /(^|-)2g$/.test(String(nav?.effectiveType || ""));
    const cellular = /cellular/i.test(String(nav?.type || ""));
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timers = [];
    const activity = { lastAt: Date.now() };
    const markActive = () => { activity.lastAt = Date.now(); };
    ["pointerdown", "touchstart", "keydown", "wheel", "scroll"].forEach((name) => {
      window.addEventListener(name, markActive, { passive: true, capture: true });
    });
    const setWarmup = (patch) => {
      window.__HOME_BACKGROUND_WARMUP = {
        enabled: true,
        state: "running",
        saveData,
        slowLink,
        cellular,
        startedAt: window.__HOME_BACKGROUND_WARMUP?.startedAt || Date.now(),
        updatedAt: Date.now(),
        completed: window.__HOME_BACKGROUND_WARMUP?.completed || [],
        skipped: window.__HOME_BACKGROUND_WARMUP?.skipped || [],
        failed: window.__HOME_BACKGROUND_WARMUP?.failed || [],
        ...patch,
      };
    };
    const wait = (ms) => new Promise((resolve) => {
      const id = setTimeout(resolve, ms);
      timers.push(id);
    });
    const idle = () => new Promise((resolve) => {
      if (typeof requestIdleCallback === "function") {
        const id = requestIdleCallback(resolve, { timeout: 3000 });
        timers.push(id);
      } else {
        const id = setTimeout(resolve, 0);
        timers.push(id);
      }
    });
    const waitForQuiet = async () => {
      for (let i = 0; i < 8; i++) {
        const focused = !!document.activeElement && ["INPUT", "TEXTAREA"].includes(document.activeElement.tagName);
        const recentlyActive = Date.now() - activity.lastAt < 1400;
        if (!focused && !recentlyActive) return true;
        setWarmup({ state: "deferred", current: null, reason: focused ? "input focused" : "recent interaction" });
        await wait(1200);
      }
      setWarmup({ state: "running", current: null, reason: "continuing after interaction window" });
      return true;
    };
    const runImmediateJob = async (name, fn) => {
      if (controller?.signal?.aborted) return;
      setWarmup({ state: "running", current: name, reason: null });
      const started = Date.now();
      try {
        const detail = await fn();
        setWarmup({
          current: null,
          completed: [...(window.__HOME_BACKGROUND_WARMUP?.completed || []), { name, durationMs: Date.now() - started, detail }],
        });
      } catch (err) {
        setWarmup({
          current: null,
          failed: [...(window.__HOME_BACKGROUND_WARMUP?.failed || []), { name, error: err?.message || String(err) }],
        });
      }
    };
    const loadFeatureInBackground = async (feature) => {
      const loader = window.HomeFeatureLoader;
      if (!loader?.load) return false;
      await loader.load(feature, "background-warmup");
      setFeatureLoadTick((tick) => tick + 1);
      return true;
    };
    const runJob = async (name, fn) => {
      if (controller?.signal?.aborted) return;
      if (!(await waitForQuiet())) {
        setWarmup({ skipped: [...(window.__HOME_BACKGROUND_WARMUP?.skipped || []), { name, reason: "interaction timeout" }] });
        return;
      }
      await idle();
      setWarmup({ state: "running", current: name, reason: null });
      const started = Date.now();
      try {
        const detail = await fn();
        setWarmup({
          current: null,
          completed: [...(window.__HOME_BACKGROUND_WARMUP?.completed || []), { name, durationMs: Date.now() - started, detail }],
        });
      } catch (err) {
        setWarmup({
          current: null,
          failed: [...(window.__HOME_BACKGROUND_WARMUP?.failed || []), { name, error: err?.message || String(err) }],
        });
      }
      await wait(650);
    };
    let cancelled = false;
    setWarmup({ state: "queued", current: null });
    (async () => {
      await wait(700);
      if (cancelled) return;
      await runImmediateJob("apartment feature", () => loadFeatureInBackground("apartment"));
      window.__HOME_BACKGROUND_WARMUP_CONTROLS_APARTMENT = true;
      await runJob("apartment modules", async () => {
        if (!window.Home3D?.ready) return { skipped: true, reason: "3d bridge unavailable" };
        const engine = await window.Home3D.ready;
        if (engine?.preloadModules) return engine.preloadModules({ includeRenderers: true });
        return { skipped: true, reason: "preloadModules unavailable" };
      });
      await runJob("apartment assets", async () => {
        if (!window.HomeApartmentPrewarm?.start) return { skipped: true, reason: "prewarm api unavailable" };
        const fullAllowed = !(saveData || slowLink || cellular);
        window.HomeApartmentPrewarm.start({
          mode: fullAllowed ? "full" : "metadata",
          reason: fullAllowed ? "background-warmup" : "background-warmup-conservative",
        });
        for (let i = 0; i < 90; i++) {
          const status = window.HomeApartmentPrewarm.status?.() || {};
          if (status.state && status.state !== "running") return status;
          await wait(1000);
        }
        return window.HomeApartmentPrewarm.status?.() || { state: "unknown" };
      });
      setWarmup({ state: "complete", current: null, completedAt: Date.now() });
    })();
    return () => {
      cancelled = true;
      controller?.abort?.();
      timers.forEach((id) => {
        try { clearTimeout(id); } catch (_) {}
        try { cancelIdleCallback(id); } catch (_) {}
      });
      ["pointerdown", "touchstart", "keydown", "wheel", "scroll"].forEach((name) => {
        window.removeEventListener(name, markActive, { capture: true });
      });
    };
  }, [bootPhase, connection, endpoint, prefetchFeature, token]);

  useEffect(() => {
    if (spatialLayout) ensureFeature("apartment", "apartment", "spatial-layout");
  }, [ensureFeature, spatialLayout]);

  // Lab sim-mode injection (Addendum 10). Runs after `sim` is available
  // from useSimulation. When a lab fixture is in the snapshot, overwrite
  // the refs + bump tick.
  useEffect(() => {
    window.__SIM_ACTIVE = !!sim?.active;
    const labFixture = sim?.snapshot?.lab;
    if (sim?.active && labFixture) {
      labTurnsRef.current = [...(labFixture.turns || [])];
      labSamplesRef.current = [...(labFixture.samples || [])];
      setLabTick((t) => t + 1);
    }
  }, [sim?.active, sim?.snapshot?.lab]);

  /* ── Proactive-assistant coordinator (home-proactive.jsx) ───────────────
   * Owns the two-stage arrival confirmation + room-entry conversational
   * policy. Fed by three transports: the HA-WS `homeai_proactive`
   * subscription it opens itself, the SSE `s2s:proactive` branch, and
   * `observeIdentity` off the existing `s2s:identity` events. Drives the
   * `proactive` state above. Every returned callback is render-stable. */
  const frigateOnline = frigateMetrics != null;
  const proactiveCoord = window.useProactiveCoordinator({
    connection, haClientRef, simActive: sim.active,
    debugMode, media, frigateOnline, addEvent, setProactiveState: setProactive,
  });
  const handleProactiveStatusAction = useCallback((action) => {
    if (action === "acknowledge" && typeof proactiveCoord.acknowledgePending === "function") {
      proactiveCoord.acknowledgePending();
      return;
    }
    if (typeof proactiveCoord.dismissPending === "function") {
      proactiveCoord.dismissPending();
    }
  }, [proactiveCoord]);

  const finishStream = useCallback((id, patch = {}) => {
    streamingIds.current.delete(id);
    setEvents((prev) => prev.map((e) => e.id === id
      ? { ...e, ...patch, text: normalizeChatEventText((patch && patch.text) || e.text || ""), streaming: false }
      : e));
  }, []);

  /* ── Boot phase driver: "settling" → "ready" ──────────────────────────
   * "logo" → "settling" is owned by BootSequence's onComplete (in render).
   * Two effects own the settling exit: (a) flip to "ready" the instant
   * `connection` is terminal; (b) a 3s safety timeout armed once on entering
   * "settling" — NOT reset by interim connection changes — so a genuinely
   * hung connect still releases the boot screen. */
  useEffect(() => {
    if (bootPhase !== "settling") return;
    if (connection !== "reconnecting" && connection !== "connecting") setBootPhase("ready");
  }, [bootPhase, connection]);

  useEffect(() => {
    if (bootPhase !== "settling") return;
    const t = setTimeout(() => setBootPhase("ready"), 3000);
    return () => clearTimeout(t);
  }, [bootPhase]);

  /* routeOnboarding — latched, runs exactly once per launch, the first time
   * `connection` is terminal at/after bootPhase "ready". Posts ≤1 onboarding
   * hint; hints carry an `onboarding` marker and are session-scoped (the
   * events-persist effect filters them, so they never stack across launches). */
  useEffect(() => {
    if (bootPhase !== "ready" || onboardedRef.current) return;
    if (connection === "reconnecting" || connection === "connecting") return; // not terminal yet
    onboardedRef.current = true;
    if (sim.active) return; // sim entry posts its own catalog — stay silent
    const hasChatted = events.some((e) => e.kind === "user" || e.kind === "voice");
    if (connection === "online") {
      if (!hasChatted && !onboarding.seenHelpHint) {
        addEvent({ kind: "system", tone: "info", onboarding: "help-hint",
          text: "Connected. Type /help to learn what you can do." });
        saveOnboarding({ seenHelpHint: true });
      }
      // hasChatted → returning user, straight to chat, no message.
    } else if (!window.HomeServe?.active && !isFirstRunVisible(connection, events)) {
      // Chat feed is the visible surface (returning user). FirstRun's helper
      // text already carries this copy for the form case.
      addEvent({ kind: "system", tone: "info", onboarding: "disconnected-hint",
        text: "Not connected. Type /connect to connect to your local home stack, or /simulation to explore the app with mock data." });
    }
  }, [bootPhase, connection]); // eslint-disable-line react-hooks/exhaustive-deps

  /* Input focus — a separate latched effect. Focuses the chat input once, the
   * moment the feed is the live surface at bootPhase "ready". Kept out of
   * routeOnboarding because focus shouldn't wait for a *terminal* connection —
   * a returning user whose connect hangs still has a visible feed. Gated on
   * !isFirstRunVisible so it never strands focus behind the FirstRun form. */
  useEffect(() => {
    if (bootPhase !== "ready" || focusedRef.current) return;
    if (isFirstRunVisible(connection, events)) return;
    focusedRef.current = true;
    setFocusToken((t) => t + 1);
  }, [bootPhase, connection, events]);

  /* ── HA client lifecycle ──────────────────────────────────────────── */
  useEffect(() => {
    const client = new HAClient();
    haClientRef.current = client;
    // Expose to non-React modules (vision hook signs camera URLs through it).
    window.__hav_haClient = client;
    const off = client.onConnection(({ state, message }) => {
      // HAClient emits online only after auth_ok. Opening the socket or
      // receiving auth_required is not sufficient to bind household state.
      setAuthenticatedHaSocket(state === "online" ? client.ws : null);
      // Map HAClient states to the UI's connection states.
      if (state === "connecting")          setConnection("connecting");
      else if (state === "online")         setConnection((c) => c === "picking-model" ? c : "online");
      else if (state === "auth_invalid") {
        setConnection("auth_invalid");
        if (window.HG_WEB_MODE && !window.IS_TAURI) {
          try { window.HomeSecurity?.forgetHaLogin?.(window.localStorage, client.url, client.token); } catch (_) {}
        }
      }
      else if (state === "offline")        setConnection((c) => c === "disconnected" ? c : "offline");
      if (message && !window.HomeServe?.active) addEvent({ kind: "system", text: message, tone: "warn" });
    });
    return () => { off(); client.disconnect(); haClientRef.current = null; };
  }, [addEvent]);

  /* Probe for the sidecar — tries a few common URLs and uses the first
   * one that returns /healthz. Helps when the AI box is on a different
   * host than HA (the typical case). */
  const probeMetricsBase = useCallback(async (haUrl) => {
    // Sim Mode guard — never let the candidate scan hit the network during
    // simulation playback (same posture as askExternal in home-external.jsx).
    if (typeof window !== "undefined" && window.__SIM_ACTIVE === true) return null;
    const webMetricsBase = window.HG_WEB_MODE ? webDefaultBase("HG_DEFAULT_METRICS_BASE") : "";
    if (webMetricsBase) return webMetricsBase;
    const candidates = [];
    try {
      if (window.HomeServices) {
        const resolved = window.HomeServices.get("metrics");
        if (resolved) candidates.push(resolved);
        for (const c of window.HomeServices.candidates("metrics") || []) candidates.push(c);
      }
    } catch {}
    try {
      const u = new URL(haUrl.replace(/^ws/, "http"));
      // 1. Same host as HA (works for single-box setups).
      candidates.push(`http://${u.hostname}:8092`);
      // 2. Same /24 with .100 (the typical AI-box address in this repo's
      //    reference setup).
      const m = u.hostname.match(/^(\d+\.\d+\.\d+)\.\d+$/);
      if (m) candidates.push(`http://${m[1]}.100:8092`);
      // 3. localhost.
      candidates.push("http://localhost:8092");
    } catch {
      candidates.push("http://localhost:8092");
    }
    for (const cand of Array.from(new Set(candidates.filter(Boolean)))) {
      try {
        const r = await tauriFetch(`${cand}/healthz`);
        if (r.ok) {
          const j = await r.json();
          if (j?.ok) return cand;
        }
      } catch {}
    }
    return null;
  }, []);

  /* ── Connect (HA WS auth + sidecar discovery) ────────── */
  const connectTo = useCallback(async (haUrl, accessToken, options = {}) => {
    if (!haUrl || !accessToken) return;
    if (window.IS_TAURI) {
      setToken("");
      addEvent({
        kind: "system",
        text: "direct bearer login is disabled in desktop mode · open /agent for native OAuth",
        tone: "warn",
      });
      return;
    }
    haUrl = window.HomeSecurity?.sanitizeServiceUrl?.(haUrl) || "";
    if (!haUrl) {
      addEvent({ kind: "system", text: "invalid Home Assistant URL", tone: "error" });
      return;
    }
    if (!options.profileManaged && window.HomeServices && !window.HG_WEB_MODE) {
      try {
        const currentHa = window.HomeServices.get("ha");
        if (currentHa && normalizeServiceUrlForCompare(haUrl) !== normalizeServiceUrlForCompare(currentHa)) {
          window.HomeServices.setOverride("ha", haUrl);
        }
      } catch {}
    }
    setEndpoint(haUrl);
    setToken(accessToken);
    setAvailableModels(null);
    setConnection("connecting");
    addEvent({ kind: "system", text: `connecting to ${haUrl}`, tone: "info" });
    try {
      const client = haClientRef.current;
      if (client.url && (client.url !== haUrl || client.token !== accessToken)) client.disconnect();
      if (window.HG_WEB_MODE && options.rememberHa === false) {
        try { window.HomeSecurity?.saveHaLogin?.(window.localStorage, "", "", false); } catch (_) {}
      }
      await client.connect(haUrl, accessToken);
      if (window.HG_WEB_MODE && !window.HomeServe?.active && client.url === haUrl && client.token === accessToken) {
        try {
          const remember = options.rememberHa ?? window.HomeSecurity?.remembersHaLogin?.(window.localStorage) ?? true;
          const saved = window.HomeSecurity?.saveHaLogin?.(window.localStorage, haUrl, accessToken, remember);
          if (remember && !saved) addEvent({kind:"system",text:"Connected, but this browser could not remember the HA login.",tone:"warn"});
        } catch (_) { addEvent({kind:"system",text:"Connected, but browser storage is unavailable; HA login will be needed after refresh.",tone:"warn"}); }
      }
    } catch (e) {
      addEvent({ kind: "system", text: window.HomeServe?.active ? "Home Assistant is unavailable." : `unreachable · ${e?.message || haUrl}`, tone: "error" });
      return;
    }
    // Always re-probe for the sidecar on connect — if a persisted
    // metricsBase is stale (e.g. wrong host saved in localStorage from a
    // prior session), the probe finds the correct one. User-set values via
    // /metrics still win because they save BEFORE this runs on reconnect.
    let mBase = await probeMetricsBase(haUrl);
    if (mBase) {
      if (mBase !== metricsBase) {
        setMetricsBase(mBase);
        addEvent({ kind: "system", text: `sidecar · ${mBase}`, tone: "ok" });
      }
    } else if (metricsBase) {
      // No probe candidate worked, but we have a saved value — try it.
      mBase = metricsBase;
      addEvent({
        kind: "system",
        tone: "warn",
        text: `sidecar probe failed. trying saved · ${mBase}`,
      });
    } else {
      addEvent({
        kind: "system",
        tone: "warn",
        text: "sidecar unreachable. run /metrics <ai-box-url:8092> to set it. without this you won't see voice pe conversations or live metrics.",
      });
    }
    // Auxiliary: discover the vLLM model name + ctx for the picker. Optional.
    if (mBase) {
      try {
        let vllmBase = webDefaultBase("HG_DEFAULT_VLLM_BASE");
        if (!vllmBase) {
          const aiHost = new URL(mBase).hostname;
          vllmBase = `http://${aiHost}:8000`;
        }
        const r = await tauriFetch(`${vllmBase}/v1/models`);
        const j = await r.json();
        const data = j?.data || [];
        if (data.length > 0) {
          const models = data.map((m) => ({
            name: m.id,
            ctx: m.max_model_len ? `${Math.round(m.max_model_len / 1024)}k` : "",
          }));
          // Skip the model picker when there's nothing to decide: a single
          // model on the box, or the model the user already picked on a prior
          // connect is still available. Only a genuine multi-model choice with
          // no prior pick drops into the picker.
          const autoPick = models.length === 1
            ? models[0].name
            : (model && models.some((m) => m.name === model) ? model : null);
          if (autoPick) {
            setModel(autoPick);
            setConnection("online");
            addEvent({ kind: "system", text: `connected · model ${autoPick}`, tone: "ok" });
            return;
          }
          setAvailableModels(models);
          setConnection("picking-model");
          addEvent({ kind: "system", text: `${data.length} models on the ai box — choose one`, tone: "ok" });
          return;
        }
      } catch (e) {
        // CORS or unreachable — non-fatal; HA's agent has its own model binding.
      }
    }
    setConnection("online");
    addEvent({ kind: "system", text: `connected · home assistant ${haClientRef.current.haVersion || ""}`, tone: "ok" });
  }, [addEvent, metricsBase, probeMetricsBase, model]);

  const openAgentSurface = useCallback(async () => {
    if (window.IS_TAURI) {
      try {
        const invoke = window.__TAURI__?.core?.invoke;
        if (!invoke) throw new Error("native_agent_window_unavailable");
        await invoke("open_agent_window");
      } catch (cause) {
        addEvent({
          kind: "system",
          text: cause?.message || String(cause || "native_agent_window_unavailable"),
          tone: "error",
        });
      }
      return;
    }
    try {
      const configured = new URL(String(window.HG_AGENT_ORIGIN || ""));
      if (configured.protocol !== "https:" || configured.origin !== String(window.HG_AGENT_ORIGIN)) {
        throw new Error("agent_origin_unavailable");
      }
      window.open(
        new URL("/home-agent/index.html", configured.origin).href,
        "_blank",
        "noopener,noreferrer",
      );
    } catch {
      addEvent({ kind: "system", text: "dedicated Agent origin is not configured", tone: "error" });
    }
  }, [addEvent]);

  const confirmModel = useCallback((name) => {
    if (name) setModel(name);
    setConnection("online");
    setAvailableModels(null);
    if (name) addEvent({ kind: "system", text: `model · ${name}`, tone: "ok" });
  }, [addEvent]);

  const syncServiceStateFromResolver = useCallback(() => {
    if (window.HomeServe?.active || !window.HomeServices) return;
    const ha = window.HomeServices.get("ha");
    const metrics = window.HomeServices.get("metrics");
    const s2s = window.HomeServices.get("s2s");
    if (ha) setEndpoint(ha);
    if (metrics) setMetricsBase(metrics);
    if (s2s) setS2sBase(s2s);
    setServiceProfile(window.HomeServices.getProfile());
  }, []);

  const applyServiceProfile = useCallback((profileId) => {
    if (window.HomeServe?.active || !window.HomeServices) return;
    const profile = window.HomeServices.setProfile(profileId);
    const nextEndpoint = window.HomeServices.get("ha");
    const nextMetrics = window.HomeServices.get("metrics");
    const nextS2s = window.HomeServices.get("s2s");
    try { haClientRef.current?.disconnect?.(); } catch (e) { /* best effort */ }
    try { s2sRunRef.current?.stop?.(); } catch (e) { /* best effort */ }
    setServiceProfile(profile);
    if (nextEndpoint) setEndpoint(nextEndpoint);
    if (nextMetrics) setMetricsBase(nextMetrics);
    if (nextS2s) setS2sBase(nextS2s);
    addEvent({ kind: "system", text: `profile · ${profile.label}`, tone: "info" });
    if (token && nextEndpoint) {
      setConnection("reconnecting");
      setTimeout(() => connectTo(nextEndpoint, token, { profileManaged: true }), 0);
    } else {
      setConnection("offline");
      resetFeedScrollTop();
    }
  }, [addEvent, connectTo, resetFeedScrollTop, token]);

  const runRemoteCheck = useCallback(async (announce = true) => {
    if (!window.HomeServices) return [];
    setServiceProbeRunning(true);
    try {
      const results = await window.HomeServices.probeAll();
      setServiceProbeResults(results);
      const readiness = window.HomeServices.buildTravelReadiness(results);
      setServiceReadiness(readiness);
      const ok = results.filter((r) => r.ok).length;
      const bad = results.length - ok;
      if (announce) {
        addEvent({
          kind: "system",
          text: bad ? `remote check · ${ok}/${results.length} reachable · ${bad} failing` : `remote check · ${ok}/${results.length} reachable`,
          tone: bad ? "warn" : "ok",
        });
      }
      syncServiceStateFromResolver();
      return results;
    } catch (e) {
      if (announce) addEvent({ kind: "system", text: `remote check failed · ${e?.message || e}`, tone: "error" });
      return [];
    } finally {
      setServiceProbeRunning(false);
    }
  }, [addEvent, syncServiceStateFromResolver]);

  const copyDebugBundle = useCallback(async () => {
    if (!window.HomeServices) return;
    const bundle = window.HomeServices.debugBundle({
      connection,
      endpoint,
      metricsBase,
      s2sBase,
      lastProbe: serviceProbeResults,
      viewport,
      webMode: !!window.HG_WEB_MODE,
      userAgent: navigator.userAgent,
    });
    bundle.performance = window.__homePerf?.snapshot?.() || null;
    bundle.featureLoader = window.HomeFeatureLoader?.statusAll?.() || null;
    const text = JSON.stringify(bundle, null, 2);
    try {
      await navigator.clipboard?.writeText?.(text);
      addEvent({ kind: "system", text: "debug bundle copied to clipboard", tone: "ok" });
    } catch (e) {
      addEvent({ kind: "system", text: `debug bundle:\n${text.slice(0, 1800)}`, tone: "info" });
    }
  }, [addEvent, connection, endpoint, metricsBase, s2sBase, serviceProbeResults, viewport]);

  const currentTravelReadiness = useCallback(() => {
    if (!window.HomeServices) return null;
    return window.HomeServices.buildTravelReadiness(serviceProbeResults);
  }, [serviceProbeResults]);

  const announceTravelReadiness = useCallback((readiness) => {
    if (!window.HomeServices || !readiness) return;
    const tone = readiness.status === "blocked" ? "error"
      : readiness.status === "ready" ? "ok"
      : readiness.status === "unknown" ? "info" : "warn";
    addEvent({ kind: "system", text: window.HomeServices.formatReadiness(readiness), tone });
  }, [addEvent]);

  const runTravelCheck = useCallback(async () => {
    if (!window.HomeServices) return null;
    const results = await runRemoteCheck(false);
    const readiness = window.HomeServices.buildTravelReadiness(results);
    setServiceReadiness(readiness);
    announceTravelReadiness(readiness);
    return readiness;
  }, [announceTravelReadiness, runRemoteCheck]);

  const copyTravelBundle = useCallback(async () => {
    if (!window.HomeServices) return;
    const bundle = window.HomeServices.debugBundle({
      connection,
      endpoint,
      metricsBase,
      s2sBase,
      lastProbe: serviceProbeResults,
      viewport,
      webMode: !!window.HG_WEB_MODE,
      userAgent: navigator.userAgent,
    });
    bundle.performance = window.__homePerf?.snapshot?.() || null;
    bundle.featureLoader = window.HomeFeatureLoader?.statusAll?.() || null;
    const text = JSON.stringify(bundle, null, 2);
    try {
      await navigator.clipboard?.writeText?.(text);
      addEvent({ kind: "system", text: "travel debug bundle copied to clipboard", tone: "ok" });
    } catch (e) {
      addEvent({ kind: "system", text: `travel debug bundle:\n${text.slice(0, 1800)}`, tone: "info" });
    }
  }, [addEvent, connection, endpoint, metricsBase, s2sBase, serviceProbeResults, viewport]);

  const copyRecoveryCommands = useCallback(async () => {
    if (!window.HomeServices) return;
    const readiness = currentTravelReadiness();
    const text = window.HomeServices.formatRecoveryCommands(readiness);
    try {
      await navigator.clipboard?.writeText?.(text);
      addEvent({ kind: "system", text: "travel recovery commands copied", tone: "ok" });
    } catch (e) {
      addEvent({ kind: "system", text: `travel recovery:\n${text.slice(0, 1800)}`, tone: "info" });
    }
  }, [addEvent, currentTravelReadiness]);

  const copyServiceUrls = useCallback(async () => {
    if (!window.HomeServices) return;
    const text = window.HomeServices.formatServiceUrls();
    try {
      await navigator.clipboard?.writeText?.(text);
      addEvent({ kind: "system", text: "service URL table copied", tone: "ok" });
    } catch (e) {
      addEvent({ kind: "system", text: `service URLs:\n${text}`, tone: "info" });
    }
  }, [addEvent]);

  /* Auto-reconnect on launch if we have stored credentials.
   * Sim Mode: skip — sim scenarios provide their own connection state
   * via the synthesis effect. */
  useEffect(() => {
    if (sim.active) return;
    if (connection === "reconnecting" && endpoint && token) {
      connectTo(endpoint, token);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* Sim Mode transitions — tear down on activate, reconnect on deactivate.
   *
   * ON ACTIVATE (sim → true):
   *   Close any open HA WebSocket so real state_changed events stop
   *   leaking into the mocked view. Voice WS is already blocked at
   *   construction site; s2s ref stop is no-op if not active.
   *
   * ON DEACTIVATE (sim → false):
   *   The user typed /simulation off. We need to actively re-open the
   *   HA WS so live mode works again — useEffect polling resumes via
   *   dependency-array reruns, but WebSockets need an explicit connect
   *   call. If creds are present, reconnect; otherwise hint the user. */
  const prevSimActiveRef = useRef(sim.active);
  useEffect(() => {
    const wasActive = prevSimActiveRef.current;
    const isActive = sim.active;
    prevSimActiveRef.current = isActive;
    if (wasActive === isActive) return; // no-op on first render

    if (isActive) {
      // sim → ON: tear down real connections
      try { haClientRef.current?.disconnect?.(); } catch (e) { /* ignore */ }
      try { s2sRunRef.current?.stop?.(); } catch (e) { /* ignore */ }
      // streamKey bump is handled by the camera frame remount via sim prop
    } else {
      // sim → OFF: re-establish HA connection if we have creds.
      // The polling useEffects already re-run because they depend on
      // sim.active; only the WS needs an explicit reconnect.
      if (endpoint && token) {
        addEvent({ kind: "system", text: "exiting simulation — reconnecting…", tone: "info" });
        connectTo(endpoint, token);
      } else {
        addEvent({
          kind: "system",
          text: "simulation off · type /connect <url> <token> to reconnect",
          tone: "info",
        });
        // Reset connection state so the FirstRun panel shows up again
        setConnection("offline");
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sim.active]);

  /* ── Metrics polling ──────────────────────────────────────────────── */
  useEffect(() => {
    if (sim.active) return undefined; // Sim Mode: fixtures injected directly
    if (apartmentNetworkPriority) return undefined;
    if (connection !== "online") return undefined;
    const base = metricsBase || metricsBaseFromEndpoint(endpoint);
    let cancelled = false;
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const requestOptions = {
      cache: "no-store",
      ...(controller ? { signal: controller.signal } : {}),
    };
    const tick = async () => {
      try {
        // cache: "no-store" — the WebView2 HTTP stack can otherwise
        // serve a cached body and the metrics would look frozen even
        // when the sidecar is returning fresh samples. The bridge
        // /healthz poll already does this; the metrics poll must too.
        const r = await tauriFetch(`${base}/metrics`, requestOptions);
        if (!r.ok) {
          if (!cancelled) {
            setSidecarOnline(false);
            setMetrics(CLEARED_METRICS);
            setMetricsHistory(emptyMetricsHistory());
            if (typeof window !== "undefined") window.__hav_metricsLatest = null;
          }
          return;
        }
        const m = await r.json();
        if (cancelled) return;
        setSidecarOnline(true);
        // Phase 1 bugfix: NVML reports 103 GB total on the user's RTX 6000
        // Blackwell (96 GB spec) — includes ECC/fabric overhead the driver
        // doesn't expose as user-allocatable. Clamp to the spec-sheet value
        // so the UI shows what the user expects. Known Blackwell sizes:
        //   RTX 6000  96 GB
        //   B100/B200 192 GB
        // If NVML reports 96..104, treat as 96. Same idea for 192..200.
        const KNOWN_VRAM_SPECS = [96, 192];
        setMetrics((prev) => {
          const hasMetric = (key) => Object.prototype.hasOwnProperty.call(m, key);
          const reportedMax = hasMetric("vram_total_gb") ? m.vram_total_gb : prev.vramMax;
          const specMax = typeof reportedMax === "number" ? KNOWN_VRAM_SPECS.find(
            (s) => reportedMax >= s && reportedMax <= s + 8
          ) ?? reportedMax : reportedMax;
          return {
            ...prev,
            model:   hasMetric("model") ? (m.model || null) : prev.model,
            ttft:    hasMetric("ttft_ms") ? m.ttft_ms : prev.ttft,
            tps:     hasMetric("tps") ? m.tps : prev.tps,
            gpu:     hasMetric("gpu_util_pct") ? m.gpu_util_pct : prev.gpu,
            vram:    hasMetric("vram_used_gb") ? m.vram_used_gb : prev.vram,
            vramMax: specMax,
            cpu:     hasMetric("cpu_pct") ? m.cpu_pct : prev.cpu,
            ram:     hasMetric("ram_used_gb") ? m.ram_used_gb : prev.ram,
            ramMax:  hasMetric("ram_total_gb") ? m.ram_total_gb : prev.ramMax,
            // F-19 (Addendum 27 P0): GPU temperature in °C from NVML via
            // the sidecar /metrics endpoint. null when sidecar hasn't
            // been patched OR NVML can't read temp (unsupported GPU).
            // Consumed by the rail's temp pill — render only when non-null.
            tempC:   hasMetric("gpu_temp_c") ? m.gpu_temp_c : prev.tempC,
          };
        });
        // Tray v3: push to rolling history rings (40 samples each).
        // Snapshot all 6 keys so sparklines have time-series for each.
        setMetricsHistory((h) => {
          const next = { ...h };
          const keys = ["gpu", "vram", "cpu", "ram", "ttft", "tps"];
          const src = {
            gpu: m.gpu_util_pct, vram: m.vram_used_gb, cpu: m.cpu_pct,
            ram: m.ram_used_gb, ttft: m.ttft_ms, tps: m.tps,
          };
          for (const k of keys) {
            const v = src[k];
            const arr = [...(h[k] || []), (typeof v === "number" ? v : null)];
            // v6: 200 samples × 750ms poll = ~2.5 min trend window for
            // each metric. Memory cost: 6 metrics × 200 × 8 bytes ≈ 10 KB.
            next[k] = arr.slice(-200);
          }
          return next;
        });
        // Lab tab (Addendum 10): timestamped sample for time-aligned chart.
        // Pushed to a rolling 600-cap ref so the lab chart can render
        // resource lines aligned to per-turn windows. Capture happens
        // regardless of active tab so the buffer fills in background.
        const reportedMaxLab = m.vram_total_gb ?? 0;
        const specMaxLab = [96, 192].find(
          (s) => reportedMaxLab >= s && reportedMaxLab <= s + 8
        ) ?? reportedMaxLab;
        const buildLabSample = (row, clientNow) => {
          const reportedMax = row?.vram_total_gb ?? reportedMaxLab;
          const specMax = [96, 192].find(
            (s) => reportedMax >= s && reportedMax <= s + 8
          ) ?? reportedMax;
          const tempCRaw = typeof row?.gpu_temp_c === "number"
            ? row.gpu_temp_c
            : (typeof m.gpu_temp_c === "number" ? m.gpu_temp_c : null);
          const ramTotal = row?.ram_total_gb ?? m.ram_total_gb ?? 0;
          const ramUsed = row?.ram_used_gb ?? m.ram_used_gb ?? 0;
          const ageMs = typeof row?.age_ms === "number" ? row.age_ms : null;
          return {
            t: ageMs != null ? clientNow - ageMs : clientNow,
            resourceSeq: row?.seq ?? null,
            gpuPct: ((row?.gpu_util_pct ?? m.gpu_util_pct) ?? 0) / 100,
            vramPct: specMax > 0 ? Math.min(1, ((row?.vram_used_gb ?? m.vram_used_gb) ?? 0) / specMax) : 0,
            vramUsedGb: (row?.vram_used_gb ?? m.vram_used_gb) ?? 0,
            vramTotalGb: specMax,
            cpuPct: ((row?.cpu_pct ?? m.cpu_pct) ?? 0) / 100,
            ramPct: ramTotal > 0 ? Math.min(1, ramUsed / ramTotal) : 0,
            ramUsedGb: ramUsed,
            ramTotalGb: ramTotal,
            tempC: tempCRaw,
            tempPct: tempCRaw != null ? Math.max(0, Math.min(1, tempCRaw / 100)) : null,
            tps: m.tps,
            ttftMs: m.ttft_ms,
          };
        };
        const clientNow = Date.now();
        const highResRows = Array.isArray(m.resource_samples) ? m.resource_samples : [];
        const labSamples = [];
        if (highResRows.length > 0 && typeof window !== "undefined") {
          const boot = m.resource_boot_id || "default";
          const prior = window.__hav_resourceSampleSeqSeen;
          if (!prior || prior.boot !== boot || !(prior.set instanceof Set)) {
            window.__hav_resourceSampleSeqSeen = { boot, set: new Set(), order: [] };
          }
          const seen = window.__hav_resourceSampleSeqSeen;
          for (const row of highResRows) {
            if (row?.seq == null) continue;
            const key = `${boot}:${row.seq}`;
            if (seen.set.has(key)) continue;
            seen.set.add(key);
            seen.order.push(key);
            labSamples.push(buildLabSample(row, clientNow));
          }
          while (seen.order.length > 1200) {
            const old = seen.order.shift();
            seen.set.delete(old);
          }
        } else {
          labSamples.push(buildLabSample(null, clientNow));
        }
        // Lab tab feature-detect: home-metrics-lab.jsx reads
        // window.__hav_metricsLatest.gpu_temp_c to decide whether to render
        // the 4th (TEMP) resource line. Falls back to 3 rows (gpu/cpu/ram)
        // when the sidecar hasn't been patched with NVML temperature.
        if (typeof window !== "undefined") window.__hav_metricsLatest = m;
        for (const labSample of labSamples) {
          labSamplesRef.current.push(labSample);
          try {
            const H = window.HomeMetricsLabHelpers;
            if (H && typeof H.attachSampleToRecentTurns === "function") {
              H.attachSampleToRecentTurns(labTurnsRef.current, labSample);
            }
          } catch (e) { /* swallow - never break the poll on a helper miss */ }
        }
        if (labSamplesRef.current.length > 1800) {
          labSamplesRef.current = labSamplesRef.current.slice(-1800);
        }
        // Addendum 32 Phase C fix (H3 — snapshot timing):
        // turn.samples is the IMMUTABLE snapshot taken at turn-creation
        // time. Samples arriving AFTER turn creation never got attached.
        // /lab-dump confirmed: `live_in_window_count: 15`,
        // `persisted_samples_count: 0` for fresh in-flight stub.
        // Fix: attachSampleToRecentTurns (helpers.js) appends the new
        // sample to any of the last 5 turns whose ±3s window contains
        // the sample's t. Pure-function helper; tested in run-lab-tests.js.
        // Trigger lab re-render only every 4 samples (~3s) to keep
        // SVG repaints out of the hot path.
        if (labSamples.length > 0) {
          setLabTick((t) => t + 1);
        }
      } catch (e) {
        if (!cancelled) {
          setSidecarOnline(false);
          setMetrics(CLEARED_METRICS);
          setMetricsHistory(emptyMetricsHistory());
          if (typeof window !== "undefined") window.__hav_metricsLatest = null;
        }
      }
    };
    tick();
    // Addendum 12 step 7: adaptive cadence. 250 ms during an active turn
    // (last trace fired within 3 s OR voice.state !== "inactive") so the
    // lab chart's per-stage anchors get real data; back to 750 ms when
    // idle to keep idle cost the same. The interval-id is recomputed
    // every second by the adapter timer below; when a new turn arrives
    // the next tick downshifts within ~1 s. Pure-function tested in
    // tools/run-lab-tests.js → "adaptive poll cadence" suite.
    let intervalMs = 750;
    let tHandle = setInterval(tick, intervalMs);
    const adapter = setInterval(() => {
      const H = window.HomeMetricsLabHelpers;
      if (!H) return;
      const latest = labTurnsRef.current[labTurnsRef.current.length - 1];
      const lastTurnEndedAt = latest ? latest.endedAt : 0;
      const nextMs = H.pickPollInterval({
        nowMs: Date.now(),
        lastTurnEndedAt: lastTurnEndedAt,
        voiceState: (window.__hav_voiceState || "inactive"),
      });
      if (nextMs !== intervalMs) {
        clearInterval(tHandle);
        intervalMs = nextMs;
        tHandle = setInterval(tick, intervalMs);
      }
    }, 1000);
    return () => {
      cancelled = true;
      controller?.abort();
      clearInterval(tHandle);
      clearInterval(adapter);
    };
  }, [connection, endpoint, metricsBase, sim.active, apartmentNetworkPriority]);

  /* ── HA conversation: send text via assist_pipeline/run ────────────── */
  const legacyChatOutput={addEvent,setEvents,setConversationId,conversationId};
  const sendToHA = useCallback(async (text, options = {}) => {
    const scoped=options.chat;
    const {addEvent,setEvents,setConversationId,conversationId}=scoped || legacyChatOutput;
    if(scoped && !scoped.isVisible())return scoped.fail();
    const echoUser = options.echoUser !== false;
    // Simulation Mode: no real HA pipeline available. Echo the message
    // back as a system note so the designer sees obvious feedback and
    // suggest the story scenarios for scripted demos.
    if (sim.active) {
      if (echoUser) addEvent({ kind: "user", text });
      addEvent({
        kind: "system",
        text: "[sim] live HA pipeline is mocked off. Try `/sim action-success`, `/sim action-failed`, or `/sim movie-mode` to see a scripted demo turn.",
        tone: "info",
      });
      return;
    }
    if (!haClientRef.current || connection !== "online") {
      if(scoped)return scoped.fail();
      addEvent({ kind: "system", text: "not connected", tone: "warn" });
      return;
    }

    // One UI turn key follows this request across pipeline progress,
    // intent-end, SSE, and conversation.finished. Source-specific IDs are
    // not stable across a tool-using turn, so the locally-created key is the
    // reliable identity used to upsert the one assistant bubble.
    const thinkingId = nextId();
    const turnKey = scoped?.job.key || `ha-turn:${thinkingId}`;

    // Local instant feedback for the user's typed message. The matching
    // SSE event (when the sidecar tees the chat completion) will dedupe
    // against this by content and only add the assistant + tool_calls.
    if (echoUser) addEvent({ kind: "user", text, turnKey });
    setEvents((prev) => [...prev, {
      id: thinkingId,
      kind: "thinking",
      time: fmtTime(),
      text: "calling assistant…",
      turnKey,
      streaming: true,
      awaitingReply: true,
    }]);

    // The legacy Lab debug history is shared across homes and persisted.
    if (!scoped) {
      // Addendum 29 Change 2: in-flight stub for the trace bar. Pushes a
      // placeholder LabTurn that the renderer shows as a pulsing band at
      // the right edge. When the real trace arrives via SSE/poll, the
      // grouping helper (Change 3) matches by user_text and merges into
      // this stub — the inFlight flag is cleared in processTrace. If the
      // request silently errors, evictStaleInFlight (60s sweep below)
      // cleans it up.
      const inFlightStub = {
        id: `inflight-${Date.now()}-${(text || "").slice(0, 16)}`,
        transcript: text,
        assistant_text: "",
        startedAt: Date.now(),
        endedAt: Date.now(),
        totalMs: 0,
        stages: [],
        samples: [],
        sidecar_ids: [],
        pending_tools: [],
        inFlight: true,
        cold: false, slow: false, crit: false,
      };
      // Addendum 32 Phase C follow-up: back-fill samples from the buffer
      // that ALREADY landed in this stub's ±3s window. The poll's
      // attachSampleToRecentTurns only catches FUTURE samples; pre-existing
      // ones (typically 3-6 samples from the last few seconds before the
      // user typed) would otherwise be lost. /lab-dump showed 30 samples
      // in window but only 11 attached — this closes that gap.
      {
        const stubStart = inFlightStub.startedAt;
        const stubEnd = inFlightStub.endedAt;
        const bufSamples = labSamplesRef.current || [];
        for (let i = 0; i < bufSamples.length; i++) {
          const s = bufSamples[i];
          if (typeof s.t !== "number") continue;
          if (s.t < stubStart - 3000) continue;
          if (s.t > stubEnd + 3000) continue;
          inFlightStub.samples.push(s);
        }
        // Per-turn cap (same as the helper)
        if (inFlightStub.samples.length > 50) {
          inFlightStub.samples = inFlightStub.samples.slice(-50);
        }
      }
      labTurnsRef.current.push(inFlightStub);
      setLabTick((t) => t + 1);
      if (typeof window !== "undefined") {
        window.__INFLIGHT_LAST_STUB = inFlightStub;
      }
    }

    const t0 = performance.now();
    // Per-turn state: which tools the LLM called this turn, and the id of
    // the live streaming bubble (so intent-end can lock it). Both live in
    // closure variables, not refs, because they reset every turn.
    const turnToolCalls = [];
    let streamingBubbleId = null;
    let pipelineRunId = null;
    const finalizeStreamingBubble = () => {
      const id = streamingBubbleId;
      if (!id) return false;
      streamingBubbleId = null;
      streamingIds.current.delete(id);
      setEvents((prev) => prev.map((e) =>
        e.id === id ? { ...e, text: normalizeChatEventText(e.text || ""), streaming: false } : e));
      return true;
    };

    const onEvent = (haEvent) => {
      if (!haEvent || !haEvent.type) return;
      if(scoped) {
        if(!scoped.valid())return;
        if(haEvent.type!=='error')scoped.land();
        else {scoped.fail();return;}
        if(haEvent.type==='intent-progress' && extractIntentProgress(haEvent)?.textDelta)scoped.partial();
      }
      console.log("[ha event]", haEvent.type, haEvent.data);

      // ── Streaming partials (Phase 0.5+ progressive reveal) ─────────────
      // HA 2026.5.1's extended_openai_conversation emits chat_log_delta as
      // separate events: one role marker (no content), then content-only
      // deltas, then optionally a tool_calls delta. extractIntentProgress
      // (home-ha.jsx:478) parses each shape and returns either {textDelta}
      // or {toolCalls} — never both. Tool *arguments* arrive ~600ms in,
      // before any answer text streams; tool *results* never appear in any
      // event (see Phase A findings in the plan), which is why we fetch
      // /reason/latest after intent-end for the perception card.
      if (haEvent.type === "intent-progress") {
        const prog = (typeof extractIntentProgress === "function")
          ? extractIntentProgress(haEvent) : null;
        if (!prog) return;

        if (prog.toolCalls && prog.toolCalls.length) {
          // Tool calls can arrive after a short assistant preamble such as
          // "I'll check...". Close that pre-tool bubble before inserting the
          // system/tool beat; otherwise it remains streaming behind the final
          // answer and the input row stays stuck on STOP.
          finalizeStreamingBubble();
          for (const tc of prog.toolCalls) {
            turnToolCalls.push(tc);
            // Small "looking…" beat so the user sees the LLM commit to a
            // tool ~600ms in. describe_camera carries an explicit camera
            // in args; look auto-routes (camera not in args).
            const friendly = tc.name === "look" ? "looking"
              : tc.name === "describe_camera" ? "looking quickly"
              : tc.name === "refresh_perception" ? "looking freshly"
              : tc.name === "grounded_look" ? "looking closely"
              : tc.name === "look_zoom" ? "looking closer"
              : tc.name;
            const camHint = (tc.args && (tc.args.camera || tc.args.room))
              ? ` (${tc.args.camera || tc.args.room})` : "";
            addEvent({ kind: "system", tone: "info",
                       text: `${friendly}${camHint}…` });
            const step = `${friendly}${camHint}`;
            setEvents((prev) => prev.map((e) => e.id === thinkingId && !e.progressStep
              ? { ...e, progressStep: step, text: `working · ${step}…` } : e));
          }
          return;
        }

        if (prog.textDelta) {
          setEvents((prev) => {
            const last = prev[prev.length - 1];
            if (last && last.kind === "home" && last.streaming && last.id === streamingBubbleId) {
              // HA usually sends deltas, but some provider/tool paths emit
              // accumulated snapshots. Merge defensively so snapshots don't
              // render as "answer answer" when appended like deltas.
              return [...prev.slice(0, -1),
                      { ...last, text: mergeStreamingText(last.text, prog.textDelta) }];
            }
            // First content delta of the turn — replace the thinking stub.
            const next = prev.filter((e) => e.id !== thinkingId);
            if (streamingBubbleId) {
              const previousId = streamingBubbleId;
              streamingBubbleId = null;
              streamingIds.current.delete(previousId);
              for (let i = 0; i < next.length; i++) {
                if (next[i].id === previousId) {
                  next[i] = {
                    ...next[i],
                    text: normalizeChatEventText(next[i].text || ""),
                    streaming: false,
                  };
                  break;
                }
              }
            }
            const newId = nextId();
            streamingBubbleId = newId;
            streamingIds.current.add(newId);
            return [...next, {
              id: newId, kind: "home", time: fmtTime(),
              text: normalizeChatEventText(prog.textDelta), streaming: true,
              turnKey, runId: pipelineRunId,
            }];
          });
          return;
        }
      }

      if (haEvent.type === "intent-end") {
        const { convId, speech } = extractIntentEnd(haEvent);
        if (convId && cameraEndpointRef.current === endpoint) setConversationId(convId);
        const speechText = normalizeChatEventText(speech || "");
        if (speechText) {
          const activeStreamingId = streamingBubbleId;
          streamingBubbleId = null;
          if (activeStreamingId) streamingIds.current.delete(activeStreamingId);
          setEvents((prev) => {
            const withoutThinking = prev.filter((e) => e.id !== thinkingId);
            return upsertAssistantTurnEvent(withoutThinking, {
              id: nextId(),
              kind: "home",
              time: fmtTime(),
              text: speechText,
              convId,
              turnKey,
              runId: pipelineRunId,
              streaming: false,...(scoped?{thoughtMs:scoped.job.thoughtMs,replyPhase:'done'}:{}),
            });
          });
        } else {
          // Lock the streaming bubble (if one exists) so the trailing stop-
          // button / visual cue settles.
          finalizeStreamingBubble();
        }
        // Surface a perception card per vision tool the LLM called this
        // turn. Tool results are NEVER in HA events, so we hit the
        // sidecar's ring-buffer endpoints (/reason/latest, /describe/latest)
        // as a side-channel. Each tool gets a separate fetch — the LLM may
        // call look only, describe_camera/refresh_perception only, or both. The text format
        // uses "<camera>: <answer>" so PerceptionContent's room-extractor
        // (home-events.jsx:423) parses the room out and labels the card.
        const visionTools = turnToolCalls.filter((t) =>
          t.name === "look" || t.name === "look_zoom" ||
          t.name === "describe_camera" || t.name === "refresh_perception" ||
          t.name === "grounded_look");
        if (visionTools.length) {
          try {
            const base = metricsBase || metricsBaseFromEndpoint(endpoint);
            if (base) {
              // Browser result retrieval uses a dedicated authenticated,
              // read-only gateway route. Tauri falls back to its direct
              // vision base because the native shell has no web gateway.
              const visionOrigin = groundedVisionBaseFromEndpoint(base, endpoint);
              const tauriFetch = window.tauriFetch || fetch;
              const seen = new Set();
              for (const tc of visionTools) {
                const isDescribe = tc.name === "describe_camera" || tc.name === "refresh_perception";
                const resultFamily = isDescribe ? "describe" : "grounded-reason";
                if (seen.has(resultFamily)) continue;
                seen.add(resultFamily);
                const latestPath = isDescribe ? "/describe/latest" : "/reason/latest";
                const requestedRoom = String(tc.args?.room || tc.args?.camera || "camera")
                  .replace(/[^a-z0-9_ -]/gi, "_");
                const addUnavailableArtifact = () => addEvent({
                  kind: "perception",
                  text: `${requestedRoom}: image could not be loaded`,
                  imageMode: isDescribe ? undefined : "annotated",
                  imageUnavailable: true,
                  turnKey,
                });
                tauriFetch(visionOrigin + latestPath, { cache: "no-store" })
                  .then((r) => r.ok ? r.json() : null)
                  .then((data) => {
                    if (!data) {
                      addUnavailableArtifact();
                      return;
                    }
                    let snapshotUrl = null;
                    let cardText = "";
                    const cam = (data.camera || "").replace(/[^a-z_]/gi, "_");
                    if (requestedRoom !== "camera" && cam && cam !== requestedRoom) {
                      console.warn(`[perception] ignored mismatched ${resultFamily} artifact`, {
                        requestedRoom,
                        resultCamera: cam,
                      });
                      addUnavailableArtifact();
                      return;
                    }
                    if (isDescribe) {
                      const desc = data.description || "(no description)";
                      if (data.snapshot_url) {
                        snapshotUrl = groundedVisionMediaUrlFromEndpoint(data.snapshot_url, base, endpoint) + "?cb=" + Date.now();
                      }
                      cardText = `${cam}: ${desc}`;
                    } else {
                      if (data.annotated_url) {
                        snapshotUrl = groundedVisionMediaUrlFromEndpoint(data.annotated_url, base, endpoint) + "?cb=" + Date.now();
                      } else if (data.detail_url) {
                        snapshotUrl = groundedVisionMediaUrlFromEndpoint(data.detail_url, base, endpoint) + "?cb=" + Date.now();
                      } else if (data.snapshot_url) {
                        snapshotUrl = groundedVisionMediaUrlFromEndpoint(data.snapshot_url, base, endpoint) + "?cb=" + Date.now();
                      }
                      cardText = `${cam}: ${data.answer || "(grounded look)"}`;
                    }
                    addEvent({
                      kind: "perception",
                      text: cardText,
                      snapshotUrl,
                      imageMode: isDescribe ? undefined : "annotated",
                      imageUnavailable: !snapshotUrl,
                      turnKey,
                    });
                  })
                  .catch((err) => {
                    console.error(`[perception] ${tc.name} fetch err`, err);
                    addUnavailableArtifact();
                  });
              }
            } else {
              addEvent({
                kind: "perception",
                text: "camera: image could not be loaded",
                imageMode: "annotated",
                imageUnavailable: true,
                turnKey,
              });
            }
          } catch (e) {
            console.error("[perception] outer", e);
          }
        }
        return;
      }
      if (haEvent.type === "error") {
        const msg = haEvent.data?.message || "pipeline error";
        addEvent({ kind: "system", text: msg, tone: "error" });
      }
    };

    const pipelineText = muteState?.muted
      ? `just this once, ${text}`
      : text;
    if (muteState?.muted) {
      addEvent({
        kind: "system",
        text: "muted · running typed command once; voice stays quiet",
        tone: "info",
      });
    }
    const run = haClientRef.current.runPipeline({
      text: pipelineText,
      conversationId,
      onEvent,
    });
    if(scoped){
      if(!run?.done){await Promise.resolve(run).catch(()=>{});scoped.fail();return;}
      scoped.setCancel(()=>run.cancel?.());
    }
    pipelineRunId = run?.id !== null && run?.id !== undefined && String(run.id).trim()
      ? String(run.id)
      : null;
    if(!scoped)activeRunRef.current = run;

    try {
      const { elapsedMs } = await run.done;
      setMetrics((prev) => ({ ...prev, e2e: Math.round(elapsedMs) }));
    } catch (e) {
      if(scoped){scoped.fail();return;}
      addEvent({ kind: "system", text: e?.message || "pipeline failed", tone: "error" });
    } finally {
      // Defensive: if streaming never started (thinking stub never replaced
      // by a streaming bubble), the existing filter removes the stub. If it
      // did start but HA never emitted intent-end, settle that bubble too so
      // the STOP affordance never remains wedged after run.done resolves.
      const runStillActive = activeRunRef.current?.id === run.id;
      const pendingStreamingId = streamingBubbleId;
      const staleStreamingIds = runStillActive ? new Set(streamingIds.current) : new Set();
      if (pendingStreamingId) {
        streamingBubbleId = null;
        streamingIds.current.delete(pendingStreamingId);
      }
      if (runStillActive) streamingIds.current.clear();
      setEvents((prev) => prev
        .filter((e) => e.id !== thinkingId)
        .map((e) => (
          (pendingStreamingId && e.id === pendingStreamingId)
          || staleStreamingIds.has(e.id)
          || (!scoped && e.streaming)
        )
          ? { ...e, text: normalizeChatEventText(e.text || ""), streaming: false }
          : e));
      if (runStillActive) activeRunRef.current = null;
    }
  }, [connection, conversationId, addEvent, metricsBase, endpoint, muteState?.muted]);

  /* ── Stop / cancel an in-flight run ────────────────────────────────── */
  const stopStreaming = useCallback(() => {
    if (activeRunRef.current) {
      activeRunRef.current.cancel?.();
      activeRunRef.current = null;
    }
    timers.current.forEach(clearTimeout);
    timers.current = [];
    streamingIds.current.forEach((id) => {
      setEvents((prev) => prev.map((e) => e.id === id ? { ...e, streaming: false, stopped: true } : e));
    });
    streamingIds.current.clear();
    setEvents((prev) => {
      const stub = prev.find((e) => e.kind === "thinking" && e.awaitingReply);
      if (!stub) return prev;
      return [...prev.filter((e) => e !== stub), { id: nextId(), kind: "system", tone: "info", time: fmtTime(),
        turnKey: stub.turnKey, text: stub.progressStep
          ? `Stopped after ${stub.progressStep} started; no reply will be shown.`
          : "Stopped before Home reported any tool step." }];
    });
  }, []);

  /* ── Confirm / cancel a pending-confirm action ────────────────────── */
  // Latest events array for id→event lookups inside stable callbacks.
  // confirmAction must keep a stable identity (action cards receive it as
  // onConfirmAction), so it reads this ref instead of depending on `events`.
  const eventsSnapshotRef = useRef(events);
  useEffect(() => { eventsSnapshotRef.current = events; }, [events]);
  // One-shot restore buffer for the guarded conversation clear: holds the
  // wiped events array until /undo-clear consumes it (session-local only).
  const clearedEventsRef = useRef(null);
  const confirmAction = useCallback((id) => {
    const scoped=scopedConversationRef.current;
    const ev = (scoped?.events || eventsSnapshotRef.current)?.find?.((e) => e.id === id);
    if (ev?.service === "home.clear_conversation") {
      if(scoped) {
        scoped.clear();
        window.HomePersonalMemory?.reset();window.HomeLightingControl?.reset();window.HomeCameraQuery?.reset({privateData:true});
        scoped.addEvent({kind:'system',tone:'ok',text:'Conversation cleared. Type /undo-clear to restore it in this session.'});
        return;
      }
      // Phase 7 destructive guard: the armed clear card was confirmed —
      // perform the wipe that Ctrl+L / /clear used to run instantly.
      stopStreaming();
      window.HomePersonalMemory?.reset(); window.HomeLightingControl?.reset();
      window.HomeCameraQuery?.reset({privateData:true});
      clearedEventsRef.current = eventsSnapshotRef.current.filter(
        (e) => !(e.kind === "action" && e.service === "home.clear_conversation")
      ).map(e => e.privateCameraContext ? {...e,snapshotUrl:undefined,imageUnavailable:true,imageNoLongerRetained:true} : e);
      setEvents([]);
      setConversationId(null);
      // A confirmed clear is a fresh start — reset the persisted flag so
      // onboarding teaches again next launch (parity with the old /clear).
      saveOnboarding({ seenHelpHint: false });
      addEvent({ kind: "system", tone: "ok",
        text: "conversation cleared — type /undo-clear within this session to restore" });
      return;
    }
    // For Phase 1 the HA agent doesn't gate destructive ops yet, so this
    // just flips the status as if HA acknowledged it. Real wiring is Phase 2.
    setEvents((prev) => prev.map((e) => e.id === id ? { ...e, status: "pending" } : e));
    const t = setTimeout(() => {
      setEvents((prev) => prev.map((e) => e.id === id ? { ...e, status: "success", latency: "84ms" } : e));
    }, 700);
    timers.current.push(t);
  }, [addEvent, stopStreaming]);
  const cancelAction = useCallback((id) => {
    (scopedConversationRef.current?.setEvents || setEvents)((prev) => prev.map((e) => e.id === id ? { ...e, status: "cancelled" } : e));
  }, []);
  // Phase 7 destructive guard: Ctrl+L and /clear both arm this card instead
  // of wiping directly. confirmAction's home.clear_conversation branch does
  // the wipe; cancelAction / Escape dismisses the card with nothing lost.
  const requestClearConfirm = useCallback((context) => {
    const scoped=context?.addEvent?context:scopedConversationRef.current;
    (scoped?.addEvent || addEvent)({
      kind: "action",
      title: "clear conversation",
      service: "home.clear_conversation",
      status: "pending-confirm",
      attrs: {},
    });
  }, [addEvent]);

  // Master plan F.1: undo a successful action by firing its inverse
  // service against the original target.
  //
  // Phase 1 bugfix: multi-target actions store the literal label
  // "18 targets" in `target` and the actual entity_ids in `attrs.targets`.
  // The old code only checked `target.startsWith("area.")` etc. and
  // `attrs.entity_id` (singular), so undo on "all lights off" sent NO
  // selector and HA rejected with:
  //   "must contain at least one of entity_id, device_id, area_id, ..."
  // New precedence: attrs.targets[] (array) > attrs.entity_id (str|arr)
  //   > target "area.X" > target "entity.X".
  const undoAction = useCallback(async ({ id, originalService, inverseService, target, attrs }) => {
    const addNotice=scopedConversationRef.current?.addEvent || addEvent;
    const [domain, service] = inverseService.split(".");
    const serviceData = {};
    const callTarget = {};
    if (Array.isArray(attrs?.targets) && attrs.targets.length > 0) {
      // Multi-target case — the entity_ids that fired originally
      callTarget.entity_id = attrs.targets;
    } else if (attrs?.entity_id) {
      // Single or pre-arrayed entity_id stored in attrs
      callTarget.entity_id = attrs.entity_id;
    } else if (target?.startsWith?.("area.")) {
      callTarget.area_id = target.slice(5);
    } else if (target?.startsWith?.("entity.")) {
      callTarget.entity_id = target.slice(7);
    }
    if (!callTarget.entity_id && !callTarget.area_id) {
      const msg = `↺ undo unsupported — no resolvable target (target=${JSON.stringify(target)})`;
      console.warn("[undo]", msg);
      addNotice({ kind: "system", text: msg, tone: "error" });
      throw new Error("no resolvable target");
    }
    try {
      // A saved action has no qualified home/originating-connection binding.
      // This refusal does not infer authority from today's client or viewport.
      await window.HomeApartmentData?.refuseChatServiceEnvelope?.({
        type: "call_service",
        domain,
        service,
        service_data: serviceData,
        target: callTarget,
      });
      // A missing or unexpectedly returning guard never becomes a raw fallback
      // or a successful Undo claim. Admitting an origin needs separate work.
      throw new Error("Chat action controls are unavailable because this card's originating connection is unverified; no command was sent");
    } catch (e) {
      addNotice({
        kind: "system",
        text: `↺ undo failed — ${e.message || e}`,
        tone: "error",
      });
      throw e;
    }
  }, [addEvent, sim.active]);

  /* ── Inline control cards (light / media) ─────────────────────────────
   * onControlAction is the physical request boundary for Chat cards.
   * STABLE useCallback (render-stability discipline — the cards
   * key effects off it; an unstable ref would churn their debounce/reconcile
   * timers, the class of bug that hung the boot sequence). `target` is the
   * explicit HA target object the card built for THIS control — a group
   * target for transport, a single-entity target for per-zone volume /
   * Onkyo routing. In sim mode the card routes to SimControlStore itself
   * and never calls this. */
  const onControlAction = useCallback(async ({ domain, service, service_data, target }) => {
    if (!target || (!target.entity_id && !target.area_id && !target.device_id)) {
      throw new Error("no resolvable target");
    }
    await window.HomeApartmentData?.refuseChatServiceEnvelope?.({
      type: "call_service",
      domain, service,
      service_data: service_data || {},
      target,
    });
    throw new Error("Chat action controls are unavailable because this card's originating connection is unverified; no command was sent");
  }, []);

  /* Drives time-based control-card expiry. Only ticks while a controllable
   * card is in the feed; otherwise idle. (During an active conversation,
   * events change anyway → re-render → expiry re-derived; the ticker only
   * matters for idle stretches.) */
  const [_lifecycleTick, setLifecycleTick] = useState(0);
  useEffect(() => {
    const hasControlCards = visibleChatEvents.some((e) => e.kind === "action" && e.controllable);
    if (!hasControlCards) return undefined;
    const iv = setInterval(() => setLifecycleTick((t) => t + 1), 60000);
    return () => clearInterval(iv);
  }, [visibleChatEvents]);

  /* Per-event lifecycle map for control cards — memoized so its identity is
   * stable between renders (render-stability discipline). */
  const controlLifecycles = useMemo(
    () => (window.deriveControlLifecycles ? window.deriveControlLifecycles(visibleChatEvents) : new Map()),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [visibleChatEvents, _lifecycleTick],
  );

  /* Expose the HA base URL so control cards can build album-art URLs from
   * HA's relative (signed) entity_picture paths. */
  useEffect(() => { window.__hav_haEndpoint = endpoint || ""; }, [endpoint]);

  /* ── Scripted demo player (for /demo) ──────────────────────────────── */
  const playScript = useCallback((scoped) => {
    const update=scoped?.setEvents || setEvents;
    const streams=scoped ? new Set() : streamingIds.current;
    const pending=new Set();
    let finish;
    const completion=scoped && new Promise(resolve=>{finish=resolve;});
    if (scoped) {
      scoped.addEvent({kind:"system",tone:"info",text:"Demo conversation"});
      scoped.setCancel(()=>{
        for(const timer of pending)clearTimeout(timer);
        pending.clear();streams.clear();finish();
      });
    } else {
      timers.current.forEach(clearTimeout);
      timers.current = [];
    }
    function schedule(fn, delay) {
      const timer=setTimeout(()=>{
        pending.delete(timer);
        fn();
        if(!pending.size)finish?.();
      },delay);
      pending.add(timer);
      if(!scoped)timers.current.push(timer);
    }
    function stream(text) {
      const id=nextId();
      streams.add(id);
      update(prev=>[...prev,{id,kind:"home",time:fmtTime(),text:"",streaming:true}]);
      let length=0;
      function tick() {
        if(!streams.has(id))return;
        length++;
        const value=text.slice(0,length),streaming=length<text.length;
        update(prev=>prev.map(e=>e.id===id?{...e,text:value,streaming}:e));
        if(streaming)schedule(tick,18+Math.random()*12);
        else streams.delete(id);
      }
      schedule(tick,18);
    }
    let accDt = 0;
    SCRIPT.forEach((step) => {
      accDt += step.dt;
      schedule(() => {
        const ev = step.event;
        if (ev.kind === "home") { stream(ev.stream); return; }
        const id = scoped ? nextId() : ev.id || nextId();
        update((prev) => [...prev, { time: fmtTime(), ...ev, id }]);
        if (step.becomes) {
          schedule(() => {
            update((prev) => prev.map((e) => e.id === id ? { ...e, ...step.becomes } : e));
          }, step.becomesAfter || 1000);
        }
      }, accDt);
    });
    return completion;
  }, []);

  /* ── Slash command parser ─────────────────────────────────────────── */
  const legacyCommandOutput={addEvent,setEvents,sendToHA,requestClearConfirm,events};
  const handleCommand = useCallback((raw, output=legacyCommandOutput) => {
    const {addEvent,setEvents,sendToHA,requestClearConfirm,events}=output;
    const scoped=output.session ? output : null;
    // Trim AGAIN after stripping the leading slash so "/ find office"
    // (with a space the user accidentally typed) becomes "find office"
    // not " find office" → empty cmd.
    const [cmd, ...rest] = raw.trim().slice(1).trim().split(/\s+/);
    const arg = rest.join(" ");
    if (["voice", "voices", "s2s"].includes(cmd) && window.homeVoiceEnabled?.() !== true) {
      addEvent({ kind: "system", text: "Voice is disabled. Typed chat and lighting controls are available.", tone: "info" });
      return true;
    }
    if (window.HomeServe?.active && (["connect", "endpoint", "forget-ha", "token", "metrics", "profile", "service", "stack-token"].includes(cmd)
        || (cmd === "s2s" && arg && !arg.startsWith("voice ")))) {
      addEvent({ kind: "system", text: "Connections for this Home are managed on the server.", tone: "info" });
      return true;
    }
    switch (cmd) {
      case "connect":
      case "endpoint":
        if (window.IS_TAURI) {
          addEvent({ kind: "system", text: "desktop bearer commands are disabled · use /agent", tone: "warn" });
          return true;
        }
        if (arg) {
          const parts = arg.split(/\s+/);
          const url = parts[0];
          const tok = parts.slice(1).join(" ") || token;
          if (tok) connectTo(url, tok);
          else addEvent({ kind: "system", text: "missing token — use /token <token> first or paste both: /connect <url> <token>", tone: "warn" });
        } else {
          addEvent({ kind: "system", text: `usage: /${cmd} <url> [<token>]`, tone: "info" });
        }
        return true;
      case "forget-ha":
        if (window.IS_TAURI) return true;
        try { window.HomeSecurity?.saveHaLogin?.(window.localStorage, "", "", false); } catch (_) {}
        haClientRef.current?.disconnect();
        setToken(""); setConnection("disconnected");
        addEvent({kind:"system",text:"Saved HA login forgotten on this browser.",tone:"info"});
        return true;
      case "token":
        if (window.IS_TAURI) {
          setToken("");
          addEvent({ kind: "system", text: "desktop bearer commands are disabled · use /agent", tone: "warn" });
          return true;
        }
        if (arg) { setToken(arg); addEvent({ kind: "system", text: "token updated", tone: "ok" }); }
        else addEvent({ kind: "system", text: "usage: /token <ha long-lived access token>", tone: "info" });
        return true;
      case "agent":
        void openAgentSurface();
        return true;
      case "stack-token":
      case "stacktoken":
        addEvent({
          kind: "system",
          text: "browser stack tokens are disabled; use the authenticated admin BFF",
          tone: "warn",
        });
        return true;
      case "mute": {
        // /mute              -> set explicit boolean (manual mute)
        // /mute 2h | 30m     -> set timer
        // /mute movie        -> turn on input_boolean.homeai_movie (composite kicks in)
        const a = arg.trim();
        const client = haClientRef.current;
        if (!client) { addEvent({ kind: "system", text: "not connected to HA", tone: "warn" }); return true; }
        const dur = a.match(/^(\d+)\s*(h|hour|hours|m|min|minute|minutes)\b/i);
        if (dur) {
          const n = Number(dur[1]);
          const mins = n * (/^h/i.test(dur[2]) ? 60 : 1);
          const until = new Date(Date.now() + mins * 60000)
            .toISOString().replace(/\.\d+Z$/, "");
          client.callService("input_datetime", "set_datetime", {
            entity_id: "input_datetime.jarvis_mute_until", datetime: until,
          }).catch((e) => addEvent({ kind: "system", text: `mute timer set failed: ${e?.message}`, tone: "error" }));
          addEvent({ kind: "system", text: `muted for ${mins} min · auto-resumes`, tone: "ok" });
        } else if (/^movie/i.test(a)) {
          client.callService("input_boolean", "turn_on", { entity_id: "input_boolean.homeai_movie" })
            .catch((e) => addEvent({ kind: "system", text: `movie mode failed: ${e?.message}`, tone: "error" }));
          addEvent({ kind: "system", text: "movie mode on · Jarvis quiet until movie ends", tone: "ok" });
        } else {
          client.callService("input_boolean", "turn_on", { entity_id: "input_boolean.jarvis_muted_explicit" })
            .catch((e) => addEvent({ kind: "system", text: `mute failed: ${e?.message}`, tone: "error" }));
          client.callService("input_text", "set_value", {
            entity_id: "input_text.jarvis_mute_reason", value: "typed command",
          }).catch(() => {});
          addEvent({ kind: "system", text: "muted · say 'Hey Jarvis, wake up' or /unmute to resume", tone: "ok" });
        }
        return true;
      }
      case "unmute": {
        const client = haClientRef.current;
        if (!client) { addEvent({ kind: "system", text: "not connected to HA", tone: "warn" }); return true; }
        client.callService("input_boolean", "turn_off", { entity_id: "input_boolean.jarvis_muted_explicit" })
          .catch((e) => addEvent({ kind: "system", text: `unmute failed: ${e?.message}`, tone: "error" }));
        client.callService("input_datetime", "set_datetime", {
          entity_id: "input_datetime.jarvis_mute_until", datetime: "2000-01-01T00:00:00",
        }).catch(() => {});
        addEvent({ kind: "system", text: "unmuted · movie_mode + TV-active auto-signals still apply", tone: "ok" });
        return true;
      }
      case "model":
        if (arg) { setModel(arg); addEvent({ kind: "system", text: `model · ${arg}`, tone: "ok" }); }
        else addEvent({ kind: "system", text: "usage: /model <name>", tone: "info" });
        return true;
      case "metrics":
        if (arg) {
          try { window.HomeServices?.setOverride?.("metrics", arg); } catch {}
          syncServiceStateFromResolver();
          setMetricsBase(arg);
          addEvent({ kind: "system", text: `metrics base · ${arg}`, tone: "ok" });
        }
        else addEvent({ kind: "system", text: `metrics base · ${metricsBase || metricsBaseFromEndpoint(endpoint)}`, tone: "info" });
        return true;
      case "profile": {
        const sub = arg.trim().toLowerCase();
        if (!window.HomeServices) {
          addEvent({ kind: "system", text: "service profiles are not available in this runtime", tone: "warn" });
          return true;
        }
        if (!sub || sub === "status") {
          const profile = window.HomeServices.getProfile();
          const services = window.HomeServices.getAll();
          const lines = [
            `profile · ${profile.label}`,
            `  ha: ${services.ha}`,
            `  metrics: ${services.metrics}`,
            `  s2s: ${services.s2s}`,
            `  frigate: ${services.frigate}`,
          ];
          addEvent({ kind: "system", text: lines.join("\n"), tone: "info" });
          return true;
        }
        if (sub === "lan" || sub === "home-lan") {
          applyServiceProfile("home-lan");
          return true;
        }
        if (sub === "tailscale" || sub === "tail" || sub === "remote") {
          applyServiceProfile("tailscale");
          return true;
        }
        if (sub === "custom") {
          applyServiceProfile("custom");
          setRemotePanelOpen(true);
          return true;
        }
        addEvent({ kind: "system", text: "usage: /profile status|lan|tailscale|custom", tone: "info" });
        return true;
      }
      case "remote": {
        const sub = arg.trim().toLowerCase();
        if (!sub || sub === "check" || sub === "status") {
          runRemoteCheck(true);
        } else {
          addEvent({ kind: "system", text: "usage: /remote check", tone: "info" });
        }
        return true;
      }
      case "travel": {
        const sub = arg.trim().toLowerCase();
        if (!window.HomeServices) {
          addEvent({ kind: "system", text: "travel readiness is not available in this runtime", tone: "warn" });
          return true;
        }
        if (!sub || sub === "check") {
          runTravelCheck();
          return true;
        }
        if (sub === "status") {
          const readiness = currentTravelReadiness();
          setServiceReadiness(readiness);
          announceTravelReadiness(readiness);
          return true;
        }
        if (sub === "recovery") {
          copyRecoveryCommands();
          return true;
        }
        if (sub === "bundle" || sub === "debug") {
          copyTravelBundle();
          return true;
        }
        addEvent({ kind: "system", text: "usage: /travel check|status|recovery|bundle", tone: "info" });
        return true;
      }
      case "s2s": {
        // Configure the s2s bridge URL/token/voice. The voice-mode
        // on/off toggle moved to a dedicated Voice button in the
        // InputRow (May 2026) — `/s2s on|off` no longer works.
        //   /s2s                       → show current state
        //   /s2s token <hex>           → set BRIDGE_TOKEN for WS auth
        //   /s2s voice <name>          → set voice prompt (e.g. NATM2.pt)
        //   /s2s <url>                 → set the bridge URL
        const parts = arg.trim().split(/\s+/);
        const sub = parts[0] || "";
        if (!sub) {
          const url = s2sBase || s2sBaseFromEndpoint(endpoint);
          addEvent({ kind: "system",
            text: `s2s · ${url} · voice=${s2sVoice || "default"} · token=${s2sToken ? "<set>" : "<unset>"} · (tap the mic icon to enter voice mode)`,
            tone: "info" });
          return true;
        }
        if (sub === "on" || sub === "off") {
          addEvent({ kind: "system",
            text: "voice mode is now triggered by tapping the mic icon. `/s2s on|off` is retired.",
            tone: "warn" });
          return true;
        }
        if (sub === "token") {
          const t = parts.slice(1).join(" ");
          if (t) {
            setS2sToken(t);
            addEvent({ kind: "system", text: "s2s token updated", tone: "ok" });
          } else {
            addEvent({ kind: "system", text: "usage: /s2s token <hex>", tone: "info" });
          }
          return true;
        }
        if (sub === "voice") {
          const v = parts.slice(1).join(" ");
          if (v) {
            setS2sVoice(v);
            addEvent({ kind: "system", text: `s2s voice · ${v}`, tone: "ok" });
          } else {
            addEvent({ kind: "system", text: `s2s voice · ${s2sVoice || "(default — NATM2.pt)"}`, tone: "info" });
          }
          return true;
        }
        // Anything else → treat as a URL.
        try { window.HomeServices?.setOverride?.("s2s", sub); } catch {}
        syncServiceStateFromResolver();
        setS2sBase(sub);
        addEvent({ kind: "system", text: `s2s bridge · ${sub}`, tone: "ok" });
        return true;
      }
      case "lab-dump": {
        // Addendum 32 Phase A: evidence-gathering for the
        // "resource lines flatten to synthetic baselines" bug.
        // Emits a structured snapshot of labSamplesRef +
        // labTurnsRef + last-anchor stats. User pastes the
        // resulting chat-system event back so we can diagnose
        // against the H1-H9 hypothesis table.
        const samples = labSamplesRef.current || [];
        const turns = labTurnsRef.current || [];
        const anchorStats = (typeof window !== "undefined" && window.__hav_lastAnchorStats) || {};
        const valueSummary = (() => {
          if (samples.length === 0) return null;
          const metrics = ["gpu", "cpu", "ram", "temp"];
          const out = {};
          for (const m of metrics) {
            const key = `${m}Pct`;
            const vals = samples.map((s) => s[key]).filter((v) => typeof v === "number" && !isNaN(v));
            if (vals.length === 0) { out[m] = null; continue; }
            let mn = vals[0], mx = vals[0], sum = 0;
            for (let i = 0; i < vals.length; i++) {
              if (vals[i] < mn) mn = vals[i];
              if (vals[i] > mx) mx = vals[i];
              sum += vals[i];
            }
            out[m] = {
              min: +mn.toFixed(3),
              max: +mx.toFixed(3),
              mean: +(sum / vals.length).toFixed(3),
              last: +vals[vals.length - 1].toFixed(3),
              count: vals.length,
            };
          }
          return out;
        })();
        // Density distribution across all turns
        const sampleCounts = turns.map((t) => (t.samples || []).length).sort((a, b) => a - b);
        const pct = (arr, p) => arr.length === 0 ? 0 : arr[Math.floor((arr.length - 1) * p)];
        const recent = turns.slice(-5).map((t) => {
          const stageTotalMs = (t.stages || []).reduce((acc, s) => acc + (s.ms || 0), 0);
          const liveInWindow = samples.filter(
            (s) => s.t >= (t.startedAt || 0) - 3000 && s.t <= (t.endedAt || 0) + 3000
          ).length;
          // Clock skew: first sample in turn vs turn startedAt
          const inTurnSamples = (t.samples || []);
          const firstInTurnT = inTurnSamples.length > 0 ? inTurnSamples[0].t : null;
          const clockSkewMs = (firstInTurnT && t.startedAt) ? firstInTurnT - t.startedAt : null;
          // Anchor stats per metric for this turn
          const stats = {};
          for (const m of ["gpu", "cpu", "ram", "temp"]) {
            const k = `${t.id}_${m}`;
            if (anchorStats[k]) stats[m] = anchorStats[k];
          }
          return {
            id: (t.id || "").slice(0, 40),
            inFlight: !!t.inFlight,
            startedAt: t.startedAt,
            endedAt: t.endedAt,
            totalMs: t.totalMs,
            stage_total_ms: stageTotalMs,
            stage_total_eq_totalMs: stageTotalMs === t.totalMs,
            persisted_samples_count: (t.samples || []).length,
            live_in_window_count: liveInWindow,
            clock_skew_first_sample_ms: clockSkewMs,
            stage_labels: (t.stages || []).map((s) => s.label),
            anchor_stats: stats,
          };
        });
        const dump = {
          now_ms: Date.now(),
          render_tick: (typeof window !== "undefined" && window.__hav_renderTick) || null,
          samples_total: samples.length,
          samples_first_t: samples[0]?.t,
          samples_last_t: samples.slice(-1)[0]?.t,
          samples_age_seconds: samples.length > 0 ? Math.round((Date.now() - samples.slice(-1)[0].t) / 1000) : null,
          samples_first_keys: samples[0] ? Object.keys(samples[0]) : [],
          samples_value_summary: valueSummary,
          turns_total: turns.length,
          turn_density_distribution: {
            min: sampleCounts.length > 0 ? sampleCounts[0] : 0,
            p10: pct(sampleCounts, 0.1),
            p50: pct(sampleCounts, 0.5),
            p90: pct(sampleCounts, 0.9),
            max: sampleCounts.length > 0 ? sampleCounts[sampleCounts.length - 1] : 0,
            zero_count: sampleCounts.filter((c) => c === 0).length,
          },
          recent_turns: recent,
        };
        if (typeof window !== "undefined") {
          window.__hav_lastDump = dump;
          try { console.log("LAB-DUMP", dump); } catch {}
        }
        addEvent({
          kind: "system",
          text: "lab-dump:\n```json\n" + JSON.stringify(dump, null, 2) + "\n```",
          tone: "info",
        });
        return true;
      }
      case "lab-dump-watch": {
        // AR32-6: cadence dumps for timing-window bugs.
        // /lab-dump-watch 5 → dump every 5s for 60s (12 dumps).
        // /lab-dump-watch stop → cancel an active watch.
        const sub = (arg || "").trim().toLowerCase();
        if (sub === "stop") {
          if (window.__hav_labDumpWatchId) {
            clearInterval(window.__hav_labDumpWatchId);
            window.__hav_labDumpWatchId = null;
            addEvent({ kind: "system", text: "lab-dump-watch · stopped", tone: "ok" });
          } else {
            addEvent({ kind: "system", text: "lab-dump-watch · not running", tone: "info" });
          }
          return true;
        }
        const interval = Math.max(1, parseInt(sub || "5", 10) || 5);
        if (window.__hav_labDumpWatchId) {
          clearInterval(window.__hav_labDumpWatchId);
        }
        let n = 0;
        const maxDumps = 12;
        const fire = () => handleCommand("/lab-dump");
        fire();   // immediate first dump
        window.__hav_labDumpWatchId = setInterval(() => {
          n++;
          if (n >= maxDumps) {
            clearInterval(window.__hav_labDumpWatchId);
            window.__hav_labDumpWatchId = null;
            addEvent({ kind: "system", text: `lab-dump-watch · complete (${maxDumps} dumps)`, tone: "ok" });
            return;
          }
          fire();
        }, interval * 1000);
        addEvent({
          kind: "system",
          text: `lab-dump-watch · cadence ${interval}s × ${maxDumps} dumps`,
          tone: "ok",
        });
        return true;
      }
      case "debug": {
        // Show/hide internal diag events ([parakeet], [direct],
        // [kokoro], [camera], [error], [moshi], [route]) in the feed.
        //   /debug                → show current state
        //   /debug on | off       → set explicitly
        //   /debug toggle         → flip
        const v = (arg || "").trim().toLowerCase();
        if (v === "bundle") {
          copyDebugBundle();
          return true;
        }
        let next = debugMode;
        if (v === "on" || v === "true" || v === "1") next = true;
        else if (v === "off" || v === "false" || v === "0") next = false;
        else if (v === "toggle" || v === "") next = !debugMode;
        setDebugMode(next);
        addEvent({ kind: "system",
          text: `debug · ${next ? "on — showing diag events (parakeet/direct/kokoro/camera/error/routing)" : "off — clean feed"}`,
          tone: next ? "warn" : "ok" });
        return true;
      }
      case "voice":
      case "voices": {
        // Kokoro TTS voice swap (Stage 2 TM-shaped pipeline).
        //   /voice                    → show current + recommended list
        //   /voice <name>             → set voice for this and future sessions
        //   /voices                   → alias of `/voice` with no arg
        const POPULAR = [
          "am_eric (male, natural — default)",
          "am_onyx (male, deeper)",
          "am_michael (male, classic)",
          "am_liam (male, younger)",
          "bm_george (male, British)",
          "bm_fable (male, British narrator)",
          "af_heart (female, warm)",
          "af_bella (female, conversational)",
          "af_nicole (female, soft)",
          "af_nova (female, energetic)",
        ];
        const v = (arg || "").trim();
        if (cmd === "voices" || !v) {
          addEvent({ kind: "system",
            text: `voice · ${kokoroVoice || "(bridge default)"} · try: ${POPULAR.join(" · ")}`,
            tone: "info" });
          return true;
        }
        // Strip parenthetical descriptions if the user pasted one of
        // the suggestions verbatim ("am_eric (male, natural...)").
        const name = v.split(/\s+/)[0];
        setKokoroVoice(name);
        // Push a runtime set_voice message to any active S2S session
        // so the change applies immediately without remic-ing.
        try {
          const run = s2sRunRef.current;
          if (run && typeof run.setVoice === "function") {
            run.setVoice(name);
          }
        } catch (e) { /* noop */ }
        addEvent({ kind: "system", text: `voice · ${name}`, tone: "ok" });
        return true;
      }
      case "clear":
        // Phase 7 destructive guard: /clear routes through the same
        // pending-confirm card as Ctrl+L instead of wiping directly. The
        // wipe (and the onboarding reset) runs in confirmAction's
        // home.clear_conversation branch when the user confirms the card;
        // Escape/cancel leaves the conversation intact.
        requestClearConfirm();
        return true;
      case "undo-clear": {
        // One-shot restore for the conversation wiped by a confirmed clear
        // this session. Consumes the snapshot, so a second /undo-clear
        // reports "nothing to restore".
        const snapshot = clearedEventsRef.current;
        if (!snapshot || snapshot.length === 0) {
          addEvent({ kind: "system", text: "nothing to restore", tone: "info" });
          return true;
        }
        clearedEventsRef.current = null;
        setEvents(snapshot);
        addEvent({ kind: "system", text: "conversation restored", tone: "ok" });
        return true;
      }
      case "demo":
        return playScript(scoped) || true;
      case "about":
      case "version":
        addEvent({ kind: "system", text: "home v0.1.0 · engineered-lighting/home · MIT", tone: "info" });
        return true;
      case "help": {
        // Categorized + interactive help. Builds from SLASH_CMDS
        // (auto-complete uses the same source so help stays in sync).
        // Emits a kind:"help" event carrying the structured payload
        // (groups + commands) so HelpContent in home-events.jsx can
        // render hover-brighten + click-to-fill-input UX. The old
        // flat text rendering is no longer reachable from here.
        const visibleCommands = availableSlashCommands({ mobile });
        const groups = SLASH_CMD_CATEGORIES.map((cat) => {
          const cmds = visibleCommands.filter((c) => c.category === cat.id);
          return { ...cat, commands: cmds };
        }).filter((g) => g.commands.length > 0);
        // Uncategorized fallback — surfaces drift the moment a command
        // is added without a category (instead of silently disappearing
        // from /help).
        const uncategorized = visibleCommands.filter((c) => !c.category);
        if (uncategorized.length > 0) {
          groups.push({
            id: "_uncategorized",
            label: "uncategorized (add a category field!)",
            desc: "",
            commands: uncategorized,
          });
        }
        // Sim mode: emit the legacy sim-help text first so the sim
        // scenario catalog stays prominent in design-review sessions.
        if (sim.active && window.SimulationCommand) {
          const simHelp = window.SimulationCommand.formatSimHelp(sim.active, sim.scenario);
          if (simHelp) addEvent({ kind: "system", text: simHelp, tone: "info" });
        }
        addEvent({
          kind: "help",
          groups,
          totalCount: visibleCommands.length,
          tip: "hover any command to highlight · click to paste into the input box · then hit Enter",
        });
        return true;
      }
      case "simulation":
      case "sim": {
        if (window.SimulationCommand) {
          window.SimulationCommand.handle(cmd, arg, { sim, addEvent });
        } else {
          addEvent({ kind: "system", text: "simulation module not loaded", tone: "warn" });
        }
        return true;
      }
      // Master plan F.4: search past events for matching text. Uses the
      // events array already in memory; doesn't hit the bridge.
      case "find": {
        const query = (arg || "").trim().toLowerCase();
        if (!query) {
          addEvent({ kind: "system", text: "usage: /find <text>", tone: "info" });
          return true;
        }
        const fields = (e) => [
          e.text || "",
          e.title || "",
          e.service || "",
          e.target || "",
          (e.args && JSON.stringify(e.args)) || "",
          (e.attrs && JSON.stringify(e.attrs)) || "",
        ].join(" ").toLowerCase();
        const hits = events.filter((e) => fields(e).includes(query));
        if (hits.length === 0) {
          addEvent({ kind: "system", text: `no matches for "${arg}"`, tone: "info" });
          return true;
        }
        const lines = hits.slice(-15).map((e) => {
          const t = e.time || "";
          const head = e.kind === "user" ? "you" :
                       e.kind === "voice" ? "voice" :
                       e.kind === "action" ? `action · ${e.service || ""} · ${e.target || ""}` :
                       e.kind === "perception" ? "perception" : e.kind;
          const body = (e.text || e.title || JSON.stringify(e.attrs || {}) || "").slice(0, 80);
          return `  ${t}  ${head}  ${body}`;
        });
        const more = hits.length > 15 ? `\n  …showing last 15 of ${hits.length} matches` : "";
        addEvent({
          kind: "system",
          text: `${hits.length} match${hits.length === 1 ? "" : "es"} for "${arg}":\n` + lines.join("\n") + more,
          tone: "info",
        });
        return true;
      }
      // Proactive-assistant coordinator — status, mode overrides, and the
      // "test from HA without leaving the house" event injectors. The test
      // injectors drive the REAL coordinator (→ real evaluateProactive →
      // real Voice PE announce); they no-op in Simulation Mode.
      case "proactive": {
        const coord = proactiveCoord;
        const parts = (arg || "").trim().split(/\s+/).filter(Boolean);
        const sub = (parts[0] || "").toLowerCase();
        if (!sub) {
          const st = coord.getStatus();
          const modes = Object.keys(st.modes).filter((k) => st.modes[k]);
          addEvent({ kind: "system", tone: "info", text:
            `proactive · phase: ${st.phase}${st.away ? " · away" : ""}\n` +
            `modes: ${modes.length ? modes.join(", ") : "none"}\n` +
            `greeted rooms: ${st.ledger.greetedRooms.length ? st.ledger.greetedRooms.join(", ") : "none"}\n` +
            "usage:\n" +
            "  /proactive <sleep|dnd|focus|movie> <on|off>\n" +
            "  /proactive test <arrived|left|room|confirm> [name|room]\n" +
            "  /proactive reset",
          });
          return true;
        }
        if (sub === "reset") {
          coord.resetLedger();
          addEvent({ kind: "system", text: "proactive: ledger cleared, coordinator reset to idle", tone: "ok" });
          return true;
        }
        if (sub === "sleep" || sub === "dnd" || sub === "focus" || sub === "movie") {
          const on = (parts[1] || "").toLowerCase() === "on";
          coord.setMode(sub, on);
          addEvent({ kind: "system", text: `proactive: ${sub} mode ${on ? "ON" : "off"}`, tone: "info" });
          return true;
        }
        if (sub === "test") {
          const kind = (parts[1] || "").toLowerCase();
          const a = parts.slice(2).join(" ");
          let evt = null;
          // Default name is "Marcelo" everywhere so `/proactive test arrived`
          // and `/proactive test confirm` (both with no arg) MATCH — the
          // coordinator only confirms an arrival when the identity's
          // display_name equals the arriving person's.
          if (kind === "arrived")      evt = { type: "person_arrived_home", person: "person.test", display_name: a || "Marcelo", confidence: 1.0, test: true };
          else if (kind === "left")    evt = { type: "person_left_home",    person: "person.test", display_name: a || "Marcelo", confidence: 1.0, test: true };
          else if (kind === "room")    evt = { type: "room_entered",        room: a || "kitchen", confidence: 0.9, test: true };
          else if (kind === "confirm") evt = { type: "identity_confirmed",  display_name: a || "Marcelo", room: "living_room", confidence: 0.97, test: true };
          if (!evt) {
            addEvent({ kind: "system", text: "usage: /proactive test <arrived|left|room|confirm> [name|room]", tone: "info" });
            return true;
          }
          coord.ingestEvent(window.normalizeProactiveEvent(evt, "ha_ws"));
          addEvent({ kind: "system", text: `proactive: injected test ${kind} event` + (sim.active ? " (no-op — Simulation Mode)" : ""), tone: "info" });
          return true;
        }
        addEvent({ kind: "system", text: `unknown /proactive subcommand: ${sub}`, tone: "warn" });
        return true;
      }
      // ── External reasoning fallback ─────────────────────────────────
      case "ask": {
        if (!arg) {
          addEvent({ kind: "system", text: "usage: /ask <text> — force external/general provider", tone: "info" });
          return true;
        }
        const configured = window.isExternalConfigured
          ? window.isExternalConfigured()
          : !!(window.openaiProvider && window.openaiProvider.isConfigured());
        if (!configured) {
          addEvent({ kind: "system", text: "external reasoning is not configured — use /external set-key first", tone: "warn" });
          return true;
        }
        return dispatchExternal(arg, scoped) || true;
      }
      case "local": {
        if (!arg) {
          addEvent({ kind: "system", text: "usage: /local <text> — force local home agent", tone: "info" });
          return true;
        }
        addEvent({ kind: "user", text: arg });
        return sendToHA(arg) || true;
      }
      case "route": {
        if (!arg) {
          addEvent({ kind: "system", text: "usage: /route <text> — classify without dispatching", tone: "info" });
          return true;
        }
        const explanation = window.explainIntent ? window.explainIntent(arg) : "classifier unavailable";
        addEvent({ kind: "system", text: `route: ${explanation}`, tone: "info" });
        return true;
      }
      case "external": {
        const [sub, ...subRest] = arg.split(/\s+/).filter(Boolean);
        const subArg = subRest.join(" ");
        if (!sub || sub === "status") {
          const provider = window.getExternalProvider ? window.getExternalProvider() : window.openaiProvider;
          const configured = window.isExternalConfigured
            ? window.isExternalConfigured(provider)
            : !!(provider && provider.isConfigured && provider.isConfigured());
          const enabled = (() => {
            try { return localStorage.getItem("hg-external-enabled") === "on"; }
            catch { return false; }
          })();
          const stats = window.__EXTERNAL_STATS || [];
          const text = window.formatExternalStatus
            ? window.formatExternalStatus({ provider, configured, enabled, stats })
            : [
                `external Â· provider: ${provider?.name || "(none)"}`,
                `  configured: ${configured ? "yes" : "no"} Â· auto-routing: ${enabled ? "on" : "off"}`,
                `  calls tracked: ${stats.length}`,
              ].join("\n");
          const recent = stats.slice(-1)[0];
          const lines = [
            `external · provider: ${window.openaiProvider?.name || "(none)"}`,
            `  configured: ${configured ? "yes" : "no"} · auto-routing: ${enabled ? "on" : "off"}`,
            `  calls tracked: ${stats.length}` + (recent ? ` · last: ${recent.ok ? "ok" : recent.error || "fail"} (${recent.latencyMs || "?"}ms)` : ""),
          ];
          addEvent({ kind: "system", text, tone: configured ? "ok" : "warn" });
          return true;
        }
        if (sub === "on") {
          try { localStorage.setItem("hg-external-enabled", "on"); } catch {}
          addEvent({ kind: "system", text: "external auto-routing: on", tone: "ok" });
          return true;
        }
        if (sub === "off") {
          try { localStorage.setItem("hg-external-enabled", "off"); } catch {}
          addEvent({ kind: "system", text: "external auto-routing: off (use /ask to force)", tone: "info" });
          return true;
        }
        if (sub === "set-key") {
          setExternalKeyModalOpen(true);
          return true;
        }
        addEvent({ kind: "system", text: `unknown /external subcommand: ${sub}`, tone: "warn" });
        return true;
      }
      case "perf": {
        const parts = arg.trim().split(/\s+/).filter(Boolean);
        const sub = (parts[0] || "status").toLowerCase();
        if (sub === "lazy") {
          const next = (parts[1] || "").toLowerCase();
          if (next === "on" || next === "off") {
            try { localStorage.setItem("home.perf.lazyFeatures", next); } catch {}
            addEvent({
              kind: "system",
              text: `perf lazy ${next} - reload to apply`,
              tone: "ok",
            });
            return true;
          }
          addEvent({
            kind: "system",
            text: `perf lazy - ${window.__HOME_LAZY_FEATURES_ENABLED ? "on" : "off"}`,
            tone: "info",
          });
          return true;
        }
        const snapshot = window.__homePerf?.snapshot?.() || {};
        if (sub === "copy" || sub === "bundle") {
          const text = JSON.stringify(snapshot, null, 2);
          navigator.clipboard?.writeText?.(text).then(() => {
            addEvent({ kind: "system", text: "perf bundle copied", tone: "ok" });
          }, () => {
            addEvent({ kind: "system", text: `perf bundle:\n${text.slice(0, 1800)}`, tone: "info" });
          });
          return true;
        }
        const boot = snapshot.boot || {};
        const state = boot.state || {};
        const slow = (boot.slowestFiles || []).slice(0, 6)
          .map((row) => `  ${row.file}: ${row.totalMs}ms`)
          .join("\n");
        const features = window.HomeFeatureLoader?.statusAll?.() || {};
        const featureLines = Object.entries(features)
          .map(([id, st]) => `  ${id}: ${st?.state || "unknown"}${st?.durationMs ? ` (${st.durationMs}ms)` : ""}`)
          .join("\n");
        addEvent({
          kind: "system",
          tone: "info",
          text:
            `perf status\n` +
            `lazy features: ${window.__HOME_LAZY_FEATURES_ENABLED ? "on" : "off"}\n` +
            `boot: ${state.loaded ?? "?"}/${state.total ?? "?"}${state.done ? " complete" : " running"}\n` +
            (slow ? `slowest boot files:\n${slow}\n` : "") +
            (featureLines ? `features:\n${featureLines}` : ""),
        });
        return true;
      }
      case "test": {
        const [sub] = arg.split(/\s+/).filter(Boolean);
        if (!sub) {
          addEvent({ kind: "system", text: "usage: /test classifier | external-privacy | external-suite", tone: "info" });
          return true;
        }
        if (sub === "classifier") {
          if (!window.runClassifierTest) { addEvent({ kind: "system", text: "classifier test module not loaded", tone: "error" }); return true; }
          const r = window.runClassifierTest();
          addEvent({ kind: "system", text: `[classifier] ✓ ${r.passed} · ✗ ${r.failed}`, tone: r.failed === 0 ? "ok" : "error" });
          r.results.filter((x) => !x.ok).slice(0, 6).forEach((x) => {
            addEvent({ kind: "system", text: `  fail: "${x.input}" → got ${x.got}, expected ${x.expected}`, tone: "error" });
          });
          return true;
        }
        if (sub === "external-privacy") {
          if (!window.runPrivacyTest) { addEvent({ kind: "system", text: "privacy test module not loaded", tone: "error" }); return true; }
          window.runPrivacyTest().then((r) => {
            addEvent({ kind: "system", text: `[privacy] ✓ ${r.passed} · ✗ ${r.failed}`, tone: r.failed === 0 ? "ok" : "error" });
            r.results.forEach((x) => {
              if (x.violations.length > 0) addEvent({ kind: "system", text: `  leak: "${x.input}" → ${x.violations.join(", ")}`, tone: "error" });
              if (!x.shapeOk)              addEvent({ kind: "system", text: `  shape: "${x.input}" → messages array malformed`, tone: "error" });
            });
          });
          return true;
        }
        if (sub === "external-suite") {
          if (!window.runExternalSuite) { addEvent({ kind: "system", text: "test suite module not loaded", tone: "error" }); return true; }
          window.runExternalSuite(addEvent);
          return true;
        }
        addEvent({ kind: "system", text: `unknown /test subcommand: ${sub}`, tone: "warn" });
        return true;
      }
      case "spatial": {
        // Addendum 38 Phase 1 — open the light-footprint Map drawer.
        openRightSlot("spatialD", () => setSpatialDrawerOpen(true));
        ensureFeature("spatial", "spatial", "slash");
        return true;
      }
      case "home2":
      case "spatial-home": {
        const next = !/^off|classic|chat|0|false$/i.test(arg.trim());
        setSpatialLayout(next);
        if (next) ensureFeature("apartment", "apartment", "spatial-layout");
        try { localStorage.setItem("hg-layout-v2", next ? "spatial" : "classic"); } catch (e) { /* ignore */ }
        addEvent({
          kind: "system",
          text: next
            ? "home 2 spatial layout on - apartment is primary, chat is docked right"
            : "home 2 spatial layout off - classic chat layout restored",
          tone: "ok",
        });
        return true;
      }
      case "apartment":
      case "3d": {
        const sub = arg.trim().toLowerCase();
        if (sub === "prewarm" || sub === "warm" || sub === "prewarm status" || sub === "warm status" || sub === "status") {
          const prewarm = window.HomeApartmentPrewarm;
          if (!prewarm) {
            addEvent({ kind: "system", text: "loading apartment modules...", tone: "info" });
            ensureFeature("apartment", "apartment", "prewarm").then((ok) => {
              if (ok) handleCommand(`/apartment ${sub}`);
            });
            return true;
          }
          if (sub === "prewarm" || sub === "warm") {
            prewarm.start({ mode: "full", reason: "slash", force: true });
          }
          const s = prewarm.status();
          const fmt = (bytes) => bytes ? `${(bytes / 1024 / 1024).toFixed(bytes > 1024 * 1024 ? 1 : 3)} MB` : "0 MB";
          const warmed = (s.warmed || []).map((item) => `${item.label}: ${fmt(item.bytes)} in ${item.ms}ms`).join("\n");
          const failed = (s.failed || []).map((item) => `${item.label}: ${item.error}`).join("\n");
          addEvent({
            kind: "system",
            tone: s.state === "ready" || s.state === "running" ? "ok" : "warn",
            text:
              `apartment prewarm ${s.state}` +
              (s.mode ? ` (${s.mode})` : "") +
              (s.current ? `\ncurrent: ${s.current}` : "") +
              (s.modules ? `\nmodules: ${s.modules.ok ? "ready" : "degraded"} (${s.modules.loaded} loaded)` : "") +
              (warmed ? `\nwarmed:\n${warmed}` : "") +
              (failed ? `\nfailed:\n${failed}` : ""),
          });
          return true;
        }
        // Full-screen 3D apartment takeover (white point cloud, P0).
        if (spatialLayout) {
          addEvent({ kind: "system", text: "apartment is already primary in Home 2 layout", tone: "info" });
          ensureFeature("apartment", "apartment", "spatial-layout");
          return true;
        }
        openSurface("apartment", "slash");
        return true;
      }
      case "labeler":
      case "vl": {
        // Video timeline labeler (M0). `/labeler base <url>` rewires the
        // service base; bare /labeler
        // opens the full-screen overlay, closing the other takeovers.
        if (!videoLabelerAvailable) {
          addEvent({
            kind: "system",
            text: "video labeler is hidden on mobile. use desktop web or the desktop app for that workflow.",
            tone: "info",
          });
          return true;
        }
        const a = arg.trim();
        if (/^base\s+\S/.test(a)) {
          const url = window.HomeSecurity?.sanitizeServiceUrl?.(
            a.replace(/^base\s+/, "").trim(),
          ) || "";
          try {
            if (!url) throw new Error("invalid service URL");
            if (window.HomeServices) window.HomeServices.setOverride("videoLabeler", url);
            else localStorage.setItem("videoLabeler.base", url);
            syncServiceStateFromResolver();
            addEvent({ kind: "system", text: `labeler base → ${url}`, tone: "ok" });
          } catch (e) {
            addEvent({ kind: "system", text: `labeler base save failed · ${e?.message || "localStorage error"}`, tone: "error" });
          }
          return true;
        }
        openSurface("labeler", "slash");
        return true;
      }
      case "look": {
        // Phase 0.5 "Thinking with Visual Primitives" — open the /look
        // drawer: ask the vision model a spatial question about a camera
        // and render the boxes it reasons with. `/look <camera> <question>`
        // pre-fills + auto-runs; bare `/look` opens an empty drawer.
        const parsed = window.HomeLookParseArg
          ? window.HomeLookParseArg(arg)
          : { camera: null, question: "" };
        setLookInitial({
          camera: parsed.camera,
          question: parsed.question,
          nonce: Date.now(),
        });
        openRightSlot("look", () => setLookDrawerOpen(true));
        if (!window.HomeLookDrawer || !window.HomeLookParseArg) {
          ensureFeature("look", "look", "slash").then((ok) => {
            if (ok && window.HomeLookParseArg) {
              const reparsed = window.HomeLookParseArg(arg);
              setLookInitial({
                camera: reparsed.camera,
                question: reparsed.question,
                nonce: Date.now(),
              });
            }
          });
        }
        return true;
      }
      case "world-state":
      case "world": {
        // F-32 (Addendum 27): default to opening the world-state
        // drawer for a navigable view. Flags fall back to the
        // legacy raw-JSON dump for paste-back use cases.
        //   /world-state              → open drawer
        //   /world-state --raw        → dump full JSON inline
        //   /world-state kitchen      → dump one room inline
        //   /world-state --raw kitchen → same
        const argTrimmed = arg.trim();
        const wantsRaw = /(^|\s)--raw(\s|$)/.test(argTrimmed);
        const argSansFlags = argTrimmed.replace(/--raw\b/g, "").trim();
        if (!wantsRaw && !argSansFlags) {
          // No room arg, no --raw → open the drawer with full view
          setWorldStateInitialRoom(null);
          openRightSlot("world", () => setWorldStateDrawerOpen(true));
          ensureFeature("world", "world state", "slash");
          return true;
        }
        if (!wantsRaw && argSansFlags) {
          // Room arg without --raw → open the drawer pre-filtered to
          // that room. User can ×-clear the filter to widen.
          setWorldStateInitialRoom(argSansFlags);
          openRightSlot("world", () => setWorldStateDrawerOpen(true));
          ensureFeature("world", "world state", "slash");
          return true;
        }
        // Fall through to legacy raw dump (--raw flag explicitly given).
        const room = argSansFlags || null;
        if (!endpoint || !token) {
          addEvent({ kind: "system", text: "world-state · need /connect <url> <token> first", tone: "warn" });
          return true;
        }
        (async () => {
          try {
            const base = endpoint.replace(/\/+$/, "");
            const qs = room ? `?room=${encodeURIComponent(room)}` : "";
            const url = `${base}/api/extended_openai_conversation/world_state${qs}`;
            const r = await tauriFetch(url, {
              headers: { Authorization: `Bearer ${token}` },
              cache: "no-store",
            });
            if (!r.ok) {
              addEvent({ kind: "system", text: `world-state · http ${r.status}`, tone: "error" });
              return;
            }
            const data = await r.json();
            if (data && data.enabled === false) {
              addEvent({ kind: "system", text: `world-state · disabled (${data.reason || "off"})`, tone: "warn" });
              return;
            }
            const label = room ? `world-state · ${room}` : "world-state · full snapshot";
            addEvent({ kind: "system", text: `${label} (select-all + copy):`, tone: "info" });
            // Pretty-printed JSON (paste readability > one-line compactness here).
            addEvent({ kind: "system", text: JSON.stringify(data, null, 2) });
          } catch (err) {
            addEvent({ kind: "system", text: `world-state · fetch failed: ${err?.message || err}`, tone: "error" });
          }
        })();
        return true;
      }
      case "recap": {
        // M2 (Addendum 27): trigger the recap() tool via HA conversation
        // API with a structured prompt. Default 6h; numeric arg overrides
        // (e.g. /recap 24 = today, /recap 168 = past week).
        let hours = 6;
        const a = arg.trim();
        if (a) {
          const n = parseInt(a, 10);
          if (Number.isFinite(n) && n >= 1 && n <= 168) {
            hours = n;
          } else {
            addEvent({ kind: "system", text: `recap · '${a}' isn't a valid hours value (1-168); using default 6`, tone: "warn" });
          }
        }
        if (!endpoint || !token) {
          addEvent({ kind: "system", text: "recap · need /connect <url> <token> first", tone: "warn" });
          return true;
        }
        addEvent({ kind: "system", text: `recap · gathering last ${hours}h…`, tone: "info" });
        (async () => {
          try {
            const base = endpoint.replace(/\/+$/, "");
            const url = `${base}/api/conversation/process`;
            const r = await tauriFetch(url, {
              method: "POST",
              headers: {
                Authorization: `Bearer ${token}`,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({
                text: `Summarize what happened in our home over the last ${hours} hours in 2-3 conversational sentences. Use the recap tool to gather the data — don't read raw fields aloud.`,
                language: "en",
                // 2026-05-18 fix: without agent_id, HA routes to its
                // default agent (often the built-in intent matcher),
                // which parsed "Use the recap tool..." as an area
                // lookup → returned "Sorry, I am not aware of any
                // area called Use". Explicit agent_id ensures the
                // request reaches our LLM agent that knows the tool.
                agent_id: "conversation.extended_openai_conversation",
              }),
              cache: "no-store",
            });
            if (!r.ok) {
              addEvent({ kind: "system", text: `recap · http ${r.status}`, tone: "error" });
              return;
            }
            const data = await r.json();
            const speech = data?.response?.speech?.plain?.speech || "(no response)";
            // Render the recap as a regular assistant bubble for natural feel
            addEvent({ kind: "home", text: speech });
          } catch (err) {
            addEvent({ kind: "system", text: `recap · fetch failed: ${err?.message || err}`, tone: "error" });
          }
        })();
        return true;
      }
      case "cameras":
      case "cams": {
        // Visual sweep: emit one perception event per configured
        // camera with its thumbnail URL pointing at the M1 snapshot
        // cache. PerceptionContent already handles snapshotUrl render
        // + onError fallback to text, so a stale/404 thumbnail
        // degrades cleanly to a text chip without spinning.
        const cameras = window.HG_CAMERAS || [];
        if (cameras.length === 0) {
          addEvent({ kind: "system", text: "cameras · no cameras configured (window.HG_CAMERAS empty)", tone: "warn" });
          return true;
        }
        // Derive vision-sidecar URL (same pattern as /describe-clip).
        const baseM = metricsBase || (() => {
          try { return metricsBaseFromEndpoint(endpoint); } catch { return ""; }
        })();
        const visionUrl = visionBaseFromEndpoint(baseM, endpoint);
        const isSim = sim?.active;
        if (!visionUrl && !isSim) {
          addEvent({ kind: "system", text: "cameras · vision-sidecar URL not derivable — set /metrics first", tone: "warn" });
          return true;
        }
        // In sim mode the fixture provides per-camera placeholder URLs
        // (data URLs) so the UI exercises the perception render path
        // without hitting the network.
        const simFixture = isSim && typeof window.__SIM_CAMERAS_FIXTURE === "function"
          ? window.__SIM_CAMERAS_FIXTURE()
          : null;
        addEvent({ kind: "system", text: `cameras · ${cameras.length} configured:`, tone: "info" });
        for (const cam of cameras) {
          let snapshotUrl;
          if (simFixture && simFixture[cam.id]) {
            snapshotUrl = simFixture[cam.id];
          } else {
            snapshotUrl = `${visionUrl}/snapshot/${cam.id}/latest.jpg`;
          }
          addEvent({
            kind: "perception",
            text: `${cam.name} · cached snapshot${isSim ? " (sim)" : ""}`,
            snapshotUrl,
          });
        }
        return true;
      }
      case "agent-tools":
      case "tools": {
        // List every LLM tool the agent can call, grouped by capability.
        // Source of truth: ha-config/extended_openai_conversation/const.py
        // (DEFAULT_CONF_FUNCTION_TOOLS). This list is maintained in
        // parallel — when adding a tool to const.py, update this list too.
        // The pairing is enforced by the developer adding both at once;
        // there's no live-sync because the agent's prompt may override
        // per-subentry anyway.
        const TOOL_CATALOG = [
          { group: "device", tools: [
            ["execute_services", "fire one or more HA service calls (light, switch, media_player, lock, etc.) — supports area_id or entity_id targeting"],
            ["get_attributes", "read current state + attributes of one entity"],
            ["invoke_script", "run a user-defined HA script by entity_id with optional variables — F-9"],
          ] },
          { group: "discovery", tools: [
            ["areas_in_home", "list every area with floor + sample entities"],
            ["entities_in_area", "entities in one area, optionally filtered by domain"],
            ["entities_with_label", "entities tagged with a label (HA 2024.8+)"],
            ["entities_by_domain", "every entity of one domain (light, lock, etc.), optionally within an area"],
            ["find_entity", "fuzzy search by name / alias / friendly name"],
          ] },
          { group: "presence + perception (world_state)", tools: [
            ["get_all_rooms_state", "snapshot of every room — occupancy + identified persons"],
            ["get_room_state", "one room — persons, perception summary, freshness"],
            ["find_person", "locate a person across cameras + HA presence"],
            ["who_is_in", "list persons currently in a specific room"],
            ["refresh_perception", "force a fresh vision-sidecar caption (1-3s blocking)"],
            ["grounded_look", "inspect a camera with segmentation / boxes for visual grounding"],
          ] },
          { group: "vision (multi-frame + clips)", tools: [
            ["describe_clip", "watch a short clip (N frames over Xs) and describe motion — F-3"],
            ["find_clips", "Frigate semantic search via CLIP — '<query>' or by camera/label/face"],
          ] },
          { group: "history + recap", tools: [
            ["get_history", "HA Recorder — state history for entities over a time window"],
            ["recap", "composition tool — bundles find_clips + recorder + identity for 'what happened today'"],
          ] },
          { group: "living lights", tools: [
            ["set_presence_override", "pin occupancy-managed lights to the user's requested brightness/color for a duration"],
            ["clear_presence_override", "clear an active Living Lights override and return to occupancy automation"],
            ["get_recent_overrides", "summarize recent manual/automation lighting adjustments for a zone"],
          ] },
          { group: "gesture training", tools: [
            ["start_gesture_training_capture", "start a guided gesture-training capture in kitchen, dining room, or living room"],
          ] },
          { group: "advanced", tools: [
            ["load_skill", "load a custom skill on demand"],
            ["bash", "execute a shell command (gated; rare)"],
          ] },
        ];
        // Render compact: one group header per group, one line per tool
        // "<name> — <desc>" so the user can scan + paste back the whole
        // list for inclusion in a prompt or doc.
        const totalCount = TOOL_CATALOG.reduce((a, g) => a + g.tools.length, 0);
        // One multi-line system event (not ~31 separate ones) — bulk
        // per-line addEvent calls forced a render per line.
        const lines = [`agent-tools · ${totalCount} tools registered (see ha-config/extended_openai_conversation/const.py for live spec):`];
        for (const group of TOOL_CATALOG) {
          lines.push(`── ${group.group} (${group.tools.length}) ──`);
          for (const [name, desc] of group.tools) {
            lines.push(`  ${name} — ${desc}`);
          }
        }
        addEvent({ kind: "system", text: lines.join("\n"), tone: "info" });
        return true;
      }
      case "describe-clip":
      case "clip": {
        // F-3 (Addendum 27): direct invocation of vision-sidecar
        // /describe_clip, bypassing HA's conversation API entirely.
        // Faster than going through the LLM agent (~3-8s vs ~15s)
        // and gives the user a quick way to test multi-frame motion
        // queries from the chat surface. Result renders as a
        // perception bubble with a thumbnail of the LAST frame from
        // the M1 snapshot cache (/snapshot/<camera>/latest.jpg).
        //
        // Args: <camera> [frames] [interval_s]
        //   /describe-clip kitchen           → defaults (4 frames, 1.0s)
        //   /describe-clip driveway 6 1.5    → 6 frames over 7.5s
        // Addendum 30B: tolerant parser via shared pure helper. Old positional
        // split broke on two-word cameras ("living room" → frames="room").
        // Walks tokens, accumulates non-numeric as camera name, normalizes to
        // entity_id form (lowercased, underscored, strip "camera." prefix).
        const parserFn = (window.HomeMetricsLabHelpers && window.HomeMetricsLabHelpers.parseDescribeClipArg) || null;
        const parsed = parserFn ? parserFn(arg) : { error: "parser helper unavailable" };
        if (parsed.error) {
          if (/missing camera/i.test(parsed.error)) {
            addEvent({ kind: "system", text: "describe-clip · usage: /describe-clip <camera> [frames] [interval_s]", tone: "warn" });
          } else {
            addEvent({ kind: "system", text: `describe-clip · ${parsed.error}`, tone: "warn" });
          }
          return true;
        }
        const camera = parsed.camera;
        const frames = parsed.frames;
        const interval_s = parsed.interval_s;
        // Derive vision URL from metricsBase (same pattern as the
        // visionHealth poll above).
        const baseM = metricsBase || (() => {
          try { return metricsBaseFromEndpoint(endpoint); } catch { return ""; }
        })();
        const visionUrl = visionBaseFromEndpoint(baseM, endpoint);
        // Sim mode: short-circuit with the canned fixture so the
        // command is testable without a real vision-sidecar reachable.
        const isSim = sim?.active;
        if (!visionUrl && !isSim) {
          addEvent({ kind: "system", text: "describe-clip · vision-sidecar URL not derivable — set /metrics first", tone: "warn" });
          return true;
        }
        const framesEff = frames || 4;
        const intervalEff = interval_s || 1.0;
        addEvent({ kind: "system", text: `describe-clip · watching ${camera} (${framesEff} frames over ${(framesEff - 1) * intervalEff}s)…`, tone: "info" });
        (async () => {
          let body;
          let snapshotUrl = null;
          try {
            if (isSim && typeof window.__SIM_DESCRIBE_CLIP_FIXTURE === "function") {
              // Sim path: skip the network, return canned data
              body = window.__SIM_DESCRIBE_CLIP_FIXTURE(camera, framesEff, intervalEff);
            } else {
              const payload = { camera, frames: framesEff, interval_s: intervalEff };
              const r = await tauriFetch(`${visionUrl}/describe_clip`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(payload),
                cache: "no-store",
              });
              if (!r.ok) {
                addEvent({ kind: "system", text: `describe-clip · http ${r.status}`, tone: "error" });
                return;
              }
              body = await r.json();
              // M1 snapshot URL — the sidecar caches the last frame
              // from every /describe* call. Use the resolved entity_id
              // if the sidecar echoed one, else fall back to the user-
              // typed camera.
              const cam = (body.entity_id || `camera.${camera.replace(/[\s]/g, "_")}`).replace(/^camera\./, "");
              snapshotUrl = `${visionUrl}/snapshot/${cam}/latest.jpg`;
            }
            const description = (body.description || "").trim() || "(no description)";
            const meta = [
              body.frames_captured != null ? `${body.frames_captured} frames` : null,
              body.span_s != null ? `${body.span_s}s span` : null,
              body.latency_ms != null ? `${body.latency_ms}ms` : null,
            ].filter(Boolean).join(" · ");
            addEvent({
              kind: "perception",
              text: `${camera} — ${description}${meta ? `  (${meta})` : ""}`,
              snapshotUrl,
            });
          } catch (err) {
            addEvent({ kind: "system", text: `describe-clip · fetch failed: ${err?.message || err}`, tone: "error" });
          }
        })();
        return true;
      }
      case "find-clips":
      case "clips": {
        // F-2-tier (Addendum 27): direct invocation of the Frigate
        // find_clips tool, bypassing the LLM. Hits the integration
        // endpoint that proxies to Frigate's /api/events?search=…
        // Renders each clip as a system event with the thumbnail URL
        // so the user can copy/paste back for analysis.
        const query = arg.trim();
        if (!query) {
          addEvent({ kind: "system", text: "find-clips · usage: /find-clips <query> (e.g. 'package on porch')", tone: "warn" });
          return true;
        }
        if (!endpoint || !token) {
          addEvent({ kind: "system", text: "find-clips · need /connect <url> <token> first", tone: "warn" });
          return true;
        }
        (async () => {
          try {
            // No dedicated REST view exists for this — instead invoke
            // the HA conversation API with a structured prompt that
            // calls the tool, OR hit Frigate directly via a proxy.
            // Cleanest: have a tiny new endpoint OR call HA's
            // /api/conversation/process with a wrapped query.
            // For now: ask HA conversation to run find_clips. The
            // agent recognizes the tool from const.py.
            const base = endpoint.replace(/\/+$/, "");
            const url = `${base}/api/conversation/process`;
            const r = await tauriFetch(url, {
              method: "POST",
              headers: {
                Authorization: `Bearer ${token}`,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({
                text: `Use find_clips to search for: ${query}. Return only the raw tool result.`,
                language: "en",
                // 2026-05-18: same agent_id fix as /recap. Without
                // this, HA's built-in intent matcher catches the
                // request and treats "Use" / "Run" / etc. as an
                // area name lookup.
                agent_id: "conversation.extended_openai_conversation",
              }),
              cache: "no-store",
            });
            if (!r.ok) {
              addEvent({ kind: "system", text: `find-clips · http ${r.status}`, tone: "error" });
              return;
            }
            const data = await r.json();
            const speech = data?.response?.speech?.plain?.speech || "(no response)";
            addEvent({ kind: "system", text: `find-clips · ${speech}`, tone: "info" });
          } catch (err) {
            addEvent({ kind: "system", text: `find-clips · fetch failed: ${err?.message || err}`, tone: "error" });
          }
        })();
        return true;
      }
      case "why": {
        // M5 (Addendum 27): open the explainability drawer for a
        // specific conv_id. With no arg, opens for the most-recent
        // bubble carrying a convId. With an arg, opens for that exact
        // conv_id (no validation — drawer renders "no entries" if
        // unknown).
        const id = arg.trim();
        if (id) {
          openRightSlot("explain", () => setExplainConvId(id));
          return true;
        }
        // No arg: walk the events list right-to-left for the most
        // recent bubble with a convId.
        const recent = [...events].reverse().find((e) => e.convId);
        if (!recent) {
          addEvent({ kind: "system", text: "why · no recent turns with conv_id (try after a voice/typed turn)", tone: "warn" });
          return true;
        }
        openRightSlot("explain", () => setExplainConvId(recent.convId));
        return true;
      }
      case "lights": {
        // Open the Living Lights tuning drawer. One unified surface with
        // 'right now' status, bias knobs (warmth + brightness), and
        // cascade-priority sliders for the 15 promoted constants. The
        // drawer reads + writes input_numbers directly via the WebSocket
        // client — no LLM in the loop for everyday tweaks.
        if (!haClientRef.current) {
          addEvent({ kind: "system", text: "lights · not connected to HA (run /connect first)", tone: "warn" });
          return true;
        }
        setLightsOpen(true);
        ensureFeature("lights", "lights", "slash");
        return true;
      }
      case "why-light": {
        // First-PR introspection: explain the last lighting decision for
        // a zone. Pulls (a) the live classifier sensor, (b) recent manual
        // overrides via the RecentOverridesView REST endpoint, (c) last
        // few shadow-log transitions via the LightingDecisionsView REST
        // endpoint. Composes a single chat-feed system entry.
        //
        // Graceful: if no recent overrides, still shows classifier state +
        // shadow-log transitions ("no manual overrides in last 24h").
        const LIGHT_ZONES = [
          "sofa", "front_left", "front_door", "weights", "office",
          "dining_left", "dining_right", "sink", "island_left", "island_right",
        ];
        const ZONE_CAMERA_MAP = {
          dining_left: "dining_room", dining_right: "dining_room",
          sink: "kitchen", island_left: "kitchen", island_right: "kitchen",
          sofa: "living_room", front_left: "living_room", weights: "living_room",
          office: "living_room", front_door: "living_room",
        };
        const zone = arg.trim().toLowerCase().replace(/\s+/g, "_");
        if (!zone) {
          addEvent({
            kind: "system",
            text: `why-light · pass a zone, e.g. /why-light office. Zones: ${LIGHT_ZONES.join(", ")}`,
            tone: "info",
          });
          return true;
        }
        if (!LIGHT_ZONES.includes(zone)) {
          addEvent({
            kind: "system",
            text: `why-light · unknown zone '${zone}'. Available: ${LIGHT_ZONES.join(", ")}`,
            tone: "warn",
          });
          return true;
        }
        if (!endpoint || !token) {
          addEvent({ kind: "system", text: "why-light · need /connect <url> <token> first", tone: "warn" });
          return true;
        }
        (async () => {
          const camera = ZONE_CAMERA_MAP[zone];
          const sensorId = `sensor.${camera}_${zone}_lighting_state`;
          const base = endpoint.replace(/\/+$/, "");
          const headers = { Authorization: `Bearer ${token}` };
          let classifier = null;
          let overridesRes = null;
          let decisionsRes = null;
          let pendingRes = null;
          let activityRes = null;
          try {
            const r = await tauriFetch(`${base}/api/states/${sensorId}`, {
              headers, cache: "no-store",
            });
            if (r.ok) classifier = await r.json();
          } catch (_) { /* tolerate */ }
          try {
            const r = await tauriFetch(
              `${base}/api/extended_openai_conversation/recent_overrides?zone=${encodeURIComponent(zone)}&hours=24`,
              { headers, cache: "no-store" },
            );
            if (r.ok) overridesRes = await r.json();
          } catch (_) { /* tolerate */ }
          try {
            const r = await tauriFetch(
              `${base}/api/extended_openai_conversation/lighting_decisions?zone=${encodeURIComponent(zone)}&tail=10&hours=24`,
              { headers, cache: "no-store" },
            );
            if (r.ok) decisionsRes = await r.json();
          } catch (_) { /* tolerate */ }
          // M2.3 — latest pending_preference for this zone (drilldown surface).
          try {
            const r = await tauriFetch(
              `${base}/api/extended_openai_conversation/recent_pending_preferences?zone=${encodeURIComponent(zone)}&tail=1&hours=72`,
              { headers, cache: "no-store" },
            );
            if (r.ok) pendingRes = await r.json();
          } catch (_) { /* tolerate */ }
          try {
            const intelligenceBase = intelligenceBaseFromEndpoint(metricsBase, endpoint);
            const r = await tauriFetch(
              `${intelligenceBase}/api/intelligence/lighting-activity?zone=${encodeURIComponent(zone)}&hours=24&limit=5`,
              { cache: "no-store" },
            );
            if (r.ok) activityRes = await r.json();
          } catch (_) { /* tolerate */ }
          // Compose the chat-feed entry.
          const friendlyZone = zone.replace(/_/g, " ");
          const lines = [`**${friendlyZone}** — /why-light`];
          const formatLightValue = (state) => {
            if (!state) return "?";
            if (state.state === "off") return "off";
            const parts = [];
            if (state.color_temp_kelvin != null && isFinite(Number(state.color_temp_kelvin))) {
              parts.push(`${Math.round(Number(state.color_temp_kelvin))}K`);
            }
            if (state.brightness_pct != null && isFinite(Number(state.brightness_pct))) {
              parts.push(`${Math.round(Number(state.brightness_pct))}%`);
            }
            return parts.length ? parts.join(" ") : (state.state || "?");
          };
          if (classifier) {
            const stateNow = classifier.state || "unknown";
            const a = classifier.attributes || {};
            const predBri = a.predicted_brightness_pct;
            const dwellMs = a.dwell_ms;
            const lastManualAt = a.last_manual_at;
            lines.push(
              `current state: ${stateNow}` +
              (predBri != null ? ` (predicted ${predBri}%)` : "") +
              (dwellMs != null ? ` · dwell ${dwellMs}ms` : "") +
              (lastManualAt ? ` · last manual: ${lastManualAt}` : ""),
            );
          } else {
            lines.push(`classifier sensor unavailable (${sensorId})`);
          }
          const overrides = (overridesRes && overridesRes.data) || [];
          if (overrides.length > 0) {
            lines.push(`last 24h: ${overrides.length} manual override${overrides.length === 1 ? "" : "s"} (showing last 3)`);
            const recent = overrides.slice(-3);
            for (const ov of recent) {
              const ts = ov.ts || "?";
              const ap = ov.actual_pct != null ? `${ov.actual_pct}%` : "?";
              const pp = ov.predicted_pct != null ? `${ov.predicted_pct}%` : "?";
              const shadow = ov.shadow_mode ? " (shadow)" : "";
              const reason = ov.debug_match_reason && ov.debug_match_reason !== "none"
                ? ` · ${ov.debug_match_reason}` : "";
              lines.push(`  • ${ts} — actual ${ap} vs predicted ${pp}${shadow}${reason}`);
            }
          } else {
            lines.push("no manual overrides in the last 24h");
          }
          // M2.3 — latest pending_preference for the zone. Concise: 1-3 lines.
          // Surfaces provenance (natural vs forced trigger) and prediction
          // mismatch warning when present. Full record stays in meta.whyLight.
          const pending = (pendingRes && pendingRes.entries) || [];
          const latestPending = pending.length > 0 ? pending[pending.length - 1] : null;
          if (latestPending) {
            const pts = latestPending.ts || "?";
            const cap = (latestPending.captured_state && latestPending.captured_state.brightness_pct);
            const prov = (latestPending.capture_provenance && latestPending.capture_provenance.capture_trigger) || "?";
            const provTag = prov === "vacancy_settle" ? "natural" : (prov === "manual_automation_trigger" ? "manually triggered" : prov);
            lines.push(`latest preference capture: ${pts} @ ${cap != null ? cap + "%" : "?"} (${provTag})`);
            const consistency = latestPending.prediction_consistency || {};
            const mismatch = consistency.prediction_mismatch_pct;
            if (mismatch != null && Math.abs(mismatch) > 10) {
              const primaryPct = consistency.primary_prediction_pct;
              const wouldPct = consistency.would_have_done_brightness_pct;
              lines.push(`  ⚠️ prediction mismatch ${mismatch}% — classifier predicted ${primaryPct}% but deviation cache had ${wouldPct}%`);
            }
            const occ = latestPending.occupancy || {};
            if (occ.state != null && occ.age_s != null) {
              const flickerParts = [];
              if (occ.age_s < 10) flickerParts.push("⚠ unstable at capture");
              if (occ.flicker_count_5min != null && occ.flicker_count_5min >= 3) flickerParts.push(`flicker x${occ.flicker_count_5min}/5min`);
              const flickerNote = flickerParts.length ? " " + flickerParts.join(", ") : "";
              lines.push(`  occupancy at capture: ${occ.state} for ${occ.age_s}s${flickerNote}`);
            }
            // M4: ONE debug-mode-only line surfacing dedupe + provenance metadata.
            // Keeps normal output uncluttered; appears only when /debug is on.
            if (typeof debugMode !== "undefined" && debugMode) {
              const evid = latestPending.evidence_id || "<absent>";
              const dkey = latestPending.dedupe_key || "<absent>";
              const dwin = latestPending.dedupe_window_s != null ? latestPending.dedupe_window_s + "s" : "?";
              const sup = latestPending.capture_suppressed_count != null ? latestPending.capture_suppressed_count : "?";
              const relOv = latestPending.related_override_context_id || "<none>";
              lines.push(`  [debug] evid=${evid} dedupe_key=${dkey} window=${dwin} suppressed_before_emit=${sup} related_override=${relOv}`);
            }
          } else {
            lines.push("no pending preferences captured for this zone yet");
          }
          const activity = (activityRes && activityRes.episodes) || [];
          if (activity.length > 0) {
            const summary = activityRes.summary || {};
            const totalEpisodes = summary.episode_count || activity.length;
            lines.push(`recent light changes: ${totalEpisodes} episode${totalEpisodes === 1 ? "" : "s"} (showing last 3)`);
            for (const ep of activity.slice(0, 3)) {
              const from = formatLightValue(ep.first_state);
              const to = formatLightValue(ep.last_state);
              const source = String(ep.source_class || "unknown_source").replace(/_/g, " ");
              const interp = String(ep.interpretation || "not_used_for_learning").replace(/_/g, " ");
              const folded = ep.event_count > 1 ? ` Â· ${ep.event_count} raw events` : "";
              lines.push(`  â€¢ ${ep.end_ts || "?"} â€” ${from} â†’ ${to} Â· ${source} Â· ${interp}${folded}`);
            }
          } else {
            lines.push("no universal lighting activity episodes ingested yet");
          }
          const decisions = (decisionsRes && decisionsRes.entries) || [];
          if (decisions.length > 0) {
            lines.push(`last classifier transitions (newest first, up to 5):`);
            const recent = decisions.slice(-5).reverse();
            for (const d of recent) {
              const ts = d.ts || "?";
              const from = d.from_state || "?";
              const to = d.to_state || "?";
              const bri = d.predicted && d.predicted.brightness_pct;
              lines.push(`  • ${ts} ${from} → ${to}${bri != null ? ` @ ${bri}%` : ""}`);
            }
          } else {
            lines.push("no shadow-log transitions in the last 24h");
          }
          addEvent({
            kind: "system",
            text: lines.join("\n"),
            tone: "info",
            meta: { whyLight: { zone, classifier, overrides, decisions, latestPending, activity } },
          });
        })();
        return true;
      }
      case "route-log":
      case "routes": {
        // Bulk-dump recent routing decisions from /config/external_routing.log
        // as RAW JSONL system events — select-all + copy + paste back to me
        // for offline analysis. Companion to /debug on (live one-liners).
        //   /route-log        → last 20 entries
        //   /route-log <N>    → last N (clamped 1..200 server-side)
        const n = Math.max(1, Math.min(parseInt(arg, 10) || 20, 200));
        if (!endpoint || !token) {
          addEvent({ kind: "system", text: "route-log · need /connect <url> <token> first", tone: "warn" });
          return true;
        }
        (async () => {
          try {
            const base = endpoint.replace(/\/+$/, "");
            const url = `${base}/api/extended_openai_conversation/routing_log?tail=${n}`;
            const r = await tauriFetch(url, {
              headers: { Authorization: `Bearer ${token}` },
              cache: "no-store",
            });
            if (!r.ok) {
              addEvent({ kind: "system", text: `route-log · http ${r.status}`, tone: "error" });
              return;
            }
            const data = await r.json();
            const entries = Array.isArray(data?.entries) ? data.entries : [];
            if (entries.length === 0) {
              addEvent({ kind: "system", text: "route-log · no routing entries yet", tone: "info" });
              return;
            }
            // One multi-line system event (not up to ~201 separate ones —
            // bulk per-line addEvent calls forced a render per entry).
            // Each entry stays raw single-line JSON, intentionally NOT
            // pretty-printed so the pasted text is parseable JSONL
            // (one entry per line).
            const lines = [`route-log · ${entries.length} entries (raw JSONL — select-all + copy):`];
            for (const e of entries) {
              lines.push(JSON.stringify(e));
            }
            addEvent({ kind: "system", text: lines.join("\n"), tone: "info" });
          } catch (err) {
            addEvent({ kind: "system", text: `route-log · fetch failed: ${err?.message || err}`, tone: "error" });
          }
        })();
        return true;
      }
      default:
        addEvent({ kind: "system", text: `unknown command: /${cmd}`, tone: "warn" });
        return true;
    }
    // NOTE: `dispatchExternal` is intentionally NOT in this deps array.
    // It's declared with `const` further down (after handleCommand) — a
    // direct reference here would hit the TDZ at render-eval time. The
    // function body resolves dispatchExternal via closure lookup AT
    // CALL time, by which point it's defined. Its identity is stable
    // (its own deps are [addEvent], itself stable), so omitting it
    // doesn't cause a memoization correctness issue.
  }, [addEvent, announceTravelReadiness, applyServiceProfile, connectTo, copyDebugBundle, copyRecoveryCommands, copyTravelBundle, currentTravelReadiness, debugMode, endpoint, ensureFeature, events, kokoroVoice, metricsBase, openAgentSurface, playScript, requestClearConfirm, runRemoteCheck, runTravelCheck, s2sBase, s2sToken, s2sVoice, sendToHA, spatialLayout, syncServiceStateFromResolver, token]);

  /* ── External Reasoning dispatch (see home-external.jsx) ─────────────
   *
   * Single entry point for any external-routed message. Responsibilities:
   *   1. Cancel any in-flight external stream via the shared AbortController.
   *   2. Echo the user's text as a "user" event (same as the local path).
   *   3. Inject a "thinking" placeholder while waiting for first chunk.
   *   4. Append an empty external event and stream chunks into it by id.
   *   5. On done/error, finalize the streaming flag and surface state.
   *
   * Private home context is NEVER added here — the function passes only
   * `text` to window.askExternal. The "no leakage by construction"
   * invariant lives in this signature. */
  const dispatchExternal = useCallback((text, scoped) => {
    const {addEvent,setEvents}=scoped || legacyChatOutput;
    if (!text || !text.trim()) return;
    // 1. Cancel any prior stream.
    if (!scoped && currentExternalCtrlRef.current) {
      try { currentExternalCtrlRef.current.abort(); } catch {}
      currentExternalCtrlRef.current = null;
    }
    // 2. User echo.
    addEvent({ kind: "user", text });
    // 3. Thinking placeholder.
    const thinkingId = `e-thinking-${Date.now()}`;
    setEvents((prev) => [
      ...prev,
      { id: thinkingId, time: fmtTime(), kind: "thinking", text: "asking external model…" },
    ]);
    // 4. External event (created empty; chunks fill it).
    const externalId = `e-external-${Date.now()}`;
    if(!scoped)currentExternalEventIdRef.current = externalId;
    setEvents((prev) => [
      ...prev,
      { id: externalId, time: fmtTime(), kind: "external", text: "", streaming: true,
        ...(scoped && window.getExternalProvider?.()?.id==="openai" ? {providerName:"OpenAI"} : {}) },
    ]);
    // Helpers to mutate the in-flight event by id (avoids accidentally
    // mutating events appended by other paths during the stream).
    const appendDelta = (delta) => {
      scoped?.land();scoped?.partial();
      setEvents((prev) => prev.map((e) =>
        e.id === externalId ? { ...e, text: mergeStreamingText(e.text, delta || "") } : e,
      ));
    };
    const finalize = (extra) => {
      const fixed = extra && typeof extra.text === "string"
        ? { ...extra, text: normalizeChatEventText(extra.text) }
        : extra;
      setEvents((prev) => prev
        .filter((e) => e.id !== thinkingId)
        .map((e) => e.id === externalId
          ? { ...e, ...(fixed || {}), text: normalizeChatEventText((fixed && fixed.text) || e.text || ""), streaming: false }
          : e),
      );
    };
    const replaceWithError = (msg, tone) => {
      setEvents((prev) => prev
        .filter((e) => e.id !== thinkingId && e.id !== externalId)
        .concat([{ id: nextId(), time: fmtTime(), kind: "system", text: msg, tone: tone || "warn" }]),
      );
    };
    // 5. Dispatch.
    const ctrl = new AbortController();
    scoped?.setCancel(()=>ctrl.abort());
    if(!scoped)currentExternalCtrlRef.current = ctrl;
    if (!window.askExternal) {
      if(scoped){scoped.fail();return;}
      replaceWithError("external module not loaded — rebuild required", "error");
      return;
    }
    return window.askExternal(
      text,
      {
        onChunk: ({ delta }) => appendDelta(delta || ""),
        onDone: (_res) => {
          scoped?.land();
          finalize({});
          if (currentExternalCtrlRef.current === ctrl) currentExternalCtrlRef.current = null;
        },
        onError: (err) => {
          if(scoped){scoped.fail();if(currentExternalCtrlRef.current===ctrl)currentExternalCtrlRef.current=null;return;}
          const code = (err && err.code) || (err && err.message) || "unknown";
          const friendly =
            code === "not_configured" ? "external reasoning is not configured — use /external set-key" :
            code === "auth_failed"    ? "external provider auth failed — rotate key with /external set-key" :
            code === "rate_limited"   ? "external provider rate-limited — try again shortly" :
            code === "unreachable"    ? "external provider unreachable — check connection or use /local" :
            code === "aborted"        ? null /* user cancelled — silent */ :
            code === "transient"      ? "external provider transient error" :
                                         `external request failed (${code})`;
          if (friendly === null) {
            // Aborted: keep partial text but mark non-streaming with a hint.
            setEvents((prev) => prev
              .filter((e) => e.id !== thinkingId)
              .map((e) => e.id === externalId ? { ...e, streaming: false, text: (e.text || "") + " (cancelled)" } : e),
            );
          } else {
            replaceWithError(friendly, "error");
          }
          if (currentExternalCtrlRef.current === ctrl) currentExternalCtrlRef.current = null;
        },
      },
      ctrl.signal,
    ).catch(() => { /* onError above already handled */ });
  }, [addEvent]);

  const answerDirectLightStateQuestion = useCallback(async (text, {addEvent}=legacyChatOutput) => {
    if (!isDirectLightStateQuestion(text)) return false;
    addEvent({ kind: "user", text });
    if (sim.active) {
      addEvent({ kind: "system", text: "[sim] live Home Assistant state is mocked off", tone: "info" });
      return true;
    }
    const client = haClientRef.current;
    if (!client || connection !== "online" || typeof client.call !== "function") {
      addEvent({ kind: "system", text: "not connected - cannot read live light state", tone: "warn" });
      return true;
    }

    try {
      const modelNames = new Map();
      const apartmentSwitchIds = new Set();
      try {
        if (window.HomeApartmentData?.getModel && endpoint && token) {
          const aptModel = await window.HomeApartmentData.getModel({ endpoint, token, sim: false });
          for (const dev of aptModel?.devices || []) {
            const entityId = dev?.ha_entity_id;
            if (!entityId) continue;
            const domain = entityId.split(".")[0];
            if (domain !== "light" && domain !== "switch") continue;
            if (dev.name || dev.id) modelNames.set(entityId, dev.name || dev.id);
            if (domain === "switch") apartmentSwitchIds.add(entityId);
          }
        }
      } catch (e) {
        console.warn("[home] apartment light model lookup failed", e);
      }

      const states = await client.call({ type: "get_states" });
      const onStates = (states || [])
        .filter((state) => isLightOrLampState(state, apartmentSwitchIds))
        .filter((state) => state?.state === "on");
      const names = onStates
        .map((state) => friendlyStateName(state, modelNames))
        .filter(Boolean)
        .sort((a, b) => a.localeCompare(b));
      const switchBacked = onStates.some((state) => String(state?.entity_id || "").startsWith("switch."));
      const textOut = names.length
        ? `I checked Home Assistant just now. ${switchBacked ? "Lights and switch-backed lamps" : "Lights"} currently on: ${names.join(", ")}.`
        : "I checked Home Assistant just now. No light entities or apartment switch-backed lamps are on.";
      addEvent({ kind: "home", text: textOut });
    } catch (e) {
      console.warn("[home] live light state lookup failed", e);
      addEvent({ kind: "system", text: `could not read live light state - ${e?.message || "Home Assistant query failed"}`, tone: "warn" });
    }
    return true;
  }, [addEvent, connection, endpoint, sim.active, token]);

  const cameraQueryGenerationRef = useRef(0);
  const [conversationHome, setConversationHome] = useState(() => window.HomeSpatialViewport?.getSelectedSiteId?.() || 'echo');
  const conversationHomeRef = useRef(conversationHome);
  const selectConversationHome = useCallback((next) => {
    if (!['echo', 'victoria'].includes(next) || next === conversationHomeRef.current) return;
    window.HomePersonalMemory?.reset(); window.HomeLightingControl?.reset();
    conversationHomeRef.current = next;
    setConversationHome(next);
    cameraQueryGenerationRef.current++;
    window.HomeCameraQuery?.reset();
    window.HomeSpatialViewport?.selectSite?.(next);
  }, []);
  // "auto": a command naming no home goes to the home you are viewing (an
  // attached chip's home, else the Apartment's home), else the home you are in
  // (device network, then phone zone), else the last home acted on. A
  // hand-picked home wins over the view and lasts for this tab only.
  const [homeChoice, setHomeChoice] = useState('auto');
  const homeChoiceRef = useRef('auto');
  const [autoHome, setAutoHome] = useState(null);
  const chooseHome = useCallback((next) => {
    if (!['auto', 'echo', 'victoria'].includes(next)) return;
    homeChoiceRef.current = next;
    setHomeChoice(next);
    if (next !== 'auto') selectConversationHome(next);
  }, [selectConversationHome]);
  useEffect(() => {
    if (!window.HG_WEB_MODE || !window.HomeLightingControl?.resolveHome) return;
    let live = true;
    const refresh = () => {
      if (homeChoiceRef.current !== 'auto') return;
      window.HomeLightingControl.resolveHome('auto', { viewSite: viewSiteRef.current }).then(home => {
        if (!live || homeChoiceRef.current !== 'auto') return;
        setAutoHome(home);
      }).catch(() => {});
    };
    refresh();
    const timer = setInterval(refresh, 60000);
    window.addEventListener('focus', refresh);
    return () => { live = false; clearInterval(timer); window.removeEventListener('focus', refresh); };
  }, [homeChoice, viewSite]);
  const cameraEndpointRef = useRef(endpoint);
  useEffect(() => {
    const clear = () => {
      window.HomePersonalMemory?.reset(); window.HomeLightingControl?.reset();
      cameraQueryGenerationRef.current += 1;
      window.HomeCameraQuery?.reset({privateData:true});
      clearedEventsRef.current = null;
      setEvents(prev => prev.filter(event => !event.privateCameraContext));
    };
    clear();
    if(cameraEndpointRef.current !== endpoint) {
      cameraEndpointRef.current = endpoint;
      setConversationId(null);
    }
    return clear;
  }, [connection, endpoint, token]);
  useEffect(() => {
    let site=window.HomeSpatialViewport?.getSelectedSiteId();
    return window.HomeSpatialViewport?.subscribe(() => {
      const next=window.HomeSpatialViewport?.getSelectedSiteId();
      if(next===site) return;
      site=next;
      if (!['echo', 'victoria'].includes(next) || next === conversationHomeRef.current) return;
      window.HomePersonalMemory?.reset(); window.HomeLightingControl?.reset();
      conversationHomeRef.current=next;setConversationHome(next);
      cameraQueryGenerationRef.current++;
      window.HomeCameraQuery?.reset();
    });
  }, []);
  const clearPrivateCameraContext = useCallback(() => {
    window.HomePersonalMemory?.reset(); window.HomeLightingControl?.reset();
    cameraQueryGenerationRef.current++;
    window.HomeCameraQuery?.reset({privateData:true});
    clearedEventsRef.current=null;
    setEvents(prev=>prev.filter(e=>!e.privateCameraContext));
    denChatRegistry.current?.homes.forEach(session=>session.forgetPrivate());
  }, []);
  useEffect(() => {
    if(!window.HG_WEB_MODE) return;
    const check=()=>window.HomeCameraQuery?.validateAuthority(clearPrivateCameraContext);
    check();
    const timer=setInterval(check,30000);
    window.addEventListener('focus',check);
    window.addEventListener('pagehide',clearPrivateCameraContext);
    return ()=>{clearInterval(timer);window.removeEventListener('focus',check);window.removeEventListener('pagehide',clearPrivateCameraContext);};
  }, [clearPrivateCameraContext]);
  useEffect(() => {
    if (!window.HG_WEB_MODE || !denLayout || !denDrawerOpen || shellTab !== 'chat' || scopedConversation) return;
    const authority = window.HomeCameraQuery;
    if (!authority) return;
    let active = true, timer;
    const verify = async attempt => {
      await authority.validateAuthority(clearPrivateCameraContext);
      if (active && !authority.readAuthority() && attempt < 2) {
        timer = setTimeout(() => verify(attempt + 1), 750);
      }
    };
    // A cold room can overlap the first sign-in check with scan loading. Retry
    // only the verification while Chat is visible, without exposing a draft or receipt.
    void verify(0);
    return () => { active = false; clearTimeout(timer); };
  }, [denLayout, denDrawerOpen, shellTab, scopedConversation, clearPrivateCameraContext]);

  const runNaturalDeepLook = useCallback(async (text, scoped) => {
    const {addEvent}=scoped || legacyChatOutput;
    const api = window.HomeNaturalLook;
    if (!api || typeof api.runNaturalDeepLook !== "function") return false;
    const result = await api.runNaturalDeepLook(text, {
      addEvent,
      endpoint,
      ensureFeature,
      metricsBase,
      metricsBaseFromEndpoint,
      normalizeAnswer: normalizeChatEventText,
      perceptionHints: (window.HomeFrigatePerception?.freshPerceptionHints
        ? window.HomeFrigatePerception.freshPerceptionHints([
            ...frigatePerceptionHintsRef.current,
            ...events.filter((e) => !e.privateCameraContext && e.kind === "perception" && e.perception),
          ])
        : events.filter((e) => !e.privateCameraContext && e.kind === "perception" && e.perception).map((e) => e.perception)),
      roomContext,
      sendToHA:scoped?(text,options)=>sendToHA(text,{...options,chat:scoped}):sendToHA,
      simActive: sim.active,
      lookFullFrameRunner: window.HomeLookReasonRequest,
      lookRunner: window.HomeLookReasonZoomRequest,
    });
    return !!result?.handled;
  }, [addEvent, endpoint, ensureFeature, events, metricsBase, roomContext, sendToHA, sim.active]);

  /* ── Free-form user input ─────────────────────────────────────────── */
  const dispatchInput = useCallback(async (raw,scoped) => {
    const text = raw.trim();
    if (!text) return;
    const {addEvent}=scoped || legacyChatOutput;
    const submitKey = canonicalChatText(text);
    const now = Date.now();
    if (!scoped && submitKey && lastSubmittedTextRef.current.text === submitKey
        && now - lastSubmittedTextRef.current.ts < 1200) {
      return;
    }
    lastSubmittedTextRef.current = { text: submitKey, ts: now };
    if (text.startsWith("/")) {
      window.HomeCameraQuery?.reset();
      if(scoped){
        if(!scoped.job.question)scoped.land();
        if(/^\/undo-clear\s*$/i.test(text))return scoped.session.restore();
        return handleCommand(text,{...scoped,events:scoped.session.events,
          requestClearConfirm:()=>requestClearConfirm(scoped.session),
          sendToHA:(question,options)=>sendToHA(question,{...options,chat:scoped})});
      }
      setInput("");return handleCommand(text);
    }
    if(!scoped)setInput("");
    const chatAbout = chatAboutRef.current;
    if (chatAbout) {
      // Claim-first: the About chip's message ends here, before memory,
      // lighting control, cameras, the model or an external provider.
      window.HomeCameraQuery?.reset();
      addEvent({ kind: "user", text, about: chatAbout.label });
      addEvent(apartmentChatAboutReply(text, chatAbout, chatRoomRef.current));
      return;
    }
    const cameraQueryClient = haClientRef.current;
    const cameraQueryGeneration = cameraQueryGenerationRef.current;
    const current=()=>haClientRef.current===cameraQueryClient && cameraQueryGenerationRef.current===cameraQueryGeneration &&
      (!scoped || scoped.isVisible());
    // Chat aim proposals (APT-C04) go to the Apartment's shared Set/Discard
    // path and nowhere else: no lighting control, agent or service call.
    if (window.HomeApartmentChatAim?.run(text, { addEvent, bridge: shellStateRef.current?.aimBridge })) {
      window.HomeCameraQuery?.reset();
      return;
    }
    if (window.HomePersonalMemory?.run(text, {addEvent,
      isCurrent: current,
    })) {
      window.HomeCameraQuery?.reset();
      return;
    }
    // Cross-home lighting: commands that name a home, or name none while the
    // default home is Victoria, are handled here; the rest continue below.
    if (await window.HomeLightingControl?.run(text, {addEvent, homeChoice: scoped?'auto':homeChoiceRef.current, viewSite: scoped?.home || viewSiteRef.current,
      receiptScope:scoped?.session.receiptScope, receiptOwner:scoped?.session.addEvent, isCurrent: current,
      land:scoped?.land, setCancel:scoped?.setCancel, markLightingSent:scoped?.markLightingSent, simulated:sim.active,
    })) {
      window.HomeCameraQuery?.reset();
      return;
    }
    if(scoped && !current())return scoped.fail();
    if (window.HomeCameraQuery && await window.HomeCameraQuery.run(text, {
      addEvent, simActive: sim.active, homeChoice: scoped?.home || homeChoiceRef.current,viewSite:scoped?.home,
      validateAuthority: window.HG_WEB_MODE ? () => window.HomeCameraQuery.validateAuthority(clearPrivateCameraContext) : undefined,
      onAuthorityLoss: clearPrivateCameraContext,
      isCurrent: current,
    })) return;
    if(scoped && !current())return scoped.fail();
    if(scoped && !sim.active) {
      // The legacy readers below use one HA connection and a fixed camera list.
      // Only the registered home-specific resolvers above can attribute their answers here.
      if(isDirectLightStateQuestion(text)) {
        addEvent({kind:"home",text:"A complete light-state readout is unavailable for this home."});
        return;
      }
      if(window.HomeNaturalLook?.detectDeepLookIntent?.(text)) {
        addEvent({kind:"home",text:"A camera scan is unavailable for this request. Ask for a connected camera by home and room."});
        return;
      }
    }
    if (await answerDirectLightStateQuestion(text,scoped)) return;
    if(scoped && !current())return scoped.fail();
    if (await runNaturalDeepLook(text,scoped)) return;
    if(scoped && !current())return scoped.fail();
    // External Reasoning router: classify the text + dispatch externally
    // ONLY if (a) classifier returned "external" AND (b) the user has
    // enabled auto-routing AND (c) provider is configured. Otherwise
    // the local home agent handles it via sendToHA (unchanged path).
    let route = "local";
    try {
      const intent = window.classifyIntent ? window.classifyIntent(text) : "local";
      const enabled = (() => {
        try { return localStorage.getItem("hg-external-enabled") === "on"; }
        catch { return false; }
      })();
      const configured = window.isExternalConfigured
        ? window.isExternalConfigured()
        : !!(window.openaiProvider && window.openaiProvider.isConfigured());
      if (intent === "external" && enabled && configured) route = "external";
    } catch {}
    if (route === "external") {
      return dispatchExternal(text,scoped);
    } else {
      return sendToHA(text,{chat:scoped});
    }
  }, [handleCommand, requestClearConfirm, answerDirectLightStateQuestion, runNaturalDeepLook, sendToHA, dispatchExternal, addEvent, sim.active, setInput]);
  React.useLayoutEffect(()=>{
    if(!denAuthority)return;
    for(const session of denAuthority.homes.values())session.bind(dispatchInput,connection==='online',session===scopedConversation);
  },[denAuthority,scopedConversation,dispatchInput,connection]);
  const sendInput=useCallback((explicit,clientId)=>{
    const text=typeof explicit==='string'?explicit:input;
    return denScopeEnabled?scopedConversation?.submit(text,clientId):dispatchInput(text);
  },[denScopeEnabled,scopedConversation,dispatchInput,input]);
  const denChatSession={
    ready:!!scopedConversation,key:scopedConversation?.key || '',events:scopedConversation?.events || [],draft:input,setDraft:setInput,
    canSendOffline:scopedConversation?.canSendOffline,
    phase:scopedConversation?.phase || 'idle',failure:scopedConversation?.failure || '',working:!!scopedConversation?.getWorking(),
    activeTurnKey:scopedConversation?.getActiveTurnKey(),
    reason:scopedConversation?null:'Waiting for an authenticated Home session',
    queued:scopedConversation?.getQueued() || 0,connected:connection==='online' && !!scopedConversation,
    submit:sendInput,stop:()=>scopedConversation?.stop(),retry:event=>scopedConversation?.retry(event),
    clear:()=>requestClearConfirm(scopedConversation),anchor:scopedConversation?.anchor,setAnchor:value=>scopedConversation?.setAnchor(value),
  };

  /* ── Global keyboard shortcuts ─────────────────────────────────────── */
  useEffect(() => {
    const onKey = (e) => {
      const cmd = e.metaKey || e.ctrlKey;
      // Input-focus guard (labeler semantics — home-video-labeler.jsx):
      // while an INPUT/TEXTAREA/SELECT/contenteditable owns the keys, only
      // the Cmd/Ctrl+K jump-to-input branch may still run. Ctrl+L and
      // Cmd+. must never fire from inside a text field.
      const t = e.target;
      const editing = !!t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable);
      if (editing && !(cmd && (e.key === "k" || e.key === "K"))) return;
      if (cmd && e.key === ".") {
        e.preventDefault();
        if (denScopeEnabled) scopedConversation?.stop();
        else stopStreaming();
        return;
      }
      // Phase 7 destructive guard: Ctrl/Cmd+L no longer wipes instantly —
      // it arms a pending-confirm action card (confirm executes the wipe,
      // Escape/cancel dismisses it). On the web gateway the browser owns
      // Ctrl+L (address bar), so the branch is skipped entirely.
      if (cmd && (e.key === "l" || e.key === "L") && !window.HG_WEB_MODE) {
        e.preventDefault();
        if (!denScopeEnabled || scopedConversation) requestClearConfirm(scopedConversation);
        return;
      }
      if (cmd && (e.key === "k" || e.key === "K")) {
        e.preventDefault();
        // The InputRow's inner <input> is the only text field at top level.
        // Avoids needing a ref to thread through the component tree.
        // Target the command input by its accessible name — the old
        // class-based selector re-targeted whenever hg-focusable spread.
        const composer = denLayout && document.querySelector('[data-den-chat-composer] textarea');
        (composer || document.querySelector('input[aria-label="Command input"], input[placeholder]'))?.focus?.();
        return;
      }
      if (e.key === "Escape") {
        // Cancel any pending-confirm cards — but only when no overlay layer
        // is up. With a drawer/overlay open, Escape belongs to that layer
        // (HomeOverlay consumes it in capture phase; this guard covers the
        // one path it deliberately yields — a focused editable inside the
        // layer — so a card behind an overlay is never cancelled blind).
        if (window.HomeOverlay?.hasBlockingLayer?.()) return;
        if (denScopeEnabled && !scopedConversation) return;
        (scopedConversation?.setEvents || setEvents)((prev) => prev.map((ev) =>
          ev.kind === "action" && ev.status === "pending-confirm"
            ? { ...ev, status: "cancelled" }
            : ev
        ));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [requestClearConfirm, stopStreaming, denScopeEnabled, denLayout, scopedConversation]);

  // HomeOverlay's last-resort focus-restore target (used when a closing
  // overlay's opener has unmounted): the command input.
  useEffect(() => {
    window.HomeOverlay?.setFallbackFocus?.('input[aria-label="Command input"]');
  }, []);

  /* ── Voice mode: mic → HA STT → pipeline → HA TTS → speakers ─────────── */
  const voiceCtxRef = useRef(null);
  const voiceStreamRef = useRef(null);
  const voiceRunRef = useRef(null);
  const voiceTtsAudioRef = useRef(null);

  const stopVoiceMode = useCallback((newState = "inactive") => {
    try { voiceRunRef.current?.cancel?.(); } catch {}
    voiceRunRef.current = null;
    try { voiceStreamRef.current?.getTracks?.().forEach((t) => t.stop()); } catch {}
    voiceStreamRef.current = null;
    try { voiceCtxRef.current?.close?.(); } catch {}
    voiceCtxRef.current = null;
    setVoice({ state: newState });
  }, []);

  const startVoiceMode = useCallback(async () => {
    if (!haClientRef.current || connection !== "online") {
      addEvent({ kind: "system", text: "connect first to use voice", tone: "warn" });
      return;
    }
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          sampleRate: 16000,
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
        },
      });
    } catch (e) {
      console.error("[mic] getUserMedia failed:", e);
      setVoice({ state: "no-mic" });
      addEvent({ kind: "system", text: `mic unavailable · ${e?.message || e}`, tone: "warn" });
      return;
    }
    voiceStreamRef.current = stream;
    setVoice({ state: "listening" });

    // Build AudioContext at 16k for HA (browser will resample from device rate).
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const ctx = new AudioCtx({ sampleRate: 16000 });
    voiceCtxRef.current = ctx;

    // Local feedback while the user is still talking. The transcript
    // updates on stt-end; the SSE feed adds the assistant reply +
    // tool_calls afterward (dedupes against this voice event by text).
    const voiceId = nextId();
    setEvents((prev) => [...prev, {
      id: voiceId, kind: "voice", time: fmtTime(), text: "listening…",
    }]);

    const t0 = performance.now();

    const onVoiceEvent = (haEvent) => {
      if (!haEvent || !haEvent.type) return;
      console.log("[ha voice]", haEvent.type, haEvent.data);
      if (haEvent.type === "stt-end") {
        const transcript = normalizeChatEventText(haEvent.data?.stt_output?.text || "");
        if (transcript) {
          setEvents((prev) => prev.map((e) =>
            e.id === voiceId ? { ...e, text: transcript } : e
          ));
        }
        setVoice({ state: "processing" });
        return;
      }
      if (haEvent.type === "intent-end") {
        const { convId } = extractIntentEnd(haEvent);
        if (convId && cameraEndpointRef.current === endpoint) setConversationId(convId);
        return;
      }
      if (haEvent.type === "tts-end") {
        // Audio is reachable via HA at /api/tts_proxy/<url>. Play it.
        const u = haEvent.data?.tts_output?.url || haEvent.data?.tts_output?.media_id;
        if (u) {
          setVoice({ state: "speaking" });
          const audioUrl = u.startsWith("/") ? (endpoint.replace(/\/+$/, "") + u) : u;
          try {
            const a = new Audio(audioUrl);
            voiceTtsAudioRef.current = a;
            a.onended = () => { setVoice({ state: "inactive" }); };
            a.onerror = () => { setVoice({ state: "inactive" }); };
            // HA may serve audio with the long-lived token in cookies; if not,
            // we can pre-fetch with auth and play a blob.
            a.play().catch((err) => {
              console.error("[tts play]", err);
              addEvent({ kind: "system", text: `tts playback blocked · ${err.message}`, tone: "warn" });
              setVoice({ state: "inactive" });
            });
          } catch (e) {
            console.error("[tts]", e);
            setVoice({ state: "inactive" });
          }
        } else {
          setVoice({ state: "inactive" });
        }
        return;
      }
      if (haEvent.type === "error") {
        addEvent({ kind: "system", text: haEvent.data?.message || "voice pipeline error", tone: "error" });
      }
    };

    const run = haClientRef.current.runVoicePipeline({
      onEvent: onVoiceEvent,
      conversationId,
    });
    voiceRunRef.current = run;

    // Wait for the handler id, then start streaming PCM frames from mic.
    let handlerReady = false;
    run.audioHandlerReady.then(() => { handlerReady = true; }).catch((e) => {
      console.error("[voice handler]", e);
      stopVoiceMode("inactive");
    });

    // Stream audio via AudioWorklet if available, fall back to ScriptProcessor.
    // We capture, convert float32 → int16 LE, and ship as binary frames.
    const source = ctx.createMediaStreamSource(stream);
    const FRAME_SIZE = 4096;
    let processorNode;
    try {
      // ScriptProcessor is deprecated but ubiquitous; AudioWorklet would need
      // a separate module file. For v0.1 simplicity, ScriptProcessor is fine.
      processorNode = ctx.createScriptProcessor(FRAME_SIZE, 1, 1);
    } catch (e) {
      console.error("[audio] no processor", e);
      stopVoiceMode("no-mic");
      return;
    }
    processorNode.onaudioprocess = (e) => {
      if (!handlerReady || !run) return;
      const f32 = e.inputBuffer.getChannelData(0);
      const i16 = new Int16Array(f32.length);
      for (let i = 0; i < f32.length; i++) {
        const v = Math.max(-1, Math.min(1, f32[i]));
        i16[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
      }
      run.sendAudioChunk(new Uint8Array(i16.buffer));
    };
    source.connect(processorNode);
    // Route to a silent destination so the script-processor stays alive
    // without re-routing the mic to the speakers (would echo).
    const muteGain = ctx.createGain();
    muteGain.gain.value = 0;
    processorNode.connect(muteGain);
    muteGain.connect(ctx.destination);

    // When the run completes, clean up the mic.
    run.done.finally(() => {
      try { source.disconnect(); processorNode.disconnect(); muteGain.disconnect(); } catch {}
      try { stream.getTracks().forEach((t) => t.stop()); } catch {}
      voiceStreamRef.current = null;
      voiceRunRef.current = null;
      // Do NOT set inactive here — let tts-end's audio onended handler do it,
      // so the speaking state lasts through playback.
      setMetrics((prev) => ({
        ...prev,
        e2e: Math.round(performance.now() - t0),
      }));
    });
  }, [connection, conversationId, addEvent, endpoint, stopVoiceMode]);

  /* ── Experimental S2S voice mode (via personaplex-bridge) ─────────────
   * Runs in parallel to the HA voice pipeline — toggled by `/s2s on`.
   * Same MicButton/voice-state UI, but audio is routed through the
   * bridge WS and the bridge speaks back through Web Audio directly
   * (no HA TTS, no Voice PE). Chat-tee teeing keeps text turns in
   * the same conversation feed. */
  const s2sRunRef = useRef(null);
  // Id of the "listening… (s2s)" placeholder bubble until the first user
  // transcript claims it. Lets the stop/failure paths remove a still-unclaimed
  // placeholder instead of leaving a stray "listening…" line in the chat.
  const s2sPlaceholderRef = useRef(null);
  const voiceOwner=useRef(null);
  const stopS2sMode = useCallback((newState = "inactive") => {
    const owner=voiceOwner.current;voiceOwner.current=null;
    try { s2sRunRef.current?.stop?.(); } catch (e) { /* noop */ }
    s2sRunRef.current = null;
    const staleId = s2sPlaceholderRef.current;
    if (staleId != null) {
      s2sPlaceholderRef.current = null;
      (owner?.session?.setEvents || setEvents)((prev) => prev.filter((e) => e.id !== staleId));
    }
    setVoice({ state: newState });
    setS2sMode(false);
  }, []);
  const startS2sMode = useCallback(async () => {
    const session=scopedConversationRef.current;
    const {addEvent,setEvents}=session || legacyChatOutput;
    const owner={session};voiceOwner.current=owner;
    const current=()=>!session || voiceOwner.current===owner && scopedConversationRef.current===session;
    if (window.homeVoiceEnabled?.() !== true) {
      addEvent({ kind: "system", text: "Voice is disabled. Type a message instead.", tone: "info" });
      return;
    }
    if (!window.startS2SRun) {
      addEvent({ kind: "system", text: "s2s module not loaded", tone: "warn" });
      return;
    }
    const base = s2sBase || s2sBaseFromEndpoint(endpoint);
    if (!base) {
      addEvent({ kind: "system", text: "set bridge url with /s2s <url>", tone: "warn" });
      return;
    }
    setS2sMode(true);
    setVoice({ state: "listening" });
    const placeholderId = nextId();
    s2sPlaceholderRef.current = placeholderId;
    setEvents((prev) => [...prev, {
      id: placeholderId, kind: "voice", time: fmtTime(), text: "listening… (s2s)",
    }]);
    const t0 = performance.now();
    let lastUserText = "";
    // One s2s session can produce MANY utterances. The placeholder above
    // gets claimed by the FIRST user transcript; every subsequent utterance
    // appends a fresh voice bubble. Without this, the same id was reused
    // for every transcript and each new utterance overwrote the last —
    // so the chat appeared to "replace what I said with my next question".
    let placeholderClaimed = false;
    let run;
    try {
      run = await window.startS2SRun({
        s2sBase: base,
        s2sToken: s2sToken || undefined,
        voicePrompt: s2sVoice || undefined,
        kokoroVoice: kokoroVoice || undefined,
        conversationId:session?session.convId:conversationId,
        onState: (state, message) => {
          if(!current())return;
          // Forward states from the bridge. New states from May 2026:
          //   transcribing → Parakeet end-of-utterance, transcript in flight
          //   thinking     → LLM is generating the response
          //   ready        → voice mode active but idle (banner shows
          //                  "voice mode — tap mic to speak")
          //   error        → mic/WS/TTS failure — banner shows retry CTA
          // `processing` from older bridges maps to `thinking` for clarity.
          if (state === "listening") setVoice({ state: "listening" });
          else if (state === "transcribing") setVoice({ state: "transcribing" });
          else if (state === "thinking" || state === "processing") setVoice({ state: "thinking" });
          else if (state === "speaking") setVoice({ state: "speaking" });
          else if (state === "ready") setVoice({ state: "ready" });
          else if (state === "error") setVoice({ state: "error", message: message || "voice error" });
          else if (state === "idle" || state === "inactive") setVoice({ state: "inactive" });
        },
        onTranscript: (role, rawText, partial) => {
          if(!current())return;
          if (!rawText) return;
          // Apply Tauri-side ASR correction at the s2s bridge transcript
          // entry point so the same canonical text reaches the dedup
          // helpers regardless of which source fires first (s2s bridge
          // vs HA WS conversation.finished). Without this, the bridge's
          // raw Parakeet output ("Marcella") and HA's corrected output
          // ("Marcelo") render as two different bubbles for one utterance.
          const text = normalizeChatEventText(rawText);
          if (role === "user") {
            // User-side partials still ignored: the Parakeet transcript
            // arrives all at once at end-of-utterance, no streaming.
            if (partial) return;
            lastUserText = text;
            if (!placeholderClaimed) {
              // First utterance — replace the "listening…" placeholder. Clear
              // the ref too: once claimed it is a real transcript bubble and
              // stopS2sMode must not remove it.
              placeholderClaimed = true;
              s2sPlaceholderRef.current = null;
              setEvents((prev) => prev.map((e) =>
                e.id === placeholderId ? { ...e, text } : e
              ));
            } else {
              // Subsequent utterance — append a fresh voice bubble so the
              // previous transcript stays in the chat. Dedup against
              // recent user bubbles to avoid double-render when both the
              // bridge SSE and conversation.finished WS fire.
              setEvents((prev) => {
                if (findRecentUserIdx(prev, text, 8) !== -1) return prev;
                return [...prev, {
                  id: nextId(), kind: "voice", time: fmtTime(), text,
                }];
              });
            }
            return;
          }
          // Assistant transcript: stream partials so the UI updates as
          // PersonaPlex speaks instead of dumping the whole utterance at
          // end-of-speech (PersonaPlex can ramble for 60+ seconds).
          if (role === "assistant") {
            const cleanText = normalizeChatEventText(text || "");
            if (partial) {
              setEvents((prev) => {
                // Append/replace the live streaming home event for this turn.
                const last = prev[prev.length - 1];
                if (last && last.kind === "home" && last.streaming) {
                  return [...prev.slice(0, -1), { ...last, text: cleanText }];
                }
                const newId = nextId();
                streamingIds.current.add(newId);
                return [...prev, {
                  id: newId,
                  kind: "home",
                  time: fmtTime(),
                  text: cleanText,
                  streaming: true,
                }];
              });
              return;
            }
            // Final: lock in the last streaming home event (or add a new
            // one if none exists yet).
            setEvents((prev) => {
              const last = prev[prev.length - 1];
              if (last && last.kind === "home" && last.streaming) {
                streamingIds.current.delete(last.id);
                return [...prev.slice(0, -1), { ...last, text: cleanText, streaming: false }];
              }
              // Dedup against recent assistant bubbles: HA WS event and
              // s2s bridge can both fire for the same turn.
              const existingIdx = findAssistantDuplicateIdx(prev, cleanText, "home", 60);
              if (existingIdx !== -1) {
                const existing = prev[existingIdx];
                if (existing?.streaming) streamingIds.current.delete(existing.id);
                return prev.map((e, i) => i === existingIdx
                  ? { ...e, text: settleAssistantFinalText(e.text, cleanText), streaming: false }
                  : e);
              }
              return [...prev, {
                id: nextId(),
                kind: "home",
                time: fmtTime(),
                text: cleanText,
              }];
            });
            setMetrics((prev) => ({
              ...prev,
              e2e: Math.round(performance.now() - t0),
            }));
          }
        },
        onError: (msg) => {
          if(!current())return;
          addEvent({ kind: "system", text: `s2s · ${msg}`, tone: "error" });
          setVoice({ state: "inactive" });
        },
        onIdentity: (msg) => {
          if(!current())return;
          // Phase 1: face-rec match (or identity_clear when name is null).
          if (!msg.name) {
            // identity_clear — drop the pill if it's for the current camera.
            setIdentity((cur) => (cur && cur.camera === msg.camera ? null : cur));
            return;
          }
          setIdentity({
            name: msg.name,
            camera: msg.camera,
            score: msg.score,
            confidence_band: msg.confidence_band,
            ts: msg.ts,
            first_seen_today: !!msg.first_seen_today,
          });
        },
        onPresence: (msg) => {
          if(!current())return;
          // Phase 1: person.<X> arrival. Triggers WelcomeBanner with the
          // strong arrival path (always fires, ignores welcomedAt cooldown).
          if (msg.event === "arrived") {
            setArrival({
              display_name: msg.display_name,
              person: msg.person,
              ts: msg.ts,
            });
          }
        },
        onMedia: (msg) => {
          if(!current())return;
          // Phase 2: media_player.* state change broadcast from bridge.
          if (msg.event === "active" && msg.room) {
            setMedia((cur) => ({
              ...cur,
              [msg.room]: {
                entity_id: msg.entity_id,
                state: msg.state,
                app_name: msg.app_name,
                title: msg.title,
                artist: msg.artist,
                category: msg.category,
                ts: msg.ts,
              },
            }));
          } else if (msg.event === "cleared" && msg.room) {
            setMedia((cur) => {
              if (cur[msg.room] && cur[msg.room].entity_id === msg.entity_id) {
                const { [msg.room]: _drop, ...rest } = cur;
                return rest;
              }
              return cur;
            });
          }
        },
      });
    } catch (err) {
      if(!current())return;
      // Bridge/WS/mic startup failure. Without this guard the UI stayed
      // stuck on "listening…" forever — voice state never reset and the
      // placeholder bubble never cleared (audit: s2s stuck-listening).
      s2sRunRef.current = null;
      s2sPlaceholderRef.current = null;
      const raw = (err && err.message) || String(err || "");
      const reason = raw.replace(/^\s*\w*Error:\s*/, "").trim() || "unknown error";
      setEvents((prev) => {
        const errEvent = {
          id: nextId(), kind: "system", time: fmtTime(), tone: "error",
          text: `voice session failed — ${reason}; tap the mic to retry`,
        };
        // Replace the still-unclaimed placeholder in place; if it was
        // already claimed by a real transcript, append instead.
        const idx = placeholderClaimed ? -1 : prev.findIndex((e) => e.id === placeholderId);
        if (idx === -1) return [...prev, errEvent];
        return prev.map((e, i) => (i === idx ? errEvent : e));
      });
      setVoice({ state: "inactive" });
      setS2sMode(false);
      return;
    }
    if(!current()){run?.stop?.();return;}
    s2sRunRef.current = run;
  }, [s2sBase, s2sToken, s2sVoice, kokoroVoice, endpoint, conversationId, addEvent]);

  /* Phase 1.5: every mic-tap goes through the s2s flow. The dedicated
   * "voice mode toggle" is retired — mic-tap IS the voice trigger. Tap
   * to enter (open WS, start listening), tap again to cancel mid-turn.
   * The bridge defaults voice_mode=true on attach so we don't need a
   * separate set_voice_mode message. */
  const toggleMic = useCallback(() => {
    if (window.homeVoiceEnabled?.() !== true) {
      stopS2sMode("inactive");
      return;
    }
    const idle = voice.state === "inactive" || voice.state === "no-mic";
    if (idle) startS2sMode();
    else stopS2sMode("inactive");
  }, [voice.state, startS2sMode, stopS2sMode]);
  React.useLayoutEffect(()=>{
    if(voiceOwner.current?.session && voiceOwner.current.session!==scopedConversation)stopS2sMode('inactive');
  },[scopedConversation,stopS2sMode]);

  /* ── Single source of truth: SSE feed from the chat-tee sidecar ────────
   *
   * The sidecar proxies vLLM and broadcasts every chat completion — user
   * text, assistant text, tool_calls. With HA's prefer_local_intents set
   * to false, every turn (typed, voice mode, Voice PE) routes through the
   * LLM, so this stream carries the full conversation history regardless
   * of where it originated.
   *
   * Dedup with locally-rendered events: when the SSE event's user_msg
   * matches the most-recent user/voice event in the feed, we skip the
   * user side (keeps instant feedback for typed turns) and add the rest. */
  const seenSsEvents = useRef(new Set());
  useEffect(() => {
    if (sim.active) return undefined; // Sim Mode: no SSE subscription
    if (apartmentNetworkPriority) return undefined;
    if (connection !== "online") return undefined;
    const base = metricsBase || metricsBaseFromEndpoint(endpoint);
    // Phase 1.5 one-time warning: if the saved metricsBase points at the
    // HAOS host (where nothing serves :8092), the SSE feed will silently
    // fail. Most likely cause: a fresh install hit the old fallback
    // before we fixed it. Surface this in the console so users find it
    // when debugging "no perception events / no identity pill".
    try {
      const haHost = endpoint ? new URL(endpoint.replace(/^ws/, "http")).hostname : null;
      const baseHost = base ? new URL(base).hostname : null;
      if (metricsBase && haHost && baseHost === haHost && base.endsWith(":8092")) {
        console.warn(
          "[home] metricsBase points at the HA host (%s:8092). The sidecar runs on the AI box, not HAOS. Run /metrics http://<ai-box-ip>:8092 if SSE feed isn't working.",
          haHost,
        );
      }
    } catch {}
    let es;
    try {
      es = new EventSource(`${base}/conversations/stream?backfill_n=0`);
    } catch (e) {
      console.warn("[sse] not supported:", e);
      return undefined;
    }
    console.log("[sse] subscribing to", `${base}/conversations/stream`);
    es.onopen = () => console.log("[sse] open");
    es.onmessage = (ev) => {
      let entry;
      try { entry = JSON.parse(ev.data); }
      catch { return; }
      // Background camera jobs are not user turns, proactive replies or actions.
      if (isBackgroundPerceptionTurn(entry)) return;
      console.log("[sse] event", entry);
      // Phase 1: identity / presence events come through the SSE pipe
      // too (so text-only mode still gets the UX). Dispatch to the same
      // setters the WS handler uses and return early — these events
      // carry no chat text and shouldn't enter the events feed.
      if (entry.source === "s2s:identity" && entry.identity) {
        const i = entry.identity;
        if (i.type === "identity_clear") {
          setIdentity((cur) => (cur && cur.camera === i.camera ? null : cur));
        } else if (i.type === "identity" && i.name) {
          setIdentity({
            name: i.name, camera: i.camera, score: i.score,
            confidence_band: i.confidence_band, ts: i.ts,
            first_seen_today: !!i.first_seen_today,
          });
          // Frigate face-rec → the proactive coordinator. This is the
          // PRIMARY stage-2 arrival-confirmation transport (it self-gates:
          // only acted on while an arrival is pending).
          proactiveCoord.observeIdentity(i);
        }
        return;
      }
      if (entry.source === "s2s:presence" && entry.presence) {
        const p = entry.presence;
        if (p.event === "arrived") {
          setArrival({
            display_name: p.display_name, person: p.person, ts: p.ts,
          });
        }
        return;
      }
      if (entry.source === "s2s:media" && entry.media) {
        const m = entry.media;
        if (m.event === "active" && m.room) {
          setMedia((cur) => ({
            ...cur,
            [m.room]: {
              entity_id: m.entity_id,
              state: m.state,
              app_name: m.app_name,
              title: m.title,
              artist: m.artist,
              category: m.category,
              ts: m.ts,
            },
          }));
        } else if (m.event === "cleared" && m.room) {
          setMedia((cur) => {
            // Only clear if the room's current entry was THIS entity.
            // Another entity in the same room (e.g. living_room has
            // both Apple TV + Sonos) shouldn't be wiped.
            if (cur[m.room] && cur[m.room].entity_id === m.entity_id) {
              const { [m.room]: _drop, ...rest } = cur;
              return rest;
            }
            return cur;
          });
        }
        return;
      }
      // Proactive presence / room-entry events — the bridge SSE FALLBACK
      // transport (the primary is the homeai_proactive HA-WS subscription
      // the coordinator opens itself). Dispatch + early-return like the
      // identity/presence/media branches above — these carry no chat text.
      if (entry.source === "s2s:proactive" && entry.proactive) {
        proactiveCoord.ingestEvent(
          window.normalizeProactiveEvent(entry.proactive, "sse")
        );
        return;
      }
      const dedup = entry.id || `${entry.ts}-${(entry.user || "").slice(0, 30)}`;
      if (seenSsEvents.current.has(dedup)) return;
      seenSsEvents.current.add(dedup);
      if (seenSsEvents.current.size > 200) {
        seenSsEvents.current = new Set(Array.from(seenSsEvents.current).slice(-100));
      }
      // If a proactive follow-up window is open, this user turn is (probably)
      // the reply — hand the text to the coordinator. It self-gates on phase,
      // so this is a no-op unless a follow-up is actually being awaited.
      if (entry.user) proactiveCoord.observeUserTurn(entry.user, { ts: entry.ts });

      // Flatten tool_calls into action cards. Extended OpenAI Conv's
      // `execute_services` wraps a list of HA service calls — split into one
      // card per unique {domain.service}, aggregating targets.
      const actionCards = [];
      for (const tc of entry.tool_calls || []) {
        const fn = tc.function || {};
        const name = fn.name || "tool";
        const parsed = fn.arguments_parsed
          || (() => { try { return JSON.parse(fn.arguments || "{}"); } catch { return {}; } })();

        if (name === "execute_services" && parsed && Array.isArray(parsed.list)) {
          if (shouldSuppressActionCardsForToolCall(name, parsed)) {
            actionCards.push({
              id: nextId(), kind: "tool", time: fmtTime(),
              name,
              args: parsed,
              status: "blocked",
              latency: null,
              note: "travel mode blocked lighting output",
            });
            continue;
          }
          // Group by service key to coalesce many entity actions into one card.
          const groups = new Map();
          for (const call of parsed.list) {
            const dom = call.domain || "";
            const svc = call.service || "";
            const key = `${dom}.${svc}`;
            if (!groups.has(key)) groups.set(key, {
              service: key, targets: new Set(), attrsList: [],
              // Per-kind target sets — kept SEPARATE so the control-card
              // ActionContext knows entity vs area vs device (the flat
              // `targets` set discards that). See plan Adversarial #2.
              entityTargets: new Set(), areaTargets: new Set(), deviceTargets: new Set(),
            });
            const g = groups.get(key);
            const sd = call.service_data || {};
            const addAll = (val, set) => (Array.isArray(val) ? val : [val]).filter(Boolean).forEach((t) => set.add(t));
            addAll(sd.entity_id, g.entityTargets);
            addAll(sd.area_id, g.areaTargets);
            addAll(sd.device_id, g.deviceTargets);
            const tgt = sd.entity_id || sd.area_id || sd.device_id;
            (Array.isArray(tgt) ? tgt : [tgt]).filter(Boolean).forEach((t) => g.targets.add(t));
            const attrs = { ...sd };
            delete attrs.entity_id; delete attrs.area_id; delete attrs.device_id;
            if (Object.keys(attrs).length > 0) g.attrsList.push(attrs);
          }
          for (const g of groups.values()) {
            const targets = Array.from(g.targets);
            const targetStr = targets.length === 0 ? null
              : targets.length === 1 ? targets[0]
              : `${targets.length} targets`;
            const mergedAttrs = g.attrsList.length === 1
              ? { ...g.attrsList[0] }
              : g.attrsList.reduce((acc, a) => { Object.entries(a).forEach(([k,v]) => acc[k] = v); return acc; }, {});
            if (targets.length > 1) mergedAttrs.targets = targets;
            const id = nextId();
            // Inline control-card context — derived from the resolved targets
            // already in hand. window.buildActionContext lives in home-control.jsx.
            const actionCtx = window.buildActionContext ? window.buildActionContext({
              id, service: g.service,
              entityTargets: Array.from(g.entityTargets),
              areaTargets: Array.from(g.areaTargets),
              deviceTargets: Array.from(g.deviceTargets),
              attrs: mergedAttrs, status: "success",
            }) : null;
            actionCards.push({
              id, kind: "action", time: fmtTime(),
              title: `${g.service}${targetStr ? " · " + targetStr : ""}`,
              service: g.service,
              target: targetStr,
              attrs: mergedAttrs,
              status: "success",
              controllable: actionCtx ? actionCtx.controllable : false,
              actionCtx,
            });
          }
        } else {
          // Non-execute_services tool call — render as a compact tool row.
          actionCards.push({
            id: nextId(), kind: "tool", time: fmtTime(),
            name, args: parsed, status: "success", latency: null,
          });
        }
      }

      setEvents((prev) => {
        // Apply Tauri-side ASR correction up front: dedup compares
        // bubble text, so for symmetry against addEvent (which corrects
        // on insert) we must correct here too — otherwise the same
        // logical text shows as two bubbles when one source emits
        // "Marcello" and the other "Marcelo".
        const correctedUser = normalizeChatEventText(entry.user);
        // Dedup user/voice bubble against the last ~8 events.
        const immediateUserIdx = findRecentUserIdx(prev, correctedUser, 20);
        // A grounded tool turn can legitimately run beyond the legacy 8s
        // cross-source window. While the local pipeline is still active,
        // bind its delayed SSE completion to the existing user turn rather
        // than inserting a second user barrier and a second answer.
        const userIdx = immediateUserIdx !== -1
          ? immediateUserIdx
          : (activeRunRef.current
            ? findRecentUserIdx(prev, correctedUser, 100, 120000)
            : -1);
        const sourceTurnId = entry.id ? `sse:${entry.id}` : null;
        const turnKey = userIdx !== -1 && prev[userIdx]?.turnKey
          ? prev[userIdx].turnKey
          : sourceTurnId;
        const newUserEvents = [];
        if (userIdx === -1 && correctedUser) {
          // No local user event → originated outside the Home app (Voice PE).
          newUserEvents.push({
            id: nextId(), kind: "voice", time: fmtTime(),
            text: correctedUser, turnKey, source: entry.source,
          });
        }
        // Tag bridge-emitted diag events ([parakeet] heard, [direct]
        // chitchat, [kokoro] speaking, [camera] driveway, etc.) so the
        // /debug toggle can show/hide them without losing them entirely.
        // Bridge posts these via post_diag_event() with
        // `source: "s2s:diag:<channel>"`. Real LLM-spoken responses
        // arrive with source "s2s:moshi-listener-parakeet" or vLLM
        // proxy sources — those stay kind="home".
        const isDiag = typeof entry.source === "string"
          && entry.source.startsWith("s2s:diag:");
        const diagChannel = isDiag
          ? entry.source.slice("s2s:diag:".length)
          : undefined;
        // Parakeet-heard transcripts are the user's spoken question.
        // The bridge sends them as DIAG events (small italic), but the
        // user expects them rendered as a proper user bubble — same
        // treatment as typed input. Detect "[parakeet] heard: ..." and
        // emit an extra kind:"voice" event with the inner text. The diag
        // line stays as-is for /debug on, but the voice bubble gives the
        // user normal chat treatment for their own question.
        //
        // Bridge format is `f"[parakeet] heard: {text!r}"` so quotes vary
        // (Python repr picks single/double to avoid escapes). Use a loose
        // match + manual quote-stripping rather than a strict regex.
        if (isDiag && diagChannel === "parakeet" && entry.assistant) {
          const PREFIX = "[parakeet] heard:";
          let heardText = "";
          const raw = String(entry.assistant).trim();
          if (raw.startsWith(PREFIX)) {
            heardText = raw.slice(PREFIX.length).trim();
            // Strip a single matched pair of surrounding ASCII or smart quotes.
            const opens = ["'", '"', "‘", "“"];
            const closes = ["'", '"', "’", "”"];
            const oi = opens.indexOf(heardText[0]);
            if (oi >= 0 && heardText[heardText.length - 1] === closes[oi]) {
              heardText = heardText.slice(1, -1);
            }
          }
          if (heardText) {
            const correctedHeard = normalizeChatEventText(heardText);
            if (findRecentUserIdx(prev, correctedHeard, 20) === -1) {
              newUserEvents.push({
                id: nextId(), kind: "voice", time: fmtTime(),
                text: correctedHeard,
              });
            }
          }
        }
        // The "perception" channel is the assistant's silent observation
        // of what the camera sees (vision-sidecar / Frigate detection).
        // Surface it inline as its own kind so the UI can render it
        // distinctly — italic, dimmed, no avatar — and so the /debug
        // toggle doesn't hide it (perception is the point, not noise).
        const isPerception = isDiag && diagChannel === "perception";
        // Strip the "[perception] " prefix the bridge prepends in
        // post_diag_event so the rendered line is just the body.
        const cleanedText = isPerception
          ? entry.assistant.replace(/^\[perception\]\s*/, "")
          : entry.assistant;
        // Same Tauri-side ASR correction: catches the SSE-feed path
        // (raw vLLM completions that bypassed HA's output backstop).
        const correctedAssistant = normalizeChatEventText(cleanedText);
        const assistantEvent = entry.assistant
          ? [{
              id: nextId(),
              kind: isPerception ? "perception" : (isDiag ? "diag" : "home"),
              channel: diagChannel,
              time: fmtTime(),
              text: correctedAssistant,
              turnKey,
              sourceTurnId,
              source: entry.source,
            }]
          : [];
        // Defensive dedupe (May 2026): assistant text occasionally arrives
        // from two sources within a few seconds (chat-tee SSE + WS
        // transcript / conversation.finished). Both sources are now
        // wired up — the bridge-side fix removes the WS transcript for
        // assistant role, and the new conv.finished subscriber uses the
        // same lookup helper. Scan back 20 events (action cards +
        // perceptions can interleave between duplicates).
        let nextEvents = [...prev, ...newUserEvents, ...actionCards];
        for (const ev of assistantEvent) {
          if (ev.kind !== "home" && ev.kind !== "perception") {
            nextEvents = [...nextEvents, ev];
            continue;
          }
          const streamingIdx = findActiveAssistantStreamingIdx(nextEvents, ev.kind, 80);
          if (streamingIdx !== -1) streamingIds.current.delete(nextEvents[streamingIdx].id);
          nextEvents = upsertAssistantTurnEvent(nextEvents, {
            ...ev,
            streaming: false,
          });
        }
        return nextEvents;
      });
    };
    es.onerror = (e) => {
      console.warn("[sse] error — will auto-reconnect");
    };
    return () => { try { es.close(); } catch {} };
  }, [connection, endpoint, metricsBase, apartmentNetworkPriority]);

  /* ── Phase B F0-08: sidecar + bridge healthz poll ─────────────────────
   *
   * Poll the metrics-sidecar (chat tee + telemetry) every 15s. If it
   * stops responding, the home app silently loses assistant replies via
   * SSE — surfacing a clear "sidecar offline" indicator lets the user
   * understand why their messages aren't getting answered.
   *
   * Bridge poll: the personaplex-bridge powers voice mode + identity +
   * media events. If it's down, voice mode breaks. Poll its /healthz too
   * — assumes bridge is at the same host as the sidecar on port 8094.
   */
  useEffect(() => {
    if (sim.active) return undefined; // Sim Mode: no real health polls
    if (apartmentNetworkPriority) return undefined;
    const base = metricsBase || metricsBaseFromEndpoint(endpoint);
    if (!base) return undefined;
    let cancelled = false;
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const requestOptions = {
      cache: "no-store",
      ...(controller ? { signal: controller.signal } : {}),
    };

    // Derive bridge URL: same host as sidecar, port 8094.
    // Derive supervisor URL: same host as sidecar, port 8093 (AI Stack Control).
    const bridgeUrl = s2sBaseFromEndpoint(endpoint);
    const supervisorUrl = supervisorBaseFromEndpoint(base, endpoint);

    // STACK_TOKEN may come only from window.__STACK_TOKEN, populated by a
    // native/server-controlled boundary. Legacy localStorage token keys are
    // purged at startup and deliberately never read. If no marker exists, we skip
    // the supervisor poll and AiStackCard renders a "not configured" stub.
    // In web mode this may be a non-secret gateway marker. The gateway
    // replaces it with the real server-side token before forwarding.
    const stackToken =
      (typeof window !== "undefined" && window.__STACK_TOKEN) ||
      "";

    const poll = async () => {
      // Phase 1 bugfix: native fetch() is CORS-blocked from the Tauri
      // origin against http://192.168.0.100:* — sets sidecarOnline /
      // bridgeOnline to false even when both are healthy, which raises
      // the "VOICE BRIDGE OFFLINE" pill incorrectly. tauriFetch routes
      // through Tauri's HTTP plugin (no webview CORS).
      // Sidecar
      try {
        const r = await tauriFetch(`${base}/healthz`, requestOptions);
        if (!cancelled) setSidecarOnline(r.ok);
      } catch (e) {
        if (!cancelled) {
          setSidecarOnline(false);
          console.warn("[health] sidecar poll failed:", e?.message || e);
        }
      }
      // Bridge — also capture full body for MetricsStrip
      if (bridgeUrl && window.homeVoiceEnabled?.() === true) {
        try {
          const r2 = await tauriFetch(`${bridgeUrl}/healthz`, requestOptions);
          if (!cancelled) {
            setBridgeOnline(r2.ok);
            if (r2.ok) {
              try { setBridgeHealth(await r2.json()); }
              catch { setBridgeHealth(null); }
            } else {
              setBridgeHealth(null);
            }
          }
        } catch (e) {
          if (!cancelled) {
            setBridgeOnline(false);
            setBridgeHealth(null);
          }
          if (!cancelled) console.warn("[health] bridge poll failed:", e?.message || e);
        }
      }
      // Stack supervisor (port 8093) — runs OUTSIDE docker-compose as a
      // systemd unit, so it stays reachable when the AI stack itself is
      // down. /healthz needs no auth (used here as a liveness probe);
      // /api/stack/status needs the bearer token. If no token is
      // configured we still probe /healthz so the UI can show "supervisor
      // is up, but token not configured" instead of "supervisor offline".
      const warnSupervisorHealth = (key, message, detail) => {
        if (cancelled) return;
        if (aiStackHealthWarnRef.current === key) return;
        aiStackHealthWarnRef.current = key;
        if (detail != null) console.warn(message, detail);
        else console.warn(message);
      };
      const clearSupervisorHealthWarn = () => {
        aiStackHealthWarnRef.current = "";
      };
      if (supervisorUrl) {
        try {
          const rh = await tauriFetch(`${supervisorUrl}/healthz`, requestOptions);
          if (!cancelled) {
            setAiStackOnline(rh.ok);
            if (!rh.ok) {
              setAiStackStatusError(null);
              setAiStackState(null);
            }
          }
          if (rh.ok && stackToken) {
            try {
              const rs = await tauriFetch(`${supervisorUrl}/api/stack/status`, {
                ...requestOptions,
                headers: { Authorization: `Bearer ${stackToken}` },
              });
              if (rs.ok) {
                try {
                  const body = await rs.json();
                  if (!cancelled) {
                    setAiStackStatusError(null);
                    setAiStackState(body);
                    clearSupervisorHealthWarn();
                  }
                } catch (e) {
                  if (!cancelled) {
                    setAiStackStatusError("bad_json");
                    setAiStackState(null);
                  }
                  warnSupervisorHealth("bad_json", "[health] supervisor status JSON failed:", e?.message || e);
                }
              } else if (rs.status === 401) {
                // Reachable supervisor, rejected token. Keep this distinct
                // from offline so recovery UI can point at /stack-token.
                if (!cancelled) {
                  setAiStackStatusError("auth");
                  setAiStackState(null);
                }
                warnSupervisorHealth("auth", "[health] supervisor 401 - STACK_TOKEN rejected");
              } else if (rs.status === 429) {
                // rate-limited — back off; next 15s tick will retry.
                if (!cancelled) {
                  setAiStackStatusError("rate_limited");
                  setAiStackState(null);
                }
                warnSupervisorHealth("rate_limited", "[health] supervisor 429 - auth rate-limited");
              } else {
                if (!cancelled) {
                  setAiStackStatusError(`http_${rs.status || "unknown"}`);
                  setAiStackState(null);
                }
                warnSupervisorHealth(`http_${rs.status || "unknown"}`, `[health] supervisor status HTTP ${rs.status || "unknown"}`);
              }
            } catch (e) {
              if (!cancelled) {
                setAiStackStatusError("fetch_failed");
                setAiStackState(null);
              }
              warnSupervisorHealth("fetch_failed", "[health] supervisor status fetch failed:", e?.message || e);
            }
          } else if (rh.ok && !stackToken && !cancelled) {
            setAiStackStatusError(null);
            setAiStackState(null);
            clearSupervisorHealthWarn();
          }
        } catch (e) {
          if (!cancelled) {
            setAiStackOnline(false);
            setAiStackStatusError(null);
            setAiStackState(null);
          }
          // Quiet — supervisor down is a normal degraded state, not a bug.
        }
      }
    };

    poll();  // immediate
    const id = setInterval(poll, 15000);
    return () => {
      cancelled = true;
      controller?.abort();
      clearInterval(id);
    };
  }, [metricsBase, endpoint, sim.active, apartmentNetworkPriority]);

  /* ── Voice PE activity indicator (header + voice state) ──────────────
   *
   * State_changed events for assist_satellite are still useful for
   * showing "Voice PE is listening" in the connection-dot area, even
   * though we no longer render placeholder turns here. The actual turn
   * content arrives via the SSE feed above. */
  useEffect(() => {
    if (sim.active) return undefined;
    if (connection !== "online" || !haClientRef.current) return undefined;
    const VOICE_PE = (window.PROACTIVE_CONFIG && window.PROACTIVE_CONFIG.VOICE_PE_SATELLITE) || null;
    const unsub = haClientRef.current.subscribeEvents("state_changed", (ev) => {
      const d = ev?.data;
      if (!d?.entity_id?.startsWith?.("assist_satellite.")) return;
      const newState = d.new_state?.state;
      if (newState !== d.old_state?.state) {
        console.log("[voicepe state]", d.old_state?.state, "→", newState);
      }
      // Drive the proactive coordinator's speak → follow-up → idle lifecycle
      // off the wall puck's REAL state transitions (it self-gates on phase,
      // so normal Voice PE use is ignored).
      if (VOICE_PE && d.entity_id === VOICE_PE && newState) {
        proactiveCoord.observeSatelliteState(newState);
      }
    });
    return unsub;
  }, [connection, sim.active]);

  /* ── Routing decisions → live [route] diag stream ────────────────────
   *
   * Subscribes to the extended_openai_conversation.routing_decision HA
   * event (fired inside log_decision() AFTER redaction — so the payload
   * here matches the JSONL line on disk exactly). Renders each as one
   * compact diag line in the chat feed; the existing `/debug on` filter
   * shows/hides them.
   *
   * `EXTERNAL_ROUTING_LOG_MODE=off` on the HAOS side disables both the
   * file write AND the event fire, so this hook silently goes idle when
   * logging is turned off — no client-side toggle needed.
   *
   * Field shape mirrors external_routing.log_decision():
   *   ts, conv_id, src, text, text_len, intent, matched, key_present,
   *   dispatched, ext_status, ext_latency_ms, ext_reply_chars,
   *   ext_reply_snippet, local_reply_chars, local_reply_snippet
   */
  useEffect(() => {
    if (sim.active) return undefined;
    if (connection !== "online" || !haClientRef.current) return undefined;
    const unsub = haClientRef.current.subscribeEvents(
      "extended_openai_conversation.routing_decision",
      (ev) => {
        const d = ev?.data || {};
        const src = (d.src || "?").padEnd(5);
        // Show dispatched route, falling back to intent if the
        // completion-side log line isn't in yet (decision-only writes
        // omit `dispatched`).
        const route = d.dispatched || d.intent || "?";
        const matched = d.matched || "-";
        const text = (d.text || "").replace(/\s+/g, " ").slice(0, 80);
        let tail;
        if (d.dispatched === "external") {
          const lat = d.ext_latency_ms != null ? `${(d.ext_latency_ms / 1000).toFixed(1)}s` : "?";
          const chars = d.ext_reply_chars != null ? `${d.ext_reply_chars}ch` : "?";
          tail = `${d.ext_status || "?"} ${lat} ${chars}`;
        } else if (d.dispatched === "external→fallback") {
          tail = `fail:${d.ext_status || "?"}, local: "${(d.local_reply_snippet || "").slice(0, 60)}"`;
        } else if (d.dispatched === "local") {
          const snippet = (d.local_reply_snippet || "").slice(0, 80);
          tail = snippet ? `local: "${snippet}"` : "local";
        } else {
          tail = "(pending)";
        }
        const text_part = text ? `"${text}"` : "(no text)";
        const line = `[route] ${src} • ${route} • matched=${matched} • ${text_part} → ${tail}`;
        addEvent({ kind: "diag", channel: "routing", text: line });
      },
    );
    return unsub;
  }, [connection]);

  /* ── Living Lights override + articulation events → chat feed ────────
   *
   * Subscribes to `living_lights_override_detected` AND
   * `living_lights_articulation` HA bus events via the dedicated
   * home-lighting-events.jsx module. Two separate subscriptions; no
   * routing through home-proactive.jsx.
   *
   * Override events render as a kind:"system" line (non-verbose by
   * default; verbose under /debug on). Articulation events render as
   * kind:"assistant" lines, capped at 200 chars by the module.
   *
   * R5/converged-plan First-PR observation layer.
   */
  useEffect(() => {
    if (sim.active) return undefined;
    if (connection !== "online" || !haClientRef.current) return undefined;
    const lightingApi = (typeof window !== "undefined") && window.HomeLightingEvents;
    if (!lightingApi || typeof lightingApi.subscribe !== "function") {
      return undefined;
    }
    const unsub = lightingApi.subscribe(
      haClientRef.current,
      addEvent,
      { debugMode: () => debugMode },
    );
    return () => { try { unsub?.(); } catch (_) { /* ignore */ } };
  }, [connection, debugMode]);

  /* ── M1 perception caption events → perception chip + thumbnail ──────
   *
   * Subscribes to extended_openai_conversation.perception_caption which
   * fires from world_state.py's auto-trigger scheduler (and from manual
   * refresh_perception) whenever a fresh vision-sidecar caption lands.
   * Payload: {room, caption, source, snapshot_url?, ts, latency_ms,
   * camera_entity_id}.
   *
   * Emits a kind:"perception" event so PerceptionContent (home-events.jsx)
   * renders the compact chip with an optional thumbnail. We dedupe
   * against any chip the bridge SSE may have already produced for the
   * same room+caption text within the last 8 events — both sources
   * happen to be wired simultaneously today.
   */
  useEffect(() => {
    if (sim.active) return undefined;
    if (connection !== "online" || !haClientRef.current) return undefined;
    const unsub = haClientRef.current.subscribeEvents(
      "extended_openai_conversation.perception_caption",
      (ev) => {
        const d = ev?.data || {};
        const room = d.room || "";
        const caption = normalizeChatEventText(d.caption || "");
        if (!caption) return;
        const text = room ? `${room}: ${caption}` : caption;
        const base = metricsBase || metricsBaseFromEndpoint(endpoint);
        const snapshotUrl = d.snapshot_url
          ? visionMediaUrlFromEndpoint(d.snapshot_url, base, endpoint)
          : null;
        // 8-event lookback dedupe — matches the SSE handler's window.
        // PerceptionContent renders the chip; snapshotUrl is consumed
        // by the same component for thumbnail rendering when present.
        setEvents((prev) => {
          for (let i = prev.length - 1; i >= Math.max(0, prev.length - 8); i--) {
            if (prev[i].kind === "perception" && prev[i].text === text) {
              return prev;
            }
          }
          return [...prev, {
            id: nextId(),
            kind: "perception",
            channel: "perception",
            time: fmtTime(),
            text,
            snapshotUrl,
            source: d.source || null,
            latencyMs: d.latency_ms != null ? d.latency_ms : null,
          }];
        });
      },
    );
    return unsub;
  }, [connection]);

  useEffect(() => {
    if (sim.active) return undefined;
    if (connection !== "online" || !haClientRef.current) return undefined;
    const normalizer = window.HomeFrigatePerception;
    if (!normalizer?.normalizeHomePerceptionEvent) return undefined;
    const unsub = haClientRef.current.subscribeEvents(
      "homeai_perception",
      (ev) => {
        const normalized = normalizer.normalizeHomePerceptionEvent(ev?.data || {});
        if (!normalized) return;
        const prevHints = frigatePerceptionHintsRef.current || [];
        if (normalizer.isDuplicatePerceptionEvent(prevHints, normalized)) return;
        frigatePerceptionHintsRef.current = [
          ...prevHints.slice(-39),
          { homePerception: normalized, createdAt: Date.now() },
        ];
      },
    );
    return unsub;
  }, [connection, sim.active]);

  /* ── Jarvis mute (Addendum 9) — header pill subscription ───────────
   *
   * binary_sensor.jarvis_muted_effective_2 is a composite OR of:
   *   • input_boolean.jarvis_muted_explicit  ("Hey Jarvis, stop" or /mute)
   *   • input_datetime.jarvis_mute_until > now  (timer)
   *   • input_boolean.homeai_movie  (movie mode)
   *   • media_player.lg_tv active > 5min (auto-detect) — opt-out via
   *     input_boolean.jarvis_auto_mute_tv
   *
   * Initial fetch via REST + live updates via state_changed subscription.
   * Mirrors the routing_decision pattern from Addendum 1.
   */
  useEffect(() => {
    if (sim.active) return undefined;
    if (connection !== "online" || !haClientRef.current) return undefined;
    const client = haClientRef.current;
    let cancelled = false;
    // Initial state fetch.
    (async () => {
      try {
        const s = await client.callApi("GET", "states/binary_sensor.jarvis_muted_effective_2");
        if (cancelled) return;
        setMuteState({
          muted: s?.state === "on",
          reason: s?.attributes?.reason || "",
          until: s?.attributes?.mute_until_iso || "",
        });
      } catch (e) {
        // Helper not deployed yet — silently leave default (false).
      }
    })();
    // Live updates.
    const unsub = client.subscribeEvents("state_changed", (ev) => {
      if (ev?.data?.entity_id !== "binary_sensor.jarvis_muted_effective_2") return;
      const ns = ev.data.new_state;
      setMuteState({
        muted: ns?.state === "on",
        reason: ns?.attributes?.reason || "",
        until: ns?.attributes?.mute_until_iso || "",
      });
    });
    return () => { cancelled = true; if (unsub) try { unsub(); } catch {} };
  }, [connection]);

  // Click handler for header pill — fires /unmute equivalent.
  const handleUnmuteClick = useCallback(() => {
    const client = haClientRef.current;
    if (!client) return;
    client.callService("input_boolean", "turn_off", { entity_id: "input_boolean.jarvis_muted_explicit" })
      .catch(() => {});
    client.callService("input_datetime", "set_datetime", {
      entity_id: "input_datetime.jarvis_mute_until", datetime: "2000-01-01T00:00:00",
    }).catch(() => {});
    addEvent({ kind: "system", text: "unmuted via header pill click", tone: "ok" });
  }, [addEvent]);

  /* ── conversation.finished → fallback transcript renderer ────────────
   *
   * The metrics-sidecar SSE feed at /conversations/stream broadcasts
   * vLLM completions only — so for HA-routed turns that DON'T touch
   * vLLM (every external-route turn, since ask_external() calls OpenAI
   * directly), neither the user-input bubble nor the assistant response
   * has a rendering source. The [route] diag line lands but the actual
   * transcript is invisible.
   *
   * HA's extended_openai_conversation integration fires
   * `extended_openai_conversation.conversation.finished` on the success
   * path of BOTH routes with a SLIM payload:
   *   {conversation_id, agent_id, user_input_text, assistant_text, route}
   *
   * (The earlier shape included the full chat_log via messages[]; that
   * routinely exceeded 32 KB on tool-using turns, exceeding HA's
   * recorder + WS delivery limits and breaking transcript rendering.
   * Slim payload fixes both — see plan Addendum 4 fix-up.)
   *
   * Dedup against bubbles the SSE feed may have already rendered for
   * local turns. findRecentUserIdx / findRecentAssistantIdx are shared
   * with the SSE handler — whichever source fires second sees the
   * first source's bubbles and skips.
   */
  useEffect(() => {
    if (sim.active) return undefined;
    if (connection !== "online" || !haClientRef.current) return undefined;
    const unsub = haClientRef.current.subscribeEvents(
      "extended_openai_conversation.conversation.finished",
      (ev) => {
        const d = ev?.data || {};
        // Slim shape (current): direct fields. Backward compat: also
        // read the old messages[] shape if it shows up (a stale HA
        // instance still has the old code).
        let userText = d.user_input_text || "";
        let assistantText = d.assistant_text || "";
        if (!userText && Array.isArray(d.messages)) {
          userText = d.user_input?.text
            || d.messages.find((m) => m?.role === "user" && typeof m?.content === "string")?.content
            || "";
        }
        if (!assistantText && Array.isArray(d.messages)) {
          const lastAssistant = [...d.messages].reverse().find(
            (m) => m?.role === "assistant"
                && typeof m?.content === "string"
                && m.content.trim()
          );
          assistantText = lastAssistant?.content || "";
        }

        // Apply Tauri-side ASR correction so this event source matches
        // the SSE handler's corrected text — dedup needs both sides to
        // be in the same canonical form. HA-side backstop already runs
        // on assistant_text before the event fires, but this is the
        // single line of defense for the user_input_text path AND a
        // safety net if HA somehow misses.
        const userTextC = normalizeChatEventText(userText);
        const assistantTextC = normalizeChatEventText(assistantText);
        // M5: capture conversation_id so the explainability drawer can
        // filter the routing log by it later. WS event carries it
        // directly per slim payload (see comment above).
        const convId = d.conversation_id || null;
        const sourceTurnId = d.run_id || d.turn_id || d.id || null;
        const fallbackTurnKey = sourceTurnId
          ? `finished:${sourceTurnId}`
          : `finished:${Date.now()}:${userTextC.slice(0, 24)}`;
        setEvents((prev) => {
          const immediateUserIdx = findRecentUserIdx(prev, userTextC, 20);
          const userIdx = immediateUserIdx !== -1
            ? immediateUserIdx
            : (activeRunRef.current
              ? findRecentUserIdx(prev, userTextC, 100, 120000)
              : -1);
          const turnKey = userIdx !== -1 && prev[userIdx]?.turnKey
            ? prev[userIdx].turnKey
            : fallbackTurnKey;
          let augmented = prev;
          if (userTextC && userIdx === -1) {
            augmented = [...augmented, {
              id: nextId(), kind: "voice", time: fmtTime(),
              text: userTextC, convId, turnKey,
            }];
          } else if (userIdx !== -1 && (convId || turnKey)) {
            augmented = augmented.map((event, idx) => idx === userIdx
              ? {
                  ...event,
                  convId: convId || event.convId,
                  turnKey: event.turnKey || turnKey,
                }
              : event);
          }
          if (!assistantTextC) return augmented;
          const streamingAsstIdx = findActiveAssistantStreamingIdx(augmented, "home", 80);
          if (streamingAsstIdx !== -1) {
            streamingIds.current.delete(augmented[streamingAsstIdx].id);
          }
          return upsertAssistantTurnEvent(augmented, {
            id: nextId(), kind: "home", time: fmtTime(),
            text: assistantTextC,
            convId,
            turnKey,
            sourceTurnId: sourceTurnId ? `finished:${sourceTurnId}` : null,
            streaming: false,
          });
        });
      },
    );
    return unsub;
  }, [connection]);

  /* ── Frigate detection labels → vision drawer ────────────────────────
   *
   * Subscribes to binary_sensor.{camera}_{label}_occupancy state changes
   * and maintains a per-camera Set of currently-active labels (person,
   * cat, car, etc.). Hydrates from get_states so labels show immediately
   * on app open, not just after the next transition. The bridge has its
   * own occupancy tracking for the LLM side; this hook is UI-only. */
  useEffect(() => {
    if (sim.active) return undefined;
    if (connection !== "online" || !haClientRef.current) return undefined;
    const client = haClientRef.current;
    const cameraIds = (window.HG_CAMERAS || []).map((c) => c.id);
    if (cameraIds.length === 0) return undefined;

    let cancelled = false;
    client.call({ type: "get_states" }).then((states) => {
      if (cancelled) return;
      setCameraLabels(cameraLabelsFromStates(cameraIds, states));
    }).catch(() => {});

    const unsub = client.subscribeEvents("state_changed", (ev) => {
      setCameraLabels((prev) => updateCameraLabelsFromEvent(cameraIds, prev, ev));
    });

    return () => { cancelled = true; try { unsub(); } catch {} };
  }, [connection]);

  /* ── Phase 2: network metrics from HA Unifi entities ──────────────────
   *
   * Subscribes to state_changed for the Unifi-attached entities we care
   * about and rolls them up into one networkMetrics object for the
   * MetricsStrip drawer.
   *
   * Entities matched (per discover_metric_sensors probe):
   *   - sensor.cloud_gateway_fiber_(cpu|memory)_utilization
   *   - sensor.cloud_gateway_fiber_uptime
   *   - sensor.usw_flex_*_(cpu|memory)_utilization
   *   - sensor.usw_flex_*_state
   *   - sensor.usw_flex_*_uptime
   *   - device_tracker.unifi_* (count home/not_home)
   */
  useEffect(() => {
    if (sim.active) return undefined;
    if (connection !== "online" || !haClientRef.current) return undefined;
    const client = haClientRef.current;
    let cancelled = false;

    const isUdm = (eid) => eid.startsWith("sensor.cloud_gateway_fiber_") ||
                          eid.startsWith("sensor.cloud_gateway_");
    const isSwitch = (eid) => /^sensor\.usw_/.test(eid);
    const isUnifiClient = (eid) => /^device_tracker\.unifi_/.test(eid);

    const switchNameFromEid = (eid) => {
      // sensor.usw_flex_2_5g_8_poe_cpu_utilization → "usw flex 2.5G 8 PoE"
      const stripped = eid.replace(/^sensor\.usw_/, "")
        .replace(/_(cpu|memory)_utilization$/, "")
        .replace(/_state$/, "")
        .replace(/_uptime$/, "")
        .replace(/_uplink_mac$/, "");
      return "usw " + stripped.replace(/_/g, " ");
    };

    const rebuildFromStates = async () => {
      try {
        const states = await client.call({ type: "get_states" });
        if (cancelled) return;
        const udm = { cpu: null, mem: null, uptime: null, state: null };
        const switches = new Map(); // name → {cpu, mem, state, uptime}
        let clientsOnline = 0;
        let clientsKnown = 0;
        for (const s of states) {
          const eid = s.entity_id;
          const val = parseFloat(s.state);
          if (isUdm(eid)) {
            if (eid.endsWith("_cpu_utilization")) udm.cpu = isFinite(val) ? val : null;
            else if (eid.endsWith("_memory_utilization")) udm.mem = isFinite(val) ? val : null;
            else if (eid.endsWith("_uptime")) udm.uptime = s.state;
            else if (eid.endsWith("_state")) udm.state = s.state;
          } else if (isSwitch(eid)) {
            const name = switchNameFromEid(eid);
            const cur = switches.get(name) || { name };
            if (eid.endsWith("_cpu_utilization")) cur.cpu = isFinite(val) ? val : null;
            else if (eid.endsWith("_memory_utilization")) cur.mem = isFinite(val) ? val : null;
            else if (eid.endsWith("_state")) cur.state = s.state;
            else if (eid.endsWith("_uptime")) cur.uptime = s.state;
            switches.set(name, cur);
          } else if (isUnifiClient(eid)) {
            clientsKnown += 1;
            if (s.state === "home") clientsOnline += 1;
          }
        }
        // Only keep switches that have at least one numeric metric
        const switchArr = [...switches.values()].filter(
          (sw) => sw.cpu != null || sw.mem != null || sw.state
        );
        setNetworkMetrics({
          udm: (udm.cpu != null || udm.mem != null) ? udm : null,
          switches: switchArr,
          clientsOnline,
          clientsKnown,
        });
      } catch (e) {
        if (!cancelled) setNetworkMetrics(emptyNetworkMetrics());
        console.warn("[network] initial state load failed:", e?.message || e);
      }
    };
    rebuildFromStates();

    // Incremental updates via state_changed subscription
    const unsub = client.subscribeEvents("state_changed", (ev) => {
      const d = ev?.data;
      if (!d?.entity_id) return;
      const eid = d.entity_id;
      const newState = d.new_state?.state;
      const oldState = d.old_state?.state;
      // For client tracker home/not_home transitions, just rebuild
      // (cheap — single get_states call) so we don't race the counter.
      if (isUnifiClient(eid) && newState !== oldState) {
        rebuildFromStates();
        return;
      }
      // For UDM / switch metric updates, patch in place
      const val = parseFloat(newState);
      if (isUdm(eid) || isSwitch(eid)) {
        const numericMetric = eid.endsWith("_cpu_utilization") || eid.endsWith("_memory_utilization");
        if (numericMetric && !isFinite(val)) {
          rebuildFromStates();
          return;
        }
        setNetworkMetrics((prev) => {
          if (isUdm(eid)) {
            const udm = { ...(prev.udm || {}) };
            if (eid.endsWith("_cpu_utilization")) udm.cpu = isFinite(val) ? val : null;
            else if (eid.endsWith("_memory_utilization")) udm.mem = isFinite(val) ? val : null;
            else if (eid.endsWith("_state")) udm.state = newState;
            else if (eid.endsWith("_uptime")) udm.uptime = newState;
            return { ...prev, udm };
          }
          const name = switchNameFromEid(eid);
          const switches = prev.switches.map((sw) => {
            if (sw.name !== name) return sw;
            const u = { ...sw };
            if (eid.endsWith("_cpu_utilization")) u.cpu = isFinite(val) ? val : null;
            else if (eid.endsWith("_memory_utilization")) u.mem = isFinite(val) ? val : null;
            else if (eid.endsWith("_state")) u.state = newState;
            else if (eid.endsWith("_uptime")) u.uptime = newState;
            return u;
          });
          // If this is a new switch we haven't seen, append
          if (!switches.some((sw) => sw.name === name)) {
            switches.push({ name,
              cpu: eid.endsWith("_cpu_utilization") && isFinite(val) ? val : null,
              mem: eid.endsWith("_memory_utilization") && isFinite(val) ? val : null,
              state: eid.endsWith("_state") ? newState : null,
            });
          }
          return {
            ...prev,
            switches: switches.filter((sw) => sw.cpu != null || sw.mem != null || sw.state),
          };
        });
      }
    });

    return () => { cancelled = true; try { unsub(); } catch {} };
  }, [connection]);

  /* ── Tray v2: HAOS host system metrics from HA's System Monitor ─────
   *
   * Subscribes to whichever entity_id pattern HA's System Monitor
   * integration is actually using (varies between HA versions /
   * configurations). Tolerant of:
   *   sensor.processor_use_percent / sensor.processor_use
   *   sensor.system_monitor_processor_use(_percent)
   *   sensor.memory_use_percent / sensor.system_monitor_memory_use_percent
   *   sensor.disk_use_percent / sensor.system_monitor_disk_use_percent
   *   sensor.last_boot
   *
   * If NONE are present, hostMetrics stays null → drawer shows the
   * "host telemetry not enabled" empty-state row with a tooltip.
   */
  useEffect(() => {
    if (sim.active) return undefined;
    if (connection !== "online" || !haClientRef.current) return undefined;
    const client = haClientRef.current;
    let cancelled = false;

    const cpuRe  = /^sensor\.(system_monitor_)?(processor_use|cpu_use)/;
    // v6: widened to accept `memory_use` (raw MB) when `_percent` isn't
    // exposed by the user's System Monitor config. Same for disk.
    const ramRe  = /^sensor\.(system_monitor_)?(memory_use_percent|memory_use|ram_use)/;
    const diskRe = /^sensor\.(system_monitor_)?(disk_use_percent|disk_use)$/;
    const bootRe = /^sensor\.last_boot$/;

    const fmtUptime = (isoTs) => {
      if (!isoTs) return null;
      try {
        const boot = new Date(isoTs);
        const secs = Math.max(0, (Date.now() - boot.getTime()) / 1000);
        const d = Math.floor(secs / 86400);
        const h = Math.floor((secs % 86400) / 3600);
        const m = Math.floor((secs % 3600) / 60);
        if (d > 0) return `${d}d ${h}h`;
        if (h > 0) return `${h}h ${m}m`;
        return `${m}m`;
      } catch { return null; }
    };

    // v6: when the entity is a raw `_use` (MB), we capture it as ramMb
    // (and convert from MB→GB at render). When it's a `_use_percent`,
    // capture as ram (percent). The card prefers ram when present,
    // falls back to displaying ramGb otherwise.
    const isPercentRam = (eid) => /_percent$/.test(eid);
    const isPercentDisk = (eid) => /_percent$/.test(eid);

    const rebuild = async () => {
      try {
        const states = await client.call({ type: "get_states" });
        if (cancelled) return;
        let cpu = null, ram = null, ramGb = null, disk = null, diskGb = null, uptime = null;
        for (const s of states) {
          const eid = s.entity_id;
          const val = parseFloat(s.state);
          if (cpuRe.test(eid) && isFinite(val)) cpu = val;
          else if (ramRe.test(eid) && isFinite(val)) {
            if (isPercentRam(eid)) ram = val;
            else ramGb = val / 1024; // MB → GB
          }
          else if (diskRe.test(eid) && isFinite(val)) {
            if (isPercentDisk(eid)) disk = val;
            else diskGb = val / 1024;
          }
          else if (bootRe.test(eid)) uptime = fmtUptime(s.state);
        }
        const any = (cpu != null) || (ram != null) || (ramGb != null) || (disk != null) || (diskGb != null) || uptime;
        setHostMetrics(any ? { cpu, ram, ramGb, disk, diskGb, uptime } : null);
      } catch (e) {
        if (!cancelled) setHostMetrics(null);
        console.warn("[host] state load failed:", e?.message || e);
      }
    };
    rebuild();

    const unsub = client.subscribeEvents("state_changed", (ev) => {
      const d = ev?.data;
      const eid = d?.entity_id;
      if (!eid) return;
      const newState = d.new_state?.state;
      if (!(cpuRe.test(eid) || ramRe.test(eid) || diskRe.test(eid) || bootRe.test(eid))) {
        return;
      }
      const val = parseFloat(newState);
      setHostMetrics((prev) => {
        const cur = prev || { cpu: null, ram: null, ramGb: null, disk: null, diskGb: null, uptime: null };
        if (cpuRe.test(eid)) cur.cpu = isFinite(val) ? val : null;
        else if (ramRe.test(eid)) {
          if (isPercentRam(eid)) cur.ram = isFinite(val) ? val : null;
          else cur.ramGb = isFinite(val) ? val / 1024 : null;
        }
        else if (diskRe.test(eid)) {
          if (isPercentDisk(eid)) cur.disk = isFinite(val) ? val : null;
          else cur.diskGb = isFinite(val) ? val / 1024 : null;
        }
        else if (bootRe.test(eid)) cur.uptime = fmtUptime(newState);
        const any = (cur.cpu != null) || (cur.ram != null) || (cur.ramGb != null)
          || (cur.disk != null) || (cur.diskGb != null) || cur.uptime;
        return any ? { ...cur } : null;
      });
    });

    return () => { cancelled = true; try { unsub(); } catch {} };
  }, [connection]);

  /* ── Tray v4: Frigate stats from /config/packages/frigate_stats.yaml ─
   *
   * Subscribes to the sensor.frigate_* family:
   *   sensor.frigate_stats          → uptime (s)
   *   sensor.frigate_total_cpu      → aggregate CPU %
   *   sensor.frigate_coral_inference → Coral TPU inference (ms)
   *   sensor.frigate_<camera>_fps   → per-camera process FPS
   *
   * If the package isn't deployed, frigateMetrics stays null and the
   * tray shows the "enable stats sensors" empty-state with deploy steps
   * in the tooltip.
   */
  useEffect(() => {
    if (sim.active) return undefined;
    if (connection !== "online" || !haClientRef.current) return undefined;
    const client = haClientRef.current;
    let cancelled = false;

    const statsRe = /^sensor\.frigate_stats$/;
    const cpuRe = /^sensor\.frigate_total_cpu$/;
    const coralRe = /^sensor\.frigate_coral_inference(_ms)?$/;
    const fpsRe = /^sensor\.frigate_([a-z_]+)_fps$/;

    const fmtUptime = (secs) => {
      const s = parseFloat(secs);
      if (!isFinite(s) || s <= 0) return null;
      const d = Math.floor(s / 86400);
      const h = Math.floor((s % 86400) / 3600);
      const m = Math.floor((s % 3600) / 60);
      if (d > 0) return `${d}d ${h}h`;
      if (h > 0) return `${h}h ${m}m`;
      return `${m}m`;
    };

    const apply = (cur, eid, raw) => {
      const val = parseFloat(raw);
      const next = { ...cur };
      if (statsRe.test(eid)) next.uptime = fmtUptime(raw);
      else if (cpuRe.test(eid)) next.totalCpu = isFinite(val) ? val : next.totalCpu;
      else if (coralRe.test(eid)) next.coralMs = isFinite(val) ? val : next.coralMs;
      else {
        const m = fpsRe.exec(eid);
        if (m) {
          if (!next.fps) next.fps = {};
          next.fps = { ...next.fps, [m[1]]: isFinite(val) ? val : next.fps?.[m[1]] };
        }
      }
      return next;
    };

    const rebuild = async () => {
      try {
        const states = await client.call({ type: "get_states" });
        if (cancelled) return;
        let acc = { totalCpu: null, coralMs: null, uptime: null, fps: {} };
        let anyFrigate = false;
        for (const s of states) {
          const eid = s.entity_id;
          if (!eid.startsWith("sensor.frigate_")) continue;
          if (s.state === "unknown" || s.state === "unavailable") continue;
          anyFrigate = true;
          acc = apply(acc, eid, s.state);
        }
        const hasData = anyFrigate && (
          acc.totalCpu != null || acc.coralMs != null || acc.uptime || Object.keys(acc.fps || {}).length > 0
        );
        setFrigateMetrics(hasData ? acc : null);
      } catch (e) {
        if (!cancelled) setFrigateMetrics(null);
        console.warn("[frigate] state load failed:", e?.message || e);
      }
    };
    rebuild();

    const unsub = client.subscribeEvents("state_changed", (ev) => {
      const d = ev?.data;
      const eid = d?.entity_id;
      if (!eid || !eid.startsWith("sensor.frigate_")) return;
      const newState = d.new_state?.state;
      if (newState === "unknown" || newState === "unavailable") {
        rebuild();
        return;
      }
      if (!(statsRe.test(eid) || cpuRe.test(eid) || coralRe.test(eid) || fpsRe.test(eid))) return;
      setFrigateMetrics((prev) => apply(prev || { totalCpu: null, coralMs: null, uptime: null, fps: {} }, eid, newState));
    });

    return () => { cancelled = true; try { unsub(); } catch {} };
  }, [connection]);

  /* ── Tray v3: bridge /rooms endpoint poll (occupancy + visual age) ── */
  useEffect(() => {
    if (sim.active) return undefined;
    if (apartmentNetworkPriority) return undefined;
    const base = metricsBase || metricsBaseFromEndpoint(endpoint);
    if (!base) return undefined;
    const bridgeUrl = s2sBaseFromEndpoint(endpoint);
    if (!bridgeUrl) return undefined;
    let cancelled = false;
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const requestOptions = {
      cache: "no-store",
      ...(controller ? { signal: controller.signal } : {}),
    };
    const tick = async () => {
      try {
        const r = await tauriFetch(`${bridgeUrl}/rooms`, requestOptions);
        if (cancelled) return;
        if (!r.ok) {
          setRoomContext(null);
          return;
        }
        try { setRoomContext(await r.json()); }
        catch { setRoomContext(null); }
      } catch (e) {
        if (!cancelled) setRoomContext(null);
      }
    };
    tick();
    const id = setInterval(tick, 8000);
    return () => {
      cancelled = true;
      controller?.abort();
      clearInterval(id);
    };
  }, [metricsBase, endpoint, apartmentNetworkPriority]);

  /* ── Phase 2: vision-sidecar health (phash hit rate, cameras cached) ── */
  useEffect(() => {
    if (sim.active) return undefined;
    if (apartmentNetworkPriority) return undefined;
    const base = metricsBase || metricsBaseFromEndpoint(endpoint);
    if (!base) return undefined;
    let cancelled = false;
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const requestOptions = {
      cache: "no-store",
      ...(controller ? { signal: controller.signal } : {}),
    };
    const visionUrl = visionBaseFromEndpoint(base, endpoint);
    const tick = async () => {
      if (!visionUrl) return;
      try {
        const r = await tauriFetch(`${visionUrl}/healthz`, requestOptions);
        if (!cancelled) {
          setVisionSidecarOnline(r.ok);
          if (r.ok) {
            try { setVisionHealth(await r.json()); }
            catch { setVisionHealth(null); }
          } else {
            setVisionHealth(null);
          }
        }
      } catch (e) {
        if (!cancelled) {
          setVisionSidecarOnline(false);
          setVisionHealth(null);
        }
        if (!cancelled) console.warn("[vision] healthz poll failed:", e?.message || e);
      }
    };
    tick();
    const id = setInterval(tick, 10000);
    return () => {
      cancelled = true;
      controller?.abort();
      clearInterval(id);
    };
  }, [metricsBase, endpoint, apartmentNetworkPriority]);

  const [conversationCopyState, setConversationCopyState] = useState("");
  const conversationCopyBusyRef = useRef(false);
  const conversationCopyAttemptRef = useRef(0);
  // Invalidate during the commit, before an old clipboard promise can publish
  // feedback into the replacement conversation or leave its pending status.
  React.useLayoutEffect(() => {
    conversationCopyAttemptRef.current += 1;
    conversationCopyBusyRef.current = false;
    setConversationCopyState("");
    return () => { conversationCopyAttemptRef.current += 1; };
  }, [conversationId, endpoint, token]);
  const conversationVoiceBusy = !!voice.state && !["inactive", "ready", "idle", "error", "no-mic"].includes(voice.state);
  const copyConversationTranscript = useCallback(async () => {
    if (conversationCopyBusyRef.current || conversationVoiceBusy) return;
    const attempt = ++conversationCopyAttemptRef.current;
    conversationCopyBusyRef.current = true;
    setConversationCopyState("Copying conversation text…");
    const result = await window.HomeChatTranscript.copy({
      events:visibleChatEvents, excludedIds: [s2sPlaceholderRef.current],
      writeText: typeof navigator.clipboard?.writeText === "function"
        ? text => navigator.clipboard.writeText(text) : null,
    });
    if (attempt !== conversationCopyAttemptRef.current) return;
    conversationCopyBusyRef.current = false;
    setConversationCopyState(result.ok ? "Conversation text copied."
      : result.reason === "empty" ? "No completed conversation text to copy."
      : "Could not copy conversation text. Clipboard access is unavailable or was denied.");
  }, [visibleChatEvents, conversationVoiceBusy]);
  const conversationCopyDisabledReason = conversationVoiceBusy ? "Finish the active voice turn before copying."
    : conversationCopyBusyRef.current ? "Copying conversation text."
    : !window.HomeChatTranscript.buildText(visibleChatEvents, { excludedIds: [s2sPlaceholderRef.current] }) ? "No completed conversation text to copy."
    : typeof navigator.clipboard?.writeText !== "function" ? "Clipboard access is unavailable in this browser." : undefined;

  const denGroups = denLayout ? groupEventsBySpeaker(denChatSession.events.filter(event =>
    !event.backgroundPerception && (debugMode || event.kind !== "diag"))) : [];
  const denChatPanel = denLayout ? {
    onTranscriptVisibility:setDenTranscriptVisible,
    session:denChatSession, groups:denGroups.slice(-feedWindowSize), voice, toggleMic,
    commands:availableSlashCommands({mobile:viewport.width<760}),
    simHelp:sim.active ? window.SimulationCommand?.formatSimHelp?.(true,sim.scenario) : '',
    copy:copyConversationTranscript, copyDisabledReason:conversationCopyDisabledReason,
    copied:conversationCopyState==="Conversation text copied.",copyStatus:conversationCopyState,requestClear:denChatSession.clear,
    historyControl:denGroups.length>feedWindowSize && <window.HomeDS.Button kind="link" label="Show earlier messages"
      onPress={()=>setFeedWindowSize(size=>size+200)}/>,
    context:chatAbout && <ApartmentChatContextChip label={chatAbout.label} onRemove={()=>setChatAboutRemoved(true)}/>,
    onWhy:cid=>{if(typeof cid==="string" && cid) openRightSlot("explain",()=>setExplainConvId(cid));},
    renderRich:group=><><ApartmentChatTurn group={group} density="compact" unified
      onConfirmAction={confirmAction} onCancelAction={cancelAction} onUndoAction={undoAction}
      onControlAction={onControlAction} controlLifecycles={controlLifecycles}
      onWhy={cid=>openRightSlot("explain",()=>setExplainConvId(cid))} aimBridge={shellState?.aimBridge}/>
      <ApartmentChatRoomRefs group={group} room={chatRoom} bridge={chatRoomBridge} bindings={chatBindingsRef.current}/></>,
    getLinks:event=>{
      if (!event || event.streaming || !chatRoom) return [];
      const api=window.HomeApartmentChatContext;
      const bindings=chatBindingsRef.current;
      if(!bindings.has(event.id)) bindings.set(event.id,api.bindEvent(event,chatRoom));
      const bound=bindings.get(event.id);
      const links=(bound?.refs || []).filter(ref=>ref.kind==="light" && !api.availability(ref,bound,chatRoom))
        .map(ref=>({label:ref.label,page:{kind:"fixture",fixtureId:ref.id,mode:"virtual"}}));
      const stations=["occupancy","camera","perception","activity","light"];
      for(const station of Array.isArray(event.stations)?event.stations:[]) {
        if(stations.includes(station)) links.push({label:station[0].toUpperCase()+station.slice(1),page:{kind:station}});
      }
      return links;
    },
  } : null;

  const isSpatialWide = unifiedHome || spatialLayout && wideMode;
  // Model discovery can leave Chat waiting for a choice while HA stays live.
  // Recheck the authenticated socket and credentials on disconnect or profile change.
  const haClient = haClientRef.current;
  const apartmentHaOnline = !!authenticatedHaSocket && authenticatedHaSocket === haClient?.ws
    && authenticatedHaSocket.readyState === WebSocket.OPEN && haClient.url === endpoint && haClient.token === token;
  const apartmentConnection = !sim.active && (connection === "picking-model" || connection === "online")
    ? (apartmentHaOnline ? "online" : "offline") : connection;
  // The unified room stays mounted on phones, but its menu overlays must not
  // reserve the desktop chat rail inside a phone-sized viewport.
  const spatialOverlayMode = isSpatialWide && wideMode;
  const spatialRailWidth = wideMode ? SPATIAL_CHAT_RAIL_WIDTH : "100%";
  const spatialStageRight = wideMode ? spatialRailWidth : 0;
  if (typeof window !== "undefined") window.__HOME_SPATIAL_MODE = isSpatialWide;
  const appColumnStyle = spatialLayout ? {
    position: "relative",
    zIndex: 5,
    marginLeft: "auto",
    width: spatialRailWidth,
    maxWidth: "100vw",
    height: "100%",
    minHeight: 0,
    display: "flex",
    flexDirection: "column",
    borderLeft: wideMode ? "1px solid rgba(184,216,255,0.055)" : "none",
    background: theme === "dark" ? "rgba(4,5,8,0.76)" : "rgba(245,246,248,0.88)",
    backdropFilter: "blur(18px)",
    boxShadow: wideMode ? "-12px 0 46px rgba(0,0,0,0.28)" : "none",
  } : {
    width: "100%",
    height: "100%",
    minHeight: 0,
    display: "flex",
    flexDirection: "column",
  };
  const spatialActiveSurface =
    perceptionLabOpen ? "perceptionLab" :
    videoLabelerOpen ? "cameras" :
    peopleOpen ? "people" :
    intelligenceOpen ? "intel" :
    lightsOpen ? "lights" : "home";
  const cleanEmbeddedApartmentState = () => {
    try {
      window.__HOME_APARTMENT_EMBEDDED_API?.exitEdit?.();
      window.__HOME_APARTMENT_EMBEDDED_API?.closeCards?.();
    } catch (e) { /* best-effort spatial cleanup */ }
  };
  /* ── Surface mutual-exclusion policy — ONE table, replacing six hand-
   * rolled copies that had drifted apart (the /apartment slash case forgot
   * to close people/intel, letting two inset-0 takeovers stack).
   * Policy: the full-screen takeovers (people / intel / labeler / apartment)
   * close each other; apartment additionally closes every drawer; the four
   * right-anchored drawers (explain / world / spatialD / look — all
   * z-index 1100 on the same edge) are exclusive with each other, retiring
   * the old "explain wins by DOM order" comment. people/intel/labeler
   * deliberately do NOT close lights or the right-slot drawers. */
  const SURFACE_CLOSERS = {
    perceptionLab: () => setPerceptionLabOpen(false),
    people: () => setPeopleOpen(false),
    intel: () => setIntelligenceOpen(false),
    labeler: () => setVideoLabelerOpen(false),
    apartment: () => setApartmentOpen(false),
    lights: () => setLightsOpen(false),
    explain: () => setExplainConvId(null),
    world: () => setWorldStateDrawerOpen(false),
    spatialD: () => setSpatialDrawerOpen(false),
    look: () => setLookDrawerOpen(false),
  };
  const RIGHT_SLOT = ["explain", "world", "spatialD", "look"];
  const SURFACE_POLICY = {
    perceptionLab: { closes: ["people", "intel", "labeler", "apartment", "lights", ...RIGHT_SLOT], open: () => setPerceptionLabOpen(true), feature: ["perceptionLab", "Perception Lab"] },
    people: { closes: ["intel", "labeler", "apartment"], open: () => setPeopleOpen(true), feature: ["people", "people"] },
    intel: { closes: ["people", "labeler", "apartment"], open: () => setIntelligenceOpen(true), feature: ["intelligence", "intelligence"] },
    labeler: { closes: ["people", "intel", "apartment"], open: () => setVideoLabelerOpen(true), feature: ["videoLabeler", "video labeler"] },
    apartment: { closes: ["people", "intel", "labeler", "lights", ...RIGHT_SLOT], open: () => setApartmentOpen(true), feature: ["apartment", "apartment"] },
    lights: { closes: ["people", "intel", "labeler", "apartment"], open: () => setLightsOpen(true), feature: ["lights", "lights"] },
  };
  const closeSurfaces = (keys) => { keys.forEach((k) => SURFACE_CLOSERS[k]()); };
  const openSurface = (key, source) => {
    const policy = SURFACE_POLICY[key];
    if (key !== "perceptionLab") setPerceptionLabOpen(false);
    closeSurfaces(policy.closes);
    policy.open();
    ensureFeature(policy.feature[0], policy.feature[1], source || "header");
  };
  /* Right-slot drawers share one edge — opening one closes its siblings. */
  const openRightSlot = (key, openFn) => {
    closeSurfaces(RIGHT_SLOT.filter((k) => k !== key));
    openFn();
  };
  const closeSpatialToolSurfaces = () => {
    cleanEmbeddedApartmentState();
    closeSurfaces(["people", "intel", "labeler", "lights", "perceptionLab", ...RIGHT_SLOT]);
  };
  /* Named header-wiring helpers — names are pinned by run-bootstrap-tests /
   * run-lights-drawer-tests / qa-browser-smoke; they may be invoked as
   * onClick handlers, so a non-string arg means "header". */
  const srcOf = (source) => (typeof source === "string" ? source : "header");
  const openPeopleFeature = (source) => openSurface("people", srcOf(source));
  const openIntelligenceFeature = (source) => openSurface("intel", srcOf(source));
  const openPerceptionLabFeature = (source) => openSurface("perceptionLab", srcOf(source));
  /* APT-P06: the camera dock's Open in Lab carries the session and the frame's
   * time; Lab opens that session when it can and says when it cannot. */
  const openPerceptionLabFromDock = (intent) => {
    setPerceptionLabIntent(intent && typeof intent.session_id === "string" ? { ...intent, seq: Date.now() } : null);
    openPerceptionLabFeature("apartment-dock");
  };
  const openVideoLabelerFeature = (source) => {
    if (!videoLabelerAvailable) {
      addEvent({
        kind: "system",
        text: "video labeler is hidden on mobile. use desktop web or the desktop app for that workflow.",
        tone: "info",
      });
      return;
    }
    openSurface("labeler", srcOf(source));
  };
  const openLightsFeature = (source) => openSurface("lights", srcOf(source));
  const openApartmentFromHeader = (source) => openSurface("apartment", srcOf(source));
  const metricsStrip = (
    <MetricsStrip
      metrics={metrics}
      metricsHistory={metricsHistory}
      style={metricsStyle}
      metricsBase={metricsBase || metricsBaseFromEndpoint(endpoint)}
      bridgeHealth={bridgeHealth}
      networkMetrics={networkMetrics}
      visionSidecarOnline={visionSidecarOnline}
      visionHealth={visionHealth}
      hostMetrics={hostMetrics}
      frigateMetrics={frigateMetrics}
      connection={connection}
      sidecarOnline={sidecarOnline}
      bridgeOnline={bridgeOnline}
      aiStackOnline={aiStackOnline}
      aiStackState={aiStackState}
      aiStackStatusError={aiStackStatusError}
      roomContext={roomContext}
      voice={voice}
      identity={identity}
      media={media}
      cameraLabels={cameraLabels}
      recentPerceptions={events.filter((e) => !e.privateCameraContext && e.kind === "perception").slice(-5)}
      traceSummary={traceSummary}
      lastTrace={lastTrace}
      setTraceSummary={setTraceSummary}
      setLastTrace={setLastTrace}
      onTracesFetched={handleTracesFetched}
      onRoutingLogFetched={handleRoutingLogFetched}
      proactive={proactive}
      onProactiveAction={handleProactiveStatusAction}
      simActive={sim.active}
      labTurnsRef={labTurnsRef}
      labSamplesRef={labSamplesRef}
      labTick={labTick}
      token={token}
      endpoint={endpoint}
      dockMode={isSpatialWide}
      mobile={mobile}
    />
  );

  return (
    <div ref={rootRef} data-theme={theme} className={unifiedHome ? "apt-home-shell" : undefined}
      data-den-design={denLayout ? "on" : undefined} data-den-drawer={denLayout ? (denDrawerOpen ? "open" : "closed") : undefined}
      data-home-layout={homeLayout} data-panel={shellTab} data-sheet={shellDetent} data-dock={shellState?.dockState || "default"}
      data-den-workspace={hasDenWorkspace ? "1" : undefined} data-den-inspecting={inspectingDen ? "1" : undefined}
      data-has-perception={shellState?.hasPerception ? "1" : "0"} style={{
      "--apt-sheet-height": shellDetent === "full" ? "calc(100% - 52px)" : shellDetent === "half" ? "50%" : "150px",
      "--hg-row-py": density === "condensed" ? `${8}px` : `${14}px`,
      position: "relative",
      display: "flex", flexDirection: "column",
      width: "100%",
      height: "100%",
      minHeight: mobile ? "100dvh" : 0,
      background: spatialLayout ? "#000" : "var(--hg-bg-0)",
      color: "var(--hg-fg-0)",
      fontFamily: "'Geist', system-ui, sans-serif",
      overflow: "hidden",
      paddingBottom: 0,
    }}>
      {unifiedHome && !denLayout && <>
        <ApartmentHomeBar state={shellState} theme={theme} simulationActive={!!sim.active} videoLabelerAvailable={videoLabelerAvailable} onTheme={() => setTheme(t => t === "dark" ? "light" : "dark")}
          recordingBanner={window.HomePerceptionLabRecordingBanner && <window.HomePerceptionLabRecordingBanner inline labOpen={perceptionLabOpen} onOpen={openPerceptionLabFeature} />}
          onPreviousHome={() => chooseHomeLayout("classic")} onFeature={key => {
            if (key === "metrics") { setShellMetricsOpen(true); return; }
            if (key === "preferences") { showShellTab("chat"); setRemotePanelOpen(true); return; }
            if (key === "simulation") { setSimulationControlsOpen(true); return; }
            if (key === "labeler") { openVideoLabelerFeature("home-menu"); return; }
            openSurface(key, "home-menu");
          }} />
      </>}
      {isSpatialWide && window.HomeApartmentView && (
        <div className={unifiedHome ? "apt-home-stage" : undefined} data-theme={unifiedHome ? theme : "dark"} style={{
          position: "absolute",
          top: 0,
          left: 0,
          bottom: 0,
          right: spatialStageRight,
          zIndex: 0,
          minWidth: 0,
          overflow: "hidden",
          background: "#000",
        }}>
          <window.HomeApartmentView
            denScan={denLayout}
            open={true}
            embedded={true}
            onClose={() => {}}
            endpoint={endpoint}
            token={token}
            sim={sim}
            connection={apartmentConnection}
            unifiedShell={unifiedHome}
            shellControlsHost={shellControlsHost}
            shellCameraHost={shellCameraHost}
            onShellState={setShellState}
            onShowShellControls={showShellControls}
            onShowShellAim={showShellAim}
            onOpenPerceptionLab={openPerceptionLabFromDock}
          />
          {!unifiedHome && <SpatialModeRail
            active={spatialActiveSurface}
            theme={theme}
            opsVisible={spatialOpsDockOpen}
            onHome={() => {
              closeSpatialToolSurfaces();
              setSpatialOpsDockOpen(true);
            }}
            onCameras={() => {
              closeSpatialToolSurfaces();
              setSpatialOpsDockOpen(false);
              setVideoLabelerOpen(true);
              ensureFeature("videoLabeler", "video labeler", "spatial-rail");
            }}
            onPeople={() => {
              closeSpatialToolSurfaces();
              setSpatialOpsDockOpen(false);
              setPeopleOpen(true);
              ensureFeature("people", "people", "spatial-rail");
            }}
            onIntelligence={() => {
              closeSpatialToolSurfaces();
              setSpatialOpsDockOpen(false);
              setIntelligenceOpen(true);
              ensureFeature("intelligence", "intelligence", "spatial-rail");
            }}
            onPerceptionLab={openPerceptionLabFeature}
            onLights={() => {
              closeSpatialToolSurfaces();
              setSpatialOpsDockOpen(false);
              setLightsOpen(true);
              ensureFeature("lights", "lights", "spatial-rail");
            }}
            onOps={() => {
              closeSpatialToolSurfaces();
              setSpatialOpsDockOpen((open) => !open);
            }}
            onToggleTheme={() => setTheme((t) => t === "dark" ? "light" : "dark")}
          />}
          { !unifiedHome && spatialOpsDockOpen && (
            <div
              className="hg-fade"
              style={{
                position: "absolute",
                left: 82,
                right: "auto",
                bottom: 50,
                width: "min(620px, calc(100% - 118px))",
                zIndex: 4,
                maxHeight: "min(245px, 26vh)",
                overflow: "hidden",
                border: "1px solid rgba(184,216,255,0.08)",
                borderRadius: 6,
                background: "rgba(3,5,8,0.58)",
                backdropFilter: "blur(12px)",
                boxShadow: "0 14px 44px rgba(0,0,0,0.30)",
              }}
            >
              {metricsStrip}
            </div>
          )}
        </div>
      )}
      {/* The column follows the room in the DOM so Tab moves header → room → inspector → dock (SPEC › Keyboard). */}
      {unifiedHome && <>
        {denLayout ? <window.HomeDS.DenWorkspace
          room={shellState} navigationSession={scopedConversation} tab={shellTab} onTabChange={showShellTab}
          open={denDrawerOpen} onOpenChange={setDenDrawerOpen}
          legacyHostRef={setShellControlsHost} cameraHostRef={setShellCameraHost}
          unread={shellChatUnread} simulation={!!sim.active} videoLabelerAvailable={videoLabelerAvailable} benchAvailable={benchConsole!=="down"} theme={theme}
          chat={denChatPanel}
          liveWorkspace={denWorkspace}
          renderLiveEvidence={(id, close, navigate) => id === "lighting-coordinator" ?
            <DenPanelMount element={denWorkspace?.controlsElement} /> :
            id === "sofa-lighting" ? <DenPanelMount element={denWorkspace?.sofaElement} /> :
            denWorkspace && <DenNodeInspector workspace={denWorkspace} selection={{ id }} tab={shellTab}
              close={close} navigate={navigate} embedded />}
          recordingBanner={window.HomePerceptionLabRecordingBanner && <window.HomePerceptionLabRecordingBanner den inline labOpen={perceptionLabOpen} onOpen={openPerceptionLabFeature} />}
          onFeature={key => {
            if (key === "bench") { if(benchConsole!=="down") openBenchConsole(); return; }
            if (key === "classic") { chooseHomeLayout("classic"); return; }
            if (key === "theme") { setTheme(t => t === "dark" ? "light" : "dark"); return; }
            if (key === "setup") { shellState.openSetup?.(); return; }
            if (key === "metrics") { setShellMetricsOpen(true); return; }
            if (key === "preferences") { showShellTab("chat"); setRemotePanelOpen(true); return; }
            if (key === "simulation") { setSimulationControlsOpen(true); return; }
            if (key === "labeler") { openVideoLabelerFeature("home-menu"); return; }
            openSurface(key,"home-menu");
          }} /> : <aside className="apt-home-panel" aria-label="Home workspace">
          <ApartmentSheetGrip detent={shellDetent} onDetent={chooseShellDetent} />
          <nav className="apt-home-tabs" aria-label="Home workspace tabs">
            <div role="tablist" aria-label="Home panels">
              {[["controls", "Controls"], ["camera", "Camera · JEV"], ["chat", "Chat"]].map(([key, label]) =>
                <button type="button" role="tab" key={key} id={`apt-home-tab-${key}`}
                  aria-selected={shellTab === key} aria-controls={`apt-home-panel-${key}`}
                  aria-label={key === "chat" && shellChatUnread ? "Chat, unread replies" : undefined}
                  tabIndex={shellTab === key ? 0 : -1}
                  onKeyDown={event => {
                    if (!["ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)) return;
                    event.preventDefault();
                    const keys = ["controls", "camera", "chat"].filter(value => document.getElementById(`apt-home-tab-${value}`)?.getClientRects().length);
                    const index = keys.indexOf(key);
                    const next = event.key === "Home" ? keys[0] : event.key === "End" ? keys[keys.length - 1]
                      : keys[(index + (event.key === "ArrowRight" ? 1 : keys.length - 1)) % keys.length];
                    showShellTab(next); document.getElementById(`apt-home-tab-${next}`)?.focus();
                  }} onClick={() => showShellTab(key)}>{label}{key === "chat" && shellChatUnread
                    && <span className="apt-home-unread" data-apartment-chat-unread="1" aria-hidden="true" />}</button>)}
            </div>
          </nav>
          {inspectingDen && <DenNodeInspector workspace={denWorkspace} selection={denSelection} tab={shellTab}
            close={closeDenNode} navigate={id => setDenSelection(previous => ({ ...previous, id }))} />}
          <div className="apt-home-controls" id="apt-home-panel-controls" role="tabpanel" aria-labelledby="apt-home-tab-controls"
            hidden={shellTab !== "controls" || inspectingDen}>
            {hasDenWorkspace && !sim.active && denWorkspace.sofaElement && <DenPanelMount element={denWorkspace.sofaElement} />}
            {hasDenWorkspace && <DenControlsDecision workspace={denWorkspace} />}
            {hasDenWorkspace && <DenPanelMount element={denWorkspace.controlsElement} />}
            <div ref={setShellControlsHost} className="apt-controls-content" />
          </div>
          <div className="apt-home-camera" id="apt-home-panel-camera" role="tabpanel" aria-labelledby="apt-home-tab-camera" ref={setShellCameraHost}>
            {!shellState?.hasPerception && <div className="apt-home-empty"><h2>Camera · JEV</h2>
              <p>No analyzed-frame source is configured for this home.</p><p>Existing camera views remain available from the room.</p>
              <p>Presence, video, pose and inference are independent. Presence sensors are not configured here.</p></div>}
          </div>
        </aside>}
        {shellMetricsOpen && <div ref={shellMetricsRef} className="apt-home-metrics" role="dialog" aria-modal="true" aria-label="Home metrics">
          <button type="button" onClick={() => setShellMetricsOpen(false)}>Back</button>{metricsStrip}</div>}
      </>}
      {isSpatialWide && !window.HomeApartmentView && (
        <div className={unifiedHome ? "apt-home-stage" : undefined} data-theme={unifiedHome ? theme : "dark"} style={{
          position: "absolute",
          top: 0,
          left: 0,
          bottom: 0,
          right: spatialStageRight,
          zIndex: 0,
          minWidth: 0,
          overflow: "hidden",
          background: "#000",
        }}>
          <FeatureLoadingSurface
            open={true}
            title="apartment"
            status={featureStatusFor("apartment")}
            error={featureLoadErrors.apartment}
            onRetry={() => ensureFeature("apartment", "apartment", "retry")}
            mobile={mobile}
            fullscreen={false}
          />
        </div>
      )}
      <SimulationControlsDialog
        open={simulationControlsOpen}
        sim={sim}
        onClose={() => setSimulationControlsOpen(false)}
      />
      <RemoteProfileDialog
        open={remotePanelOpen}
        profile={serviceProfile}
        probeResults={serviceProbeResults}
        readiness={serviceReadiness}
        running={serviceProbeRunning}
        onClose={() => { setRemotePanelOpen(false); resetFeedScrollTop(); }}
        onProfileChange={applyServiceProfile}
        onRemoteCheck={() => runRemoteCheck(true)}
        onDebugBundle={copyDebugBundle}
        onCopyRecovery={copyRecoveryCommands}
        onCopyServiceUrls={copyServiceUrls}
        mobile={mobile}
      />
      {/* Addendum 14 / Slice 3 — people overlay. Opens from the header
          button; closes via Escape or its own close button. NOT inside
          the metrics drawer (per AR-13). */}
      {window.HomePeopleOverlay && (
        <window.HomePeopleOverlay
          key={JSON.stringify([
            "private-people",
            String(endpoint || "").replace(/\/+$/, ""),
            String(token || ""),
          ])}
          open={peopleOpen}
          onClose={closePeopleOverlay}
          endpoint={endpoint}
          token={token}
          client={haClientRef.current}
          connection={connection}
          sim={sim}
          spatialMode={spatialOverlayMode}
        />
      )}
      {peopleOpen && !window.HomePeopleOverlay && (
        <FeatureLoadingSurface
          open={peopleOpen}
          title="people"
          status={featureStatusFor("people")}
          error={featureLoadErrors.people}
          onClose={closePeopleOverlay}
          onRetry={() => ensureFeature("people", "people", "retry")}
          mobile={mobile}
        />
      )}
      {/* M5 (Addendum 27) — explainability drawer. Mounted alongside
          people overlay so it can co-exist (people open + drawer open
          for a tool-firing turn = both visible, drawer on the right). */}
      {window.HomeIntelligenceOverlay && (
        <window.HomeIntelligenceOverlay
          open={intelligenceOpen}
          onClose={() => setIntelligenceOpen(false)}
          metricsBase={metricsBase}
          endpoint={endpoint}
          spatialMode={spatialOverlayMode}
        />
      )}
      {window.HomePerceptionLab && <window.HomePerceptionLab open={perceptionLabOpen} onClose={() => setPerceptionLabOpen(false)} spatialMode={spatialOverlayMode}
        intent={perceptionLabIntent} />}
      {!unifiedHome && window.HomePerceptionLabRecordingBanner && <window.HomePerceptionLabRecordingBanner labOpen={perceptionLabOpen} onOpen={openPerceptionLabFeature} />}
      {perceptionLabOpen && !window.HomePerceptionLab && <FeatureLoadingSurface open={perceptionLabOpen} title="Perception Lab" status={featureStatusFor("perceptionLab")} error={featureLoadErrors.perceptionLab} onClose={() => setPerceptionLabOpen(false)} onRetry={() => ensureFeature("perceptionLab", "Perception Lab", "retry")} mobile={mobile} />}
      {intelligenceOpen && !window.HomeIntelligenceOverlay && (
        <FeatureLoadingSurface
          open={intelligenceOpen}
          title="intelligence"
          status={featureStatusFor("intelligence")}
          error={featureLoadErrors.intelligence}
          onClose={() => setIntelligenceOpen(false)}
          onRetry={() => ensureFeature("intelligence", "intelligence", "retry")}
          mobile={mobile}
        />
      )}
      {/* /labeler — full-screen video timeline labeler (M0 shell; see
          home-video-labeler.jsx). Sim containment lives in the overlay +
          its data layer (media URLs bypass tauriFetch). */}
      {videoLabelerAvailable && window.HomeVideoLabelerOverlay && (
        <window.HomeVideoLabelerOverlay
          open={videoLabelerOpen}
          onClose={() => setVideoLabelerOpen(false)}
          sim={sim}
          spatialMode={spatialOverlayMode}
        />
      )}
      {videoLabelerAvailable && videoLabelerOpen && !window.HomeVideoLabelerOverlay && (
        <FeatureLoadingSurface
          open={videoLabelerOpen}
          title="video labeler"
          status={featureStatusFor("videoLabeler")}
          error={featureLoadErrors.videoLabeler}
          onClose={() => setVideoLabelerOpen(false)}
          onRetry={() => ensureFeature("videoLabeler", "video labeler", "retry")}
          mobile={mobile}
        />
      )}
      {window.HomeExplainDrawer && (
        <window.HomeExplainDrawer
          open={explainConvId != null}
          convId={explainConvId}
          onClose={() => setExplainConvId(null)}
          endpoint={endpoint}
          token={token}
          sim={sim}
          connection={connection}
        />
      )}
      {window.HomeLightsDrawer && (
        <window.HomeLightsDrawer
          open={lightsOpen}
          onClose={() => setLightsOpen(false)}
          client={haClientRef.current}
          connection={connection}
          sim={sim}
          spatialMode={spatialOverlayMode}
          askExternal={(payload) => {
            // Pre-fill the chat input with a structured `/ask`-prefixed
            // message containing full layer context + the user's intent.
            // The `/ask` prefix forces external-provider routing (ChatGPT)
            // for that single turn — bypasses the local Qwen3-VL
            // classifier, which has no code-editing tools and would just
            // refuse / give a generic answer for these change requests.
            //
            // The user reviews the populated message + presses Send to
            // dispatch. Nothing happens automatically; this is just a
            // structured-prompt bootstrap.
            const { title, intro, knobs, fileLocation, whyFrozen, userIntent } = payload || {};
            const knobsBlock = (knobs || []).map(k => {
              const cur = k.current != null ? ` = ${k.current}` : "";
              const desc = k.desc ? `  — ${k.desc}` : "";
              return `  ${k.name}${cur}${desc}`;
            }).join("\n");
            const text =
              `/ask I want to change a layer of my Living Lights automation system.\n\n` +
              `Layer: ${title}\n` +
              `File location: ${fileLocation}\n` +
              `Why it's hard to change: ${whyFrozen}\n\n` +
              `What this layer does:\n${intro}\n\n` +
              `What's tunable (with current values):\n${knobsBlock}\n\n` +
              `What I want changed:\n${userIntent}\n\n` +
              `Please:\n` +
              `1. Explain what changing this would actually do — trade-offs, side effects, things to watch for.\n` +
              `2. Propose specific values to try (give me concrete numbers, not ranges).\n` +
              `3. Tell me exactly how to apply the change — file path + the lines to edit + any rebuild/restart steps.`;
            if (typeof setInput === "function") setInput(text);
            if (unifiedHome) {
              showShellTab("chat");
              setFocusToken(value => value + 1);
            }
          }}
        />
      )}
      {lightsOpen && !window.HomeLightsDrawer && (
        <FeatureLoadingSurface
          open={lightsOpen}
          title="lights"
          status={featureStatusFor("lights")}
          error={featureLoadErrors.lights}
          onClose={() => setLightsOpen(false)}
          onRetry={() => ensureFeature("lights", "lights", "retry")}
          mobile={mobile}
        />
      )}
      {/* F-32 (Addendum 27) — world-state drawer. Same right-anchored
          slot as the explain drawer; users typically open one OR the
          other (both technically valid but the explain drawer wins
          z-order if both happen to be open). */}
      {window.HomeWorldStateDrawer && (
        <window.HomeWorldStateDrawer
          open={worldStateDrawerOpen}
          onClose={() => setWorldStateDrawerOpen(false)}
          endpoint={endpoint}
          token={token}
          sim={sim}
          initialRoom={worldStateInitialRoom}
        />
      )}
      {worldStateDrawerOpen && !window.HomeWorldStateDrawer && (
        <FeatureLoadingSurface
          open={worldStateDrawerOpen}
          title="world state"
          status={featureStatusFor("world")}
          error={featureLoadErrors.world}
          onClose={() => setWorldStateDrawerOpen(false)}
          onRetry={() => ensureFeature("world", "world state", "retry")}
          mobile={mobile}
        />
      )}
      {/* Addendum 38 Phase 1 — /spatial light-footprint drawer. Same
          right-anchored slot as the world-state + explain drawers. */}
      {window.HomeSpatialDrawer && (
        <window.HomeSpatialDrawer
          open={spatialDrawerOpen}
          onClose={() => setSpatialDrawerOpen(false)}
          endpoint={endpoint}
          token={token}
          sim={sim}
        />
      )}
      {spatialDrawerOpen && !window.HomeSpatialDrawer && (
        <FeatureLoadingSurface
          open={spatialDrawerOpen}
          title="spatial"
          status={featureStatusFor("spatial")}
          error={featureLoadErrors.spatial}
          onClose={() => setSpatialDrawerOpen(false)}
          onRetry={() => ensureFeature("spatial", "spatial", "retry")}
          mobile={mobile}
        />
      )}
      {/* /apartment — full-screen 3D spatial command center. Full-viewport
          takeover (not the right-anchored drawer slot); engine stays warm
          across open/close. */}
      {window.HomeApartmentView && !spatialLayout && (
        <window.HomeApartmentView
          open={apartmentOpen}
          onClose={() => setApartmentOpen(false)}
          endpoint={endpoint}
          token={token}
          sim={sim}
          connection={apartmentConnection}
        />
      )}
      {apartmentOpen && !spatialLayout && !window.HomeApartmentView && (
        <FeatureLoadingSurface
          open={apartmentOpen}
          title="apartment"
          status={featureStatusFor("apartment")}
          error={featureLoadErrors.apartment}
          onClose={() => setApartmentOpen(false)}
          onRetry={() => ensureFeature("apartment", "apartment", "retry")}
          mobile={mobile}
        />
      )}
      {/* Phase 0.5 — /look "Thinking with Visual Primitives" drawer. Same
          right-anchored slot; keyed on the command nonce so a repeated
          /look remounts fresh and re-runs. */}
      {window.HomeLookDrawer && (
        <window.HomeLookDrawer
          key={lookInitial.nonce}
          open={lookDrawerOpen}
          onClose={() => setLookDrawerOpen(false)}
          metricsBase={metricsBase || metricsBaseFromEndpoint(endpoint)}
          sim={sim}
          initialCamera={lookInitial.camera}
          initialQuestion={lookInitial.question}
          onTranscript={(e) => {
            // Bug-fix: /look Q&A is retained in the chat transcript.
            if (!e) return;
            if (e.type === "question") {
              addEvent({ kind: "user", text: e.text });
            } else if (e.type === "answer") {
              addEvent({
                kind: "perception",
                text: `${e.camera} — ${e.answer || "(no answer)"}`,
                snapshotUrl: e.annotatedUrl || null,
                imageMode: e.annotatedUrl ? "annotated" : undefined,
              });
            } else if (e.type === "error") {
              addEvent({ kind: "system", tone: "error",
                         text: `look · ${e.text}` });
            }
          }}
        />
      )}
      {lookDrawerOpen && !window.HomeLookDrawer && (
        <FeatureLoadingSurface
          open={lookDrawerOpen}
          title="look"
          status={featureStatusFor("look")}
          error={featureLoadErrors.look}
          onClose={() => setLookDrawerOpen(false)}
          onRetry={() => ensureFeature("look", "look", "retry")}
          mobile={mobile}
        />
      )}
      {!denLayout && <HomeChatSurface unified={unifiedHome} active={shellTab === "chat" && !inspectingDen} style={appColumnStyle}>
      <div id="apt-home-panel-chat" role={unifiedHome ? "tabpanel" : undefined}
        aria-labelledby={unifiedHome ? "apt-home-tab-chat" : undefined} style={{display:"contents"}}>
      {!unifiedHome && <button type="button" className="apt-home-enable" onClick={() => chooseHomeLayout("unified")}>Open redesigned Home</button>}
      <HomeHeader
        unified={unifiedHome}
        chatSourceLine={unifiedHome ? [hasLiveModelName(model) ? model : "Model not chosen",
          sim.active ? "Simulation" : shellState?.siteId === "victoria" ? "Victoria · modeled room"
            : shellState?.siteId === "echo" ? "Los Angeles · Home Assistant" : "Home Assistant"].join(" · ") : ""}
        onExplainLastAnswer={() => handleCommand("/why")}
        onCopyTranscript={copyConversationTranscript}
        onNewConversation={requestClearConfirm}
        conversationCopyState={conversationCopyState}
        conversationCopyDisabledReason={conversationCopyDisabledReason}
        theme={theme}
        onToggleTheme={isSpatialWide ? null : () => setTheme((t) => t === "dark" ? "light" : "dark")}
        voice={voice}
        connection={connection}
        sidecarOnline={sidecarOnline}
        bridgeOnline={bridgeOnline}
        bridgeHealth={bridgeHealth}
        visionSidecarOnline={visionSidecarOnline}
        visionHealth={visionHealth}
        frigateMetrics={frigateMetrics}
        cameraLabels={cameraLabels}
        sim={sim}
        muteState={muteState}
        onUnmuteClick={handleUnmuteClick}
        onOpenPeople={isSpatialWide ? null : openPeopleFeature}
        onOpenIntelligence={isSpatialWide ? null : openIntelligenceFeature}
        onOpenVideoLabeler={isSpatialWide || !videoLabelerAvailable ? null : openVideoLabelerFeature}
        onOpenApartment={isSpatialWide ? null : openApartmentFromHeader}
        onOpenPerceptionLab={isSpatialWide ? null : openPerceptionLabFeature}
        onOpenBench={benchConsole === "down" ? null : openBenchConsole}
        benchVerified={benchConsole === "up"}
        onOpenLights={isSpatialWide ? null : openLightsFeature}
        onOpenSimulationControls={() => setSimulationControlsOpen(true)}
        aiStackState={aiStackState}
        metrics={metrics}
        serviceProfile={serviceProfile}
        onOpenRemoteProfile={() => setRemotePanelOpen(true)}
        peopleButtonRef={peopleButtonRef}
        mobile={mobile}
      />
      {/* Boot sequence — one atomic conditional. While bootPhase !== "ready"
          the whole middle of the app (WelcomeBanner → VoiceBanner) is replaced
          by BootSequence; HomeHeader + InputRow stay mounted so the frame
          doesn't jump. The → "ready" reveal uses hg-fade so it reads as the
          boot logo settling into place. */}
      {bootPhase !== "ready" ? (
        <BootSequence
          className={unifiedHome ? "apt-ui-chat-boot" : undefined}
          mode={bootPhase === "settling" ? "settling" : bootMode}
          onComplete={handleBootComplete}
        />
      ) : (
      <div className="hg-fade" role="main" style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
      <h1 className="sr-only">Home</h1>
      {/* F.3 revised: latency lives inside MetricsStrip now (expanded view)
          alongside GPU/VRAM. No separate floating panel. */}
      <WelcomeBanner
        identity={identity}
        arrival={arrival}
        onDismiss={() => setArrival(null)}
      />
      {connection === "online" && (
        <HomeVisionCard
          haUrl={endpoint}
          token={token}
          labels={cameraLabels}
          identity={identity}
          media={media}
          wideMode={wideMode && !isSpatialWide}
          spatialMode={isSpatialWide}
          suppressOpen={isSpatialWide && input.startsWith("/")}
          simCameraStates={sim.active ? (simCameraStates || window.SimDefaultCameraMap) : null}
          simActive={sim.active}
        />
      )}
      <div
        ref={feedRef}
        className={unifiedHome ? "hg-scroll apt-ui-chat-feed" : "hg-scroll"}
        tabIndex={0}
        onScroll={onFeedScroll}
        style={{
          flex: 1, overflowY: "auto",
          background: "var(--hg-bg-0)",
          paddingTop: mobile ? 8 : 0,
          paddingBottom: mobile ? 18 : 0,
          boxSizing: "border-box",
        }}>
        {window.HomeServe?.active && !["online", "connecting", "reconnecting", "picking-model"].includes(connection) &&
          <p role="status" data-home-managed-ha="unavailable" style={{ margin: "12px 20px", color: "var(--hg-fg-2)" }}>
            Home Assistant is unavailable.
          </p>}
        {isFirstRunVisible(connection, events) ? (
          <FirstRun
            connection={connection}
            endpoint={endpoint}
            token={token}
            onConnect={connectTo}
            availableModels={availableModels}
            onPickModel={confirmModel}
            onSimulation={() => {
              sim.activate?.("healthy");
              addEvent({ kind: "system", text: "[sim] simulation mode activated - healthy", tone: "info" });
            }}
            compact={isSpatialWide || mobile}
            serviceProfile={serviceProfile}
            onProfileChange={applyServiceProfile}
            onOpenRemotePanel={() => setRemotePanelOpen(true)}
            onRemoteCheck={() => runRemoteCheck(true)}
            serviceProbeResults={serviceProbeResults}
            serviceProbeRunning={serviceProbeRunning}
            nativeSecure={window.IS_TAURI === true}
            onNativeAuth={openAgentSurface}
          />
        ) : (
          <div role="log" aria-label="conversation" style={{
            // Phase 1.5 item 7: chat widens with the window past 700px,
            // capped at 1200px so very wide displays still feel readable.
            maxWidth: isSpatialWide ? "100%" : wideMode ? "min(1200px, 95vw)" : 640,
            margin: "0 auto",
          }}>
            {!isSpatialWide && <BootBanner metrics={metrics} />}
            {feedGroups.length > feedWindowSize && (
              <button
                type="button"
                className="hg-focusable"
                onClick={() => setFeedWindowSize((s) => s + 200)}
                style={{
                  display: "block",
                  margin: "10px auto",
                  padding: "5px 12px",
                  background: "var(--hg-input-bg)",
                  border: "1px solid var(--hg-border)",
                  borderRadius: 5,
                  cursor: "pointer",
                  color: "var(--hg-fg-1)",
                  fontFamily: "'Geist Mono', monospace",
                  fontSize: 10,
                  letterSpacing: "0.08em",
                }}
              >show earlier messages ({feedGroups.length - feedWindowSize} hidden)</button>
            )}
            {/* Keyed by turn identity — turnKey is stable across the
              * thinking-stub → bubble transition (the first event id churns
              * there); the speaker prefix disambiguates the user echo from
              * the assistant reply, which share one turnKey. The wrapper's
              * contentVisibility lets the browser skip layout/paint of
              * off-screen turns. */}
            {feedGroups.slice(-feedWindowSize).map((g, i) => (
              <div
                key={`${g.speaker}:${g.events[0]?.turnKey ?? g.events[0]?.id ?? i}`}
                style={{ contentVisibility: "auto", containIntrinsicSize: "auto 90px" }}
              >
                <ApartmentChatTurn group={g} unified={unifiedHome} density={isSpatialWide ? "compact" : density}
                  onConfirmAction={confirmAction} onCancelAction={cancelAction}
                  onUndoAction={undoAction}
                  onControlAction={onControlAction} controlLifecycles={controlLifecycles}
                  onWhy={(cid) => openRightSlot("explain", () => setExplainConvId(cid))} aimBridge={shellState?.aimBridge} />
                {unifiedHome && <ApartmentChatRoomRefs group={g} room={chatRoom} bridge={chatRoomBridge} bindings={chatBindingsRef.current} />}
              </div>
            ))}
          </div>
        )}
      </div>
      {!isSpatialWide && metricsStrip}
      <VoiceBanner voice={voice} onRetry={toggleMic} />
      </div>
      )}
      {window.HG_WEB_MODE && window.HomeCameraQuery && (
        <div style={{display:'flex',alignItems:'center',gap:10,padding:'6px 16px',fontSize:12,color:'var(--hg-fg-2)',flexShrink:0}}>
          <label htmlFor="conversation-home-view">Home</label>
          <select id="conversation-home-view" aria-label="Default home for commands" value={homeChoice}
            onChange={event=>chooseHome(event.target.value)}
            style={{background:'var(--hg-bg)',color:'var(--hg-fg-1)',border:'1px solid var(--hg-border)',borderRadius:5,padding:'5px 8px',font:'inherit'}}>
            <option value="auto">Auto</option>
            <option value="echo">Los Angeles</option>
            <option value="victoria">Victoria</option>
          </select>
          <span style={{fontSize:11,minWidth:0,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>
            {homeChoice !== 'auto' ? `Light commands without a home go to ${homeChoice === 'victoria' ? 'Victoria' : 'Los Angeles'}`
              : !autoHome ? 'Finding where you are…'
              : `${autoHome.site === 'victoria' ? 'Victoria' : 'Los Angeles'}${autoHome.label ? ` — ${autoHome.label}` : ''}`}
          </span>
        </div>
      )}
      {chatAbout && <ApartmentChatContextChip label={chatAbout.label} onRemove={() => setChatAboutRemoved(true)} />}
      <InputRow
        unified={unifiedHome}
        value={input}
        onChange={setInput}
        onSend={sendInput}
        voice={voice}
        onMicToggle={toggleMic}
        isStreaming={denScopeEnabled ? denChatSession.working : events.some((e) => e.streaming)}
        onStop={denScopeEnabled ? denChatSession.stop : stopStreaming}
        focusToken={focusToken}
        mobile={mobile}
        theme={theme}
      />
      </div>
      </HomeChatSurface>}
      {/* External Reasoning provider key-entry modal. position:fixed
       * inside the component itself, so this can render anywhere. See
       * home-external.jsx for the modal definition. */}
      {externalKeyModalOpen && window.ExternalKeyModal && (
        <window.ExternalKeyModal
          onClose={(result) => {
            setExternalKeyModalOpen(false);
            if (result?.saved)   addEvent({ kind: "system", text: "external provider key saved · auto-routing enabled", tone: "ok" });
            if (result?.cleared) addEvent({ kind: "system", text: "external provider key cleared", tone: "info" });
          }}
        />
      )}
    </div>
  );
}

function EmptyHint() { return <BootBanner />; }

/* Look-only (window.HomeLookOnly, which the gateway sets for a tailnet device with no session): the den's apartment
 * view, in Lighting, with its live markers (home-den-live-view.mjs), and nothing that writes. HomeNormalApp never
 * mounts, so there's no chat, Home Assistant, camera, metric, Lab or other home, and nothing asks the gateway for
 * what it refuses that device. Panels the view would portal into the Home column have no column here. */
const HOME_LOOK_ONLY_SIM = Object.freeze({ active: false });
function HomeLookOnlyApp() {
  const [ready, setReady] = useState(() => !!window.HomeApartmentView);
  const [error, setError] = useState(null);
  // Never connected: Home Assistant isn't among what a look-only device may read (the live mounts above get it).
  const LookOnlyApartmentView = window.HomeApartmentView;
  useEffect(() => {
    document.title = "Den · live · look-only";
    if (window.HomeApartmentView) return;
    window.HomeFeatureLoader?.load("apartment", "look-only")
      .then(() => setReady(!!window.HomeApartmentView), err => setError(err?.message || String(err)));
  }, []);
  return <div className="apt-home-shell" data-theme="dark" data-home-layout="unified" data-look-only="1"
    style={{ position: "relative", width: "100%", height: "100%", minHeight: "100dvh", background: "#000", overflow: "hidden" }}>
    <header className="apt-home-topbar"><span className="apt-home-wordmark">Home</span>
      <span className="apt-home-look-only" data-den-live-label="1">Den · live · look-only</span>
      {/* A device whose session lapsed lands here too: sign-in is one tap away. */}
      <a className="apt-home-look-only-signin" href="/auth" data-den-live-signin="1">Sign in</a></header>
    <div className="apt-home-stage" data-theme="dark" style={{ position: "absolute", top: 0, left: 0, bottom: 0, right: 0,
      zIndex: 0, minWidth: 0, overflow: "hidden", background: "#000" }}>
      {ready ? <LookOnlyApartmentView open={true} embedded={true} onClose={() => {}} endpoint="" token=""
        sim={HOME_LOOK_ONLY_SIM} connection="disconnected" unifiedShell={true} />
        : <p className="apt-home-look-only-status" role={error ? "alert" : "status"}>{error ? `The den view didn't load: ${error}` : "Loading the den…"}</p>}
    </div>
  </div>;
}

function HomeApp(props) { return !window.HomeServe?.active && window.HomeLookOnly?.active ? <HomeLookOnlyApp /> : <HomeNormalApp {...props} />; }
Object.assign(window, { HomeApp, HomeHeader, MetricsStrip, InputRow, MicButton, VoiceBanner, EventRenderer, fmtTime });
