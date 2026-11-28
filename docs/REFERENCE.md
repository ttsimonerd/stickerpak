# Reference

Everything that does not belong in a quick start: every command and flag, the pack format,
WhatsApp's published limits, the project layout, the test suite, and how releases are built and
installed.

- [Command reference](#command-reference)
- [Driving the wizard from a script](#driving-the-wizard-from-a-script)
- [WhatsApp's hard limits](#whatsapps-hard-limits)
- [Pack format](#pack-format)
- [Project layout](#project-layout)
- [Tests](#tests)
- [Publishing releases](#publishing-releases)
- [Troubleshooting](#troubleshooting)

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
`list`, `build`, `validate` and `preview`, which then print a single JSON object on stdout and keep
status messages on stderr.

## Driving the wizard from a script

Piped input works, so a script or test can drive the wizard. Answers are read in order: menu, name,
author, folder, type, media, fit, length, emoji, convert, build, preview, done, quit.

```bash
printf '1\nCats\nyou\n./cats\n\n./clips\n\n\n\ny\n\nn\n1\n4\n' | stickerpak wizard
```

When stdin is not a terminal the wizard falls back to plain questions instead of the arrow-key picker,
so nothing depends on having a keyboard.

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
docs/                    QUALITY.md, ANDROID.md and this reference
```

## Tests

```bash
npm test
```

Runs `node --test test/*.test.js`: WebP/RIFF parsing, WhatsApp limit validation (dimensions, frame
counts, durations, tray, emoji, name lengths, mixed packs), zip round-trips including unicode names,
pack creation/renaming/removal, the converter's filter and frame-rate decisions, progress parsing, and
the wizard's path parsing. The fixtures are synthetic WebP/PNG buffers built in
`test/helpers/fixtures.js`, so the unit suite needs neither ffmpeg nor network.

Current state: **47 tests, all passing**.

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

`android/setup-signing.sh` does the whole setup in one command on a fresh machine: it generates the
keystore, prints its SHA-256 and uploads the four secrets with `gh`.

### Install the published APK

Download `stickerpak-<version>.apk` from the release page on the phone (allow "install unknown apps"),
or over USB:

```bash
adb install -r stickerpak-1.0.0.apk
```

### Updating the app

Updating the **CLI** never needs a phone update: the `.stickerpak` format is stable and the app only
reads those files. The **app** changes only when its own release says so, and then a new APK replaces
the old one in place, imported packs intact — provided both are signed with the same key.

[Obtainium](https://obtainium.imranr.dev/) can track the repository's releases and hand each new APK to
Android's installer; the app's footer (`version … · check for updates`) opens the release page for the
manual route. The one-uninstall case for a debug-signed build, and what to do about
`INSTALL_FAILED_UPDATE_INCOMPATIBLE`, are explained in
[docs/ANDROID.md](ANDROID.md#updating).

### Install the published CLI

The release also carries the npm package, so the CLI can be installed without cloning the repo:

```bash
# download stickerpak-<version>.tgz from the release page, then
npm install -g ./stickerpak-<version>.tgz
stickerpak help
```

The tarball contains `bin/`, `src/`, `docs/`, `README.md` and `package.json`, and its version matches
the tag. `stickerpak help` (and `doctor`) report that same version. Nothing else is needed — the only
runtime dependencies are Node 20+ and ffmpeg.

### Version numbers

`android/app/build.gradle.kts` reads `-PversionName` and `-PversionCode`; the workflow fills them from
the tag and run number. Local builds keep the defaults, and `android/build-apk.sh` builds with those
defaults.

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
- **Everything feels slow on a big GIF** — the first rung is deliberately lossless, but it is sampled
  and capped now, so a hopeless case costs seconds. `--no-lossless` drops that rung entirely;
  `--fps 10` and `--duration 5` reduce the frames that have to be encoded.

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

App-side problems (invalid pack, missing WhatsApp, packs lost after reinstall) are covered in
[docs/ANDROID.md](ANDROID.md#troubleshooting).
