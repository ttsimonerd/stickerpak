# The Android companion app

WhatsApp does not import sticker files directly. It asks a **sticker app** for packs through a
`ContentProvider`, and the user confirms each pack with an explicit "Add sticker pack" action. This app
is that sticker app: it holds imported `.stickerpak` files, serves them over the exact contract WhatsApp
expects, and triggers WhatsApp's add-pack sheet.

It has no third-party dependencies, no AndroidX, no analytics and no network permission.

## What WhatsApp requires (and where it lives)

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

## Build

Requirements: JDK 17–21 (not 25 — AGP 8.x rejects it) and Android SDK platform 34.

```bash
cd android
echo "sdk.dir=$HOME/Android/Sdk" > local.properties   # or set ANDROID_HOME
./gradlew assembleDebug
# → app/build/outputs/apk/debug/app-debug.apk
```

A prebuilt debug APK is included at `android/stickerpak-debug.apk`.

Install it:

```bash
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
```

The debug APK is signed with the standard debug key, which is fine for sideloading. For a release build,
add a signing config to `app/build.gradle.kts` (or build from Android Studio).

## Use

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

## Updating

The app and the CLI version separately. Updating the CLI on the computer never requires touching the
phone: the app only reads `.stickerpak` files, and that format is stable.

When the app itself changes, replace the APK. Android installs the new copy over the old one and keeps
`filesDir/packs/`, so imported packs survive. Two routes:

- **Obtainium** (recommended, set up once): install [Obtainium](https://obtainium.imranr.dev/),
  *Add app*, paste `https://github.com/ttsimonerd/stickerpak`. It watches that repository's GitHub
  Releases, notifies you, and hands the APK to Android's installer. Background checks default to every
  six hours (*Settings → Updates*).
- **Manual**: open the release page on the phone, download `stickerpak-<version>.apk`, tap it, confirm;
  or `adb install -r stickerpak-<version>.apk` over USB.

Both depend on one rule Android enforces itself: an APK can replace an installed app only if it has the
same package id (`com.stickerpak.app`), a higher `versionCode` (the workflow uses the run number) and
the **same signing certificate**.

The default release path is debug-signed, and the debug key is generated fresh on every CI run, so a
debug-signed release cannot install over an earlier one — Android reports
`INSTALL_FAILED_UPDATE_INCOMPATIBLE` and the only way in is uninstall (which deletes the imported
packs) followed by install. Fix that once:

```bash
android/setup-signing.sh          # creates the key, uploads the four secrets (asks first)
android/setup-signing.sh --yes    # same, no prompt
```

It writes `android/release.keystore` and `android/release-signing.txt` (both git-ignored), prints the
certificate's SHA-256, and uploads `KEYSTORE_BASE64`, `KEYSTORE_PASSWORD`, `KEY_ALIAS` and
`KEY_PASSWORD`. Back both files up: the key is the app's identity, and losing it means installed copies
can never be updated again. The printed fingerprint can also go into Obtainium's *Expected signing
certificate hashes* to pin the first install.

## How import works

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

## Verified behaviour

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

## Verifying the contract

Inspect the packaged manifest:

```bash
aapt2 dump xmltree --file AndroidManifest.xml app/build/outputs/apk/debug/app-debug.apk | grep -A6 "E: provider"
```

Query the provider as WhatsApp would:

```bash
adb shell content query --uri content://com.stickerpak.app.stickercontentprovider/metadata
adb shell content query --uri content://com.stickerpak.app.stickercontentprovider/stickers/mypack
```

The first returns one row per imported pack; the second one row per sticker (`sticker_file_name`,
`sticker_emoji`, `sticker_accessibility_text`).

## Troubleshooting

- **WhatsApp says the pack is invalid** — the pack probably breaks a rule WhatsApp enforces but the CLI
  could not (e.g. fewer than 3 stickers). Run `stickerpak validate <file>`.
- **Pack does not show in WhatsApp's tray** — WhatsApp only lists packs you explicitly added. Open this
  app and tap *Add to WhatsApp*.
- **"WhatsApp could not add this pack"** — WhatsApp is missing, or the pack has fewer than 3 stickers.
- **The pack vanished after reinstalling the app** — packs live in app storage; re-import the
  `.stickerpak` file.
- **`INSTALL_FAILED_UPDATE_INCOMPATIBLE` while updating** — the new APK is signed with a different key
  than the installed app. Uninstall once, install the new APK, re-import the packs, and build later
  releases with the key from `android/setup-signing.sh`.
- **Obtainium downloads an update but Android refuses to install it** — same cause: the downloaded APK
  and the installed app have different signing certificates.
- **A pack you edited does not update in WhatsApp** — `stickerpak build` bumps `image_data_version` when
  sticker bytes change; delete the pack in WhatsApp and add it again after importing the new file.
