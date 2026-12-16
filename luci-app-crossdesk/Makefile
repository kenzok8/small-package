include $(TOPDIR)/rules.mk

PKG_VERSION:=0.0.1-r20261203
PKG_RELEASE:=
PKG_MAINTAINER:=kunkundi

LUCI_TITLE:=LuCI support for CrossDesk Server
LUCI_PKGARCH:=all
LUCI_DEPENDS:=+luci-base +luci-compat +docker +dockerd +luci-lib-taskd +lsblk

define Package/luci-app-crossdesk/conffiles
/etc/config/crossdesk
endef

define Package/luci-app-crossdesk/prerm
#!/bin/sh
/usr/libexec/istorec/crossdesk.sh stop
exit 0
endef

define Package/luci-app-crossdesk/postrm
#!/bin/sh
rm -f /tmp/luci-indexcache /tmp/luci-modulecache/*
exit 0
endef

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
