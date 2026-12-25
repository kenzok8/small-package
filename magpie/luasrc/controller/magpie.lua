-- LuCI controller for magpie (iStoreOS / OpenWrt, Lua LuCI).
--
-- The pages show what magpie's own web UI shows, read from magpie's web API.
-- That API trusts only a cookie named magpie_web_<port>, which a page served by
-- LuCI can't have (other port, other origin), so the api() call below asks it
-- from the router itself with the key that is already in /etc/config/magpie.

module("luci.controller.magpie", package.seeall)

-- API paths the pages may read, by the name they ask for.
local API = {
	state = "/api/state",
	providers = "/api/providers",
	groups = "/api/groups",
	usage = "/api/usage",
	settings = "/api/settings",
	library = "/api/library",
	sessions = "/api/sessions",
	plugins = "/api/plugins",
	callerkeys = "/api/caller-keys",
}

-- Service actions the pages may run.
local ACTIONS = {
	start = "/etc/init.d/magpie start",
	stop = "/etc/init.d/magpie stop",
	restart = "/etc/init.d/magpie restart",
}

local function opt(name, default)
	local c = require("uci").cursor()
	local v = c:get("magpie", "main", name)
	c:close()
	if v == nil or v == "" then
		return default
	end
	return v
end

local function port()
	local addr = opt("web_addr", "0.0.0.0:3430")
	return addr:match(":(%d+)$") or "3430"
end

-- env is the environment /etc/init.d/magpie starts magpie with. Its CLI keeps
-- its config and state in these, so without them `magpie status` looks in the
-- wrong place and says no magpie runs while one does.
local function env()
	local home = "/etc/magpie"
	return string.format(
		"HOME=%s/home XDG_CONFIG_HOME=%s/config XDG_CACHE_HOME=%s/cache " ..
		"XDG_DATA_HOME=%s/data XDG_STATE_HOME=%s/state MAGPIE_ADDR=%s",
		home, home, home, home, home, opt("gateway_addr", "0.0.0.0:3425"))
end

local function shellquote(s)
	return "'" .. tostring(s):gsub("'", "'\\''") .. "'"
end

local function run(cmd)
	local f = io.popen(cmd .. " 2>/dev/null", "r")
	if not f then
		return ""
	end
	local out = f:read("*a")
	f:close()
	return out or ""
end

-- jsonstr quotes a string for the answers below.
local function jsonstr(s)
	s = tostring(s or "")
	s = s:gsub("\\", "\\\\"):gsub('"', '\\"'):gsub("\n", "\\n"):gsub("\r", "\\r"):gsub("\t", "\\t")
	s = s:gsub("%c", " ")
	return '"' .. s .. '"'
end

-- fetch asks magpie for path (with query q) and returns its answer as it came.
-- curl first (iStoreOS has it), then uclient-fetch, then busybox wget.
local function fetch(path, q)
	local p = port()
	local key = opt("web_key", "")
	local url = string.format("http://127.0.0.1:%s%s", p, path)
	if q and q ~= "" then
		url = url .. "?" .. q
	end
	local cookie = string.format("Cookie: magpie_web_%s=%s", p, key)
	local out = run(string.format("curl -fsS --max-time 25 -H %s %s", shellquote(cookie), shellquote(url)))
	if out ~= "" then
		return out
	end
	out = run(string.format("uclient-fetch -q -O - --header=%s %s", shellquote(cookie), shellquote(url)))
	if out ~= "" then
		return out
	end
	return run(string.format("wget -q -O - --header=%s %s", shellquote(cookie), shellquote(url)))
end

function index()
	if not nixio.fs.access("/etc/config/magpie") then
		return
	end

	entry({"admin", "services", "magpie"}, alias("admin", "services", "magpie", "overview"), _("Magpie"), 90).dependent = true
	entry({"admin", "services", "magpie", "overview"}, template("magpie/overview"), _("概览"), 1, true)
	entry({"admin", "services", "magpie", "gateway"}, template("magpie/gateway"), _("网关"), 2, true)
	entry({"admin", "services", "magpie", "providers"}, template("magpie/providers"), _("供应商"), 3, true)
	entry({"admin", "services", "magpie", "groups"}, template("magpie/groups"), _("路由分组"), 4, true)
	entry({"admin", "services", "magpie", "usage"}, template("magpie/usage"), _("用量"), 5, true)
	entry({"admin", "services", "magpie", "settings"}, cbi("magpie"), _("服务设置"), 6, true)
	entry({"admin", "services", "magpie", "console"}, template("magpie/console"), _("控制台"), 7, true)
	entry({"admin", "services", "magpie", "api"}, call("api"), nil).leaf = true
end

-- api answers the pages: magpie's own answers passed through, plus what they
-- need to know about the service (?p=ui, ?p=status) and the service actions
-- (?a=start|stop|restart).
function api()
	local http = require "luci.http"
	http.prepare_content("application/json")

	local act = http.formvalue("a")
	if act and act ~= "" then
		local cmd = ACTIONS[act]
		if not cmd then
			http.write('{"ok":false,"error":"unknown action"}')
			return
		end
		run(cmd)
		http.write('{"ok":true,"action":' .. jsonstr(act) .. '}')
		return
	end

	local p = http.formvalue("p") or ""

	if p == "ui" then
		local addr = opt("web_addr", "0.0.0.0:3430")
		http.write(string.format(
			'{"port":%s,"key":%s,"addr":%s,"enabled":%s,"web_enabled":%s}',
			jsonstr(port()), jsonstr(opt("web_key", "")), jsonstr(addr),
			opt("enabled", "1") == "1" and "true" or "false",
			opt("web_enabled", "1") == "1" and "true" or "false"))
		return
	end

	if p == "status" then
		local out = run(string.format("env %s /usr/bin/magpie status --json", env()))
		if out == "" then
			http.write('{"running":false}')
			return
		end

		-- The gateway listens on 0.0.0.0, which `magpie status` can't dial: it would
		-- ask 0.0.0.0. Ask the loopback of the same port when the first answer says
		-- nothing runs, else a working service reads as not running.
		if not out:find('"running": true') then
			local gwport = opt("gateway_addr", "0.0.0.0:3425"):match(":(%d+)$")
			if gwport then
				local alt = run(string.format(
					"env %s /usr/bin/magpie status --json --addr 127.0.0.1:%s", env(), gwport))
				if alt:find('"running": true') then
					out = alt
				end
			end
		end

		http.write(out)
		return
	end

	local path = API[p]
	if not path then
		http.write('{"error":"unknown path"}')
		return
	end

	local q = http.formvalue("q") or ""
	if q ~= "" and not q:match("^[a-zA-Z0-9=&_.%%%-]+$") then
		http.write('{"error":"bad query"}')
		return
	end

	local out = fetch(path, q)
	if out == "" then
		http.write('{"error":"magpie does not answer"}')
		return
	end
	http.write(out)
end
