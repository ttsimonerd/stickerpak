import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { VERSION } from './limits.js';

export const PACK_FILE = 'pack.json';
export const ASSETS = 'assets';
export const TRAY = 'tray.png';

export class PackError extends Error {
  constructor(message) {
    super(message);
    this.kind = 'usage';
  }
}

/** Identifier-safe slug: no slashes, no dots, no path traversal. */
export function slugify(name, fallback = 'sticker_pack') {
  const slug = String(name || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '_')
    .replace(/-+/g, '_')
    .slice(0, 40)
    .replace(/^_+|_+$/g, '');
  if (slug) return slug;
  const hash = crypto.createHash('sha1').update(String(name || fallback)).digest('hex').slice(0, 6);
  return `${fallback}_${hash}`;
}

export function projectPaths(dir) {
  const root = path.resolve(dir);
  return {
    root,
    packFile: path.join(root, PACK_FILE),
    assets: path.join(root, ASSETS),
    tray: path.join(root, ASSETS, TRAY),
    dist: path.join(root, 'dist')
  };
}

export function packExists(dir) {
  return fs.existsSync(projectPaths(dir).packFile);
}

export function createPack(dir, { name, publisher, mode = 'auto', animated = null }) {
  const paths = projectPaths(dir);
  if (fs.existsSync(paths.packFile)) {
    throw new PackError(`${paths.packFile} already exists — pick another folder or run "stickerpak add".`);
  }
  fs.mkdirSync(paths.assets, { recursive: true });

  const resolvedMode = animated === true ? 'animated' : animated === false ? 'static' : mode;
  const pack = {
    formatVersion: 1,
    generator: `stickerpak ${VERSION}`,
    identifier: slugify(name),
    name: String(name || 'My Sticker Pack').slice(0, 128),
    publisher: String(publisher || 'Unknown').slice(0, 128),
    mode: resolvedMode,
    publisherEmail: '',
    publisherWebsite: '',
    privacyPolicyWebsite: '',
    licenseAgreementWebsite: '',
    imageDataVersion: '1',
    contentHash: '',
    tray: null,
    stickers: []
  };
  savePack(dir, pack);
  return pack;
}

export function loadPack(dir) {
  const paths = projectPaths(dir);
  if (!fs.existsSync(paths.packFile)) {
    throw new PackError(
      `No sticker pack project at ${paths.root}.\n` +
        `  Create one first:  stickerpak new <folder> --name "Pack name" --author "You"`
    );
  }
  let pack;
  try {
    pack = JSON.parse(fs.readFileSync(paths.packFile, 'utf8'));
  } catch (err) {
    throw new PackError(`Could not read ${paths.packFile}: ${err.message}`);
  }
  pack.stickers ||= [];
  pack.mode ||= 'auto';
  return pack;
}

export function savePack(dir, pack) {
  const paths = projectPaths(dir);
  fs.mkdirSync(paths.root, { recursive: true });
  fs.mkdirSync(paths.assets, { recursive: true });
  const ordered = {
    formatVersion: 1,
    generator: `stickerpak ${VERSION}`,
    identifier: pack.identifier,
    name: pack.name,
    publisher: pack.publisher,
    mode: pack.mode,
    publisherEmail: pack.publisherEmail || '',
    publisherWebsite: pack.publisherWebsite || '',
    privacyPolicyWebsite: pack.privacyPolicyWebsite || '',
    licenseAgreementWebsite: pack.licenseAgreementWebsite || '',
    imageDataVersion: String(pack.imageDataVersion || '1'),
    contentHash: pack.contentHash || '',
    tray: pack.tray || null,
    stickers: pack.stickers
  };
  fs.writeFileSync(paths.packFile, `${JSON.stringify(ordered, null, 2)}\n`);
  return ordered;
}

export function nextStickerName(pack) {
  return `${String(pack.stickers.length + 1).padStart(2, '0')}.webp`;
}

export function addSticker(dir, pack, record) {
  const paths = projectPaths(dir);
  pack.stickers.push(record);
  savePack(dir, pack);
  return {
    index: pack.stickers.length,
    absolute: path.join(paths.assets, record.file)
  };
}

/** Remove by 1-based indices, then rename remaining assets back to a dense 01..NN set. */
export function removeStickers(dir, pack, indices) {
  const paths = projectPaths(dir);
  const doomed = new Set(indices);
  const removed = pack.stickers.filter((_, i) => doomed.has(i + 1));
  // Delete before renumbering: afterwards those file names belong to other
  // stickers and deleting them would destroy the wrong one.
  for (const sticker of removed) {
    fs.rmSync(path.join(paths.assets, sticker.file), { force: true });
    if (sticker.poster) fs.rmSync(path.join(paths.assets, sticker.poster), { force: true });
  }
  pack.stickers = pack.stickers.filter((_, i) => !doomed.has(i + 1));
  compactAssets(paths.assets, pack);
  if (pack.stickers.length === 0) {
    pack.mode = 'auto';
    pack.tray = null;
  }
  savePack(dir, pack);
  return removed;
}

export function compactAssets(assetsDir, pack) {
  const staged = [];
  pack.stickers.forEach((sticker, i) => {
    const stem = String(i + 1).padStart(2, '0');
    const moves = [{ from: sticker.file, to: `${stem}.webp`, key: 'file' }];
    if (sticker.poster) moves.push({ from: sticker.poster, to: `${stem}.poster.png`, key: 'poster' });

    for (const [n, move] of moves.entries()) {
      const source = path.join(assetsDir, move.from);
      if (!fs.existsSync(source)) continue;
      const temp = path.join(assetsDir, `.tmp-${Date.now()}-${i}-${n}-${path.basename(move.to)}`);
      fs.renameSync(source, temp);
      staged.push({ temp, target: move.to, sticker, key: move.key });
    }
  });
  for (const item of staged) {
    fs.renameSync(item.temp, path.join(assetsDir, item.target));
    item.sticker[item.key] = item.target;
  }
}

export function packContentHash(pack, files = []) {
  const hash = crypto.createHash('sha1');
  hash.update(pack.identifier);
  hash.update(String(pack.mode));
  for (const entry of files) {
    hash.update(entry.name);
    hash.update(String(entry.bytes));
  }
  return hash.digest('hex');
}
