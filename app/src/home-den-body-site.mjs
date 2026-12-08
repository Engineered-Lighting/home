import { denSourceClockInterval } from './home-den-model-runtime.mjs';
import { producerCaptureAgeTiming } from './home-den-latency.mjs';

// body-v2 capture_ts is on the run's lease clock. People capture_mono is on the
// tracker's monotonic clock. Their independent request/receipt brackets both use
// browser performance time. Neither packet's epoch nor half an RTT is an offset.
const SITE_WINDOW_S = 0.5, PERCEPTION_LEASE_S = 1.5;
const finite = Number.isFinite;
const xyPair = xy => Array.isArray(xy) && xy.length === 2 && xy.every(finite);

function measuredTrack(track, tracks, frame) {
    if (track.service_run_id !== frame.service_run_id || track.camera_epoch !== frame.camera_epoch
        || track.state !== 'confirmed' || track.association_status !== 'confident' || track.position_basis !== 'stereo'
        || !Number.isSafeInteger(track.association_revision) || track.association_revision < 0
        || !finite(track.sigma_m) || track.sigma_m < 0 || track.sigma_m > 0.25 || !xyPair(track.xy_m)) return null;
    const ids = track.current_obs_ids;
    if (!Array.isArray(ids) || !ids.length || !ids.every(id => typeof id === 'string' && id.length)
        || tracks.some(other => other !== track && (other.track_id === track.track_id
            || Array.isArray(other.current_obs_ids) && other.current_obs_ids.some(id => ids.includes(id))))) return null;
    const cert = track.room_position;
    if (Object.hasOwn(track, 'room_position') && (cert?.basis !== 'measured' || !xyPair(cert.xy_m)
        || cert.observed_mono !== frame.capture_mono || !Number.isSafeInteger(cert.segment) || cert.segment < 1)) return null;
    return { xy: (cert?.xy_m ?? track.xy_m).slice(), revision: track.association_revision, segment: cert?.segment ?? null };
}

export function createDenBodySiteHistory() {
    let history = [];
    function clear() { history = []; }
    function observe(event) {
        const f = event?.frame;
        if (!f || !event.service_run_id || !event.transform_id || !event.content_revision || !event.mode
            || !Number.isSafeInteger(event.camera_epoch) || !Number.isSafeInteger(f.frame_id)
            || f.service_run_id !== event.service_run_id || f.camera_epoch !== event.camera_epoch
            || f.scan_revision !== event.content_revision || f.transform_id !== event.transform_id || f.mode !== event.mode
            || !finite(f.capture_mono) || f.capture_mono < 0 || !finite(f.arrival_mono) || f.arrival_mono < f.capture_mono) {
            clear(); return;
        }
        const scope = JSON.stringify([f.service_run_id, f.camera_epoch, f.transform_id, f.scan_revision, f.mode]);
        if (history.at(-1)?.scope !== scope) clear();
        const last = history.at(-1);
        if (last && (last.id >= f.frame_id || last.at >= f.capture_mono)) return;
        const sites = new Map();
        if (event.perception_status === 'fresh' && event.presence === 'present') {
            for (const track of event.tracks) {
                const measured = measuredTrack(track, event.tracks, f);
                if (measured) sites.set(track.track_id, measured);
            }
        }
        history.push({ scope, id: f.frame_id, at: f.capture_mono, arrival: f.arrival_mono, sites });
        history = history.slice(-16).filter(row => f.capture_mono - row.at <= PERCEPTION_LEASE_S);
    }
    function match(body, bodyClock, sourceClock, now) {
        if (!body || !history.length || bodyClock?.runId !== body.run_id || !sourceClock) return null;
        const scope = JSON.stringify([body.run_id, body.track_epoch, body.transform_id, body.content_revision, body.mode]);
        const current = history.at(-1);
        if (scope !== current.scope || !current.sites.has(body.track_id)) return null;
        const source = denSourceClockInterval(sourceClock, now);
        const age = producerCaptureAgeTiming(bodyClock, body.capture_ts, now).producer_age_at_receive_interval_ms;
        if (!source || !age || age[0] < 0 || !finite(body.expires_ts) || age[1] / 1000 >= body.expires_ts - body.capture_ts) return null;
        const earliest = source.lower_mono - age[1] / 1000, latest = source.upper_mono - age[0] / 1000;
        const lineage = current.sites.get(body.track_id);
        for (let i = history.length - 1; i >= 0; i--) {
            const row = history[i], site = row.sites.get(body.track_id);
            // Never bridge a missing observation, a new association, or a discontinuous site.
            if (!site || site.revision !== lineage.revision || site.segment !== lineage.segment) break;
            if (row.at > earliest || row.arrival > source.upper_mono) continue;
            if (latest - row.at > SITE_WINDOW_S || source.upper_mono - row.at >= PERCEPTION_LEASE_S) break;
            return { xy: site.xy, at: row.at, maxAgeS: latest - row.at };
        }
        return null;
    }
    return { observe, match, clear };
}
