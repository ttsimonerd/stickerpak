import fs from 'node:fs';
import path from 'node:path';
import { humanBytes, humanDuration } from './ui.js';
import { buildContents, buildManifest } from './export.js';
import { parseWebp } from './webp.js';

/**
 * A single self-contained HTML page for checking every sticker on the
 * backgrounds WhatsApp actually renders them over. Opens in any browser and
 * plays the animated WebPs exactly as WhatsApp would (frame-for-frame).
 */
export function writePreview(dir, pack, { outFile } = {}) {
  const paths = {
    dist: path.join(dir, 'dist'),
    assets: path.join(dir, 'assets')
  };
  const out = outFile || path.join(paths.dist, 'preview.html');
  fs.mkdirSync(path.dirname(out), { recursive: true });

  const relativeRoot = path.relative(path.dirname(out), path.join(dir, 'dist', pack.identifier));

  const cards = pack.stickers
    .map((sticker, i) => {
      const file = path.join(paths.assets, sticker.file);
      let meta = { bytes: 0, frameCount: 0, durationMs: 0, animated: false };
      try {
        meta = { ...parseWebp(fs.readFileSync(file)), bytes: fs.statSync(file).size };
      } catch {
        /* preview must not fail on a broken asset */
      }
      const enc = sticker.encoding || {};
      const badge = enc.lossless ? 'lossless' : `q${enc.quality}`;
      return `
      <article class="card">
        <div class="stage">
          <div class="bg bg-check"><img src="${relativeRoot}/${sticker.file}" alt=""></div>
          <div class="bg bg-light"><img src="${relativeRoot}/${sticker.file}" alt=""></div>
          <div class="bg bg-dark"><img src="${relativeRoot}/${sticker.file}" alt=""></div>
        </div>
        <div class="meta">
          <strong>#${i + 1}</strong>
          <span>${humanBytes(meta.bytes)}</span>
          <span>${meta.animated ? `${meta.frameCount}f` : 'still'}</span>
          <span>${meta.animated ? humanDuration(meta.durationMs) : ''}</span>
          <span class="q ${enc.lossless ? 'lossless' : ''}">${badge}</span>
          <span>${(sticker.emojis || []).join(' ')}</span>
        </div>
      </article>`;
    })
    .join('\n');

  const contents = buildContents(pack);
  const manifest = buildManifest(pack);
  const losslessCount = pack.stickers.filter((s) => s.encoding?.lossless).length;

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${pack.name} — sticker preview</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; font: 14px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
         background: #0b0d10; color: #e6e8eb; }
  header { padding: 28px 24px 12px; }
  h1 { margin: 0 0 4px; font-size: 22px; letter-spacing: -0.01em; }
  .sub { color: #8b929c; }
  .stats { display: flex; gap: 22px; flex-wrap: wrap; margin-top: 14px; }
  .stat b { display: block; font-size: 17px; }
  .stat span { color: #8b929c; font-size: 12px; text-transform: uppercase; letter-spacing: .06em; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 18px; padding: 20px 24px 60px; }
  .card { background: #14181d; border: 1px solid #232a32; border-radius: 14px; overflow: hidden; }
  .stage { display: grid; grid-template-columns: repeat(3, 1fr); }
  .bg { aspect-ratio: 1; display: grid; place-items: center; padding: 6px; }
  .bg img { width: 100%; height: 100%; object-fit: contain; }
  .bg-check { background-image:
      linear-gradient(45deg,#2a3138 25%,transparent 25%,transparent 75%,#2a3138 75%),
      linear-gradient(45deg,#2a3138 25%,#1b2026 25%,#1b2026 75%,#2a3138 75%);
      background-size: 16px 16px; background-position: 0 0, 8px 8px; }
  .bg-light { background: #f7f7f8; }
  .bg-dark { background: #05070a; }
  .meta { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 10px 12px;
          border-top: 1px solid #232a32; color: #9aa2ad; font-size: 12px; }
  .meta strong { color: #e6e8eb; }
  .q { padding: 1px 7px; border-radius: 999px; background: #212933; color: #cfd6df; }
  .q.lossless { background: #123a22; color: #63e08b; }
  h2 { margin: 8px 24px 0; font-size: 14px; color: #8b929c; font-weight: 600;
       text-transform: uppercase; letter-spacing: .07em; }
  pre { margin: 10px 24px; padding: 14px; background: #14181d; border: 1px solid #232a32;
        border-radius: 10px; overflow: auto; font-size: 12px; color: #93a1b1; }
</style>
</head>
<body>
<header>
  <h1>${pack.name}</h1>
  <div class="sub">by ${pack.publisher} · ${pack.mode} pack · 512×512 WebP</div>
  <div class="stats">
    <div class="stat"><b>${pack.stickers.length}</b><span>stickers</span></div>
    <div class="stat"><b>${losslessCount}</b><span>lossless</span></div>
    <div class="stat"><b>${humanBytes(manifest.pack.totalBytes || 0)}</b><span>total</span></div>
    <div class="stat"><b>${contents.sticker_packs[0].identifier}</b><span>identifier</span></div>
  </div>
</header>
<h2>On the backgrounds WhatsApp uses</h2>
<section class="grid">${cards}
</section>
<h2>contents.json (shipped to WhatsApp)</h2>
<pre>${JSON.stringify(contents, null, 2).replace(/</g, '&lt;')}</pre>
</body>
</html>
`;

  fs.writeFileSync(out, html);
  return out;
}
