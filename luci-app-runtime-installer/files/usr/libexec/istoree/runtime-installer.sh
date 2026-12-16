#!/bin/sh
# iStore 应用入口状态：无后台守护进程，只报告已部署与入口地址

APP=runtime-installer

json_escape() {
	printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g'
}

case "${1:-status}" in
	status)
		DEPLOYED=0
		[ -d /usr/libexec/runtime-installer ] && DEPLOYED=1
		RUNNING=0
		[ -x /usr/libexec/runtime-installer/common.sh ] && {
			. /usr/libexec/runtime-installer/common.sh
			rt_is_running && RUNNING=1
		}
		printf '{"app":"%s","docker":false,"deployed":%s,"running":%s,"href":"/cgi-bin/luci/admin/services/runtime-installer"}\n' \
			"$APP" "$DEPLOYED" "$RUNNING"
		;;
	start|stop)
		exit 0
		;;
	*)
		echo "Unknown action" >&2
		exit 1
		;;
esac
