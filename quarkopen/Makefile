#
# Copyright (C) 2026 LyricsGod
#
# This is free software, licensed under the MIT License.
#

include $(TOPDIR)/rules.mk

PKG_NAME:=quarkopen
PKG_VERSION:=1.4.6
PKG_RELEASE:=2
PKG_LICENSE:=MIT
PKG_MAINTAINER:=LyricsGod

PKG_SOURCE_PROTO:=git
PKG_SOURCE_URL:=https://github.com/LyricsGod/luci-app-quarkopen.git
PKG_SOURCE_VERSION:=33a63145832d0ff3ce182cca03e289dfaa76e1a9

PKG_BUILD_DIR:=$(BUILD_DIR)/$(PKG_NAME)-$(PKG_VERSION)

include $(INCLUDE_DIR)/package.mk

define Package/quarkopen
  SECTION:=net
  CATEGORY:=Network
  SUBMENU:=Web Servers/Proxies
  TITLE:=Quark cloud drive FUSE mount
  DEPENDS:=+libcurl +kmod-fuse
  URL:=https://github.com/LyricsGod/luci-app-quarkopen
endef

define Package/quarkopen/description
  Mount Quark cloud drive through its Open API as a local FUSE filesystem,
  with directory/file caching and sequential prefetch.
endef

define Package/quarkopen/conffiles
/etc/config/quarkopen
endef

define Package/quarkopen/postinst
#!/bin/sh
(
	root="$${IPKG_INSTROOT:-}"
	mkdir -p "$${root}/etc/quarkopen"
	chmod 0700 "$${root}/etc/quarkopen"
	[ -z "$${root}" ] || exit 0
	rm -f /tmp/luci-indexcache /tmp/luci-indexcache.* 2>/dev/null
	rm -rf /tmp/luci-modulecache 2>/dev/null
	exit 0
)
endef

define Package/quarkopen/postrm
#!/bin/sh
(
	[ -z "$${IPKG_INSTROOT:-}" ] || exit 0
	rm -f /tmp/luci-indexcache /tmp/luci-indexcache.* 2>/dev/null
	rm -rf /tmp/luci-modulecache 2>/dev/null
	exit 0
)
endef

define Build/Configure
endef

define Build/Compile
	$(MAKE) -C $(PKG_BUILD_DIR)/quarkopen/src \
		CC="$(TARGET_CC)" \
		AR="$(TARGET_AR)" \
		STRIP="true" \
		VERSION="$(PKG_VERSION)" \
		ARCH_CFLAGS="$(TARGET_CFLAGS) $(TARGET_CPPFLAGS)" \
		LDFLAGS="$(TARGET_LDFLAGS)" \
		all
endef

define Package/quarkopen/install
	$(INSTALL_DIR) $(1)/usr/bin
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/quarkopen/src/quarkopen $(1)/usr/bin/quarkopen
	$(INSTALL_DIR) $(1)/etc/init.d
	$(INSTALL_BIN) ./files/quarkopen.init $(1)/etc/init.d/quarkopen
	$(INSTALL_DIR) $(1)/etc/config
	$(INSTALL_CONF) ./files/quarkopen.config $(1)/etc/config/quarkopen
	$(INSTALL_DIR) $(1)/etc/quarkopen
endef

$(eval $(call BuildPackage,quarkopen))
