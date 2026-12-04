# SPDX-License-Identifier: GPL-3.0-only
#
# Copyright (C) 2026 kenzok8

include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-honk
PKG_VERSION:=2026.12.04
PKG_RELEASE:=1
PKG_BUILD_DIR:=$(BUILD_DIR)/$(PKG_NAME)

PKG_SOURCE:=doona-776d7f2b-0a44d3d721ad.tar.gz
# Each package Makefile is evaluated on its own, so this tag is defined here too
# instead of relying on the honk package's variable. It must match honk/Makefile:
# scripts/check.sh enforces that.
HONK_SOURCE_TAG?=source-46124989576
PKG_SOURCE_URL?=https://github.com/kenzok8/openwrt-honk/releases/download/$(HONK_SOURCE_TAG)
PKG_SOURCE_SUBDIR:=doona
PKG_HASH:=0a44d3d721ad052693b2a2054e1735ecbc61cc4efa0940fa9216d8d6ac089849

-include $(CURDIR)/generated-doona-stage.mk

PKG_BUILD_DEPENDS:=luci-base/host

include $(INCLUDE_DIR)/package.mk

define Package/luci-app-honk
  SECTION:=luci
  CATEGORY:=LuCI
  SUBMENU:=3. Applications
  TITLE:=LuCI support for Honk
  DEPENDS:=+honk +rpcd +luci-base +cgi-io +jsonfilter +curl +ucode-mod-socket
  PKGARCH:=all
  URL:=https://github.com/kenzok8/openwrt-honk
  MAINTAINER:=kenzok8
endef

define Package/luci-app-honk/description
  LuCI web interface for managing Honk.
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)/root/usr/share/doona
	$(TAR) --strip-components=1 -C $(PKG_BUILD_DIR)/root/usr/share/doona -xzf $(DL_DIR)/$(PKG_SOURCE)
	$(SED) 's#^Build patch: .*#Build patch: ci/patches/doona-openwrt.patch#' $(PKG_BUILD_DIR)/root/usr/share/doona/SOURCE
	$(INSTALL_DIR) $(PKG_BUILD_DIR)/root/usr/share/licenses/honk-doona
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/root/usr/share/doona/LICENSE $(PKG_BUILD_DIR)/root/usr/share/licenses/honk-doona/LICENSE
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/root/usr/share/doona/NOTICE $(PKG_BUILD_DIR)/root/usr/share/licenses/honk-doona/NOTICE
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/root/usr/share/doona/THIRD-PARTY-NOTICES.txt $(PKG_BUILD_DIR)/root/usr/share/licenses/honk-doona/THIRD-PARTY-NOTICES.txt
	$(INSTALL_DIR) $(PKG_BUILD_DIR)/root/usr/share/licenses/honk-doona/LICENSES
	$(CP) $(PKG_BUILD_DIR)/root/usr/share/doona/LICENSES/* $(PKG_BUILD_DIR)/root/usr/share/licenses/honk-doona/LICENSES/
	po2lmo ./po/zh-cn/honk.po $(PKG_BUILD_DIR)/honk.zh-cn.lmo
endef

define Build/Configure
endef

define Build/Compile
endef

define Package/luci-app-honk/install
	$(INSTALL_DIR) $(1)/usr/libexec/rpcd
	$(INSTALL_BIN) ./root/usr/libexec/rpcd/honk $(1)/usr/libexec/rpcd/honk

	$(INSTALL_DIR) $(1)/usr/share/luci-app-honk
	$(INSTALL_BIN) ./root/usr/share/luci-app-honk/pkg-info.sh $(1)/usr/share/luci-app-honk/pkg-info.sh
	$(INSTALL_BIN) ./root/usr/share/luci-app-honk/refresh-index.sh $(1)/usr/share/luci-app-honk/refresh-index.sh
	$(INSTALL_BIN) ./root/usr/share/luci-app-honk/update-pkg.sh $(1)/usr/share/luci-app-honk/update-pkg.sh
	$(INSTALL_BIN) ./root/usr/share/luci-app-honk/node-speedtest.uc $(1)/usr/share/luci-app-honk/node-speedtest.uc
	$(INSTALL_BIN) ./root/usr/share/luci-app-honk/proxy-check.sh $(1)/usr/share/luci-app-honk/proxy-check.sh
	$(INSTALL_BIN) ./root/usr/share/luci-app-honk/sys-health.sh $(1)/usr/share/luci-app-honk/sys-health.sh

	$(INSTALL_DIR) $(1)/usr/share/luci/menu.d
	$(INSTALL_DATA) ./root/usr/share/luci/menu.d/luci-app-honk.json $(1)/usr/share/luci/menu.d/luci-app-honk.json

	$(INSTALL_DIR) $(1)/usr/share/rpcd/acl.d
	$(INSTALL_DATA) ./root/usr/share/rpcd/acl.d/luci-app-honk.json $(1)/usr/share/rpcd/acl.d/luci-app-honk.json

	$(INSTALL_DIR) $(1)/www/luci-static/resources/view/honk
	$(INSTALL_DATA) ./htdocs/luci-static/resources/view/honk/*.js $(1)/www/luci-static/resources/view/honk/
	$(INSTALL_DATA) ./htdocs/luci-static/resources/view/honk/*.css $(1)/www/luci-static/resources/view/honk/
	$(INSTALL_DATA) ./htdocs/luci-static/resources/view/honk/*.png $(1)/www/luci-static/resources/view/honk/
	$(INSTALL_DIR) $(1)/www/luci-static/resources/view/honk/vendor
	$(INSTALL_DATA) ./htdocs/luci-static/resources/view/honk/vendor/* $(1)/www/luci-static/resources/view/honk/vendor/

	$(INSTALL_DIR) $(1)/usr/share/doona
	$(CP) $(PKG_BUILD_DIR)/root/usr/share/doona/* $(1)/usr/share/doona/
	$(INSTALL_DIR) $(1)/usr/share/licenses/honk-doona
	$(CP) $(PKG_BUILD_DIR)/root/usr/share/licenses/honk-doona/* $(1)/usr/share/licenses/honk-doona/

	$(INSTALL_DIR) $(1)/usr/lib/lua/luci/i18n
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/honk.zh-cn.lmo $(1)/usr/lib/lua/luci/i18n/honk.zh-cn.lmo
endef

define Package/luci-app-honk/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] || { \
	if [ -f /etc/crontabs/root ] && grep -qF -e '# luci-app-honk geo-update' -e '/usr/share/luci-app-honk/update-geo.sh' /etc/crontabs/root 2>/dev/null; then \
		grep -vF -e '# luci-app-honk geo-update' -e '/usr/share/luci-app-honk/update-geo.sh' /etc/crontabs/root > /etc/crontabs/root.honk-clean 2>/dev/null || :; \
		mv -f /etc/crontabs/root.honk-clean /etc/crontabs/root; \
		/etc/init.d/cron reload >/dev/null 2>&1 || /etc/init.d/cron restart >/dev/null 2>&1 || :; \
	fi
	rm -f /tmp/luci-indexcache.*
	rm -rf /tmp/luci-modulecache/
	/etc/init.d/rpcd reload 2>/dev/null
	/etc/init.d/uhttpd restart 2>/dev/null
	exit 0
}
endef

define Package/luci-app-honk/postrm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] || { \
	rm -rf /tmp/luci-indexcache /tmp/luci-indexcache.* /tmp/luci-modulecache
	exit 0
}
endef

$(eval $(call BuildPackage,luci-app-honk))
