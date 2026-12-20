#!/bin/sh
# update-geo.sh <geoip|geosite>
# Fork-and-detach so the LuCI RPC call returns immediately. The diagnostics
# card polls the .dat file's mtime/size to detect completion. A lock file
# in /tmp prevents concurrent runs.

TYPE="$1"
# Default source: Loyalsoldier/v2ray-rules-dat — daily-built, China-optimized,
# ships both geoip.dat and geosite.dat. Users can override per-type via
# daede.config.geoip_url / geosite_url (empty falls back to the default below).
case "$TYPE" in
	geoip)
		DEF_URL="https://github.com/Loyalsoldier/v2ray-rules-dat/releases/latest/download/geoip.dat"
		URL="$(uci -q get daede.config.geoip_url)"
		DEST="/usr/share/v2ray/geoip.dat"
		SIBLING="/usr/share/v2ray/geosite.dat"
		;;
	geosite)
		DEF_URL="https://github.com/Loyalsoldier/v2ray-rules-dat/releases/latest/download/geosite.dat"
		URL="$(uci -q get daede.config.geosite_url)"
		DEST="/usr/share/v2ray/geosite.dat"
		SIBLING="/usr/share/v2ray/geoip.dat"
		;;
	*)
		echo "usage: $0 <geoip|geosite>" >&2
		exit 64
		;;
esac
[ -n "$URL" ] || URL="$DEF_URL"

LOCK="/tmp/openwrt-geodata.${TYPE}.lock"
LOG="/tmp/luci-app-daede.${TYPE}.log"
RLOCK="/tmp/luci-app-daede.geo-reload.lock"

schedule_backend_reload() {
	if [ -d "$RLOCK" ]; then
		rmt=$(date -r "$RLOCK" +%s 2>/dev/null || echo 0)
		[ $(( $(date +%s) - rmt )) -gt 300 ] && rmdir "$RLOCK" 2>/dev/null
	fi
	mkdir "$RLOCK" 2>/dev/null || return 0
	(
		sleep 25
		ab="$(uci -q get daede.config.active_backend 2>/dev/null || echo daed)"
		# daed's init has no reload hook (procd "reload" is a no-op when the
		# command line is unchanged), so new geodata only loads on restart.
		if [ "$ab" = dae ]; then
			bin=dae; act=hot_reload
		else
			bin=daed; act=restart
		fi
		if /bin/pidof "$bin" >/dev/null 2>&1; then
			if "/etc/init.d/$bin" "$act" >/dev/null 2>&1; then
				echo "$(date '+%F %T') $bin $act done"
			else
				echo "$(date '+%F %T') $bin $act failed"
			fi
		else
			echo "$(date '+%F %T') $bin not running; skip reload"
		fi
		rmdir "$RLOCK" 2>/dev/null
	) </dev/null >>"$LOG" 2>&1 &
}

fetch_with_fallback() {
	local url="$1" out="$2" max_time="$3"
	if curl -fsSL --connect-timeout 15 --max-time "$max_time" -o "$out" "$url"; then
		return 0
	fi
	case "$url" in
		https://github.com/*)
			echo "$(date '+%F %T') direct fetch failed, trying mirror fallback"
			curl -fsSL --connect-timeout 15 --max-time "$max_time" -o "$out" "https://gh-proxy.com/${url}"
			return $?
			;;
	esac
	return 1
}

fetch_expected_sha() {
	local sum_url="${1}.sha256sum" raw
	case "$1" in
		*.dat) ;;
		*) return 0 ;;
	esac
	raw="$(curl -fsSL --connect-timeout 8 --max-time 20 "$sum_url" 2>/dev/null || true)"
	if [ -z "$raw" ]; then
		case "$sum_url" in
			https://github.com/*)
				raw="$(curl -fsSL --connect-timeout 8 --max-time 20 "https://gh-proxy.com/${sum_url}" 2>/dev/null || true)"
				;;
		esac
	fi
	printf '%s' "$raw" | awk '{print tolower($1)}' | grep -E '^[0-9a-f]{64}$' | head -n 1
}

