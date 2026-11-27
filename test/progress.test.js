import test from 'node:test';
import assert from 'node:assert/strict';
import { createProgress, plainText } from '../src/ui.js';
import { expectedFrames, createProgressReader } from '../src/convert.js';

function fakeStream({ isTTY = true, columns = 100 } = {}) {
  const chunks = [];
  return {
    isTTY,
    columns,
    chunks,
    write(chunk) {
      chunks.push(chunk);
      return true;
    }
  };
}

test('draws a bar that advances per finished file', () => {
  const stream = fakeStream();
  const bar = createProgress({ total: 2, stream });

  bar.begin('clip.mp4');
  bar.status('q87 12fps 388 KB ✓');
  bar.complete();

  let text = stream.chunks.join('');
  assert.match(text, /0\/2/);
  assert.match(text, /1\/2/);
  assert.match(text, /[█░]/);
  assert.match(text, /q87/);

  bar.complete();
  text = stream.chunks.join('');
  assert.match(text, /2\/2/);

  bar.finish();
  assert.equal(stream.chunks.at(-1), '\r\u001b[2K');
});

test('writes nothing when stderr is not a terminal', () => {
  const stream = fakeStream({ isTTY: false });
  const bar = createProgress({ total: 3, stream });
  bar.begin('clip.mp4');
  bar.status('q87');
  bar.complete();
  bar.finish();
  assert.deepEqual(stream.chunks, []);
});

test('keeps the line inside the terminal width', () => {
  const stream = fakeStream({ columns: 60 });
  const bar = createProgress({ total: 5, stream });
  bar.begin('a-very-long-source-file-name-that-would-wrap.mp4');
  bar.status('lossless native 1.20 MB ✓');

  // strip the carriage return / clear-line prefix, measure the drawn text
  const line = stream.chunks.at(-1).replace(/^\r\u001b\[2K/, '');
  const plain = line.replace(/\u001b\[[0-9;]*m/g, '');
  assert.ok(plain.length <= 59, `line was ${plain.length} chars: ${plain}`);
  bar.finish();
});

test('shows the real fraction of the file being encoded', () => {
  const stream = fakeStream({ columns: 100 });
  const bar = createProgress({ total: 1, stream });
  bar.begin('clip.mp4');
  bar.fraction(0.5);

  const line = plainText(stream.chunks.at(-1));
  assert.match(line, /50%/);
  const filled = (line.match(/█/g) || []).length;
  const empty = (line.match(/░/g) || []).length;
  assert.ok(filled > 2 && empty > 2, `bar was not half full: ${line}`);

  bar.finish();
});

test('a new file restarts the fraction', () => {
  const stream = fakeStream();
  const bar = createProgress({ total: 2, stream });
  bar.begin('a.mp4');
  bar.fraction(0.9);
  bar.complete();
  bar.begin('b.mp4');
  assert.doesNotMatch(plainText(stream.chunks.at(-1)), /90%/);
  bar.finish();
});

test('expectedFrames follows rate, trim window and source rate', () => {
  assert.equal(expectedFrames({ info: { durationMs: 10000, fps: 30 }, animated: true, fps: 15 }), 150);
  assert.equal(expectedFrames({ info: { durationMs: 10000, fps: 30 }, animated: true, fps: 15, trimSec: 2 }), 30);
  assert.equal(expectedFrames({ info: { durationMs: 4000, fps: 12 }, animated: true, fps: 'keep' }), 48);
  assert.equal(expectedFrames({ info: { durationMs: 4000, fps: 12 }, animated: false }), 1);
});

test('progress reader turns ffmpeg lines into a monotonic fraction', () => {
  const seen = [];
  const read = createProgressReader(100, (update) => seen.push(update.fraction));

  read('frame=10');
  read('progress=continue');
  read('frame=10');
  read('frame=40');
  read('frame=100');
  read('bogus');

  assert.deepEqual(seen, [0.1, 0.4, 0.99]);

  // showinfo line from stderr: n is zero-based, so n=49 is the 50th frame.
  const shown = [];
  const readInfo = createProgressReader(100, (update) => shown.push(update.fraction));
  readInfo('[Parsed_showinfo_2 @ 0x55]   n:   49 pts: 49 pts_time:3.2');
  readInfo('[Parsed_showinfo_2 @ 0x55]   n:   50 pts: 50 pts_time:3.3');
  assert.deepEqual(shown, [0.5, 0.51]);
  const total = [];
  createProgressReader(10, (update) => total.push(update.totalFrames))('frame=5');
  assert.deepEqual(total, [10]);
});

test('finish is safe to call twice', () => {
  const stream = fakeStream();
  const bar = createProgress({ total: 1, stream });
  bar.begin('clip.mp4');
  bar.finish();
  bar.finish();
  assert.ok(stream.chunks.length > 0);
});
