import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

async function checkProGuides(editor) {
  const guides = editor.locator('svg.den-lbl-pro-guides');
  await guides.waitFor();
  const geometry = await guides.evaluate(svg => {
    const origin = svg.querySelector('circle.den-lbl-pro-origin');
    const facing = svg.querySelector('path.den-lbl-pro-facing');
    const handles = [...svg.parentElement.querySelectorAll('.home-den-labels-handle.is-sensor')].map(el => {
      const r = el.getBoundingClientRect();
      // Check against the full 44px touch target even in a fine-pointer desktop viewport.
      const cx = r.x + r.width / 2, cy = r.y + r.height / 2;
      return { key: el.dataset.key, cx, cy, halfWidth: Math.max(44, r.width) / 2, halfHeight: Math.max(44, r.height) / 2 };
    });
    const clipping = svg.getBoundingClientRect();
    const marks = [origin, facing].map(mark => {
      const style = getComputedStyle(mark);
      const length = mark.getTotalLength();
      const start = mark.getPointAtLength(0), end = mark.getPointAtLength(length);
      const shaftOnly = mark === facing && length - Math.hypot(end.x - start.x, end.y - start.y) < 5;
      const matrix = mark.getScreenCTM();
      const padding = parseFloat(style.strokeWidth) / 2 + 1;
      const obscuredBy = new Set();
      let clipped = false;
      // Sample the actual painted ring, shaft and both arrowhead wings, including the ends.
      const steps = Math.max(1, Math.ceil(length));
      for (let i = 0; i <= steps; i++) {
        const p = mark.getPointAtLength(i / steps * length).matrixTransform(matrix);
        if (p.x - padding < clipping.left || p.x + padding > clipping.right ||
          p.y - padding < clipping.top || p.y + padding > clipping.bottom) clipped = true;
        for (const h of handles) {
          if (Math.abs(p.x - h.cx) < h.halfWidth + padding && Math.abs(p.y - h.cy) < h.halfHeight + padding) obscuredBy.add(h.key);
        }
      }
      const visibleStroke = !['transparent', 'none'].includes(style.stroke) && !/,\s*0\s*\)$/.test(style.stroke) &&
        parseFloat(style.strokeWidth) > 0 && parseFloat(style.strokeOpacity) > 0 &&
        mark.checkVisibility({ opacityProperty: true, visibilityProperty: true });
      return { mark: mark.getAttribute('class'), visibleStroke, length, shaftOnly, clipped, obscuredBy: [...obscuredBy] };
    });
    return { marks, handles: handles.map(h => h.key).sort(),
      pointerTransparent: [svg, ...svg.children].every(el => getComputedStyle(el).pointerEvents === 'none') };
  });
  assert.equal(geometry.pointerTransparent, true, 'pose guides pass pointers through to the scan');
  assert.deepEqual(geometry.handles, ['lift', 'move', 'turn']);
  for (const mark of geometry.marks) {
    assert.ok(mark.visibleStroke && mark.length > 8, `projected guide has a visible stroke: ${JSON.stringify(mark)}`);
    assert.equal(mark.shaftOnly, false, 'facing guide includes an arrowhead');
    assert.equal(mark.clipped, false, `${mark.mark} fits inside the scan`);
    assert.deepEqual(mark.obscuredBy, [], `${mark.mark} stays clear of the sensor handles`);
  }
}

// Exercise the layout in the open ordinary-Home editor. Its caller owns the actual edit/save/close journey.
export async function checkLabelWorkbench(page, { width, height, output }) {
  await page.setViewportSize({ width, height });
  const editor = page.locator('.home-den-labels.is-open');
  const panel = editor.getByRole('complementary', { name: 'Den labels' });
  await panel.waitFor();
  const scan = page.locator('.apt-home-shell [data-apt-spatial-owner="apartment"] canvas[data-engine]');
  await scan.waitFor();
  // The renderer's resize observer updates projection, then Labels projects the saved pose on its next frame.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

  for (const selector of ['.apt-home-panel', '.apt-home-camera', '.apt-ui-room-toolbar', '.home-den-pipeline', '.apt-den-node-inspector']) {
    assert.equal(await page.locator(`.apt-home-shell ${selector}:visible`).count(), 0, `${selector} visible during editing`);
  }

  const scanBox = await scan.boundingBox();
  const panelBox = await panel.boundingBox();
  const layout = JSON.stringify({ width, height, scan: scanBox, panel: panelBox });
  assert.ok(scanBox?.width >= 250 && scanBox.height >= 160, `scan has room for pointing and orbiting: ${layout}`);
  assert.ok(panelBox?.width >= 230 && panelBox.height >= 180, `inspector has room for its controls: ${layout}`);
  for (const box of [scanBox, panelBox]) {
    assert.ok(box.x >= -1 && box.y >= -1 && box.x + box.width <= width + 1 && box.y + box.height <= height + 1,
      `scan and inspector fit the visible viewport: ${layout}`);
  }
  if (width >= 700 || (width >= 530 && height < 470)) assert.ok(scanBox.x + scanBox.width <= panelBox.x + 1, `inspector sits beside the scan: ${layout}`);
  else assert.ok(scanBox.y + scanBox.height <= panelBox.y + 1, `inspector sits below the scan: ${layout}`);

  const canPointAtScan = await scan.evaluate(canvas => {
    const { x, y, width, height } = canvas.getBoundingClientRect();
    return [.25, .5, .75].some(fx => [.25, .5, .75].some(fy =>
      document.elementFromPoint(x + fx * width, y + fy * height) === canvas));
  });
  assert.ok(canPointAtScan, `a pointer can reach the scan: ${layout}`);
  if (await panel.locator('.den-lbl-pro-pose').count()) await checkProGuides(editor);

  for (const name of ['Close Labels', 'Save']) {
    const reachable = await panel.getByRole('button', { name, exact: true }).evaluate(button => {
      const b = button.getBoundingClientRect();
      return b.left >= 0 && b.top >= 0 && b.right <= innerWidth + 1 && b.bottom <= innerHeight + 1 &&
        button.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2));
    });
    assert.ok(reachable, `${name} is visible and unobstructed: ${layout}`);
  }
  if (output) {
    await fs.mkdir(output, { recursive: true });
    await page.screenshot({ path: path.join(output, `labels-workbench-${width}x${height}.png`), animations: 'disabled' });
  }
}
