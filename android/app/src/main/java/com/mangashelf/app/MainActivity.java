package com.mangashelf.app;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.Message;
import android.os.SystemClock;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.ArrayAdapter;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.PopupMenu;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.Spinner;
import android.widget.TextView;
import android.widget.Toast;

import androidx.webkit.UserAgentMetadata;
import androidx.webkit.WebSettingsCompat;
import androidx.webkit.WebViewFeature;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.json.JSONTokener;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.URLEncoder;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.concurrent.Executors;
import java.util.function.Consumer;

/**
 * Navegador con seguimiento: abre las webs de lectura en un WebView, reconoce el capítulo (mismo detectPage que la
 * extensión) y se lo cuenta a tu servidor MangaShelf. Solo se leen metadatos; nunca se descargan capítulos.
 */
public class MainActivity extends Activity {
    private static final int BG = Color.parseColor("#14151a");
    private static final int FG = Color.parseColor("#e8e8ee");
    private static final int GREEN = Color.parseColor("#37b26c");

    private Prefs prefs;
    private WebView web;
    private EditText urlBox;
    private ProgressBar bar;
    private LinearLayout statusBox;
    private TextView statusText;
    private Button statusBtn;

    private final Handler ui = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private final Map<String, Long> recent = new HashMap<>();
    private String commonJs = "";
    private long userNavAt = 0;
    private String lastFinished = "";
    private volatile String pageHost = "";
    private Runnable statusHide;

    private String pendingNonce;
    private Consumer<String> pendingCb;

    // ---------------------------------------------------------------- ciclo de vida

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        prefs = new Prefs(this);
        try {
            commonJs = readAsset("detect.js");
        } catch (Exception e) {
            commonJs = "";
        }
        AdBlock.init(this, prefs);
        buildUi();
        setupWeb();
        Updater.autoCheck(this, i -> showStatus("Hay una versión nueva de la app: " + i.name, "Actualizar", () -> {
            hideStatus();
            Updater.offer(this, i);
        }, 0));
        String shared = sharedUrl(getIntent());
        String start = shared != null ? shared : (prefs.lastUrl().isEmpty() ? prefs.server() : prefs.lastUrl());
        if (start.isEmpty()) {
            startActivity(new Intent(this, SettingsActivity.class));
        } else {
            load(start);
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        String shared = sharedUrl(intent);
        if (shared != null) load(shared);
    }

    @Override
    protected void onResume() {
        super.onResume();
        AdBlock.init(this, prefs);
        if (web.getUrl() == null && !prefs.server().isEmpty()) load(prefs.server());
        web.onResume();
    }

    @Override
    protected void onPause() {
        String u = web.getUrl();
        if (u != null && u.startsWith("http")) prefs.saveLastUrl(u);
        web.onPause();
        CookieManager.getInstance().flush();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        io.shutdownNow();
        web.destroy();
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        if (authWeb != null) {
            if (authWeb.canGoBack()) authWeb.goBack();
            else closeAuthWindow();
            return;
        }
        if (web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    private static String sharedUrl(Intent i) {
        if (i == null || !Intent.ACTION_SEND.equals(i.getAction())) return null;
        String t = i.getStringExtra(Intent.EXTRA_TEXT);
        if (t == null) return null;
        for (String part : t.split("\\s+")) if (part.startsWith("http://") || part.startsWith("https://")) return part;
        return null;
    }

    private String readAsset(String name) throws Exception {
        try (InputStream in = getAssets().open(name)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            return out.toString("UTF-8");
        }
    }

    // ---------------------------------------------------------------- interfaz

    private int dp(int v) { return Math.round(v * getResources().getDisplayMetrics().density); }

    private Button tool(String text, View.OnClickListener l) {
        Button x = new Button(this);
        x.setText(text);
        x.setAllCaps(false);
        x.setTextColor(FG);
        x.setTextSize(20);
        x.setBackgroundColor(Color.TRANSPARENT);
        x.setMinWidth(dp(44));
        x.setMinimumWidth(dp(44));
        x.setPadding(0, 0, 0, 0);
        x.setOnClickListener(l);
        return x;
    }

    private void buildUi() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(BG);
        root.setFitsSystemWindows(true);

        LinearLayout top = new LinearLayout(this);
        top.setOrientation(LinearLayout.HORIZONTAL);
        top.setGravity(Gravity.CENTER_VERTICAL);
        top.setPadding(dp(4), 0, dp(4), 0);
        top.addView(tool("‹", v -> { if (web.canGoBack()) web.goBack(); }), new LinearLayout.LayoutParams(dp(40), dp(44)));

        urlBox = new EditText(this);
        urlBox.setSingleLine(true);
        urlBox.setTextSize(14);
        urlBox.setTextColor(FG);
        urlBox.setHintTextColor(Color.parseColor("#5d5d68"));
        urlBox.setHint("Dirección o búsqueda");
        urlBox.setImeOptions(EditorInfo.IME_ACTION_GO);
        urlBox.setInputType(android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_VARIATION_URI);
        urlBox.setSelectAllOnFocus(true);
        urlBox.setOnEditorActionListener((v, actionId, ev) -> {
            if (actionId == EditorInfo.IME_ACTION_GO || (ev != null && ev.getKeyCode() == KeyEvent.KEYCODE_ENTER)) {
                load(urlBox.getText().toString());
                InputMethodManager imm = (InputMethodManager) getSystemService(INPUT_METHOD_SERVICE);
                if (imm != null) imm.hideSoftInputFromWindow(urlBox.getWindowToken(), 0);
                urlBox.clearFocus();
                return true;
            }
            return false;
        });
        top.addView(urlBox, new LinearLayout.LayoutParams(0, dp(44), 1f));
        top.addView(tool("⟳", v -> web.reload()), new LinearLayout.LayoutParams(dp(40), dp(44)));
        Button more = tool("⋮", null);
        more.setOnClickListener(v -> showMenu(more));
        top.addView(more, new LinearLayout.LayoutParams(dp(40), dp(44)));
        root.addView(top, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(46)));

        bar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        bar.setMax(100);
        bar.setVisibility(View.GONE);
        root.addView(bar, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(3)));

