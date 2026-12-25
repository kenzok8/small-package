#!/bin/sh

PID_FILE="/var/run/syspulse-portal/syspulse_psportal.pid"
STATE_DIR="/var/run/portalbitrate"
STATUS_FILE="$STATE_DIR/status.json"
STATUS_DIAG_FILE="$STATE_DIR/status.diag.json"
LOG_FILE="$STATE_DIR/engine.log"
GRO_STATE_FILE="$STATE_DIR/gro_orig.state"
NFQ_STATE_FILE="$STATE_DIR/nfq_install.state"
NFQ_LOG_FILE="$STATE_DIR/nfq_install.log"
NFQ_LOCK_DIR="$STATE_DIR/nfq_install.lock"
PKG_VERSION="0.1.1"

has_cmd() {
	command -v "$1" >/dev/null 2>&1
}

read_proc_val() {
	if [ -r "$1" ]; then
		tr -d '\r\n\000' < "$1" 2>/dev/null || true
	fi
}

is_valid_ipv4() {
	[ -n "$1" ] || return 1
	printf '%s\n' "$1" | awk -F. '
		BEGIN { ok = 0 }
		NR == 1 && NF == 4 {
			ok = 1
			for (i = 1; i <= 4; i++) {
				if ($i !~ /^[0-9]+$/ || $i + 0 < 0 || $i + 0 > 255) { ok = 0; break }
			}
			if (ok) {
				a = $1 + 0; b = $2 + 0
				if (a == 0 || a == 127 || a >= 224) ok = 0
				if (a == 169 && b == 254) ok = 0
			}
		}
		NR > 1 { ok = 0 }
		END { exit (ok ? 0 : 1) }
	'
}

normalize_mac() {
	printf '%s' "$1" | tr 'A-F-' 'a-f:' | awk '
		/^[0-9a-f][0-9a-f]:[0-9a-f][0-9a-f]:[0-9a-f][0-9a-f]:[0-9a-f][0-9a-f]:[0-9a-f][0-9a-f]:[0-9a-f][0-9a-f]$/ { print $0; exit 0 }
		{ exit 1 }
	'
}

json_clean() {
	printf '%s' "$1" | tr -d '\r\n"\\'
}

get_alive_pid() {
	[ -f "$PID_FILE" ] || return 1
	pid=$(tr -cd '0-9' < "$PID_FILE" 2>/dev/null || true)
	[ -n "$pid" ] && [ "$pid" -gt 1 ] 2>/dev/null || return 1
	kill -0 "$pid" 2>/dev/null || return 1
	if [ -r "/proc/$pid/comm" ]; then
		comm=$(cat "/proc/$pid/comm" 2>/dev/null || true)
		case "$comm" in
			portal_engine*) ;;
			*) return 1 ;;
		esac
	fi
	echo "$pid"
	return 0
}

has_nfqueue_support() {
	if grep -qE '^(nft_queue|nfnetlink_queue|xt_NFQUEUE)[[:space:]]' /proc/modules 2>/dev/null; then
		echo 1
		return 0
	fi
	krel=$(uname -r 2>/dev/null || true)
	if [ -n "$krel" ] && find "/lib/modules/$krel" -type f \( -name "nft_queue.ko*" -o -name "nfnetlink_queue.ko*" -o -name "xt_NFQUEUE.ko*" \) 2>/dev/null | grep -q .; then
		echo 1
		return 0
	fi
	echo 0
	return 0
}

detect_pkg_mgr() {
	if has_cmd apk; then
		echo "apk"
	elif has_cmd opkg; then
		echo "opkg"
	else
		echo "none"
	fi
}

is_cross_subnet() {
	_cs_iface="${1:-}"
	_cs_ps5="${2:-}"
	_cs_portal="${3:-}"
	if ! is_valid_ipv4 "$_cs_ps5" || ! is_valid_ipv4 "$_cs_portal" || [ "$_cs_ps5" = "$_cs_portal" ] || [ ! -d "/sys/class/net/$_cs_iface" ] || ! has_cmd ip; then
		echo 0
		return 0
	fi
	_cs_rp=$(ip -4 route get "$_cs_ps5" 2>/dev/null | head -n 1 || true)
	_cs_rt=$(ip -4 route get "$_cs_portal" 2>/dev/null | head -n 1 || true)
	_cs_dp=$(printf '%s\n' "$_cs_rp" | awk '{for(i=1;i<NF;i++) if($i=="dev"){print $(i+1); exit}}')
	_cs_dt=$(printf '%s\n' "$_cs_rt" | awk '{for(i=1;i<NF;i++) if($i=="dev"){print $(i+1); exit}}')
	_cs_gp=$(printf '%s\n' "$_cs_rp" | awk '{for(i=1;i<NF;i++) if($i=="via"){print $(i+1); exit}}')
	_cs_gt=$(printf '%s\n' "$_cs_rt" | awk '{for(i=1;i<NF;i++) if($i=="via"){print $(i+1); exit}}')
	if [ "$_cs_dp" = "$_cs_iface" ] && [ "$_cs_dt" = "$_cs_iface" ] && [ -z "$_cs_gp" ] && [ -z "$_cs_gt" ]; then
		echo 0
	elif [ -n "$_cs_gp" ] && [ -n "$_cs_gt" ] && [ "$_cs_dp" = "$_cs_dt" ] && [ "$_cs_dp" != "$_cs_iface" ]; then
		echo 0
	else
		echo 1
	fi
}

cmd_install_nfqueue_start() {
	mkdir -p "$STATE_DIR"
	if [ "$(has_nfqueue_support)" = "1" ]; then
		printf 'done\n' > "$NFQ_STATE_FILE"
		printf '{"ok":true,"status":"done","already":true}\n'
		return 0
	fi
	_pm=$(detect_pkg_mgr)
	if [ "$_pm" = "none" ]; then
		printf '{"ok":false,"error":"no_pkg_mgr"}\n'
		return 0
	fi
	if ! mkdir "$NFQ_LOCK_DIR" 2>/dev/null; then
		_lpid=$(tr -cd '0-9' < "$NFQ_LOCK_DIR/pid" 2>/dev/null || true)
		if [ -n "$_lpid" ] && kill -0 "$_lpid" 2>/dev/null; then
			printf '{"ok":true,"status":"running","already_running":true}\n'
			return 0
		fi
		rm -rf "$NFQ_LOCK_DIR"
		if ! mkdir "$NFQ_LOCK_DIR" 2>/dev/null; then
			printf '{"ok":false,"error":"lock_busy"}\n'
			return 0
		fi
	fi
	printf 'running\n' > "$NFQ_STATE_FILE"
	: > "$NFQ_LOG_FILE"
	(
		exec </dev/null >/dev/null 2>&1
		trap 'rm -rf "$NFQ_LOCK_DIR"' EXIT
		printf '%s\n' "$$" > "$NFQ_LOCK_DIR/pid"
		_ok=0
		if [ "$_pm" = "apk" ]; then
			printf '[apk] apk add kmod-nft-queue\n' >> "$NFQ_LOG_FILE"
			if apk add kmod-nft-queue >> "$NFQ_LOG_FILE" 2>&1; then
				_ok=1
			else
				printf '[apk] retrying after apk update...\n' >> "$NFQ_LOG_FILE"
				if apk update >> "$NFQ_LOG_FILE" 2>&1 && apk add kmod-nft-queue >> "$NFQ_LOG_FILE" 2>&1; then
					_ok=1
				fi
			fi
		elif [ "$_pm" = "opkg" ]; then
			printf '[opkg] opkg install kmod-nft-queue\n' >> "$NFQ_LOG_FILE"
			if opkg install kmod-nft-queue >> "$NFQ_LOG_FILE" 2>&1; then
				_ok=1
			else
				printf '[opkg] retrying after opkg update...\n' >> "$NFQ_LOG_FILE"
				if opkg update >> "$NFQ_LOG_FILE" 2>&1 && opkg install kmod-nft-queue >> "$NFQ_LOG_FILE" 2>&1; then
					_ok=1
				fi
			fi
		fi
		if [ "$_ok" -eq 1 ]; then
			modprobe nfnetlink_queue >> "$NFQ_LOG_FILE" 2>&1 || true
			modprobe nft_queue >> "$NFQ_LOG_FILE" 2>&1 || true
			if [ "$(has_nfqueue_support)" = "1" ]; then
				printf 'done\n' > "$NFQ_STATE_FILE"
			else
				printf 'Installed package but nft_queue/nfnetlink_queue kernel module is still unavailable.\n' >> "$NFQ_LOG_FILE"
				printf 'failed\n' > "$NFQ_STATE_FILE"
			fi
		else
			printf 'failed\n' > "$NFQ_STATE_FILE"
		fi
	) &
	printf '{"ok":true,"status":"running","pkg_mgr":"%s"}\n' "$_pm"
}

