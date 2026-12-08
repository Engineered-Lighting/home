import assert from 'node:assert/strict';

/** Run in the ordinary Home browser fixture with the Pro editor open on a visible sensor. */
export async function checkProPoseGestures(page) {
    const read = () => page.evaluate(() => {
        const view = window.HomeDenLabelsView;
        return { labels: view.labels(), dirty: view.status().dirty, id: view.status().selected };
    });
    const before = await read();
    const boxOf = state => state.labels.find(l => l.id === before.id).box;
    const initial = boxOf(before);
    const panel = page.getByRole('complementary', { name: 'Den labels' });
    const undo = async () => {
        await panel.getByRole('button', { name: 'Undo', exact: true }).click();
        assert.deepEqual(await read(), before, 'each gesture is a single draft edit, including its timestamp');
    };
    for (const key of ['move', 'lift', 'turn']) {
        const handle = page.locator(`.home-den-labels-handle[data-key="${key}"]`);
        await handle.hover();
        const rect = await handle.boundingBox();
        const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + (key === 'lift' ? 0 : 34), y - (key === 'lift' ? 25 : 13), { steps: 6 });
        await page.mouse.up();
        const next = await read(), box = boxOf(next);
        assert.equal(next.dirty, before.dirty + 1, key);
        assert.deepEqual(box.size_m, initial.size_m);
        if (key === 'move') {
            assert.notDeepEqual(box.centre_m.slice(0, 2), initial.centre_m.slice(0, 2));
            assert.equal(box.centre_m[2], initial.centre_m[2]);
        } else if (key === 'lift') {
            assert.notEqual(box.centre_m[2], initial.centre_m[2]);
            assert.deepEqual(box.centre_m.slice(0, 2), initial.centre_m.slice(0, 2));
        } else {
            assert.notEqual(box.yaw_deg, initial.yaw_deg);
            assert.deepEqual(box.centre_m, initial.centre_m);
        }
        if (key !== 'turn') assert.equal(box.yaw_deg, initial.yaw_deg);
        await undo();
    }
    for (const [key, axis, delta] of [['ArrowRight', 0, 0.05], ['Shift+ArrowUp', 1, 0.01], ['PageDown', 2, -0.05], ['Shift+R', 3, 15]]) {
        await panel.getByRole('button', { name: 'Close Labels' }).focus();
        await page.keyboard.press(key);
        const changed = boxOf(await read());
        const values = box => [...box.centre_m, box.yaw_deg];
        const expected = values(initial);
        expected[axis] = axis === 3 ? (expected[axis] + delta) % 360 : Math.round((expected[axis] + delta) * 1000) / 1000;
        assert.deepEqual(values(changed), expected);
        await undo();
    }
    const viewport = page.viewportSize();
    const client = await page.context().newCDPSession(page);
    try {
        await page.setViewportSize({ width: 390, height: 844 });
        await client.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
        const facing = panel.getByRole('spinbutton', { name: 'Facing (°)' });
        await facing.fill('45');
        await facing.press('Tab');
        await page.waitForFunction(() => matchMedia('(pointer: coarse)').matches);
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const guide = await page.locator('.den-lbl-pro-facing').evaluate(el => {
            const path = el.getAttribute('d').match(/[+-]?(?:\d+\.?\d*|\.\d+)/g).map(Number);
            const svg = el.ownerSVGElement, ring = svg.querySelector('circle'), rect = svg.getBoundingClientRect();
            return { x0: rect.x + ring.cx.baseVal.value, y0: rect.y + ring.cy.baseVal.value, x1: rect.x + path[2], y1: rect.y + path[3] };
        });
        assert.ok(Math.hypot(guide.x1 - guide.x0, guide.y1 - guide.y0) >= 40, '45° facing has a legible direction from this camera');
        const handles = await page.locator('.home-den-labels-handle.is-sensor').evaluateAll(nodes => nodes.map(el => {
            const { x, y, width, height } = el.getBoundingClientRect(), cx = x + width / 2, cy = y + height / 2;
            return { key: el.dataset.key, x: cx, y: cy, width, height, reachable: document.elementFromPoint(cx, cy) === el };
        }));
        assert.deepEqual(handles.map(h => h.key).sort(), ['lift', 'move', 'turn']);
        for (const h of handles) {
            assert.equal(h.reachable, true, `touch hit on ${h.key}`);
            assert.ok(h.width >= 44 && h.height >= 44, `touch target on ${h.key}`);
            const dx = guide.x1 - guide.x0, dy = guide.y1 - guide.y0;
            const along = Math.min(1, Math.max(0, ((h.x - guide.x0) * dx + (h.y - guide.y0) * dy) / (dx * dx + dy * dy)));
            assert.ok(Math.hypot(h.x - guide.x0 - dx * along, h.y - guide.y0 - dy * along) >= 34, 'sensor and facing are clear of touch controls');
            for (const other of handles.filter(o => o !== h)) {
                assert.ok(Math.abs(h.x - other.x) >= (h.width + other.width) / 2 ||
                    Math.abs(h.y - other.y) >= (h.height + other.height) / 2, 'phone touch targets are separate');
            }
        }
        const turn = handles.find(h => h.key === 'turn');
        await client.send('Input.dispatchTouchEvent', { type:'touchStart', touchPoints:[{ x:turn.x, y:turn.y }] });
        await client.send('Input.dispatchTouchEvent', { type:'touchMove', touchPoints:[{ x:turn.x, y:turn.y + 22 }] });
        await client.send('Input.dispatchTouchEvent', { type:'touchEnd', touchPoints:[] });
        assert.notEqual(boxOf(await read()).yaw_deg, 45, 'touch drag turns the Pro');
        await panel.getByRole('button', {name:'Undo',exact:true}).click();
        assert.equal(boxOf(await read()).yaw_deg, 45);
        await undo();
    } finally {
        await client.send('Emulation.setTouchEmulationEnabled', { enabled: false });
        await client.detach();
        await page.setViewportSize(viewport);
    }
    await panel.getByRole('button', { name: 'Close Labels' }).click();
    await page.evaluate(() => {
        window.poseTestUnderlay = window.HomeOverlay.push({ key:'pose-test-underlay', passive:true,
            onEscape:() => { window.poseTestUnderlayDismissed = true; } });
        window.HomeDenLabelsView.beginProPlacement();
    });
    try {
        assert.equal(await page.evaluate(() => window.HomeOverlay.topKey()), 'den-label-editor');
        await panel.getByRole('button', { name: 'Close Labels' }).focus();
        await page.keyboard.press('Escape');
        assert.equal(await page.evaluate(() => window.HomeDenLabelsView.status().selected), null);
        await page.keyboard.press('Escape');
        assert.equal(await page.evaluate(() => window.HomeOverlay.topKey()), 'pose-test-underlay');
        assert.equal(await page.evaluate(() => !!window.poseTestUnderlayDismissed), false);
    } finally {
        await page.evaluate(() => { window.poseTestUnderlay.pop(); delete window.poseTestUnderlay; });
    }
    await page.evaluate(() => window.HomeDenLabelsView.beginProPlacement());
}
