import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { resolveTools, capabilities } from './ffmpeg.js';
import { probeMedia } from './probe.js';
import { encodeSticker, chooseTargetFps } from './convert.js';
import { parseWebp } from './webp.js';
import { WHATSAPP, DEFAULTS, MEDIA_EXTENSIONS, parseSize, VERSION } from './limits.js';
import { log, c, sym, humanBytes, humanDuration, table, setColor, pad, createProgress } from './ui.js';
import { createPack, loadPack, packExists, savePack, addSticker, removeStickers, projectPaths } from './pack.js';
import {
  buildContents,
  stagePack,
  writeArchive,
  syncImageDataVersion
} from './export.js';
import { validatePack, printValidation } from './validate.js';
import { writePreview } from './preview.js';
import { readZip } from './zip.js';
import { run } from './proc.js';
import { makeTray } from './tray.js';

const usageError = (message) => Object.assign(new Error(message), { kind: 'usage' });

const GLOBAL_OPTIONS = {
  json: { type: 'boolean' },
  'no-color': { type: 'boolean' },
  color: { type: 'boolean' },
  quiet: { type: 'boolean', short: 'q' },
  verbose: { type: 'boolean' },
  ffmpeg: { type: 'string' },
  ffprobe: { type: 'string' },
  help: { type: 'boolean', short: 'h' }
};

// ---------------------------------------------------------------- utilities

function expandInputs(inputs) {
  const out = [];
  const pushIfMedia = (file) => {
    if (MEDIA_EXTENSIONS.has(path.extname(file).toLowerCase())) out.push(file);
  };
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else pushIfMedia(full);
    }
  };
  for (const input of inputs) {
    const resolved = path.resolve(input);
    if (!fs.existsSync(resolved)) throw usageError(`Input not found: ${input}`);
    if (fs.statSync(resolved).isDirectory()) walk(resolved);
    else pushIfMedia(resolved);
  }
  return out.sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
}

function collectEmojis(raw = []) {
  const list = [];
  for (const item of raw) {
    for (const piece of String(item).split(/[,\s]+/)) {
      const emoji = piece.trim();
      if (emoji && !list.includes(emoji)) list.push(emoji);
    }
  }
  return list;
}

function resolveFps(value) {
  if (value === undefined) return DEFAULTS.fps;
  if (value === 'auto') return DEFAULTS.fps;
  if (value === 'keep') return 'keep';
  const n = Number(value);
  if (!Number.isFinite(n) || n < 1 || n > 50) {
    throw usageError(`--fps must be a number between 1 and 50, "auto" or "keep" (got "${value}").`);
  }
  return Math.round(n);
}

function resolveFit(value) {
  const fit = value || DEFAULTS.fit;
  if (fit !== 'contain' && fit !== 'cover') {
    throw usageError('--fit must be "contain" (pad transparent) or "cover" (crop to fill).');
  }
  return fit;
}

function printAttempt(attempt, budget) {
  const label = attempt.mode === 'lossless' ? 'lossless' : `q${attempt.quality}`;
  const fps = attempt.fps === 'keep' ? 'native' : `${attempt.fps}fps`;
  const size = pad(humanBytes(attempt.bytes).padStart(9), 11);
  const verdict = attempt.bytes <= budget ? c.green(`${sym.ok} fits`) : c.grey('over');
  log.detail(`${pad(label, 10)}${c.grey(fps.padEnd(9))}${size}${verdict}`);
}

/** Compact form of the same attempt, for the live progress line. */
function attemptLabel(attempt, budget) {
  const label = attempt.mode === 'lossless' ? 'lossless' : `q${attempt.quality}`;
  const fps = attempt.fps === 'keep' ? 'native' : `${attempt.fps}fps`;
  const fits = attempt.bytes <= budget ? `${sym.ok}` : '';
  return `${label} ${fps} ${humanBytes(attempt.bytes)}${fits ? ` ${fits}` : ''}`;
}

function readProjectFiles(dir, pack) {
  const paths = projectPaths(dir);
  const files = new Map();
  const trayPath = path.join(paths.assets, 'tray.png');
  if (fs.existsSync(trayPath)) files.set(`${pack.identifier}/tray.png`, fs.readFileSync(trayPath));
  for (const sticker of pack.stickers) {
    const file = path.join(paths.assets, sticker.file);
    if (fs.existsSync(file)) files.set(`${pack.identifier}/${sticker.file}`, fs.readFileSync(file));
  }
  return files;
}

