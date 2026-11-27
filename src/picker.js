/**
 * Arrow-key folder picker.
 *
 * Typing a path you cannot see is the worst part of most terminal wizards, so
 * the wizard browses instead: arrow keys, `..` to climb, Enter to walk in, and
 * a row that takes the current folder. Every row shows what is inside it
 * ("12 media", "stickerpak pack"), which is usually how you recognise the right
 * folder in the first place.
 *
 * Nothing here touches stdin when it is not a terminal: `pickFolder()` returns
 * null and the caller falls back to its plain question, so piped answers and
 * the existing scripted flows keep working.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { MEDIA_EXTENSIONS } from './limits.js';
import { c, plainText } from './ui.js';

const SKIP = new Set(['node_modules']);
const MAX_ROWS = 10;

/** `~/code/clips` instead of `/home/you/code/clips`. */
export function shortenPath(dir) {
  const home = os.homedir();
  const abs = path.resolve(dir);
  if (abs === home) return '~';
  if (abs.startsWith(`${home}${path.sep}`)) return `~${abs.slice(home.length)}`;
  return abs;
}

/** Expand `~`, strip wrapping quotes, resolve relative paths. */
export function expandPath(raw) {
  let value = String(raw).trim().replace(/^['"]|['"]$/g, '');
  if (value === '~') value = os.homedir();
  else if (value.startsWith(`~${path.sep}`) || value.startsWith('~/')) value = path.join(os.homedir(), value.slice(2));
  return path.resolve(value);
}

/** Visible subdirectories, sorted the way a human reads them. */
export function listFolders(dir) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && !SKIP.has(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
}

/** What makes a folder recognisable in the list. */
function describe(dir) {
  let media = 0;
  let packName = null;
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isFile() && MEDIA_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) media += 1;
    }
  } catch {
    /* unreadable folder; still listable */
  }
  try {
    const pack = JSON.parse(fs.readFileSync(path.join(dir, 'pack.json'), 'utf8'));
    packName = pack.name || 'stickerpak pack';
  } catch {
    /* not a pack */
  }
  return { media, packName };
}

/**
 * The rows for one directory. `here`, `new` and `type` are actions rather than
 * places, and they sit at the bottom where the eye expects them.
 */
export function buildRows({ dir, allowCreate = false, selectLabel = 'Use this folder', newFolderName = '' }) {
  const rows = [];
  const parent = path.dirname(path.resolve(dir));
  if (parent !== path.resolve(dir)) rows.push({ kind: 'up', hint: shortenPath(parent) });
  for (const name of listFolders(dir)) rows.push({ kind: 'dir', name, path: path.join(dir, name) });
  rows.push({ kind: 'here', label: selectLabel });
  if (allowCreate) rows.push({ kind: 'new', label: 'New folder here…', hint: newFolderName || 'name it next' });
  rows.push({ kind: 'type', label: 'Type a path instead…' });
  return rows;
}

/** Where the cursor starts: the create row is the useful default for new packs. */
export function defaultIndex(rows, prefer = 'here') {
  const wanted = rows.findIndex((row) => row.kind === (prefer === 'new' ? 'new' : 'here'));
  return wanted >= 0 ? wanted : 0;
}

/**
 * Clip to `max` visible characters without cutting an ANSI sequence in half —
 * counting escapes is why the first footer came out as "type a pat…".
 */
const clip = (text, max) => {
  if (plainText(text).length <= max) return text;
  let out = '';
  let visible = 0;
  for (let i = 0; i < text.length; ) {
    if (text[i] === '\u001b') {
      const end = text.indexOf('m', i);
      if (end === -1) break;
      out += text.slice(i, end + 1);
      i = end + 1;
      continue;
    }
    if (visible >= Math.max(1, max - 1)) return `${out}…\u001b[0m`;
    out += text[i];
    visible += 1;
    i += 1;
  }
  return out;
};

/** Enter arrives as "return" on a terminal and "enter" through a pty. */
const isSubmit = (key, str) =>
  key.name === 'return' || key.name === 'enter' || str === '\r' || str === '\n';

const humanBytes = (n) =>
  n >= 1024 * 1024 ? `${(n / (1024 * 1024)).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`;

/** How many files are ticked, and how big they are together. */
export function summarizeSelection(files, selected) {
  let bytes = 0;
  for (const index of selected) bytes += files[index]?.bytes || 0;
  return { count: selected.size, bytes };
}

