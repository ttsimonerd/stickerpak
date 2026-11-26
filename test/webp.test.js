import test from 'node:test';
import assert from 'node:assert/strict';
import { parseWebp } from '../src/webp.js';
import { makeWebp } from './helpers/fixtures.js';

test('parses animated WebP dimensions, frames and duration', () => {
  const buf = makeWebp({ width: 512, height: 512, frames: 45, frameDurationMs: 66 });
  const meta = parseWebp(buf);
  assert.equal(meta.width, 512);
  assert.equal(meta.height, 512);
  assert.equal(meta.animated, true);
  assert.equal(meta.alpha, true);
  assert.equal(meta.frameCount, 45);
  assert.equal(meta.durationMs, 45 * 66);
});

test('parses a still WebP', () => {
  const meta = parseWebp(makeWebp({ width: 512, height: 512, animated: false }));
  assert.equal(meta.animated, false);
  assert.equal(meta.frameCount, 0);
  assert.equal(meta.width, 512);
});

test('reports loop count', () => {
  const meta = parseWebp(makeWebp({ frames: 3, loop: 0 }));
  assert.equal(meta.loop, 0);
});

test('rejects non-WebP data', () => {
  assert.throws(() => parseWebp(Buffer.from('not a webp at all')), /Not a WebP/);
});
