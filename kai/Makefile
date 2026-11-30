#
# Copyright (C) 2015-2016 OpenWrt.org
# Copyright (C) 2020 jjm2473@gmail.com
#
# This is free software, licensed under the GNU General Public License v3.
#

include $(TOPDIR)/rules.mk

PKG_ARCH_kai:=$(ARCH)

PKG_NAME:=kai
PKG_VERSION:=0.0.30
PKG_RELEASE:=2
PKG_SOURCE:=$(PKG_NAME)-binary-$(PKG_VERSION).tar.gz
PKG_SOURCE_URL:=https://github.com/istoreos/istoreos-app-hub/releases/download/kai-runtime-v$(PKG_VERSION)/
PKG_HASH:=008f358b82789dba1d48414a5dccf5913d131eb25b7d393d6f4ceb9a02bbcf7a
PKG_BUILD_DIR:=$(BUILD_DIR)/$(PKG_NAME)-binary-$(PKG_VERSION)

PKG_BUILD_PARALLEL:=1
PKG_USE_MIPS16:=0

include $(INCLUDE_DIR)/package.mk

define Package/$(PKG_NAME)
	SECTION:=net
	CATEGORY:=System
	SUBMENU:=
	TITLE:=KAI
	DEPENDS:=+opencode +kai-runtime-tools +kai-agent +luci-lib-linkeaseauth +ca-bundle +curl +jq
	EXTRA_DEPENDS:=opencode (>=2.4.1-$(if $(CONFIG_USE_APK),r)5), kai-agent (>=0.0.30-$(if $(CONFIG_USE_APK),r)2)
	URL:=https://github.com/linkease/istore-ai-helper
endef

define Package/$(PKG_NAME)/description
  KAI provides the gateway and embedded Web UI using the official OpenCode runtime.
endef

define Package/$(PKG_NAME)/conffiles
/etc/config/kai
endef

define Package/$(PKG_NAME)/postinst
#!/bin/sh
# KaiPlus owns the desktop entry. Retire only links created by KAI.
root="$${IPKG_INSTROOT:-}"
for directory in /usr/share/linkease/apps.d /usr/share/linkeasefull/desktop-apps.d; do
	registration="$${root}$${directory}/05-kai-plugin.json"
	if [ "$$(readlink "$${registration}" 2>/dev/null)" = "/usr/share/kai/kai-plugin.json" ]; then
		rm -f "$${registration}"
	fi
done
rmdir "$${root}/usr/share/linkeasefull/desktop-apps.d" 2>/dev/null || true
exit 0
endef

define Package/$(PKG_NAME)/prerm
#!/bin/sh
root="$${IPKG_INSTROOT:-}"
for directory in /usr/share/linkease/apps.d /usr/share/linkeasefull/desktop-apps.d; do
	registration="$${root}$${directory}/05-kai-plugin.json"
	if [ "$$(readlink "$${registration}" 2>/dev/null)" = "/usr/share/kai/kai-plugin.json" ]; then
		rm -f "$${registration}"
	fi
done
rmdir "$${root}/usr/share/linkeasefull/desktop-apps.d" 2>/dev/null || true
exit 0
endef

define Build/Configure
endef

define Build/Compile
endef

define Package/$(PKG_NAME)/install
	$(INSTALL_DIR) $(1)/usr/sbin $(1)/usr/libexec $(1)/etc/init.d $(1)/etc/config
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/kai.$(PKG_ARCH_kai) $(1)/usr/sbin/kai_bin
	$(INSTALL_BIN) ./files/kai-engine-launch $(1)/usr/libexec/kai-engine-launch
	$(INSTALL_BIN) ./files/kai-skills-classic $(1)/usr/libexec/kai-skills-classic
	$(INSTALL_BIN) ./files/kai.init $(1)/etc/init.d/kai
	$(INSTALL_CONF) ./files/kai.config $(1)/etc/config/kai
endef

$(eval $(call BuildPackage,$(PKG_NAME)))
