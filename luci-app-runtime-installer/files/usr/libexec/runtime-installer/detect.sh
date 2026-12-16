#!/bin/sh
# 列出可用安装盘（JSON），按剩余空间从大到小排序

. /usr/libexec/runtime-installer/common.sh

MIN_MB=2048
D=/tmp/runtime-installer-detect
rm -rf "$D"
mkdir -p "$D"

# 采集原始信息：设备|挂载点|总KB|可用KB
df -kP 2>/dev/null | awk 'NR>1 {
	fs=$1; total=$2; avail=$4;
	$1=""; $2=""; $3=""; $4=""; $5="";
	mnt=$0;
	sub(/^ +/, "", mnt);
	if (fs ~ /^\/dev\//) printf "%s|%s|%s|%s\n", fs, mnt, total, avail;
}' > "$D/raw.txt"

# 过滤 + 按设备去重（保留最短挂载点）
awk -F'|' '
{
	fs=$1; mnt=$2;
	if (mnt=="/" || mnt=="/rom" || mnt=="/overlay" || mnt=="/tmp" || mnt=="/dev" ||
	    mnt=="/proc" || mnt=="/sys" || mnt=="/var" || mnt=="/etc" || mnt=="/usr") next;
	if (mnt ~ /(^|\/)(docker|rootfs|overlayfs|containers)(\/|$)/) next;
	if (fs in seen) next;
	seen[fs]=1;
	print mnt "|" $4 "|" $3 "|" fs;
}' "$D/raw.txt" | sort -t'|' -k2,2 -nr > "$D/cand.txt"

: > "$D/list.txt"
while IFS='|' read -r mnt avail total fs; do
	[ -n "$mnt" ] || continue
	# 挂载点必须是目录：容器/某些系统里 df 会把 /etc/resolv.conf 这类单文件 bind mount 也列出来
	[ -d "$mnt" ] || continue
	avail_mb=$((avail / 1024))
	[ "$avail_mb" -ge "$MIN_MB" ] || continue
	[ -w "$mnt" ] || continue
	fstype=$(findmnt -no FSTYPE --target "$mnt" 2>/dev/null | head -1)
	# 原生 OpenWrt 没有 findmnt，退回读 /proc/mounts
	[ -n "$fstype" ] || fstype=$(awk -v m="$mnt" '$2==m {print $3; exit}' /proc/mounts 2>/dev/null)
	[ -n "$fstype" ] || fstype=unknown
	total_mb=$((total / 1024))
	if [ "$total_mb" -gt 0 ]; then
		pct=$(( (total_mb - avail_mb) * 100 / total_mb ))
	else
		pct=0
	fi
	printf '%s|%s|%s|%s|%s\n' "$mnt" "$avail_mb" "$total_mb" "$fstype" "$fs" >> "$D/list.txt"
done < "$D/cand.txt"

# 单分区系统（容器、纯 overlay 设备）：没有独立数据盘时，把根文件系统本身作为候选
if [ ! -s "$D/list.txt" ]; then
	ROOTFS_FALLBACK_MB=4096
	avail=$(df -kP / 2>/dev/null | awk 'NR==2{print $4}')
	total=$(df -kP / 2>/dev/null | awk 'NR==2{print $2}')
	[ -n "$avail" ] || avail=$(df -k / 2>/dev/null | awk 'NR==2{print $4}')
	[ -n "$total" ] || total=$(df -k / 2>/dev/null | awk 'NR==2{print $2}')
	avail_mb=$(( ${avail:-0} / 1024 ))
	total_mb=$(( ${total:-0} / 1024 ))
	if [ "$avail_mb" -ge "$ROOTFS_FALLBACK_MB" ] && mkdir -p /opt 2>/dev/null && [ -w /opt ]; then
		fstype=$(findmnt -no FSTYPE --target / 2>/dev/null | head -1)
		[ -n "$fstype" ] || fstype=$(awk '$2=="/" {print $3; exit}' /proc/mounts 2>/dev/null)
		[ -n "$fstype" ] || fstype=unknown
		printf '/opt|%s|%s|%s|%s\n' "$avail_mb" "$total_mb" "$fstype" "rootfs" >> "$D/list.txt"
	fi
fi

DEFAULT=$(head -1 "$D/list.txt" | cut -d'|' -f1)
SAVED=$(uci -q get runtime_installer.@runtime_installer[0].path 2>/dev/null)
[ -n "$SAVED" ] || SAVED=$(uci -q get istore.istore.last_path 2>/dev/null)

CUR="$DEFAULT"
if [ -n "$SAVED" ]; then
	while IFS='|' read -r mnt rest; do
		[ "$mnt" = "$SAVED" ] && CUR="$mnt"
	done < "$D/list.txt"
fi

printf '{"ok":true,"default":"%s","current":"%s","target_default":"%s/dev-env","disks":[' \
	"$DEFAULT" "$CUR" "$CUR"

first=1
while IFS='|' read -r mnt avail_mb total_mb fstype fs; do
	[ -n "$mnt" ] || continue
	[ "$first" = 1 ] || printf ','
	printf '{"path":"%s","avail_mb":%s,"total_mb":%s,"fstype":"%s","dev":"%s","rootfs":%s,"recommended":%s}' \
		"$mnt" "$avail_mb" "$total_mb" "$fstype" "$fs" \
		"$([ "$fs" = rootfs ] && echo true || echo false)" \
		"$([ "$mnt" = "$DEFAULT" ] && echo true || echo false)"
	first=0
done < "$D/list.txt"

printf ']}\n'
