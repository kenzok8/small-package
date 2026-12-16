#!/bin/sh
# CrossDesk Server lifecycle manager for iStoreOS.
# Sub-commands: install / upgrade / rm / start / stop / restart / status / port
# Two containers are managed: crossdesk_server (signaling) and
# crossdesk_coturn (STUN/TURN relay). Data and logs stay on the mounted
# config directory so they survive reinstall and firmware upgrades.
#
# The UCI section is the anonymous "main" section of /etc/config/crossdesk,
# matching the official iStoreOS Docker application layout.

ACTION=${1}
shift 1

UCI_NS=crossdesk
SERVER_CT=crossdesk_server
COTURN_CT=crossdesk_coturn
SERVER_DATA=/var/lib/crossdesk
SERVER_LOGS=/var/log/crossdesk

log() { echo "[crossdesk] $*"; }

uci_get() { uci -q get "${UCI_NS}.@main[0].$1" 2>/dev/null || true; }
uci_set() { uci -q set "${UCI_NS}.@main[0].$1=$2" 2>/dev/null || true; }

rand_hex32() {
  openssl rand -hex 32 2>/dev/null ||
    hexdump -n 32 -e '32/1 "%02x"' /dev/urandom 2>/dev/null ||
    dd if=/dev/urandom bs=32 count=1 2>/dev/null | od -An -tx1 | tr -d ' \n'
}

load_config() {
  SERVER_PORT=$(uci_get server_port)
  [ -n "$SERVER_PORT" ] || SERVER_PORT=9099
  COTURN_PORT=$(uci_get coturn_port)
  [ -n "$COTURN_PORT" ] || COTURN_PORT=3478
  MIN_PORT=$(uci_get min_port)
  [ -n "$MIN_PORT" ] || MIN_PORT=50000
  MAX_PORT=$(uci_get max_port)
  [ -n "$MAX_PORT" ] || MAX_PORT=60000
  EXTERNAL_IP=$(uci_get external_ip)
  INTERNAL_IP=$(uci_get internal_ip)
  IMAGE_NAME=$(uci_get image_name)
  [ -n "$IMAGE_NAME" ] || IMAGE_NAME=crossdesk/crossdesk-server:latest
  COTURN_IMAGE=$(uci_get coturn_image)
  [ -n "$COTURN_IMAGE" ] || COTURN_IMAGE=coturn/coturn:4.17.2-r0-debian@sha256:aa68aab64a3b929d57fc2924c98ea447bf996cf8dade2508e7b71eaf23f1f14e
  AUTH_SECRET=$(uci_get auth_secret)
  NONCE_SECRET=$(uci_get nonce_secret)
  ADMIN_USERNAME=$(uci_get admin_username)
  ADMIN_PASSWORD=$(uci_get admin_password)
  CONFIG_DIR=$(uci_get config_path)
  CERT_PREFIX=$(uci_get cert_prefix)
  [ -n "$CERT_PREFIX" ] || CERT_PREFIX=crossdesk.ssl
  TZ=$(uci_get system.@system[0].zonename | sed 's/ /_/g')
}

# CrossDesk Server reads fixed file names (api.crossdesk.cn.key /
# api.crossdesk.cn_bundle.crt). Map an externally managed certificate
# (Lucky and similar tools) onto those names. Returns 0 when a certificate
# was applied, 1 when the caller should fall back to the self-signed one.
sync_certificates() {
  local dir="$1" prefix="$2"
  [ -n "$dir" ] && [ -d "$dir" ] || return 1
  if [ -s "$dir/$prefix.key" ] && [ -s "$dir/$prefix.crt" ]; then
    cp -f "$dir/$prefix.key" "$dir/api.crossdesk.cn.key" || return 1
    if [ -s "$dir/${prefix}_root_issuerCertificate.crt" ]; then
      cat "$dir/$prefix.crt" "$dir/${prefix}_root_issuerCertificate.crt" \
        > "$dir/api.crossdesk.cn_bundle.crt" || return 1
    else
      cp -f "$dir/$prefix.crt" "$dir/api.crossdesk.cn_bundle.crt" || return 1
    fi
    # Handed to clients for import; public CAs do not need it.
    cp -f "$dir/$prefix.crt" "$dir/api.crossdesk.cn_root.crt" 2>/dev/null || true
    log "applied external certificate ${prefix}.crt/.key"
    return 0
  fi
  return 1
}

require_config_dir() {
  if [ -z "$CONFIG_DIR" ]; then
    log "config path is empty! Pick a data disk in the Config path field, then click Upgrade/Apply."
    return 1
  fi
  mkdir -p "$CONFIG_DIR" "$CONFIG_DIR/logs/coturn" || {
    log "cannot create $CONFIG_DIR"
    return 1
  }
  return 0
}

