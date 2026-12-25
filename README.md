# MangaShelf

Rastreador de bibliotecas de manga y manhwa que instalas tú mismo. Reúne en un solo sitio las series que sigues en distintas webs:
**en qué capítulo vas**, **cuál es el último publicado en cada web** y **cuál va más adelantada**. Para leer, te lleva a la web original.

Ejemplo: vas por el capítulo 55 de una serie en la web A y en la web B ya va por el 100. MangaShelf te muestra «Vas en 55 · último 100 en web B · +45» con un botón que abre la web B.

No tiene dependencias: solo necesita Node.js 18 o superior.

## Arrancar

**Linux (servicio systemd):** consulta el [manual de instalación](INSTALL.md).

```bash
sudo ./install.sh
```

**Windows o pruebas rápidas:**

```powershell
npm start
```

Abre <http://localhost:4580>. La primera vez la web te pide crear el **administrador** con un **código de instalación** que aparece en la consola.

| Variable | Por defecto | Para qué |
|---|---|---|
| `PORT` | `4580` | Puerto |
| `HOST` | `127.0.0.1` (`npm start`) · `0.0.0.0` (instalador Linux) | Interfaz donde escucha (`0.0.0.0` = toda la red local) |
| `DATA_DIR` | `./data` | Base de datos |
| `HTTPS_CERT` / `HTTPS_KEY` | — | Rutas a un certificado y su clave para servir HTTPS directamente |
| `TRUST_PROXY` | — | Pon `1` **solo** si hay delante un proxy inverso (Cloudflare Tunnel, Caddy, nginx) |

## Cómo se usa

1. **Añadir:** pega la URL de la página de la serie en la web donde la lees. El servidor la lee una vez y saca el título, la portada y el último capítulo. Puedes añadirla como serie nueva o como «otra web» de una serie que ya tienes.
2. **Biblioteca:** cada serie muestra por dónde vas, el último capítulo en cada web y cuántos te faltan. Botones − / + para mover tu capítulo y «Leer» para abrir la web más adelantada. «Leer» abre directamente **el siguiente capítulo que te falta** (por ejemplo, si vas en el 53 abre el 54) cuando la web da el enlace de cada capítulo —ManhwaWeb, Lector Manga y Olympus; en Olympus solo de los 40 más recientes—, y si no, la web más adelantada. No marca nada como leído: tu progreso cambia cuando la extensión o la app detectan el capítulo que lees, o con − / +.
3. **Novedades:** lista de capítulos nuevos detectados, por día.
   **Portada a mano:** en la ficha de la serie, «Cambiar portada» permite subir una imagen (JPG, PNG, WebP o GIF, hasta 2 MB; se reduce sola antes de subir), pegar la dirección de otra imagen o quitarla. La imagen subida se guarda en `DATA_DIR/covers` y tiene prioridad sobre la que detecta la web; sirve cuando una web bloquea las imágenes.
   **Descargar portadas:** por defecto cada portada se carga desde la web original. En **Admin → Servidor** puedes activar «Descargar las portadas al servidor» para que se guarden en `DATA_DIR/covers` (se ven aunque la web las bloquee o las cambie), y el botón **Descargar portadas** de la biblioteca baja las que aún falten. Va en segundo plano, de una en una; si una web las bloquea, la serie sigue usando la imagen original.
   **Comprobar una sola web:** en la ficha de la serie, cada enlace tiene su botón **Comprobar**, que consulta solo esa página al momento y te dice si hay capítulo nuevo, si no hay cambios o por qué falló. («Comprobar ahora» de la ficha revisa todos los enlaces de la serie; el de la biblioteca, todas tus series.)
