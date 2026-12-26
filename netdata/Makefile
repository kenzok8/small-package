#
# Copyright (C) 2008-2026 OpenWrt.org
#
# This is free software, licensed under the GNU General Public License v2.
# See /LICENSE for more information.
#

include $(TOPDIR)/rules.mk

PKG_NAME:=netdata
PKG_VERSION:=2.13.1
PKG_RELEASE:=2

PKG_MAINTAINER:=Josef Schlehofer <pepe.schlehofer@gmail.com>, Daniel Engberg <daniel.engberg.lists@pyret.net>
PKG_LICENSE:=GPL-3.0-or-later
PKG_LICENSE_FILES:=COPYING
PKG_CPE_ID:=cpe:/a:netdata:netdata

PKG_SOURCE:=$(PKG_NAME)-v$(PKG_VERSION).tar.gz
PKG_SOURCE_URL:=https://github.com/netdata/netdata/releases/download/v$(PKG_VERSION)
PKG_HASH:=510db7699c76c44f3d4bcebec854d5a29ecdc3cf3bfadfe78e27ee7ea87f8491
PKG_BUILD_DIR=$(BUILD_DIR)/$(PKG_NAME)-v$(PKG_VERSION)

SQLITE_VERSION_YEAR:=2026
SQLITE_VERSION_NUMBER:=3530400
SQLITE_SOURCE:=sqlite-src-$(SQLITE_VERSION_NUMBER).zip
SQLITE_HASH:=d18fa15aec74d8c17e1463f861095adc01b5ad190256acb4f91d22f0368d232b

PKG_INSTALL:=1
PKG_BUILD_PARALLEL:=1
PKG_BUILD_FLAGS:=no-mips16 gc-sections lto

PKG_CONFIG_DEPENDS:= \
	CONFIG_NETDATA_HEADLESS \
	CONFIG_NETDATA_ACLK \
	CONFIG_NETDATA_MCP \
	CONFIG_NETDATA_DBENGINE \
	CONFIG_NETDATA_PYTHON \
	CONFIG_NETDATA_CHARTS

PKG_BUILD_DEPENDS:=$(if $(CONFIG_NETDATA_ACLK),protobuf/host)

include $(INCLUDE_DIR)/package.mk
include $(INCLUDE_DIR)/cmake.mk
include $(INCLUDE_DIR)/nls.mk

define Package/netdata
  SECTION:=admin
  CATEGORY:=Administration
  DEPENDS:=+zlib +libuuid +libuv +liblz4 +libjson-c +libopenssl \
	$(if $(CONFIG_NETDATA_ACLK),+libcurl +protobuf +libstdcpp) \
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
		  Exclude the local /usr/share/netdata/web UI for nodes monitored
		  exclusively via parent streaming or Prometheus/Grafana scraping.

	config NETDATA_ACLK
		bool "Enable Netdata Cloud link (ACLK, Protobuf & libcurl)"
		default n
		help
		  Compile Netdata Cloud Agent-Cloud Link (MQTT-over-WebSockets +
		  Protobuf schemas + libcurl claiming). Disabled by default to shrink
		  the daemon binary and drop protobuf/libstdcpp/libcurl dependencies.

	config NETDATA_MCP
		bool "Enable embedded AI Model Context Protocol (MCP) server"
		default n
		help
		  Compile the embedded /mcp JSON-RPC/SSE/WebSocket server and tool
		  schemas (~560 KB). Disabled by default on embedded routers.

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

define Download/netdata-sqlite
  URL:=https://www.sqlite.org/$(SQLITE_VERSION_YEAR)
  FILE:=$(SQLITE_SOURCE)
  HASH:=$(SQLITE_HASH)
endef
$(eval $(call Download,netdata-sqlite))

ifndef CONFIG_NETDATA_HEADLESS
define Download/netdata-dashboard
  URL:=https://app.netdata.cloud
  URL_FILE:=agent.tar.gz
  FILE:=netdata-dashboard-agent.tar.gz
  HASH:=skip
endef
$(eval $(call Download,netdata-dashboard))
endif

define Build/Prepare
	$(call Build/Prepare/Default)
	unzip -q -o $(DL_DIR)/$(SQLITE_SOURCE) -d $(PKG_BUILD_DIR)/
endef

TARGET_CFLAGS += -ffunction-sections -fdata-sections -fvisibility=hidden
TARGET_CXXFLAGS += -ffunction-sections -fdata-sections -fvisibility=hidden -fvisibility-inlines-hidden
TARGET_LDFLAGS += -L$(STAGING_DIR)/usr/lib -Wl,--gc-sections -Wl,--as-needed

