bark_failure() {
	printf 'BARK_TEST:%s\n' "$1" >&2
	if [ -n "$logfile" ] && [ "$logfile" != /dev/null ]; then
		printf '%s 【Bark】%s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$2" >> "$logfile"
	else
		logger -t pushbot "Bark: $2"
	fi
	return 1
}

bark_encrypt() {
	local encrypted
	[ -n "$bark_encryption_key" ] || { bark_failure missing_key '请填写 Bark 加密密钥'; return 1; }
	if ! command -v pushbot-bark-crypto >/dev/null; then
		bark_failure missing_crypto '请先安装加密组件 pushbot-bark-crypto'
	elif encrypted=$({ printf '%s\n' "$bark_encryption_key"; printf '%s' "$1"; } | pushbot-bark-crypto); then
		printf '%s' "$encrypted"
		return 0
	else
		case $? in
			2) bark_failure invalid_key '加密密钥须为 16、24 或 32 字节的 ASCII 文本' ;;
			3) bark_failure too_long 'Bark 加密内容过长，请缩短内容或开启精简模式' ;;
			*) bark_failure encryption_failed '无法生成 Bark 密文' ;;
		esac
	fi
	return 1
}

bark_server_valid() {
	case "$1" in
		*'?'*|*'#'*|*'\'*|*[[:space:][:cntrl:]]*) return 1 ;;
		http://?*|https://?*) ;;
		*) return 1 ;;
	esac
	local authority="${1#*://}"
	case "${authority%%/*}" in
		''|*'@'*|*'%'*) return 1 ;;
	esac
	return 0
}

bark_send() {
	local server='https://api.day.app' basic_auth=0 authority
	local icon="$bark_icon"
	local body="$2" group="$device_name" level="${bark_level:-active}"
	local volume='' call='' ttl='' id='' payload recipients count request response status
	local newline='
'

	if [ "$bark_srv_enable" = 1 ] || { [ -z "$bark_srv_enable" ] && [ -n "$bark_srv" ]; }; then
		[ -n "$bark_srv" ] || { bark_failure missing_server '请填写自建 Bark 服务器地址'; return 1; }
		bark_server_valid "$bark_srv" || { bark_failure invalid_server '请填写有效的 Bark HTTP 或 HTTPS 服务器地址'; return 1; }
		server="$bark_srv"
		if [ "$bark_basic_enable" = 1 ]; then
			[ -n "$bark_basic_user" ] || { bark_failure missing_basic_user '请填写 Bark HTTP Basic 用户名'; return 1; }
			case "$server" in
				https://*) ;;
				*) bark_failure basic_requires_https 'Bark HTTP Basic 认证需要 HTTPS'; return 1 ;;
			esac
			authority="${server#https://}"
			authority=$(printf '%s' "${authority%%/*}" | tr 'ABCDEFGHIJKLMNOPQRSTUVWXYZ' 'abcdefghijklmnopqrstuvwxyz')
			case "$authority" in
				api.day.app|api.day.app:*|api.day.app.|api.day.app.:*)
					bark_failure public_basic '公共 Bark 服务请关闭自建服务器开关'
					return 1 ;;
			esac
			basic_auth=1
		fi
	fi

	[ "${bark_icon_enable:-1}" = 0 ] && icon=""
	case " $lite_enable " in
		*' content '*|*' nowtime '*) ;;
		*) body="$(date '+%Y-%m-%d %H:%M:%S')${str_linefeed}${body}" ;;
	esac
	if [ "$3" = report ]; then
		group="${bark_report_group:-$group}"
		level="${bark_report_level:-$level}"
		[ "$level" = critical ] && level=active
		ttl="$bark_report_ttl"
		id="$bark_report_id"
	fi
	if [ "$level" = critical ]; then
		volume="$bark_volume"
		[ "$bark_call" = 1 ] && call=1
	fi

	# jq 1.6 strips trailing NULs from raw input. A final marker preserves empty TTL and ID fields.
	payload=$(printf '%s\0' "$1" "$body" "$group" "$bark_sound" "$icon" \
		"$level" "$volume" "$call" "$bark_url" "${bark_archive:-1}" "$ttl" "$id" . |
		/usr/bin/jq -cRs '
			split("\u0000") as [$title, $body, $group, $sound, $icon, $level,
			                   $volume, $call, $url, $archive, $ttl, $id]
			| {title: $title, body: $body, group: $group, sound: $sound, icon: $icon,
			   level: $level, volume: $volume, call: $call, url: $url, id: $id,
			   isarchive: (if $archive == "default" then "" else $archive end),
			   ttl: (if $archive != "0" and $ttl != "" then ($ttl | tonumber) else "" end)}
			| with_entries(select(.value != ""))'
	) || return 1
	if [ "$bark_encryption" = 1 ]; then
		payload=$(bark_encrypt "$payload") || return 1
		# Reserve 256 bytes for the APNs envelope and up to six bytes per escaped ID byte.
		printf '%s' "$payload" | /usr/bin/jq -e --arg id "$id" '
			(.ciphertext | length) + 256 + 6 * ($id | utf8bytelength) <= 4096
		' >/dev/null || { bark_failure too_long 'Bark 加密内容过长，请缩短内容或开启精简模式'; return 1; }
		# APNs needs the ID before decryption. Bark also uses it in the decrypted archive.
		if [ -n "$id" ]; then
			payload=$(printf '%s' "$payload" | /usr/bin/jq -c --arg id "$id" '. + {id: $id}') || return 1
		fi
	fi
	recipients=$(printf '%s' "$bark_token" | tr ',\t\r\n' '    ' |
		/usr/bin/jq -ceRs 'split(" ") | map(select(length > 0)) | unique | select(length > 0)') ||
		{ bark_failure missing_token '请填写 Bark 设备令牌'; return 1; }
	count=$(printf '%s' "$recipients" | /usr/bin/jq -r length)
	request=$(printf '%s\n%s\n' "$recipients" "$payload" | /usr/bin/jq -cs '
		. as [$keys, $payload] | $payload +
		(if ($keys | length) == 1 then {device_key: $keys[0]} else {device_keys: $keys} end)'
	) || return 1
	set -- -q -s --max-time 15 --globoff --write-out '\n%{http_code}' -H 'Content-Type: application/json'
	if [ "$basic_auth" = 1 ]; then
		# Read credentials and the request body from curl's stdin configuration.
		response=$(printf '%s\0' "$bark_basic_user:$bark_basic_password" "$request" |
			/usr/bin/jq -Rs -r 'split("\u0000") as [$user, $data] |
				"user = \($user | @json)\ndata-binary = \($data | @json)"' |
			curl "$@" --proto '=https' --basic --config - --url "${server%/}/push") ||
			{ bark_failure connection_failed '无法连接 Bark 服务器，请检查地址和网络'; return 1; }
	else
		response=$(printf '%s' "$request" | curl "$@" --proto '=http,https' --data-binary @- --url "${server%/}/push") ||
			{ bark_failure connection_failed '无法连接 Bark 服务器，请检查地址和网络'; return 1; }
	fi
	status="${response##*"$newline"}"
	response="${response%"$newline"*}"
	case "$response" in
		*PayloadTooLarge*) bark_failure too_long 'Bark 内容过长，请缩短内容或开启精简模式'; return 1 ;;
	esac
	case "$status" in
		401|403|418) bark_failure auth_failed 'Bark 服务器认证失败，请检查用户名和密码'; return 1 ;;
		413) bark_failure too_long 'Bark 内容过长，请缩短内容或开启精简模式'; return 1 ;;
		200) ;;
		*) bark_failure rejected 'Bark 服务器拒绝了请求，请检查地址和设备令牌'; return 1 ;;
	esac
	printf '%s' "$response" | /usr/bin/jq -e --argjson count "$count" '
		.code == 200 and ($count == 1 or ((.data | length) == $count and all(.data[]; .code == 200)))
	' >/dev/null 2>&1 || { bark_failure rejected 'Bark 拒绝了请求或未接受全部设备，请检查令牌'; return 1; }
}

