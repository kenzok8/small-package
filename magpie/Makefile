# magpie for iStoreOS - the official magpie CLI with its LuCI pages in one package.
#
# Upstream: https://github.com/yetone/magpie (MIT).  The magpie-cli-linux-*
# assets of a magpie-releases release are the whole program; this package
# builds no source.  Its SHA-256 is the one the release's SHA256SUMS gives.
#
# One package: the binary, the init script, the UCI config and the LuCI pages
# (luasrc/ and root/ below).  luci-app-magpie is not a package of its own any
# more: files here go to /usr/lib/lua/luci/... and /usr/share/rpcd/acl.d/.

include $(TOPDIR)/rules.mk

PKG_NAME:=magpie
PKG_VERSION:=0.1.7217
PKG_RELEASE:=2
PKG_LICENSE:=MIT
PKG_MAINTAINER:=LinkEase

ifeq ($(ARCH),x86_64)
  MAGPIE_ARCH:=amd64
  MAGPIE_HASH:=7b0516764bbf7de72d29f3df27012323d37543ee6233a17b48a10d91d02ab45b
else ifeq ($(ARCH),aarch64)
  MAGPIE_ARCH:=arm64
  MAGPIE_HASH:=4ad29292a01c3f2fcab18cf82da2629624a4f863ba7f892bc1bb0f78f2b3b3a5
endif

PKG_SOURCE:=magpie-cli-linux-$(MAGPIE_ARCH)
PKG_SOURCE_URL:=https://github.com/yetone/magpie-releases/releases/download/v$(PKG_VERSION)
PKG_HASH:=$(MAGPIE_HASH)
PKG_BUILD_DIR:=$(BUILD_DIR)/$(PKG_NAME)-$(PKG_VERSION)

PKG_BUILD_PARALLEL:=1
PKG_USE_MIPS16:=0

include $(INCLUDE_DIR)/package.mk

define Package/magpie
	SECTION:=net
	CATEGORY:=Network
	TITLE:=magpie - all your AI plans, one pool. Any agent.
	DEPENDS:=@(x86_64||aarch64) +ca-bundle +libstdcpp6 +libgcc1 +luci-base +luci-compat
	URL:=https://github.com/yetone/magpie
endef

define Package/magpie/description
  magpie puts every AI plan you pay for behind one local gateway that speaks
  OpenAI Chat, OpenAI Responses, Anthropic Messages and Gemini, and lets any
  agent use every provider. The official terminal build with its browser UI
  and its LuCI pages, in one install.
endef

define Package/magpie/conffiles
/etc/config/magpie
endef

define Package/magpie/postinst
#!/bin/sh
# postinst for the magpie iStoreOS package.
# Runs after opkg has unpacked the files.

[ -n "$${IPKG_INSTROOT}" ] && exit 0

# --- one-time web UI key ---------------------------------------------------
# The web page (port 3430) asks for a key unless MAGPIE_WEB_KEY is set. Use a
# random one per install and keep it in /etc/config/magpie.
key="$$(sed -n "s/^[[:space:]]*option[[:space:]]*web_key[[:space:]]*'\([^']*\)'.*$$/\1/p" /etc/config/magpie 2>/dev/null | head -n 1)"
if [ -z "$$key" ]; then
	key="$$(head -c 16 /dev/urandom | md5sum | cut -d' ' -f1)"
	if [ -n "$$key" ]; then
		sed -i "s|^\([[:space:]]*option[[:space:]]*web_key[[:space:]]*\).*$$|\1'$$key'|" /etc/config/magpie
	fi
fi

# --- persistence: keep magpie's data across sysupgrade ---------------------
if [ -f /etc/sysupgrade.conf ] && ! grep -qxF '/etc/magpie' /etc/sysupgrade.conf; then
	echo '/etc/magpie' >> /etc/sysupgrade.conf
fi

# --- a Bun that can run on this musl system --------------------------------
# magpie looks for /lib/libc.musl-<arch>.so.1 to tell a musl Linux; OpenWrt
# ships it as ld-musl-<arch>.so.1, so without the alias magpie downloads the
# glibc Bun, which can't start here.
/usr/libexec/magpie/musl-alias.sh 2>/dev/null || true

# A Bun downloaded before this fix was that glibc build. Drop it, so magpie
# fetches bun-linux-<arch>-musl-baseline itself the next time a plugin is
# asked for. Its own checksum decides; nothing is bundled in this package.
bunbin="$$(ls /etc/magpie/config/magpie/runtimes/bun/*/magpie-bun 2>/dev/null | head -n 1)"
if [ -n "$$bunbin" ] && ! head -c 8192 "$$bunbin" 2>/dev/null | grep -q 'ld-musl'; then
	rm -rf /etc/magpie/config/magpie/runtimes/bun
