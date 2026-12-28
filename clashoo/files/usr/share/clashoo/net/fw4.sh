#!/bin/sh

set -eu

NFT_DIR="/var/run/clash"
NFT_TABLE="clashoo"
NFT_RULES="${NFT_DIR}/clashoo.nft"
SYN_RULES="${NFT_DIR}/fw4_syn_flood.nft"
# Legacy include files cleaned up on upgrade/apply
SETS_RULES="${NFT_DIR}/fw4_sets.nft"
DSTNAT_RULES="${NFT_DIR}/fw4_dstnat.nft"
MANGLE_RULES="${NFT_DIR}/fw4_mangle.nft"
OUTPUT_RULES="${NFT_DIR}/fw4_output.nft"
BUILTIN_NFT_DIR="/usr/share/clashoo/nftables"
GEOIP_CN_NFT="${BUILTIN_NFT_DIR}/geoip_cn.nft"
GEOIP6_CN_NFT="${BUILTIN_NFT_DIR}/geoip6_cn.nft"
LEGACY_LOCAL_OUTPUT_TABLE="clashoo_local"
LEGACY_QUIC_BLOCK_TABLE="clashoo_quic"

# PROXY_FWMARK: inbound TPROXY mark -> ip rule -> table PROXY_ROUTE_TABLE -> lo.
# CORE_ROUTING_MARK: core outbound SO_MARK (= routing-mark 6666).
# ACL_BYPASS_FWMARK: TUN bypass mark -> ip rule pref 8998 -> lookup main (skips utun).
# CT_BYPASS_MARK: conntrack fast-path mark cached on packet #1 for O(1) subsequent packets.
PROXY_FWMARK="0x162"
PROXY_ROUTE_TABLE="0x162"
CORE_ROUTING_MARK="0x1a0a"
ACL_BYPASS_FWMARK="0x163"
CT_BYPASS_MARK="0x164"
SINGBOX_BYPASS_FWMARK="0x2024"
TPROXY_SOURCE_PREF="996"
TPROXY_PREF="997"
ACL_BYPASS_PREF="8998"
DNSMASQ_BYPASS_PREF="8999"

uci_get() {
	uci -q get "$1" 2>/dev/null || true
}

uci_list() {
	local key="$1"
	uci -q show "$key" 2>/dev/null | sed -n "s/^${key}=//p" | sed "s/'//g"
}

bool_enabled() {
	case "$1" in
		1|true|TRUE|yes|on) return 0 ;;
		*) return 1 ;;
	esac
}

acl_bool() {
	[ -n "$1" ] || return 0
	bool_enabled "$1"
}

# busybox 升级会盖掉 /sbin/ip，直接用 ip-full 本体
ip() {
	if [ -x /usr/libexec/ip-full ]; then
		/usr/libexec/ip-full "$@"
	else
		command ip "$@"
	fi
}

# 必需的策略路由：失败写系统日志，不中断启动
ip_must() {
	local err
	err="$(ip "$@" 2>&1 >/dev/null)" && return 0
	case "$err" in *"File exists"*) return 0 ;; esac
	logger -t clashoo -p daemon.err "ip $* failed: $(printf '%s' "$err" | head -n 1)" 2>/dev/null || true
}

tun_available() {
	ip tuntap add mode tun name cotuntest >/dev/null 2>&1 || return 1
	ip link del cotuntest >/dev/null 2>&1 || true
	return 0
}

config_redir_port() {
	local port
	port="$(uci_get clashoo.config.redir_port)"
	printf '%s\n' "${port:-7891}"
}

config_tproxy_port() {
	local port
	port="$(uci_get clashoo.config.tproxy_port)"
	if [ -n "$port" ]; then
		printf '%s\n' "$port"
	else
		config_redir_port
	fi
}

config_tcp_mode() {
	local v
	v="$(uci_get clashoo.config.tcp_mode)"
	printf '%s\n' "${v:-redirect}"
}

config_udp_mode() {
	local v
	v="$(uci_get clashoo.config.udp_mode)"
	[ -n "$v" ] && printf '%s\n' "$v" || config_tcp_mode
}

config_access_control() {
	[ "$(uci_get clashoo.config.acl_migrated)" = "1" ] && {
		printf '0\n'
		return
	}
	uci_get clashoo.config.access_control
}

acl_sections() {
	uci -q show clashoo 2>/dev/null | sed -n 's/^clashoo\.\([^.=]*\)=lan_acl$/\1/p'
}

acl_list() {
	uci_get "$1"
}

acl_sections_catchall_last() {
	local section
	for section in $(acl_sections); do
		[ -z "$(acl_list "clashoo.${section}.ip")$(acl_list "clashoo.${section}.ip6")$(acl_list "clashoo.${section}.mac")" ] || printf '%s\n' "$section"
	done
	for section in $(acl_sections); do
		[ -n "$(acl_list "clashoo.${section}.ip")$(acl_list "clashoo.${section}.ip6")$(acl_list "clashoo.${section}.mac")" ] || printf '%s\n' "$section"
	done
}

grouped_acl_enabled() {
	local section
	[ "$(uci_get clashoo.config.acl_migrated)" = "1" ] || return 1
	for section in $(acl_sections); do
		[ "$(uci_get "clashoo.${section}.enabled")" != "0" ] && return 0
	done
	return 1
}

acl_has_catchall() {
	local section
	for section in $(acl_sections); do
		[ "$(uci_get "clashoo.${section}.enabled")" != "0" ] || continue
		[ -z "$(acl_list "clashoo.${section}.ip")$(acl_list "clashoo.${section}.ip6")$(acl_list "clashoo.${section}.mac")" ] && return 0
	done
	return 1
}

lan_acl_enabled() {
	grouped_acl_enabled && return 0
	case "$(config_access_control)" in
		1|2) return 0 ;;
	esac
	return 1
}

config_enable_dns() {
	local v
	v="$(uci_get clashoo.config.enable_dns)"
	[ -n "$v" ] && printf '%s\n' "$v" || printf '1\n'
}

config_dns_direct_hijack() {
	local v
	v="$(uci_get clashoo.config.dns_direct_hijack)"
	# Absent on upgraded configs: keep the old dnsmasq path; fresh installs ship '1'.
	printf '%s\n' "${v:-0}"
}

config_dns_port() {
	local port="" listen=""
	if [ "$(uci_get clashoo.config.core_type)" != "singbox" ]; then
		if [ -r /var/run/clashoo/config.json ]; then
			if command -v ucode >/dev/null 2>&1; then
				listen="$(ucode -e 'import { readfile } from "fs"; let d = json(readfile(ARGV[0]) || "{}") || {}; print((d.dns && d.dns.listen) || "");' /var/run/clashoo/config.json 2>/dev/null || true)"
			elif command -v jsonfilter >/dev/null 2>&1; then
				listen="$(jsonfilter -i /var/run/clashoo/config.json -e '@.dns.listen' 2>/dev/null || true)"
			fi
			port="${listen##*:}"
		fi
		[ -n "$port" ] || port="$(sed -n 's/^[[:space:]]*listen:.*:[[:space:]]*['"'"'"]*\([0-9]\{1,\}\)['"'"'"]*[[:space:]]*$/\1/p' /etc/clashoo/config.yaml 2>/dev/null | head -n1)"
	fi
	[ -n "$port" ] || port="$(uci_get clashoo.config.listen_port)"
	printf '%s' "$port" | grep -Eq '^[0-9]+$' || port=1053
	printf '%s\n' "$port"
}

lan_dns_split_enabled() {
	bool_enabled "$(config_enable_dns)" || return 1
	bool_enabled "$(config_ipv4_dns_hijack)" || bool_enabled "$(config_ipv6_dns_hijack)" || return 1
	if bool_enabled "$(config_dns_direct_hijack)"; then
		return 0
	fi
	lan_acl_enabled
}

tun_active_for() {
	[ "$1" = "tun" ] || [ "$2" = "tun" ]
}

config_ipv4_dns_hijack() {
	local v
	v="$(uci_get clashoo.config.ipv4_dns_hijack)"
	printf '%s\n' "${v:-1}"
}

config_ipv6_dns_hijack() {
	local v
	v="$(uci_get clashoo.config.ipv6_dns_hijack)"
	printf '%s\n' "${v:-1}"
}

config_ipv4_proxy() {
	local v
	v="$(uci_get clashoo.config.ipv4_proxy)"
	printf '%s\n' "${v:-1}"
}

config_ipv6_proxy() {
	uci_get clashoo.config.ipv6_proxy
}

