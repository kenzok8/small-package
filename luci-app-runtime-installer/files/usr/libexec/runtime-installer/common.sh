#!/bin/sh
# 运行环境安装器 - 公共函数库

RTENV_BASE=/usr/libexec/runtime-installer
RTENV_TMP=${RTENV_TMP:-/tmp/runtime-installer-dl}
RTENV_LOGDIR=/tmp/runtime-installer
RTENV_LOG=$RTENV_LOGDIR/install.log
RTENV_PID=$RTENV_LOGDIR/install.pid
RTENV_PROG=$RTENV_LOGDIR/progress.json

# 进度上报：界面轮询 log.sh 读取这个文件
# stage: prep | download | verify | extract | toolchain | config | link | done | skip | fail
RT_PROG_COMP=''
RT_PROG_IDX=0
RT_PROG_TOTAL=0
RT_PROG_DONE=''
RT_PROG_FAILED=''
RT_PROG_LIST=''

# rt_prog <stage> <百分比> <说明> [总字节数]
# 说明文字会写进 JSON，先去掉会破坏 JSON 的字符
rt_prog() {
	local stage="$1" pct="$2" detail="$3" bytes="${4:-0}" overall=0
	pct=$(printf '%s' "${pct:-0}" | tr -dc '0-9')
	[ -n "$pct" ] || pct=0
	[ "$pct" -le 100 ] 2>/dev/null || pct=100
	bytes=$(printf '%s' "${bytes:-0}" | tr -dc '0-9')
	[ -n "$bytes" ] || bytes=0
	detail=$(printf '%s' "${detail:-}" | tr -d '"\\' | tr -d '\r\n')
	if [ "${RT_PROG_TOTAL:-0}" -gt 0 ] 2>/dev/null; then
		overall=$(awk -v i="${RT_PROG_IDX:-0}" -v p="$pct" -v t="$RT_PROG_TOTAL" \
			'BEGIN{ o=((i-1)+p/100)/t*100; if(o<0)o=0; if(o>100)o=100; printf "%d", o }')
	fi
	# 列表首项前面会多一个逗号（循环里统一 append），写文件前去掉
	RT_PROG_DONE=$(printf '%s' "${RT_PROG_DONE:-}" | sed 's/^,*//')
	RT_PROG_FAILED=$(printf '%s' "${RT_PROG_FAILED:-}" | sed 's/^,*//')
	[ -d "$RTENV_LOGDIR" ] || mkdir -p "$RTENV_LOGDIR" 2>/dev/null
	printf '{"running":1,"comp":"%s","stage":"%s","pct":%s,"bytes":%s,"detail":"%s","idx":%s,"total":%s,"overall":%s,"done":"%s","failed":"%s","list":"%s"}\n' \
		"${RT_PROG_COMP:-}" "$stage" "$pct" "$bytes" "$detail" \
		"${RT_PROG_IDX:-0}" "${RT_PROG_TOTAL:-0}" "$overall" \
		"${RT_PROG_DONE:-}" "${RT_PROG_FAILED:-}" "${RT_PROG_LIST:-}" > "$RTENV_PROG.tmp" 2>/dev/null \
		&& mv "$RTENV_PROG.tmp" "$RTENV_PROG" 2>/dev/null
	return 0
}

# 取已下载文件的总字节数：优先读 HTTP 响应头里的 Content-Length
rt_hdr_len() {
	[ -f "$1" ] || return 0
	local n
	n=$(sed -n 's/^[Cc]ontent-[Ll]ength: *\([0-9][0-9]*\).*/\1/p' "$1" 2>/dev/null | tail -1)
	[ -n "$n" ] && printf '%s' "$n"
}

# 取压缩包解开后的大致字节数（拿不到则返回空，界面改为不确定态）
rt_unpack_size() {
	case "$1" in
		*.tar.xz)
			if command -v xz >/dev/null 2>&1; then
				xz --robot -l "$1" 2>/dev/null | awk '$1=="totals"{print $5}'
			fi
			;;
		*.tar.gz|*.tgz)
			gzip -l "$1" 2>/dev/null | awk '$1 ~ /^[0-9]+$/ {print $2; exit}'
			;;
	esac
}

log() { printf '%s %s\n' "$(date '+%H:%M:%S')" "$*"; }
warn() { printf '%s [警告] %s\n' "$(date '+%H:%M:%S')" "$*" >&2; }
die() { printf '%s [错误] %s\n' "$(date '+%H:%M:%S')" "$*" >&2; exit 1; }
step() { printf '\n%s ==== %s ====\n' "$(date '+%H:%M:%S')" "$*"; }

