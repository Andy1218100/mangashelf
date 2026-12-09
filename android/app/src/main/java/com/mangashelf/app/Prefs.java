package com.mangashelf.app;

import android.content.Context;
import android.content.SharedPreferences;

/** Ajustes guardados en el teléfono: dirección del servidor, token y opciones de bloqueo. */
final class Prefs {
    private final SharedPreferences sp;

    Prefs(Context c) {
        sp = c.getSharedPreferences("mangashelf", Context.MODE_PRIVATE);
    }

    String server() { return sp.getString("server", "").trim().replaceAll("/+$", ""); }
    String token() { return sp.getString("token", "").trim(); }
    boolean adblock() { return sp.getBoolean("adblock", true); }
    boolean noRedirects() { return sp.getBoolean("noRedirects", true); }
    String extraBlock() { return sp.getString("extraBlock", ""); }
    String lastUrl() { return sp.getString("lastUrl", ""); }
    boolean configured() { return !server().isEmpty() && !token().isEmpty(); }

    void saveLastUrl(String url) { sp.edit().putString("lastUrl", url).apply(); }

    void save(String server, String token, boolean adblock, boolean noRedirects, String extraBlock) {
        sp.edit().putString("server", server).putString("token", token).putBoolean("adblock", adblock)
                .putBoolean("noRedirects", noRedirects).putString("extraBlock", extraBlock).apply();
    }
}
