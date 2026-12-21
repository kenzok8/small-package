#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-only
# geo-cron.sh enable|disable
# Manage the LuCI geo auto-update crontab entry and disable honk-core's
# built-in geodata auto-update in /etc/honk/config.dae when enabled so both
# schedulers never race.

ACTION="$1"
case "$ACTION" in
	enable|disable) ;;
	*) echo "usage: $0 enable|disable" >&2; exit 64 ;;
esac

CRONTAB="/etc/crontabs/root"
TAG="# luci-app-honk geo-update"
SCRIPT="/usr/share/luci-app-honk/update-geo.sh"
CONFIG="/etc/honk/config.dae"
CORE="/usr/bin/honk-core"

clean() {
	[ -f "$CRONTAB" ] || return 0
	grep -vF -e "$TAG" -e "$SCRIPT" "$CRONTAB" > "$CRONTAB.tmp" 2>/dev/null || :
	mv -f "$CRONTAB.tmp" "$CRONTAB"
}

# Ensure honk-core's built-in geodata auto-update is disabled so LuCI cron is the
# single scheduler (also overrides existing Doona settings in honk.db on reload).
disable_core_auto_update() (
	. /usr/share/honk/lock.sh
	# Another configuration operation may be rewriting the file.
	tries=0
	until honk_lock_acquire; do
		tries=$((tries + 1))
		[ "$tries" -lt 10 ] || exit 0
		sleep 1
	done
	trap 'honk_lock_release >/dev/null 2>&1' 0
	[ -f "$CONFIG" ] && [ ! -L "$CONFIG" ] || return 0
	# Respect an existing assets {} block if the user already wrote one.
	grep -Eq '^[[:space:]]*assets[[:space:]]*\{' "$CONFIG" && return 0
	tmp="/etc/honk/.config.geo-cron.$$.dae"
	rm -f "$tmp" 2>/dev/null || :
	{
		cat "$CONFIG"
		printf '\nassets {\n    geodata {\n        auto_update: false\n    }\n}\n'
	} > "$tmp" || { rm -f "$tmp"; return 0; }
	chmod 0600 "$tmp" 2>/dev/null || :
	if [ -x "$CORE" ] && ! "$CORE" config validate --config "$tmp" >/dev/null 2>&1; then
		rm -f "$tmp"
		return 0
	fi
	mv -f "$tmp" "$CONFIG" || { rm -f "$tmp"; return 0; }
	honk_lock_release >/dev/null 2>&1
	# assets.geodata is synced into honk.db at startup (not reload), so restart
	# once in the background when we first add the block to an existing config.
	if /bin/pidof honk-core >/dev/null 2>&1 && [ -x /etc/init.d/honk ]; then
		( /etc/init.d/honk restart >/dev/null 2>&1 || true ) </dev/null >/dev/null 2>&1 &
	fi
)

clean

if [ "$ACTION" = "enable" ]; then
	case "$(uci -q get honk.main.geo_auto_freq)" in
		weekly) sched="17 4 * * 0" ;;   # Sunday 04:17
		*)      sched="17 4 * * *" ;;    # every day 04:17
	esac
	mkdir -p /etc/crontabs
	{
		echo "$TAG"
		echo "$sched $SCRIPT geoip; $SCRIPT geosite"
	} >> "$CRONTAB"
	/etc/init.d/cron enable >/dev/null 2>&1
	disable_core_auto_update
fi

/etc/init.d/cron restart >/dev/null 2>&1
exit 0
