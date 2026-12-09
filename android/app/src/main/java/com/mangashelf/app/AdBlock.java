package com.mangashelf.app;

import android.content.Context;
import android.net.Uri;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Pattern;

/**
 * Bloqueo de anuncios al estilo de Brave: listas públicas de filtros (EasyList, uBlock Origin…) aplicadas a cada
 * petición, a los destinos de ventanas emergentes y redirecciones, y filtros cosméticos que ocultan elementos.
 * Las listas se descargan del repositorio público de cada proyecto y se renuevan cada pocos días.
 */
final class AdBlock {
    private AdBlock() { }

    private static final String EL = "https://raw.githubusercontent.com/easylist/easylist/master/";
    private static final String UBO = "https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/";
    private static final String[][] LISTS = {
            {"el_adservers", EL + "easylist/easylist_adservers.txt"},
            {"el_adservers_popup", EL + "easylist/easylist_adservers_popup.txt"},
            {"el_thirdparty", EL + "easylist/easylist_thirdparty.txt"},
            {"el_general_block", EL + "easylist/easylist_general_block.txt"},
            {"el_general_hide", EL + "easylist/easylist_general_hide.txt"},
            {"ep_servers", EL + "easyprivacy/easyprivacy_trackingservers.txt"},
            {"ubo_filters", UBO + "filters.txt"},
            {"ubo_2020", UBO + "filters-2020.txt"},
            {"ubo_badware", UBO + "badware.txt"},
            {"ubo_privacy", UBO + "privacy.txt"},
            {"ubo_unbreak", UBO + "unbreak.txt"},
    };
    private static final long MAX_AGE_MS = 3L * 24 * 3600 * 1000;

    // Lista corta que viene dentro de la app: sirve desde el primer segundo y si no hay red.
    private static volatile Set<String> hosts = new HashSet<>();
    // Cargadores de anuncios con nombre fijo en la propia web (por ejemplo /slot-20261112.js).
    private static final Pattern PATHS = Pattern.compile("/slot-\\d{6,8}\\.js$");

    private static volatile FilterEngine engine;
    private static volatile long loadedAt = 0;
    private static final AtomicBoolean busy = new AtomicBoolean(false);

    static void init(Context c, Prefs prefs) {
        Set<String> s = new HashSet<>();
        try (BufferedReader r = new BufferedReader(new InputStreamReader(c.getAssets().open("blocklist.txt"), "UTF-8"))) {
            String line;
            while ((line = r.readLine()) != null) {
                line = line.trim().toLowerCase(Locale.ROOT);
                if (!line.isEmpty() && !line.startsWith("#")) s.add(line);
            }
        } catch (Exception ignored) { }
        for (String x : prefs.extraBlock().split("[\\s,]+")) {
            x = x.trim().toLowerCase(Locale.ROOT).replaceFirst("^https?://", "").replaceAll("/.*$", "");
            if (!x.isEmpty()) s.add(x);
        }
        hosts = s;
        if (engine == null || System.currentTimeMillis() - loadedAt > MAX_AGE_MS) update(c, false, null);
    }

    /** Descarga las listas que falten o estén viejas y vuelve a construir el motor. Se ejecuta en segundo plano. */
    static void update(Context ctx, boolean force, Runnable done) {
        if (!busy.compareAndSet(false, true)) return;
        final Context c = ctx.getApplicationContext();
        new Thread(() -> {
            try {
                File dir = new File(c.getFilesDir(), "lists");
                if (!dir.exists() && !dir.mkdirs()) return;
                for (String[] l : LISTS) {
                    File f = new File(dir, l[0] + ".txt");
                    if (force || !f.exists() || System.currentTimeMillis() - f.lastModified() > MAX_AGE_MS) download(l[1], f);
                }
                FilterEngine e = new FilterEngine();
                for (String[] l : LISTS) {
                    File f = new File(dir, l[0] + ".txt");
                    if (!f.exists()) continue;
                    try (BufferedReader r = new BufferedReader(new InputStreamReader(new FileInputStream(f), "UTF-8"))) {
                        e.addList(r);
                    } catch (Exception ignored) { }
                }
                if (e.ruleCount() > 0) {
                    engine = e;
                    loadedAt = System.currentTimeMillis();
                }
            } catch (Throwable ignored) {
                // sin listas se sigue con la lista corta
            } finally {
                busy.set(false);
                if (done != null) done.run();
            }
        }).start();
    }

    private static void download(String url, File dest) {
        File tmp = new File(dest.getPath() + ".tmp");
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(url).openConnection();
            c.setConnectTimeout(15000);
            c.setReadTimeout(30000);
            if (c.getResponseCode() != 200) return;
            long total = 0;
            try (InputStream in = c.getInputStream(); OutputStream out = new FileOutputStream(tmp)) {
                byte[] buf = new byte[16384];
                int n;
                while ((n = in.read(buf)) > 0) {
                    total += n;
                    if (total > 20L * 1024 * 1024) throw new Exception("lista demasiado grande");
                    out.write(buf, 0, n);
                }
            }
            if (total > 0 && tmp.renameTo(dest)) return;
        } catch (Exception ignored) {
            // se conserva la copia anterior, si la hay
        } finally {
            if (c != null) c.disconnect();
            if (tmp.exists()) tmp.delete();
        }
    }

    static String status() {
        FilterEngine e = engine;
        if (busy.get()) return "Actualizando listas…";
        if (e == null) return "Solo la lista básica (las listas completas aún no se han descargado).";
        long days = (System.currentTimeMillis() - loadedAt) / 86400000L;
        return e.ruleCount() + " reglas cargadas (" + (days <= 0 ? "hoy" : "hace " + days + " d") + ") + lista básica.";
    }

    private static boolean basic(String host) {
        if (host.endsWith(".cfd")) return true; // dominios desechables que usan las redes de anuncios
        String[] labels = host.split("\\.");
        for (int i = 0; i < labels.length - 1; i++) {
            StringBuilder sb = new StringBuilder();
            for (int j = i; j < labels.length; j++) {
                if (sb.length() > 0) sb.append('.');
                sb.append(labels[j]);
            }
            if (hosts.contains(sb.toString())) return true;
        }
        return false;
    }

    /** Petición de un recurso de la página (imagen, script…). */
    static boolean blocked(Uri u, String pageHost) {
        String h = u.getHost();
        if (h == null) return false;
        h = h.toLowerCase(Locale.ROOT);
        if (basic(h)) return true;
        String p = u.getEncodedPath();
        if (p != null && PATHS.matcher(p).find()) return true;
        FilterEngine e = engine;
        if (e == null) return false;
        String q = u.getEncodedQuery();
        return e.isBlocked(h, (p == null || p.isEmpty() ? "/" : p) + (q == null ? "" : "?" + q), pageHost, false);
    }

    /** Destino de una ventana emergente o de una redirección. También cuenta lo que las listas marcan solo como popup. */
    static boolean blockedPopup(String url, String openerHost) {
        Uri u = Uri.parse(url);
        String h = u.getHost();
        if (h == null) return false;
        h = h.toLowerCase(Locale.ROOT);
        if (basic(h)) return true;
        FilterEngine e = engine;
        if (e == null) return false;
        String p = u.getEncodedPath();
        String q = u.getEncodedQuery();
        return e.isBlocked(h, (p == null || p.isEmpty() ? "/" : p) + (q == null ? "" : "?" + q), openerHost, true);
    }

    static List<String> cosmetic(String host) {
        FilterEngine e = engine;
        return e == null ? new java.util.ArrayList<>() : e.cosmetic(host);
    }
}
