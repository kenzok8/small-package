module("luci.controller.crossdesk", package.seeall)

function index()
  entry({"admin", "services", "crossdesk"}, alias("admin", "services", "crossdesk", "config"), _("CrossDesk"), 30).dependent = true
  entry({"admin", "services", "crossdesk", "config"}, cbi("crossdesk"))
end
