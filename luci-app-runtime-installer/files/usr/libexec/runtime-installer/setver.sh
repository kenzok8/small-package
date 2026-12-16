#!/bin/sh
# 运行环境安装器 - 记录界面所选的组件版本
# 用法： setver.sh <python|nodejs|java> <版本键>
#   python: 311 312 313 314 315
#   nodejs: 22 24 26
#   java  : 8 11 17 21 25

. /usr/libexec/runtime-installer/common.sh
. /usr/libexec/runtime-installer/versions.conf

C="$1"
V="$2"

[ -n "$C" ] && [ -n "$V" ] || { echo '{"ok":false,"msg":"缺少参数"}'; exit 0; }

case "$C" in
	python) LIST="$PY_VERS"; KEY=python_ver ;;
	nodejs) LIST="$NODE_VERS"; KEY=node_ver ;;
	java)   LIST="$JAVA_LTS";  KEY=java_ver ;;
	deno)   LIST="$DENO_VERS"; KEY=deno_ver ;;
	bun)    LIST="$BUN_VERS";  KEY=bun_ver ;;
	luajit) LIST="$LUAJIT_VERS"; KEY=luajit_ver ;;
	php)    LIST="$PHP_VERS";  KEY=php_ver ;;
	*) echo "{\"ok\":false,\"msg\":\"不支持的组件：$C\"}"; exit 0 ;;
esac

case " $LIST " in
	*" $V "*) ;;
	*) echo "{\"ok\":false,\"msg\":\"$C 不支持的版本：$V\"}"; exit 0 ;;
esac

[ -f /etc/config/runtime_installer ] || {
	mkdir -p /etc/config
	printf "config runtime_installer\n\toption path ''\n\toption comps ''\n" > /etc/config/runtime_installer
}
uci -q get runtime_installer.@runtime_installer[0] >/dev/null 2>&1 || uci -q add runtime_installer runtime_installer
uci -q set runtime_installer.@runtime_installer[0].$KEY="$V" || { echo '{"ok":false,"msg":"保存失败"}'; exit 0; }
uci -q commit runtime_installer 2>/dev/null || { echo '{"ok":false,"msg":"保存失败"}'; exit 0; }

case "$C" in
	python) eval "VER=\$PY_VER_$V"; eval "SZ=\$PY_SIZE_$V" ;;
	nodejs) eval "VER=\$NODE_VER_$V"; eval "SZ=\$NODE_SIZE_$V" ;;
	java)   eval "VER=\$JAVA_VER_$V"; eval "SZ=\$JAVA_SIZE_$V" ;;
	deno)   eval "VER=\$DENO_VER_$V"; eval "SZ=\$DENO_SIZE_$V" ;;
	bun)    eval "VER=\$BUN_VER_$V"; eval "SZ=\$BUN_SIZE_$V" ;;
	luajit) eval "VER=\$LUAJIT_VER_$V"; eval "SZ=\$LUAJIT_SIZE_$V" ;;
	php)    eval "VER=\$PHP_VER_$V"; eval "SZ=\$PHP_SIZE_$V" ;;
esac

printf '{"ok":true,"comp":"%s","v":"%s","ver":"%s","size":%s}\n' "$C" "$V" "$VER" "$SZ"
