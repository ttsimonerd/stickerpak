import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeZip, readZip, crc32 } from '../src/zip.js';

test('crc32 matches the known value for "123456789"', () => {
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
});

test('zip round-trips stored and deflated entries', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stickerpak-zip-'));
  const file = path.join(tmp, 'out.zip');
  const binary = Buffer.from(Array.from({ length: 4096 }, (_, i) => i % 256));
  writeZip(
    [
      { name: 'contents.json', data: Buffer.from('{"sticker_packs":[]}') },
      { name: 'pack/01.webp', data: binary, store: true },
      { name: 'pack/tray.png', data: Buffer.from('PNGDATA') }
    ],
    file
  );

  const entries = readZip(file);
  assert.equal(entries.get('contents.json').toString(), '{"sticker_packs":[]}');
  assert.deepEqual(entries.get('pack/01.webp'), binary);
  assert.equal(entries.get('pack/tray.png').toString(), 'PNGDATA');
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('zip handles unicode names and nested folders', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stickerpak-zip-'));
  const file = path.join(tmp, 'unicode.zip');
  writeZip([{ name: 'päck/😀.webp', data: Buffer.from('x') }], file);
  const entries = readZip(file);
  assert.ok(entries.has('päck/😀.webp'));
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('readZip rejects data that is not a zip', () => {
  assert.throws(() => readZip(Buffer.from('hello world, definitely not a zip file')), /fresh|valid/i);
});
