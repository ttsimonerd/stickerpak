/**
 * The guided wizard.
 *
 * Same engine as the commands, but it asks the questions instead of making you
 * remember flags: pick your media, pick a look, watch the quality ladder run,
 * then leave with a .stickerpak. Every step calls into cli.js, so the wizard
 * cannot drift away from the non-interactive behaviour — it is a front door,
 * not a second implementation.
 *
 * Prompts go to stderr, exactly like the rest of the status output, so stdout
 * stays free for --json and pipes.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { DEFAULTS, MEDIA_EXTENSIONS, VERSION, WHATSAPP } from './limits.js';
import { c, log, sym, humanBytes } from './ui.js';
import { loadPack, packExists, projectPaths, slugify } from './pack.js';
import { resolveTools } from './ffmpeg.js';
import { probeMedia } from './probe.js';
import { pickFolder, pickFiles } from './picker.js';

const BAR = '─'.repeat(54);

/** Past this many files, ask which ones instead of converting the lot. */
const PICK_FILES_OVER = 6;

/** Ctrl+C / Ctrl+D, or a stream that ended. Not an error worth a stack trace. */
const cancelError = () => Object.assign(new Error('cancelled'), { kind: 'cancel' });

const say = (msg = '') => process.stderr.write(`${msg}\n`);

// ------------------------------------------------------------- input helpers

/**
 * Drag-and-drop in a terminal hands us quotes and backslash-escaped spaces.
 * Split like a shell would, but keep Windows backslashes intact.
 */
export function splitPaths(raw) {
  const text = String(raw ?? '');
  const out = [];
  let cur = '';
  let started = false;
  let quote = null;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      started = true;
      continue;
    }
    if (ch === '\\' && i + 1 < text.length && /\s/.test(text[i + 1])) {
      cur += text[i + 1];
      started = true;
      i += 1;
      continue;
    }
    if (/\s/.test(ch)) {
      if (started) {
        out.push(cur);
        cur = '';
        started = false;
      }
      continue;
    }
    cur += ch;
    started = true;
  }
  if (started) out.push(cur);
  return out.map((s) => s.replace(/\\ /g, ' ')).filter((s) => s.trim() !== '');
}

