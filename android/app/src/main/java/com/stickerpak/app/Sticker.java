package com.stickerpak.app;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/** One sticker inside a pack: a .webp file plus its search metadata. */
final class Sticker {
    final String file;
    final List<String> emojis = new ArrayList<>();
    final String accessibilityText;

    Sticker(JSONObject json) {
        file = json.optString("file", "");
        accessibilityText = json.optString("accessibility", "");
        JSONArray array = json.optJSONArray("emojis");
        if (array != null) {
            for (int i = 0; i < array.length() && i < 3; i++) {
                String emoji = array.optString(i, "");
                if (!emoji.isEmpty()) emojis.add(emoji);
            }
        }
    }
}
