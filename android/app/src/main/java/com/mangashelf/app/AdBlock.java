package com.mangashelf.app;

import android.content.Context;
import android.net.Uri;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Pattern;

/** Bloqueo sencillo de anuncios por dominio. Lo que se bloquea es la petición, no el contenido de la web. */
final class AdBlock {
    private AdBlock() { }

    private static volatile Set<String> hosts = new HashSet<>();
    // Cargadores de anuncios con nombre fijo en la propia web (por ejemplo /slot-20261112.js).
    private static final Pattern PATHS = Pattern.compile("/slot-\\d{6,8}\\.js$");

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
    }

    static boolean blocked(Uri u) {
        String h = u.getHost();
        if (h == null) return false;
        h = h.toLowerCase(Locale.ROOT);
        if (h.endsWith(".cfd")) return true; // dominios desechables que usan las redes de anuncios
        String[] labels = h.split("\\.");
        for (int i = 0; i < labels.length - 1; i++) {
            StringBuilder sb = new StringBuilder();
            for (int j = i; j < labels.length; j++) {
                if (sb.length() > 0) sb.append('.');
                sb.append(labels[j]);
            }
            if (hosts.contains(sb.toString())) return true;
        }
        String p = u.getPath();
        return p != null && PATHS.matcher(p).find();
    }
}