export function resolveInputPath(raw) {
  let value = String(raw).trim().replace(/^['"]|['"]$/g, '');
  if (value === '~') value = os.homedir();
  else if (value.startsWith('~/') || value.startsWith('~\\')) value = path.join(os.homedir(), value.slice(2));
  return path.resolve(value);
}

class Prompter {
  constructor() {
    this.queue = [];
    this.waiters = [];
    this.closed = false;

    // Answers are queued rather than read through `question()` or the async
    // iterator: with a pipe Node reports EOF while a slow step (ffprobe,
    // ffmpeg) is running, and both of those discard answers that are already
    // buffered. A queue keeps every line, in order.
    if (process.stdin.isTTY) {
      this.attach();
    } else {
      // No TTY: parse chunks ourselves. readline can emit lines before a
      // listener is attached on file-backed stdin, which loses answers.
      let buffer = '';
      process.stdin.setEncoding('utf8');
      process.stdin.on('data', (chunk) => {
        buffer += chunk;
        let index;
        while ((index = buffer.indexOf('\n')) >= 0) {
          this.deliver(buffer.slice(0, index).replace(/\r$/, ''));
          buffer = buffer.slice(index + 1);
        }
      });
      process.stdin.on('end', () => {
        if (buffer) {
          this.deliver(buffer);
          buffer = '';
        }
        this.end();
      });
      process.stdin.resume();
    }
  }

  /** Readline setup, also used to rebuild it after an interactive component. */
  attach() {
    this.rl = readline.createInterface({
      input: process.stdin,
      output: process.stderr,
      terminal: true
    });
    this.rl.on('line', (line) => this.deliver(line));
    this.rl.on('close', () => {
      if (this.detaching) return;
      this.end();
    });
    this.rl.on('SIGINT', () => {
      say('');
      this.rl?.close();
    });
  }

  deliver(value) {
    const waiter = this.waiters.shift();
    if (waiter) waiter(value);
    else this.queue.push(value);
  }

  end() {
    this.closed = true;
    while (this.waiters.length) this.waiters.shift()(undefined);
  }

  line(prompt) {
    process.stderr.write(prompt);
    if (this.queue.length) return Promise.resolve(String(this.queue.shift()).trim());
    if (this.closed) return Promise.reject(cancelError());
    return new Promise((resolve, reject) => {
      this.waiters.push((value) => {
        if (value === undefined) reject(cancelError());
        else resolve(String(value).trim());
      });
    });
  }

  /**
   * Hand the terminal to an arrow-key component (the folder picker).
   *
   * Pausing the interface is not enough: readline keeps its stdin listener and
   * turns the picker's keystrokes into empty lines, which then answer the next
   * question. Closing it detaches stdin completely, and a fresh interface takes
   * over afterwards.
   */
  async interactive(fn) {
    if (!this.rl) return fn();
    this.detaching = true;
    try {
      this.rl.close();
    } catch {
      /* already gone */
    }
    this.rl = null;
    try {
      return await fn();
    } finally {
      this.detaching = false;
      this.attach();
    }
  }

  close() {
    if (!this.rl) {
      process.stdin.pause();
      return;
    }
    this.detaching = true;
    try {
      this.rl.close();
    } catch {
      /* already closed */
    }
  }
}

const question = (text, defaultValue) => {
  const hint = defaultValue === undefined || defaultValue === '' ? '' : ` ${c.grey(`[${defaultValue}]`)}`;
  return `${c.cyan('?')} ${text}${hint} `;
};

async function ask(p, text, { default: fallback } = {}) {
  const answer = await p.line(question(text, fallback));
  if (answer === '') return fallback === undefined ? '' : fallback;
  return answer;
}

async function askNumber(p, text, { default: fallback, min = 0, max = Number.MAX_SAFE_INTEGER, integer = true }) {
  for (;;) {
    const raw = await ask(p, text, { default: fallback });
    const n = Number(raw);
    const ok = Number.isFinite(n) && n >= min && n <= max && (!integer || Number.isInteger(n));
    if (ok) return n;
    log.warn(`Enter a number between ${min} and ${max === Number.MAX_SAFE_INTEGER ? '∞' : max}.`);
  }
}

async function confirm(p, text, defaultValue = true) {
  const raw = (await p.line(question(text, defaultValue ? 'Y/n' : 'y/N'))).toLowerCase();
  if (raw === '') return defaultValue;
  return raw === 'y' || raw === 'yes';
}

async function choose(p, text, options, { defaultIndex = 0 } = {}) {
  say(`\n${c.bold(text)}`);
  options.forEach((option, i) => {
    const marker = i === defaultIndex ? c.cyan('›') : ' ';
    const hint = option.hint ? `  ${c.grey(option.hint)}` : '';
    say(`  ${marker} ${c.bold(String(i + 1))}  ${option.label}${hint}`);
  });
  for (;;) {
    const raw = await p.line(`\n${c.cyan('?')} ${c.grey(`number [${defaultIndex + 1}]`)} `);
    if (raw === '') return options[defaultIndex].value;
    const n = Number(raw);
    if (Number.isInteger(n) && n >= 1 && n <= options.length) return options[n - 1].value;
    const byLabel = options.find((o) => o.label.toLowerCase().startsWith(raw.toLowerCase()));
    if (byLabel) return byLabel.value;
    log.warn(`Pick a number from 1 to ${options.length}.`);
  }
}

// ------------------------------------------------------------- presentation

function banner() {
  say('');
  say(`  ${c.bold('stickerpak')} ${c.grey(`v${VERSION}`)} ${c.grey('·')} ${c.bold('sticker pack wizard')}`);
  say(`  ${c.grey('WhatsApp stickers at full quality. Just answer the questions.')}`);
}

function stepHeader(index, total, title) {
  say('');
  say(`${c.grey(`step ${index}/${total}`)}  ${c.bold(title)}`);
  say(c.grey(BAR));
}

function packLine(dir, pack) {
  let bytes = 0;
  const paths = projectPaths(dir);
  for (const sticker of pack.stickers) {
    try {
      bytes += fs.statSync(path.join(paths.assets, sticker.file)).size;
    } catch {
      /* missing file; validate reports it */
    }
  }
  const kind =
    pack.mode === 'auto'
      ? 'no stickers yet'
      : pack.mode === 'animated'
        ? `${pack.stickers.length} animated sticker(s)`
        : `${pack.stickers.length} still sticker(s)`;
  const size = bytes ? ` · ${humanBytes(bytes)}` : '';
  return `  ${c.bold(pack.name)} ${c.grey(`· ${kind}${size}`)}`;
}

// ------------------------------------------------------------ media helpers

function walkMedia(dir, out) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkMedia(full, out);
    else if (MEDIA_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) out.push(full);
  }
}

