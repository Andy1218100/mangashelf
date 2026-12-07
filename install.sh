#!/usr/bin/env bash
# MangaShelf — instalador para Linux con systemd.
#
#   sudo ./install.sh                     instala o actualiza (conserva datos y configuración)
#   sudo ./install.sh --port 8080         cambia el puerto
#   sudo ./install.sh --host 127.0.0.1    solo este equipo (por defecto: 0.0.0.0, toda la red local)
#   sudo ./install.sh --trust-proxy       detrás de un proxy inverso (Cloudflare Tunnel, Caddy, nginx)
#   sudo ./install.sh --nodesource        instala Node.js 22 desde NodeSource si el de tu distro es antiguo (Debian/Ubuntu)
#   sudo ./install.sh --code              muestra el código de instalación del primer administrador
#   sudo ./install.sh --status            estado del servicio
#   sudo ./install.sh --uninstall         desinstala (conserva datos)
#   sudo ./install.sh --uninstall --purge desinstala y BORRA datos, configuración y usuario del sistema
set -euo pipefail

APP=mangashelf
INSTALL_DIR=/opt/mangashelf
DATA_DIR=/var/lib/mangashelf
CONF_DIR=/etc/mangashelf
ENV_FILE=$CONF_DIR/mangashelf.env
UNIT_FILE=/etc/systemd/system/$APP.service
MIN_NODE=18

ACTION=install
ORIG_ARGS="$*"
PURGE=0
NODESOURCE=0
SET_PORT=""
SET_HOST=""
SET_PROXY=""

c_ok=$'\033[1;32m'; c_warn=$'\033[1;33m'; c_err=$'\033[1;31m'; c_off=$'\033[0m'
log()  { printf '%s==>%s %s\n' "$c_ok" "$c_off" "$*"; }
warn() { printf '%s[aviso]%s %s\n' "$c_warn" "$c_off" "$*" >&2; }
die()  { printf '%s[error]%s %s\n' "$c_err" "$c_off" "$*" >&2; exit 1; }

usage() { sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'; exit 0; }

while [ $# -gt 0 ]; do
  case "$1" in
    --port)        [ $# -ge 2 ] || die "--port necesita un número"; SET_PORT="$2"; shift ;;
    --host)        [ $# -ge 2 ] || die "--host necesita una IP"; SET_HOST="$2"; shift ;;
    --trust-proxy) SET_PROXY=1 ;;
    --no-trust-proxy) SET_PROXY=0 ;;
    --nodesource)  NODESOURCE=1 ;;
    --uninstall)   ACTION=uninstall ;;
    --purge)       PURGE=1 ;;
    --status)      ACTION=status ;;
    --code)        ACTION=code ;;
    -h|--help)     usage ;;
    *) die "Opción desconocida: $1 (usa --help)" ;;
  esac
  shift
done

if [ -n "$SET_PORT" ]; then
  [[ "$SET_PORT" =~ ^[0-9]+$ ]] && [ "$SET_PORT" -ge 1024 ] && [ "$SET_PORT" -le 65535 ] \
    || die "Puerto no válido (1024-65535). Para usar 80/443 pon un proxy inverso delante."
fi
if [ -n "$SET_HOST" ]; then
  [[ "$SET_HOST" =~ ^[0-9a-fA-F:.]+$|^localhost$ ]] || die "Host no válido: $SET_HOST"
fi

[ "$(id -u)" -eq 0 ] || die "Ejecuta el instalador con sudo: sudo $0 $ORIG_ARGS"
command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ] \
  || die "Este instalador necesita systemd. Consulta INSTALL.md para la instalación manual."

SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# ---------------------------------------------------------------- utilidades
node_major() {
  command -v node >/dev/null 2>&1 || { echo 0; return; }
  node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0
}

setup_code() {
  # El servidor escribe el código al arrancar mientras no exista ningún usuario.
  # Solo vale si es del último arranque y aún no se ha creado el administrador.
  journalctl -u "$APP" -n 500 --no-pager -o cat 2>/dev/null | awk '
    /MangaShelf escuchando/ { code = "" }
    /código: [A-F0-9]+/     { s = $0; sub(/.*código: /, "", s); sub(/[^A-F0-9].*$/, "", s); code = s }
    /Administrador ".*" creado/ { code = "" }
    END { if (code != "") print code }'
}

set_env() { # set_env CLAVE VALOR
  if grep -q "^$1=" "$ENV_FILE"; then sed -i "s|^$1=.*|$1=$2|" "$ENV_FILE"; else echo "$1=$2" >> "$ENV_FILE"; fi
}

# ---------------------------------------------------------------- acciones simples
if [ "$ACTION" = status ]; then
  systemctl status "$APP" --no-pager || true
  exit 0
fi

if [ "$ACTION" = code ]; then
  code="$(setup_code)"
  if [ -n "$code" ]; then echo "Código de instalación: $code"; else echo "No hay código pendiente (ya existe un administrador o el servicio no está en marcha)."; fi
  exit 0
fi

