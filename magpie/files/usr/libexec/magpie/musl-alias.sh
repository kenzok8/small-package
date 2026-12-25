#!/bin/sh
# Give musl's loader the name Alpine uses, which magpie looks for.
#
# magpie decides whether this Linux is a musl one by looking for
# /lib/libc.musl-<arch>.so.1 (its internal/libc). OpenWrt installs the same
# loader as /lib/ld-musl-<arch>.so.1, so without this alias magpie takes the
# system for glibc and downloads the glibc Bun, which can't start here
# ("the build doesn't match this system's C library"). The musl Bun names the
# same file as a shared library of its own too, so one symlink fixes both.
#
# Prints "created <path>" for each alias it made, so a caller (postinst) can
# drop a Bun downloaded before the alias existed. Idempotent: an alias that is
# already there is left alone and nothing is printed.

for ld in /lib/ld-musl-*.so.1; do
	[ -e "$ld" ] || continue
	dst="/lib/libc.${ld##*/ld-}"
	if [ ! -e "$dst" ]; then
		if ln -s "${ld##*/}" "$dst" 2>/dev/null; then
			echo "created $dst"
		fi
	fi
done

exit 0