ensure_secrets() {
  if [ -z "$AUTH_SECRET" ]; then
    AUTH_SECRET=$(rand_hex32)
    uci_set auth_secret "$AUTH_SECRET"
    uci -q commit "$UCI_NS"
    log "generated COTURN_AUTH_SECRET"
  fi
  if [ -z "$NONCE_SECRET" ]; then
    NONCE_SECRET=$(rand_hex32)
    uci_set nonce_secret "$NONCE_SECRET"
    uci -q commit "$UCI_NS"
    log "generated COTURN_STATELESS_NONCE_SECRET (keep it stable across restarts)"
  fi
}

# IPv6 literals contain ':'; used to pick Coturn argument shapes.
is_ipv6() { case "$1" in *:*) return 0 ;; *) return 1 ;; esac; }

ensure_ips() {
  if [ -z "$INTERNAL_IP" ]; then
    INTERNAL_IP=$(uci -q get network.lan.ipaddr 2>/dev/null || true)
    [ -n "$INTERNAL_IP" ] || INTERNAL_IP=$(ip -4 -o addr show br-lan 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | head -n 1)
    [ -n "$INTERNAL_IP" ] || INTERNAL_IP=127.0.0.1
    uci_set internal_ip "$INTERNAL_IP"
    uci -q commit "$UCI_NS"
    log "detected internal IP: ${INTERNAL_IP}"
  fi
  if [ -z "$EXTERNAL_IP" ]; then
    # Prefer a global IPv6 address (mobile broadband often exposes IPv6 only),
    # then fall back to the internal address.
    EXTERNAL_IP=$(ip -6 -o addr show scope global 2>/dev/null \
      | awk '{print $4}' | cut -d/ -f1 | grep -v '^fe80' | head -n 1)
    [ -n "$EXTERNAL_IP" ] || EXTERNAL_IP=$INTERNAL_IP
    uci_set external_ip "$EXTERNAL_IP"
    uci -q commit "$UCI_NS"
    log "external IP not set, using ${EXTERNAL_IP}; set the public IP for WAN access"
  fi
}

do_install() {
  load_config
  require_config_dir || exit 1
  ensure_secrets
  ensure_ips
  sync_certificates "$CONFIG_DIR/certs" "$CERT_PREFIX" \
    || log "no external certificate found; the server will generate a self-signed one"

  log "pulling ${IMAGE_NAME}"
  docker pull "$IMAGE_NAME" || { log "docker pull ${IMAGE_NAME} failed"; exit 1; }
  log "pulling ${COTURN_IMAGE}"
  docker pull "$COTURN_IMAGE" || { log "docker pull ${COTURN_IMAGE} failed"; exit 1; }

  docker rm -f "$SERVER_CT" "$COTURN_CT" >/dev/null 2>&1 || true

  set -- docker run --restart=unless-stopped -d
  set -- "$@" --name "$SERVER_CT"
  set -- "$@" --network host
  set -- "$@" --dns=127.0.0.1
  set -- "$@" -v "$CONFIG_DIR:$SERVER_DATA"
  set -- "$@" -v "$CONFIG_DIR/logs:$SERVER_LOGS"
  set -- "$@" -e EXTERNAL_IP="$EXTERNAL_IP"
  set -- "$@" -e INTERNAL_IP="$INTERNAL_IP"
  set -- "$@" -e CROSSDESK_SERVER_PORT="$SERVER_PORT"
  set -- "$@" -e COTURN_PORT="$COTURN_PORT"
  set -- "$@" -e COTURN_AUTH_SECRET="$AUTH_SECRET"
  set -- "$@" -e COTURN_STATELESS_NONCE_SECRET="$NONCE_SECRET"
  if [ -n "$ADMIN_USERNAME" ]; then
    set -- "$@" -e ADMIN_USERNAME="$ADMIN_USERNAME"
    set -- "$@" -e ADMIN_PASSWORD="$ADMIN_PASSWORD"
  fi
  [ -z "$TZ" ] || set -- "$@" -e TZ="$TZ"
  set -- "$@" "$IMAGE_NAME"
  log "$*"
  "$@" || { log "failed to start ${SERVER_CT}"; exit 1; }

  # The server generates its TLS certificate on first start; coturn needs it.
  i=0
  while [ ! -s "$CONFIG_DIR/certs/api.crossdesk.cn_bundle.crt" ] && [ "$i" -lt 60 ]; do
    sleep 2
    i=$((i + 1))
  done
  if [ ! -s "$CONFIG_DIR/certs/api.crossdesk.cn_bundle.crt" ]; then
    log "warning: server certificate not found after 120s, coturn may not start"
  else
    log "server certificate ready"
  fi

  set -- docker run --restart=unless-stopped -d
  set -- "$@" --name "$COTURN_CT"
  set -- "$@" --network host
  set -- "$@" --dns=127.0.0.1
  set -- "$@" --user 0:0
  set -- "$@" -v "$CONFIG_DIR/certs:/certs:ro"
  set -- "$@" -v "$CONFIG_DIR/logs/coturn:/var/log/coturn"
  set -- "$@" --entrypoint turnserver
  set -- "$@" "$COTURN_IMAGE"
  set -- "$@" -n
  set -- "$@" --listening-port="$COTURN_PORT"
  set -- "$@" --listening-ip="$INTERNAL_IP"
  set -- "$@" --relay-ip="$INTERNAL_IP"
  if is_ipv6 "$EXTERNAL_IP"; then
    # No NAT mapping in a pure IPv6 deployment; advertise the address itself.
    set -- "$@" --external-ip="$EXTERNAL_IP"
  else
    set -- "$@" --external-ip="$EXTERNAL_IP/$INTERNAL_IP"
  fi
  set -- "$@" --min-port="$MIN_PORT"
  set -- "$@" --max-port="$MAX_PORT"
  set -- "$@" --fingerprint
  set -- "$@" --use-auth-secret
  set -- "$@" --dtls
  set -- "$@" --static-auth-secret="$AUTH_SECRET"
  set -- "$@" --realm=crossdesk
  set -- "$@" --stateless-nonce-secret="$NONCE_SECRET"
  set -- "$@" --cert=/certs/api.crossdesk.cn_bundle.crt
  set -- "$@" --pkey=/certs/api.crossdesk.cn.key
  set -- "$@" --log-file=/var/log/coturn/turn.log
  set -- "$@" --no-stdout-log
  set -- "$@" --log-min-level=warning
  set -- "$@" --new-log-timestamp
  set -- "$@" --cli=false
  set -- "$@" --no-multicast-peers
  set -- "$@" --proc-user=nobody
  set -- "$@" --proc-group=nogroup
  log "$*"
  "$@" || log "warning: coturn failed to start"

  log "install done; root certificate: ${CONFIG_DIR}/certs/api.crossdesk.cn_root.crt"
}