singbox_tun_active() {
	[ "$(uci_get clashoo.config.core_type)" = "singbox" ] || return 1
	[ "$1" = "tun" ] || [ "$2" = "tun" ]
}

config_bypass_china() {
	local v
	v="$(uci_get clashoo.config.bypass_china)"
	printf '%s\n' "${v:-1}"
}

config_bypass_china_ipv6() {
	local value
	value="$(uci_get clashoo.config.bypass_china_ipv6)"
	if [ -n "$value" ]; then
		printf '%s\n' "$value"
	else
		config_bypass_china
	fi
}

config_block_quic() {
	uci_get clashoo.config.block_quic
}

config_dns_leak_protect() {
	local v
	v="$(uci_get clashoo.config.dns_leak_protect)"
	printf '%s\n' "${v:-1}"
}

config_enhanced_mode() {
	local v
	v="$(uci_get clashoo.config.enhanced_mode)"
	printf '%s\n' "${v:-fake-ip}"
}

config_bypass_port_mode() {
	local v
	v="$(uci_get clashoo.config.bypass_port_mode)"
	printf '%s\n' "${v:-all}"
}

config_bypass_port_custom() {
	uci_get clashoo.config.bypass_port_custom
}

config_legacy_bypass_port() {
	uci_list clashoo.config.bypass_port
}

config_proxy_tcp_dport() {
	local mode custom legacy value
	mode="$(config_bypass_port_mode)"
	custom="$(config_bypass_port_custom)"
	legacy="$(uci_get clashoo.config.proxy_tcp_dport)"
	[ -z "$legacy" ] && legacy="$(config_legacy_bypass_port)"

	case "$mode" in
		all)
			printf '%s\n' ''
			;;
		common)
			printf '%s\n' '22,53,80,443,8080,8443'
			;;
		custom)
			value="$custom"
			[ -z "$value" ] && value="$legacy"
			printf '%s\n' "$value"
			;;
		*)
			printf '%s\n' "$legacy"
			;;
	esac
}

config_proxy_udp_dport() {
	local mode custom legacy value
	mode="$(config_bypass_port_mode)"
	custom="$(config_bypass_port_custom)"
	legacy="$(uci_get clashoo.config.proxy_udp_dport)"
	[ -z "$legacy" ] && legacy="$(config_legacy_bypass_port)"

	case "$mode" in
		all)
			printf '%s\n' ''
			;;
		common)
			printf '%s\n' '22,53,80,443,8080,8443'
			;;
		custom)
			value="$custom"
			[ -z "$value" ] && value="$legacy"
			printf '%s\n' "$value"
			;;
		*)
			printf '%s\n' "$legacy"
			;;
	esac
}

config_bypass_dscp() {
	uci_list clashoo.config.bypass_dscp
}

config_bypass_fwmark() {
	uci_list clashoo.config.bypass_fwmark
}

config_fake_ip_range() {
	local value
	value="$(uci_get clashoo.config.fake_ip_range)"
	[ -n "$value" ] || value="198.18.0.1/16"
	# Normalize host bit for nft prefix match (e.g. 198.18.0.1/16 -> 198.18.0.0/16)
	case "$value" in
		198.18.0.1/16) value="198.18.0.0/16" ;;
		198.18.0.1/15) value="198.18.0.0/15" ;;
	esac
	printf '%s\n' "$value"
}

config_fake_ip_range6() {
	local value
	value="$(uci_get clashoo.config.fake_ip_range6)"
	[ -n "$value" ] || value="fc00::/18"
	[ "$(config_enhanced_mode)" = "redir-host" ] && return 0
	bool_enabled "$(uci_get clashoo.config.enable_ipv6)" || return 0
	bool_enabled "$(config_ipv6_proxy)" || return 0
	printf '%s\n' "$value"
}

render_ip_elements() {
	local list="$1"
	local first=1 entry
	for entry in $list; do
		if [ "$first" -eq 0 ]; then
			printf ', '
		fi
		printf '%s' "$entry"
		first=0
	done
}

render_token_elements() {
	printf '%s\n' "$1" | tr ',\t' '  ' | awk '
		BEGIN { first = 1 }
		{
			for (i = 1; i <= NF; i++) {
				if ($i == "") continue
				if (!first) printf ", "
				printf "%s", $i
				first = 0
			}
		}'
}

detect_coexist_fwmarks() {
	local marks=""
	[ -x /etc/init.d/passwall ]  && marks="$marks 0x1"
	[ -x /etc/init.d/passwall2 ] && marks="$marks 0xff"
	if [ -x /etc/init.d/nikki ]; then
		local nm
		nm="$(uci -q get nikki.routing.tproxy_fw_mark) $(uci -q get nikki.routing.tun_fw_mark)"
		[ -z "$(echo "$nm" | tr -d ' ')" ] && nm="0x80 0x81"
		marks="$marks $nm"
	fi
	printf '%s\n' "$marks"
}

merge_fwmark_tokens() {
	local coexist
	coexist="$(detect_coexist_fwmarks)"
	printf '%s %s %s %s %s\n' "$1" "$PROXY_FWMARK" "$CORE_ROUTING_MARK" "$ACL_BYPASS_FWMARK" "$coexist" | tr ',\t' '  ' | awk '
		BEGIN { first = 1 }
		{
			for (i = 1; i <= NF; i++) {
				if ($i == "" || seen[$i]++) continue
				if (!first) printf ", "
				printf "%s", $i
				first = 0
			}
		}'
}

render_port_match() {
	local proto="$1"
	local ports="$2"
	local port_elements
	port_elements="$(render_token_elements "$ports")"
	if [ -n "$port_elements" ]; then
		printf 'meta l4proto %s %s dport { %s }' "$proto" "$proto" "$port_elements"
	else
		printf 'meta l4proto %s' "$proto"
	fi
}

# Remove any legacy fw4 UCI includes from earlier Clashoo versions so fw4 stays clean.
cleanup_legacy_fw4_includes() {
	local dirty=0 name
	for name in clash_fw4_sets clash_fw4_dstnat clash_fw4_output clash_fw4_mangle clash_fw4_forward; do
		if uci -q get "firewall.${name}" >/dev/null 2>&1; then
			uci -q delete "firewall.${name}" >/dev/null 2>&1 || true
			dirty=1
		fi
	done
	rm -f "$SETS_RULES" "$DSTNAT_RULES" "$OUTPUT_RULES" "$MANGLE_RULES"
	nft delete table ip "${LEGACY_LOCAL_OUTPUT_TABLE}" >/dev/null 2>&1 || true
	nft delete table inet "${LEGACY_QUIC_BLOCK_TABLE}" >/dev/null 2>&1 || true
	if [ "$dirty" -eq 1 ]; then
		uci -q commit firewall >/dev/null 2>&1 || true
		/etc/init.d/firewall reload >/dev/null 2>&1 || true
	fi
}

render_nft_set_optimized() {
	local file_path="$1"
	local set_name="$2"
	local set_type="$3"
	if [ -s "$file_path" ]; then
		# Inject policy performance for optimal kernel lookup tables (rbtree/pipapo).
		awk '
			/flags interval;/ {
				print
				if (!seen_policy) {
					print "\tpolicy performance;"
					seen_policy = 1
				}
				next
			}
			/policy / { seen_policy = 1 }
			{ print }
		' "$file_path"
		printf '\n'
	else
		printf '\tset %s {\n\t\ttype %s;\n\t\tflags interval;\n\t\tpolicy performance;\n\t}\n\n' "$set_name" "$set_type"
	fi
}

