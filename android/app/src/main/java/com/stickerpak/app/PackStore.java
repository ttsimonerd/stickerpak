package com.stickerpak.app;

import android.content.ContentResolver;
import android.content.Context;
import android.net.Uri;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/**
 * Where imported packs live and how a .stickerpak archive becomes one.
 *
 * Layout on disk: filesDir/packs/&lt;identifier&gt;/{pack.json, tray.png, 01.webp, ...}
 * pack.json is the normalised metadata the ContentProvider serves.
 */
final class PackStore {
    private static final String TAG = "PackStore";
    private static final long MAX_ARCHIVE_BYTES = 64L * 1024 * 1024;
    private static final long MAX_JSON_BYTES = 2L * 1024 * 1024;

    private final Context context;
    private final File root;

    PackStore(Context context) {
        this.context = context.getApplicationContext();
        this.root = new File(context.getFilesDir(), "packs");
        if (!root.exists() && !root.mkdirs()) {
            Log.e(TAG, "Could not create " + root);
        }
    }

    File root() {
        return root;
    }

    static String authority(Context context) {
        return context.getPackageName() + ".stickercontentprovider";
    }

    static Uri metadataUri(Context context) {
        return new Uri.Builder()
                .scheme(ContentResolver.SCHEME_CONTENT)
                .authority(authority(context))
                .appendPath("metadata")
                .build();
    }

    List<StickerPack> list() {
        List<StickerPack> packs = new ArrayList<>();
        File[] dirs = root.listFiles();
        if (dirs == null) return packs;
        for (File dir : dirs) {
            if (!dir.isDirectory()) continue;
            File meta = new File(dir, "pack.json");
            if (!meta.isFile()) continue;
            try {
                JSONObject json = new JSONObject(readText(meta, MAX_JSON_BYTES));
                StickerPack pack = new StickerPack(json);
                if (!pack.identifier.isEmpty() && !pack.stickers.isEmpty()) packs.add(pack);
            } catch (Exception e) {
                Log.w(TAG, "Skipping unreadable pack " + dir.getName(), e);
            }
        }
        Collections.sort(packs, (a, b) -> a.name.compareToIgnoreCase(b.name));
        return packs;
    }

    StickerPack find(String identifier) {
        for (StickerPack pack : list()) {
            if (pack.identifier.equals(identifier)) return pack;
        }
        return null;
    }

    File dirFor(String identifier) {
        return new File(root, identifier);
    }

    /** Resolve an asset only if it is a known file of that pack (no traversal). */
    File resolveAsset(String identifier, String fileName) {
        if (identifier == null || fileName == null) return null;
        if (fileName.contains("/") || fileName.contains("\\") || fileName.contains("..")) return null;
        StickerPack pack = find(identifier);
        if (pack == null) return null;
        boolean allowed = pack.trayFile.equals(fileName) || pack.hasStickerFile(fileName);
        if (!allowed) return null;
        File file = new File(dirFor(identifier), fileName);
        return file.isFile() ? file : null;
    }

    void delete(String identifier) {
        deleteRecursive(dirFor(identifier));
        notifyWhatsApp();
    }

    void notifyWhatsApp() {
        try {
            context.getContentResolver().notifyChange(metadataUri(context), null);
        } catch (Exception e) {
            Log.w(TAG, "notifyChange failed", e);
        }
    }

    /**
     * Import a .stickerpak archive. Everything is extracted into a staging
     * folder first; only a structurally valid, single-pack archive is moved
     * into place, so a corrupt file can never leave a half-imported pack.
     */
    StickerPack importFromUri(Uri uri) throws Exception {
        ContentResolver resolver = context.getContentResolver();
        File staging = new File(context.getCacheDir(), "import-" + System.currentTimeMillis());
        if (!staging.mkdirs()) throw new IOException("Cannot create a temporary folder");

        try {
            try (InputStream raw = resolver.openInputStream(uri)) {
                if (raw == null) throw new IOException("Cannot open the selected file");
                unzip(new BufferedInputStream(raw), staging);
            }

            File contentsFile = new File(staging, "contents.json");
            if (!contentsFile.isFile()) {
                throw new IOException("Not a .stickerpak file: contents.json is missing.");
            }

            JSONObject contents = new JSONObject(readText(contentsFile, MAX_JSON_BYTES));
            JSONArray packs = contents.optJSONArray("sticker_packs");
            if (packs == null || packs.length() == 0) {
                throw new IOException("contents.json has no sticker_packs.");
            }
            if (packs.length() > 1) {
                throw new IOException("This archive holds several packs. Import one pack per file.");
            }

            JSONObject packJson = packs.getJSONObject(0);
            String identifier = packJson.optString("identifier", "");
            if (!identifier.matches("[A-Za-z0-9_.-]{1,64}") || identifier.contains("..")) {
                throw new IOException("Invalid pack identifier.");
            }

            File sourceDir = new File(staging, identifier);
            if (!sourceDir.isDirectory()) {
                throw new IOException("Archive is missing the " + identifier + "/ folder.");
            }

            JSONObject meta = normalisePack(packJson, identifier, sourceDir);

            File target = dirFor(identifier);
            deleteRecursive(target);
            if (!sourceDir.renameTo(target)) {
                copyTree(sourceDir, target);
            }

            writeJson(new File(target, "pack.json"), meta);
            StickerPack pack = new StickerPack(meta);
            prune(target, pack);
            notifyWhatsApp();
            return pack;
        } finally {
            deleteRecursive(staging);
        }
    }

