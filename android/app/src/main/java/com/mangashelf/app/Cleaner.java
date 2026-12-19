package com.mangashelf.app;

import android.content.Context;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.webkit.CookieManager;
import android.webkit.WebView;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Limpia el navegador de la app sin cerrar tus sesiones: borra la caché y todas las cookies, y vuelve a poner las de
 * los sitios donde inicias sesión (tu MangaShelf, Olympus, ManhwaWeb, Lector Manga). El almacenamiento local de las
 * páginas (donde ManhwaWeb guarda su sesión) no se toca.
 */
final class Cleaner {
    private Cleaner() { }

    /** Sitios cuyas cookies se conservan (sesiones). */
    static List<String> keptOrigins(Prefs prefs, String current) {
        List<String> out = new ArrayList<>();
        Uri su = Uri.parse(prefs.server());
        if (su.getHost() != null && !su.getHost().isEmpty()) {
            out.add(su.getScheme() + "://" + su.getHost() + (su.getPort() > 0 ? ":" + su.getPort() : ""));
        }
        for (String h : new String[]{"olympusxyz.com", "manhwaweb.com", "api.manhwaweb.com", "lector-mangas.lat"}) {
            out.add("https://" + h);
        }
        if (current != null && current.startsWith("zonaolympus.")) out.add("https://" + current); // dominio de Olympus del momento
        return out;
    }

    /** done recibe cuántas cookies se conservaron. */
    static void clean(Context c, Prefs prefs, java.util.function.IntConsumer done) {
        CookieManager cm = CookieManager.getInstance();
        cm.flush();
        // 1) Guardar las cookies de sesión (getCookie incluye también las HttpOnly).
        Map<String, String> keep = new LinkedHashMap<>();
        for (String o : keptOrigins(prefs, prefs.lastHost())) {
            String v = cm.getCookie(o + "/");
            if (v != null && !v.isEmpty()) keep.put(o, v);
        }
        // 2) Caché de páginas, scripts e imágenes.
        new WebView(c.getApplicationContext()).clearCache(true);
        // 3) Todas las cookies fuera y vuelven las de sesión (30 días).
        cm.removeAllCookies(ok -> {
            int n = 0;
            for (Map.Entry<String, String> e : keep.entrySet()) {
                String url = e.getKey() + "/";
                String attrs = "; Path=/; Max-Age=2592000; SameSite=Lax" + (url.startsWith("https://") ? "; Secure" : "");
                for (String pair : e.getValue().split(";\\s*")) {
                    if (!pair.contains("=")) continue;
                    cm.setCookie(url, pair.trim() + attrs);
                    n++;
                }
            }
            cm.flush();
            int kept = n;
            new Handler(Looper.getMainLooper()).post(() -> done.accept(kept));
        });
    }
}
