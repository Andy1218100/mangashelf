package com.mangashelf.app;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/** Llamadas a /api/ext/* de tu servidor MangaShelf (las mismas que usa la extensión). Bloqueantes: usar fuera del hilo principal. */
final class Api {
    private Api() { }

    /** body == null → GET; si no, POST con JSON. Devuelve el cuerpo de la respuesta. */
    static String call(Prefs prefs, String path, String body) throws Exception {
        if (!prefs.configured()) throw new Exception("Configura el servidor y el token en Ajustes");
        HttpURLConnection c = (HttpURLConnection) new URL(prefs.server() + "/api/ext" + path).openConnection();
        try {
            c.setConnectTimeout(10000);
            c.setReadTimeout(25000);
            c.setRequestProperty("Authorization", "Bearer " + prefs.token());
            c.setRequestProperty("Accept", "application/json");
            if (body != null) {
                c.setRequestMethod("POST");
                c.setDoOutput(true);
                c.setRequestProperty("Content-Type", "application/json");
                try (OutputStream o = c.getOutputStream()) {
                    o.write(body.getBytes(StandardCharsets.UTF_8));
                }
            }
            int code = c.getResponseCode();
            InputStream in = code >= 400 ? c.getErrorStream() : c.getInputStream();
            String text = in == null ? "" : readAll(in);
            if (code >= 400) {
                String msg = null;
                try { msg = new JSONObject(text).optString("error", null); } catch (Exception ignored) { }
                throw new Exception(msg != null && !msg.isEmpty() ? msg : "HTTP " + code);
            }
            return text;
        } finally {
            c.disconnect();
        }
    }

    private static String readAll(InputStream in) throws Exception {
        try (InputStream i = in) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = i.read(buf)) > 0) out.write(buf, 0, n);
            return out.toString("UTF-8");
        }
    }
}
