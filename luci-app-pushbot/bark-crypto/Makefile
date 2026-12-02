include $(TOPDIR)/rules.mk

PKG_NAME:=pushbot-bark-crypto
PKG_VERSION:=1.0
PKG_RELEASE:=1
PKG_LICENSE:=Apache-2.0

include $(INCLUDE_DIR)/package.mk

define Package/pushbot-bark-crypto
  SECTION:=utils
  CATEGORY:=Utilities
  TITLE:=Bark AES-GCM encryption for PushBot
  DEPENDS:=+libopenssl
endef

define Build/Prepare
	$(INSTALL_DIR) $(PKG_BUILD_DIR)
	$(CP) ./src/bark-crypto.c $(PKG_BUILD_DIR)/
endef

define Build/Compile
	$(TARGET_CC) $(TARGET_CPPFLAGS) $(TARGET_CFLAGS) -o $(PKG_BUILD_DIR)/bark-crypto \
		$(PKG_BUILD_DIR)/bark-crypto.c $(TARGET_LDFLAGS) -lcrypto
endef

define Package/pushbot-bark-crypto/install
	$(INSTALL_DIR) $(1)/usr/bin
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/bark-crypto $(1)/usr/bin/pushbot-bark-crypto
endef

$(eval $(call BuildPackage,pushbot-bark-crypto))
