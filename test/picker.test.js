import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  listFolders,
  buildRows,
  defaultIndex,
  shortenPath,
  expandPath,
  summarizeSelection,
  pickFiles
} from '../src/picker.js';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'picker-'));
}

test('lists visible subdirectories only, sorted the way a human reads them', () => {
  const dir = tempDir();
  for (const name of ['clip2', 'clip10', 'Alpha', 'zebra', 'node_modules', '.git']) {
    fs.mkdirSync(path.join(dir, name));
  }
  fs.writeFileSync(path.join(dir, 'clip.mp4'), 'x');

  assert.deepEqual(listFolders(dir), ['Alpha', 'clip2', 'clip10', 'zebra']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('an unreadable folder lists as empty instead of throwing', () => {
  assert.deepEqual(listFolders(path.join(os.tmpdir(), 'definitely-not-here-12345')), []);
});

test('rows put the places first and the actions last', () => {
  const dir = tempDir();
  fs.mkdirSync(path.join(dir, 'videos'));

  const plain = buildRows({ dir });
  assert.equal(plain[0].kind, 'up');
  assert.equal(plain[1].kind, 'dir');
  assert.deepEqual(plain.slice(-1).map((r) => r.kind), ['type']);
  assert.ok(!plain.some((r) => r.kind === 'new'), 'no create row without allowCreate');

  const withCreate = buildRows({ dir, allowCreate: true, newFolderName: 'my-pack' });
  assert.deepEqual(withCreate.slice(-2).map((r) => r.kind), ['new', 'type']);
  assert.equal(withCreate.at(-2).hint, 'my-pack');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a new pack starts the cursor on “new folder”, browsing on “use this folder”', () => {
  const dir = tempDir();
  fs.mkdirSync(path.join(dir, 'videos'));
  const rows = buildRows({ dir, allowCreate: true });

  assert.equal(rows[defaultIndex(rows, 'new')].kind, 'new');
  assert.equal(rows[defaultIndex(rows, 'here')].kind, 'here');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('expandPath handles ~, quotes and relative paths', () => {
  assert.equal(expandPath('~'), os.homedir());
  assert.equal(expandPath('"~/clips"'), path.join(os.homedir(), 'clips'));
  assert.equal(expandPath('./here'), path.resolve('./here'));
});

test('selection summary counts files and their bytes', () => {
  const files = [{ bytes: 100 }, { bytes: 2048 }, { bytes: 5 }];
  assert.deepEqual(summarizeSelection(files, new Set([0])), { count: 1, bytes: 100 });
  assert.deepEqual(summarizeSelection(files, new Set([0, 2])), { count: 2, bytes: 105 });
  assert.deepEqual(summarizeSelection(files, new Set()), { count: 0, bytes: 0 });
  assert.deepEqual(summarizeSelection([{}, {}], new Set([0, 1])), { count: 2, bytes: 0 });
});

test('pickFiles is inert without a terminal, so piped runs keep every file', async () => {
  const result = await pickFiles({
    files: [{ path: '/tmp/a.mp4', bytes: 1 }],
    stdin: { isTTY: false },
    stream: { isTTY: true, columns: 80, write() {} }
  });
  assert.equal(result, null);
});

test('shortenPath collapses the home directory', () => {
  assert.equal(shortenPath(os.homedir()), '~');
  assert.equal(shortenPath(path.join(os.homedir(), 'clips')), '~/clips');
  assert.equal(shortenPath('/tmp'), '/tmp');
});
