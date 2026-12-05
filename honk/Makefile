# SPDX-License-Identifier: GPL-3.0-only
#
# Copyright (C) 2026 kenzok8

include $(TOPDIR)/rules.mk

PKG_NAME:=honk
PKG_VERSION:=2026.12.04.3
PKG_RELEASE:=2

# Pinned honk-core revision (upstream daeuniverse/honk main), cross-compiled by
# ci/build-core.sh. Every release run publishes its core archives under an
# immutable source-<run_id> tag; the tag and SHA-256 values below are the exact
# assets behind CORE_COMMIT, so a plain feed build downloads and verifies them
# without any generated file. A staged run may still override them through
# honk/generated-stage.mk, which is generated and never committed.
CORE_COMMIT:=f7415d0ac505e330cf22bda562719d396e6b9a26

# Immutable source asset tag holding this pin's core archives.
HONK_SOURCE_TAG?=source-46124989576
HONK_SOURCE_URL?=https://github.com/kenzok8/openwrt-honk/releases/download/$(HONK_SOURCE_TAG)

-include $(CURDIR)/generated-stage.mk

HONK_ASSET_X86_64?=honk-core-$(CORE_COMMIT)-x86_64.tar.gz
HONK_ASSET_AARCH64?=honk-core-$(CORE_COMMIT)-aarch64.tar.gz
HONK_ASSET_ARMV7?=honk-core-$(CORE_COMMIT)-armv7.tar.gz
HONK_HASH_X86_64?=4993f719bddfcb4974168101b0ce6276b47d6245e382bdbcd49b27b6b77eb852
HONK_HASH_AARCH64?=03dc59e590f55a5758b7e4af900e2bf3ef3e2f3146aa93bba6c63c448750c584
HONK_HASH_ARMV7?=699907e905759e96ee91ae2adc4eaefab1e72ee731236a0e932e26e861e7b17c

# ARCH_PACKAGES is the package arch (e.g. arm_cortex-a7_neon-vfpv4);
# ARCH is the CPU arch (x86_64/aarch64/arm) and coincides for 64-bit.
ifeq ($(ARCH_PACKAGES),x86_64)
  HONK_ASSET:=$(HONK_ASSET_X86_64)
  HONK_HASH:=$(HONK_HASH_X86_64)
else ifeq ($(filter aarch64%,$(ARCH_PACKAGES)),$(ARCH_PACKAGES))
  HONK_ASSET:=$(HONK_ASSET_AARCH64)
  HONK_HASH:=$(HONK_HASH_AARCH64)
else ifeq ($(filter arm_%,$(ARCH_PACKAGES)),$(ARCH_PACKAGES))
  HONK_ASSET:=$(HONK_ASSET_ARMV7)
  HONK_HASH:=$(HONK_HASH_ARMV7)
endif

PKG_LICENSE:=AGPL-3.0-only
PKG_LICENSE_FILES:=LICENSE
PKG_MAINTAINER:=kenzok8

# OpenWrt registers Download/default whenever PKG_SOURCE_URL is non-empty and
# requires FILE (= PKG_SOURCE). HONK_ASSET is only filled for x86_64 / aarch64* /
# arm_*; on other arches (e.g. mips_24kc in compile-jell) leave download unset
# so BuildPackage does not die with "Download/default is missing the FILE field".
# Clear PKG_SOURCE_URL in the else branch in case generated-stage.mk already
# injected one — package.mk only calls Download when the URL strips non-empty.
ifneq ($(HONK_ASSET),)
PKG_SOURCE:=$(HONK_ASSET)
PKG_SOURCE_URL?=$(HONK_SOURCE_URL)/
PKG_HASH:=$(HONK_HASH)
else
PKG_SOURCE_URL:=
endif

PKG_BUILD_DIR:=$(BUILD_DIR)/$(PKG_NAME)-$(PKG_VERSION)

include $(INCLUDE_DIR)/package.mk

ifeq ($(HONK_CORE_LANE),linux66)
  RSTRIP:=:
endif

define Package/honk
  SECTION:=net
  CATEGORY:=Network
  SUBMENU:=Web Servers/Proxies
  TITLE:=Honk transparent proxy core
  URL:=https://github.com/daeuniverse/honk
  DEPENDS:=@(x86_64||aarch64||arm) +ca-bundle +ip-full +ubus +kmod-sched-core +kmod-sched-bpf +kmod-veth +kmod-nft-queue +jsonfilter +jshn +sqlite3-cli +usign +coreutils-stat +v2ray-geoip +v2ray-geosite
endef

