#!/bin/sh
# SPDX-License-Identifier: Apache-2.0
#
# gen-dae-config.sh - build /etc/dae/config.dae from the dae UCI form sections,
# validate with `dae validate`, then overwrite + hot reload only on success.
#
#   generate   read UCI -> render config.dae -> validate -> overwrite + hot reload
#              exits 3 without writing when config.dae is hand-written, unless
#              called as `generate force` (the old file is backed up first)
#   mode       print JSON: form|manual, active config path, block counts
#   import     parse existing config.dae subscription{}/node{} -> fill UCI form
#
# UCI model (package dae):
#   config subscription      tag/url, enabled
#   config node              tag/link, enabled
#   config group             name/policy, list source, list region, list name_filter, list exclude_filter
#                            (old list filter_sub/filter_node still read as fallback)
#   config routing 'routing' private_direct/cn_direct/block_ads/ai_split/ai_group/media_split/media_group/steam_direct/block_quic/fallback, list custom
#   config dns 'dns'         cn_upstream/fallback_upstream/response_ttl

. /lib/functions.sh

CONFIG_DAE="/etc/dae/config.dae"
FORM_SUM="/etc/dae/.form.sha256"
BACKUP_DIR="/etc/dae/backup"
BACKUP_KEEP=3
TMP_GEN=""
DAE_BIN="/usr/bin/dae"
DAE_INITD="/etc/init.d/dae"
SUBS_DIR="/etc/dae/subscriptions"
SUB_STAGE="/tmp/daede-sub.txt"

# dae single-quoted strings have no escaping; strip quotes/newlines defensively.
sanitize() {
	printf '%s' "$1" | tr -d "'" | tr -d '\n\r'
}

# dae subscription/node tags are bareword identifiers: only [A-Za-z0-9_] are
# valid tokens, so a CJK/spaced tag (e.g. 白月光) makes the parser choke. Map
# any such tag to a stable ASCII slug; pure-word tags pass through unchanged.
# Deterministic on the input, so a group's source reference resolves to the
# same slug as the subscription it points at. Empty stays empty (anonymous).
dae_tag() {
	[ -n "$1" ] || return 0
	case "$1" in
		*[!A-Za-z0-9_]*) printf 's_%s' "$(printf '%s' "$1" | md5sum | cut -c1-10)" ;;
		*)               printf '%s' "$1" ;;
	esac
}

# ===================== ownership =====================

# Print "<block><TAB><kind><TAB><text>" for the content of top-level blocks:
# kind "l" is a plain line, "b" the name of a nested block. Braces and '#'
# inside quotes are data.
dae_blocks() {
	awk -v q="'" '
		function trim(t) { gsub(/^[ \t]+|[ \t]+$/, "", t); return t }
		function flush() {
			cur = trim(cur)
			if (cur != "") {
				if (depth == 0) head = cur
				else if (depth == 1) print blk "\tl\t" cur
			}
			cur = ""
		}
		BEGIN { re = "[" q "\"#{}]" }
		{
			s = $0; sub(/\r$/, "", s)
			while (match(s, re)) {
				c = substr(s, RSTART, 1)
				cur = cur substr(s, 1, RSTART - 1)
				s = substr(s, RSTART + 1)
				if (c == "#") { s = ""; break }
				if (c == "{") {
					cur = trim(cur)
					if (depth == 0) { blk = (cur != "" ? cur : head); head = "" }
					else if (depth == 1) print blk "\tb\t" cur
					cur = ""; depth++
				} else if (c == "}") {
					flush()
					if (depth > 0) depth--
				} else {
					e = index(s, c)
					if (!e) { cur = cur c s; s = ""; break }
					cur = cur c substr(s, 1, e)
					s = substr(s, e + 1)
				}
			}
			cur = cur s
			flush()
		}
	' "$1" 2>/dev/null
}

sum_of() { sha256sum "$1" 2>/dev/null | cut -d' ' -f1; }

record_form_sum() {
	( umask 077; sum_of "$CONFIG_DAE" > "$FORM_SUM.tmp" ) 2>/dev/null &&
		mv -f "$FORM_SUM.tmp" "$FORM_SUM" 2>/dev/null
}

