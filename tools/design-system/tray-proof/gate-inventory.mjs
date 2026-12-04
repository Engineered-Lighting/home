// Validate and index producer evidence without treating a missing frame as a pass.
import assert from 'node:assert/strict';
import path from 'node:path';
import {access,readdir,readFile,writeFile} from 'node:fs/promises';
const phase=process.argv[2];
assert.ok(['phase-4','phase-5'].includes(phase));
const root=path.resolve('docs/design-system',phase);
const expected=['sf-phone',...[5,4,3,1,3,2,2,5].flatMap((count,i)=>Array.from({length:count},(_,j)=>'sf'+(i+1)+'-'+(j+1)))];
const dirs=['frames',...(phase==='phase-5'?['stories']:[])];
const index=[],alerts=[],frames=new Set(),stories=new Set();
for(const dir of dirs) {
  for(const file of (await readdir(path.join(root,dir))).filter(x=>x.endsWith('.json')).sort()) {
    const data=JSON.parse(await readFile(path.join(root,dir,file),'utf8'));
    for(const row of (Array.isArray(data)?data:data.states||data.steps||[])){
      const id=row.frame||row.step||row.id||row.name;
      if(!id)continue;
      const evidence=path.join(dir,id+'.png');
      await access(path.join(root,evidence));
      if(frames.has(id)) throw new Error('Duplicate frame '+id);
      frames.add(id);
      if(/^s\d\d-/.test(id))stories.add(id.slice(0,3));
      const rules=row.ownerRules;
      if(!rules) alerts.push({id,rule:'missing computed rules'});
      for(const [rule,values] of Object.entries({findings:rules?.findings||[],overflow:rules?.horizontalOverflow,scrollbars:rules?.visibleScrollbars})){
        if(Array.isArray(values)?values.length:values)alerts.push({id,rule,values});
      }
      index.push({id,outcome:row.outcome||row.result||row.action,capability:row.capability,proof:evidence.replaceAll('\\','/'),record:path.join(dir,file).replaceAll('\\','/')});
    }
  }
}
const missingFrames=expected.filter(id=>!frames.has(id));
const missingStories=phase==='phase-5'?Array.from({length:14},(_,i)=>'s'+String(i+1).padStart(2,'0')).filter(id=>!stories.has(id)):[];
const plates=[];
for (const dir of (phase==='phase-4'?['visual','fixtures']:['visual'])) {
  for(const file of (await readdir(path.join(root,dir))).filter(x=>/-(1440|1180|390)\.json$/.test(x)).sort()){
    const data=JSON.parse(await readFile(path.join(root,dir,file),'utf8'));
    const component=file.replace(/-\d+.json$/,'');
    const metrics=data.measurements||[],differences=metrics.filter(m=>!m.match).map(({label,property,board,live})=>({label,property,board,live}));
    await access(path.join(root,dir,file.replace('.json','-plate.png')));
    plates.push({component,file:dir+'/'+file,measured:metrics.length,differences});
  }
}
const report={phase,screens:index.length,missingFrames,missingStories,alerts,plates,index};
await writeFile(path.join(root,'gate-index.json'),JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify({screens:index.length,missingFrames,missingStories,alerts,plates:plates.length,measured:plates.reduce((s,r)=>s+r.measured,0),differences:plates.reduce((s,r)=>s+r.differences.length,0)}));
if(missingFrames.length ||missingStories.length ||alerts.length)process.exitCode=1;
