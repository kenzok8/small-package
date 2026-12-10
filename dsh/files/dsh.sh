#!/bin/sh
# One public management entry; adapters retain their own release transactions.
set -eu
NATIVE=/usr/libexec/istorec/dsh-native.sh
DOCKER=/usr/libexec/istorec/dsh-docker.sh
STATE=/etc/dsh
TXN=$STATE/backend-transaction
CHILD=''
get() { uci -q get "dsh.@main[0].$1" 2>/dev/null || true; }
backend() { case "$(get backend)" in native) echo native;; *) echo docker;; esac; }
target() { case "$(get target_backend)" in native) echo native;; docker) echo docker;; *) backend;; esac; }
adapter() { case "$1" in native) echo "$NATIVE";; docker) echo "$DOCKER";; *) return 1;; esac; }
active() {
	if [ "$1" = native ]; then
		ubus call service list '{"name":"dsh-native"}' | jsonfilter -e '@["dsh-native"].instances.*.running' | grep -q true
	else case "$("$DOCKER" status 2>/dev/null || true)" in running|degraded) return 0;; *) return 1;; esac; fi
}
healthy() { if [ "$1" = native ]; then "$NATIVE" health >/dev/null 2>&1; else [ "$("$DOCKER" health 2>/dev/null)" = healthy ]; fi; }
entry() {
	local mode=apps
	if [ "$(backend)" = docker ] && [ "$(docker inspect --format '{{index .Config.Labels "io.linkease.dsh.interface"}}' dsh 2>/dev/null || true)" != apps-v1 ]; then mode=legacy; fi
	/usr/bin/lua /usr/share/dsh/entry.lua "$mode"
}
lock() {
	[ "$(id -u)" = 0 ] || exit 1
	[ ! -L /var/lock/dsh-backend.lock ] || exit 1
	umask 077; exec 8>/var/lock/dsh-backend.lock; flock -n 8 || { echo 'Another DSH operation is active' >&2; exit 2; }
	[ ! -L "$STATE" ] || exit 1; mkdir -p "$STATE"
	[ "$(stat -c %u "$STATE")" = 0 ] || exit 1; chmod 700 "$STATE"
}
save_config() { uci export dsh >"$STATE/active-config.new"; chmod 600 "$STATE/active-config.new"; mv "$STATE/active-config.new" "$STATE/active-config"; sync; }
save_backend() {
	uci set "dsh.@main[0].backend=$1"
	uci set "dsh.@main[0].target_backend=$1"
	if [ "$1" = native ]; then uci set 'dsh.@main[0].native_enabled=1'; else uci set 'dsh.@main[0].native_enabled=0'; fi
	uci commit dsh
}
workspace_owner() {
	local base work owner
	base="$(get native_base_dir)"; [ -n "$base" ] || return 0
	[ -f "$base/.dsh-native" ] || return 0
	work="$(get workspace_path)"; work="${work:-$base/workspace}"
	/usr/bin/lua /usr/share/dsh/native/runtime.lua workspace "$base" "$work" >/dev/null || return 1
	[ -d "$work" ] || return 1
	if [ "$1" = native ]; then owner=dsh:dsh; else owner=1000:1000; fi
	# Neither recursive ownership changes nor the adapters follow child symlinks.
	chown -Rh "$owner" "$work" || return 1
	chmod 700 "$work"
}
run_adapter() {
	local rc
	setsid "$@" 8>&- & CHILD=$!
	printf '%s\n' "$CHILD" >"$TXN/child.pid"
	awk '{print $22}' "/proc/$CHILD/stat" >"$TXN/child.start" 2>/dev/null || true
	cat /proc/sys/kernel/random/boot_id >"$TXN/child.boot"
	if wait "$CHILD"; then rc=0; else rc=$?; fi
	rm -f "$TXN/child.pid" "$TXN/child.start" "$TXN/child.boot"; CHILD=''
	return "$rc"
}
settle_child() {
	local pid start boot
	[ -f "$TXN/child.pid" ] || return 0
	pid="$(cat "$TXN/child.pid")"; start="$(cat "$TXN/child.start" 2>/dev/null || true)"; boot="$(cat "$TXN/child.boot")"
	case "$pid" in ''|*[!0-9]*) return 1;; esac
	if [ "$boot" = "$(cat /proc/sys/kernel/random/boot_id)" ] && [ -n "$start" ] && [ "$start" = "$(awk '{print $22}' "/proc/$pid/stat" 2>/dev/null || true)" ]; then
		kill -TERM -"$pid" 2>/dev/null || true; sleep 2
		[ "$start" != "$(awk '{print $22}' "/proc/$pid/stat" 2>/dev/null || true)" ] || kill -KILL -"$pid" 2>/dev/null || true
	fi
	wait "$pid" 2>/dev/null || true
}
recover() {
	local old was new base
	[ -d "$TXN" ] || return 0
	[ ! -L "$TXN" ] || return 1
	# A crash after the commit marker keeps the new, already healthy backend.
	if [ -f "$TXN/committed" ]; then rm -rf "$TXN"; return 0; fi
	old="$(cat "$TXN/old")"; new="$(cat "$TXN/target")"; was="$(cat "$TXN/was-running")"
	case "$old:$new:$was" in native:native:[01]|native:docker:[01]|docker:native:[01]|docker:docker:[01]) ;; *) return 1;; esac
	settle_child || return 1
	"$NATIVE" stop >/dev/null 2>&1 || return 1
	"$DOCKER" stop >/dev/null 2>&1 || true
	base="$(get native_base_dir)"
	if [ -n "$base" ] && [ -d "$base/transaction" ]; then "$NATIVE" recover || return 1; "$NATIVE" stop >/dev/null 2>&1 || return 1; fi
	# Docker's adapter records its replacement containers under fixed rollback
	# names. Restore these if an interrupted replacement did not finish itself.
	if [ "$new" = docker ]; then "$DOCKER" recover || return 1; "$DOCKER" stop >/dev/null 2>&1 || true; fi
	uci import dsh <"$TXN/config" || return 1; uci commit dsh || return 1
	workspace_owner "$old" || return 1
	if [ "$was" = 1 ]; then
		"$(adapter "$old")" start 8>&- || return 1
		local i=0; while ! healthy "$old" && [ "$i" -lt 90 ]; do sleep 1; i=$((i+1)); done
		healthy "$old" || return 1
	fi
	save_config || return 1
	entry || return 1
	rm -rf "$TXN"; sync
}
finish() { local rc=$?; trap - EXIT HUP INT TERM; if [ "$rc" != 0 ]; then recover || rc=1; fi; exit "$rc"; }
transition() {
	local operation destination old other was
	operation="$1"; destination="$2"; old="$(backend)"
	lock; recover
	if [ "$destination" = native ]; then
		[ -x /usr/sbin/mise-runtime ] && command -v bwrap >/dev/null 2>&1 || { echo 'Install dsh-native before selecting Native' >&2; return 1; }
	else
		command -v docker >/dev/null 2>&1 || { echo 'Install dsh-docker before selecting Docker' >&2; return 1; }
	fi
	old="$(backend)"; was=0; active "$old" && was=1
	[ ! -e "$TXN" ] || return 1
	local pending="$STATE/.backend-transaction.$$"
	mkdir "$pending"; chmod 700 "$pending"
	printf '%s\n' "$old" >"$pending/old"; printf '%s\n' "$destination" >"$pending/target"; printf '%s\n' "$was" >"$pending/was-running"
	if [ -f "$STATE/active-config" ]; then cp "$STATE/active-config" "$pending/config"; else uci export dsh >"$pending/config"; fi
	mv "$pending" "$TXN"; sync
	# Keep an intentionally stopped deployment stopped when restoring it.
	trap finish EXIT; trap 'exit 129' HUP; trap 'exit 130' INT; trap 'exit 143' TERM
	other=native; [ "$destination" != native ] || other=docker
	"$(adapter "$other")" stop >/dev/null 2>&1 || { [ "$other" = docker ] || return 1; }
	if [ "$operation" = restart ] && [ "$old" = "$destination" ]; then run_adapter "$(adapter "$old")" stop; fi
	workspace_owner "$destination"
	if [ "$destination" = native ]; then
		case "$operation" in
			install|upgrade)
				local base="$(get native_base_dir)"
				if [ -L "$base/current" ]; then run_adapter "$NATIVE" upgrade; else run_adapter "$NATIVE" install; fi;;
			rollback) run_adapter "$NATIVE" rollback;;
		esac
		run_adapter "$NATIVE" start
	else
		case "$operation" in install|upgrade|restart) run_adapter "$DOCKER" "$operation";; *) run_adapter "$DOCKER" start;; esac
	fi
	local i=0; while ! healthy "$destination" && [ "$i" -lt 90 ]; do sleep 1; i=$((i+1)); done
	healthy "$destination" || return 1
	save_backend "$destination"; save_config
	entry
	printf '1\n' >"$TXN/committed"; sync; rm -rf "$TXN"
	trap - EXIT HUP INT TERM
	echo "active:$destination"
}
action="${1:-}"
case "$action" in
	install|upgrade|start|restart) transition "$action" "$(target)";;
	switch) case "${2:-}" in native|docker) transition start "$2";; *) exit 2;; esac;;
	rollback) [ "$(backend)" = native ] || { echo 'Rollback applies to Native releases' >&2; exit 1; }; transition rollback native;;
	recover) lock; recover; base="$(get native_base_dir)"; [ ! -d "$base/transaction" ] || "$NATIVE" recover;;
	boot)
		lock; recover; base="$(get native_base_dir)"
		if [ "$(backend)" = native ]; then
			[ "$(get native_enabled)" = 1 ] || exit 0
			[ ! -d "$base/transaction" ] || "$NATIVE" recover
			"$NATIVE" start 8>&-
		else "$DOCKER" boot 8>&-; fi
		entry;;
	stop) lock; recover; "$(adapter "$(backend)")" stop 8>&-; uci set 'dsh.@main[0].native_enabled=0'; uci commit dsh; save_config;;
	rm|remove)
		lock; recover; "$NATIVE" stop >/dev/null 2>&1
		base="$(get native_base_dir)"; [ -z "$base" ] || [ ! -f "$base/.dsh-native" ] || "$NATIVE" remove 8>&-
		"$DOCKER" rm 8>&-; uci set 'dsh.@main[0].native_enabled=0'; uci commit dsh; save_config;;
	backend) backend;;
	entry) entry;;
	status) "$(adapter "$(backend)")" status;;
	health) if healthy "$(backend)"; then echo healthy; else echo unhealthy; exit 1; fi;;
	port) if [ "$(backend)" = native ]; then value="$(get port)"; echo "${value:-13080}"; else "$DOCKER" port; fi;;
	address) if [ "$(backend)" = native ]; then echo 0.0.0.0; else "$DOCKER" address; fi;;
	image) if [ "$(backend)" = native ]; then echo 'DSH 0.2.2-rc.5 / Node 24.22.1'; else "$DOCKER" image; fi;;
	profile) if [ "$(backend)" = native ]; then echo standard; else "$DOCKER" profile; fi;;
	key-status) "$DOCKER" key-status;;
	refresh-gateway) if [ "$(backend)" = native ]; then transition restart native; else "$DOCKER" refresh-gateway; fi;;
	launch-token) [ "$(backend)" = docker ] && "$DOCKER" launch-token;;
	*) echo "usage: $0 install|upgrade|start|stop|restart|switch native|docker|rollback|recover|remove|status|health|backend|port|address|image|profile|key-status" >&2; exit 2;;
esac
