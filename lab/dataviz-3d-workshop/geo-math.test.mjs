import test from 'node:test';
import assert from 'node:assert/strict';
import {
  arcMidpoint,
  clampFrameDelta,
  clampPixelRatio,
  isClickNotDrag,
  latLonToVec3,
} from './geo-math.mjs';
import { buildDeckLayerSpecs, SAMPLE_ARCS, SAMPLE_NODES } from './deckgl-mapbox-layers.mjs';

test('latLonToVec3 places North Pole at (0, R, 0) and preserves sphere radius', () => {
  const R = 1.95;
  const north = latLonToVec3(90, 0, R);
  assert.ok(Math.abs(north.x) < 1e-6);
  assert.ok(Math.abs(north.y - R) < 1e-6);
  assert.ok(Math.abs(north.z) < 1e-6);

  for (const [lat, lon] of [
    [0, 0],
    [39.9, 116.4],
    [37.3, -121.9],
    [-33.8, 151.2],
  ]) {
    const p = latLonToVec3(lat, lon, R);
    const mag = Math.hypot(p.x, p.y, p.z);
    assert.ok(Math.abs(mag - R) < 1e-6, `radius mismatch for (${lat}, ${lon}): ${mag}`);
  }
});

test('arcMidpoint lifts strictly outside the globe surface', () => {
  const R = 1.95;
  const bj = latLonToVec3(39.9, 116.4, R);
  const fra = latLonToVec3(50.1, 8.68, R);
  const mid = arcMidpoint(bj, fra, R);
  const midRadius = Math.hypot(mid.x, mid.y, mid.z);
  assert.ok(midRadius > R + 0.35, `expected midRadius > ${R + 0.35}, got ${midRadius}`);
});

test('isClickNotDrag filters camera orbit drags while allowing clicks', () => {
  assert.equal(isClickNotDrag(100, 100, 103, 104), true); // 5px <= 6px
  assert.equal(isClickNotDrag(100, 100, 112, 100), false); // 12px > 6px
});

test('frame delta and pixel ratio clamps guard GPU budget', () => {
  assert.equal(clampFrameDelta(60), 0.05);
  assert.equal(clampFrameDelta(-1), 0);
  assert.equal(clampFrameDelta(0.016), 0.016);
  assert.equal(clampPixelRatio(3), 2);
  assert.equal(clampPixelRatio(1.5), 1.5);
});

test('buildDeckLayerSpecs builds valid ArcLayer and ColumnLayer specs', () => {
  const specs = buildDeckLayerSpecs(SAMPLE_NODES, [
    ...SAMPLE_ARCS,
    { id: 'invalid', fromId: 'missing', toId: 'bj', qps: 100 },
  ]);
  assert.equal(specs.arcLayer.data.length, SAMPLE_ARCS.length);
  assert.equal(specs.columnLayer.data.length, SAMPLE_NODES.length);
  const firstArc = specs.arcLayer.data[0];
  assert.deepEqual(specs.arcLayer.getSourcePosition(firstArc), [116.4, 39.9]);
  assert.equal(specs.arcLayer.greatCircle, true);
});
