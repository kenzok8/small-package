#!/bin/sh

LOG_FILE="/tmp/geoip_update.txt"
TMP_DIR="/tmp/clash_geoip_$$"
MMDB_MIN_SIZE=2000000
GEOSITE_MIN_SIZE=2000000

geoip_source="$(uci -q get clashoo.config.geoip_source 2>/dev/null)"
license_key="$(uci -q get clashoo.config.license_key 2>/dev/null)"

cfg_mmdb_url="$(uci -q get clashoo.config.geoip_mmdb_url 2>/dev/null)"
cfg_geosite_url="$(uci -q get clashoo.config.geosite_url 2>/dev/null)"
cfg_geoip_dat_url="$(uci -q get clashoo.config.geoip_dat_url 2>/dev/null)"
cfg_geoip_asn_url="$(uci -q get clashoo.config.geoip_asn_url 2>/dev/null)"
require_geosite=0
[ "$1" = "--require-geosite" ] && require_geosite=1

DEFAULT_MMDB_URL="https://raw.githubusercontent.com/Loyalsoldier/geoip/release/Country.mmdb"
DEFAULT_GEOSITE_URL="https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/release/geosite.dat"
DEFAULT_GEOIP_DAT_URL="https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/release/geoip.dat"
DEFAULT_GEOIP_ASN_URL="https://github.com/xishang0128/geoip/releases/download/latest/GeoLite2-ASN.mmdb"

LOYALSOLDIER_MMDB_URL="https://raw.githubusercontent.com/Loyalsoldier/geoip/release/Country.mmdb"
LOYALSOLDIER_GEOSITE_URL="https://raw.githubusercontent.com/Loyalsoldier/v2ray-rules-dat/release/geosite.dat"
LOYALSOLDIER_GEOIP_DAT_URL="https://raw.githubusercontent.com/Loyalsoldier/v2ray-rules-dat/release/geoip.dat"

# v2fly ships no Country.mmdb — borrow Loyalsoldier's for the mmdb slot
V2FLY_GEOSITE_URL="https://github.com/v2fly/domain-list-community/releases/latest/download/dlc.dat"
V2FLY_GEOIP_DAT_URL="https://github.com/v2fly/geoip/releases/latest/download/geoip.dat"

log() {
	echo "  $(date '+%Y-%m-%d %H:%M:%S') - $1" >> "$LOG_FILE"
}

cleanup() {
	rm -rf "$TMP_DIR" >/dev/null 2>&1
	rm -f /var/run/geoip_update >/dev/null 2>&1
}

config_needs_geosite() {
	_cfg="$(uci -q get clashoo.config.use_config 2>/dev/null)"
	if [ -s "$_cfg" ] && grep -Eq "^[[:space:]]*-[[:space:]]*[\"']?GEOSITE,|^[[:space:]]*geosite:[[:space:]]*|^[[:space:]]*'geosite:|^[[:space:]]*-[[:space:]]*[\"']?geosite:" "$_cfg"; then
		return 0
	fi
	_cfg="/etc/clashoo/config.yaml"
	[ -f "$_cfg" ] || return 1
	if [ "$(head -c 1 "$_cfg" 2>/dev/null)" = "{" ]; then
		grep -Eqi '"GEOSITE,|"geosite:' "$_cfg"
		return $?
	fi
	grep -Eq "^[[:space:]]*-[[:space:]]*[\"']?GEOSITE,|^[[:space:]]*geosite:[[:space:]]*|^[[:space:]]*'geosite:|^[[:space:]]*-[[:space:]]*[\"']?geosite:" "$_cfg"
}

# Shared port detection (handles smart core + sing-box profile port); keep the
# local anonymity probe so we skip a coexisting plugin's auth-locked proxy.
. /usr/share/clashoo/update/proxy_lib.sh
detect_proxy() {
	proxy="$(clashoo_detect_proxy)"
	[ -n "$proxy" ] || return 0
	# Only use it if it actually proxies anonymously. A coexisting plugin
	# (e.g. OpenClash on the same 7890) may hold this port behind auth and
	# answer HTTP 407 — in that case fall through to the mirrors instead.
	if command -v curl >/dev/null 2>&1; then
		curl -fsS --proxy "$proxy" --connect-timeout 3 --max-time 5 -o /dev/null \
			http://www.gstatic.com/generate_204 >/dev/null 2>&1 || return 0
	fi
	echo "$proxy"
}

# Give up below 30 KB/s for 15 s so a stalled source does not block the next one
_fetch() {
	local url="$1" target="$2" proxy="$3"
	if command -v curl >/dev/null 2>&1; then
		if [ -n "$proxy" ]; then
			curl --proxy "$proxy" -fsSL --connect-timeout 8 --speed-limit 30000 --speed-time 15 --max-time 120 -A "Clash/OpenWRT" "$url" -o "$target"
		else
			curl -fsSL --connect-timeout 8 --speed-limit 30000 --speed-time 15 --max-time 120 -A "Clash/OpenWRT" "$url" -o "$target"
		fi
		return $?
	fi
	wget -q --timeout=120 --user-agent="Clash/OpenWRT" "$url" -O "$target"
}

