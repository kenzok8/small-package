#!/bin/sh
# update-pkg.sh <dae|daed|luci-app-daede>
# Refresh package indexes and upgrade the named package via apk (25.12+) or
# opkg (24.10). Forks the work to background so the LuCI RPC call returns
# immediately; the result is streamed to /tmp/luci-app-daede.pkg.<name>.log.

PKG="$1"
case "$PKG" in
	dae|daed|luci-app-daede) ;;
	*)
		echo "usage: $0 <dae|daed|luci-app-daede>" >&2
		exit 64
		;;
esac

# run from a /tmp copy so upgrading luci-app-daede (which replaces this script)
# can't corrupt the in-flight upgrade
case "$0" in
	/tmp/.daede-upd-*) ;;
	*)
		_self="/tmp/.daede-upd-$$"
		cp "$0" "$_self" 2>/dev/null && exec sh "$_self" "$@"
		;;
esac

LOCK="/tmp/luci-app-daede.pkg-${PKG}.lock"
PKG_INFO=/usr/share/luci-app-daede/pkg-info.sh
# Serialises every apk/opkg call from this app (historical name, also used for opkg).
PKG_LOCK=/tmp/luci-app-daede.apk.lock

# ver_gt A B: true when version A is strictly newer than B (busybox sort has
# no -V; same segment rules as pkg-info.sh).
ver_gt() {
	awk -v a="$1" -v b="$2" 'BEGIN {
		n = split(a, A, /[.-]/); m = split(b, B, /[.-]/)
		for (i = 1; i <= n || i <= m; i++) {
			x = (i <= n) ? A[i] : ""; y = (i <= m) ? B[i] : ""
			if (x ~ /^[0-9]+$/ && y ~ /^[0-9]+$/) {
				if (x + 0 != y + 0) exit !(x + 0 > y + 0)
			} else if (x != y) exit !(x > y)
		}
		exit 1
	}'
}
LOG="/tmp/luci-app-daede.pkg-${PKG}.log"

if [ -f "$LOCK" ]; then
	mtime=$(date -r "$LOCK" +%s 2>/dev/null || echo 0)
	age=$(( $(date +%s) - mtime ))
	if [ "$age" -lt 300 ]; then
		echo "${PKG} update already in progress (PID $(cat "$LOCK" 2>/dev/null), age ${age}s)" >&2
		exit 75
	fi
	rm -f "$LOCK"
fi

if ! ( set -C; echo "$$" >"$LOCK" ) 2>/dev/null; then
	echo "${PKG} update already in progress" >&2
	exit 75
fi