cmd_install_nfqueue_status() {
	_nfq=$(has_nfqueue_support)
	_pm=$(detect_pkg_mgr)
	_st=""
	[ -r "$NFQ_STATE_FILE" ] && _st=$(tr -cd 'a-z' < "$NFQ_STATE_FILE" 2>/dev/null || true)
	[ -n "$_st" ] || _st="idle"
	if [ "$_st" = "running" ]; then
		_alive=0
		if [ -d "$NFQ_LOCK_DIR" ]; then
			_lpid=$(tr -cd '0-9' < "$NFQ_LOCK_DIR/pid" 2>/dev/null || true)
			if [ -n "$_lpid" ] && kill -0 "$_lpid" 2>/dev/null; then
				_alive=1
			fi
		fi
		if [ "$_alive" -eq 0 ]; then
			if [ "$_nfq" = "1" ]; then
				_st="done"
			else
				_st="failed"
			fi
		fi
	fi
	_log_src="/dev/null"
	[ -r "$NFQ_LOG_FILE" ] && _log_src="$NFQ_LOG_FILE"
	tail -n 20 "$_log_src" 2>/dev/null | tr -d '\000' | awk \
		-v st="$_st" \
		-v nfq="$_nfq" \
		-v pm="$_pm" '
		function jesc(s,    out, i, c, bs, q) {
			bs = sprintf("%c", 92)
			q = sprintf("%c", 34)
			out = ""
			for (i = 1; i <= length(s); i++) {
				c = substr(s, i, 1)
				if (c == bs) out = out bs bs
				else if (c == q) out = out bs q
				else if (c == "\t") out = out bs "t"
				else if (c == "\r") continue
				else if (c ~ /[\001-\010\013\014\016-\037]/) continue
				else out = out c
			}
			return out
		}
		BEGIN {
			printf "{\"status\":\"%s\",\"nfqueue_supported\":%s,\"pkg_mgr\":\"%s\",\"output\":\"",
				jesc(st), (nfq == "1" ? "true" : "false"), jesc(pm)
			first_line = 1
		}
		{
			if (!first_line) printf "\\n"
			first_line = 0
			printf "%s", jesc($0)
		}
		END {
			printf "\"}\n"
		}
	'
}

get_accel_modules() {
	if [ -r /proc/modules ]; then
		awk '
			/^(sfe|fast_classifier|shortcut_fe[^[:space:]]*|qca_nss_(sfe|ppe|ecm)[^[:space:]]*|nss|ecm|hnat|mtk_ppe|mtkhnat|fcache|ctf|nft_flow_offload)[[:space:]]/ {
				if ($1 == "nft_flow_offload" && ($3 + 0) == 0) next
				printf "%s%s", (n++ ? "," : ""), $1
			}
		' /proc/modules 2>/dev/null || true
	fi
}

cmd_write_stopped() {
	mkdir -p "$STATE_DIR"
	_iface=$(uci -q get portalbitrate.main.iface || echo br-lan)
	_bitrate=$(uci -q get portalbitrate.main.bitrate || echo 100M)
	_br_num="${_bitrate%[Mm]}"
	_mode=$(uci -q get portalbitrate.main.mode || echo direct)
	_ps5_ip=$(uci -q get portalbitrate.main.ps5_ip || true)
	_ps5_mac=$(uci -q get portalbitrate.main.ps5_mac || true)
	_portal_ip=$(uci -q get portalbitrate.main.portal_ip || true)
	_portal_mac=$(uci -q get portalbitrate.main.portal_mac || true)

	printf '{"pid":0,"state":"stopped","detail":"已停止","iface":"%s","mode":"%s","bitrate":"%s","ps5_ip":"%s","ps5_mac":"%s","portal_ip":"%s","portal_mac":"%s","guard":"none","updated":%s}\n' \
		"$(json_clean "${_iface:-br-lan}")" \
		"$(json_clean "${_mode:-direct}")" \
		"$(json_clean "${_br_num:-100}")" \
		"$(json_clean "$_ps5_ip")" \
		"$(json_clean "$_ps5_mac")" \
		"$(json_clean "$_portal_ip")" \
		"$(json_clean "$_portal_mac")" \
		"$(date +%s 2>/dev/null || echo 0)" > "${STATUS_FILE}.tmp.$$"
	mv -f "${STATUS_FILE}.tmp.$$" "$STATUS_FILE"
}

cmd_learn() {
	role="${1:-}"
	ip="${2:-}"
	mac_raw="${3:-}"
	case "$role" in
		ps5) other_key="portalbitrate.main.portal_ip" ;;
		portal) other_key="portalbitrate.main.ps5_ip" ;;
		*) return 0 ;;
	esac
	is_valid_ipv4 "$ip" || return 0
	mac=$(normalize_mac "$mac_raw" 2>/dev/null || true)
	[ -n "$mac" ] || return 0
	other_ip=$(uci -q get "$other_key" || true)
	[ "$ip" = "$other_ip" ] && return 0

	cur_ip=$(uci -q get "portalbitrate.main.${role}_ip" || true)
	cur_mac=$(uci -q get "portalbitrate.main.${role}_mac" || true)
	cur_mac_ip=$(uci -q get "portalbitrate.main.${role}_mac_ip" || true)
	changed=0
	if [ "$ip" != "$cur_ip" ]; then
		uci -q set "portalbitrate.main.${role}_ip=$ip" && changed=1
	fi
	if [ "$mac" != "$cur_mac" ]; then
		uci -q set "portalbitrate.main.${role}_mac=$mac" && changed=1
	fi
	if [ "$ip" != "$cur_mac_ip" ]; then
		uci -q set "portalbitrate.main.${role}_mac_ip=$ip" && changed=1
	fi
	[ "$changed" -eq 1 ] && uci -q commit portalbitrate || true
}

