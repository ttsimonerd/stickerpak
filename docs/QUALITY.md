# How the quality budget is spent

An animated WhatsApp sticker gets **512×512 pixels, 10 seconds and 500 KB**. That budget is the whole
problem: 500 KB is roughly a single mediocre screenshot per second of a busy clip. Every sticker tool
makes a choice about where that budget goes. This document explains the choice `stickerpak` makes and
how to verify it.

## Why most animated stickers look bad

The usual pipeline is:

1. decode the video at some fixed low fps (8–12),
2. upscale/crop to 512×512 with a fast bilinear scaler,
3. encode WebP at a hardcoded quality (often 50–70),
4. if it is still too big, lower the quality again.

Each step throws away information the budget did not require losing. A second rescale compounds
resampling error. A hardcoded quality is blind: one clip fits at `q92` and another needs `q70`, and the
tool does not look. Resampling GIFs to a fixed frame rate duplicates frames, which wastes budget on
identical images while shifting the timing the artist chose.

## The ladder

`src/convert.js` tries, in order, and stops at the first result that fits:

### 1. Lossless (bit-exact)

```
-lossless 1 -quality 100 -compression_level 6, pixel format bgra
```

`bgra` matters: feeding YUV to a lossless encoder would round-trip RGB through YUV 4:2:0 and quietly
lose chroma. With `bgra` the encoder sees exactly the RGB(A) we produced, and WebP lossless preserves
it. The frame data is then bit-identical to the input of the encoder — the only loss is whatever the
mandatory 512×512 scaler did, once, with lanczos.

Short loops, flat colours, screen recordings, memes and simple GIFs routinely fit. Verified on a
3-second 400×400 GIF: 156 KB lossless, decoded back to RGBA byte-for-byte identical to the reference
frame (md5 match, 0/262,144 pixels different).

### 2. Highest quality that fits

If lossless is over budget, we search instead of guessing:

```
q=100  → still too big?
binary search over q in [0,99], keeping the largest q whose output ≤ budget
```

About seven encodes per sticker, each measured on disk. The outcome is the maximum quality the byte
budget can pay for, per sticker, per frame count. On a 4-second 720p clip that search lands at `q86`
(497 KB); a neighbouring clip at half the motion can land at `q95` for the same budget.

### 3. Frames before pixels

If even `q=0` does not fit, the encoder lowers the frame rate (×0.8, 0.66, 0.5, 0.4, 0.3, 0.25, floor
5 fps) and restarts the quality search. A 15 fps `q95` sticker looks dramatically better than a 30 fps
`q30` one: temporal detail degrades gracefully (the eye accepts slightly steppy motion), while macroblock
and chroma artifacts are immediately visible on a sticker.

The report distinguishes these outcomes via `policy`: `lossless`, `quality-max`, `temporal-priority` or
`best-effort`, and `add` prints *"frame rate reduced to keep quality"* when it happens.

## The scaler

```
scale=W:H:force_original_aspect_ratio=decrease:flags=lanczos+accurate_rnd+full_chroma_int
pad=512:512:(ow-iw)/2:(oh-ih)/2:color=#00000000
```

- **lanczos** — sharpest resampler ffmpeg has; keeps edges crisp instead of smearing them.
- **`accurate_rnd`** — accurate rounding instead of truncation in the resample path, avoiding a
  systematic −0.5 LSB bias.
- **`full_chroma_int`** — full chroma interpolation instead of the cheap fast path.
- **exactly one scale operation** per sticker, straight to the final size.
- `-fit cover` crops to fill instead of letterboxing; the crop is centred and applied after the single
  scale.

Padding is genuinely transparent (`#00000000`), not white or black, so stickers sit correctly on
WhatsApp's white, dark and patterned chat backgrounds.

## Alpha and colour

- WebP stores alpha losslessly even in lossy mode, so transparency survives the lossy path untouched.
- Videos without alpha that are letterboxed still get an alpha channel (needed for the transparent
  padding); `-fit cover` skips it when the source has none, saving bytes.
- Lossy WebP always subsamples chroma to 4:2:0 — that is a format property, not a setting. The only way
  to avoid it is the lossless rung, which is precisely why it is tried first.

## GIF timing

GIF delays are the author's timing. `--fps auto` therefore passes animated GIF/APNG/WebP timing through
(`fps` filter omitted) instead of resampling to a fixed rate. This both preserves the look and saves
bytes: no duplicated frames.

WhatsApp requires every frame to be at least 8 ms. If a source carries shorter delays (some GIFs use
4 ms), the encoder re-samples at 50 fps, which is legal and visually indistinguishable.

## Measured results

On ffmpeg 6.1.1, 512×512, WhatsApp limits:

| Source | Lossless | Chosen output | Frames | Policy |
| --- | --- | --- | --- | --- |
| `clip.mp4` 1280×720, 4 s, 30 fps, 1.50 MB | 2.05 MB ✗ | **q86, 497 KB** | 60 @ 15 fps | `quality-max` |
| `loop.gif` 400×400, 2 s, 10 fps, 131 KB | **156 KB ✓** | lossless 156 KB | 20 @ native | `lossless` |
| `loop2.gif` 500×500, 2 s, 12.5 fps, 264 KB | **162 KB ✓** | lossless 162 KB | 24 @ native | `lossless` |
| Same `clip.mp4` with `--duration 1 --fps 24` | 794 KB ✗ | **q100, 375 KB** | 24 @ 24 fps | `quality-max` |

## Verifying it yourself

Decode the sticker with an independent WebP decoder and compare with a reference frame produced by the
same ffmpeg filter chain:

```bash
# reference frame, no WebP involved
ffmpeg -i loop.gif -vf "setsar=1,scale=512:512:force_original_aspect_ratio=decrease:\
flags=lanczos+accurate_rnd+full_chroma_int,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=#00000000,\
format=bgra" -frames:v 1 -c:v png ref.png

# compare with the sticker (Pillow decodes animated WebP)
python3 - <<'PY'
from PIL import Image, ImageChops
ref = Image.open('ref.png').convert('RGBA')
webp = Image.open('mypack/assets/01.webp'); webp.seek(0)
act = webp.convert('RGBA')
print('identical:', ImageChops.difference(ref, act).getbbox() is None)
print('frames in sticker:', webp.n_frames)
PY
```

Caveat when writing your own comparison: Pillow's `getbbox()` on an RGBA image only inspects alpha, so
it reports "no difference" even when RGB differs. Compare md5 of `tobytes()` (or per-channel statistics)
for a trustworthy answer — that is how the numbers above were produced.

## Honest limits

- **Lossy still subsamples chroma.** At 512×512 and `q86`+ this is invisible in practice, but it is not
  bit-exact. Lossless is the only zero-loss mode and it does not always fit.
- **The 500 KB ceiling is hard.** A 10-second photographic clip cannot be lossless; the tool maximises
  quality within the ceiling rather than pretending otherwise.
- **No background removal.** Automatic matting damages edges, and the brief here is fidelity. Crop with
  `--fit cover` or pre-cut the subject with alpha before encoding.
- **fps above source is pointless.** `--fps 30` on a 12 fps GIF duplicates frames and spends budget on
  nothing; the tool honours the request but the ladder will find a lower quality because of it.
