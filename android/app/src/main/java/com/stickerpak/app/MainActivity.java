package com.stickerpak.app;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.os.Bundle;
import android.view.LayoutInflater;
import android.view.View;
import android.widget.Button;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import java.io.File;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Import .stickerpak files and hand the packs to WhatsApp.
 *
 * This screen is deliberately tiny: WhatsApp owns the sticker tray, this app
 * only has to be a valid sticker provider and tell WhatsApp a pack exists.
 */
public class MainActivity extends Activity {

    private static final int REQUEST_IMPORT = 1;
    private static final int REQUEST_ADD = 2;

    private final ExecutorService io = Executors.newSingleThreadExecutor();

    private PackStore store;
    private LinearLayout packList;
    private TextView versionFooter;
    private TextView emptyState;
    private TextView status;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_main);

        store = new PackStore(this);
        packList = findViewById(R.id.packList);
        versionFooter = findViewById(R.id.versionFooter);
        versionFooter.setText(getString(R.string.version_footer, BuildConfig.VERSION_NAME));
        versionFooter.setOnClickListener(v -> openReleasePage());
        emptyState = findViewById(R.id.emptyState);
        status = findViewById(R.id.status);

        findViewById(R.id.importButton).setOnClickListener(v -> pickArchive());

        render();
        handleIncoming(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIncoming(intent);
    }

    private void pickArchive() {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        try {
            startActivityForResult(intent, REQUEST_IMPORT);
        } catch (ActivityNotFoundException e) {
            showError(getString(R.string.error), "No file picker is available on this device.");
        }
    }

    private void handleIncoming(Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        if (Intent.ACTION_VIEW.equals(action) && intent.getData() != null) {
            importArchive(intent.getData());
        } else if (Intent.ACTION_SEND.equals(action)) {
            Uri stream = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if (stream != null) importArchive(stream);
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQUEST_IMPORT && resultCode == RESULT_OK && data != null && data.getData() != null) {
            importArchive(data.getData());
        } else if (requestCode == REQUEST_ADD && resultCode == RESULT_CANCELED) {
            Toast.makeText(this, R.string.add_failed, Toast.LENGTH_LONG).show();
        }
    }

    private void importArchive(Uri uri) {
        setStatus(getString(R.string.importing));
        io.execute(() -> {
            try {
                StickerPack pack = store.importFromUri(uri);
                runOnUiThread(() -> {
                    setStatus(getString(R.string.imported, pack.name));
                    render();
                });
            } catch (Exception e) {
                String message = e.getMessage() == null ? e.toString() : e.getMessage();
                runOnUiThread(() -> {
                    setStatus("");
                    showError(getString(R.string.import_failed), message);
                });
            }
        });
    }

    private void render() {
        packList.removeAllViews();
        List<StickerPack> packs = store.list();
        emptyState.setVisibility(packs.isEmpty() ? View.VISIBLE : View.GONE);

        LayoutInflater inflater = LayoutInflater.from(this);
        for (StickerPack pack : packs) {
            View card = inflater.inflate(R.layout.item_pack, packList, false);
            TextView name = card.findViewById(R.id.packName);
            TextView meta = card.findViewById(R.id.packMeta);
            ImageView tray = card.findViewById(R.id.trayImage);
            Button add = card.findViewById(R.id.addButton);
            Button delete = card.findViewById(R.id.deleteButton);

            File dir = store.dirFor(pack.identifier);
            name.setText(pack.name);
            meta.setText(pack.subtitle(pack.totalBytes(dir)));

            File trayFile = new File(dir, pack.trayFile);
            if (trayFile.isFile()) {
                tray.setImageBitmap(BitmapFactory.decodeFile(trayFile.getPath()));
            }

            add.setOnClickListener(v -> addToWhatsApp(pack));
            delete.setOnClickListener(v -> confirmDelete(pack));
            packList.addView(card);
        }
    }

    private void addToWhatsApp(StickerPack pack) {
        Intent intent = new Intent("com.whatsapp.intent.action.ENABLE_STICKER_PACK");
        intent.putExtra("sticker_pack_id", pack.identifier);
        intent.putExtra("sticker_pack_authority", PackStore.authority(this));
        intent.putExtra("sticker_pack_name", pack.name);
        try {
            startActivityForResult(intent, REQUEST_ADD);
        } catch (ActivityNotFoundException e) {
            showError(getString(R.string.add_failed_title), getString(R.string.whatsapp_missing));
        }
    }

    private void confirmDelete(StickerPack pack) {
        new AlertDialog.Builder(this)
                .setTitle(pack.name)
                .setMessage(R.string.delete_confirm)
                .setNegativeButton(android.R.string.cancel, null)
                .setPositiveButton(R.string.delete, (dialog, which) -> {
                    store.delete(pack.identifier);
                    setStatus(getString(R.string.deleted, pack.name));
                    render();
                })
                .show();
    }

    private void openReleasePage() {
        Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(getString(R.string.release_url)));
        try {
            startActivity(intent);
        } catch (ActivityNotFoundException e) {
            showError(getString(R.string.error), getString(R.string.no_browser));
        }
    }

    private void setStatus(String message) {
        status.setText(message);
        status.setVisibility(message.isEmpty() ? View.GONE : View.VISIBLE);
    }

    private void showError(String title, String message) {
        new AlertDialog.Builder(this)
                .setTitle(title)
                .setMessage(message)
                .setPositiveButton(android.R.string.ok, null)
                .show();
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        io.shutdownNow();
    }
}
