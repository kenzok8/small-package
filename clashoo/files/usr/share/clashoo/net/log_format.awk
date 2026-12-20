# clashoo 运行日志格式化
# 输出: MM-DD HH:MM:SS msg

# 核心多以 UTC 记时，按时间戳自带偏移换算成路由器本地时间，日期随之进位
function core_local_time(ts,    y, m, d, off, sign) {
	y = substr(ts, 1, 4) + 0
	m = substr(ts, 6, 2) + 0
	d = substr(ts, 9, 2) + 0
	if (m <= 2) { y--; m += 12 }
	d += 365 * y + int(y / 4) - int(y / 100) + int(y / 400) + int((153 * (m - 3) + 2) / 5) - 719469
	off = 0
	if (match(ts, /[+-][0-9][0-9]:[0-9][0-9]$/)) {
		sign = (substr(ts, RSTART, 1) == "-") ? -1 : 1
		off = sign * (substr(ts, RSTART + 1, 2) * 3600 + substr(ts, RSTART + 4, 2) * 60)
	}
	return strftime("%m-%d %H:%M:%S", d * 86400 + substr(ts, 12, 2) * 3600 + substr(ts, 15, 2) * 60 + substr(ts, 18, 2) - off)
}

# mihomo 原生行: time="YYYY-MM-DDTHH:MM:SS..." level=... msg="..."
/^time="[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9]/ {
	ts = substr($0, 7)
	ts = core_local_time(substr(ts, 1, index(ts, "\"") - 1))

	prefix = ""
	if (match($0, /level=warning /)) prefix = " [warn]"
	else if (match($0, /level=error /)) prefix = " [err]"
	else if (match($0, /level=fatal /)) prefix = " [fatal]"

	i = index($0, "msg=\"")
	if (i > 0) {
		rest = substr($0, i + 5)
		sub(/"[[:space:]]*$/, "", rest)
		print ts prefix " " rest
		next
	}
	print ts " " $0
	next
}

# log_msg 行: "  YYYY-MM-DD HH:MM:SS - msg" → "MM-DD HH:MM:SS msg"
/^[[:space:]]+[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9][[:space:]]+[0-9][0-9]:[0-9][0-9]:[0-9][0-9]/ {
	gsub(/^[[:space:]]+/, "")           # trim leading space
	ts_date = substr($0, 6, 5)          # MM-DD
	ts_time = substr($0, 12, 8)         # HH:MM:SS
	# remove "YYYY-MM-DD HH:MM:SS - " prefix
	sub(/^[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9][[:space:]]+[0-9][0-9]:[0-9][0-9]:[0-9][0-9][[:space:]]*-[[:space:]]*/, "")
	print ts_date " " ts_time " " $0
	next
}

# 空行丢弃
NF == 0 { next }

{ print }