fi

# --- LuCI pages ------------------------------------------------------------
# They come in this same package now: clear LuCI's caches so the menu shows
# them without a reboot.
rm -f /tmp/luci-indexcache
rm -rf /tmp/luci-modulecache

# --- service --------------------------------------------------------------
/etc/init.d/magpie enable 2>/dev/null
/etc/init.d/magpie restart >/dev/null 2>&1

# Write the browser link somewhere easy: cat /etc/magpie/web-url.txt
ip="$$(uci -q get network.lan.ipaddr 2>/dev/null | cut -d/ -f1)"
[ -n "$$ip" ] || ip="$$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' | head -n 1)"
[ -n "$$ip" ] || ip='192.168.1.1'
if [ -n "$$key" ]; then
	mkdir -p /etc/magpie
	printf 'http://%s:3430/?k=%s\n' "$$ip" "$$key" > /etc/magpie/web-url.txt
	echo "magpie: installed. Web UI: http://$$ip:3430/?k=$$key"
	echo "magpie: the link is also in /etc/magpie/web-url.txt (run magpie-web-url)"
fi

exit 0
endef

define Package/magpie/prerm
#!/bin/sh
# prerm for the magpie iStoreOS package: stop the service before its files go.

[ -n "$${IPKG_INSTROOT}" ] && exit 0

if [ -x /etc/init.d/magpie ]; then
	/etc/init.d/magpie stop >/dev/null 2>&1
fi

exit 0
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)
	$(CP) $(DL_DIR)/$(PKG_SOURCE) $(PKG_BUILD_DIR)/magpie
	chmod 0755 $(PKG_BUILD_DIR)/magpie
endef

define Build/Configure
endef

define Build/Compile
endef

define Package/magpie/install
	$(INSTALL_DIR) $(1)/usr/bin $(1)/usr/libexec/magpie $(1)/usr/share/magpie
	$(INSTALL_DIR) $(1)/etc/init.d $(1)/etc/config
	$(INSTALL_DIR) $(1)/usr/lib/lua/luci/controller $(1)/usr/lib/lua/luci/model/cbi $(1)/usr/lib/lua/luci/view/magpie
	$(INSTALL_DIR) $(1)/usr/share/rpcd/acl.d
	$(INSTALL_DIR) $(1)/etc/magpie/cache $(1)/etc/magpie/config $(1)/etc/magpie/data $(1)/etc/magpie/home $(1)/etc/magpie/state

	$(INSTALL_BIN) $(PKG_BUILD_DIR)/magpie $(1)/usr/bin/magpie
	$(INSTALL_BIN) ./files/usr/bin/magpie-web-url $(1)/usr/bin/magpie-web-url
	$(INSTALL_BIN) ./files/usr/libexec/magpie/musl-alias.sh $(1)/usr/libexec/magpie/musl-alias.sh
	$(INSTALL_BIN) ./files/etc/init.d/magpie $(1)/etc/init.d/magpie
	$(INSTALL_CONF) ./files/etc/config/magpie $(1)/etc/config/magpie
	$(INSTALL_DATA) ./files/usr/share/magpie/LICENSE $(1)/usr/share/magpie/LICENSE
	$(INSTALL_DATA) ./files/usr/share/magpie/README.md $(1)/usr/share/magpie/README.md

	$(INSTALL_DATA) ./luasrc/controller/magpie.lua $(1)/usr/lib/lua/luci/controller/magpie.lua
	$(INSTALL_DATA) ./luasrc/model/cbi/magpie.lua $(1)/usr/lib/lua/luci/model/cbi/magpie.lua
	$(INSTALL_DATA) ./luasrc/view/magpie/overview.htm $(1)/usr/lib/lua/luci/view/magpie/overview.htm
	$(INSTALL_DATA) ./luasrc/view/magpie/gateway.htm $(1)/usr/lib/lua/luci/view/magpie/gateway.htm
	$(INSTALL_DATA) ./luasrc/view/magpie/providers.htm $(1)/usr/lib/lua/luci/view/magpie/providers.htm
	$(INSTALL_DATA) ./luasrc/view/magpie/groups.htm $(1)/usr/lib/lua/luci/view/magpie/groups.htm
	$(INSTALL_DATA) ./luasrc/view/magpie/usage.htm $(1)/usr/lib/lua/luci/view/magpie/usage.htm
	$(INSTALL_DATA) ./luasrc/view/magpie/console.htm $(1)/usr/lib/lua/luci/view/magpie/console.htm
	$(INSTALL_DATA) ./root/usr/share/rpcd/acl.d/luci-app-magpie.json $(1)/usr/share/rpcd/acl.d/luci-app-magpie.json
endef

$(eval $(call BuildPackage,magpie))