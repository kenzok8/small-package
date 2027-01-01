#!/bin/sh
# Concord 实验内核适配：主目录独立放在内存里，因为它会改写主目录下的 config.yaml，
# 不能用 /etc/clashoo，否则会盖掉用户配置。
# 用法：concord.sh check <配置>          生成并校验 candidate.json
#       concord.sh commit                 candidate.json 转正
#       concord.sh reload <配置> <端口>   热重载，密钥从 CONCORD_SECRET 读

BIN="${CONCORD_BIN:-/usr/share/clashoo/bin/concord}"
HOME_DIR="${CONCORD_HOME:-/var/run/clashoo/concord}"
STAGE="${CONCORD_STAGE:-/usr/share/clashoo/runtime/concord_stage.uc}"
CANDIDATE="$HOME_DIR/candidate.json"
umask 077

check() {
	local out rc
	[ -x "$BIN" ] || { echo "[ERROR] 找不到 Concord 内核: $BIN"; return 1; }
	mkdir -p "$HOME_DIR" || return 1
	ucode "$STAGE" "$1" "$HOME_DIR" "$CANDIDATE" 2>&1 || return 1
	out="$(timeout 15 "$BIN" -t -c "$CANDIDATE" 2>&1 </dev/null)"
	rc=$?
	case "$rc" in
		0) return 0 ;;
		124|143) return 124 ;;
	esac
	printf '%s\n' "$out" | sed -n 's/^{"error": *"\(.*\)"}$/[ERROR] \1/p;t;p' | tail -n 3
	return 1
}

commit() {
	mv -f "$CANDIDATE" "$HOME_DIR/clashoo.json"
}

reload() {
	local body="$HOME_DIR/.payload" code rc
	check "$1" || return $?
	ucode -e 'import { readfile, writefile } from "fs"; exit(writefile(ARGV[1], sprintf("%J", { payload: readfile(ARGV[0]) })) ? 0 : 1);' \
		"$CANDIDATE" "$body" || { rm -f "$body"; return 1; }
	code="$(curl -sS --noproxy '*' -m 20 -o "$HOME_DIR/.response" -w '%{http_code}' \
		-H "Authorization: Bearer ${CONCORD_SECRET}" -H 'Content-Type: application/json' \
		-X PUT --data-binary "@$body" "http://127.0.0.1:$2/configs?force=true" 2>/dev/null)"
	rc=$?
	rm -f "$body"
	printf '%s\n' "$code"
	[ "$rc" -eq 0 ] || return "$rc"
	case "$code" in 2??) commit ;; *) return 1 ;; esac
}

case "$1" in
	check) check "$2" ;;
	commit) commit ;;
	reload) reload "$2" "$3" ;;
	*) echo "usage: $0 check|commit|reload" >&2; exit 2 ;;
esac
