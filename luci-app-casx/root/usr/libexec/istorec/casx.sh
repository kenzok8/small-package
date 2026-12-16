#!/bin/sh
# Cloud Auto Save X (CASX) iStore lifecycle script.
# Called by luci-app-casx through taskd.docker_map; not meant for manual use.

ACTION=${1}
shift 1

CONTAINER_NAME="casx"
CONFIG_PORT=5115
REVERSE_PORT=5225

# Pull the image, and on failure explain how to enable KSpeeder acceleration.
# The KSpeeder/iStoreEnhance registry mirror is configured at the Docker level,
# so a normal "docker pull" already goes through it when iStoreEnhance is active.
istoreenhance_pull() {
  local image_name="$1"
  echo "docker pull ${image_name}"
  if docker pull "$image_name"; then
    return 0
  fi
  local isInstall=$(command -v iStoreEnhance)
  local isRun=$(pgrep iStoreEnhance)
  if [ -n "$isRun" ]; then
    local registry_mirror=$(docker info 2>/dev/null | awk -F': ' '/Registry Mirrors:/ {found=1; next} found && NF {if ($0 ~ /registry.linkease.net/) {print; exit}}')
    if [ -n "$registry_mirror" ]; then
      echo "istoreenhance_pull failed"
    else
      echo "download failed, not found registry.linkease.net"
    fi
  else
    if [ -z "$isInstall" ]; then
      echo "download failed, install istoreenhance to speedup, \"https://doc.linkease.com/zh/guide/istore/software/istoreenhance.html\""
    else
      echo "download failed, enable istoreenhance to speedup"
    fi
  fi
  exit 1
}

do_install() {
  local http_port=`uci get casx.@main[0].http_port 2>/dev/null`
  local reverse_port=`uci get casx.@main[0].reverse_port 2>/dev/null`
  local image_name=`uci get casx.@main[0].image_name 2>/dev/null`
  local config=`uci get casx.@main[0].config_path 2>/dev/null`
  local media=`uci get casx.@main[0].media_path 2>/dev/null`
  local strm=`uci get casx.@main[0].strm_path 2>/dev/null`
  local nasfile=`uci get casx.@main[0].nasfile_path 2>/dev/null`

  [ -z "$image_name" ] && image_name="ozoo0/cloud-auto-save-x:latest"
  [ -z "$http_port" ] && http_port=$CONFIG_PORT
  [ -z "$reverse_port" ] && reverse_port=$REVERSE_PORT

  if [ -z "$config" ]; then
    echo "config path is empty!"
    exit 1
  fi

  mkdir -p "$config" || exit 1
  [ -z "$media" ] || mkdir -p "$media" || exit 1
  [ -z "$strm" ] || mkdir -p "$strm" || exit 1
  [ -z "$nasfile" ] || mkdir -p "$nasfile" || exit 1

  istoreenhance_pull "$image_name"
  docker rm -f "$CONTAINER_NAME"

  set -- docker run --restart=unless-stopped -d \
    --dns=172.17.0.1 \
    -v "$config:/app/backend/data" \
    -p "$http_port:$CONFIG_PORT" \
    -p "$reverse_port:$REVERSE_PORT"

  [ -z "$media" ] || set -- "$@" -v "$media:/media"
  [ -z "$strm" ] || set -- "$@" -v "$strm:/strm"
  [ -z "$nasfile" ] || set -- "$@" -v "$nasfile:/app/backend/data/sync/nasfile"

  local tz="`uci get system.@system[0].zonename | sed 's/ /_/g'`"
  [ -z "$tz" ] || set -- "$@" -e "TZ=$tz"

  # The container always listens on its built-in ports; only the host side is configurable.
  set -- "$@" -e "PORT=$CONFIG_PORT" -e "REVERSE_PORT=$REVERSE_PORT"

  # Let the container reach NAS mounts shared under /mnt.
  if mountpoint -q /mnt; then
    set -- "$@" -v "/mnt:/mnt:rslave"
  else
    set -- "$@" -v /mnt:/mnt
  fi

  set -- "$@" --name "$CONTAINER_NAME" "$image_name"

  printf '%s ' "$@"
  printf '\n'
  "$@"
}

usage() {
  echo "usage: $0 sub-command"
  echo "where sub-command is one of:"
  echo "      install                Install the Cloud Auto Save X"
  echo "      upgrade                Upgrade the Cloud Auto Save X"
  echo "      rm/start/stop/restart  Remove/Start/Stop/Restart the Cloud Auto Save X"
  echo "      status                 Cloud Auto Save X status"
  echo "      port                   Cloud Auto Save X management port"
}

case ${ACTION} in
  "install")
    do_install
  ;;
  "upgrade")
    do_install
  ;;
  "rm")
    docker rm -f "$CONTAINER_NAME"
  ;;
  "start" | "stop" | "restart")
    docker ${ACTION} "$CONTAINER_NAME"
  ;;
  "status")
    docker ps --all -f "name=^/${CONTAINER_NAME}$" --format '{{.State}}'
  ;;
  "port")
    # Only the first mapped port (the management port). Split on commas first:
    # busybox grep -o prints every match, so -m1 alone still yields one line per port.
    docker ps --all -f "name=^/${CONTAINER_NAME}$" --format '{{.Ports}}' \
      | tr ',' '\n' \
      | sed -n 's/.*0\.0\.0\.0:\([0-9][0-9]*\).*/\1/p' \
      | head -n 1
  ;;
  *)
    usage
    exit 1
  ;;
esac
