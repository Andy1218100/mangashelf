# MangaShelf

Servidor de lectura de manga y manhwa que instalas tú mismo, inspirado en Suwayomi: **varias fuentes**, **usuarios con roles** y un **tracker de actualizaciones**.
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

Abre <http://localhost:4580>. La primera vez la web te pide crear el **administrador** con un **código de instalación** que aparece en la consola. Así nadie más puede adueñarse de una instalación recién expuesta.

| Variable | Por defecto | Para qué |
|---|---|---|
| `PORT` | `4580` | Puerto |
| `HOST` | `127.0.0.1` (`npm start`) · `0.0.0.0` (instalador Linux) | Interfaz donde escucha (`0.0.0.0` = toda la red local) |
| `DATA_DIR` | `./data` | Base de datos, descargas, caché y biblioteca local |
| `HTTPS_CERT` / `HTTPS_KEY` | — | Rutas a un certificado y su clave para servir HTTPS directamente |
| `TRUST_PROXY` | — | Pon `1` **solo** si hay delante un proxy inverso (Cloudflare Tunnel, Caddy, nginx) |

## Usuarios y roles

| | Usuario | Administrador |
|---|---|---|
| Explorar, leer, biblioteca y progreso propios | ✓ | ✓ |
| Tracker y vincular con MangaUpdates (sus títulos) | ✓ | ✓ |
| Cambiar su contraseña y preferencias del lector | ✓ | ✓ |
| Crear, desactivar o borrar usuarios y cambiar roles | | ✓ |
| Configurar fuentes (Komga, OPDS) | | ✓ |
| Descargas y ajustes del servidor | | ✓ |

Cada usuario tiene **su propia biblioteca y su propio progreso**. Los datos de cada título (capítulos, tracker) se comparten, así que no se descargan dos veces.

Medidas de seguridad:

- Contraseñas con scrypt y un mínimo de 8 caracteres.
- Sesión en cookie `HttpOnly` y `SameSite=Lax`, con `Secure` si hay HTTPS; dura 30 días.
- Bloqueo tras varios intentos fallidos: 8 por usuario o 20 por IP en 15 minutos.
- Protección CSRF y cabeceras de seguridad (CSP, `X-Frame-Options`, etc.).
- Al cambiar la contraseña se cierran las demás sesiones.
- Siempre queda al menos un administrador activo.

Si actualizas desde la versión de un solo usuario, tu biblioteca y tu progreso pasan al primer administrador que crees.

## Fuentes

