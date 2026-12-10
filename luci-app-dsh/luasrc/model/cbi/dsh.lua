local taskd = require "luci.model.tasks"
local dsh_model = require "luci.model.dsh"
local fs = require "nixio.fs"

local m = taskd.docker_map(
	"dsh",
	"dsh",
	"/usr/libexec/istorec/dsh.sh",
	translate("DSH"),
	translate("Run Standard Native or Docker DSH. Configure access and storage here; models, sessions and tools remain in DSH.")
)

local status = m:section(SimpleSection, translate("Service status"))
status:append(Template("dsh/status"))

local section = m:section(TypedSection, "main", translate("Deployment settings"),
	translate("Changes take effect after Install/Upgrade or Restart. DSH data and workspaces are preserved."))
section.addremove = false
section.anonymous = true
section:tab("access", translate("Access & security"))
section:tab("storage", translate("Storage"))
section:tab("runtime", translate("Runtime"))

local backend = section:taboption("runtime", ListValue, "target_backend", translate("Deployment backend"))
backend.rmempty = false
backend:value("native", translate("Native — Standard"))
backend:value("docker", translate("Docker"))
function backend.cfgvalue(self, sid)
	return self.map.uci:get("dsh", sid, "target_backend") or self.map.uci:get("dsh", sid, "backend") or "docker"
end
backend.description = translate("Install/Upgrade or Restart applies this selection. A failed switch restores the previous backend. Native and Docker keep separate settings and sessions and share the selected workspace.")
backend.description = backend.description .. " " .. translate("Native requires dsh-native; Docker requires dsh-docker. Install the selected runtime package before applying.")

local profile = section:taboption("runtime", ListValue, "image_profile", translate("Runtime profile"))
profile:depends("target_backend", "docker")
profile.rmempty = false
profile:value("standard", translate("Standard — DSH Web workbench"))
profile:value("advanced", translate("Browser enhanced — Chromium & Browser Use (Experimental)"))
profile.default = "standard"
profile.description = translate("Standard is smaller and remains recommended. Browser enhanced adds visible Chromium, protected noVNC and Playwright Browser Use; its image requires several gigabytes of Docker storage and more memory. Profiles keep separate DSH settings and sessions, while sharing the selected workspace.")

local port = section:taboption("access", Value, "port", translate("Web port"))
port.rmempty = false
port.default = "13080"
port.description = translate("Open DSH through /apps/dsh/. Native also retains direct-port access for compatibility.")
function port.validate(self, value)
	local number = tonumber(value)
	if not number or number % 1 ~= 0 or number < 1024 or number > 65535 then
		return nil, translate("Use a port between 1024 and 65535.")
	end
	return tostring(number)
end

local manifest = require("luci.jsonc").parse(fs.readfile("/usr/share/dsh/dsh-plugin.json") or "{}") or {}
if not manifest.backend then
	local username = section:taboption("access", DummyValue, "_administrator_username", translate("Legacy sign-in username"))
	function username.cfgvalue() return "dsh" end
	username.description = translate("This installed image retains its previous login. Upgrade the image to use the shared path and administrator-key form.")
end

local administrator_key = section:taboption("access", Value, "_administrator_key", translate("Administrator key"))
administrator_key.password = true
administrator_key.rmempty = true
administrator_key.description = translate("Current Native and LinkEase Docker deployments use the same administrator-key login. Leave blank to keep the current key. A new key takes effect after Install/Upgrade or Restart and is never displayed again.")
function administrator_key.cfgvalue()
	return ""
end
function administrator_key.validate(self, value)
	if value == nil or value == "" then return "" end
	if #value < 12 or #value > 256 or value:find("[%c%s]") then
		return nil, translate("Use 12 to 256 characters without spaces or control characters.")
	end
	return value
end
function administrator_key.write(self, sid, value)
	if value == nil or value == "" then return end
	local directory = "/etc/dsh"
	local path = directory .. "/admin.key"
	local pending = path .. ".new"
	if not fs.stat(directory) and not fs.mkdir(directory, "700") then
		error("could not create the DSH key directory")
	end
	if not fs.chmod(directory, "700") or not fs.writefile(pending, value)
		or not fs.chmod(pending, "600") or not fs.rename(pending, path) then
		fs.unlink(pending)
		error("could not store the DSH administrator key")
	end
end
function administrator_key.remove()
	-- An empty form field means "keep the current key".
end

local data_paths, workspace_paths, data_default, workspace_default = dsh_model.paths(dsh_model.blocks())

local function validate_storage_path(self, value)
	value = (value or ""):match("^%s*(.-)%s*$")
	if value == "" or not value:match("^/mnt/[^/]+/.+") or value:find("//", 1, true)
		or value:match("/%.%.?/") or value:match("/%.%.?$") or value:find(":", 1, true)
		or value:find(",", 1, true) then
		return nil, translate("Select a dedicated directory on a mounted disk.")
	end
	return value:gsub("/+$", "")
