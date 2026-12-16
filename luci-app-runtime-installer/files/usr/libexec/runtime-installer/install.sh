#!/bin/sh
# 运行环境安装器 - 安装器
# 用法： install.sh <安装基准目录> <组件,逗号分隔>

. /usr/libexec/runtime-installer/common.sh
. /usr/libexec/runtime-installer/versions.conf

TARGET="$1"
COMPS="$2"

[ -n "$TARGET" ] || die "缺少安装目录参数"
[ -n "$COMPS" ] || die "未选择要安装的运行时"

ARCH=$(rt_arch)
RTENV_TARGET="$TARGET"
export RTENV_TARGET

# 界面所选版本：python / nodejs / deno / bun / luajit（Java 在 install_java 里单独解析）
PY_KEY=$(rt_pick_key python "$PY_VERS" "$PY_DEF")
NODE_KEY=$(rt_pick_key nodejs "$NODE_VERS" "$NODE_DEF")
DENO_KEY=$(rt_pick_key deno "$DENO_VERS" "$DENO_DEF")
BUN_KEY=$(rt_pick_key bun "$BUN_VERS" "$BUN_DEF")
LJ_KEY=$(rt_pick_key luajit "$LUAJIT_VERS" "$LUAJIT_DEF")
PHP_KEY=$(rt_pick_key php "$PHP_VERS" "$PHP_DEF")
eval "PY_VER=\$PY_VER_$PY_KEY"
eval "PY_TAG=\$PY_TAG_$PY_KEY"
eval "PY_SIZE=\$PY_SIZE_$PY_KEY"
PY_MM=$(printf '%s' "$PY_VER" | cut -d. -f1,2)
eval "NODE_VER=\$NODE_VER_$NODE_KEY"
eval "NODE_SIZE=\$NODE_SIZE_$NODE_KEY"
eval "DENO_VER=\$DENO_VER_$DENO_KEY"
eval "DENO_SIZE=\$DENO_SIZE_$DENO_KEY"
eval "BUN_VER=\$BUN_VER_$BUN_KEY"
eval "BUN_SIZE=\$BUN_SIZE_$BUN_KEY"
eval "LJ_VER=\$LUAJIT_VER_$LJ_KEY"
eval "LJ_SIZE=\$LUAJIT_SIZE_$LJ_KEY"
eval "PHP_VER=\$PHP_VER_$PHP_KEY"
eval "PHP_SIZE=\$PHP_SIZE_$PHP_KEY"

# 已安装组件处理方式：环境变量优先，其次 uci，默认跳过
RTENV_MODE=$(rt_mode)
case "$RTENV_MODE" in
	overwrite) RTENV_FORCE=1 ;;
	*)         RTENV_MODE=skip; unset RTENV_FORCE ;;
esac
export RTENV_MODE RTENV_FORCE

mkdir -p "$TARGET" || die "无法创建目录：$TARGET"
RTENV_TMP="$TARGET/.rtdl"
rm -rf "$RTENV_TMP"
mkdir -p "$RTENV_TMP"
export RTENV_TMP

# 原生 OpenWrt 镜像默认不带 curl；补一个以启用重试与断点，失败则用 wget 兜底
if ! rt_has_curl; then
	log "系统未自带 curl，尝试安装（失败时用 busybox wget 下载）"
	rt_pkg_ensure curl || true
	rt_has_curl || warn "curl 不可用，改用 wget 下载"
fi

# Node.js / Zig 的包是 .tar.xz，busybox tar 不支持 -J，需要 xz 命令
if ! command -v xz >/dev/null 2>&1 && ! command -v unxz >/dev/null 2>&1; then
	log "系统缺少 xz 解压工具，尝试安装 xz-utils"
	rt_pkg_ensure xz >/dev/null 2>&1 || rt_pkg_ensure xz-utils >/dev/null 2>&1 || true
	if ! command -v xz >/dev/null 2>&1 && ! command -v unxz >/dev/null 2>&1; then
		warn "xz 不可用，Node.js / Zig（.tar.xz）可能安装失败"
	fi
fi

comp_size() {
	case "$1" in
		python) echo "${PY_SIZE:-$SIZE_python}" ;;
		nodejs) echo "${NODE_SIZE:-$SIZE_nodejs}" ;;
		go) echo "$SIZE_go" ;;
		rust) echo "$SIZE_rust" ;;
		zig) echo "$SIZE_zig" ;;
		java) echo "$SIZE_java" ;;
		deno) echo "$DENO_SIZE" ;;
		bun)  echo "$BUN_SIZE" ;;
		luajit) echo "$LJ_SIZE" ;;
		php) echo "$PHP_SIZE" ;;
		*) echo 0 ;;
	esac
}

NEED=0
for c in $(echo "$COMPS" | tr ',' ' '); do
	NEED=$((NEED + $(comp_size "$c")))
done

FREE=$(rt_free_mb "$TARGET")
log "安装基准目录：$TARGET"
log "CPU 架构：$ARCH    可用空间：${FREE} MB    预计需要：${NEED} MB"
log "已安装组件处理：$([ "$RTENV_MODE" = overwrite ] && echo '覆盖重装（先删除旧目录）' || echo '跳过（保留现有安装）')"
[ "$FREE" -ge "$NEED" ] || die "空间不足：需要 ${NEED} MB，$TARGET 仅剩 ${FREE} MB"