async function ensureTray(dir, pack, tools, { trayFile } = {}) {
  const paths = projectPaths(dir);
  if (trayFile) {
    await makeTray({ source: path.resolve(trayFile), outFile: paths.tray, tools });
    pack.tray = 'assets/tray.png';
    savePack(dir, pack);
    return 'custom';
  }
  if (fs.existsSync(paths.tray) && fs.statSync(paths.tray).size > 0) {
    pack.tray = 'assets/tray.png';
    return 'existing';
  }
  const candidates = [];
  for (const sticker of pack.stickers) {
    if (sticker.poster && fs.existsSync(path.join(paths.assets, sticker.poster))) {
      candidates.push(path.join(paths.assets, sticker.poster));
    }
  }
  for (const sticker of pack.stickers) {
    if (sticker.sourcePath && fs.existsSync(sticker.sourcePath)) candidates.push(sticker.sourcePath);
  }
  for (const sticker of pack.stickers) candidates.push(path.join(paths.assets, sticker.file));

  for (const source of candidates) {
    try {
      await makeTray({ source, outFile: paths.tray, tools });
      pack.tray = 'assets/tray.png';
      savePack(dir, pack);
      return 'generated';
    } catch {
      /* try the next candidate */
    }
  }
  throw new Error(
    'Could not generate a tray icon from the stickers.\n' +
      '  Provide one explicitly: stickerpak build <dir> --tray icon.png (it is resized to 96x96).'
  );
}

// ----------------------------------------------------------------- commands

export async function cmdNew(positionals, values) {
  const dir = positionals[0];
  if (!dir) throw usageError('Usage: stickerpak new <folder> --name "My Pack" --author "Your Name"');
  if (values.static && values.animated) throw usageError('Pick either --static or --animated, not both.');

  const name = values.name || path.basename(path.resolve(dir));
  const pack = createPack(dir, {
    name,
    publisher: values.author || values.publisher || 'Unknown',
    animated: values.static ? false : values.animated ? true : null
  });
  if (values.email) pack.publisherEmail = values.email;
  if (values.website) pack.publisherWebsite = values.website;
  savePack(dir, pack);

  if (values.json) {
    process.stdout.write(`${JSON.stringify({ ok: true, dir: projectPaths(dir).root, pack }, null, 2)}\n`);
    return;
  }
  log.ok(`Created pack project ${c.bold(projectPaths(dir).root)}`);
  log.label('identifier', pack.identifier);
  log.label('mode', pack.mode === 'auto' ? 'auto (locks on first add)' : pack.mode);
  log.label('limits', `512x512 · ${humanBytes(WHATSAPP.animatedMaxBytes)} animated · 10s max`);
  if (values.hints !== false) {
    log.info('');
    log.info(`  Next: ${c.cyan(`stickerpak add ${dir} clip.mp4`)}`);
  }
}

