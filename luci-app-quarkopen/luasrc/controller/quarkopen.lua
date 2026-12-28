--[[
LuCI - 夸克网盘挂载（quarkopen）
controller：菜单、状态页、挂载/卸载/校验/测试动作
]]--

module("luci.controller.quarkopen", package.seeall)

local util = require "luci.util"
local i18n = require "luci.i18n"
local sys  = require "luci.sys"

-- 这台机器的 luci.sys 没有 sleep 字段（只有 call/dmesg/exec/... 十个函数），
-- 直接调 sys.sleep 会抛 "attempt to call field 'sleep' (a nil value)"，
-- 导致挂载/卸载等按钮点了毫无反应。这里做多层兜底。
local function msleep(sec)
	local nixio = nil
	pcall(function() nixio = require "nixio" end)
	if nixio and nixio.nanosleep then
		pcall(nixio.nanosleep, sec)
		return
	end
	if type(sys.sleep) == "function" then
		pcall(sys.sleep, sec)
		return
	end
	-- 都没有就退化成 shell sleep
	pcall(function() util.exec("sleep " .. tostring(sec)) end)
end
local http = require "luci.http"
local dsp  = require "luci.dispatcher"
local fs   = require "nixio.fs"

local UCI     = "quarkopen"
local SEC     = "quarkopen"
local BIN     = "/usr/bin/quarkopen"
local INITD   = "/etc/init.d/quarkopen"
local PIDFILE = "/var/run/quarkopen.pid"

-- 刷新类任务（cacherefresh / refreshlayers / refreshsaved）的互斥锁。
-- 同一时刻只允许跑一个：多个进程同时递归遍历网盘、同时写同一批 .idx
-- 和同一个 .rebuild 状态文件，会把目录缓存写坏。
local LOCK_DIR     = "/var/lock"
local REFRESH_LOCK = "/var/lock/quarkopen-refresh.lock"

-- _() 只在 index() 作用域内由 LuCI 注入，模块级函数里调用会报
-- "attempt to call global '_' (a nil value)"。action 里统一用这个。
local function tr(s)
	local ok, r = pcall(function() return i18n.translate(s) end)
	if ok and r and r ~= "" then return r end
	return s
end

-- 把值安全地塞进 shell 命令：单引号包裹，内部单引号用 '\'' 转义。
-- 挂载点/日志路径可能含空格、$、引号，直接拼字符串会让整条命令失效，
-- collect() 一旦抛错整页就 500，所以这里必须转义。
local function q(v)
	v = tostring(v or "")
	return "'" .. v:gsub("'", "'\\''") .. "'"
end

local function sh(cmd)
	return ((util.exec(cmd) or ""):gsub("^%s*(.-)%s*$", "%1"))
end

-- ---------------------------------------------------------------- 超时执行
-- FUSE 挂载点一旦卡住（进程被杀、网盘无响应），任何 ls/stat/du 都会永久阻塞；
-- collect() 在页面渲染路径上，一次卡死整个 LuCI 页面就转圈打不开。
-- 所以所有外部命令都必须限时。
--
-- timeout 命令在部分固件（含本机 BusyBox）不存在，busybox 也没有 timeout
-- applet。这里先探测一次并缓存结果；没有就用自己的看门狗（后台跑 + 轮询 +
-- 超时 kill），仍然拿不到就返回哨兵字符串 "timeout"，由上层降级显示，
-- 绝不永久阻塞 CGI。
local TIMEOUT_BIN = nil

local function timeout_bin()
	if TIMEOUT_BIN == nil then
		if sh("command -v timeout >/dev/null 2>&1 && echo 1") == "1" then
			TIMEOUT_BIN = "timeout"
		elseif sh("command -v busybox >/dev/null 2>&1 && busybox timeout 0 true >/dev/null 2>&1 && echo 1") == "1" then
			TIMEOUT_BIN = "busybox timeout"
		else
			TIMEOUT_BIN = false
		end
	end
	return TIMEOUT_BIN
end

local function tmp_tag()
	local pid = "0"
	local ok, nixio = pcall(require, "nixio")
	if ok and nixio and nixio.getpid then
		local okp, p = pcall(nixio.getpid)
		if okp and p then pid = tostring(p) end
	end
	return tostring(os.time()) .. "-" .. pid .. "-" .. tostring(math.random(1000, 9999))
end

-- 看门狗轮询步长（秒）。
-- 本固件的 nixio.nanosleep 只接受整数秒（luaL_checkinteger），传 0.1 会直接报错；
-- 被 pcall 吞掉后变成"根本不睡"，看门狗会在几毫秒内把还在跑的 cacheinfo /
-- cachestatus 全部杀掉，状态页的缓存占用和重建进度就永远显示 "-"。
-- 所以优先用 nixio.poll({}, 100)（毫秒级超时，实测可用），否则退回 1 秒步长。
local _wstep = nil
local function watchdog_step()
	if _wstep == nil then
		local ok, nixio = pcall(require, "nixio")
		if ok and nixio and nixio.poll and pcall(nixio.poll, {}, 0) then
			_wstep = 0.1
		else
			_wstep = 1
		end
	end
	return _wstep
end

local function watchdog_sleep()
	if watchdog_step() < 1 then
		local ok, nixio = pcall(require, "nixio")
		if ok and nixio and nixio.poll then
			pcall(nixio.poll, {}, 100)
			return
		end
	end
	pcall(function() util.exec("sleep 1") end)
end

-- 超时收尾：把外壳和它派生的子进程一起杀掉。
-- 固件上常常没有 pkill，所以直接扫 /proc/<pid>/stat 找 PPID 匹配。
-- （comm 字段可能含空格/括号，先把 "pid (comm) " 前缀去掉再取字段。）
local function kill_tree(pid)
	local kids = sh("awk -v pp=" .. pid ..
		" '{ line=$0; sub(/^.*\\) /, \"\", line); split(line, f, \" \"); if (f[2]==pp) print $1 }'" ..
		" /proc/[0-9]*/stat 2>/dev/null")
	for k in kids:gmatch("%d+") do
		sh("kill -9 " .. k .. " 2>/dev/null")
	end
	sh("kill -9 " .. pid .. " 2>/dev/null")
