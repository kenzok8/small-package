#
# Copyright (C) 2008-2024 OpenWrt.org
#
# This is free software, licensed under the GNU General Public License v2.
# See /LICENSE for more information.
#

include $(TOPDIR)/rules.mk

PKG_NAME:=netdata
PKG_VERSION:=2.13.0
PKG_RELEASE:=1

PKG_MAINTAINER:=Josef Schlehofer <pepe.schlehofer@gmail.com>, Daniel Engberg <daniel.engberg.lists@pyret.net>
PKG_LICENSE:=GPL-3.0-or-later
PKG_LICENSE_FILES:=COPYING
PKG_CPE_ID:=cpe:/a:netdata:netdata

PKG_SOURCE:=$(PKG_NAME)-v$(PKG_VERSION).tar.gz
PKG_SOURCE_URL:=https://github.com/netdata/netdata/releases/download/v$(PKG_VERSION)
PKG_HASH:=skip
PKG_BUILD_DIR=$(BUILD_DIR)/$(PKG_NAME)-v$(PKG_VERSION)

PKG_INSTALL:=1
PKG_BUILD_PARALLEL:=1
PKG_BUILD_FLAGS:=no-mips16 gc-sections lto

PKG_CONFIG_DEPENDS:= \
	CONFIG_NETDATA_HEADLESS \
	CONFIG_NETDATA_DBENGINE \
	CONFIG_NETDATA_PYTHON \
	CONFIG_NETDATA_CHARTS

PKG_BUILD_DEPENDS:=protobuf/host

include $(INCLUDE_DIR)/package.mk
include $(INCLUDE_DIR)/cmake.mk
include $(INCLUDE_DIR)/nls.mk

define Package/netdata
  SECTION:=admin
  CATEGORY:=Administration
  DEPENDS:=+zlib +libuuid +libuv +libmnl +liblz4 +libjson-c +libyaml +libopenssl +libcurl +protobuf +libzstd \
	$(if $(CONFIG_NETDATA_PYTHON),+python3-light +python3-yaml +python3-urllib3)
  TITLE:=Real-time performance monitoring tool
  URL:=https://www.netdata.cloud/
  PROVIDES:=netdata-ssl
  MENUCONFIG:=1
endef

define Package/netdata/description
  netdata is a highly optimized Linux daemon providing real-time performance
  monitoring for Linux systems, applications and network devices over the web.
endef

define Package/netdata/config
  if PACKAGE_netdata
	config NETDATA_HEADLESS
		bool "Build headless agent without local web dashboard"
		default n
		help
		  Exclude the local /usr/share/netdata/web UI (~10+ MB compressed)
		  for nodes monitored exclusively via Netdata Cloud, parent streaming,
		  or Prometheus/Grafana scraping.

	config NETDATA_DBENGINE
		bool "Enable multi-tier disk database engine (dbengine)"
		default n
		help
		  Compile the rrdengine disk storage backend. Disabled by default
		  to shrink the daemon binary and avoid high tmpfs usage on routers.

	config NETDATA_PYTHON
		bool "Include python.d collector plugins"
		default n
		help
		  Install python.d.plugin and Python collector modules.

	config NETDATA_CHARTS
		bool "Include charts.d shell collector plugins"
		default n
		help
		  Install charts.d.plugin and shell collector scripts.
  endif
endef

TARGET_LDFLAGS += -L$(STAGING_DIR)/usr/lib
TARGET_CFLAGS += $(FPIC)
TARGET_CXXFLAGS += $(FPIC) -fvisibility-inlines-hidden