render_acl_dns_rules() {
	local redirect_port="$1" sb_tun="$2" section ipv4 ipv6 mac ipv4_elements ipv6_elements mac_elements action
	for section in $(acl_sections_catchall_last); do
		[ "$(uci_get "clashoo.${section}.enabled")" != "0" ] || continue
		if acl_bool "$(uci_get "clashoo.${section}.dns")"; then
			action="counter redirect to :${redirect_port}"
		elif [ "$sb_tun" = "1" ]; then
			action="meta mark set ${SINGBOX_BYPASS_FWMARK} ct mark set meta mark counter return"
		else
			action="counter return"
		fi
		ipv4="$(acl_list "clashoo.${section}.ip")"
		ipv6="$(acl_list "clashoo.${section}.ip6")"
		mac="$(acl_list "clashoo.${section}.mac")"
		ipv4_elements="$(render_ip_elements "$ipv4")"
		ipv6_elements="$(render_ip_elements "$ipv6")"
		mac_elements="$(render_ip_elements "$mac")"

		if [ -z "$ipv4_elements$ipv6_elements$mac_elements" ]; then
			bool_enabled "$(config_ipv4_dns_hijack)" && printf '\t\tmeta nfproto ipv4 meta l4proto { tcp, udp } th dport 53 %s\n' "$action"
			bool_enabled "$(config_ipv6_dns_hijack)" && printf '\t\tmeta nfproto ipv6 meta l4proto { tcp, udp } th dport 53 %s\n' "$action"
			continue
		fi
		if [ -n "$ipv4_elements" ] && bool_enabled "$(config_ipv4_dns_hijack)"; then
			printf '\t\tmeta nfproto ipv4 ip saddr { %s } meta l4proto { tcp, udp } th dport 53 %s\n' "$ipv4_elements" "$action"
		fi
		if [ -n "$ipv6_elements" ] && bool_enabled "$(config_ipv6_dns_hijack)"; then
			printf '\t\tmeta nfproto ipv6 ip6 saddr { %s } meta l4proto { tcp, udp } th dport 53 %s\n' "$ipv6_elements" "$action"
		fi
		if [ -n "$mac_elements" ]; then
			bool_enabled "$(config_ipv4_dns_hijack)" && printf '\t\tmeta nfproto ipv4 ether saddr { %s } meta l4proto { tcp, udp } th dport 53 %s\n' "$mac_elements" "$action"
			bool_enabled "$(config_ipv6_dns_hijack)" && printf '\t\tmeta nfproto ipv6 ether saddr { %s } meta l4proto { tcp, udp } th dport 53 %s\n' "$mac_elements" "$action"
		fi
	done
	return 0
}

render_acl_proxy_rules() {
	local mode="$1" proto="$2" port_match="$3" target_port="$4" sb_tun="$5" bypass_mark="$6"
	local section ipv4 ipv6 mac ipv4_elements ipv6_elements mac_elements enabled action4 action6

	for section in $(acl_sections_catchall_last); do
		[ "$(uci_get "clashoo.${section}.enabled")" != "0" ] || continue
		enabled="$(uci_get "clashoo.${section}.proxy")"
		case "$mode" in
			redirect)
				if acl_bool "$enabled"; then
					if [ "$sb_tun" = "1" ]; then
						action4="${port_match} ct mark set ${SINGBOX_BYPASS_FWMARK} counter redirect to :${target_port}"
					else
						action4="${port_match} counter redirect to :${target_port}"
					fi
					action6="$action4"
				elif [ "$sb_tun" = "1" ]; then
					action4="meta l4proto ${proto} meta mark set ${SINGBOX_BYPASS_FWMARK} ct mark set meta mark counter return"
					action6="$action4"
				else
					action4="meta l4proto ${proto} ct mark set ${CT_BYPASS_MARK} counter return"
					action6="$action4"
				fi
				;;
			tproxy)
				if acl_bool "$enabled"; then
					if [ "$sb_tun" = "1" ]; then
						action4="${port_match} ct mark set ${SINGBOX_BYPASS_FWMARK} tproxy ip to :${target_port} meta mark set ${PROXY_FWMARK} counter accept"
						action6="${port_match} ct mark set ${SINGBOX_BYPASS_FWMARK} tproxy ip6 to :${target_port} meta mark set ${PROXY_FWMARK} counter accept"
					else
						action4="${port_match} tproxy ip to :${target_port} meta mark set ${PROXY_FWMARK} counter accept"
						action6="${port_match} tproxy ip6 to :${target_port} meta mark set ${PROXY_FWMARK} counter accept"
					fi
				elif [ "$sb_tun" = "1" ]; then
					action4="meta l4proto ${proto} meta mark set ${SINGBOX_BYPASS_FWMARK} ct mark set meta mark counter return"
					action6="$action4"
				else
					action4="meta l4proto ${proto} ct mark set ${CT_BYPASS_MARK} counter return"
					action6="$action4"
				fi
				;;
			tun)
				if acl_bool "$enabled"; then
					action4="meta l4proto ${proto} counter return"
				else
					action4="meta l4proto ${proto} meta mark set ${bypass_mark} ct mark set ${bypass_mark} counter accept"
				fi
				action6="$action4"
				;;
		esac

		ipv4="$(acl_list "clashoo.${section}.ip")"
		ipv6="$(acl_list "clashoo.${section}.ip6")"
		mac="$(acl_list "clashoo.${section}.mac")"
		ipv4_elements="$(render_ip_elements "$ipv4")"
		ipv6_elements="$(render_ip_elements "$ipv6")"
		mac_elements="$(render_ip_elements "$mac")"

		if [ -z "$ipv4_elements$ipv6_elements$mac_elements" ]; then
			bool_enabled "$(config_ipv4_proxy)" && printf '\t\tmeta nfproto ipv4 %s\n' "$action4"
			bool_enabled "$(config_ipv6_proxy)" && printf '\t\tmeta nfproto ipv6 %s\n' "$action6"
			continue
		fi
		if [ -n "$ipv4_elements" ] && bool_enabled "$(config_ipv4_proxy)"; then
			printf '\t\tmeta nfproto ipv4 ip saddr { %s } %s\n' "$ipv4_elements" "$action4"
		fi
		if [ -n "$ipv6_elements" ] && bool_enabled "$(config_ipv6_proxy)"; then
			printf '\t\tmeta nfproto ipv6 ip6 saddr { %s } %s\n' "$ipv6_elements" "$action6"
		fi
		if [ -n "$mac_elements" ]; then
			bool_enabled "$(config_ipv4_proxy)" && printf '\t\tmeta nfproto ipv4 ether saddr { %s } %s\n' "$mac_elements" "$action4"
			bool_enabled "$(config_ipv6_proxy)" && printf '\t\tmeta nfproto ipv6 ether saddr { %s } %s\n' "$mac_elements" "$action6"
		fi
	done
	return 0
}

render_dns_hijack() {
	local access_control="$1" sb_tun="$2" redirect_port=53
	if lan_dns_split_enabled; then
		redirect_port="$(config_dns_port)"
	fi
	if grouped_acl_enabled; then
		render_acl_dns_rules "$redirect_port" "$sb_tun"
		acl_has_catchall && return 0
	else
		[ "$access_control" = "1" ] && printf '\t\tip saddr != @clash_proxy_lan return\n'
		[ "$access_control" = "2" ] && printf '\t\tip saddr @clash_reject_lan return\n'
	fi
	bool_enabled "$(config_ipv4_dns_hijack)" && \
		printf '\t\tmeta nfproto ipv4 meta l4proto { tcp, udp } th dport 53 counter redirect to :%s\n' "$redirect_port"
	bool_enabled "$(config_ipv6_dns_hijack)" && \
		printf '\t\tmeta nfproto ipv6 meta l4proto { tcp, udp } th dport 53 counter redirect to :%s\n' "$redirect_port"
	return 0
}

render_common_bypasses() {
	local fake6="$1" action="$2"
	printf '\t\tfib daddr type { local, broadcast, multicast, anycast } %s\n' "$action"
	printf '\t\tmeta nfproto ipv4 ip daddr @clashoo_localnetwork %s\n' "$action"
	if [ -n "$fake6" ]; then
		printf '\t\tmeta nfproto ipv6 ip6 daddr { ::1/128, fc00::/7, fe80::/10, ff00::/8 } ip6 daddr != %s %s\n' "$fake6" "$action"
	else
		printf '\t\tmeta nfproto ipv6 ip6 daddr { ::1/128, fc00::/7, fe80::/10, ff00::/8 } %s\n' "$action"
	fi
}

