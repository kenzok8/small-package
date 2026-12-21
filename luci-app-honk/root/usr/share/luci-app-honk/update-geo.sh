#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-only
# update-geo.sh <geoip|geosite>
# One-click manual geodata updater for LuCI Maintenance. Writes directly to the
# shared /usr/share/v2ray/ directory (shared by honk, Doona, daede and HonkLoom),
# coordinates via a shared per-asset lock, and reloads running backends immediately
# so Doona's recorded sha256 snapshot stays in sync.

TYPE="$1"
case "$TYPE" in
	geoip)
		DEF_URL="https://github.com/Loyalsoldier/v2ray-rules-dat/releases/latest/download/geoip.dat"
		URL="$(uci -q get honk.main.geoip_url)"
		DEST="/usr/share/v2ray/geoip.dat"
		;;
	geosite)
		DEF_URL="https://github.com/Loyalsoldier/v2ray-rules-dat/releases/latest/download/geosite.dat"
		URL="$(uci -q get honk.main.geosite_url)"
		DEST="/usr/share/v2ray/geosite.dat"
		;;
	*)
		echo "usage: $0 <geoip|geosite>" >&2
		exit 64
		;;
esac
[ -n "$URL" ] || URL="$DEF_URL"

# Shared cross-plugin per-asset lock (honk / daede / HonkLoom).
LOCK="/tmp/openwrt-geodata.${TYPE}.lock"
LOG="/tmp/luci-app-honk.${TYPE}.log"

fetch_with_fallback() {
	url="$1"
	out="$2"
	if curl -fsSL --proto '=http,https' --proto-redir '=http,https' --connect-timeout 15 --max-time 180 -o "$out" "$url"; then
		return 0
	fi
	case "$url" in
		https://github.com/*)
			echo "$(date '+%F %T') direct download failed, trying mirror fallback"
			curl -fsSL --proto '=http,https' --proto-redir '=http,https' --connect-timeout 15 --max-time 180 -o "$out" "https://gh-proxy.com/${url}"
			return $?
			;;
	esac
	return 1
}

reload_backends() {
	if /bin/pidof honk-core >/dev/null 2>&1; then
		if /usr/bin/honk-core reload >/dev/null 2>&1; then
			echo "$(date '+%F %T') reloaded honk-core"
		else
			echo "$(date '+%F %T') honk-core reload failed"
		fi
	fi
	if /bin/pidof daed >/dev/null 2>&1 && [ -x /etc/init.d/daed ]; then
		/etc/init.d/daed reload >/dev/null 2>&1 && echo "$(date '+%F %T') reloaded daed" || true
	elif /bin/pidof dae >/dev/null 2>&1 && [ -x /etc/init.d/dae ]; then
		/etc/init.d/dae hot_reload >/dev/null 2>&1 && echo "$(date '+%F %T') reloaded dae" || true
	fi
}

if [ -f "$LOCK" ]; then
	mtime=$(date -r "$LOCK" +%s 2>/dev/null || echo 0)
	age=$(( $(date +%s) - mtime ))
	if [ "$age" -lt 300 ]; then
		echo "${TYPE} update already in progress (PID $(cat "$LOCK" 2>/dev/null), age ${age}s)" >&2
		exit 75
	fi
	rm -f "$LOCK"
fi

if ! ( set -C; echo "$$" >"$LOCK" ) 2>/dev/null; then
	echo "${TYPE} update already in progress" >&2
	exit 75
fi

# Spawn detached worker — parent returns immediately to LuCI.
(
	exec >"$LOG" 2>&1
	trap 'rm -f "$LOCK"' EXIT INT TERM

	rc=0
	TMP="${DEST}.honk-new.$$"
	mkdir -p "$(dirname "$DEST")"
	echo "$(date '+%F %T') begin: $URL"

	if ! fetch_with_fallback "$URL" "$TMP"; then
		echo "$(date '+%F %T') download failed"
		rm -f "$TMP"
		rc=1
	else
		size=$(wc -c < "$TMP" 2>/dev/null || echo 0)
		magic=$(hexdump -n 1 -e '1/1 "%02x"' "$TMP" 2>/dev/null)
		if [ "$size" -lt 65536 ]; then
			echo "$(date '+%F %T') file too small ($size bytes)"
			rm -f "$TMP"
			rc=2
		elif [ "$magic" != "0a" ]; then
			echo "$(date '+%F %T') invalid geodata format"
			rm -f "$TMP"
			rc=3
		else
			chmod 0644 "$TMP" 2>/dev/null || true
			mv -f "$TMP" "$DEST"
			echo "$(date '+%F %T') updated $DEST ($size bytes)"
			reload_backends
		fi
	fi
	if [ "$rc" = 0 ]; then echo "$(date '+%F %T') ✓ 完成"; else echo "$(date '+%F %T') ✗ 失败 (rc=$rc)"; fi
) </dev/null >/dev/null 2>&1 &

echo "started in background, see $LOG"
exit 0
