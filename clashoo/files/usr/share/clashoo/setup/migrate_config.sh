#!/bin/sh

set -f

add_group() {
	local dns="$1" proxy="$2" list_key="${3:-}" section value

	section="$(uci -q add clashoo lan_acl)" || return 1
	uci -q set clashoo."$section".enabled='1'
	uci -q set clashoo."$section".dns="$dns"
	uci -q set clashoo."$section".proxy="$proxy"
	if [ -n "$list_key" ]; then
		for value in $(uci -q get clashoo.config."$list_key" 2>/dev/null); do
			uci -q add_list clashoo."$section".ip="$value"
		done
	fi
}

migrate_lan_acl() {
	[ "$(uci -q get clashoo.config.acl_migrated 2>/dev/null)" = "1" ] && return 0
	if ! uci -q show clashoo 2>/dev/null | grep -q '=lan_acl$'; then
		case "$(uci -q get clashoo.config.access_control 2>/dev/null)" in
			1)
				add_group 1 1 proxy_lan_ips && add_group 0 0 || return 1
				;;
			2)
				add_group 0 0 reject_lan_ips && add_group 1 1 || return 1
				;;
		esac
	fi
	uci -q set clashoo.config.acl_migrated='1'
	uci -q commit clashoo
}

migrate_fake_ip_filter() {
	local filters filter has_legacy=0 added_lan=0 added_local=0

	[ "$(uci -q get clashoo.config.fake_ip_filter_migrated 2>/dev/null)" = "1" ] && return 0
	filters="$(uci -q get clashoo.config.fake_ip_filter 2>/dev/null)"
	for filter in $filters; do
		[ "$filter" = "*.lan" ] && has_legacy=1
	done

	if [ "$has_legacy" = "1" ]; then
		uci -q delete clashoo.config.fake_ip_filter
		for filter in $filters; do
			case "$filter" in
				'*.lan'|'+.lan')
					[ "$added_lan" = "0" ] || continue
					filter='+.lan'
					added_lan=1
					;;
				'+.local')
					[ "$added_local" = "0" ] || continue
					added_local=1
					;;
			esac
			uci -q add_list clashoo.config.fake_ip_filter="$filter"
		done
		[ "$added_local" = "1" ] || uci -q add_list clashoo.config.fake_ip_filter='+.local'
	fi

	uci -q set clashoo.config.fake_ip_filter_migrated='1'
	uci -q commit clashoo
}

migrate_lan_acl
migrate_fake_ip_filter