cmd_verify() {
	v_ps5_ip="${1:-}"; v_ps5_mac_raw="${2:-}"; v_portal_ip="${3:-}"; v_portal_mac_raw="${4:-}"
	is_valid_ipv4 "$v_ps5_ip" || return 0
	is_valid_ipv4 "$v_portal_ip" || return 0
	[ "$v_ps5_ip" = "$v_portal_ip" ] && return 0

	v_ps5_mac=$(normalize_mac "$v_ps5_mac_raw" 2>/dev/null || true)
	v_portal_mac=$(normalize_mac "$v_portal_mac_raw" 2>/dev/null || true)

	db_ps5_ip=$(uci -q get portalbitrate.main.ps5_ip || true)
	db_ps5_mac=$(normalize_mac "$(uci -q get portalbitrate.main.ps5_mac || true)" 2>/dev/null || true)
	db_ps5_mac_ip=$(uci -q get portalbitrate.main.ps5_mac_ip || true)
	db_portal_ip=$(uci -q get portalbitrate.main.portal_ip || true)
	db_portal_mac=$(normalize_mac "$(uci -q get portalbitrate.main.portal_mac || true)" 2>/dev/null || true)
	db_portal_mac_ip=$(uci -q get portalbitrate.main.portal_mac_ip || true)

	if [ "$v_ps5_ip" != "$db_ps5_ip" ]; then
		[ -n "$v_ps5_mac" ] && { [ -z "$db_ps5_mac" ] || [ "$v_ps5_mac" = "$db_ps5_mac" ]; } || return 0
	fi
	if [ "$v_portal_ip" != "$db_portal_ip" ]; then
		[ -n "$v_portal_mac" ] && { [ -z "$db_portal_mac" ] || [ "$v_portal_mac" = "$db_portal_mac" ]; } || return 0
	fi

	changed=0
	[ "$v_ps5_ip" != "$db_ps5_ip" ] && uci -q set "portalbitrate.main.ps5_ip=$v_ps5_ip" && changed=1
	if [ -n "$v_ps5_mac" ]; then
		[ "$v_ps5_mac" != "$db_ps5_mac" ] && uci -q set "portalbitrate.main.ps5_mac=$v_ps5_mac" && changed=1
		[ "$v_ps5_ip" != "$db_ps5_mac_ip" ] && uci -q set "portalbitrate.main.ps5_mac_ip=$v_ps5_ip" && changed=1
	fi
	[ "$v_portal_ip" != "$db_portal_ip" ] && uci -q set "portalbitrate.main.portal_ip=$v_portal_ip" && changed=1
	if [ -n "$v_portal_mac" ]; then
		[ "$v_portal_mac" != "$db_portal_mac" ] && uci -q set "portalbitrate.main.portal_mac=$v_portal_mac" && changed=1
		[ "$v_portal_ip" != "$db_portal_mac_ip" ] && uci -q set "portalbitrate.main.portal_mac_ip=$v_portal_ip" && changed=1
	fi
	[ "$changed" -eq 1 ] && uci -q commit portalbitrate || true
}

cmd_ifaces() {
	br_list=""
	other_list=""
	for p in /sys/class/net/*; do
		[ -e "$p" ] || continue
		name=${p##*/}
		case "$name" in
			lo|docker*|veth*|tun*|tap*|wg*|ppp*|sit*|gre*|gretap*|erspan*|dummy*|ip6*|teql*|ifb*|tailscale*|zt*|nikki*|mihomo*|clash*|utun*|Meta*|sing*|homeproxy*|openclash*) continue ;;
		esac
		ip_cidr=$(ip -4 addr show dev "$name" 2>/dev/null | awk '/inet /{print $2; exit}')
		[ -n "$ip_cidr" ] || continue
		if [ -d "$p/bridge" ] || [ "${name#br}" != "$name" ]; then
			br_list="${br_list}${name}|${ip_cidr};"
		else
			other_list="${other_list}${name}|${ip_cidr};"
		fi
	done

	awk -v raw="${br_list}${other_list}" '
		function jesc(s) {
			gsub(/\\/, "\\\\\\\\", s)
			gsub(/"/, "\\\\\"", s)
			gsub(/\t/, "\\t", s)
			gsub(/\r|\n/, "", s)
			return s
		}
		BEGIN {
			n = split(raw, arr, ";")
			printf "{\"ifaces\":["
			first = 1
			for (i = 1; i <= n; i++) {
				if (arr[i] == "") continue
				split(arr[i], kv, "|")
				if (!first) printf ","
				first = 0
				printf "{\"name\":\"%s\",\"cidr\":\"%s\"}", jesc(kv[1]), jesc(kv[2])
			}
			printf "]}\n"
		}
	'
}

cmd_status() {
	mkdir -p "$STATE_DIR"
	alive_pid=$(get_alive_pid 2>/dev/null || true)
	[ -n "$alive_pid" ] || alive_pid=0

	nfq=$(has_nfqueue_support)
	pkg_mgr=$(detect_pkg_mgr)
	fo=$(uci -q get firewall.@defaults[0].flow_offloading || echo 0)
	fo_hw=$(uci -q get firewall.@defaults[0].flow_offloading_hw || echo 0)
	bnf=$(read_proc_val /proc/sys/net/bridge/bridge-nf-call-iptables)
	[ -n "$bnf" ] || bnf="0"
	accel=$(get_accel_modules)

	enabled=$(uci -q get portalbitrate.main.enabled || echo 0)
	lang=$(uci -q get portalbitrate.main.lang || echo zh)
	iface=$(uci -q get portalbitrate.main.iface || echo br-lan)
	bitrate=$(uci -q get portalbitrate.main.bitrate || echo 100M)
	mode=$(uci -q get portalbitrate.main.mode || echo direct)
	stream_track=$(uci -q get portalbitrate.main.stream_track || echo 1)
	ps5_ip=$(uci -q get portalbitrate.main.ps5_ip || true)
	ps5_mac=$(uci -q get portalbitrate.main.ps5_mac || true)
	portal_ip=$(uci -q get portalbitrate.main.portal_ip || true)
	portal_mac=$(uci -q get portalbitrate.main.portal_mac || true)
	debug=$(uci -q get portalbitrate.main.debug || echo 0)
	cross_sub=$(is_cross_subnet "${iface:-br-lan}" "$ps5_ip" "$portal_ip")

	log_src="/dev/null"
	[ -r "$LOG_FILE" ] && log_src="$LOG_FILE"

	tail -n 80 "$log_src" 2>/dev/null | tr -d '\000' | awk \
		-v pid="$alive_pid" \
		-v srv_ts="$(date +%s 2>/dev/null || echo 0)" \
		-v nfq="$nfq" \
		-v csub="$cross_sub" \
		-v pm="$pkg_mgr" \
		-v fo="${fo:-0}" \
		-v fohw="${fo_hw:-0}" \
		-v bnf="$bnf" \
		-v accel="$accel" \
		-v ver="$PKG_VERSION" \
		-v en="${enabled:-0}" \
		-v lng="${lang:-zh}" \
		-v ifc="${iface:-br-lan}" \
		-v br="${bitrate:-100M}" \
		-v md="${mode:-direct}" \
		-v st_trk="${stream_track:-1}" \
		-v ps5ip="$ps5_ip" \
		-v ps5mac="$ps5_mac" \
		-v portip="$portal_ip" \
		-v portmac="$portal_mac" \
		-v dbg="${debug:-0}" \
		-v status_path="$STATUS_FILE" '
		function jesc(s,    out, i, c, bs, q) {
			bs = sprintf("%c", 92)
			q = sprintf("%c", 34)
			out = ""
			for (i = 1; i <= length(s); i++) {
				c = substr(s, i, 1)
				if (c == bs) out = out bs bs
				else if (c == q) out = out bs q
				else if (c == "\t") out = out bs "t"
				else if (c == "\r") continue
				else if (c ~ /[\001-\010\013\014\016-\037]/) continue
				else out = out c
			}
			return out
		}
		BEGIN {
			eng = "null"
			if ((getline raw_st < status_path) > 0) {
				gsub(/\r/, "", raw_st)
				if (raw_st ~ /^\{.*\}$/) eng = raw_st
			}
			close(status_path)
			printf "{\"server_ts\":%d,\"alive_pid\":%d,\"running\":%s,\"nfqueue_supported\":%s,\"cross_subnet\":%s,\"pkg_mgr\":\"%s\",\"flow_offloading\":%d,\"flow_offloading_hw\":%d,\"bridge_nf_call_iptables\":%d,\"accel_modules\":\"%s\",\"version\":\"%s\",",
				srv_ts + 0, pid + 0, (pid + 0 > 0 ? "true" : "false"), (nfq == "1" ? "true" : "false"),
				(csub == "1" ? "true" : "false"), jesc(pm),
				fo + 0, fohw + 0, bnf + 0, jesc(accel), jesc(ver)
			printf "\"config\":{\"enabled\":\"%s\",\"lang\":\"%s\",\"iface\":\"%s\",\"bitrate\":\"%s\",\"mode\":\"%s\",\"stream_track\":\"%s\",\"ps5_ip\":\"%s\",\"ps5_mac\":\"%s\",\"portal_ip\":\"%s\",\"portal_mac\":\"%s\",\"debug\":\"%s\"},",
				jesc(en), jesc(lng), jesc(ifc), jesc(br), jesc(md), jesc(st_trk), jesc(ps5ip), jesc(ps5mac), jesc(portip), jesc(portmac), jesc(dbg)
			printf "\"engine\":%s,\"log\":\"", eng
			first_line = 1
		}
		{
			if (!first_line) printf "\\n"
			first_line = 0
			printf "%s", jesc($0)
		}
		END {
			printf "\"}\n"
		}
	'
}

