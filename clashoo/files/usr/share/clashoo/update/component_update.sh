#!/bin/sh

LOG_FILE="/tmp/clashoo_component_update.log"
RUN_FILE="/var/run/clashoo_component_update"
STATE_FILE="/tmp/clashoo_component_update_state"
TMP_DIR="/tmp/clashoo-component-update"
APK_UPGRADE_FLAG="/var/run/clashoo_package_upgrade"
FEED_BASE_URL="https://down.dllkids.xyz/openwrt-feed/clashoo"
GITHUB_API_URL="https://api.github.com/repos/kenzok8/openwrt-clashoo/releases/latest"
ENV_GITHUB_PROXY_PREFIX="${GITHUB_PROXY_PREFIX:-}"
UCI_GITHUB_PROXY_PREFIX="$(uci -q get clashoo.config.core_mirror_prefix 2>/dev/null)"
GITHUB_PROXY_PREFIX="${UCI_GITHUB_PROXY_PREFIX:-${ENV_GITHUB_PROXY_PREFIX:-https://gh-proxy.com/}}"
case "$GITHUB_PROXY_PREFIX" in
  */) ;;
  *) GITHUB_PROXY_PREFIX="${GITHUB_PROXY_PREFIX}/" ;;
esac
CONNECT_TIMEOUT="${CONNECT_TIMEOUT:-8}"
REQUEST_TIMEOUT="${REQUEST_TIMEOUT:-20}"
LOW_SPEED_TIME="${LOW_SPEED_TIME:-30}"
LOW_SPEED_LIMIT="${LOW_SPEED_LIMIT:-1024}"

trap 'rm -f "$APK_UPGRADE_FLAG"' EXIT

log() {
  mkdir -p "$(dirname "$LOG_FILE")" "$(dirname "$STATE_FILE")" >/dev/null 2>&1
  printf '%s - %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" >>"$LOG_FILE"
  printf 'component=%s\nstatus=%s\nmessage=%s\n' "${COMPONENT:-}" "${STATUS:-running}" "$*" >"$STATE_FILE"
}

update_status() {
  mkdir -p "$(dirname "$STATE_FILE")" >/dev/null 2>&1
  printf 'component=%s\nstatus=%s\nmessage=%s\n' "${COMPONENT:-}" "${STATUS:-running}" "$*" >"$STATE_FILE"
}

finish() {
  rc="$1"
  msg="$2"
  STATUS="success"
  [ "$rc" -eq 0 ] || STATUS="failed"
  log "$msg"
  rm -f "$RUN_FILE" "$APK_UPGRADE_FLAG"
  exit "$rc"
}

# In kernel-only mode there is no transparent proxy, so component downloads
# would go out direct and stall behind the GFW. Route them through the running
# core (shared logic in proxy_lib.sh). Normal mode returns empty -> TPROXY.
# Guard the source: on a stale install missing proxy_lib.sh, an unguarded `.`
# under `set -e` kills the whole update silently (empty log, nothing happens).
# Fall back to no proxy detection (direct / TPROXY) instead of dying.
if [ -f /usr/share/clashoo/update/proxy_lib.sh ]; then
  . /usr/share/clashoo/update/proxy_lib.sh
else
  clashoo_detect_proxy() { :; }
fi
detect_proxy() { clashoo_detect_proxy; }

fetch_text() {
  url="$1"
  proxy="$(detect_proxy)"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --connect-timeout "$CONNECT_TIMEOUT" --max-time "$REQUEST_TIMEOUT" ${proxy:+--proxy "$proxy"} "$url"
    return $?
  fi
  if command -v wget >/dev/null 2>&1; then
    [ -n "$proxy" ] && { http_proxy="$proxy" https_proxy="$proxy" wget -qO- --timeout="$REQUEST_TIMEOUT" "$url"; return $?; }
    wget -qO- --timeout="$REQUEST_TIMEOUT" "$url"
    return $?
  fi
  return 127
}

