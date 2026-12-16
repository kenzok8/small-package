#!/bin/sh
# 运行环境安装器 - 返回安装进度（JSON：日志 + 结构化进度）

. /usr/libexec/runtime-installer/common.sh

RUNNING=false
rt_is_running && RUNNING=true

DONE=false
grep -q '__RTENV_DONE__' "$RTENV_LOG" 2>/dev/null && DONE=true

# 原生 OpenWrt 没有 stat 命令，用 wc -c 取大小
SIZE=$(wc -c < "$RTENV_LOG" 2>/dev/null | tr -d ' ')
[ -n "$SIZE" ] || SIZE=0

TEXT=''
if [ -f "$RTENV_LOG" ]; then
	# 逐行转义为合法的 JSON 字符串（换行必须写成 \n 两个字符）
	TEXT=$(tail -n 120 "$RTENV_LOG" 2>/dev/null | awk '
	{
		gsub(/\\/, "\\\\");
		gsub(/"/, "\\\"");
		gsub(/\t/, "\\t");
		gsub(/\r/, "");
		printf "%s\\n", $0;
	}')
fi

# 安装中每个阶段的状态（由 install.sh 的 rt_prog 写入 progress.json）
PROG='null'
if [ -s "$RTENV_PROG" ]; then
	PROG=$(tr -d '\r\n' < "$RTENV_PROG" 2>/dev/null)
	case "$PROG" in
		'{'*'}') ;;
		*) PROG='null' ;;
	esac
fi

printf '{"running":%s,"done":%s,"size":%s,"text":"%s","progress":%s}\n' \
	"$RUNNING" "$DONE" "$SIZE" "$TEXT" "$PROG"
