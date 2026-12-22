#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-only
# sys-health.sh - inspect Honk kernel channel (6.12 stable / 6.6 compat),
# BTF availability, bpffs mount, nfqueue support, IPv4 forwarding, and conflicts.

kernel="$(uname -r 2>/dev/null || echo unknown)"
maj="$(printf '%s' "$kernel" | awk -F. '{print $1+0}')"
min="$(printf '%s' "$kernel" | awk -F. '{print $2+0}')"
pat="$(printf '%s' "$kernel" | awk -F. '{print $3+0}')"

core_lane="stable"
if [ -r /usr/share/honk/core-capabilities.json ]; then
	lane_json="$(jsonfilter -i /usr/share/honk/core-capabilities.json -e '@.lane' 2>/dev/null || true)"
	[ -n "$lane_json" ] && core_lane="$lane_json"
fi

kernel_ok=0
if [ "$maj" -gt 6 ] || { [ "$maj" -eq 6 ] && [ "$min" -ge 12 ]; }; then
	kernel_ok=1
elif [ "$core_lane" = "linux66" ] && [ "$maj" -eq 6 ] && [ "$min" -ge 6 ]; then
	if [ "$min" -gt 6 ] || [ "$pat" -ge 40 ]; then
		kernel_ok=1
	fi
fi

btf_ok=0
btf_source="missing"
if [ -r /sys/kernel/btf/vmlinux ]; then
	btf_ok=1
	btf_source="kernel"
elif [ -r "/usr/lib/debug/boot/vmlinux-${kernel}" ] || [ -r /usr/lib/debug/boot/vmlinux ]; then
	btf_ok=1
	btf_source="external"
fi

bpffs=0
if grep -q '[[:space:]]/sys/fs/bpf[[:space:]]' /proc/mounts 2>/dev/null; then
	bpffs=1
fi

nfqueue=0
if [ -d /sys/module/nft_queue ] || [ -d /sys/module/nfnetlink_queue ] || \
	grep -Eq '^(nft_queue|nfnetlink_queue) ' /proc/modules 2>/dev/null || \
	grep -Eq '(^|/)(nft_queue|nft-queue|nfnetlink_queue|nfnetlink-queue)\.ko$' /lib/modules/"$kernel"/modules.builtin 2>/dev/null || \
	ls /lib/modules/"$kernel"/nft_queue.ko* >/dev/null 2>&1; then
	nfqueue=1
fi

ip_forward=0
if [ "$(cat /proc/sys/net/ipv4/ip_forward 2>/dev/null | tr -d '[:space:]')" = "1" ]; then
	ip_forward=1
fi

conflicts=""
for proc in dae daed mihomo sing-box clash; do
	if pidof "$proc" >/dev/null 2>&1; then
		conflicts="${conflicts:+${conflicts},}${proc}"
	fi
done

printf 'kernel=%s\ncore_lane=%s\nkernel_ok=%s\nbtf_ok=%s\nbtf_source=%s\nbpffs=%s\nnfqueue=%s\nip_forward=%s\nconflicts=%s\n' \
	"$kernel" "$core_lane" "$kernel_ok" "$btf_ok" "$btf_source" "$bpffs" "$nfqueue" "$ip_forward" "$conflicts"