download_file() {
  # local: callers still need their own url after a failed try
  local url="$1" out="$2" proxy
  proxy="$(detect_proxy)"
  if command -v curl >/dev/null 2>&1; then
    curl -fL --connect-timeout "$CONNECT_TIMEOUT" --speed-time "$LOW_SPEED_TIME" --speed-limit "$LOW_SPEED_LIMIT" ${proxy:+--proxy "$proxy"} "$url" -o "$out"
    return $?
  fi
  if [ -n "$proxy" ]; then
    http_proxy="$proxy" https_proxy="$proxy" wget -qO "$out" --timeout="$REQUEST_TIMEOUT" "$url"
    return $?
  fi
  wget -qO "$out" --timeout="$REQUEST_TIMEOUT" "$url"
}

# Mirrors can die at any time, so fall back to GitHub directly
download_github() {
  url="$1"
  out="$2"
  download_file "${GITHUB_PROXY_PREFIX}${url}" "$out" && return 0
  log "加速站下载失败，改为直连 GitHub"
  download_file "$url" "$out"
}

root_free_kb() {
  df -k / 2>/dev/null | awk 'NR==2 {print $4}'
}

kb_to_mib() {
  awk "BEGIN {printf \"%.0f\", (${1:-0}) / 1024}"
}

ensure_root_space() {
  need_kb="$1"
  free_kb="$(root_free_kb)"
  [ -n "$free_kb" ] || return 0
  [ "$free_kb" -ge "$need_kb" ] && return 0
  finish 1 "根分区空间不足：可用 $(kb_to_mib "$free_kb") MiB，至少需要 $(kb_to_mib "$need_kb") MiB"
}

log_install_error() {
  file="$1"
  [ -s "$file" ] || return 0
  tail -8 "$file" 2>/dev/null | while IFS= read -r line; do
    [ -n "$line" ] && log "$line"
  done
}

detect_manager() {
  if command -v opkg >/dev/null 2>&1; then
    echo opkg
    return
  fi
  if command -v apk >/dev/null 2>&1; then
    echo apk
    return
  fi
  echo unsupported
}

installed_package_version() {
  pkg="$1"
  if command -v opkg >/dev/null 2>&1; then
    opkg status "$pkg" 2>/dev/null | awk -F': ' '/^Version:/{print $2; exit}'
    return
  fi
  if command -v apk >/dev/null 2>&1; then
    apk list -I "$pkg" 2>/dev/null | awk '{print $1; exit}' | sed -n "s/^${pkg}-//p"
  fi
}

package_installed() {
  pkg="$1"
  if command -v opkg >/dev/null 2>&1; then
    opkg status "$pkg" 2>/dev/null | awk '
      $1 == "Status:" && $2 == "install" && $NF == "installed" { found = 1 }
      END { exit !found }
    '
    return
  fi
  apk info -e "$pkg" >/dev/null 2>&1
}

apk_install() {
  proxy="$(detect_proxy)"
  if [ -n "$proxy" ]; then
    http_proxy="$proxy" https_proxy="$proxy" apk add --allow-untrusted --timeout 30 "$@"
  else
    apk add --allow-untrusted --timeout 30 "$@"
  fi
}

apk_bundle_install() {
  printf '%s\n' "$$" >"$APK_UPGRADE_FLAG"
  apk_install "$@"
  rc=$?
  rm -f "$APK_UPGRADE_FLAG"
  return "$rc"
}

verify_downloaded_package() {
  file="$1"
  [ -s "$file" ] || return 1
  if [ "$PM" = "apk" ]; then
    apk verify --allow-untrusted "$file" >/dev/null 2>&1
    return
  fi
  gzip -t "$file" >/dev/null 2>&1
}

download_package_file() {
  url="$1"
  out="$2"
  name="$3"
  # 大包下载耗时数分钟，定期把已下载体积写进状态行，避免界面看起来像卡死。
  (
    while kill -0 "$$" 2>/dev/null; do
      sleep 3
      if [ -f "$out" ]; then
        sz="$(wc -c <"$out" 2>/dev/null | tr -d ' ')"
        case "$sz" in ''|*[!0-9]*) sz=0 ;; esac
        if [ "$sz" -gt 0 ]; then
          mb="$(awk "BEGIN {printf \"%.1f\", $sz / 1048576}")"
          update_status "正在下载 ${name}（已下载 ${mb} MB）"
        fi
      fi
    done
  ) &
  prog_pid=$!
  dl_rc=0
  case "$url" in
    https://github.com/*) download_github "$url" "$out" || dl_rc=$? ;;
    *) download_file "$url" "$out" || dl_rc=$? ;;
  esac
  kill "$prog_pid" 2>/dev/null || true
  wait "$prog_pid" 2>/dev/null || true
  [ "$dl_rc" -eq 0 ] || finish 1 "下载 ${name} 失败"
  verify_downloaded_package "$out" || finish 1 "${name} 文件校验失败"
}

