
import assert from 'node:assert/strict';
import test from 'node:test';
import {controlModel} from './control-model-fixture.mjs';

test('slash completion accepts a single command token and preserves host descriptions',async()=>{
  const {textFieldParts:{matchCommands}}=await controlModel('text-field');
  const commands=[{cmd:'/why',desc:'Routing'},{cmd:'/where',desc:'Room'},{cmd:'/mute',desc:'Quiet'}];
  assert.deepEqual(Array.from(matchCommands('/WH',commands)),commands.slice(0,2));
  for(const words of ['hello/','why','/why ','/why now','//','']) assert.equal(matchCommands(words,commands).length,0);
});
test('failed drafts persist, pending saves suppress stale errors, and validation wins over save failure',async()=>{
  const {textFieldParts:{fieldFeedback}}=await controlModel('text-field');
  assert.equal(fieldFeedback({variant:'composer',status:'failed'}).text,"Couldn't send");
  assert.equal(fieldFeedback({variant:'composer',busy:true,status:'failed'}).text,undefined);
  assert.equal(fieldFeedback({variant:'composer',status:'offline',since:'10:12'}).text,'Offline since 10:12');
  assert.equal(fieldFeedback({variant:'field',busy:true,spinner:true,error:'Name in use'}).text,'Saving…');
  assert.equal(fieldFeedback({variant:'field',status:'failed',error:'Name in use'}).text,'Name in use');
  assert.equal(fieldFeedback({variant:'field',status:'failed'}).text,"Couldn't save");
});
