#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-only
# proxy-check.sh [flush-dns|matrix|<url>]
# Tests domestic and overseas connectivity concurrently for the Honk workspace topbar.

CONFIG="${HONK_CONFIG:-/etc/honk/config.dae}"
# dnsmasq forwards UDP/53 directly to WAN and can return poisoned IPs for
# overseas domains. Resolve through honk's DNS (dns.bind or transparent port 53)
# while honk-core is running so probes match LAN client routing.
DEFAULT_DNS_SERVER="${HONK_DNS_SERVER:-8.8.8.8:53}"
DNS_TIMEOUT="${HONK_DNS_TIMEOUT:-3}"

flush_dns() {
	killall -HUP dnsmasq 2>/dev/null || true
}

if [ "${1:-}" = "flush-dns" ]; then
	flush_dns
	exit 0
fi

honk_running() {
	pidof honk-core >/dev/null 2>&1
}

# Parse top-level dns.bind as "host port" (UDP-capable only).
dns_bind_endpoint() {
	[ -r "$CONFIG" ] || return 0
	awk '
		{
			sub(/\r$/, "")
			sub(/[[:space:]]*#.*$/, "")
		}
		depth == 0 && /^[[:space:]]*dns[[:space:]]*\{/ {
			depth = 1
			sub(/^[[:space:]]*dns[[:space:]]*\{/, "")
		}
		depth > 0 {
			if (depth == 1 && /^[[:space:]]*bind[[:space:]]*:/) {
				value = $0
				sub(/^[^:]*:[[:space:]]*/, "", value)
				gsub(/[\047"]/, "", value)
				sub(/[[:space:]]*$/, "", value)
				print value
				exit
			}
			line = $0
			opens = gsub(/\{/, "{", line)
			closes = gsub(/\}/, "}", line)
			depth += opens - closes
			if (depth < 0) depth = 0
		}
	' "$CONFIG" 2>/dev/null |
		awk '
			{
				val = $0
				if (val ~ /^tcp:\/\//) next
				sub(/^[A-Za-z+]+:\/\//, "", val)
				sub(/\/.*$/, "", val)
				if (val ~ /^\[[^\]]+\]:[0-9]+$/) {
					host = val
					sub(/^\[/, "", host)
					sub(/\]:[0-9]+$/, "", host)
					port = val
					sub(/^.*\]:/, "", port)
				} else if (val ~ /^[^:]*:[0-9]+$/) {
					host = val
					sub(/:[0-9]+$/, "", host)
					port = val
					sub(/^.*:/, "", port)
				} else {
					next
				}
				if (port + 0 < 1 || port + 0 > 65535) next
				if (host == "" || host == "0.0.0.0" || host == "::") host = "127.0.0.1"
				print host, port
				exit
			}
		'
}

# Split "host[:port]" into "host port" (default port 53).
split_dns_server() {
	local raw="$1" host port
	case "$raw" in
		\[*\]:*)
			host="${raw#\[}"
			host="${host%%\]:*}"
			port="${raw##*\]:}"
			;;
		*:*)
			host="${raw%:*}"
			port="${raw##*:}"
			;;
		*)
			host="$raw"
			port="53"
			;;
	esac
	[ -n "$host" ] || return 1
	case "$port" in ''|*[!0-9]*) port="53" ;; esac
	printf '%s %s' "$host" "$port"
}

# Resolve IPv4 addresses via an explicit DNS server, formatted as a comma list for curl --resolve.
resolve_ipv4() {
	local name="$1" host="$2" port="$3"
	command -v nslookup >/dev/null 2>&1 || return 0
	{
		if command -v timeout >/dev/null 2>&1; then
			timeout "$DNS_TIMEOUT" nslookup -type=A -port="$port" -timeout="$DNS_TIMEOUT" -retry=1 "$name" "$host" 2>/dev/null
		else
			nslookup -type=A -port="$port" -timeout="$DNS_TIMEOUT" -retry=1 "$name" "$host" 2>/dev/null
		fi
	} 2>/dev/null |
		awk '
			/^Name:/ { seen = 1; next }
			seen && /^Address([[:space:]]+[0-9]+)?:/ {
				sub(/^Address([[:space:]]+[0-9]+)?:[[:space:]]*/, "")
				print $1
			}
		' |
		grep -E '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$' |
		sort -u | tr '\n' ',' | sed -e 's/,$//'
}

# Extract "host port" from an http(s) URL.
url_host_port() {
	local rest host port
	rest="${1#*://}"
	host="${rest%%/*}"
	host="${host%%\?*}"
	port=""
	case "$host" in
		*:*)
			port="${host##*:}"
			host="${host%:*}"
			;;
	esac
	[ -n "$port" ] || case "$1" in
		https://*) port=443 ;;
		*) port=80 ;;
	esac
	printf '%s %s' "$host" "$port"
}

# Build curl --resolve value using honk's DNS while honk-core is running.
resolve_for_url() {
	local host_port host port bind dns_host dns_port addresses
	honk_running || return 0
	host_port="$(url_host_port "$1")"
	host="${host_port% *}"
	port="${host_port#* }"
	[ -n "$host" ] || return 0
	case "$host" in
		*.*) : ;;
		*) return 0 ;;
	esac
	# Skip IPv4 literals.
	if printf '%s' "$host" | grep -Eq '^[0-9]+(\.[0-9]+){3}$'; then
		return 0
	fi
	addresses=""
	bind="$(dns_bind_endpoint)"
	if [ -n "$bind" ]; then
		dns_host="${bind% *}"
		dns_port="${bind#* }"
		addresses="$(resolve_ipv4 "$host" "$dns_host" "$dns_port")"
	fi
	if [ -z "$addresses" ]; then
		bind="$(split_dns_server "$DEFAULT_DNS_SERVER")" || return 0
		dns_host="${bind% *}"
		dns_port="${bind#* }"
		addresses="$(resolve_ipv4 "$host" "$dns_host" "$dns_port")"
	fi
	[ -n "$addresses" ] || return 0
	printf '%s:%s:%s' "$host" "$port" "$addresses"
}

probe_once() {
	local url="$1" code="000" ms="0" ip="" out t ok="0" resolve
	if command -v curl >/dev/null 2>&1; then
		resolve="$(resolve_for_url "$url")"
		if [ -n "$resolve" ]; then
			out="$(curl -4 --noproxy '*' -sL --max-time 6 --connect-timeout 4 \
				--resolve "$resolve" \
				-o /dev/null -w '%{http_code} %{time_total} %{remote_ip}' "$url" 2>/dev/null)"
		else
			out="$(curl -4 --noproxy '*' -sL --max-time 6 --connect-timeout 4 \
				-o /dev/null -w '%{http_code} %{time_total} %{remote_ip}' "$url" 2>/dev/null)"
		fi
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
	TMPDIR="$(mktemp -d /tmp/honk-probe.XXXXXX)"
	trap 'rm -rf "$TMPDIR"' EXIT INT TERM

	( printf 'id=bytedance %s\n' "$(probe_one 'https://www.bytedance.com')" > "$TMPDIR/1" ) &
	( printf 'id=youtube %s\n' "$(probe_one 'https://www.youtube.com/generate_204')" > "$TMPDIR/2" ) &
	wait
	cat "$TMPDIR/1" "$TMPDIR/2" 2>/dev/null
	exit 0
fi

printf '%s\n' "$(probe_one "${1:-https://www.youtube.com/generate_204}")"