export async function cmdAdd(positionals, values) {
  const [dir, ...inputs] = positionals;
  if (!dir || inputs.length === 0) {
    throw usageError('Usage: stickerpak add <pack-folder> <file-or-folder...> [--emojis 😀,😁]');
  }

  const pack = loadPack(dir);
  const tools = resolveTools(values);
  const caps = await capabilities(tools);
  if (!caps.hasWebpEncoder) {
    throw new Error('This ffmpeg build has no WebP encoder (libwebp). Install ffmpeg with libwebp support.');
  }

  const files = expandInputs(inputs);
  if (!files.length) {
    throw usageError('No supported media files found. Supported: mp4, mov, webm, mkv, gif, apng, webp, png, jpg.');
  }
  if (pack.stickers.length + files.length > WHATSAPP.maxStickers) {
    throw usageError(
      `This pack already has ${pack.stickers.length} sticker(s); adding ${files.length} would exceed ` +
        `WhatsApp's ${WHATSAPP.maxStickers}-sticker limit.`
    );
  }

  const fpsTargetValue = resolveFps(values.fps);
  const fit = resolveFit(values.fit);
  const requestedDuration = values.duration !== undefined ? Number(values.duration) : DEFAULTS.maxDurationSeconds;
  if (!Number.isFinite(requestedDuration) || requestedDuration <= 0) {
    throw usageError('--duration must be a positive number of seconds.');
  }
  const start = values.start !== undefined ? Number(values.start) : 0;
  if (!Number.isFinite(start) || start < 0) throw usageError('--start must be a non-negative number of seconds.');
  const speed = values.speed !== undefined ? Number(values.speed) : 1;
  if (!Number.isFinite(speed) || speed <= 0) throw usageError('--speed must be greater than 0.');

  const forcedQuality = values.quality !== undefined ? Number(values.quality) : null;
  if (forcedQuality !== null && (!Number.isFinite(forcedQuality) || forcedQuality < 1 || forcedQuality > 100)) {
    throw usageError('--quality must be between 1 and 100.');
  }

  const emojis = collectEmojis(values.emojis);
  if (emojis.length > WHATSAPP.maxEmojis) {
    log.warn(`WhatsApp allows at most ${WHATSAPP.maxEmojis} emoji per sticker; using the first ${WHATSAPP.maxEmojis}.`);
  }
  const stickerEmojis = emojis.slice(0, WHATSAPP.maxEmojis);

  // Probe everything first: a pack must be all-animated or all-static, and we
  // refuse to convert half a batch before discovering the conflict.
  const probed = [];
  for (const file of files) {
    try {
      const info = await probeMedia(file, tools);
      probed.push({ file, info });
    } catch (err) {
      throw new Error(`${file}: ${err.message}`);
    }
  }

  const anyAnimated = probed.some((p) => p.info.animated);
  let mode = pack.mode;
  if (mode === 'auto') mode = anyAnimated ? 'animated' : 'static';

  if (mode === 'animated') {
    const stills = probed.filter((p) => !p.info.animated);
    if (stills.length) {
      throw usageError(
        `WhatsApp packs cannot mix static and animated stickers, and this pack is animated:\n` +
          `  ${stills.map((s) => path.basename(s.file)).join(', ')}\n` +
          `  Remove the stills, or start a separate pack for them.`
      );
    }
  }
  pack.mode = mode;

  const results = [];
  const paths = projectPaths(dir);
  // Live status line, terminals only: pipes and --json keep today's output.
  const progress =
    process.stderr.isTTY && !values.quiet && !values.json ? createProgress({ total: probed.length }) : null;

  for (const { file, info } of probed) {
    const animated = mode === 'animated';
    const targetFps = chooseTargetFps(info, fpsTargetValue);
    const budgetBytes = parseSize(values.budget, animated ? WHATSAPP.animatedMaxBytes : WHATSAPP.staticMaxBytes);
    const sourceSeconds = info.durationMs / 1000;
    const trimSec = animated ? Math.min(sourceSeconds, requestedDuration) : null;

    progress?.clear();
    log.info('');
    log.step(
      `${c.bold(path.basename(file))}  ${c.grey(
        `${info.width}x${info.height} · ${humanDuration(info.durationMs)} · ${info.fps || '?'}fps · ${info.codec} · ${humanBytes(info.bytes)}`
      )}`
    );
    if (animated && requestedDuration > WHATSAPP.maxDurationMs / 1000) {
      log.warn(
        `--duration ${requestedDuration}s exceeds WhatsApp's 10s limit; the pack will fail validation.`
      );
    } else if (animated && sourceSeconds > requestedDuration + 0.05) {
      if (values.duration !== undefined) {
        log.info(c.grey(`  Using the first ${requestedDuration}s of ${humanDuration(info.durationMs)}.`));
      } else {
        log.warn(
          `Trimmed to ${requestedDuration}s — WhatsApp animations may not exceed 10s (--duration changes the window).`
        );
      }
    }

    const stem = String(pack.stickers.length + 1).padStart(2, '0');
    const outFile = path.join(paths.assets, `${stem}.webp`);
    const posterFile = path.join(paths.assets, `${stem}.poster.png`);
    progress?.begin(path.basename(file));
    let report;
    try {
      report = await encodeSticker({
        input: file,
        info,
        outFile,
        tools,
        opts: {
          animated,
          fit,
          fpsTarget: targetFps,
          trimSec,
          start,
          speed,
          loop: values.loop !== undefined ? Number(values.loop) : DEFAULTS.loop,
          budgetBytes,
          allowLossless: !values['no-lossless'],
          forcedQuality,
          compressionLevel: DEFAULTS.compressionLevel,
          preset: values.preset,
          posterFile
        },
        onAttempt: values.quiet
          ? undefined
          : progress
            ? (attempt, budget) => progress.status(attemptLabel(attempt, budget))
            : printAttempt,
        onProgress: progress ? ({ fraction }) => progress.fraction(fraction) : undefined
      });
    } catch (err) {
      progress?.finish();
      throw err;
    }
    progress?.complete();

    if (report.width !== WHATSAPP.stickerSize || report.height !== WHATSAPP.stickerSize) {
      progress?.finish();
      throw new Error(
        `Encoder produced ${report.width}x${report.height}; expected exactly ` +
          `${WHATSAPP.stickerSize}x${WHATSAPP.stickerSize}. This is an ffmpeg bug — please report it.`
      );
    }
    if (report.overBudget && !values.force) {
      progress?.finish();
      log.fail(
        `Even the smallest encoding is ${humanBytes(report.bytes)} for a ${humanBytes(budgetBytes)} budget. ` +
          `Shorten it with --duration, or --force to keep it anyway (WhatsApp will reject it).`
      );
      fs.rmSync(outFile, { force: true });
      throw usageError('Sticker exceeds the WhatsApp size limit. See the suggestions above.');
    }

    const record = {
      file: `${stem}.webp`,
      poster: fs.existsSync(posterFile) ? `${stem}.poster.png` : null,
      emojis: stickerEmojis,
      accessibilityText: values.accessibility || '',
      source: path.basename(file),
      sourcePath: path.resolve(file),
      encoding: {
        mode: report.mode,
        quality: report.quality,
        fps: report.fps,
        frames: report.frames,
        durationMs: report.durationMs,
        bytes: report.bytes,
        budget: report.budget,
        lossless: report.lossless,
        reducedFps: report.reducedFps,
        policy: report.policy
      },
      addedAt: new Date().toISOString()
    };
    addSticker(dir, pack, record);
    results.push({ record, report });

    const badge = report.lossless ? c.green('lossless') : c.cyan(`q${report.quality}`);
    const notes = [];
    if (report.reducedFps) notes.push(c.yellow('frame rate reduced to keep quality'));
    if (report.policy === 'best-effort') notes.push(c.red('over budget'));
    const timing = animated
      ? `${report.fps === 'keep' ? 'native fps' : `${report.fps} fps`}  ·  ${report.frames} frames  ·  ${humanDuration(report.durationMs)}`
      : 'still';
    log.ok(
      `${c.bold(record.file)}  ${badge}  ${humanBytes(report.bytes)} / ${humanBytes(report.budget)}  ·  ` +
        `${timing}` +
        (notes.length ? `  ${c.grey('(')}${notes.join(', ')}${c.grey(')')}` : '')
    );
    if (report.lossless) {
      log.detail(c.green('bit-exact: every pixel of the source survived, no lossy WebP pass'));
    }
  }

  progress?.finish();

  if (!pack.tray) {
    try {
      const trayReport = await ensureTray(dir, pack, tools);
      if (trayReport === 'generated') log.info(`\n${c.green(sym.ok)} Tray icon generated (96x96, ${humanBytes(fs.statSync(projectPaths(dir).tray).size)}).`);
    } catch (err) {
      log.warn(err.message);
    }
  }
  savePack(dir, pack);

  if (values.json) {
    process.stdout.write(
      `${JSON.stringify(
        {
          ok: true,
          added: results.map((r) => ({ ...r.record, policy: r.report.policy })),
          stickerCount: pack.stickers.length
        },
        null,
        2
      )}\n`
    );
    return;
  }

  const missing = WHATSAPP.minStickers - pack.stickers.length;
  log.info('');
  log.ok(`${pack.stickers.length} sticker(s) in the pack.`);
  if (missing > 0) {
    log.info(`  ${c.yellow(sym.warn)} WhatsApp requires at least ${WHATSAPP.minStickers}; add ${missing} more.`);
  }
  if (values.hints !== false) log.info(`  Next: ${c.cyan(`stickerpak build ${dir}`)}`);
}