function collectMedia(inputs) {
  const found = [];
  for (const input of inputs) {
    const resolved = resolveInputPath(input);
    if (!fs.existsSync(resolved)) throw new Error(`Not found: ${resolved}`);
    if (fs.statSync(resolved).isDirectory()) walkMedia(resolved, found);
    else if (MEDIA_EXTENSIONS.has(path.extname(resolved).toLowerCase())) found.push(resolved);
  }
  return [...new Set(found)].sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
}

const findPacks = (root, depth = 3) => {
  const skip = new Set(['node_modules', '.git', 'android', 'dist', 'build', '.gradle', '.idea', 'assets']);
  const found = [];
  const walk = (dir, level) => {
    if (found.length >= 25) return;
    if (fs.existsSync(path.join(dir, 'pack.json'))) {
      found.push(dir);
      return;
    }
    if (level >= depth) return;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || skip.has(entry.name)) continue;
      walk(path.join(dir, entry.name), level + 1);
    }
  };
  walk(root, 0);
  return found;
};

/** Files → what they actually are, so the wizard can warn before converting. */
async function inspectInputs(files, tools) {
  const rows = [];
  for (const file of files) {
    try {
      rows.push({ file, info: await probeMedia(file, tools) });
    } catch (err) {
      rows.push({ file, error: err.message.split('\n')[0] });
    }
  }
  return rows;
}

function describeRows(rows) {
  const animated = rows.filter((r) => r.info?.animated).length;
  const still = rows.filter((r) => r.info && !r.info.animated).length;
  const broken = rows.filter((r) => r.error);
  const parts = [];
  if (animated) parts.push(`${animated} animation${animated === 1 ? '' : 's'}`);
  if (still) parts.push(`${still} still image${still === 1 ? '' : 's'}`);
  say(`  ${c.grey(parts.join(' · ') || 'nothing usable')}`);
  for (const bad of broken) {
    log.warn(`${path.basename(bad.file)}: ${bad.error}`);
  }
  return { animated, still, broken };
}

/**
 * Ask for media until something usable is given. Returns probed rows.
 * `existing` is the current sticker count, so the 30-sticker ceiling is caught
 * before a long conversion run.
 */