# True when config.dae is missing, empty, or exactly what the form wrote. A
# stale or absent checksum (upgrade, restored backup) falls back to comparing
# with a fresh render, and is refreshed on a match.
is_form_config() {
	[ -s "$CONFIG_DAE" ] || return 0
	local tmp rc=1
	[ -s "$FORM_SUM" ] && [ "$(sum_of "$CONFIG_DAE")" = "$(cat "$FORM_SUM")" ] && return 0
	tmp="$(mktemp /tmp/dae-mode.XXXXXX)" || return 1
	render "$tmp"
	if [ -s "$tmp" ] && [ "$(sum_of "$tmp")" = "$(sum_of "$CONFIG_DAE")" ]; then
		record_form_sum
		rc=0
	fi
	rm -f "$tmp"
	return $rc
}

active_config() {
	local f="$(uci -q get dae.config.config_file 2>/dev/null)"
	printf '%s' "${f:-$CONFIG_DAE}"
}

print_mode() {
	local cfg="$(active_config)" mode=manual
	# refresh the checksum even when another file is active
	is_form_config && [ "$cfg" = "$CONFIG_DAE" ] && mode=form
	dae_blocks "$cfg" | awk -F '\t' -v mode="$mode" -v cfg="$(printf '%s' "$cfg" | tr -d '"\\\n')" '
		$1 == "subscription" && $2 == "l" { subs++ }
		$1 == "node" && $2 == "l" { nodes++ }
		$1 == "group" && $2 == "b" { groups++ }
		$1 == "routing" && $2 == "l" && ($3 ~ /->/ || $3 ~ /^fallback[ \t]*:/) { rules++ }
		END { printf "{\"mode\":\"%s\",\"config_file\":\"%s\",\"subs\":%d,\"nodes\":%d,\"groups\":%d,\"rules\":%d}\n", mode, cfg, subs, nodes, groups, rules }
	'
}

# Keep the last few overwritten hand-written configs. The prefix leaves files
# written there by other tools alone.
backup_config() {
	local sum="$(sum_of "$CONFIG_DAE")" last f n
	mkdir -p "$BACKUP_DIR" && chmod 700 "$BACKUP_DIR" || return 1
	last="$(ls -1 "$BACKUP_DIR"/daede-*.dae 2>/dev/null | tail -n 1)"
	[ -n "$last" ] && [ "$(sum_of "$last")" = "$sum" ] && return 0
	f="$BACKUP_DIR/daede-$(date +%Y%m%d-%H%M%S).dae"
	( umask 077; cat "$CONFIG_DAE" > "$f.tmp" ) && [ "$(sum_of "$f.tmp")" = "$sum" ] && mv -f "$f.tmp" "$f" || {
		rm -f "$f.tmp"
		return 1
	}
	n="$(ls -1 "$BACKUP_DIR"/daede-*.dae | wc -l)"
	ls -1 "$BACKUP_DIR"/daede-*.dae | while [ "$n" -gt "$BACKUP_KEEP" ] && IFS= read -r f; do
		rm -f "$f"
		n=$((n - 1))
	done
	return 0
}

# ===================== generate =====================

SUB_BUF=""
NODE_BUF=""
GROUP_BUF=""
FIRST_GROUP=""

emit_sub() {
	local s="$1" tag url enabled
	config_get tag "$s" tag ""
	config_get url "$s" url ""
	config_get_bool enabled "$s" enabled 1
	[ "$enabled" = "1" ] || return 0
	url="$(sanitize "$url")"
	[ -n "$url" ] || return 0
	tag="$(dae_tag "$(sanitize "$tag")")"
	if [ -n "$tag" ]; then
		SUB_BUF="${SUB_BUF}    ${tag}: '${url}'
"
	else
		SUB_BUF="${SUB_BUF}    '${url}'
"
	fi
}

emit_node() {
	local s="$1" tag link enabled
	config_get tag "$s" tag ""
	config_get link "$s" link ""
	config_get_bool enabled "$s" enabled 1
	[ "$enabled" = "1" ] || return 0
	link="$(sanitize "$link")"
	[ -n "$link" ] || return 0
	tag="$(dae_tag "$(sanitize "$tag")")"
	if [ -n "$tag" ]; then
		NODE_BUF="${NODE_BUF}    ${tag}: '${link}'
"
	else
		NODE_BUF="${NODE_BUF}    '${link}'
"
	fi
}