cmd_diag_summary() {
	mkdir -p "$STATE_DIR"
	_ts=$(date '+%Y-%m-%d %H:%M:%S' 2>/dev/null || echo "INFO")
	_iface=$(uci -q get portalbitrate.main.iface || echo br-lan)
	_bnf=$(read_proc_val /proc/sys/net/bridge/bridge-nf-call-iptables)
	_fo=$(uci -q get firewall.@defaults[0].flow_offloading || echo 0)
	_fohw=$(uci -q get firewall.@defaults[0].flow_offloading_hw || echo 0)
	_mods=$(get_accel_modules)
	_gro_mode=$(uci -q get portalbitrate.main.disable_gro || echo auto)
	[ -n "$_gro_mode" ] || _gro_mode="auto"
	_gro_sum="none"
	if [ -s "$GRO_STATE_FILE" ]; then
		_gro_sum=$(awk 'NF >= 2 { printf "%s%s:%s", (n++ ? "," : ""), $1, $2 }' "$GRO_STATE_FILE" 2>/dev/null || echo "none")
		[ -n "$_gro_sum" ] || _gro_sum="none"
	fi
	printf '[%s] [诊断] 系统=%s 内核=%s 网桥=%s bridge_nf=%s offload=%s/%s accel=%s gro=%s(%s)\n' \
		"$_ts" "$(uname -m 2>/dev/null || echo '?')" "$(uname -r 2>/dev/null || echo '?')" \
		"${_iface:-br-lan}" "${_bnf:-N/A}" "${_fo:-0}" "${_fohw:-0}" "${_mods:-none}" "$_gro_mode" "$_gro_sum" >> "$LOG_FILE" 2>/dev/null || true
}

cmd_diag() {
	echo "=== System & Kernel ==="
	cat /etc/openwrt_release 2>/dev/null || true
	uname -a 2>/dev/null || true
	echo "nfqueue_supported=$(has_nfqueue_support)"
	echo "flow_offloading=$(uci -q get firewall.@defaults[0].flow_offloading || echo 0)"
	echo "flow_offloading_hw=$(uci -q get firewall.@defaults[0].flow_offloading_hw || echo 0)"
	echo "fullcone=$(uci -q get firewall.@defaults[0].fullcone || echo 0)"
	echo "bridge_nf_call_iptables=$(read_proc_val /proc/sys/net/bridge/bridge-nf-call-iptables)"
	echo "accel_modules=$(get_accel_modules)"
	echo ""
	echo "=== UCI Config ==="
	uci -q show portalbitrate 2>/dev/null || true
	echo ""
	echo "=== Network Interfaces ==="
	ip -br addr 2>/dev/null || true
	if has_cmd ethtool; then
		_diag_iface=$(uci -q get portalbitrate.main.iface || echo br-lan)
		for _d in $(collect_bridge_devs "${_diag_iface:-br-lan}"); do
			echo "--- ethtool -k $_d (gro/lro) ---"
			ethtool -k "$_d" 2>/dev/null | grep -E 'generic-receive-offload|rx-gro-list|rx-gro-hw|large-receive-offload' || true
		done
	fi
	echo ""
	echo "=== Firewall Tables ==="
	if has_cmd nft; then
		echo "--- nft list flowtables ---"
		nft list flowtables 2>/dev/null || echo "(none)"
		echo "--- nft list table ip syspulse_portal ---"
		nft list table ip syspulse_portal 2>/dev/null || echo "(absent)"
		echo "--- nft list table ip syspulse_portal_nfq ---"
		nft list table ip syspulse_portal_nfq 2>/dev/null || echo "(absent)"
	fi
	if has_cmd iptables-save; then
		echo "--- iptables-save (SYSPULSE_PORTAL) ---"
		iptables-save 2>/dev/null | grep -E '^\*|SYSPULSE_PORTAL' | head -n 40 || true
	fi
	echo ""
	echo "=== Engine Status ==="
	echo "alive_pid=$(get_alive_pid 2>/dev/null || echo 0)"
	cat "$STATUS_FILE" 2>/dev/null || echo "(status.json not found)"
	echo ""
	echo "=== Engine Diag Funnel (status.diag.json) ==="
	cat "$STATUS_DIAG_FILE" 2>/dev/null || echo "(status.diag.json not found)"
	echo ""
	echo "=== Engine Log (last 120 lines) ==="
	if [ -r "$LOG_FILE" ]; then
		tail -n 120 "$LOG_FILE"
	else
		echo "(engine.log not found)"
	fi
}

cmd_validate() {
	_iface=$(uci -q get portalbitrate.main.iface || echo br-lan)
	[ -n "$_iface" ] || _iface="br-lan"
	if [ ! -d "/sys/class/net/$_iface" ]; then
		echo "invalid_iface"
		return 1
	fi
	_ps5=$(uci -q get portalbitrate.main.ps5_ip || true)
	_portal=$(uci -q get portalbitrate.main.portal_ip || true)
	if ! is_valid_ipv4 "$_ps5" || ! is_valid_ipv4 "$_portal"; then
		echo "invalid_ip"
		return 1
	fi
	if [ "$_ps5" = "$_portal" ]; then
		echo "same_ip"
		return 1
	fi
	echo "ok"
	return 0
}

cmd_clear_log() {
	mkdir -p "$STATE_DIR"
	: > "$LOG_FILE"
}

collect_bridge_devs() {
	local _if="$1" _p _bn _lp _lbn
	[ -n "$_if" ] || return 0
	{
		[ -d "/sys/class/net/$_if" ] && echo "$_if"
		if [ -d "/sys/class/net/$_if/brif" ]; then
			for _p in "/sys/class/net/$_if/brif"/*; do
				[ -e "$_p" ] || continue
				_bn="${_p##*/}"
				case "$_bn" in
					veth*|docker*|lo) continue ;;
				esac
				echo "$_bn"
				# Track 1-level physical parent for VLAN sub-interfaces (e.g. eth0.1 -> eth0).
				for _lp in "/sys/class/net/$_bn"/lower_*; do
					[ -e "$_lp" ] || continue
					_lbn="${_lp##*/lower_}"
					case "$_lbn" in
						veth*|docker*|lo|"") continue ;;
					esac
					[ -d "/sys/class/net/$_lbn" ] && echo "$_lbn"
				done
			done
		else
			for _lp in "/sys/class/net/$_if"/lower_*; do
				[ -e "$_lp" ] || continue
				_lbn="${_lp##*/lower_}"
				case "$_lbn" in
					veth*|docker*|lo|"") continue ;;
				esac
				[ -d "/sys/class/net/$_lbn" ] && echo "$_lbn"
			done
		fi
	} | awk '!seen[$0]++'
}

ethtool_feat_state() {
	local _info="$1" _k="$2" _line
	[ -n "$_info" ] || { echo "absent"; return 0; }
	_line=$(printf '%s\n' "$_info" | awk -v k="$_k" '$1 == (k ":") { print; exit }')
	[ -n "$_line" ] || { echo "absent"; return 0; }
	case "$_line" in
		*": on"*"[fixed]"*) echo "on_fixed" ;;
		*": on"*) echo "on" ;;
		*": off"*) echo "off" ;;
		*) echo "absent" ;;
	esac
}

record_gro_state() {
	local _dev="$1" _feat="$2"
	mkdir -p "$STATE_DIR"
	if [ ! -f "$GRO_STATE_FILE" ] || ! grep -qxF "$_dev $_feat" "$GRO_STATE_FILE" 2>/dev/null; then
		printf '%s %s\n' "$_dev" "$_feat" >> "$GRO_STATE_FILE"
	fi
}

