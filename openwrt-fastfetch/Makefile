# SPDX-License-Identifier: MIT
#
# Copyright (C) 2025 Anya Lin <hukk1996@gmail.com>

include $(TOPDIR)/rules.mk

PKG_NAME:=fastfetch
PKG_VERSION:=2.74.0
PKG_RELEASE:=1

PKG_SOURCE:=$(PKG_NAME)-$(PKG_VERSION).tar.gz
PKG_SOURCE_URL:=https://codeload.github.com/fastfetch-cli/fastfetch/tar.gz/$(PKG_VERSION)?
PKG_HASH:=a76d0c15d394115c313d00bc42a3ff4bb30dd3a8752230e348fd8b276c4263a0

PKG_MAINTAINER:=Anya Lin <hukk1996@gmail.com>
PKG_LICENSE:=MIT
PKG_LICENSE_FILES:=LICENSE

PKG_BUILD_PARALLEL:=1
PKG_BUILD_FLAGS:=no-mips16

include $(INCLUDE_DIR)/package.mk
include $(INCLUDE_DIR)/cmake.mk

# Keep the graphics and multimedia integrations used by the official OpenWrt video feed.
# CMAKE_OPTIONS += -DENABLE_VULKAN=OFF # 保留 Vulkan：video feed 提供 Vulkan Loader、工具及相关应用
# CMAKE_OPTIONS += -DENABLE_WAYLAND=OFF # 保留 Wayland：video feed 提供 Wayland、Weston、wlroots 和 Cage
# CMAKE_OPTIONS += -DENABLE_DRM=OFF # 保留 DRM：Weston/wlroots 使用 DRM/KMS，Mesa 提供 GBM
# CMAKE_OPTIONS += -DENABLE_VADRM=OFF # 保留 VA-API DRM：video feed 提供 libva 和 Intel Media Driver
# CMAKE_OPTIONS += -DENABLE_EGL=OFF # 保留 EGL：video feed 的 Mesa、OpenGL ES 和 Qt EGLFS 需要图形接口
# CMAKE_OPTIONS += -DENABLE_OPENCL=OFF # 保留 OpenCL：video feed 提供 OpenCL Headers 和 ICD Loader
# CMAKE_OPTIONS += -DENABLE_GIO=OFF # 保留 GIO：GTK 依赖 GLib/GIO，可用于读取 GSettings
# CMAKE_OPTIONS += -DENABLE_DBUS=OFF # 保留 D-Bus：兼容蓝牙、MPRIS 媒体信息及桌面服务集成

# Disable optional features that are not used by the OpenWrt video stack.
CMAKE_OPTIONS += -DBUILD_FLASHFETCH=OFF # 不额外构建精简版 flashfetch
CMAKE_OPTIONS += -DENABLE_IMAGE_LOGO=OFF # 关闭图像 Logo、ImageMagick、Chafa 和 Sixel 支持
CMAKE_OPTIONS += -DENABLE_LUA=OFF # 关闭 Lua 格式化脚本支持
CMAKE_OPTIONS += -DENABLE_DCONF=OFF # 关闭 GNOME dconf 配置读取支持
CMAKE_OPTIONS += -DENABLE_EET=OFF # 关闭 Enlightenment EET 配置读取支持
CMAKE_OPTIONS += -DENABLE_SQLITE3=OFF # 关闭 SQLite 查询支持，OpenWrt 保留的模块不需要它
CMAKE_OPTIONS += -DENABLE_RPM=OFF # 关闭 RPM 库集成，OpenWrt 不使用 RPM
CMAKE_OPTIONS += -DENABLE_VAX11=OFF # 关闭 VA-API X11 后端，官方 video feed 不构建 X11 环境
CMAKE_OPTIONS += -DENABLE_VDPAU=OFF # 关闭 VDPAU，官方 video feed 不提供 VDPAU
CMAKE_OPTIONS += -DENABLE_XCB_RANDR=OFF # 关闭 XCB RandR，官方 video feed 不构建 X11/XCB 显示栈
CMAKE_OPTIONS += -DENABLE_XRANDR=OFF # 关闭 XRandR，官方 video feed 不构建 X11 显示栈
CMAKE_OPTIONS += -DENABLE_GLX=OFF # 关闭 GLX，官方 video feed 不构建 X11/GLX 环境
CMAKE_OPTIONS += -DENABLE_ZLIB=OFF # 关闭 Fastfetch 自身的 zlib 功能，图像 Logo 和 SDDM 检测已裁剪
CMAKE_OPTIONS += -DENABLE_LIBZFS=OFF # 关闭 ZFS 库集成，OpenWrt 不需要 ZFS 支持
CMAKE_OPTIONS += -DENABLE_LTO=ON # 启用链接时优化，使已裁剪模块的代码从最终二进制中移除