# ---------------------------------------------------------------- Python
fix_python_wrappers() {
	local dest="$1" f line size pybin
	pybin="python$PY_MM"
	[ -x "$dest/bin/$pybin" ] || pybin=$(ls "$dest/bin" 2>/dev/null | grep -E '^python3\.[0-9]+$' | head -n 1)
	[ -n "$pybin" ] || return 0
	line="'''exec' $dest/bin/$pybin \"\$0\" \"\$@\""
	for f in "$dest"/bin/*; do
		# 只处理真正的文本包装脚本：跳过软链与二进制
		[ -L "$f" ] && continue
		[ -f "$f" ] || continue
		# 原生 OpenWrt 没有 stat 命令，用 wc -c 取大小
		size=$(wc -c < "$f" 2>/dev/null | tr -d ' ')
		[ -n "$size" ] && [ "$size" -lt 16384 ] || continue
		head -n 1 "$f" 2>/dev/null | grep -q '^#!/bin/sh' || continue
		grep -q 'realpath' "$f" 2>/dev/null || continue
		awk -v repl="$line" 'NR==2 && /realpath/ { print repl; next } { print }' "$f" > "$f.new" \
			&& mv "$f.new" "$f" && chmod 755 "$f"
		log "  修正包装脚本：$(basename "$f")"
	done
}

install_python() {
	step "Python $PY_VER（$PY_MM）"
	local dest="$TARGET/python" pyarch file url sha cur force_save
	if [ -f "$dest/.rtenv-version" ]; then
		cur=$(cat "$dest/.rtenv-version" 2>/dev/null)
		if [ "$cur" = "$PY_VER" ]; then
			rt_skip "$dest" "Python $PY_VER" && return 0
		else
			log "Python 当前已装 $cur，将切换为 $PY_VER（下载成功后才删除旧目录）"
		fi
	fi
	case "$ARCH" in
		aarch64) pyarch=aarch64-unknown-linux-musl ;;
		x86_64)  pyarch=x86_64-unknown-linux-musl ;;
	esac
	file="cpython-$PY_VER+$PY_TAG-$pyarch-install_only.tar.gz"
	eval "sha=\$PY_SHA_${PY_KEY}_$ARCH"
	urls=$(rt_urls "$file" \
		"https://mirror.nju.edu.cn/github-release/astral-sh/python-build-standalone/$PY_TAG/$file" \
		"https://gh-proxy.com/https://github.com/astral-sh/python-build-standalone/releases/download/$PY_TAG/$file" \
		"https://github.com/astral-sh/python-build-standalone/releases/download/$PY_TAG/$file")

	rt_download "$urls" "$RTENV_TMP/py.tar.gz" "$sha" "Python $PY_VER ($ARCH)"

	# 下载并校验通过后才清空旧目录：中途失败不会把可用版本弄丢
	if [ -d "$dest" ]; then
		force_save="$RTENV_FORCE"
		RTENV_FORCE=1
		rt_wipe "$dest" "Python"
		RTENV_FORCE="$force_save"
	fi

	# 与系统包冲突时先卸载，否则软链会被覆盖
	if rt_pkg_installed python3; then
		log "检测到系统包 python3（$(rt_pkgmgr)），先卸载以避免冲突"
		rt_pkg_remove python3 python3-pip || warn "卸载系统 python3 失败，继续"
	fi

	rt_extract "$RTENV_TMP/py.tar.gz" "$dest" strip
	rm -f "$RTENV_TMP/py.tar.gz"

	rt_prog config 0 "修正 pip 包装脚本"
	fix_python_wrappers "$dest"

	rt_prog link 0 "建立 python / pip 命令软链"
	rt_link "$dest/bin/python3" python3
	rt_link "$dest/bin/python3" python
	rt_link "$dest/bin/pip3" pip3
	rt_link "$dest/bin/pip3" pip

	rt_prog config 0 "写入 pip 镜像配置（阿里云）"
	mkdir -p "$dest/pip-cache"
	cat > /etc/pip.conf << EOF
[global]
index-url = https://mirrors.aliyun.com/pypi/simple/
trusted-host = mirrors.aliyun.com
cache-dir = $dest/pip-cache
disable-pip-version-check = true
timeout = 60
EOF

	rt_mark "$dest" "$PY_VER"
	rt_prog done 100 "Python $PY_VER 安装完成（$(rt_size "$dest")）"
	log "Python 完成：$dest（$(rt_size "$dest")）"
}

# ---------------------------------------------------------------- Node.js
install_nodejs() {
	step "Node.js $NODE_VER"
	local dest="$TARGET/nodejs" narch file url sha cur force_save
	if [ -f "$dest/.rtenv-version" ]; then
		cur=$(cat "$dest/.rtenv-version" 2>/dev/null)
		if [ "$cur" = "$NODE_VER" ]; then
			rt_skip "$dest" "Node.js $NODE_VER" && return 0
		else
			log "Node.js 当前已装 $cur，将切换为 $NODE_VER（下载成功后才删除旧目录）"
		fi
	fi
	case "$ARCH" in
		aarch64) narch=arm64 ;;
		x86_64)  narch=x64 ;;
	esac
	file="node-$NODE_VER-linux-$narch-musl.tar.xz"
	eval "sha=\$NODE_SHA_${NODE_KEY}_$ARCH"
	urls=$(rt_urls "$file" \
		"https://cdn.npmmirror.com/binaries/node-unofficial-builds/$NODE_VER/$file" \
		"https://unofficial-builds.nodejs.org/download/release/$NODE_VER/$file")

	rt_download "$urls" "$RTENV_TMP/node.tar.xz" "$sha" "Node.js $NODE_VER ($ARCH musl)"
	# 下载并校验通过后才清空旧目录
	if [ -d "$dest" ]; then
		force_save="$RTENV_FORCE"
		RTENV_FORCE=1
		rt_wipe "$dest" "Node.js"
		RTENV_FORCE="$force_save"
	fi
	rt_extract "$RTENV_TMP/node.tar.xz" "$dest" strip
	rm -f "$RTENV_TMP/node.tar.xz"

	rt_prog config 0 "检查 Node.js 运行依赖"
	# unofficial-builds 的 musl 版 node 动态依赖 libstdc++（原生 OpenWrt 默认未装）
	if ! "$dest/bin/node" -v >/dev/null 2>&1; then
		log "Node.js 依赖 libstdc++，尝试安装 libstdcpp6"
		rt_pkg_ensure libstdcpp6 || rt_pkg_ensure libstdcpp || warn "libstdc++ 安装失败"
	fi

	rt_prog link 0 "建立 node / npm / npx 命令软链"
	rt_link "$dest/bin/node" node
	rt_link "$dest/bin/npm" npm
	rt_link "$dest/bin/npx" npx

	rt_prog config 0 "写入 npm 镜像配置（npmmirror）"
	mkdir -p "$dest/etc" "$dest/npm-cache"
	cat > "$dest/etc/npmrc" << EOF
registry=https://registry.npmmirror.com
cache=$dest/npm-cache
fund=false
audit=false
EOF

	rt_mark "$dest" "$NODE_VER"
	rt_prog done 100 "Node.js $NODE_VER 安装完成（$(rt_size "$dest")）"
	log "Node.js 完成：$dest（$(rt_size "$dest")）"
}

# ---------------------------------------------------------------- Go
install_go() {
	step "Go $GO_VER"
	local dest="$TARGET/go" garch file url sha gopath
	rt_skip "$dest" "Go" && return 0
	rt_wipe "$dest" "Go"
	rt_wipe "$TARGET/go-path" "Go 缓存"
	case "$ARCH" in
		aarch64) garch=arm64 ;;
		x86_64)  garch=amd64 ;;
	esac
	file="go$GO_VER.linux-$garch.tar.gz"
	eval "sha=\$GO_SHA_$ARCH"
	urls=$(rt_urls "$file" \
		"https://mirrors.aliyun.com/golang/$file" \
		"https://mirrors.ustc.edu.cn/golang/$file")

	rt_download "$urls" "$RTENV_TMP/go.tar.gz" "$sha" "Go $GO_VER ($ARCH)"
	rt_extract "$RTENV_TMP/go.tar.gz" "$dest" strip
	rm -f "$RTENV_TMP/go.tar.gz"

	rt_prog config 0 "初始化 GOPATH 与编译缓存"
	gopath="$TARGET/go-path"
	mkdir -p "$gopath/bin" "$gopath/pkg/mod" "$gopath/cache/build"
	export GOENV="$gopath/env"
	"$dest/bin/go" env -w GOPATH="$gopath" >/dev/null 2>&1
	"$dest/bin/go" env -w GOCACHE="$gopath/cache/build" >/dev/null 2>&1
	"$dest/bin/go" env -w GOMODCACHE="$gopath/pkg/mod" >/dev/null 2>&1
	"$dest/bin/go" env -w GOPROXY="https://goproxy.cn,direct" >/dev/null 2>&1
	"$dest/bin/go" env -w GOSUMDB="sum.golang.google.cn" >/dev/null 2>&1
	"$dest/bin/go" env -w GOFLAGS="-buildvcs=false" >/dev/null 2>&1

	rt_prog link 0 "建立 go / gofmt 命令软链"
	rt_link "$dest/bin/go" go
	rt_link "$dest/bin/gofmt" gofmt

	rt_mark "$dest" "$GO_VER"
	rt_prog done 100 "Go $GO_VER 安装完成（$(rt_size "$dest")）"
	log "Go 完成：$dest（$(rt_size "$dest")），GOPATH=$gopath"
}

# ---------------------------------------------------------------- Rust
# rust_try <dist 服务器> <update root> <RUSTUP_HOME> <CARGO_HOME> <triple>
# 后台跑一次 rustup-init，同时按已写入体积刷新进度（rustup 自身进度不便于解析）
rust_try() {
	local dist="$1" upd="$2" rh="$3" ch="$4" triple="$5"
	local w="$RTENV_LOGDIR/w.rs" pid got pct txt total=419430400 t0

	rm -rf "$w"; mkdir -p "$w"
	(
		RUSTUP_HOME="$rh" CARGO_HOME="$ch" \
		RUSTUP_DIST_SERVER="$dist" RUSTUP_UPDATE_ROOT="$upd" \
			"$RTENV_TMP/rustup-init" -y --no-modify-path --profile minimal \
			--default-toolchain "stable-$triple" >/dev/null 2>&1
		echo $? > "$w/rc"
	) &
	pid=$!

	t0=$(date +%s)
	while [ ! -f "$w/rc" ]; do
		[ $(( $(date +%s) - t0 )) -lt 7200 ] || { warn "工具链安装超时，已中止"; break; }
		got=$(( $(rt_size_num "$rh") * 1024 ))
		pct=$(awk -v g="$got" -v t="$total" 'BEGIN{ p=g*100/t; if(p>97)p=97; if(p<0)p=0; printf "%d", p }')
		txt=$(awk -v g="$got" -v d="$dist" -v t="$total" 'BEGIN{
			sub(/\/rust$/,"",d);
			printf "安装 rustup 工具链 · 已写入 %.0f / %.0f MB（源 %s）", g/1048576, t/1048576, d }')
		rt_prog toolchain "$pct" "$txt" "$total"
		sleep 2
	done
	wait "$pid" 2>/dev/null
	[ "$(cat "$w/rc" 2>/dev/null)" = 0 ]
}

install_rust() {
	step "Rust (rustup, musl 工具链)"
	local rustup_home="$TARGET/rustup" cargo_home="$TARGET/cargo"
	rt_skip "$cargo_home" "Rust" && return 0
	rt_wipe "$cargo_home" "Rust"
	rt_wipe "$rustup_home" "Rust 工具链"
	local triple="$ARCH-unknown-linux-musl" sha tc ver

	eval "sha=\$RUSTUP_SHA_$ARCH"
	urls=$(rt_urls "rustup-init-$ARCH" \
		"https://rsproxy.cn/rustup/dist/$triple/rustup-init" \
		"https://static.rust-lang.org/rustup/dist/$triple/rustup-init")
	rt_download "$urls" \
		"$RTENV_TMP/rustup-init" "$sha" "rustup-init ($ARCH musl)"
	chmod 755 "$RTENV_TMP/rustup-init"

	mkdir -p "$rustup_home" "$cargo_home"
	rt_prog toolchain 0 "安装 rustup 工具链（约 400 MB，需数分钟）"
	log "正在安装工具链（约 400 MB，请耐心等待）..."

	# 自定义镜像里若含完整 rustup 分发树（<镜像>/rust/dist/channel-rust-stable.toml），
	# 工具链也走镜像，避免再连外网
	local dist_srv=https://rsproxy.cn upd_root=https://rsproxy.cn/rustup m
	m=$(rt_mirror)
	m=${m%/}
	if [ -n "$m" ]; then
		if rt_has_curl; then
			curl -fsI --connect-timeout 6 -m 12 "$m/rust/dist/channel-rust-stable.toml" >/dev/null 2>&1 \
				&& { dist_srv="$m/rust"; upd_root="$m/rust/rustup"; }
		else
			wget -q -O /dev/null -T 12 "$m/rust/dist/channel-rust-stable.toml" >/dev/null 2>&1 \
				&& { dist_srv="$m/rust"; upd_root="$m/rust/rustup"; }
		fi
	fi
	if [ "$dist_srv" != "https://rsproxy.cn" ]; then
		log "工具链使用自定义镜像：$dist_srv"
	fi

	rust_try "$dist_srv" "$upd_root" "$rustup_home" "$cargo_home" "$triple" || true
	if [ ! -x "$cargo_home/bin/rustc" ]; then
		warn "首选源失败，改用 rsproxy 重试"
		rust_try https://rsproxy.cn https://rsproxy.cn/rustup \
			"$rustup_home" "$cargo_home" "$triple" || true
	fi
	if [ ! -x "$cargo_home/bin/rustc" ]; then
		warn "镜像均失败，改用官方源重试"
		rust_try https://static.rust-lang.org https://static.rust-lang.org/rustup \
			"$rustup_home" "$cargo_home" "$triple" || true
	fi
	[ -x "$cargo_home/bin/rustc" ] || die "Rust 工具链安装失败"
	rm -f "$RTENV_TMP/rustup-init"

	# x86_64 的 rustc/cargo 动态依赖 libgcc_s.so.1（musl 自身不提供，aarch64 产物不需要）
	if ! "$cargo_home/bin/rustc" -V >/dev/null 2>&1; then
		if [ ! -e /usr/lib/libgcc_s.so.1 ] && [ ! -e /lib/libgcc_s.so.1 ]; then
			log "补齐 libgcc_s.so.1（rustc 运行时依赖）"
			rt_pkg_ensure libgcc1 || true
		fi
		if [ ! -e /usr/lib/libgcc_s.so.1 ] && [ ! -e /lib/libgcc_s.so.1 ]; then
			if [ -f "$RTENV_BASE/lib/libgcc_s.so.1.$ARCH" ]; then
				cp "$RTENV_BASE/lib/libgcc_s.so.1.$ARCH" /usr/lib/libgcc_s.so.1
				chmod 755 /usr/lib/libgcc_s.so.1
			else
				warn "缺少 libgcc_s.so.1，rustc 可能无法运行"
			fi
		fi
		"$cargo_home/bin/rustc" -V >/dev/null 2>&1 || warn "rustc 仍无法运行，请手动安装 libgcc1（apk add libgcc1 / opkg install libgcc1）"
	fi

	rt_prog config 0 "安装 rustfmt / clippy 组件"
	log "安装 rustfmt / clippy 组件"
	RUSTUP_HOME="$rustup_home" CARGO_HOME="$cargo_home" \
		"$cargo_home/bin/rustup" component add rustfmt clippy >/dev/null 2>&1 || warn "组件安装失败，不影响基本使用"

	cat > "$cargo_home/config.toml" << EOF
[source.crates-io]
replace-with = 'rsproxy-sparse'

[source.rsproxy-sparse]
registry = "sparse+https://rsproxy.cn/index/"

[net]
git-fetch-with-cli = true

[target.$triple]
linker = "rust-lld"
EOF

	tc=$(ls -d "$rustup_home"/toolchains/stable-* 2>/dev/null | head -1)
	if [ -n "$tc" ] && [ -e "$tc/lib/rustlib/$triple/bin/rust-lld" ]; then
		ln -sf "$tc/lib/rustlib/$triple/bin/rust-lld" /usr/bin/rust-lld
	fi

	rt_prog link 0 "建立 rustc / cargo 命令软链"
	for b in rustc cargo rustup rustfmt cargo-clippy clippy-driver; do
		[ -e "$cargo_home/bin/$b" ] && rt_link "$cargo_home/bin/$b" "$b"
	done

	# 让 cron / 服务无需环境变量也能找到
	rm -rf /root/.cargo /root/.rustup
	ln -sfn "$cargo_home" /root/.cargo
	ln -sfn "$rustup_home" /root/.rustup

	ver=$("$cargo_home/bin/rustc" -V 2>/dev/null | awk '{print $2}')
	rt_mark "$cargo_home" "${ver:-stable}"
	rt_prog done 100 "Rust 工具链安装完成（$(rt_size "$rustup_home")）"
	log "Rust 完成：$cargo_home（$(rt_size "$cargo_home") + 工具链 $(rt_size "$rustup_home")）"
}

# ---------------------------------------------------------------- Zig
install_zig() {
	step "Zig $ZIG_VER"
	local dest="$TARGET/zig" zarch file url sha
	rt_skip "$dest" "Zig" && return 0
	rt_wipe "$dest" "Zig"
	rt_wipe "$TARGET/zig-cache" "Zig 缓存"
	case "$ARCH" in
		aarch64) zarch=aarch64 ;;
		x86_64)  zarch=x86_64 ;;
	esac
	file="zig-$zarch-linux-$ZIG_VER.tar.xz"
	eval "sha=\$ZIG_SHA_$ARCH"
	urls=$(rt_urls "$file" \
		"https://ziglang.org/download/$ZIG_VER/$file")

	rt_download "$urls" "$RTENV_TMP/zig.tar.xz" "$sha" "Zig $ZIG_VER ($ARCH)"
	rt_extract "$RTENV_TMP/zig.tar.xz" "$dest" strip
	rm -f "$RTENV_TMP/zig.tar.xz"

	rt_prog config 0 "初始化 Zig 全局缓存目录"
	mkdir -p "$TARGET/zig-cache/global-cache"
	rt_link "$dest/zig" zig

	rt_mark "$dest" "$ZIG_VER"
	rt_prog done 100 "Zig $ZIG_VER 安装完成（$(rt_size "$dest")）"
	log "Zig 完成：$dest（$(rt_size "$dest")）"
}

# ---------------------------------------------------------------- Java
# 支持在界面选择 JDK LTS 版本（8/11/17/21/25），两种架构都有 musl 原生构建
install_java() {
	local jv jver vnd urlfile sha urls dest cur force_save
	jv=$(rt_java_ver)
	case " $JAVA_LTS " in
		*" $jv "*) ;;
		*) [ -n "$jv" ] && warn "不支持的 Java 版本：$jv，改用 $JAVA_DEF"
		   jv=$JAVA_DEF ;;
	esac
	eval "jver=\$JAVA_VER_$jv"
	eval "vnd=\$JAVA_VND_$jv"
	eval "urlfile=\$JAVA_URL_${jv}_$ARCH"
	eval "sha=\$JAVA_SHA_${jv}_$ARCH"

	step "Java $jv LTS (OpenJDK $jver, $vnd musl)"
	dest="$TARGET/java"

	# 版本一致才跳过；版本不同则视为“切换版本”，下载成功后再删旧目录
	if [ -f "$dest/.rtenv-version" ]; then
		cur=$(cat "$dest/.rtenv-version" 2>/dev/null)
		if [ "$cur" = "$jver" ]; then
			rt_skip "$dest" "Java $jv" && return 0
		else
			log "Java 当前已装 $cur，将切换为 $jv（$jver）：下载成功后才删除旧目录"
		fi
	fi

	case "$urlfile" in
		*github.com*)
			urls=$(rt_urls "$(basename "$urlfile")" "$urlfile" "https://gh-proxy.com/$urlfile") ;;
		*)
			urls=$(rt_urls "$(basename "$urlfile")" "$urlfile") ;;
	esac

	rt_download "$urls" "$RTENV_TMP/java.tar.gz" "$sha" "OpenJDK $jv ($ARCH musl)"
	if [ -d "$dest" ]; then
		force_save="$RTENV_FORCE"
		RTENV_FORCE=1
		rt_wipe "$dest" "Java"
		RTENV_FORCE="$force_save"
	fi
	rt_extract "$RTENV_TMP/java.tar.gz" "$dest" strip
	rm -f "$RTENV_TMP/java.tar.gz"

	rt_prog link 0 "建立 java / javac 等命令软链"
	# JDK 8 没有 jshell/jlink，存在才建软链
	for b in java javac jar jshell keytool jlink; do
		[ -e "$dest/bin/$b" ] && rt_link "$dest/bin/$b" "$b"
	done

	rt_mark "$dest" "$jver"
	rt_prog done 100 "JDK $jv LTS（$jver）安装完成（$(rt_size "$dest")）"
	log "Java 完成：$dest（$(rt_size "$dest")，JDK $jv LTS / $jver）"
}

# ---------------------------------------------------------------- Deno
# Deno 官方 Linux 产物动态链接 glibc，而 OpenWrt 只有 musl：
# 这里随包释放一份 glibc 兼容层（payload 内置 assets/glibc-<arch>.tar.gz），
# 用自带加载器 --library-path 启动，deno 的 TS / fetch / TLS 都实测可用
install_deno() {
	step "Deno $DENO_VER"
	local dest="$TARGET/deno" darch file urls sha cur force_save
	if [ -f "$dest/.rtenv-version" ]; then
		cur=$(cat "$dest/.rtenv-version" 2>/dev/null)
		if [ "$cur" = "$DENO_VER" ]; then
			rt_skip "$dest" "Deno $DENO_VER" && return 0
		else
			log "Deno 当前已装 $cur，将切换为 $DENO_VER（下载成功后才删除旧目录）"
		fi
	fi
	case "$ARCH" in
		aarch64) darch=aarch64 ;;
		x86_64)  darch=x86_64 ;;
	esac
	file="deno-$darch-unknown-linux-gnu.zip"
	eval "sha=\$DENO_SHA_${DENO_KEY}_$ARCH"
	urls=$(rt_urls "deno/v$DENO_VER/$file" \
		"https://gh-proxy.com/https://github.com/denoland/deno/releases/download/v$DENO_VER/$file" \
		"https://github.com/denoland/deno/releases/download/v$DENO_VER/$file")

	rt_download "$urls" "$RTENV_TMP/deno.zip" "$sha" "Deno $DENO_VER ($ARCH)"

	if [ -d "$dest" ]; then
		force_save="$RTENV_FORCE"
		RTENV_FORCE=1
		rt_wipe "$dest" "Deno"
		RTENV_FORCE="$force_save"
	fi

	rt_prog extract 0 "解压 deno 可执行文件"
	mkdir -p "$dest/bin" "$dest/compat"
	rm -rf "$RTENV_TMP/dz"
	rt_unzip "$RTENV_TMP/deno.zip" "$RTENV_TMP/dz" || die "解压失败：deno.zip（缺少 unzip）"
	[ -f "$RTENV_TMP/dz/deno" ] || die "deno 压缩包结构异常"
	cp "$RTENV_TMP/dz/deno" "$dest/bin/deno.bin"
	chmod 755 "$dest/bin/deno.bin"
	rm -rf "$RTENV_TMP/dz" "$RTENV_TMP/deno.zip"

	rt_prog extract 0 "释放 glibc 兼容层"
	rt_release_glibc "$dest/compat"

	rt_prog config 0 "生成 deno 启动包装脚本"
	cat > "$dest/bin/deno" << EOF
#!/bin/sh
# 由「运行环境安装器」生成：用内置 glibc 加载器启动 deno（OpenWrt 为 musl）
D="$dest"
L=\$(ls "\$D"/compat/ld-linux*.so.* 2>/dev/null | head -n 1)
[ -n "\$L" ] || { echo "deno: 缺少 glibc 兼容层（\$D/compat）" >&2; exit 1; }
[ -n "\$DENO_DIR" ] || DENO_DIR="\$D/cache"
export DENO_DIR
mkdir -p "\$DENO_DIR" 2>/dev/null
exec "\$L" --library-path "\$D/compat" "\$D/bin/deno.bin" "\$@"
EOF
	chmod 755 "$dest/bin/deno"

	rt_prog link 0 "建立 deno 命令软链"
	rt_link "$dest/bin/deno" deno

	rt_mark "$dest" "$DENO_VER"
	rt_prog done 100 "Deno $DENO_VER 安装完成（$(rt_size "$dest")）"
	log "Deno 完成：$dest（$(rt_size "$dest")）"
}

# ---------------------------------------------------------------- Bun
# 官方提供 musl 原生构建，无需兼容层
install_bun() {
	step "Bun $BUN_VER"
	local dest="$TARGET/bun" barch file urls sha cur force_save bin
	if [ -f "$dest/.rtenv-version" ]; then
		cur=$(cat "$dest/.rtenv-version" 2>/dev/null)
		if [ "$cur" = "$BUN_VER" ]; then
			rt_skip "$dest" "Bun $BUN_VER" && return 0
		else
			log "Bun 当前已装 $cur，将切换为 $BUN_VER（下载成功后才删除旧目录）"
		fi
	fi
	case "$ARCH" in
		aarch64) barch=aarch64 ;;
		x86_64)  barch=x64 ;;
	esac
	file="bun-linux-$barch-musl.zip"
	eval "sha=\$BUN_SHA_${BUN_KEY}_$ARCH"
	# Bun 的 release tag 带 bun- 前缀（bun-v1.4.5），BUN_VER 里只存 v1.4.5
	urls=$(rt_urls "bun/$BUN_VER/$file" \
		"https://gh-proxy.com/https://github.com/oven-sh/bun/releases/download/bun-$BUN_VER/$file" \
		"https://github.com/oven-sh/bun/releases/download/bun-$BUN_VER/$file")

	rt_download "$urls" "$RTENV_TMP/bun.zip" "$sha" "Bun $BUN_VER ($ARCH musl)"

	if [ -d "$dest" ]; then
		force_save="$RTENV_FORCE"
		RTENV_FORCE=1
		rt_wipe "$dest" "Bun"
		RTENV_FORCE="$force_save"
	fi

	rt_prog extract 0 "解压 bun 可执行文件"
	mkdir -p "$dest/bin"
	rm -rf "$RTENV_TMP/bz"
	rt_unzip "$RTENV_TMP/bun.zip" "$RTENV_TMP/bz" || die "解压失败：bun.zip（缺少 unzip）"
	bin=$(ls "$RTENV_TMP"/bz/*/bun 2>/dev/null | head -n 1)
	[ -n "$bin" ] || bin=$(ls "$RTENV_TMP"/bz/bun 2>/dev/null | head -n 1)
	[ -f "$bin" ] || die "bun 压缩包结构异常"
	cp "$bin" "$dest/bin/bun"
	chmod 755 "$dest/bin/bun"
	rm -rf "$RTENV_TMP/bz" "$RTENV_TMP/bun.zip"

	rt_prog link 0 "建立 bun / bunx 命令软链"
	rt_link "$dest/bin/bun" bun
	rt_link "$dest/bin/bun" bunx

	rt_mark "$dest" "$BUN_VER"
	rt_prog done 100 "Bun $BUN_VER 安装完成（$(rt_size "$dest")）"
	log "Bun 完成：$dest（$(rt_size "$dest")）"
}

