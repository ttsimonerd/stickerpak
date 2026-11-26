package com.stickerpak.app;

import android.content.ContentProvider;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.UriMatcher;
import android.content.res.AssetFileDescriptor;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.text.TextUtils;

import java.io.File;
import java.io.FileNotFoundException;
import java.util.Collections;
import java.util.List;

/**
 * The bridge into WhatsApp.
 *
 * WhatsApp discovers sticker apps by querying every provider whose authority
 * ends in ".stickercontentprovider". The column names, URI paths, MIME types
 * and permission below are a wire protocol: renaming any of them makes
 * WhatsApp silently ignore the pack.
 */
public class StickerContentProvider extends ContentProvider {

    public static final String METADATA = "metadata";
    public static final String STICKERS = "stickers";
    public static final String STICKERS_ASSET = "stickers_asset";

    public static final String STICKER_PACK_IDENTIFIER_IN_QUERY = "sticker_pack_identifier";
    public static final String STICKER_PACK_NAME_IN_QUERY = "sticker_pack_name";
    public static final String STICKER_PACK_PUBLISHER_IN_QUERY = "sticker_pack_publisher";
    public static final String STICKER_PACK_ICON_IN_QUERY = "sticker_pack_icon";
    public static final String ANDROID_APP_DOWNLOAD_LINK_IN_QUERY = "android_play_store_link";
    public static final String IOS_APP_DOWNLOAD_LINK_IN_QUERY = "ios_app_download_link";
    public static final String PUBLISHER_EMAIL = "sticker_pack_publisher_email";
    public static final String PUBLISHER_WEBSITE = "sticker_pack_publisher_website";
    public static final String PRIVACY_POLICY_WEBSITE = "sticker_pack_privacy_policy_website";
    public static final String LICENSE_AGREEMENT_WEBSITE = "sticker_pack_license_agreement_website";
    public static final String IMAGE_DATA_VERSION = "image_data_version";
    public static final String AVOID_CACHE = "whatsapp_will_not_cache_stickers";
    public static final String ANIMATED_STICKER_PACK = "animated_sticker_pack";

    public static final String STICKER_FILE_NAME_IN_QUERY = "sticker_file_name";
    public static final String STICKER_FILE_EMOJI_IN_QUERY = "sticker_emoji";
    public static final String STICKER_FILE_ACCESSIBILITY_TEXT_IN_QUERY = "sticker_accessibility_text";

    private static final int METADATA_CODE = 1;
    private static final int METADATA_SINGLE_CODE = 2;
    private static final int STICKERS_CODE = 3;
    private static final int ASSET_CODE = 4;

    private UriMatcher matcher;
    private PackStore store;

    @Override
    public boolean onCreate() {
        Context context = getContext();
        if (context == null) return false;

        String authority = PackStore.authority(context);
        if (!authority.startsWith(context.getPackageName())) {
            throw new IllegalStateException(
                    "Provider authority (" + authority + ") must start with the package name ("
                            + context.getPackageName() + ").");
        }

        matcher = new UriMatcher(UriMatcher.NO_MATCH);
        matcher.addURI(authority, METADATA, METADATA_CODE);
        matcher.addURI(authority, METADATA + "/*", METADATA_SINGLE_CODE);
        matcher.addURI(authority, STICKERS + "/*", STICKERS_CODE);
        matcher.addURI(authority, STICKERS_ASSET + "/*/*", ASSET_CODE);

        store = new PackStore(context);
        return true;
    }

    @Override
    public Cursor query(Uri uri, String[] projection, String selection,
                        String[] selectionArgs, String sortOrder) {
        switch (matcher.match(uri)) {
            case METADATA_CODE:
                return packCursor(uri, store.list());
            case METADATA_SINGLE_CODE: {
                StickerPack pack = store.find(uri.getLastPathSegment());
                return packCursor(uri, pack == null ? Collections.emptyList() : Collections.singletonList(pack));
            }
            case STICKERS_CODE:
                return stickerCursor(uri, uri.getLastPathSegment());
            default:
                throw new IllegalArgumentException("Unknown URI: " + uri);
        }
    }

