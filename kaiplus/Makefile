#
# Copyright (C) 2026 KaiPlus Contributors
#
# This is free software, licensed under the GNU General Public License v3.
#

include $(TOPDIR)/rules.mk

PKG_NAME:=kaiplus
PKG_VERSION:=1.0.27
PKG_RELEASE:=2

KAIPLUS_URL_FILE:=kaiplus-binary-$(PKG_VERSION).tar.gz
KAIPLUS_HASH:=326b9c1a19e3c928db98965e567d5935553d387f925bb64666f56bde01ac461e
KAIPLUS_DOWNLOAD:=$(KAIPLUS_URL_FILE)-$(KAIPLUS_HASH)
PKG_BUILD_DIR:=$(BUILD_DIR)/$(PKG_NAME)-$(PKG_VERSION)

PKG_BUILD_PARALLEL:=1
PKG_USE_MIPS16:=0
STRIP:=true
RSTRIP:=:

include $(INCLUDE_DIR)/package.mk

define Download/kaiplus
	URL:=https://github.com/istoreos/istoreos-app-hub/releases/download/kaiplus-runtime-v$(PKG_VERSION)/
	URL_FILE:=$(KAIPLUS_URL_FILE)
	FILE:=$(KAIPLUS_DOWNLOAD)
	HASH:=$(KAIPLUS_HASH)
endef

define Package/kaiplus-sandbox
	SECTION:=net
	CATEGORY:=System
	TITLE:=KaiPlus optional Linux sandbox backend
	DEPENDS:=@(x86_64||aarch64) +kaiplus +bubblewrap
endef

define Package/kaiplus-sandbox/description
  Optional backend for explicitly configured sandbox.bash="enforce".
  KAIPlus native device management does not require bubblewrap.
  Installation never rewrites the user's execution or approval preferences.
endef

define Package/kaiplus-sandbox/install
	$(INSTALL_DIR) $(1)/usr/share/kaiplus
	$(INSTALL_DATA) ./files/sandbox-backend.txt $(1)/usr/share/kaiplus/sandbox-backend.txt
endef

define Package/$(PKG_NAME)
	SECTION:=net
	CATEGORY:=System
	SUBMENU:=
	TITLE:=KaiPlus
	URL:=https://github.com/linkease/istore-packages
	DEPENDS:=@(x86_64||aarch64) +linkease-app-entry +changeguard
	# Build matrix: OpenWrt 21.02 OPKG uses -N; 25.12 APK uses -rN.
	EXTRA_DEPENDS:=changeguard (>=0.3.6-$(if $(CONFIG_USE_APK),r)1), luci-lib-linkeaseauth (>=1.2.1-r6), linkease-app-entry (>=3.0.25-$(if $(CONFIG_USE_APK),r)2)
endef

define Package/$(PKG_NAME)/description
  KaiPlus is a single-process AI workspace and session service.
endef

define Package/$(PKG_NAME)/conffiles
/etc/config/kaiplus
endef

define Package/$(PKG_NAME)/postinst
#!/bin/sh
# Compatibility entry for desktops which only scan the old directory.
root="$${IPKG_INSTROOT:-}"
# APK may preserve /etc/init.d/kaiplus and write the new service as .apk-new.
# Keep the package-owned source outside /etc and install it before any restart.
managed="$${root}/usr/share/kaiplus/kaiplus.init"
service="$${root}/etc/init.d/kaiplus"
if [ ! -s "$${managed}" ] || ! sh -n "$${managed}"; then
	printf '%s\n' 'kaiplus: packaged service script is missing or invalid.' >&2
	exit 1
fi
if ! cmp -s "$${managed}" "$${service}"; then
	umask 077
	if [ -e "$${service}" ] || [ -L "$${service}" ]; then
		backup_dir="$${root}/etc/kaiplus/init-backups"
		mkdir -p "$${backup_dir}" || exit 1
		backup="$$(mktemp "$${backup_dir}/kaiplus.XXXXXXXX")" || exit 1
		cp -p "$${service}" "$${backup}" || exit 1
		printf 'kaiplus: previous service script saved to %s\n' "$${backup}"
	fi
	temporary="$$(mktemp "$${service}.XXXXXXXX")" || exit 1
	if ! cp "$${managed}" "$${temporary}" || ! chmod 0755 "$${temporary}" || ! mv -f "$${temporary}" "$${service}"; then
		rm -f "$${temporary}"
		printf '%s\n' 'kaiplus: unable to install service script.' >&2
		exit 1
	fi