cmd_disable_gro() {
	has_cmd ethtool || return 0
	local _if="${1:-}" _mode _dev _info _st_list _st_hw _st_lro _st_gro
	local _need_gro_fallback _pair _k _feat _st _after

	_mode=$(uci -q get portalbitrate.main.disable_gro || echo auto)
	[ -n "$_mode" ] || _mode="auto"
	case "$_mode" in
		0|off|false) return 0 ;;
	esac

	[ -n "$_if" ] || _if=$(uci -q get portalbitrate.main.iface || echo br-lan)

	for _dev in $(collect_bridge_devs "${_if:-br-lan}"); do
		_info=$(ethtool -k "$_dev" 2>/dev/null || true)
		[ -n "$_info" ] || continue

		_st_list=$(ethtool_feat_state "$_info" "rx-gro-list")
		_st_hw=$(ethtool_feat_state "$_info" "rx-gro-hw")
		_st_lro=$(ethtool_feat_state "$_info" "large-receive-offload")
		_st_gro=$(ethtool_feat_state "$_info" "generic-receive-offload")

		if [ "$_mode" = "force" ]; then
			for _pair in "rx-gro-list:rx-gro-list" "rx-gro-hw:rx-gro-hw" "large-receive-offload:lro" "generic-receive-offload:gro"; do
				_k="${_pair%%:*}"
				_feat="${_pair#*:}"
				if [ "$(ethtool_feat_state "$_info" "$_k")" = "on" ]; then
					ethtool -K "$_dev" "$_feat" off >/dev/null 2>&1 || true
					_after=$(ethtool -k "$_dev" 2>/dev/null || true)
					if [ "$(ethtool_feat_state "$_after" "$_k")" = "off" ]; then
						record_gro_state "$_dev" "$_feat"
					fi
				fi
			done
			continue
		fi

		# auto: only intervene when fraglist/HW GRO or LRO is on; keep plain TCP GRO untouched.
		case "$_st_list:$_st_hw:$_st_lro" in
			*on*) ;;
			*) continue ;;
		esac

		_need_gro_fallback=0
		for _pair in "rx-gro-list:rx-gro-list" "rx-gro-hw:rx-gro-hw" "large-receive-offload:lro"; do
			_k="${_pair%%:*}"
			_feat="${_pair#*:}"
			_st=$(ethtool_feat_state "$_info" "$_k")
			case "$_st" in
				on_fixed)
					_need_gro_fallback=1
					;;
				on)
					ethtool -K "$_dev" "$_feat" off >/dev/null 2>&1 || true
					_after=$(ethtool -k "$_dev" 2>/dev/null || true)
					if [ "$(ethtool_feat_state "$_after" "$_k")" = "off" ]; then
						record_gro_state "$_dev" "$_feat"
					else
						_need_gro_fallback=1
					fi
					;;
			esac
		done

		if [ "$_need_gro_fallback" -eq 1 ] && [ "$_st_gro" = "on" ]; then
			ethtool -K "$_dev" gro off >/dev/null 2>&1 || true
			_after=$(ethtool -k "$_dev" 2>/dev/null || true)
			if [ "$(ethtool_feat_state "$_after" "generic-receive-offload")" = "off" ]; then
				record_gro_state "$_dev" "gro"
			fi
		fi
	done
}

cmd_restore_gro() {
	has_cmd ethtool || { rm -f "$GRO_STATE_FILE"; return 0; }
	[ -r "$GRO_STATE_FILE" ] || return 0
	local _dev _feat
	# Restore gro first because NETIF_F_GRO_FRAGLIST depends on NETIF_F_GRO in the kernel.
	while read -r _dev _feat; do
		[ -n "$_dev" ] && [ "$_feat" = "gro" ] || continue
		[ -d "/sys/class/net/$_dev" ] || continue
		ethtool -K "$_dev" gro on >/dev/null 2>&1 || true
	done < "$GRO_STATE_FILE"
	while read -r _dev _feat; do
		[ -n "$_dev" ] && [ -n "$_feat" ] && [ "$_feat" != "gro" ] || continue
		[ -d "/sys/class/net/$_dev" ] || continue
		ethtool -K "$_dev" "$_feat" on >/dev/null 2>&1 || true
	done < "$GRO_STATE_FILE"
	rm -f "$GRO_STATE_FILE"
}

cmd_diag_poll() {
	mkdir -p "$STATE_DIR"
	alive_pid=$(get_alive_pid 2>/dev/null || true)
	[ -n "$alive_pid" ] || alive_pid=0
	srv_ts=$(date +%s 2>/dev/null || echo 0)

	iface=$(uci -q get portalbitrate.main.iface || echo br-lan)
	bitrate=$(uci -q get portalbitrate.main.bitrate || echo 100M)
	mode=$(uci -q get portalbitrate.main.mode || echo direct)
	stream_track=$(uci -q get portalbitrate.main.stream_track || echo 1)
	ps5_ip=$(uci -q get portalbitrate.main.ps5_ip || true)
	portal_ip=$(uci -q get portalbitrate.main.portal_ip || true)
	enabled=$(uci -q get portalbitrate.main.enabled || echo 0)

	log_src="/dev/null"
	[ -r "$LOG_FILE" ] && log_src="$LOG_FILE"

	tail -n 100 "$log_src" 2>/dev/null | tr -d '\000' | awk \
		-v pid="$alive_pid" \
		-v srv_ts="${srv_ts:-0}" \
		-v en="${enabled:-0}" \
		-v ifc="${iface:-br-lan}" \
		-v br="${bitrate:-100M}" \
		-v md="${mode:-direct}" \
		-v st_trk="${stream_track:-1}" \
		-v ps5ip="$ps5_ip" \
		-v portip="$portal_ip" \
		-v status_path="$STATUS_FILE" \
		-v diag_path="$STATUS_DIAG_FILE" '
		function jesc(s,    out, i, c, bs, q) {
			bs = sprintf("%c", 92)
			q = sprintf("%c", 34)
			out = ""
			for (i = 1; i <= length(s); i++) {
				c = substr(s, i, 1)
				if (c == bs) out = out bs bs
				else if (c == q) out = out bs q
				else if (c == "\t") out = out bs "t"
				else if (c == "\r") continue
				else if (c ~ /[\001-\010\013\014\016-\037]/) continue
				else out = out c
			}
			return out
		}
		BEGIN {
			eng = "null"
			if ((getline raw_st < status_path) > 0) {
				gsub(/\r/, "", raw_st)
				if (raw_st ~ /^\{.*\}$/) eng = raw_st
			}
			close(status_path)
			df = "null"
			if ((getline raw_df < diag_path) > 0) {
				gsub(/\r/, "", raw_df)
				if (raw_df ~ /^\{.*\}$/) df = raw_df
			}
			close(diag_path)
			printf "{\"server_ts\":%d,\"alive_pid\":%d,\"running\":%s,",
				srv_ts + 0, pid + 0, (pid + 0 > 0 ? "true" : "false")
			printf "\"config\":{\"enabled\":\"%s\",\"iface\":\"%s\",\"bitrate\":\"%s\",\"mode\":\"%s\",\"stream_track\":\"%s\",\"ps5_ip\":\"%s\",\"portal_ip\":\"%s\"},",
				jesc(en), jesc(ifc), jesc(br), jesc(md), jesc(st_trk), jesc(ps5ip), jesc(portip)
			printf "\"engine\":%s,\"diag_funnel\":%s,\"log\":\"", eng, df
			first_line = 1
		}
		{
			if (!first_line) printf "\\n"
			first_line = 0
			printf "%s", jesc($0)
		}
		END {
			printf "\"}\n"
		}
	' || printf '{"server_ts":%s,"alive_pid":0,"running":false,"config":{},"engine":null,"diag_funnel":null,"log":""}\n' "${srv_ts:-0}"
}