end

local data_path = section:taboption("storage", Value, "data_path", translate("DSH data directory") .. "<b>*</b>")
data_path:depends("target_backend", "docker")
data_path.rmempty = false
data_path.validate = validate_storage_path
data_path.description = translate("Standard stores its credentials, settings and sessions here. Browser enhanced uses an isolated sibling directory ending in -advanced. Uninstalling the application deletes neither directory.")
for _, path in ipairs(data_paths) do data_path:value(path, path) end
data_path.default = data_default

local native_path = section:taboption("storage", Value, "native_base_dir", translate("Native data directory") .. "<b>*</b>")
native_path:depends("target_backend", "native")
native_path.rmempty = false
native_path.validate = validate_storage_path
for _, path in ipairs(data_paths) do native_path:value(path .. "-native", path .. "-native") end
native_path.default = data_default ~= "" and data_default .. "-native" or ""
native_path.description = translate("Choose an empty directory on a mounted disk. Configure Runtime Environments storage first. Native stores releases, settings and rollback snapshots here; uninstall preserves the data and shared runtime.")

local source = section:taboption("runtime", ListValue, "native_install_source", translate("Native installation"))
source:depends("target_backend", "native")
source.rmempty = false
source.default = "oci"
source:value("oci", translate("Prebuilt dependencies — recommended"))
source:value("npm-ci", translate("Install dependencies locally — more memory required"))
source.description = translate("Prebuilt dependencies download verified data from Docker Hub or the configured registry mirror without a Docker daemon. Local installation uses npm ci. There is no automatic fallback between these choices.")

local public_url = section:taboption("access", Value, "public_url", translate("Public URL (optional)"))
public_url.rmempty = true
public_url.placeholder = "http://router.lan/apps/dsh/"
public_url.description = translate("Advertise this address to the Agent. Leave blank when accessing through different device addresses. This does not change trusted hosts or authentication.")
function public_url.validate(self, value)
	if value == nil or value == "" then return "" end
	if not value:match("^https?://[%w%.:%[%]%-]+/apps/dsh/$") then
		return nil, translate("Use an HTTP or HTTPS address ending in /apps/dsh/.")
	end
	return value
end

local workspace_path = section:taboption("storage", Value, "workspace_path", translate("Workspace directory") .. "<b>*</b>")
workspace_path.rmempty = false
workspace_path.validate = validate_storage_path
workspace_path.description = translate("The Agent can read and modify everything in this directory. Use a dedicated directory and do not select the disk root or a system directory.")
for _, path in ipairs(workspace_paths) do workspace_path:value(path, path) end
workspace_path.default = workspace_default
workspace_path.description = translate("Both backends use this workspace. Native requires it on the same mounted filesystem as its data, with protected parent directories. If blank, Native uses its data directory plus /workspace. Switching adjusts workspace ownership; no settings or sessions are copied between backends.")
workspace_path.rmempty = true
function workspace_path.validate(self, value)
	if value == nil or value == "" then return "" end
	return validate_storage_path(self, value)
end

local rollback = section:taboption("runtime", Button, "_native_rollback", translate("Roll back Native"))
rollback:depends("target_backend", "native")
rollback.inputstyle = "reset"
rollback.inputtitle = translate("Restore previous release and data")
rollback.description = translate("Stops Native and restores the previous program, settings and workspace snapshot. Newer data is retained in the backup directory.")
local rollback_requested = false
function rollback.write()
	rollback_requested = true
	m.flow.autoapply = true
end
local apply = m.on_after_apply
m.on_after_apply = function(self)
	if not rollback_requested then return apply(self) end
	local util = require "luci.util"
	if require("luci.sys").call("/etc/init.d/tasks task_add dsh " .. util.shellquote("/usr/libexec/istorec/dsh.sh rollback") .. " >/dev/null 2>&1") ~= 0 then
		self.message = translate("Config saved, but apply failed")
		self.task_start_failed = true
	end
end

local trusted_hosts = section:taboption("access", Value, "extra_trusted_hosts", translate("Trusted access hosts"))
trusted_hosts.rmempty = true
trusted_hosts.default = "*"
trusted_hosts:value("*", translate("Automatic — device addresses and router hostname"))
trusted_hosts.combobox_manual = translate("Enter custom hosts")
trusted_hosts.description = translate("Recommended: keep * to trust the device's current IP addresses and router hostname. For a custom DNS name, replace * with exact comma-separated hostnames or IP addresses. Authentication remains enabled in both runtime profiles.")
function trusted_hosts.validate(self, value)
	value = (value or ""):match("^%s*(.-)%s*$")
	if value ~= "" and value ~= "*" and not value:match("^[%w%.,:_%%%-]+$") then
		return nil, translate("Use only hostnames, IP addresses and optional ports separated by commas.")
	end
	return value
end

return m
