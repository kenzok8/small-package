#!/bin/sh
# proxy-check.sh [flush-dns|matrix|<url>]
# flush-dns: SIGHUP dnsmasq to drop stale Fake-IP (198.18.0.0/15) entries when switching proxies.
# Default mode tests one URL (default YouTube) and prints: ok=<0|1> code=<http> ms=<n>
# Matrix mode tests domestic (ByteDance) and overseas (YouTube) concurrently and prints:
#   id=<id> ok=<0|1> code=<http> ms=<n>

flush_dns() {
	killall -HUP dnsmasq 2>/dev/null || true
}

if [ "${1:-}" = "flush-dns" ]; then
	flush_dns
	exit 0
fi

probe_once() {
	local url="$1" code="000" ms="0" ip="" out t ok="0"
	if command -v curl >/dev/null 2>&1; then
		out="$(curl -4 -sL --max-time 6 --connect-timeout 4 \
			-o /dev/null -w '%{http_code} %{time_total} %{remote_ip}' "$url" 2>/dev/null)"
		code="$(printf '%s' "$out" | awk '{print $1}')"
		t="$(printf '%s' "$out" | awk '{print $2}')"
		ip="$(printf '%s' "$out" | awk '{print $3}')"
		[ -n "$code" ] || code="000"
		ms="$(awk -v x="${t:-0}" 'BEGIN{printf "%d", x*1000}')"
	else
		if wget -q -T 6 -O /dev/null "$url" 2>/dev/null; then code="204"; else code="000"; fi
	fi
	case "$code" in 200|204|301|302|304) ok="1" ;; esac
	printf '%s %s %s %s' "$ok" "$code" "$ms" "$ip"
}

probe_one() {
	local url="$1" res ok code ms ip
	res="$(probe_once "$url")"
	ok="$(printf '%s' "$res" | awk '{print $1}')"
	code="$(printf '%s' "$res" | awk '{print $2}')"
	ms="$(printf '%s' "$res" | awk '{print $3}')"
	ip="$(printf '%s' "$res" | awk '{print $4}')"
	# Retry once after flushing dnsmasq if a stale Fake-IP (198.18/15) caused failure.
	if [ "$ok" = "0" ]; then
		case "$ip" in
			198.18.*|198.19.*)
				flush_dns
				sleep 1
				res="$(probe_once "$url")"
				ok="$(printf '%s' "$res" | awk '{print $1}')"
				code="$(printf '%s' "$res" | awk '{print $2}')"
				ms="$(printf '%s' "$res" | awk '{print $3}')"
				;;
		esac
	fi
	printf 'ok=%s code=%s ms=%s' "$ok" "$code" "$ms"
}

if [ "${1:-}" = "matrix" ]; then
	TMPDIR="$(mktemp -d /tmp/daede-probe.XXXXXX)"
	trap 'rm -rf "$TMPDIR"' EXIT INT TERM

	( printf 'id=bytedance %s\n' "$(probe_one 'https://www.bytedance.com')" > "$TMPDIR/1" ) &
	( printf 'id=youtube %s\n' "$(probe_one 'https://www.youtube.com/generate_204')" > "$TMPDIR/2" ) &
	wait
	cat "$TMPDIR/1" "$TMPDIR/2" 2>/dev/null
	exit 0
fi

printf '%s\n' "$(probe_one "${1:-https://www.youtube.com/generate_204}")"