emit_group() {
	local s="$1" name policy
	config_get name "$s" name ""
	config_get policy "$s" policy "min_moving_avg"
	name="$(sanitize "$name")"
	[ -n "$name" ] || return 0
	# dae fatals on duplicate outbound names; keep the first, skip later dupes
	case " $GROUP_NAMES_SEEN " in *" $name "*) return 0 ;; esac
	GROUP_NAMES_SEEN="$GROUP_NAMES_SEEN $name"
	[ -n "$FIRST_GROUP" ] || FIRST_GROUP="$name"

	GROUP_BUF="${GROUP_BUF}    ${name} {
"
	# Build the source: 'source' entries that match a subscription tag become
	# subtag(), the rest (node tags / keywords) become name(). Old filter_sub /
	# filter_node configs still work as a fallback when 'source' is unset.
	SUBS_ACC=""; NODES_ACC=""; KW_ACC=""; REG_ACC=""; EXC_ACC=""
	# source: new field, else old filter_sub (decoupled from the name filter so
	# editing one never silently drops the other)
	config_list_foreach "$s" source _collect_source
	[ -z "$SUBS_ACC" ] && [ -z "$NODES_ACC" ] && config_list_foreach "$s" filter_sub _collect_source
	# region / name_filter / exclude_filter narrow the subscription pool (AND);
	# hand-picked nodes stay in unconditionally.
	config_list_foreach "$s" region _collect_region
	config_list_foreach "$s" name_filter _collect_kw
	[ -z "$KW_ACC" ] && config_list_foreach "$s" filter_node _collect_kw
	config_list_foreach "$s" exclude_filter _collect_exclude

	local pred=""
	# Always exclude airport metadata/info pseudo-nodes on subscription/pool groups
	# so dae never picks "剩余流量 / 过期时间" as DNS/proxy dialer on startup.
	local info_exc="!name(regex: '${INFO_EXCLUDE}')"
	[ -n "$REG_ACC" ] && pred="${pred:+${pred} && }name(regex: '${REG_ACC}')"
	[ -n "$KW_ACC" ]  && pred="${pred:+${pred} && }name(${KW_ACC})"
	[ -n "$EXC_ACC" ] && pred="${pred:+${pred} && }${EXC_ACC}"

	local emitted=0
	# multiple filter lines = OR, so subtag and name lines union the sources
	if [ -n "$SUBS_ACC" ]; then
		GROUP_BUF="${GROUP_BUF}        filter: subtag(${SUBS_ACC}) && ${info_exc}${pred:+ && ${pred}}
"
		emitted=1
	fi
	if [ -n "$NODES_ACC" ]; then
		GROUP_BUF="${GROUP_BUF}        filter: name(${NODES_ACC})
"
		emitted=1
	fi
	# filters with no source narrow the whole node pool
	if [ "$emitted" = 0 ]; then
		GROUP_BUF="${GROUP_BUF}        filter: ${info_exc}${pred:+ && ${pred}}
"
	fi
	GROUP_BUF="${GROUP_BUF}        policy: ${policy}
    }
"
	SUBS_ACC=""; NODES_ACC=""; KW_ACC=""; REG_ACC=""; EXC_ACC=""
}