validate_with_dae() {
	local cand="$1" stage out
	[ -x /usr/bin/dae ] && [ -f /etc/dae/config.dae ] || return 0
	stage="$(mktemp -d /tmp/daede-geo-check.XXXXXX)" || return 0
	ln -sf "$cand" "$stage/$(basename "$DEST")"
	[ -f "$SIBLING" ] && ln -sf "$SIBLING" "$stage/$(basename "$SIBLING")"
	out="$(DAE_LOCATION_ASSET="$stage" /usr/bin/dae validate -c /etc/dae/config.dae 2>&1)"
	local vrc=$?
	rm -rf "$stage"
	if [ "$vrc" -ne 0 ]; then
		echo "$(date '+%F %T') dae validate failed: $(printf '%s' "$out" | head -n 1)"
		return 1
	fi
	return 0
}

if [ -f "$LOCK" ]; then
	# Lock is fresh (< 5 min)? Refuse. Stale? Remove and proceed.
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
	TMP="${DEST}.daede-new.$$"
	mkdir -p "$(dirname "$DEST")"
	echo "$(date '+%F %T') begin: $URL"

	expected_sha=""
	if command -v sha256sum >/dev/null 2>&1; then
		expected_sha="$(fetch_expected_sha "$URL")"
	fi
	if [ -n "$expected_sha" ] && [ -f "$DEST" ]; then
		cur_size=$(wc -c < "$DEST" 2>/dev/null || echo 0)
		cur_sha="$(sha256sum "$DEST" 2>/dev/null | awk '{print tolower($1)}')"
		if [ "$cur_size" -ge 4194304 ] && [ "$cur_sha" = "$expected_sha" ]; then
			echo "$(date '+%F %T') unchanged (SHA-256 matched), skipped write"
			echo "$(date '+%F %T') ✓ 完成"
			exit 0
		fi
	fi

	if ! fetch_with_fallback "$URL" "$TMP" 240; then
		echo "$(date '+%F %T') download failed"
		rm -f "$TMP"
		rc=1
	else
		size=$(wc -c < "$TMP" 2>/dev/null || echo 0)
		magic=$(hexdump -n 1 -e '1/1 "%02x"' "$TMP" 2>/dev/null)
		actual_sha=""
		[ -n "$expected_sha" ] && actual_sha="$(sha256sum "$TMP" 2>/dev/null | awk '{print tolower($1)}')"
		if [ "$size" -lt 4194304 ]; then
			echo "$(date '+%F %T') file too small ($size bytes)"
			rm -f "$TMP"
			rc=2
		elif [ "$magic" != "0a" ]; then
			echo "$(date '+%F %T') invalid geodata format"
			rm -f "$TMP"
			rc=3
		elif [ -n "$expected_sha" ] && [ "$actual_sha" != "$expected_sha" ]; then
			echo "$(date '+%F %T') SHA-256 mismatch (expected $expected_sha, got $actual_sha)"
			rm -f "$TMP"
			rc=4
		elif ! validate_with_dae "$TMP"; then
			rm -f "$TMP"
			rc=5
		else
			[ -f "$DEST" ] && cp -p "$DEST" "${DEST}.previous" 2>/dev/null || true
			chmod 0644 "$TMP" 2>/dev/null || true
			mv -f "$TMP" "$DEST"
			echo "$(date '+%F %T') updated $DEST ($size bytes)"
			if /bin/pidof honk-core >/dev/null 2>&1 && [ -x /usr/bin/honk-core ]; then
				/usr/bin/honk-core reload >/dev/null 2>&1 && echo "$(date '+%F %T') reloaded honk-core" || true
			fi
			schedule_backend_reload
		fi
	fi
	if [ "$rc" = 0 ]; then echo "$(date '+%F %T') ✓ 完成"; else echo "$(date '+%F %T') ✗ 失败 (rc=$rc)"; fi
) </dev/null >/dev/null 2>&1 &

echo "started in background, see $LOG"
exit 0