end

-- 没有 timeout 命令时的替代实现：命令丢后台，输出写临时文件，
-- 主流程轮询进程是否还在；超时就把子进程连同外壳一起杀掉，
-- 返回 "timeout" 让上层降级。
local function sh_watchdog(cmd, secs)
	secs = secs or 3
	local step = watchdog_step()
	local out  = "/tmp/quarkopen-sh-" .. tmp_tag()
	local pidf = out .. ".pid"
	sh("( sh -c " .. q(cmd) .. " > " .. q(out) .. " 2>/dev/null & echo $! > " .. q(pidf) .. " ) 2>/dev/null")
	local pid = sh("cat " .. q(pidf) .. " 2>/dev/null")
	if not pid:match("^%d+$") then
		-- 连后台都没起来（极少见）：不猜，直接当超时处理，绝不同步阻塞
		os.remove(out); os.remove(pidf)
		return "timeout"
	end
	local steps = math.max(1, math.floor(secs / step + 0.5))
	local done = false
	for _ = 1, steps do
		watchdog_sleep()
		if sh("kill -0 " .. pid .. " 2>/dev/null && echo 1") ~= "1" then
			done = true
			break
		end
	end
	if not done then
		kill_tree(pid)
		os.remove(out); os.remove(pidf)
		return "timeout"
	end
	local r = sh("cat " .. q(out) .. " 2>/dev/null")
	os.remove(out); os.remove(pidf)
	return r
end

-- 带超时的命令执行。超时返回哨兵字符串 "timeout"。
local function sh_timeout(cmd, secs)
	secs = secs or 3
	local tb = timeout_bin()
	if tb then
		return sh(tb .. " " .. tostring(secs) .. " sh -c " .. q(cmd) .. " 2>/dev/null")
	end
	return sh_watchdog(cmd, secs)
end

-- 绝大多数字段把空串当"取不到"，这里统一把哨兵转成空串，调用方不必每处判断。
local function sh_to(cmd, secs)
	local r = sh_timeout(cmd, secs)
	if r == "timeout" then return "" end
	return r
end


local function uci_get(option, default)
	local ok, c = pcall(require, "luci.model.uci")
	if not ok or not c then return default end
	local ok2, v = pcall(function() return c.cursor():get(UCI, SEC, option) end)
	if not ok2 or v == nil or v == false or v == "" then return default end
	return tostring(v)
end

local function human_secs(s)
	if not s or s < 0 then return "-" end
	return string.format("%d天%d小时%d分",
		math.floor(s / 86400), math.floor(s % 86400 / 3600), math.floor(s % 3600 / 60))
end

-- ---------------------------------------------------------------- 日志路径校验
-- 「清空日志」会直接 truncate 文件，不校验就等于任意文件截断。
-- 白名单：/var/log、/tmp、/mnt（/var 是指向 /tmp 的软链，realpath 后仍落在白名单）。
local LOG_DIRS = { "/var/log", "/tmp", "/mnt" }

