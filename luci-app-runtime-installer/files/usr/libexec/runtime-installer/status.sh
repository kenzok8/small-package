#!/bin/sh
# 输出各运行时安装状态（JSON）：含界面所选的 python / nodejs / java 版本与可选清单

. /usr/libexec/runtime-installer/common.sh
. /usr/libexec/runtime-installer/versions.conf

TARGET=$(rt_target)
DISK=$(dirname "$TARGET")

FREE=$(rt_free_mb "$DISK" 2>/dev/null)
[ -n "$FREE" ] || FREE=0

MIRROR=$(rt_mirror 2>/dev/null)
MODE=$(rt_mode 2>/dev/null)
[ -n "$MODE" ] || MODE=skip

# 界面所选版本（收敛为合法键）
PY_KEY=$(rt_pick_key python "$PY_VERS" "$PY_DEF")
NODE_KEY=$(rt_pick_key nodejs "$NODE_VERS" "$NODE_DEF")
JAVA_KEY=$(rt_pick_key java "$JAVA_LTS" "$JAVA_DEF")
DENO_KEY=$(rt_pick_key deno "$DENO_VERS" "$DENO_DEF")
BUN_KEY=$(rt_pick_key bun "$BUN_VERS" "$BUN_DEF")
LJ_KEY=$(rt_pick_key luajit "$LUAJIT_VERS" "$LUAJIT_DEF")
PHP_KEY=$(rt_pick_key php "$PHP_VERS" "$PHP_DEF")

eval "PYV=\$PY_VER_$PY_KEY"
eval "NODEV=\$NODE_VER_$NODE_KEY"
eval "JAVAV=\$JAVA_VER_$JAVA_KEY"
eval "DENOV=\$DENO_VER_$DENO_KEY"
eval "BUNV=\$BUN_VER_$BUN_KEY"
eval "LJV=\$LUAJIT_VER_$LJ_KEY"
eval "PHPV=\$PHP_VER_$PHP_KEY"

printf '{"ok":true,"base":"%s","target":"%s","free_mb":%s,"mirror":"%s","mode":"%s","comps":[' \
	"$DISK" "$TARGET" "$FREE" "$MIRROR" "$MODE"

first=1
emit() {
	# emit <name> <标记目录> <期望版本> <显示名> [附加占用目录]
	local name="$1" dir="$2" want="$3" title="$4" extra="$5"
	local installed=false ver="" size="0" n=0 match=false
	if [ -d "$dir" ] && [ -f "$dir/.rtenv-version" ]; then
		installed=true
		ver=$(cat "$dir/.rtenv-version" 2>/dev/null)
		n=$(rt_size_num "$dir")
		[ -n "$extra" ] && [ -d "$extra" ] && n=$(( n + $(rt_size_num "$extra") ))
		size=$(rt_human "$n")
		if [ -z "$want" ] || [ "$ver" = "$want" ]; then match=true; fi
	fi
	[ "$first" = 1 ] || printf ','
	printf '{"name":"%s","title":"%s","installed":%s,"version":"%s","latest":"%s","match":%s,"size":"%s","dir":"%s"}' \
		"$name" "$title" "$installed" "$ver" "$want" "$match" "$size" "$dir"
	first=0
}

emit python "$TARGET/python"  "$PYV"    "Python"
emit nodejs "$TARGET/nodejs"  "$NODEV"  "Node.js"
emit go     "$TARGET/go"      "$GO_VER" "Go"
emit rust   "$TARGET/cargo"   ""        "Rust"  "$TARGET/rustup"
emit zig    "$TARGET/zig"     "$ZIG_VER" "Zig"
emit java   "$TARGET/java"    "$JAVAV"  "Java"
emit deno   "$TARGET/deno"    "$DENOV"  "Deno"
emit bun    "$TARGET/bun"     "$BUNV"   "Bun"
emit luajit "$TARGET/luajit"  "$LJV"    "LuaJIT"
emit php    "$TARGET/php"     "$PHPV"   "PHP"

# 可选版本清单
printf '],"sel":{'

printf '"python":{"def":"%s","sel":"%s","prefix":"","opts":[' "$PY_DEF" "$PY_KEY"
f=1
for k in $PY_VERS; do
	eval "v=\$PY_VER_$k"; eval "sz=\$PY_SIZE_$k"
	[ "$f" = 1 ] || printf ','
	printf '{"v":"%s","ver":"%s","size":%s}' "$k" "$v" "$sz"
	f=0
done
printf ']}'

printf ',"nodejs":{"def":"%s","sel":"%s","prefix":"","opts":[' "$NODE_DEF" "$NODE_KEY"
f=1
for k in $NODE_VERS; do
	eval "v=\$NODE_VER_$k"; eval "sz=\$NODE_SIZE_$k"
	[ "$f" = 1 ] || printf ','
	printf '{"v":"%s","ver":"%s","size":%s}' "$k" "$v" "$sz"
	f=0
done
printf ']}'

printf ',"java":{"def":"%s","sel":"%s","prefix":"JDK ","opts":[' "$JAVA_DEF" "$JAVA_KEY"
f=1
for k in $JAVA_LTS; do
	eval "v=\$JAVA_VER_$k"; eval "sz=\$JAVA_SIZE_$k"; eval "vn=\$JAVA_VND_$k"
	[ "$f" = 1 ] || printf ','
	printf '{"v":"%s","ver":"%s","size":%s,"vnd":"%s"}' "$k" "$v" "$sz" "$vn"
	f=0
done
printf ']}'

printf ',"deno":{"def":"%s","sel":"%s","prefix":"","opts":[' "$DENO_DEF" "$DENO_KEY"
f=1
for k in $DENO_VERS; do
	eval "v=\$DENO_VER_$k"; eval "sz=\$DENO_SIZE_$k"
	[ "$f" = 1 ] || printf ','
	printf '{"v":"%s","ver":"%s","size":%s}' "$k" "$v" "$sz"
	f=0
done
printf ']}'

printf ',"bun":{"def":"%s","sel":"%s","prefix":"","opts":[' "$BUN_DEF" "$BUN_KEY"
f=1
for k in $BUN_VERS; do
	eval "v=\$BUN_VER_$k"; eval "sz=\$BUN_SIZE_$k"
	[ "$f" = 1 ] || printf ','
	printf '{"v":"%s","ver":"%s","size":%s}' "$k" "$v" "$sz"
	f=0
done
printf ']}'

printf ',"luajit":{"def":"%s","sel":"%s","prefix":"","opts":[' "$LUAJIT_DEF" "$LJ_KEY"
f=1
for k in $LUAJIT_VERS; do
	eval "v=\$LUAJIT_VER_$k"; eval "sz=\$LUAJIT_SIZE_$k"
	[ "$f" = 1 ] || printf ','
	printf '{"v":"%s","ver":"%s","size":%s}' "$k" "$v" "$sz"
	f=0
done
printf ']}'

printf ',"php":{"def":"%s","sel":"%s","prefix":"","opts":[' "$PHP_DEF" "$PHP_KEY"
f=1
for k in $PHP_VERS; do
	eval "v=\$PHP_VER_$k"; eval "sz=\$PHP_SIZE_$k"
	[ "$f" = 1 ] || printf ','
	printf '{"v":"%s","ver":"%s","size":%s}' "$k" "$v" "$sz"
	f=0
done
printf ']}}}'

printf '\n'
