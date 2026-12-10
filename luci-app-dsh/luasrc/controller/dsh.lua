module("luci.controller.dsh", package.seeall)

function index()
	local open = entry({"admin", "services", "dsh", "open"}, call("dsh_open"))
	open.leaf = true
	open.dependent = false
	open.sysauth = "root"
	open.sysauth_authenticator = "htmlauth"

	if not nixio.fs.access("/etc/config/dsh") then return end
	entry({"admin", "services", "dsh"}, cbi("dsh"), _("DSH"), 101).dependent = true
end

function dsh_open()
	local dispatcher = require "luci.dispatcher"
	return require("luci.model.linkease.apps_compat").new({
		http = require "luci.http",
		resolver = require("luci.model.linkease.apps_openwrt").new(),
		auth_url = dispatcher.build_url("admin", "services", "linkease_auth", "auth")
	}):open("dsh")
end
