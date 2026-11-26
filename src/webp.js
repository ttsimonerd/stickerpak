/**
 * Minimal WebP container reader.
 *
 * Validation has to be exact: WhatsApp rejects a pack for a single wrong byte
 * count or a frame shorter than 8ms, so we parse the real RIFF chunks instead
 * of trusting ffprobe summaries.
 */

const u24 = (buf, off) => buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16);
const u32 = (buf, off) => (buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16) | (buf[off + 3] << 24)) >>> 0;

export function parseWebp(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (buf.length < 16) throw new Error('Not a WebP file (too short).');
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WEBP') {
    throw new Error('Not a WebP file (missing RIFF/WEBP signature).');
  }

  const riffSize = u32(buf, 4) + 8;
  const result = {
    bytes: buf.length,
    riffSize,
    width: 0,
    height: 0,
    animated: false,
    alpha: false,
    loop: 0,
    frameCount: 0,
    durationMs: 0,
    frames: [],
    lossless: false,
    chunks: []
  };

  let off = 12;
  while (off + 8 <= buf.length) {
    const fourcc = buf.toString('ascii', off, off + 4);
    const size = u32(buf, off + 4);
    const dataStart = off + 8;
    const dataEnd = dataStart + size;
    if (dataEnd > buf.length) break;
    result.chunks.push(fourcc);

    switch (fourcc) {
      case 'VP8X': {
        const flags = buf[dataStart];
        result.alpha = (flags & 0x10) !== 0;
        result.animated = (flags & 0x02) !== 0;
        result.width = u24(buf, dataStart + 4) + 1;
        result.height = u24(buf, dataStart + 7) + 1;
        break;
      }
      case 'VP8 ':
      case 'VP8L': {
        if (!result.width) {
          if (fourcc === 'VP8 ') {
            const key = buf.indexOf(Buffer.from([0x9d, 0x01, 0x2a]), dataStart);
            if (key > 0 && key + 7 <= buf.length) {
              result.width = buf.readUInt16LE(key + 3) & 0x3fff;
              result.height = buf.readUInt16LE(key + 5) & 0x3fff;
            }
          } else {
            const bits = buf.readUInt32LE(dataStart + 1);
            result.width = (bits & 0x3fff) + 1;
            result.height = ((bits >> 14) & 0x3fff) + 1;
          }
        }
        result.lossless = fourcc === 'VP8L';
        break;
      }
      case 'ANIM': {
        result.loop = buf.readUInt16LE(dataStart + 4);
        break;
      }
      case 'ANMF': {
        const duration = u24(buf, dataStart + 12);
        result.frames.push({ durationMs: duration });
        result.durationMs += duration;
        result.frameCount += 1;
        break;
      }
      default:
        break;
    }

    off = dataEnd + (size % 2);
  }

  if (!result.frameCount && result.animated) result.frameCount = 1;
  return result;
}