| Fuente | Tipo | Notas |
|---|---|---|
| **MangaDex** | Integrada | [API pública oficial](https://api.mangadex.org/docs/). Filtros manhwa, manga o manhua. Los capítulos oficiales externos se abren en la web del editor. |
| **Biblioteca local** | Integrada | Una carpeta por serie en `data/library`, con carpetas de imágenes o `.cbz`/`.zip` por capítulo. |
| **Komga** | Configurable | API nativa ([referencia](https://komga.org/docs/openapi/komga-api)). Usuario y contraseña, o clave API (Komga 1.20+). |
| **OPDS** | Configurable | Cualquier catálogo con [OPDS Page Streaming](https://anansi-project.github.io/docs/opds-pse/specs/v1.0): Kavita, Komga, Stump, Codex… En Kavita, copia la URL OPDS de tu perfil (incluye tu clave API). |

Las fuentes configurables se añaden en **Admin → Fuentes**, que tiene un botón para **probar la conexión**. Las credenciales se guardan en el servidor y nunca se envían a los usuarios. En OPDS, los identificadores se guardan relativos al catálogo para que la clave de Kavita no aparezca en el navegador.

Te recomiendo crear en Komga o Kavita una cuenta de solo lectura para MangaShelf, en vez de usar tu cuenta de administrador.

Para añadir otro tipo de fuente, crea `server/sources/<tipo>.js` con la misma interfaz (`browse`, `search`, `getManga`, `getChapters`, `getPages` y, si las imágenes requieren credenciales, `image`) y regístralo en `server/sources/index.js`.

## Usarlo desde fuera de casa

> **Nunca abras el puerto 4580 en el router sin HTTPS.** Las contraseñas y cookies viajarían en claro.

### Opción A: Tailscale (recomendada; no expone nada a internet)

1. Instala Tailscale en el PC del servidor y en tu móvil o portátil ([guía para Windows](https://tailscale.com/docs/install/windows), [otros dispositivos](https://tailscale.com/docs/install)).
2. Arranca MangaShelf escuchando en la red:
   ```powershell
   $env:HOST = "0.0.0.0"; npm start
   ```
3. Desde el otro dispositivo, con Tailscale activo, abre `http://<IP de Tailscale del PC>:4580`. La IP aparece en la app de Tailscale.

Con `HOST=0.0.0.0` también es accesible desde tu wifi de casa. Si solo lo quieres por Tailscale, usa `HOST=<IP de Tailscale>`.

### Opción B: Cloudflare Tunnel (URL pública con HTTPS)

Necesitas un dominio gestionado en Cloudflare ([guía oficial](https://developers.cloudflare.com/tunnel/get-started/)).

1. Crea un túnel cuyo servicio sea `http://localhost:4580` y asígnale un nombre de host, por ejemplo `manga.tudominio.com`.
2. Arranca MangaShelf **solo en local** y confiando en el proxy:
   ```powershell
   $env:TRUST_PROXY = "1"; npm start
   ```
3. Entra en `https://manga.tudominio.com`.

### Opción C: tu propio proxy (Caddy o nginx) o HTTPS directo

- Con un proxy que termine TLS: `TRUST_PROXY=1` y deja `HOST=127.0.0.1`.
- Sin proxy: `HTTPS_CERT` y `HTTPS_KEY` apuntando a tu certificado, y `HOST=0.0.0.0`.

`TRUST_PROXY=1` hace que el servidor crea las cabeceras `X-Forwarded-*`. Si lo activas sin un proxy delante, un atacante podría falsear su IP para saltarse el límite de intentos por IP; el límite por usuario seguiría funcionando.

## Funciones

- **Explorar:** busca en todas las fuentes y navega por las carpetas de los catálogos OPDS.
- **Lector:** modo webtoon o por páginas (izquierda a derecha o derecha a izquierda) y ancho ajustable. Atajos: ← →, espacio, `n` y `p`. Guarda el progreso de cada usuario.
- **Actualizaciones:** comprobación periódica de capítulos nuevos; cada usuario ve solo los de su biblioteca.
- **Tracker:** compara tu fuente con MangaUpdates (al día o atrasado) y muestra las editoriales oficiales.
- **Comparar idiomas** (MangaDex): qué traducción va más adelantada.
- **Descargas** (admin): para leer sin conexión.

## Estructura

```
server/
  index.js        servidor HTTP(S), rutas, permisos y CSRF
  auth.js         usuarios, contraseñas, sesiones y límite de intentos
  db.js           almacenamiento JSON (data/db.json) y migración
  library.js      biblioteca y progreso por usuario
  tracker.js      MangaUpdates y comprobación periódica
  downloads.js    cola de descargas
  proxy.js        proxy de imágenes (lista blanca y solo respuestas de imagen)
  net.js          peticiones salientes con límite de ritmo y reintentos
  zip.js          lector de CBZ
  sources/        local, mangadex, komga, opds y el registro de fuentes
public/           interfaz web (sin frameworks)
```

## Límites conocidos

- Las fuentes Komga y OPDS se probaron con servidores simulados que siguen la especificación de Komga 1.30.2 y OPDS-PSE 1.0, no con instalaciones reales de Komga o Kavita.
- El bloqueo por intentos fallidos también impide entrar 15 minutos al usuario legítimo si alguien prueba contraseñas con su nombre.
- El campo de idiomas de MangaDex a veces está desactualizado; «Comparar idiomas» muestra lo que hay de verdad.
- No hay recuperación de contraseña por correo: un administrador puede ponerte una nueva.