export async function cmdList(positionals, values) {
  const dir = positionals[0];
  if (!dir) throw usageError('Usage: stickerpak list <pack-folder>');
  const pack = loadPack(dir);
  const paths = projectPaths(dir);

  if (values.json) {
    process.stdout.write(`${JSON.stringify(pack, null, 2)}\n`);
    return;
  }

  log.header(pack.name, `(${pack.identifier})`);
  log.label('publisher', pack.publisher);
  log.label('mode', pack.mode);
  log.label('stickers', `${pack.stickers.length} / ${WHATSAPP.maxStickers}`);
  log.label('tray', pack.tray ? pack.tray : c.yellow('not generated yet'));
  log.info('');

  if (!pack.stickers.length) {
    log.info(c.grey('  No stickers yet.'));
    return;
  }

  const rows = pack.stickers.map((sticker, i) => {
    let meta = null;
    try {
      meta = parseWebp(fs.readFileSync(path.join(paths.assets, sticker.file)));
    } catch {
      /* handled by validate */
    }
    const enc = sticker.encoding || {};
    const len = meta ? humanDuration(meta.durationMs) : '—';
    return [
      String(i + 1),
      sticker.file,
      meta ? humanBytes(meta.bytes) : c.red('missing'),
      meta?.animated ? len : 'still',
      meta?.animated ? String(meta.frameCount) : '1',
      enc.lossless ? 'lossless' : enc.quality != null ? `q${enc.quality}` : '—',
      enc.fps === 'keep' ? 'native' : String(enc.fps ?? '—'),
      (sticker.emojis || []).join(' ') || c.grey('—')
    ];
  });

  log.info(
    table(['#', 'file', 'size', 'length', 'frames', 'quality', 'fps', 'emojis'], rows)
      .split('\n')
      .map((line) => `  ${line}`)
      .join('\n')
  );
}