    /** Validate the archive's pack and reduce it to the fields the provider needs. */
    private JSONObject normalisePack(JSONObject packJson, String identifier, File sourceDir) throws Exception {
        String tray = packJson.optString("tray_image_file", "tray.png");
        if (!tray.matches("[A-Za-z0-9_.-]{1,64}\\.png") || !new File(sourceDir, tray).isFile()) {
            throw new IOException("Tray icon " + tray + " is missing from the archive.");
        }

        JSONArray stickersJson = packJson.optJSONArray("stickers");
        if (stickersJson == null || stickersJson.length() == 0) {
            throw new IOException("The pack has no stickers.");
        }
        if (stickersJson.length() > 30) {
            throw new IOException("WhatsApp allows at most 30 stickers per pack.");
        }

        JSONArray normalised = new JSONArray();
        long total = 0;
        for (int i = 0; i < stickersJson.length(); i++) {
            JSONObject sticker = stickersJson.getJSONObject(i);
            String file = sticker.optString("image_file", "");
            if (!file.matches("[A-Za-z0-9_.-]{1,64}\\.webp")) {
                throw new IOException("Invalid sticker file name: " + file);
            }
            File actual = new File(sourceDir, file);
            if (!actual.isFile()) {
                throw new IOException("Sticker " + file + " is missing from the archive.");
            }
            total += actual.length();

            JSONObject item = new JSONObject();
            item.put("file", file);
            item.put("emojis", sticker.optJSONArray("emojis") != null
                    ? sticker.optJSONArray("emojis") : new JSONArray());
            item.put("accessibility", sticker.optString("accessibility_text", ""));
            normalised.put(item);
        }

        if (total > 15L * 1024 * 1024) {
            throw new IOException("Pack is larger than 15 MB.");
        }

        JSONObject meta = new JSONObject();
        meta.put("identifier", identifier);
        meta.put("name", packJson.optString("name", identifier));
        meta.put("publisher", packJson.optString("publisher", ""));
        meta.put("animated", packJson.optBoolean("animated_sticker_pack", false));
        meta.put("imageDataVersion", packJson.optString("image_data_version", "1"));
        meta.put("trayFile", tray);
        meta.put("stickers", normalised);
        meta.put("importedAt", System.currentTimeMillis());
        meta.put("sourceVersion", packJson.optString("image_data_version", "1"));
        return meta;
    }

    private void writeJson(File file, JSONObject json) throws Exception {
        try (FileOutputStream out = new FileOutputStream(file)) {
            out.write(json.toString(2).getBytes("UTF-8"));
        }
    }

    /** Remove files the archive carried that no sticker references. */
    private void prune(File dir, StickerPack pack) {
        File[] files = dir.listFiles();
        if (files == null) return;
        for (File file : files) {
            if (file.isDirectory()) continue;
            String name = file.getName();
            if (name.equals("pack.json") || name.equals(pack.trayFile) || pack.hasStickerFile(name)) continue;
            if (!file.delete()) Log.w(TAG, "Could not prune " + name);
        }
    }

    private void unzip(InputStream in, File dest) throws IOException {
        long total = 0;
        byte[] buffer = new byte[64 * 1024];
        String canonicalDest = dest.getCanonicalPath();
        try (ZipInputStream zip = new ZipInputStream(in)) {
            ZipEntry entry;
            while ((entry = zip.getNextEntry()) != null) {
                String name = entry.getName();
                if (entry.isDirectory()) continue;
                if (name.startsWith("/") || name.contains("..") || name.contains("\\")) {
                    throw new IOException("Unsafe path in archive: " + name);
                }
                File out = new File(dest, name);
                if (!out.getCanonicalPath().startsWith(canonicalDest + File.separator)) {
                    throw new IOException("Unsafe path in archive: " + name);
                }
                File parent = out.getParentFile();
                if (parent != null && !parent.exists() && !parent.mkdirs()) {
                    throw new IOException("Cannot create " + parent);
                }
                try (BufferedOutputStream os = new BufferedOutputStream(new FileOutputStream(out))) {
                    int read;
                    while ((read = zip.read(buffer)) > 0) {
                        total += read;
                        if (total > MAX_ARCHIVE_BYTES) throw new IOException("Archive is too large.");
                        os.write(buffer, 0, read);
                    }
                }
            }
        }
    }

    private static String readText(File file, long limit) throws IOException {
        try (InputStream in = new FileInputStream(file)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[8192];
            int read;
            while ((read = in.read(buffer)) > 0) {
                if (out.size() + read > limit) throw new IOException("File too large: " + file.getName());
                out.write(buffer, 0, read);
            }
            return out.toString("UTF-8");
        }
    }

    private static void copyTree(File from, File to) throws IOException {
        if (from.isDirectory()) {
            if (!to.exists() && !to.mkdirs()) throw new IOException("Cannot create " + to);
            File[] children = from.listFiles();
            if (children != null) {
                for (File child : children) copyTree(child, new File(to, child.getName()));
            }
        } else {
            try (InputStream in = new FileInputStream(from);
                 BufferedOutputStream out = new BufferedOutputStream(new FileOutputStream(to))) {
                byte[] buffer = new byte[64 * 1024];
                int read;
                while ((read = in.read(buffer)) > 0) out.write(buffer, 0, read);
            }
        }
    }

    static void deleteRecursive(File file) {
        if (file == null || !file.exists()) return;
        if (file.isDirectory()) {
            File[] children = file.listFiles();
            if (children != null) {
                for (File child : children) deleteRecursive(child);
            }
        }
        if (!file.delete()) Log.w(TAG, "Could not delete " + file);
    }
}
