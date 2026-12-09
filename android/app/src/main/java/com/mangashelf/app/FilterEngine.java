package com.mangashelf.app;

import java.io.BufferedReader;
import java.io.IOException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * Lector de listas de filtros (sintaxis Adblock Plus / uBlock Origin / EasyList), la misma familia de listas que usa
 * Brave. Es una versión reducida del motor de Brave: entiende las reglas ancladas a un dominio
 * ({@code ||dominio^}, con ruta opcional), sus opciones principales ({@code third-party}, {@code popup},
 * {@code domain=}), las excepciones {@code @@} y los filtros cosméticos de CSS ({@code ##.selector}).
 * Lo que no entiende se ignora. No usa nada de Android: se puede probar con un simple {@code java}.
 */
final class FilterEngine {
    /** Una regla de red anclada a un dominio. */
    private static final class Rule {
        final String path;       // prefijo de ruta (empieza por "/") o null = cualquier ruta
        final int party;         // 0 = cualquiera, 1 = solo de terceros, -1 = solo del mismo sitio
        final boolean popup;     // solo vale para ventanas emergentes y redirecciones
        final String[] include;  // domain=a.com|b.com → solo en esas páginas
        final String[] exclude;  // domain=~a.com → no en esas páginas

        Rule(String path, int party, boolean popup, String[] include, String[] exclude) {
            this.path = path;
            this.party = party;
            this.popup = popup;
            this.include = include;
            this.exclude = exclude;
        }
    }

    private static final int MAX_GENERIC_CSS = 3000;
    private static final Set<String> UNSUPPORTED = new HashSet<>(Arrays.asList(
            "document", "doc", "elemhide", "ehide", "generichide", "ghide", "specifichide", "shide", "csp",
            "removeparam", "queryprune", "replace", "badfilter", "denyallow", "from", "to", "method", "header",
            "permissions", "cname", "rewrite"));
    private static final String[] CSS_UNSUPPORTED = {
            "+js(", ":has-text(", ":xpath(", ":matches-css", ":-abp-", ":upward(", ":style(", ":remove(", ":contains(",
            ":matches-path(", ":min-text-length(", ":watch-attr(", ":others(", ":matches-media(", ":matches-attr(",
            ":nth-ancestor(", ":not(:has-text", "^", "{", "}"};

    private final Map<String, List<Rule>> block = new HashMap<>();
    private final Map<String, List<Rule>> allow = new HashMap<>();
    private final Map<String, List<String>> hostCss = new HashMap<>();
    private final List<String> genericCss = new ArrayList<>();
    private int rules = 0;

    int ruleCount() { return rules; }

    // ---------------------------------------------------------------- lectura

    void addList(BufferedReader in) throws IOException {
        String line;
        while ((line = in.readLine()) != null) addLine(line);
    }

    void addLine(String raw) {
        String line = raw.trim();
        if (line.isEmpty() || line.charAt(0) == '!' || line.charAt(0) == '[') return;

        // Filtros cosméticos: "dominios##selector". Las excepciones (#@#) y los de scripts (#%#, #$#, #?#) no se usan.
        int c = line.indexOf("##");
        if (c >= 0 && line.indexOf("#@#") < 0) {
            addCosmetic(line.substring(0, c), line.substring(c + 2));
            return;
        }
        if (line.contains("#@#") || line.contains("#?#") || line.contains("#$#") || line.contains("#%#")) return;

        boolean exception = line.startsWith("@@");
        if (exception) line = line.substring(2);

        // Archivos "hosts" (0.0.0.0 dominio) y listas de un dominio por línea.
        if (!exception && !line.startsWith("|") && !line.startsWith("/") && !line.contains("$")) {
            String h = line;
            if (h.startsWith("0.0.0.0 ") || h.startsWith("127.0.0.1 ")) h = h.substring(h.indexOf(' ') + 1).trim();
            if (h.matches("[a-z0-9][a-z0-9.-]*\\.[a-z][a-z0-9-]+")) {
                addRule(block, h.toLowerCase(Locale.ROOT), new Rule(null, 0, false, null, null));
                return;
            }
        }
        if (!line.startsWith("||")) return;

        String pattern = line.substring(2);
        String opts = "";
        int d = pattern.lastIndexOf('$');
        if (d >= 0) {
            opts = pattern.substring(d + 1);
            pattern = pattern.substring(0, d);
        }

        int party = 0;
        boolean popup = false;
        String[] include = null;
        String[] exclude = null;
        if (!opts.isEmpty()) {
            for (String o : opts.split(",")) {
                o = o.trim().toLowerCase(Locale.ROOT);
                if (o.equals("third-party") || o.equals("3p")) party = 1;
                else if (o.equals("~third-party") || o.equals("1p") || o.equals("first-party")) party = -1;
                else if (o.equals("popup") || o.equals("popunder")) popup = true;
                else if (o.startsWith("domain=")) {
                    List<String> inc = new ArrayList<>();
                    List<String> exc = new ArrayList<>();
                    for (String x : o.substring(7).split("\\|")) {
                        if (x.startsWith("~")) exc.add(x.substring(1));
                        else if (!x.isEmpty()) inc.add(x);
                    }
                    if (!inc.isEmpty()) include = inc.toArray(new String[0]);
                    if (!exc.isEmpty()) exclude = exc.toArray(new String[0]);
                } else {
                    String name = o.startsWith("~") ? o.substring(1) : o;
                    int eq = name.indexOf('=');
                    if (eq >= 0) name = name.substring(0, eq);
                    if (UNSUPPORTED.contains(name)) return; // la regla depende de algo que no sabemos aplicar
                    // Tipos de recurso (script, image…): Android no los indica; la regla se aplica a todos.
                }
            }
        }

        // Dominio y ruta: ||dominio^  ||dominio/ruta  ||dominio^/ruta
        int end = 0;
        while (end < pattern.length() && "^/*|:?".indexOf(pattern.charAt(end)) < 0) end++;
        String host = pattern.substring(0, end).toLowerCase(Locale.ROOT);
        if (host.isEmpty() || host.indexOf('.') < 0 || host.startsWith(".") || host.endsWith(".")) return;
        String rest = pattern.substring(end);
        String path = null;
        if (!rest.isEmpty() && !rest.equals("^") && !rest.equals("|")) {
            if (rest.startsWith("^")) rest = rest.substring(1);
            if (!rest.startsWith("/") || rest.contains("*") || rest.contains("^") || rest.contains("|")) return;
            path = rest;
        }
        addRule(exception ? allow : block, host, new Rule(path, party, popup, include, exclude));
    }

    private void addRule(Map<String, List<Rule>> m, String host, Rule r) {
        List<Rule> l = m.get(host);
        if (l == null) {
            l = new ArrayList<>(1);
            m.put(host, l);
        }
        l.add(r);
        rules++;
    }

    private void addCosmetic(String domains, String selector) {
        selector = selector.trim();
        if (selector.isEmpty() || selector.length() > 400) return;
        for (String bad : CSS_UNSUPPORTED) if (selector.contains(bad)) return;
        if (domains.isEmpty()) {
            if (genericCss.size() < MAX_GENERIC_CSS) genericCss.add(selector);
            return;
        }
        for (String d : domains.split(",")) {
            d = d.trim().toLowerCase(Locale.ROOT);
            if (d.isEmpty() || d.startsWith("~") || d.endsWith(".*") || d.indexOf('.') < 0) continue;
            List<String> l = hostCss.get(d);
            if (l == null) {
                l = new ArrayList<>(2);
                hostCss.put(d, l);
            }
            l.add(selector);
        }
    }

    // ---------------------------------------------------------------- consulta

    /** Dominio "de registro" aproximado: últimas dos etiquetas (tres en casos como .co.uk / .com.mx). */
    static String site(String host) {
        if (host == null) return "";
        String[] p = host.toLowerCase(Locale.ROOT).split("\\.");
        if (p.length <= 2) return host.toLowerCase(Locale.ROOT);
        String sld = p[p.length - 2];
        boolean twoPart = p[p.length - 1].length() == 2 && (sld.equals("co") || sld.equals("com") || sld.equals("org")
                || sld.equals("net") || sld.equals("gov") || sld.equals("edu") || sld.equals("ac"));
        int n = twoPart ? 3 : 2;
        StringBuilder sb = new StringBuilder();
        for (int i = p.length - n; i < p.length; i++) {
            if (sb.length() > 0) sb.append('.');
            sb.append(p[i]);
        }
        return sb.toString();
    }

    private static boolean hostMatches(String host, String[] list) {
        if (host == null) return false;
        for (String d : list) if (host.equals(d) || host.endsWith("." + d)) return true;
        return false;
    }

    private static boolean matches(Rule r, String reqHost, String reqPath, String pageHost, boolean popupCtx) {
        if (r.popup && !popupCtx) return false;
        if (r.path != null && !reqPath.startsWith(r.path)) return false;
        if (r.party != 0) {
            boolean third = pageHost != null && !site(pageHost).equals(site(reqHost));
            if (r.party == 1 && !third) return false;
            if (r.party == -1 && third) return false;
        }
        if (r.include != null && !hostMatches(pageHost, r.include)) return false;
        if (r.exclude != null && hostMatches(pageHost, r.exclude)) return false;
        return true;
    }

    private static boolean any(Map<String, List<Rule>> m, String reqHost, String reqPath, String pageHost, boolean popupCtx) {
        String h = reqHost;
        while (true) {
            List<Rule> l = m.get(h);
            if (l != null) for (Rule r : l) if (matches(r, reqHost, reqPath, pageHost, popupCtx)) return true;
            int i = h.indexOf('.');
            if (i < 0 || h.indexOf('.', i + 1) < 0) return false; // no se mira el sufijo suelto (.com)
            h = h.substring(i + 1);
        }
    }

    /**
     * ¿Hay que bloquear esta petición? {@code pageHost} es la página que la pide (para "de terceros");
     * {@code popupCtx} es true cuando es el destino de una ventana emergente o redirección.
     */
    boolean isBlocked(String reqHost, String reqPath, String pageHost, boolean popupCtx) {
        if (reqHost == null || reqHost.isEmpty()) return false;
        reqHost = reqHost.toLowerCase(Locale.ROOT);
        if (reqPath == null || reqPath.isEmpty()) reqPath = "/";
        if (!any(block, reqHost, reqPath, pageHost, popupCtx)) return false;
        return !any(allow, reqHost, reqPath, pageHost, popupCtx);
    }

    /** Selectores CSS que ocultan elementos de anuncios en esa página. */
    List<String> cosmetic(String pageHost) {
        List<String> out = new ArrayList<>();
        if (pageHost == null) return out;
        String h = pageHost.toLowerCase(Locale.ROOT);
        while (true) {
            List<String> l = hostCss.get(h);
            if (l != null) out.addAll(l);
            int i = h.indexOf('.');
            if (i < 0 || h.indexOf('.', i + 1) < 0) break;
            h = h.substring(i + 1);
        }
        out.addAll(genericCss);
        return out;
    }
}