export async function cmdRemove(positionals, values) {
  const [dir, ...indices] = positionals;
  if (!dir) throw usageError('Usage: stickerpak remove <pack-folder> <number...> | --all');
  const pack = loadPack(dir);
  const paths = projectPaths(dir);

  if (values.all) {
    for (const sticker of pack.stickers) {
      fs.rmSync(path.join(paths.assets, sticker.file), { force: true });
      if (sticker.poster) fs.rmSync(path.join(paths.assets, sticker.poster), { force: true });
    }
    pack.stickers = [];
    pack.mode = 'auto';
    pack.tray = null;
    fs.rmSync(paths.tray, { force: true });
    savePack(dir, pack);
    log.ok('Removed every sticker.');
    return;
  }

  if (!indices.length) throw usageError('Give one or more sticker numbers (see "stickerpak list <folder>").');
  const numbers = indices.map((n) => Number(n));
  if (numbers.some((n) => !Number.isInteger(n) || n < 1 || n > pack.stickers.length)) {
    throw usageError(`Sticker numbers must be between 1 and ${pack.stickers.length}.`);
  }

  const removed = removeStickers(dir, pack, numbers);
  log.ok(`Removed ${removed.length} sticker(s). ${pack.stickers.length} remain.`);
}

export async function cmdBuild(positionals, values) {
  const dir = positionals[0];
  if (!dir) throw usageError('Usage: stickerpak build <pack-folder> [-o out.stickerpak] [--preview]');

  const pack = loadPack(dir);
  const paths = projectPaths(dir);
  if (!pack.stickers.length) throw usageError('This pack has no stickers yet. Add some: stickerpak add <folder> <files...>');

  const tools = resolveTools(values);
  const trayState = await ensureTray(dir, pack, tools, { trayFile: values.tray });
  if (trayState === 'generated') log.step('Generated tray icon from the first sticker (96x96).');

  let contents = buildContents(pack);
  let files = readProjectFiles(dir, pack);
  let validation = validatePack({ contents, files });

  if (validation.errors.length && !values.force) {
    printValidation(validation);
    log.info(`\n${c.grey('Fix the issues above, or pass --force to build anyway.')}`);
    return { exitCode: 1 };
  }
  if (validation.errors.length && values.force) {
    log.warn('Building despite validation errors (--force). WhatsApp will most likely reject this pack.');
  }

  const changed = syncImageDataVersion(dir, pack);
  if (changed) log.step(`Bumped image_data_version to ${pack.imageDataVersion} (sticker bytes changed).`);
  contents = buildContents(pack);

  stagePack(dir, pack, contents);
  const archive = writeArchive(dir, pack, contents, { outFile: values.out });

  // Re-validate what actually landed in the archive, not just the source tree.
  const shipped = new Map();
  for (const [name, data] of readZip(archive.file)) shipped.set(name, data);
  validation = validatePack({ contents, files: shipped });

  let previewFile = null;
  if (values.preview) previewFile = writePreview(dir, pack);

  const totalStickers = pack.stickers.length;
  const losslessCount = pack.stickers.filter((s) => s.encoding?.lossless).length;

  if (values.json) {
    process.stdout.write(
      `${JSON.stringify(
        {
          ok: validation.errors.length === 0,
          archive: archive.file,
          bytes: archive.bytes,
          stickers: totalStickers,
          lossless: losslessCount,
          imageDataVersion: pack.imageDataVersion,
          errors: validation.errors,
          warnings: validation.warnings,
          preview: previewFile
        },
        null,
        2
      )}\n`
    );
    return { exitCode: validation.errors.length ? 1 : 0 };
  }

  log.info('');
  if (validation.errors.length) {
    printValidation(validation);
    return { exitCode: 1 };
  }
  log.ok(
    `Built ${c.bold(path.basename(archive.file))} — ${totalStickers} sticker(s), ` +
      `${humanBytes(archive.bytes)}${losslessCount ? `, ${losslessCount} lossless` : ''}`
  );
  log.label('archive', archive.file);
  log.label('folder', path.join(paths.dist, pack.identifier));
  if (previewFile) log.label('preview', previewFile);
  for (const warning of validation.warnings) log.warn(warning);
  log.info('');
  log.info(`  ${c.grey('Install it on Android:')}`);
  log.info(`    adb push "${archive.file}" /sdcard/Download/`);
  log.info(`    open the StickerPak app → Import → pick the file → Add to WhatsApp`);
  return { exitCode: 0 };
}