# Remove modules unrelated to the OpenWrt system and video use cases.
CMAKE_OPTIONS += -DMODULE_DISABLE_BTRFS=ON # 关闭 Btrfs 文件系统信息模块
CMAKE_OPTIONS += -DMODULE_DISABLE_DE=ON # 关闭桌面环境信息模块，官方 video feed 不提供完整桌面环境
CMAKE_OPTIONS += -DMODULE_DISABLE_LM=ON # 关闭图形登录管理器信息模块，官方 video feed 不包含显示管理器
CMAKE_OPTIONS += -DMODULE_DISABLE_POWERADAPTER=ON # 关闭笔记本电源适配器信息模块
CMAKE_OPTIONS += -DMODULE_DISABLE_POWERPROFILE=ON # 关闭桌面/笔记本电源模式信息模块
CMAKE_OPTIONS += -DMODULE_DISABLE_WALLPAPER=ON # 关闭桌面壁纸信息模块
CMAKE_OPTIONS += -DMODULE_DISABLE_WMTHEME=ON # 关闭传统窗口管理器主题信息模块，Wayland 合成器不使用该主题机制
CMAKE_OPTIONS += -DMODULE_DISABLE_ZPOOL=ON # 关闭 ZFS 存储池信息模块

# Keep OpenWrt package managers and remove other package-manager detection code.
CMAKE_OPTIONS += -DPACKAGES_REMOVE_DISABLED=ON # 将禁用的包管理器检测代码从构建结果中移除
CMAKE_OPTIONS += -DPACKAGES_DISABLE_BREW=ON # 关闭 macOS Homebrew 包管理器检测
CMAKE_OPTIONS += -DPACKAGES_DISABLE_CHOCO=ON # 关闭 Windows Chocolatey 包管理器检测
CMAKE_OPTIONS += -DPACKAGES_DISABLE_DPKG=ON # 关闭 Debian/Ubuntu dpkg 包管理器检测
CMAKE_OPTIONS += -DPACKAGES_DISABLE_EMERGE=ON # 关闭 Gentoo emerge 包管理器检测
CMAKE_OPTIONS += -DPACKAGES_DISABLE_EOPKG=ON # 关闭 Solus eopkg 包管理器检测
CMAKE_OPTIONS += -DPACKAGES_DISABLE_FLATPAK=ON # 关闭 Flatpak 包管理器检测
CMAKE_OPTIONS += -DPACKAGES_DISABLE_NIX=ON # 关闭 Nix 包管理器检测
CMAKE_OPTIONS += -DPACKAGES_DISABLE_PACMAN=ON # 关闭 Arch Linux pacman 包管理器检测
CMAKE_OPTIONS += -DPACKAGES_DISABLE_PALUDIS=ON # 关闭 Gentoo Paludis 包管理器检测
CMAKE_OPTIONS += -DPACKAGES_DISABLE_PKG=ON # 关闭 BSD pkg 包管理器检测
CMAKE_OPTIONS += -DPACKAGES_DISABLE_PKGTOOL=ON # 关闭 Slackware pkgtool 包管理器检测
CMAKE_OPTIONS += -DPACKAGES_DISABLE_MACPORTS=ON # 关闭 macOS MacPorts 包管理器检测
CMAKE_OPTIONS += -DPACKAGES_DISABLE_RPM=ON # 关闭 RPM 包管理器检测
CMAKE_OPTIONS += -DPACKAGES_DISABLE_SCOOP=ON # 关闭 Windows Scoop 包管理器检测
CMAKE_OPTIONS += -DPACKAGES_DISABLE_SNAP=ON # 关闭 Snap 包管理器检测
CMAKE_OPTIONS += -DPACKAGES_DISABLE_WINGET=ON # 关闭 Windows WinGet 包管理器检测
CMAKE_OPTIONS += -DPACKAGES_DISABLE_XBPS=ON # 关闭 Void Linux XBPS 包管理器检测
CMAKE_OPTIONS += -DPACKAGES_DISABLE_AM=ON # 关闭 AppMan 包管理器检测
CMAKE_OPTIONS += -DPACKAGES_DISABLE_SORCERY=ON # 关闭 Source Mage Sorcery 包管理器检测
CMAKE_OPTIONS += -DPACKAGES_DISABLE_LPKG=ON # 关闭 LPKG 包管理器检测
CMAKE_OPTIONS += -DPACKAGES_DISABLE_LPKGBUILD=ON # 关闭 LPKGBUILD 包管理器检测
CMAKE_OPTIONS += -DPACKAGES_DISABLE_GUIX=ON # 关闭 GNU Guix 包管理器检测
CMAKE_OPTIONS += -DPACKAGES_DISABLE_LINGLONG=ON # 关闭 Linglong 包管理器检测
CMAKE_OPTIONS += -DPACKAGES_DISABLE_PACSTALL=ON # 关闭 Pacstall 包管理器检测
CMAKE_OPTIONS += -DPACKAGES_DISABLE_MPORT=ON # 关闭 MidnightBSD mport 包管理器检测
CMAKE_OPTIONS += -DPACKAGES_DISABLE_PKGSRC=ON # 关闭 NetBSD pkgsrc 包管理器检测
CMAKE_OPTIONS += -DPACKAGES_DISABLE_HPKG=ON # 关闭 Haiku hpkg 包管理器检测
CMAKE_OPTIONS += -DPACKAGES_DISABLE_PISI=ON # 关闭 Pisi 包管理器检测
CMAKE_OPTIONS += -DPACKAGES_DISABLE_SOAR=ON # 关闭 Soar 包管理器检测
CMAKE_OPTIONS += -DPACKAGES_DISABLE_KISS=ON # 关闭 KISS 包管理器检测
CMAKE_OPTIONS += -DPACKAGES_DISABLE_MOSS=ON # 关闭 MOSS 包管理器检测
CMAKE_OPTIONS += -DPACKAGES_DISABLE_APPIMAGE=ON # 关闭 AppImage 包检测
CMAKE_OPTIONS += -DPACKAGES_DISABLE_CARDS=ON # 关闭 CARDS 包管理器检测
CMAKE_OPTIONS += -DPACKAGES_DISABLE_PORG=ON # 关闭 Porg 包管理器检测
CMAKE_OPTIONS += -DPACKAGES_DISABLE_INSTALLRELEASE=ON # 关闭 InstallRelease 包管理器检测
CMAKE_OPTIONS += -DPACKAGES_DISABLE_CRUX=ON # 关闭 CRUX 包管理器检测
CMAKE_OPTIONS += -DPACKAGES_DISABLE_RUM=ON # 关闭 RUM 包管理器检测
CMAKE_OPTIONS += -DPACKAGES_DISABLE_TCE=ON # 关闭 Tiny Core TCE 包管理器检测
# APK 和 OPKG 检测保持启用，兼容使用 apk 的新版本及使用 opkg 的旧版本 OpenWrt。

define Package/fastfetch
  SECTION:=utils
  CATEGORY:=Utilities
  TITLE:=Fetch and display system information
  URL:=https://github.com/fastfetch-cli/fastfetch
  DEPENDS+=
endef

define Package/fastfetch/description
  Fastfetch is a neofetch-like tool for fetching
  system information and displaying it prettily.
endef

define Package/fastfetch/install
	$(INSTALL_DIR) $(1)/usr/bin
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/fastfetch $(1)/usr/bin/
endef

$(eval $(call BuildPackage,fastfetch))
