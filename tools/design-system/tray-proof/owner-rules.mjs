// Record the visible authored controls, excluding the original room engine and legacy camera contents.
export async function ownerRules(page) {
  return page.evaluate(() => {
    const roots = [...document.querySelectorAll('.ds-den-tray[data-open=true],.ds-den-menu,.ds-den-chat-menu,.den-mode,.den-place,.ds-scan-fixture,.ds-scan-rail,.ds-scan-view,.ds-scan-view-popup,.den-scene-mark,.den-chat')];
    const elements = [...new Set(roots.flatMap(el=>[el,...el.querySelectorAll('*')]))];
    const samples=[], findings=[], clips=[];
    function name(el) {return (el.getAttribute('aria-label')||el.textContent||el.className||el.tagName).trim?.().slice(0,64) || el.tagName;}
    function belongs(el) {return !el.closest('[hidden],[inert],[data-den-existing-camera],[data-den-existing-tools],.apt-den-camera-dock,[data-apt-edit-ui]') && !el.closest('.apt-home-controls,.apt-home-camera');}
    function visible(el) {
      const r=el.getBoundingClientRect(),style=getComputedStyle(el);
      if (r.width<2 || r.height<2 || style.visibility==='hidden' || style.display==='none' || style.opacity==='0') return false;
      const x=Math.floor(Math.max(0,r.left)+Math.max(0,Math.min(innerWidth,r.right)-Math.max(0,r.left))/2);
      const y=Math.floor(Math.max(0,r.top)+Math.max(0,Math.min(innerHeight,r.bottom)-Math.max(0,r.top))/2);
      const top=document.elementFromPoint(x,y);
      return !!top && (el.contains(top)||top.contains(el)) && r.right>0 && r.bottom>0 && r.left<innerWidth && r.top<innerHeight;
    }
    for (const el of elements) {
      if (!belongs(el) || !visible(el) || el.namespaceURI?.includes('svg') || typeof el.className!=='string') continue;
      if (el.closest('[class*=visually-hidden],[class$=-sr],.ds-den-sr,[aria-hidden=true]')) continue;
      const s=getComputedStyle(el),r=el.getBoundingClientRect(),text=el.matches('textarea') || [...el.childNodes].some(n=>n.nodeType===3 && n.textContent.trim());
      const ctl=el.matches('button,a[href],input,textarea,[role=slider],[role=switch],[role=tab],[role=menuitem]');
      const activeSend=el.closest('[aria-busy=true],[data-state=sending]');
      if (!text && !ctl && !activeSend) continue;
      const id=name(el), color=s.color;
      samples.push({id,tag:el.tagName,font:text?s.fontSize:undefined,color,hit:ctl?[Math.round(r.width),Math.round(r.height)]:undefined});
      if(text && !['12px','13px','15px','20px'].includes(s.fontSize)) findings.push({rule:'type',id,value:s.fontSize});
      if(text && color==='rgb(128, 128, 128)' && !el.closest('[disabled],[aria-disabled=true],[data-disabled]')) findings.push({rule:'disabled gray',id});
      if(text && ['rgb(0, 255, 255)','rgb(0, 128, 0)','rgb(0, 255, 0)'].includes(color)) findings.push({rule:'semantic ink',id,color});
      if(activeSend && /rgb\(255, (98|99), (94|95)\)/.test(color)) findings.push({rule:'sending red',id,color});
      if(text && color==='rgb(255, 180, 95)' && (activeSend || !el.closest('[data-tone=you],[data-role=you],[data-state=confirmed],.ds-status,.den-history-feedback')))
        findings.push({rule:'unconfirmed orange',id,color});
      // For native invisible range inputs the Slider's control owns pointer hit-testing.
      if(ctl && innerWidth<=390 && !el.closest('.ds-den-grab') && !el.matches('input[type=range]')) {
        const hit=el.closest('.ds-slider,.ds-den-grab') || el;
        const box=hit.getBoundingClientRect();
        if(box.width<43.9 || box.height<43.9) {
          const x=box.left+box.width/2,y=box.top+box.height/2;
          const axis=([[x-21.5,y],[x+21.5,y],[x,y-21.5],[x,y+21.5]]).map(([a,b])=>{
            const node=document.elementFromPoint(a,b);return node && (el===node || el.contains(node));
          });
          if(!(box.width>=43.9 || axis[0] && axis[1]) || !(box.height>=43.9 || axis[2] && axis[3]))
            findings.push({rule:'phone target',id,width:Math.round(box.width),height:Math.round(box.height),axis});
        }
      }
    }
    for(const el of roots.filter(el=>belongs(el)&&visible(el))) {
      const r=el.getBoundingClientRect();
      if(r.left<-.5||r.right>innerWidth+.5) clips.push(name(el));
    }
    const visibleScrollbars=elements.filter(el=>belongs(el)&&visible(el)&&el.scrollHeight>el.clientHeight+1&&
      ['scroll','auto'].includes(getComputedStyle(el).overflowY)&&el.offsetWidth-el.clientWidth>3).map(name);
    return {viewport:[innerWidth,innerHeight],reducedMotion:matchMedia('(prefers-reduced-motion:reduce)').matches,
      samples,findings,horizontalOverflow:clips,visibleScrollbars};
  });
}