generate_atomic_table() {
	local redir_port tproxy_port tcp_mode udp_mode access_control enhanced_mode
	local fake_ip_range fake_ip_range6 proxy_lan_ips reject_lan_ips
	local proxy_tcp_dport proxy_udp_dport bypass_dscp bypass_fwmark bypass_china bypass_china_ipv6
	local block_quic leak_protect ipv4_proxy ipv6_proxy dns_direct
	local acl_catchall=0 sb_tun=0 is_tun=0 need_mangle=0 need_tun_bypass=0
	local proxy_elements reject_elements dscp_elements fwmark_elements tcp_match udp_match
	local dnsmasq_uid bypass_mark bypass_action

	redir_port="$(config_redir_port)"
	tproxy_port="$(config_tproxy_port)"
	tcp_mode="$(config_tcp_mode)"
	udp_mode="$(config_udp_mode)"
	access_control="$(config_access_control)"
	enhanced_mode="$(config_enhanced_mode)"
	grouped_acl_enabled && acl_has_catchall && acl_catchall=1
	bypass_china="$(config_bypass_china)"
	bypass_china_ipv6="$(config_bypass_china_ipv6)"
	block_quic="$(config_block_quic)"
	leak_protect="$(config_dns_leak_protect)"
	ipv4_proxy="$(config_ipv4_proxy)"
	ipv6_proxy="$(config_ipv6_proxy)"
	dns_direct="$(config_dns_direct_hijack)"
	proxy_tcp_dport="$(config_proxy_tcp_dport)"
	proxy_udp_dport="$(config_proxy_udp_dport)"
	bypass_dscp="$(config_bypass_dscp)"
	bypass_fwmark="$(config_bypass_fwmark)"
	fake_ip_range="$(config_fake_ip_range)"
	fake_ip_range6="$(config_fake_ip_range6)"
	proxy_lan_ips="$(uci_list clashoo.config.proxy_lan_ips)"
	reject_lan_ips="$(uci_list clashoo.config.reject_lan_ips)"

	if [ "$tcp_mode" = "tun" ] || [ "$udp_mode" = "tun" ]; then
		if ! tun_available; then
			[ "$tcp_mode" = "tun" ] && tcp_mode="redirect"
			[ "$udp_mode" = "tun" ] && udp_mode="tproxy"
		fi
	fi

	if tun_active_for "$tcp_mode" "$udp_mode"; then
		is_tun=1
		singbox_tun_active "$tcp_mode" "$udp_mode" && sb_tun=1
		if lan_acl_enabled || bool_enabled "$bypass_china" || bool_enabled "$bypass_china_ipv6" || [ "$udp_mode" = "tun" ]; then
			need_tun_bypass=1
		fi
	fi

	[ "$tcp_mode" = "tproxy" ] && need_mangle=1
	[ "$udp_mode" = "tproxy" ] && need_mangle=1
	[ "$need_tun_bypass" -eq 1 ] && need_mangle=1

	mkdir -p "$NFT_DIR"

	proxy_elements="$(render_ip_elements "$proxy_lan_ips")"
	reject_elements="$(render_ip_elements "$reject_lan_ips")"
	dscp_elements="$(render_token_elements "$bypass_dscp")"
	fwmark_elements="$(merge_fwmark_tokens "$bypass_fwmark")"
	tcp_match="$(render_port_match tcp "$proxy_tcp_dport")"
	udp_match="$(render_port_match udp "$proxy_udp_dport")"

	if [ "$sb_tun" -eq 1 ]; then
		bypass_mark="$SINGBOX_BYPASS_FWMARK"
	elif [ "$is_tun" -eq 1 ]; then
		bypass_mark="$ACL_BYPASS_FWMARK"
	else
		bypass_mark="$CT_BYPASS_MARK"
	fi

	if [ "$need_tun_bypass" -eq 1 ]; then
		bypass_action="meta mark set ${bypass_mark} ct mark set ${bypass_mark} return"
	else
		bypass_action="ct mark set ${CT_BYPASS_MARK} return"
	fi

	dnsmasq_uid="$(id -u dnsmasq 2>/dev/null || true)"
	printf '%s' "$dnsmasq_uid" | grep -Eq '^[0-9]+$' || dnsmasq_uid=""

	{
		# Single-transaction atomic swap: 0ms leak window, never restarts fw4.
		printf 'add table inet %s\n' "$NFT_TABLE"
		printf 'delete table inet %s\n' "$NFT_TABLE"
		printf 'table inet %s {\n' "$NFT_TABLE"

		# ── Shared sets (loaded ONCE for prerouting, output, and forward) ──
		printf '\tset clashoo_localnetwork {\n\t\ttype ipv4_addr;\n\t\tflags interval;\n\t\tpolicy performance;\n'
		printf '\t\telements = { 0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.168.0.0/16, 224.0.0.0/4, 240.0.0.0/4 }\n\t}\n\n'

		if bool_enabled "$bypass_china"; then
			render_nft_set_optimized "$GEOIP_CN_NFT" clashoo_china ipv4_addr
		fi
		if bool_enabled "$bypass_china_ipv6"; then
			render_nft_set_optimized "$GEOIP6_CN_NFT" clashoo_china6 ipv6_addr
		fi

		if [ "$access_control" = "1" ] || [ -n "$proxy_elements" ]; then
			printf '\tset clash_proxy_lan {\n\t\ttype ipv4_addr;\n\t\tflags interval;\n\t\tauto-merge;\n'
			[ -n "$proxy_elements" ] && printf '\t\telements = { %s }\n' "$proxy_elements"
			printf '\t}\n\n'
		fi
		if [ "$access_control" = "2" ] || [ -n "$reject_elements" ]; then
			printf '\tset clash_reject_lan {\n\t\ttype ipv4_addr;\n\t\tflags interval;\n\t\tauto-merge;\n'
			[ -n "$reject_elements" ] && printf '\t\telements = { %s }\n' "$reject_elements"
			printf '\t}\n\n'
		fi

		if grouped_acl_enabled && [ "$tcp_mode" = "tun" ]; then
			printf '\tchain clashoo_acl_tun_tcp {\n'
			render_acl_proxy_rules tun tcp "$tcp_match" "$tproxy_port" "$sb_tun" "$bypass_mark"
			printf '\t}\n\n'
		fi
		if grouped_acl_enabled && [ "$udp_mode" = "tun" ]; then
			printf '\tchain clashoo_acl_tun_udp {\n'
			render_acl_proxy_rules tun udp "$udp_match" "$tproxy_port" "$sb_tun" "$bypass_mark"
			printf '\t}\n\n'
		fi

		# ── 1. PREROUTING NAT (priority dstnat + 5: runs AFTER fw4 port-forwarding DNAT) ──
		printf '\tchain prerouting_nat {\n'
		printf '\t\ttype nat hook prerouting priority dstnat + 5; policy accept;\n'
		printf '\t\tiifname "lo" return\n'
		# DNS hijack runs BEFORE local/CN bypass so queries to router LAN:53 or 223.5.5.5:53 are captured.
		if bool_enabled "$(config_enable_dns)"; then
			printf '\t\tmeta l4proto { tcp, udp } th dport 53 jump dns_hijack\n'
		fi

		if [ "$tcp_mode" = "redirect" ]; then
			# Let DoT (TCP/853) reach forward_guard for instant kernel TCP RST instead of wasting core handshake.
			bool_enabled "$leak_protect" && printf '\t\tmeta l4proto tcp tcp dport 853 return\n'
			[ -n "$fwmark_elements" ] && printf '\t\tmeta mark { %s } return\n' "$fwmark_elements"
			! bool_enabled "$ipv4_proxy" && printf '\t\tmeta nfproto ipv4 return\n'
			! bool_enabled "$ipv6_proxy" && printf '\t\tmeta nfproto ipv6 return\n'
			[ -n "$dscp_elements" ] && printf '\t\tip dscp { %s } return\n' "$dscp_elements"
			[ -n "$dscp_elements" ] && printf '\t\tip6 dscp { %s } return\n' "$dscp_elements"

			# L2 Fast-Path: Fake-IP skips the 6,600-entry CN interval tree completely!
			if [ "$enhanced_mode" = "fake-ip" ] && ! grouped_acl_enabled && [ "$access_control" = "0" ]; then
				if bool_enabled "$ipv4_proxy"; then
					if [ "$sb_tun" -eq 1 ]; then
						printf '\t\tip daddr %s %s ct mark set %s counter redirect to :%s\n' "$fake_ip_range" "$tcp_match" "$SINGBOX_BYPASS_FWMARK" "$redir_port"
					else
						printf '\t\tip daddr %s %s counter redirect to :%s\n' "$fake_ip_range" "$tcp_match" "$redir_port"
					fi
				fi
				if [ -n "$fake_ip_range6" ] && bool_enabled "$ipv6_proxy"; then
					if [ "$sb_tun" -eq 1 ]; then
						printf '\t\tip6 daddr %s %s ct mark set %s counter redirect to :%s\n' "$fake_ip_range6" "$tcp_match" "$SINGBOX_BYPASS_FWMARK" "$redir_port"
					else
						printf '\t\tip6 daddr %s %s counter redirect to :%s\n' "$fake_ip_range6" "$tcp_match" "$redir_port"
					fi
				fi
			fi

			# L3 Cold-Path: local/FIB + CN bypass (DNAT is already per-flow first-packet only).
			render_common_bypasses "$fake_ip_range6" "return"
			bool_enabled "$bypass_china_ipv6" && printf '\t\tmeta nfproto ipv6 ip6 daddr @clashoo_china6 counter return\n'
			bool_enabled "$bypass_china" && printf '\t\tmeta nfproto ipv4 ip daddr @clashoo_china counter return\n'

			if grouped_acl_enabled; then
				render_acl_proxy_rules redirect tcp "$tcp_match" "$redir_port" "$sb_tun" "$bypass_mark"
			else
				[ "$access_control" = "1" ] && printf '\t\tip saddr != @clash_proxy_lan return\n'
				[ "$access_control" = "2" ] && printf '\t\tip saddr @clash_reject_lan return\n'
			fi
			if [ "$acl_catchall" -eq 0 ]; then
				if [ "$sb_tun" -eq 1 ]; then
					printf '\t\t%s ct mark set %s counter redirect to :%s\n' "$tcp_match" "$SINGBOX_BYPASS_FWMARK" "$redir_port"
				else
					printf '\t\t%s counter redirect to :%s\n' "$tcp_match" "$redir_port"
				fi
			fi
		fi
		printf '\t}\n\n'

		if bool_enabled "$(config_enable_dns)"; then
			printf '\tchain dns_hijack {\n'
			render_dns_hijack "$access_control" "$sb_tun"
			printf '\t}\n\n'
		fi

		# ── 2. PREROUTING MANGLE (Five-Level Fast-Path for TProxy + TUN Bypass) ──
		if [ "$need_mangle" -eq 1 ]; then
			printf '\tchain prerouting_mangle {\n'
			printf '\t\ttype filter hook prerouting priority mangle; policy accept;\n'
			printf '\t\tiifname "lo" return\n'

			# L0 Fast-Path: established TProxy sockets skip all set/tproxy lookups (O(1)).
			# socket wildcard 0 excludes listening sockets so bypass traffic to :7982 is never stolen.
			if [ "$tcp_mode" = "tproxy" ] || [ "$udp_mode" = "tproxy" ]; then
				printf '\t\tsocket transparent 1 socket wildcard 0 meta mark set %s counter accept\n' "$PROXY_FWMARK"
			fi

			# L0.5 Fast-Path: never classify/mark TUN return traffic or reply-direction packets.
			# Prevents return packets (daddr=LAN/local) from poisoning ct mark on active proxy flows
			# and short-circuits 100% of download traffic in O(1).
			if [ "$is_tun" -eq 1 ]; then
				printf '\t\tiifname { "Meta", "utun", "tun0" } return\n'
			fi
			printf '\t\tct direction reply return\n'

			# L1 Fast-Path: conntrack-cached direct bypass skips all CN sets on packet #2..N (O(1)).
			if [ "$need_tun_bypass" -eq 1 ]; then
				printf '\t\tct mark %s meta mark set %s counter accept\n' "$bypass_mark" "$bypass_mark"
			fi
			printf '\t\tct mark %s counter accept\n' "$CT_BYPASS_MARK"

			# Core egress / coexist bypass marks
			[ -n "$fwmark_elements" ] && printf '\t\tmeta mark { %s } return\n' "$fwmark_elements"
			# Port 53 is handled by dns_hijack in prerouting_nat; never steal it via tproxy.
			printf '\t\tmeta l4proto { tcp, udp } th dport 53 return\n'
			# Let DoT/DoQ (TCP/UDP 853) reach forward_guard for instant kernel-level reject.
			bool_enabled "$leak_protect" && printf '\t\tmeta l4proto { tcp, udp } th dport 853 return\n'

			! bool_enabled "$ipv4_proxy" && printf '\t\tmeta nfproto ipv4 return\n'
			! bool_enabled "$ipv6_proxy" && printf '\t\tmeta nfproto ipv6 return\n'

			# L2 Fast-Path: Fake-IP direct hit skips 6,600-entry CN tree completely!
			if [ "$enhanced_mode" = "fake-ip" ] && ! grouped_acl_enabled && [ "$access_control" = "0" ]; then
				if [ "$tcp_mode" = "tun" ] && [ "$udp_mode" = "tun" ]; then
					bool_enabled "$ipv4_proxy" && printf '\t\tip daddr %s return\n' "$fake_ip_range"
					[ -n "$fake_ip_range6" ] && bool_enabled "$ipv6_proxy" && printf '\t\tip6 daddr %s return\n' "$fake_ip_range6"
				else
					if [ "$tcp_mode" = "tun" ]; then
						bool_enabled "$ipv4_proxy" && printf '\t\tmeta l4proto tcp ip daddr %s return\n' "$fake_ip_range"
						[ -n "$fake_ip_range6" ] && bool_enabled "$ipv6_proxy" && printf '\t\tmeta l4proto tcp ip6 daddr %s return\n' "$fake_ip_range6"
					fi
					if [ "$udp_mode" = "tun" ]; then
						bool_enabled "$ipv4_proxy" && printf '\t\tmeta l4proto udp ip daddr %s return\n' "$fake_ip_range"
						[ -n "$fake_ip_range6" ] && bool_enabled "$ipv6_proxy" && printf '\t\tmeta l4proto udp ip6 daddr %s return\n' "$fake_ip_range6"
					fi
				fi
				if [ "$tcp_mode" = "tproxy" ]; then
					if bool_enabled "$ipv4_proxy"; then
						if [ "$sb_tun" -eq 1 ]; then
							printf '\t\tip daddr %s %s ct mark set %s tproxy ip to :%s meta mark set %s counter accept\n' "$fake_ip_range" "$tcp_match" "$SINGBOX_BYPASS_FWMARK" "$tproxy_port" "$PROXY_FWMARK"
						else
							printf '\t\tip daddr %s %s tproxy ip to :%s meta mark set %s counter accept\n' "$fake_ip_range" "$tcp_match" "$tproxy_port" "$PROXY_FWMARK"
						fi
					fi
					if [ -n "$fake_ip_range6" ] && bool_enabled "$ipv6_proxy"; then
						if [ "$sb_tun" -eq 1 ]; then
							printf '\t\tip6 daddr %s %s ct mark set %s tproxy ip6 to :%s meta mark set %s counter accept\n' "$fake_ip_range6" "$tcp_match" "$SINGBOX_BYPASS_FWMARK" "$tproxy_port" "$PROXY_FWMARK"
						else
							printf '\t\tip6 daddr %s %s tproxy ip6 to :%s meta mark set %s counter accept\n' "$fake_ip_range6" "$tcp_match" "$tproxy_port" "$PROXY_FWMARK"
						fi
					fi
				fi
				if [ "$udp_mode" = "tproxy" ]; then
					if bool_enabled "$block_quic"; then
						bool_enabled "$ipv4_proxy" && printf '\t\tip daddr %s udp dport 443 return\n' "$fake_ip_range"
						[ -n "$fake_ip_range6" ] && bool_enabled "$ipv6_proxy" && printf '\t\tip6 daddr %s udp dport 443 return\n' "$fake_ip_range6"
					fi
					if bool_enabled "$ipv4_proxy"; then
						if [ "$sb_tun" -eq 1 ]; then
							printf '\t\tip daddr %s %s ct mark set %s tproxy ip to :%s meta mark set %s counter accept\n' "$fake_ip_range" "$udp_match" "$SINGBOX_BYPASS_FWMARK" "$tproxy_port" "$PROXY_FWMARK"
						else
							printf '\t\tip daddr %s %s tproxy ip to :%s meta mark set %s counter accept\n' "$fake_ip_range" "$udp_match" "$tproxy_port" "$PROXY_FWMARK"
						fi
					fi
					if [ -n "$fake_ip_range6" ] && bool_enabled "$ipv6_proxy"; then
						if [ "$sb_tun" -eq 1 ]; then
							printf '\t\tip6 daddr %s %s ct mark set %s tproxy ip6 to :%s meta mark set %s counter accept\n' "$fake_ip_range6" "$udp_match" "$SINGBOX_BYPASS_FWMARK" "$tproxy_port" "$PROXY_FWMARK"
						else
							printf '\t\tip6 daddr %s %s tproxy ip6 to :%s meta mark set %s counter accept\n' "$fake_ip_range6" "$udp_match" "$tproxy_port" "$PROXY_FWMARK"
						fi
					fi
				fi
			fi

			# L3 Cold-Path: first-packet local/FIB/CN/DSCP classification -> cached into ct mark.
			render_common_bypasses "$fake_ip_range6" "$bypass_action"
			# Carrier VoWiFi / IKEv2 IPsec (UDP 500/4500) bypasses userspace TUN/TProxy
			# so core reloads and node switches never drop active Wi-Fi Calling tunnels.
			if [ "$udp_mode" = "tun" ] || [ "$udp_mode" = "tproxy" ]; then
				if [ "$enhanced_mode" = "fake-ip" ]; then
					bool_enabled "$ipv4_proxy" && printf '\t\tmeta nfproto ipv4 ip daddr != %s udp dport { 500, 4500 } %s\n' "$fake_ip_range" "$bypass_action"
					if [ -n "$fake_ip_range6" ] && bool_enabled "$ipv6_proxy"; then
						printf '\t\tmeta nfproto ipv6 ip6 daddr != %s udp dport { 500, 4500 } %s\n' "$fake_ip_range6" "$bypass_action"
					elif bool_enabled "$ipv6_proxy"; then
						printf '\t\tmeta nfproto ipv6 udp dport { 500, 4500 } %s\n' "$bypass_action"
					fi
				else
					printf '\t\tudp dport { 500, 4500 } %s\n' "$bypass_action"
				fi
			fi
			bool_enabled "$bypass_china_ipv6" && printf '\t\tmeta nfproto ipv6 ip6 daddr @clashoo_china6 %s\n' "$bypass_action"
			bool_enabled "$bypass_china" && printf '\t\tmeta nfproto ipv4 ip daddr @clashoo_china %s\n' "$bypass_action"
			if [ -n "$dscp_elements" ]; then
				printf '\t\tip dscp { %s } %s\n' "$dscp_elements" "$bypass_action"
				printf '\t\tip6 dscp { %s } %s\n' "$dscp_elements" "$bypass_action"
			fi

			if grouped_acl_enabled; then
				[ "$tcp_mode" = "tproxy" ] && render_acl_proxy_rules tproxy tcp "$tcp_match" "$tproxy_port" "$sb_tun" "$bypass_mark"
				[ "$tcp_mode" = "tun" ] && printf '\t\tmeta l4proto tcp jump clashoo_acl_tun_tcp\n'
				[ "$udp_mode" = "tproxy" ] && render_acl_proxy_rules tproxy udp "$udp_match" "$tproxy_port" "$sb_tun" "$bypass_mark"
				[ "$udp_mode" = "tun" ] && printf '\t\tmeta l4proto udp jump clashoo_acl_tun_udp\n'
			elif [ "$is_tun" -eq 1 ]; then
				[ "$access_control" = "1" ] && printf '\t\tip saddr != @clash_proxy_lan %s\n' "$bypass_action"
				[ "$access_control" = "2" ] && printf '\t\tip saddr @clash_reject_lan %s\n' "$bypass_action"
			else
				[ "$access_control" = "1" ] && printf '\t\tip saddr != @clash_proxy_lan %s\n' "$bypass_action"
				[ "$access_control" = "2" ] && printf '\t\tip saddr @clash_reject_lan %s\n' "$bypass_action"
			fi

			if bool_enabled "$block_quic"; then
				printf '\t\tmeta l4proto udp udp dport 443 return\n'
			fi

			if [ "$tcp_mode" = "tproxy" ] && [ "$acl_catchall" -eq 0 ]; then
				if [ "$sb_tun" -eq 1 ]; then
					printf '\t\t%s ct mark set %s tproxy to :%s meta mark set %s counter accept\n' "$tcp_match" "$SINGBOX_BYPASS_FWMARK" "$tproxy_port" "$PROXY_FWMARK"
				else
					printf '\t\t%s tproxy to :%s meta mark set %s counter accept\n' "$tcp_match" "$tproxy_port" "$PROXY_FWMARK"
				fi
			fi
			if [ "$udp_mode" = "tproxy" ] && [ "$acl_catchall" -eq 0 ]; then
				if [ "$sb_tun" -eq 1 ]; then
					printf '\t\t%s ct mark set %s tproxy to :%s meta mark set %s counter accept\n' "$udp_match" "$SINGBOX_BYPASS_FWMARK" "$tproxy_port" "$PROXY_FWMARK"
				else
					printf '\t\t%s tproxy to :%s meta mark set %s counter accept\n' "$udp_match" "$tproxy_port" "$PROXY_FWMARK"
				fi
			fi
			printf '\t}\n\n'
		fi

		# ── 3. LOCAL OUTPUT (router's own outbound in redirect or TUN mode, shares @clashoo_china) ──
		if [ "$tcp_mode" = "redirect" ]; then
			printf '\tchain output_nat {\n'
			printf '\t\ttype nat hook output priority dstnat; policy accept;\n'
			[ -n "$dnsmasq_uid" ] && printf '\t\tmeta skuid %s return\n' "$dnsmasq_uid"
			[ -n "$fwmark_elements" ] && printf '\t\tmeta mark { %s } return\n' "$fwmark_elements"
			printf '\t\tfib daddr type { local, broadcast, multicast, anycast } return\n'
			printf '\t\tmeta nfproto ipv4 ip daddr @clashoo_localnetwork return\n'
			if [ -n "$fake_ip_range6" ]; then
				printf '\t\tmeta nfproto ipv6 ip6 daddr { ::1/128, fc00::/7, fe80::/10, ff00::/8 } ip6 daddr != %s return\n' "$fake_ip_range6"
			else
				printf '\t\tmeta nfproto ipv6 ip6 daddr { ::1/128, fc00::/7, fe80::/10, ff00::/8 } return\n'
			fi
			# L2 Fast-Path: Fake-IP skips CN interval sets completely (O(1)).
			if [ "$enhanced_mode" = "fake-ip" ]; then
				bool_enabled "$ipv4_proxy" && printf '\t\tmeta nfproto ipv4 ip daddr %s tcp dport != 53 redirect to :%s\n' "$fake_ip_range" "$redir_port"
				[ -n "$fake_ip_range6" ] && bool_enabled "$ipv6_proxy" && printf '\t\tmeta nfproto ipv6 ip6 daddr %s tcp dport != 53 redirect to :%s\n' "$fake_ip_range6" "$redir_port"
			fi
			bool_enabled "$bypass_china" && printf '\t\tmeta nfproto ipv4 ip daddr @clashoo_china return\n'
			bool_enabled "$bypass_china_ipv6" && printf '\t\tmeta nfproto ipv6 ip6 daddr @clashoo_china6 return\n'
			bool_enabled "$ipv4_proxy" && printf '\t\tmeta nfproto ipv4 meta l4proto tcp redirect to :%s\n' "$redir_port"
			bool_enabled "$ipv6_proxy" && printf '\t\tmeta nfproto ipv6 meta l4proto tcp redirect to :%s\n' "$redir_port"
			printf '\t}\n\n'
		fi

		# Router's own outbound bypass in TUN mode: routes local/CN traffic via ip rule 8998 (table main),
		# skipping the Meta/utun device with O(1) conntrack caching on packet #2..N.
		if [ "$need_tun_bypass" -eq 1 ]; then
			printf '\tchain output_mangle {\n'
			printf '\t\ttype route hook output priority mangle; policy accept;\n'
			printf '\t\tct direction reply return\n'
			printf '\t\tct mark %s meta mark set %s counter accept\n' "$bypass_mark" "$bypass_mark"
			[ -n "$dnsmasq_uid" ] && printf '\t\tmeta skuid %s %s\n' "$dnsmasq_uid" "$bypass_action"
			[ -n "$fwmark_elements" ] && printf '\t\tmeta mark { %s } return\n' "$fwmark_elements"
			# Never bypass Fake-IP destinations; they must enter TUN to be resolved by the core.
			if [ "$enhanced_mode" = "fake-ip" ]; then
				bool_enabled "$ipv4_proxy" && printf '\t\tip daddr %s return\n' "$fake_ip_range"
				[ -n "$fake_ip_range6" ] && bool_enabled "$ipv6_proxy" && printf '\t\tip6 daddr %s return\n' "$fake_ip_range6"
			fi
			render_common_bypasses "$fake_ip_range6" "$bypass_action"
			bool_enabled "$bypass_china_ipv6" && printf '\t\tmeta nfproto ipv6 ip6 daddr @clashoo_china6 %s\n' "$bypass_action"
			bool_enabled "$bypass_china" && printf '\t\tmeta nfproto ipv4 ip daddr @clashoo_china %s\n' "$bypass_action"
			printf '\t}\n\n'

			# Fix source IP when router-local sockets initially pick TUN's 198.18.0.1 / 172.19.0.1 before
			# output_mangle reroutes them to table main via fwmark bypass.
			printf '\tchain postrouting_nat {\n'
			printf '\t\ttype nat hook postrouting priority srcnat; policy accept;\n'
			printf '\t\tmeta mark %s ip saddr { 198.18.0.0/30, 172.19.0.0/30 } oifname != { "Meta", "utun", "tun0" } masquerade\n' "$bypass_mark"
			printf '\t\tmeta mark %s ip6 saddr fdfe:dcba:9876::/126 oifname != { "Meta", "utun", "tun0" } masquerade\n' "$bypass_mark"
			printf '\t}\n\n'
		fi

		# ── 4. FORWARD GUARD (DoT/DoQ 853 firewall-level leak block + IPv4/IPv6 QUIC block) ──
		if bool_enabled "$leak_protect" || bool_enabled "$block_quic"; then
			printf '\tchain forward_guard {\n'
			printf '\t\ttype filter hook forward priority -10; policy accept;\n'
			# Block LAN clients from bypassing router DNS via DoT (TCP/853) or DoQ (UDP/853).
			# Placed in forward hook only so core's own DoT upstream on output stays unaffected.
			if bool_enabled "$leak_protect"; then
				printf '\t\tmeta l4proto tcp tcp dport 853 counter reject with tcp reset\n'
				printf '\t\tmeta l4proto udp udp dport 853 counter reject with icmpx type port-unreachable\n'
			fi
			if bool_enabled "$block_quic"; then
				printf '\t\tmeta nfproto ipv4 ip daddr @clashoo_localnetwork return\n'
				if [ -n "$fake_ip_range6" ]; then
					printf '\t\tmeta nfproto ipv6 ip6 daddr { ::1/128, fc00::/7, fe80::/10, ff00::/8 } ip6 daddr != %s return\n' "$fake_ip_range6"
				else
					printf '\t\tmeta nfproto ipv6 ip6 daddr { ::1/128, fc00::/7, fe80::/10, ff00::/8 } return\n'
				fi
				bool_enabled "$bypass_china" && printf '\t\tip daddr @clashoo_china return\n'
				bool_enabled "$bypass_china_ipv6" && printf '\t\tip6 daddr @clashoo_china6 return\n'
				printf '\t\tudp dport 443 counter reject with icmpx type port-unreachable\n'
			fi
			printf '\t}\n'
		fi

		printf '}\n'
	} > "$NFT_RULES"

	# Persist policy flags for route setup outside subshell
	_GEN_NEED_TPROXY=0
	[ "$tcp_mode" = "tproxy" ] || [ "$udp_mode" = "tproxy" ] && _GEN_NEED_TPROXY=1
	_GEN_TCP_MODE="$tcp_mode"
	_GEN_IS_TUN="$is_tun"
	_GEN_NEED_TUN_BYPASS="$need_tun_bypass"
	_GEN_IPV6_PROXY="$ipv6_proxy"
	_GEN_DNSMASQ_UID="$dnsmasq_uid"
}