export async function cmdValidate(positionals, values) {
  const target = positionals[0];
  if (!target) throw usageError('Usage: stickerpak validate <pack-folder | file.stickerpak>');

  let contents;
  let files;
  if (!fs.existsSync(target)) throw new Error(`Not found: ${target}`);

  if (fs.statSync(target).isDirectory()) {
    const pack = loadPack(target);
    contents = buildContents(pack);
    files = readProjectFiles(target, pack);
  } else {
    const entries = readZip(target);
    const raw = entries.get('contents.json');
    if (!raw) throw new Error('Archive has no contents.json — is this a .stickerpak file?');
    contents = JSON.parse(raw.toString('utf8'));
    files = entries;
  }

  const result = validatePack({ contents, files });
  if (values.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    log.header(`Validating ${target}`);
    printValidation(result);
  }
  return { exitCode: result.errors.length ? 1 : 0 };
}

export async function cmdPreview(positionals, values) {
  const dir = positionals[0];
  if (!dir) throw usageError('Usage: stickerpak preview <pack-folder> [--open]');
  const pack = loadPack(dir);
  if (!pack.stickers.length) throw usageError('This pack has no stickers yet.');

  const contents = buildContents(pack);
  stagePack(dir, pack, contents);
  const file = writePreview(dir, pack, { outFile: values.out });

  if (values.json) {
    process.stdout.write(`${JSON.stringify({ ok: true, preview: file }, null, 2)}\n`);
    return;
  }
  log.ok(`Preview written to ${file}`);
  if (values.open) {
    const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
    const args = process.platform === 'win32' ? ['/c', 'start', '', file] : [file];
    try {
      await run(opener, args);
    } catch {
      log.warn(`Could not open a browser automatically — open ${file} yourself.`);
    }
  }
}

async function cmdProbe(positionals) {
  const files = positionals;
  if (!files.length) throw usageError('Usage: stickerpak probe <file...>');
  const tools = resolveTools({});
  const rows = [];
  for (const file of files) {
    if (!fs.existsSync(file)) throw usageError(`Not found: ${file}`);
    const info = await probeMedia(file, tools);
    rows.push([
      info.fileName,
      `${info.width}x${info.height}`,
      info.animated ? humanDuration(info.durationMs) : 'still',
      String(info.fps || '—'),
      String(info.frames || '—'),
      info.codec,
      info.hasAlpha ? 'yes' : 'no',
      humanBytes(info.bytes)
    ]);
  }
  log.info(
    table(['file', 'size', 'length', 'fps', 'frames', 'codec', 'alpha', 'bytes'], rows)
      .split('\n')
      .map((line) => `  ${line}`)
      .join('\n')
  );
}

export async function cmdDoctor(values) {
  const lines = [];
  const add = (ok, label, detail) => lines.push({ ok, label, detail });

  const [major, minor] = process.versions.node.split('.').map(Number);
  add(major > 20 || (major === 20 && minor >= 0), 'node', `${process.version}`);

  let tools;
  try {
    tools = resolveTools(values);
    add(true, 'ffmpeg', tools.ffmpeg);
    add(true, 'ffprobe', tools.ffprobe);
  } catch (err) {
    add(false, 'ffmpeg', err.message.split('\n')[0]);
  }

  if (tools) {
    try {
      const caps = await capabilities(tools);
      add(caps.animEncoder, 'animated WebP encoder', caps.animEncoder ? 'libwebp_anim' : 'missing (libwebp_anim)');
      add(caps.hasWebpEncoder, 'static WebP encoder', caps.hasWebpEncoder ? 'libwebp' : 'missing (libwebp)');
      add(true, 'ffmpeg build', caps.version || 'unknown');

      if (caps.animEncoder) {
        const os = await import('node:os');
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stickerpak-doctor-'));
        const out = path.join(tmp, 'probe.webp');
        try {
          await run(tools.ffmpeg, [
            '-hide_banner', '-v', 'error', '-y',
            '-f', 'lavfi', '-i', 'testsrc2=s=512x512:d=0.6:r=10',
            '-c:v', 'libwebp_anim', '-loop', '0', '-quality', '90',
            '-f', 'webp', out
          ]);
          const meta = parseWebp(fs.readFileSync(out));
          add(
            meta.width === 512 && meta.height === 512 && meta.frameCount >= 2,
            'round-trip test',
            `${meta.width}x${meta.height}, ${meta.frameCount} frames`
          );
        } catch (err) {
          add(false, 'round-trip test', err.message.split('\n').pop());
        } finally {
          fs.rmSync(tmp, { recursive: true, force: true });
        }
      }
    } catch (err) {
      add(false, 'encoders', err.message);
    }
  }

  add(process.platform !== 'win32' || true, 'platform', `${process.platform} ${process.arch}`);

  for (const line of lines) {
    if (line.ok) process.stderr.write(`${c.green(sym.ok)} ${pad(line.label, 24)}${c.grey(line.detail)}\n`);
    else process.stderr.write(`${c.red(sym.fail)} ${pad(line.label, 24)}${c.red(line.detail)}\n`);
  }

  const ok = lines.every((l) => l.ok);
  process.stderr.write(
    ok
      ? `\n${c.green('Ready.')} ${c.grey('Everything the sticker engine needs is installed.')}\n`
      : `\n${c.red('Something is missing.')} ${c.grey('Install ffmpeg with libwebp and re-run "stickerpak doctor".')}\n`
  );
  return { exitCode: ok ? 0 : 1 };
}

