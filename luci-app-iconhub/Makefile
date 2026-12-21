# SPDX-License-Identifier: GPL-3.0-only

include $(TOPDIR)/rules.mk

PKG_VERSION:=0.0.2
PKG_RELEASE:=1

LUCI_TITLE:=LuCI support for IconHub device icon and alias manager
LUCI_PKGARCH:=all
LUCI_DEPENDS:=+luci-base +rpcd +curl
LUCI_MINIFY_CSS:=0
LUCI_MINIFY_JS:=0

define Package/luci-app-iconhub/conffiles
/etc/config/iconhub
endef

define Package/luci-app-iconhub/postinst
#!/bin/sh
root="$${IPKG_INSTROOT:-}"
target="/usr/share/iconhub/iconhub-plugin.json"
for dir in /usr/share/linkease/apps.d /usr/share/linkeasefull/desktop-apps.d; do
	entry="$${root}$${dir}/iconhub.json"
	mkdir -p "$${root}$${dir}" 2>/dev/null || true
	ln -sf "$${target}" "$${entry}" 2>/dev/null || true
done
mkdir -p "$${root}/etc/iconhub/icons" "$${root}/www/luci-static/iconhub" "$${root}/tmp/iconhub-cache" 2>/dev/null || true
chmod 0755 "$${root}/etc/init.d/iconhub" "$${root}/usr/libexec/rpcd/luci.iconhub" "$${root}/tmp/iconhub-cache" 2>/dev/null || true
[ -f "$${root}/etc/iconhub/meta.json" ] || printf '{}\n' > "$${root}/etc/iconhub/meta.json"
[ -f "$${root}/etc/iconhub/manifest.json" ] || printf '{"version":0,"icons":{},"names":{},"ips":{}}\n' > "$${root}/etc/iconhub/manifest.json"
if [ ! -e "$${root}/www/luci-static/iconhub/usericons" ]; then
	ln -sf /etc/iconhub "$${root}/www/luci-static/iconhub/usericons" 2>/dev/null || true
fi
if [ ! -e "$${root}/www/luci-static/iconhub/cache" ]; then
	ln -sf /tmp/iconhub-cache "$${root}/www/luci-static/iconhub/cache" 2>/dev/null || true
fi
if [ -z "$${IPKG_INSTROOT}" ]; then
	/etc/init.d/iconhub enable >/dev/null 2>&1 || true
	/etc/init.d/iconhub start >/dev/null 2>&1 || true
	rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache/*
	/etc/init.d/rpcd restart >/dev/null 2>&1 || true
fi
exit 0
endef

define Package/luci-app-iconhub/prerm
#!/bin/sh
root="$${IPKG_INSTROOT:-}"
target="/usr/share/iconhub/iconhub-plugin.json"
for dir in /usr/share/linkease/apps.d /usr/share/linkeasefull/desktop-apps.d; do
	entry="$${root}$${dir}/iconhub.json"
	if [ "$$(readlink "$${entry}" 2>/dev/null)" = "$${target}" ]; then
		rm -f "$${entry}"
	fi
done
rmdir "$${root}/usr/share/linkeasefull/desktop-apps.d" 2>/dev/null || true
if [ "$$(readlink "$${root}/www/luci-static/iconhub/usericons" 2>/dev/null)" = "/etc/iconhub" ]; then
	rm -f "$${root}/www/luci-static/iconhub/usericons"
fi
if [ "$$(readlink "$${root}/www/luci-static/iconhub/cache" 2>/dev/null)" = "/tmp/iconhub-cache" ]; then
	rm -f "$${root}/www/luci-static/iconhub/cache"
fi
if [ -z "$${IPKG_INSTROOT}" ]; then
	/etc/init.d/iconhub stop >/dev/null 2>&1 || true
	/etc/init.d/iconhub disable >/dev/null 2>&1 || true
fi
exit 0
endef

define Package/luci-app-iconhub/postrm
#!/bin/sh
rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache/*
if [ -z "$${IPKG_INSTROOT}" ]; then
	/etc/init.d/rpcd restart >/dev/null 2>&1 || true
fi
exit 0
endef

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