SUBS_ACC=""
NODES_ACC=""
KW_ACC=""
REG_ACC=""
EXC_ACC=""
INFO_EXCLUDE='官网|剩余|流量|套餐|免费|订阅|到期|过期|重置|直连|续费|应急|公告|通知|网址|客服|Expire|Traffic'
# Subscription tags, space-padded for membership tests (" tag " match).
SUB_TAGS=""
collect_subtag() {
	local t; config_get t "$1" tag ""
	t="$(dae_tag "$(sanitize "$t")")"
	[ -n "$t" ] && SUB_TAGS="${SUB_TAGS} ${t} "
}
is_subtag() {
	case "$SUB_TAGS" in *" $1 "*) return 0 ;; *) return 1 ;; esac
}
# Manual node tags, slugged the same way emit_node writes them, so a group
# that picks a node by its (possibly CJK) tag matches the name dae sees.
NODE_TAGS=""
collect_nodetag() {
	local t enabled
	config_get_bool enabled "$1" enabled 1
	[ "$enabled" = "1" ] || return 0
	config_get t "$1" tag ""
	t="$(dae_tag "$(sanitize "$t")")"
	[ -n "$t" ] && NODE_TAGS="${NODE_TAGS} ${t} "
}
is_nodetag() {
	case "$NODE_TAGS" in *" $1 "*) return 0 ;; *) return 1 ;; esac
}
# dae filter args are bare only for plain identifiers; anything with regex
# chars / CJK / spaces must be wrapped as regex: '...' or the lexer chokes.
filter_arg() {
	case "$1" in
		*[!A-Za-z0-9_]*) printf "regex: '%s'" "$1" ;;
		*)               printf '%s' "$1" ;;
	esac
}
# name-filter args do substring matching: regex metachars -> regex:, else keyword:.
# Intentionally stricter than filter_arg: a plain CJK keyword here stays a
# substring `keyword:` match, whereas filter_arg wraps any non-word char as regex.
kw_arg() {
	if printf '%s' "$1" | grep -q '[][|().*+?^$\\]'; then
		printf "regex: '%s'" "$1"
	else
		printf "keyword: '%s'" "$1"
	fi
}
region_regex() {
	case "$1" in
		HK|hk) printf '%s' 'HK|Hong\s*Kong|香港|港' ;;
		TW|tw) printf '%s' 'TW|Taiwan|台湾|台|新北|台北|彰化' ;;
		JP|jp) printf '%s' 'JP|Japan|日本|东京|大阪|埼玉' ;;
		SG|sg) printf '%s' 'SG|Singapore|新加坡|狮城' ;;
		US|us) printf '%s' 'US|United\s*States|美国|美|硅谷|洛杉矶|西雅图|圣何塞' ;;
		KR|kr) printf '%s' 'KR|Korea|韩国|首尔|韩' ;;
		DE|de) printf '%s' 'DE|Germany|德国|法兰克福' ;;
		UK|uk) printf '%s' 'UK|GB|Britain|英国|伦敦' ;;
	esac
}
# classify a source entry: subscription tag -> subtag bucket, else name bucket
_collect_source() {
	local v="$(sanitize "$1")"
	[ -n "$v" ] || return 0
	# subscription refs resolve to the (ASCII) dae tag; node-name refs keep the
	# original text (matched as a quoted regex against node names)
	local dt="$(dae_tag "$v")"
	if is_subtag "$dt"; then
		SUBS_ACC="${SUBS_ACC:+$SUBS_ACC, }$(filter_arg "$dt")"
	elif is_nodetag "$dt"; then
		NODES_ACC="${NODES_ACC:+$NODES_ACC, }$(filter_arg "$dt")"
	else
		NODES_ACC="${NODES_ACC:+$NODES_ACC, }$(filter_arg "$v")"
	fi
}
_collect_region() {
	local pat="$(region_regex "$(sanitize "$1")")"
	[ -n "$pat" ] || return 0
	REG_ACC="${REG_ACC:+${REG_ACC}|}${pat}"
}
_collect_kw() {
	local v="$(sanitize "$1")"
	[ -n "$v" ] || return 0
	KW_ACC="${KW_ACC:+$KW_ACC, }$(kw_arg "$v")"
}
_collect_exclude() {
	local v="$(sanitize "$1")"
	[ -n "$v" ] || return 0
	EXC_ACC="${EXC_ACC:+${EXC_ACC} && }!name($(kw_arg "$v"))"
}
has_group() {
	case " $GROUP_NAMES_SEEN " in *" $1 "*) return 0 ;; *) return 1 ;; esac
}
is_builtin_outbound() {
	case "$1" in direct|block|must_direct|must_rules) return 0 ;; *) return 1 ;; esac
}

