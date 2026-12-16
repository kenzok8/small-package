-- 运行环境安装器 - 菜单与页面注册
-- 新版 LuCI（JS 界面）有 view() 全局函数，直接指向 JS 视图；
-- 旧版 LuCI（Lua 界面，如 QWRT 等第三方固件）没有 view()，退回 Lua 模板页，避免整站报错。
module("luci.controller.runtime_installer", package.seeall)

function index()
	local page
	if type(view) == "function" then
		page = entry({"admin", "services", "runtime-installer"}, view("runtime-installer/main"), _("运行环境安装器"), 88)
	else
		page = entry({"admin", "services", "runtime-installer"}, template("runtime-installer/fallback"), _("运行环境安装器"), 88)
	end
	page.dependent = false
	page.leaf = true
end