define Package/honk/description
  Honk is a transparent proxy core for OpenWrt (x86_64, aarch64, armv7).
endef

define Package/honk/conffiles
/etc/config/honk
/etc/honk/config.dae
/etc/honk/secrets.dae
/etc/honk/system.dae
/etc/honk/manual-config.dae
/etc/honk/managed-config.dae
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)
ifneq ($(PKG_SOURCE),)
	$(TAR) -xzf $(DL_DIR)/$(PKG_SOURCE) -C $(PKG_BUILD_DIR) --strip-components=1
else
	@echo "ERROR: honk has no prebuilt core for ARCH_PACKAGES=$(ARCH_PACKAGES) (need x86_64, aarch64*, or arm_*)" >&2; exit 1
endif
endef

define Build/Compile
endef

define Package/honk/install
	$(INSTALL_DIR) $(1)/usr/bin
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/honk-core $(1)/usr/bin/honk-core
	if [ -f $(PKG_BUILD_DIR)/core-capabilities.json ]; then \
		$(INSTALL_DIR) $(1)/usr/share/honk; \
		$(INSTALL_DATA) $(PKG_BUILD_DIR)/core-capabilities.json $(1)/usr/share/honk/core-capabilities.json; \
	fi

	$(INSTALL_DIR) $(1)/usr/share/licenses/honk
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/LICENSE $(1)/usr/share/licenses/honk/LICENSE

	$(INSTALL_DIR) $(1)/etc/config
	$(INSTALL_CONF) $(CURDIR)/files/honk.config $(1)/etc/config/honk

	$(INSTALL_DIR) $(1)/etc/honk
	$(INSTALL_CONF) $(CURDIR)/files/config.dae $(1)/etc/honk/config.dae
	$(INSTALL_CONF) $(CURDIR)/files/system.dae $(1)/etc/honk/system.dae
	$(INSTALL_CONF) $(CURDIR)/files/secrets.dae $(1)/etc/honk/secrets.dae
	chmod 0600 $(1)/etc/honk/system.dae $(1)/etc/honk/secrets.dae
	$(INSTALL_DIR) $(1)/etc/honk/state
	chmod 0700 $(1)/etc/honk/state

	$(INSTALL_DIR) $(1)/etc/init.d
	$(INSTALL_BIN) $(CURDIR)/files/honk.init $(1)/etc/init.d/honk
	$(INSTALL_DIR) $(1)/etc/uci-defaults
	$(INSTALL_BIN) $(CURDIR)/files/90-honk-boot $(1)/etc/uci-defaults/90-honk

	$(INSTALL_DIR) $(1)/usr/share/honk
	ln -sf ../v2ray/geoip.dat $(1)/usr/share/honk/geoip.dat
	ln -sf ../v2ray/geosite.dat $(1)/usr/share/honk/geosite.dat
	$(INSTALL_DATA) $(CURDIR)/files/config.dae $(1)/usr/share/honk/default-config.dae
	# Provenance is only generated by a source build; a plain feed build has
	# no such file and must still install cleanly.
	if [ -f $(CURDIR)/generated-provenance.json ]; then \
		$(INSTALL_DATA) $(CURDIR)/generated-provenance.json $(1)/usr/share/honk/provenance.json; \
	fi
	$(INSTALL_BIN) $(CURDIR)/files/control.sh $(1)/usr/share/honk/control.sh
	$(INSTALL_BIN) $(CURDIR)/files/lock.sh $(1)/usr/share/honk/lock.sh
	$(INSTALL_BIN) $(CURDIR)/files/lifecycle.sh $(1)/usr/share/honk/lifecycle.sh
	$(INSTALL_DATA) $(CURDIR)/files/secrets.sh $(1)/usr/share/honk/secrets.sh
	$(INSTALL_BIN) $(CURDIR)/files/maintenance.sh $(1)/usr/share/honk/maintenance.sh
	$(INSTALL_BIN) $(CURDIR)/files/job.sh $(1)/usr/share/honk/job.sh
	$(INSTALL_BIN) $(CURDIR)/files/update.sh $(1)/usr/share/honk/update.sh
	$(INSTALL_BIN) $(CURDIR)/files/redact-log.sh $(1)/usr/share/honk/redact-log.sh
	$(INSTALL_BIN) $(CURDIR)/files/log-level-filter.sh $(1)/usr/share/honk/log-level-filter.sh
	$(INSTALL_DATA) $(CURDIR)/files/log-lines.sh $(1)/usr/share/honk/log-lines.sh
	$(INSTALL_DATA) $(CURDIR)/files/preupgrade-restore.sh $(1)/usr/share/honk/preupgrade-restore.sh
	$(if $(CONFIG_USE_APK),$(INSTALL_DIR) $(1)/usr/lib/opkg/info && printf '[ -n "$$$${IPKG_INSTROOT}" ] && exit 0\n( . /usr/share/honk/preupgrade-restore.sh )\n/etc/init.d/honk enable >/dev/null 2>&1 || true\n' > $(1)/usr/lib/opkg/info/honk.postinst-pkg && chmod 0644 $(1)/usr/lib/opkg/info/honk.postinst-pkg)