    private Cursor packCursor(Uri uri, List<StickerPack> packs) {
        MatrixCursor cursor = new MatrixCursor(new String[]{
                STICKER_PACK_IDENTIFIER_IN_QUERY,
                STICKER_PACK_NAME_IN_QUERY,
                STICKER_PACK_PUBLISHER_IN_QUERY,
                STICKER_PACK_ICON_IN_QUERY,
                ANDROID_APP_DOWNLOAD_LINK_IN_QUERY,
                IOS_APP_DOWNLOAD_LINK_IN_QUERY,
                PUBLISHER_EMAIL,
                PUBLISHER_WEBSITE,
                PRIVACY_POLICY_WEBSITE,
                LICENSE_AGREEMENT_WEBSITE,
                IMAGE_DATA_VERSION,
                AVOID_CACHE,
                ANIMATED_STICKER_PACK
        });

        for (StickerPack pack : packs) {
            MatrixCursor.RowBuilder row = cursor.newRow();
            row.add(pack.identifier);
            row.add(pack.name);
            row.add(pack.publisher);
            row.add(pack.trayFile);
            row.add("");
            row.add("");
            row.add("");
            row.add("");
            row.add("");
            row.add("");
            row.add(pack.imageDataVersion);
            row.add(0);
            row.add(pack.animated ? 1 : 0);
        }

        Context context = getContext();
        if (context != null) cursor.setNotificationUri(context.getContentResolver(), uri);
        return cursor;
    }

    private Cursor stickerCursor(Uri uri, String identifier) {
        MatrixCursor cursor = new MatrixCursor(new String[]{
                STICKER_FILE_NAME_IN_QUERY,
                STICKER_FILE_EMOJI_IN_QUERY,
                STICKER_FILE_ACCESSIBILITY_TEXT_IN_QUERY
        });

        StickerPack pack = store.find(identifier);
        if (pack != null) {
            for (Sticker sticker : pack.stickers) {
                cursor.addRow(new Object[]{
                        sticker.file,
                        TextUtils.join(",", sticker.emojis),
                        sticker.accessibilityText
                });
            }
        }

        Context context = getContext();
        if (context != null) cursor.setNotificationUri(context.getContentResolver(), uri);
        return cursor;
    }

    /** Resolve stickers_asset/<pack>/<file> to a real file, or null. */
    private File resolveAssetUri(Uri uri) {
        if (matcher.match(uri) != ASSET_CODE) return null;
        List<String> segments = uri.getPathSegments();
        if (segments.size() != 3) {
            throw new IllegalArgumentException("Expected stickers_asset/<pack>/<file>, got: " + uri);
        }
        return store.resolveAsset(segments.get(1), segments.get(2));
    }

    @Override
    public AssetFileDescriptor openAssetFile(Uri uri, String mode) throws FileNotFoundException {
        File file = resolveAssetUri(uri);
        if (file == null) return null;
        ParcelFileDescriptor descriptor = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY);
        return new AssetFileDescriptor(descriptor, 0, file.length());
    }

    /**
     * Some callers use openFileDescriptor rather than the asset APIs, so the
     * same resolution is exposed here. WhatsApp itself uses assets, but a
     * provider that cannot serve plain openFile() is a broken provider.
     */
    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        File file = resolveAssetUri(uri);
        if (file == null) throw new FileNotFoundException("Unknown sticker asset: " + uri);
        return ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY);
    }

    @Override
    public String getType(Uri uri) {
        switch (matcher.match(uri)) {
            case METADATA_CODE:
                return "vnd.android.cursor.dir/vnd." + PackStore.authority(getContext()) + "." + METADATA;
            case METADATA_SINGLE_CODE:
                return "vnd.android.cursor.item/vnd." + PackStore.authority(getContext()) + "." + METADATA;
            case STICKERS_CODE:
                return "vnd.android.cursor.dir/vnd." + PackStore.authority(getContext()) + "." + STICKERS;
            case ASSET_CODE: {
                String name = uri.getLastPathSegment();
                return name != null && name.endsWith(".png") ? "image/png" : "image/webp";
            }
            default:
                throw new IllegalArgumentException("Unknown URI: " + uri);
        }
    }

    @Override
    public Uri insert(Uri uri, ContentValues values) {
        throw new UnsupportedOperationException("Not supported");
    }

    @Override
    public int delete(Uri uri, String selection, String[] selectionArgs) {
        throw new UnsupportedOperationException("Not supported");
    }

    @Override
    public int update(Uri uri, ContentValues values, String selection, String[] selectionArgs) {
        throw new UnsupportedOperationException("Not supported");
    }
}
