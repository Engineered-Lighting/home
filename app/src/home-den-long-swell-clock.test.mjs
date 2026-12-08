import test from 'node:test';
import assert from 'node:assert/strict';
import { createDenSwellClock } from './home-den-long-swell-clock.mjs';

test('hover starts its pulse immediately and repeats while the pointer remains on the plate', () => {
    let time = 0;
    const clock = createDenSwellClock({ now: () => time });
    assert.equal(clock.active, false);
    assert.deepEqual(clock.sample(), []);
    clock.setHovered(true);
    assert.equal(clock.active, true);
    assert.equal(clock.sourceLabel, 'Illustrative pulse');
    assert.deepEqual(clock.sample(), [0]);
    time = 350;
    clock.setHovered(true);
    assert.deepEqual(clock.sample(), [0.35]);
    time = 1200;
    assert.deepEqual(clock.sample(), [0, 1.2]);
});

test('a late animation frame samples only current waves and lets the oldest fade finish', () => {
    let time = 100;
    const clock = createDenSwellClock({ now: () => time });
    clock.setHovered(true);
    time += 4749;
    assert.deepEqual(clock.sample(), [1.149, 2.349, 3.549, 4.749]);
    time++;
    assert.deepEqual(clock.sample(), [1.15, 2.35, 3.55]);
    time += 50 + 1200 * 1_000_000;
    assert.deepEqual(clock.sample(), [0, 1.2, 2.4, 3.6]);
});

test('leaving clears the display and re-entry starts a new wave at the plate', () => {
    let time = 8000;
    const clock = createDenSwellClock({ now: () => time });
    clock.setHovered(true);
    time += 3700;
    assert.equal(clock.sample().length, 4);
    clock.setHovered(false);
    assert.equal(clock.active, false);
    time += 100;
    assert.deepEqual(clock.sample(), []);
    clock.setHovered(true);
    assert.deepEqual(clock.sample(), [0]);
});
