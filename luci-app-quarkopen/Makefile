#
# Copyright (C) 2026 LyricsGod
#
# This is free software, licensed under the MIT License.
#

include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-quarkopen
PKG_VERSION:=1.4.1
PKG_RELEASE:=1
PKG_LICENSE:=MIT
PKG_MAINTAINER:=LyricsGod

PKG_SOURCE_PROTO:=git
PKG_SOURCE_URL:=https://github.com/LyricsGod/luci-app-quarkopen.git
PKG_SOURCE_VERSION:=e819737750411042904fe5a4e8f1cf63bab04ae3

PKG_BUILD_DIR:=$(BUILD_DIR)/$(PKG_NAME)-$(PKG_VERSION)

include $(INCLUDE_DIR)/package.mk

define Package/luci-app-quarkopen
  SECTION:=net
  CATEGORY:=Network
  SUBMENU:=Web Servers/Proxies
  TITLE:=Quark cloud drive FUSE mount with LuCI
  DEPENDS:=+libcurl +kmod-fuse +luci-compat
  URL:=https://github.com/LyricsGod/luci-app-quarkopen
endef

define Package/luci-app-quarkopen/description
  Mount Quark cloud drive through its Open API as a local FUSE filesystem,
  with directory/file caching, sequential prefetch and a LuCI control panel.
endef

define Package/luci-app-quarkopen/conffiles
/etc/config/quarkopen
endef

define Package/luci-app-quarkopen/postinst
#!/bin/sh
if [ -z "$${IPKG_INSTROOT}" ]; then
	rm -f /tmp/luci-indexcache /tmp/luci-indexcache.* 2>/dev/null
	rm -rf /tmp/luci-modulecache 2>/dev/null
fi
exit 0
endef

define Package/luci-app-quarkopen/prerm
#!/bin/sh
[ -n "$${IPKG_INSTROOT:-}" ] || /etc/init.d/quarkopen stop >/dev/null 2>&1 || true
exit 0
endef

define Build/Configure
endef

define Build/Compile
	$(MAKE) -C $(PKG_BUILD_DIR) \
		CC="$(TARGET_CC)" \
		AR="$(TARGET_AR)" \
		STRIP="$(TARGET_STRIP)" \
		VERSION="$(PKG_VERSION)" \
		ARCH_CFLAGS="$(TARGET_CFLAGS)" \
		all
endef

define Package/luci-app-quarkopen/install
	$(INSTALL_DIR) $(1)/usr/bin
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/quarkopen $(1)/usr/bin/quarkopen
	$(INSTALL_DIR) $(1)/etc/init.d
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/files/etc/init.d/quarkopen $(1)/etc/init.d/quarkopen
	$(INSTALL_DIR) $(1)/etc/config
	$(INSTALL_CONF) $(PKG_BUILD_DIR)/files/etc/config/quarkopen $(1)/etc/config/quarkopen
	$(INSTALL_DIR) $(1)/usr/lib/lua/luci/controller
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/files/luci/controller/quarkopen.lua $(1)/usr/lib/lua/luci/controller/quarkopen.lua
	$(INSTALL_DIR) $(1)/usr/lib/lua/luci/model/cbi
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/files/luci/model/cbi/quarkopen.lua $(1)/usr/lib/lua/luci/model/cbi/quarkopen.lua
	$(INSTALL_DIR) $(1)/usr/lib/lua/luci/view/quarkopen
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/files/luci/view/quarkopen/status.htm $(1)/usr/lib/lua/luci/view/quarkopen/status.htm
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/files/luci/view/quarkopen/log.htm $(1)/usr/lib/lua/luci/view/quarkopen/log.htm
	$(INSTALL_DIR) $(1)/usr/share/rpcd/acl.d
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/files/luci/acl.d/luci-app-quarkopen.json $(1)/usr/share/rpcd/acl.d/luci-app-quarkopen.json
endef

$(eval $(call BuildPackage,luci-app-quarkopen))