detect_arch() {
  pm="$1"
  if [ "$pm" = "opkg" ]; then
    opkg print-architecture 2>/dev/null | awk '/^arch / {print $2}' | tail -n 1
    return
  fi
  # apk: DISTRIB_ARCH is authoritative (e.g. aarch64_cortex-a53); apk --print-arch
  # only gives the generic "aarch64" which won't match the .apk package suffix.
  if [ -r /etc/openwrt_release ]; then
    a="$(sed -n "s/^DISTRIB_ARCH=['\"]\\([^'\"]*\\)['\"]$/\\1/p" /etc/openwrt_release | head -n 1)"
    [ -n "$a" ] && { printf '%s\n' "$a"; return; }
  fi
  apk --print-arch 2>/dev/null
}

detect_sdk() {
  [ -r /etc/openwrt_release ] || return 1
  release="$(sed -n "s/^DISTRIB_RELEASE=['\"]\\([^'\"]*\\)['\"]$/\\1/p" /etc/openwrt_release | head -n 1)"
  [ -n "$release" ] || return 1
  printf '%s\n' "$release" | grep -Eo '[0-9]+\.[0-9]+' | head -n 1
}

append_unique_word() {
  value="$1"
  list="$2"
  [ -n "$value" ] || {
    printf '%s\n' "$list"
    return
  }
  case " $list " in
    *" $value "*) ;;
    *) list="${list}${list:+ }${value}" ;;
  esac
  printf '%s\n' "$list"
}

build_sdk_candidates() {
  pm="$1"
  candidates=""
  detected_sdk="$(detect_sdk || true)"
  candidates="$(append_unique_word "$detected_sdk" "$candidates")"

  if [ "$pm" = "opkg" ]; then
    for sdk in 24.10 23.05 22.03 21.02; do
      candidates="$(append_unique_word "$sdk" "$candidates")"
    done
  else
    for sdk in 25.12 24.10; do
      candidates="$(append_unique_word "$sdk" "$candidates")"
    done
  fi

  printf '%s\n' "$candidates"
}

find_manifest_value() {
  key="$1"
  manifest_text="$2"
  printf '%s\n' "$manifest_text" | sed -n "s/^${key}=//p" | head -n 1
}

load_manifest_urls() {
  sdk="$1"
  arch="$2"
  manifest_url="${FEED_BASE_URL}/${sdk}/${arch}/manifest-clashoo.txt"
  manifest_text="$(fetch_text "$manifest_url" || true)"
  [ -n "$manifest_text" ] || return 1

  core_file="$(find_manifest_value "core" "$manifest_text")"
  luci_file="$(find_manifest_value "luci" "$manifest_text")"
  i18n_file="$(find_manifest_value "i18n" "$manifest_text")"
  [ -n "$core_file" ] || return 1
  [ -n "$luci_file" ] || return 1
  case "$core_file" in *."$EXT") ;; *) return 1 ;; esac
  case "$luci_file" in *."$EXT") ;; *) return 1 ;; esac
  case "$i18n_file" in ""|*."$EXT") ;; *) return 1 ;; esac

  CORE_URL="${FEED_BASE_URL}/${sdk}/${arch}/${core_file}"
  LUCI_URL="${FEED_BASE_URL}/${sdk}/${arch}/${luci_file}"
  I18N_URL=""
  [ -n "$i18n_file" ] && I18N_URL="${FEED_BASE_URL}/${sdk}/${arch}/${i18n_file}"
  SOURCE_LABEL="R2 feed ${sdk}/${arch}"
  return 0
}

