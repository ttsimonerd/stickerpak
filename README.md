# stickerpak

A quality-first WhatsApp sticker pack maker for the terminal, plus an Android app that pushes the
packs into WhatsApp.

Most sticker apps fill the screen with ads and then wreck your animation: a fixed low frame rate, a
guessed quality setting, two rescales and a crushed file. `stickerpak` spends WhatsApp's 500 KB budget
in a different order — **bit-exact lossless first**, then the highest lossy quality that fits, and only
if neither is possible does it drop frames instead of pixels.

## Contents

- [What you get](#what-you-get)
- [Install](#install)
- [Quick start](#quick-start)
- [Quality](#quality)
- [Android app](#android-app)
- [Documentation](#documentation)
- [License](#license)

## What you get

- **`stickerpak`** — a zero-dependency Node CLI with an interactive wizard on top. MP4, MOV, WebM, MKV,
  GIF, APNG, animated WebP, PNG and JPEG in; WhatsApp-ready 512×512 animated/still WebP out.
- **`android/`** — a small Android app (no AndroidX, no analytics, no network permission) that imports a
  `.stickerpak` file and serves it to WhatsApp through the official sticker ContentProvider contract.
- **`docs/`** — the quality and Android guides, plus a full reference for commands, the pack format and
  the release pipeline.

## Install

- Node.js 20+
- `ffmpeg` and `ffprobe` with libwebp (any distro build has it; Termux's does too)

```bash
brew install ffmpeg            # macOS
sudo apt install ffmpeg        # Debian/Ubuntu
sudo dnf install ffmpeg        # Fedora
winget install Gyan.FFmpeg     # Windows
```

Check everything is wired up:

```bash
node bin/stickerpak.js doctor
```

```
✓ node                    v24.22.0
✓ ffmpeg                  /usr/bin/ffmpeg
✓ ffprobe                 /usr/bin/ffprobe
✓ animated WebP encoder   libwebp_anim
✓ static WebP encoder     libwebp
✓ ffmpeg build            ffmpeg version 6.1.1-3ubuntu5 Copyright (c) 2000-2023 the FFmpeg developers
✓ round-trip test         512x512, 6 frames
✓ platform                linux x64

Ready. Everything the sticker engine needs is installed.
```

Install the command:

```bash
npm install -g .        # gives you the `stickerpak` command
# or run it in place:
node bin/stickerpak.js --help
```

### Termux (Android)

Yes — it runs on the phone itself, no root and no PC needed. Termux builds `ffmpeg` with
`--enable-libwebp`, so both `libwebp` and `libwebp_anim` are there, and `nodejs-lts` is 20+:

```bash
pkg update && pkg upgrade
pkg install nodejs-lts ffmpeg git
git clone https://github.com/ttsimonerd/stickerpak
cd stickerpak
node bin/stickerpak.js doctor        # every line should tick
npm install -g .                     # optional, gives you `stickerpak`
```

- **Reaching your media** — run `termux-setup-storage` once, then `cd ~/storage/shared/Download` and
  point `stickerpak` at a folder in there. Keeping packs under `~` avoids Android's scoped-storage
  rules entirely.
- **Previewing** — `stickerpak preview <pack> --open` looks for `xdg-open`, which Termux does not ship;
  it warns and prints the HTML path instead. `pkg install termux-api` (plus the Termux:API app) and
  `termux-open <file>` hands it to your browser, or tap the file in a file manager — the preview is
  self-contained and decodes the WebPs in-page, so any phone browser works.
- **Speed** — a phone CPU is slower, but the ladder is bounded: hopeless lossless attempts are rejected
  by sampling, the lossless pass is capped at 120 s, and trials run at libwebp effort 5. A 10 MB GIF
  takes tens of seconds, not tens of minutes.
- **Then import it on the same phone** — `stickerpak build <pack>` writes the `.stickerpak` file; open
  it from the notification, a file manager, or the StickerPak app (see [Android app](#android-app)).

## Quick start

```bash
stickerpak new cats --name "Cats" --author "you"
stickerpak add cats clip.mp4 loop.gif --emojis "😹,🐱"
stickerpak add cats more/          # folders are expanded recursively
stickerpak build cats --preview
```

Real output from `stickerpak add`:

```
→ clip.mp4  1280x720 · 4.00s · 30fps · h264 · 1.50 MB
  lossless  15fps      2.05 MB  over
  q100      15fps       977 KB  over
  q87       15fps       514 KB  over
  q80       15fps       420 KB  ✓ fits
  q83       15fps       456 KB  ✓ fits
  q85       15fps       483 KB  ✓ fits
  q86       15fps       497 KB  ✓ fits
✓ 01.webp  q86  497 KB / 500 KB  ·  15 fps  ·  60 frames  ·  4.00s

→ loop.gif  400x400 · 2.00s · 10fps · gif · 131 KB
  lossless  native      156 KB  ✓ fits
✓ 02.webp  lossless  156 KB / 500 KB  ·  native fps  ·  20 frames  ·  2.00s
  bit-exact: every pixel of the source survived, no lossy WebP pass
```

`stickerpak build` validates against every published rule, writes `dist/<identifier>.stickerpak`, and
optionally an HTML preview that shows the stickers on the white, black and patterned backgrounds
WhatsApp renders them over.

Prefer to be asked? Run `stickerpak` with no arguments:

```
What do you want to do?
  › 1  Create a new sticker pack  guided, step by step
    2  Work on an existing pack  1 found here
    3  Check that ffmpeg is ready
    4  Quit

step 1/5  The basics
? Pack name, as it appears in WhatsApp [Cats]
? Your name or handle (the publisher) [you]

step 5/5  Ready to convert
? Start converting? [Y/n]
```

<img src="docs/images/wizard.png" alt="The stickerpak wizard showing a pack's details and the next-step menu" width="640">

<sub>The wizard after opening an existing pack: pack details, per-sticker encoding, and the next step.</sub>

It walks you through the pack, the folder (with an arrow-key picker), the media (a checkbox list when a
folder holds more than six clips, everything ticked), the fit and the emoji, then shows live progress
and offers the next step. Every answer has a default, so you can hold Enter through it; `Ctrl+C` never
leaves a half-written pack. The same flow is available as flags above, and
[the reference](docs/REFERENCE.md#driving-the-wizard-from-a-script) shows how to pipe answers in for
scripts.

## Quality

An animated WhatsApp sticker gets **512×512 pixels, 10 seconds and 500 KB**. `stickerpak` spends that
budget in strict priority order:

1. **Lossless (bit-exact)** — if the pixels survive compression inside the budget, ship exactly them.
   Short loops, flat colours, memes and screen recordings routinely fit; verified byte-for-byte against
   a reference frame.
2. **Highest quality that fits** — otherwise binary-search libwebp quality with every attempt measured
   on disk, so `q86` and `q95` are found rather than guessed.
3. **Frames before pixels** — if even `q0` is too big, drop the frame rate (calculated from the measured
   bytes, floor 5 fps) instead of crushing the image. A 15 fps `q95` sticker beats a 30 fps `q30` one.

The source is decoded and scaled once into a lossless intermediate that every attempt re-encodes from,
so a 16 MB / 300-frame GIF takes ~29 s rather than 45+ minutes.

How each decision is made, with measured numbers and a script to verify the lossless claim yourself:
**[docs/QUALITY.md](docs/QUALITY.md)**.

## Android app

WhatsApp does not import sticker files directly — it asks a sticker app for packs over a
`ContentProvider`. This is that app: it holds imported `.stickerpak` files, serves them over the exact
contract WhatsApp expects, and triggers WhatsApp's add-pack sheet.

1. Build a pack: `stickerpak build mypack`
2. Get `dist/mypack.stickerpak` onto the phone (`adb push … /sdcard/Download/`, a messenger, a cloud
   drive — anything)
3. Open it, or open the app and press **Import .stickerpak**
4. Press **Add to WhatsApp**, then **Add** in WhatsApp's sticker sheet

<img src="docs/images/android-app.png" alt="The StickerPak Android app with an imported pack, its Add to WhatsApp action, and the version footer" width="300">

<sub>An imported pack in the app, with the version footer that opens the release page.</sub>

The release APK is on the [releases page](https://github.com/ttsimonerd/stickerpak/releases/latest);
[Obtainium](https://obtainium.imranr.dev/) can track it and update in place. Building it yourself,
the signing key, the provider contract and the update rules are covered in
**[docs/ANDROID.md](docs/ANDROID.md)**.

## Documentation

| Document | Contents |
| --- | --- |
| [docs/QUALITY.md](docs/QUALITY.md) | How the 500 KB budget is spent: the ladder, the scaler, alpha, GIF timing, measured results, verification, honest limits |
| [docs/ANDROID.md](docs/ANDROID.md) | Building/signing the app, the WhatsApp contract, how import works, updating, verified behaviour, troubleshooting |
| [docs/REFERENCE.md](docs/REFERENCE.md) | Every command and flag, pack format, WhatsApp's hard limits, project layout, tests, publishing releases, troubleshooting |

## License

MIT
