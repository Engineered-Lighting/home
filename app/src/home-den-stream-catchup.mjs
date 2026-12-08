// The EventSource API can deliver previously buffered data after a slow link or
// a busy main thread. Two advancing, definitely expired samples prove that the
// connection is serving old observations. A single cached sample cannot do so.
export function createDenStreamCatchup() {
    let previous = null, retryAfter = 0, backoffMs = 2000, healthySince = null;
    let dropped = 0, reconnects = 0, largestOverdueS = 0;
    function resetConnection() { previous = null; healthySince = null; }
    function fresh(now) {
        previous = null;
        healthySince ??= now;
        if (now - healthySince >= 2000) { backoffMs = 2000; retryAfter = 0; }
    }
    function expired(run, epoch, seq, stamp, overdueS, now, canReconnect = true) {
        dropped++;
        healthySince = null;
        if (Number.isFinite(overdueS)) largestOverdueS = Math.max(largestOverdueS, overdueS);
        if (!canReconnect || !Number.isFinite(overdueS) || overdueS < 0.5) { previous = null; return false; }
        const last = previous;
        if (last && last.run === run && last.epoch === epoch && (seq <= last.seq || stamp <= last.stamp)) return false;
        previous = { run, epoch, seq, stamp };
        if (!last || last.run !== run || last.epoch !== epoch || now < retryAfter) return false;
        reconnects++;
        retryAfter = now + backoffMs;
        backoffMs = Math.min(30000, backoffMs * 2);
        resetConnection();
        return true;
    }
    return { resetConnection, fresh, expired, status: () => ({ expired_dropped: dropped, reconnects,
        max_proven_overdue_s: largestOverdueS }) };
}
