import assert from 'node:assert/strict';
import test from 'node:test';
import {controlModel} from './control-model-fixture.mjs';

test('Choices maps feedback to a single receipt, immediately neutralizing failed/confirmed text on action',async()=>{
  const {Choices}=await controlModel('choices');
  const line=Choices.chipLine;
  assert.equal(line({line:'noted'}).tone,'you');
  assert.equal(line({line:'failed'}).action,'retry');
  assert.equal(line({line:'failed',retryBusy:true}).glyph,'none');
  assert.equal(line({line:'noted',undoBusy:true,lineBusy:true}).glyph,'busy');
  assert.equal(line({line:'noted',undoBusy:true,lineBusy:true}).action,undefined);
  assert.equal(line({line:'offline',reason:'Store offline'}).text,'Store offline');
  assert.equal(line({line:'removed'}).text,'Removed');
  assert.equal(line({line:'restored'}).text,'Restored');
});
