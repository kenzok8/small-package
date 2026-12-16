#!/bin/sh
# 运行环境安装器 - 后台启动安装任务
# 用法： start.sh <基准目录> <组件,逗号分隔> [skip|overwrite]

. /usr/libexec/runtime-installer/common.sh

TARGET="$1"
COMPS="$2"
MODE="$3"

[ -n "$TARGET" ] || die "缺少安装目录"
[ -n "$COMPS" ] || die "未选择运行时"

[ -n "$MODE" ] || MODE=$(rt_mode)
case "$MODE" in
	overwrite) MODE=overwrite ;;
	*)         MODE=skip ;;
esac

if rt_is_running; then
	echo '{"ok":false,"msg":"已有安装任务正在运行"}'
	exit 0
fi

mkdir -p "$RTENV_LOGDIR"
: > "$RTENV_LOG"
rm -f "$RTENV_PID" "$RTENV_PROG" "$RTENV_PROG.tmp"

# Java 版本偏好随任务一起传入，避免后台任务与界面选择不一致
JAVAV=$(rt_java_ver 2>/dev/null)
if [ -f /etc/config/runtime_installer ]; then
	uci -q set runtime_installer.@runtime_installer[0].mode="$MODE" 2>/dev/null
	uci -q commit runtime_installer 2>/dev/null || true
fi

cat > "$RTENV_LOGDIR/run.sh" << EOF
#!/bin/sh
RTENV_MODE='$MODE' RTENV_JAVA_VER='$JAVAV' /usr/libexec/runtime-installer/install.sh '$TARGET' '$COMPS' >>'$RTENV_LOG' 2>&1
echo "__RTENV_DONE__ rc=\$?" >>'$RTENV_LOG'
EOF
chmod 755 "$RTENV_LOGDIR/run.sh"

start-stop-daemon -S -b -m -p "$RTENV_PID" -x "$RTENV_LOGDIR/run.sh" || {
	echo '{"ok":false,"msg":"任务启动失败"}'
	exit 0
}

sleep 1
echo "{\"ok\":true,\"msg\":\"安装任务已启动（$([ "$MODE" = overwrite ] && echo 覆盖重装 || echo 跳过已安装)）\"}"
