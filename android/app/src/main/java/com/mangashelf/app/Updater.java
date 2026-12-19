package com.mangashelf.app;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.function.Consumer;

/**
 * Actualizaciones desde la propia app: lee version.json de la release pública «android-latest» de GitHub y, si hay
 * una versión más nueva, descarga el APK y abre el instalador de Android (que siempre pide tu confirmación).
 */
final class Updater {
    private Updater() { }

    private static final String BASE = "https://github.com/Andy1218100/mangashelf/releases/download/android-latest/";
    private static final long AUTO_EVERY_MS = 12L * 3600 * 1000;
    private static final Handler UI = new Handler(Looper.getMainLooper());

    static final class Info {
        final int code;
        final String name;

        Info(int code, String name) {
            this.code = code;
            this.name = name;
        }
    }

    static int currentCode(Context c) {
        try {
            PackageInfo p = c.getPackageManager().getPackageInfo(c.getPackageName(), 0);
            return Build.VERSION.SDK_INT >= 28 ? (int) p.getLongVersionCode() : p.versionCode;
        } catch (Exception e) {
            return 0;
        }
    }

    static String currentName(Context c) {
        try {
            return c.getPackageManager().getPackageInfo(c.getPackageName(), 0).versionName;
        } catch (Exception e) {
            return "?";
        }
    }

    private static HttpURLConnection open(String url) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setInstanceFollowRedirects(true); // GitHub redirige a su servidor de archivos (también https)
        c.setConnectTimeout(15000);
        c.setReadTimeout(60000);
        c.setRequestProperty("User-Agent", "MangaShelf-Android");
        int code = c.getResponseCode();
        if (code == 404) throw new Exception("No hay ninguna versión publicada (¿el repositorio sigue siendo privado?)");
        if (code != 200) throw new Exception("GitHub respondió HTTP " + code);
        return c;
    }

    /** Consulta la última versión publicada (fuera del hilo principal). Devuelve null en cb si falla, con el error en err. */
    static void check(Consumer<Info> cb, Consumer<String> err) {
        new Thread(() -> {
            try {
                HttpURLConnection c = open(BASE + "version.json?t=" + System.currentTimeMillis());
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                try (InputStream in = c.getInputStream()) {
                    byte[] b = new byte[4096];
                    int n;
                    while ((n = in.read(b)) > 0 && out.size() < 10000) out.write(b, 0, n);
                } finally {
                    c.disconnect();
                }
                JSONObject j = new JSONObject(out.toString("UTF-8"));
                Info i = new Info(j.getInt("versionCode"), j.optString("versionName", ""));
                UI.post(() -> cb.accept(i));
            } catch (Exception e) {
                UI.post(() -> err.accept(e.getMessage()));
            }
        }).start();
    }

    /** Al abrir la app, como mucho cada 12 horas: si hay versión nueva, avisa. */
    static void autoCheck(Context c, Consumer<Info> onNew) {
        SharedPreferences sp = c.getSharedPreferences("mangashelf", Context.MODE_PRIVATE);
        long last = sp.getLong("updCheckedAt", 0);
        if (System.currentTimeMillis() - last < AUTO_EVERY_MS) return;
        sp.edit().putLong("updCheckedAt", System.currentTimeMillis()).apply();
        int cur = currentCode(c);
        check(i -> { if (i.code > cur) onNew.accept(i); }, e -> { });
    }

    /** Pregunta y, si aceptas, descarga e instala. */
    static void offer(Activity a, Info i) {
        new AlertDialog.Builder(a).setTitle("Actualización disponible")
                .setMessage("Hay una versión nueva de MangaShelf: " + i.name + " (tienes la " + currentName(a) + ").\n\n"
                        + "Se descarga y Android te pedirá confirmar la instalación. No pierdes tus ajustes.")
                .setNegativeButton("Ahora no", null)
                .setPositiveButton("Actualizar", (d, w) -> install(a))
                .show();
    }

    static void install(Activity a) {
        if (Build.VERSION.SDK_INT >= 26 && !a.getPackageManager().canRequestPackageInstalls()) {
            Toast.makeText(a, "Permite que MangaShelf instale apps y vuelve a pulsar Actualizar.", Toast.LENGTH_LONG).show();
            a.startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + a.getPackageName())));
            return;
        }
        Toast.makeText(a, "Descargando la actualización…", Toast.LENGTH_SHORT).show();
        Context app = a.getApplicationContext();
        new Thread(() -> {
            PackageInstaller.Session session = null;
            try {
                PackageInstaller pi = app.getPackageManager().getPackageInstaller();
                PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
                params.setAppPackageName(app.getPackageName());
                int id = pi.createSession(params);
                session = pi.openSession(id);
                HttpURLConnection c = open(BASE + "MangaShelf.apk?t=" + System.currentTimeMillis());
                long len = c.getContentLengthLong();
                try (InputStream in = c.getInputStream(); OutputStream out = session.openWrite("MangaShelf.apk", 0, len > 0 ? len : -1)) {
                    byte[] b = new byte[65536];
                    int n;
                    while ((n = in.read(b)) > 0) out.write(b, 0, n);
                    session.fsync(out);
                } finally {
                    c.disconnect();
                }
                int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
                PendingIntent pend = PendingIntent.getBroadcast(app, id, new Intent(app, InstallReceiver.class), flags);
                session.commit(pend.getIntentSender());
                session.close();
            } catch (Exception e) {
                if (session != null) session.abandon();
                String m = e.getMessage();
                UI.post(() -> Toast.makeText(app, "No se pudo actualizar: " + m, Toast.LENGTH_LONG).show());
            }
        }).start();
    }

    /** Respuesta del instalador de Android. */
    public static final class InstallReceiver extends BroadcastReceiver {
        @Override
        public void onReceive(Context c, Intent i) {
            int status = i.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
            if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                Intent confirm = i.getParcelableExtra(Intent.EXTRA_INTENT);
                if (confirm != null) {
                    confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    c.startActivity(confirm);
                }
            } else if (status != PackageInstaller.STATUS_SUCCESS) {
                String m = i.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
                Toast.makeText(c, "La actualización no se instaló" + (m == null ? "." : ": " + m), Toast.LENGTH_LONG).show();
            }
        }
    }
}