remove_fw4_tun_accept() {
	local chain handle
	rm -f "${NFT_DIR}/fw4_tun_input.nft" "${NFT_DIR}/fw4_tun_forward.nft" >/dev/null 2>&1 || true
	nft list table inet fw4 >/dev/null 2>&1 || return 0
	for chain in input forward; do
		for handle in $(nft -a list chain inet fw4 "$chain" 2>/dev/null | awk '/"clashoo_tun"/{print $NF}'); do
			nft delete rule inet fw4 "$chain" handle "$handle" >/dev/null 2>&1 || true
		done
	done
}

apply_fw4_tun_accept() {
	remove_fw4_tun_accept
	[ "${_GEN_IS_TUN:-0}" -eq 1 ] || return 0
	# Persist TUN accept rules in tmpfs for /usr/share/nftables.d/chain-pre/{input,forward}/99-clashoo-tun.nft
	# so any subsequent fw4 reload (WAN/PPPoE redial, LuCI firewall save) atomically includes them.
	mkdir -p "$NFT_DIR" >/dev/null 2>&1 || true
	# Never accept WAN -> TUN forwarding: auto-route would turn the router into an open
	# proxy gateway for the upstream network. One-armed bypass router (lan only, no separate
	# WAN): allow just LAN -> TUN. Neither found -> leave it to fw4 zones.
	local wan_devs lan_dev out_rule=""
	wan_devs="$(tun_wan_devices || true)"
	lan_dev="$(tun_lan_device || true)"
	if [ -n "$wan_devs" ]; then
		out_rule="oifname { \"Meta\", \"utun\", \"tun0\" } iifname != { ${wan_devs} } accept comment \"clashoo_tun\""
	elif [ -n "$lan_dev" ]; then
		out_rule="oifname { \"Meta\", \"utun\", \"tun0\" } iifname \"${lan_dev}\" accept comment \"clashoo_tun\""
	fi
	printf 'iifname { "Meta", "utun", "tun0" } accept comment "clashoo_tun"\n' > "${NFT_DIR}/fw4_tun_input.nft"
	{
		printf 'iifname { "Meta", "utun", "tun0" } accept comment "clashoo_tun"\n'
		if [ -n "$out_rule" ]; then printf '%s\n' "$out_rule"; fi
	} > "${NFT_DIR}/fw4_tun_forward.nft"
	nft list table inet fw4 >/dev/null 2>&1 || return 0
	# OpenWrt fw4 drops/rejects traffic from unmanaged interfaces (Meta/utun/tun0) in input/forward,
	# which breaks Mihomo mixed/system TUN TCP sockets and LAN->TUN forwarding. Insert targeted
	# accept rules without restarting fw4 (0ms disruption) and remove them cleanly on stop.
	nft insert rule inet fw4 input iifname '{ "Meta", "utun", "tun0" }' accept comment '"clashoo_tun"' >/dev/null 2>&1 || true
	nft insert rule inet fw4 forward iifname '{ "Meta", "utun", "tun0" }' accept comment '"clashoo_tun"' >/dev/null 2>&1 || true
	if [ -n "$out_rule" ]; then
		nft insert rule inet fw4 forward "$out_rule" >/dev/null 2>&1 || true
	fi
}

