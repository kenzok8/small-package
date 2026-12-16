--[[
LuCI - Lua Configuration Interface
]]--

local taskd = require "luci.model.tasks"
local crossdesk_model = require "luci.model.crossdesk"
local m, s, o

m = taskd.docker_map("crossdesk", "crossdesk", "/usr/libexec/istorec/crossdesk.sh",
	translate("CrossDesk"),
	translate("Self-hosted CrossDesk signaling and TURN relay service. Requires the official crossdesk/crossdesk-server image.")
		.. translate("Official website:") .. ' <a href="https://github.com/kunkundi/crossdesk-server" target="_blank">https://github.com/kunkundi/crossdesk-server</a>')

s = m:section(SimpleSection, translate("Service Status"), translate("CrossDesk status:"))
s:append(Template("crossdesk/status"))

s = m:section(TypedSection, "main", translate("Setup"), translate("The following parameters will only take effect during installation or upgrade:"))
s.addremove = false
s.anonymous = true

o = s:option(Value, "server_port", translate("Signaling Port") .. "<b>*</b>")
o.rmempty = false
o.default = "9099"
o.datatype = "port"

o = s:option(Value, "coturn_port", translate("STUN/TURN Port") .. "<b>*</b>")
o.rmempty = false
o.default = "3478"
o.datatype = "port"

o = s:option(Value, "min_port", translate("TURN Min Port"))
o.default = "50000"
o.datatype = "port"

o = s:option(Value, "max_port", translate("TURN Max Port"))
o.default = "60000"
o.datatype = "port"

o = s:option(Value, "external_ip", translate("External IP"))
o.rmempty = true
o.datatype = "string"
o.placeholder = translate("Auto-detected when empty; supports IPv4 and IPv6 public addresses")

o = s:option(Value, "internal_ip", translate("Internal IP"))
o.rmempty = true
o.datatype = "string"
o.placeholder = translate("Coturn bind address (IPv4/IPv6); defaults to the LAN IP")

o = s:option(Value, "image_name", translate("Server Image") .. "<b>*</b>")
o.rmempty = false
o.datatype = "string"
o:value("crossdesk/crossdesk-server:latest", "crossdesk/crossdesk-server:latest")
o.default = "crossdesk/crossdesk-server:latest"

o = s:option(Value, "config_path", translate("Config path") .. "<b>*</b>")
o.rmempty = false
o.datatype = "string"
o.description = translate("External disks are listed first (largest free space); the quickstart directory is the fallback.")

local blocks = crossdesk_model.blocks()
local home = crossdesk_model.home()
local paths, default_path = crossdesk_model.find_paths(blocks, home, "Configs")
for _, val in pairs(paths) do
	o:value(val, val)
end
o.default = default_path

o = s:option(Value, "cert_prefix", translate("Certificate Prefix"))
o.rmempty = true
o.datatype = "string"
o.default = "crossdesk.ssl"
o.description = translate("Prefix of an externally managed certificate (Lucky etc.); its .key/.crt are mapped onto the names CrossDesk requires.")

o = s:option(Value, "admin_username", translate("Admin Username"))
o.rmempty = true
o.datatype = "string"

o = s:option(Value, "admin_password", translate("Admin Password"))
o.rmempty = true
o.datatype = "string"
o.password = true
o.description = translate("Leave empty to disable the admin dashboard. Set both username and password to enable https://server-address:9099/admin.")

return m
