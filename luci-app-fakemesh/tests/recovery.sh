#!/bin/sh
# Run on OpenWrt with sh recovery.sh [path-to-fakemesh]. No live interface changes.
set -e
. /lib/functions.sh
. /lib/functions/network.sh

source_file=${1:-/usr/sbin/fakemesh}
test_dir=$(mktemp -d /tmp/fakemesh-recovery.XXXXXX)
trap 'rm -rf "$test_dir"' EXIT
trap 'exit 1' HUP INT TERM
mkdir "$test_dir/test-br"
setting="$test_dir/test-br/promote_secondaries"

# Keep the OpenWrt network helpers and list matching, redirect only the sysctl.
eval "$(sed -n '/^release_conflicting_lan()/,/^)/p' "$source_file" |
	sed "s|/proc/sys/net/ipv4/conf/|$test_dir/|g")"

uci() {
	[ "$*" = '-q get network.lan.auto' ] || exit 1
	echo "$auto"
}

ubus() {
	case "$*" in
	'call network.interface dump')
		cat <<EOF
{"interface":[
 {"interface":"lan","l3_device":"test-br","ipv4-address":[
  {"address":"192.168.15.1"},{"address":"192.168.16.1"}]},
 {"interface":"meshx0","route":[{"target":"0.0.0.0","nexthop":"192.168.16.1"}]}
]}
EOF
		;;
	'call network.interface.lan down')
		cat "$setting" >> "$test_dir/down"
		return "$down_status"
		;;
	*) exit 1 ;;
	esac
}

expect_no_down() {
	if release_conflicting_lan "$1"; then exit 1; fi
	[ ! -e "$test_dir/down" ] && [ "$(cat "$setting")" = 0 ] || exit 1
}

network_flush_cache
network_get_gateway gateway meshx0
echo 0 > "$setting"
down_status=0
role=agent
auto=0
expect_no_down ''
expect_no_down 192.168.16.10
expect_no_down 192.168.16.125
role=controller
expect_no_down "$gateway"
role=agent
auto=1
expect_no_down "$gateway"

auto=0
release_conflicting_lan "$gateway"
[ "$(cat "$test_dir/down")" = 1 ]
[ "$(cat "$setting")" = 0 ]
role=wap
down_status=1
if release_conflicting_lan "$gateway"; then exit 1; fi
[ "$(cat "$setting")" = 0 ]
down_status=0
echo 1 > "$setting"
release_conflicting_lan "$gateway"
[ "$(cat "$setting")" = 1 ]
[ "$(cat "$test_dir/down")" = "$(printf '1\n1\n1')" ]
echo 'Recovery checks passed: LAN aliases, gateway matching, role, LAN auto, secondary address promotion and rollback.'