4. **Sitios:** se crean solos al añadir enlaces. En cada web eliges cómo detectar el último capítulo:
   - **Automático:** busca enlaces del tipo «Capítulo 100» o direcciones con `/capitulo-100` y toma el mayor. Si la página también enlaza capítulos de otras series, solo cuentan los que comparten la ruta o el identificador de la serie.
   - **Expresión:** tu propia expresión regular sobre el HTML (el grupo 1 es el número), con botón para probarla.
   - **No comprobar:** la web solo se actualiza con la extensión o a mano.
   - **Diagnóstico:** en **Sitios**, en la ficha de cada enlace y al añadir una serie sin capítulos detectados. Muestra qué recibió el servidor (código HTTP, tamaño, texto, tecnología de la web, candidatos a capítulo) y explica el motivo: protección antibots, web que carga con JavaScript, enlaces que solo llevan un número, capítulos de otras series o web inalcanzable. Cuando puede, propone una expresión (a partir de los enlaces o de los datos internos de la página) que aplicas con un clic.
   - **Conectores integrados:** para webs que cargan los capítulos con JavaScript pero tienen datos propios, MangaShelf lee directamente esos datos (título, portada y último capítulo; nunca descarga páginas de capítulos). Ahora mismo: **ManhwaWeb** (`manhwaweb.com/manhwa/…` y `manhwaweb.com/leer/…`) y **Lector Manga** (`lector-mangas.lat/comics/<serie>` y sus capítulos; el último capítulo se saca de los enlaces de la página, incluidos los decimales como 90.5) y **Olympus Scanlation** (`olympusxyz.com/series/comic-<serie>` y sus capítulos; Olympus va cambiando de dominio (`zonaolympus.gettocaboca.com`, `zonaolympus.milkchoco.online`…): cualquier `zonaolympus.<dominio>` cuenta como Olympus y MangaShelf guarda siempre la dirección con `olympusxyz.com`, así que da igual en qué dominio leas; usa la API del sitio y soporta capítulos como 30.2; Olympus cambia cada pocos días el enlace de muchas series —el sufijo con fecha, como `-20261214-080317027`— y el anterior da 404, así que al comprobar se busca el enlace vigente y se actualiza solo). Se aplican solos en modo «Automático»; si pones tu propia expresión en el sitio, esa tiene prioridad. Añadir otra web es sumar una entrada en `server/connectors.js`.
5. **Comprobación automática:** el servidor revisa todos los enlaces cada 6 horas (configurable en **Admin → Servidor**), como mucho una petición cada 3 segundos por web. No revisa las series terminadas o abandonadas.

### Extensión del navegador (Chrome, Edge, Brave…)

Muchas webs cargan los capítulos con JavaScript o bloquean las visitas automáticas. Para esas está la extensión:

- En la página de una serie: la añade a tu biblioteca o actualiza su último capítulo.
- En **manhwaweb.com** (con la sesión iniciada): botón **Importar mi biblioteca**. Lee tus listas (Siguiendo, Pendiente, Finalizado, Abandonado) desde tu navegador y crea en MangaShelf una serie por cada una, con tu capítulo, el último publicado y la portada. Las que ya tengas se omiten. La sesión de ManhwaWeb no sale de tu navegador.
- En **lector-mangas.lat** (sin cuenta, así que no hay biblioteca que importar): abre el catálogo, una lista o el inicio y el popup muestra las series de esa página con casillas. Eliges cuáles, y la extensión abre la página de cada una desde tu navegador (con pausa entre una y otra) y las añade con portada y último capítulo. Por defecto quedan «al día»; si lo desmarcas empiezan sin leer. Las que ya tengas se omiten.
- En **olympusxyz.com**: con la sesión iniciada, **Importar mi biblioteca** trae tus favoritos y tu historial de lectura (por dónde vas en cada serie). También puedes elegir series del archivo, los rankings o el inicio con las casillas. En la app: ⋮ → *Importar mi biblioteca de Olympus*. Todo se lee desde tu navegador; la sesión no se envía al servidor.
- En un capítulo: guarda que vas por ese capítulo. Nunca baja tu progreso si relees uno anterior.
- **Diagnóstico de la página abierta:** igual que el del servidor, pero con la página ya cargada en tu navegador. Detecta también listas de capítulos sin enlaces (botones) y propone una expresión para copiar.
- Si en **Sitios** pusiste una expresión para esa web, la extensión la aplica a la página ya cargada.
- **Seguimiento automático por web:** lo activas desde el popup en cada sitio y la extensión registra lo que lees sin que pulses nada. Solo lee las webs que actives, y puedes quitar el permiso cuando quieras.

Instalación: **Mi cuenta → Extensión del navegador** (descarga, `chrome://extensions` → *Cargar descomprimida*, y pegar un token). El token solo da acceso a las rutas de la extensión (`/api/ext/*`), se guarda como hash y se puede revocar.

## Usuarios y roles

| | Usuario | Administrador |
|---|---|---|
| Biblioteca, sitios, progreso y tokens propios | ✓ | ✓ |
| Cambiar su contraseña | ✓ | ✓ |
| Crear, desactivar o borrar usuarios y cambiar roles | | ✓ |
| Intervalo de comprobación y acceso a la red local | | ✓ |