fi
if cmp -s "$${managed}" "$${service}.apk-new"; then
	rm -f "$${service}.apk-new"
fi
legacy="$${root}/usr/share/linkeasefull/desktop-apps.d/00-kaiplus-plugin.json"
if [ ! -e "$${legacy}" ] && [ ! -L "$${legacy}" ]; then
	mkdir -p "$${legacy%/*}" || printf '%s\n' 'kaiplus: unable to create compatibility app directory.' >&2
	ln -s /usr/share/kaiplus/kaiplus-plugin.json "$${legacy}" 2>/dev/null || \
		printf '%s\n' 'kaiplus: unable to create compatibility app entry.' >&2
fi
if [ -z "$${IPKG_INSTROOT}" ]; then
	for option in port listen_mode external_port_enabled bind_addr; do
		uci -q delete "kaiplus.@kaiplus[0].$${option}" || true
	done
	uci -q commit kaiplus || printf '%s\n' 'kaiplus: unable to save migrated settings.' >&2
	if pidof kaiplus kaiplus_bin >/dev/null 2>&1; then
		/etc/init.d/kaiplus restart || {
			status=$$?
			printf '%s\n' 'kaiplus: unable to restart service; restart it manually.' >&2
			exit "$$status"
		}
	fi
fi
exit 0
endef

define Package/$(PKG_NAME)/prerm
#!/bin/sh
root="$${IPKG_INSTROOT:-}"
for directory in /usr/share/linkease/apps.d /usr/share/linkeasefull/desktop-apps.d; do
	registration="$${root}$${directory}/00-kaiplus-plugin.json"
	if [ "$$(readlink "$${registration}" 2>/dev/null)" = "/usr/share/kaiplus/kaiplus-plugin.json" ]; then
		rm -f "$${registration}"
	fi
done
rmdir "$${root}/usr/share/linkeasefull/desktop-apps.d" 2>/dev/null || true
exit 0
endef

define Build/Prepare
	$(INSTALL_DIR) $(PKG_BUILD_DIR)
	tar -xzf $(DL_DIR)/$(KAIPLUS_DOWNLOAD) -C $(PKG_BUILD_DIR) --strip-components=1
endef

define Build/Configure
endef

define Build/Compile
endef

define Package/$(PKG_NAME)/install
	$(INSTALL_DIR) $(1)/usr/sbin $(1)/usr/share/kaiplus $(1)/usr/share/linkease/apps.d $(1)/usr/share/rpcd/acl.d $(1)/etc/init.d $(1)/etc/config
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/kaiplus.$(ARCH) $(1)/usr/sbin/kaiplus_bin
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/kaiplus-web.zip $(1)/usr/share/kaiplus/kaiplus-web.zip
	ln -sf kaiplus_bin $(1)/usr/sbin/kaiplus
	ln -sf /www/luci-static/resources/app-icons/kaiplus.png $(1)/usr/share/kaiplus/logo.png
	$(INSTALL_DATA) ./files/kaiplus-plugin.json $(1)/usr/share/kaiplus/kaiplus-plugin.json
	$(INSTALL_DATA) ./files/kaiplus.init $(1)/usr/share/kaiplus/kaiplus.init
	$(INSTALL_DATA) ./files/kaiplus.json $(1)/usr/share/rpcd/acl.d/kaiplus.json
	ln -sf /usr/share/kaiplus/kaiplus-plugin.json $(1)/usr/share/linkease/apps.d/00-kaiplus-plugin.json
	$(INSTALL_BIN) ./files/kaiplus.init $(1)/etc/init.d/kaiplus
	$(INSTALL_CONF) ./files/kaiplus.config $(1)/etc/config/kaiplus
endef

$(eval $(call Download,kaiplus))
$(eval $(call BuildPackage,$(PKG_NAME)))
$(eval $(call BuildPackage,kaiplus-sandbox))
