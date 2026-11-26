import fs from 'node:fs';
import path from 'node:path';
import { run } from './proc.js';

const ALPHA_PIX_FMTS = /^(rgba|bgra|argb|abgr|yuva|ya|gbrap|pal8)/i;

function parseRate(rate) {
  if (!rate || typeof rate !== 'string') return 0;
  const [num, den] = rate.split('/').map(Number);
  if (!den) return num || 0;
  return num / den;
}

/** Inspect any supported input and normalise the bits the converter needs. */
export async function probeMedia(file, tools) {
  const stat = fs.statSync(file);
  const { stdout } = await run(tools.ffprobe, [
    '-v', 'error',
    '-print_format', 'json',
    '-show_format',
    '-show_streams',
    file
  ]);

  let json;
  try {
    json = JSON.parse(stdout);
  } catch {
    throw new Error(`Could not read media info for ${path.basename(file)} (is it a valid video/gif?)`);
  }

  const streams = json.streams || [];
  const video = streams.find((s) => s.codec_type === 'video');
  if (!video) {
    throw new Error(`${path.basename(file)} has no video stream.`);
  }

  const codec = video.codec_name || 'unknown';
  const formatDuration = Number(json.format?.duration || 0);
  const streamDuration = Number(video.duration || 0);
  const durationSec = streamDuration || formatDuration || 0;

  const fps = parseRate(video.avg_frame_rate) || parseRate(video.r_frame_rate) || 0;
  const nbFrames = Number(video.nb_frames || 0) || (fps && durationSec ? Math.round(fps * durationSec) : 0);

  const gifLike = codec === 'gif' || codec === 'apng';
  const animatedWebp = codec === 'webp' && (nbFrames > 1 || durationSec > 0.01);
  const animated = gifLike || animatedWebp || (nbFrames > 1 && durationSec > 0.05);

  return {
    file,
    fileName: path.basename(file),
    bytes: stat.size,
    width: Number(video.width || 0),
    height: Number(video.height || 0),
    codec,
    pixFmt: video.pix_fmt || '',
    fps: Number(fps.toFixed(3)),
    durationMs: Math.round(durationSec * 1000),
    frames: nbFrames,
    animated,
    hasAlpha: ALPHA_PIX_FMTS.test(video.pix_fmt || '') || codec === 'gif',
    rotation: Number(video.tags?.rotate || 0) || 0
  };
}
