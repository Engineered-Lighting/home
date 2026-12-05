import assert from 'node:assert/strict';
import test from 'node:test';
import {controlModel} from './control-model-fixture.mjs';

test('Button disables only applicable commands and treats string flags exactly',async()=>{
  const {Button}=await controlModel('button');
  assert.equal(Button.mode({busy:'false'}).busy,false);
  assert.equal(Button.mode({busy:''}).busy,true);
  assert.equal(Button.mode({kind:'secondary',role:'virtual',busy:true}).busy,false);
  assert.equal(Button.mode({kind:'link',busy:true,disabled:true}).disabled,false);
  assert.equal(Button.mode({kind:'red',size:'inline',disabled:true}).disabled,false);
  assert.equal(Button.mode({kind:'secondary',surface:'glass',disabled:'true'}).disabled,true);
});
