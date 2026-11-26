/** Builders for synthetic WebP/PNG buffers so spec tests need no ffmpeg. */

function writeU24(buf, offset, value) {
  buf[offset] = value & 0xff;
  buf[offset + 1] = (value >> 8) & 0xff;
  buf[offset + 2] = (value >> 16) & 0xff;
}

function chunk(fourcc, payload) {
  const header = Buffer.alloc(8);
  header.write(fourcc, 0, 'ascii');
  header.writeUInt32LE(payload.length, 4);
  const pad = payload.length % 2 ? Buffer.alloc(1) : Buffer.alloc(0);
  return Buffer.concat([header, payload, pad]);
}

/**
 * A structurally valid WebP: VP8X + optional ANIM/ANMF frames.
 * Real pixel data is not needed to exercise container-level validation.
 */
export function makeWebp({
  width = 512,
  height = 512,
  frames = 1,
  frameDurationMs = 66,
  alpha = true,
  loop = 0,
  animated = frames > 1
} = {}) {
  const chunks = [];
  const vp8x = Buffer.alloc(10);
  let flags = 0;
  if (alpha) flags |= 0x10;
  if (animated) flags |= 0x02;
  vp8x[0] = flags;
  writeU24(vp8x, 4, width - 1);
  writeU24(vp8x, 7, height - 1);
  chunks.push(chunk('VP8X', vp8x));

  if (animated) {
    const anim = Buffer.alloc(6);
    anim.writeUInt16LE(loop, 4);
    chunks.push(chunk('ANIM', anim));
    for (let i = 0; i < frames; i++) {
      const anmf = Buffer.alloc(16);
      writeU24(anmf, 6, width - 1);
      writeU24(anmf, 9, height - 1);
      writeU24(anmf, 12, frameDurationMs);
      chunks.push(chunk('ANMF', anmf));
    }
  } else {
    chunks.push(chunk('VP8L', Buffer.alloc(5)));
  }

  const body = Buffer.concat([Buffer.from('WEBP', 'ascii'), ...chunks]);
  const header = Buffer.alloc(8);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(body.length, 4);
  return Buffer.concat([header, body]);
}

/** A buffer that carries PNG signature + IHDR dimensions, enough for tray checks. */
export function makePng({ width = 96, height = 96, padTo = 0 } = {}) {
  const base = Buffer.alloc(8 + 4 + 4 + 13);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(base, 0);
  base.writeUInt32BE(13, 8);
  base.write('IHDR', 12, 'ascii');
  base.writeUInt32BE(width, 16);
  base.writeUInt32BE(height, 20);
  if (padTo > base.length) return Buffer.concat([base, Buffer.alloc(padTo - base.length)]);
  return base;
}
