# shellcheck shell=sh
# 订阅下载：首次导入（runtime/clashoo.sh）和更新（subscription_update.sh）共用，
# 调用方需自己提供 log_update。
# Subscriptions are fetched direct first (many airports are domestic / geo-fence
# foreign exit IPs). The core is only used as a last-resort fallback.
. /usr/share/clashoo/update/proxy_lib.sh

DEFAULT_SUB_UA='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36'
DOWNLOAD_ERROR=""

extract_host() {
	printf '%s' "$1" | sed -e 's#^[a-zA-Z0-9+.-]*://##' -e 's#/.*$##' -e 's#:.*$##' -e 's#.*@##'
}

resolve_via() {
	local host dns
	host="$1"
	dns="$2"
	nslookup "$host" "$dns" 2>/dev/null | awk '
		/^Address/ {
			ip = $NF
			if (ip ~ /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/ &&
				ip !~ /^127\./ && ip !~ /^0\./ && ip !~ /^198\.18\./ &&
				ip != "8.8.8.8" && ip != "8.8.4.4" &&
				ip != "1.1.1.1" && ip != "1.0.0.1" &&
				ip != "223.5.5.5" && ip != "223.6.6.6" &&
				ip != "119.29.29.29" && ip != "114.114.114.114") {
				print ip
				exit
			}
		}'
}

curl_download() {
	local url out hdr ua host ip
	url="$1"
	out="$2"
	hdr="$3"
	ua="$4"
	host="$5"
	ip="$6"
	if [ -n "$host" ] && [ -n "$ip" ]; then
		curl -sSL --connect-timeout 15 --max-time 60 --speed-time 30 \
			--speed-limit 1 --retry 2 -A "$ua" -D "$hdr" -o "$out" \
			--resolve "$host:443:$ip" --resolve "$host:80:$ip" \
			-w '%{http_code}' "$url" 2>/dev/null
	else
		curl -sSL --connect-timeout 15 --max-time 60 --speed-time 30 \
			--speed-limit 1 --retry 2 -A "$ua" -D "$hdr" -o "$out" \
			-w '%{http_code}' "$url" 2>/dev/null
	fi
}

curl_error() {
	case "$1" in
		6) printf '%s' "DNS 解析失败" ;;
		7) printf '%s' "连接失败" ;;
		28) printf '%s' "连接超时" ;;
		35) printf '%s' "TLS 握手失败" ;;
		60) printf '%s' "证书校验失败" ;;
		*) printf '网络错误（curl rc=%s）' "${1:-unknown}" ;;
	esac
}

download_to() {
	local url out hdr ua code rc last_rc host dns ip proxy
	url="$1"
	out="$2"
	hdr="$3"
	ua="$4"
	[ -n "$ua" ] || ua="$DEFAULT_SUB_UA"
	DOWNLOAD_ERROR=""

	rm -f "$out" "$hdr" >/dev/null 2>&1
	if command -v curl >/dev/null 2>&1; then
		code="$(curl_download "$url" "$out" "$hdr" "$ua" "" "")"
		rc=$?
		if [ "$rc" -eq 0 ] && [ "$code" = "200" ]; then
			return 0
		fi
		if [ "$rc" -eq 0 ] && [ -n "$code" ] && [ "$code" != "000" ]; then
			DOWNLOAD_ERROR="HTTP ${code}"
			return 1
		fi
		last_rc="$rc"
		host="$(extract_host "$url")"
		case "$host" in
			-*|.*|*[!A-Za-z0-9.-]*) host='' ;;
		esac
		for dns in 223.5.5.5 119.29.29.29 1.1.1.1 8.8.8.8; do
			[ -n "$host" ] || break
			ip="$(resolve_via "$host" "$dns")"
			[ -n "$ip" ] || continue
			log_update "DNS 回退：${host} -> ${ip} (@${dns})"
			code="$(curl_download "$url" "$out" "$hdr" "$ua" "$host" "$ip")"
			rc=$?
			[ "$rc" -eq 0 ] && [ "$code" = "200" ] && return 0
			if [ "$rc" -eq 0 ] && [ -n "$code" ] && [ "$code" != "000" ]; then
				DOWNLOAD_ERROR="HTTP ${code}"
				return 1
			fi
			last_rc="$rc"
		done
		# Last resort: direct + DNS-override both failed, so the source may be
		# GFW-blocked (e.g. a github-hosted sub). In kernel-only mode try once
		# through the running core — nothing left to lose, and it won't disturb
		# any airport that already answered direct.
		proxy="$(clashoo_detect_proxy)"
		if [ -n "$proxy" ]; then
			log_update "代理兜底：通过本地核心重试订阅"
			code="$(curl -sSL --connect-timeout 15 --max-time 60 --speed-time 30 \
				--speed-limit 1 --retry 1 -A "$ua" -D "$hdr" -o "$out" \
				--proxy "$proxy" -w '%{http_code}' "$url" 2>/dev/null)"
			rc=$?
			[ "$rc" -eq 0 ] && [ "$code" = "200" ] && return 0
			if [ "$rc" -eq 0 ] && [ -n "$code" ] && [ "$code" != "000" ]; then
				DOWNLOAD_ERROR="HTTP ${code}"
				return 1
			fi
			last_rc="$rc"
		fi
		DOWNLOAD_ERROR="$(curl_error "$last_rc")"
		return 1
	fi
	wget -q --timeout=20 --user-agent="$ua" "$url" -O "$out"
	rc=$?
	[ "$rc" -eq 0 ] && return 0
	DOWNLOAD_ERROR="网络错误（wget rc=${rc}）"
	return 1
}

update_info() {
	local hdr target info
	hdr="$1"
	target="$2"
	info="$(grep -i 'subscription-userinfo:' "$hdr" 2>/dev/null | head -1 | \
		sed 's/^[Ss]ubscription-[Uu]serinfo:[[:space:]]*//' | tr -d '\r')"
	if [ -n "$info" ]; then
		printf '%s\n' "$info" >"${target}.info"
	else
		rm -f "${target}.info" >/dev/null 2>&1
	fi
}
