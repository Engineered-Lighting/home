import test from 'node:test';
import assert from 'node:assert/strict';
import {withDen} from '../tray-proof/app-shell.mjs';

test('replacement setup locates only the witnessed socket and waits for receiver approval', async () => {
  await withDen('den-replacement-setup', async ({page, tray, replay}) => {
    const socket = replay.map.sockets[3];
    const replacement = replay.simulateReplacement(socket.id);
    const button = name => tray.getByRole('button', {name, exact:true});
    const blinkQuestion = tray.getByRole('heading', {name:'Is the rear left light blinking?'});
    const witness = page.locator('.ds-scan-fixture[data-setup-witness]');
    const mappingWrites = () => replay.commands.filter(request => request.path.endsWith('/hue-sockets'));

    await button('04 Rear left, details').click();
    const replace = button('Replace device');
    await replace.click();
    const confirmation = tray.getByRole('dialog');
    await confirmation.getByRole('button', {name:'Cancel', exact:true}).waitFor();
    assert.ok(await confirmation.getByRole('button', {name:'Cancel', exact:true}).evaluate(el => el === document.activeElement));
    await page.keyboard.press('Escape');
    await confirmation.waitFor({state:'hidden'});
    assert.ok(await replace.evaluate(el => el === document.activeElement));
    assert.equal(mappingWrites().length, 0);

    await replace.click();
    await confirmation.getByRole('button', {name:'Replace', exact:true}).click();

    await button('Identify socket 04').click();
    await blinkQuestion.waitFor();
    await witness.locator('.ds-witness-outline .over').waitFor();
    await button('Cancel').click();
    await witness.waitFor({state:'detached'});
    assert.deepEqual(mappingWrites().map(request => request.action), ['remove','identify']);
    assert.equal(socket.entity, null);

    async function witnessBlink(triggerName) {
      const before = mappingWrites().length;
      await button(triggerName).click();
      await blinkQuestion.waitFor();
      await witness.locator('.ds-witness-outline .over').waitFor();
      assert.equal(await witness.count(), 1);
      assert.equal(await witness.getAttribute('data-scan-id'), socket.id);
      const styles = await witness.evaluate(mark => {
        const under = mark.querySelector('.ds-witness-outline .under');
        const ink = getComputedStyle(mark.querySelector('.ds-witness-outline .over'));
        return {
          white:ink.stroke, stroke:ink.strokeWidth, animation:ink.animationName,
          duration:ink.animationDuration, repeats:ink.animationIterationCount,
          under:getComputedStyle(under).strokeWidth, underAnimation:getComputedStyle(under).animationName,
          lit:mark.dataset.lit
        };
      });
      assert.deepEqual(styles, {white:'rgb(255, 255, 255)', stroke:'1.5px', animation:'ds-setup-witness',
        duration:'1s', repeats:'infinite', under:'3.5px', underAnimation:'none', lit:'false'});
      assert.equal(mappingWrites().length, before + 1);
      await button("Yes, it's blinking").click();
      await witness.waitFor({state:'detached'});
    }
    await witnessBlink('Identify socket 04');
    assert.equal(socket.verified, false);
    await witnessBlink('Verify socket 04');
    await tray.getByText('Waiting for operator approval', {exact:true}).first().waitFor();
    const scanControl = page.getByRole('slider', {name:'04 Rear left', exact:true});
    assert.equal(await scanControl.getAttribute('aria-disabled'), 'true');
    assert.deepEqual(mappingWrites().map(request => request.action),
      ['remove','identify','identify','confirm','verify','confirm']);
    assert.equal(socket.verified, true);

    // Operator configuration is an input to the isolated receiver outside the tray.
    replay.configureOperatorPin(replacement.entity, replacement.identity);
    await tray.getByRole('slider', {name:'Brightness', exact:true}).waitFor();
    await page.waitForFunction(() => document.querySelector('[data-scan-id="victoria-den-mount-04"] [data-den-scan-device]')?.getAttribute('aria-disabled') === 'false');
    const completed = tray.getByRole('region', {name:'Bulb setup', exact:true});
    await completed.getByRole('heading', {name:'Set up the new bulb'}).waitFor();
    assert.match(await completed.getByRole('status').innerText(), /^Set up \d{2}:\d{2}$/);
    assert.ok(await tray.getByRole('slider', {name:'Brightness', exact:true}).isEnabled());
    assert.equal(await tray.getByText('Waiting for operator approval', {exact:true}).count(), 0);
    assert.equal(replay.commands.filter(request => request.path.endsWith('/installed-control')).length, 0);
  }, {width:1440, height:900, scene:true});
});