rt_arch() {
	local m
	m=$(uname -m)
	case "$m" in
		aarch64|arm64) echo aarch64 ;;
		x86_64|amd64) echo x86_64 ;;
		*) die "不支持的 CPU 架构：$m" ;;
	esac
}

# 安装基准目录：优先生效环境变量，其次 uci 记录
rt_target() {
	if [ -n "$RTENV_TARGET" ]; then
		echo "$RTENV_TARGET"
		return
	fi
	local p
	p=$(uci -q get runtime_installer.@runtime_installer[0].target 2>/dev/null)
	if [ -z "$p" ]; then
		p=$(uci -q get runtime_installer.@runtime_installer[0].path 2>/dev/null)
		[ -n "$p" ] && p="$p/dev-env"
	fi
	if [ -z "$p" ]; then
		p=$(uci -q get istore.istore.last_path 2>/dev/null)
		[ -n "$p" ] && p="$p/dev-env"
	fi
	if [ -z "$p" ]; then
		# 尚无记录时跟随磁盘探测结果，避免落到不存在的默认路径
		p=$(/usr/libexec/runtime-installer/detect.sh 2>/dev/null | sed -n 's/.*"current":"\([^"]*\)".*/\1/p')
		[ -n "$p" ] && p="$p/dev-env"
	fi
	[ -n "$p" ] || p=/opt/dev-env
	echo "$p"
}

# 已安装组件的处理方式：skip（默认，已装跳过）| overwrite（覆盖重装）
rt_mode() {
	if [ -n "$RTENV_MODE" ]; then
		echo "$RTENV_MODE"
		return
	fi
	local m
	m=$(uci -q get runtime_installer.@runtime_installer[0].mode 2>/dev/null)
	[ -n "$m" ] || m=skip
	echo "$m"
}

rt_free_mb() {
	local f
	# busybox 的 df 未必支持 -P，取不到时退回普通 -k
	f=$(df -kP "$1" 2>/dev/null | sed -n '2p' | awk '{print $4}')
	[ -n "$f" ] || f=$(df -k "$1" 2>/dev/null | sed -n '2p' | awk '{print $4}')
	printf '%s' "${f:-0}" | awk '{printf "%d", $1/1024}'
}

# 所选组件版本（python / nodejs / java）：环境变量优先，其次 uci，留空则由 install.sh 取默认
rt_comp_ver() {
	local c="$1" env var e
	case "$c" in
		python) env=RTENV_PYTHON_VER; var=python_ver ;;
		nodejs) env=RTENV_NODE_VER;   var=node_ver ;;
		java)   env=RTENV_JAVA_VER;   var=java_ver ;;
		deno)   env=RTENV_DENO_VER;   var=deno_ver ;;
		bun)    env=RTENV_BUN_VER;    var=bun_ver ;;
		luajit) env=RTENV_LUAJIT_VER; var=luajit_ver ;;
		php)    env=RTENV_PHP_VER;    var=php_ver ;;
		*) return 1 ;;
	esac
	eval "e=\$$env"
	if [ -n "$e" ]; then
		echo "$e"
		return
	fi
	uci -q get runtime_installer.@runtime_installer[0].$var 2>/dev/null
}

# 兼容旧调用
rt_java_ver() {
	rt_comp_ver java
}

# rt_pick_key <组件> <可选键列表> <默认键>：把界面选择收敛为合法键
rt_pick_key() {
	local c="$1" list=" $2 " def="$3" sel
	sel=$(rt_comp_ver "$c" 2>/dev/null)
	[ -n "$sel" ] || { echo "$def"; return; }
	case "$list" in
		*" $sel "*) echo "$sel" ;;
		*) warn "不支持的 $c 版本：$sel，改用默认 $def"; echo "$def" ;;
	esac
}

# 自定义镜像根地址（可选）：uci runtime_installer.mirror 或环境变量 RTENV_MIRROR
# 约定：镜像根下直接放各安装包，文件名与官方一致（rustup-init 例外，见 install.sh）
rt_mirror() {
	if [ -n "$RTENV_MIRROR" ]; then
		echo "$RTENV_MIRROR"
		return
	fi
	uci -q get runtime_installer.@runtime_installer[0].mirror 2>/dev/null
}

