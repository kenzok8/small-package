#!/bin/sh
# 设置/清除自定义下载镜像根地址
# 用法： setmirror.sh <镜像根地址>   或  setmirror.sh clear

. /usr/libexec/runtime-installer/common.sh

V="$1"

uci -q get runtime_installer.@runtime_installer[0] >/dev/null 2>&1 || uci -q add runtime_installer runtime_installer

if [ -z "$V" ] || [ "$V" = "clear" ]; then
	uci -q delete runtime_installer.@runtime_installer[0].mirror
	uci -q commit runtime_installer
	echo '{"ok":true,"mirror":""}'
	exit 0
fi

# 去掉末尾斜杠，避免拼出 // 
V=$(printf '%s' "$V" | sed 's:/*$::')

case "$V" in
	http://*|https://*) ;;
	*) echo '{"ok":false,"msg":"镜像地址必须以 http:// 或 https:// 开头"}'; exit 0 ;;
esac

uci -q set runtime_installer.@runtime_installer[0].mirror="$V"
uci -q commit runtime_installer
printf '{"ok":true,"mirror":"%s"}\n' "$V"
