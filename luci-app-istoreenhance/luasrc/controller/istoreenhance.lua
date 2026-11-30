module("luci.controller.istoreenhance", package.seeall)

function index()
	if not nixio.fs.access("/etc/config/istoreenhance") then return end

	entry({"admin", "services", "istoreenhance"}, cbi("istoreenhance"), _("KSpeeder"), 20).dependent = true
	entry({"admin", "services", "istoreenhance_status"}, call("istoreenhance_status"))
end

local function compat()
	local dispatcher = require "luci.dispatcher"
	return require("luci.model.linkease.apps_compat").new({
		http = require "luci.http",
		resolver = require("luci.model.linkease.apps_openwrt").new(),
		auth_url = dispatcher.build_url("admin", "services", "linkease_auth", "auth")
	})
end

function istoreenhance_status()
	local sys = require "luci.sys"
	local uci = require "luci.model.uci".cursor()
    local running = sys.call("pidof iStoreEnhance >/dev/null") == 0
    local port = tonumber(uci:get_first("istoreenhance", "istoreenhance", "adminport")) or 5003
    if port < 1 or port > 65535 or port % 1 ~= 0 then port = 5003 end
    local gateway_failed = false
    if running and uci:get_first("istoreenhance", "istoreenhance", "gateway_mode") == "1" then
        local prepared_failed = require("nixio.fs").readfile("/var/run/kspeeder-gateway.status") == "failed\n"
        local payload = sys.exec("wget -q -T 2 -O - http://127.0.0.1:" .. tostring(port) .. "/api/v1/gateway 2>/dev/null")
        local gateway = require("luci.jsonc").parse(payload)
        gateway_failed = prepared_failed or not (gateway and gateway.schema_version == 1 and gateway.enabled == true)
    end
    compat():legacy_status("kspeeder", {
        gateway_failed = gateway_failed,
        running = running,
        port = tostring(port)
    })
end