# rt_urls <文件名> <备用地址...>：拼出候选地址列表（镜像优先）
rt_urls() {
	local file="$1" m
	shift
	m=$(rt_mirror)
	[ -n "$m" ] && printf '%s/%s ' "$m" "$file"
	printf '%s\n' "$*"
}

# 统一下载原语：优先 curl（支持重试/断点），系统没装 curl 时退回 busybox wget
# 原生 OpenWrt 镜像不带 curl，iStoreOS 等则自带，这里两种都要能用
rt_has_curl() { command -v curl >/dev/null 2>&1; }

rt_fetch() {
	local u="$1" out="$2"
	if rt_has_curl; then
		# 速度过低（<8KB/s 持续 60s）直接判失败，避免卡在慢源上耗尽时间
		curl -fsSL --retry 1 --retry-delay 2 --connect-timeout 15 \
			--speed-limit 8192 --speed-time 60 --max-time 3600 \
			-o "$out" "$u" 2>/dev/null
	else
		wget -q -O "$out" -T 60 "$u" 2>/dev/null
	fi
}

# rt_fetch_prog <url> <输出文件> <说明>
# 后台下载 + 每秒刷新一次进度（已下载体积 / 总字节 / 速度）
rt_fetch_prog() {
	local u="$1" part="$2" what="$3"
	local w="$RTENV_LOGDIR/w.dl" pid got total last=0 sp txt t0

	rm -rf "$w"; mkdir -p "$w"
	rm -f "$part" "$w/hdr" "$w/rc"

	(
		if rt_has_curl; then
			curl -fsSL --retry 1 --retry-delay 2 --connect-timeout 15 \
				--speed-limit 8192 --speed-time 60 --max-time 3600 \
				-D "$w/hdr" -o "$part" "$u" 2>/dev/null
		else
			wget -q -O "$part" -T 60 "$u" 2>/dev/null
		fi
		echo $? > "$w/rc"
	) &
	pid=$!

	# 注意：ash 里已退出但未回收的子进程仍是僵尸，kill -0 会一直成功，
	# 因此用哨兵文件判断结束，而不是 kill -0；哨兵放 /tmp，目标盘写满也能退出
	t0=$(date +%s)
	while [ ! -f "$w/rc" ]; do
		[ $(( $(date +%s) - t0 )) -lt 7200 ] || { warn "下载超时，已中止"; break; }
		got=0
		[ -f "$part" ] && got=$(wc -c < "$part" 2>/dev/null | tr -d ' \t')
		[ -n "$got" ] || got=0
		total=$(rt_hdr_len "$w/hdr")
		[ -n "$total" ] || total=0
		sp=$(awk -v g="$got" -v l="$last" 'BEGIN{ d=g-l; if(d<0)d=0; printf "%.1f", d/1048576 }')
		last=$got
		if [ "$total" -gt 0 ] 2>/dev/null; then
			txt=$(awk -v g="$got" -v t="$total" -v s="$sp" -v w="$what" 'BEGIN{
				printf "下载 %s · %.0f / %.0f MB · %s MB/s", w, g/1048576, t/1048576, s }')
			rt_prog download "$(awk -v g="$got" -v t="$total" 'BEGIN{ p=g*100/t; if(p>99)p=99; printf "%d", p }')" "$txt" "$total"
		else
			txt=$(awk -v g="$got" -v s="$sp" -v w="$what" 'BEGIN{ printf "下载 %s · %.0f MB · %s MB/s", w, g/1048576, s }')
			rt_prog download 0 "$txt" 0
		fi
		sleep 1
	done

	wait "$pid" 2>/dev/null
	[ "$(cat "$w/rc" 2>/dev/null)" = 0 ]
}

