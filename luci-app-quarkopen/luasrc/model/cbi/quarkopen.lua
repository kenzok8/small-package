--[[
LuCI - 夸克网盘挂载（quarkopen）
配置页：凭据、挂载点、性能参数
]]--

local m, s, o

local http      = require "luci.http"
local datatypes = require "luci.cbi.datatypes"

-- ============================================================ 路径校验
-- 规则：绝对路径、不含空格 / .. / 控制字符；挂载点不得是系统目录，
-- 缓存目录不得是挂载点本身或它的子目录（否则缓存会写进 FUSE 挂载点里）。
--
-- 注意：这台固件的 LuCI（ucode 桥接版 cbi.lua）里 AbstractValue.validate 只跑
-- datatype，不会调用 o.validate 钩子。所以除了挂 o.validate（老版本 LuCI 用），
-- 还把规则注册成 datatype，两条路都能真正拦住非法值。
local FORBIDDEN_MOUNT = { "/", "/etc", "/usr", "/bin", "/sbin", "/lib",
	"/proc", "/sys", "/dev", "/boot", "/overlay", "/rom" }

local function strip_tail_slash(p)
	while p:sub(-1) == "/" and #p > 1 do p = p:sub(1, -2) end
	return p
end

-- 返回 nil 表示通过，返回字符串表示错误信息
local function check_path(v, kind)
	if type(v) ~= "string" or v == "" then
		return translate("不能为空")
	end
	if v:sub(1, 1) ~= "/" then
		return translate("必须是绝对路径（以 / 开头）")
	end
	if v:match("%s") then
		return translate("路径不能包含空格")
	end
	if v:find("..", 1, true) then
		return translate("路径不能包含 ..")
	end
	if v:match("[%c\127]") then
		return translate("路径不能包含控制字符")
	end
	local p = strip_tail_slash(v)
	if kind == "mountpoint" then
		for _, b in ipairs(FORBIDDEN_MOUNT) do
			if p == b or (b ~= "/" and p:sub(1, #b + 1) == b .. "/") then
				return translate("不能把挂载点设在系统目录：") .. b
			end
		end
	elseif kind == "cache_dir" then
		-- 挂载点优先取本次表单提交的值（用户可能同时改了挂载点和缓存目录）
		local mp = http.formvalue("cbid.quarkopen.quarkopen.mountpoint")
		if not mp or mp == "" then
			local ok, uci = pcall(require, "luci.model.uci")
			if ok and uci then
				local ok2, val = pcall(function()
					return uci.cursor():get("quarkopen", "quarkopen", "mountpoint")
				end)
				if ok2 and type(val) == "string" then mp = val end
			end
		end
		if type(mp) == "string" and mp ~= "" then
			local mm = strip_tail_slash(mp)
			if p == mm or p:sub(1, #mm + 1) == mm .. "/" then
				return translate("缓存目录不能是挂载点本身或它的子目录")
			end
		end
	end
	return nil
end

-- 注册成 datatype：返回 true/false
datatypes.qm_mountpoint = function(val)
	return check_path(val, "mountpoint") == nil
end
datatypes.qm_cache_dir = function(val)
	return check_path(val, "cache_dir") == nil
end

m = Map("quarkopen", translate("夸克网盘挂载"),
	translate("通过夸克网盘开放 API 直接挂载到本地（自研 FUSE 实现，不依赖 rclone / OpenList）。" ..
		"填好凭据后到「运行状态」页点「挂载」即可。"))

-- ============================================================ 开关
s = m:section(NamedSection, "quarkopen", "quarkopen", translate("基本设置"))
s.addremove = false
s.anonymous = false

o = s:option(Flag, "enabled", translate("开机自动挂载"))
o.default = "0"
o.rmempty = false
o.description = translate("打开后路由器重启会自动挂载。改完保存并应用才会生效。")

-- ============================================================ 凭据
s = m:section(NamedSection, "quarkopen", "quarkopen", translate("夸克开放平台凭据"))
s.addremove = false
s.anonymous = false

o = s:option(Value, "refresh_token", translate("Refresh Token"))
o.password = true
o.rmempty = false
o.description = translate("必填。夸克开放平台应用授权后拿到，长期有效；程序会自动刷新并写回本地状态文件。")

o = s:option(Value, "access_token", translate("Access Token"))
o.password = true
o.rmempty = true
o.description = translate("可留空，程序首次运行会自动用 Refresh Token 换一个。")

o = s:option(Value, "app_id", translate("App ID"))
o.rmempty = false
o.description = translate("必填。开放平台应用的 AppID，同时用于签名请求头 x-pan-client-id。")

o = s:option(Value, "sign_key", translate("Sign Key"))
o.password = true
o.rmempty = false
o.description = translate("必填。开放平台应用的密钥，参与 x-pan-token 的 SHA256 签名。")

o = s:option(Value, "api_url", translate("API 地址"))
o.default = "https://open-api-drive.quark.cn"
o.rmempty = false
o.description = translate("一般不用改。")

o = s:option(Flag, "use_online_api", translate("使用在线换 Token 服务"))
o.default = "1"
o.rmempty = false
o.description = translate("夸克官方未开放 refresh 接口，这里借一个中转服务把 refresh_token 换成 access_token。")

o = s:option(Value, "online_api_url", translate("换 Token 地址"))
o.default = "https://api.oplist.org/quarkyun/renewapi"
o:depends("use_online_api", "1")
o.description = translate("中转服务地址。自己搭的话填自己的。")

-- ============================================================ 挂载
s = m:section(NamedSection, "quarkopen", "quarkopen", translate("挂载设置"))
s.addremove = false
s.anonymous = false

o = s:option(Value, "mountpoint", translate("挂载点"))
o.default = "/mnt/quark"
o.rmempty = false
o.datatype = "qm_mountpoint"
o.validate = function(self, value, section)
	return check_path(value, "mountpoint")
end
o.description = translate("本地目录，必须存在或由程序自动创建。别填已经挂载了东西的目录。" ..
	"必须是绝对路径，不能含空格 / .. / 控制字符，也不能是 / 或 /etc /usr /bin /sbin /lib " ..
	"/proc /sys /dev /boot /overlay /rom（及其子目录）。")

o = s:option(Value, "root_folder_id", translate("根目录 FID"))
o.default = "0"
o.rmempty = false
o.description = translate("0 表示网盘根目录。想只挂某个子目录就填它的 fid。")

o = s:option(Flag, "allow_other", translate("允许其他用户访问"))
o.default = "1"
o.rmempty = false
o.description = translate("要让 Jellyfin / Docker 容器读到挂载点，必须打开。")

o = s:option(Flag, "read_only", translate("只读挂载"))
o.default = "0"
o.rmempty = false
o.description = translate("打开后整个挂载点不可写，避免误删网盘文件。")

-- ============================================================ 并发性能
s = m:section(NamedSection, "quarkopen", "quarkopen", translate("并发性能"))
s.addremove = false
s.anonymous = false

o = s:option(Value, "fuse_workers", translate("FUSE 工作线程数"),
	translate("处理文件读写/目录访问的线程数。默认 8，高并发场景（多客户端、Jellyfin 扫描）可调大。" ..
		"范围 1-64，改完保存应用后重启生效。"))
o.default = "8"
o.datatype = "range(1, 64)"

o = s:option(Value, "prefetch_workers", translate("预读并发线程数"),
	translate("顺序播放时后台并发预取数据块的线程数。实测单路网盘约 5MB/s，" ..
		"4 路并发约 19MB/s，4K 播放建议 4 或更大。范围 1-32，改完重启生效。"))
o.default = "4"
o.datatype = "range(1, 32)"

-- ============================================================ 缓存
-- 原来分成「性能与缓存」「磁盘缓存」两块，参数语义重复、容易混淆。
-- 合并成一块，按功能分组：目录缓存 / 文件块缓存 / 容量控制。
s = m:section(NamedSection, "quarkopen", "quarkopen", translate("缓存"))

s.addremove = false
s.anonymous = false

-- ---------------------------------------------------------------- 目录缓存
o = s:option(Flag, "dir_cache_persist", translate("启用目录缓存"),
	translate("目录列表同时存两份：内存 + 磁盘（缓存目录）。访问时内存优先，" ..
		"内存没有再从磁盘读并回填内存，两级都没有才请求网盘。" ..
		"重启后磁盘缓存会自动预热回内存。"))
o.default = "1"
o.rmempty = false

o = s:option(Value, "dir_cache_size", translate("内存缓存目录数"),
	translate("内存中最多保留多少个目录列表，按最久未使用淘汰。" ..
		"大内存机器建议调大（如 4096 或更大），目录访问全部内存命中，无需读盘。" ..
		"默认 4096。"))
o.default = "4096"
o.datatype = "range(0,1048576)"
o:depends("dir_cache_persist", "1")

o = s:option(Value, "dir_cache_ttl_hours", translate("有效期（小时）"),
	translate("磁盘目录缓存的有效期。超过这个时间自动刷新，避免看到过期文件列表。" ..
		"填 0 表示磁盘目录缓存不过期（只能手动刷新），内存目录缓存改按「查找缓存（秒）」过期。"))
o.default = "72"
o.datatype = "range(0,8760)"
o:depends("dir_cache_persist", "1")

o = s:option(Value, "dir_cache_poll_min", translate("自动轮询（分钟）"),
	translate("每隔这么久自动刷新一次根目录。填 0 关闭轮询——" ..
		"网盘文件变动不频繁时建议关闭，需要时在状态页手动刷新即可。"))
o.default = "0"
o.datatype = "range(0,10080)"
o:depends("dir_cache_persist", "1")

o = s:option(Value, "cache_ttl", translate("查找缓存（秒）"),
	translate("进程内 LOOKUP 的极短期缓存。" ..
		"内存目录缓存的有效期跟随上面的「有效期（小时）」，" ..
		"这里只在该有效期设为 0 时作为兜底。一般保持默认即可。"))
o.default = "15"
o.datatype = "range(0,86400)"

-- ---------------------------------------------------------------- 文件块缓存
o = s:option(Flag, "file_cache_enable", translate("启用文件块缓存"),
	translate("把读过的视频数据块存到本地。重播、拖动进度条时不再走网盘。" ..
		"关闭后每次播放都直接读网盘。"))
o.default = "1"
o.rmempty = false

o = s:option(Value, "file_cache_block_kb", translate("块大小（KB）"),
	translate("每次从网盘取多少数据，同时决定缓存粒度。4K 视频建议 8192（8MB）：" ..
		"太小请求次数多、容易卡；太大首次起播等待久。改这个值会让旧缓存失效，" ..
		"需到状态页手动重建文件缓存。"))
o.default = "8192"
o.datatype = "range(64,65536)"
o:depends("file_cache_enable", "1")

o = s:option(Value, "prefetch_blocks", translate("顺序预读（块数）"),
	translate("借鉴 rclone 的 vfs-read-ahead：检测到连续播放时，后台提前把后续" ..
		"若干块取回缓存（4 线程并发，实测并发带宽约 19MB/s），起播和拖动后更连贯。" ..
		"默认 8 块（64MB）。拖动进度条（随机读）会自动跳过，不浪费流量。填 0 关闭。"))
o.default = "8"
o.datatype = "range(0,64)"
o:depends("file_cache_enable", "1")

-- ---------------------------------------------------------------- 容量控制
o = s:option(Value, "cache_dir", translate("缓存目录"),
	translate("必须放在大容量硬盘上，不要用 /tmp（内存盘）或系统分区。" ..
		"目录不存在会自动创建。留空则完全关闭缓存，直连网盘。" ..
		"必须是绝对路径，不能含空格 / .. / 控制字符，也不能是挂载点本身或它的子目录。"))
o.default = ""
o.datatype = "qm_cache_dir"
o.validate = function(self, value, section)
	return check_path(value, "cache_dir")
end

o = s:option(Value, "cache_max_mb", translate("容量上限（MB）"),
	translate("缓存总占用达到这个值后，按最久未使用顺序自动删除旧块。" ..
		"填 0 表示不限制（不建议，可能占满硬盘）。"))
o.default = "20480"
o.datatype = "range(0,10485760)"

o = s:option(Value, "cache_min_free_mb", translate("磁盘保留空间（MB）"),
	translate("磁盘剩余空间低于此值时停止写入缓存，防止把盘塞满。" ..
		"这是第二道保险，与上面的容量上限同时生效。"))
o.default = "2048"
o.datatype = "range(0,10485760)"

o = s:option(Value, "cache_evict_mb", translate("满后批量释放（MB）"),
	translate("缓存达到容量上限时，一次性按最久未使用顺序释放这么多空间，" ..
		"例如 5120（5GB）。避免每次只删一两个块导致频繁淘汰抖动。" ..
		"填 0 表示只释放到刚好满足本次写入。"))
o.default = "5120"
o.datatype = "range(0,10485760)"

-- ---------------------------------------------------------------- 其他
o = s:option(Value, "attr_timeout", translate("属性缓存（秒）"),
	translate("内核缓存文件属性的时间，调大后 ls 更快。这是 FUSE 层参数，" ..
		"与上面的缓存目录无关，一般不用改。"))
o.default = "60"
o.datatype = "range(0,86400)"

o = s:option(Value, "read_ahead_kb", translate("FUSE 预读窗口（KB）"),
	translate("告诉内核单次预读多大。实际读块大小由上面的「块大小」决定，" ..
		"这里一般不用改。"))
o.default = "1024"
o.datatype = "range(0,65536)"

-- ============================================================ 按层刷新
s = m:section(NamedSection, "quarkopen", "quarkopen", translate("按层刷新"),
	translate("不想每次全盘重建时，可以只刷新指定目录往下若干层。" ..
		"把常用的目录保存下来，状态页可以一键刷新。"))
s.addremove = false
s.anonymous = false

o = s:option(Value, "refresh_layers", translate("默认刷新层数"))
o.default = "2"
o.datatype = "range(0,64)"
o.description = translate("「按层级刷新」默认往下刷几层。2 表示根目录 + 第一层子目录。" ..
	"填 0 表示不限层数（等同全盘重建）。")

o = s:option(DynamicList, "refresh_path", translate("保存的刷新路径"))
o.description = translate("每行一条，格式：<路径> [层数]。层数可省略（用上面的默认值）。" ..
	"例如：/动漫 2  或  /电影 3  或  /剧集")
o.placeholder = "/动漫 2"
o.rmempty = true

-- ============================================================ 日志
-- 日志相关设置已挪到独立的「日志」页面（含实时刷新与筛选），这里不再重复。
-- 保留 debug 开关（它同时控制 FUSE 请求级输出，属于高级调试项）。
s = m:section(NamedSection, "quarkopen", "quarkopen", translate("调试"))
s.addremove = false
s.anonymous = false

o = s:option(Flag, "debug", translate("调试模式"))
o.default = "0"
o.description = translate("打开后等同日志级别 debug，并输出每个 FUSE 请求。" ..
	"日志级别/文件/大小请在「日志」页面设置。")

return m