CMAKE_OPTIONS += \
	-DCMAKE_INSTALL_PREFIX="/" \
	-DCMAKE_CROSSCOMPILING=True \
	-DCMAKE_C_FLAGS_RELEASE="-DNDEBUG" \
	-DCMAKE_CXX_FLAGS_RELEASE="-DNDEBUG" \
	-DProtobuf_PROTOC_EXECUTABLE=$(STAGING_DIR_HOSTPKG)/bin/protoc \
	-DNETDATA_PACKAGE_KIND=bundle \
	-DDEFAULT_FEATURE_STATE=Off \
	-DUSE_LTO=Off \
	-DUSE_MOLD=Off \
	-DENABLE_ALARM_NOTIFY_GO=Off \
	-DENABLE_CGROUPS_LOOKUP_SERVER=Off \
	-DENABLE_DASHBOARD=$(if $(CONFIG_NETDATA_HEADLESS),Off,On) \
	-DENABLE_DBENGINE=$(if $(CONFIG_NETDATA_DBENGINE),On,Off) \
	-DENABLE_EXPORTER_PROMETHEUS_REMOTE_WRITE=Off \
	-DENABLE_EXPORTER_MONGODB=Off \
	-DENABLE_LIBBACKTRACE=Off \
	-DENABLE_LIBUNWIND=Off \
	-DENABLE_ML=Off \
	-DENABLE_NETDATA_JOURNAL_FILE_READER=Off \
	-DENABLE_SENTRY=Off \
	-DENABLE_PLUGIN_OTEL=Off \
	-DENABLE_PLUGIN_NETFLOW=Off \
	-DENABLE_PLUGIN_GO=Off \
	-DENABLE_PLUGIN_IBM=Off \
	-DENABLE_PLUGIN_IPMI=Off \
	-DENABLE_PLUGIN_DEM=Off \
	-DENABLE_PLUGIN_SCRIPTS=Off \
	-DENABLE_PLUGIN_STATSD=Off \
	-DENABLE_PLUGIN_APPS=Off \
	-DENABLE_PLUGIN_CGROUP_NETWORK=Off \
	-DENABLE_PLUGIN_CHARTS=$(if $(CONFIG_NETDATA_CHARTS),On,Off) \
	-DENABLE_PLUGIN_CUPS=Off \
	-DENABLE_PLUGIN_DEBUGFS=Off \
	-DENABLE_PLUGIN_EBPF=Off \
	-DENABLE_PLUGIN_FREEIPMI=Off \
	-DENABLE_PLUGIN_LOCAL_LISTENERS=Off \
	-DENABLE_PLUGIN_NFACCT=Off \
	-DENABLE_PLUGIN_PERF=Off \
	-DENABLE_PLUGIN_PYTHON=$(if $(CONFIG_NETDATA_PYTHON),On,Off) \
	-DENABLE_PLUGIN_SLABINFO=Off \
	-DENABLE_PLUGIN_SYSTEMD_JOURNAL=Off \
	-DENABLE_PLUGIN_SYSTEMD_UNITS=Off \
	-DENABLE_PLUGIN_XENSTAT=Off \
	-DENABLE_PLUGIN_NETWORK_VIEWER=Off \
	-DSQLITE_USE_GIT=On \
	-DENABLE_WEBRTC=Off

define Package/netdata/conffiles
/etc/config/netdata
/etc/netdata/
endef

ifndef CONFIG_NETDATA_HEADLESS
define Download/netdata-dashboard
  URL:=https://app.netdata.cloud
  URL_FILE:=agent.tar.gz
  FILE:=netdata-dashboard-agent.tar.gz
  HASH:=skip
endef
endif

define Build/Prepare
	$(call Build/Prepare/Default)
ifndef CONFIG_NETDATA_HEADLESS
	$(CP) $(DL_DIR)/netdata-dashboard-agent.tar.gz $(PKG_BUILD_DIR)/dashboard.tar.gz
endif
endef

