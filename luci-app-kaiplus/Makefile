#
# Copyright (C) 2026 KaiPlus Contributors
#
# This is free software, licensed under the Apache License, Version 2.0 .
#

include $(TOPDIR)/rules.mk

LUCI_TITLE:=KaiPlus
PKG_VERSION:=1.0.11-r9
PKG_RELEASE:=
LUCI_DEPENDS:=+kaiplus +luci-compat +luci-lib-taskd +luci-lib-linkeaseauth +linkease-app-entry +luci-app-mise +jsonfilter
LUCI_EXTRA_DEPENDS:=luci-lib-linkeaseauth (>=1.2.1-r6), mise-runtime (>=0.1.1-$(if $(CONFIG_USE_APK),r)2), linkease-app-entry (>=3.0.25-$(if $(CONFIG_USE_APK),r)2)
LUCI_MINIFY_CSS:=0
LUCI_MINIFY_JS:=0

define Package/luci-app-kaiplus/conffiles
/etc/config/kaiplus
endef

define Package/luci-app-kaiplus/postrm
#!/bin/sh
rm -f /tmp/luci-indexcache
exit 0
endef

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