emit_diag_check_json() {
	_J_ID="$1" _J_ST="$2" _J_SZH="$3" _J_SEN="$4" _J_DT="$5" awk '
		function jesc(s,    out, i, c, bs, q) {
			bs = sprintf("%c", 92)
			q = sprintf("%c", 34)
			out = ""
			for (i = 1; i <= length(s); i++) {
				c = substr(s, i, 1)
				if (c == bs) out = out bs bs
				else if (c == q) out = out bs q
				else if (c == "\t") out = out bs "t"
				else if (c == "\r") continue
				else if (c == "\n") out = out bs "n"
				else if (c ~ /[\001-\010\013\014\016-\037]/) continue
				else out = out c
			}
			return out
		}
		BEGIN {
			printf "{\"id\":\"%s\",\"status\":\"%s\",\"summary_zh\":\"%s\",\"summary_en\":\"%s\",\"detail\":\"%s\"}",
				jesc(ENVIRON["_J_ID"]), jesc(ENVIRON["_J_ST"]), jesc(ENVIRON["_J_SZH"]), jesc(ENVIRON["_J_SEN"]), jesc(ENVIRON["_J_DT"])
		}
	'
}

lookup_arp_mac() {
	_lip="$1"
	[ -n "$_lip" ] && [ -r /proc/net/arp ] || return 0
	awk -v ip="$_lip" '
		NR > 1 && $1 == ip && $3 != "0x0" {
			m = tolower($4)
			if (m != "00:00:00:00:00:00" && m ~ /^[0-9a-f][0-9a-f]:/) { print m; exit }
		}
	' /proc/net/arp 2>/dev/null || true
}

lookup_lease_mac() {
	_lip="$1"
	[ -n "$_lip" ] && [ -r /tmp/dhcp.leases ] || return 0
	awk -v ip="$_lip" '
		$3 == ip && $2 != "" { print tolower($2); exit }
	' /tmp/dhcp.leases 2>/dev/null || true
}

json_extract_field() {
	_json="$1"
	_key="$2"
	if has_cmd jsonfilter; then
		printf '%s' "$_json" | jsonfilter -e "@.${_key}" 2>/dev/null || true
		return 0
	fi
	printf '%s' "$_json" | awk -v k="$_key" '
		{
			p = "\"" k "\":\""
			idx = index($0, p)
			if (idx > 0) {
				s = substr($0, idx + length(p))
				q = index(s, "\"")
				if (q > 0) { print substr(s, 1, q - 1); exit }
			}
			p2 = "\"" k "\":"
			idx2 = index($0, p2)
			if (idx2 > 0) {
				s2 = substr($0, idx2 + length(p2))
				sub(/^[[:space:]]+/, "", s2)
				if (match(s2, /^-?[0-9]+(\.[0-9]+)?/)) {
					print substr(s2, RSTART, RLENGTH)
					exit
				}
			}
		}
	' 2>/dev/null || true
}

