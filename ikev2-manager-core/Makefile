# SPDX-License-Identifier: MIT
include $(TOPDIR)/rules.mk

PKG_NAME:=ikev2-manager-core
include ./version.mk
PKG_BUILD_PARALLEL:=1

include $(INCLUDE_DIR)/package.mk

define Package/ikev2-manager-core
  SECTION:=net
  CATEGORY:=Network
  SUBMENU:=VPN
  TITLE:=IPsec VPN Manager native helpers
  URL:=https://github.com/lisiimage/openwrt-ipsec-vpn-manager
  DEPENDS:=+libopenssl
endef

define Package/ikev2-manager-core/description
  On-demand helpers for certificate management, encrypted archives and
  managed PPP session termination. No background service is installed.
endef

define Build/Prepare
	$(INSTALL_DIR) $(PKG_BUILD_DIR)
	$(CP) ./LICENSE ./src/Makefile ./src/*.c $(PKG_BUILD_DIR)/
endef

define Package/ikev2-manager-core/install
	$(INSTALL_DIR) $(1)/usr/libexec/ike-manager
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/ike-archive $(1)/usr/libexec/ike-manager/
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/ike-crypto $(1)/usr/libexec/ike-manager/
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/ppp-disconnect $(1)/usr/libexec/ike-manager/
endef

$(eval $(call BuildPackage,ikev2-manager-core))
