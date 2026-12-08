import test from 'node:test';
import assert from 'node:assert/strict';
import { createDenStreamCatchup } from '../app/src/home-den-stream-catchup.mjs';

test('expired duplicates, different epochs, and a live replacement cannot prove a queued stream', () => {
    const gate = createDenStreamCatchup();
    const seen = (epoch, seq, stamp, age, now, can) => gate.expired('den',epoch,seq,stamp,age,now,can);
    assert.equal(seen(1,1,10,2,0),false);
    assert.equal(seen(1,1,10,2,50),false);
    assert.equal(seen(2,2,11,2,90),false);
    assert.equal(seen(2,3,11,2,99),false);
    assert.equal(seen(2,4,12,2,100,false),false);
    assert.equal(seen(2,5,13,2,120),false);
    assert.equal(seen(2,6,14,.05,200),false);
    assert.equal(seen(2,7,15,2,250),false);
    assert.equal(seen(2,8,16,2,300),true);
    assert.deepEqual(gate.status(),{expired_dropped:9,reconnects:1,max_proven_overdue_s:2});
});

test('continually slow snapshots back off, an open gets a new proof, and sustained fresh delivery restores fast recovery', () => {
    const gate = createDenStreamCatchup();
    let seq = 0;
    const burst = now => {
        gate.resetConnection();
        assert.equal(gate.expired('den',1,++seq,seq,3,now),false);
        return gate.expired('den',1,++seq,seq,3,now);
    };
    let now = 0;
    for (const ms of [2000,4000,8000,16000,30000,30000]) {
        assert.equal(burst(now),true);
        assert.equal(burst(now + ms - 1),false);
        now += ms;
    }
    assert.equal(burst(now),true);
    gate.fresh(now + 1); gate.fresh(now + 2100);
    assert.equal(burst(now + 2200),true);
});
