import test from 'node:test';
import assert from 'node:assert/strict';
import { validatePack } from '../src/validate.js';
import { makeWebp, makePng } from './helpers/fixtures.js';

const ID = 'demo';

function build({ stickers, tray, packOverrides = {} } = {}) {
  const list = stickers ?? [
    { name: '01.webp', buf: makeWebp({ frames: 3 }) },
    { name: '02.webp', buf: makeWebp({ frames: 3 }) },
    { name: '03.webp', buf: makeWebp({ frames: 3 }) }
  ];
  const files = new Map();
  files.set(`${ID}/tray.png`, tray ?? makePng({}));
  for (const s of list) files.set(`${ID}/${s.name}`, s.buf);

  const contents = {
    sticker_packs: [
      {
        identifier: ID,
        name: 'Demo Pack',
        publisher: 'Tester',
        tray_image_file: 'tray.png',
        image_data_version: '1',
        animated_sticker_pack: true,
        stickers: list.map((s) => ({ image_file: s.name, emojis: ['😀'] })),
        ...packOverrides
      }
    ]
  };
  return { contents, files };
}

test('accepts a well-formed animated pack', () => {
  const result = validatePack(build());
  assert.deepEqual(result.errors, []);
  assert.equal(result.stats.stickers, 3);
});

test('enforces the 3 sticker minimum', () => {
  const result = validatePack(build({ stickers: [{ name: '01.webp', buf: makeWebp({ frames: 3 }) }] }));
  assert.match(result.errors.join('\n'), /at least 3/);
});

test('enforces the 30 sticker maximum', () => {
  const stickers = Array.from({ length: 31 }, (_, i) => ({
    name: `${String(i + 1).padStart(2, '0')}.webp`,
    buf: makeWebp({ frames: 3 })
  }));
  const result = validatePack(build({ stickers }));
  assert.match(result.errors.join('\n'), /at most 30/);
});

test('rejects wrong sticker dimensions', () => {
  const result = validatePack(
    build({ stickers: [{ name: '01.webp', buf: makeWebp({ width: 400, height: 400, frames: 3 }) }] })
  );
  assert.match(result.errors.join('\n'), /400x400/);
});

test('rejects an oversized animated sticker', () => {
  const big = Buffer.concat([makeWebp({ frames: 3 }), Buffer.alloc(500 * 1024)]);
  const result = validatePack(build({ stickers: [{ name: '01.webp', buf: big }] }));
  assert.match(result.errors.join('\n'), /exceeds the 500 KB/);
});

test('rejects animations longer than 10 seconds', () => {
  const long = makeWebp({ frames: 120, frameDurationMs: 100 });
  const result = validatePack(build({ stickers: [{ name: '01.webp', buf: long }] }));
  assert.match(result.errors.join('\n'), /at most 10s/);
});

test('rejects frames shorter than 8ms', () => {
  const result = validatePack(
    build({ stickers: [{ name: '01.webp', buf: makeWebp({ frames: 3, frameDurationMs: 4 }) }] })
  );
  assert.match(result.errors.join('\n'), /shorter than 8ms/);
});

test('rejects a pack that mixes static and animated stickers', () => {
  const result = validatePack(
    build({
      stickers: [
        { name: '01.webp', buf: makeWebp({ frames: 3 }) },
        { name: '02.webp', buf: makeWebp({ animated: false }) },
        { name: '03.webp', buf: makeWebp({ frames: 3 }) }
      ]
    })
  );
  assert.match(result.errors.join('\n'), /must be one or the other/);
});

test('rejects a wrong tray size and wrong tray format', () => {
  const wrongSize = validatePack(build({ tray: makePng({ width: 64, height: 64 }) }));
  assert.match(wrongSize.errors.join('\n'), /requires exactly 96x96/);

  const wrongFormat = validatePack(build({ tray: makeWebp({ animated: false }) }));
  assert.match(wrongFormat.errors.join('\n'), /must be a PNG/);
});

test('flags missing emoji tags as a warning, not an error', () => {
  const built = build();
  built.contents.sticker_packs[0].stickers[0].emojis = [];
  const result = validatePack(built);
  assert.deepEqual(result.errors, []);
  assert.match(result.warnings.join('\n'), /emoji/);
});

test('rejects more than 3 emoji per sticker', () => {
  const built = build();
  built.contents.sticker_packs[0].stickers[0].emojis = ['a', 'b', 'c', 'd'];
  const result = validatePack(built);
  assert.match(result.errors.join('\n'), /at most 3/);
});