# Render the UCI form to $1.
render() {
	config_load dae

	# global overridable knobs (fall back to defaults)
	local dial_mode log_level wan_interface lan_interface
	config_get dial_mode config dial_mode "domain"
	config_get log_level config log_level "info"
	config_get wan_interface config wan_interface "auto"
	config_get lan_interface config lan_interface "br-lan"

	SUB_BUF=""; NODE_BUF=""; GROUP_BUF=""; FIRST_GROUP=""; GROUP_NAMES_SEEN=""
	SUB_TAGS=""; NODE_TAGS=""
	config_foreach collect_subtag subscription
	config_foreach collect_nodetag node
	config_foreach emit_sub subscription
	config_foreach emit_node node
	config_foreach emit_group group

	# fall back to a default group when none defined
	if [ -z "$GROUP_BUF" ]; then
		GROUP_BUF="    proxy {
        filter: !name(regex: '${INFO_EXCLUDE}')
        policy: min_moving_avg
    }
"
		FIRST_GROUP="proxy"
		GROUP_NAMES_SEEN=" proxy"
	fi

	# routing / dns singletons
	local private_direct cn_direct block_ads fallback cn_up fb_up response_ttl
	local ai_split ai_group media_split media_group tg_split tg_group steam_direct bt_direct block_quic
	config_get_bool private_direct routing private_direct 1
	config_get_bool cn_direct routing cn_direct 1
	config_get_bool block_ads routing block_ads 0
	config_get_bool ai_split routing ai_split 0
	config_get ai_group routing ai_group "ai_service"
	config_get_bool media_split routing media_split 0
	config_get media_group routing media_group "streaming"
	config_get_bool tg_split routing tg_split 0
	config_get tg_group routing tg_group "$FIRST_GROUP"
	config_get_bool steam_direct routing steam_direct 0
	config_get_bool bt_direct routing bt_direct 0
	config_get_bool block_quic routing block_quic 0
	config_get fallback routing fallback "$FIRST_GROUP"
	[ -n "$fallback" ] || fallback="$FIRST_GROUP"
	fallback="$(sanitize "$fallback")"
	ai_group="$(sanitize "$ai_group")"
	[ -n "$ai_group" ] || ai_group="ai_service"
	media_group="$(sanitize "$media_group")"
	[ -n "$media_group" ] || media_group="streaming"

	# Auto-create missing scenario groups so enabling a routing pack always validates.
	if [ "$ai_split" = "1" ] && ! has_group "$ai_group" && ! is_builtin_outbound "$ai_group"; then
		GROUP_BUF="${GROUP_BUF}    ${ai_group} {
        filter: !name(regex: '${INFO_EXCLUDE}') && !name(regex: 'HK|Hong\\s*Kong|香港|港')
        policy: min_moving_avg
    }
"
		GROUP_NAMES_SEEN="$GROUP_NAMES_SEEN $ai_group"
	fi
	if [ "$media_split" = "1" ] && ! has_group "$media_group" && ! is_builtin_outbound "$media_group"; then
		GROUP_BUF="${GROUP_BUF}    ${media_group} {
        filter: !name(regex: '${INFO_EXCLUDE}')
        policy: min_moving_avg
    }
"
		GROUP_NAMES_SEEN="$GROUP_NAMES_SEEN $media_group"
	fi
	# A renamed/deleted group leaves a stale routing.fallback (seeded as
	# 'proxy'); dae rejects an unknown outbound, so fall back to the first group.
	if ! has_group "$fallback" && ! is_builtin_outbound "$fallback"; then
		fallback="$FIRST_GROUP"
	fi
	tg_group="$(sanitize "$tg_group")"
	[ -n "$tg_group" ] || tg_group="$fallback"
	if [ "$tg_split" = "1" ] && ! has_group "$tg_group" && ! is_builtin_outbound "$tg_group"; then
		GROUP_BUF="${GROUP_BUF}    ${tg_group} {
        filter: !name(regex: '${INFO_EXCLUDE}')
        policy: min_moving_avg
    }