# 多源拉取：本机代理 → 国内镜像（jsdelivr / gh-proxy）→ 原 URL 兜底
# Keep these local: callers reuse url and target after the call
download_to() {
	local url="$1" target="$2" proxy rest owner r1 repo r2 branch path m
	[ -z "$url" ] && return 1

	proxy="$(detect_proxy)"

	if [ -n "$proxy" ]; then
		_fetch "$url" "$target" "$proxy" && return 0
	fi

	case "$url" in
		https://raw.githubusercontent.com/*)
			rest="${url#https://raw.githubusercontent.com/}"
			owner="${rest%%/*}"; r1="${rest#*/}"
			repo="${r1%%/*}"; r2="${r1#*/}"
			branch="${r2%%/*}"; path="${r2#*/}"
			for m in \
				"https://cdn.jsdelivr.net/gh/${owner}/${repo}@${branch}/${path}" \
				"https://gh-proxy.com/${url}"; do
				_fetch "$m" "$target" "" && return 0
			done
			;;
		https://github.com/*)
			# These repos mirror their latest release in the release branch
			case "$url" in
				*/MetaCubeX/meta-rules-dat/releases/download/latest/*|*/xishang0128/geoip/releases/download/latest/*|*/v2fly/*/releases/latest/download/*)
					rest="${url#https://github.com/}"
					_fetch "https://cdn.jsdelivr.net/gh/${rest%%/releases/*}@release/${url##*/}" "$target" "" && return 0
					;;
			esac
			_fetch "https://gh-proxy.com/${url}" "$target" "" && return 0
			;;
	esac

	_fetch "$url" "$target" ""
}

