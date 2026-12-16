# 运行环境安装器（Runtime Installer）
#
# iStore / OpenWrt 包：脚本与界面，运行时本体在安装后由脚本下载到数据盘。
# 内置资产（unzip / LuaJIT / Deno 兼容层）随 PKG_SOURCE 下载，不放进 git 仓库。

include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-runtime-installer
PKG_VERSION:=1.0.19
PKG_RELEASE:=1
PKG_LICENSE:=MIT
PKG_MAINTAINER:=一叶秋枫 <https://github.com/HWYWL>

# 内置资产包（两个架构合计 ~3.4 MB）：打新版本时随 release 上传
PKG_SOURCE:=runtime-installer-$(PKG_VERSION)-assets.tar.gz
PKG_SOURCE_URL:=https://github.com/HWYWL/runtime-env/releases/download/v$(PKG_VERSION)
PKG_HASH:=24194f8e51f3d0dbe410e13194f167f2c9f13134bd601d034966e307208b7a47

PKG_BUILD_PARALLEL:=1

include $(INCLUDE_DIR)/package.mk

# 内置二进制按架构各带一份，装包时只落本机那份，省一半体积
ifeq ($(ARCH),aarch64)
  ASSET_ARCH:=aarch64
else
  ASSET_ARCH:=x86_64
endif

define Package/luci-app-runtime-installer
  SECTION:=luci
  CATEGORY:=LuCI
  SUBMENU:=3. Applications
  TITLE:=Runtime Installer
  DEPENDS:=@(x86_64||aarch64) +luci-base +luci-compat +curl +ca-bundle +tar +xz-utils +coreutils-stat
  PKGARCH:=$(ARCH)
endef

define Package/luci-app-runtime-installer/description
  一键把 Python、Node.js、Go、Rust、Zig、Java、Deno、Bun、LuaJIT、PHP 安装到指定磁盘，
  自动配置国内镜像、缓存目录与 PATH，无需手工编译。运行时本体不占系统分区。
endef

define Package/luci-app-runtime-installer/conffiles
/etc/config/runtime_installer
endef

define Build/Compile
endef

# 资产包内顶层是 assets/，显式解包以保证路径稳定（不依赖默认解包是否去顶层目录）
define Build/Prepare
	$(call Download,default)
	$(INSTALL_DIR) $(PKG_BUILD_DIR)
	$(TAR) -xzf $(DL_DIR)/$(PKG_SOURCE) -C $(PKG_BUILD_DIR)
endef

define Package/luci-app-runtime-installer/install
	$(INSTALL_DIR) $(1)/usr/libexec/runtime-installer/assets \
		$(1)/usr/libexec/runtime-installer/lib \
		$(1)/usr/lib/lua/luci/controller \
		$(1)/usr/lib/lua/luci/view/runtime-installer \
		$(1)/usr/share/luci/menu.d \
		$(1)/usr/share/rpcd/acl.d \
		$(1)/www/luci-static/resources/view/runtime-installer \
		$(1)/www/luci-static/resources/app-icons \
		$(1)/etc/config
	$(INSTALL_BIN) ./files/usr/libexec/runtime-installer/*.sh $(1)/usr/libexec/runtime-installer/
	$(INSTALL_DATA) ./files/usr/libexec/runtime-installer/versions.conf $(1)/usr/libexec/runtime-installer/
	$(INSTALL_DATA) ./files/usr/libexec/runtime-installer/lib/libgcc_s.so.1.x86_64 $(1)/usr/libexec/runtime-installer/lib/
	$(INSTALL_DATA) ./files/usr/lib/lua/luci/controller/runtime_installer.lua $(1)/usr/lib/lua/luci/controller/
	$(INSTALL_DATA) ./files/usr/lib/lua/luci/view/runtime-installer/fallback.htm $(1)/usr/lib/lua/luci/view/runtime-installer/
	$(INSTALL_DATA) ./files/usr/share/luci/menu.d/luci-app-runtime-installer.json $(1)/usr/share/luci/menu.d/
	$(INSTALL_DATA) ./files/usr/share/rpcd/acl.d/luci-app-runtime-installer.json $(1)/usr/share/rpcd/acl.d/
	$(INSTALL_DATA) ./files/www/luci-static/resources/view/runtime-installer/main.js $(1)/www/luci-static/resources/view/runtime-installer/
	$(INSTALL_CONF) ./files/etc/config/runtime_installer $(1)/etc/config/runtime_installer
	$(INSTALL_DATA) ./files/www/luci-static/resources/app-icons/runtime-installer.png $(1)/www/luci-static/resources/app-icons/
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/assets/unzip-$(ASSET_ARCH) $(1)/usr/libexec/runtime-installer/assets/
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/assets/glibc-$(ASSET_ARCH).tar.gz $(1)/usr/libexec/runtime-installer/assets/
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/assets/luajit-$(ASSET_ARCH).tar.gz $(1)/usr/libexec/runtime-installer/assets/
endef

define Package/luci-app-runtime-installer/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT:-}" ] && exit 0
# 旧版叫 runtime-env：迁移已设的路径/组件，并清掉旧菜单与 meta，避免服务里出现两项
if [ -f /etc/config/runtime_env ]; then
	uci -q get runtime_installer.@runtime_installer[0] >/dev/null 2>&1 || \
		uci -q add runtime_installer runtime_installer >/dev/null 2>&1
	for o in path target comps mode; do
		v=$$(uci -q get runtime_env.@runtime_env[0].$$o)
		[ -n "$$v" ] && uci -q set runtime_installer.@runtime_installer[0].$$o="$$v"
	done
	uci -q commit runtime_installer >/dev/null 2>&1
fi
rm -f /usr/share/luci/menu.d/luci-app-runtime-env.json \
	/usr/share/rpcd/acl.d/luci-app-runtime-env.json \
	/usr/lib/lua/luci/controller/runtime_env.lua \
	/lib/apk/meta/runtime-env.json /usr/lib/opkg/meta/runtime-env.json 2>/dev/null
rm -rf /usr/libexec/runtime-env /www/luci-static/resources/view/runtime-env 2>/dev/null
# ACL 与菜单变化后必须让 rpcd 重新加载，否则前端 fs.exec 会被拒绝
/etc/init.d/rpcd reload >/dev/null 2>&1 || /etc/init.d/rpcd restart >/dev/null 2>&1 || true
rm -rf /tmp/luci-indexcache /tmp/luci-indexcache.* >/dev/null 2>&1
rm -rf /tmp/luci-modulecache >/dev/null 2>&1
exit 0
endef

define Package/luci-app-runtime-installer/postrm
#!/bin/sh
[ -n "$${IPKG_INSTROOT:-}" ] && exit 0
/etc/init.d/rpcd reload >/dev/null 2>&1 || true
rm -rf /tmp/luci-indexcache /tmp/luci-indexcache.* >/dev/null 2>&1
rm -rf /tmp/luci-modulecache >/dev/null 2>&1
# 运行时本体放在数据盘（默认 <盘>/dev-env），卸载插件不删，避免误删用户环境
exit 0
endef

$(eval $(call BuildPackage,luci-app-runtime-installer))
