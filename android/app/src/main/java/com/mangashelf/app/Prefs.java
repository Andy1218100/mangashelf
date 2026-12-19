package com.mangashelf.app;

import android.content.Context;
import android.content.SharedPreferences;

import java.util.HashSet;
import java.util.Set;

/** Ajustes guardados en el teléfono: dirección del servidor, token y opciones de bloqueo. */
final class Prefs {
    private final SharedPreferences sp;

    Prefs(Context c) {
        sp = c.getSharedPreferences("mangashelf", Context.MODE_PRIVATE);
    }

    String server() {
        String v = sp.getString("server", "").trim().replaceAll("/+$", "");
        // Si se escribió sin http(s)://, se asume https.
        return v.isEmpty() || v.matches("(?i)^https?://.*") ? v : "https://" + v;
    }
    String token() { return sp.getString("token", "").trim(); }
    boolean adblock() { return sp.getBoolean("adblock", true); }
    boolean noRedirects() { return sp.getBoolean("noRedirects", true); }
    String extraBlock() { return sp.getString("extraBlock", ""); }
    String lastUrl() { return sp.getString("lastUrl", ""); }
    String lastHost() { try { return android.net.Uri.parse(lastUrl()).getHost(); } catch (Exception e) { return null; } }
    boolean configured() { return !server().isEmpty() && !token().isEmpty(); }

    /** ¿Está desactivado el bloqueo en este sitio? (como el interruptor de Shields de Brave) */
    boolean siteOff(String host) {
        return host != null && !host.isEmpty() && sp.getStringSet("siteOff", new HashSet<>()).contains(FilterEngine.site(host));
    }

    /** Activa/desactiva el bloqueo en un sitio. Devuelve true si queda desactivado. */
    boolean toggleSite(String host) {
        Set<String> s = new HashSet<>(sp.getStringSet("siteOff", new HashSet<>()));
        String k = FilterEngine.site(host);
        boolean off = !s.remove(k);
        if (off) s.add(k);
        sp.edit().putStringSet("siteOff", s).apply();
        return off;
    }

    void saveLastUrl(String url) { sp.edit().putString("lastUrl", url).apply(); }

    void save(String server, String token, boolean adblock, boolean noRedirects, String extraBlock) {
        sp.edit().putString("server", server).putString("token", token).putBoolean("adblock", adblock)
                .putBoolean("noRedirects", noRedirects).putString("extraBlock", extraBlock).apply();
    }
}