"
		GROUP_NAMES_SEEN="$GROUP_NAMES_SEEN $tg_group"
	fi
	config_get cn_up dns cn_upstream "tcp+udp://dns.alidns.com:53"
	config_get fb_up dns fallback_upstream "tcp+udp://dns.google:53"
	config_get response_ttl dns response_ttl "0"
	cn_up="$(sanitize "$cn_up")"
	fb_up="$(sanitize "$fb_up")"
	case "$response_ttl" in
		''|*[!0-9]*) response_ttl=0 ;;
	esac

	{
		echo "# 本配置由 luci-app-daede 表单自动生成，再次保存表单会覆盖你的手动修改。"
		echo "global {"
		echo "    tproxy_port: 12345"
		echo "    tproxy_port_protect: true"
		echo "    so_mark_from_dae: 0"
		echo "    log_level: ${log_level}"
		[ -n "$lan_interface" ] && echo "    lan_interface: ${lan_interface}"
		echo "    wan_interface: ${wan_interface}"
		echo "    auto_config_kernel_parameter: true"
		echo "    dial_mode: ${dial_mode}"
		echo "    bootstrap_resolver: '119.29.29.29:53'"
		echo "    tcp_check_url: 'http://cp.cloudflare.com,1.1.1.1,2606:4700:4700::1111'"
		echo "    udp_check_dns: 'dns.google:53,8.8.8.8,2001:4860:4860::8888'"
		echo "    check_interval: 30s"
		echo "    check_tolerance: 50ms"
		echo "}"
		echo ""

		if [ -n "$SUB_BUF" ]; then
			echo "subscription {"
			printf '%s' "$SUB_BUF"
			echo "}"
			echo ""
		fi

		if [ -n "$NODE_BUF" ]; then
			echo "node {"
			printf '%s' "$NODE_BUF"
			echo "}"
			echo ""
		fi

		echo "dns {"
		echo "    ipversion_prefer: 4"
		[ "$response_ttl" -gt 0 ] && echo "    response_ttl: ${response_ttl}"
		echo "    upstream {"
		echo "        cndns: '${cn_up}'"
		echo "        fallbackdns: '${fb_up}'"
		echo "    }"
		echo "    routing {"
		echo "        request {"
		[ "$block_ads" = "1" ] && echo "            qname(geosite:category-ads-all) -> reject"
		echo "            qname(suffix:googleapis.cn) -> fallbackdns"
		echo "            qname(geosite:cn, geosite:microsoft@cn, geosite:apple@cn) -> cndns"
		echo "            fallback: fallbackdns"
		echo "        }"
		echo "        response {"
		echo "            upstream(fallbackdns) && ip(geoip:cn) -> cndns"
		echo "            fallback: accept"
		echo "        }"
		echo "    }"
		echo "}"
		echo ""

		echo "group {"
		printf '%s' "$GROUP_BUF"
		echo "}"
		echo ""

		echo "routing {"
		echo "    pname(NetworkManager) -> direct"
		echo "    pname(AdGuardHome, mosdns, mihomo, sing-box, clash, frpc, xray, v2ray) -> must_direct"
		# DSCP 4 bypasses TPROXY directly in eBPF (used by BT clients and node-speedtest.sh).
		echo "    dscp(4) -> must_direct"
		# multicast / broadcast direct (geoip:private doesn't cover these)
		echo "    dip(224.0.0.0/3) -> direct"
		echo "    dip(255.255.255.255/32) -> direct"
		echo "    dip('ff00::/8') -> direct"
		[ "$private_direct" = "1" ] && echo "    dip(geoip:private) -> direct"
		# NTP time sync direct
		echo "    l4proto(udp) && dport(123) -> direct"
		# OS connectivity checks direct (avoid captive-portal false positives)
		echo "    domain(connectivitycheck.gstatic.com) -> direct"
		echo "    domain(msftconnecttest.com) -> direct"
		echo "    domain(suffix:googleapis.cn) -> ${fallback}"
		if [ "$steam_direct" = "1" ] || [ "$bt_direct" = "1" ]; then
			echo "    pname(qbittorrent, transmission-da, aria2c) -> must_direct"
		fi
		[ "$steam_direct" = "1" ] && echo "    domain(geosite:steam@cn, suffix:steamcontent.com) -> direct"
		[ "$block_quic" = "1" ] && echo "    l4proto(udp) && dport(443) && !dip(geoip:cn) -> block"
		[ "$ai_split" = "1" ] && echo "    domain(geosite:openai, suffix:chatgpt.com, suffix:oaistatic.com, suffix:oaiusercontent.com, geosite:anthropic, suffix:claude.ai, suffix:claude.com, suffix:claudeusercontent.com, suffix:clau.de, geosite:google-gemini, suffix:gemini.google.com, suffix:generativelanguage.googleapis.com, suffix:notebooklm.google, suffix:cursor.sh, suffix:cursor.com, geosite:category-ai-!cn) -> ${ai_group}"
		[ "$media_split" = "1" ] && echo "    domain(geosite:netflix, geosite:disney, geosite:youtube, geosite:spotify, geosite:bahamut) -> ${media_group}"
		if [ "$tg_split" = "1" ]; then
			echo "    domain(geosite:telegram) -> ${tg_group}"
			echo "    dip(geoip:telegram) -> ${tg_group}"
		else
			echo "    domain(geosite:telegram) -> ${fallback}"
			echo "    dip(geoip:telegram) -> ${fallback}"
		fi
		if [ "$cn_direct" = "1" ]; then
			echo "    domain(geosite:microsoft@cn, geosite:apple@cn) -> direct"
			echo "    dip(geoip:cn) -> direct"
			echo "    domain(geosite:cn) -> direct"
		fi
		[ "$block_ads" = "1" ] && echo "    domain(geosite:category-ads-all) -> block"
		config_list_foreach routing custom _emit_custom
		echo "    fallback: ${fallback}"
		echo "}"
	} > "$1"
}