/**
 * Checkbox list for picking which files to convert. Everything starts ticked,
 * because "use the whole folder" is the common case and unticking is faster
 * than ticking.
 */
export async function pickFiles({
  title = 'Choose files',
  files = [],
  preselected,
  stream = process.stderr,
  stdin = process.stdin
} = {}) {
  if (!stdin.isTTY || !stream.isTTY || !files.length) return null;

  const selected = new Set(preselected ?? files.map((_, index) => index));
  const state = { index: 0, error: '' };
  const columns = () => stream.columns || 80;
  const rowsHeight = () => Math.max(4, Math.min(12, (stream.rows || 24) - 9));
  const nameOf = (file) => path.basename(file.path || '');
  let drawn = 0;

  const lines = () => {
    const width = columns() - 1;
    const out = [`  ${c.bold(title)}`, `  ${c.grey(`${files.length} file(s) · ${humanBytes(files.reduce((sum, f) => sum + (f.bytes || 0), 0))}`)}`, ''];
    const height = rowsHeight();
    const start = Math.max(0, Math.min(state.index - Math.floor(height / 2), files.length - height));
    const visible = files.slice(start, start + height);

    for (let i = 0; i < visible.length; i += 1) {
      const index = start + i;
      const on = selected.has(index);
      const marker = index === state.index ? c.cyan('›') : ' ';
      const box = on ? c.green('[x]') : c.grey('[ ]');
      const name = clip(nameOf(visible[i]), 36);
      out.push(`  ${marker} ${box} ${on ? c.bold(name) : c.grey(name)}  ${c.grey(humanBytes(visible[i].bytes || 0))}`);
    }
    if (start > 0) out.splice(3, 0, `  ${c.grey(`… ${start} above`)}`);
    if (start + visible.length < files.length) {
      out.push(`  ${c.grey(`… ${files.length - start - visible.length} below`)}`);
    }

    const summary = summarizeSelection(files, selected);
    out.push('');
    out.push(`  ${c.bold(String(summary.count))}/${files.length} selected · ${c.grey(humanBytes(summary.bytes))}`);
    if (state.error) out.push(`  ${c.red(state.error)}`);
    out.push(`  ${c.grey('↑↓ move · Space toggle · a all · n none · Enter include · q back')}`);
    return out.map((line) => clip(line, width));
  };

  const erase = () => {
    if (!drawn) return;
    stream.write(`\u001b[${drawn}A`);
    for (let i = 0; i < drawn; i += 1) stream.write('\r\u001b[2K\u001b[1B');
    stream.write('\r');
    drawn = 0;
  };

  const paint = () => {
    erase();
    const block = lines();
    stream.write(`${block.join('\n')}\n`);
    drawn = block.length;
  };

  return new Promise((resolve) => {
    let settled = false;

    const cleanup = () => {
      stdin.removeListener('keypress', onKey);
      try {
        stdin.setRawMode(false);
      } catch {
        /* gone */
      }
      stdin.pause();
    };

    const finish = (value) => {
      if (settled) return;
      settled = true;
      erase();
      cleanup();
      resolve(value);
    };

    const toggle = (index) => {
      if (selected.has(index)) selected.delete(index);
      else selected.add(index);
      state.error = '';
      paint();
    };

    const onKey = (str, key = {}) => {
      if (key.ctrl && key.name === 'c') return finish(null);

      if (key.name === 'up' || key.name === 'k') {
        state.index = state.index === 0 ? files.length - 1 : state.index - 1;
        paint();
        return;
      }
      if (key.name === 'down' || key.name === 'j') {
        state.index = (state.index + 1) % files.length;
        paint();
        return;
      }
      if (key.name === 'space' || str === ' ') return toggle(state.index);
      if (key.name === 'return' || key.name === 'enter' || str === '\r' || str === '\n') {
        if (!selected.size) {
          state.error = 'Tick at least one file (Space toggles, a selects all).';
          paint();
          return;
        }
        finish(files.filter((_, index) => selected.has(index)));
        return;
      }
      if (key.name === 'escape' || str === 'q') return finish(null);
      if (str === 'a') {
        files.forEach((_, index) => selected.add(index));
        state.error = '';
        paint();
        return;
      }
      if (str === 'n') {
        selected.clear();
        state.error = '';
        paint();
      }
    };

    if (!keypressReady) {
      readline.emitKeypressEvents(stdin);
      keypressReady = true;
    }
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on('keypress', onKey);
    paint();
  });
}