remove_fw4_syn_accept() {
	local handle
	rm -f "$SYN_RULES" >/dev/null 2>&1 || true
	for handle in $(nft -a list chain inet fw4 syn_flood 2>/dev/null | awk '/"clashoo_syn"/{print $NF}'); do
		nft delete rule inet fw4 syn_flood handle "$handle" >/dev/null 2>&1 || true
	done
}

# 被转给内核的局域网连接也走 input 链，会被 fw4 的 SYN 限速（默认全屋 25 个/秒）误伤。
# 只豁免这部分，外网方向和直连路由器的连接照旧受限。
apply_fw4_syn_accept() {
	local match="" iif="" wan_devs lan_dev
	remove_fw4_syn_accept
	case "${_GEN_TCP_MODE:-}" in
		redirect) match="ct status dnat tcp dport $(config_redir_port)" ;;
		tproxy) match="meta mark ${PROXY_FWMARK}" ;;
		*) return 0 ;;
	esac
	wan_devs="$(tun_wan_devices || true)"
	lan_dev="$(tun_lan_device || true)"
	if [ -n "$wan_devs" ]; then
		iif="iifname != { ${wan_devs} }"
	elif [ -n "$lan_dev" ]; then
		iif="iifname \"${lan_dev}\""
	else
		return 0
	fi
	mkdir -p "$NFT_DIR" >/dev/null 2>&1 || true
	# 由 /usr/share/nftables.d/ruleset-post/99-clashoo-syn.nft 引入，防火墙重载后仍有效。
	# 先声明空链：用户关掉限速时该链不存在，直接插入会让整个防火墙加载失败。
	{
		printf 'table inet fw4 {\n\tchain syn_flood {\n\t}\n}\n'
		printf 'insert rule inet fw4 syn_flood %s %s counter return comment "clashoo_syn"\n' "$iif" "$match"
	} > "$SYN_RULES"
	if ! nft -c -f "$SYN_RULES" >/dev/null 2>&1; then
		rm -f "$SYN_RULES"
		return 0
	fi
	nft list chain inet fw4 syn_flood >/dev/null 2>&1 || return 0
	nft -f "$SYN_RULES" >/dev/null 2>&1 || true
}

