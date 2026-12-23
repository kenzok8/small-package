# SPDX-License-Identifier: GPL-3.0-only

include $(TOPDIR)/rules.mk

PKG_NAME:=portalbitrate
PKG_VERSION:=0.0.3
PKG_RELEASE:=1

PKG_LICENSE:=GPL-3.0-only
PKG_LICENSE_FILES:=LICENSE
PKG_MAINTAINER:=Rabbit-Spec

PKG_BUILD_DIR:=$(BUILD_DIR)/$(PKG_NAME)-$(PKG_VERSION)

include $(INCLUDE_DIR)/package.mk

define Package/portalbitrate
  SECTION:=net
  CATEGORY:=Network
  TITLE:=PS Portal High Bitrate Engine
  URL:=https://github.com/Rabbit-Spec/Portal-High-Bitrate-iStoreOS
endef

define Package/portalbitrate/description
  Unlock PlayStation Portal local streaming bitrate limit (65/100/200 Mbps)
  at the router bridge/routing handshake layer without modifying devices.
endef

define Package/portalbitrate/conffiles
/etc/config/portalbitrate
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)
	$(CP) ./src/* $(PKG_BUILD_DIR)/
endef

define Build/Compile
	$(TARGET_CC) $(TARGET_CFLAGS) -std=gnu11 -O2 -Wall -Wextra \
		-DPORTAL_ROLE_GATEWAY -DPORTAL_ENABLE_NFQUEUE $(TARGET_LDFLAGS) \
		-o $(PKG_BUILD_DIR)/portal_engine $(PKG_BUILD_DIR)/portal_engine.c
endef

define Package/portalbitrate/postinst
#!/bin/sh
if [ -z "$${IPKG_INSTROOT}" ]; then
	/etc/init.d/portalbitrate enable >/dev/null 2>&1 || true
fi
exit 0
endef

define Package/portalbitrate/prerm
#!/bin/sh
if [ -z "$${IPKG_INSTROOT}" ]; then
	/etc/init.d/portalbitrate stop >/dev/null 2>&1 || true
	/etc/init.d/portalbitrate disable >/dev/null 2>&1 || true
	rm -rf /var/run/portalbitrate /var/run/syspulse-portal
fi
exit 0
endef

define Package/portalbitrate/install
	$(INSTALL_DIR) $(1)/usr/bin $(1)/usr/libexec $(1)/etc/config $(1)/etc/init.d $(1)/etc/hotplug.d/iface $(1)/etc/hotplug.d/firewall
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/portal_engine $(1)/usr/bin/portal_engine
	$(INSTALL_BIN) ./files/portalbitrate-helper.sh $(1)/usr/libexec/portalbitrate-helper
	$(INSTALL_CONF) ./files/portalbitrate.config $(1)/etc/config/portalbitrate
	$(INSTALL_BIN) ./files/portalbitrate.init $(1)/etc/init.d/portalbitrate
	$(INSTALL_DATA) ./files/portalbitrate.hotplug $(1)/etc/hotplug.d/iface/99-portalbitrate
	$(INSTALL_DATA) ./files/portalbitrate.hotplug $(1)/etc/hotplug.d/firewall/99-portalbitrate
endef

$(eval $(call BuildPackage,portalbitrate))
