# Manual de instalación de MangaShelf

## Índice

1. [Requisitos](#1-requisitos)
2. [Descargar el código (repositorio privado)](#2-descargar-el-código-repositorio-privado)
3. [Instalación automática en Linux](#3-instalación-automática-en-linux)
4. [Primer arranque: crear el administrador](#4-primer-arranque-crear-el-administrador)
5. [Acceso remoto](#5-acceso-remoto)
6. [Actualizar](#6-actualizar)
7. [Copias de seguridad](#7-copias-de-seguridad)
8. [Desinstalar](#8-desinstalar)
9. [Instalación manual (sin el script)](#9-instalación-manual-sin-el-script)
10. [Windows](#10-windows)
11. [Solución de problemas](#11-solución-de-problemas)

---

## 1. Requisitos

- Linux con **systemd** (Debian, Ubuntu, Fedora, Arch, openSUSE, Raspberry Pi OS…).
- **Node.js 18 o superior**. El instalador lo instala si falta. Debian 12 trae Node 18, que es suficiente.
- Unos 10 MB para la aplicación y lo que ocupe tu base de datos (pocos MB).
- No hay otras dependencias: no se usa `npm install`.

## 2. Descargar el código (repositorio privado)

El repositorio es **privado**, así que el servidor necesita permiso para clonarlo. Elige una opción.

**Opción A (recomendada en Debian): clave SSH de solo lectura (deploy key)**

Solo necesita `git`, y la clave únicamente puede leer este repositorio, no toda tu cuenta.

```bash
sudo apt update && sudo apt install -y git openssh-client
ssh-keygen -t ed25519 -f ~/.ssh/mangashelf -N "" -C "mangashelf-$(hostname)"
cat ~/.ssh/mangashelf.pub
```

Pega esa línea en <https://github.com/Andy1218100/mangashelf/settings/keys/new>, sin marcar *Allow write access*. Después configura SSH para que `git pull` funcione siempre sin opciones extra:

```bash
cat >> ~/.ssh/config <<'EOF'
Host github-mangashelf
    HostName github.com
    User git
    IdentityFile ~/.ssh/mangashelf
    IdentitiesOnly yes
EOF
chmod 600 ~/.ssh/config
git clone git@github-mangashelf:Andy1218100/mangashelf.git
cd mangashelf
```

La primera vez SSH pregunta si confías en `github.com`. Comprueba que la huella coincide con las [huellas oficiales de GitHub](https://docs.github.com/es/authentication/keeping-your-account-and-data-secure/githubs-ssh-key-fingerprints) y responde `yes`.

**Opción B: GitHub CLI**

La versión de `gh` de Debian 12 es antigua. Si la usas, instala la de los [repositorios oficiales de GitHub CLI](https://github.com/cli/cli/blob/trunk/docs/install_linux.md).

```bash
gh auth login              # sigue las instrucciones (navegador o código)
gh repo clone Andy1218100/mangashelf
cd mangashelf
```

**Opción C: sin git**

Descarga el ZIP desde la web de GitHub (botón *Code* → *Download ZIP*), cópialo al servidor y descomprímelo.

## 3. Instalación automática en Linux

Desde la carpeta del proyecto:

```bash
chmod +x install.sh
sudo ./install.sh
```

El script:

1. Instala Node.js si falta, desde los repositorios de tu distribución.
2. Crea el usuario del sistema `mangashelf`, sin acceso a shell.
3. Copia la aplicación a `/opt/mangashelf`.
4. Guarda los datos en `/var/lib/mangashelf` (la base de datos `db.json`).
5. Crea la configuración en `/etc/mangashelf/mangashelf.env`.
6. Instala y arranca el servicio `mangashelf.service`. El servicio arranca solo al encender el equipo y está limitado para escribir solo en su carpeta de datos.
7. Muestra la dirección y el **código para crear el administrador**.

Opciones:

| Opción | Efecto |
|---|---|
| `--port 8080` | Cambia el puerto (por defecto 4580) |
| `--host 127.0.0.1` | Solo este equipo (por defecto `0.0.0.0`: toda la red local) |
| `--trust-proxy` | Indica que hay un proxy inverso delante |
| `--nodesource` | Si tu distro trae un Node antiguo, instala Node 22 desde [NodeSource](https://github.com/nodesource/distributions) (solo Debian/Ubuntu) |
| `--code` | Vuelve a mostrar el código del primer administrador |
| `--status` | Estado del servicio |
| `--uninstall [--purge]` | Desinstala (ver [sección 8](#8-desinstalar)) |

Configuración (`/etc/mangashelf/mangashelf.env`):

```ini
PORT=4580
HOST=0.0.0.0
DATA_DIR=/var/lib/mangashelf
TRUST_PROXY=0
# HTTPS_CERT=/etc/mangashelf/cert.pem
# HTTPS_KEY=/etc/mangashelf/key.pem
```

Tras editarla, aplica los cambios con `sudo systemctl restart mangashelf`.

## 4. Primer arranque: crear el administrador

1. Abre la dirección que mostró el instalador.
2. Escribe el **código de instalación**. Si lo perdiste, ejecuta `sudo ./install.sh --code` o `journalctl -u mangashelf | grep código`.
3. Elige el usuario y la contraseña del administrador (mínimo 8 caracteres).
4. Desde **Admin → Usuarios** puedes crear cuentas para otras personas, con rol *Usuario* o *Administrador*.
5. En **Añadir** pegas la URL de una serie en la web donde la lees. En **Mi cuenta** está la extensión del navegador.

Si actualizas desde la versión lector (v1.x), se conservan usuarios y sesiones; el resto (biblioteca de MangaDex, fuentes Komga/OPDS) se guarda en `/var/lib/mangashelf/db.v2.backup.json` y ya no se usa.

El código solo funciona mientras no exista ningún usuario.

## 5. Acceso remoto

> ⚠️ Por defecto el instalador escucha en `0.0.0.0`: accesible desde tu **red local** por HTTP sin cifrar.
> **No abras el puerto en el router sin HTTPS.** Las contraseñas viajarían sin cifrar por internet.
> Si solo lo quieres en el propio equipo: `sudo ./install.sh --host 127.0.0.1`.

### A) Tailscale (recomendado)

Crea una red privada entre tus dispositivos sin exponer nada a internet.

```bash
curl -fsSL https://tailscale.com/install.sh | sh    # instalador oficial de Tailscale
sudo tailscale up
sudo ./install.sh --host "$(tailscale ip -4)"     # escucha solo en la IP de Tailscale
```

Instala Tailscale también en el móvil o el portátil ([guía oficial](https://tailscale.com/docs/install)) y abre `http://<IP de Tailscale>:4580`.

### B) Cloudflare Tunnel (URL pública con HTTPS)

Necesitas un dominio gestionado en Cloudflare ([guía oficial](https://developers.cloudflare.com/tunnel/get-started/)).

1. Instala `cloudflared` y crea un túnel con el servicio `http://localhost:4580` y un nombre de host (por ejemplo `manga.tudominio.com`).
2. Arranca MangaShelf en local y confiando en el proxy:
   ```bash
   sudo ./install.sh --host 127.0.0.1 --trust-proxy
   ```
3. Entra en `https://manga.tudominio.com`.

### C) Proxy inverso propio (Caddy)

Caddy obtiene el certificado HTTPS automáticamente. Ejemplo de `/etc/caddy/Caddyfile`:

```
manga.tudominio.com {
    reverse_proxy 127.0.0.1:4580
}
```

```bash
sudo ./install.sh --host 127.0.0.1 --trust-proxy
sudo systemctl reload caddy
```

Necesitas abrir los puertos 80 y 443 en el router hacia ese equipo.

> `--trust-proxy` hace que el servidor crea las cabeceras `X-Forwarded-*`. Actívalo **solo** si hay un proxy delante. Si no, un atacante podría falsear su IP para esquivar el límite de intentos por IP.

## 6. Actualizar

```bash
cd mangashelf
git pull
sudo ./install.sh
```

Se conservan los datos, los usuarios y la configuración. Si la base de datos viene de una versión anterior, se migra sola.

## 7. Copias de seguridad

Lo importante está en `/var/lib/mangashelf/db.json` (usuarios, series, enlaces, sitios, progreso y tokens de la extensión) y `/etc/mangashelf/mangashelf.env`.

```bash
sudo systemctl stop mangashelf
sudo tar czf mangashelf-backup-$(date +%F).tar.gz /var/lib/mangashelf/db.json /etc/mangashelf
sudo systemctl start mangashelf
```

> `db.json` contiene los hashes de las contraseñas y de los tokens. Guarda la copia en un sitio seguro.

## 8. Desinstalar

```bash
sudo ./install.sh --uninstall            # quita el servicio y la app, conserva los datos
sudo ./install.sh --uninstall --purge    # además BORRA datos, configuración y el usuario del sistema
```

## 9. Instalación manual (sin el script)

```bash
# 1. Node.js 18+ (comprueba con: node -v)
# 2. Usuario y carpetas
sudo useradd --system --home-dir /var/lib/mangashelf --shell /usr/sbin/nologin mangashelf
sudo mkdir -p /opt/mangashelf /var/lib/mangashelf
sudo cp -r server public package.json /opt/mangashelf/
sudo chown mangashelf:mangashelf /var/lib/mangashelf

# 3. Probar a mano
sudo -u mangashelf env DATA_DIR=/var/lib/mangashelf node /opt/mangashelf/server/index.js
```

Para dejarlo como servicio, crea `/etc/systemd/system/mangashelf.service` con el contenido que genera `install.sh` (sección `cat > "$UNIT_FILE"`) y ejecuta `sudo systemctl enable --now mangashelf`.

Sin systemd (por ejemplo Alpine con OpenRC) puedes usar el gestor de servicios de tu sistema con el mismo comando y las mismas variables de entorno.

## 10. Windows

```powershell
cd "ruta\a\mangashelf"
npm start
```

Para el acceso remoto, usa Tailscale o Cloudflare Tunnel igual que en Linux, con las variables `$env:HOST` o `$env:TRUST_PROXY`.

## 11. Solución de problemas

| Problema | Solución |
|---|---|
| El servicio no arranca | Revisa el registro con `journalctl -u mangashelf -n 50` |
| `EADDRINUSE` | El puerto está ocupado: `sudo ./install.sh --port 4581` |
| No entra desde otro dispositivo | Comprueba con `sudo ss -tlnp \| grep 4580` que escucha en `0.0.0.0` y revisa el cortafuegos: `sudo ufw allow from 192.168.1.0/24 to any port 4580 proto tcp` (cambia el rango por el de tu red) |
| «Demasiados intentos fallidos» | Espera 15 minutos o reinicia el servicio (el contador está en memoria) |
| Olvidé la contraseña del único admin | Para el servicio, haz copia de `db.json`, borra su bloque `"users"` y su bloque `"sessions"` dejándolos como `{}`, arranca de nuevo y usa el código de instalación que aparece en el registro. Las bibliotecas de los usuarios borrados quedan huérfanas |
| «bloquea las comprobaciones automáticas (HTTP 403)» | La web no deja que el servidor la lea (protección antibots). En **Sitios** ponla en *No comprobar* y usa la extensión del navegador, que lee la página mientras navegas |
| «No se encontró ningún número de capítulo» | Usa **Sitios → Diagnosticar una página** (o el botón *Diagnóstico* del enlace): te dice si es antibots, JavaScript o formato distinto, y propone una expresión si puede. En la extensión, *Diagnóstico de esta página* hace lo mismo con la página ya cargada |
| «No se pudo conectar» / «no respondió» | Tu servidor no llega a esa web (DNS, cortafuegos u operador). Prueba en el servidor: `curl -sI https://dominio-de-la-web` |
| «apunta a una dirección privada» | Por seguridad no se leen direcciones de tu red local. Un admin puede permitirlo en **Admin → Servidor** |
| La extensión dice «Token no válido» | Crea otro en **Mi cuenta** y pégalo en las opciones de la extensión. Revisa que la dirección del servidor sea la misma que usas en el navegador |
