import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {APP_SRC,compileJsx,loadBabel,loadPrecompiledRuntime} from '../../lib/precompiled-jsx.mjs';
import {withSpecimen} from '../proof-helpers.mjs';

test('detail setup requires two distinct witnessed tickets and separate receiver approval',async()=>{
  const runtime=loadPrecompiledRuntime(), file='design-system/den-detail.jsx';
  const source=await readFile(new URL('../../../app/src/'+file,import.meta.url),'utf8');
  const script=compileJsx(loadBabel(APP_SRC,runtime),runtime,file,source).code;
  await withSpecimen(async({page})=>{
    await page.addScriptTag({content:script});
    await page.evaluate(()=>{
      const box=document.body.appendChild(document.createElement('main'));
      box.id='socket-setup-fixture';
      const root=ReactDOM.createRoot(box), socket='victoria-den-mount-04', entity='light.den_rear_left';
      const map={revision:1,ready:true,sockets:[{id:socket,entity:null,verified:false}],entities:{[entity]:'Rear left'}};
      window.setupCalls=[];
      let row={id:socket,number:'04',available:false,verified:false,reason:'verified_readbacks_required'};
      function render() {
        root.render(React.createElement(HomeDS.DenDetail,{page:{kind:'setup',fixtureId:socket},data:{hueMap:map,fixture:row},
          onHueAction:async packet=>{
            window.setupCalls.push(packet);
            if(packet.action==='identify') return {ok:true,token:'first-witness',revision:map.revision};
            if(packet.action==='verify') return {ok:true,token:'second-witness',revision:map.revision};
            if(packet.action==='confirm'){
              const verified=packet.token==='second-witness';
              map.revision++; map.sockets[0]={id:socket,entity,verified};
              row={...row,verified,reason:verified?'receiver_operator_approval_required':'verified_readbacks_required'};
              render();
              return {ok:true,verified,revision:map.revision};
            }
            throw Error('Unexpected operation');
          }}));
      }
      render();
    });
    const region=page.locator('#socket-setup-fixture');
    await region.getByRole('button',{name:'Identify Rear left',exact:true}).click();
    await region.getByRole('button',{name:"Yes, it's blinking"}).click();
    assert.deepEqual(await page.evaluate(()=>window.setupCalls),[
      {action:'identify',entity:'light.den_rear_left'},{action:'confirm',socket:'victoria-den-mount-04',token:'first-witness'}]);
    assert.equal(await region.getByText(/Waiting for operator approval/).count(),0);
    await region.getByRole('button',{name:'Identify socket 04'}).click({timeout:7000});
    await region.getByRole('button',{name:"Yes, it's blinking"}).click();
    await region.getByText(/Waiting for operator approval/).waitFor();
    assert.deepEqual(await page.evaluate(()=>window.setupCalls.slice(2)),[
      {action:'verify',socket:'victoria-den-mount-04'},{action:'confirm',socket:'victoria-den-mount-04',token:'second-witness'}]);
  },{name:'choices'});
});