load_github_urls() {
  arch="$1"
  ext="$2"
  payload="$(fetch_text "$GITHUB_API_URL" || fetch_text "${GITHUB_PROXY_PREFIX}${GITHUB_API_URL}" || true)"
  [ -n "$payload" ] || return 1

  urls="$(printf '%s\n' "$payload" | sed -n 's/.*"browser_download_url":[[:space:]]*"\([^"]*\)".*/\1/p')"
  [ -n "$urls" ] || return 1

  if [ "$ext" = "apk" ]; then
    CORE_URL="$(printf '%s\n' "$urls" | grep -E '/clashoo-[^-]+.*-r[0-9]+-'"$arch"'\.apk$' | head -n 1)"
    LUCI_URL="$(printf '%s\n' "$urls" | grep -E '/luci-app-clashoo-[^-]+.*-r[0-9]+-('"$arch"'|all)\.apk$' | head -n 1)"
    I18N_URL="$(printf '%s\n' "$urls" | grep -E '/luci-i18n-clashoo-zh-cn-[^-]+.*-r[0-9]+-('"$arch"'|all)\.apk$' | head -n 1)"
  else
    CORE_URL="$(printf '%s\n' "$urls" | grep -E '/clashoo_.*_'"$arch"'\.ipk$' | head -n 1)"
    LUCI_URL="$(printf '%s\n' "$urls" | grep -E '/luci-app-clashoo_.*_all\.ipk$' | head -n 1)"
    I18N_URL="$(printf '%s\n' "$urls" | grep -E '/luci-i18n-clashoo-zh-cn_.*_all\.ipk$' | head -n 1)"
  fi

  [ -n "$CORE_URL" ] || return 1
  [ -n "$LUCI_URL" ] || return 1
  SOURCE_LABEL="GitHub latest"
  return 0
}

# `~` 是版本里的预发布分隔符，而 release 资产文件名会把它换成 `.`
# （clashoo_2026.10.25.6780eee-r3_x86_64.ipk 对应已安装的 2026.10.25~6780eee-r3）。
# 只比分隔符就会误判成「校验失败」，所以比较前统一归一化，解析时保持文件名原样。
version_equal() {
  [ -n "$1" ] && [ "$(printf '%s' "$1" | tr '~' '.')" = "$(printf '%s' "$2" | tr '~' '.')" ]
}

package_version_from_url() {
  file="${1##*/}"
  case "$file" in
    clashoo_*_"$ARCH".ipk)
      v="${file#clashoo_}"
      printf '%s\n' "${v%_${ARCH}.ipk}"
      ;;
    # 架构名本身可能带下划线（aarch64_generic / arm_cortex-a7_neon-vfpv4），
    # 只截到版本号为止，否则尾巴会混进版本串。
    clashoo_*.ipk) printf '%s\n' "$file" | sed -n 's/^clashoo_\([^_]*\)_.*\.ipk$/\1/p' ;;
    luci-app-clashoo_*.ipk) printf '%s\n' "$file" | sed -n 's/^luci-app-clashoo_\(.*\)_all\.ipk$/\1/p' ;;
    luci-i18n-clashoo-zh-cn_*.ipk) printf '%s\n' "$file" | sed -n 's/^luci-i18n-clashoo-zh-cn_\(.*\)_all\.ipk$/\1/p' ;;
    clashoo-*.apk)
      printf '%s\n' "$file" | sed -n -e 's/^clashoo-\(.*-r[0-9][0-9]*\)-.*\.apk$/\1/p' -e 's/^clashoo-\(.*-r[0-9][0-9]*\)\.apk$/\1/p' | head -n 1
      ;;
    luci-app-clashoo-*.apk) printf '%s\n' "$file" | sed -n -e 's/^luci-app-clashoo-\(.*-r[0-9][0-9]*\)-.*\.apk$/\1/p' -e 's/^luci-app-clashoo-\(.*-r[0-9][0-9]*\)\.apk$/\1/p' | head -n 1 ;;
    luci-i18n-clashoo-zh-cn-*.apk) printf '%s\n' "$file" | sed -n -e 's/^luci-i18n-clashoo-zh-cn-\(.*-r[0-9][0-9]*\)-.*\.apk$/\1/p' -e 's/^luci-i18n-clashoo-zh-cn-\(.*-r[0-9][0-9]*\)\.apk$/\1/p' | head -n 1 ;;
    *) printf '%s\n' "$file" ;;
  esac
}

