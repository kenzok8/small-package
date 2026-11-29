#!/bin/sh
# SPDX-License-Identifier: Apache-2.0
# sys-health.sh - inspect kernel version, bpffs mount, and IPv4 forwarding.

kernel="$(uname -r 2>/dev/null || echo unknown)"
kernel_ok=0
maj="$(printf '%s' "$kernel" | awk -F. '{print $1+0}')"
min="$(printf '%s' "$kernel" | awk -F. '{print $2+0}')"
if [ "$maj" -gt 5 ] || { [ "$maj" -eq 5 ] && [ "$min" -ge 17 ]; }; then
	kernel_ok=1
fi

bpffs=0
if grep -q '[[:space:]]/sys/fs/bpf[[:space:]]' /proc/mounts 2>/dev/null; then
	bpffs=1
fi

ip_forward=0
if [ "$(cat /proc/sys/net/ipv4/ip_forward 2>/dev/null | tr -d '[:space:]')" = "1" ]; then
	ip_forward=1
fi

printf 'kernel=%s\nkernel_ok=%s\nbpffs=%s\nip_forward=%s\n' \
	"$kernel" "$kernel_ok" "$bpffs" "$ip_forward"
