// A hover starts an illustration at the plate. Wave ages come from the local animation clock.
export const DEN_SWELL_PLATE_ID = 'l-den-inovelli-vzm32-sn-door-plate';
export const DEN_SWELL_PRO_ID = 'l-den-everything-presence-pro';
export const DEN_SWELL_SOURCE_LABEL = 'Illustrative pulse';

export function isDenSwellSource(id) {
    return id === DEN_SWELL_PLATE_ID || id === DEN_SWELL_PRO_ID;
}

export function isConfirmedDenSwellPro(label) {
    return label?.id === DEN_SWELL_PRO_ID && label.kind === 'other'
        && label.status === 'confirmed' && label.made_by === 'owner';
}

const PULSE_INTERVAL_MS = 1200;
const PULSE_LIFETIME_MS = 4750;

export function createDenSwellClock({ now = () => performance.now() } = {}) {
    let startedAt = null, single = false;

    return {
        setHovered(hovered, once = false) {
            if (hovered && (startedAt === null || single !== once)) startedAt = now();
            if (!hovered) startedAt = null;
            single = once;
        },
        get active() { return startedAt !== null; },
        sourceLabel: DEN_SWELL_SOURCE_LABEL,
        sample(timing) {
            if (startedAt === null) return [];
            const elapsed = Math.max(0, now() - startedAt);
            if (timing) {
                timing.elapsed = elapsed / 1000;
                timing.newestId = single ? 0 : Math.floor(elapsed / PULSE_INTERVAL_MS);
            }
            if (single) return elapsed < PULSE_LIFETIME_MS ? [elapsed / 1000] : [];
            const ages = [];
            // The material takes up to four waves, newest first. Sample only the ones still visible.
            for (let age = elapsed % PULSE_INTERVAL_MS; age <= elapsed && age < PULSE_LIFETIME_MS; age += PULSE_INTERVAL_MS) {
                ages.push(age / 1000);
            }
            return ages;
        },
    };
}