async function askForMedia(p, tools, { existing = 0 } = {}) {
  for (;;) {
    const raw = await ask(
      p,
      'Drop in videos, GIFs or images (folder ok, "b" browse, "p" pick files; Enter to go back)'
    );
    if (!raw) return null;

    let files;
    try {
      if (raw === 'b' || raw === 'browse') {
        const picked = await p.interactive(() =>
          pickFolder({
            title: 'Which folder has your media?',
            selectLabel: 'Use everything in this folder'
          })
        );
        if (!picked) continue;
        files = collectMedia([picked.path]);
      } else {
        files = collectMedia(splitPaths(raw));
      }
    } catch (err) {
      log.warn(err.message);
      continue;
    }
    if (!files.length) {
      log.warn('No supported media there. Try: mp4, mov, webm, mkv, gif, apng, webp, png, jpg.');
      continue;
    }

    // A folder of clips is rarely meant all at once, so let the user untick the
    // ones they do not want. Piped runs skip this: there is nobody to tick.
    if (process.stdin.isTTY && (files.length > PICK_FILES_OVER || raw === 'p')) {
      const picked = await p.interactive(() =>
        pickFiles({
          title: 'Which files should become stickers?',
          files: files.map((file) => {
            let bytes = 0;
            try {
              bytes = fs.statSync(file).size;
            } catch {
              /* gone since the scan; conversion will report it */
            }
            return { path: file, bytes };
          })
        })
      );
      if (!picked) continue;
      files = picked.map((file) => file.path);
    }

    if (existing + files.length > WHATSAPP.maxStickers) {
      log.warn(
        `That is ${files.length} file(s), but a pack holds at most ${WHATSAPP.maxStickers} and ` +
          `this one already has ${existing}. Pick fewer.`
      );
      continue;
    }

    say('');
    const rows = await inspectInputs(files, tools);
    describeRows(rows);
    if (!rows.some((r) => r.info)) {
      log.warn('None of those could be read. Try another file.');
      continue;
    }
    return rows.filter((r) => r.info);
  }
}

/**
 * A pack is all-animated or all-static. Detect the intent, then offer to drop
 * the files that do not belong instead of failing halfway through.
 */
async function reconcileMode(p, rows, mode) {
  const effective = mode === 'auto' ? (rows.some((r) => r.info.animated) ? 'animated' : 'static') : mode;
  const mismatch =
    effective === 'animated'
      ? rows.filter((r) => !r.info.animated)
      : rows.filter((r) => r.info.animated);
  if (!mismatch.length) return { mode: effective, rows };

  const what = effective === 'animated' ? 'still images' : 'animations';
  log.warn(`WhatsApp packs cannot mix animated and still stickers — this one is ${effective}.`);
  for (const row of mismatch) say(`    ${c.grey(path.basename(row.file))}`);
  const choice = await choose(p, `What should happen to these ${mismatch.length} ${what}?`, [
    { value: 'drop', label: `Skip them and keep the rest`, hint: 'recommended' },
    { value: 'cancel', label: 'Go back and pick different media' }
  ]);
  if (choice === 'cancel') return null;
  return { mode: effective, rows: rows.filter((r) => !mismatch.includes(r)) };
}