(
	exec >"$LOG" 2>&1
	trap 'rm -f "$LOCK"; [ "${0#/tmp/.daede-upd-}" != "$0" ] && rm -f "$0"' EXIT INT TERM

	echo "$(date '+%F %T') begin upgrade: $PKG"

	if command -v apk >/dev/null 2>&1; then
		# shared apk lock with the bg index refresh (avoid "Unable to lock database")
		(
			flock 9 || exit 1
			if ! apk info -e "$PKG" >/dev/null 2>&1; then
				echo "result: $PKG 未通过包管理器安装，不能在线升级"
				exit 1
			fi
			# One bad third-party feed (dead mirror, UNTRUSTED signature) makes
			# the whole update exit non-zero; the feeds that did refresh are
			# still usable, so let the index lookup below decide.
			if ! apk update 2>&1; then
				echo "warning: 部分软件源刷新失败，继续使用已更新的索引"
			fi
			ver=$(apk list -a "$PKG" 2>/dev/null | awk -v p="$PKG" '$1 ~ "^" p "-[0-9]" { v=$1; sub("^" p "-", "", v); print v }' | sort -V | tail -1)
			if [ -n "$ver" ]; then
				constraint="$PKG=$ver"
			else
				echo "result: 软件源中没有找到 $PKG，请检查网络或软件源配置"
				exit 1
			fi
			installed=$(apk list -I "$PKG" 2>/dev/null | awk -v p="$PKG" '$1 ~ "^" p "-[0-9]" { v=$1; sub("^" p "-", "", v); print v; exit }')
			if [ -n "$installed" ] && [ "$(printf '%s\n%s\n' "$ver" "$installed" | sort -V | tail -1)" = "$installed" ]; then
				echo "result: $PKG 已安装版本不低于软件源版本，无需升级"
				exit 2
			fi

			echo "--- apk add -s $constraint ---"
			if ! apk add -s "$constraint" 2>&1; then
				echo "note: apk 预检失败，通常是系统上其它软件包的问题，继续尝试升级"
			fi
			echo "--- apk add $constraint ---"
			apk add "$constraint" 2>&1
			add_rc=$?
			# apk can also exit non-zero for an unrelated broken repository;
			# the installed-version check below is the real verdict.
			[ "$add_rc" -eq 0 ] || echo "warning: apk add 返回 $add_rc，按实际安装版本判断结果"
			if ! apk list -I "$PKG" 2>/dev/null | awk -v p="$PKG" -v v="$ver" '$1 == p "-" v { found = 1 } END { exit !found }'; then
				echo "result: $PKG was not upgraded to $ver"
				exit 1
			fi
			exit 0
		) 9>"$PKG_LOCK"
		rc=$?
		if [ "$rc" = 2 ]; then
			:
		elif [ "$rc" != 0 ]; then
			:
		elif apk list -u 2>/dev/null | grep -q "^${PKG}-"; then
			echo "result: $PKG still has a pending upgrade"
			rc=1
		else
			echo "result: $PKG is at the latest available version"
			rc=0
		fi
	elif command -v opkg >/dev/null 2>&1; then
		# Same lock as refresh-index.sh: a background opkg update holding
		# /var/lock/opkg.lock would make both update and upgrade fail here.
		(
			flock 9 || exit 1
			echo "--- opkg update ---"
			if ! opkg update 2>&1; then
				echo "warning: 部分软件源刷新失败，继续使用已更新的索引"
			fi
			# Same lookup the Updates view uses: highest version across whatever
			# feed indexes are on disk, so a dead feed simply contributes nothing.
			ver=$("$PKG_INFO" "$PKG" 2>/dev/null | cut -f2)
			installed=$("$PKG_INFO" "$PKG" 2>/dev/null | cut -f1)
			if [ -z "$ver" ]; then
				echo "result: 软件源中没有找到 $PKG，请检查网络或软件源配置"
				exit 1
			fi
			# Never "upgrade" onto a feed version that is equal or lower, e.g.
			# after a newer build was installed by hand.
			if [ -n "$installed" ] && ! ver_gt "$ver" "$installed"; then
				echo "result: $PKG 已安装版本不低于软件源版本，无需升级"
				exit 2
			fi
			echo "--- opkg upgrade $PKG ---"
			opkg upgrade "$PKG" 2>&1
			up_rc=$?
			installed=$("$PKG_INFO" "$PKG" 2>/dev/null | cut -f1)
			if [ "$installed" = "$ver" ]; then
				exit 0
			fi
			echo "result: $PKG was not upgraded to $ver (installed: ${installed:-none}, opkg rc=$up_rc)"
			exit 1
		) 9>"$PKG_LOCK"
		rc=$?
	else
		echo "no package manager found"
		rc=3
	fi

	if [ "$rc" = 0 ]; then
		echo "$(date '+%F %T') ✓ 完成"
	elif [ "$rc" = 2 ]; then
		echo "$(date '+%F %T') ✓ 无需升级"
	else
		echo "$(date '+%F %T') ✗ 失败 (rc=$rc)"
	fi

	# luci-app-daede upgrade replaces ACL JSON — reload rpcd so changes apply.
	if [ "$PKG" = "luci-app-daede" ] && [ "$rc" = "0" ]; then
		echo "reloading rpcd to pick up new ACL"
		/etc/init.d/rpcd reload 2>&1
	fi
) </dev/null >/dev/null 2>&1 &

echo "started in background, see $LOG"
exit 0
