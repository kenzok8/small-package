#!/bin/sh
# Background apk/opkg update for the Updates view. Returns at once; throttled.

LOCK=/tmp/luci-app-daede.idx.lock
STATUS=/tmp/luci-app-daede.idx.status
LOG=/tmp/luci-app-daede.idx.log

write_status() {
	printf '%s\n' "$1" > "${STATUS}.$$" && mv "${STATUS}.$$" "$STATUS"
}

if [ -f "$LOCK" ] && [ -f "$STATUS" ]; then
	mtime=$(date -r "$LOCK" +%s 2>/dev/null || echo 0)
	[ "$(( $(date +%s) - mtime ))" -lt 90 ] && exit 0
fi
: > "$LOCK"
write_status running

# Run "$@" with a hard deadline: a single stalled mirror would otherwise hold
# the apk/opkg lock indefinitely. TERM after 60s, KILL 5s later.
run_limited() {
	# Lock fds stay with this shell only: opkg spawns fetch helpers that can
	# outlive a killed parent and would otherwise keep the locks held.
	"$@" >"$LOG" 2>&1 </dev/null 8>&- 9>&- &
	pid=$!
	# Same for the watchdog's sleep.
	( sleep 60; kill -TERM "$pid" 2>/dev/null; sleep 5; kill -KILL "$pid" 2>/dev/null ) \
		>/dev/null 2>&1 </dev/null 8>&- 9>&- &
	wd=$!
	wait "$pid"
	rc=$?
	kill "$wd" 2>/dev/null
	case "$rc" in
		137|143) echo "timed out after 60s; killed" >>"$LOG" ;;
	esac
	return "$rc"
}

(
	flock -n 9 || exit 0
	umask 077
	if command -v apk >/dev/null 2>&1; then
		pm=apk
	elif command -v opkg >/dev/null 2>&1; then
		pm=opkg
	fi
	if [ -n "${pm:-}" ]; then
		# Shared with update-pkg.sh (name predates opkg support) so a refresh
		# never races an upgrade for the package manager's own lock.
		exec 8>/tmp/luci-app-daede.apk.lock
		flock 8
		run_limited "$pm" update
		rc=$?
		exec 8>&-
	else
		printf '%s\n' 'No supported package manager' > "$LOG"
		rc=127
	fi
	# "failed" can be partial (one bad third-party feed); the view still
	# trusts any version that made it into the index.
	if [ "$rc" -eq 0 ]; then
		write_status success
	else
		write_status failed
	fi
) 9>/tmp/luci-app-daede.idx.run.lock >/dev/null 2>&1 </dev/null &

exit 0
