import fs from 'node:fs';
import path from 'node:path';
import { writeZip } from './zip.js';
import { projectPaths, packContentHash, savePack } from './pack.js';
import { VERSION } from './limits.js';

/**
 * Translate a project into WhatsApp's own `contents.json` schema — the exact
 * field names the WhatsApp Android client and the official sample app parse.
 * Anything extra here would make WhatsApp's parser throw, so nothing extra is
 * added.
 */
export function buildContents(pack) {
  return {
    android_play_store_link: '',
    ios_app_download_link: '',
    sticker_packs: [
      {
        identifier: pack.identifier,
        name: pack.name,
        publisher: pack.publisher,
        tray_image_file: 'tray.png',
        publisher_email: pack.publisherEmail || '',
        publisher_website: pack.publisherWebsite || '',
        privacy_policy_website: pack.privacyPolicyWebsite || '',
        license_agreement_website: pack.licenseAgreementWebsite || '',
        image_data_version: String(pack.imageDataVersion || '1'),
        avoid_cache: false,
        animated_sticker_pack: pack.mode === 'animated',
        stickers: pack.stickers.map((sticker) => ({
          image_file: sticker.file,
          emojis: Array.isArray(sticker.emojis) ? sticker.emojis : [],
          accessibility_text: sticker.accessibilityText || ''
        }))
      }
    ]
  };
}

/** Our own metadata, ignored by WhatsApp and used by the companion app/UI. */
export function buildManifest(pack, { stats } = {}) {
  return {
    format: 'stickerpak/1',
    generatedBy: `stickerpak ${VERSION}`,
    generatedAt: new Date().toISOString(),
    pack: {
      identifier: pack.identifier,
      name: pack.name,
      publisher: pack.publisher,
      mode: pack.mode,
      stickerCount: pack.stickers.length,
      totalBytes: stats?.totalBytes ?? null
    },
    quality: {
      policy: 'lossless-first, highest-quality-that-fits, frames-before-pixels',
      losslessStickers: pack.stickers.filter((s) => s.encoding?.lossless).length,
      stickers: pack.stickers.map((s) => ({
        file: s.file,
        emojis: s.emojis || [],
        source: s.source || null,
        encoding: s.encoding || null
      }))
    }
  };
}

/**
 * Write the exploded folder (handy for adb and for inspection) and the
 * .stickerpak archive that the Android app imports.
 */
export function stagePack(dir, pack, contents) {
  const paths = projectPaths(dir);
  const target = path.join(paths.dist, pack.identifier);
  fs.rmSync(target, { recursive: true, force: true });
  fs.mkdirSync(target, { recursive: true });

  const tray = path.join(paths.assets, 'tray.png');
  if (!fs.existsSync(tray)) {
    throw new Error('Tray icon is missing. Run "stickerpak build" again so it can be generated.');
  }
  fs.copyFileSync(tray, path.join(target, 'tray.png'));

  for (const sticker of pack.stickers) {
    const source = path.join(paths.assets, sticker.file);
    if (!fs.existsSync(source)) {
      throw new Error(`Sticker asset ${sticker.file} is missing from ${paths.assets}.`);
    }
    fs.copyFileSync(source, path.join(target, sticker.file));
  }

  fs.writeFileSync(path.join(target, 'contents.json'), `${JSON.stringify(contents, null, 2)}\n`);
  return target;
}

export function writeArchive(dir, pack, contents, { outFile } = {}) {
  const paths = projectPaths(dir);
  const target = path.join(paths.dist, pack.identifier);
  const entries = [
    { name: 'contents.json', data: Buffer.from(`${JSON.stringify(contents, null, 2)}\n`, 'utf8') },
    { name: 'manifest.json', data: Buffer.from(`${JSON.stringify(buildManifest(pack), null, 2)}\n`, 'utf8') },
    { name: `${pack.identifier}/tray.png`, data: fs.readFileSync(path.join(target, 'tray.png')), store: false }
  ];

  for (const sticker of pack.stickers) {
    entries.push({
      name: `${pack.identifier}/${sticker.file}`,
      data: fs.readFileSync(path.join(target, sticker.file)),
      store: true // WebP is already compressed
    });
  }

  const file = outFile ? path.resolve(outFile) : path.join(paths.dist, `${pack.identifier}.stickerpak`);
  writeZip(entries, file);
  return { file, bytes: fs.statSync(file).size };
}

/** Bump image_data_version only when the actual bytes changed. */
export function syncImageDataVersion(dir, pack) {
  const paths = projectPaths(dir);
  const files = [];
  const tray = path.join(paths.assets, 'tray.png');
  if (fs.existsSync(tray)) files.push({ name: 'tray.png', bytes: fs.statSync(tray).size });
  for (const sticker of pack.stickers) {
    const file = path.join(paths.assets, sticker.file);
    if (fs.existsSync(file)) files.push({ name: sticker.file, bytes: fs.statSync(file).size });
  }
  const hash = packContentHash(pack, files);
  let changed = false;
  if (pack.contentHash && pack.contentHash !== hash) {
    pack.imageDataVersion = String(Number(pack.imageDataVersion || 1) + 1);
    changed = true;
  }
  pack.contentHash = hash;
  savePack(dir, pack);
  return changed;
}
