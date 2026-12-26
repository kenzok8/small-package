#
# Copyright (C) 2017-2019 Chen Minqiang <ptpt52@gmail.com>
#
# This is free software, licensed under the GNU General Public License v2.
# See /LICENSE for more information.
#

include $(TOPDIR)/rules.mk
include $(INCLUDE_DIR)/kernel.mk

PKG_NAME:=natflow
PKG_VERSION:=20270106
PKG_RELEASE:=1

PKG_SOURCE_URL:=https://codeload.github.com/ptpt52/natflow/tar.gz/$(PKG_VERSION)?
PKG_HASH:=ec2b17c770184b4cf30a560dbe53e2095aadd14ce802bb44dd9f5977b2444f19
PKG_SOURCE:=$(PKG_NAME)-$(PKG_VERSION).tar.gz

PKG_MAINTAINER:=Chen Minqiang <ptpt52@gmail.com>
PKG_LICENSE:=GPL-2.0

include $(INCLUDE_DIR)/package.mk

define KernelPackage/natflow
  CATEGORY:=X
  SUBMENU:=Fast Forward Stacks
  TITLE:=natflow kernel driver
  KCONFIG:= \
	    CONFIG_NF_CONNTRACK_MARK=y \
	    CONFIG_NETFILTER_INGRESS=y
  FILES:=$(PKG_BUILD_DIR)/natflow.ko
  AUTOLOAD:=$(call AutoLoad,96,natflow)
  DEPENDS:= +kmod-ipt-conntrack +kmod-ipt-nat +kmod-ipt-ipset +kmod-br-netfilter
endef

define KernelPackage/natflow/description
  fast nat forward kmod
endef

define KernelPackage/natflow-dpi-lib
  CATEGORY:=X
  SUBMENU:=Fast Forward Stacks
  TITLE:=Natflow replaceable DPI classifier
  FILES:=$(PKG_BUILD_DIR)/natflow_dpi_lib.ko
  DEPENDS:= +kmod-natflow
endef

# The service loads and caches exactly the same image for rollback.
define KernelPackage/natflow-dpi-lib/install
	$(INSTALL_DIR) $(1)/etc/init.d
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/tools/natflow-dpi-lib.init $(1)/etc/init.d/natflow-dpi-lib
endef

include $(INCLUDE_DIR)/kernel-defaults.mk

EXTRA_CFLAGS += -Wno-stringop-overread

EXTRA_CFLAGS += -DCONFIG_NATFLOW_PATH -DCONFIG_NATFLOW_URLLOGGER -DCONFIG_NATFLOW_DPI -DNATFLOW_VERSION=\\\"$(PKG_VERSION)-$(shell echo $(PKG_HASH) | head -c7)\\\"
ifneq ($(CONFIG_TARGET_mediatek_mt7622),)
EXTRA_CFLAGS += -DCONFIG_HWNAT_EXTDEV_USE_VLAN_HASH
endif

define Build/Compile/natflow
	+$(MAKE) $(PKG_JOBS) -C "$(LINUX_DIR)" \
		EXTRA_CFLAGS="$(EXTRA_CFLAGS)" \
		$(KERNEL_MAKE_FLAGS) \
		ARCH="$(LINUX_KARCH)" \
		CROSS_COMPILE="$(KERNEL_CROSS)" \
		M="$(PKG_BUILD_DIR)" \
		$(if $(CONFIG_KERNEL_DEBUG_INFO),,NO_DEBUG=1) \
		modules
endef

define Build/Compile
	$(call Build/Compile/natflow)
	$(TARGET_CC) $(TARGET_CFLAGS) -I$(PKG_BUILD_DIR) $(TARGET_LDFLAGS) \
		$(PKG_BUILD_DIR)/tools/natflow-dpi-reader.c -o $(PKG_BUILD_DIR)/natflow-dpi-reader
	$(TARGET_CC) $(TARGET_CFLAGS) $(TARGET_CPPFLAGS) $(PKG_BUILD_DIR)/tools/natflow-dpi-usage.c \
		$(TARGET_LDFLAGS) -o $(PKG_BUILD_DIR)/natflow-dpi-usage
endef

# Reuse the tested browser aggregation code in luci-app-natflow-users.
define Build/InstallDev
	$(INSTALL_DIR) $(1)/usr/share/natflow
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/docs/examples/dpi-usage.mjs $(1)/usr/share/natflow/
endef

define Package/natflow-boot
  CATEGORY:=X
  SUBMENU:=Fast Forward Stacks
  TITLE:=natflow boot init script
  DEPENDS:= +kmod-natflow
endef

define Package/natflow-boot/install
	$(INSTALL_DIR) $(1)/etc/init.d
	$(INSTALL_BIN) ./files/natflow-boot.init $(1)/etc/init.d/natflow-boot
	$(INSTALL_DIR) $(1)/etc/hotplug.d/iface
	$(INSTALL_DATA) ./files/21-natflow-boot.hotplug $(1)/etc/hotplug.d/iface/21-natflow-boot
	$(INSTALL_DIR) $(1)/lib/preinit
	$(INSTALL_DATA) ./files/natflow-boot.preinit $(1)/lib/preinit/95_natflow-boot
	$(INSTALL_DIR) $(1)/etc/uci-defaults
	$(INSTALL_DATA) ./files/natflow-forwarding.defaults $(1)/etc/uci-defaults/96-natflow-forwarding
	$(INSTALL_DIR) $(1)/usr/share/ucitrack
	$(INSTALL_DATA) ./files/natflow-boot.json $(1)/usr/share/ucitrack/natflow-boot.json
