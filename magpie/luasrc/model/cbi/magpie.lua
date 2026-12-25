-- LuCI CBI page for magpie service settings.

local m, s, o

m = Map("magpie", translate("Magpie"),
	translate("Magpie 把所有已付费的 AI 订阅和 API 计划汇成一个池，通过本地网关供任意 AI Agent 使用。这里是 magpie 服务的设置；完整的控制台（Providers / Gateway / Usage 等）在「控制台」页的链接里，会在新标签页打开 magpie 自己的 Web UI。"))

s = m:section(NamedSection, "main", "magpie", translate("服务设置"))
s.addremove = false
s.anonymous = true

o = s:option(Flag, "enabled", translate("启用 Magpie"), translate("关闭后不启动 magpie 服务（网关和 Web UI 都不运行）。"))
o.default = "1"
o.rmempty = false

o = s:option(Value, "gateway_addr", translate("网关监听地址"), translate("格式 host:port。0.0.0.0:3425 表示允许局域网访问（非本机请求仍需 gateway key）；只在本机用请改成 127.0.0.1:3425。"))
o.default = "0.0.0.0:3425"
o.rmempty = false

o = s:option(Flag, "web_enabled", translate("启用浏览器界面"), translate("是否同时运行 magpie 的浏览器控制台（端口由下面的 Web UI 地址决定）。"))
o.default = "1"
o.rmempty = false

o = s:option(Value, "web_addr", translate("Web UI 监听地址"), translate("格式 host:port，默认 0.0.0.0:3430。"))
o.default = "0.0.0.0:3430"
o.rmempty = false

o = s:option(Value, "web_key", translate("Web 管理密钥"), translate("打开 Web UI 链接里的 k= 密钥，等同于管理员密码。留空则 install 时自动生成。"))
o.password = true
o.rmempty = true

o = s:option(Flag, "auto_update", translate("自动跟随官方 CLI 更新"), translate("打开时使用 magpie 自带的更新器：每 1 小时通过 usemagpie.ai 检查官方 release，自动下载并重启。magpie 本身更新很快，这个开关只是调用官方 CLI 自己的更新机制。"))
o.default = "1"
o.rmempty = false

function m.on_after_commit(self)
	luci.sys.call("/etc/init.d/magpie restart >/dev/null 2>&1")
end

return m