Cada usuario tiene **su propia biblioteca, sus sitios y su progreso**.

Medidas de seguridad:

- Contraseñas con scrypt (mínimo 8 caracteres) y sesión en cookie `HttpOnly`, `SameSite=Lax` y `Secure` con HTTPS.
- Bloqueo tras varios intentos fallidos: 8 por usuario o 20 por IP en 15 minutos.
- Protección CSRF y cabeceras de seguridad (CSP, `X-Frame-Options`…).
- **Protección SSRF:** el servidor no lee direcciones de tu red local ni de sí mismo (tampoco tras redirecciones o con nombres que apunten a IPs privadas), salvo que un admin lo permita.
- Las expresiones regulares de los usuarios se ejecutan aisladas y con un límite de 0,5 s, para que una expresión mala no bloquee el servidor.
- Límite de 4 MB por página leída y 15 s por petición.

## Usarlo desde fuera de casa

> **Nunca abras el puerto 4580 en el router sin HTTPS.** Las contraseñas, cookies y tokens viajarían en claro.

- **Tailscale (recomendado):** red privada entre tus dispositivos, sin exponer nada a internet. Abre `http://<IP de Tailscale>:4580`.
- **Cloudflare Tunnel:** URL pública con HTTPS. Arranca MangaShelf en local con `TRUST_PROXY=1`.
- **Caddy o nginx con TLS:** `TRUST_PROXY=1` y `HOST=127.0.0.1`. O sin proxy: `HTTPS_CERT` y `HTTPS_KEY`.

