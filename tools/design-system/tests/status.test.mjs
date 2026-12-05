
import assert from 'node:assert/strict';
import test from 'node:test';
import {controlModel} from './control-model-fixture.mjs';

test('pending lines stay neutral and suppress earlier fault and receipt actions',async()=>{
  const {statusParts}=await controlModel('status');
  for(const action of ['retry','undo']) {
    const p=statusParts({tone:'wrong',glyph:'busy',action,surface:'scan'});
    assert.equal(p.tone,'default'); assert.equal(p.action,'none'); assert.equal(p.glyph,'busy'); assert.equal(p.surface,'scan');
  }
});
test('status preserves supported tones and surfaces, the reserved slot and optional actions',async()=>{
  const {statusParts}=await controlModel('status');
  for(const surface of ['panel','scan','picture']) {
    assert.equal(statusParts({glyph:'check',tone:'you',action:'undo',surface}).action,'undo');
    assert.equal(statusParts({glyph:'offline',tone:'wrong',surface}).glyph,'offline');
    assert.equal(statusParts({tone:'muted',surface}).surface,surface);
  }
  assert.deepEqual({...statusParts({tone:'orange',glyph:'warning',action:'close',surface:'toast'})},
    {glyph:'none',tone:'default',action:'none',surface:'panel'});
});
