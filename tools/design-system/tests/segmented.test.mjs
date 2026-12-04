import assert from 'node:assert/strict';
import test from 'node:test';
import {controlModel} from './control-model-fixture.mjs';

test('Segmented never deselects a required option and caps comma/object inputs at six',async()=>{
  const {Segmented,controlInputs}=await controlModel('segmented');
  assert.equal(Segmented.nextSelection([], 'Desk'),undefined);
  assert.equal(Segmented.nextSelection(['Desk'],'Desk'),undefined);
  assert.equal(Segmented.nextSelection(['Wall'],'Desk'),'Wall');
  assert.equal(controlInputs.optionsFrom('1, 2,3,4,5,6,7',[],6).length,6);
  assert.equal(controlInputs.optionsFrom([{value:'x',label:'X',disabled:'true'}],[])[0].disabled,'true');
});
