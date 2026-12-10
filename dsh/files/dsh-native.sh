#!/bin/sh
# All writable state stays outside the package. No native npm lifecycle scripts.
set -eu
SHARE=/usr/share/dsh/native
RUNTIME="$SHARE/runtime.lua"
GNU_TAR=/usr/libexec/tar-gnu
LOCK=/var/lock/dsh-native.lock
CHILD=''
TXN=''
COMMITTED=0
get() { uci -q get "dsh.@main[0].$1" 2>/dev/null || true; }
fail() { echo "$*" >&2; return 1; }
base_dir() {
	local value
	value="$(get native_base_dir)"
	/usr/bin/lua "$RUNTIME" preflight "$value" || return 1
	printf '%s\n' "$value"
}
workspace_dir() {
	local value
	value="$(get workspace_path)"; value="${value:-$base/workspace}"
	if [ -n "$TXN" ] && [ -f "$TXN/workspace-path" ]; then value="$(cat "$TXN/workspace-path")"; fi
	/usr/bin/lua "$RUNTIME" workspace "$base" "$value"
}
component_dir() { if [ "$1" = workspace ]; then workspace_dir; else printf '%s\n' "$base/data"; fi; }
lock() {
	[ ! -L "$LOCK" ] || fail 'Unsafe lock path'
	umask 077
	exec 9>"$LOCK"
	flock -n 9 || { echo 'Another DSH Native operation is active' >&2; exit 2; }
}
owned() {
	local rc
	setsid "$@" 9>&- & CHILD=$!
	if [ -n "$TXN" ]; then
		printf '%s\n' "$CHILD" >"$TXN/child.pid"
		awk '{print $22}' "/proc/$CHILD/stat" >"$TXN/child.start" 2>/dev/null || true
		cat /proc/sys/kernel/random/boot_id >"$TXN/child.boot"
	fi
	if wait "$CHILD"; then rc=0; else rc=$?; fi
	[ -z "$TXN" ] || rm -f "$TXN/child.pid" "$TXN/child.start" "$TXN/child.boot"
	CHILD=''; return "$rc"
}
join() {
	[ -n "$CHILD" ] || return 0
	kill -TERM -"$CHILD" 2>/dev/null || true
	sleep 1
	kill -KILL -"$CHILD" 2>/dev/null || true
	wait "$CHILD" 2>/dev/null || true
	CHILD=''
}
field() { cat "$TXN/$1"; }
journal() { printf '%s\n' "$2" >"$TXN/$1.new"; mv -f "$TXN/$1.new" "$TXN/$1"; sync; }
valid_pointer() {
	local name
	case "$1" in releases/*) name="${1#releases/}";; *) return 1;; esac
	case "$name" in ''|.*|*[!a-zA-Z0-9._-]*) return 1;; esac
	[ -d "$base/$1" ] && [ ! -L "$base/$1" ] && [ -f "$base/$1/receipt.json" ]
}
pointer() {
	local name target
	name="$1" target="$2"
	case "$name" in current|previous) ;; *) return 1;; esac
	[ ! -e "$base/$name" ] || [ -L "$base/$name" ] || return 1
	if [ -z "$target" ]; then rm -f "$base/$name"; return; fi
	valid_pointer "$target" || return 1
	ln -s "$target" "$base/.$name.$$" || return 1
	mv -Tf "$base/.$name.$$" "$base/$name" || return 1
	sync
}
running() {
	[ "$(ubus call service list '{"name":"dsh-native"}' 2>/dev/null | jsonfilter -e '@["dsh-native"].instances.core.running' 2>/dev/null)" = true ]
}
service_stop() {
	local i
	/etc/init.d/dsh-native stop >/dev/null 2>&1 || true
	i=0; while running && [ "$i" -lt 20 ]; do sleep 1; i=$((i+1)); done
	! running
}
service_start() { DSH_NATIVE_FORCE_START=1 /etc/init.d/dsh-native start; }
health() {
	local port web pid token_pid
	port="$(get native_core_port)"; port="${port:-13081}"
	running || return 1
	pid="$(ubus call service list '{"name":"dsh-native"}' | jsonfilter -e '@["dsh-native"].instances.core.pid')"
	base="$(base_dir)" || return 1
	token_pid="$(jsonfilter -i "$base/data/.dsh/native-launch.json" -e '@.pid' 2>/dev/null || true)"
	web="$(get port)"; web="${web:-13080}"
	[ -n "$pid" ] && [ "$pid" = "$token_pid" ] && [ "$(curl --disable -s --noproxy '*' --connect-timeout 1 --max-time 2 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/" 2>/dev/null)" = 401 ] && [ "$(curl --disable -s --noproxy '*' --connect-timeout 1 --max-time 2 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$web/" 2>/dev/null)" = 401 ]
}
wait_health() { local i=0; while [ "$i" -lt 90 ]; do health && return 0; sleep 1; i=$((i+1)); done; return 1; }
data_kib() {
	du -sk "$base/data" "$(workspace_dir)" >"$base/log/data-size.$$.tmp" || return 1
	awk '{sum+=$1} END{printf "%.0f\n",sum}' "$base/log/data-size.$$.tmp"
	rm -f "$base/log/data-size.$$.tmp"
}
free_kib() { df -kP "$base" | awk 'NR==2{print $4}'; }
snapshot_kib() {
	local name component value total=0
	name="$1"
	case "$name" in ''|.*|*[!a-zA-Z0-9._-]*) return 1;; esac
	[ -f "$base/backups/$name/complete" ] || { fail 'Snapshot is incomplete or predates the verified size contract'; return 1; }
	[ "$(cat "$base/backups/$name/workspace-path" 2>/dev/null || echo "$base/workspace")" = "$(workspace_dir)" ] || { fail 'Snapshot belongs to a different workspace'; return 1; }
	for component in data workspace; do
		value="$(cat "$base/backups/$name/$component.kib")"
		case "$value" in ''|*[!0-9]*) return 1;; esac
		total=$((total+value))
	done
	printf '%s\n' "$total"
}
snapshot() {
	local name component directory required size
	name="$1"
	# Budget a worst-case archive and a reconstructed copy, while retaining the
	# original data. Recheck after writers stop because data can grow during pull.
	size="$(data_kib)" || return 1
	required=$((2*size+262144))
	[ "$(free_kib)" -ge "$required" ] || fail 'Insufficient free space for data snapshot and restoration'
	journal pending-snapshot "$name"
	mkdir "$base/backups/$name"
	chmod 700 "$base/backups/$name"
	workspace_dir >"$base/backups/$name/workspace-path"
	# Stop all application writers before a data archive is made.
	for component in data workspace; do
		directory="$(component_dir "$component")"
		du -sk "$directory" >"$base/backups/$name/$component.du"
		awk '{print $1}' "$base/backups/$name/$component.du" >"$base/backups/$name/$component.kib"
		owned "$GNU_TAR" --sparse -czf "$base/backups/$name/$component.tar.gz.part" -C "$directory" .
		mv "$base/backups/$name/$component.tar.gz.part" "$base/backups/$name/$component.tar.gz"
		sha256sum "$base/backups/$name/$component.tar.gz" | awk '{print $1}' >"$base/backups/$name/$component.sha256"
	done
	printf '%s\n' "$(readlink "$base/current" 2>/dev/null || true)" >"$base/backups/$name/release"
	printf '1\n' >"$base/backups/$name/complete"
	sync
	journal snapshot "$name"
	rm -f "$TXN/pending-snapshot"
}
restore_component() {
	local name backup restored component directory
	name="$1" component="$2"
	directory="$(component_dir "$component")" || return 1
	case "$name" in ''|.*|*[!a-zA-Z0-9._-]*) return 1;; esac
	backup="$base/backups/$name"
	[ -d "$backup" ] && [ ! -L "$backup" ] && [ -f "$backup/$component.tar.gz" ] || return 1
	[ "$(sha256sum "$backup/$component.tar.gz" | awk '{print $1}')" = "$(cat "$backup/$component.sha256")" ] || { fail 'Data snapshot checksum mismatch'; return 1; }
	# Preserve the failed/newer data rather than overwriting it irreversibly.
	restored="$base/restore-$component"
	[ ! -L "$restored" ] || return 1
	# A killed recovery may have left only this known extraction directory.
	owned rm -rf "$restored" || return 1
	mkdir "$restored" || return 1
	chmod 700 "$restored" || return 1
	owned "$GNU_TAR" -xzf "$backup/$component.tar.gz" -C "$restored" || return 1
	chown dsh:dsh "$restored" || return 1
	[ ! -L "$directory" ] || return 1
	if [ -d "$directory" ]; then mv "$directory" "$base/backups/replaced-$component-$(date +%s)-$$" || return 1; fi
	mv "$restored" "$directory" || return 1
	sync
}
restore_data() {
	local required size component
	size="$(snapshot_kib "$1")" || return 1
	for component in data workspace; do
		[ ! -L "$base/restore-$component" ] || return 1
		owned rm -rf "$base/restore-$component" || return 1
	done
	required=$((size+262144))
	[ "$(free_kib)" -ge "$required" ] || { fail 'Insufficient free space to reconstruct snapshot data'; return 1; }
	restore_component "$1" data || return 1
	restore_component "$1" workspace || return 1
}
cleanup_pending_snapshot() {
	local name
	[ -f "$TXN/pending-snapshot" ] || return 0
	name="$(field pending-snapshot)"
	case "$name" in ''|.*|*[!a-zA-Z0-9._-]*) return 1;; esac
	[ ! -L "$base/backups/$name" ] || return 1
	if [ ! -f "$base/backups/$name/complete" ]; then
		[ ! -f "$TXN/snapshot" ] || { fail 'Recorded snapshot is incomplete; inspection required'; return 1; }
		# This operation never changed live data. Reclaim only its unfinished
		# archive before restarting the original service after an ENOSPC/kill.
		rm -rf "$base/backups/$name" || return 1
	fi
	rm -f "$TXN/pending-snapshot"
}
restore_old() {
	local old previous
	service_stop || return 1
	old="$(field old-current)"; previous="$(field old-previous)"
	[ -z "$old" ] || valid_pointer "$old" || return 1
	[ -z "$previous" ] || valid_pointer "$previous" || return 1
	if [ -f "$TXN/snapshot" ]; then restore_data "$(field snapshot)" || return 1; fi
	pointer current "$old" || return 1
	pointer previous "$previous" || return 1
	if [ "$(field was-running)" = 1 ] && [ -n "$old" ]; then service_start && wait_health || return 1; fi
}
settle() {
	local phase pid start failed name
	[ -n "$TXN" ] && [ -d "$TXN" ] || return 0
	if [ -f "$TXN/child.pid" ]; then
		pid="$(field child.pid)"; start="$(field child.start)"
		case "$pid" in ''|*[!0-9]*) return 1;; esac
		if [ -n "$start" ] && [ "$(field child.boot)" = "$(cat /proc/sys/kernel/random/boot_id)" ] &&
			[ "$start" = "$(awk '{print $22}' "/proc/$pid/stat" 2>/dev/null || true)" ]; then
			CHILD="$pid"; join
		fi
	fi
	phase="$(field phase)"
	/usr/bin/lua "$RUNTIME" cancel "$TXN" || return 1
	cleanup_carriers || return 1
	cleanup_pending_snapshot || return 1
	if [ "$phase" = committed ]; then rm -rf "$TXN"; TXN=''; return; fi
	case "$phase" in
		preparing|ready) ;;
		stopping|activating) restore_old || return 1;;
		*) fail 'Unknown transaction phase; inspection required'; return 1;;
	esac
	# Only this transaction's unreferenced candidate is disposable. Release
	# history, user data and shared runtime cache remain untouched.
	failed="$(cat "$TXN/candidate" 2>/dev/null || true)"
	if [ -n "$failed" ]; then
		case "$failed" in releases/*) name="${failed#releases/}";; *) return 1;; esac
		case "$name" in ''|.*|*[!a-zA-Z0-9._-]*) return 1;; esac
		[ ! -L "$base/$failed" ] || return 1
		if [ "$(readlink "$base/current" 2>/dev/null || true)" != "$failed" ] &&
			[ "$(readlink "$base/previous" 2>/dev/null || true)" != "$failed" ]; then rm -rf "$base/$failed"; fi
	fi
	rm -rf "$TXN"; TXN=''
}
cleanup() {
	rc=$?; trap - EXIT HUP INT TERM
	join
	if [ "$COMMITTED" != 1 ]; then settle || rc=1; fi
	exit "$rc"
}
layout() {
	local directory work
	[ -x "$GNU_TAR" ] || fail 'Install the GNU tar package before Native preparation'
	id dsh >/dev/null 2>&1 && [ "$(id -u dsh)" -gt 0 ] || fail 'Dedicated dsh account missing'
	mkdir -p "$base"
	/usr/bin/lua "$RUNTIME" preflight "$base"
	if [ ! -e "$base/.dsh-native" ]; then printf '1\n' >"$base/.dsh-native"; chmod 600 "$base/.dsh-native"; sync; fi
	for directory in releases data cache log backups; do
		[ ! -L "$base/$directory" ] || fail "Aliased directory: $directory"
		mkdir -p "$base/$directory"
	done
	for directory in releases log backups; do
		[ "$(stat -c %u "$base/$directory")" = 0 ] || fail "Native metadata directory must be root-owned: $directory"
	done
	chmod 755 "$base" "$base/releases"
	chmod 700 "$base/cache" "$base/log" "$base/backups"
	work="$(workspace_dir)"
	mkdir -p "$work"
	owned chown -Rh dsh:dsh "$work"
	chown dsh:dsh "$base/data"
	chmod 700 "$base/data" "$work"
	[ ! -e "$base/.dsh-native" ] || [ "$(cat "$base/.dsh-native")" = 1 ] || fail 'Unknown Native data layout'
}
no_transaction() { [ ! -e "$base/transaction" ] || fail 'Interrupted operation: run recover first'; }
cleanup_carriers() {
	local id state ids
	[ -f "$TXN/carrier-needed" ] || return 0
	ids="$(timeout -k 2 15 docker ps -aq --filter "label=io.istore.dsh.transaction=$TXN")" || return 1
	for id in $ids; do
		case "$id" in ''|*[!a-f0-9]*) return 1;; esac
		state="$(timeout -k 2 15 docker inspect --format '{{.State.Status}}|{{.State.Running}}|{{.State.StartedAt}}' "$id")"
		[ "$state" = 'created|false|0001-01-01T00:00:00Z' ] || { fail 'Unexpected started payload carrier; preserved for inspection'; return 1; }
		timeout -k 2 15 docker rm "$id" >/dev/null || return 1
	done
	rm -f "$TXN/carrier-needed" "$TXN/carrier-id"
}
prepare_oci() {
	local candidate arch image expected actual cid archive_sha archive_bytes unpacked wire docker_root needed
	candidate="$1"
	case "$(uname -m)" in x86_64) arch=amd64;; aarch64) arch=arm64;; *) return 1;; esac
	/usr/bin/lua "$RUNTIME" artifact "$arch" >"$TXN/artifact.json"
	image="$(jsonfilter -i "$TXN/artifact.json" -e '@.reference')"
	expected="$(jsonfilter -i "$TXN/artifact.json" -e '@.config_id')|linux|$arch"
	archive_sha="$(jsonfilter -i "$TXN/artifact.json" -e '@.archive_sha256')"
	archive_bytes="$(jsonfilter -i "$TXN/artifact.json" -e '@.archive_bytes')"
	unpacked="$(jsonfilter -i "$TXN/artifact.json" -e '@.unpacked_bytes')"
	wire="$(jsonfilter -i "$TXN/artifact.json" -e '@.wire_bytes')"
	journal transport oci
	needed=$((wire+2*archive_bytes+unpacked+262144000))
	[ "$(df -kP "$base" | awk 'NR==2{print $4}')" -ge "$((needed/1024))" ] || fail 'Insufficient staging storage for payload'
	local registry stage
	registry="$(get native_registry)"
	if [ -z "$registry" ]; then registry="$(uci -q get dockerd.globals.registry_mirrors 2>/dev/null | cut -d ' ' -f 1)"; fi
	registry="${registry:-https://registry-1.docker.io}"
	stage="$candidate/transport"; mkdir "$stage"; chown dsh:dsh "$stage"; chmod 700 "$stage"
	cp "$TXN/artifact.json" "$stage/artifact.json"; chmod 644 "$stage/artifact.json"
	owned timeout -k 5 900 /usr/bin/lua "$RUNTIME" run "$candidate/runtime.json" "$base/data" "$(workspace_dir)" \
		node --max-old-space-size=192 "$SHARE/registry.cjs" "$stage/artifact.json" "$stage" "$registry" >"$base/log/payload-download.log" 2>&1
	cp "$stage/payload.tar.gz" "$candidate/payload.tar.gz"; rm -rf "$stage"
	chmod 644 "$candidate/payload.tar.gz"
	[ "$(stat -c %s "$candidate/payload.tar.gz")" = "$archive_bytes" ] || fail 'Payload archive size mismatch'
	[ "$(sha256sum "$candidate/payload.tar.gz" | awk '{print $1}')" = "$archive_sha" ] || fail 'Payload archive checksum mismatch'
	owned timeout -k 5 600 /usr/bin/lua "$RUNTIME" run "$candidate/runtime.json" "$base/data" "$(workspace_dir)" \
		node --max-old-space-size=192 "$SHARE/extract.cjs" "$candidate/payload.tar.gz" "$candidate/app" "$arch" "$(cat "$SHARE/package-lock.sha256")" \
		"$archive_sha" "$archive_bytes" "$unpacked" >"$base/log/payload-extract.log" 2>&1
	rm "$candidate/payload.tar.gz"
	cp "$TXN/artifact.json" "$candidate/artifact.json"; chmod 644 "$candidate/artifact.json"
}
install() {
	local mode release candidate source required size
	mode="$1"; base="$(base_dir)"; lock; layout; no_transaction
	source="$(get native_install_source)"; source="${source:-oci}"
	case "$source" in oci|npm-ci) ;; *) fail 'Select Native install source: oci or npm-ci'; return 1;; esac
	if [ "$mode" = install ] && valid_pointer "$(readlink "$base/current" 2>/dev/null || true)"; then echo already-installed; return; fi
	size="$(data_kib)" || return 1
	required=$((4194304+2*size))
	[ "$(free_kib)" -ge "$required" ] || fail 'Native installation requires 4 GiB free plus two copies of user data for backup/restoration'
	mkdir "$base/transaction"; TXN="$base/transaction"; chmod 700 "$TXN"
	journal workspace-path "$(workspace_dir)"
	release="$(date +%Y%m%d%H%M%S)-$$"; candidate="$base/releases/$release"
	journal phase preparing
	journal old-current "$(readlink "$base/current" 2>/dev/null || true)"
	journal old-previous "$(readlink "$base/previous" 2>/dev/null || true)"
	if running; then journal was-running 1; else journal was-running 0; fi
	journal candidate "releases/$release"
	trap cleanup EXIT; trap 'exit 129' HUP; trap 'exit 130' INT; trap 'exit 143' TERM
	mkdir "$candidate"; chmod 755 "$candidate"
	owned /usr/bin/lua "$RUNTIME" ensure "$TXN" "$candidate" >"$base/log/runtime-prepare.log" 2>&1
	/usr/bin/lua "$RUNTIME" child-launch "$candidate/runtime.json"
	[ "$(sha256sum "$SHARE/package-lock.json" | awk '{print $1}')" = "$(cat "$SHARE/package-lock.sha256")" ] || fail 'Dependency lock checksum mismatch'
	mkdir "$candidate/app"; chown dsh:dsh "$candidate/app"
	if [ "$source" = oci ]; then
		prepare_oci "$candidate"
	else
		cp "$SHARE/package.json" "$SHARE/package-lock.json" "$candidate/app/"
		chown dsh:dsh "$candidate/app/package.json" "$candidate/app/package-lock.json"
		chmod 644 "$candidate/app/package.json" "$candidate/app/package-lock.json"
		mkdir -p "$base/cache/npm"; chown dsh:dsh "$base/cache/npm"
		chmod 755 "$base/cache"
		owned /usr/bin/lua "$RUNTIME" run "$candidate/runtime.json" "$base/data" "$(workspace_dir)" \
			--shell -c 'cd "$1"; exec npm ci --cache "$2" --omit=dev --ignore-scripts --no-audit --no-fund' install "$candidate/app" "$base/cache/npm" >"$base/log/dependencies.log" 2>&1
	fi
	chown -R root:root "$candidate/app"; chmod -R a+rX,go-w "$candidate/app"
	# Both capability probes and the official Web run with entirely fresh data.
	mkdir -p "$candidate/smoke/home" "$candidate/smoke/workspace"
	chmod 755 "$candidate/smoke"
	chown dsh:dsh "$candidate/smoke/home" "$candidate/smoke/workspace"
	chmod 700 "$candidate/smoke/home" "$candidate/smoke/workspace"
	owned /usr/bin/lua "$RUNTIME" run "$candidate/runtime.json" "$candidate/smoke/home" "$candidate/smoke/workspace" \
		node "$SHARE/smoke.cjs" "$candidate/app" >"$base/log/candidate-health.log" 2>&1
	rm -rf "$candidate/smoke"
	printf '{"schema_version":1,"dsh":"0.2.2-rc.5","verified":true,"source":"%s","lock_sha256":"%s"}\n' "$source" "$(cat "$SHARE/package-lock.sha256")" >"$candidate/receipt.json"
	journal phase ready
	journal phase stopping
	service_stop
	snapshot "before-$release"
	journal phase activating
	pointer previous "$(field old-current)"
	pointer current "releases/$release"
	service_start; wait_health
	journal phase committed
	COMMITTED=1
	if [ "$(field was-running)" != 1 ] && [ "$(get native_enabled)" != 1 ]; then service_stop; fi
	rm -rf "$TXN"; TXN=''
	echo "Native $mode completed: $release"
}
rollback() {
	local previous current name backup required current_size target_size
	base="$(base_dir)"; lock; no_transaction
	previous="$(readlink "$base/previous" 2>/dev/null || true)"; valid_pointer "$previous" || fail 'No previous release'
	current="$(readlink "$base/current")"; name="before-${current#releases/}"
	[ "$(cat "$base/backups/$name/release")" = "$previous" ] || fail 'Previous release has no matching data snapshot'
	current_size="$(data_kib)" || return 1
	target_size="$(snapshot_kib "$name")" || return 1
	required=$((current_size+target_size+262144))
	[ "$(free_kib)" -ge "$required" ] || fail 'Insufficient space for rollback backup and restoration'
	mkdir "$base/transaction"; TXN="$base/transaction"; chmod 700 "$TXN"
	journal workspace-path "$(workspace_dir)"
	journal phase preparing; journal old-current "$current"; journal old-previous "$previous"
	if running; then journal was-running 1; else journal was-running 0; fi
	trap cleanup EXIT; trap 'exit 143' HUP INT TERM
	journal phase stopping; service_stop
	backup="rollback-$(date +%s)-$$"; snapshot "$backup"
	journal phase activating; restore_data "$name"; pointer current "$previous"; pointer previous "$current"
	service_start; wait_health
	journal phase committed; COMMITTED=1
	[ "$(field was-running)" = 1 ] || service_stop
	rm -rf "$TXN"; TXN=''; echo rolled-back-with-data
}
action="${1:-}"
case "$action" in
	install|upgrade) install "$action";;
	rollback) rollback;;
	recover) base="$(base_dir)"; lock; [ -d "$base/transaction" ] || { echo no-interrupted-operation; exit 0; }; TXN="$base/transaction"; settle; echo recovered;;
	start) base="$(base_dir)"; lock; no_transaction; valid_pointer "$(readlink "$base/current")"; service_start; wait_health;;
	stop) lock; service_stop;;
	restart) base="$(base_dir)"; lock; no_transaction; service_stop; service_start; wait_health;;
	health) health;;
	status) base="$(base_dir)"; if health; then echo running; elif running; then echo degraded; elif [ -L "$base/current" ]; then echo stopped; else echo uninstalled; fi;;
	rm|remove) base="$(base_dir)"; lock; no_transaction; service_stop; pointer current ''; pointer previous ''; echo removed-user-data-and-runtime-preserved;;
	*) echo "usage: $0 install|upgrade|rollback|recover|start|stop|restart|health|status|remove" >&2; exit 2;;
esac