generate() {
	local force="$1" cur_cfg="$(active_config)" is_form=0 before target staged out

	is_form_config && is_form=1
	if [ "$force" != force ] && { [ "$is_form" = 0 ] || [ "$cur_cfg" != "$CONFIG_DAE" ]; }; then
		echo "manual config" >&2
		return 3
	fi
	before="$(sum_of "$CONFIG_DAE")"

	TMP_GEN="$(mktemp /tmp/dae-gen.XXXXXX)" || { echo "cannot create temp file" >&2; return 1; }
	render "$TMP_GEN"
	chmod 600 "$TMP_GEN"  # dae rejects world/group-accessible config files

	# overwrite live config only if validation passes
	mv "$TMP_GEN" "$TMP_GEN.dae" && TMP_GEN="$TMP_GEN.dae"  # dae requires the .dae suffix
	out="$(DAE_LOCATION_ASSET="/usr/share/v2ray" "$DAE_BIN" validate -c "$TMP_GEN" 2>&1)"
	if [ $? -ne 0 ]; then
		echo "validate failed: $(echo "$out" | head -1)" >&2
		rm -f "$TMP_GEN"
		return 1
	fi

	mkdir -p /etc/dae
	if [ "$(sum_of "$CONFIG_DAE")" != "$before" ]; then
		echo "config.dae changed meanwhile, try again" >&2
		rm -f "$TMP_GEN"
		return 1
	fi
	if [ "$is_form" = 0 ] && ! backup_config; then
		echo "backup failed, config.dae left unchanged" >&2
		rm -f "$TMP_GEN"
		return 1
	fi

	# Replace atomically so a full disk cannot truncate the live config.
	target="$(readlink -f "$CONFIG_DAE" 2>/dev/null)"
	[ -n "$target" ] || target="$CONFIG_DAE"
	staged="$target.new"
	if ! ( umask 077; cat "$TMP_GEN" > "$staged" ) || [ "$(sum_of "$staged")" != "$(sum_of "$TMP_GEN")" ] ||
		! chmod 600 "$staged" || ! mv -f "$staged" "$target"; then
		echo "write failed, config.dae left unchanged" >&2
		rm -f "$staged" "$TMP_GEN"
		return 1
	fi
	rm -f "$TMP_GEN"
	record_form_sum

	# Ensure /etc/init.d/dae loads the file we just generated (guards against stale paths).
	if [ "$cur_cfg" != "$CONFIG_DAE" ]; then
		uci -q set dae.config.config_file="$CONFIG_DAE"
		uci -q commit dae
	fi

	if /usr/bin/pgrep -x dae >/dev/null 2>&1; then
		if [ "$cur_cfg" != "$CONFIG_DAE" ]; then
			# a reload would re-read the old path
			"$DAE_INITD" restart >/dev/null 2>&1
		else
			"$DAE_INITD" hot_reload >/dev/null 2>&1
		fi
	fi
	echo "ok"
	return 0
}

