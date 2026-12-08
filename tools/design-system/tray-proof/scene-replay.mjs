import {makeLabel} from '../../../app/src/home-den-labels-core.mjs';

export const sceneSelectors=Object.freeze({switch:'[data-scan-mark="switch"]',pro:'[data-scan-mark="pro"]',lens:'[data-scan-mark="lens"]'});
// Coordinates belong exclusively to the harness's authored 4 × 4 m room.
export async function installSceneReplay(page,{systemPlate=false}={}) {
  const labels='/api/den-live/v1/homes/den/labels';
  await page.addInitScript(labels=>{window.HomeDenLabels=Object.freeze({site:'victoria',labels});},labels);
  const make=(id,name,centre,size,yaw=0,systemSuggested=false)=>makeLabel({id,name,kind:'other',on_wall:true,
    box:{centre_m:centre,size_m:size,yaw_deg:yaw},made_by:systemSuggested?'system':'owner',
    status:systemSuggested?'suggested':'confirmed'});
  const document={schema:'den-room-labels-1',home:'den',room_id:'den',content_revision:'authored-victoria-r1',
    revision:3,saved_at:'2026-12-04T09:00:00Z',labels:[
      make('l-den-inovelli-vzm32-sn-door-plate','Inovelli switch',[.045,1.5,1.04],[.08,.04,.12],-90,systemPlate),
      make('l-den-everything-presence-pro','Presence Pro',[2.2,3.955,1.25],[.12,.12,.12],180),
      make('l-oak-d-pro-optical-origin','OAK-D Pro',[3.2,2.8,1.65],[.08,.04,.04]),
      ...(systemPlate?[make('l-den-unconfirmed-extra-sensor','Extra sensor',[.05,1.2,1.2],[.08,.05,.08],-90,true)]:[]),
    ]};
  await page.route('**'+labels,route=>route.request().method()==='GET' ?
    route.fulfill({json:document}) : route.abort());
  return document;
}
