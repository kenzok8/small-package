local fs = require "nixio.fs"
local sys = require "luci.sys"

local classic = {}

function classic.installed()
	return not not (
		fs.access("/usr/sbin/kai_bin", "x")
		and fs.access("/usr/sbin/rg", "x")
		and fs.access("/usr/libexec/opencode-runtime", "x")
		and fs.access("/usr/libexec/kai-skills-classic", "x")
		and fs.access("/etc/init.d/kai", "x")
		and fs.access("/etc/config/kai")
	)
end

function classic.status()
	local installed = classic.installed()
	local uci = require("luci.model.uci").cursor()
	local jsonc = require "luci.jsonc"
	local mise_configured = (uci:get("mise", "main", "storage_root") or "") ~= ""
	local runtime_state = {}
	if fs.access("/usr/libexec/opencode-runtime", "x") then
		runtime_state = jsonc.parse(sys.exec("/usr/libexec/opencode-runtime status 2>/dev/null") or "") or {}
	end
	local runtime = type(runtime_state.runtime) == "table" and runtime_state.runtime or {}
	local skills_state = {}
	if fs.access("/usr/libexec/kai-skills-classic", "x") then
		skills_state = jsonc.parse(sys.exec("/usr/libexec/kai-skills-classic status 2>/dev/null") or "") or {}
	end
	local version_state = {}
	if fs.access("/usr/libexec/kaiplus-classic", "x") then
		version_state = jsonc.parse(sys.exec("/usr/libexec/kaiplus-classic version-status 2>/dev/null") or "") or {}
	end
	local opencode_installed = runtime_state.installed == true
	local runtime_ready = installed and mise_configured and opencode_installed and runtime.ready == true
	local skills_installed = skills_state.installed == true
	local skills_ready = installed and skills_state.ready == true
	local ready = runtime_ready and skills_ready
	local port = tonumber(uci:get_first("kai", "kai", "port") or "8197")
	if not port or port < 1 or port > 65535 or port % 1 ~= 0 then port = nil end
	return {
		installed = installed,
		package_manager = type(version_state.manager) == "string" and version_state.manager or nil,
		classic_version = type(version_state.installed) == "string" and version_state.installed ~= "" and version_state.installed or nil,
		classic_required_version = type(version_state.required) == "string" and version_state.required or nil,
		needs_update = installed and version_state.needs_update == true,
		mise_configured = mise_configured,
		opencode_installed = opencode_installed,
		runtime_ready = runtime_ready,
		runtime_error = type(runtime.error) == "string" and runtime.error or nil,
		skills_installed = skills_installed,
		skills_ready = skills_ready,
		skills_version = type(skills_state.release) == "string" and skills_state.release or nil,
		skills_error = type(skills_state.error) == "string" and skills_state.error or nil,
		ready = ready,
		port = port,
		running = installed and sys.call("pidof kai_bin >/dev/null") == 0
	}
end

return classic
