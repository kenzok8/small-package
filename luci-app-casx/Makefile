include $(TOPDIR)/rules.mk

PKG_VERSION:=1.0.0-r20261202
PKG_RELEASE:=

PKG_MAINTAINER:=wanvfx

LUCI_TITLE:=LuCI support for Cloud Auto Save X
LUCI_PKGARCH:=all
LUCI_DEPENDS:=+luci-base +luci-compat +docker +dockerd +luci-lib-taskd +lsblk

define Package/luci-app-casx/conffiles
/etc/config/casx
endef

define Package/luci-app-casx/prerm
#!/bin/sh
/usr/libexec/istorec/casx.sh stop
exit 0
endef

define Package/luci-app-casx/postrm
#!/bin/sh
rm -f /tmp/luci-indexcache /tmp/luci-modulecache/*
exit 0
endef

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
