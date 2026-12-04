import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
const dir=path.resolve(process.argv[2] || 'docs/design-system/phase-3/stories');
for(const [batch,count] of [['controls',10],['details',12],['phone',5]]) {
  const frames=JSON.parse(fs.readFileSync(path.join(dir,batch+'.json')));
  assert.equal(frames.length,count);
  for(const frame of frames) {
    assert.ok(fs.statSync(path.join(dir,frame.frame+'.png')).size>1000);
    for(const check of ['findings','horizontalOverflow','visibleScrollbars']) assert.deepEqual(frame.ownerRules[check],[],frame.frame+' '+check);
  }
  console.log(batch,count+' inspected screens with snapshot, type/color/target and overflow checks');
}
