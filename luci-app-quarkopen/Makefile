#
# Copyright (C) 2026 LyricsGod
#
# This is free software, licensed under the Apache License, Version 2.0 .
#

include $(TOPDIR)/rules.mk

PKG_VERSION:=1.4.6
PKG_RELEASE:=2

LUCI_TITLE:=LuCI support for Quark Drive Mount
LUCI_PKGARCH:=all
LUCI_DEPENDS:=+quarkopen +luci-compat
LUCI_MINIFY_CSS:=0
LUCI_MINIFY_JS:=0

define Package/luci-app-quarkopen/postinst
#!/bin/sh
(
	[ -z "$${IPKG_INSTROOT:-}" ] || exit 0
	rm -f /tmp/luci-indexcache /tmp/luci-indexcache.*
	rm -rf /tmp/luci-modulecache
	/etc/init.d/rpcd reload >/dev/null 2>&1 || true
	exit 0
)
endef

define Package/luci-app-quarkopen/postrm
#!/bin/sh
(
	[ -z "$${IPKG_INSTROOT:-}" ] || exit 0
	rm -f /tmp/luci-indexcache /tmp/luci-indexcache.*
	rm -rf /tmp/luci-modulecache
	exit 0
)
endef

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
