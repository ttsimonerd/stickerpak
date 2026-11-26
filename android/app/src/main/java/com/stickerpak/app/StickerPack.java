package com.stickerpak.app;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.util.ArrayList;
import java.util.List;

/** An imported pack, as stored on disk and served to WhatsApp. */
final class StickerPack {
    final String identifier;
    final String name;
    final String publisher;
    final boolean animated;
    final String imageDataVersion;
    final String trayFile;
    final List<Sticker> stickers = new ArrayList<>();

    StickerPack(JSONObject json) {
        identifier = json.optString("identifier", "");
        name = json.optString("name", "Sticker pack");
        publisher = json.optString("publisher", "");
        animated = json.optBoolean("animated", false);
        imageDataVersion = json.optString("imageDataVersion", "1");
        trayFile = json.optString("trayFile", "tray.png");

        JSONArray array = json.optJSONArray("stickers");
        if (array != null) {
            for (int i = 0; i < array.length(); i++) {
                JSONObject item = array.optJSONObject(i);
                if (item != null) stickers.add(new Sticker(item));
            }
        }
    }

    boolean hasStickerFile(String fileName) {
        for (Sticker sticker : stickers) {
            if (sticker.file.equals(fileName)) return true;
        }
        return false;
    }

    long totalBytes(File packDir) {
        long total = 0;
        for (Sticker sticker : stickers) {
            total += new File(packDir, sticker.file).length();
        }
        return total + new File(packDir, trayFile).length();
    }

    String subtitle(long bytes) {
        String kind = animated ? "animated" : "static";
        double mb = bytes / (1024.0 * 1024.0);
        return stickers.size() + " " + kind + " sticker" + (stickers.size() == 1 ? "" : "s")
                + " · " + String.format(java.util.Locale.US, "%.2f MB", mb);
    }
}