# rt_download <候选地址列表（空格分隔）> <输出文件> <sha256|空> <描述>
# 按顺序逐个尝试，SHA256 通过即采用；全部失败才报错
rt_download() {
	local urls="$1" out="$2" sha="$3" what="$4"
	local u got size t0 t1 el sp ok=0

	mkdir -p "$(dirname "$out")"
	log "下载 ${what:-组件}"
	for u in $urls; do
		log "      源 $u"
		rt_prog download 0 "连接源：$(printf '%s' "$u" | sed 's#^\(https\{0,1\}://[^/]*\).*#\1#')"
		t0=$(date +%s)
		if ! rt_fetch_prog "$u" "$out.part" "${what:-组件}"; then
			warn "该源不可用，换下一个"
			rm -f "$out.part"
			continue
		fi
		t1=$(date +%s)
		if [ -n "$sha" ]; then
			rt_prog verify 0 "校验 SHA256（${what:-组件}）"
			got=$(sha256sum "$out.part" 2>/dev/null | awk '{print $1}')
			if [ "$got" != "$sha" ]; then
				warn "校验不符（$(printf '%s' "$got" | cut -c1-12)…），换下一个源"
				rm -f "$out.part"
				continue
			fi
		fi
		mv "$out.part" "$out"
		size=$(du -m "$out" 2>/dev/null | awk '{print $1}')
		el=$((t1 - t0))
		sp=""
		if [ "$el" -gt 0 ]; then
			sp=$(awk -v s="${size:-0}" -v d="$el" 'BEGIN{ printf " (%.1f MB/s)", s/d }')
		fi
		log "已下载 ${size:-?} MB${sp}"
		[ -n "$sha" ] && log "SHA256 校验通过"
		ok=1
		break
	done
	rm -f "$out.part"

	if [ "$ok" != 1 ]; then
		[ -n "$sha" ] || warn "该组件未提供校验值"
		die "全部下载源均失败：$urls"
	fi
	[ -n "$sha" ] || warn "该组件未提供校验值，跳过 SHA256"
}

# rt_extract <文件> <目标目录> <strip|no>
# 注意：原生 OpenWrt 的 busybox tar 不支持 -J（xz），需要 xz 命令配合管道解包
rt_untar_xz() {
	local f="$1" dest="$2"
	if tar -xJf "$f" -C "$dest" 2>/dev/null; then
		return 0
	fi
	if command -v xz >/dev/null 2>&1; then
		xz -dc "$f" | tar -xf - -C "$dest"
	elif command -v unxz >/dev/null 2>&1; then
		unxz -c "$f" | tar -xf - -C "$dest"
	else
		return 1
	fi
}