resolve_bundle_urls() {
  PM="$(detect_manager)"
  [ "$PM" != "unsupported" ] || return 1
  ARCH="$(detect_arch "$PM")"
  [ -n "$ARCH" ] || return 1
  EXT="ipk"
  [ "$PM" = "apk" ] && EXT="apk"

  CORE_URL=""
  LUCI_URL=""
  I18N_URL=""
  SOURCE_LABEL=""

  SDK_CANDIDATES="$(build_sdk_candidates "$PM")"
  for sdk in $SDK_CANDIDATES; do
    if load_manifest_urls "$sdk" "$ARCH"; then
      return 0
    fi
  done

  load_github_urls "$ARCH" "$EXT"
}

backup_config() {
  ts="$(date '+%Y%m%d-%H%M%S')"
  BACKUP_DIR="/etc/clashoo/backup/component-upgrade-${ts}"
  mkdir -p "$BACKUP_DIR/etc-config" "$BACKUP_DIR/etc-clashoo" >/dev/null 2>&1 || return 1
  [ -r /etc/config/clashoo ] && cp -a /etc/config/clashoo "$BACKUP_DIR/etc-config/clashoo"
  # 只备份用户配置；Model.bin 等可重新下载的大文件不入备份，避免每次更新
  # 复制 ~5MB 的同一模型，把备份目录撑大、堆满本就紧张的根分区。
  for path in \
    /etc/clashoo/config.yaml \
    /etc/clashoo/config.json \
    /etc/clashoo/*.yaml \
    /etc/clashoo/*.yml \
    /etc/clashoo/*.json
  do
    # config.yaml 可能是指向 tmpfs 编译产物的软链：拷软链会悬空，拷内容会在回滚时用 JSON 覆盖源配置，跳过。
    if [ -L "$path" ]; then
      case "$(readlink "$path" 2>/dev/null)" in
        /var/run/clashoo/*|/tmp/run/clashoo/*|/tmp/clashoo/*) continue ;;
      esac
    fi
    [ -e "$path" ] || continue
    cp -a "$path" "$BACKUP_DIR/etc-clashoo/" 2>/dev/null || true
  done
  log "已备份配置：${BACKUP_DIR}"

  # 只保留最近 1 个备份，删除更早的，避免无限堆积占满磁盘。
  ls -dt /etc/clashoo/backup/component-upgrade-* 2>/dev/null | tail -n +2 | while read -r _old; do
    [ -n "$_old" ] && rm -rf "$_old" 2>/dev/null
  done
}

restore_config_backup() {
  [ -n "${BACKUP_DIR:-}" ] || return 0
  [ -r "$BACKUP_DIR/etc-config/clashoo" ] && cp -a "$BACKUP_DIR/etc-config/clashoo" /etc/config/clashoo
  if [ -d "$BACKUP_DIR/etc-clashoo" ]; then
    mkdir -p /etc/clashoo
    cp -a "$BACKUP_DIR/etc-clashoo/." /etc/clashoo/ 2>/dev/null || true
  fi
  uci commit clashoo >/dev/null 2>&1 || true
}

clashoo_was_running() {
  /etc/init.d/clashoo status >/dev/null 2>&1 && return 0
  return 1
}

restart_web_stack() {
  # reload (not restart) rpcd so the LuCI login session survives a plugin
  # update — rpcd restart drops every ubus session and forces a re-login
  # (issue #12). reload still picks up the new ucode RPC backend. uhttpd needs
  # nothing: updated static assets are served on the next request.
  /etc/init.d/rpcd reload >/dev/null 2>&1 || true
}

# which: clashoo（仅核心）/ luci（luci-app + 语言包）。两者拆开，clashoo
# 核心更新频率高于 LuCI，分别更新便于定位失败。
run_pkg_update() {
  which="$1"
  log "正在检查组件包"
  if ! resolve_bundle_urls; then
    finish 1 "未找到适配当前设备的组件包"
  fi
  log "更新来源：${SOURCE_LABEL}"

  core_ver="$(package_version_from_url "$CORE_URL")"
  luci_ver="$(package_version_from_url "$LUCI_URL")"
  i18n_ver=""
  [ -z "$I18N_URL" ] || i18n_ver="$(package_version_from_url "$I18N_URL")"
  core_ver_before="$(installed_package_version clashoo)"

  apk_core_ready() {
    package_installed clashoo && version_equal "$(installed_package_version clashoo)" "$core_ver" \
      && [ -x /etc/init.d/clashoo ] && [ -x /usr/share/clashoo/update/component_update.sh ]
  }

  apk_luci_ready() {
    package_installed luci-app-clashoo && version_equal "$(installed_package_version luci-app-clashoo)" "$luci_ver" \
      && { [ -z "$I18N_URL" ] || { package_installed luci-i18n-clashoo-zh-cn \
        && version_equal "$(installed_package_version luci-i18n-clashoo-zh-cn)" "$i18n_ver"; }; } \
      && [ -r /usr/share/luci/menu.d/luci-app-clashoo.json ] \
      && [ -r /usr/share/rpcd/ucode/luci.clashoo ]
  }

  apk_bundle_ready() {
    apk_core_ready && apk_luci_ready
  }

  apk_update_ready() {
    if [ "$which" = "clashoo" ]; then
      apk_bundle_ready
    else
      package_installed clashoo && apk_luci_ready
    fi
  }

  if [ "$which" = "clashoo" ]; then
    log "目标版本：Clashoo 核心 ${core_ver}"
    cur_ver="$(installed_package_version clashoo)"
    if [ "$PM" = "apk" ] && apk_update_ready; then
      finish 0 "Clashoo 核心已是最新版本"
    elif [ "$PM" != "apk" ] && version_equal "$cur_ver" "$core_ver"; then
      finish 0 "Clashoo 核心已是最新版本"
    fi
  else
    log "目标版本：客户端 ${luci_ver}"
    cur_ver="$(installed_package_version luci-app-clashoo)"
    if [ "$PM" = "apk" ] && apk_update_ready; then
      finish 0 "客户端已是最新版本"
    elif [ "$PM" != "apk" ] && version_equal "$cur_ver" "$luci_ver"; then
      finish 0 "客户端已是最新版本"
    fi
  fi

  rm -rf "$TMP_DIR"
  mkdir -p "$TMP_DIR" || finish 1 "创建临时目录失败"

  was_running=0
  clashoo_was_running && was_running=1
  backup_config || finish 1 "备份配置失败"
  apk_core_file=""

  if [ "$PM" = "apk" ]; then
    log "正在下载组件包"
    if [ "$which" = "clashoo" ] || ! package_installed clashoo; then
      ensure_root_space 98304
      download_package_file "$CORE_URL" "$TMP_DIR/core.${EXT}" "clashoo"
      apk_core_file="$TMP_DIR/core.${EXT}"
    fi
    download_package_file "$LUCI_URL" "$TMP_DIR/luci.${EXT}" "luci-app-clashoo"
    if [ -n "$I18N_URL" ]; then
      download_package_file "$I18N_URL" "$TMP_DIR/i18n.${EXT}" "语言包"
    fi
  elif [ "$which" = "clashoo" ]; then
    log "正在下载 Clashoo 核心"
    download_package_file "$CORE_URL" "$TMP_DIR/core.${EXT}" "clashoo"
  else
    log "正在下载客户端（LuCI + 语言包）"
    download_package_file "$LUCI_URL" "$TMP_DIR/luci.${EXT}" "luci-app-clashoo"
    if [ -n "$I18N_URL" ]; then
      download_package_file "$I18N_URL" "$TMP_DIR/i18n.${EXT}" "语言包"
    fi
  fi

  if [ "$PM" != "apk" ] && [ "$which" = "clashoo" ]; then
    ensure_root_space 98304
  fi

  if [ "$which" = "clashoo" ]; then
    log "正在安装 Clashoo 核心"
    if [ "$PM" = "opkg" ]; then
      opkg install --force-downgrade "$TMP_DIR/core.${EXT}" >"$TMP_DIR/install.log" 2>&1; rc=$?
    else
      apk_bundle_install ${apk_core_file:+"$apk_core_file"} "$TMP_DIR/luci.${EXT}" ${I18N_URL:+"$TMP_DIR/i18n.${EXT}"} >"$TMP_DIR/install.log" 2>&1; rc=$?
    fi
  else
    log "正在安装客户端"
    if [ "$PM" = "opkg" ]; then
      opkg install --force-downgrade "$TMP_DIR/luci.${EXT}" ${I18N_URL:+"$TMP_DIR/i18n.${EXT}"} >"$TMP_DIR/install.log" 2>&1; rc=$?
    else
      apk_bundle_install ${apk_core_file:+"$apk_core_file"} "$TMP_DIR/luci.${EXT}" ${I18N_URL:+"$TMP_DIR/i18n.${EXT}"} >"$TMP_DIR/install.log" 2>&1; rc=$?
    fi
  fi

  if [ "$rc" -ne 0 ]; then
    if [ "$PM" = "apk" ] && apk_update_ready; then
      log "apk 报告了其它软件包的错误，本次组件已升级到目标版本"
      rc=0
    else
      log_install_error "$TMP_DIR/install.log"
      log "安装失败，正在恢复配置备份"
      restore_config_backup
      finish "$rc" "组件更新失败，已停止操作，请查看组件更新日志"
    fi
  fi

  validation_failed() {
    log "安装校验失败，正在恢复配置备份"
    restore_config_backup
    finish 1 "组件安装校验失败，已停止操作，请查看组件更新日志"
  }

  if [ "$PM" = "apk" ]; then
    if ! apk_update_ready; then
      log "安装校验失败，正在安全重装组件包"
      if [ -z "$apk_core_file" ] && ! package_installed clashoo; then
        ensure_root_space 98304
        download_package_file "$CORE_URL" "$TMP_DIR/core.${EXT}" "clashoo"
        apk_core_file="$TMP_DIR/core.${EXT}"
      fi
      apk_bundle_install --force-reinstall ${apk_core_file:+"$apk_core_file"} "$TMP_DIR/luci.${EXT}" \
        ${I18N_URL:+"$TMP_DIR/i18n.${EXT}"} >>"$TMP_DIR/install.log" 2>&1; repair_rc=$?
      if [ "$repair_rc" -ne 0 ]; then
        log_install_error "$TMP_DIR/install.log"
        validation_failed
      fi
      apk_update_ready || validation_failed
    fi
  elif [ "$which" = "clashoo" ]; then
    package_installed clashoo && version_equal "$(installed_package_version clashoo)" "$core_ver" \
      && [ -x /etc/init.d/clashoo ] && [ -x /usr/share/clashoo/update/component_update.sh ] \
      || validation_failed
  else
    package_installed luci-app-clashoo && version_equal "$(installed_package_version luci-app-clashoo)" "$luci_ver" \
      && [ -r /usr/share/luci/menu.d/luci-app-clashoo.json ] \
      && [ -r /usr/share/rpcd/ucode/luci.clashoo ] \
      || validation_failed
    [ -z "$I18N_URL" ] || package_installed luci-i18n-clashoo-zh-cn || validation_failed
  fi

  # APK component updates install the LuCI bundle in the same transaction.
  if [ "$which" = "luci" ] || [ "$PM" = "apk" ]; then
    log "正在刷新 LuCI 服务"
    restart_web_stack
  fi
  core_ver_after="$(installed_package_version clashoo)"
  restart_clashoo=0
  [ "$which" = "clashoo" ] && restart_clashoo=1
  [ "$PM" = "apk" ] && [ "$core_ver_before" != "$core_ver_after" ] && restart_clashoo=1
  if [ "$restart_clashoo" -eq 1 ] && [ "$was_running" -eq 1 ] && [ "$(uci -q get clashoo.config.enable 2>/dev/null)" = "1" ]; then
    log "Clashoo 原本运行中，正在重启服务"
    sh /usr/share/clashoo/rpc/rpc_async.sh restart >/dev/null 2>&1 || /etc/init.d/clashoo restart >/dev/null 2>&1 || true
  elif [ "$restart_clashoo" -eq 1 ]; then
    log "Clashoo 原本未运行，保持停止状态"
  fi

  finish 0 "组件更新完成"
}

run_core_update() {
  dcore="$1"
  label="$2"
  log "正在更新 ${label}"
  # Pass the target as an arg so core_download refreshes only that binary
  # without switching the active kernel. It restarts only if the target is the
  # currently-running core (see core_download.sh finalize). Switching kernels
  # stays a separate, explicit user action.
  touch /var/run/core_update
  sh /usr/share/clashoo/update/core_download.sh "$dcore" >>/tmp/clash_update.txt 2>&1
  rc=$?
  rm -f /var/run/core_update
  [ "$rc" -eq 0 ] || finish "$rc" "${label} 更新失败"
  finish 0 "${label} 更新完成"
}

run_lgbm_update() {
  log "正在更新 Smart LightGBM 模型"
  sh /usr/share/clashoo/update/lgbm_update.sh >/tmp/lgbm_update.log 2>&1
  rc=$?
  tail -5 /tmp/lgbm_update.log 2>/dev/null | while IFS= read -r line; do
    [ -n "$line" ] && log "$line"
  done
  [ "$rc" -eq 0 ] || finish "$rc" "LightGBM 模型更新失败"
  finish 0 "LightGBM 模型更新完成"
}

run_china_update() {
  log "正在更新大陆白名单"
  sh /usr/share/clashoo/update/update_china_ip.sh >>/tmp/clash_update.txt 2>&1
  rc=$?
  tail -6 /tmp/clash_update.txt 2>/dev/null | while IFS= read -r line; do
    [ -n "$line" ] && printf '%s\n' "$line" | grep -q '白名单' && log "$line"
  done
  [ "$rc" -eq 0 ] || finish "$rc" "大陆白名单更新失败"
  finish 0 "大陆白名单更新完成"
}

run_geoip_update() {
  log "正在更新 GeoIP / GeoSite"
  touch /var/run/geoip_update
  sh /usr/share/clashoo/update/geoip.sh >/tmp/geoip_update.txt 2>&1
  rc=$?
  rm -f /var/run/geoip_update
  tail -8 /tmp/geoip_update.txt 2>/dev/null | while IFS= read -r line; do
    [ -n "$line" ] && log "$line"
  done
  [ "$rc" -eq 0 ] || finish "$rc" "GeoIP / GeoSite 更新失败"
  finish 0 "GeoIP / GeoSite 更新完成"
}

COMPONENT="${1:-}"
VARIANT="${2:-}"   # mihomo/singbox: stable | alpha
[ -n "$COMPONENT" ] || {
  echo "usage: $0 <clashoo|luci|mihomo|singbox|smart|concord|lgbm|china|geoip> [stable|alpha]"
  exit 2
}

mkdir -p "$(dirname "$RUN_FILE")" >/dev/null 2>&1
printf '%s\n' "$COMPONENT" >"$RUN_FILE"
STATUS="running"
log "组件更新任务启动：${COMPONENT}${VARIANT:+ ($VARIANT)}"

case "$COMPONENT" in
  clashoo) run_pkg_update clashoo ;;
  luci)    run_pkg_update luci ;;
  mihomo)
    if [ "$VARIANT" = "alpha" ]; then run_core_update 3 "mihomo Alpha 版"
    else run_core_update 2 "mihomo 稳定版"; fi ;;
  singbox)
    if [ "$VARIANT" = "alpha" ]; then run_core_update 5 "sing-box Alpha 版"
    else run_core_update 4 "sing-box 稳定版"; fi ;;
  smart)   run_core_update 1 "mihomo Smart 版" ;;
  concord) run_core_update 6 "Concord" ;;
  lgbm)    run_lgbm_update ;;
  china)   run_china_update ;;
  geoip)   run_geoip_update ;;
  *) finish 2 "未知组件：${COMPONENT}" ;;
esac