endef

define Package/natflow-auth
  CATEGORY:=X
  SUBMENU:=Fast Forward Stacks
  TITLE:=natflow auth init script
  DEPENDS:= +kmod-natflow +kmod-natflow-dpi-lib +ipset +lua-ipops +luci-base +luci-lib-nixio
endef

define Package/natflow-auth/conffiles
/etc/config/natflow
endef

define Package/natflow-auth/install
	$(INSTALL_DIR) $(1)/etc/init.d
	$(INSTALL_DIR) $(1)/usr/libexec
	$(INSTALL_BIN) ./files/natflow-userinfo-eventd.init $(1)/etc/init.d/natflow-userinfo-eventd
	$(INSTALL_BIN) ./files/natflow-simple-qos.init $(1)/etc/init.d/natflow-simple-qos
	$(INSTALL_BIN) ./files/natflow-userinfo-eventd.lua $(1)/usr/libexec/natflow-userinfo-eventd
	$(INSTALL_BIN) ./files/natflow-simple-qos.lua $(1)/usr/libexec/natflow-simple-qos
	$(INSTALL_DIR) $(1)/usr/lib/lua/natflow
	$(INSTALL_DATA) ./files/natflow-userinfo.lua $(1)/usr/lib/lua/natflow/userinfo.lua
	$(INSTALL_BIN) ./files/natflow-qos.init $(1)/etc/init.d/natflow-qos
	$(INSTALL_BIN) ./files/natflow-user.init $(1)/etc/init.d/natflow-user
	$(INSTALL_BIN) ./files/natflow-zone.init $(1)/etc/init.d/natflow-zone
	$(INSTALL_BIN) ./files/natflow-dpi.init $(1)/etc/init.d/natflow-dpi
	$(INSTALL_DIR) $(1)/usr/share/ucitrack
	$(INSTALL_DATA) ./files/natflow-dpi.json $(1)/usr/share/ucitrack/natflow-dpi.json
	$(INSTALL_DIR) $(1)/etc/config
	$(INSTALL_DATA) ./files/natflow.config $(1)/etc/config/natflow
	$(INSTALL_DIR) $(1)/etc/hotplug.d/iface
	$(INSTALL_DATA) ./files/20-natflow-zone.hotplug $(1)/etc/hotplug.d/iface/20-natflow-zone
	$(INSTALL_DIR) $(1)/etc/hotplug.d/userinfo
	$(INSTALL_DATA) ./files/10-natflow-simple-qos.hotplug $(1)/etc/hotplug.d/userinfo/10-natflow-simple-qos
endef

define Package/natflow-hostacl
  CATEGORY:=X
  SUBMENU:=Fast Forward Stacks
  TITLE:=natflow hostacl init script
  DEPENDS:= +natflow-auth +urllogger
endef

define Package/natflow-hostacl/conffiles
/etc/config/hostacl
endef

define Package/natflow-hostacl/install
	$(INSTALL_DIR) $(1)/etc/init.d
	$(INSTALL_DIR) $(1)/etc/config
	$(INSTALL_BIN) ./files/natflow-hostacl.init $(1)/etc/init.d/natflow-hostacl
	$(INSTALL_DATA) ./files/hostacl.config $(1)/etc/config/hostacl
endef

define Package/natflow-dpi-reader
  CATEGORY:=X
  SUBMENU:=Fast Forward Stacks
  TITLE:=natflow dpi reader
  DEPENDS:= +kmod-natflow +kmod-natflow-dpi-lib
endef

define Package/natflow-dpi-reader/description
  A userspace tool to read DPI queue events from natflow
endef

define Package/natflow-dpi-reader/install
	$(INSTALL_DIR) $(1)/usr/sbin
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/natflow-dpi-reader $(1)/usr/sbin/
endef

define Package/natflow-dpi-usage
  CATEGORY:=X
  SUBMENU:=Fast Forward Stacks
  TITLE:=natflow application traffic statistics
  DEPENDS:= +kmod-natflow +kmod-natflow-dpi-lib
endef

define Package/natflow-dpi-usage/description
  Read current connections and optional per-user DPI history from natflow.
  Export application totals or both tables as a single JSON response.
endef

define Package/natflow-dpi-usage/install
	$(INSTALL_DIR) $(1)/usr/sbin
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/natflow-dpi-usage $(1)/usr/sbin/
endef

$(eval $(call KernelPackage,natflow))
$(eval $(call KernelPackage,natflow-dpi-lib))
$(eval $(call BuildPackage,natflow-boot))
$(eval $(call BuildPackage,natflow-auth))
$(eval $(call BuildPackage,natflow-hostacl))
$(eval $(call BuildPackage,natflow-dpi-reader))
$(eval $(call BuildPackage,natflow-dpi-usage))