do_rm() {
  docker rm -f "$SERVER_CT" "$COTURN_CT" >/dev/null 2>&1 || true
  log "containers removed"
}

do_status() {
  # Empty output means "not installed"; taskd.docker_map then shows Install.
  # Also refresh the external certificate mapping so renewals are picked up
  # whenever the page polls status.
  load_config
  sync_certificates "$CONFIG_DIR/certs" "$CERT_PREFIX" >/dev/null 2>&1 || true
  local s1 s2
  s1=$(docker ps --all -f "name=^/${SERVER_CT}$" --format '{{.State}}' 2>/dev/null)
  s2=$(docker ps --all -f "name=^/${COTURN_CT}$" --format '{{.State}}' 2>/dev/null)
  if [ -z "$s1" ] && [ -z "$s2" ]; then
    echo ""
  elif [ "$s1" = "running" ] && [ "$s2" = "running" ]; then
    echo "running"
  else
    echo "stopped"
  fi
}

do_port() {
  load_config
  echo "$SERVER_PORT"
}

usage() {
  echo "usage: $0 sub-command"
  echo "where sub-command is one of:"
  echo "      install                Install the CrossDesk Server"
  echo "      upgrade                Upgrade the CrossDesk Server"
  echo "      rm/start/stop/restart  Remove/Start/Stop/Restart the CrossDesk Server"
  echo "      status                 CrossDesk Server status"
  echo "      port                   CrossDesk Server signaling port"
}

case "$ACTION" in
  "install")
    do_install
  ;;
  "upgrade")
    do_install
  ;;
  "rm")
    do_rm
  ;;
  "start")
    load_config
    sync_certificates "$CONFIG_DIR/certs" "$CERT_PREFIX" >/dev/null 2>&1 || true
    docker start "$SERVER_CT" "$COTURN_CT" >/dev/null 2>&1 || true
  ;;
  "stop")
    docker stop "$SERVER_CT" "$COTURN_CT" >/dev/null 2>&1 || true
  ;;
  "restart")
    load_config
    sync_certificates "$CONFIG_DIR/certs" "$CERT_PREFIX" >/dev/null 2>&1 || true
    docker restart "$SERVER_CT" "$COTURN_CT" >/dev/null 2>&1 || true
  ;;
  "status")
    do_status
  ;;
  "port")
    do_port
  ;;
  *)
    usage
    exit 1
  ;;
esac
