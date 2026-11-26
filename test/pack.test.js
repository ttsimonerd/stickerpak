import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createPack,
  loadPack,
  addSticker,
  removeStickers,
  slugify,
  projectPaths
} from '../src/pack.js';
import { buildContents } from '../src/export.js';
import { makeWebp } from './helpers/fixtures.js';

function tmpdir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'stickerpak-pack-'));
}

test('slugify produces identifier-safe names', () => {
  assert.equal(slugify('My Cats!!'), 'my_cats');
  assert.equal(slugify('  Ünïcode  Pack '), 'unicode_pack');
  assert.ok(!slugify('日本語').includes('..'));
  assert.match(slugify('日本語'), /^sticker_pack_[0-9a-f]{6}$/);
});

test('creates, loads and updates a pack project', () => {
  const dir = tmpdir();
  const pack = createPack(dir, { name: 'Cats', publisher: 'Me', animated: true });
  assert.equal(pack.identifier, 'cats');
  assert.equal(pack.mode, 'animated');

  const paths = projectPaths(dir);
  fs.writeFileSync(path.join(paths.assets, '01.webp'), makeWebp({ frames: 3 }));
  addSticker(dir, pack, { file: '01.webp', emojis: ['😀'], encoding: { lossless: true } });

  const reloaded = loadPack(dir);
  assert.equal(reloaded.stickers.length, 1);
  assert.equal(reloaded.stickers[0].file, '01.webp');

  const contents = buildContents(reloaded);
  assert.equal(contents.sticker_packs[0].animated_sticker_pack, true);
  assert.deepEqual(contents.sticker_packs[0].stickers[0], {
    image_file: '01.webp',
    emojis: ['😀'],
    accessibility_text: ''
  });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('removing a sticker renumbers the remaining assets densely', () => {
  const dir = tmpdir();
  const pack = createPack(dir, { name: 'Dogs', publisher: 'Me', animated: true });
  const paths = projectPaths(dir);

  for (let i = 0; i < 3; i++) {
    const name = `${String(i + 1).padStart(2, '0')}.webp`;
    fs.writeFileSync(path.join(paths.assets, name), makeWebp({ frames: 3 }));
    addSticker(dir, pack, { file: name, emojis: [] });
  }

  removeStickers(dir, pack, [1]);

  const reloaded = loadPack(dir);
  assert.equal(reloaded.stickers.length, 2);
  assert.deepEqual(
    reloaded.stickers.map((s) => s.file),
    ['01.webp', '02.webp']
  );
  assert.ok(fs.existsSync(path.join(paths.assets, '01.webp')));
  assert.ok(fs.existsSync(path.join(paths.assets, '02.webp')));
  assert.ok(!fs.existsSync(path.join(paths.assets, '03.webp')));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('refuses to overwrite an existing project', () => {
  const dir = tmpdir();
  createPack(dir, { name: 'One', publisher: 'Me' });
  assert.throws(() => createPack(dir, { name: 'Two', publisher: 'Me' }), /already exists/);
  fs.rmSync(dir, { recursive: true, force: true });
});
