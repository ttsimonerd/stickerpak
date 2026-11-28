import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { encodeWebp } from './ffmpeg.js';
import { parseWebp } from './webp.js';
import { WHATSAPP } from './limits.js';

/**
 * The quality ladder.
 *
 * WhatsApp gives an animated sticker 500 KB for 10 seconds. Every other tool
 * spends that budget blindly: pick 10fps, pick q=50, upscale with a fast
 * scaler, done. That is where "animated stickers look like garbage" comes from.
 *
 * This module spends the budget in strict priority order:
 *
 *   1. LOSSLESS. If a bit-exact WebP fits in the budget, ship it. The output
 *      is pixel-for-pixel identical to the source. This happens more often
 *      than people think for flat/vector-ish clips and short loops.
 *   2. HIGHEST QUALITY THAT FITS. Binary search on libwebp quality, keeping the
 *      maximum q whose output still fits. Never a hardcoded q.
 *   3. TRADE FRAMES, NOT PIXELS. If even q=0 cannot fit, lower the frame rate
 *      instead of crushing the image. A sticker at 15fps q95 looks far better
 *      than one at 30fps q30. Temporal detail is recoverable; blocky pixels
 *      are not.
 *
 * Scaling is a single lanczos pass (`accurate_rnd` + `full_chroma_int`), never
 * a chain of rescales, and padding is true transparent so no matte is baked in.
 */

/** Highest-fidelity scaler flags ffmpeg offers. */
const LANCZOS = 'lanczos+accurate_rnd+full_chroma_int';

export function buildFilter({ fps, fit, speed = 1, size = WHATSAPP.stickerSize, pixfmt }) {
  const parts = ['setsar=1'];
  if (speed && speed !== 1) parts.push(`setpts=${(1 / speed).toFixed(6)}*PTS`);
  if (fps !== 'keep') parts.push(`fps=${fps}`);
  if (fit === 'cover') {
    parts.push(`scale=${size}:${size}:force_original_aspect_ratio=increase:flags=${LANCZOS}`);
    parts.push(`crop=${size}:${size}`);
  } else {
    parts.push(`scale=${size}:${size}:force_original_aspect_ratio=decrease:flags=${LANCZOS}`);
    parts.push(`pad=${size}:${size}:(ow-iw)/2:(oh-ih)/2:color=#00000000`);
  }
  parts.push(`format=${pixfmt}`);
  return parts.join(',');
}

/**
 * GIFs and animated WebPs already carry the artist's frame delays. Resampling
 * them to a fixed rate both duplicates frames (bloating the budget) and shifts
 * timing, so we pass those through and only force a rate when the source is
 * video or the frame delays are illegal (<8ms).
 */
export function chooseTargetFps(info, requested = 'auto') {
  if (requested !== 'auto' && requested !== undefined) {
    return requested === 'keep' ? 'keep' : Number(requested);
  }
  if (info.codec === 'gif' || info.codec === 'apng') return 'keep';
  if (info.codec === 'webp' && info.animated) return 'keep';
  const src = info.fps || 15;
  return Math.min(15, Math.max(5, Math.round(src)));
}

function pixfmtFor(mode, needsAlpha) {
  if (mode === 'lossless') return 'bgra'; // exact RGB(A), no YUV round-trip
  return needsAlpha ? 'yuva420p' : 'yuv420p';
}

/**
 * How many frames one encode of this source will write, so progress can be
 * turned into a fraction. "keep" uses the source rate.
 */
export function expectedFrames({ info = {}, animated, fps, trimSec } = {}) {
  if (!animated) return 1;
  const sourceSeconds = (info.durationMs || 0) / 1000;
  const seconds = Math.max(0.04, trimSec ? Math.min(sourceSeconds || trimSec, trimSec) : sourceSeconds || 0.04);
  const rate = fps === 'keep' ? info.fps || 15 : Number(fps) || 15;
  return Math.max(1, Math.round(seconds * rate));
}

