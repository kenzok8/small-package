# SPDX-License-Identifier: GPL-3.0-only

include $(TOPDIR)/rules.mk

PKG_VERSION:=0.0.4-r1
PKG_RELEASE:=

LUCI_TITLE:=LuCI support for PS Portal High Bitrate
LUCI_PKGARCH:=all
LUCI_DEPENDS:=+portalbitrate
LUCI_MINIFY_CSS:=0
LUCI_MINIFY_JS:=0

define Package/luci-app-portalbitrate/postinst
#!/bin/sh
root="$${IPKG_INSTROOT:-}"
target="/usr/share/portalbitrate/portalbitrate-plugin.json"
for dir in /usr/share/linkease/apps.d /usr/share/linkeasefull/desktop-apps.d; do
	entry="$${root}$${dir}/portalbitrate.json"
	mkdir -p "$${root}$${dir}" 2>/dev/null || true
	ln -sf "$${target}" "$${entry}" 2>/dev/null || true
done
chmod 0755 "$${root}/usr/libexec/rpcd/luci.portalbitrate" 2>/dev/null || true
if [ -z "$${IPKG_INSTROOT}" ]; then
	rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache/*
	/etc/init.d/rpcd restart >/dev/null 2>&1 || true
fi
exit 0
endef

define Package/luci-app-portalbitrate/prerm
#!/bin/sh
root="$${IPKG_INSTROOT:-}"
target="/usr/share/portalbitrate/portalbitrate-plugin.json"
for dir in /usr/share/linkease/apps.d /usr/share/linkeasefull/desktop-apps.d; do
	entry="$${root}$${dir}/portalbitrate.json"
	if [ "$$(readlink "$${entry}" 2>/dev/null)" = "$${target}" ]; then
		rm -f "$${entry}"
	fi
done
rmdir "$${root}/usr/share/linkeasefull/desktop-apps.d" 2>/dev/null || true
exit 0
endef

define Package/luci-app-portalbitrate/postrm
#!/bin/sh
rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache/*
if [ -z "$${IPKG_INSTROOT}" ]; then
	/etc/init.d/rpcd restart >/dev/null 2>&1 || true
fi
exit 0
endef

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