tun_lan_device() (
	set +eu
	lan_dev=""
	[ -r /lib/functions/network.sh ] || exit 0
	. /lib/functions/network.sh
	network_get_device lan_dev lan 2>/dev/null
	printf '%s' "$lan_dev"
)

# Quoted, comma-separated L3 devices of the IPv4/IPv6 upstream interfaces.
# On a one-armed bypass router the default route sits on lan; that is not a WAN.
tun_wan_devices() (
	set +eu
	iface=""; dev=""; list=""; lan_dev=""
	[ -r /lib/functions/network.sh ] || exit 0
	. /lib/functions/network.sh
	network_flush_cache
	network_get_device lan_dev lan 2>/dev/null
	for fn in network_find_wan network_find_wan6; do
		iface=""; dev=""
		$fn iface 2>/dev/null || continue
		[ "$iface" = "lan" ] && continue
		network_get_device dev "$iface" 2>/dev/null || continue
		[ -n "$dev" ] || continue
		[ -n "$lan_dev" ] && [ "$dev" = "$lan_dev" ] && continue
		case ",${list}," in *",\"${dev}\","*) continue ;; esac
		list="${list:+${list}, }\"${dev}\""
	done
	printf '%s' "$list"
)

# An in-place upgrade can leave the old auto-priority lookup ahead of
# both fixed rules. Only migrate the old unqualified TPROXY rule.
remove_legacy_tproxy_rules() {
	local pref rule
	ip rule show fwmark "$PROXY_FWMARK" 2>/dev/null | while read -r pref rule; do
		[ "$rule" = "from all fwmark $PROXY_FWMARK lookup $((PROXY_ROUTE_TABLE))" ] || continue
		pref="${pref%:}"
		ip rule del pref "$pref" fwmark "$PROXY_FWMARK" table "$PROXY_ROUTE_TABLE" >/dev/null 2>&1 || true
	done
}

