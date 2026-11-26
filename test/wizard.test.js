import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { splitPaths, resolveInputPath } from '../src/wizard.js';

test('splits plain, quoted and escaped drag-and-drop paths', () => {
  assert.deepEqual(splitPaths('/a/b.mp4 /c/d.gif'), ['/a/b.mp4', '/c/d.gif']);
  assert.deepEqual(splitPaths('  /a/b.mp4   '), ['/a/b.mp4']);
  assert.deepEqual(splitPaths('/a/my\\ clip.mp4'), ['/a/my clip.mp4']);
  assert.deepEqual(splitPaths('"/a/my clip.mp4" \'/b/two words.gif\''), [
    '/a/my clip.mp4',
    '/b/two words.gif'
  ]);
  assert.deepEqual(splitPaths(''), []);
  assert.deepEqual(splitPaths('   '), []);
});

test('keeps Windows path backslashes intact', () => {
  assert.deepEqual(splitPaths('C:\\Users\\me\\clip.mp4'), ['C:\\Users\\me\\clip.mp4']);
});

test('resolves ~ and strips wrapping quotes', () => {
  assert.equal(resolveInputPath('"~/clips"'), path.join(os.homedir(), 'clips'));
  assert.equal(resolveInputPath('~'), os.homedir());
});
