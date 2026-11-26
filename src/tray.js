import fs from 'node:fs';
import path from 'node:path';
import { encodeWebp } from './ffmpeg.js';
import { WHATSAPP } from './limits.js';

/**
 * Build the 96x96 tray icon.
 *
 * Uses the first frame of the source at full quality and a single lanczos
 * downscale, then pads transparent — never a screenshot of a compressed frame.
 */
export async function makeTray({ source, outFile, tools }) {
  if (!fs.existsSync(source)) {
    throw new Error(`Cannot build tray icon: ${source} does not exist.`);
  }
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  const size = WHATSAPP.traySize;
  const filter = [
    'setsar=1',
    `scale=${size}:${size}:force_original_aspect_ratio=decrease:flags=lanczos+accurate_rnd+full_chroma_int`,
    `pad=${size}:${size}:(ow-iw)/2:(oh-ih)/2:color=#00000000`,
    'format=rgba'
  ].join(',');

  await encodeWebp(tools, [
    '-hide_banner', '-nostdin', '-y', '-v', 'error',
    '-i', source,
    '-frames:v', '1',
    '-vf', filter,
    '-c:v', 'png',
    '-compression_level', '9',
    '-f', 'image2',
    outFile
  ]);

  const bytes = fs.statSync(outFile).size;
  if (bytes > WHATSAPP.trayMaxBytes) {
    // Re-encode with maximum PNG effort before giving up.
    await encodeWebp(tools, [
      '-hide_banner', '-nostdin', '-y', '-v', 'error',
      '-i', outFile,
      '-vf', `scale=${size}:${size}:flags=lanczos`,
      '-c:v', 'png', '-compression_level', '9', '-f', 'image2', outFile
    ]);
  }
  return { file: outFile, bytes: fs.statSync(outFile).size };
}