async function cmdInfo(positionals) {
  const dir = positionals[0];
  if (!dir) throw usageError('Usage: stickerpak info <file.stickerpak>');
  if (!fs.existsSync(dir)) throw new Error(`Not found: ${dir}`);
  if (fs.statSync(dir).isDirectory()) throw usageError(`${dir} is a folder — pass the .stickerpak archive.`);
  const entries = readZip(dir);
  const contents = JSON.parse(entries.get('contents.json').toString('utf8'));
  const manifest = entries.get('manifest.json') ? JSON.parse(entries.get('manifest.json').toString('utf8')) : null;
  const pack = contents.sticker_packs[0];
  const files = [...entries.keys()].filter((n) => n.endsWith('.webp'));
  const total = files.reduce((sum, name) => sum + entries.get(name).length, 0);

  log.header(pack.name, `(${pack.identifier})`);
  log.label('publisher', pack.publisher);
  log.label('animated', pack.animated_sticker_pack ? 'yes' : 'no');
  log.label('stickers', String(pack.stickers.length));
  log.label('webp bytes', humanBytes(total));
  log.label('version', pack.image_data_version);
  if (manifest) log.label('built with', manifest.generatedBy);
  log.info('');
  const rows = files.sort().map((name) => {
    const meta = parseWebp(entries.get(name));
    return [path.basename(name), `${meta.width}x${meta.height}`, humanBytes(meta.bytes), meta.animated ? humanDuration(meta.durationMs) : 'still', String(meta.frameCount)];
  });
  log.info(table(['file', 'size', 'bytes', 'length', 'frames'], rows).split('\n').map((l) => `  ${l}`).join('\n'));
}

// --------------------------------------------------------------------- help

const HELP = `stickerpak ${VERSION} — WhatsApp sticker packs from the terminal

START HERE
  stickerpak                  Guided wizard: no flags to remember
  stickerpak wizard           The same wizard, explicitly
  stickerpak <pack-folder>    Open an existing pack in the wizard

USAGE
  stickerpak <command> [options]

COMMANDS
  new <folder>          Create a pack project
      --name "Text"     Pack name shown in WhatsApp
      --author "Text"   Publisher shown in WhatsApp
      --static | --animated   Lock the pack type up front

  add <folder> <files...>   Convert media into stickers and add them
      --emojis 😀,😁         Emoji tags (max 3, searchable in WhatsApp)
      --fps <n|auto|keep>   Frame rate (default auto: 15 for video, native for GIF)
      --fit contain|cover   Letterbox transparent (default) or crop to fill
      --duration <sec>      Keep only the first N seconds (10s WhatsApp max)
      --start <sec>         Skip into the source before converting
      --speed <x>           Playback speed, e.g. 0.5 or 2
      --quality <1-100>     Force a lossy quality and skip the auto ladder
      --budget <size>       Override the size ceiling, e.g. 500KB
      --no-lossless         Skip the bit-exact attempt (faster)
      --force               Keep a sticker even if it breaks the size limit

  list <folder>            Show stickers, sizes, quality and frame counts
  remove <folder> <n...>   Remove stickers by number (--all for everything)
  build <folder>           Validate and produce dist/<id>.stickerpak
      -o <file>             Write the archive somewhere else
      --tray <image>        Use your own tray icon (resized to 96x96)
      --preview             Also write dist/preview.html
      --force               Build even if validation fails

  validate <target>        Check a project folder or .stickerpak against WhatsApp's spec
  preview <folder>         Write an HTML preview (--open opens it)
  probe <file...>          Inspect source media
  info <file.stickerpak>   Inspect a built archive
  doctor                   Check ffmpeg/WebP support
  wizard                   Guided, interactive pack maker (also: setup)

GLOBAL
  --json                   Machine-readable output on stdout
  --no-color               Disable colour
  --ffmpeg <path>          Use a specific ffmpeg binary
  --quiet                  Hide per-encode detail

HOW QUALITY IS CHOSEN
  1. Lossless WebP is tried first: if it fits the budget, the sticker is
     bit-identical to your source (zero pixel loss).
  2. Otherwise the highest lossy quality that fits is found by search,
     never a fixed guess.
  3. If even q=0 cannot fit, frames are dropped before pixels are crushed.

EXAMPLES
  stickerpak new cats --name "Cats" --author "you"
  stickerpak add cats ./clips --emojis 😹,🐱
  stickerpak build cats --preview
  stickerpak validate cats/dist/cats.stickerpak
`;

