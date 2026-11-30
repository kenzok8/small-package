include $(TOPDIR)/rules.mk

PKG_ARCH_kai_runtime_tools:=$(ARCH)

PKG_NAME:=kai-runtime-tools
PKG_VERSION:=0.0.30
PKG_RELEASE:=1
PKG_SOURCE:=$(PKG_NAME)-binary-$(PKG_VERSION).tar.gz
PKG_SOURCE_URL:=https://github.com/istoreos/istoreos-app-hub/releases/download/kai-runtime-v$(PKG_VERSION)/
PKG_HASH:=4f9e9e9a64db0eed4ea4208da2f24d1612fd418727b36e3722f6a0db50ed3999
PKG_BUILD_DIR:=$(BUILD_DIR)/$(PKG_NAME)-binary-$(PKG_VERSION)

PKG_BUILD_PARALLEL:=1
PKG_USE_MIPS16:=0

RSTRIP:=:
STRIP:=:

include $(INCLUDE_DIR)/package.mk

define Package/$(PKG_NAME)
	SECTION:=net
	CATEGORY:=System
	TITLE:=KAI offline runtime tools
	DEPENDS:=@(x86_64||aarch64)
	URL:=https://github.com/linkease/istore-ai-helper
endef

define Package/$(PKG_NAME)/description
  Installs the pinned offline ripgrep binary required by KAI skills.
endef

define Build/Configure
endef

define Build/Compile
endef

define Package/$(PKG_NAME)/install
	$(INSTALL_DIR) $(1)/usr/sbin
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/rg.$(PKG_ARCH_kai_runtime_tools) $(1)/usr/sbin/rg
endef

$(eval $(call BuildPackage,$(PKG_NAME)))
