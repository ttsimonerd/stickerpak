import fs from 'node:fs';
import path from 'node:path';
import { parseWebp } from './webp.js';
import { WHATSAPP } from './limits.js';
import { log, c, humanBytes } from './ui.js';

const WEBP_SIGNATURE = 'RIFF';

export function isPng(buf) {
  return buf.length > 8 && buf.readUInt32BE(0) === 0x89504e47;
}

export function pngSize(buf) {
  if (!isPng(buf)) return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function looksLikeWebp(buf) {
  return buf.length > 12 && buf.toString('ascii', 0, 4) === WEBP_SIGNATURE && buf.toString('ascii', 8, 12) === 'WEBP';
}

/**
 * Validate a pack against WhatsApp's published limits.
 *
 * `contents` is the WhatsApp-shaped JSON (contents.json) and `files` maps
 * archive-relative paths to buffers. This is the same code path used for a
 * project folder and for a built .stickerpak, so both are checked identically.
 */
export function validatePack({ contents, files }) {
  const errors = [];
  const warnings = [];
  const packs = contents?.sticker_packs;
  if (!Array.isArray(packs) || packs.length === 0) {
    errors.push('contents.json has no sticker_packs array.');
    return { errors, warnings, stats: null };
  }

  if (packs.length > 10) {
    errors.push(`A sticker app may expose at most 10 packs (found ${packs.length}).`);
  }

  let totalBytes = 0;
  let totalStickers = 0;

  for (const pack of packs) {
    const id = pack?.identifier || '';
    const prefix = packs.length > 1 ? `[${id || 'pack'}] ` : '';

    if (!id) errors.push(`${prefix}identifier is empty.`);
    if (id.includes('/') || id.includes('..')) errors.push(`${prefix}identifier must not contain "/" or "..".`);
    if (!pack.name) errors.push(`${prefix}name is empty.`);
    if (!pack.publisher) errors.push(`${prefix}publisher is empty.`);
    if (pack.name && pack.name.length > WHATSAPP.maxNameLength) {
      errors.push(`${prefix}name is ${pack.name.length} characters; WhatsApp allows ${WHATSAPP.maxNameLength}.`);
    }
    if (pack.publisher && pack.publisher.length > WHATSAPP.maxPublisherLength) {
      errors.push(`${prefix}publisher is ${pack.publisher.length} characters; WhatsApp allows ${WHATSAPP.maxPublisherLength}.`);
    }
    if (!pack.image_data_version) errors.push(`${prefix}image_data_version is empty.`);
    if (!pack.tray_image_file) errors.push(`${prefix}tray_image_file is empty.`);

    const stickers = Array.isArray(pack.stickers) ? pack.stickers : [];
    totalStickers += stickers.length;

    if (stickers.length < WHATSAPP.minStickers) {
      errors.push(
        `${prefix}pack has ${stickers.length} sticker(s); WhatsApp requires at least ${WHATSAPP.minStickers}.`
      );
    }
    if (stickers.length > WHATSAPP.maxStickers) {
      errors.push(
        `${prefix}pack has ${stickers.length} stickers; WhatsApp allows at most ${WHATSAPP.maxStickers}.`
      );
    }

    // Tray icon.
    if (pack.tray_image_file) {
      const trayBuf = files.get(`${id}/${pack.tray_image_file}`) ?? files.get(pack.tray_image_file);
      if (!trayBuf) {
        errors.push(`${prefix}tray icon "${pack.tray_image_file}" is missing from the archive.`);
      } else {
        totalBytes += trayBuf.length;
        const dims = pngSize(trayBuf);
        if (!isPng(trayBuf)) {
          errors.push(`${prefix}tray icon must be a PNG (WhatsApp fetches it as image/png).`);
        } else if (dims.width !== WHATSAPP.traySize || dims.height !== WHATSAPP.traySize) {
          errors.push(
            `${prefix}tray icon is ${dims.width}x${dims.height}; WhatsApp requires exactly ` +
              `${WHATSAPP.traySize}x${WHATSAPP.traySize}.`
          );
        }
        if (trayBuf.length > WHATSAPP.trayMaxBytes) {
          errors.push(
            `${prefix}tray icon is ${humanBytes(trayBuf.length)}; the limit is ${humanBytes(WHATSAPP.trayMaxBytes)}.`
          );
        }
      }
    }

    let animatedSeen = 0;
    let staticSeen = 0;

    stickers.forEach((sticker, index) => {
      const label = `${prefix}sticker ${index + 1}`;
      const name = sticker?.image_file;
      if (!name) {
        errors.push(`${label}: image_file is empty.`);
        return;
      }
      if (name.includes('/') || name.includes('..')) {
        errors.push(`${label}: file name must not contain "/" or "..".`);
        return;
      }
      if (!name.toLowerCase().endsWith('.webp')) {
        errors.push(`${label}: must be a .webp file (found "${name}").`);
      }
      const emojis = Array.isArray(sticker.emojis) ? sticker.emojis : [];
      if (emojis.length > WHATSAPP.maxEmojis) {
        errors.push(`${label}: ${emojis.length} emoji tags; WhatsApp allows at most ${WHATSAPP.maxEmojis}.`);
      }
      if (emojis.length === 0) warnings.push(`${label}: no emoji tags, the sticker will not be searchable.`);

      const buf = files.get(`${id}/${name}`) ?? files.get(name);
      if (!buf) {
        errors.push(`${label}: "${name}" is missing from the archive.`);
        return;
      }
      totalBytes += buf.length;
      if (!looksLikeWebp(buf)) {
        errors.push(`${label}: "${name}" is not a WebP file.`);
        return;
      }

      let meta;
      try {
        meta = parseWebp(buf);
      } catch (err) {
        errors.push(`${label}: unreadable WebP (${err.message}).`);
        return;
      }

      if (meta.animated) animatedSeen += 1;
      else staticSeen += 1;

      if (meta.width !== WHATSAPP.stickerSize || meta.height !== WHATSAPP.stickerSize) {
        errors.push(
          `${label}: is ${meta.width}x${meta.height}; WhatsApp requires exactly ` +
            `${WHATSAPP.stickerSize}x${WHATSAPP.stickerSize}.`
        );
      }

      const limit = meta.animated ? WHATSAPP.animatedMaxBytes : WHATSAPP.staticMaxBytes;
      if (buf.length > limit) {
        errors.push(`${label}: ${humanBytes(buf.length)} exceeds the ${humanBytes(limit)} limit.`);
      } else if (buf.length > limit * 0.95) {
        warnings.push(`${label}: ${humanBytes(buf.length)} is within 5% of the ${humanBytes(limit)} limit.`);
      }

      if (meta.animated) {
        if (meta.durationMs > WHATSAPP.maxDurationMs) {
          errors.push(
            `${label}: runs ${(meta.durationMs / 1000).toFixed(2)}s; WhatsApp allows at most 10s.`
          );
        }
        const shortFrames = meta.frames.filter((f) => f.durationMs < WHATSAPP.minFrameDurationMs);
        if (shortFrames.length) {
          errors.push(
            `${label}: ${shortFrames.length} frame(s) are shorter than ${WHATSAPP.minFrameDurationMs}ms; ` +
              `WhatsApp rejects these.`
          );
        }
        if (meta.frameCount < 2) {
          warnings.push(`${label}: is marked animated but has ${meta.frameCount} frame(s).`);
        }
      }
    });

    if (animatedSeen && staticSeen) {
      errors.push(
        `${prefix}mixes ${animatedSeen} animated and ${staticSeen} static stickers; ` +
          `WhatsApp packs must be one or the other.`
      );
    }
    if (pack.animated_sticker_pack === true && staticSeen > 0) {
      errors.push(`${prefix}animated_sticker_pack is true but static stickers are present.`);
    }
    if (pack.animated_sticker_pack === false && animatedSeen > 0) {
      errors.push(`${prefix}animated_sticker_pack is false but animated stickers are present.`);
    }
  }

  return {
    errors,
    warnings,
    stats: {
      packs: packs.length,
      stickers: totalStickers,
      totalBytes
    }
  };
}

/** Collect a project folder into the {contents, files} shape used by validatePack. */
export function collectFromProject(projectDir, contents) {
  const files = new Map();
  const pack = contents.sticker_packs[0];
  const id = pack.identifier;
  const walk = (dir, prefix) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, `${prefix}${entry.name}/`);
      else files.set(`${prefix}${entry.name}`, fs.readFileSync(full));
    }
  };
  walk(path.join(projectDir, id), '');
  return { contents, files };
}

export function printValidation(result, { verbose = true } = {}) {
  if (result.errors.length) {
    for (const error of result.errors) log.fail(c.red(error));
  }
  if (result.warnings.length && verbose) {
    for (const warning of result.warnings) log.warn(c.yellow(warning));
  }
  if (!result.errors.length) {
    const s = result.stats;
    log.ok(
      c.green(
        `Valid WhatsApp pack — ${s.stickers} sticker(s), ${humanBytes(s.totalBytes)} total, ` +
          `no spec violations.`
      )
    );
  }
  return result.errors.length === 0;
}