# ── Bark 加密组件（pushbot-bark-crypto）自动安装 ─────────────────
# 组件是独立仓库按架构发布的小包，本包不携带、不锁定其版本。
# feed 地址由 uci pushbot.pushbot.bark_crypto_feed 覆盖（镜像/自建源），
# 默认走组件仓库 feed 分支的 raw 直连：固定链接、永不含版本号、推送即新鲜（无 CDN 滞后），
# 索引内容随组件仓库发布自动更新，架构由 opkg/apk 自行筛选。
BARK_CRYPTO_REPO="https://github.com/zzsj0928/pushbot-bark-crypto"

bark_crypto_feed_base() {
	local feed
	feed=$(uci -q get pushbot.pushbot.bark_crypto_feed)
	[ -n "$feed" ] || feed="https://raw.githubusercontent.com/zzsj0928/pushbot-bark-crypto/feed/feed"
	printf '%s' "${feed%/}"
}

# 从 feed 安装组件；成功返回0。失败返回1，由调用方给出手动下载回落提示。
bark_crypto_install() {
	local base
	base=$(bark_crypto_feed_base)
	[ -x /usr/bin/pushbot-bark-crypto ] && return 0
	if command -v apk >/dev/null 2>&1; then
		grep -qF "$base/apk" /etc/apk/repositories 2>/dev/null ||
			echo "$base/apk" >> /etc/apk/repositories
		apk update >/dev/null 2>&1
		apk add pushbot-bark-crypto >/dev/null 2>&1 && return 0
	else
		grep -qF "$base/ipk" /etc/opkg/customfeeds.conf 2>/dev/null ||
			echo "src/gz pushbot-crypto $base/ipk" >> /etc/opkg/customfeeds.conf
		opkg update >/dev/null 2>&1 &&
			opkg install pushbot-bark-crypto >/dev/null 2>&1 && return 0
	fi
	return 1
}