CMAKE_OPTIONS += \
	-DCMAKE_INSTALL_PREFIX="/" \
	-DCMAKE_CROSSCOMPILING=True \
	-DCMAKE_C_FLAGS_RELEASE="-DNDEBUG" \
	-DCMAKE_CXX_FLAGS_RELEASE="-DNDEBUG" \
	$(if $(CONFIG_NETDATA_ACLK),-DProtobuf_PROTOC_EXECUTABLE=$(STAGING_DIR_HOSTPKG)/bin/protoc) \
	-DNETDATA_SQLITE_SOURCE_DIR="$(PKG_BUILD_DIR)/sqlite-src-$(SQLITE_VERSION_NUMBER)" \
	-DNETDATA_PACKAGE_KIND=bundle \
	-DDEFAULT_FEATURE_STATE=Off \
	-DDISABLE_HARDENING=On \
	-DUSE_LTO=Off \
	-DUSE_MOLD=Off \
	-DENABLE_ACLK=$(if $(CONFIG_NETDATA_ACLK),On,Off) \
	-DENABLE_MCP=$(if $(CONFIG_NETDATA_MCP),On,Off) \
	-DENABLE_UNITTESTS=Off \
	-DENABLE_PLUGIN_PROFILE=Off \
	-DENABLE_CLI_TOOLS=Off \
	-DENABLE_YAML=Off \
	-DENABLE_ZSTD=Off \
	-DENABLE_BROTLI=Off \
	-DENABLE_SYSTEMD=Off \
	-DENABLE_ALARM_NOTIFY_GO=Off \
	-DENABLE_CGROUPS_LOOKUP_SERVER=Off \
	-DENABLE_DASHBOARD=$(if $(CONFIG_NETDATA_HEADLESS),Off,On) \
	$(if $(CONFIG_NETDATA_HEADLESS),,-DDASHBOARD_URL="file://$(DL_DIR)/netdata-dashboard-agent.tar.gz") \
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
	-DENABLE_WEBRTC=Off

define Package/netdata/conffiles
/etc/config/netdata
/etc/netdata/
endef

define Package/netdata/install
	# netdata binary & required stock data directory (prevents headless startup abort)
	$(INSTALL_DIR) $(1)/usr/sbin $(1)/usr/share/netdata/web
	$(INSTALL_BIN) $(PKG_INSTALL_DIR)/usr/sbin/netdata $(1)/usr/sbin

	# netdata stock configs (prune disabled plugins, unused schemas & enterprise alert rules)
	$(INSTALL_DIR) $(1)/usr/lib/netdata/conf.d
	$(CP) $(PKG_INSTALL_DIR)/usr/lib/netdata/conf.d/* $(1)/usr/lib/netdata/conf.d/
	rm -rf \
		$(1)/usr/lib/netdata/conf.d/apps_groups.conf \
		$(1)/usr/lib/netdata/conf.d/ebpf.d* \
		$(1)/usr/lib/netdata/conf.d/go.d* \
		$(1)/usr/lib/netdata/conf.d/health_alarm_notify.conf \
		$(1)/usr/lib/netdata/conf.d/health_email_recipients.conf \
		$(1)/usr/lib/netdata/conf.d/ioping.conf \
		$(1)/usr/lib/netdata/conf.d/log2journal.d \
		$(1)/usr/lib/netdata/conf.d/logsmanagement.d \
		$(1)/usr/lib/netdata/conf.d/netdata.conf \
		$(1)/usr/lib/netdata/conf.d/netdata-updater.conf \
		$(1)/usr/lib/netdata/conf.d/otel* \
		$(1)/usr/lib/netdata/conf.d/schema.d/systemd-journal* \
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
		$(1)/usr/libexec/netdata/plugins.d/alarm-notify.sh \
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
ifdef CONFIG_NETDATA_ACLK
	if [ -f "$(PKG_INSTALL_DIR)/usr/sbin/netdata-claim.sh" ]; then \
		$(INSTALL_BIN) $(PKG_INSTALL_DIR)/usr/sbin/netdata-claim.sh $(1)/usr/sbin/; \
	fi
endif

	# netdata configuration (keep /etc/netdata minimal for sysupgrade backups)
	$(INSTALL_DIR) $(1)/etc/netdata
	$(INSTALL_DATA) ./files/netdata.conf $(1)/etc/netdata/netdata.conf
ifdef CONFIG_NETDATA_DBENGINE
	$(SED) 's/^\([[:space:]]*\)mode = alloc/\1mode = dbengine/' $(1)/etc/netdata/netdata.conf
endif
	touch $(1)/etc/netdata/.opt-out-from-anonymous-statistics

ifndef CONFIG_NETDATA_HEADLESS
	# netdata web UI: prune Cloud/NetFlow/RUM/docs assets, stub lazy chunks, and pre-compress to .gz
	$(INSTALL_DIR) $(1)/usr/share/netdata/web
	$(CP) $(PKG_INSTALL_DIR)/usr/share/netdata/web/* $(1)/usr/share/netdata/web/
	$(SHELL) ./files/slim-web.sh "$(1)/usr/share/netdata/web"
endif

	$(INSTALL_DIR) $(1)/etc/init.d
	$(INSTALL_BIN) ./files/netdata.init $(1)/etc/init.d/netdata
	$(INSTALL_DIR) $(1)/etc/config
	$(INSTALL_CONF) ./files/netdata.config $(1)/etc/config/netdata
	$(INSTALL_DIR) $(1)/etc/nginx/conf.d
	$(INSTALL_DATA) ./files/netdata.locations $(1)/etc/nginx/conf.d/netdata.locations
	$(INSTALL_DATA) ./files/netdata.htpasswd $(1)/etc/nginx/conf.d/netdata.htpasswd
endef

$(eval $(call BuildPackage,netdata))
