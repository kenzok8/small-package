#!/bin/sh
# 运行环境安装器 - 停止正在进行的安装任务
# 用法： stop.sh
# 说明：结束 run.sh / install.sh 及其全部子进程（curl、tar、xz、rustup-init 等），
#       清理半截下载文件，把进度标记为「已停止」（rc=130），已装完的组件保留。

. /usr/libexec/runtime-installer/common.sh

if ! rt_is_running; then
	echo '{"ok":false,"msg":"没有正在运行的安装任务"}'
	exit 0
fi

# ---- 收集进程：先按命令行认领任务脚本，再按 PPID 补齐子孙进程 ----
PIDS=' '
for d in /proc/[0-9]*; do
	p=${d#/proc/}
	[ -d "$d" ] || continue
	cmd=$(tr '\0' ' ' < "$d/cmdline" 2>/dev/null)
	case "$cmd" in
		*runtime-installer/run.sh*|*runtime-installer/install.sh*) PIDS="$PIDS$p " ;;
	esac
done

i=0
while [ "$i" -lt 4 ]; do
	for d in /proc/[0-9]*; do
		p=${d#/proc/}
		[ -d "$d" ] || continue
		ppid=$(awk '{print $4}' "$d/stat" 2>/dev/null)
		[ -n "$ppid" ] || continue
		case "$PIDS" in
			*" $ppid "*)
				case "$PIDS" in
					*" $p "*) ;;
					*) PIDS="$PIDS$p " ;;
				esac
				;;
		esac
	done
	i=$((i + 1))
done

# ---- 先礼后兵：TERM 给 1 秒收尾，仍在的再 KILL ----
for p in $PIDS; do
	kill -TERM "$p" 2>/dev/null
done
sleep 1
for p in $PIDS; do
	[ -d "/proc/$p" ] && kill -KILL "$p" 2>/dev/null
done
sleep 1

# ---- 清理半截文件：下载窗口哨兵与临时目录，避免下次误判「已下载完」 ----
rm -f "$RTENV_LOGDIR"/w.*/rc "$RTENV_LOGDIR"/w.*/hdr 2>/dev/null
rm -rf "$RTENV_TMP" 2>/dev/null
rm -f "$RTENV_PID" 2>/dev/null

# ---- 标记结束：日志补一行 + 哨兵，进度改成「已停止」 ----
printf '%s %s\n' "$(date '+%H:%M:%S')" \
	"任务已手动停止（rc=130），已完成的组件保留，未完成的重新开始安装即可续装" >> "$RTENV_LOG" 2>/dev/null
printf '__RTENV_DONE__ rc=130\n' >> "$RTENV_LOG" 2>/dev/null

if [ -s "$RTENV_PROG" ]; then
	sed -e 's/"running":1/"running":0/' \
		-e 's/"stage":"[a-zA-Z]*"/"stage":"stop"/' \
		-e 's/"detail":"[^"]*"/"detail":"安装已被手动停止"/' \
		"$RTENV_PROG" > "$RTENV_PROG.tmp" 2>/dev/null \
		&& mv "$RTENV_PROG.tmp" "$RTENV_PROG" 2>/dev/null
fi

echo '{"ok":true,"msg":"已停止安装任务，已完成的组件保留"}'