# ---------------------------------------------------------------- LuaJIT
# 二进制取自 OpenWrt 官方 feed 的 LuaJIT 2.1（musl 原生），随包内置无需下载；
# luajit 动态依赖 libluajit-5.1.so.2，用包装脚本带上本地库路径
install_luajit() {
	step "LuaJIT $LJ_VER"
	local dest="$TARGET/luajit" cur force_save
	if [ -f "$dest/.rtenv-version" ]; then
		cur=$(cat "$dest/.rtenv-version" 2>/dev/null)
		if [ "$cur" = "$LJ_VER" ]; then
			rt_skip "$dest" "LuaJIT $LJ_VER" && return 0
		else
			log "LuaJIT 当前已装 $cur，将切换为 $LJ_VER"
		fi
	fi

	if [ -d "$dest" ]; then
		force_save="$RTENV_FORCE"
		RTENV_FORCE=1
		rt_wipe "$dest" "LuaJIT"
		RTENV_FORCE="$force_save"
	fi

	rt_prog extract 0 "释放 LuaJIT（内置包）"
	mkdir -p "$dest/bin" "$dest/lib"
	tar -xzf "$RTENV_BASE/assets/luajit-$ARCH.tar.gz" -C "$dest" \
		|| die "缺少 LuaJIT 内置包（$RTENV_BASE/assets/luajit-$ARCH.tar.gz）"
	chmod 755 "$dest/bin/luajit.real" "$dest/lib/libluajit-5.1.so.2" 2>/dev/null

	rt_prog config 0 "生成 luajit 启动包装脚本"
	cat > "$dest/bin/luajit" << EOF
#!/bin/sh
# 由「运行环境安装器」生成：带上自带的 libluajit
D="$dest"
LD_LIBRARY_PATH="\$D/lib\${LD_LIBRARY_PATH:+:\$LD_LIBRARY_PATH}"
export LD_LIBRARY_PATH
exec "\$D/bin/luajit.real" "\$@"
EOF
	chmod 755 "$dest/bin/luajit"

	rt_prog link 0 "建立 luajit 命令软链"
	rt_link "$dest/bin/luajit" luajit

	rt_mark "$dest" "$LJ_VER"
	rt_prog done 100 "LuaJIT $LJ_VER 安装完成（$(rt_size "$dest")）"
	log "LuaJIT 完成：$dest（$(rt_size "$dest")）"
}