rt_extract() {
	local f="$1" dest="$2" strip="$3" inner tsize pid got pct txt approx w="$RTENV_LOGDIR/w.ex" t0
	mkdir -p "$dest"
	rm -rf "$dest"/*
	mkdir -p "$RTENV_TMP/x"
	rm -rf "$RTENV_TMP/x"/*
	rm -rf "$w"; mkdir -p "$w"

	tsize=$(rt_unpack_size "$f")
	[ -n "$tsize" ] || tsize=0
	approx=""
	if [ "$tsize" -le 0 ] 2>/dev/null && [ "${RT_PROG_EXPECT:-0}" -gt 0 ] 2>/dev/null; then
		# .tar.gz 在 busybox 上没有可靠的长度探测手段（gzip 无 -l、无 od），
		# 退化为按组件预估体积估算，文字上标注「约」
		tsize=$((RT_PROG_EXPECT * 1048576))
		approx="约 "
	fi
	rt_prog extract 0 "解压 $(basename "$f")"

	(
		case "$f" in
			*.tar.xz) rt_untar_xz "$f" "$RTENV_TMP/x" ;;
			*.tar.gz|*.tgz) tar -xzf "$f" -C "$RTENV_TMP/x" ;;
			*) exit 2 ;;
		esac
		echo $? > "$w/rc"
	) &
	pid=$!

	t0=$(date +%s)
	while [ ! -f "$w/rc" ]; do
		[ $(( $(date +%s) - t0 )) -lt 3600 ] || { warn "解压超时，已中止"; break; }
		got=$(( $(rt_size_num "$RTENV_TMP/x") * 1024 ))
		if [ "$tsize" -gt 0 ] 2>/dev/null; then
			pct=$(awk -v g="$got" -v t="$tsize" 'BEGIN{ p=g*100/t; if(p>99)p=99; printf "%d", p }')
			txt=$(awk -v g="$got" -v t="$tsize" -v a="$approx" -v n="$(basename "$f")" 'BEGIN{
				printf "解压 %s · %.0f / %s%.0f MB", n, g/1048576, a, t/1048576 }')
		else
			pct=0
			txt=$(awk -v g="$got" -v n="$(basename "$f")" 'BEGIN{ printf "解压 %s · %.0f MB", n, g/1048576 }')
		fi
		rt_prog extract "$pct" "$txt" "$tsize"
		sleep 1
	done
	wait "$pid" 2>/dev/null
	[ "$(cat "$w/rc" 2>/dev/null)" = 0 ] || die "解包失败：$f（系统缺少 xz 时可先安装 xz-utils）"

	if [ "$strip" = "strip" ]; then
		inner=$(ls -A "$RTENV_TMP/x" | head -1)
		[ -d "$RTENV_TMP/x/$inner" ] || die "无法识别解包结构"
		mv "$RTENV_TMP/x/$inner"/* "$dest"/ 2>/dev/null
		mv "$RTENV_TMP/x/$inner"/.[!.]* "$dest"/ 2>/dev/null
	else
		mv "$RTENV_TMP/x"/* "$dest"/ 2>/dev/null
		mv "$RTENV_TMP/x"/.[!.]* "$dest"/ 2>/dev/null
	fi
	rm -rf "$RTENV_TMP/x"
}

rt_link() {
	ln -sf "$1" "/usr/bin/$2"
}

# rt_unzip <zip 文件> <目标目录>
# 原生 OpenWrt 镜像不装 unzip，这里优先用系统命令，
# 否则退回内置的 InfoZIP unzip（payload 自带，双架构各一份，依赖只有 libc）
rt_unzip() {
	local f="$1" out="$2" bin
	mkdir -p "$out"
	if command -v unzip >/dev/null 2>&1; then
		unzip -o -q "$f" -d "$out" >/dev/null 2>&1
		return $?
	fi
	bin="$RTENV_BASE/assets/unzip-$(rt_arch)"
	[ -f "$bin" ] || { warn "缺少 unzip 且内置解压器不存在"; return 1; }
	chmod 755 "$bin" 2>/dev/null
	"$bin" -o -q "$f" -d "$out" >/dev/null 2>&1
}

# 释放内置的 glibc 兼容层（Deno 用）：加载器 + libc/libm/libpthread 等
rt_release_glibc() {
	local out="$1" arch tgz
	arch=$(rt_arch)
	tgz="$RTENV_BASE/assets/glibc-$arch.tar.gz"
	[ -f "$tgz" ] || { warn "缺少 glibc 兼容层：$tgz"; return 1; }
	mkdir -p "$out"
	tar -xzf "$tgz" -C "$out" || return 1
	chmod 755 "$out"/ld-linux*.so.* 2>/dev/null
	return 0
}

rt_mark() {
	printf '%s\n' "$2" > "$1/.rtenv-version"
}

# 已安装则跳过；RTENV_FORCE=1 可强制重装
rt_skip() {
	local dir="$1" name="$2"
	[ -n "$RTENV_FORCE" ] && return 1
	[ -f "$dir/.rtenv-version" ] || return 1
	log "$name 已安装（$(cat "$dir/.rtenv-version" 2>/dev/null)），跳过"
	rt_prog skip 100 "$name 已安装，跳过"
	return 0
}

# 覆盖安装前清除旧目录。只允许清安装基准目录内的路径，防止误删系统文件
rt_wipe() {
	local dir="$1" name="$2"
	[ -n "$RTENV_FORCE" ] || return 0
	[ -e "$dir" ] || return 0
	case "$dir" in
		"$RTENV_TARGET"/*) ;;
		*) warn "拒绝清除安装目录之外的路径：$dir"; return 0 ;;
	esac
	log "$name 覆盖安装：清除 $dir（$(rt_size "$dir")）"
	rm -rf "$dir"
}

rt_size() {
	du -sh "$1" 2>/dev/null | awk '{print $1}'
}

# 目录占用（KB 数值，用于相加）
rt_size_num() {
	local n
	n=$(du -sk "$1" 2>/dev/null | awk '{print $1+0}')
	printf '%s' "${n:-0}"
}

# KB 数值 -> 人类可读
rt_human() {
	awk -v k="${1:-0}" 'BEGIN{
		if (k >= 1048576) printf "%.1fG", k/1048576;
		else if (k >= 1024) printf "%.1fM", k/1024;
		else printf "%dK", k;
	}'
}

# ---------------------------------------------------------------
# 包管理器差异：OpenWrt 25.x 起用 apk，24.10 及更早用 opkg
# iStore 的判据同样是 /etc/apk/arch 是否存在（见 is-opkg 的 META_DIR）
# ---------------------------------------------------------------
rt_pkgmgr() {
	[ -s /etc/apk/arch ] && echo apk || echo opkg
}

# iStore 识别「已安装」的元数据目录（应用名.json 放这里的 meta/ 子目录）
rt_meta_dir() {
	[ -s /etc/apk/arch ] && echo /lib/apk || echo /usr/lib/opkg
}

rt_pkg_installed() {
	if [ "$(rt_pkgmgr)" = "apk" ]; then
		apk info -e "$1" >/dev/null 2>&1
	else
		opkg status "$1" 2>/dev/null | grep -q 'Status:.*installed'
	fi
}

rt_pkg_install() {
	if [ "$(rt_pkgmgr)" = "apk" ]; then
		apk add --allow-untrusted "$@" >/dev/null 2>&1
	else
		opkg install "$@" >/dev/null 2>&1
	fi
}

rt_pkg_remove() {
	if [ "$(rt_pkgmgr)" = "apk" ]; then
		apk del "$@" >/dev/null 2>&1
	else
		opkg remove --force-depends "$@" >/dev/null 2>&1
	fi
}

rt_pkg_update() {
	if [ "$(rt_pkgmgr)" = "apk" ]; then
		apk update >/dev/null 2>&1
	else
		opkg update >/dev/null 2>&1
	fi
}

# 装包：已装跳过；首次失败时刷新索引（OpenWrt 的索引在 /var，重启即清空）再试一次
rt_pkg_ensure() {
	local p
	for p in "$@"; do
		rt_pkg_installed "$p" && continue
		rt_pkg_install "$p" && continue
		log "刷新软件包索引后重试安装 $p"
		rt_pkg_update
		rt_pkg_installed "$p" && continue
		rt_pkg_install "$p" || return 1
	done
	return 0
}

# 根据已安装内容生成统一的 PATH / 环境文件
rt_sync_profile() {
	local TARGET="$1" p=""
	[ -d "$TARGET/python/bin" ] && p="$TARGET/python/bin:$p"
	[ -d "$TARGET/nodejs/bin" ] && p="$TARGET/nodejs/bin:$p"
	[ -d "$TARGET/go/bin" ]     && p="$TARGET/go/bin:$p"
	[ -d "$TARGET/go-path/bin" ] && p="$TARGET/go-path/bin:$p"
	[ -d "$TARGET/cargo/bin" ]  && p="$TARGET/cargo/bin:$p"
	[ -d "$TARGET/java/bin" ]   && p="$TARGET/java/bin:$p"
	[ -d "$TARGET/deno/bin" ]   && p="$TARGET/deno/bin:$p"
	[ -d "$TARGET/bun/bin" ]    && p="$TARGET/bun/bin:$p"
	[ -d "$TARGET/luajit/bin" ] && p="$TARGET/luajit/bin:$p"
	[ -d "$TARGET/php/bin" ]    && p="$TARGET/php/bin:$p"
	[ -x "$TARGET/zig/zig" ]    && p="$TARGET/zig:$p"

	{
		echo "# 由「运行环境安装器」应用自动生成，请勿手工修改"
		echo "export PATH=\"$p\$PATH\""
		if [ -d "$TARGET/go" ]; then
			echo "export GOROOT=\"$TARGET/go\""
			echo "export GOPATH=\"$TARGET/go-path\""
			echo "export GOENV=\"$TARGET/go-path/env\""
		fi
		if [ -d "$TARGET/cargo/bin" ]; then
			echo "export RUSTUP_HOME=\"$TARGET/rustup\""
			echo "export CARGO_HOME=\"$TARGET/cargo\""
		fi
		[ -d "$TARGET/java/bin" ] && echo "export JAVA_HOME=\"$TARGET/java\""
		[ -x "$TARGET/zig/zig" ] && echo "export ZIG_GLOBAL_CACHE_DIR=\"$TARGET/zig-cache/global-cache\""
		[ -d "$TARGET/deno" ] && echo "export DENO_DIR=\"$TARGET/deno/cache\""
		[ -d "$TARGET/bun" ] && echo "export BUN_INSTALL=\"$TARGET/bun\""
		[ -d "$TARGET/php/etc" ] && echo "export PHPRC=\"$TARGET/php/etc\""
	} > /etc/profile.d/runtime-installer.sh
	chmod 644 /etc/profile.d/runtime-installer.sh
}

rt_is_running() {
	local p
	if [ -f "$RTENV_PID" ]; then
		p=$(cat "$RTENV_PID" 2>/dev/null)
		[ -n "$p" ] && [ -d "/proc/$p" ] && return 0
	fi
	ps w 2>/dev/null | grep -q '[r]untime-env/install\.sh'
}
