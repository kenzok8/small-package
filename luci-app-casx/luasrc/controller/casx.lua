module("luci.controller.casx", package.seeall)

function index()
  entry({"admin", "services", "casx"},
        alias("admin", "services", "casx", "config"), _("Cloud Auto Save X"), 30).dependent = true
  entry({"admin", "services", "casx", "config"}, cbi("casx"))
end