download_optional() {
	url="$1"
	target="$2"
	name="$3"
	tmp_target="${TMP_DIR}/$(basename "$target").tmp"
	if [ -z "$url" ]; then
		log "$name skip (url empty)"
		return 0
	fi
	rm -f "$tmp_target" >/dev/null 2>&1
	if download_to "$url" "$tmp_target"; then
		# Optional data must not fill up small flash: keep 10 MiB free
		need_kb=$(( $(wc -c <"$tmp_target") / 1024 + 10240 ))
		free_kb="$(df -k "${target%/*}" 2>/dev/null | awk 'END {print $(NF-2)}')"
		if [ -n "$free_kb" ] && [ "$free_kb" -lt "$need_kb" ]; then
			rm -f "$tmp_target"
			log "$name skip (not enough free space)"
			return 0
		fi
		mv -f "$tmp_target" "$target" >/dev/null 2>&1 || return 1
		chmod 644 "$target" >/dev/null 2>&1
		log "$name updated"
		return 0
	fi
	rm -f "$tmp_target" >/dev/null 2>&1
	log "$name update failed"
	return 0
}

download_geosite() {
	url="$1"
	tmp_target="${TMP_DIR}/GeoSite.dat.tmp"
	size=0
	if [ -z "$url" ]; then
		log "GeoSite.dat skip (url empty)"
		return 1
	fi
	rm -f "$tmp_target" >/dev/null 2>&1
	if ! download_to "$url" "$tmp_target"; then
		rm -f "$tmp_target" >/dev/null 2>&1
		log "GeoSite.dat update failed"
		return 1
	fi
	size=$(wc -c <"$tmp_target" 2>/dev/null)
	if [ -z "$size" ] || [ "$size" -lt "$GEOSITE_MIN_SIZE" ]; then
		log "GeoSite.dat download invalid or incomplete (${size:-0} bytes)"
		rm -f "$tmp_target" >/dev/null 2>&1
		return 1
	fi
	mv -f "$tmp_target" /etc/clashoo/GeoSite.dat >/dev/null 2>&1 || return 1
	ln -sf /etc/clashoo/GeoSite.dat /etc/clashoo/geosite.dat >/dev/null 2>&1 || true
	chmod 644 /etc/clashoo/GeoSite.dat >/dev/null 2>&1
	log "GeoSite.dat updated"
	return 0
}

download_mmdb() {
	url="$1"
	tmp_target="${TMP_DIR}/Country.mmdb.tmp"
	size=0
	rm -f "$tmp_target" >/dev/null 2>&1
	if ! download_to "$url" "$tmp_target"; then
		rm -f "$tmp_target" >/dev/null 2>&1
		return 1
	fi
	size=$(wc -c <"$tmp_target" 2>/dev/null)
	if [ -z "$size" ] || [ "$size" -lt "$MMDB_MIN_SIZE" ]; then
		log "Country.mmdb download invalid or incomplete (${size:-0} bytes)"
		rm -f "$tmp_target" >/dev/null 2>&1
		return 1
	fi
	mv -f "$tmp_target" /etc/clashoo/Country.mmdb >/dev/null 2>&1 || return 1
	chmod 644 /etc/clashoo/Country.mmdb >/dev/null 2>&1
	return 0
}

trap cleanup EXIT INT TERM
mkdir -p "$TMP_DIR" /etc/clashoo >/dev/null 2>&1

rm -f /var/run/geoip_down_complete >/dev/null 2>&1
: > /var/run/geoip_update
: > "$LOG_FILE"
log "GeoIP 更新任务启动"

mmdb_url=""
geosite_url=""
geoip_dat_url=""
geoip_asn_url=""

case "$geoip_source" in
	1)
		if [ -z "$license_key" ]; then
			log "MaxMind source selected but license key is empty"
			exit 1
		fi
		log "Updating Country.mmdb from MaxMind"
		if ! download_to "https://download.maxmind.com/app/geoip_download?edition_id=GeoLite2-Country&license_key=${license_key}&suffix=tar.gz" "$TMP_DIR/geoip.tar.gz"; then
			log "MaxMind download failed"
			exit 1
		fi
		if ! tar zxf "$TMP_DIR/geoip.tar.gz" -C "$TMP_DIR" >/dev/null 2>&1; then
			log "MaxMind archive extract failed"
			exit 1
		fi
		mmdb_file="$(ls "$TMP_DIR"/GeoLite2-Country_*/GeoLite2-Country.mmdb 2>/dev/null | head -n 1)"
		if [ -z "$mmdb_file" ] || [ ! -f "$mmdb_file" ]; then
			log "MaxMind Country.mmdb not found in archive"
			exit 1
		fi
		cp -f "$mmdb_file" /etc/clashoo/Country.mmdb
		chmod 644 /etc/clashoo/Country.mmdb >/dev/null 2>&1
		log "Country.mmdb updated"
		;;
	3)
		# Loyalsoldier (default)
		mmdb_url="$LOYALSOLDIER_MMDB_URL"
		geosite_url="$LOYALSOLDIER_GEOSITE_URL"
		geoip_dat_url="$LOYALSOLDIER_GEOIP_DAT_URL"
		geoip_asn_url="$DEFAULT_GEOIP_ASN_URL"
		;;
	5)
		# v2fly (mmdb borrowed from Loyalsoldier)
		mmdb_url="$LOYALSOLDIER_MMDB_URL"
		geosite_url="$V2FLY_GEOSITE_URL"
		geoip_dat_url="$V2FLY_GEOIP_DAT_URL"
		geoip_asn_url="$DEFAULT_GEOIP_ASN_URL"
		;;
	4)
		# custom — asn falls back to default when left blank
		mmdb_url="$cfg_mmdb_url"
		geosite_url="$cfg_geosite_url"
		geoip_dat_url="$cfg_geoip_dat_url"
		geoip_asn_url="${cfg_geoip_asn_url:-$DEFAULT_GEOIP_ASN_URL}"
		;;
	*)
		mmdb_url="${cfg_mmdb_url:-$DEFAULT_MMDB_URL}"
		geosite_url="${cfg_geosite_url:-$DEFAULT_GEOSITE_URL}"
		geoip_dat_url="${cfg_geoip_dat_url:-$DEFAULT_GEOIP_DAT_URL}"
		geoip_asn_url="${cfg_geoip_asn_url:-$DEFAULT_GEOIP_ASN_URL}"
		;;
esac

if [ "$geoip_source" != "1" ]; then
	log "Updating Country.mmdb"
	if ! download_mmdb "$mmdb_url"; then
		log "Country.mmdb download failed"
		exit 1
	fi
	log "Country.mmdb updated"

	if [ "$require_geosite" -eq 1 ] || config_needs_geosite; then
		if ! download_geosite "$geosite_url"; then
			exit 1
		fi
	else
		log "GeoSite.dat skip (no geosite reference in config)"
	fi
	download_optional "$geoip_dat_url" /etc/clashoo/geoip.dat "geoip.dat"
	download_optional "$geoip_asn_url" /etc/clashoo/GeoLite2-ASN.mmdb "GeoLite2-ASN.mmdb"
fi

if [ "$geoip_source" = "1" ] && { [ "$require_geosite" -eq 1 ] || config_needs_geosite; }; then
	geosite_url="${cfg_geosite_url:-$DEFAULT_GEOSITE_URL}"
	if ! download_geosite "$geosite_url"; then
		exit 1
	fi
fi

touch /var/run/geoip_down_complete >/dev/null 2>&1

if pidof mihomo >/dev/null 2>&1 || pidof clash-meta >/dev/null 2>&1; then
	log "GeoIP update completed, apply on next Clashoo restart"
fi

log "GeoIP update completed"
exit 0