cmd_diag_static() {
	_srv_ts=$(date +%s 2>/dev/null || echo 0)
	_iface=$(uci -q get portalbitrate.main.iface || echo br-lan)
	[ -n "$_iface" ] || _iface="br-lan"
	_mode=$(uci -q get portalbitrate.main.mode || echo direct)
	[ -n "$_mode" ] || _mode="direct"
	_bitrate=$(uci -q get portalbitrate.main.bitrate || echo 100M)
	[ -n "$_bitrate" ] || _bitrate="100M"
	_ps5_ip=$(uci -q get portalbitrate.main.ps5_ip || true)
	_portal_ip=$(uci -q get portalbitrate.main.portal_ip || true)
	_saved_ps5_mac=$(normalize_mac "$(uci -q get portalbitrate.main.ps5_mac || true)" 2>/dev/null || true)
	_saved_portal_mac=$(normalize_mac "$(uci -q get portalbitrate.main.portal_mac || true)" 2>/dev/null || true)

	_os_desc=$(awk -F= '/^DISTRIB_DESCRIPTION=/{gsub(/^'\''|'\''$|^"|"$/, "", $2); print $2; exit}' /etc/openwrt_release 2>/dev/null || true)
	[ -n "$_os_desc" ] || _os_desc="OpenWrt/iStoreOS"
	_kernel=$(uname -r 2>/dev/null || echo "unknown")
	_arch=$(uname -m 2>/dev/null || echo "unknown")
	_nfq=$(has_nfqueue_support)
	_ip_fwd=$(read_proc_val /proc/sys/net/ipv4/ip_forward)
	[ -n "$_ip_fwd" ] || _ip_fwd="0"

	# 1. route_topology
	_c1_st="pass"
	_c1_zh="同网桥直连 ($_iface)"
	_c1_en="Same bridge ($_iface)"
	_c1_dt=""
	_d_ps5=""
	_cross_subnet=0
	if ! is_valid_ipv4 "$_ps5_ip" || ! is_valid_ipv4 "$_portal_ip"; then
		_c1_st="fail"
		_c1_zh="未配置有效的 PS5 / Portal IP"
		_c1_en="Invalid or missing PS5 / Portal IP"
		_c1_dt="ps5_ip=${_ps5_ip:-empty}, portal_ip=${_portal_ip:-empty}"
	elif [ ! -d "/sys/class/net/$_iface" ]; then
		_c1_st="fail"
		_c1_zh="所选接口 $_iface 不存在"
		_c1_en="Interface $_iface not found"
		_c1_dt="iface=$_iface missing under /sys/class/net"
	else
		_r_ps5=$(ip -4 route get "$_ps5_ip" 2>/dev/null | head -n 1 || true)
		_r_portal=$(ip -4 route get "$_portal_ip" 2>/dev/null | head -n 1 || true)
		_d_ps5=$(printf '%s\n' "$_r_ps5" | awk '{for(i=1;i<NF;i++) if($i=="dev"){print $(i+1); exit}}')
		_d_portal=$(printf '%s\n' "$_r_portal" | awk '{for(i=1;i<NF;i++) if($i=="dev"){print $(i+1); exit}}')
		_gw_ps5=$(printf '%s\n' "$_r_ps5" | awk '{for(i=1;i<NF;i++) if($i=="via"){print $(i+1); exit}}')
		_gw_portal=$(printf '%s\n' "$_r_portal" | awk '{for(i=1;i<NF;i++) if($i=="via"){print $(i+1); exit}}')
		_c1_dt="ps5: ${_r_ps5:-none}; portal: ${_r_portal:-none}; ip_forward=$_ip_fwd; nfqueue=$_nfq"
		_cross_subnet=0

		if [ "$_d_ps5" = "$_iface" ] && [ "$_d_portal" = "$_iface" ] && [ -z "$_gw_ps5" ] && [ -z "$_gw_portal" ]; then
			_c1_st="pass"
			_c1_zh="同网桥直连 ($_iface)"
			_c1_en="Same bridge ($_iface)"
		elif [ -n "$_gw_ps5" ] && [ -n "$_gw_portal" ] && [ "$_d_ps5" = "$_d_portal" ] && [ "$_d_ps5" != "$_iface" ]; then
			_c1_st="warn"
			_c1_zh="双方均指向同一上游网关 ($_d_ps5)"
			_c1_en="Both route via same upstream ($_d_ps5)"
		elif [ "$_ip_fwd" = "1" ] && [ "$_nfq" = "1" ]; then
			_cross_subnet=1
			_c1_st="pass"
			_c1_zh="跨网段，已支持自动三层 NFQUEUE"
			_c1_en="Cross-subnet, auto L3 NFQUEUE ready"
		elif [ "$_ip_fwd" = "1" ]; then
			_cross_subnet=1
			_c1_st="warn"
			_c1_zh="跨网段，需安装 kmod-nft-queue 启用三层模式"
			_c1_en="Cross-subnet; install kmod-nft-queue for L3 mode"
		else
			_cross_subnet=1
			_c1_st="warn"
			_c1_zh="路由跨网段且 ip_forward=0"
			_c1_en="Cross-subnet route with ip_forward=0"
		fi
	fi
	_c1_json=$(emit_diag_check_json "route_topology" "$_c1_st" "$_c1_zh" "$_c1_en" "$_c1_dt")

	# 2. host_guard
	_has_nft=0; has_cmd nft && _has_nft=1
	_has_ipt=0; has_cmd iptables && _has_ipt=1
	_fo=$(uci -q get firewall.@defaults[0].flow_offloading || echo 0)
	_fo_hw=$(uci -q get firewall.@defaults[0].flow_offloading_hw || echo 0)
	_accel=$(get_accel_modules)
	_ecm_9296="na"
	if [ -r /proc/sys/net/ecm/udp_denied_ports ]; then
		if awk '{for(i=1;i<=NF;i++) if($i=="9296"){f=1; exit}} END{exit (f?0:1)}' /proc/sys/net/ecm/udp_denied_ports 2>/dev/null; then
			_ecm_9296="1"
		else
			_ecm_9296="0"
		fi
	fi
	_fw4_exempt="0"
	if [ "$_has_nft" -eq 1 ]; then
		if nft list chain inet fw4 forward 2>/dev/null | grep -q 'syspulse_portal_no_offload'; then
			_fw4_exempt="1"
		fi
	fi
	_accel_other=""
	if [ -n "$_accel" ]; then
		_accel_other=$(printf '%s' "$_accel" | awk -F, '{for(i=1;i<=NF;i++) if($i!="ecm" && $i!="qca_nss_ecm" && $i!="nft_flow_offload" && $i!="") {printf "%s%s", (n++?",":""), $i}}')
	fi
	_c2_dt="nft=$_has_nft iptables=$_has_ipt nfqueue=$_nfq flow_offloading=${_fo:-0} hw=${_fo_hw:-0} accel=${_accel:-none} ecm_9296=$_ecm_9296 fw4_exempt=$_fw4_exempt"
	if [ "$_has_nft" -eq 0 ] && [ "$_has_ipt" -eq 0 ]; then
		_c2_st="fail"
		_c2_zh="缺少 nft / iptables 护栏工具"
		_c2_en="Missing nft / iptables guard tool"
	elif [ "$_cross_subnet" -eq 1 ] && [ "$_nfq" -ne 1 ]; then
		_c2_st="fail"
		_c2_zh="跨网段缺少 nft_queue / xt_NFQUEUE"
		_c2_en="Missing nft_queue / xt_NFQUEUE for L3"
	elif [ "${_fo:-0}" = "1" ] || [ "${_fo_hw:-0}" = "1" ]; then
		if [ "$_cross_subnet" -eq 1 ] && [ "$_fw4_exempt" = "1" ] && [ -z "$_accel_other" ]; then
			_c2_st="pass"
			_c2_zh="护栏就绪 (nftables+fw4单流豁免)"
			_c2_en="Guard ready (nftables + fw4 UDP/9296 exempt)"
		elif [ "$_cross_subnet" -eq 1 ] && [ "$_nfq" -eq 1 ]; then
			_c2_st="warn"
			_c2_zh="fw4 流卸载开启，L3 启动时将自动单流豁免 UDP/9296"
			_c2_en="fw4 flow offload active; L3 auto-exempts UDP/9296 on start"
		else
			_c2_st="warn"
			_c2_zh="fw4 流卸载开启，L2 抓包可能被绕过，异常时请关闭流卸载"
			_c2_en="fw4 flow offload active; L2 capture may be bypassed"
		fi
	elif [ -n "$_accel_other" ] || { [ -n "$_accel" ] && [ "$_ecm_9296" != "1" ]; }; then
		_c2_st="warn"
		_c2_zh="检测到加速模块 (${_accel})，异常时可关闭加速或切兼容模式"
		_c2_en="Accel modules active (${_accel}); disable or use Compat if issues occur"
	else
		_guard_lbl="iptables"
		[ "$_has_nft" -eq 1 ] && _guard_lbl="nftables"
		_c2_st="pass"
		_c2_zh="护栏就绪 ($_guard_lbl)，无流卸载冲突"
		_c2_en="Guard ready ($_guard_lbl), no offload conflict"
	fi
	_c2_json=$(emit_diag_check_json "host_guard" "$_c2_st" "$_c2_zh" "$_c2_en" "$_c2_dt")

	# 3. ps5_probe
	if ! is_valid_ipv4 "$_ps5_ip"; then
		_c3_st="fail"
		_c3_zh="未配置有效 PS5 IP"
		_c3_en="Invalid PS5 IP"
		_c3_dt="ps5_ip=${_ps5_ip:-empty}"
	elif [ ! -x /usr/bin/portal_engine ]; then
		_c3_st="fail"
		_c3_zh="引擎二进制缺失"
		_c3_en="Engine binary missing"
		_c3_dt="/usr/bin/portal_engine missing or not executable"
	else
		if [ "$_cross_subnet" -eq 1 ]; then
			# Let the kernel route table pick the egress interface for cross-subnet probes.
			_probe_out=$(/usr/bin/portal_engine --probe-ps5 "$_ps5_ip" 2>/dev/null || true)
		else
			_probe_out=$(/usr/bin/portal_engine --probe-ps5 "$_ps5_ip" "$_iface" 2>/dev/null || true)
		fi
		_p_state=$(json_extract_field "$_probe_out" "state")
		_p_tcp=$(json_extract_field "$_probe_out" "tcp9295_ok")
		_p_rtt=$(json_extract_field "$_probe_out" "rtt_ms")
		_p_name=$(json_extract_field "$_probe_out" "host_name")
		_c3_dt="probe=$_probe_out"
		case "$_p_state" in
			standby)
				_c3_st="pass"
				_c3_zh="休眠待机中，支持唤醒"
				_c3_en="Standby, wake-on-LAN ready"
				[ -n "$_p_rtt" ] && _c3_zh="${_c3_zh} (${_p_rtt}ms)" && _c3_en="${_c3_en} (${_p_rtt}ms)"
				;;
			awake)
				if [ "$_p_tcp" = "1" ]; then
					_c3_st="pass"
					_c3_zh="在线，远程游玩端口正常"
					_c3_en="Awake, TCP/9295 reachable"
					[ -n "$_p_rtt" ] && _c3_zh="${_c3_zh} (${_p_rtt}ms)" && _c3_en="${_c3_en} (${_p_rtt}ms)"
				else
					_c3_st="warn"
					_c3_zh="在线但 TCP/9295 不通，请检查远程游玩开关"
					_c3_en="Awake but TCP/9295 closed; check Remote Play"
				fi
				;;
			invalid_ip)
				_c3_st="fail"
				_c3_zh="PS5 IP 格式无效"
				_c3_en="Invalid PS5 IP"
				;;
			*)
				_c3_st="fail"
				_c3_zh="无法探测到 PS5 ($_ps5_ip)"
				_c3_en="PS5 unreachable ($_ps5_ip)"
				;;
		esac
		[ -n "$_p_name" ] && _c3_dt="$_c3_dt; host_name=$_p_name"
	fi
	_c3_json=$(emit_diag_check_json "ps5_probe" "$_c3_st" "$_c3_zh" "$_c3_en" "$_c3_dt")

	# 4. portal_mac
	_live_ps5_mac=$(lookup_arp_mac "$_ps5_ip")
	[ -n "$_live_ps5_mac" ] || _live_ps5_mac=$(lookup_lease_mac "$_ps5_ip")
	_live_portal_mac=$(lookup_arp_mac "$_portal_ip")
	[ -n "$_live_portal_mac" ] || _live_portal_mac=$(lookup_lease_mac "$_portal_ip")
	_c4_dt="ps5_saved=${_saved_ps5_mac:-none} ps5_live=${_live_ps5_mac:-none} portal_saved=${_saved_portal_mac:-none} portal_live=${_live_portal_mac:-none}"
	_ps5_conflict=0
	_portal_conflict=0
	[ -n "$_saved_ps5_mac" ] && [ -n "$_live_ps5_mac" ] && [ "$_saved_ps5_mac" != "$_live_ps5_mac" ] && _ps5_conflict=1
	[ -n "$_saved_portal_mac" ] && [ -n "$_live_portal_mac" ] && [ "$_saved_portal_mac" != "$_live_portal_mac" ] && _portal_conflict=1

	if [ "$_ps5_conflict" -eq 1 ] || [ "$_portal_conflict" -eq 1 ]; then
		_c4_st="warn"
		_c4_zh="设备实时 MAC 与已保存记录不一致"
		_c4_en="Live MAC differs from saved record"
	elif [ -z "$_live_portal_mac" ]; then
		_c4_st="warn"
		_c4_zh="暂未查到 Portal 记录（休眠常态，唤醒后验证）"
		_c4_en="No live Portal entry (normal when sleeping)"
	else
		_c4_st="pass"
		_c4_zh="PS5 / Portal MAC 校验正常"
		_c4_en="PS5 / Portal MAC check passed"
	fi
	_c4_json=$(emit_diag_check_json "portal_mac" "$_c4_st" "$_c4_zh" "$_c4_en" "$_c4_dt")

	# 5. gro_mtu
	_gro_mode=$(uci -q get portalbitrate.main.disable_gro || echo auto)
	[ -n "$_gro_mode" ] || _gro_mode="auto"
	_min_mtu=""
	_gro_bad=0
	_gro_dt="policy=$_gro_mode"
	if [ -d "/sys/class/net/$_iface" ]; then
		for _d in $(collect_bridge_devs "$_iface"); do
			_mtu=$(read_proc_val "/sys/class/net/$_d/mtu")
			[ -n "$_mtu" ] || continue
			if [ -z "$_min_mtu" ] || [ "$_mtu" -lt "$_min_mtu" ] 2>/dev/null; then
				_min_mtu="$_mtu"
			fi
			_gpart="ethtool=absent"
			if has_cmd ethtool; then
				_info=$(ethtool -k "$_d" 2>/dev/null || true)
				if [ -n "$_info" ]; then
					_sg=$(ethtool_feat_state "$_info" "generic-receive-offload")
					_sl=$(ethtool_feat_state "$_info" "rx-gro-list")
					_sh=$(ethtool_feat_state "$_info" "rx-gro-hw")
					_sr=$(ethtool_feat_state "$_info" "large-receive-offload")
					_gpart="gro=$_sg,rx-gro-list=$_sl,rx-gro-hw=$_sh,lro=$_sr"
					case "$_sl:$_sh:$_sr" in
						*on*)
							if [ "$_gro_mode" = "0" ] || [ "$_gro_mode" = "off" ] || [ "$_gro_mode" = "false" ]; then
								_gro_bad=1
							elif [ -n "$(get_alive_pid 2>/dev/null || true)" ] && [ "$_sg" != "off" ]; then
								_gro_bad=1
							fi
							;;
					esac
				fi
			fi
			_gro_dt="${_gro_dt}; ${_d}:mtu=${_mtu},${_gpart}"
		done
	fi
	[ -n "$_min_mtu" ] || _min_mtu="?"
	if [ "$_min_mtu" != "?" ] && [ "$_min_mtu" -lt 1500 ] 2>/dev/null; then
		_c5_st="warn"
		_c5_zh="MTU=${_min_mtu} 偏低，GRO 策略：${_gro_mode}"
		_c5_en="Low MTU=${_min_mtu}, GRO policy: ${_gro_mode}"
	elif [ "$_gro_bad" -eq 1 ]; then
		_c5_st="warn"
		_c5_zh="MTU=${_min_mtu}，存在待治理 GRO 特性"
		_c5_en="MTU=${_min_mtu}, GRO offload needs mitigation"
	else
		_c5_st="pass"
		_c5_zh="MTU=${_min_mtu}，GRO 策略：${_gro_mode}"
		_c5_en="MTU=${_min_mtu}, GRO policy: ${_gro_mode}"
	fi
	_c5_json=$(emit_diag_check_json "gro_mtu" "$_c5_st" "$_c5_zh" "$_c5_en" "$_gro_dt")

	# 6. ipv6_warn
	_v6_hits=""
	if has_cmd ip && [ -d "/sys/class/net/$_iface" ]; then
		_m1="${_live_ps5_mac:-$_saved_ps5_mac}"
		_m2="${_live_portal_mac:-$_saved_portal_mac}"
		if [ -n "$_m1" ] || [ -n "$_m2" ]; then
			_v6_hits=$(ip -6 neigh show dev "$_iface" 2>/dev/null | awk -v m1="$_m1" -v m2="$_m2" '
				$1 ~ /^fe80:/ || $1 ~ /^FE80:/ { next }
				/FAILED|INCOMPLETE/ { next }
				{
					mac = ""
					for (i = 1; i < NF; i++) {
						if ($i == "lladdr") { mac = tolower($(i+1)); break }
					}
					if (mac != "" && ((m1 != "" && mac == m1) || (m2 != "" && mac == m2))) {
						printf "%s%s(%s)", (n++ ? ", " : ""), $1, mac
					}
				}
			' || true)
		fi
	fi
	if [ -n "$_v6_hits" ]; then
		_c6_st="warn"
		_c6_zh="检测到设备持有公网/ULA IPv6 地址"
		_c6_en="Device holds global/ULA IPv6 address"
		_c6_dt="ipv6_neigh=$_v6_hits"
	else
		_c6_st="pass"
		_c6_zh="未发现目标设备 IPv6 旁路地址"
		_c6_en="No target IPv6 bypass address found"
		_c6_dt="no non-link-local IPv6 neigh matched PS5/Portal MAC"
	fi
	_c6_json=$(emit_diag_check_json "ipv6_warn" "$_c6_st" "$_c6_zh" "$_c6_en" "$_c6_dt")

	_sum_json=$(_J_OS="$_os_desc" _J_KR="$_kernel" _J_AR="$_arch" \
		_J_IFC="$_iface" _J_MD="$_mode" _J_BR="$_bitrate" \
		_J_P5="$_ps5_ip" _J_PT="$_portal_ip" awk '
		function jesc(s,    out, i, c, bs, q) {
			bs = sprintf("%c", 92)
			q = sprintf("%c", 34)
			out = ""
			for (i = 1; i <= length(s); i++) {
				c = substr(s, i, 1)
				if (c == bs) out = out bs bs
				else if (c == q) out = out bs q
				else if (c == "\t") out = out bs "t"
				else if (c == "\r" || c == "\n") continue
				else if (c ~ /[\001-\010\013\014\016-\037]/) continue
				else out = out c
			}
			return out
		}
		BEGIN {
			printf "{\"os\":\"%s\",\"kernel\":\"%s\",\"arch\":\"%s\",\"iface\":\"%s\",\"mode\":\"%s\",\"bitrate\":\"%s\",\"ps5_ip\":\"%s\",\"portal_ip\":\"%s\"}",
				jesc(ENVIRON["_J_OS"]), jesc(ENVIRON["_J_KR"]), jesc(ENVIRON["_J_AR"]),
				jesc(ENVIRON["_J_IFC"]), jesc(ENVIRON["_J_MD"]), jesc(ENVIRON["_J_BR"]),
				jesc(ENVIRON["_J_P5"]), jesc(ENVIRON["_J_PT"])
		}
	')
	printf '{"server_ts":%s,"summary":%s,"checks":[%s,%s,%s,%s,%s,%s]}\n' \
		"${_srv_ts:-0}" "$_sum_json" "$_c1_json" "$_c2_json" "$_c3_json" "$_c4_json" "$_c5_json" "$_c6_json"
}

case "${1:-}" in
	learn) shift; cmd_learn "$@" ;;
	verify) shift; cmd_verify "$@" ;;
	unverify) ;;
	ifaces) cmd_ifaces ;;
	status) cmd_status ;;
	validate) cmd_validate ;;
	alive) get_alive_pid >/dev/null 2>&1 ;;
	has_nfqueue) has_nfqueue_support ;;
	install_nfqueue_start) cmd_install_nfqueue_start ;;
	install_nfqueue_status) cmd_install_nfqueue_status ;;
	clear_log) cmd_clear_log ;;
	disable_gro) shift; cmd_disable_gro "$@" ;;
	restore_gro) cmd_restore_gro ;;
	write_stopped) cmd_write_stopped ;;
	diag_summary) cmd_diag_summary ;;
	diag_static) cmd_diag_static ;;
	diag_poll) cmd_diag_poll ;;
	diag) cmd_diag ;;
	*) exit 1 ;;
esac