endef

# pre 在解包前执行，新包脚本尚未落盘，逻辑必须内联。
define Package/honk/preinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
P=/etc/.honk-preupgrade
if [ -e "$$P/pending" ] || [ -L "$$P/pending" ]; then
	[ -f "$$P/pending" ] && [ ! -L "$$P/pending" ] || exit 1
	rm -f "$$P/pending" || exit 1
fi
[ "$$PKG_UPGRADE" = 1 ] || exit 0
[ -f /etc/honk/config.dae ] && [ ! -L /etc/honk/config.dae ] || exit 0
mkdir -p "$$P" && chmod 0700 "$$P" || exit 1
apk_txnid=
if [ -f /lib/apk/db/installed ] && [ -r "/proc/$$PPID/stat" ]; then
	bid=$$(cat /proc/sys/kernel/random/boot_id 2>/dev/null)
	rest=$$(sed 's/^[0-9]* (.*) //' "/proc/$$PPID/stat" 2>/dev/null)
	st=$$(printf '%s\n' "$$rest" | awk '{print $$20}')
	case "$$bid" in ''|*[!0-9a-f-]*) bid= ;; esac
	case "$$st" in ''|*[!0-9]*) st= ;; esac
	[ -n "$$bid" ] && [ -n "$$st" ] && apk_txnid="$$bid:$$PPID:$$st"
fi
nonce=$$(cat /proc/sys/kernel/random/uuid 2>/dev/null | tr -d '-')
case "$$nonce" in ''|*[!0-9a-f]*) exit 1 ;; esac
[ "$${#nonce}" -eq 32 ] || exit 1
d="$$P/txn-$$nonce"
mkdir -m 0700 "$$d" || exit 1
csha=$$(sha256sum /etc/honk/config.dae 2>/dev/null | awk '{print $$1}')
[ -n "$$csha" ] || { rm -rf "$$d"; exit 1; }
cp -p /etc/honk/config.dae "$$d/config.dae" || { rm -rf "$$d"; exit 1; }
[ "$$(sha256sum "$$d/config.dae" 2>/dev/null | awk '{print $$1}')" = "$$csha" ] || { rm -rf "$$d"; exit 1; }
ssha=absent
if [ -f /etc/honk/system.dae ] && [ ! -L /etc/honk/system.dae ]; then
	ssha=$$(sha256sum /etc/honk/system.dae 2>/dev/null | awk '{print $$1}')
	[ -n "$$ssha" ] || { rm -rf "$$d"; exit 1; }
	cp -p /etc/honk/system.dae "$$d/system.dae" || { rm -rf "$$d"; exit 1; }
	[ "$$(sha256sum "$$d/system.dae" 2>/dev/null | awk '{print $$1}')" = "$$ssha" ] || { rm -rf "$$d"; exit 1; }
fi
{
	echo "format=1"
	echo "nonce=$$nonce"
	echo "config_sha256=$$csha"
	echo "system_sha256=$$ssha"
	echo "saved_at=$$(date +%s)"
	echo "apk_txnid=$$apk_txnid"
	echo "state=ready"
} > "$$d/manifest" || { rm -rf "$$d"; exit 1; }
chmod 0600 "$$d/manifest" 2>/dev/null
tmp="$$P/.pending.$$nonce"
printf '%s\n' "$$nonce" > "$$tmp" || { rm -rf "$$d"; exit 1; }
chmod 0600 "$$tmp" 2>/dev/null
mv -f "$$tmp" "$$P/pending" || { rm -rf "$$d"; exit 1; }
exit 0
endef

# 只在无核心、当前是本包模板、关联文件未变且身份匹配时写回。
ifeq ($(CONFIG_USE_APK),)
# IPK：opkg 原生把本段落成 postinst-pkg，default_postinst 在 start 前 source。
define Package/honk/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
( . /usr/share/honk/preupgrade-restore.sh )
/etc/init.d/honk enable >/dev/null 2>&1 || true
endef
endif

$(eval $(call BuildPackage,honk))