local function log_dir_ok(dir)
	if type(dir) ~= "string" or dir == "" then return false end
	for _, w in ipairs(LOG_DIRS) do
		if dir == w or dir:sub(1, #w + 1) == w .. "/" then return true end
	end
	return false
end

-- 词法校验：绝对路径、不含 ..、不含换行/控制字符、父目录在白名单里。
-- 返回 ok, 错误信息。
local function valid_log_path(p)
	if type(p) ~= "string" or p == "" then
		return false, tr("路径为空")
	end
	if p:sub(1, 1) ~= "/" then
		return false, tr("必须是绝对路径（以 / 开头）")
	end
	if p:find("..", 1, true) then
		return false, tr("路径不能包含 ..")
	end
	if p:match("[%c\127]") then
		return false, tr("路径不能包含换行或控制字符")
	end
	if p:sub(-1) == "/" then
		return false, tr("要填文件路径，不能以 / 结尾")
	end
	local dir = p:match("^(.*)/[^/]+$")
	if not dir or dir == "" then dir = "/" end
	if not log_dir_ok(dir) then
		return false, tr("日志文件只能放在 /var/log、/tmp 或 /mnt 下")
	end
	return true
end

-- 截断前的真实路径校验：父目录 realpath 后仍要在白名单里
-- （防 /mnt 下的软链把 truncate 引到 /etc 之类），解析不出来就拒绝。
local function log_real_path(f)
	local dir = f:match("^(.*)/[^/]+$")
	if not dir or dir == "" then dir = "/" end
	local real = sh_to("readlink -f " .. q(dir) .. " 2>/dev/null", 3)
	if real == "" or not log_dir_ok(real) then return nil end
	local name = f:match("([^/]+)$")
	if not name or name == "" then return nil end
	return real .. "/" .. name
end

-- ---------------------------------------------------------------- 一次性提示
-- 一次性提示：按会话暂存到小文件，跳转后由页面取走。
-- 不用 luci.http.getsession()，新版 ucode dispatcher 已删掉它会 500。
-- 一次性提示：写到固定文件，页面渲染时取走并删除。
--
-- 原来按 session id 分文件，但 ucode 版 LuCI 里 dsp.context 可能为 nil，
-- 取不到真实 sid 时全部落到 "anon"，读写路径不一致就看不到提示，
-- 表现为"点了按钮没反应"。这里改成固定文件名，简单可靠。
local FLASH_FILE = "/tmp/quarkopen-flash"

local function flash(msg, kind)
	local fh = io.open(FLASH_FILE, "w")
	if not fh then return end
	fh:write((kind == "error") and "e" or "i", "\n", msg or "")
	fh:close()
end

local function flash_take()
	local fh = io.open(FLASH_FILE, "r")
	if not fh then return nil, nil end
	local body = fh:read("*a") or ""
	fh:close()
	os.remove(FLASH_FILE)
	local kind, msg = body:match("^(%a)\n(.*)$")
	if not kind then return nil, nil end
	return msg, (kind == "e") and "error" or "info"
end

-- ---------------------------------------------------------------- 刷新任务互斥
-- 后端 cachestatus 运行时只输出"（进行中）"和"正在运行"，从不含"正在重建"，
-- 所以旧代码的 `grep -c '正在重建'` 恒为 0，判重等于没做，可以无限并发触发
-- 全盘重建（多个进程同时遍历网盘、同时写同一批 .idx 和同一个 .rebuild）。
-- 这里改成文件锁原子判重 + cachestatus 第二道判断。

local _has_flock = nil
local function has_flock()
	if _has_flock == nil then
		_has_flock = (sh("command -v flock >/dev/null 2>&1 && echo 1") == "1")
	end
	return _has_flock
end

-- /var 是指向 /tmp 的软链，重启后 /var/lock 可能不存在，用前确保目录在
local function lock_ready()
	return sh("mkdir -p " .. q(LOCK_DIR) .. " 2>/dev/null; [ -d " .. q(LOCK_DIR) .. " ] && echo 1") == "1"
end

-- 能拿到锁 = 没有任务在跑。flock -n 不等待，拿不到立刻失败返回非 0。
local function lock_free()
	if not has_flock() or not lock_ready() then
		-- 没有 flock 的固件上只能靠下面的 cachestatus 兜底
		return true
	end
	local ok, rc = pcall(os.execute, "flock -n " .. REFRESH_LOCK .. " true 2>/dev/null")
	if not ok or (type(rc) ~= "number" and type(rc) ~= "boolean") then
		-- os.execute 不可用/返回值不可信：退回 sh() + echo $? 判 "0"
		return sh("flock -n " .. REFRESH_LOCK .. " true 2>/dev/null; echo $?") == "0"
	end
	-- Lua 5.1 的 os.execute 返回退出码，5.2+ 返回 true/false
	return (rc == 0) or (rc == true)
end

-- 是否已有刷新任务在跑：锁被占用，或后端 cachestatus 显示"正在运行"
local function refresh_running()
	if not lock_free() then return true end
	local n = tonumber(sh_to(BIN .. [[ cachestatus 2>/dev/null | grep -c '正在运行']], 3)) or 0
	return n > 0
end

-- 后台启动刷新任务：整个任务在持锁状态下跑，
-- flock -n 拿不到锁时命令直接失败退出，不会重复跑。
local function refresh_spawn(args, logf)
	local cmd = BIN .. " " .. args
	if has_flock() and lock_ready() then
		cmd = "flock -n " .. REFRESH_LOCK .. " " .. cmd
	end
	sh("( " .. cmd .. " > " .. q(logf) .. " 2>&1 &) 2>/dev/null")
end

-- 启动后确认任务真的起来了：持锁 / cachestatus 显示运行中 / 日志被本次启动
-- 改写过 = 起来了；日志首行是后端明确报的错 = 启动即失败。
-- 返回 started, 日志首行。
local function refresh_started(logf)
	local head = ""
	for _ = 1, 3 do
		head = sh_to("head -1 " .. q(logf) .. " 2>/dev/null", 2)
		if head:match("缓存未启用") or head:match("登录失败") or head:match("路径不存在")
			or head:match("不是目录") or head:match("没有保存的刷新路径") then
			return false, head
		end
		if not lock_free() then return true, head end
		local st = sh_to(BIN .. [[ cachestatus 2>/dev/null]], 2)
		if st:match("正在运行") or st:match("进行中") then return true, head end
		-- 日志 mtime 在 10 秒内，说明这次启动至少把日志截断/写过
		local mt  = tonumber(sh_to("stat -c %Y " .. q(logf) .. " 2>/dev/null", 2)) or 0
		local now = tonumber(sh_to("date +%s", 2)) or 0
		if mt > 0 and now > 0 and (now - mt) <= 10 then return true, head end
		msleep(0.5)
	end
	return false, head
end

-- ---------------------------------------------------------------- 输出解析
-- 解析 cachestatus 输出（整页 collect 与轻量 status_json 共用）
local function parse_rebuild(rstat)
	local r = {}
	if not rstat or rstat == "" then return r end
	local op = rstat:match("操作%s*:%s*([^\n]+)") or ""
	op = op:gsub("%s+$", "")
	op = op:gsub("（进行中）", "")
	r.rebuild_op = op
	local rp = rstat:match("路径%s*:%s*([^\n]+)") or ""
	r.rebuild_path = rp:gsub("%s+$", "")
	local rd = rstat:match("层数%s*:%s*([^\n]+)") or ""
	r.rebuild_depth = rd:gsub("%s+$", "")
	if rstat:match("正在运行") or rstat:match("进行中") then
		r.rebuild_running = true
		r.rebuild_done    = rstat:match("已缓存%s*:%s*(%d+)") or "0"
		r.rebuild_files   = rstat:match("已遍历%s*:%s*(%d+)") or "0"
		r.rebuild_cur     = rstat:match("当前处理%s*:%s*([^\n]*)") or ""
		r.rebuild_elapsed = rstat:match("已用时%s*:%s*([%d%.]+)") or "0"
	elseif rstat:match("已结束") then
		r.rebuild_running   = false
		r.rebuild_done      = rstat:match("缓存目录%s*:%s*(%d+)") or "0"
		r.rebuild_files     = rstat:match("文件项%s*:%s*(%d+)") or "0"
		r.rebuild_failed    = rstat:match("失败%s*:%s*(%d+)") or "0"
		r.rebuild_updated   = rstat:match("更新%s*(%d+)") or "0"
		r.rebuild_unchanged = rstat:match("未变%s*(%d+)") or "0"
		r.rebuild_elapsed   = rstat:match("总耗时%s*:%s*([%d%.]+)") or "0"
	else
		-- 尚未执行过缓存刷新
		r.rebuild_running = nil
	end
	return r
end

-- 解析 cacheinfo 输出（后端 C 实现一次调用，不碰挂载点）
local function parse_cacheinfo(info)
	if not info or info == "" then return nil end
	local used = info:match("当前占用%s*:%s*([%d%.]+)")
	if not used then return nil end
	return {
		cache_used_mb = used,
		cache_blocks  = info:match("当前占用%s*:%s*[%d%.]+%s*MB%s*/%s*(%d+)") or "0",
		cache_dirs    = info:match("目录缓存%s*:%s*(%d+)%s*个") or "0",
	}
end

-- 后端 refreshsaved 的拆分规则：最后一个空格之后全是数字，才把那一段当层数切走。
-- status.htm 下拉里存的可能是 "<路径> <层数>"（旧配置），整串当路径传给
-- refreshlayers 会 100% 失败（后端拿整串去解析路径）。
local function split_path_layers(raw)
	raw = tostring(raw or "")
	raw = raw:gsub("^%s+", ""):gsub("%s+$", "")
	local p, n = raw:match("^(.-)%s+(%d+)$")
	if not p or p == "" then return raw, nil end
	return p, n
end

-- 进程信息：pidfile + /proc/<pid>/{stat,status}，全部走 sh_timeout
local function fill_proc(d, secs)
	d.pid = sh_to([[cat ]] .. PIDFILE .. [[ 2>/dev/null | tr -d '\n']], secs)
	if not d.pid:match("^%d+$") then d.pid = "" end
	if d.pid ~= "" then
		local up = tonumber(sh_to([[awk '{printf "%d", $1}' /proc/uptime 2>/dev/null]], secs))
		local st = tonumber(sh_to([[awk '{printf "%d", $22}' /proc/]] .. d.pid .. [[/stat 2>/dev/null]], secs))
		if up and st then
			d.runtime = human_secs(up - math.floor(st / 100))
		else
			d.runtime = "-"
		end
		d.mem = sh_to([[awk '/VmRSS/{printf "%d MB", $2/1024}' /proc/]] .. d.pid .. [[/status 2>/dev/null]], secs)
		if d.mem == "" then d.mem = "-" end
		d.alive = (sh_to([[kill -0 ]] .. d.pid .. [[ 2>/dev/null && echo 1]], secs) == "1")
	else
		d.runtime, d.mem, d.alive = "-", "-", false
	end
end

-- ------------------------------------------------------------ 会员 / 容量
-- 后端（fs_capacity）会把 /open/v1/user/get_vip_info 的结果写到 CAP_FILE，
-- 状态页只读这个小文件再翻译成中文，不联网、也不额外打夸克 API。
local CAP_FILE = "/var/run/quarkopen.capacity.json"

local VIP_LABELS = {
	NORMAL    = "普通用户",
	-- open API 的 vip_type 只给 "VIP"：夸克网盘的会员（VIP）档。
	-- 88VIP 领取的联名会员也报 VIP（网页端 member_type=EXP_SVIP），
	-- open API 区分不了「普通会员 VIP」和「88VIP 联名版」，统一标为普通会员 VIP。
	VIP       = "普通会员VIP",
	SVIP      = "超级会员 SVIP",
	SUPER_VIP = "超级会员 SVIP",
	SVIP_PLUS = "超级会员 SVIP+",
	["SVIP+"] = "超级会员 SVIP+",
	EXP_SVIP  = "88VIP",
	Z_VIP     = "SVIP+",
}

local function fmt_bytes(n)
	n = tonumber(n)
	if not n or n <= 0 then return "-" end
	local units = { "B", "KiB", "MiB", "GiB", "TiB", "PiB" }
	local i = 1
	while n >= 1024 and i < #units do
		n = n / 1024
		i = i + 1
	end
	if i == 1 then return string.format("%d %s", n, units[i]) end
	return string.format("%.2f %s", n, units[i])
end

local function read_capacity()
	local raw = fs.readfile(CAP_FILE)
	if not raw or raw == "" then return nil end
	local ok, j = pcall(function() return require("luci.jsonc").parse(raw) end)
	if not ok or type(j) ~= "table" then return nil end
	return j
end

local function fill_capacity(d)
	local c = read_capacity()
	if not c then
		d.vip_type, d.vip, d.vip_expires = "", "-", "-"
		d.cap_used, d.cap_total, d.cap_pct = "-", "-", "-"
		return
	end
	local vt = tostring(c.vip_type or "")
	d.vip_type = vt
	d.vip = VIP_LABELS[string.upper(vt)] or (vt ~= "" and vt or "-")
	local exp = tonumber(c.expires_in)
	if exp and exp > 0 then
		d.vip_expires = os.date("%Y-%m-%d", math.floor(exp / 1000))
	else
		d.vip_expires = "-"
	end
	local used, total = tonumber(c.used) or 0, tonumber(c.capacity) or 0
	d.cap_used  = fmt_bytes(used)
	d.cap_total = fmt_bytes(total)
	d.cap_pct   = (total > 0) and string.format("%.1f%%", used * 100 / total) or "-"
end

-- ---------------------------------------------------------------- 状态采集
-- 整页渲染用。所有外部命令统一走 sh_timeout（默认 3 秒）。
-- take_flash：只有 status / logview 页面才取一次性提示；
-- 状态页每 5 秒轮询的 status_json 走 collect_light()，绝不能取 flash
-- （否则提示刚出现就被下一次轮询吞掉）。
local function collect(take_flash)
	local d = {}
	d.mountpoint = uci_get("mountpoint", "/mnt/quark")
	d.enabled    = uci_get("enabled", "0")
	d.readonly   = uci_get("read_only", "0")
	d.allowother = uci_get("allow_other", "1")
	d.cachettl   = uci_get("cache_ttl", "15")
	d.attrtmo    = uci_get("attr_timeout", "60")
	d.logfile    = uci_get("log_file", "/var/log/quarkopen.log")
	d.loglevel   = uci_get("log_level", "info")
	d.has_token  = (uci_get("refresh_token", "") ~= "")
	d.has_app    = (uci_get("app_id", "") ~= "")
	d.has_key    = (uci_get("sign_key", "") ~= "")
	d.use_online = uci_get("use_online_api", "1")

	fill_capacity(d)

	-- /proc/mounts 判断是否已挂载，不依赖 mount 命令
	local line = sh_to([[awk -v mp=]] .. q(d.mountpoint) .. [[ ' $2==mp{print $3"|"$4; exit}' /proc/mounts 2>/dev/null]], 3)
	d.mounted, d.fstype, d.opts = false, "-", ""
	if line ~= "" then
		local ft, op = line:match("^(.-)|(.*)$")
		if ft then
			d.mounted = true
			d.fstype  = (ft ~= "") and ft or "-"
			d.opts    = op or ""
		end
	end
	-- 挂载点无响应检测要在 topdirs 取值之后才算，见下方（此处先置 false）
	d.mount_hung = false
	d.ro = (d.opts:match("^ro,") ~= nil) or (d.opts:match(",ro,") ~= nil) or (d.opts:match(",ro$") ~= nil)
	d.allow_other_effective = d.opts:match("allow_other") ~= nil

	fill_proc(d, 3)

	-- 挂载点内容（挂载成功才有意义）。
	-- 注意：不要用 `tr '\n' ' '`——经过 q() 单引号转义后命令会损坏，
	-- 结果为空。取回换行分隔的列表，在 Lua 里替换换行更可靠。
	if d.mounted then
		local raw = sh_timeout([[ls -1 ]] .. q(d.mountpoint) .. [[ 2>/dev/null | head -20]], 3)
		if raw == "timeout" then
			-- 读挂载点超时：FUSE 已经卡死
			d.topdirs = "-"
			d.mount_hung = true
		elseif raw and raw ~= "" then
			d.topdirs = raw:gsub("\n", " "):gsub("%s+$", "")
		else
			d.topdirs = ""
		end
		local cnt = sh_timeout([[ls -1 ]] .. q(d.mountpoint) .. [[ 2>/dev/null | wc -l]], 3)
		if cnt == "timeout" then
			d.entrycount = "0"
			d.mount_hung = true
		else
			d.entrycount = cnt:gsub("%s+", "")
			if d.entrycount == "" then d.entrycount = "0" end
		end
		-- 挂载成功但 ls 无输出 → FUSE 卡死
		if d.topdirs == "" then
			d.mount_hung = true
			d.topdirs = "-"
		end
	else
		d.topdirs, d.entrycount = "-", "0"
		d.mount_hung = false
	end

	d.logsize = sh_to([[ls -lh ]] .. q(d.logfile) .. [[ 2>/dev/null | awk '{print $5}']], 3)
	d.logupd  = sh_to([[date -r ]] .. q(d.logfile) .. [[ '+%m-%d %H:%M' 2>/dev/null]], 3)
	d.logtail = sh_to([[tail -8 ]] .. q(d.logfile) .. [[ 2>/dev/null]], 3)
	if not d.logtail or d.logtail == "" then d.logtail = "(日志为空)" end

	d.fusemod = (sh_to([[lsmod 2>/dev/null | grep -c '^fuse']], 3) ~= "0") or fs.access("/dev/fuse")
	d.fusedev = fs.access("/dev/fuse")
	-- 不要叫 version：模板环境里 version 会回退到全局同名变量（ucode bridge 下
	-- 那是个 table），页面就显示成 "table: 0x..."。改叫 ver 避免撞名。
	d.ver = sh_to(BIN .. [[ version 2>/dev/null]], 3)

	-- 缓存信息
	d.cache_dir     = uci_get("cache_dir", "")
	d.cache_max_mb  = uci_get("cache_max_mb", "0")
	d.cache_min_free= uci_get("cache_min_free_mb", "0")
	d.cache_ttl_h   = uci_get("dir_cache_ttl_hours", "0")
	d.cache_poll_m  = uci_get("dir_cache_poll_min", "0")
	d.file_cache_on = uci_get("file_cache_enable", "1")
	d.cache_enabled = (d.cache_dir ~= "")
	if d.cache_enabled then
		-- 占用统计优先用后端 cacheinfo（一次调用、C 实现、不碰挂载点）；
		-- 拿不到再退回 du -sm / find | wc -l，两条路都带超时。
		local info = sh_to(BIN .. [[ cacheinfo 2>/dev/null]], 3)
		local c = parse_cacheinfo(info)
		if c then
			d.cache_used_mb = c.cache_used_mb
			d.cache_blocks  = c.cache_blocks
			d.cache_dirs    = c.cache_dirs
		else
			local used = sh_to([[du -sm ]] .. q(d.cache_dir) .. [[ 2>/dev/null | awk '{print $1}']], 3)
			d.cache_used_mb = (used ~= "" and used or "0")
			local files = sh_to([[find ]] .. q(d.cache_dir) .. [[ -name '*.blk' 2>/dev/null | wc -l | tr -d ' ']], 3)
			d.cache_blocks = (files ~= "" and files or "0")
			local dirs = sh_to([[find ]] .. q(d.cache_dir) .. [[ -name '*.idx' 2>/dev/null | wc -l | tr -d ' ']], 3)
			d.cache_dirs = (dirs ~= "" and dirs or "0")
		end
		-- 保存的刷新路径（供状态页选择）
		d.saved_paths = {}
		d.saved_path_opts = {}
		pcall(function()
			local c = require("luci.model.uci").cursor()
			c:foreach(UCI, "quarkopen", function(sec)
				local vals = {}
				if type(sec.refresh_path) == "table" then
					for _, v in ipairs(sec.refresh_path) do vals[#vals + 1] = v end
				elseif type(sec.refresh_path) == "string" then
					vals[#vals + 1] = sec.refresh_path
				end
				for _, v in ipairs(vals) do
					if v and v ~= "" then
						d.saved_paths[#d.saved_paths + 1] = v
						local pure, n = split_path_layers(v)
						d.saved_path_opts[#d.saved_path_opts + 1] = {
							value  = pure,
							label  = v,
							layers = n,
						}
					end
				end
			end)
		end)
		d.refresh_layers = uci_get("refresh_layers", "2")

		-- 重建状态
		local rstat = sh_to(BIN .. [[ cachestatus 2>/dev/null]], 3)
		for k, v in pairs(parse_rebuild(rstat)) do d[k] = v end

		-- 缓存目录所在盘的剩余空间
		d.cache_free = sh_to([[df -m ]] .. q(d.cache_dir) .. [[ 2>/dev/null | tail -1 | awk '{print $4}']], 3)
		if d.cache_free == "" then d.cache_free = "?" end
	else
		d.cache_used_mb, d.cache_blocks, d.cache_dirs, d.cache_free = "0", "0", "0", "?"
	end
	if not d.ver or d.ver == "" then d.ver = "-" end

	if take_flash then
		local msg, kind = flash_take()
		d.flash, d.flash_kind = msg, kind
	end
	return d
end

-- 轻量采集：状态页每 5 秒轮询一次。只读 /proc/mounts、pidfile + /proc/<pid>/stat，
-- 再加后端两个只读命令（cachestatus / cacheinfo）。不跑 du/find、不碰挂载点，
-- 更不能调 collect()（20+ 个 shell，含两次全目录 find/du）。
local function collect_light()
	local d = {}
	d.mountpoint = uci_get("mountpoint", "/mnt/quark")

	local line = sh_to([[awk -v mp=]] .. q(d.mountpoint) .. [[ ' $2==mp{print $3"|"$4; exit}' /proc/mounts 2>/dev/null]], 2)
	d.mounted, d.fstype, d.opts = false, "-", ""
	if line ~= "" then
		local ft, op = line:match("^(.-)|(.*)$")
		if ft then
			d.mounted = true
			d.fstype  = (ft ~= "") and ft or "-"
			d.opts    = op or ""
		end
	end

	fill_proc(d, 2)

	fill_capacity(d)

	-- 重建进度（后端读本地状态文件，不走网络）
	local rstat = sh_to(BIN .. [[ cachestatus 2>/dev/null]], 2)
	for k, v in pairs(parse_rebuild(rstat)) do d[k] = v end

	-- 缓存占用（后端 C 实现一次调用，实测 ~0.1 秒）。
	-- 之前用 os.time() 估算"剩余预算"决定跑不跑 cacheinfo：os.time() 只有秒级
	-- 精度，只要 cachestatus 跨过整秒边界就被判成"没预算了"，占用永远显示 "-"。
	-- 改成各给固定预算（2s + 2s，在轮询客户端 5 秒超时之内）。
	if uci_get("cache_dir", "") ~= "" then
		local c = parse_cacheinfo(sh_to(BIN .. [[ cacheinfo 2>/dev/null]], 2))
		if c then
			d.cache_used_mb = c.cache_used_mb
			d.cache_blocks  = c.cache_blocks
			d.cache_dirs    = c.cache_dirs
		end
	end
	return d
end

-- ---------------------------------------------------------------- 菜单
-- 菜单层级：挂在「网络存储」(admin/nas) 下，与 Rclone / MergerFS / cifs 同级。
-- 注意：这一级在部分固件的中文界面里显示为「网络存储」，英文是 NAS，
-- 但节点名始终是 admin/nas，不能按显示名去找。
function index()
	if not fs.access(BIN) then return end

	-- 父级「网络存储」：已存在就复用（Rclone 等会建），没有才由我们补建
	local root = node("admin", "nas")
	if root.title == nil or root.title == "" then
		root.title     = _("网络存储")
		root.order     = 45
		root.target    = firstchild()
		root.dependent = false
	end

	local page = node("admin", "nas", "quarkopen")
	page.target    = firstchild()
	page.title     = _("夸克网盘")
	page.order     = 60
	page.dependent = true

	entry({"admin", "nas", "quarkopen", "status"},
		call("action_status"), _("运行状态"), 10).leaf = true
	entry({"admin", "nas", "quarkopen", "status_json"},
		call("action_status_json")).leaf = true
	entry({"admin", "nas", "quarkopen", "config"},
		cbi("quarkopen"), _("配置"), 20).leaf = true
	entry({"admin", "nas", "quarkopen", "logview"},
		call("action_logview"), _("日志"), 30).leaf = true

	entry({"admin", "nas", "quarkopen", "mount"},   post("action_mount")).leaf   = true
	entry({"admin", "nas", "quarkopen", "umount"},  post("action_umount")).leaf  = true
	entry({"admin", "nas", "quarkopen", "restart"}, post("action_restart")).leaf = true
	entry({"admin", "nas", "quarkopen", "check"},   post("action_check")).leaf   = true
	-- log 是 AJAX 取日志内容接口；logview 才是页面
	entry({"admin", "nas", "quarkopen", "log"},     post("action_log")).leaf     = true
	entry({"admin", "nas", "quarkopen", "logsave"}, post("action_logsave")).leaf = true
	entry({"admin", "nas", "quarkopen", "clearlog"},post("action_clearlog")).leaf= true
	entry({"admin", "nas", "quarkopen", "cacherefresh"},post("action_cacherefresh")).leaf = true
	entry({"admin", "nas", "quarkopen", "cachepurge"},  post("action_cachepurge")).leaf   = true
	entry({"admin", "nas", "quarkopen", "cachepurge_blocks"}, post("action_cachepurge_blocks")).leaf = true
	entry({"admin", "nas", "quarkopen", "refreshlayers"},post("action_refreshlayers")).leaf = true
	entry({"admin", "nas", "quarkopen", "refreshsaved"}, post("action_refreshsaved")).leaf  = true

end

local function back()
	http.redirect(dsp.build_url("admin/nas/quarkopen/status"))
end

function action_status()
	luci.template.render("quarkopen/status", collect(true))
end

-- 状态 JSON：供状态页 XHR.poll 定时拉取，只回传自动刷新需要的字段。
-- 走 collect_light()（不跑 du/find、不碰挂载点、不取 flash），字段名与
-- status.htm 的 qm_poll_status 一一对应。
function action_status_json()
	local d = collect_light()
	local out = {
		mounted           = d.mounted,
		pid               = d.pid,
		alive             = d.alive,
		runtime           = d.runtime,
		mem               = d.mem,
		cache_used_mb     = d.cache_used_mb,
		cache_blocks      = d.cache_blocks,
		cache_dirs        = d.cache_dirs,
		rebuild_running   = d.rebuild_running,
		rebuild_op        = d.rebuild_op,
		rebuild_path      = d.rebuild_path,
		rebuild_depth     = d.rebuild_depth,
		rebuild_done      = d.rebuild_done,
		rebuild_files     = d.rebuild_files,
		rebuild_cur       = d.rebuild_cur,
		rebuild_elapsed   = d.rebuild_elapsed,
		rebuild_failed    = d.rebuild_failed,
		rebuild_updated   = d.rebuild_updated,
		rebuild_unchanged = d.rebuild_unchanged,
		vip               = d.vip,
		vip_expires       = d.vip_expires,
		cap_used          = d.cap_used,
		cap_total         = d.cap_total,
		cap_pct           = d.cap_pct,
	}
	http.prepare_content("application/json; charset=utf-8")
	local jsonc = require("luci.jsonc")
	http.write(jsonc.stringify(out))
end

function action_mount()
	-- 走 init.d 启动，让 procd 托管（崩溃能自动拉起）
	sh([[ ]] .. INITD .. [[ start 2>&1]])
	msleep(1)
	local mp = uci_get("mountpoint", "/mnt/quark")
	local st = sh_to(BIN .. [[ status 2>/dev/null | grep '^mounted' ]], 5)
	if st:match("yes") then
		flash(tr("挂载成功：") .. mp)
	else
		flash(tr("挂载失败，请查看日志"), "error")
	end
	back()
end

function action_umount()
	-- 必须用 init.d 停：它会让 procd 停止托管。
	-- 直接 quarkopen stop 只杀进程，procd 按 respawn 5 秒内就拉回来，
	-- 用户看到的现象就是"点卸载没反应"。
	sh([[ ]] .. INITD .. [[ stop 2>&1]])
	-- init.d stop 不返回挂载信息，补一条自己的状态说明
	local st = sh_to(BIN .. [[ status 2>/dev/null | grep '^mounted' ]], 5)
	if st:match("no") then
		flash(tr("已卸载（服务已停止，不会自动重启）"))
	else
		flash(tr("卸载失败，挂载点仍在：") .. st, "error")
	end
	back()
end

function action_restart()
	sh([[ ]] .. INITD .. [[ restart >/dev/null 2>&1]])
	msleep(2)
	local st = sh_to(BIN .. [[ status 2>/dev/null | grep '^mounted' ]], 5)
	if st:match("yes") then
		flash(tr("已重新挂载"))
	else
		flash(tr("重新挂载失败，请查看日志"), "error")
	end
	back()
end

function action_check()
	local out = sh_to(BIN .. [[ check 2>&1]], 20)
	if out:match("登录成功") then
		flash(tr("凭据有效：") .. out)
	else
		flash(tr("校验失败：") .. (out ~= "" and out or "-"), "error")
	end
	back()
end

-- AJAX 取日志内容；level=all/E/W/I/D 时服务端按级别过滤，减少传输
function action_log()
	local f = uci_get("log_file", "/var/log/quarkopen.log")
	local lv = http.formvalue("level") or "all"
	if not lv:match("^[A-Za-z]*$") then lv = "all" end
	local body
	if lv == "all" or lv == "" then
		body = sh_timeout([[tail -300 ]] .. q(f) .. [[ 2>/dev/null]], 5)
	else
		-- 日志行格式 "MM-DD HH:MM:SS [E] ..."，grep 匹配级别标记
		body = sh_timeout([[tail -800 ]] .. q(f) .. [[ 2>/dev/null | grep -F ]] ..
			q("[" .. lv .. "]") .. [[ | tail -300]], 5)
	end
	if body == "timeout" then
		body = "(读取日志超时：日志文件可能位于无响应的挂载点上)"
	end
	http.prepare_content("text/plain; charset=utf-8")
	-- 直接走 L.print，少一层 http.write 的中间调用；
	-- 两者在真实 dispatcher 下等价，但这样在桥接环境里更稳。
	local out = _G.L and _G.L.print
	if type(out) == "function" then
		out(body)
	else
		http.write(body)
	end
end

-- 独立日志页
function action_logview()
	local f = uci_get("log_file", "/var/log/quarkopen.log")
	local d = {}
	d.logfile  = f
	d.loglevel = uci_get("log_level", "info")
	d.logmaxkb = uci_get("log_max_kb", "1024")
	d.logsize  = sh_to([[ls -lh ]] .. q(f) .. [[ 2>/dev/null | awk '{print $5}']], 3)
	d.logtail  = sh_to([[tail -300 ]] .. q(f) .. [[ 2>/dev/null]], 3)
	if d.logtail == "" then d.logtail = "(日志为空)" end
	-- 日志页也要显示一次性提示（清空日志/保存设置的结果）
	d.flash, d.flash_kind = flash_take()
	luci.template.render("quarkopen/log", d)
end

-- 保存日志设置（从独立日志页提交）
function action_logsave()
	local c = require("luci.model.uci").cursor()
	local level = http.formvalue("log_level") or "info"
	local file  = http.formvalue("log_file") or "/var/log/quarkopen.log"
	local maxkb = http.formvalue("log_max_kb") or "1024"
	if level ~= "error" and level ~= "warn" and level ~= "info" and level ~= "debug" then
		level = "info"
	end
	if not maxkb:match("^%d+$") then maxkb = "1024" end
	local n = tonumber(maxkb)
	if not n or n < 0 or n > 1048576 then maxkb = "1024" end
	if file == "" then file = "/var/log/quarkopen.log" end
	-- 路径必须过白名单校验：日志路径会被「清空日志」直接 truncate
	local ok, err = valid_log_path(file)
	if not ok then
		flash(tr("日志路径不合法：") .. tostring(err) .. "（" .. file .. "）", "error")
		back()
		return
	end
	c:set(UCI, SEC, "log_level", level)
	c:set(UCI, SEC, "log_file", file)
	c:set(UCI, SEC, "log_max_kb", maxkb)
	c:commit(UCI)
	-- commit 会触发 procd reload（service_triggers 里注册了 reload trigger），
	-- 日志路径/级别变更靠 reload 生效即可；这里不能再显式 restart，
	-- 否则会连着 stop+start 两次（重新挂载/保存配置路径上尤其明显）。
	flash(tr("日志设置已保存，重新挂载后生效"))
	http.redirect(dsp.build_url("admin/nas/quarkopen/logview"))
end

-- 重建全盘目录缓存。要递归遍历整个网盘，几百个目录要跑几分钟，
-- 同步执行会让 LuCI 请求超时，所以丢到后台，状态页显示进度。
-- 全盘重建会发几百个网盘请求，可能触发限流。
-- 加两道保护：必须是 POST，且必须带确认标记，避免误触发。
function action_cacherefresh()
	local logf = "/var/log/quarkopen-rebuild.log"
	if http.formvalue("confirm") ~= "1" then
		flash(tr("重建全盘目录缓存需要确认，请从状态页按钮操作"), "error")
		back()
		return
	end
	if refresh_running() then
		flash(tr("已有刷新任务在跑，请等待完成"))
		back()
		return
	end
	refresh_spawn("cacherefresh", logf)
	local ok, head = refresh_started(logf)
	if ok then
		flash(tr("已开始重建全盘目录缓存，过程需要几分钟，页面会自动刷新进度"))
	else
		flash(tr("启动失败（请看日志 ") .. logf .. tr("）：") .. (head ~= "" and head or "-"), "error")
	end
	back()
end

-- 按层级刷新：默认层数从配置读，也可在状态页临时指定层数
function action_refreshlayers()
	local logf = "/var/log/quarkopen-refresh.log"
	if refresh_running() then
		flash(tr("已有刷新任务在跑，请等待完成"))
		back()
		return
	end
	-- 默认层数：配置里的 refresh_layers
	local def_layers = uci_get("refresh_layers", "2")
	if not def_layers:match("^%d+$") then def_layers = "2" end
	-- 路径要按后端规则拆分：最后一个空格后全是数字才当层数切走，
	-- 否则整串都是路径。整串当路径传给 refreshlayers 会 100% 失败。
	local raw = http.formvalue("path") or ""
	local path, tail = split_path_layers(raw)
	-- 层数优先级：表单里的 layers > 路径尾部的层数 > 配置默认值
	local layers = http.formvalue("layers") or ""
	if not layers:match("^%d+$") then
		layers = (tail or def_layers)
	end
	-- 后端按位置解析 refreshlayers [层数] [路径]，有路径就必须先给层数
	local args = " " .. layers
	if path ~= "" then
		args = args .. " " .. q(path)
	end
	refresh_spawn("refreshlayers" .. args, logf)
	local ok, head = refresh_started(logf)
	if ok then
		flash(tr("已开始按层刷新：") .. (path ~= "" and path or "/") .. " · " .. layers .. tr(" 层，可点「刷新」查看进度"))
	else
		flash(tr("启动失败（请看日志 ") .. logf .. tr("）：") .. (head ~= "" and head or "-"), "error")
	end
	back()
end

-- 刷新配置里保存的所有路径
function action_refreshsaved()
	local logf = "/var/log/quarkopen-refresh.log"
	if refresh_running() then
		flash(tr("已有刷新任务在跑，请等待完成"))
		back()
		return
	end
	-- 只后台跑一遍。旧代码先同步跑一遍（整份刷新要几分钟，必超 uhttpd
	-- script_timeout），然后又起一个后台实例，白白多跑一轮。
	refresh_spawn("refreshsaved", logf)
	local ok, head = refresh_started(logf)
	if ok then
		flash(tr("已开始刷新保存的路径，可点「刷新」查看进度"))
	else
		flash(tr("启动失败（请看日志 ") .. logf .. tr("）：") .. (head ~= "" and head or "-"), "error")
	end
	back()
end

function action_cachepurge()
	local out = sh_timeout(BIN .. [[ cachepurge 2>&1]], 45)
	if out == "timeout" then
		-- 大缓存清空可能超过 45 秒：超时不代表失败，只是不确定做完了没有
		flash(tr("清空缓存耗时较长（已超时），请稍后刷新页面确认占用"), "error")
	else
		flash(tr("缓存已清空：") .. (out ~= "" and out or "-"))
	end
	back()
end

-- 只释放文件块缓存（files_* 目录），保留目录缓存（.idx）。
-- 目录缓存留着，Jellyfin 扫描不会退化成全部回源打 API；丢的只是已下载的视频块，
-- 下次播放会重新从网盘取。
function action_cachepurge_blocks()
	local out = sh_timeout(BIN .. [[ cachepurge blocks 2>&1]], 45)
	if out == "timeout" then
		flash(tr("释放文件块缓存耗时较长（已超时），请稍后刷新页面确认占用"), "error")
	elseif out:match("缓存未启用") then
		flash(tr("缓存未启用：") .. out, "error")
	else
		flash(tr("文件块缓存已释放：") .. (out ~= "" and out or "-"))
	end
	back()
end

function action_clearlog()
	local f = uci_get("log_file", "/var/log/quarkopen.log")
	local ok, err = valid_log_path(f)
	if not ok then
		flash(tr("日志路径不合法，拒绝清空：") .. tostring(err), "error")
		http.redirect(dsp.build_url("admin/nas/quarkopen/logview"))
		return
	end
	-- 再做一次真实路径校验：父目录 realpath 后仍要落在白名单里，
	-- 否则 /mnt 下一个软链就能把 truncate 引到 /etc 之类的地方。
	local real = log_real_path(f)
	if not real then
		flash(tr("日志目录无法确认在白名单内，拒绝清空：") .. f, "error")
		http.redirect(dsp.build_url("admin/nas/quarkopen/logview"))
		return
	end
	sh_timeout(": > " .. q(real) .. " 2>/dev/null", 3)
	flash(tr("日志已清空"))
	http.redirect(dsp.build_url("admin/nas/quarkopen/logview"))
end