function printHelp(command) {
  process.stdout.write(HELP);
}

const COMMANDS = {
  new: {
    options: {
      name: { type: 'string' },
      author: { type: 'string' },
      publisher: { type: 'string' },
      email: { type: 'string' },
      website: { type: 'string' },
      static: { type: 'boolean' },
      animated: { type: 'boolean' }
    },
    run: cmdNew
  },
  add: {
    options: {
      emojis: { type: 'string', multiple: true },
      fps: { type: 'string' },
      fit: { type: 'string' },
      duration: { type: 'string' },
      start: { type: 'string' },
      speed: { type: 'string' },
      loop: { type: 'string' },
      preset: { type: 'string' },
      quality: { type: 'string' },
      budget: { type: 'string' },
      'no-lossless': { type: 'boolean' },
      accessibility: { type: 'string' },
      force: { type: 'boolean' }
    },
    run: cmdAdd
  },
  list: { options: {}, run: cmdList },
  ls: { options: {}, run: cmdList },
  remove: { options: { all: { type: 'boolean' } }, run: cmdRemove },
  rm: { options: { all: { type: 'boolean' } }, run: cmdRemove },
  build: {
    options: {
      out: { type: 'string', short: 'o' },
      tray: { type: 'string' },
      preview: { type: 'boolean' },
      force: { type: 'boolean' }
    },
    run: cmdBuild
  },
  validate: { options: {}, run: cmdValidate },
  check: { options: {}, run: cmdValidate },
  preview: { options: { open: { type: 'boolean' }, out: { type: 'string' } }, run: cmdPreview },
  probe: { options: {}, run: cmdProbe },
  info: { options: {}, run: cmdInfo },
  doctor: { options: {}, run: cmdDoctor },
  wizard: { options: {}, run: async () => (await import('./wizard.js')).runWizard() },
  setup: { options: {}, run: async () => (await import('./wizard.js')).runWizard() },
  help: { options: {}, run: async () => printHelp() }
};

export async function main(argv) {
  const [command, ...rest] = argv;

  // No arguments is the friendliest entry point: open the wizard. Piped stdin
  // (scripts, CI) still gets the reference help instead of a hanging prompt.
  if (!command) {
    if (process.stdin.isTTY) return (await import('./wizard.js')).runWizard();
    printHelp();
    return { exitCode: 0 };
  }
  if (command === '--help' || command === '-h' || command === 'help') {
    printHelp();
    return { exitCode: 0 };
  }

  const spec = COMMANDS[command];
  if (!spec) {
    // A pack folder is the one argument a first-time user already has.
    if (fs.existsSync(command) && fs.statSync(command).isDirectory() && packExists(command)) {
      return (await import('./wizard.js')).runWizard({ dir: command });
    }
    throw usageError(`Unknown command "${command}". Run "stickerpak help" to see the commands.`);
  }

  let parsed;
  try {
    parsed = parseArgs({
      args: rest,
      options: { ...GLOBAL_OPTIONS, ...spec.options },
      allowPositionals: true,
      strict: true
    });
  } catch (err) {
    throw usageError(`${err.message}\nRun "stickerpak help" for usage.`);
  }

  const values = parsed.values;
  if (values['no-color']) setColor(false);
  if (values.color) setColor(true);
  if (values.help) {
    printHelp(command);
    return { exitCode: 0 };
  }

  return (await spec.run(parsed.positionals, values)) || { exitCode: 0 };
}

