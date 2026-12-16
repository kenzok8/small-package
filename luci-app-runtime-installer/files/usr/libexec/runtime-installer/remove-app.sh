#!/bin/sh
# 运行环境安装器 - 卸载应用本身
# 用法：
#   remove-app.sh          只移除应用界面与商店条目，已装运行时保持可用
#   remove-app.sh purge    连同已装运行时一起彻底清除

. /usr/libexec/runtime-installer/common.sh

TARGET=$(rt_target)

if [ "$1" = "purge" ]; then
	for c in python nodejs go rust zig java deno bun luajit php; do
		/usr/libexec/runtime-installer/uninstall.sh "$c" >/dev/null 2>&1
	done
	rm -rf "$TARGET"

	# 兜底清理可能残留的命令软链
	rm -f /usr/bin/python3 /usr/bin/python /usr/bin/pip3 /usr/bin/pip \
	      /usr/bin/node /usr/bin/npm /usr/bin/npx \
	      /usr/bin/go /usr/bin/gofmt \
	      /usr/bin/rustc /usr/bin/cargo /usr/bin/rustup /usr/bin/rustfmt \
	      /usr/bin/cargo-clippy /usr/bin/clippy-driver /usr/bin/rust-lld \
	      /usr/bin/zig \
	      /usr/bin/java /usr/bin/javac /usr/bin/jar /usr/bin/jshell \
	      /usr/bin/keytool /usr/bin/javadoc /usr/bin/jlink \
	      /usr/bin/deno /usr/bin/bun /usr/bin/luajit /usr/bin/php 2>/dev/null
	rm -f /etc/profile.d/runtime-installer.sh
	[ "$(readlink /usr/bin/cc 2>/dev/null)" = "/usr/libexec/runtime-installer/cc" ] && rm -f /usr/bin/cc
	rm -f /etc/config/runtime_installer
fi

# 以下只删除应用自身的文件（运行时不 purge 时保持原样）
rm -rf /usr/libexec/runtime-installer
rm -f /usr/libexec/istorea/runtime-installer.sh
rm -f /usr/libexec/istoree/runtime-installer.sh
rm -f /usr/lib/lua/luci/controller/runtime_installer.lua
rm -f /usr/share/luci/menu.d/luci-app-runtime-installer.json
rm -rf /www/luci-static/resources/view/runtime-installer
rm -f /www/luci-static/resources/app-icons/runtime-installer.png
# meta json：apk 系统在 /lib/apk/meta，opkg 系统在 /usr/lib/opkg/meta
rm -f /lib/apk/meta/runtime-installer.json /usr/lib/opkg/meta/runtime-installer.json
rm -f /usr/share/rpcd/acl.d/luci-app-runtime-installer.json
/etc/init.d/rpcd reload >/dev/null 2>&1 || true
rm -f /tmp/cache/istore/installed.json
rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache 2>/dev/null || true
rm -rf /tmp/runtime-installer /tmp/runtime-installer-dl /tmp/runtime-installer-detect
