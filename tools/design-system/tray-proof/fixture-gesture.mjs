import assert from 'node:assert/strict';

// Use the path projected by the real registered emitter plane. A saved pixel
// offset would miss this ring after a camera orbit or the phone's contact zoom.
export async function previewFixtureDrag({page,slider,touch,level=60}) {
  const mark=slider.locator('..'),fixture=mark.locator('..');
  const g=await mark.boundingBox();assert.ok(g);
  const x=g.x+g.width/2,y=g.y+g.height/2;
  const initial=Number(await slider.getAttribute('aria-valuenow'));
  assert.notEqual(initial,level);
  const session=touch?await page.context().newCDPSession(page):null;
  const contact=(type,px,py)=>session.send('Input.dispatchTouchEvent',{type,touchPoints:type==='touchEnd'?[]:[{x:px,y:py,id:1}]});
  const move=(px,py)=>touch?contact('touchMove',px,py):page.mouse.move(px,py);
  if(touch) {
    await session.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5});
    await contact('touchStart',x,y);
    await fixture.locator('xpath=self::*[@data-gesture="armed"]').waitFor({state:'attached',timeout:3000});
  }else {
    await move(x,y);await page.mouse.down();await page.waitForTimeout(170);
  }
  const path=fixture.locator('.ds-scan-ring:not(.ds-scan-start) .over');
  const vec=await path.evaluate(el=>{
    const n=el.getTotalLength(),tr=el.getScreenCTM(),o=new DOMPoint(0,0).matrixTransform(tr);
    return Array.from({length:48},(_,i)=>{
      const p=el.getPointAtLength(n*i/48).matrixTransform(tr),vx=p.x-o.x,vy=p.y-o.y;
      return {vx,vy,d:Math.hypot(vx,vy),x:o.x+1.65*vx,y:o.y+1.65*vy};
    }).filter(v=>v.x>18 && v.x<innerWidth-18 && v.y>24 && v.y<innerHeight-24).sort((a,b)=>b.d-a.d)[0];
  });
  assert.ok(vec && vec.d>12,'Interior drag direction must cross the real projected ring');
  for(let t=.16;t<1.061;t+=.15)await move(x+t*vec.vx,y+t*vec.vy);
  let current=initial,ratio=1.06;
  for(let attempt=0;attempt<55 && current!==level;attempt++){
    ratio+=current<level?.019:-.012;
    await move(x+ratio*vec.vx,y+ratio*vec.vy);
    current=Number(await slider.getAttribute('aria-valuenow'));
  }
  assert.equal(current,level,'Captured pointer must reach the requested preview before release');
  assert.equal(await fixture.getAttribute('data-gesture'),'caught');
  if(touch)await page.waitForTimeout(125);
  return async()=>{
    if(touch){await contact('touchEnd');await session.detach();}
    else await page.mouse.up();
  };
}
