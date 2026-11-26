import fs from 'node:fs';

/**
 * Hard limits published by WhatsApp for third-party sticker packs.
 * A pack that breaks one of these is rejected at import time, so every
 * number here is enforced rather than suggested.
 *
 * Sources: WhatsApp/stickers (Android + iOS READMEs), WhatsApp Help Center.
 */
export const KB = 1024;

// package.json is the single source of truth, so a packed tarball reports the
// version it was built as.
export const VERSION = JSON.parse(
  fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')
).version;

export const WHATSAPP = {
  /** Stickers must be exactly this square size, transparent background. */
  stickerSize: 512,
  /** Static sticker ceiling. */
  staticMaxBytes: 100 * KB,
  /** Animated sticker ceiling. */
  animatedMaxBytes: 500 * KB,
  /** Tray icon shelf; a still 96x96 image. */
  traySize: 96,
  trayMaxBytes: 50 * KB,
  /** A pack must hold 3..30 stickers. */
  minStickers: 3,
  maxStickers: 30,
  /** Animated stickers may not run longer than this. */
  maxDurationMs: 10_000,
  /** Every frame must be at least 8ms long, otherwise WhatsApp rejects it. */
  minFrameDurationMs: 8,
  /** Emoji tags per sticker. */
  maxEmojis: 3,
  /** Pack name / publisher string ceilings. */
  maxNameLength: 128,
  maxPublisherLength: 128,
  /** Provider authority suffix the WhatsApp app looks for. */
  providerSuffix: '.stickercontentprovider',
  /** Permission WhatsApp holds over the provider. */
  readPermission: 'com.whatsapp.sticker.READ'
};

/**
 * Defaults chosen for maximum fidelity rather than minimum file size.
 * 15fps is the sweet spot: WhatsApp renders animated WebP frame-for-frame, so
 * every extra frame either costs quality (same byte budget) or adds nothing
 * visible. Users who want more can pass --fps.
 */
export const DEFAULTS = {
  fps: 'auto',
  fit: 'contain',
  maxDurationSeconds: 10,
  allowLossless: true,
  loop: 0,
  compressionLevel: 6
};

export const MEDIA_EXTENSIONS = new Set([
  '.mp4', '.m4v', '.mov', '.webm', '.mkv', '.avi', '.mpeg', '.mpg', '.ts',
  '.gif', '.apng', '.webp', '.png', '.jpg', '.jpeg', '.avif', '.bmp'
]);

export const STATIC_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.avif', '.bmp'
]);

/** Parse "500KB", "480kb", "102400", "1.5MB" into bytes. */
export function parseSize(value, fallback = null) {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'number') return Math.round(value);
  const m = String(value).trim().match(/^([0-9]*\.?[0-9]+)\s*(b|kb|kib|mb|mib)?$/i);
  if (!m) {
    throw Object.assign(new Error(`Invalid size: "${value}". Try 500KB or 512000.`), { kind: 'usage' });
  }
  const n = Number(m[1]);
  const unit = (m[2] || 'b').toLowerCase();
  const mult = unit === 'kb' || unit === 'kib' ? KB : unit === 'mb' || unit === 'mib' ? KB * KB : 1;
  return Math.round(n * mult);
}
