package com.mangashelf.app;

import android.app.Activity;
import android.graphics.Color;
import android.os.Bundle;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONObject;

/** Dirección del servidor, token y opciones de bloqueo. */
public class SettingsActivity extends Activity {
    private Prefs prefs;
    private EditText server;
    private EditText token;
    private EditText extra;
    private CheckBox adblock;
    private CheckBox redirects;
    private TextView msg;
    private TextView lists;

    private int dp(int v) { return Math.round(v * getResources().getDisplayMetrics().density); }

    private TextView label(String t) {
        TextView v = new TextView(this);
        v.setText(t);
        v.setTextColor(Color.parseColor("#9a9aa6"));
        v.setTextSize(13);
        v.setPadding(0, dp(14), 0, dp(4));
        return v;
    }

    private EditText field(String hint, String value) {
        EditText e = new EditText(this);
        e.setHint(hint);
        e.setText(value);
        e.setTextColor(Color.parseColor("#e8e8ee"));
        e.setHintTextColor(Color.parseColor("#5d5d68"));
        e.setSingleLine(true);
        return e;
    }

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        prefs = new Prefs(this);
        ScrollView sv = new ScrollView(this);
        sv.setBackgroundColor(Color.parseColor("#14151a"));
        sv.setFillViewport(true);
        sv.setFitsSystemWindows(true);
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setPadding(dp(18), dp(18), dp(18), dp(24));
        sv.addView(col);

        TextView h = new TextView(this);
        h.setText("Ajustes de MangaShelf");
        h.setTextColor(Color.WHITE);
        h.setTextSize(20);
        col.addView(h);

        col.addView(label("Dirección del servidor (la misma que usas en el navegador)"));
        server = field("https://mangashelf.ejemplo.com o http://192.168.1.10:4580", prefs.server());
        server.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        col.addView(server);

        col.addView(label("Token (el mismo de la extensión: MangaShelf → Ajustes → Extensión)"));
        token = field("mst_…", prefs.token());
        token.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        col.addView(token);

        adblock = new CheckBox(this);
        adblock.setText("Bloquear anuncios (listas de EasyList y uBlock Origin)");
        adblock.setTextColor(Color.parseColor("#e8e8ee"));
        adblock.setChecked(prefs.adblock());
        col.addView(adblock);

        redirects = new CheckBox(this);
        redirects.setText("Bloquear ventanas emergentes y redirecciones que no empiezas tú");
        redirects.setTextColor(Color.parseColor("#e8e8ee"));
        redirects.setChecked(prefs.noRedirects());
        col.addView(redirects);

        col.addView(label("Dominios extra a bloquear (separados por espacios)"));
        extra = field("anuncios.ejemplo.com", prefs.extraBlock());
        extra.setSingleLine(false);
        extra.setMinLines(2);
        extra.setGravity(Gravity.TOP);
        col.addView(extra);

        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setPadding(0, dp(18), 0, 0);
        Button test = new Button(this);
        test.setText("Probar conexión");
        test.setAllCaps(false);
        test.setOnClickListener(v -> test());
        Button save = new Button(this);
        save.setText("Guardar");
        save.setAllCaps(false);
        save.setOnClickListener(v -> save());
        row.addView(test);
        row.addView(save);
        col.addView(row);

        lists = new TextView(this);
        lists.setTextColor(Color.parseColor("#9a9aa6"));
        lists.setTextSize(13);
        lists.setPadding(0, dp(22), 0, dp(4));
        lists.setText(AdBlock.status());
        col.addView(lists);
        Button upd = new Button(this);
        upd.setText("Actualizar listas de bloqueo");
        upd.setAllCaps(false);
        upd.setOnClickListener(v -> {
            lists.setText("Actualizando listas…");
            AdBlock.update(this, true, () -> runOnUiThread(() -> lists.setText(AdBlock.status())));
        });
        col.addView(upd);

        TextView cl = new TextView(this);
        cl.setTextColor(Color.parseColor("#9a9aa6"));
        cl.setTextSize(13);
        cl.setPadding(0, dp(22), 0, dp(4));
        cl.setText("Si una web se ve vieja o falla tras una actualización: borra la caché y las cookies que no son de sesión. "
                + "No cierra tu sesión en MangaShelf, Olympus, ManhwaWeb ni Lector Manga.");
        col.addView(cl);
        Button clean = new Button(this);
        clean.setText("Borrar caché y cookies no necesarias");
        clean.setAllCaps(false);
        clean.setOnClickListener(v -> {
            clean.setEnabled(false);
            cl.setText("Limpiando…");
            Cleaner.clean(this, prefs, kept -> {
                clean.setEnabled(true);
                cl.setText("Listo: caché y cookies borradas; se conservaron " + kept + " cookies de sesión. Recarga la página abierta.");
            });
        });
        col.addView(clean);

        TextView ver = new TextView(this);
        ver.setTextColor(Color.parseColor("#9a9aa6"));
        ver.setTextSize(13);
        ver.setPadding(0, dp(22), 0, dp(4));
        ver.setText("Versión de la app: " + Updater.currentName(this));
        col.addView(ver);
        Button chk = new Button(this);
        chk.setText("Buscar actualizaciones");
        chk.setAllCaps(false);
        chk.setOnClickListener(v -> {
            ver.setText("Buscando…");
            int cur = Updater.currentCode(this);
            Updater.check(i -> {
                if (i.code > cur) {
                    ver.setText("Versión nueva disponible: " + i.name);
                    Updater.offer(this, i);
                } else {
                    ver.setText("Tienes la última versión (" + Updater.currentName(this) + ").");
                }
            }, e -> ver.setText("No se pudo comprobar: " + e));
        });
        col.addView(chk);

        msg = new TextView(this);
        msg.setTextColor(Color.parseColor("#e8e8ee"));
        msg.setPadding(0, dp(12), 0, 0);
        col.addView(msg);

        setContentView(sv);
    }

    private void store() {
        prefs.save(server.getText().toString().trim(), token.getText().toString().trim(), adblock.isChecked(),
                redirects.isChecked(), extra.getText().toString().trim());
    }

    private void save() {
        store();
        finish();
    }

    private void test() {
        store();
        msg.setTextColor(Color.parseColor("#e8e8ee"));
        msg.setText("Conectando…");
        new Thread(() -> {
            String out;
            boolean ok = false;
            try {
                JSONObject o = new JSONObject(Api.call(prefs, "/ping", null));
                out = "Conectado como " + o.optString("username", "?") + ".";
                ok = true;
            } catch (Exception e) {
                out = "No se pudo conectar: " + e.getMessage();
            }
            final String text = out;
            final boolean good = ok;
            runOnUiThread(() -> {
                msg.setTextColor(Color.parseColor(good ? "#37b26c" : "#e5484d"));
                msg.setText(text);
            });
        }).start();
    }
}