_emit_custom() {
	local line="$(printf '%s' "$1" | tr -d '\n\r')"
	[ -n "$line" ] || return 0
	echo "    ${line}"
}

# ===================== import =====================
# Fill the UCI form from an existing config.dae subscription{}/node{} block.
# Idempotent: wipe same-type sections first, then rebuild from file.

import_block() {
	# $1=block name (subscription|node)  $2=uci section type  $3=link/url field
	local block="$1" stype="$2" field="$3"
	dae_blocks "$(active_config)" | awk -F '\t' -v blk="$block" '
		$1 == blk && $2 == "l" { sub(/^[^\t]*\tl\t/, ""); print }
	' | while IFS= read -r line; do
		tag=""; val=""
		case "$line" in
			\'*|\"*)
				# starts with a quote -> untagged link
				val="$line"
				;;
			[A-Za-z0-9_]*:*)
				# identifier ':' link -> tagged (split on first colon)
				tag="$(printf '%s' "$line" | sed "s/[[:space:]]*:.*//")"
				val="$(printf '%s' "$line" | sed "s/^[^:]*:[[:space:]]*//")"
				;;
			*)
				val="$line"
				;;
		esac
		# strip surrounding quotes
		val="$(printf '%s' "$val" | sed "s/^['\"]//; s/['\"]$//")"
		[ -n "$val" ] || continue
		# skip dae example placeholders (ss://LINK, server-ip:port, localhost:1080 ...)
		case "$val" in
			*://LINK|*LINK*|*server-ip*|*://localhost:*|*example.com*) continue ;;
		esac
		sid="$(uci add dae "$stype")"
		[ -n "$tag" ] && uci set "dae.$sid.tag=$tag"
		uci set "dae.$sid.$field=$val"
		uci set "dae.$sid.enabled=1"
	done
}

do_import() {
	[ -f "$(active_config)" ] || { echo "no config.dae" >&2; return 1; }
	while uci -q delete dae.@subscription[0] >/dev/null 2>&1; do :; done
	while uci -q delete dae.@node[0] >/dev/null 2>&1; do :; done
	import_block subscription subscription url
	import_block node node link
	uci commit dae
	echo "ok"
}

# Converter writes a batch of share links to a local file that dae reads as a
# file:// subscription, so a converted airport is one subscription instead of
# hundreds of manual nodes. $1=id (airport id), reads links from SUB_STAGE.
# id is restricted to [A-Za-z0-9_] to keep the path inside SUBS_DIR.
do_write_sub() {
	local id="$1"
	case "$id" in ''|*[!A-Za-z0-9_]*) echo "bad id" >&2; return 2 ;; esac
	[ -f "$SUB_STAGE" ] || { echo "no staged data" >&2; return 1; }
	mkdir -p "$SUBS_DIR"
	# dae rejects subscription/config files readable by group/other (needs <=0640)
	cp "$SUB_STAGE" "$SUBS_DIR/$id.sub.tmp" || { echo "write failed" >&2; return 1; }
	chmod 0600 "$SUBS_DIR/$id.sub.tmp"
	mv "$SUBS_DIR/$id.sub.tmp" "$SUBS_DIR/$id.sub"
	rm -f "$SUB_STAGE"
	echo "ok"
}

do_delete_sub() {
	local id="$1"
	case "$id" in ''|*[!A-Za-z0-9_]*) return 0 ;; esac
	rm -f "$SUBS_DIR/$id.sub"
	echo "ok"
}

# ===================== entry =====================

case "$1" in
	generate)   generate "$2" ;;
	mode)       print_mode ;;
	import)     do_import ;;
	write-sub)  do_write_sub "$2" ;;
	delete-sub) do_delete_sub "$2" ;;
	*) echo "usage: $0 {generate [force]|mode|import|write-sub <id>|delete-sub <id>}" >&2; exit 2 ;;
esac
