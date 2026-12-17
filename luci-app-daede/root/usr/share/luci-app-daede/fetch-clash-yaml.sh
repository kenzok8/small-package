#!/bin/sh
# SPDX-License-Identifier: Apache-2.0

set -eu

CHUNK_BYTES=16384
ACTION="${1:-}"

case "$ACTION" in
	chunk)
		TOKEN="${2:-}"
		INDEX="${3:-}"
		case "$TOKEN" in *[!A-Za-z0-9]*|'') exit 2 ;; esac
		case "$INDEX" in *[!0-9]*|'') exit 2 ;; esac
		FILE="/tmp/daede-clash-yaml-result.$TOKEN"
		[ -f "$FILE" ] || exit 4
		dd if="$FILE" bs="$CHUNK_BYTES" skip="$INDEX" count=1 2>/dev/null | hexdump -ve '1/1 "%02x"'
		exit 0
		;;
	cleanup)
		TOKEN="${2:-}"
		case "$TOKEN" in *[!A-Za-z0-9]*|'') exit 2 ;; esac
		rm -f "/tmp/daede-clash-yaml-result.$TOKEN"
		exit 0
		;;
esac

URL="${1:-}"
UA_MODE="${2:-auto}"
OUTPUT_MODE="${3:-stdout}"
MAX_BYTES=5242880
if [ -n "${DAEDE_FETCH_BIN:-}" ]; then
	FETCH_BIN="$DAEDE_FETCH_BIN"
elif command -v curl >/dev/null 2>&1; then
	FETCH_BIN="curl"
else
	FETCH_BIN="uclient-fetch"
fi

case "$URL" in
	http://*|https://*) ;;
	*)
		echo "Subscription URL must use HTTP or HTTPS" >&2
		exit 2
		;;
esac

TMP="$(mktemp /tmp/daede-clash-yaml.XXXXXX)"
FIRST="$(mktemp /tmp/daede-clash-yaml-first.XXXXXX)"
HDR="$(mktemp /tmp/daede-clash-yaml-hdr.XXXXXX)"
FIRST_HDR="$(mktemp /tmp/daede-clash-yaml-fhdr.XXXXXX)"
ERR="$(mktemp /tmp/daede-clash-yaml-error.XXXXXX)"
RC="$(mktemp /tmp/daede-clash-yaml-rc.XXXXXX)"
trap 'rm -f "$TMP" "$FIRST" "$HDR" "$FIRST_HDR" "$ERR" "$RC"' EXIT INT TERM
chmod 600 "$TMP" "$FIRST" "$HDR" "$FIRST_HDR" "$ERR" "$RC"

case "$UA_MODE" in
	auto|browser|clash.meta|sing-box|v2rayN/6.45|Shadowrocket/2024|dae|ClashMeta|clash-verge/v2.4.2|ClashForWindows/0.20.39|Clash) ;;
	*)
		echo "Unsupported subscription User-Agent" >&2
		exit 2
		;;
esac

case "$OUTPUT_MODE" in
	stdout|handle) ;;
	*)
		echo "Unsupported output mode" >&2
		exit 2
		;;
esac

LAST_ERROR="Failed to fetch subscription"

extract_userinfo() {
	local hdr_file="$1"
	[ -s "$hdr_file" ] || return 0
	awk -F: 'tolower($1)=="subscription-userinfo"{sub(/^[^:]*:[ \t]*/,""); gsub(/[\r\n\t]/,""); print; exit}' "$hdr_file" 2>/dev/null || true
}

emit_result() {
	local source="$1" hdr_file="$2" result token size userinfo
	if [ "$OUTPUT_MODE" = "stdout" ]; then
		cat "$source"
		return
	fi

	# Keep each RPC response small. The browser reads this root-only temporary
	# file through the chunk action and removes it in a finally handler.
	find /tmp -maxdepth 1 -name 'daede-clash-yaml-result.*' -mmin +10 -delete 2>/dev/null || true
	result="$(mktemp /tmp/daede-clash-yaml-result.XXXXXX)"
	chmod 600 "$result"
	cp "$source" "$result"
	token="${result##*.}"
	size="$(wc -c <"$result" | tr -d ' ')"
	userinfo="$(extract_userinfo "$hdr_file")"
	if [ -n "$userinfo" ]; then
		printf '%s\t%s\t%s\n' "$token" "$size" "$userinfo"
	else
		printf '%s\t%s\n' "$token" "$size"
	fi
}

fetch_one() {
	local ua="$1" size response_error rc
	if [ "$ua" = "browser" ]; then
		ua="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36"
	fi
	: >"$TMP"
	: >"$HDR"
	: >"$ERR"
	: >"$RC"  # a killed fetcher must not reuse the last attempt's status
	# Cap the body while streaming: /tmp is RAM, and neither uclient-fetch nor
	# older curl (chunked replies) stop at a size limit on their own.
	{
		if [ "$FETCH_BIN" = "curl" ]; then
			curl -fsSL --connect-timeout 10 --max-time 25 -A "$ua" -D "$HDR" -o - "$URL" 2>"$ERR"
		else
			"$FETCH_BIN" -q -T 20 -U "$ua" -O - "$URL" 2>"$ERR"
		fi
		echo "$?" >"$RC"
	} | head -c "$((MAX_BYTES + 1))" >"$TMP"
	rc="$(cat "$RC" 2>/dev/null)"

	size="$(wc -c <"$TMP" | tr -d ' ')"
	if [ "$size" -gt "$MAX_BYTES" ]; then
		LAST_ERROR="Subscription response is too large (maximum 5 MiB)"
		return 1
	fi
	if [ "${rc:-1}" != 0 ]; then
		response_error="$(head -c 512 "$TMP" | tr '\r\n\t' '   ')"
		LAST_ERROR="${response_error:-$(cat "$ERR")}"
		[ -n "$LAST_ERROR" ] || LAST_ERROR="Failed to fetch subscription"
		return 1
	fi
	if [ "$size" -eq 0 ]; then
		LAST_ERROR="Subscription response is empty"
		return 1
	fi
	return 0
}

if [ "$UA_MODE" = "auto" ]; then
	for ua in clash.meta ClashMeta sing-box v2rayN/6.45 Shadowrocket/2024 browser; do
		if fetch_one "$ua"; then
			if [ ! -s "$FIRST" ]; then
				cp "$TMP" "$FIRST"
				cp "$HDR" "$FIRST_HDR"
			fi
			if grep -Eq '^[[:space:]]*proxies[[:space:]]*:|"outbounds"[[:space:]]*:|^(ss|ssr|vmess|vless|trojan|hysteria2|hy2|tuic|anytls|socks5)://' "$TMP"; then
				emit_result "$TMP" "$HDR"
				exit 0
			fi
		fi
	done
	if [ -s "$FIRST" ]; then
		emit_result "$FIRST" "$FIRST_HDR"
		exit 0
	fi
else
	if fetch_one "$UA_MODE"; then
		emit_result "$TMP" "$HDR"
		exit 0
	fi
fi

echo "$LAST_ERROR" >&2
exit 3