        web = new WebView(this);
        root.addView(web, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f));

        statusBox = new LinearLayout(this);
        statusBox.setOrientation(LinearLayout.HORIZONTAL);
        statusBox.setGravity(Gravity.CENTER_VERTICAL);
        statusBox.setBackgroundColor(Color.parseColor("#22242c"));
        statusBox.setPadding(dp(12), dp(6), dp(6), dp(6));
        statusBox.setVisibility(View.GONE);
        statusText = new TextView(this);
        statusText.setTextColor(FG);
        statusText.setTextSize(14);
        statusBox.addView(statusText, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        statusBtn = new Button(this);
        statusBtn.setAllCaps(false);
        statusBtn.setTextColor(GREEN);
        statusBtn.setBackgroundColor(Color.TRANSPARENT);
        statusBox.addView(statusBtn, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, dp(42)));
        Button close = tool("✕", v -> hideStatus());
        close.setTextSize(16);
        statusBox.addView(close, new LinearLayout.LayoutParams(dp(40), dp(42)));
        root.addView(statusBox, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

        setContentView(root);
    }

    private void showMenu(View anchor) {
        PopupMenu m = new PopupMenu(this, anchor);
        m.getMenu().add(0, 1, 0, "Mi biblioteca");
        m.getMenu().add(0, 2, 1, "Añadir varias series de esta página");
        if (isManhwaweb(pageHost)) m.getMenu().add(0, 6, 2, "Importar mi biblioteca de ManhwaWeb");
        if (isOlympus(pageHost)) m.getMenu().add(0, 7, 2, "Importar mi biblioteca de Olympus");
        m.getMenu().add(0, 3, 4, "Abrir en otro navegador");
        m.getMenu().add(0, 4, 5, "Ajustes");
        m.setOnMenuItemClickListener(it -> {
            switch (it.getItemId()) {
                case 1: if (!prefs.server().isEmpty()) load(prefs.server()); break;
                case 2: startListAdd(); break;
                case 3: {
                    String u = web.getUrl();
                    if (u != null) startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(u)));
                    break;
                }
                case 4: startActivity(new Intent(this, SettingsActivity.class)); break;
                case 6: importManhwaweb(); break;
                case 7: importOlympus(); break;
                case 5: {
                    boolean off = prefs.toggleSite(pageHost);
                    flash(off ? "Bloqueo desactivado en " + pageHost : "Bloqueo activado en " + pageHost);
                    web.reload();
                    break;
                }
                default: break;
            }
            return true;
        });
        m.show();
    }

    private void flash(String text) { Toast.makeText(this, text, Toast.LENGTH_LONG).show(); }

    private void showStatus(String text, String action, Runnable onAction, long hideAfterMs) {
        if (statusHide != null) ui.removeCallbacks(statusHide);
        statusText.setText(text);
        if (action == null) {
            statusBtn.setVisibility(View.GONE);
        } else {
            statusBtn.setVisibility(View.VISIBLE);
            statusBtn.setText(action);
            statusBtn.setOnClickListener(v -> onAction.run());
        }
        statusBox.setVisibility(View.VISIBLE);
        if (hideAfterMs > 0) {
            statusHide = this::hideStatus;
            ui.postDelayed(statusHide, hideAfterMs);
        }
    }

    private void hideStatus() {
        if (statusHide != null) ui.removeCallbacks(statusHide);
        statusBox.setVisibility(View.GONE);
    }

    // ---------------------------------------------------------------- navegador

    private static String normalize(String s) {
        s = s.trim();
        if (s.isEmpty()) return s;
        if (s.matches("(?i)^https?://.*")) return s;
        if (!s.contains(" ") && s.contains(".")) return "https://" + s;
        return "https://duckduckgo.com/?q=" + Uri.encode(s);
    }

    private void load(String input) {
        String u = normalize(input);
        if (u.isEmpty()) return;
        userNavAt = SystemClock.uptimeMillis();
        web.loadUrl(u);
    }

    /** Dominio "de registro" aproximado (últimas dos etiquetas) para decidir si dos direcciones son del mismo sitio. */
    private static String site(String url) {
        String h = Uri.parse(url).getHost();
        if (h == null) return "";
        if (isOlympus(h.toLowerCase())) return "olympusxyz.com"; // Olympus usa muchos dominios: cuentan como uno
        String[] p = h.toLowerCase().split("\\.");
        return p.length <= 2 ? h.toLowerCase() : p[p.length - 2] + "." + p[p.length - 1];
    }

    private void setupWeb() {
        WebSettings s = web.getSettings();
        asBrowser(web);
        s.setLoadWithOverviewMode(true);
        s.setSupportMultipleWindows(true);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setMediaPlaybackRequiresUserGesture(true);
        s.setBuiltInZoomControls(true);
        s.setDisplayZoomControls(false);
        CookieManager.getInstance().setAcceptCookie(true);
        web.setBackgroundColor(BG);
        web.addJavascriptInterface(new Bridge(), "MSBridge");

        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                String url = r.getUrl().toString();
                if (!url.startsWith("http://") && !url.startsWith("https://")) return true; // sin abrir otras apps
                if (r.isForMainFrame() && isSignIn(r.getUrl().getHost())) {
                    userNavAt = SystemClock.uptimeMillis();
                    return false; // inicio de sesión de Google en la misma pestaña
                }
                if (r.isForMainFrame()) {
                    // Como Brave: el destino de una redirección o de un enlace no puede estar en las listas de anuncios.
                    if (shieldsOn(pageHost) && AdBlock.blockedPopup(url, pageHost)) {
                        notePopup(url);
                        return true;
                    }
                    if (r.hasGesture()) {
                        userNavAt = SystemClock.uptimeMillis();
                    } else if (prefs.noRedirects() && !r.isRedirect()
                            && SystemClock.uptimeMillis() - userNavAt > 4000) {
                        String cur = v.getUrl();
                        if (cur != null && !site(cur).equals(site(url))) {
                            notePopup(url);
                            return true;
                        }
                    }
                }
                return false;
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
                if (!r.isForMainFrame() && shieldsOn(pageHost) && AdBlock.blocked(r.getUrl(), pageHost)) {
                    return new WebResourceResponse("text/plain", "utf-8", new ByteArrayInputStream(new byte[0]));
                }
                return null;
            }

            @Override
            public void onPageStarted(WebView v, String url, android.graphics.Bitmap icon) {
                pageHost = hostOf(url);
                urlBox.setText(url);
                bar.setProgress(5);
                bar.setVisibility(View.VISIBLE);
                hideStatus();
            }

            @Override
            public void onPageFinished(WebView v, String url) {
                bar.setVisibility(View.GONE);
                lastFinished = url;
                hookLibrary(url);
                applyCosmetics(url);
                ui.postDelayed(() -> applyCosmetics(url), 2500); // elementos que la web añade tarde
                maybeTrack(url, 1500);
            }

            @Override
            public void doUpdateVisitedHistory(WebView v, String url, boolean isReload) {
                pageHost = hostOf(url);
                if (!urlBox.hasFocus()) urlBox.setText(url);
                // Webs de una sola página que cambian de capítulo sin recargar.
                if (url != null && !url.equals(lastFinished)) maybeTrack(url, 2500);
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView v, int p) {
                bar.setProgress(p);
            }

            @Override
            public boolean onCreateWindow(WebView v, boolean isDialog, boolean isUserGesture, Message resultMsg) {
                if (!isUserGesture && prefs.noRedirects()) return false; // ventana emergente sin que toques nada: fuera
                // El destino se averigua en una vista oculta que no carga nada, y luego se decide (como hace Brave).
                final boolean[] decided = {false};
                final boolean[] auth = {false};
                WebView tmp = new WebView(MainActivity.this);
                asBrowser(tmp);
                tmp.getSettings().setSupportMultipleWindows(false);
                tmp.setWebViewClient(new WebViewClient() {
                    @Override
                    public boolean shouldOverrideUrlLoading(WebView x, WebResourceRequest r) {
                        if (auth[0]) return !r.getUrl().toString().startsWith("http");
                        // Google abre la ventana en blanco y luego la lleva a accounts.google.com: también aquí se reconoce.
                        if (!decided[0] && isSignIn(r.getUrl().getHost())) {
                            auth[0] = true;
                            decided[0] = true;
                            showAuthWindow(x);
                            return false;
                        }
                        popupTarget(x, r.getUrl().toString(), decided);
                        return true;
                    }

                    @Override
                    public WebResourceResponse shouldInterceptRequest(WebView x, WebResourceRequest r) {
                        if (auth[0]) return null; // ventana de Google: se carga todo tal cual
                        if (r.isForMainFrame()) {
                            String u = r.getUrl().toString();
                            if (!decided[0] && isSignIn(r.getUrl().getHost())) {
                                // Inicio de sesión de Google: se muestra la ventana de verdad, unida a la página que la abrió.
                                auth[0] = true;
                                decided[0] = true;
                                ui.post(() -> showAuthWindow(x));
                                return null;
                            }
                            ui.post(() -> popupTarget(x, u, decided));
                        }
                        return new WebResourceResponse("text/plain", "utf-8", new ByteArrayInputStream(new byte[0]));
                    }
                });
                tmp.setWebChromeClient(new WebChromeClient() {
                    @Override
                    public void onCloseWindow(WebView w) {
                        // Google cierra su ventana al terminar y la página de origen recibe la sesión.
                        if (w == authWeb) closeAuthWindow();
                        else destroyQuietly(w);
                    }
                });
                ui.postDelayed(() -> { if (!auth[0]) destroyQuietly(tmp); }, 15000);
                WebView.WebViewTransport t = (WebView.WebViewTransport) resultMsg.obj;
                t.setWebView(tmp);
                resultMsg.sendToTarget();
                return true;
            }
        });
    }

    // ---------------------------------------------------------------- navegador "normal" (para iniciar sesión con Google)

    private static final Pattern CHROME_VER = Pattern.compile("Chrome/(\\d+)\\.([\\d.]+)");

    /**
     * Ajusta un WebView para que se presente como un navegador Chromium cualquiera (como Opera o Brave):
     * Google rechaza iniciar sesión en los navegadores internos de las apps, y los reconoce por la marca «wv» del
     * agente de usuario, por la cabecera X-Requested-With con el nombre de la app y por la marca «Android WebView»
     * de las Client Hints. Nada de esto cambia qué páginas se cargan ni qué datos se envían a tu servidor.
     */
    private void asBrowser(WebView w) {
        WebSettings s = w.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        String ua = s.getUserAgentString();
        Matcher m = CHROME_VER.matcher(ua);
        boolean found = m.find();
        String major = found ? m.group(1) : "131";
        String full = found ? m.group(1) + "." + m.group(2) : major + ".0.0.0";
        s.setUserAgentString("Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/"
                + major + ".0.0.0 Mobile Safari/537.36");
        try {
            if (WebViewFeature.isFeatureSupported(WebViewFeature.REQUESTED_WITH_HEADER_ALLOW_LIST)) {
                WebSettingsCompat.setRequestedWithHeaderOriginAllowList(s, Collections.emptySet());
            }
        } catch (Throwable ignored) { }
        try {
            if (WebViewFeature.isFeatureSupported(WebViewFeature.USER_AGENT_METADATA)) {
                List<UserAgentMetadata.BrandVersion> brands = new ArrayList<>();
                brands.add(new UserAgentMetadata.BrandVersion.Builder().setBrand("Chromium").setMajorVersion(major).setFullVersion(full).build());
                brands.add(new UserAgentMetadata.BrandVersion.Builder().setBrand("Not_A Brand").setMajorVersion("24").setFullVersion("24.0.0.0").build());
                UserAgentMetadata md = new UserAgentMetadata.Builder(WebSettingsCompat.getUserAgentMetadata(s))
                        .setBrandVersionList(brands).setPlatform("Android").setMobile(true).build();
                WebSettingsCompat.setUserAgentMetadata(s, md);
            }
        } catch (Throwable ignored) { }
        CookieManager.getInstance().setAcceptThirdPartyCookies(w, true);
    }

    private static boolean isSignIn(String host) {
        return host != null && (host.equals("accounts.google.com") || host.equals("accounts.youtube.com"));
    }

    private LinearLayout authView;
    private WebView authWeb;

    /** Muestra la ventana de inicio de sesión de Google encima de la app, unida a la página que la abrió (window.opener). */
    private void showAuthWindow(WebView popup) {
        if (authView != null) return;
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setBackgroundColor(Color.WHITE);
        col.setClickable(true);
        col.setFitsSystemWindows(true);
        LinearLayout top = new LinearLayout(this);
        top.setGravity(Gravity.CENTER_VERTICAL);
        top.setBackgroundColor(BG);
        top.setPadding(dp(12), 0, dp(4), 0);
        TextView t = new TextView(this);
        t.setText("Iniciar sesión con Google");
        t.setTextColor(FG);
        t.setGravity(Gravity.CENTER_VERTICAL);
        top.addView(t, new LinearLayout.LayoutParams(0, dp(44), 1f));
        top.addView(tool("✕", v -> closeAuthWindow()), new LinearLayout.LayoutParams(dp(44), dp(44)));
        col.addView(top, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(46)));
        if (popup.getParent() != null) ((android.view.ViewGroup) popup.getParent()).removeView(popup);
        popup.setBackgroundColor(Color.WHITE);
        col.addView(popup, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f));
        addContentView(col, new android.view.ViewGroup.LayoutParams(
                android.view.ViewGroup.LayoutParams.MATCH_PARENT, android.view.ViewGroup.LayoutParams.MATCH_PARENT));
        authView = col;
        authWeb = popup;
        hideStatus();
    }

    private void closeAuthWindow() {
        if (authView == null) return;
        LinearLayout v = authView;
        WebView w = authWeb;
        authView = null;
        authWeb = null;
        if (v.getParent() != null) ((android.view.ViewGroup) v.getParent()).removeView(v);
        if (w != null) {
            v.removeView(w);
            destroyQuietly(w);
        }
        // La página de ManhwaWeb guarda la sesión al recibir la respuesta de Google; se recarga para verla.
        ui.postDelayed(() -> { if (isManhwaweb(pageHost)) web.reload(); }, 1200);
    }

    // ---------------------------------------------------------------- bloqueo (estilo Brave Shields)

    private static String hostOf(String url) {
        try {
            String h = Uri.parse(url).getHost();
            return h == null ? "" : h.toLowerCase();
        } catch (Exception e) {
            return "";
        }
    }

    /** En tu MangaShelf, los enlaces que abren otra pestaña (Leer, Abrir, Cap. N) se abren en la app directamente. */
    private void hookLibrary(String url) {
        String sh = hostOf(prefs.server());
        if (sh.isEmpty() || !sh.equals(hostOf(url))) return;
        web.evaluateJavascript("(function(){if(window.__msHook)return;window.__msHook=1;"
                + "document.addEventListener('click',function(e){var a=e.target.closest&&e.target.closest('a[target=\\\"_blank\\\"]');"
                + "if(!a||!/^https?:/i.test(a.href))return;e.preventDefault();e.stopPropagation();"
                + "setTimeout(function(){MSBridge.openFromLibrary(a.href);},0);},true);})()", null);
    }

    /** ¿Está activo el bloqueo para la página actual? (ajuste general + interruptor por sitio) */
    private boolean shieldsOn(String host) {
        return prefs.adblock() && !prefs.siteOff(host);
    }

    private void destroyQuietly(WebView w) {
        try {
            w.stopLoading();
            w.destroy();
        } catch (Exception ignored) { }
    }

    /** Una ventana emergente quiere abrir {@code url}: se abre solo si es del mismo sitio y no está en las listas. */
    private void popupTarget(WebView tmp, String url, boolean[] decided) {
        if (decided[0] || !(url.startsWith("http://") || url.startsWith("https://"))) return;
        decided[0] = true;
        ui.post(() -> destroyQuietly(tmp));
        String opener = pageHost;
        String cur = web.getUrl();
        if (cur != null && hostOf(cur).equals(hostOf(prefs.server())) && !hostOf(cur).isEmpty()) {
            load(url); // ventana nueva abierta desde tu biblioteca
            return;
        }
        if (shieldsOn(opener) && AdBlock.blockedPopup(url, opener)) {
            notePopup(url);
        } else if (opener.equals(hostOf(prefs.server()))) {
            // «Leer» / «Abrir» de tu biblioteca (target=_blank hacia la web de lectura): se abre sin preguntar.
            // Es lo mismo que pulsar «Abrir» en el aviso; el bloqueo de la página que se abre no cambia.
            load(url);
        } else if (site(url).equals(site(web.getUrl() == null ? "" : web.getUrl())) || !prefs.noRedirects()) {
            load(url); // enlace normal con target=_blank del mismo sitio
        } else {
            notePopup(url);
        }
    }

    private void notePopup(String url) {
        String host = hostOf(url);
        if (isSignIn(host)) return; // la ventana de Google se maneja aparte
        ui.post(() -> showStatus("Ventana o redirección bloqueada: " + host, "Abrir", () -> {
            hideStatus();
            userNavAt = SystemClock.uptimeMillis();
            web.loadUrl(url);
        }, 7000));
    }

    /** Oculta con CSS los elementos que las listas marcan como anuncios en esta página. */
    private void applyCosmetics(String url) {
        String host = hostOf(url);
        if (host.isEmpty() || !shieldsOn(host) || host.equals(hostOf(prefs.server()))) return;
        List<String> sels = AdBlock.cosmetic(host);
        if (sels.isEmpty()) return;
        JSONArray arr = new JSONArray();
        for (String x : sels) arr.put(x);
        web.evaluateJavascript("(function(sels){try{var ok=[];for(var i=0;i<sels.length;i++){try{document.querySelector(sels[i]);ok.push(sels[i]);}catch(e){}}"
                + "var css='';for(var j=0;j<ok.length;j+=40){css+=ok.slice(j,j+40).join(',')+'{display:none!important}\\n';}"
                + "var st=document.getElementById('__ms_cosm')||document.createElement('style');st.id='__ms_cosm';st.textContent=css;"
                + "(document.head||document.documentElement).appendChild(st);}catch(e){}})(" + arr + ")", null);
    }

    // ---------------------------------------------------------------- seguimiento

    private void maybeTrack(String url, long delay) {
        if (!prefs.configured() || url == null || !url.startsWith("http")) return;
        String host = Uri.parse(url).getHost();
        String serverHost = Uri.parse(prefs.server()).getHost();
        if (host == null || host.equals(serverHost)) return;
        long now = System.currentTimeMillis();
        Long last = recent.get(url);
        if (last != null && now - last < 60000) return;
        recent.put(url, now);
        if (recent.size() > 300) recent.clear();
        schedule(url, 0, delay);
    }

    private void schedule(String url, int tries, long delay) {
        ui.postDelayed(() -> {
            String cur = web.getUrl();
            if (cur == null || !cur.equals(url)) return; // ya cambiaste de página
            if (web.getProgress() < 100 && tries < 10) {
                schedule(url, tries + 1, 1000);
                return;
            }
            track(url);
        }, delay);
    }

    private static JSONObject unwrapObject(String v) {
        try {
            if (v == null || v.equals("null")) return null;
            Object o = new JSONTokener(v).nextValue();
            return o instanceof String ? new JSONObject((String) o) : null;
        } catch (JSONException e) {
            return null;
        }
    }

    private static String opt(JSONObject o, String k) {
        return o.has(k) && !o.isNull(k) ? o.optString(k) : null;
    }

    private static String num(double d) {
        return d == Math.floor(d) ? String.valueOf((long) d) : String.valueOf(d);
    }

    private void track(String url) {
        io.execute(() -> {
            String rule = "null";
            try {
                String r = Api.call(prefs, "/rule?url=" + URLEncoder.encode(url, "UTF-8"), null).trim();
                if (r.startsWith("{")) rule = r;
            } catch (Exception ignored) { }
            final String ruleJson = rule;
            ui.post(() -> {
                String script = "(function(){" + commonJs + "\ntry{return JSON.stringify(detectPage(" + ruleJson
                        + ",false));}catch(e){return JSON.stringify({error:String(e)});}})()";
                web.evaluateJavascript(script, v -> {
                    JSONObject d = unwrapObject(v);
                    if (d == null || d.has("error")) return;
                    String kind = d.optString("kind");
                    if (!kind.equals("chapter") && !kind.equals("series")) return;
                    report(d);
                });
            });
        });
    }

    private void report(JSONObject d) {
        io.execute(() -> {
            try {
                JSONObject res = new JSONObject(Api.call(prefs, "/report", d.toString()));
                ui.post(() -> afterReport(d, res));
            } catch (Exception e) {
                ui.post(() -> showStatus("MangaShelf: " + e.getMessage(), null, null, 6000));
            }
        });
    }

    private void afterReport(JSONObject d, JSONObject res) {
        JSONObject matched = res.optJSONObject("matched");
        if (matched == null) {
            showStatus("Esta página no está en tu biblioteca", "Añadir", () -> offerAdd(d), 0);
            return;
        }
        String title = matched.optString("title");
        JSONArray changed = res.optJSONArray("changed");
        boolean read = false;
        boolean latest = false;
        for (int i = 0; changed != null && i < changed.length(); i++) {
            if ("read".equals(changed.optString(i))) read = true;
            if ("latest".equals(changed.optString(i))) latest = true;
        }
        double chapter = d.optDouble("chapter", Double.NaN);
        double last = d.optDouble("latest", Double.NaN);
        if (read && !Double.isNaN(chapter)) {
            showStatus("✓ «" + title + "»: leído hasta el cap. " + num(chapter), null, null, 4000);
        } else if (latest && !Double.isNaN(last)) {
            showStatus("«" + title + "»: último capítulo " + num(last), null, null, 4000);
        } else if (latest && !Double.isNaN(chapter)) {
            showStatus("«" + title + "»: último capítulo " + num(chapter), null, null, 4000);
        }
    }

    private void offerAdd(JSONObject d) {
        io.execute(() -> {
            try {
                JSONArray list = new JSONArray(Api.call(prefs, "/series", null));
                ui.post(() -> showAddDialog(d, list));
            } catch (Exception e) {
                ui.post(() -> flash("MangaShelf: " + e.getMessage()));
            }
        });
    }

    private void showAddDialog(JSONObject d, JSONArray list) {
        String url = d.optString("url");
        String host = Uri.parse(url).getHost();
        if (host != null && host.startsWith("www.")) host = host.substring(4);
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setPadding(dp(20), dp(8), dp(20), 0);

        if (d.optString("kind").equals("series")) {
            EditText title = new EditText(this);
            title.setText(opt(d, "title") == null ? "" : opt(d, "title"));
            title.setHint("Título");
            col.addView(title);
            List<String> names = new ArrayList<>();
            names.add("Serie nueva");
            for (int i = 0; i < list.length(); i++) names.add("Otra web de: " + list.optJSONObject(i).optString("title"));
            Spinner target = new Spinner(this);
            target.setAdapter(new ArrayAdapter<>(this, android.R.layout.simple_spinner_dropdown_item, names));
            col.addView(target);
            EditText read = new EditText(this);
            read.setHint("Vas en el capítulo (opcional)");
            read.setInputType(android.text.InputType.TYPE_CLASS_NUMBER | android.text.InputType.TYPE_NUMBER_FLAG_DECIMAL);
            col.addView(read);
            new AlertDialog.Builder(this).setTitle("Añadir a MangaShelf").setView(col)
                    .setNegativeButton("Cancelar", null)
                    .setPositiveButton("Añadir", (dlg, w) -> {
                        try {
                            JSONObject body = new JSONObject();
                            body.put("url", url);
                            body.put("title", title.getText().toString().trim());
                            if (opt(d, "cover") != null) body.put("cover", opt(d, "cover"));
                            if (!d.isNull("latest") && d.has("latest")) body.put("latest", d.get("latest"));
                            if (opt(d, "latestUrl") != null) body.put("latestUrl", opt(d, "latestUrl"));
                            int pos = target.getSelectedItemPosition();
                            if (pos > 0) body.put("seriesId", list.optJSONObject(pos - 1).optString("id"));
                            String rd = read.getText().toString().trim();
                            if (!rd.isEmpty()) body.put("read", Double.parseDouble(rd));
                            post("/add", body, "Añadida a MangaShelf");
                        } catch (Exception e) {
                            flash("No se pudo añadir: " + e.getMessage());
                        }
                    }).show();
            return;
        }

        // Capítulo de una serie desconocida: se asigna a una serie que ya tenga enlaces de esta web.
        List<String> names = new ArrayList<>();
        List<String> ids = new ArrayList<>();
        for (int i = 0; i < list.length(); i++) {
            JSONObject s = list.optJSONObject(i);
            JSONArray hosts = s.optJSONArray("hosts");
            for (int j = 0; hosts != null && j < hosts.length(); j++) {
                if (hosts.optString(j).equals(host)) {
                    names.add(s.optString("title"));
                    ids.add(s.optString("id"));
                    break;
                }
            }
        }
        if (names.isEmpty()) {
            new AlertDialog.Builder(this).setTitle("No sé a qué serie pertenece")
                    .setMessage("Ninguna serie de tu biblioteca tiene un enlace de " + host
                            + ". Abre la página de la serie en esta web y añádela desde ahí.")
                    .setPositiveButton("Entendido", null).show();
            return;
        }
        Spinner sp = new Spinner(this);
        sp.setAdapter(new ArrayAdapter<>(this, android.R.layout.simple_spinner_dropdown_item, names));
        col.addView(sp);
        double chapter = d.optDouble("chapter", Double.NaN);
        new AlertDialog.Builder(this).setTitle("Voy en el capítulo " + (Double.isNaN(chapter) ? "?" : num(chapter))).setView(col)
                .setNegativeButton("Cancelar", null)
                .setPositiveButton("Guardar", (dlg, w) -> {
                    try {
                        JSONObject body = new JSONObject();
                        body.put("seriesId", ids.get(sp.getSelectedItemPosition()));
                        body.put("url", url);
                        body.put("kind", "chapter");
                        body.put("chapter", chapter);
                        post("/assign", body, "Guardado. Se recordará esta ruta.");
                    } catch (Exception e) {
                        flash("No se pudo guardar: " + e.getMessage());
                    }
                }).show();
    }

    private void post(String path, JSONObject body, String okMessage) {
        io.execute(() -> {
            try {
                Api.call(prefs, path, body.toString());
                ui.post(() -> { flash(okMessage); hideStatus(); });
            } catch (Exception e) {
                ui.post(() -> flash("MangaShelf: " + e.getMessage()));
            }
        });
    }

    // ---------------------------------------------------------------- añadir varias series de un listado

    private final class Bridge {
        /** Lo llama la página de tu MangaShelf al tocar «Leer» / «Abrir»: se abre aquí, sin pasar por el bloqueo. */
        @JavascriptInterface
        public void openFromLibrary(String url) {
            ui.post(() -> {
                String cur = web.getUrl();
                String sh = hostOf(prefs.server());
                if (cur == null || sh.isEmpty() || !sh.equals(hostOf(cur))) return; // solo desde tu biblioteca
                if (url == null || !(url.startsWith("http://") || url.startsWith("https://"))) return;
                userNavAt = SystemClock.uptimeMillis();
                hideStatus();
                web.loadUrl(url);
            });
        }

        @JavascriptInterface
        public void done(String nonce, String json) {
            ui.post(() -> {
                if (pendingNonce != null && pendingNonce.equals(nonce)) {
                    Consumer<String> cb = pendingCb;
                    pendingNonce = null;
                    pendingCb = null;
                    cb.accept(json);
                }
            });
        }
    }

    /** Ejecuta código asíncrono en la página (con las funciones de la extensión) y recibe su resultado por el puente. */
    private void runAsync(String body, long timeoutMs, Consumer<String> cb) {
        String nonce = UUID.randomUUID().toString();
        pendingNonce = nonce;
        pendingCb = cb;
        String script = "(async function(){var __n=\"" + nonce + "\";" + commonJs + "\ntry{" + body
                + "}catch(e){MSBridge.done(__n,JSON.stringify({__error:String(e)}));}})()";
        web.evaluateJavascript(script, null);
        ui.postDelayed(() -> {
            if (nonce.equals(pendingNonce)) {
                pendingNonce = null;
                pendingCb = null;
                cb.accept(null);
            }
        }, timeoutMs);
    }

    private static String[] listFunctions(String host) {
        if (host == null) return null;
        if (host.startsWith("www.")) host = host.substring(4);
        if (host.equals("lector-mangas.lat")) return new String[]{"scanLectorMangaSeries", "readLectorMangaSeries"};
        if (isOlympus(host)) {
            return new String[]{"scanOlympusSeries", "readOlympusSeries"};
        }
        return null;
    }

    private void startListAdd() {
        if (!prefs.configured()) { flash("Configura el servidor y el token en Ajustes"); return; }
        String url = web.getUrl();
        String[] fn = url == null ? null : listFunctions(Uri.parse(url).getHost());
        if (fn == null) {
            flash("Abre el catálogo de Lector Manga u Olympus y vuelve a probar.");
            return;
        }
        String script = "(function(){" + commonJs + "\ntry{return JSON.stringify(" + fn[0] + "());}catch(e){return null;}})()";
        web.evaluateJavascript(script, v -> {
            JSONArray found = null;
            try {
                Object o = v == null || v.equals("null") ? null : new JSONTokener(v).nextValue();
                if (o instanceof String) found = new JSONArray((String) o);
            } catch (JSONException ignored) { }
            if (found == null || found.length() == 0) {
                flash("No encontré series en esta página. Abre el catálogo, una lista o el inicio.");
                return;
            }
            showPicker(found, fn[1]);
        });
    }

    private void showPicker(JSONArray found, String readFn) {
        ScrollView sv = new ScrollView(this);
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setPadding(dp(18), dp(6), dp(18), 0);
        sv.addView(col);
        CheckBox atDay = new CheckBox(this);
        atDay.setText("Dejarlas al día (sin pendientes)");
        atDay.setChecked(true);
        col.addView(atDay);
        List<CheckBox> boxes = new ArrayList<>();
        for (int i = 0; i < found.length(); i++) {
            CheckBox c = new CheckBox(this);
            c.setText(found.optJSONObject(i).optString("title"));
            c.setChecked(true);
            boxes.add(c);
            col.addView(c);
        }
        new AlertDialog.Builder(this).setTitle(found.length() + " series en esta página").setView(sv)
                .setNeutralButton("Ninguna", null)
                .setNegativeButton("Cancelar", null)
                .setPositiveButton("Añadir", (dlg, w) -> {
                    JSONArray slugs = new JSONArray();
                    for (int i = 0; i < boxes.size(); i++) if (boxes.get(i).isChecked()) slugs.put(found.optJSONObject(i).optString("slug"));
                    if (slugs.length() == 0) return;
                    runBatches(slugs, readFn, atDay.isChecked(), 0, new int[]{0, 0}, new ArrayList<>());
                }).show().getButton(AlertDialog.BUTTON_NEUTRAL).setOnClickListener(v -> {
                    boolean any = false;
                    for (CheckBox c : boxes) any |= c.isChecked();
                    for (CheckBox c : boxes) c.setChecked(!any);
                });
    }

    /** De 8 en 8: cada serie se lee desde la propia página (tu navegador), con pausa entre una y otra. */
    private void runBatches(JSONArray slugs, String readFn, boolean atDay, int from, int[] totals, List<String> failed) {
        if (from >= slugs.length()) {
            hideStatus();
            String msg = totals[0] + " añadidas, " + totals[1] + " ya estaban" + (failed.isEmpty() ? "." : ", " + failed.size() + " con error.");
            AlertDialog.Builder b = new AlertDialog.Builder(this).setTitle("Listo").setPositiveButton("Aceptar", null);
            StringBuilder sb = new StringBuilder(msg);
            for (int i = 0; i < Math.min(5, failed.size()); i++) sb.append("\n• ").append(failed.get(i));
            b.setMessage(sb.toString()).show();
            return;
        }
        showStatus("Leyendo series… " + from + " de " + slugs.length(), null, null, 0);
        JSONArray part = new JSONArray();
        for (int i = from; i < Math.min(from + 8, slugs.length()); i++) part.put(slugs.optString(i));
        runAsync("var r=await " + readFn + "(" + part + ");MSBridge.done(__n,JSON.stringify(r));", 120000, json -> {
            JSONArray results = null;
            try {
                if (json != null) results = new JSONArray(json);
            } catch (JSONException ignored) { }
            if (results == null) {
                hideStatus();
                flash("No se pudo leer la página. No cambies de página mientras se añaden.");
                return;
            }
            JSONArray items = new JSONArray();
            for (int i = 0; i < results.length(); i++) {
                JSONObject r = results.optJSONObject(i);
                if (r == null) continue;
                if (r.has("error")) {
                    failed.add(r.optString("slug") + ": " + r.optString("error"));
                    continue;
                }
                try {
                    JSONObject it = new JSONObject();
                    it.put("url", r.optString("url"));
                    it.put("title", r.optString("title"));
                    if (opt(r, "cover") != null) it.put("cover", opt(r, "cover"));
                    if (r.has("latest") && !r.isNull("latest")) {
                        it.put("latest", r.get("latest"));
                        if (atDay) it.put("read", r.get("latest"));
                    }
                    if (opt(r, "latestUrl") != null) it.put("latestUrl", opt(r, "latestUrl"));
                    items.put(it);
                } catch (JSONException ignored) { }
            }
            if (items.length() == 0) {
                runBatches(slugs, readFn, atDay, from + 8, totals, failed);
                return;
            }
            io.execute(() -> {
                try {
                    JSONObject body = new JSONObject();
                    body.put("items", items);
                    JSONObject res = new JSONObject(Api.call(prefs, "/bulk", body.toString()));
                    totals[0] += res.optInt("created");
                    totals[1] += res.optInt("skipped");
                    JSONArray f = res.optJSONArray("failed");
                    for (int i = 0; f != null && i < f.length(); i++) {
                        failed.add(f.optJSONObject(i).optString("title") + ": " + f.optJSONObject(i).optString("error"));
                    }
                } catch (Exception e) {
                    failed.add(e.getMessage());
                }
                ui.post(() -> runBatches(slugs, readFn, atDay, from + 8, totals, failed));
            });
        });
    }

    // ---------------------------------------------------------------- importar biblioteca de ManhwaWeb

    private static boolean isManhwaweb(String host) {
        return host != null && (host.equals("manhwaweb.com") || host.equals("www.manhwaweb.com"));
    }

    private void runImportHere(Runnable r) { r.run(); }

    private void importManhwaweb() {
        if (!prefs.configured()) { flash("Configura el servidor y el token en Ajustes"); return; }
        if (!isManhwaweb(pageHost)) { load("https://manhwaweb.com"); flash("Abre ManhwaWeb con tu sesión iniciada y vuelve a pulsar Importar."); return; }
        runImportHere(() -> {
            showStatus("Leyendo tus listas de ManhwaWeb…", null, null, 0);
            runAsync("var r=await readManhwawebLibrary();MSBridge.done(__n,JSON.stringify(r));", 180000, json -> {
                JSONObject r = null;
                try {
                    if (json != null) r = new JSONObject(json);
                } catch (JSONException ignored) { }
                if (r == null || r.has("__error") || r.has("error") || r.optJSONArray("items") == null) {
                    hideStatus();
                    String why = r == null ? "No se pudo leer la biblioteca." : r.has("error") ? r.optString("error") : "No se pudo leer la biblioteca.";
                    new AlertDialog.Builder(this).setTitle("Importar de ManhwaWeb")
                            .setMessage(why + "\n\nInicia sesión en ManhwaWeb (Iniciar Sesión → Google) y vuelve a intentarlo.")
                            .setPositiveButton("Aceptar", null).show();
                    return;
                }
                JSONArray items = r.optJSONArray("items");
                if (items.length() == 0) {
                    hideStatus();
                    flash("Tu biblioteca de ManhwaWeb está vacía.");
                    return;
                }
                sendImport(items, 0, new int[]{0, 0}, new ArrayList<>());
            });
        });
    }

    private void sendImport(JSONArray items, int from, int[] totals, List<String> failed) {
        if (from >= items.length()) {
            hideStatus();
            StringBuilder sb = new StringBuilder(totals[0] + " importadas, " + totals[1] + " ya estaban"
                    + (failed.isEmpty() ? "." : ", " + failed.size() + " con error."));
            for (int i = 0; i < Math.min(5, failed.size()); i++) sb.append("\n• ").append(failed.get(i));
            new AlertDialog.Builder(this).setTitle("Listo").setMessage(sb.toString()).setPositiveButton("Aceptar", null).show();
            return;
        }
        showStatus("Enviando a MangaShelf… " + Math.min(from + 100, items.length()) + " de " + items.length(), null, null, 0);
        JSONArray part = new JSONArray();
        for (int i = from; i < Math.min(from + 100, items.length()); i++) part.put(items.opt(i));
        io.execute(() -> {
            try {
                JSONObject body = new JSONObject();
                body.put("items", part);
                JSONObject res = new JSONObject(Api.call(prefs, "/import", body.toString()));
                totals[0] += res.optInt("created");
                totals[1] += res.optInt("skipped");
                JSONArray f = res.optJSONArray("failed");
                for (int i = 0; f != null && i < f.length(); i++) {
                    failed.add(f.optJSONObject(i).optString("title") + ": " + f.optJSONObject(i).optString("error"));
                }
            } catch (Exception e) {
                failed.add(e.getMessage());
            }
            ui.post(() -> sendImport(items, from + 100, totals, failed));
        });
    }

    // ---------------------------------------------------------------- importar biblioteca de Olympus

    private static boolean isOlympus(String host) {
        return host != null && (host.equals("olympusxyz.com") || host.equals("www.olympusxyz.com") || host.startsWith("zonaolympus."));
    }

    /** Favoritos + historial de Olympus, leídos en la propia página con tu sesión (no sale del teléfono). */
    private void importOlympus() {
        if (!prefs.configured()) { flash("Configura el servidor y el token en Ajustes"); return; }
        showStatus("Leyendo tu biblioteca de Olympus…", null, null, 0);
        runAsync("var r=await readOlympusLibrary();MSBridge.done(__n,JSON.stringify(r));", 120000, json -> {
            JSONObject r = null;
            try { if (json != null) r = new JSONObject(json); } catch (JSONException ignored) { }
            JSONArray lib = r == null ? null : r.optJSONArray("items");
            if (lib == null) {
                hideStatus();
                new AlertDialog.Builder(this).setTitle("Importar de Olympus")
                        .setMessage(r != null && r.has("error") ? r.optString("error") : "No se pudo leer tu biblioteca.")
                        .setPositiveButton("Aceptar", null).show();
                return;
            }
            if (lib.length() == 0) { hideStatus(); flash("No hay series en tus favoritos ni en tu historial."); return; }
            olympusBatch(lib, 0, new int[]{0, 0}, new ArrayList<>());
        });
    }

    private void olympusBatch(JSONArray lib, int from, int[] totals, List<String> failed) {
        if (from >= lib.length()) {
            hideStatus();
            StringBuilder sb = new StringBuilder(totals[0] + " importadas, " + totals[1] + " ya estaban"
                    + (failed.isEmpty() ? "." : ", " + failed.size() + " con error."));
            for (int i = 0; i < Math.min(5, failed.size()); i++) sb.append("\n• ").append(failed.get(i));
            new AlertDialog.Builder(this).setTitle("Listo").setMessage(sb.toString()).setPositiveButton("Aceptar", null).show();
            return;
        }
        showStatus("Leyendo series… " + from + " de " + lib.length(), null, null, 0);
        Map<String, JSONObject> bySlug = new HashMap<>();
        JSONArray slugs = new JSONArray();
        for (int i = from; i < Math.min(from + 8, lib.length()); i++) {
            JSONObject it = lib.optJSONObject(i);
            bySlug.put(it.optString("slug"), it);
            slugs.put(it.optString("slug"));
        }
        runAsync("var r=await readOlympusSeries(" + slugs + ");MSBridge.done(__n,JSON.stringify(r));", 120000, json -> {
            JSONArray res = null;
            try { if (json != null) res = new JSONArray(json); } catch (JSONException ignored) { }
            if (res == null) { hideStatus(); flash("No se pudo leer la página. No cambies de página mientras se importa."); return; }
            JSONArray items = new JSONArray();
            for (int i = 0; i < res.length(); i++) {
                JSONObject x = res.optJSONObject(i);
                if (x == null) continue;
                JSONObject src = bySlug.get(x.optString("slug"));
                if (x.has("error")) { failed.add((src == null ? x.optString("slug") : src.optString("title")) + ": " + x.optString("error")); continue; }
                try {
                    JSONObject it = new JSONObject();
                    it.put("url", x.optString("url"));
                    it.put("title", x.optString("title", src == null ? "" : src.optString("title")));
                    String cover = opt(x, "cover") != null ? opt(x, "cover") : (src == null ? null : opt(src, "cover"));
                    if (cover != null) it.put("cover", cover);
                    if (x.has("latest") && !x.isNull("latest")) it.put("latest", x.get("latest"));
                    if (opt(x, "latestUrl") != null) it.put("latestUrl", opt(x, "latestUrl"));
                    if (src != null && src.has("read") && !src.isNull("read")) it.put("read", src.get("read"));
                    items.put(it);
                } catch (JSONException ignored) { }
            }
            if (items.length() == 0) { olympusBatch(lib, from + 8, totals, failed); return; }
            io.execute(() -> {
                try {
                    JSONObject body = new JSONObject();
                    body.put("items", items);
                    JSONObject out = new JSONObject(Api.call(prefs, "/bulk", body.toString()));
                    totals[0] += out.optInt("created");
                    totals[1] += out.optInt("skipped");
                    JSONArray f = out.optJSONArray("failed");
                    for (int i = 0; f != null && i < f.length(); i++) failed.add(f.optJSONObject(i).optString("title") + ": " + f.optJSONObject(i).optString("error"));
                } catch (Exception e) { failed.add(e.getMessage()); }
                ui.post(() -> olympusBatch(lib, from + 8, totals, failed));
            });
        });
    }
}
