import test from 'node:test';
import assert from 'node:assert/strict';
import model from '../../../app/src/design-system/power-range-model.js';

test('Switch separates requested knob, last readback track and delayed busy paint', () => {
  for (const checked of [false,true]) {
    for (const state of ['rest','hover','pressed','focus','disabled']) {
      assert.deepEqual(model.switchView(checked,!checked,state,'neutral'), {knob:checked,track:checked,busy:false});
    }
    for (const state of ['asked','sending']) {
      for (const confirmed of [false,true]) {
        assert.deepEqual(model.switchView(checked,confirmed,state,'neutral'), {knob:checked,track:confirmed,busy:state==='sending'});
        assert.deepEqual(model.switchView(checked,confirmed,state,'virtual'), {knob:checked,track:checked,busy:false});
      }
      assert.equal(model.switchView(checked,undefined,state,'neutral').track,!checked);
    }
  }
});

test('Slider positions levels linearly and warmth in reciprocal kelvin, also on restricted ranges', () => {
  for (const range of [model.sliderRange('level','virtual'), model.sliderRange('level','neutral'), model.sliderRange('warmth','neutral'),model.sliderRange('warmth','neutral',2500,5000,100)]) {
    for (const f of [0,.1,.5,.9,1]) assert.ok(Math.abs(model.fraction(model.fromFraction(f,range),range)-f)<1e-9);
    assert.equal(model.fraction(range.min-100,range),0);
    assert.equal(model.fraction(range.max+100,range),1);
  }
  const warmth = model.sliderRange('warmth');
  assert.equal(model.snap(model.fromFraction(.5,warmth),warmth),3300);
  assert.equal(model.format(2700,warmth,false),'2700 K');
});
test('Slider input grids distinguish touch, pen, channel zero and power off', () => {
  const neutral = model.sliderRange('level','neutral'), channel = model.sliderRange('level','virtual');
  assert.equal(model.snap(62.2,neutral,true),60);
  assert.equal(model.snap(62.2,neutral,false),62);
  assert.equal(model.snap(1.1,neutral,true),1);
  assert.equal(model.keyValue('ArrowRight',false,0,neutral,true),1);
  assert.equal(model.keyValue('Home',false,0,neutral,true),0);
  assert.equal(model.keyValue('ArrowLeft',false,0,neutral,true),0);
  assert.equal(model.keyValue('ArrowRight',true,50,channel),60);
  assert.equal(model.keyValue('PageDown',false,2,channel),0);
  assert.equal(model.keyValue('End',false,0,channel),100);
  assert.equal(model.format(0,channel,false),'Off');
});
