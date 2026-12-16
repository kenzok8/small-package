#!/bin/sh
# 运行环境安装器 - 卸载单个运行时
# 用法： uninstall.sh <组件>

. /usr/libexec/runtime-installer/common.sh

COMP="$1"
[ -n "$COMP" ] || die "缺少组件名"

TARGET=$(rt_target)

if rt_is_running; then
	die "安装任务正在运行，请稍后再卸载"
fi

case "$COMP" in
	python)
		rm -rf "$TARGET/python"
		rm -f /usr/bin/python3 /usr/bin/python /usr/bin/pip3 /usr/bin/pip
		rm -f /etc/pip.conf
		;;
	nodejs)
		rm -rf "$TARGET/nodejs"
		rm -f /usr/bin/node /usr/bin/npm /usr/bin/npx
		;;
	go)
		rm -rf "$TARGET/go" "$TARGET/go-path"
		rm -f /usr/bin/go /usr/bin/gofmt
		;;
	rust)
		rm -rf "$TARGET/rustup" "$TARGET/cargo"
		rm -f /usr/bin/rustc /usr/bin/cargo /usr/bin/rustup /usr/bin/rustfmt \
			/usr/bin/cargo-clippy /usr/bin/clippy-driver /usr/bin/rust-lld
		# cc 垫片由本应用创建时才移除，避免删掉系统真实编译器
		[ "$(readlink /usr/bin/cc 2>/dev/null)" = "/usr/libexec/runtime-installer/cc" ] && rm -f /usr/bin/cc
		rm -rf /root/.cargo /root/.rustup
		;;
	zig)
		rm -rf "$TARGET/zig" "$TARGET/zig-cache"
		rm -f /usr/bin/zig
		;;
	java)
		rm -rf "$TARGET/java"
		rm -f /usr/bin/java /usr/bin/javac /usr/bin/jar /usr/bin/jshell \
			/usr/bin/keytool /usr/bin/javadoc /usr/bin/jlink
		;;
	deno)
		rm -rf "$TARGET/deno"
		rm -f /usr/bin/deno
		;;
	bun)
		rm -rf "$TARGET/bun"
		rm -f /usr/bin/bun /usr/bin/bunx
		;;
	luajit)
		rm -rf "$TARGET/luajit"
		rm -f /usr/bin/luajit
		;;
	php)
		rm -rf "$TARGET/php"
		rm -f /usr/bin/php
		;;
	*)
		die "未知组件：$COMP"
		;;
esac

rt_sync_profile "$TARGET"

# 更新 uci 记录中的组件列表
LEFT=''
for d in "$TARGET"/*/; do
	n=$(basename "$d")
	[ -f "$d/.rtenv-version" ] && LEFT="$LEFT$n,"
done
LEFT=$(echo "$LEFT" | sed 's/,$//')
uci -q set runtime_installer.@runtime_installer[0].comps="$LEFT" 2>/dev/null
uci -q commit runtime_installer 2>/dev/null

echo '{"ok":true}'
