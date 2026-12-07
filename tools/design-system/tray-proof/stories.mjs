// Authored bulbs and a real Home renderer, exercise the same UI handlers used by the owner.
import assert from 'node:assert/strict';
import {mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {withDen} from './app-shell.mjs';
import {ownerRules} from './owner-rules.mjs';

const batch = process.argv[2] || 'controls';
const output = path.resolve(process.env.DEN_PROOF_DIR || 'docs/design-system/phase-3/stories');
const trace = [];
await mkdir(output,{recursive:true});
await withDen('den-stories-'+batch, async ({page,tray,replay,origin}) => {
  const button = (name, root=tray) => root.getByRole('button',{name});
  const row = n => tray.locator('[data-fixture-id="victoria-den-mount-0'+n+'"]');
  const specific = (prefix,root) => button(new RegExp('^'+prefix),root);
  const back = () => tray.locator('.ds-den-back button').click();
  const paint = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  async function snap(frame, result) {
    await paint();
    await page.screenshot({path:path.join(output,frame+'.png'),animations:'disabled',caret:'hide'});
    trace.push({frame,result,ownerRules:await ownerRules(page),commands:replay.commands.map(({action,channel,target,value,activity})=>({action,channel,target,value,activity}))});
    await writeFile(path.join(output,batch+'.json'),JSON.stringify(trace,null,2)+'\n');
    console.log(frame+' '+result);
  }
  async function posted(fn,condition) {
    const done = page.waitForResponse(resp=> resp.request().method()==='POST' && resp.url().startsWith(origin+'/api/den-live/') && condition(resp.request().postDataJSON()));
    await fn(); const response=await done; assert.ok(response.ok());
    await paint();
  }
  async function change(n,channel,key='ArrowRight') {
    await posted(()=>row(n).getByRole('slider',{name:channel==='kelvin'?'Warmth':'Brightness'}).press(key),
      body=>body.channel===channel && body.target===replay.lights[n-1].id);
    await row(n).getByText(/^Confirmed/).first().waitFor();
  }
  async function detail(n) { await row(n).getByRole('button',{name:/details/}).click(); }
  async function setActivity() {
    await page.locator('.ds-den-place-button').click();
    await page.getByRole('menuitem',{name:'Activity',exact:true}).click();
    await button('Reading').click();
    await button('Save for reading').waitFor();
  }
  if (batch==='controls') {
    assert.equal(await tray.getByRole('switch').count(),4); await snap('s01-1','Four readbacks visible');
    await posted(()=>row(1).getByRole('switch').click(),body=>body.channel==='power'); assert.equal(replay.lights[0].on,false);
    await snap('s01-2','Front left switched off');
    await change(3,'brightness'); await snap('s01-3','Rear right confirmed');
    await change(2,'kelvin','ArrowLeft'); await snap('s01-4','Desk warmth confirmed');
    await change(3,'brightness'); await setActivity(); await snap('s02-1','Confirmed manual change offered under the corrected activity');
    const before=replay.lights[2].brightness_pct;
    await posted(()=>button('Save for reading').click(),b=>b.action==='remember');
    assert.equal(replay.commands.at(-1).activity,'reading'); await snap('s02-3','Saved reading preference');
    await posted(()=>specific('Undo').click(),b=>b.action==='undo'); assert.equal(replay.lights[2].brightness_pct,before);
    assert.equal(replay.preferences.size,0); await snap('s02-4','Preference removed; the fixture retained its level');
    await back(); await change(2,'brightness'); await detail(2);
    await posted(()=>button('Save for reading').click(),b=>b.action==='remember'); assert.equal(replay.preferences.size,1);
    await snap('s03-3','Front-right reading brightness persisted'); await back();
    replay.failures.add(replay.lights[1].id); const level=replay.lights[1].brightness_pct;
    await posted(()=>row(2).getByRole('slider',{name:'Brightness'}).press('ArrowRight'),b=>b.channel==='brightness');
    await specific('Try again',row(2)).waitFor(); assert.equal(replay.lights[1].brightness_pct,level);
    await snap('s12-1','Unconfirmed change left prior readback in place');
    replay.failures.clear(); await posted(()=>specific('Try again',row(2)).click(),b=>b.channel==='brightness');
    await row(2).getByText(/^Confirmed/).first().waitFor(); await snap('s12-retry','Retry received an independent confirmation');
  }
  if (batch==='details') {
    await detail(4); await tray.getByRole('heading',{name:'Device',exact:true}).waitFor(); await page.context().grantPermissions(['clipboard-read','clipboard-write'],{origin});
    await snap('s05-1','Rear-left hardware facts from the mapping');
    await specific('Copy Entity').click(); assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),replay.map.sockets[3].entity);
    await snap('s05-2','Entity copied from the current map'); await back();
    await snap('s06-1','Four currently supported Hue targets');
    await detail(3); await tray.getByRole('heading',{name:'Device',exact:true}).waitFor();
    assert.equal(replay.lights[2].channels.includes('spot'),false);
    await snap('s06-4','EL-1 installed head channels unavailable under current installed contract'); await back();
    await page.locator('.ds-scan-card[data-role="light"]').click(); await snap('s07-2','Latest lighting decision');
    await button('Why').click(); await snap('s07-3','Why and reported evidence'); await back();
    await button('History').click(); await tray.locator('.ds-den-detail-links button').first().click(); await snap('s07-history','Earlier decision in this visit');
    await back(); await back(); await button('Technical details').click(); await snap('s07-technical','Technical facts behind a separate page');
    await back(); await back();
    await specific('Den camera,').click(); await snap('s10-2','Original camera and analysis panel, with its source availability'); await back();
    const replacement = replay.simulateReplacement(); await detail(4);
    await button('Replace device').click(); await page.getByRole('dialog',{name:'Replace device',exact:true}).getByRole('button',{name:'Replace',exact:true}).click();
    await button('Identify socket 04').waitFor(); await snap('s14-1','Old mapping removed');
    await button('Identify socket 04').click(); await snap('s14-3','First optical witness required');
    await button("Yes, it's blinking").click(); await button('Verify socket 04').click(); await button("Yes, it's blinking").click();
    await tray.getByText(/Waiting for operator approval/).first().waitFor();
    assert.notEqual(replacement.identity,replacement.previousIdentity);
    assert.equal(replay.map.sockets[3].entity,replacement.entity);
    assert.equal(replay.map.sockets[3].verified,true); assert.equal(replay.lights[3].available,false);
    await snap('s14-4','Second optical witness verified the mapping. Receiver still requires operator approval.');
    assert.deepEqual(replay.commands.filter(c=>c.path.endsWith('hue-sockets')).map(c=>c.action),['remove','identify','confirm','verify','confirm']);
  }
  if (batch==='phone') {
    await snap('s13-1','Phone sheet at its half detent');
    await tray.getByRole('slider',{name:'Sheet height'}).press('End'); await change(2,'kelvin','ArrowLeft');
    await snap('s13-2','Warmth confirmed from phone');
    await button('Close controls').click(); await page.getByRole('button',{name:'Virtual',exact:true}).click();
    await page.getByRole('button',{name:'Controls',exact:true}).click();
    assert.equal(await tray.locator('[data-mode="virtual"]').count()>0,true);
    await snap('s13-3','Virtual rows use the local model');
    await button('Close controls').click(); await page.getByRole('button',{name:'Installed',exact:true}).click();
    await page.getByRole('button',{name:'Controls',exact:true}).click(); await row(2).waitFor();
    await snap('s13-4','Confirmed installed readback after returning from Virtual');
    replay.setOffline(true); await tray.getByText(/reach Victoria/).first().waitFor({timeout:8000});
    await snap('offline','Single offline notice and disabled installed controls');
    replay.setOffline(false); await tray.locator('.ds-den-notice button').click();
    await tray.locator('.ds-den-notice').waitFor({state:'hidden'});
  }
},batch==='phone'?{width:390,height:844}:undefined);