if [ "$ACTION" = uninstall ]; then
  log "Deteniendo y desactivando el servicio"
  systemctl disable --now "$APP" 2>/dev/null || true
  rm -f "$UNIT_FILE"
  systemctl daemon-reload
  rm -rf "$INSTALL_DIR"
  if [ "$PURGE" -eq 1 ]; then
    warn "Borrando datos ($DATA_DIR), configuración ($CONF_DIR) y el usuario del sistema $APP"
    rm -rf "$DATA_DIR" "$CONF_DIR"
    id "$APP" >/dev/null 2>&1 && userdel "$APP" 2>/dev/null || true
  else
    log "Datos conservados en $DATA_DIR y configuración en $CONF_DIR (usa --purge para borrarlos)"
  fi
  log "MangaShelf desinstalado"
  exit 0
fi

# ---------------------------------------------------------------- instalación
[ -f "$SRC_DIR/server/index.js" ] && [ -d "$SRC_DIR/public" ] \
  || die "No encuentro el código. Ejecuta el script desde la carpeta del proyecto (la que contiene server/ y public/)."

install_node() {
  if [ "$(node_major)" -ge "$MIN_NODE" ]; then
    log "Node.js $(node -v) ya está instalado"
    return
  fi
  if [ "$NODESOURCE" -eq 1 ]; then
    command -v apt-get >/dev/null 2>&1 || die "--nodesource solo funciona en Debian/Ubuntu"
    log "Instalando Node.js 22 desde el repositorio oficial de NodeSource"
    apt-get update -qq
    apt-get install -y -qq ca-certificates curl gnupg
    mkdir -p /etc/apt/keyrings
    curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg
    echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main" > /etc/apt/sources.list.d/nodesource.list
    apt-get update -qq
    apt-get install -y -qq nodejs
  else
    log "Instalando Node.js desde los repositorios de tu distribución"
    if   command -v apt-get >/dev/null 2>&1; then apt-get update -qq && apt-get install -y -qq nodejs
    elif command -v dnf     >/dev/null 2>&1; then dnf install -y -q nodejs
    elif command -v yum     >/dev/null 2>&1; then yum install -y -q nodejs
    elif command -v pacman  >/dev/null 2>&1; then pacman -Sy --noconfirm --needed nodejs
    elif command -v zypper  >/dev/null 2>&1; then zypper --non-interactive install nodejs
    else die "No reconozco el gestor de paquetes. Instala Node.js ${MIN_NODE}+ (https://nodejs.org) y vuelve a ejecutar."
    fi
  fi
  [ "$(node_major)" -ge "$MIN_NODE" ] \
    || die "Tu distribución trae Node.js $(node -v 2>/dev/null || echo '(ninguno)'), y hace falta ${MIN_NODE}+. En Debian/Ubuntu vuelve a ejecutar con --nodesource; en otras, instala Node.js 20+ desde https://nodejs.org."
  log "Node.js $(node -v) instalado"
}

# Sin certificados raíz, Node no puede validar HTTPS de las webs que sigues: «fetch failed».
ensure_ca() {
  for f in /etc/ssl/certs/ca-certificates.crt /etc/pki/tls/certs/ca-bundle.crt /etc/ssl/ca-bundle.pem /etc/ssl/cert.pem; do
    [ -s "$f" ] && return
  done
  log "Instalando los certificados raíz (ca-certificates)"
  if   command -v apt-get >/dev/null 2>&1; then apt-get update -qq && apt-get install -y -qq ca-certificates
  elif command -v dnf     >/dev/null 2>&1; then dnf install -y -q ca-certificates
  elif command -v yum     >/dev/null 2>&1; then yum install -y -q ca-certificates
  elif command -v pacman  >/dev/null 2>&1; then pacman -Sy --noconfirm --needed ca-certificates
  elif command -v zypper  >/dev/null 2>&1; then zypper --non-interactive install ca-certificates
  else echo "   Aviso: instala el paquete ca-certificates o las conexiones HTTPS fallarán." >&2
  fi
}

install_node
ensure_ca
NODE_BIN="$(command -v node)"

if ! id "$APP" >/dev/null 2>&1; then
  log "Creando el usuario del sistema '$APP'"
  NOLOGIN="$(command -v nologin || echo /bin/false)"
  useradd --system --home-dir "$DATA_DIR" --no-create-home --shell "$NOLOGIN" "$APP"
fi

UPDATING=0
[ -d "$INSTALL_DIR/server" ] && UPDATING=1

log "Copiando la aplicación a $INSTALL_DIR"
mkdir -p "$INSTALL_DIR"
rm -rf "$INSTALL_DIR/server" "$INSTALL_DIR/public" "$INSTALL_DIR/extension"
cp -r "$SRC_DIR/server" "$SRC_DIR/public" "$SRC_DIR/extension" "$INSTALL_DIR/"
for f in package.json README.md INSTALL.md install.sh; do [ -f "$SRC_DIR/$f" ] && cp "$SRC_DIR/$f" "$INSTALL_DIR/"; done
chown -R root:root "$INSTALL_DIR"
chmod -R u=rwX,go=rX "$INSTALL_DIR"