/**
 * Two live sources feed the bar, because no single one covers every encoder:
 *
 *   - `-progress pipe:1` (stdout) prints `frame=N` blocks, which is what a
 *     normal video encoder reports.
 *   - libwebp's animated encoder buffers every frame and only muxes the file at
 *     the end, so `-progress` sits at `frame=0` for the whole encode. The
 *     `showinfo` filter (stderr, info level) prints `n: N` as each frame comes
 *     out of the filter chain, which the single-threaded encoder backpressures
 *     — so it tracks real encoding, frame by frame.
 *
 * Whichever reports first wins; reports only move forward, and the final frame
 * is never announced: the file still has to be measured, and a bar parked at
 * 100% while nothing happens is a lie.
 */
export function createProgressReader(totalFrames, onProgress) {
  let best = 0;
  return (line) => {
    const text = String(line ?? '');
    const fromProgress = /^frame=(\d+)/.exec(text);
    const fromShowinfo = /\]\s*n:\s*(\d+)/.exec(text);
    if (!fromProgress && !fromShowinfo) return;
    // showinfo counts from zero; add the frame it just printed.
    const frame = fromProgress ? Number(fromProgress[1]) : Number(fromShowinfo[1]) + 1;
    const fraction = Math.min(0.99, totalFrames > 1 ? frame / totalFrames : 1);
    if (fraction <= best + 0.004) return;
    best = fraction;
    onProgress?.({ frame, totalFrames, fraction });
  };
}

/**
 * Which libwebp effort level to encode at. `compression_level` is libwebp's
 * "method": 6 is the slowest setting and only shaves ~6% off the file at 3-4x
 * the CPU cost (measured: q50 over 250 frames took 17.0s at 6, 4.9s at 5).
 * Level 5 is therefore the default for every pass; a second max-effort pass
 * for 6% is not worth tripling the wait.
 */
const TRIAL_COMPRESSION = 5;

/**
 * Encode one sticker, running the ladder until it fits.
 *
 * The expensive part used to be repeated full decodes: every rung re-read the
 * source (a GIF decode + lanczos scale) and ran libwebp at maximum effort. A
 * 17 MB, 250-frame GIF could spend 8+ minutes on the lossless rung alone.
 *
 * So the source is decoded exactly once into a lossless FFV1 intermediate at
 * the final geometry; every rung then re-encodes from that instead of from the
 * GIF. Trials run at libwebp effort 3, and only the winning quality is
 * re-encoded at the requested effort. A sampled lossless probe rejects the
 * bit-exact rung up front when it is hopeless (98 MB against a 500 KB budget).
 *
 * Returns a report that callers can print and store.
 */