# ---------------------------------------------------------------- PHP
# 通用 php.ini（8.2~8.5 的静态构建没有 extension_dir 概念，扩展全编译进二进制）
php_write_ini() {
	local dest="$1"
	mkdir -p "$dest/etc"
	cat > "$dest/etc/php.ini" << EOF
; 由「运行环境安装器」生成：PHP $PHP_VER
memory_limit = 256M
date.timezone = Asia/Shanghai
display_errors = On
error_reporting = E_ALL & ~E_DEPRECATED & ~E_STRICT
phar.readonly = Off
EOF
}

# php 启动包装脚本：固定 php.ini 位置，8.6 还要带上随包的依赖库
php_write_wrapper() {
	local dest="$1" extra="$2"
	cat > "$dest/bin/php" << EOF
#!/bin/sh
# 由「运行环境安装器」生成
D="$dest"
$extra
PHPRC="\$D/etc"
export PHPRC
exec "\$D/bin/php.real" "\$@"
EOF
	chmod 755 "$dest/bin/php"
}

install_php() {
	step "PHP $PHP_VER"
	local dest="$TARGET/php" par file urls sha cur force_save
	if [ -f "$dest/.rtenv-version" ]; then
		cur=$(cat "$dest/.rtenv-version" 2>/dev/null)
		if [ "$cur" = "$PHP_VER" ]; then
			rt_skip "$dest" "PHP $PHP_VER" && return 0
		else
			log "PHP 当前已装 $cur，将切换为 $PHP_VER（下载成功后才删除旧目录）"
		fi
	fi
	case "$ARCH" in
		aarch64) par=aarch64 ;;
		x86_64)  par=x86_64 ;;
	esac
	eval "sha=\$PHP_SHA_${PHP_KEY}_$ARCH"

	if [ "$PHP_KEY" = "86" ]; then
		# 8.6 上游还没有 musl 静态构建，用 Alpine 的 musl 构建 + 随包依赖库
		file="php86-rootfs-$par.tar.gz"
		urls=$(rt_urls "$file" \
			"https://gh-proxy.com/https://github.com/HWYWL/runtime-env/releases/download/$PHP86_ASSET_TAG/$file" \
			"https://github.com/HWYWL/runtime-env/releases/download/$PHP86_ASSET_TAG/$file")
		rt_download "$urls" "$RTENV_TMP/php.tar.gz" "$sha" "PHP $PHP_VER ($ARCH musl)"
	else
		file="php-$PHP_VER-cli-linux-$par.tar.gz"
		urls=$(rt_urls "php/$PHP_VER/$file" \
			"https://gh-proxy.com/https://dl.static-php.dev/static-php-cli/common/$file" \
			"https://dl.static-php.dev/static-php-cli/common/$file")
		rt_download "$urls" "$RTENV_TMP/php.tar.gz" "$sha" "PHP $PHP_VER ($ARCH static)"
	fi

	if [ -d "$dest" ]; then
		force_save="$RTENV_FORCE"
		RTENV_FORCE=1
		rt_wipe "$dest" "PHP"
		RTENV_FORCE="$force_save"
	fi
	mkdir -p "$dest"

	if [ "$PHP_KEY" = "86" ]; then
		rt_prog extract 0 "解压 PHP 8.6 与依赖库（约 45 MB）"
		tar -xzf "$RTENV_TMP/php.tar.gz" -C "$dest" || die "解压失败：php86-rootfs"
		[ -x "$dest/php/bin/php86" ] || die "PHP 压缩包结构异常"
		mkdir -p "$dest/bin" "$dest/lib"
		mv "$dest/php/bin/php86" "$dest/bin/php.real"
		# 归档里是 php/ 与 php86.ini.in：库与扩展挪到 dest 下，路径更整齐
		mv "$dest/php/lib"/* "$dest/lib/"
		rmdir "$dest/php/lib" "$dest/php/bin" "$dest/php" 2>/dev/null
		chmod 755 "$dest/bin/php.real"
		rt_prog config 0 "写入 php.ini（含扩展清单）"
		mkdir -p "$dest/etc"
		sed "s|@DEST@|$dest|g" "$dest/php86.ini.in" > "$dest/etc/php.ini"
		rm -f "$dest/php86.ini.in"
		php_write_wrapper "$dest" 'LD_LIBRARY_PATH="$D/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
export LD_LIBRARY_PATH'
	else
		rt_prog extract 0 "解压 PHP 静态可执行文件"
		mkdir -p "$dest/bin"
		tar -xzf "$RTENV_TMP/php.tar.gz" -C "$dest/bin" || die "解压失败：php.tar.gz"
		[ -f "$dest/bin/php" ] || die "PHP 压缩包结构异常"
		mv "$dest/bin/php" "$dest/bin/php.real"
		chmod 755 "$dest/bin/php.real"
		php_write_ini "$dest"
		php_write_wrapper "$dest" ''
	fi
	rm -f "$RTENV_TMP/php.tar.gz"

	rt_prog config 0 "自检：php -v"
	"$dest/bin/php" -r 'echo PHP_VERSION, PHP_EOL;' >/dev/null 2>&1 \
		|| warn "php 自检未通过（可稍后手动运行 php -v 查看）"

	rt_prog link 0 "建立 php 命令软链"
	rt_link "$dest/bin/php" php

	rt_mark "$dest" "$PHP_VER"
	rt_prog done 100 "PHP $PHP_VER 安装完成（$(rt_size "$dest")）"
	log "PHP 完成：$dest（$(rt_size "$dest")）"
}

# ---------------------------------------------------------------- 收尾
write_state() {
	local disk
	disk=$(dirname "$TARGET")
	[ -f /etc/config/runtime_installer ] || printf "config runtime_installer\n\toption path ''\n" > /etc/config/runtime_installer
	uci -q set runtime_installer.@runtime_installer[0].path="$disk" || true
	uci -q set runtime_installer.@runtime_installer[0].target="$TARGET" || true
	uci -q set runtime_installer.@runtime_installer[0].comps="$COMPS" || true
	uci -q commit runtime_installer || true
}

# ---------------------------------------------------------------- 主流程
log "=============================================="
log " 运行环境安装器 一键安装开始"
log "=============================================="

FAILED=""
RT_PROG_TOTAL=$(printf '%s' "$COMPS" | tr ',' '\n' | grep -c .)
RT_PROG_LIST=$(printf '%s' "$COMPS" | tr ',' ' ')
RT_PROG_IDX=0
RT_PROG_DONE=''
RT_PROG_FAILED=''
rt_prog prep 0 "准备安装到 $TARGET"

for c in $(echo "$COMPS" | tr ',' ' '); do
	RT_PROG_IDX=$((RT_PROG_IDX + 1))
	RT_PROG_COMP="$c"
	RT_PROG_EXPECT=$(comp_size "$c")
	export RT_PROG_EXPECT
	rt_prog prep 0 "准备安装 $c（$RT_PROG_IDX / $RT_PROG_TOTAL）"
	# 每个组件放子 shell 里跑：单个组件 die 不会中断整批安装
	cok=1
	(
		case "$c" in
			python) install_python ;;
			nodejs) install_nodejs ;;
			go)     install_go ;;
			rust)   install_rust ;;
			zig)    install_zig ;;
			java)   install_java ;;
			deno)   install_deno ;;
			bun)    install_bun ;;
			luajit) install_luajit ;;
			php)    install_php ;;
			*) warn "未知组件：$c"; exit 1 ;;
		esac
	) || {
		cok=0
		warn "组件 $c 安装失败，继续其余组件"
		FAILED="$FAILED $c"
		RT_PROG_FAILED="$RT_PROG_FAILED,$c"
		rt_prog fail 0 "$c 安装失败，继续其余组件"
	}
	# 只有真正装成的组件才算完成，否则失败组件会同时出现在 done 与 failed 里
	if [ "$cok" = 1 ]; then
		RT_PROG_DONE="$RT_PROG_DONE,$c"
		rt_prog prep 100 "$c 处理结束（$RT_PROG_IDX / $RT_PROG_TOTAL）"
	fi
done
RT_PROG_FAILED=$(printf '%s' "$RT_PROG_FAILED" | sed 's/^,//')
RT_PROG_DONE=$(printf '%s' "$RT_PROG_DONE" | sed 's/^,//')

# 补齐 /usr/bin 命令软链（已安装但软链丢失时也能修复）
ensure_links() {
	local d="$TARGET" tc
	if [ -f "$d/python/.rtenv-version" ]; then
		[ -e /usr/bin/python3 ] || rt_link "$d/python/bin/python3" python3
		[ -e /usr/bin/python ]  || rt_link "$d/python/bin/python3" python
		[ -e /usr/bin/pip3 ]    || rt_link "$d/python/bin/pip3" pip3
		[ -e /usr/bin/pip ]     || rt_link "$d/python/bin/pip3" pip
	fi
	if [ -f "$d/nodejs/.rtenv-version" ]; then
		[ -e /usr/bin/node ] || rt_link "$d/nodejs/bin/node" node
		[ -e /usr/bin/npm ]  || rt_link "$d/nodejs/bin/npm" npm
		[ -e /usr/bin/npx ]  || rt_link "$d/nodejs/bin/npx" npx
	fi
	if [ -f "$d/go/.rtenv-version" ]; then
		[ -e /usr/bin/go ]    || rt_link "$d/go/bin/go" go
		[ -e /usr/bin/gofmt ] || rt_link "$d/go/bin/gofmt" gofmt
	fi
	if [ -f "$d/cargo/.rtenv-version" ]; then
		for b in rustc cargo rustup rustfmt cargo-clippy clippy-driver; do
			[ -e "/usr/bin/$b" ] || { [ -e "$d/cargo/bin/$b" ] && rt_link "$d/cargo/bin/$b" "$b"; }
		done
		if [ ! -e /usr/bin/rust-lld ]; then
			tc=$(ls -d "$d"/rustup/toolchains/stable-* 2>/dev/null | head -1)
			[ -n "$tc" ] && [ -e "$tc/lib/rustlib/$ARCH-unknown-linux-musl/bin/rust-lld" ] \
				&& ln -sf "$tc/lib/rustlib/$ARCH-unknown-linux-musl/bin/rust-lld" /usr/bin/rust-lld
		fi
	fi
	if [ -f "$d/zig/.rtenv-version" ]; then
		[ -e /usr/bin/zig ] || rt_link "$d/zig/zig" zig
	fi
	if [ -f "$d/java/.rtenv-version" ]; then
		for b in java javac jar jshell keytool jlink; do
			[ -e "/usr/bin/$b" ] || { [ -e "$d/java/bin/$b" ] && rt_link "$d/java/bin/$b" "$b"; }
		done
	fi
	if [ -f "$d/deno/.rtenv-version" ]; then
		[ -e /usr/bin/deno ] || rt_link "$d/deno/bin/deno" deno
	fi
	if [ -f "$d/bun/.rtenv-version" ]; then
		[ -e /usr/bin/bun ]  || rt_link "$d/bun/bin/bun" bun
		[ -e /usr/bin/bunx ] || rt_link "$d/bun/bin/bun" bunx
	fi
	if [ -f "$d/luajit/.rtenv-version" ]; then
		[ -e /usr/bin/luajit ] || rt_link "$d/luajit/bin/luajit" luajit
	fi
	if [ -f "$d/php/.rtenv-version" ]; then
		[ -e /usr/bin/php ] || rt_link "$d/php/bin/php" php
	fi
	install_cc_shim
}

# rustc 直接编译（rustc hello.rs）默认调用 cc 链接。系统没有 cc 时提供一个垫片：
# 把 gcc 风格的 -Wl,xxx 参数翻译成 LLD 原生参数，让 rustc 开箱可用。
# 该垫片只做链接，不提供 C 编译能力，也不会覆盖真实存在的 cc。
install_cc_shim() {
	[ -x "$TARGET/cargo/bin/rustc" ] || return 0
	[ -e /usr/bin/rust-lld ] || return 0
	[ -e /usr/bin/cc ] && return 0
	[ -e /bin/cc ] && return 0
	cat > /usr/libexec/runtime-installer/cc <<'CCEOF'
#!/bin/sh
# 由「运行环境安装器」生成：gcc 风格链接参数 -> LLD 原生参数
set -f
out=""
for a in "$@"; do
	case "$a" in
		-Wl,*)
			body=${a#-Wl,}
			oldIFS=$IFS; IFS=,
			for p in $body; do out="$out $p"; done
			IFS=$oldIFS
			;;
		-nostartfiles|-nodefaultlibs|-m64|-m32) ;;
		*) out="$out $a" ;;
	esac
done
exec /usr/bin/rust-lld -flavor gnu $out
CCEOF
	chmod 755 /usr/libexec/runtime-installer/cc
	ln -sf /usr/libexec/runtime-installer/cc /usr/bin/cc
	log "已提供 cc 链接垫片：rustc 直接编译可用（仅链接 Rust 产物，不提供 C 编译）"
}

ensure_links

sync_profile() {
	rt_sync_profile "$TARGET"
	log "已写入 /etc/profile.d/runtime-installer.sh"
}

sync_profile
write_state
rm -rf "$RTENV_TMP"

step "全部完成"
log "安装位置：$TARGET"
for c in $(echo "$COMPS" | tr ',' ' '); do
	case "$c" in
		rust) d="$TARGET/cargo" ;;
		*)    d="$TARGET/$c" ;;
	esac
	if [ -f "$d/.rtenv-version" ]; then
		log "  $c -> $(cat "$d/.rtenv-version")"
	else
		log "  $c -> 未完成"
	fi
done
log "重新登录 SSH 或执行 . /etc/profile.d/runtime-installer.sh 即可生效"

if [ -n "$FAILED" ]; then
	RT_PROG_COMP=''
	rt_prog fail 100 "部分组件未完成：$FAILED"
else
	RT_PROG_COMP=''
	RT_PROG_IDX=$RT_PROG_TOTAL
	rt_prog done 100 "全部完成，安装位置 $TARGET"
fi

if [ -n "$FAILED" ]; then
	warn "以下组件未能完成：$FAILED（已完成的可直接使用，重新点安装会跳过它们重试失败的）"
	exit 1
fi