mkdir -p "$DATA_DIR" "$CONF_DIR"
chown "$APP:$APP" "$DATA_DIR"
chmod 750 "$DATA_DIR"

if [ ! -f "$ENV_FILE" ]; then
  log "Creando la configuración en $ENV_FILE"
  cat > "$ENV_FILE" <<EOF
# Configuración de MangaShelf. Tras cambiarla: sudo systemctl restart $APP
PORT=4580
# 0.0.0.0 = toda la red local (por defecto). 127.0.0.1 = solo este equipo (recomendado con proxy o túnel).
HOST=0.0.0.0
DATA_DIR=$DATA_DIR
# 1 solo si hay un proxy inverso delante (Cloudflare Tunnel, Caddy, nginx).
TRUST_PROXY=0
# HTTPS directo (los archivos deben poder ser leídos por el usuario $APP):
# HTTPS_CERT=$CONF_DIR/cert.pem
# HTTPS_KEY=$CONF_DIR/key.pem
EOF
fi
[ -n "$SET_PORT" ]  && set_env PORT "$SET_PORT"
[ -n "$SET_HOST" ]  && set_env HOST "$SET_HOST"
[ -n "$SET_PROXY" ] && set_env TRUST_PROXY "$SET_PROXY"
chown root:"$APP" "$ENV_FILE"
chmod 640 "$ENV_FILE"

log "Instalando el servicio systemd"
cat > "$UNIT_FILE" <<EOF
[Unit]
Description=MangaShelf (rastreador de bibliotecas de manga y manhwa)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$APP
Group=$APP
EnvironmentFile=$ENV_FILE
WorkingDirectory=$INSTALL_DIR
ExecStart=$NODE_BIN $INSTALL_DIR/server/index.js
Restart=on-failure
RestartSec=5
UMask=0077

# Endurecimiento: el servicio solo puede escribir en su carpeta de datos.
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=read-only
ReadWritePaths=$DATA_DIR
PrivateTmp=true
PrivateDevices=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictSUIDSGID=true
LockPersonality=true
RestrictNamespaces=true
RestrictRealtime=true
ProtectKernelLogs=true
ProtectClock=true
ProtectHostname=true
ProtectProc=invisible
ProcSubset=pid
RemoveIPC=true
CapabilityBoundingSet=
AmbientCapabilities=
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
SystemCallArchitectures=native
SystemCallFilter=@system-service
SystemCallFilter=~@privileged @resources @mount @debug @cpu-emulation @obsolete @raw-io @reboot @swap
SystemCallErrorNumber=EPERM

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable "$APP" >/dev/null 2>&1
STARTED_AT="$(date '+%Y-%m-%d %H:%M:%S')"
systemctl restart "$APP"

# Espera a que ESTE arranque escriba "escuchando" (no uno anterior).
PORT_NOW="$(grep '^PORT=' "$ENV_FILE" | cut -d= -f2)"
HOST_NOW="$(grep '^HOST=' "$ENV_FILE" | cut -d= -f2)"
READY=0
for _ in $(seq 1 40); do
  if journalctl -u "$APP" --since "$STARTED_AT" --no-pager -o cat 2>/dev/null | grep -q 'MangaShelf escuchando'; then READY=1; break; fi
  systemctl is-failed --quiet "$APP" && break
  sleep 0.5
done
if [ "$READY" -ne 1 ] || ! systemctl is-active --quiet "$APP"; then
  journalctl -u "$APP" --since "$STARTED_AT" --no-pager -n 30
  die "El servicio no arrancó. Revisa el registro de arriba."
fi

echo
log "MangaShelf está en marcha ($([ $UPDATING -eq 1 ] && echo actualizado || echo instalado))"
SHOW_HOST="$HOST_NOW"; [ "$HOST_NOW" = "0.0.0.0" ] && SHOW_HOST="$(hostname -I 2>/dev/null | awk '{print $1}')"
echo "   Dirección:      http://${SHOW_HOST:-localhost}:$PORT_NOW"
echo "   Configuración:  $ENV_FILE"
echo "   Datos:          $DATA_DIR"
echo "   Registro:       journalctl -u $APP -f"
code="$(setup_code)"
if [ -n "$code" ]; then
  echo
  printf '   %sCódigo para crear el administrador: %s%s\n' "$c_ok" "$code" "$c_off"
fi
if [ "$HOST_NOW" = "127.0.0.1" ]; then
  echo
  echo "   Solo es accesible desde este equipo. Para usarlo desde fuera, mira la sección"
  echo "   «Acceso remoto» de INSTALL.md (Tailscale, Cloudflare Tunnel o proxy con HTTPS)."
elif [ "$HOST_NOW" = "0.0.0.0" ]; then
  echo
  echo "   Accesible desde tu red local por HTTP (sin cifrar). NO abras este puerto en el router:"
  echo "   para usarlo desde fuera de casa mira «Acceso remoto» en INSTALL.md (Tailscale recomendado)."
fi