export async function encodeSticker({
  input,
  info,
  outFile,
  tools,
  opts,
  onAttempt,
  onProgress
}) {
  const animated = Boolean(opts.animated);
  const budget = opts.budgetBytes;
  const needsAlpha = opts.fit === 'contain' || info.hasAlpha;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stickerpak-'));

  const attempts = [];
  const cache = new Map();
  const trimSec = animated ? opts.trimSec : null;
  const finalLevel = opts.compressionLevel ?? 6;
  const trialLevel = Math.min(finalLevel, TRIAL_COMPRESSION);

  const attemptsAtFps = new Map();
  const baseFps = opts.fpsTarget === 'keep'
    ? Math.max(5, Math.min(30, Math.round(info.fps || 15)))
    : Number(opts.fpsTarget);

  // --- decode the source once --------------------------------------------
  // Lossless FFV1 at the final size/padding, so every trial below only pays
  // for libwebp itself. If the source is exotic, fall back to reading it
  // directly (the old behaviour) rather than failing the sticker.
  const intermediate = path.join(tmpDir, 'source.mkv');
  let source = input;
  let prepared = false;
  const prepareSource = async () => {
    if (prepared) return;
    prepared = true;
    try {
      const args = ['-hide_banner', '-nostdin', '-y', '-v', 'error', '-i', input];
      if (opts.start > 0) args.push('-ss', String(opts.start));
      if (animated && trimSec) args.push('-t', trimSec.toFixed(3));
      if (!animated) args.push('-frames:v', '1');
      args.push(
        '-vf',
        buildFilter({
          fps: animated ? opts.fpsTarget : 'keep',
          fit: opts.fit,
          speed: opts.speed,
          pixfmt: 'rgba'
        }),
        '-an', '-sn', '-dn',
        '-c:v', 'ffv1', '-level', '3',
        '-f', 'matroska',
        intermediate
      );
      await encodeWebp(tools, args);
      source = intermediate;
    } catch {
      source = input;
    }
  };

  const runOnce = async (spec, level = trialLevel, timeoutMs = 0) => {
    const key = `${spec.mode}:${spec.quality ?? '-'}:${spec.fps}:${level}`;
    if (cache.has(key)) return cache.get(key);

    await prepareSource();

    // Only interactive runs pay for progress: `-v info` unlocks showinfo, and
    // piped/quiet runs keep today's exact, silent ffmpeg invocation.
    const watch = Boolean(onProgress);
    const pixfmt = pixfmtFor(spec.mode, needsAlpha);
    const fromSource = source === input;
    // The intermediate is already sized, padded, trimmed and time-shifted, so
    // an attempt only re-times it (frame-rate search) and picks the pixel
    // format. Re-running scale/setpts here would double-apply --speed.
    const baseFilter = fromSource
      ? buildFilter({
          fps: animated ? spec.fps : 'keep',
          fit: opts.fit,
          speed: opts.speed,
          pixfmt
        })
      : [animated && spec.fps !== 'keep' ? `fps=${spec.fps}` : null, `format=${pixfmt}`]
          .filter(Boolean)
          .join(',');
    const filter = watch ? `${baseFilter},showinfo` : baseFilter;

    const args = ['-hide_banner', '-nostdin', '-y', '-v', watch ? 'info' : 'error'];
    // Ask ffmpeg to report encoded frames on stdout so the CLI can show real
    // progress instead of a spinner guessing.
    if (watch) args.push('-progress', 'pipe:1', '-nostats');
    args.push('-i', source);
    // Trim/seek live in the intermediate; only the fallback path needs them.
    if (fromSource) {
      if (opts.start > 0) args.push('-ss', String(opts.start));
      if (animated && trimSec) args.push('-t', trimSec.toFixed(3));
    }
    if (!animated) args.push('-frames:v', '1');
    args.push('-vf', filter, '-an', '-sn', '-dn');

    if (animated) {
      args.push('-c:v', 'libwebp_anim', '-loop', String(opts.loop ?? 0));
    } else {
      args.push('-c:v', 'libwebp');
    }

    if (spec.mode === 'lossless') {
      args.push('-lossless', '1', '-quality', '100');
    } else {
      args.push('-lossless', '0', '-quality', String(spec.quality));
    }
    args.push('-compression_level', String(level));
    if (opts.preset) args.push('-preset', opts.preset);
    args.push('-f', 'webp', spec.file);

    const totalFrames = expectedFrames({
      info,
      animated,
      fps: animated ? spec.fps : 'keep',
      trimSec
    });
    const readProgress = onProgress
      ? createProgressReader(totalFrames, (update) => onProgress({ ...update, spec }))
      : null;
    const io = readProgress ? { onLine: readProgress, onStderrLine: readProgress } : {};
    if (timeoutMs) io.timeoutMs = timeoutMs;
    await encodeWebp(tools, args, io);

    const bytes = fs.statSync(spec.file).size;
    let meta;
    try {
      meta = parseWebp(fs.readFileSync(spec.file));
    } catch (err) {
      throw new Error(`ffmpeg produced an unreadable WebP for ${path.basename(input)}: ${err.message}`);
    }

    const attempt = {
      ...spec,
      fps: animated ? spec.fps : 'keep',
      level,
      bytes,
      meta,
      fits: bytes <= budget
    };
    attempts.push(attempt);
    cache.set(key, attempt);
    attemptsAtFps.set(spec.fps, attempt);
    onAttempt?.(attempt, budget);
    return attempt;
  };

  /**
   * Highest quality at `fps` that fits. Returns null when even q=0 is too big,
   * and leaves that q=0 attempt behind so the frame-rate step can size the drop
   * from measured bytes instead of guessing.
   */
  const searchQuality = async (fps, level = trialLevel) => {
    const q100 = await runOnce({
      mode: 'lossy',
      quality: 100,
      fps,
      trimSec,
      file: path.join(tmpDir, `q100-${fps}.webp`)
    }, level);
    if (q100.bytes <= budget) return q100;

    const q0 = await runOnce({
      mode: 'lossy',
      quality: 0,
      fps,
      trimSec,
      file: path.join(tmpDir, `q0-${fps}.webp`)
    }, level);
    if (q0.bytes > budget) return null;

    // Size grows roughly linearly with quality, so interpolate the first probe
    // instead of bisecting blind from 0..99.
    const guess = Math.max(
      1,
      Math.min(98, Math.round(((budget - q0.bytes) / Math.max(1, q100.bytes - q0.bytes)) * 100))
    );

    let lo = 1;
    let hi = 99;
    let best = q0;
    let mid = guess;
    while (lo <= hi) {
      const attempt = await runOnce({
        mode: 'lossy',
        quality: mid,
        fps,
        trimSec,
        file: path.join(tmpDir, `q${mid}-${fps}.webp`)
      }, level);
      if (attempt.bytes <= budget) {
        best = attempt;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
      mid = Math.floor((lo + hi) / 2);
    }
    return best;
  };

  /**
   * Does a bit-exact file have any chance of fitting? A full lossless pass at
   * maximum effort is the slowest thing ffmpeg can do here (minutes for a few
   * hundred noisy frames), so sample five spread-out frames at effort 1 and
   * extrapolate. Only a clearly hopeless rung is skipped — a plausible one is
   * still encoded for real, and its measured size decides.
   */
  const losslessPlausible = async () => {
    if (!animated) return true;
    const frames = expectedFrames({ info, fps: opts.fpsTarget, trimSec, animated });
    if (frames <= 5) return true;
    await prepareSource();
    try {
      const step = Math.max(1, Math.floor(frames / 5));
      const probeFile = path.join(tmpDir, 'lossless-probe.webp');
      await encodeWebp(tools, [
        '-hide_banner', '-nostdin', '-y', '-v', 'error',
        '-i', source,
        '-vf', `select=not(mod(n\\,${step})),format=bgra`,
        '-frames:v', '5', '-an', '-sn', '-dn',
        '-c:v', 'libwebp_anim',
        '-lossless', '1', '-quality', '100', '-compression_level', '1',
        '-f', 'webp', probeFile
      ]);
      const sample = Math.min(5, frames);
      const estimate = (fs.statSync(probeFile).size / sample) * frames;
      return estimate <= budget * 2;
    } catch {
      return false;
    }
  };

  let winner = null;

  // Escape hatch: an explicit --quality skips the search entirely.
  if (opts.forcedQuality != null) {
    winner = await runOnce({
      mode: 'lossy',
      quality: opts.forcedQuality,
      fps: opts.fpsTarget,
      trimSec,
      file: path.join(tmpDir, `forced-q${opts.forcedQuality}.webp`)
    }, finalLevel);
  }

  // 1. Bit-exact, if it fits. Animated lossless is encoded at effort 1: the
  // result is still pixel-for-pixel exact, and effort 6 on lossless is the
  // slowest setting libwebp has. Only a near-miss at effort 1 is retried
  // harder, which keeps the "lossless when it fits" promise affordable.
  // A hard cap, because lossless is the one rung that can take minutes on a
  // slow machine; timing out falls through to the lossy ladder instead of
  // appearing hung. 120s is 3-4x what a near-miss file needs here.
  const LOSSLESS_TIMEOUT_MS = 120_000;
  const tryLossless = async (file, level) => {
    try {
      return await runOnce(
        { mode: 'lossless', quality: null, fps: opts.fpsTarget, trimSec, file },
        level,
        LOSSLESS_TIMEOUT_MS
      );
    } catch (err) {
      if (err.timedOut) return null;
      throw err;
    }
  };

  if (!winner && opts.allowLossless !== false) {
    if (await losslessPlausible()) {
      const losslessLevel = animated ? 1 : finalLevel;
      const lossless = await tryLossless(path.join(tmpDir, 'lossless.webp'), losslessLevel);
      if (lossless && lossless.bytes <= budget) {
        winner = lossless;
      } else if (lossless && animated && lossless.bytes <= budget * 1.25) {
        const stricter = await tryLossless(path.join(tmpDir, 'lossless-max.webp'), finalLevel);
        if (stricter && stricter.bytes <= budget) winner = stricter;
      }
    }
  }

  // 2. Highest quality that fits at the full frame rate.
  if (!winner) winner = await searchQuality(opts.fpsTarget);

  // 3. Give up frames before pixels. Measured q=0 bytes say how much the frame
  // rate has to drop; one calculated step plus two fallbacks beats ~50 blind
  // encodes across a factor ladder.
  if (!winner) {
    const floor = attemptsAtFps.get(opts.fpsTarget);
    if (floor && floor.bytes > 0) {
      const ratio = budget / floor.bytes;
      let fps = Math.max(5, Math.min(baseFps - 1, Math.floor(baseFps * ratio * 0.95)));
      const tried = new Set([baseFps]);
      for (let i = 0; i < 3 && fps >= 5 && !tried.has(fps); i++) {
        tried.add(fps);
        const reduced = await searchQuality(fps);
        if (reduced) {
          reduced.reducedFps = true;
          winner = reduced;
          break;
        }
        fps = Math.floor(fps * 0.7);
      }
      if (!winner && !tried.has(5) && baseFps > 5) {
        const reduced = await searchQuality(5);
        if (reduced) {
          reduced.reducedFps = true;
          winner = reduced;
        }
      }
    }
  }

  let overBudget = winner ? winner.bytes > budget : false;
  if (!winner) {
    // Nothing fits. Keep the smallest artifact rather than shipping a file
    // WhatsApp will reject without explanation.
    winner = attempts.reduce((a, b) => (b.bytes < a.bytes ? b : a));
    overBudget = true;
  }

  // A frame shorter than 8ms is illegal per WhatsApp's spec. Legalising it by
  // resampling at a sane rate is better than shipping a rejected pack.
  const tooShort = winner.meta.frames?.some((f) => f.durationMs < WHATSAPP.minFrameDurationMs);
  if (animated && tooShort) {
    const legalFps = Math.min(baseFps, 25);
    const legal = await searchQuality(legalFps);
    if (legal) {
      legal.reducedFps = true;
      winner = legal;
      overBudget = false;
    }
  }

  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.copyFileSync(winner.file, outFile);
  const bytes = fs.statSync(outFile).size;
  const meta = parseWebp(fs.readFileSync(outFile));

  // ffmpeg cannot decode animated WebP, so a first-frame poster is captured
  // here (same filter chain, so identical framing) and used later for the
  // tray icon and thumbnails.
  if (opts.posterFile) {
    try {
      const posterArgs = ['-hide_banner', '-nostdin', '-y', '-v', 'error', '-i', input];
      if (opts.start > 0) posterArgs.push('-ss', String(opts.start));
      posterArgs.push(
        '-frames:v', '1',
        '-vf', buildFilter({ fps: 'keep', fit: opts.fit, speed: opts.speed, pixfmt: 'rgba' }),
        '-c:v', 'png',
        '-f', 'image2',
        opts.posterFile
      );
      await encodeWebp(tools, posterArgs);
    } catch {
      /* poster is a convenience; generation failure must not fail the sticker */
    }
  }

  for (const attempt of attempts) {
    try {
      if (attempt.file !== winner.file) fs.unlinkSync(attempt.file);
    } catch {
      /* temp file already gone */
    }
  }
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }

  return {
    file: outFile,
    mode: winner.mode,
    quality: winner.quality,
    fps: winner.fps,
    bytes,
    budget,
    width: meta.width,
    height: meta.height,
    frames: meta.frameCount,
    durationMs: meta.durationMs,
    alpha: meta.alpha,
    lossless: winner.mode === 'lossless',
    reducedFps: Boolean(winner.reducedFps),
    overBudget,
    policy: winner.mode === 'lossless'
      ? 'lossless'
      : winner.reducedFps
        ? 'temporal-priority'
        : overBudget
          ? 'best-effort'
          : 'quality-max',
    encodes: attempts.length,
    attempts: attempts.map((a) => ({
      mode: a.mode,
      quality: a.quality,
      fps: a.fps,
      bytes: a.bytes,
      fits: a.fits
    }))
  };
}