Más detalle en [INSTALL.md](INSTALL.md#5-acceso-remoto). `TRUST_PROXY=1` hace que el servidor crea las cabeceras `X-Forwarded-*`. Actívalo solo con un proxy delante.

## Estructura

```
server/
  index.js        servidor HTTP(S), rutas, permisos, CSRF y API de la extensión
  auth.js         usuarios, contraseñas, sesiones, tokens y límite de intentos
  db.js           almacenamiento JSON (data/db.json) y migración desde la versión lector
  shelf.js        series, enlaces, sitios, novedades y comprobación periódica
  detect.js       detección genérica del último capítulo (automática o con tu expresión)
  fetchpage.js    lectura de páginas con protección SSRF, límites y espaciado por web
  zipwrite.js     empaqueta la extensión para descargarla
public/           interfaz web (sin frameworks)
extension/        extensión de navegador (Manifest V3)
android/          app de Android
desktop/          app de escritorio para Windows (Electron)
```

## Límites conocidos

- La detección automática es genérica. Si una web usa números que no son capítulos («Temporada 2», años) o no pone «capítulo» en los enlaces, puede fallar: usa una expresión propia o la extensión.
- Las webs con protección antibots o que cargan los capítulos con JavaScript no se pueden leer desde el servidor; solo con la extensión o a mano.
- La extensión solo se ha probado como paquete válido de Chrome (Manifest V3) y su detección en una página simulada; no se ha probado el popup ni el seguimiento automático en un navegador real. No funciona en Firefox.
- No hay recuperación de contraseña por correo: un administrador puede ponerte una nueva.

## App Android

Un navegador con seguimiento para el teléfono (carpeta `android/`). Abre las webs de lectura dentro de la app, reconoce el capítulo con el mismo `detectPage` de la extensión y se lo cuenta a tu servidor (`/api/ext/report`), así que ya no marcas nada a mano. Solo lee metadatos; nunca descarga capítulos.

- **Instalar:** descarga `MangaShelf.apk` de la release [android-latest](../../releases/tag/android-latest) (la compila GitHub Actions en cada cambio de `android/` o de `extension/common.js`) y ábrelo en el teléfono; Android pedirá permitir instalar desde el navegador. El APK usa siempre la misma clave, así que se instala encima de la versión anterior. Después ya no hace falta descargarlo a mano: la app busca versiones nuevas al abrirse (cada 12 h) y en Ajustes → *Buscar actualizaciones*; descarga el APK de la release pública y Android te pide confirmar la instalación (la primera vez, permitir que MangaShelf instale apps). Requiere que el repositorio sea público.
- **Configurar:** Ajustes → dirección del servidor y el mismo token que usa la extensión → *Probar conexión*. El servidor puede ser http (red local, Tailscale) o https.
- **Uso:** el menú ⋮ → *Mi biblioteca* abre la web de MangaShelf; sus botones «Leer» se abren en la misma app. Al entrar a un capítulo aparece «✓ leído hasta el cap. N». Si la página no está en tu biblioteca, la barra de abajo ofrece **Añadir** (series) o asignar el capítulo a una serie que ya tengas en esa web.
- **Añadir varias series:** en el catálogo de Lector Manga u Olympus, ⋮ → *Añadir varias series de esta página*.
- **Anuncios y ventanas emergentes (al estilo de Brave):** usa las mismas listas públicas que Brave (EasyList, EasyPrivacy y uBlock Origin; unas 55 000 reglas, descargadas la primera vez y renovadas cada 3 días desde GitHub). Se aplican a cada petición de la página y también al **destino** de ventanas emergentes y redirecciones: si está en las listas, no se abre; si es de otro sitio, aparece «Ventana o redirección bloqueada» con un botón **Abrir** por si fue un enlace tuyo. También oculta con CSS los elementos de anuncios (filtros cosméticos). Si un sitio se rompe, ⋮ → *Desactivar bloqueo en este sitio*. Es una versión reducida del motor de Brave (no entiende reglas con expresiones regulares ni de scripts), y los dominios propios se pueden añadir en Ajustes.
- **Limpiar:** Ajustes → *Borrar caché y cookies no necesarias* borra la caché del navegador de la app y las cookies de anuncios y rastreo, y conserva las de sesión (tu MangaShelf, Olympus, ManhwaWeb, Lector Manga). Úsalo si una web se ve vieja o falla tras una actualización.
- **Compartir:** también acepta enlaces compartidos desde otras apps.
- La detección vive en `extension/common.js`; la app la copia al compilar, así que mejorar la extensión mejora la app.
- **Cuentas:** la app no guarda ni envía tus sesiones; si una web necesita iniciar sesión, hazlo dentro de la app (Google no permite su inicio de sesión en apps con navegador propio, así que con esas cuentas ManhwaWeb no deja entrar; la lectura pública sigue funcionando y la biblioteca se importa desde el PC con la extensión).

## App de escritorio (Windows)

El mismo navegador con seguimiento que la app de Android, para PC (carpeta `desktop/`, hecha con Electron). Usa la detección de `extension/common.js` y las rutas `/api/ext/*`, así que el servidor no cambia.

- **Instalar:** descarga `MangaShelf-Setup.exe` de la release [desktop-latest](../../releases/tag/desktop-latest) (la compila GitHub Actions al subir a `main` cambios de `desktop/` o de `extension/common.js`). El instalador no está firmado: Windows puede mostrar un aviso de SmartScreen. La app busca versiones nuevas al abrirse (cada 12 h) y en Ajustes, y pregunta antes de instalar.
- **Configurar:** al abrirla por primera vez pide la dirección del servidor y el token de la extensión. El token se guarda cifrado con tu cuenta de Windows.
- **Uso:** igual que en Android: seguimiento automático, **Añadir** desde la barra inferior, varias series desde un catálogo, importar ManhwaWeb y Olympus (menú ⋮), bloqueo de anuncios y de ventanas emergentes con interruptor por sitio, y limpieza de caché y cookies.
- **Teclado:** Alt+← / Alt+→, F5, Ctrl+L (dirección), Ctrl + / − / 0 (zoom), F11 (pantalla completa; Esc para salir).
- **Cuentas de Google:** Google bloquea el inicio de sesión en apps con navegador propio. Si entras a ManhwaWeb con Google, importa la biblioteca con la extensión.
- **Desarrollo:** `cd desktop && npm install && npm start`; pruebas con `npm test`; instalador con `npm run dist` (en Windows).

## Usuarios

- **Crear:** en Admin → Usuarios solo se elige el nombre y el rol. El servidor genera una **contraseña temporal** (por ejemplo `rxGY-HeRe-QS3T`) que se muestra una sola vez para pasársela al usuario.
- **Primer inicio de sesión:** con la temporal solo se puede elegir una contraseña nueva; hasta entonces no se ve la biblioteca y los tokens de la extensión no funcionan.
- **Mi cuenta:** cada usuario puede cambiar su **nombre de usuario** y su **contraseña** (ambos piden la contraseña actual).
- **Restablecer:** el administrador puede dar una contraseña temporal nueva a otro usuario; se cierran sus sesiones y tendrá que elegir otra al entrar.
