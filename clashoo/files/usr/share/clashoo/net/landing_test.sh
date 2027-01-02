#!/bin/sh
# 取家宽节点的出口 IP：内核在这个本地端口上固定走家宽节点，不受分流规则和代理模式影响。
# 端口须与 compile_mihomo.uc 和 clashoo-compile 一致。
PROXY="http://127.0.0.1:17899"
DIR=/tmp/clashoo
OUT="$DIR/landing_test.json"
LOCK="$DIR/landing_test.lock"

mkdir -p "$DIR"
mkdir "$LOCK" 2>/dev/null || exit 0
trap 'rmdir "$LOCK" 2>/dev/null' EXIT
trap 'exit 1' INT TERM

# 设置改过之后旧结果作废
key="$(uci -q show clashoo.landing | grep -v '\.\(match\|group\|enabled\)=' | md5sum | cut -c1-32)"

finish() {
	printf '{"ok":%s,"reason":"%s","ip":"%s","ms":%s,"key":"%s","ts":%s}\n' \
		"$1" "$2" "$3" "${4:-0}" "$key" "$(date +%s)" > "$OUT.tmp" && mv "$OUT.tmp" "$OUT"
	exit 0
}

probe() {
	local res ip
	res="$(curl -s -m 8 --connect-timeout 5 -x "$PROXY" -w '\n%{http_code} %{time_pretransfer} %{time_starttransfer}' "$1" 2>/dev/null)"
	rc=$?
	[ "$rc" -eq 0 ] || return 1
	ip="$(printf '%s\n' "$res" | head -n 1 | tr -d '\r')"
	printf '%s' "$ip" | grep -Eq '^([0-9]{1,3}\.){3}[0-9]{1,3}$|^[0-9a-fA-F:]*:[0-9a-fA-F:]+$' || return 1
	finish true "" "$ip" "$(printf '%s\n' "$res" | awk 'END { printf "%d", ($3 - $2) * 1000 }')"
}

# 刚应用设置时内核可能还没开好端口
n=0
while :; do
	probe https://api.ipify.org
	[ "$rc" -eq 7 ] || break
	n=$((n + 1))
	[ "$n" -lt 12 ] || finish false core
	sleep 1
done
probe http://ipv4.icanhazip.com
finish false node
