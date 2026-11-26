import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFilter, chooseTargetFps } from '../src/convert.js';
import { parseSize } from '../src/limits.js';

test('filter pads transparent to exactly 512x512 with a lanczos pass', () => {
  const filter = buildFilter({ fps: 15, fit: 'contain', pixfmt: 'yuva420p' });
  assert.match(filter, /scale=512:512:force_original_aspect_ratio=decrease/);
  assert.match(filter, /flags=lanczos\+accurate_rnd\+full_chroma_int/);
  assert.match(filter, /pad=512:512:\(ow-iw\)\/2:\(oh-ih\)\/2:color=#00000000/);
  assert.match(filter, /format=yuva420p$/);
});

test('cover mode crops instead of padding', () => {
  const filter = buildFilter({ fps: 15, fit: 'cover', pixfmt: 'yuva420p' });
  assert.match(filter, /force_original_aspect_ratio=increase/);
  assert.match(filter, /crop=512:512/);
  assert.doesNotMatch(filter, /pad=/);
});

test('lossless uses bgra so no YUV conversion touches the pixels', () => {
  const filter = buildFilter({ fps: 'keep', fit: 'contain', pixfmt: 'bgra' });
  assert.match(filter, /format=bgra$/);
  assert.doesNotMatch(filter, /fps=/);
});

test('frame rate choice keeps GIF timing and caps video at 15', () => {
  assert.equal(chooseTargetFps({ codec: 'gif', fps: 10 }), 'keep');
  assert.equal(chooseTargetFps({ codec: 'webp', animated: true, fps: 12 }), 'keep');
  assert.equal(chooseTargetFps({ codec: 'h264', fps: 30 }), 15);
  assert.equal(chooseTargetFps({ codec: 'h264', fps: 8 }), 8);
  assert.equal(chooseTargetFps({ codec: 'h264', fps: 30 }, 24), 24);
});

test('parseSize understands human sizes', () => {
  assert.equal(parseSize('500KB'), 500 * 1024);
  assert.equal(parseSize('1MB'), 1024 * 1024);
  assert.equal(parseSize('1024'), 1024);
  assert.equal(parseSize(undefined, 42), 42);
  assert.throws(() => parseSize('huge'), /Invalid size/);
});