async function askEmojis(p, { default: fallback = '' } = {}) {
  for (;;) {
    const raw = await ask(p, 'Emoji tags, so people can find them (e.g. 😹,🐱 — Enter to skip)', {
      default: fallback
    });
    const tags = raw
      .split(/[,\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (tags.length <= WHATSAPP.maxEmojis) return tags.join(',');
    log.warn(`WhatsApp allows at most ${WHATSAPP.maxEmojis} emoji per sticker — give me ${WHATSAPP.maxEmojis} or fewer.`);
  }
}

// ------------------------------------------------------------------- flows

/**
 * The project folder: browse it when we have a terminal, ask for a path when we
 * do not. The picker starts on "new folder" because a fresh pack almost always
 * gets its own directory.
 */
async function askForPackFolder(p, name) {
  const suggestion = `./${slugify(name)}`;
  if (process.stdin.isTTY && process.stderr.isTTY) {
    const picked = await p.interactive(() =>
      pickFolder({
        title: 'Where should the pack live?',
        allowCreate: true,
        newFolderName: slugify(name),
        defaultRow: 'new'
      })
    );
    if (picked) return resolveInputPath(picked.path);
  }
  return resolveInputPath(await ask(p, 'Project folder', { default: suggestion }));
}

async function startNewPack(p, cli, tools, state) {
  stepHeader(1, 5, 'The basics');
  const fallbackName = path.basename(process.cwd()).replace(/[-_]+/g, ' ').trim() || 'My Sticker Pack';
  let name = (await ask(p, 'Pack name, as it appears in WhatsApp', { default: fallbackName })).slice(
    0,
    WHATSAPP.maxNameLength
  );
  let author = await ask(p, 'Your name or handle (the publisher)', { default: 'Unknown' });
  const dir = await askForPackFolder(p, name);

  let pack = null;
  if (packExists(dir)) {
    say('');
    const pack2 = loadPack(dir);
    log.warn(`${dir} already holds "${pack2.name}" (${pack2.stickers.length} sticker(s)).`);
    const resume = await choose(p, 'Use that pack?', [
      { value: 'continue', label: 'Yes — keep its stickers and add to it' },
      { value: 'cancel', label: 'No — go back to the menu' }
    ]);
    if (resume === 'cancel') return;
    pack = pack2;
    name = pack2.name;
    author = pack2.publisher;
  }

  stepHeader(2, 5, 'Animated or still?');
  const type = pack
    ? pack.mode
    : await choose(
        p,
        'What kind of stickers?',
        [
          { value: 'auto', label: 'Work it out from my files', hint: 'recommended' },
          { value: 'animated', label: 'Animated only (video, GIF)' },
          { value: 'static', label: 'Stills only (PNG, JPG)' }
        ],
        { defaultIndex: 0 }
      );

  stepHeader(3, 5, 'Your media');
  say(c.grey('  Every sticker is scaled to 512x512 with one high-quality pass.'));
  let rows = await askForMedia(p, tools, { existing: pack ? pack.stickers.length : 0 });
  if (!rows) return;
  const reconciled = await reconcileMode(p, rows, type);
  if (!reconciled) return;
  rows = reconciled.rows;
  const mode = reconciled.mode;

  if (pack && pack.stickers.length) {
    const conflicts = pack.mode !== 'auto' && pack.mode !== mode;
    if (conflicts) {
      log.warn(
        `This pack is ${pack.mode} but these files are ${mode}. ` +
          `Add matching media, or start a new pack for these.`
      );
      return;
    }
  }
  if (!rows.length) {
    log.warn('Nothing left to convert — every file was skipped.');
    return;
  }

  stepHeader(4, 5, 'How they should look');
  const fit = await choose(
    p,
    'Fit the square how?',
    [
      { value: 'contain', label: 'Keep the whole frame, transparent padding', hint: 'recommended' },
      { value: 'cover', label: 'Crop to fill the square, no padding' }
    ],
    { defaultIndex: state.fit === 'cover' ? 1 : 0 }
  );
  const duration = await askNumber(
    p,
    `Longest clip to keep, in seconds (WhatsApp maximum is ${WHATSAPP.maxDurationMs / 1000})`,
    { default: state.duration ?? DEFAULTS.maxDurationSeconds, min: 0.2, max: WHATSAPP.maxDurationMs / 1000, integer: false }
  );
  const emojis = await askEmojis(p, { default: state.emojis ?? '' });

  stepHeader(5, 5, 'Ready to convert');
  say(`  ${c.grey('pack')}       ${name}`);
  say(`  ${c.grey('folder')}     ${dir}`);
  say(`  ${c.grey('publisher')}  ${author}`);
  say(`  ${c.grey('stickers')}   ${rows.length} file(s), ${mode}`);
  say(`  ${c.grey('fit')}        ${fit === 'contain' ? 'whole frame, transparent padding' : 'crop to fill'}`);
  say(`  ${c.grey('length')}     up to ${duration}s each`);
  say(`  ${c.grey('emojis')}     ${emojis || c.grey('none')}`);
  if (mode === 'animated') {
    say(c.grey('  The encoder tries lossless first, then the highest quality that fits 500 KB.'));
  }

  say('');
  if (!(await confirm(p, 'Start converting?', true))) {
    log.info(c.grey('  Nothing converted.'));
    return;
  }

  if (!pack) {
    // Lock the mode we just worked out: an auto pack would hit the same
    // mixing question on every later "add", which is exactly the sort of
    // decision the wizard should have already made for the user.
    await cli.cmdNew([dir], {
      name,
      author,
      animated: mode === 'animated',
      static: mode === 'static',
      hints: false
    });
  }

  state.fit = fit;
  state.duration = duration;
  state.emojis = emojis;

  say('');
  try {
    await cli.cmdAdd([dir, ...rows.map((r) => r.file)], {
      emojis: emojis ? [emojis] : [],
      fit,
      duration: String(duration),
      hints: false
    });
  } catch (err) {
    log.fail(err.message);
    if (err.kind !== 'usage') return;
  }

  const after = loadPack(dir);
  if (after.stickers.length) await packMenu(p, cli, dir, state);
}

async function addStickers(p, cli, dir, state) {
  const pack = loadPack(dir);
  const tools = resolveTools({});
  const rows = await askForMedia(p, tools, { existing: pack.stickers.length });
  if (!rows) return;
  const reconciled = await reconcileMode(p, rows, pack.mode);
  if (!reconciled) return;

  const emojis = await askEmojis(p, { default: state.emojis ?? '' });
  state.emojis = emojis;

  say('');
  try {
    await cli.cmdAdd([dir, ...reconciled.rows.map((r) => r.file)], {
      emojis: emojis ? [emojis] : [],
      fit: state.fit,
      duration: String(state.duration),
      hints: false
    });
  } catch (err) {
    log.fail(err.message);
  }
}

async function removeSticker(p, cli, dir) {
  const pack = loadPack(dir);
  if (!pack.stickers.length) {
    log.warn('There are no stickers to remove.');
    return;
  }
  const raw = await ask(p, `Which sticker number(s) to remove? (1-${pack.stickers.length})`);
  const numbers = raw
    .split(/[,\s]+/)
    .map((n) => Number(n))
    .filter((n) => Number.isInteger(n) && n >= 1 && n <= pack.stickers.length);
  if (!numbers.length) {
    log.warn('No valid numbers given; nothing removed.');
    return;
  }
  if (!(await confirm(p, `Remove ${numbers.join(', ')}?`, false))) return;
  await cli.cmdRemove([dir, ...numbers.map(String)], {});
}

async function packMenu(p, cli, dir, state) {
  for (;;) {
    const pack = loadPack(dir);
    const count = pack.stickers.length;
    const ready = count >= WHATSAPP.minStickers;

    say('');
    say(packLine(dir, pack));
    const action = await choose(
      p,
      'What next?',
      [
        { value: 'add', label: 'Add more stickers' },
        {
          value: 'build',
          label: ready ? 'Build the .stickerpak' : `Build the .stickerpak (needs ${WHATSAPP.minStickers - count} more)`,
          hint: ready ? 'ready to install' : undefined
        },
        { value: 'details', label: 'Show sticker details' },
        { value: 'preview', label: 'Preview on WhatsApp backgrounds' },
        { value: 'check', label: "Check against WhatsApp's rules" },
        { value: 'remove', label: 'Remove a sticker' },
        { value: 'done', label: 'Done' }
      ],
      { defaultIndex: ready ? 1 : 0 }
    );

    if (action === 'done') return;
    if (action === 'add') {
      await addStickers(p, cli, dir, state);
      continue;
    }
    if (action === 'details') {
      await cli.cmdList([dir], {});
      continue;
    }
    if (action === 'remove') {
      await removeSticker(p, cli, dir);
      continue;
    }
    if (action === 'check') {
      await cli.cmdValidate([dir], {});
      continue;
    }
    if (action === 'preview') {
      const open = await confirm(p, 'Open it in your browser too?', true);
      await cli.cmdPreview([dir], { open });
      continue;
    }
    if (action === 'build') {
      if (!ready) {
        log.warn(
          `WhatsApp needs at least ${WHATSAPP.minStickers} stickers per pack — ` +
            `${WHATSAPP.minStickers - count} more to go.`
        );
        continue;
      }
      const withPreview = await confirm(p, 'Also write an HTML preview?', true);
      say('');
      const result = await cli.cmdBuild([dir], { preview: withPreview });
      if (result?.exitCode) {
        log.warn('Not built. Fix the issues above, then build again.');
        continue;
      }
      const again = await choose(p, 'Done with this pack?', [
        { value: 'exit', label: 'Yes, back to the main menu' },
        { value: 'stay', label: 'No, keep working on it' }
      ]);
      if (again === 'exit') return;
    }
  }
}

async function pickPack(p, packs) {
  if (!packs.length) {
    log.info(`\n  ${c.yellow(sym.warn)} No sticker packs in this folder yet.`);
    const create = await confirm(p, 'Create one now?', true);
    return create ? null : undefined;
  }
  if (packs.length === 1) return packs[0];
  return choose(
    p,
    'Which pack?',
    packs.map((dir) => ({ value: dir, label: loadPack(dir).name, hint: path.relative(process.cwd(), dir) || '.' }))
  );
}

// -------------------------------------------------------------------- entry

export async function runWizard({ dir: startDir } = {}) {
  const cli = await import('./cli.js');
  const state = { fit: DEFAULTS.fit, duration: DEFAULTS.maxDurationSeconds, emojis: '' };
  const p = new Prompter();

  try {
    banner();

    let tools;
    try {
      tools = resolveTools({});
    } catch (err) {
      log.fail(err.message.split('\n')[0]);
      log.info(`\n  ${c.grey('Run this once everything is installed:')} ${c.cyan('stickerpak doctor')}`);
      return { exitCode: 1 };
    }

    if (startDir) {
      const dir = path.resolve(startDir);
      if (!packExists(dir)) throw Object.assign(new Error(`No sticker pack at ${dir}`), { kind: 'usage' });
      say(`\n  ${c.grey('Opening')} ${c.bold(loadPack(dir).name)}`);
      await packMenu(p, cli, dir, state);
      return { exitCode: 0 };
    }

    for (;;) {
      const here = findPacks(process.cwd());
      const action = await choose(
        p,
        'What do you want to do?',
        [
          { value: 'new', label: 'Create a new sticker pack', hint: 'guided, step by step' },
          {
            value: 'open',
            label: 'Work on an existing pack',
            hint: here.length ? `${here.length} found here` : 'none found here'
          },
          { value: 'check', label: 'Check that ffmpeg is ready' },
          { value: 'quit', label: 'Quit' }
        ],
        { defaultIndex: 0 }
      );

      if (action === 'quit') {
        say(`\n  ${c.grey('Bye.')}\n`);
        return { exitCode: 0 };
      }
      if (action === 'check') {
        say('');
        await cli.cmdDoctor({});
        continue;
      }
      if (action === 'new') {
        await startNewPack(p, cli, tools, state);
        continue;
      }
      if (action === 'open') {
        const dir = await pickPack(p, here);
        if (dir === undefined) continue;
        if (dir === null) {
          await startNewPack(p, cli, tools, state);
          continue;
        }
        const pack = loadPack(dir);
        say(`\n  ${c.grey('Opening')} ${c.bold(pack.name)}`);
        await packMenu(p, cli, dir, state);
      }
    }
  } catch (err) {
    if (err.kind === 'cancel') {
      say(`\n${c.grey('Cancelled.')}\n`);
      return { exitCode: 130 };
    }
    throw err;
  } finally {
    p.close();
  }
}