let keypressReady = false;

export async function pickFolder({
  title = 'Choose a folder',
  startDir = process.cwd(),
  allowCreate = false,
  newFolderName = '',
  selectLabel = 'Use this folder',
  defaultRow = 'here',
  stream = process.stderr
} = {}) {
  const stdin = process.stdin;
  if (!stdin.isTTY || !stream.isTTY) return null;

  const state = {
    dir: path.resolve(startDir),
    index: 0,
    editing: null, // { mode: 'type' | 'new', value }
    error: ''
  };
  const info = new Map();
  let drawn = 0;

  const columns = () => stream.columns || 80;
  const rowsHeight = () => Math.max(4, Math.min(MAX_ROWS, (stream.rows || 24) - 10));

  const lookup = (dir) => {
    if (!info.has(dir)) info.set(dir, describe(dir));
    return info.get(dir);
  };

  let rows = [];
  const resetRows = () => {
    rows = buildRows({ dir: state.dir, allowCreate, selectLabel, newFolderName });
    state.index = Math.min(state.index, rows.length - 1);
  };

  const rowText = (row, selected) => {
    const marker = selected ? c.cyan('›') : ' ';
    if (row.kind === 'up') {
      return `  ${marker} ${c.grey('↑ ..')}  ${c.grey(row.hint)}`;
    }
    if (row.kind === 'dir') {
      const detail = lookup(row.path);
      const tag = detail.packName
        ? c.magenta(`stickerpak: ${detail.packName}`)
        : detail.media
          ? `${detail.media} media`
          : '';
      return `  ${marker} ${c.bold(`${row.name}/`)}${tag ? `  ${c.grey(tag)}` : ''}`;
    }
    if (row.kind === 'here') {
      return `  ${marker} ${c.green('✔')} ${c.bold(row.label)}  ${c.grey(shortenPath(state.dir))}`;
    }
    if (row.kind === 'new') {
      return `  ${marker} ${c.green('+')} ${c.bold(row.label)}${row.hint ? `  ${c.grey(row.hint)}` : ''}`;
    }
    return `  ${marker} ${c.grey('⌨')} ${row.label}`;
  };

  const lines = () => {
    const width = columns() - 1;
    const out = [`  ${c.bold(title)}`, `  ${c.cyan(shortenPath(state.dir))}`, ''];

    if (state.editing) {
      const prompt = state.editing.mode === 'new' ? 'new folder' : 'path';
      out.push(`  ${c.cyan('?')} ${prompt} ${c.grey('›')} ${state.editing.value}${c.cyan('█')}`);
      if (state.error) out.push(`  ${c.red(state.error)}`);
      out.push('');
      out.push(`  ${c.grey('Enter confirm · Ctrl-U clear · Esc back')}`);
      return out.map((line) => clip(line, width));
    }

    const height = rowsHeight();
    const start = Math.max(0, Math.min(state.index - Math.floor(height / 2), rows.length - height));
    const visible = rows.slice(start, start + height);

    for (let i = 0; i < visible.length; i += 1) {
      out.push(clip(rowText(visible[i], start + i === state.index), width));
    }
    if (start > 0) out.splice(3, 0, `  ${c.grey(`… ${start} above`)}`);
    if (start + visible.length < rows.length) {
      out.push(`  ${c.grey(`… ${rows.length - start - visible.length} below`)}`);
    }

    out.push('');
    if (state.error) out.push(`  ${c.red(state.error)}`);
    const keys = ['↑↓ move', '→ open', 'Enter pick', allowCreate ? 'n new folder' : null, '/ type a path', 'q back']
      .filter(Boolean)
      .join(c.grey(' · '));
    out.push(`  ${c.grey(keys)}`);
    return out.map((line) => clip(line, width));
  };

  const erase = () => {
    if (!drawn) return;
    stream.write(`\u001b[${drawn}A`);
    for (let i = 0; i < drawn; i += 1) stream.write('\r\u001b[2K\u001b[1B');
    stream.write('\r');
    drawn = 0;
  };

  const paint = () => {
    erase();
    const block = lines();
    stream.write(`${block.join('\n')}\n`);
    drawn = block.length;
  };

  const move = (delta) => {
    state.error = '';
    const next = state.index + delta;
    if (next < 0) state.index = rows.length - 1;
    else if (next >= rows.length) state.index = 0;
    else state.index = next;
    paint();
  };

  const startEditing = (mode, initial, pristine) => {
    const value = initial !== undefined ? initial : mode === 'new' ? newFolderName : '';
    // A prefilled suggestion behaves like a selected default: typing replaces
    // it, Enter accepts it, Ctrl-U starts over. A "/" the user just pressed is
    // the start of a real path, so it must not be replaceable.
    state.editing = { mode, value, pristine: pristine !== undefined ? pristine : Boolean(value) };
    state.error = '';
    paint();
  };

  const commit = (value) => {
    state.error = '';
    if (state.editing.mode === 'new') {
      const name = value.trim();
      if (!name) {
        state.error = 'Give the folder a name.';
        paint();
        return null;
      }
      const target = path.resolve(state.dir, name);
      try {
        fs.mkdirSync(target, { recursive: true });
      } catch (err) {
        state.error = `Could not create it: ${err.code || err.message}`;
        paint();
        return null;
      }
      return { path: target, created: true };
    }
    // A typed path is absolute, starts at ~, or is relative to the folder on
    // screen — never relative to wherever the process happened to start.
    const typed = value.trim();
    const target = typed.startsWith('~') ? expandPath(typed) : path.resolve(state.dir, typed);
    let stats = null;
    try {
      stats = fs.statSync(target);
    } catch {
      stats = null;
    }
    if (!stats || !stats.isDirectory()) {
      state.error = `Not a folder: ${shortenPath(target)}`;
      paint();
      return null;
    }
    return { path: target, created: false };
  };

  return new Promise((resolve) => {
    let settled = false;

    const cleanup = () => {
      stdin.removeListener('keypress', onKey);
      try {
        stdin.setRawMode(false);
      } catch {
        /* not a tty any more */
      }
      stdin.pause();
    };

    const finish = (value) => {
      if (settled) return;
      settled = true;
      erase();
      cleanup();
      resolve(value);
    };

    const onKey = (str, key = {}) => {
      if (key.ctrl && key.name === 'c') {
        finish(null);
        return;
      }

      if (state.editing) {
        if (isSubmit(key, str)) {
          const picked = commit(state.editing.value);
          if (picked) finish(picked);
          return;
        }
        if (key.name === 'escape') {
          state.editing = null;
          state.error = '';
          paint();
          return;
        }
        if (key.name === 'backspace') {
          state.editing.value = state.editing.value.slice(0, -1);
          state.editing.pristine = false;
          paint();
          return;
        }
        if (key.ctrl && key.name === 'u') {
          state.editing.value = '';
          state.editing.pristine = false;
          paint();
          return;
        }
        if (str && !key.ctrl && !key.meta && str >= ' ') {
          if (state.editing.pristine) state.editing.value = '';
          state.editing.pristine = false;
          state.editing.value += str;
          state.error = '';
          paint();
        }
        return;
      }

      const row = rows[state.index];
      switch (key.name) {
        case 'up':
        case 'k':
          move(-1);
          return;
        case 'down':
        case 'j':
          move(1);
          return;
        case 'left':
        case 'h':
          if (path.dirname(state.dir) !== state.dir) {
            state.dir = path.dirname(state.dir);
            state.index = 0;
            resetRows();
            paint();
          }
          return;
        case 'right':
        case 'l':
          if (row?.kind === 'dir') {
            state.dir = row.path;
            state.index = 0;
            resetRows();
            paint();
          }
          return;
        case 'return':
        case 'enter':
          if (row?.kind === 'up') {
            state.dir = path.dirname(state.dir);
            state.index = 0;
            resetRows();
            paint();
          } else if (row?.kind === 'dir') {
            state.dir = row.path;
            state.index = 0;
            resetRows();
            paint();
          } else if (row?.kind === 'here') {
            finish({ path: state.dir, created: false });
          } else if (row?.kind === 'new') {
            startEditing('new');
          } else if (row?.kind === 'type') {
            startEditing('type');
          }
          return;
        case 'escape':
          finish(null);
          return;
        default:
          if (str === 'q') finish(null);
          else if (str === '/') startEditing('type', '/', false);
          else if (str === 'n' && allowCreate) startEditing('new');
      }
    };

    if (!keypressReady) {
      readline.emitKeypressEvents(stdin);
      keypressReady = true;
    }
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on('keypress', onKey);

    resetRows();
    state.index = defaultIndex(rows, defaultRow);
    paint();
  });
}