define Package/netdata/install
	# netdata binary
	$(INSTALL_DIR) $(1)/usr/sbin
	$(INSTALL_BIN) $(PKG_INSTALL_DIR)/usr/sbin/netdata $(1)/usr/sbin

	# netdata stock configs (prune disabled plugins & enterprise-only alert rules)
	$(INSTALL_DIR) $(1)/usr/lib/netdata/conf.d
	$(CP) $(PKG_INSTALL_DIR)/usr/lib/netdata/conf.d/* $(1)/usr/lib/netdata/conf.d/
	rm -rf \
		$(1)/usr/lib/netdata/conf.d/apps_groups.conf \
		$(1)/usr/lib/netdata/conf.d/ebpf.d* \
		$(1)/usr/lib/netdata/conf.d/go.d* \
		$(1)/usr/lib/netdata/conf.d/log2journal.d \
		$(1)/usr/lib/netdata/conf.d/logsmanagement.d \
		$(1)/usr/lib/netdata/conf.d/otel* \
		$(1)/usr/lib/netdata/conf.d/statsd.d \
		$(1)/usr/lib/netdata/conf.d/vnodes \
		$(1)/usr/lib/netdata/conf.d/*.sample
	if [ -d "$(1)/usr/lib/netdata/conf.d/health.d" ]; then \
		find "$(1)/usr/lib/netdata/conf.d/health.d" -type f \
			! -name 'btrfs.conf' \
			! -name 'cpu.conf' \
			! -name 'disks.conf' \
			! -name 'entropy.conf' \
			! -name 'ipc.conf' \
			! -name 'load.conf' \
			! -name 'mdstat.conf' \
			! -name 'memory.conf' \
			! -name 'net.conf' \
			! -name 'netfilter.conf' \
			! -name 'oomkill.conf' \
			! -name 'ping.conf' \
			! -name 'processes.conf' \
			! -name 'qos.conf' \
			! -name 'ram.conf' \
			! -name 'softnet.conf' \
			! -name 'swap.conf' \
			! -name 'synchronization.conf' \
			! -name 'tcp_*.conf' \
			! -name 'timex.conf' \
			! -name 'udp_*.conf' \
			! -name 'zfs.conf' \
			-delete; \
	fi
ifndef CONFIG_NETDATA_CHARTS
	rm -rf $(1)/usr/lib/netdata/conf.d/charts.d*
endif
ifndef CONFIG_NETDATA_PYTHON
	rm -rf $(1)/usr/lib/netdata/conf.d/python.d*
endif

	# netdata plugins (strip unused binaries & non-OpenWrt helper scripts)
	$(INSTALL_DIR) $(1)/usr/libexec/netdata/plugins.d
	$(CP) $(PKG_INSTALL_DIR)/usr/libexec/netdata/plugins.d/* $(1)/usr/libexec/netdata/plugins.d/
	rm -rf \
		$(1)/usr/libexec/netdata/plugins.d/anonymous-statistics.sh \
		$(1)/usr/libexec/netdata/plugins.d/cgroup-* \
		$(1)/usr/libexec/netdata/plugins.d/get-kubernetes-labels.sh \
		$(1)/usr/libexec/netdata/plugins.d/ioping* \
		$(1)/usr/libexec/netdata/plugins.d/local-listeners \
		$(1)/usr/libexec/netdata/plugins.d/ndsudo \
		$(1)/usr/libexec/netdata/plugins.d/perf.plugin \
		$(1)/usr/libexec/netdata/plugins.d/slabinfo.plugin \
		$(1)/usr/libexec/netdata/plugins.d/system-info.sh
ifdef CONFIG_NETDATA_CHARTS
	if [ -d "$(PKG_INSTALL_DIR)/usr/libexec/netdata/charts.d" ]; then \
		$(CP) $(PKG_INSTALL_DIR)/usr/libexec/netdata/charts.d $(1)/usr/libexec/netdata/; \
	fi
else
	rm -rf \
		$(1)/usr/libexec/netdata/plugins.d/charts.d* \
		$(1)/usr/libexec/netdata/plugins.d/loopsleepms.sh.inc
endif
ifdef CONFIG_NETDATA_PYTHON
	if [ -d "$(PKG_INSTALL_DIR)/usr/libexec/netdata/python.d" ]; then \
		$(CP) $(PKG_INSTALL_DIR)/usr/libexec/netdata/python.d $(1)/usr/libexec/netdata/; \
		rm -rf \
			$(1)/usr/libexec/netdata/python.d/python_modules/pyyaml2 \
			$(1)/usr/libexec/netdata/python.d/python_modules/pyyaml3 \
			$(1)/usr/libexec/netdata/python.d/python_modules/urllib3; \
	fi
else
	rm -rf $(1)/usr/libexec/netdata/plugins.d/python.d*
endif

	# netdata configuration (keep /etc/netdata minimal for sysupgrade backups)
	$(INSTALL_DIR) $(1)/etc/netdata
	$(INSTALL_DATA) ./files/netdata.conf $(1)/etc/netdata/netdata.conf
ifdef CONFIG_NETDATA_DBENGINE
	$(SED) 's/^\([[:space:]]*\)mode = alloc/\1mode = dbengine/' $(1)/etc/netdata/netdata.conf
endif
	touch $(1)/etc/netdata/.opt-out-from-anonymous-statistics

ifndef CONFIG_NETDATA_HEADLESS
	# netdata web UI (keep v3 SPA, splash.css & SVG icons; strip swagger, promo images, OS logos, maps & licenses)
	$(INSTALL_DIR) $(1)/usr/share/netdata/web
	$(CP) $(PKG_INSTALL_DIR)/usr/share/netdata/web/* $(1)/usr/share/netdata/web/
	rm -rf \
		$(1)/usr/share/netdata/web/v0 \
		$(1)/usr/share/netdata/web/v1 \
		$(1)/usr/share/netdata/web/v2 \
		$(1)/usr/share/netdata/web/old \
		$(1)/usr/share/netdata/web/demo*.html \
		$(1)/usr/share/netdata/web/infographic.html \
		$(1)/usr/share/netdata/web/netdata-swagger.* \
		$(1)/usr/share/netdata/web/robots.txt \
		$(1)/usr/share/netdata/web/sitemap.xml \
		$(1)/usr/share/netdata/web/.well-known
	if [ -d "$(1)/usr/share/netdata/web/v3" ]; then \
		$(CP) $(1)/usr/share/netdata/web/v3/* $(1)/usr/share/netdata/web/; \
		rm -rf $(1)/usr/share/netdata/web/v3; \
	fi
	rm -rf \
		$(1)/usr/share/netdata/web/static/.well-known \
		$(1)/usr/share/netdata/web/static/email \
		$(1)/usr/share/netdata/web/static/img/logos/os \
		$(1)/usr/share/netdata/web/static/img/logos/services \
		$(1)/usr/share/netdata/web/static/img/onboarding \
		$(1)/usr/share/netdata/web/static/img/referral \
		$(1)/usr/share/netdata/web/static/site/pages
	find "$(1)/usr/share/netdata/web" -type f \( \
		-name '*.map' -o \
		-name '*.LICENSE.txt' -o \
		-name '*LICENSES*' -o \
		-name '*.md' \
	\) -delete
	if [ -d "$(1)/usr/share/netdata/web/static" ]; then \
		find "$(1)/usr/share/netdata/web/static" -type f \( \
			-name '*.png' -o \
			-name '*.gif' -o \
			-name '*.jpg' -o \
			-name '*.jpeg' -o \
			-name '*.webp' \
		\) -delete; \
	fi
endif

	$(INSTALL_DIR) $(1)/etc/init.d
	$(INSTALL_BIN) ./files/netdata.init $(1)/etc/init.d/netdata
	$(INSTALL_DIR) $(1)/etc/config
	$(INSTALL_CONF) ./files/netdata.config $(1)/etc/config/netdata
	$(INSTALL_DIR) $(1)/etc/nginx/conf.d
	$(INSTALL_DATA) ./files/netdata.locations $(1)/etc/nginx/conf.d/netdata.locations
	$(INSTALL_DATA) ./files/netdata.htpasswd $(1)/etc/nginx/conf.d/netdata.htpasswd
endef

ifndef CONFIG_NETDATA_HEADLESS
$(eval $(call Download,netdata-dashboard))
endif
$(eval $(call BuildPackage,netdata))
