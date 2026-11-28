import fs from 'node:fs';
import path from 'node:path';
import { run, lastErrorLines } from './proc.js';

function which(binary) {
  const paths = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const exts = process.platform === 'win32' ? (process.env.PATHEXT || '.EXE').split(';') : [''];
  for (const dir of paths) {
    for (const ext of exts) {
      const candidate = path.join(dir, binary + ext);
      try {
        if (fs.statSync(candidate).isFile()) return candidate;
      } catch {
        /* not here */
      }
    }
  }
  return null;
}

/**
 * Resolve ffmpeg/ffprobe. Precedence: explicit flag > env var > PATH.
 * Fails loudly with an install hint, because every command needs them.
 */
export function resolveTools({ ffmpeg, ffprobe } = {}) {
  const ffmpegPath = ffmpeg || process.env.FFMPEG_PATH || which('ffmpeg');
  const ffprobePath = ffprobe || process.env.FFPROBE_PATH || which('ffprobe');
  if (!ffmpegPath || !fs.existsSync(ffmpegPath)) {
    throw Object.assign(
      new Error(
        'ffmpeg was not found.\n' +
          '  Install it and re-run:\n' +
          '    macOS          brew install ffmpeg\n' +
          '    Debian/Ubuntu  sudo apt install ffmpeg\n' +
          '    Fedora         sudo dnf install ffmpeg\n' +
          '    Windows        winget install Gyan.FFmpeg\n' +
          '  Or point at a binary: --ffmpeg /path/to/ffmpeg'
      ),
      { kind: 'env' }
    );
  }
  if (!ffprobePath || !fs.existsSync(ffprobePath)) {
    throw Object.assign(
      new Error('ffprobe was not found. It ships with ffmpeg — check your install or pass --ffprobe.'),
      { kind: 'env' }
    );
  }
  return { ffmpeg: ffmpegPath, ffprobe: ffprobePath };
}

let cachedCaps = null;

/** Ask ffmpeg what this build can do; results are cached for the process. */
export async function capabilities(tools) {
  if (cachedCaps && cachedCaps.ffmpeg === tools.ffmpeg) return cachedCaps;
  const { stdout } = await run(tools.ffmpeg, ['-hide_banner', '-encoders']);
  const encoders = stdout || '';
  const audioEncoder = /libwebp_anim|libwebp/.test(encoders);
  let version = '';
  try {
    const v = await run(tools.ffmpeg, ['-hide_banner', '-version']);
    version = (v.stdout || '').split('\n')[0];
  } catch {
    /* ignore */
  }
  cachedCaps = {
    ffmpeg: tools.ffmpeg,
    animEncoder: /libwebp_anim/.test(encoders),
    staticEncoder: /libwebp\s/.test(encoders) || /libwebp\b/.test(encoders),
    hasWebpEncoder: audioEncoder,
    version
  };
  return cachedCaps;
}

/**
 * libwebp's animated encoder accepts a "quality" and a lossless flag; some
 * builds also understand -compression_level. We try the full option set and
 * fall back once if ffmpeg rejects an unknown option, so the same code works
 * on distro packages of every vintage.
 */
const OPTION_ERROR = /Unrecognized option|Option .* not found|Invalid argument|Error setting option/i;

export async function encodeWebp(tools, args, { onLine, onStderrLine, timeoutMs = 0 } = {}) {
  try {
    return await run(tools.ffmpeg, args, { onLine, onStderrLine, timeoutMs });
  } catch (err) {
    const msg = `${err.stderr || ''}`;
    if (OPTION_ERROR.test(msg)) {
      const relaxed = args.filter((a, i) => {
        const prev = args[i - 1];
        if (a === '-compression_level') return false;
        if (prev === '-compression_level') return false;
        if (a === '-preset') return false;
        if (prev === '-preset') return false;
        if (a === '-cr_threshold') return false;
        if (prev === '-cr_threshold') return false;
        return true;
      });
      try {
        return await run(tools.ffmpeg, relaxed, { onLine, onStderrLine, timeoutMs });
      } catch (retry) {
        retry.message = `${retry.message}\n${lastErrorLines(retry.stderr)}`;
        throw retry;
      }
    }
    err.message = `${err.message}\n${lastErrorLines(err.stderr)}`;
    throw err;
  }
}
