import assert from 'node:assert/strict';
import { exportFrameCount, exportSourceFrame } from '../src/editor/exportTiming';
for (const [speed, frames] of [[.5,90],[1,45],[1.5,30],[2,23]]) {
  assert.equal(exportFrameCount(45,speed),frames);
  assert.equal(exportSourceFrame(0,45,speed),0);
  assert.ok(exportSourceFrame(frames-1,45,speed)<=44);
}
assert.equal(exportSourceFrame(1,45,.5),.5);
assert.equal(exportSourceFrame(22,45,2),44);
for (const speed of [0,-1,NaN,Infinity,1e-300]) assert.throws(()=>exportFrameCount(45,speed));
for (const count of [0,-1,1.5,NaN,Infinity]) assert.throws(()=>exportFrameCount(count,1));
console.log('PASS export output duration, fractional source clock, last-frame clamp and invalid timescales');
