# stickerpak

A quality-first WhatsApp sticker pack maker for the terminal, plus an Android app that pushes the
packs into WhatsApp.

Most sticker apps fill the screen with ads and then wreck your animation: a fixed low frame rate, a
guessed quality setting, two rescales and a crushed file. `stickerpak` spends WhatsApp's 500 KB budget
in a different order — **bit-exact lossless first**, then the highest lossy quality that fits, and only
if neither is possible does it drop frames instead of pixels.

## Contents

- [What you get](#what-you-get)
- [Requirements and install](#requirements-and-install)
- [The wizard](#the-wizard)
- [Command-line quick start](#command-line-quick-start)
- [Command reference](#command-reference)
- [How quality is chosen](#how-quality-is-chosen)
- [Building the Android app](#building-the-android-app)
- [Using the Android app](#using-the-android-app)
- [WhatsApp's hard limits](#whatsapps-hard-limits)
- [Pack format](#pack-format)
- [Project layout](#project-layout)
- [Tests](#tests)
- [Publishing releases](#publishing-releases)
- [Troubleshooting](#troubleshooting)
- [License](#license)

## What you get

- **`stickerpak`** — a zero-dependency Node CLI with an interactive wizard on top. MP4, MOV, WebM, MKV,
  GIF, APNG, animated WebP, PNG and JPEG in; WhatsApp-ready 512×512 animated/still WebP out.
- **`android/`** — a small Android app (no AndroidX, no analytics, no network permission) that imports a
  `.stickerpak` file and serves it to WhatsApp through the official sticker ContentProvider contract.
- **`docs/QUALITY.md`** and **`docs/ANDROID.md`** — the same quality and Android guides as below,
  as standalone documents.

## Requirements and install

- Node.js 20+
- `ffmpeg` and `ffprobe` with libwebp (any distro build has it)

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

## The wizard

Run `stickerpak` with no arguments and it asks you everything, one question at a time:

```
  stickerpak v1.0.0 · sticker pack wizard
  WhatsApp stickers at full quality. Just answer the questions.

What do you want to do?
  › 1  Create a new sticker pack  guided, step by step
    2  Work on an existing pack  1 found here
    3  Check that ffmpeg is ready
    4  Quit

step 1/5  The basics
──────────────────────────────────────────────────────
? Pack name, as it appears in WhatsApp [Cats]
? Your name or handle (the publisher) [you]

  Where should the pack live?
  ~/projects
    clips/         12 media
    finished/      stickerpak: Old Cats
    ✔ Use this folder  ~/projects
  › + New folder here…  cats
    ⌨ Type a path instead…
  ↑↓ move · → open · Enter pick · n new folder · / type a path · q back

step 3/5  Your media
──────────────────────────────────────────────────────
? Drop in videos, GIFs or images (folder ok, "b" browse, "p" pick files; Enter to go back) ./clips
  3 animations

step 5/5  Ready to convert
──────────────────────────────────────────────────────
  pack       Cats
  folder     /home/you/cats
  publisher  you
  stickers   3 file(s), animated
  fit        whole frame, transparent padding
  length     up to 10s each
  emojis     😹 🐱

? Start converting? [Y/n]
```

A folder holding more than six clips opens a checkbox list before converting (everything ticked):
Space toggles a file, `a` and `n` select or clear all, Enter converts the ticked ones, `q` goes back.
Press `p` at the media prompt to open the same list for any folder — useful when one folder mixes a
few clips you want with a dozen you do not.

Folders are picked, not typed: arrow keys move, `→` or Enter walks into a folder, `..` goes up, and
`n` creates a new one. Every row shows what is inside it — how many media files, or which pack it
already holds — because that is how you recognise the right folder. `/` switches to typing a path, `q`
backs out, and when stdin is not a terminal (scripts, pipes) the wizard falls back to the plain
question, so nothing about the wizard depends on having a keyboard.

While it converts, one line stays live at the bottom: a bar that fills with real work — ffmpeg's own
frame count for the file in flight, not a timer — plus which file is encoding, how many are done, what
the ladder is trying right now (lossless, `q87`, a lower frame rate), the size of that attempt, and how
long the file has been running. Animated WebP is written in one go at the end, so those encodes are
tracked from ffmpeg's per-frame filter log instead, which the encoder throttles to its real speed.
Then it tells you which sticker was lossless and offers the next move (add more, build, preview,
validate, remove). Every answer has a sensible default, so you can hold
Enter through the whole thing; `Ctrl+C` at any prompt exits without creating or changing anything.

It is a front door to the same commands below — `stickerpak wizard` opens it explicitly, and
`stickerpak <pack-folder>` drops you straight into an existing pack. Piped input works too, so a
script or test can drive it (answers in order: menu, name, author, folder, type, media, fit, length,
emoji, convert, build, preview, done, quit):

```bash
printf '1\nCats\nyou\n./cats\n\n./clips\n\n\n\ny\n\nn\n1\n4\n' | stickerpak wizard
```

## Command-line quick start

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

`stickerpak build` validates against every published rule, writes
`dist/<identifier>.stickerpak`, and optionally an HTML preview that shows the stickers on the white,
black and patterned backgrounds WhatsApp renders them over.

## Command reference

| Command | What it does |
| --- | --- |
| `stickerpak` | Guided wizard (also `wizard` and `setup`; `stickerpak <folder>` opens that pack when the folder holds `pack.json`) |
| `new <folder>` | Create a pack project (`--name`, `--author`, `--static`/`--animated`) |
| `add <folder> <files…>` | Convert media and append stickers |
| `list <folder>` | Sizes, lengths, frame counts, quality, emoji (`ls`) |
| `remove <folder> <n…>` | Delete stickers and renumber the rest (`rm`, `--all`) |
| `build <folder>` | Validate and produce `dist/<id>.stickerpak` (`--preview`, `--tray`, `-o`, `--force`) |
| `validate <target>` | Check a project folder or a built archive against WhatsApp's spec (`check`) |
| `preview <folder>` | Write `dist/preview.html` (`--open` opens it) |
| `probe <file…>` | Inspect source media |
| `info <file.stickerpak>` | Inspect a built archive |
| `doctor` | Check ffmpeg/WebP support |
| `help` | Full usage text |

`new` options:

| Flag | Effect |
| --- | --- |
| `--name "Text"` | Pack name shown in WhatsApp (default: folder name) |
| `--author "Text"` | Publisher shown in WhatsApp (alias: `--publisher`) |
| `--static` / `--animated` | Lock the pack type up front instead of detecting it on first add |
| `--email`, `--website` | Optional contact fields carried into `contents.json` |

`add` options worth knowing:

| Flag | Effect |
| --- | --- |
| `--emojis 😀,😁` | Up to 3 emoji tags (WhatsApp search) |
| `--fps <n\|auto\|keep>` | `auto` = 15 for video, native delays for GIF/APNG/animated WebP |
| `--fit contain\|cover` | Transparent letterbox (default) or crop to fill |
| `--duration <sec>` | Keep the first N seconds (10s is WhatsApp's ceiling) |
| `--start <sec>` | Skip into the source |
| `--speed <x>` | Retime, e.g. `0.5` or `2` |
| `--quality <1-100>` | Bypass the ladder and force one quality |
| `--budget <size>` | Override the size ceiling, e.g. `500KB` |
| `--no-lossless` | Skip the bit-exact attempt (faster) |
| `--loop <n>` | Loop count for the animation (default 0 = forever) |
| `--preset <name>` | libwebp encoder preset hint, e.g. `picture`, `photo`, `icon` (advanced) |
| `--accessibility "Text"` | Accessibility label stored per sticker |
| `--force` | Keep a sticker even if it breaks the size limit |

`build` options: `-o <file>` (write the archive elsewhere), `--tray <image>` (your own tray icon,
resized to 96×96), `--preview` (also write `dist/preview.html`), `--force` (build despite validation
errors).

`preview` options: `--open` (launch the file) and `--out <file>` (write it somewhere else).

Global options, accepted by every command: `--no-color`, `--color`, `--quiet`/`-q` (hide per-encode
detail), `--ffmpeg <path>`, `--ffprobe <path>`, `--help`/`-h`. `--json` is honoured by `new`, `add`,
`list`, `build`, `validate` and `preview`, which then print a single JSON object on stdout.

## How quality is chosen

An animated WhatsApp sticker gets **512×512 pixels, 10 seconds and 500 KB**. That budget is the whole
problem: 500 KB is roughly a single mediocre screenshot per second of a busy clip. Every sticker tool
makes a choice about where that budget goes. This section explains the choice `stickerpak` makes and
how to verify it.

### Why most animated stickers look bad

The usual pipeline is:

1. decode the video at some fixed low fps (8–12),
2. upscale/crop to 512×512 with a fast bilinear scaler,
3. encode WebP at a hardcoded quality (often 50–70),
4. if it is still too big, lower the quality again.

Each step throws away information the budget did not require losing. A second rescale compounds
resampling error. A hardcoded quality is blind: one clip fits at `q92` and another needs `q70`, and the
tool does not look. Resampling GIFs to a fixed frame rate duplicates frames, which wastes budget on
identical images while shifting the timing the artist chose.

### The ladder

`src/convert.js` tries, in order, and stops at the first result that fits:

**1. Lossless (bit-exact)**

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

**2. Highest quality that fits**

If lossless is over budget, we search instead of guessing:

```
q=100  → still too big?
binary search over q in [0,99], keeping the largest q whose output ≤ budget
```

About seven encodes per sticker, each measured on disk. The outcome is the maximum quality the byte
budget can pay for, per sticker, per frame count. On a 4-second 720p clip that search lands at `q86`
(497 KB); a neighbouring clip at half the motion can land at `q95` for the same budget.

**3. Frames before pixels**

If even `q=0` does not fit, the encoder lowers the frame rate (×0.8, 0.66, 0.5, 0.4, 0.3, 0.25, floor
5 fps) and restarts the quality search. A 15 fps `q95` sticker looks dramatically better than a 30 fps
`q30` one: temporal detail degrades gracefully (the eye accepts slightly steppy motion), while
macroblock and chroma artifacts are immediately visible on a sticker.

The report distinguishes these outcomes via `policy`: `lossless`, `quality-max`, `temporal-priority` or
`best-effort`, and `add` prints *"frame rate reduced to keep quality"* when it happens.

### The scaler

```
scale=W:H:force_original_aspect_ratio=decrease:flags=lanczos+accurate_rnd+full_chroma_int
pad=512:512:(ow-iw)/2:(oh-ih)/2:color=#00000000
```

- **lanczos** — sharpest resampler ffmpeg has; keeps edges crisp instead of smearing them.
- **`accurate_rnd`** — accurate rounding instead of truncation in the resample path, avoiding a
  systematic −0.5 LSB bias.
- **`full_chroma_int`** — full chroma interpolation instead of the cheap fast path.
- **exactly one scale operation** per sticker, straight to the final size.
- `--fit cover` crops to fill instead of letterboxing; the crop is centred and applied after the single
  scale.

Padding is genuinely transparent (`#00000000`), not white or black, so stickers sit correctly on
WhatsApp's white, dark and patterned chat backgrounds.

### Alpha and colour

- WebP stores alpha losslessly even in lossy mode, so transparency survives the lossy path untouched.
- Videos without alpha that are letterboxed still get an alpha channel (needed for the transparent
  padding); `--fit cover` skips it when the source has none, saving bytes.
- Lossy WebP always subsamples chroma to 4:2:0 — that is a format property, not a setting. The only way
  to avoid it is the lossless rung, which is precisely why it is tried first.

### GIF timing

GIF delays are the author's timing. `--fps auto` therefore passes animated GIF/APNG/WebP timing through
(the `fps` filter is omitted) instead of resampling to a fixed rate. This both preserves the look and
saves bytes: no duplicated frames.

WhatsApp requires every frame to be at least 8 ms. If a source carries shorter delays (some GIFs use
4 ms), the encoder re-samples at 50 fps, which is legal and visually indistinguishable.

### Measured results

On ffmpeg 6.1.1, 512×512, WhatsApp limits:

| Source | Lossless | Chosen output | Frames | Policy |
| --- | --- | --- | --- | --- |
| `clip.mp4` 1280×720, 4 s, 30 fps, 1.50 MB | 2.05 MB ✗ | **q86, 497 KB** | 60 @ 15 fps | `quality-max` |
| `loop.gif` 400×400, 2 s, 10 fps, 131 KB | **156 KB ✓** | lossless 156 KB | 20 @ native | `lossless` |
| `loop2.gif` 500×500, 2 s, 12.5 fps, 264 KB | **162 KB ✓** | lossless 162 KB | 24 @ native | `lossless` |
| Same `clip.mp4` with `--duration 1 --fps 24` | 794 KB ✗ | **q100, 375 KB** | 24 @ 24 fps | `quality-max` |
| `--budget 90KB` on the same clip | over | **q13, 89.9 KB** | 60 @ 15 fps | `quality-max` |
| `--budget 40KB` on the same clip | over | **q0, 33.6 KB** | 30 @ 10 fps | `temporal-priority` |

### Verifying it yourself

Decode the sticker with an independent WebP decoder and compare it with a reference frame produced by
the same ffmpeg filter chain:

```bash
# reference frame, no WebP involved
ffmpeg -i loop.gif -vf "setsar=1,scale=512:512:force_original_aspect_ratio=decrease:\
flags=lanczos+accurate_rnd+full_chroma_int,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=#00000000,\
format=bgra" -frames:v 1 -c:v png ref.png

# compare with the sticker (Pillow decodes animated WebP)
python3 - <<'PY'
from PIL import Image
import hashlib

ref = Image.open('ref.png').convert('RGBA')
webp = Image.open('mypack/assets/01.webp'); webp.seek(0)
act = webp.convert('RGBA')

digest = lambda im: hashlib.md5(im.tobytes()).hexdigest()
print('identical:', digest(ref) == digest(act))
print('frames in sticker:', webp.n_frames)
PY
```

Caveat when writing your own comparison: Pillow's `ImageChops.difference(...).getbbox()` on an RGBA
image only inspects alpha, so it reports "no difference" even when RGB differs. Compare md5 of
`tobytes()` (or per-channel statistics) for a trustworthy answer — that is how the numbers above were
produced.

### Honest limits

- **Lossy still subsamples chroma.** At 512×512 and `q86`+ this is invisible in practice, but it is not
  bit-exact. Lossless is the only zero-loss mode and it does not always fit.
- **The 500 KB ceiling is hard.** A 10-second photographic clip cannot be lossless; the tool maximises
  quality within the ceiling rather than pretending otherwise.
- **No background removal.** Automatic matting damages edges, and the brief here is fidelity. Crop with
  `--fit cover` or pre-cut the subject with alpha before encoding.
- **fps above source is pointless.** `--fps 30` on a 12 fps GIF duplicates frames and spends budget on
  nothing; the tool honours the request but the ladder will find a lower quality because of it.

## Building the Android app

WhatsApp does not import sticker files directly. It asks a **sticker app** for packs through a
`ContentProvider`, and the user confirms each pack with an explicit "Add sticker pack" action. This app
is that sticker app: it holds imported `.stickerpak` files, serves them over the exact contract WhatsApp
expects, and triggers WhatsApp's add-pack sheet.

It has no third-party dependencies, no AndroidX, no analytics and no network permission.

### Requirements

| Tool | Version | Notes |
| --- | --- | --- |
| JDK | 17–21 | AGP 8.7.3 rejects JDK 25; JDK 21 is the safest choice |
| Android SDK Platform | 34 | `sdkmanager "platforms;android-34" "build-tools;34.0.0"` |
| Gradle | via `./gradlew` | wrapper pins 8.11.1 and downloads it on first run |
| Internet | first build only | Gradle distribution + AGP + Android SDK artifacts |

Install the SDK pieces if you do not have them (skip if Android Studio is already set up):

```bash
export ANDROID_HOME=$HOME/Android/Sdk
$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager \
  "platform-tools" "platforms;android-34" "build-tools;34.0.0" \
  "cmdline-tools;latest"
```

### Build

```bash
cd android
echo "sdk.dir=$HOME/Android/Sdk" > local.properties   # or export ANDROID_HOME instead
./gradlew assembleDebug
# → app/build/outputs/apk/debug/app-debug.apk
```

`local.properties` is git-ignored; either it or `ANDROID_HOME` must point at the SDK.

If your default `java` is too new, point Gradle at a JDK 17–21 instead of changing your system Java:

```bash
JAVA_HOME=/path/to/jdk-21 ./gradlew assembleDebug
```

Fully explicit variant (what was used to verify this build):

```bash
cd android
JAVA_HOME=/path/to/jdk-21 ANDROID_HOME=/path/to/android-sdk \
  ./gradlew assembleDebug --no-daemon
```

### One-step script

`android/build-apk.sh` checks the JDK (17–21, with `javac`), finds the SDK and platform 34, writes
`local.properties` when it is missing, then runs Gradle:

```bash
android/build-apk.sh                        # debug APK
android/build-apk.sh --install              # build, then adb install -r
android/build-apk.sh --release              # release APK (needs a signing config)
android/build-apk.sh --clean                # gradle clean first
android/build-apk.sh --java-home /path/to/jdk-21
```

When something is missing it says what and how to fix it instead of failing inside Gradle, and it
prints the APK path plus the `adb install` command when it succeeds.

A prebuilt debug APK is included at `android/stickerpak-debug.apk` (about 35 KB), so you can skip
building entirely if you only want to install it.

### Build from Android Studio

**File → Open →** select the `android/` folder, let Gradle sync (it will fetch AGP 8.7.3 and the SDK 34
platform), then **Run ▶** with a phone or emulator selected. The APK lands in the same
`app/build/outputs/apk/debug/` directory.

### Install

```bash
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
# or the prebuilt one
adb install -r android/stickerpak-debug.apk
```

The debug APK is signed with the standard debug key, which is fine for sideloading.

### Release build

Add a signing config to `android/app/build.gradle.kts` (or use Android Studio's *Generate Signed
Bundle / APK*), then:

```bash
cd android
./gradlew assembleRelease   # → app/build/outputs/apk/release/app-release-unsigned.apk
# or: android/build-apk.sh --release
```

Without a signing config the release APK is unsigned (`app-release-unsigned.apk`); sign it with
`apksigner` or let Android Studio do it. `minSdk` is 24, `targetSdk` 34, namespace and application id
`com.stickerpak.app`.

### What WhatsApp requires (and where it lives)

| Requirement | Implementation |
| --- | --- |
| Provider authority `<applicationId>.stickercontentprovider` | `AndroidManifest.xml` |
| `android:exported="true"` + `android:readPermission="com.whatsapp.sticker.READ"` | `AndroidManifest.xml` |
| Paths `metadata`, `metadata/<id>`, `stickers/<id>`, `stickers_asset/<id>/<file>` | `StickerContentProvider` |
| Cursor columns such as `sticker_pack_identifier`, `animated_sticker_pack`, `sticker_file_name` | `StickerContentProvider` |
| MIME `image/webp` for stickers, `image/png` for the tray | `StickerContentProvider.getType` |
| Add flow `com.whatsapp.intent.action.ENABLE_STICKER_PACK` | `MainActivity.addToWhatsApp` |

Column names, URI paths and the permission are a wire protocol. Renaming any of them makes WhatsApp
silently ignore the pack.

## Using the Android app

1. Build a pack on the computer: `stickerpak build mypack --preview`
2. Get `dist/mypack.stickerpak` onto the phone:
   ```bash
   adb push dist/mypack.stickerpak /sdcard/Download/
   ```
   or share it through any messenger / cloud drive.
3. Open the file — the app is registered for `VIEW`/`SEND` with zip MIME types — or open the app and
   press **Import .stickerpak**.
4. Press **Add to WhatsApp**. WhatsApp opens its sticker sheet; tap **Add**.
5. The pack now appears in WhatsApp's sticker tray. Removing it from this app does not remove it from
   WhatsApp; that is done in WhatsApp itself.

### How import works

`PackStore.importFromUri` unzips into a cache staging folder, parses `contents.json`, validates the pack
(identifier, tray, up to 30 sticker files, ≤ 64 MB archive, ≤ 2 MB `contents.json`), normalises the metadata into `pack.json`, moves the
folder into `filesDir/packs/<identifier>/`, and notifies WhatsApp that the pack list changed. A corrupt
or hostile archive fails before anything is moved into place; entry names containing `..`, `/` or `\`
are rejected, as are files that are not referenced by the pack.

On disk:

```
filesDir/packs/<identifier>/
  pack.json        normalised metadata (identifier, name, publisher, animated, imageDataVersion, stickers)
  tray.png         96×96
  01.webp …        the stickers
```

### Verified behaviour

On an Android 14 (API 34) emulator this exact APK was installed, given a built `.stickerpak`, and
checked with the same ContentProvider queries WhatsApp performs:

- `metadata` returned one row: `sticker_pack_identifier=final_pack`, `animated_sticker_pack=1`,
  `image_data_version=1`, tray `tray.png`.
- `stickers/final_pack` returned three rows with `sticker_file_name` and `sticker_emoji`.
- `stickers_asset/final_pack/01.webp` served bytes **md5-identical** to the built sticker, and the tray
  served as PNG.
- Path traversal (`..%2F..%2Fpack.json`) and unknown file names are rejected.
- Reading the provider as an ordinary app without `com.whatsapp.sticker.READ` is denied — the
  permission is actually enforced.

The one path not exercised in that run is the WhatsApp hand-off itself (WhatsApp was not installed on
the emulator); it uses the documented `com.whatsapp.intent.action.ENABLE_STICKER_PACK` intent and falls
back to a clear error when WhatsApp is missing.

### Verifying the contract yourself

Inspect the packaged manifest:

```bash
aapt2 dump xmltree --file AndroidManifest.xml \
  android/app/build/outputs/apk/debug/app-debug.apk | grep -A6 "E: provider"
```

Query the provider as WhatsApp would:

```bash
adb shell content query --uri content://com.stickerpak.app.stickercontentprovider/metadata
adb shell content query --uri content://com.stickerpak.app.stickercontentprovider/stickers/mypack
```

The first returns one row per imported pack; the second one row per sticker (`sticker_file_name`,
`sticker_emoji`, `sticker_accessibility_text`).

## WhatsApp's hard limits

| Rule | Value |
| --- | --- |
| Sticker size | exactly 512×512 px, transparent |
| Still sticker | WebP, ≤ 100 KB |
| Animated sticker | animated WebP, ≤ 500 KB |
| Animation length | ≤ 10 s, each frame ≥ 8 ms |
| Stickers per pack | 3 – 30 |
| Mixing still + animated | not allowed |
| Tray icon | PNG, 96×96, ≤ 50 KB |
| Packs per app | ≤ 10 |
| Pack name / publisher | ≤ 128 characters |
| Emoji tags per sticker | ≤ 3 |

`stickerpak build` enforces all of these and refuses to ship a pack WhatsApp would reject.

## Pack format

A pack project is a folder:

```
cats/
  pack.json
  assets/
    tray.png          96×96 PNG, generated from the first sticker unless you supply one
    01.webp           512×512 sticker
    01.poster.png     first frame, used for the tray and thumbnails (not shipped)
    02.webp
    …
  dist/
    cats.stickerpak   built archive
    cats/             staged copy of the archive contents
    preview.html      with --preview
```

`pack.json`:

```json
{
  "formatVersion": 1,
  "generator": "stickerpak 1.0.0",
  "identifier": "cats",
  "name": "Cats",
  "publisher": "you",
  "mode": "animated",
  "publisherEmail": "",
  "publisherWebsite": "",
  "privacyPolicyWebsite": "",
  "licenseAgreementWebsite": "",
  "imageDataVersion": "1",
  "contentHash": "",
  "tray": "assets/tray.png",
  "stickers": [
    {
      "file": "01.webp",
      "poster": "01.poster.png",
      "emojis": ["😹"],
      "accessibilityText": "",
      "source": "clip.mp4",
      "sourcePath": "/home/you/clip.mp4",
      "encoding": { "mode": "lossy", "quality": 86, "fps": 15, "frames": 60, "lossless": false },
      "addedAt": "2026-11-26T00:00:00.000Z"
    }
  ]
}
```

A `.stickerpak` is a plain zip:

```
contents.json                 WhatsApp's exact schema
manifest.json                 build metadata (generator, timestamp, counts)
cats/tray.png                 96×96 PNG
cats/01.webp …                the stickers
```

`contents.json` carries `android_play_store_link`, `ios_app_download_link` and one entry per pack with
`identifier`, `name`, `publisher`, `tray_image_file`, `publisher_email`, `publisher_website`,
`privacy_policy_website`, `license_agreement_website`, `image_data_version`, `avoid_cache`,
`animated_sticker_pack` and `stickers[{ image_file, emojis, accessibility_text }]`.

`build` bumps `image_data_version` only when the sticker set or any file size changed (it hashes the
file names and byte counts), so WhatsApp refreshes a pack you re-import without invalidating one you
did not.

## Project layout

```
bin/stickerpak.js        CLI entry point
src/wizard.js            the interactive wizard (drives the commands below)
src/picker.js            arrow-key folder picker used by the wizard
src/cli.js               command parsing and the commands themselves
src/convert.js           the quality ladder (lossless → quality search → frame trade)
src/ffmpeg.js            ffmpeg/ffprobe discovery, capability probing, encoder calls
src/probe.js             media introspection (dimensions, fps, duration, alpha)
src/webp.js              RIFF/VP8X/ANMF parser used for exact validation
src/validate.js          WhatsApp spec checks
src/pack.js              pack project model (pack.json + assets/)
src/export.js            contents.json, .stickerpak archive, cache-version bumps
src/zip.js               dependency-free zip reader/writer
src/tray.js              96×96 tray icon generation
src/preview.js           HTML preview on WhatsApp's backgrounds
src/limits.js            WhatsApp limits, defaults, size parsing
src/ui.js                colours, icons, tables, humanised sizes
src/proc.js              child-process helper
android/                 companion app (Java, no third-party dependencies)
.github/workflows/       release workflow (builds the APK, publishes it on a tag push)
test/                    node:test suite
docs/                    QUALITY.md and ANDROID.md (same guides as above)
```

## Tests

```bash
npm test
```

Runs `node --test test/*.test.js`: WebP/RIFF parsing, WhatsApp limit validation (dimensions, frame
counts, durations, tray, emoji, name lengths, mixed packs), zip round-trips including unicode names,
pack creation/renaming/removal, the converter's filter and frame-rate decisions, and the wizard's path
parsing. The fixtures are synthetic WebP/PNG buffers built in `test/helpers/fixtures.js`, so the unit
suite needs neither ffmpeg nor network.

Current state: **31 tests, all passing**.

End-to-end checks that do use ffmpeg:

```bash
node bin/stickerpak.js doctor
node bin/stickerpak.js probe clip.mp4 loop.gif
node bin/stickerpak.js add cats clip.mp4 loop.gif --emojis "😹,🐱"
node bin/stickerpak.js validate cats/dist/cats.stickerpak
```

## Publishing releases

`.github/workflows/android-release.yml` builds the APK on GitHub and attaches it to a Release. Nothing
needs to be installed locally beyond git.

### Upload the project

```bash
git init -b main
git add -A
git commit -m "stickerpak 1.0.0"

# with the GitHub CLI, which creates the remote and pushes in one go:
gh repo create stickerpak --public --source=. --push

# or make the repository on github.com and wire it up by hand:
git remote add origin git@github.com:<you>/stickerpak.git
git push -u origin main
```

`.gitignore` already excludes `android/app/build`, `android/.gradle`, `dist/`, `local.properties` and
any keystore, so only sources and docs go up.

### Cut a release

```bash
git tag v1.0.0
git push origin v1.0.0
```

On that tag push the workflow:

1. sets up JDK 21 on `ubuntu-24.04` and uses the runner's preinstalled Android SDK, adding
   platform 34 and build-tools 34.0.0 to it,
2. builds the APK with `versionName` = the tag without `v` (`1.0.0`) and an increasing `versionCode`
   from the run number,
3. copies it to `stickerpak-<version>.apk`, then packs the CLI with `npm pack` as
   `stickerpak-<version>.tgz` (the runner's `package.json` version is set from the tag; nothing is
   committed back), and uploads both files as one workflow artifact (Actions → the run),
4. creates the GitHub Release for the tag, titled `stickerpak <version>`, with generated release notes
   and the APK plus CLI tarball attached. Re-running a tag job uploads over the existing assets
   instead of failing.

**Actions → Android APK → Run workflow** does the same build without publishing a release — useful for
testing the workflow before tagging.

### Signed or debug-signed

The default path needs no secrets: without a signing key the workflow ships the **debug-signed** APK,
which installs normally by sideloading (Android only refuses different signatures, not debug ones).

To publish a properly signed release APK, create a keystore and add four repository secrets under
**Settings → Secrets and variables → Actions**:

```bash
keytool -genkeypair -v -keystore release.keystore -alias stickerpak \
  -keyalg RSA -keysize 2048 -validity 10000
base64 -w0 release.keystore > release.keystore.b64        # macOS: base64 -i release.keystore -o release.keystore.b64
```

| Secret | Value |
| --- | --- |
| `KEYSTORE_BASE64` | the contents of `release.keystore.b64` |
| `KEYSTORE_PASSWORD` | keystore password |
| `KEY_ALIAS` | `stickerpak` |
| `KEY_PASSWORD` | key password |

With `KEYSTORE_BASE64` set, the workflow runs `assembleRelease` with that key and attaches the signed
`app-release.apk`; the run log says which variant it shipped. Keep the keystore backed up and out of
the repository — `*.jks`, `*.keystore` and `*.keystore.b64` are git-ignored.

### Install the published APK

Download `stickerpak-<version>.apk` from the release page on the phone (allow "install unknown apps"),
or over USB:

```bash
adb install -r stickerpak-1.0.0.apk
```

### Updating the app

Two things version separately, and only one of them lives on the phone. Updating the **CLI** on the
computer never needs a phone update: the `.stickerpak` format is stable and the app only reads those
files. The **app** changes only when its own release says so, and then the new APK replaces the old one
in place — imported packs survive.

For the app, the low-effort path is [Obtainium](https://obtainium.imranr.dev/), an open-source updater
for apps installed outside the Play Store. Install it once, *Add app*, paste
`https://github.com/ttsimonerd/stickerpak`, and it checks that repository's releases in the background
(every six hours by default) and offers the new APK with a notification. Tapping **Update** hands the
download to Android's normal installer — no release page, no file to find. Without Obtainium: download
`stickerpak-<version>.apk` from the release page on the phone and open it, or `adb install -r` over USB.

Either way Android only accepts the replacement if it is signed with the same key as the installed
copy. That is what `android/setup-signing.sh` is for: run it once on the computer and it creates
`android/release.keystore`, prints the certificate's SHA-256, and uploads `KEYSTORE_BASE64`,
`KEYSTORE_PASSWORD`, `KEY_ALIAS` and `KEY_PASSWORD` to the repository:

```bash
android/setup-signing.sh        # asks first; --yes for scripts
```

Every release built after that carries one identity and updates in place. Releases built without it are
debug-signed with a key GitHub generates per run — two such APKs never match — so the first properly
signed release has to follow one uninstall of the installed build (packs go with it; re-import the
`.stickerpak` files) and every update after that is a tap.

### Install the published CLI

The release also carries the npm package, so the CLI can be installed without cloning the repo:

```bash
# download stickerpak-1.0.0.tgz from the release page, then
npm install -g ./stickerpak-1.0.0.tgz
stickerpak help
```

The tarball contains `bin/`, `src/`, `docs/`, `README.md` and `package.json`, and its version matches the
tag. `stickerpak help` (and `doctor`) report that same version. Nothing else is needed — the only
runtime dependencies are Node 20+ and ffmpeg.

### Version numbers

`android/app/build.gradle.kts` reads `-PversionName` and `-PversionCode`; the workflow fills them from
the tag and run number. Local builds keep the defaults (`1.0.0`, `1`), and
`android/build-apk.sh` builds with those defaults.

The CLI's version lives in `package.json`; `src/limits.js` reads it from there, so bumping
`package.json` is all it takes for the source build, and the release workflow overrides it with the tag
for the packed tarball.

## Troubleshooting

### CLI

- **`ffmpeg was not found`** — install ffmpeg, or pass `--ffmpeg /path/to/ffmpeg`.
- **`This ffmpeg build has no WebP encoder`** — install a build with libwebp; `stickerpak doctor`
  reports which of `libwebp` / `libwebp_anim` is missing.
- **Sticker is over budget** — shorten it with `--duration`, or lower `--fps`. The CLI says when it had
  to reduce the frame rate to protect quality.
- **"WhatsApp packs cannot mix static and animated stickers"** — start a second pack for the stills, or
  re-encode them as animations. The wizard offers to skip the odd ones out.
- **Pack rejected by WhatsApp** — run `stickerpak validate <file>`; it reports the exact rule and byte
  count that failed.
- **Pack never appears in WhatsApp** — check the app is installed, the pack has ≥ 3 stickers, and that
  you tapped *Add to WhatsApp* (WhatsApp requires an explicit per-pack action).
- **A pack you edited does not update in WhatsApp** — `stickerpak build` bumps `image_data_version`
  when sticker bytes change; delete the pack in WhatsApp and add it again after importing the new file.

### Android build

- **`Unsupported class file major version` / AGP rejects the JDK** — you are on JDK 22+. Build with
  `JAVA_HOME=/path/to/jdk-21 ./gradlew assembleDebug`.
- **`SDK location not found`** — create `android/local.properties` with `sdk.dir=/path/to/Android/Sdk`,
  or export `ANDROID_HOME`.
- **`Failed to install the following Android SDK packages` / missing platform 34** — install
  `platforms;android-34` and `build-tools;34.0.0` with `sdkmanager`.
- **Gradle download fails offline** — the wrapper needs `gradle-8.11.1-bin.zip` once; build online
  first, or install Gradle 8.11.1 and run `gradle assembleDebug`.
- **`INSTALL_FAILED_UPDATE_INCOMPATIBLE`** — the phone already has the app signed with a different key:
  `adb uninstall com.stickerpak.app` and install again, then build future releases with the key from
  `android/setup-signing.sh` so this does not happen again.

### Android app

- **WhatsApp says the pack is invalid** — the pack probably breaks a rule WhatsApp enforces but the CLI
  could not (e.g. fewer than 3 stickers). Run `stickerpak validate <file>`.
- **"WhatsApp could not add this pack"** — WhatsApp is missing, or the pack has fewer than 3 stickers.
- **The pack vanished after reinstalling the app** — packs live in app storage; re-import the
  `.stickerpak` file.

## License

MIT