remove_policy_routes() {
	local dnsmasq_uid
	remove_legacy_tproxy_rules
	ip rule del pref "$TPROXY_PREF" fwmark "$PROXY_FWMARK" table "$PROXY_ROUTE_TABLE" protocol static >/dev/null 2>&1 || true
	ip rule del pref "$TPROXY_SOURCE_PREF" iif lo fwmark "$PROXY_FWMARK" lookup main protocol static >/dev/null 2>&1 || true
	ip route del local 0.0.0.0/0 dev lo table "$PROXY_ROUTE_TABLE" >/dev/null 2>&1 || true
	ip -6 rule del fwmark "$PROXY_FWMARK" table "$PROXY_ROUTE_TABLE" >/dev/null 2>&1 || true
	ip -6 route del local ::/0 dev lo table "$PROXY_ROUTE_TABLE" >/dev/null 2>&1 || true

	ip rule del pref "$ACL_BYPASS_PREF" fwmark "$ACL_BYPASS_FWMARK" lookup main >/dev/null 2>&1 || true
	ip -6 rule del pref "$ACL_BYPASS_PREF" fwmark "$ACL_BYPASS_FWMARK" lookup main >/dev/null 2>&1 || true
	dnsmasq_uid="$(id -u dnsmasq 2>/dev/null || true)"
	if printf '%s' "$dnsmasq_uid" | grep -Eq '^[0-9]+$'; then
		ip rule del pref "$DNSMASQ_BYPASS_PREF" uidrange "${dnsmasq_uid}-${dnsmasq_uid}" lookup main >/dev/null 2>&1 || true
		ip -6 rule del pref "$DNSMASQ_BYPASS_PREF" uidrange "${dnsmasq_uid}-${dnsmasq_uid}" lookup main >/dev/null 2>&1 || true
	fi
}

apply_policy_routes() {
	local route_table_dec
	route_table_dec="$((PROXY_ROUTE_TABLE))"
	remove_legacy_tproxy_rules

	if [ "${_GEN_NEED_TPROXY:-0}" -eq 1 ]; then
		# IPv4 source validation uses iif lo. With src_valid_mark=1 it must
		# consult main before the TPROXY mark directs ingress to lo.
		ip_must rule add pref "$TPROXY_SOURCE_PREF" iif lo fwmark "$PROXY_FWMARK" lookup main protocol static
		ip_must rule add pref "$TPROXY_PREF" fwmark "$PROXY_FWMARK" table "$PROXY_ROUTE_TABLE" protocol static
		ip route show table "$PROXY_ROUTE_TABLE" 2>/dev/null | grep -q 'local 0.0.0.0/0 dev lo' ||
			ip_must route add local 0.0.0.0/0 dev lo table "$PROXY_ROUTE_TABLE"
		if bool_enabled "${_GEN_IPV6_PROXY:-0}"; then
			ip -6 rule show 2>/dev/null | grep -q "fwmark ${PROXY_FWMARK}.*lookup ${route_table_dec}" ||
				ip -6 rule add fwmark "$PROXY_FWMARK" table "$PROXY_ROUTE_TABLE" >/dev/null 2>&1 || true
			ip -6 route show table "$PROXY_ROUTE_TABLE" 2>/dev/null | grep -q 'local default dev lo' ||
				ip -6 route add local ::/0 dev lo table "$PROXY_ROUTE_TABLE" >/dev/null 2>&1 || true
		else
			ip -6 rule del fwmark "$PROXY_FWMARK" table "$PROXY_ROUTE_TABLE" >/dev/null 2>&1 || true
			ip -6 route del local ::/0 dev lo table "$PROXY_ROUTE_TABLE" >/dev/null 2>&1 || true
		fi
	else
		ip rule del pref "$TPROXY_PREF" fwmark "$PROXY_FWMARK" table "$PROXY_ROUTE_TABLE" protocol static >/dev/null 2>&1 || true
		ip rule del pref "$TPROXY_SOURCE_PREF" iif lo fwmark "$PROXY_FWMARK" lookup main protocol static >/dev/null 2>&1 || true
		ip route del local 0.0.0.0/0 dev lo table "$PROXY_ROUTE_TABLE" >/dev/null 2>&1 || true
		ip -6 rule del fwmark "$PROXY_FWMARK" table "$PROXY_ROUTE_TABLE" >/dev/null 2>&1 || true
		ip -6 route del local ::/0 dev lo table "$PROXY_ROUTE_TABLE" >/dev/null 2>&1 || true
	fi

	ip rule del pref "$ACL_BYPASS_PREF" fwmark "$ACL_BYPASS_FWMARK" lookup main >/dev/null 2>&1 || true
	ip -6 rule del pref "$ACL_BYPASS_PREF" fwmark "$ACL_BYPASS_FWMARK" lookup main >/dev/null 2>&1 || true
	if [ -n "${_GEN_DNSMASQ_UID:-}" ]; then
		ip rule del pref "$DNSMASQ_BYPASS_PREF" uidrange "${_GEN_DNSMASQ_UID}-${_GEN_DNSMASQ_UID}" lookup main >/dev/null 2>&1 || true
		ip -6 rule del pref "$DNSMASQ_BYPASS_PREF" uidrange "${_GEN_DNSMASQ_UID}-${_GEN_DNSMASQ_UID}" lookup main >/dev/null 2>&1 || true
	fi
	if [ "${_GEN_NEED_TUN_BYPASS:-0}" -eq 1 ]; then
		ip_must rule add pref "$ACL_BYPASS_PREF" fwmark "$ACL_BYPASS_FWMARK" lookup main
		ip -6 rule add pref "$ACL_BYPASS_PREF" fwmark "$ACL_BYPASS_FWMARK" lookup main >/dev/null 2>&1 || true
		if [ -n "${_GEN_DNSMASQ_UID:-}" ]; then
			ip_must rule add pref "$DNSMASQ_BYPASS_PREF" uidrange "${_GEN_DNSMASQ_UID}-${_GEN_DNSMASQ_UID}" lookup main
			ip -6 rule add pref "$DNSMASQ_BYPASS_PREF" uidrange "${_GEN_DNSMASQ_UID}-${_GEN_DNSMASQ_UID}" lookup main >/dev/null 2>&1 || true
		fi
	fi
}

apply_rules() {
	generate_atomic_table
	# Validate full ruleset before applying so broken rules never disturb active table.
	nft -c -f "$NFT_RULES" >/dev/null
	apply_policy_routes
	nft -f "$NFT_RULES"
	apply_fw4_tun_accept
	apply_fw4_syn_accept
	cleanup_legacy_fw4_includes
}

remove_rules() {
	nft delete table inet "$NFT_TABLE" >/dev/null 2>&1 || true
	remove_fw4_tun_accept
	remove_fw4_syn_accept
	remove_policy_routes
	rm -f "$NFT_RULES"
	cleanup_legacy_fw4_includes
}

sync_tun_accept() {
	local tcp_mode udp_mode
	nft list table inet "$NFT_TABLE" >/dev/null 2>&1 || return 0
	tcp_mode="$(config_tcp_mode)"
	udp_mode="$(config_udp_mode)"
	_GEN_IS_TUN=0
	tun_active_for "$tcp_mode" "$udp_mode" && tun_available && _GEN_IS_TUN=1
	apply_fw4_tun_accept
}

case "${1:-}" in
	apply)
		apply_rules
		;;
	remove)
		remove_rules
		;;
	sync-tun)
		sync_tun_accept
		;;
	*)
		echo "Usage: $0 {apply|remove|sync-tun}" >&2
		exit 1
		;;
esac
