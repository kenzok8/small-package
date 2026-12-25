'use strict';
'require view';
'require form';
'require uci';
'require ui';
'require rpc';
'require poll';

var callStatus = rpc.declare({
	object: 'luci.portalbitrate',
	method: 'status',
	expect: {}
});

var callIfaces = rpc.declare({
	object: 'luci.portalbitrate',
	method: 'ifaces',
	expect: { ifaces: [] }
});

var callDiag = rpc.declare({
	object: 'luci.portalbitrate',
	method: 'diag',
	expect: {}
});

var callAction = rpc.declare({
	object: 'luci.portalbitrate',
	method: 'action',
	params: ['op', 'mode', 'keep_running'],
	expect: {}
});

var callDiagStatic = rpc.declare({
	object: 'luci.portalbitrate',
	method: 'diag_static',
	expect: {}
});

var callDiagPoll = rpc.declare({
	object: 'luci.portalbitrate',
	method: 'diag_poll',
	expect: {}
});

var callNfqueueInstallStatus = rpc.declare({
	object: 'luci.portalbitrate',
	method: 'nfqueue_install_status',
	expect: {}
});

function parseBgLuminance(el) {
	if (!el || !window.getComputedStyle)
		return null;
	var bg = window.getComputedStyle(el).backgroundColor;
	if (!bg)
		return null;
	var m = bg.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)$/i);
	if (!m)
		return null;
	var alpha = (m[4] !== undefined) ? parseFloat(m[4]) : 1;
	if (isNaN(alpha) || alpha < 0.05)
		return null;
	var r = parseFloat(m[1]);
	var g = parseFloat(m[2]);
	var b = parseFloat(m[3]);
	return 0.299 * r + 0.587 * g + 0.114 * b;
}

function isDarkTheme(cardNode) {
	var roots = [document.documentElement, document.body];
	for (var r = 0; r < roots.length; r++) {
		var node = roots[r];
		if (!node || !node.getAttribute)
			continue;
		var dm = node.getAttribute('data-darkmode');
		if (dm === 'true')
			return true;
		if (dm === 'false')
			return false;
		var dt = node.getAttribute('data-theme');
		if (dt === 'dark')
			return true;
		if (dt === 'light')
			return false;
	}
	var candidates = [
		cardNode,
		document.querySelector('.cbi-section'),
		document.querySelector('.cbi-section-node'),
		document.querySelector('#maincontent'),
		document.querySelector('.main-right'),
		document.body,
		document.documentElement
	];
	for (var i = 0; i < candidates.length; i++) {
		var lum = parseBgLuminance(candidates[i]);
		if (lum !== null)
			return lum < 128;
	}
	return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
}

var I18N = {
	zh: {
		title: 'PS Portal 串流码率增强',
		subtitle: '在路由器握手瞬间解锁 PS Portal 局域网串流码率上限（65 / 100 / 200 Mbps），无需修改 PS5 或 PS Portal。',
		runtime_status: '运行状态',
		checking: '检测中...',
		stopped: '已停止',
		error: '异常',
		boosting_active: '码率增强中',
		auto_standby: '自动待命中',
		running: '运行中',
		mode: '模式',
		bitrate: '码率',
		guard: '护栏',
		start_service: '启动服务',
		restart_service: '重启服务',
		stop_service: '停止服务',
		export_diag: '导出诊断报告',
		clear_log: '清空日志',
		clear_log_ok: '已清空引擎日志。',
		engine_log: '引擎日志（最近 80 行）',
		no_log: '（暂无引擎日志）',
		warn_offload: '检测到硬件或软件转发加速（%s）。若高码率握手不生效，可能是快转绕过抓包，建议关闭 Flow Offloading 或切换兼容模式。',
		warn_bridge_nf: '检测到 bridge-nf-call-iptables=1，网桥二层包可能进入防火墙转发链。',
		settings_title: '引擎配置',
		lang_label: '界面语言',
		lang_desc: '切换插件界面显示语言（保存并应用后立即生效）',
		enable_label: '启用',
		enable_desc: '开机及接口重载时自动拉起引擎后台待命',
		iface_label: '局域网网桥 / 接口',
		iface_desc: '选择连接 PS5 与 PS Portal 的局域网网桥接口（默认 br-lan）',
		ps5_ip_label: 'PS5 IPv4 地址',
		portal_ip_label: 'PS Portal IPv4 地址',
		bitrate_label: '目标码率',
		bitrate_100_rec: '100 Mbps（推荐）',
		mode_label: '运行模式',
		mode_desc: '当无线隔离或交换机导致 ARP 引导失败时，可尝试切换兼容模式。',
		mode_direct: '直连模式（推荐）',
		mode_compat: '兼容模式',
		stream_track_label: '串流状态追踪',
		stream_track_desc: '开启后实时追踪串流与断流状态；若操作不跟手、延迟大，建议关闭以恢复完全双向直连。',
		debug_label: '调试日志',
		debug_desc: '将详细握手报文与环境诊断写入 /var/run/portalbitrate/engine.log',
		action_ok: '已执行服务操作：%s。',
		action_fail: '服务操作执行失败。',
		err_invalid_ip: '请先在下方填写并保存有效的 PS5 与 PS Portal IPv4 地址。',
		err_same_ip: 'PS5 与 PS Portal 的 IPv4 地址不能相同。',
		err_invalid_iface: '所选局域网网桥或接口不可用，请检查配置。',
		err_start_failed: '引擎启动失败，请展开下方日志或导出诊断报告排查。',
		err_out_of_lan_no_nfqueue: '当前目标设备跨网段，且系统缺少 kmod-nft-queue 内核模块。可点击上方「一键安装 kmod-nft-queue」启用三层 NFQUEUE 模式。',
		nfq_warn_text: '检测到当前目标设备跨网段，系统缺少 kmod-nft-queue 内核模块，无法启用三层 NFQUEUE 模式（手动命令：%s）。',
		nfq_install_btn: '一键安装 kmod-nft-queue',
		nfq_installing_btn: '正在安装 kmod-nft-queue...',
		nfq_retry_btn: '重试安装 kmod-nft-queue',
		nfq_install_ok: 'kmod-nft-queue 安装完成，三层 NFQUEUE 模式已就绪。',
		nfq_install_fail: 'kmod-nft-queue 安装失败。若使用自编译或第三方固件，请在固件编译配置中勾选 kmod-nft-queue，或将设备接入同网段。',
		nfq_no_pkg_mgr: '未检测到 apk 或 opkg 包管理器，请手动在固件中集成 kmod-nft-queue。',
		rpc_err: 'RPC 调用异常：%s',
		diag_err: '导出诊断报告失败：%s',
		diag_btn: '连接诊断',
		diag_modal_title: '连接诊断',
		diag_env_title: '基础环境检查',
		diag_recheck: '重新检查',
		diag_checking: '正在检测...',
		diag_env_load_err: '环境检查请求失败，请点击重新检查。',
		diag_trace_title: '连接过程诊断',
		diag_start: '开始诊断',
		diag_stop: '停止诊断',
		diag_guide: '点击开始后，请在 PS Portal 断开并重新连接一次 PS5。',
		diag_streaming_busy: '当前正在串流，请先断开 PS Portal 再开始诊断。',
		diag_cooldown_hint: '引擎刚结束上一轮会话，处于冷却期（剩余约 %s 秒），请稍后再开始诊断。',
		diag_trace_waiting: '监听中，等待 PS Portal 发起连接（剩余 %s 秒）...',
		diag_trace_active: '已捕获到连接活动，正在追踪握手（剩余 %s 秒）...',
		diag_copy_btn: '复制诊断信息',
		diag_copy_ok: '已复制脱敏诊断信息到剪贴板。',
		diag_copy_fail: '复制失败，请手动选中文本框复制。',
		diag_privacy_note: '已自动隐藏访问令牌与公网 IP。',
		diag_unsaved_warn: '检测到未保存的配置改动，请先「保存并应用」再运行诊断。',
		diag_no_ip_hint: '请先在下方填写并保存有效的 PS5 与 PS Portal IPv4 地址。',
		diag_close: '关闭',
		diag_switch_compat: '切换为兼容模式并重启',
		diag_switching_mode: '正在切换模式...',
		diag_switch_ok: '已切换为兼容模式，请重新开始诊断。',
		diag_step_discover: '发现设备',
		diag_step_redirect: '流量引导',
		diag_step_connect: '建立连接',
		diag_step_negotiate: '码率协商',
		diag_step_patch: '写入码率',
		diag_step_stream: '开始串流',
		diag_val_pkts: '%s 包',
		diag_val_patched: '已写入',
		diag_val_active: '已生效',
		diag_val_direct: '已直连',
		diag_val_ended: '已结束',
		diag_val_l3_bypass: '三层直通',
		diag_val_miss: '未命中',
		diag_val_timeout: '超时',
		diag_chk_route_topology: '路由与网段拓扑',
		diag_chk_host_guard: '护栏与硬件卸载',
		diag_chk_ps5_probe: 'PS5 远程游玩验活',
		diag_chk_portal_mac: 'Portal 与 MAC 校验',
		diag_chk_gro_mtu: '网卡 GRO/LRO 与 MTU',
		diag_chk_ipv6_warn: 'IPv6 双栈预警',
		diag_st_pass: '正常',
		diag_st_warn: '提醒',
		diag_st_fail: '异常',
		diag_res_ok_title: '高码率串流已生效',
		diag_res_ok_desc: '已成功改写握手码率并进入串流状态，引擎保持运行中。',
		diag_res_ok_direct_desc: '已成功改写握手码率，并按设置释放为完全双向直连。',
		diag_res_ok_l3_desc: '三层 NFQUEUE 模式已改写握手码率，跨网段直通生效。',
		diag_res_preflight_title: '预检未确认设备在线',
		diag_res_preflight_desc: '未确认 PS5 在线或缺少设备 MAC，请先检查上方基础环境检查中的 PS5 验活与 MAC 校验项。',
		diag_res_gro_title: '网卡 GRO/LRO 合包导致丢包',
		diag_res_gro_desc: '检测到超大帧写入错误（EMSGSIZE）或接收截断，建议保持 disable_gro=auto 并重启服务（必要时设为 force）。',
		diag_res_ipv6_title: '检测到 IPv6 绕过 IPv4 引擎',
		diag_res_ipv6_desc: 'Portal 与 PS5 优先通过 IPv6 通信，导致引擎未接管握手。可尝试在局域网或设备端临时关闭 IPv6。',
		diag_res_no_traffic_title: '未捕获到 Portal 任何流量',
		diag_res_no_traffic_desc: '诊断窗口内未收到来自 Portal 的探测或握手包，请核对网桥接口、AP 隔离、VLAN 划分，或确认 Portal 未走云中继。',
		diag_res_arp_title: 'ARP 引导被拦截',
		diag_res_arp_desc: '已看到 Portal 探测/ARP 包，但未形成转发流量，常见于跨 AP 或交换机拦截。建议切换兼容模式或确认跨网段三层模式。',
		diag_res_auth_title: '控制连接已发出，未进入 UDP/9296',
		diag_res_auth_desc: 'TCP/9295 已建立但未出现媒体握手包，多为 PSN 鉴权失败或透明代理（如 OpenClash/PassWall/HomeProxy Fake-IP）劫持了索尼接口，请对 PS5 与 Portal 放行直连。',
		diag_res_miss_gro_title: 'UDP/9296 大包异常，疑似 GRO 合包',
		diag_res_miss_gro_desc: '收到超长 UDP/9296 包（>1500B）但未命中 LaunchSpec，请确认网卡 rx-gro-list / rx-gro-hw / lro 已关闭后重试。',
		diag_res_miss_fw_title: '未命中 LaunchSpec 握手结构',
		diag_res_miss_fw_desc: '已收到握手大包但结构不匹配，可能是索尼固件更新变更了握手布局，当前已保留原包直连。',
		diag_res_early_title: '串流建立后过快断开',
		diag_res_early_desc: '串流在 6 秒内结束且关键方向无数据包，请检查无线信号、防火墙拦截或尝试切换兼容模式。',
		diag_res_offload_title: '疑似被硬件流卸载提前接管',
		diag_res_offload_desc: '控制连接活跃但未捕获完整大包，可能是路由器硬件加速绕过了抓包。建议关闭 Flow Offloading 或切换兼容模式。',
		diag_res_already_title: '检测到已有串流正在运行',
		diag_res_already_desc: '请在 PS Portal 上彻底断开当前串流，等待约 10 秒后再重新发起诊断。',
		diag_res_engine_err_title: '引擎异常或意外退出',
		diag_res_engine_err_desc: '引擎报告错误或进程已停止：%s',
		diag_res_timeout_title: '诊断超时',
		diag_res_timeout_desc: '等待窗口内未完成全部握手步骤，请确认已在 PS Portal 断开并重连一次 PS5。',
		diag_res_cancelled_title: '已停止诊断',
		diag_res_cancelled_desc: '已结束本轮追踪。'
	},
	en: {
		title: 'PS Portal High Bitrate',
		subtitle: 'Unlock PlayStation Portal local streaming bitrate limit (65 / 100 / 200 Mbps) during handshake without modifying PS5 or PS Portal.',
		runtime_status: 'Runtime Status',
		checking: 'Checking...',
		stopped: 'Stopped',
		error: 'Error',
		boosting_active: 'Boosting Active',
		auto_standby: 'Auto Standby',
		running: 'Running',
		mode: 'Mode',
		bitrate: 'Bitrate',
		guard: 'Guard',
		start_service: 'Start Service',
		restart_service: 'Restart Service',
		stop_service: 'Stop Service',
		export_diag: 'Export Diagnostics',
		clear_log: 'Clear Log',
		clear_log_ok: 'Engine log cleared.',
		engine_log: 'Engine Log (latest 80 lines)',
		no_log: '(No engine logs yet)',
		warn_offload: 'Offload or hardware acceleration detected (%s). Bridge packet capture may be bypassed if handshake fails; try disabling flow offloading or switching to Compat mode.',
		warn_bridge_nf: 'bridge-nf-call-iptables is enabled (1), which may push L2 bridge packets through firewall forward rules.',
		settings_title: 'Engine Settings',
		lang_label: 'Interface Language',
		lang_desc: 'Switch UI display language (takes effect immediately after Save & Apply)',
		enable_label: 'Enable',
		enable_desc: 'Automatically keep engine standing by on boot and interface reload',
		iface_label: 'LAN Bridge / Interface',
		iface_desc: 'Select the LAN bridge connecting PS5 and PS Portal (default br-lan)',
		ps5_ip_label: 'PS5 IPv4 Address',
		portal_ip_label: 'PS Portal IPv4 Address',
		bitrate_label: 'Target Bitrate',
		bitrate_100_rec: '100 Mbps (Recommended)',
		mode_label: 'Operation Mode',
		mode_desc: 'Try switching to Compat mode when AP isolation or switch quirks block direct ARP.',
		mode_direct: 'Direct Mode (Recommended)',
		mode_compat: 'Compat Mode',
		stream_track_label: 'Stream State Tracking',
		stream_track_desc: 'Tracks active/ended stream status in real time. Disable for full direct connection if controls feel sluggish or high-latency.',
		debug_label: 'Debug Logging',
		debug_desc: 'Write verbose packet & environment diagnostics into /var/run/portalbitrate/engine.log',
		action_ok: 'Service action "%s" executed.',
		action_fail: 'Service action failed.',
		err_invalid_ip: 'Please enter and Save & Apply valid PS5 and PS Portal IPv4 addresses first.',
		err_same_ip: 'PS5 and PS Portal IPv4 addresses must be different.',
		err_invalid_iface: 'Selected LAN bridge/interface does not exist.',
		err_start_failed: 'Engine failed to start. Check Engine Log or Export Diagnostics.',
		err_out_of_lan_no_nfqueue: 'Target devices span subnets and kmod-nft-queue is missing. Click "Install kmod-nft-queue" above to enable L3 NFQUEUE mode.',
		nfq_warn_text: 'Target devices span subnets, but kmod-nft-queue is missing so L3 NFQUEUE mode cannot start (manual command: %s).',
		nfq_install_btn: 'Install kmod-nft-queue',
		nfq_installing_btn: 'Installing kmod-nft-queue...',
		nfq_retry_btn: 'Retry Install',
		nfq_install_ok: 'kmod-nft-queue installed. L3 NFQUEUE mode is ready.',
		nfq_install_fail: 'Failed to install kmod-nft-queue. For custom/third-party builds, include kmod-nft-queue in firmware or place both devices in the same subnet.',
		nfq_no_pkg_mgr: 'Neither apk nor opkg found; include kmod-nft-queue in firmware manually.',
		rpc_err: 'RPC error: %s',
		diag_err: 'Failed to export diagnostics: %s',
		diag_btn: 'Connection Diagnostics',
		diag_modal_title: 'Connection Diagnostics',
		diag_env_title: 'Environment Check',
		diag_recheck: 'Re-check',
		diag_checking: 'Checking...',
		diag_env_load_err: 'Environment check failed. Click Re-check to try again.',
		diag_trace_title: 'Connection Trace',
		diag_start: 'Start',
		diag_stop: 'Stop',
		diag_guide: 'After starting, disconnect and reconnect PS Portal once to trace the handshake.',
		diag_streaming_busy: 'Streaming is active; disconnect PS Portal before starting diagnostics.',
		diag_cooldown_hint: 'Engine is in cooldown after the previous session (~%ss left). Please wait before tracing.',
		diag_trace_waiting: 'Listening for PS Portal connection (%ss left)...',
		diag_trace_active: 'Connection activity detected, tracing handshake (%ss left)...',
		diag_copy_btn: 'Copy Diagnostic Info',
		diag_copy_ok: 'Redacted diagnostic info copied to clipboard.',
		diag_copy_fail: 'Copy failed. Select and copy the text manually.',
		diag_privacy_note: 'Access tokens and public IPs are automatically redacted.',
		diag_unsaved_warn: 'Unsaved configuration changes detected. Save & Apply first so diagnostics use the latest settings.',
		diag_no_ip_hint: 'Please enter and Save & Apply valid PS5 and PS Portal IPv4 addresses first.',
		diag_close: 'Close',
		diag_switch_compat: 'Switch to Compat & Restart',
		diag_switching_mode: 'Switching mode...',
		diag_switch_ok: 'Switched to Compat mode. You can start the trace again.',
		diag_step_discover: 'Discover',
		diag_step_redirect: 'Redirect',
		diag_step_connect: 'Connect',
		diag_step_negotiate: 'Negotiate',
		diag_step_patch: 'Patch',
		diag_step_stream: 'Stream',
		diag_val_pkts: '%s pkts',
		diag_val_patched: 'Patched',
		diag_val_active: 'Active',
		diag_val_direct: 'Direct',
		diag_val_ended: 'Ended',
		diag_val_l3_bypass: 'L3 Bypass',
		diag_val_miss: 'Miss',
		diag_val_timeout: 'Timeout',
		diag_chk_route_topology: 'Route & Subnet Topology',
		diag_chk_host_guard: 'Guard & Flow Offload',
		diag_chk_ps5_probe: 'PS5 Remote Play Probe',
		diag_chk_portal_mac: 'Portal & MAC Verification',
		diag_chk_gro_mtu: 'NIC GRO/LRO & MTU',
		diag_chk_ipv6_warn: 'IPv6 Dual-Stack Check',
		diag_st_pass: 'PASS',
		diag_st_warn: 'WARN',
		diag_st_fail: 'FAIL',
		diag_res_ok_title: 'High Bitrate Active',
		diag_res_ok_desc: 'Handshake bitrate was patched and streaming is active. The engine remains running.',
		diag_res_ok_direct_desc: 'Handshake bitrate was patched and released to full direct forwarding as configured.',
		diag_res_ok_l3_desc: 'L3 NFQUEUE mode patched the handshake bitrate across subnets.',
		diag_res_preflight_title: 'Preflight Failed to Confirm Device',
		diag_res_preflight_desc: 'PS5 liveness or device MAC was not confirmed. Review PS5 Probe and MAC Verification above.',
		diag_res_gro_title: 'GRO/LRO Packet Coalescing Drops',
		diag_res_gro_desc: 'Oversized write errors (EMSGSIZE) or RX truncation detected. Keep disable_gro=auto (or set force) and restart.',
		diag_res_ipv6_title: 'IPv6 Bypassed the IPv4 Engine',
		diag_res_ipv6_desc: 'Traffic used IPv6 instead of IPv4, bypassing interception. Consider disabling IPv6 temporarily on the LAN or devices.',
		diag_res_no_traffic_title: 'No Portal Traffic Captured',
		diag_res_no_traffic_desc: 'No discovery or handshake packets arrived from Portal. Verify bridge interface, AP isolation, VLAN, or cloud relay.',
		diag_res_arp_title: 'ARP Steering Blocked',
		diag_res_arp_desc: 'Saw Portal discovery/ARP packets but no forwarded traffic, often due to cross-AP or switch filtering. Try Compat mode or L3 routing.',
		diag_res_auth_title: 'Control Connected, No UDP/9296',
		diag_res_auth_desc: 'TCP/9295 connected without media handshake, likely due to PSN auth failure or transparent proxy Fake-IP hijacking. Bypass proxy for PS5/Portal.',
		diag_res_miss_gro_title: 'Oversized UDP/9296, Likely GRO Coalescing',
		diag_res_miss_gro_desc: 'Received >1500B UDP/9296 packets without matching LaunchSpec. Verify rx-gro-list / rx-gro-hw / lro are disabled.',
		diag_res_miss_fw_title: 'LaunchSpec Layout Unmatched',
		diag_res_miss_fw_desc: 'Handshake packets arrived but did not match the expected layout, possibly after a Sony firmware update. Original packets passed through.',
		diag_res_early_title: 'Stream Dropped Immediately',
		diag_res_early_desc: 'Stream ended within 6 seconds with no traffic in the monitored direction. Check Wi-Fi, firewall, or try Compat mode.',
		diag_res_offload_title: 'Suspected Hardware Flow Offload',
		diag_res_offload_desc: 'Control traffic was active without full handshake packets. Try disabling Flow Offloading or switching to Compat mode.',
		diag_res_already_title: 'Existing Stream Detected',
		diag_res_already_desc: 'Disconnect the active session on PS Portal, wait ~10s, and run the trace again.',
		diag_res_engine_err_title: 'Engine Error or Unexpected Exit',
		diag_res_engine_err_desc: 'Engine reported an error or stopped unexpectedly: %s',
		diag_res_timeout_title: 'Trace Timed Out',
		diag_res_timeout_desc: 'Handshake did not complete within the window. Make sure PS Portal disconnected and reconnected once.',
		diag_res_cancelled_title: 'Trace Stopped',
		diag_res_cancelled_desc: 'Tracing was stopped by the user.'
	}
};

function tr(lang, key) {
	var dict = I18N[lang] || I18N.zh;
	var text = dict[key] !== undefined ? dict[key] : (I18N.zh[key] || key);
	for (var i = 2; i < arguments.length; i++) {
		text = text.replace('%s', String(arguments[i]));
	}
	return text;
}

function formatStateBadge(lang, st) {
	var eng = (st && st.engine) ? st.engine : null;
	var running = !!(st && st.running);
	var state = (eng && eng.state) ? eng.state : (running ? 'watching' : 'stopped');

	if (state === 'error' || state === 'out_of_lan') {
		return { text: tr(lang, 'error'), color: '#dc2626' };
	}
	if (!running) {
		return { text: tr(lang, 'stopped'), color: '#6b7280' };
	}
	if (state === 'streaming' || state === 'boosting' || state === 'active') {
		return { text: tr(lang, 'boosting_active'), color: '#16a34a' };
	}
	return { text: tr(lang, 'auto_standby'), color: '#2563eb' };
}

function buildWarnings(lang, st) {
	var warns = [];
	if (!st) return warns;
	if (st.flow_offloading === 1 || st.flow_offloading_hw === 1 || (st.accel_modules && st.accel_modules.length > 0)) {
		warns.push(tr(lang, 'warn_offload',
			st.accel_modules || ('flow_offloading=' + st.flow_offloading + ', hw=' + st.flow_offloading_hw)
		));
	}
	if (st.bridge_nf_call_iptables === 1) {
		warns.push(tr(lang, 'warn_bridge_nf'));
	}
	return warns;
}

function actionErrorText(lang, code) {
	if (code === 'invalid_ip') return tr(lang, 'err_invalid_ip');
	if (code === 'same_ip') return tr(lang, 'err_same_ip');
	if (code === 'invalid_iface') return tr(lang, 'err_invalid_iface');
	if (code === 'out_of_lan_no_nfqueue') return tr(lang, 'err_out_of_lan_no_nfqueue');
	if (code === 'start_failed') return tr(lang, 'err_start_failed');
	return tr(lang, 'action_fail');
}

function isPublicIPv4(ip) {
	var parts = ip.split('.');
	if (parts.length !== 4) return false;
	var n = [];
	for (var i = 0; i < 4; i++) {
		if (!/^\d+$/.test(parts[i])) return false;
		var v = parseInt(parts[i], 10);
		if (v < 0 || v > 255) return false;
		n.push(v);
	}
	var a = n[0], b = n[1];
	if (a === 0 || a === 10 || a === 127) return false;
	if (a === 100 && b >= 64 && b <= 127) return false;
	if (a === 169 && b === 254) return false;
	if (a === 172 && b >= 16 && b <= 31) return false;
	if (a === 192 && b === 168) return false;
	if (a === 198 && (b === 18 || b === 19)) return false;
	if (a >= 224) return false;
	return true;
}

function isValidIPv6Syntax(addr) {
	if (!addr || addr.indexOf(':') === -1) return false;
	if (/:::/.test(addr)) return false;
	var halves = addr.split('::');
	if (halves.length > 2) return false;
	var left = halves[0] ? halves[0].split(':') : [];
	var right = (halves.length === 2 && halves[1]) ? halves[1].split(':') : [];
	var groups = left.concat(right);
	for (var i = 0; i < groups.length; i++) {
		if (!/^[0-9a-fA-F]{1,4}$/.test(groups[i])) return false;
	}
	if (halves.length === 2) {
		return (left.length + right.length) < 8;
	}
	return left.length === 8;
}

function isPublicIPv6(raw) {
	if (!raw) return false;
	var addr = raw.replace(/%.+$/, '');
	if (/^[0-9a-fA-F]{2}(:[0-9a-fA-F]{2}){5}$/.test(addr)) return false;
	if (/^\d{2}:\d{2}:\d{2}$/.test(addr)) return false;
	if (!isValidIPv6Syntax(addr)) return false;
	var lower = addr.toLowerCase();
	if (lower === '::' || lower === '::1') return false;
	// Handle hex IPv4-mapped IPv6 (e.g. ::ffff:0102:0304 or 0:0:0:0:0:ffff:0102:0304)
	var mHex = lower.match(/^(?:::|(?:0+:){5})ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
	if (mHex) {
		var hi = parseInt(mHex[1], 16);
		var lo = parseInt(mHex[2], 16);
		var mappedIp = ((hi >> 8) & 0xff) + '.' + (hi & 0xff) + '.' + ((lo >> 8) & 0xff) + '.' + (lo & 0xff);
		return isPublicIPv4(mappedIp);
	}
	var first = lower.split(':')[0] || '0';
	if (lower.indexOf('::') === 0) return false;
	var v = parseInt(first, 16);
	if (isNaN(v)) return false;
	if (v >= 0xfe80 && v <= 0xfebf) return false;
	if (v >= 0xfc00 && v <= 0xfdff) return false;
	if (v >= 0xff00) return false;
	return true;
}

function sanitizeDiagText(input) {
	if (!input) return '';
	var s = String(input);
	s = s.replace(/(Authorization\s*:\s*Bearer\s+)[^\s,;"]+/gi, '$1<REDACTED>');
	s = s.replace(/(?!(Authorization\s*:\s*Bearer\s+))((?:access_token|auth_token|api_key|token|password|passwd|secret|cookie|authorization)["']?\s*[:=]\s*["']?)([^\s&,"';\]]+)/gi, function(full, _look, prefix, val) {
		return /^Bearer$/i.test(val) ? full : (prefix + '<REDACTED>');
	});
	s = s.replace(/\b(\d{1,3}(?:\.\d{1,3}){3})\b/g, function(m) {
		return isPublicIPv4(m) ? '<PUBLIC_IP>' : m;
	});
	s = s.replace(/(^|[^0-9A-Za-z:])((?:[0-9a-fA-F]{0,4}:){2,7}[0-9a-fA-F]{0,4}(?:%[0-9A-Za-z._-]+)?)(?=$|[^0-9A-Za-z:])/g, function(full, pre, cand) {
		return isPublicIPv6(cand) ? (pre + '<PUBLIC_IPv6>') : full;
	});
	return s;
}

function ensureDiagStyles() {
	if (document.getElementById('portalbitrate-diag-style')) return;
	var style = document.createElement('style');
	style.id = 'portalbitrate-diag-style';
	style.textContent =
		'.pb-diag-grid { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:8px; }' +
		'.pb-diag-steps { display:grid; grid-template-columns:repeat(6, minmax(0, 1fr)); gap:6px; }' +
		'.pb-diag-card { padding:8px 10px; border-radius:6px; border:1px solid rgba(125,125,125,0.28); background:rgba(125,125,125,0.06); min-width:0; }' +
		'.pb-diag-step { padding:8px 6px; border-radius:6px; border:1px solid rgba(125,125,125,0.28); background:rgba(125,125,125,0.06); text-align:center; min-width:0; }' +
		'.pb-diag-pass { border-color:rgba(22,163,74,0.55); background:rgba(22,163,74,0.12); }' +
		'.pb-diag-warn { border-color:rgba(217,119,6,0.6); background:rgba(217,119,6,0.12); }' +
		'.pb-diag-fail { border-color:rgba(220,38,38,0.6); background:rgba(220,38,38,0.12); }' +
		'.pb-diag-active { border-color:rgba(37,99,235,0.6); background:rgba(37,99,235,0.12); }' +
		'.pb-diag-dot { display:inline-block; width:8px; height:8px; border-radius:50%; margin-right:6px; flex-shrink:0; }' +
		'.pb-diag-dot-pass { background:#16a34a; }' +
		'.pb-diag-dot-warn { background:#d97706; }' +
		'.pb-diag-dot-fail { background:#dc2626; }' +
		'.pb-diag-dot-pending { background:#9ca3af; }' +
		'@media (max-width: 600px) {' +
		'  .pb-diag-grid { grid-template-columns:1fr; }' +
		'  .pb-diag-steps { grid-template-columns:repeat(2, minmax(0, 1fr)); }' +
		'  body.modal-overlay-active #modal_overlay.pb-diag-overlay { padding:10px; }' +
		'  .modal.pb-diag-modal { width:calc(100vw - 20px) !important; max-height:calc(100vh - 20px); }' +
		'}' +
		'body.modal-overlay-active #modal_overlay.pb-diag-overlay { display:flex !important; align-items:center; justify-content:center; padding:20px; box-sizing:border-box; }' +
		'.modal.pb-diag-modal { margin:auto !important; width:min(760px, calc(100vw - 32px)) !important; max-width:760px !important; max-height:calc(100vh - 40px); overflow-y:auto; box-sizing:border-box; }';
	document.head.appendChild(style);
}

function numVal(v) {
	var n = Number(v);
	return isFinite(n) ? n : 0;
}

function isDiagFinalEvent(df) {
	if (!df) return false;
	var phase = String(df.phase || '');
	var res = String(df.result || '');
	if (phase === 'burst_progress' || phase === 'l3_miss') return false;
	if (phase === 'preflight_timeout' || phase === 'burst_end' || phase === 'stream_end') return true;
	if (phase === 'l3_active') return true;
	if (res === 'already_streaming' || res === 'direct_released' || res === 'streaming') return true;
	return false;
}

function isGroMissDiag(missStr) {
	if (!missStr || missStr.indexOf('len_mismatch') === -1) return false;
	var m = missStr.match(/len=(\d+)/);
	return !!(m && parseInt(m[1], 10) > 1500);
}

function isDiagConnectedEvent(df, eng) {
	if (df) {
		var p = String(df.phase || '');
		var r = String(df.result || '');
		if (p === 'l3_active' && numVal(df.patched) > 0) return true;
		if (numVal(df.patched) > 0 && (r === 'streaming' || r === 'direct_released')) return true;
	}
	if (eng && (eng.state === 'streaming' || eng.state === 'boosting' || eng.state === 'active')) return true;
	return false;
}

function hasDiagActivity(df) {
	if (!df) return false;
	return (numVal(df.bcast9302) + numVal(df.arp_who_has) + numVal(df.arp_reply) +
		numVal(df.fwd_out) + numVal(df.tcp9295) + numVal(df.udp9296) +
		numVal(df.patched) + numVal(df.stream_out) + numVal(df.stream_in)) > 0;
}

function evaluateDiagFunnel(lang, df, timedOut) {
	var failRes = function(code, titleKey, descKey, stepIdx, canCompat) {
		return {
			code: code,
			level: 'fail',
			title: tr(lang, titleKey),
			desc: tr(lang, descKey),
			failStep: stepIdx,
			canSwitchCompat: !!canCompat
		};
	};
	var warnRes = function(code, titleKey, descKey, stepIdx, canCompat) {
		return {
			code: code,
			level: 'warn',
			title: tr(lang, titleKey),
			desc: tr(lang, descKey),
			failStep: stepIdx,
			canSwitchCompat: !!canCompat
		};
	};
	if (!df) {
		if (timedOut) {
			return failRes('no_traffic', 'diag_res_no_traffic_title', 'diag_res_no_traffic_desc', 0, false);
		}
		return null;
	}

	var mode = String(df.mode || 'direct');
	var phase = String(df.phase || '');
	var res = String(df.result || '');
	var elapsed = numVal(df.elapsed);
	var bcast9302 = numVal(df.bcast9302);
	var arpWho = numVal(df.arp_who_has);
	var arpRep = numVal(df.arp_reply);
	var fwdOut = numVal(df.fwd_out);
	var tcp9295 = numVal(df.tcp9295);
	var udp9296 = numVal(df.udp9296);
	var udpLarge = numVal(df.udp9296_large);
	var patched = numVal(df.patched);
	var streamOut = numVal(df.stream_out);
	var streamIn = numVal(df.stream_in);
	var ipv6Rp = numVal(df.ipv6_rp);
	var writeErr = numVal(df.write_err);
	var lastErrno = numVal(df.last_errno);
	var truncDrops = numVal(df.trunc_drops);
	var missStr = String(df.miss || '');

	// L3 NFQUEUE mode never spoofs ARP or intercepts TCP/9295; do not misclassify as P4.
	if (mode === 'l3') {
		if (phase === 'l3_active' || (patched > 0 && (res === 'streaming' || phase === 'stream_end'))) {
			return {
				code: 'ok_enhanced',
				level: 'pass',
				title: tr(lang, 'diag_res_ok_title'),
				desc: tr(lang, 'diag_res_ok_l3_desc'),
				failStep: -1,
				canSwitchCompat: false
			};
		}
		if (phase === 'l3_miss') {
			var l3Gro = isGroMissDiag(missStr);
			return failRes(
				'launchspec_miss',
				l3Gro ? 'diag_res_miss_gro_title' : 'diag_res_miss_fw_title',
				l3Gro ? 'diag_res_miss_gro_desc' : 'diag_res_miss_fw_desc',
				4,
				false
			);
		}
		if (timedOut || isDiagFinalEvent(df)) {
			return failRes('timeout', 'diag_res_timeout_title', 'diag_res_timeout_desc', patched > 0 ? 5 : (udp9296 > 0 ? 4 : 3), false);
		}
		return null;
	}

	if (res === 'already_streaming') {
		return warnRes('already_streaming', 'diag_res_already_title', 'diag_res_already_desc', -1, false);
	}
	if (phase === 'preflight_timeout' || res === 'preflight_timeout') {
		return failRes('preflight_timeout', 'diag_res_preflight_title', 'diag_res_preflight_desc', 0, false);
	}
	// P1: GRO / EMSGSIZE
	if ((writeErr > 0 && lastErrno === 90) || truncDrops > 0) {
		return failRes('gro_emsgsize', 'diag_res_gro_title', 'diag_res_gro_desc', 4, false);
	}
	// P2: IPv6 bypass
	if (ipv6Rp > 0 && fwdOut === 0) {
		return failRes('ipv6_bypass', 'diag_res_ipv6_title', 'diag_res_ipv6_desc', 1, false);
	}
	// P7a: early stream drop (must run before P8 so short <6s failed streams are caught)
	if (phase === 'stream_end' && elapsed < 6.0) {
		var dropped = (mode === 'direct') ? (streamOut === 0) : (streamIn === 0);
		if (dropped) {
			return failRes('early_stream_drop', 'diag_res_early_title', 'diag_res_early_desc', 5, mode === 'direct');
		}
	}
	// P8: enhanced OK (includes clean short <6s stream_end not caught by P7a)
	if (patched > 0 && (res === 'streaming' || res === 'direct_released' || phase === 'stream_end')) {
		return {
			code: 'ok_enhanced',
			level: 'pass',
			title: tr(lang, 'diag_res_ok_title'),
			desc: tr(lang, res === 'direct_released' ? 'diag_res_ok_direct_desc' : 'diag_res_ok_desc'),
			failStep: -1,
			canSwitchCompat: false
		};
	}
	// P6: LaunchSpec miss / firmware layout
	if ((udpLarge > 0 && patched === 0) || res === 'firmware') {
		var isGroMiss = isGroMissDiag(missStr);
		return failRes(
			'launchspec_miss',
			isGroMiss ? 'diag_res_miss_gro_title' : 'diag_res_miss_fw_title',
			isGroMiss ? 'diag_res_miss_gro_desc' : 'diag_res_miss_fw_desc',
			4,
			false
		);
	}
	// P5: control connected but no UDP/9296
	if (tcp9295 > 0 && udp9296 === 0) {
		return failRes('auth_or_proxy_blocked', 'diag_res_auth_title', 'diag_res_auth_desc', 3, false);
	}
	// P7b: direct timeout with suspected UDP offload
	if (mode === 'direct' && tcp9295 >= 6 && udp9296 > 0 && udpLarge === 0 && (phase === 'burst_end' || timedOut)) {
		return failRes('udp_offload', 'diag_res_offload_title', 'diag_res_offload_desc', 3, true);
	}
	// P4: ARP blocked
	if ((arpWho > 0 || arpRep > 0 || bcast9302 > 0) && fwdOut === 0 && tcp9295 === 0 && udp9296 === 0 && patched === 0) {
		return failRes('arp_blocked', 'diag_res_arp_title', 'diag_res_arp_desc', 1, mode === 'direct');
	}
	// P3: no traffic
	if (bcast9302 === 0 && arpWho === 0 && arpRep === 0 && fwdOut === 0 && tcp9295 === 0 && udp9296 === 0 && patched === 0 && streamOut === 0 && streamIn === 0) {
		return failRes('no_traffic', 'diag_res_no_traffic_title', 'diag_res_no_traffic_desc', 0, false);
	}
	if (timedOut || isDiagFinalEvent(df)) {
		var failIdx = patched > 0 ? 5 : (udp9296 > 0 ? 4 : (tcp9295 > 0 ? 3 : (fwdOut > 0 ? 2 : 1)));
		return failRes('timeout', 'diag_res_timeout_title', 'diag_res_timeout_desc', failIdx, false);
	}
	return null;
}

function buildDiagSteps(lang, df, verdict, timedOut) {
	var labels = [
		tr(lang, 'diag_step_discover'),
		tr(lang, 'diag_step_redirect'),
		tr(lang, 'diag_step_connect'),
		tr(lang, 'diag_step_negotiate'),
		tr(lang, 'diag_step_patch'),
		tr(lang, 'diag_step_stream')
	];
	var pkts = function(n) { return tr(lang, 'diag_val_pkts', String(n)); };
	var steps = labels.map(function(lbl) {
		return { label: lbl, value: '-', status: 'pending' };
	});
	if (!df) {
		if (timedOut && verdict && verdict.failStep >= 0) {
			steps[verdict.failStep].status = 'fail';
			steps[verdict.failStep].value = tr(lang, 'diag_val_timeout');
		}
		return steps;
	}

	var mode = String(df.mode || 'direct');
	var phase = String(df.phase || '');
	var res = String(df.result || '');
	var disc = numVal(df.bcast9302) + numVal(df.arp_who_has) + numVal(df.arp_reply);
	var fwd = numVal(df.fwd_out);
	var tcp = numVal(df.tcp9295);
	var udp = numVal(df.udp9296);
	var patched = numVal(df.patched);

	if (mode === 'l3') {
		var l3Bypass = tr(lang, 'diag_val_l3_bypass');
		if (phase === 'l3_active' || patched > 0) {
			steps[0] = { label: labels[0], value: l3Bypass, status: 'pass' };
			steps[1] = { label: labels[1], value: l3Bypass, status: 'pass' };
			steps[2] = { label: labels[2], value: l3Bypass, status: 'pass' };
			steps[3] = { label: labels[3], value: udp > 0 ? pkts(udp) : l3Bypass, status: 'pass' };
			steps[4] = { label: labels[4], value: tr(lang, 'diag_val_patched'), status: 'pass' };
			steps[5] = {
				label: labels[5],
				value: phase === 'stream_end' ? tr(lang, 'diag_val_ended') : tr(lang, 'diag_val_active'),
				status: 'pass'
			};
		} else if (phase === 'l3_miss') {
			steps[0] = { label: labels[0], value: l3Bypass, status: 'pass' };
			steps[1] = { label: labels[1], value: l3Bypass, status: 'pass' };
			steps[2] = { label: labels[2], value: l3Bypass, status: 'pass' };
			steps[3] = { label: labels[3], value: udp > 0 ? pkts(udp) : '-', status: udp > 0 ? 'pass' : 'fail' };
			steps[4] = { label: labels[4], value: tr(lang, 'diag_val_miss'), status: 'fail' };
		}
		return steps;
	}

	if (disc > 0) steps[0] = { label: labels[0], value: pkts(disc), status: 'pass' };
	if (fwd > 0) steps[1] = { label: labels[1], value: pkts(fwd), status: 'pass' };
	if (tcp > 0) steps[2] = { label: labels[2], value: pkts(tcp), status: 'pass' };
	if (udp > 0) steps[3] = { label: labels[3], value: pkts(udp), status: 'pass' };
	if (patched > 0) {
		steps[4] = { label: labels[4], value: tr(lang, 'diag_val_patched'), status: 'pass' };
	} else if (verdict && verdict.failStep === 4) {
		steps[4] = { label: labels[4], value: tr(lang, 'diag_val_miss'), status: 'fail' };
	}
	if (patched > 0 && res === 'direct_released') {
		steps[5] = { label: labels[5], value: tr(lang, 'diag_val_direct'), status: 'pass' };
	} else if (patched > 0 && phase === 'stream_end') {
		steps[5] = {
			label: labels[5],
			value: tr(lang, 'diag_val_ended'),
			status: (verdict && verdict.code === 'early_stream_drop') ? 'fail' : 'pass'
		};
	} else if (patched > 0 && res === 'streaming') {
		steps[5] = { label: labels[5], value: tr(lang, 'diag_val_active'), status: 'pass' };
	}

	if (verdict && verdict.level === 'fail' && verdict.failStep >= 0 && steps[verdict.failStep].status !== 'fail') {
		steps[verdict.failStep].status = 'fail';
		if (steps[verdict.failStep].value === '-') {
			steps[verdict.failStep].value = timedOut ? tr(lang, 'diag_val_timeout') : '-';
		}
	}
	return steps;
}

function buildDiagCopyReport(staticData, df, verdict, pollLog, versionStr) {
	var lines = [];
	var s = (staticData && staticData.summary) ? staticData.summary : {};
	lines.push('=== Portal High Bitrate Diagnostic Info ===');
	lines.push('Version: v' + (versionStr || '0.1.1'));
	lines.push('OS: ' + (s.os || '-') + ' | Kernel: ' + (s.kernel || '-') + ' | Arch: ' + (s.arch || '-'));
	lines.push('Config: iface=' + (s.iface || '-') + ' mode=' + (s.mode || '-') + ' bitrate=' + (s.bitrate || '-') +
		' ps5_ip=' + (s.ps5_ip || '-') + ' portal_ip=' + (s.portal_ip || '-'));
	lines.push('');
	lines.push('=== Environment Check ===');
	var checks = (staticData && Array.isArray(staticData.checks)) ? staticData.checks : [];
	checks.forEach(function(c) {
		lines.push('[' + String(c.status || 'unknown').toUpperCase() + '] ' + c.id + ': ' + (c.summary_zh || c.summary_en || '') +
			(c.detail ? (' | ' + c.detail) : ''));
	});
	lines.push('');
	lines.push('=== Connection Trace (status.diag.json) ===');
	lines.push(df ? JSON.stringify(df) : '(no fresh trace event)');
	if (verdict) {
		lines.push('Verdict: ' + verdict.code + ' (' + verdict.level + ') - ' + verdict.title);
	}
	lines.push('');
	lines.push('=== Recent Engine Log ===');
	lines.push(pollLog ? pollLog : '(empty)');
	return sanitizeDiagText(lines.join('\n'));
}

function ensureHeaderStyles() {
	if (document.getElementById('pb-header-style')) return;
	var style = document.createElement('style');
	style.id = 'pb-header-style';
	style.textContent = [
		'.pb-gh-ver { display:inline-flex; align-items:center; gap:5px; padding:2px 6px; border-radius:6px; color:inherit; text-decoration:none; font-size:13px; font-weight:600; line-height:1.2; transition:background-color 0.15s ease; }',
		'.pb-gh-ver:hover { background:rgba(125,125,125,0.12); text-decoration:none; }',
		'.pb-gh-ver svg { width:16px; height:16px; flex-shrink:0; fill:currentColor; opacity:0.62; transition:opacity 0.15s ease; }',
		'.pb-gh-ver:hover svg { opacity:1; }'
	].join('\n');
	document.head.appendChild(style);
}

function createGithubVersionLink(ver) {
	var svgNS = 'http://www.w3.org/2000/svg';
	var svg = document.createElementNS(svgNS, 'svg');
	svg.setAttribute('viewBox', '0 0 16 16');
	svg.setAttribute('aria-hidden', 'true');
	var path = document.createElementNS(svgNS, 'path');
	path.setAttribute('d', 'M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z');
	svg.appendChild(path);
	return E('a', {
		class: 'pb-gh-ver',
		href: 'https://github.com/Rabbit-Spec/Portal-High-Bitrate-iStoreOS',
		target: '_blank',
		rel: 'noopener noreferrer',
		title: 'GitHub: Rabbit-Spec/Portal-High-Bitrate-iStoreOS'
	}, [svg, E('span', {}, 'v' + (ver || '0.1.1'))]);
}

return view.extend({
	lang: 'zh',
	statusData: {},
	formMap: null,
	statusEls: {},
	_diagState: null,
	_nfqInstall: { status: 'idle', output: '', timer: null, startedAt: 0 },
	_nfqBannerKey: '',

	_nfqManualCmd: function(pkgMgr) {
		if (pkgMgr === 'apk') return 'apk add kmod-nft-queue';
		if (pkgMgr === 'opkg') return 'opkg update && opkg install kmod-nft-queue';
		return 'kmod-nft-queue';
	},

	_clearNfqTimer: function() {
		if (this._nfqInstall && this._nfqInstall.timer) {
			clearTimeout(this._nfqInstall.timer);
			this._nfqInstall.timer = null;
		}
	},

	_renderNfqBanner: function() {
		var el = this.statusEls && this.statusEls.nfqBanner;
		var st = this.statusData || {};
		var nfqSt = this._nfqInstall;
		var pm = st.pkg_mgr || 'none';
		var needBanner = !!(st.cross_subnet && !st.nfqueue_supported) ||
			nfqSt.status === 'running' ||
			nfqSt.status === 'failed';

		if (st.nfqueue_supported && nfqSt.status !== 'running') {
			nfqSt.status = 'idle';
			nfqSt.output = '';
			needBanner = false;
		}

		var nextKey = (needBanner ? '1' : '0') + '|' + this.lang + '|' + nfqSt.status + '|' + pm + '|' + nfqSt.output;
		if (el && this._nfqBannerKey !== nextKey) {
			this._nfqBannerKey = nextKey;
			while (el.firstChild) el.removeChild(el.firstChild);
			if (!needBanner) {
				el.style.display = 'none';
			} else {
				var isFail = (nfqSt.status === 'failed');
				var isRun = (nfqSt.status === 'running');
				var borderColor = isFail ? '#dc2626' : '#d97706';
				var bgColor = isFail ? 'rgba(220,38,38,0.09)' : 'rgba(217,119,6,0.1)';
				var box = E('div', {
					class: 'alert-message ' + (isFail ? 'error' : 'warning'),
					style: 'margin-top: 8px; padding: 8px 12px; border-left: 4px solid ' + borderColor + '; background: ' + bgColor + ';'
				}, []);
				box.appendChild(E('div', { style: 'font-size:12.5px; line-height:1.45;' },
					isFail ? tr(this.lang, 'nfq_install_fail') : tr(this.lang, 'nfq_warn_text', this._nfqManualCmd(pm))
				));
				if (pm === 'none' && !isRun) {
					box.appendChild(E('div', { style: 'margin-top:6px; font-size:12px; opacity:0.85;' }, tr(this.lang, 'nfq_no_pkg_mgr')));
				} else {
					var self = this;
					var btnLabel = isRun
						? tr(this.lang, 'nfq_installing_btn')
						: (isFail ? tr(this.lang, 'nfq_retry_btn') : tr(this.lang, 'nfq_install_btn'));
					var btnAttrs = {
						type: 'button',
						class: 'btn cbi-button cbi-button-action',
						click: function() { self.startInstallNfqueue(); }
					};
					if (isRun) btnAttrs.disabled = 'disabled';
					box.appendChild(E('div', { style: 'margin-top:8px;' }, [
						E('button', btnAttrs, btnLabel)
					]));
				}
				if (isFail && nfqSt.output) {
					box.appendChild(E('pre', {
						style: 'margin-top:8px; max-height:120px; overflow:auto; padding:8px; background:rgba(0,0,0,0.06); border-radius:4px; font-size:11.5px; white-space:pre-wrap; word-break:break-word;'
					}, sanitizeDiagText(nfqSt.output)));
				}
				el.appendChild(box);
				el.style.display = '';
			}
		}

		if (this._diagState && this._diagState.open && typeof this._diagState.onNfqInstallUpdate === 'function') {
			this._diagState.onNfqInstallUpdate();
		}
	},

	startInstallNfqueue: function() {
		var self = this;
		var nfqSt = this._nfqInstall;
		if (nfqSt.status === 'running') return;
		this._clearNfqTimer();
		nfqSt.status = 'running';
		nfqSt.output = '';
		nfqSt.startedAt = Date.now();
		this._renderNfqBanner();

		var finishDone = function() {
			self._clearNfqTimer();
			nfqSt.status = 'idle';
			nfqSt.output = '';
			ui.addNotification(null, E('p', {}, tr(self.lang, 'nfq_install_ok')), 'info');
			return callStatus().then(function(st) {
				self.updateStatusUI(st);
				if (self._diagState && self._diagState.open && typeof self._diagState.runStatic === 'function') {
					self._diagState.runStatic();
				}
			}).catch(function() {
				self._renderNfqBanner();
			});
		};

		var finishFail = function(out) {
			self._clearNfqTimer();
			nfqSt.status = 'failed';
			nfqSt.output = String(out || '').trim();
			ui.addNotification(null, E('p', {}, tr(self.lang, 'nfq_install_fail')), 'error');
			self._renderNfqBanner();
		};

		var pollInstall = function() {
			if (nfqSt.status !== 'running') return;
			if ((Date.now() - nfqSt.startedAt) > 120000) {
				finishFail('Timed out after 120s while installing kmod-nft-queue.');
				return;
			}
			callNfqueueInstallStatus().then(function(r) {
				if (nfqSt.status !== 'running') return;
				if (!r) {
					nfqSt.timer = setTimeout(pollInstall, 1500);
					return;
				}
				if (r.nfqueue_supported === true || r.status === 'done') {
					finishDone();
					return;
				}
				if (r.status === 'failed') {
					finishFail(r.output || '');
					return;
				}
				nfqSt.timer = setTimeout(pollInstall, 1500);
			}).catch(function() {
				if (nfqSt.status !== 'running') return;
				nfqSt.timer = setTimeout(pollInstall, 2000);
			});
		};

		callAction('install_nfqueue').then(function(res) {
			if (res && res.ok && (res.already === true || res.status === 'done')) {
				return finishDone();
			}
			if (!res || !res.ok) {
				var errCode = (res && res.error) ? res.error : 'install_failed';
				finishFail(errCode === 'no_pkg_mgr' ? tr(self.lang, 'nfq_no_pkg_mgr') : errCode);
				return;
			}
			nfqSt.timer = setTimeout(pollInstall, 1500);
		}).catch(function(err) {
			finishFail(err && (err.message || String(err)));
		});
	},

	load: function() {
		return Promise.all([
			L.resolveDefault(callStatus(), {}),
			L.resolveDefault(callIfaces(), { ifaces: [] }),
			uci.load('portalbitrate')
		]);
	},

	syncEnabledUI: function(enabledVal) {
		return this.syncFormOptionUI('enabled', enabledVal === '1' ? '1' : '0');
	},

	syncFormOptionUI: function(optName, val) {
		if (this.formMap) {
			var opts = this.formMap.lookupOption(optName, 'main');
			if (opts && opts[0]) {
				var el = opts[0].getUIElement('main');
				if (el) {
					el.setValue(val);
					var node = opts[0].getUIElement('main').node;
					if (node && typeof Event === 'function') {
						node.dispatchEvent(new Event('change', { bubbles: true }));
					}
				}
			}
		}
		uci.unload('portalbitrate');
		return uci.load('portalbitrate');
	},

	updateStatusUI: function(st) {
		this.statusData = st || {};
		var eng = (st && st.engine) ? st.engine : {};
		var badge = formatStateBadge(this.lang, st);

		if (this.statusEls.badge) {
			this.statusEls.badge.textContent = badge.text;
			this.statusEls.badge.style.backgroundColor = badge.color;
		}
		if (this.statusEls.meta) {
			var modeStr = eng.mode || (st.config ? st.config.mode : '-') || '-';
			var rawBr = eng.bitrate || (st.config ? st.config.bitrate : '') || '';
			var brNum = String(rawBr).replace(/m$/i, '');
			var brStr = brNum ? (brNum + ' Mbps') : '-';
			var pidStr = st.alive_pid > 0 ? String(st.alive_pid) : '-';
			var guardStr = eng.guard || 'none';
			this.statusEls.meta.textContent =
				'PID: ' + pidStr +
				' | ' + tr(this.lang, 'mode') + ': ' + modeStr +
				' | ' + tr(this.lang, 'bitrate') + ': ' + brStr +
				' | ' + tr(this.lang, 'guard') + ': ' + guardStr +
				' | v' + (st.version || '0.1.1');
		}
		if (this.statusEls.detail) {
			this.statusEls.detail.textContent = eng.detail || (st.running ? tr(this.lang, 'running') : tr(this.lang, 'stopped'));
		}
		if (this.statusEls.warns) {
			while (this.statusEls.warns.firstChild) {
				this.statusEls.warns.removeChild(this.statusEls.warns.firstChild);
			}
			buildWarnings(this.lang, st).forEach(function(w) {
				this.statusEls.warns.appendChild(E('div', {
					class: 'alert-message warning',
					style: 'margin-top: 8px; padding: 8px 12px; border-left: 4px solid #d97706; background: rgba(217,119,6,0.1);'
				}, w));
			}, this);
		}
		this._renderNfqBanner();
		if (this.statusEls.log) {
			var logEl = this.statusEls.log;
			var nextLog = (st && st.log) ? st.log : tr(this.lang, 'no_log');
			var nearBottom = (logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight) <= 24;
			if (nextLog !== logEl.textContent) {
				logEl.textContent = nextLog;
				if (nearBottom) {
					logEl.scrollTop = logEl.scrollHeight;
				}
			}
		}
		if (this._diagState && this._diagState.open && typeof this._diagState.onStatusUpdate === 'function') {
			this._diagState.onStatusUpdate(this.statusData);
		}
	},

	handleControl: function(op) {
		var self = this;
		return callAction(op).then(function(res) {
			if (res && res.ok) {
				var okMsg = (op === 'clear_log') ? tr(self.lang, 'clear_log_ok') : tr(self.lang, 'action_ok', op);
				ui.addNotification(null, E('p', {}, okMsg), 'info');
			} else {
				ui.addNotification(null, E('p', {}, actionErrorText(self.lang, res && res.error)), 'error');
			}
			return callStatus().then(function(st) {
				self.updateStatusUI(st);
				if (op !== 'clear_log' && st && st.config && st.config.enabled !== undefined) {
					self.syncEnabledUI(st.config.enabled);
				}
			});
		}).catch(function(err) {
			ui.addNotification(null, E('p', {}, tr(self.lang, 'rpc_err', err.message || err)), 'error');
		});
	},

	handleExportDiag: function() {
		var self = this;
		return callDiag().then(function(res) {
			var text = (res && res.report) ? res.report : '';
			var blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
			var url = URL.createObjectURL(blob);
			var a = document.createElement('a');
			a.href = url;
			a.download = 'portalbitrate_diag.txt';
			document.body.appendChild(a);
			a.click();
			document.body.removeChild(a);
			URL.revokeObjectURL(url);
		}).catch(function(err) {
			ui.addNotification(null, E('p', {}, tr(self.lang, 'diag_err', err.message || err)), 'error');
		});
	},

	handleSaveApply: function(ev, mode) {
		var prevLang = this.lang;
		var self = this;
		this._diagState = null;
		return this.super('handleSaveApply', [ev, mode]).then(function() {
			var nextLang = uci.get('portalbitrate', 'main', 'lang') === 'en' ? 'en' : 'zh';
			self._reloadAfterApply = (nextLang !== prevLang);
		});
	},

	_isStreamingActive: function(st) {
		var eng = (st && st.engine) ? st.engine : null;
		if (!st || !st.running || !eng) return false;
		return (eng.state === 'streaming' || eng.state === 'boosting' || eng.state === 'active');
	},

	_cooldownRemainingSec: function(st, df) {
		var srvTs = numVal(st && st.server_ts);
		if (srvTs <= 0) return 0;
		var eng = (st && st.engine) ? st.engine : null;
		if (df && numVal(df.ts) > 0) {
			var age = srvTs - numVal(df.ts);
			if (df.result === 'direct_released' && age >= 0 && age < 10) return Math.ceil(10 - age);
			if (df.result === 'already_streaming' && age >= 0 && age < 10) return Math.ceil(10 - age);
		}
		if (eng && numVal(eng.updated) > 0) {
			var det = String(eng.detail || '');
			var eAge = srvTs - numVal(eng.updated);
			if (det.indexOf('已恢复完全直连') !== -1 && eAge >= 0 && eAge < 10) return Math.ceil(10 - eAge);
			if (det.indexOf('串流已在运行') !== -1 && eAge >= 0 && eAge < 10) return Math.ceil(10 - eAge);
		}
		return 0;
	},

	_hasValidDiagIPs: function(st) {
		var cfg = (st && st.config) ? st.config : {};
		var p5 = String(cfg.ps5_ip || '').trim();
		var pt = String(cfg.portal_ip || '').trim();
		return !!(p5 && pt && p5 !== pt);
	},

	_hasUnsavedChanges: function() {
		try {
			var ch = uci.changes('portalbitrate');
			return !!(ch && ch.portalbitrate && Object.keys(ch.portalbitrate).length > 0);
		} catch (e) {
			return false;
		}
	},

	openDiagModal: function() {
		var self = this;
		ensureDiagStyles();

		var lang = this.lang;
		var checkOrder = ['route_topology', 'host_guard', 'ps5_probe', 'portal_mac', 'gro_mtu', 'ipv6_warn'];
		var state = {
			open: true,
			starting: false,
			running: false,
			startedTs: 0,
			deadlineMs: 0,
			maxDeadlineMs: 0,
			windowMs: 60000,
			pollTimer: null,
			tickTimer: null,
			cooldownTimer: null,
			staticData: null,
			latestDf: null,
			latestLog: (this.statusData && this.statusData.log) ? this.statusData.log : '',
			verdict: null,
			tempStarted: false,
			connected: false,
			busyStatus: this.statusData || {},
			onStatusUpdate: null,
			onNfqInstallUpdate: null,
			runStatic: null
		};
		this._diagState = state;

		var unsavedBar = E('div', {
			class: 'pb-diag-card pb-diag-warn',
			style: 'margin-bottom:10px; font-size:12px; display:' + (this._hasUnsavedChanges() ? '' : 'none') + ';'
		}, tr(lang, 'diag_unsaved_warn'));
		var envGrid = E('div', { class: 'pb-diag-grid', style: 'margin-top:8px;' }, []);
		var recheckBtn = E('button', { type: 'button', class: 'btn cbi-button' }, tr(lang, 'diag_recheck'));
		var startBtn = E('button', { type: 'button', class: 'btn cbi-button cbi-button-apply' }, tr(lang, 'diag_start'));
		var stopBtn = E('button', { type: 'button', class: 'btn cbi-button cbi-button-reset', style: 'display:none;' }, tr(lang, 'diag_stop'));
		var guideEl = E('div', { style: 'margin-top:6px; font-size:12.5px; opacity:0.86;' }, tr(lang, 'diag_guide'));
		var busyHintEl = E('div', { style: 'margin-top:6px; font-size:12.5px; color:#d97706; display:none;' }, '');
		var progressWrap = E('div', { style: 'margin-top:8px; height:6px; border-radius:999px; background:rgba(125,125,125,0.2); overflow:hidden; display:none;' }, []);
		var progressBar = E('div', { style: 'height:100%; width:100%; background:#2563eb; transition:width 0.25s linear;' });
		progressWrap.appendChild(progressBar);
		var statusLine = E('div', { style: 'margin-top:6px; font-size:12px; opacity:0.85; min-height:18px;' }, '');
		var stepsGrid = E('div', { class: 'pb-diag-steps', style: 'margin-top:10px;' }, []);
		var verdictBox = E('div', { style: 'margin-top:10px; display:none;' }, []);
		var copyBtn = E('button', { type: 'button', class: 'btn cbi-button' }, tr(lang, 'diag_copy_btn'));
		var copyMsg = E('span', { style: 'margin-left:8px; font-size:12px; opacity:0.8;' }, '');
		var closeBtn = E('button', { type: 'button', class: 'btn cbi-button' }, tr(lang, 'diag_close'));

		var renderEnvPlaceholder = function() {
			envGrid.innerHTML = '';
			checkOrder.forEach(function(id) {
				envGrid.appendChild(E('div', { class: 'pb-diag-card' }, [
					E('div', { style: 'display:flex; align-items:center; font-weight:600; font-size:12.5px;' }, [
						E('span', { class: 'pb-diag-dot pb-diag-dot-pending' }),
						tr(lang, 'diag_chk_' + id)
					]),
					E('div', { style: 'margin-top:4px; font-size:12px; opacity:0.8;' }, tr(lang, 'diag_checking'))
				]));
			});
		};

		var diagNfqBtn = null;
		var syncDiagNfqBtn = function() {
			if (!diagNfqBtn) return;
			var nfqSt = self._nfqInstall;
			var isRun = (nfqSt.status === 'running');
			var isFail = (nfqSt.status === 'failed');
			diagNfqBtn.disabled = isRun;
			diagNfqBtn.textContent = isRun
				? tr(lang, 'nfq_installing_btn')
				: (isFail ? tr(lang, 'nfq_retry_btn') : tr(lang, 'nfq_install_btn'));
		};
		state.onNfqInstallUpdate = syncDiagNfqBtn;

		var renderEnvChecks = function(res) {
			envGrid.innerHTML = '';
			diagNfqBtn = null;
			var map = {};
			if (res && Array.isArray(res.checks)) {
				res.checks.forEach(function(c) {
					if (c && c.id) map[c.id] = c;
				});
			}
			checkOrder.forEach(function(id) {
				var c = map[id] || { status: 'warn', summary_zh: '-', summary_en: '-', detail: '' };
				var st = (c.status === 'pass' || c.status === 'warn' || c.status === 'fail') ? c.status : 'warn';
				var txt = (lang === 'en') ? (c.summary_en || c.summary_zh || '-') : (c.summary_zh || c.summary_en || '-');
				var cleanDetail = c.detail ? sanitizeDiagText(c.detail) : '';
				var cardBody = [
					E('div', { style: 'display:flex; align-items:center; justify-content:space-between; gap:6px; font-weight:600; font-size:12.5px;' }, [
						E('span', { style: 'display:flex; align-items:center; min-width:0;' }, [
							E('span', { class: 'pb-diag-dot pb-diag-dot-' + st }),
							tr(lang, 'diag_chk_' + id)
						]),
						E('span', { style: 'font-size:11px; opacity:0.85; flex-shrink:0;' }, tr(lang, 'diag_st_' + st))
					]),
					E('div', { style: 'margin-top:4px; font-size:12px; word-break:break-word;' }, txt)
				];
				var pm = (self.statusData && self.statusData.pkg_mgr) ? self.statusData.pkg_mgr : 'none';
				if (id === 'host_guard' && st === 'fail' && String(c.detail || '').indexOf('nfqueue=0') !== -1 && pm !== 'none') {
					diagNfqBtn = E('button', {
						type: 'button',
						class: 'btn cbi-button cbi-button-action',
						style: 'margin-top:6px; padding:2px 8px; font-size:11.5px;',
						click: function() { self.startInstallNfqueue(); }
					}, tr(lang, 'nfq_install_btn'));
					syncDiagNfqBtn();
					cardBody.push(diagNfqBtn);
				}
				var card = E('div', { class: 'pb-diag-card pb-diag-' + st, title: cleanDetail }, cardBody);
				envGrid.appendChild(card);
			});
		};

		var renderSteps = function(steps) {
			stepsGrid.innerHTML = '';
			steps.forEach(function(s) {
				var cls = 'pb-diag-step';
				if (s.status === 'pass') cls += ' pb-diag-pass';
				else if (s.status === 'fail') cls += ' pb-diag-fail';
				else if (s.status === 'active') cls += ' pb-diag-active';
				stepsGrid.appendChild(E('div', { class: cls }, [
					E('div', { style: 'font-size:11.5px; opacity:0.82;' }, s.label),
					E('div', { style: 'margin-top:4px; font-size:12.5px; font-weight:600; font-family:monospace;' }, s.value)
				]));
			});
		};

		var renderVerdict = function(v) {
			verdictBox.innerHTML = '';
			if (!v) {
				verdictBox.style.display = 'none';
				return;
			}
			var cls = 'pb-diag-card ' + (v.level === 'pass' ? 'pb-diag-pass' : (v.level === 'warn' ? 'pb-diag-warn' : 'pb-diag-fail'));
			var children = [
				E('div', { style: 'font-weight:700; font-size:13px;' }, v.title),
				E('div', { style: 'margin-top:4px; font-size:12.5px; line-height:1.45;' }, v.desc)
			];
			if (v.canSwitchCompat) {
				var swBtn = E('button', {
					type: 'button',
					class: 'btn cbi-button cbi-button-action',
					style: 'margin-top:8px;',
					click: function() {
						swBtn.disabled = true;
						swBtn.textContent = tr(lang, 'diag_switching_mode');
						callAction('switch_mode', 'compat', 0).then(function(r) {
							if (r && r.ok) {
								self.syncFormOptionUI('mode', 'compat');
								ui.addNotification(null, E('p', {}, tr(lang, 'diag_switch_ok')), 'info');
								return runStatic();
							}
							ui.addNotification(null, E('p', {}, actionErrorText(lang, r && r.error)), 'error');
						}).catch(function(err) {
							ui.addNotification(null, E('p', {}, tr(lang, 'rpc_err', err.message || err)), 'error');
						}).then(function() {
							swBtn.disabled = false;
							swBtn.textContent = tr(lang, 'diag_switch_compat');
							return callStatus().then(function(st) {
								self.updateStatusUI(st);
								state.busyStatus = st || {};
								updateStartAvailability(st, null);
							});
						});
					}
				}, tr(lang, 'diag_switch_compat'));
				children.push(swBtn);
			}
			verdictBox.appendChild(E('div', { class: cls }, children));
			verdictBox.style.display = '';
		};

		var clearCooldownTimer = function() {
			if (state.cooldownTimer) {
				clearInterval(state.cooldownTimer);
				state.cooldownTimer = null;
			}
		};

		var clearTimers = function() {
			try {
				if (state.pollTimer) { clearTimeout(state.pollTimer); state.pollTimer = null; }
				if (state.tickTimer) { clearInterval(state.tickTimer); state.tickTimer = null; }
				clearCooldownTimer();
			} catch (e) {}
		};

		var updateStartAvailability = function(st, df) {
			clearCooldownTimer();
			if (state.starting) {
				startBtn.disabled = true;
				startBtn.style.display = '';
				stopBtn.style.display = 'none';
				busyHintEl.style.display = 'none';
				return;
			}
			if (state.running) {
				startBtn.style.display = 'none';
				stopBtn.style.display = '';
				busyHintEl.style.display = 'none';
				return;
			}
			startBtn.style.display = '';
			stopBtn.style.display = 'none';
			if (!self._hasValidDiagIPs(st)) {
				startBtn.disabled = true;
				busyHintEl.textContent = tr(lang, 'diag_no_ip_hint');
				busyHintEl.style.display = '';
				return;
			}
			if (self._isStreamingActive(st)) {
				startBtn.disabled = true;
				busyHintEl.textContent = tr(lang, 'diag_streaming_busy');
				busyHintEl.style.display = '';
				return;
			}
			var cd = self._cooldownRemainingSec(st, df);
			if (cd > 0) {
				startBtn.disabled = true;
				busyHintEl.textContent = tr(lang, 'diag_cooldown_hint', String(cd));
				busyHintEl.style.display = '';
				var cdUntilMs = Date.now() + cd * 1000;
				state.cooldownTimer = setInterval(function() {
					if (!state.open || !envGrid.isConnected || state.running) {
						clearCooldownTimer();
						return;
					}
					var left = Math.ceil((cdUntilMs - Date.now()) / 1000);
					if (left <= 0) {
						clearCooldownTimer();
						updateStartAvailability(state.busyStatus, null);
					} else {
						busyHintEl.textContent = tr(lang, 'diag_cooldown_hint', String(left));
					}
				}, 1000);
				return;
			}
			startBtn.disabled = false;
			busyHintEl.style.display = 'none';
		};

		state.onStatusUpdate = function(st) {
			if (!state.open || !envGrid.isConnected) {
				closeModal();
				return;
			}
			state.busyStatus = st || {};
			if (!state.running && !state.starting) {
				updateStartAvailability(state.busyStatus, state.latestDf);
			}
		};

		var finishTrace = function(keepRunning, verdict, timedOut) {
			if (!state.running) return;
			state.running = false;
			clearTimers();
			progressWrap.style.display = 'none';
			statusLine.textContent = '';
			if (verdict) {
				state.verdict = verdict;
				renderSteps(buildDiagSteps(lang, state.latestDf, verdict, !!timedOut));
				renderVerdict(verdict);
			}
			var doKeep = keepRunning ? 1 : 0;
			var needStopCall = state.tempStarted;
			state.tempStarted = false;
			Promise.resolve().then(function() {
				if (needStopCall) {
					return callAction('diag_stop', '', doKeep).catch(function() {});
				}
			}).then(function() {
				return callStatus().then(function(st) {
					self.updateStatusUI(st);
					state.busyStatus = st || {};
					updateStartAvailability(st, state.latestDf);
					if (st && st.config && st.config.enabled !== undefined) {
						self.syncEnabledUI(st.config.enabled);
					}
				}).catch(function() {
					updateStartAvailability(state.busyStatus, state.latestDf);
				});
			});
		};

		var runStatic = function() {
			recheckBtn.disabled = true;
			renderEnvPlaceholder();
			return callDiagStatic().then(function(res) {
				if (!state.open) return;
				state.staticData = res || null;
				renderEnvChecks(res);
			}).catch(function() {
				if (!state.open) return;
				envGrid.innerHTML = '';
				envGrid.appendChild(E('div', { class: 'pb-diag-card pb-diag-fail', style: 'grid-column:1 / -1;' }, tr(lang, 'diag_env_load_err')));
			}).then(function() {
				recheckBtn.disabled = false;
			});
		};
		state.runStatic = runStatic;

		var schedulePoll = function() {
			if (!state.running || !state.open) return;
			state.pollTimer = setTimeout(function() {
				state.pollTimer = null;
				if (!state.running || !state.open) return;
				if (!envGrid.isConnected) {
					closeModal();
					return;
				}
				callDiagPoll().then(function(p) {
					if (!state.running || !state.open) return;
					if (!envGrid.isConnected) {
						closeModal();
						return;
					}
					p = p || {};
					state.latestLog = p.log || state.latestLog;
					var eng = p.engine || {};

					if (!p.running || eng.state === 'error' || eng.state === 'out_of_lan') {
						var errDetail = eng.detail || (p.running ? (eng.state || 'error') : 'process_exited');
						finishTrace(false, {
							code: 'engine_error',
							level: 'fail',
							title: tr(lang, 'diag_res_engine_err_title'),
							desc: tr(lang, 'diag_res_engine_err_desc', errDetail),
							failStep: 0,
							canSwitchCompat: false
						}, false);
						return;
					}

					var rawDf = p.diag_funnel || null;
					var freshDf = (rawDf && numVal(rawDf.ts) >= state.startedTs) ? rawDf : null;
					if (freshDf) {
						state.latestDf = freshDf;
						if (hasDiagActivity(freshDf)) {
							var nowMs = Date.now();
							if ((state.deadlineMs - nowMs) < 20000 && state.deadlineMs < state.maxDeadlineMs) {
								state.deadlineMs = Math.min(state.maxDeadlineMs, nowMs + 20000);
								state.windowMs = Math.max(state.windowMs, state.deadlineMs - nowMs);
							}
						}
						if (freshDf.phase === 'burst_progress' || freshDf.phase === 'l3_miss') {
							// burst_progress and l3_miss are non-final; wait for l3_active or timeout.
							renderSteps(buildDiagSteps(lang, freshDf, freshDf.phase === 'l3_miss' ? evaluateDiagFunnel(lang, freshDf, false) : null, false));
							schedulePoll();
							return;
						}
						var v = evaluateDiagFunnel(lang, freshDf, false);
						renderSteps(buildDiagSteps(lang, freshDf, v, false));
						if (isDiagFinalEvent(freshDf) && v) {
							var connected = isDiagConnectedEvent(freshDf, eng);
							state.connected = connected;
							finishTrace(connected, v, false);
							return;
						}
					} else if (isDiagConnectedEvent(null, eng)) {
						state.connected = true;
						finishTrace(true, {
							code: 'ok_enhanced',
							level: 'pass',
							title: tr(lang, 'diag_res_ok_title'),
							desc: tr(lang, 'diag_res_ok_desc'),
							failStep: -1,
							canSwitchCompat: false
						}, false);
						return;
					}

					schedulePoll();
				}).catch(function() {
					if (state.running && state.open) schedulePoll();
				});
			}, 1500);
		};

		var startTrace = function() {
			if (state.starting || state.running) return;
			state.starting = true;
			clearCooldownTimer();
			startBtn.disabled = true;
			state.verdict = null;
			state.latestDf = null;
			state.connected = false;
			renderVerdict(null);
			renderSteps(buildDiagSteps(lang, null, null, false));
			callAction('diag_start', '', 0).then(function(res) {
				state.starting = false;
				if (!state.open || !envGrid.isConnected) {
					if (res && res.ok && res.temp_started) {
						callAction('diag_stop', '', 0).catch(function() {});
					}
					return;
				}
				if (!res || !res.ok) {
					updateStartAvailability(state.busyStatus, null);
					renderVerdict({
						code: 'start_failed',
						level: 'fail',
						title: tr(lang, 'diag_res_engine_err_title'),
						desc: actionErrorText(lang, res && res.error),
						failStep: 0,
						canSwitchCompat: false
					});
					return;
				}
				state.running = true;
				state.tempStarted = !!res.temp_started;
				state.startedTs = numVal(res.started_ts);
				var nowMs = Date.now();
				state.windowMs = 60000;
				state.deadlineMs = nowMs + state.windowMs;
				state.maxDeadlineMs = nowMs + 80000;
				progressWrap.style.display = '';
				progressBar.style.width = '100%';
				updateStartAvailability(state.busyStatus, null);

				state.tickTimer = setInterval(function() {
					if (!state.running || !state.open) return;
					if (!envGrid.isConnected) {
						closeModal();
						return;
					}
					var remainMs = state.deadlineMs - Date.now();
					if (remainMs <= 0) {
						var tv = evaluateDiagFunnel(lang, state.latestDf, true);
						var conn = isDiagConnectedEvent(state.latestDf, null);
						finishTrace(conn, tv, true);
						return;
					}
					var denom = state.windowMs > 0 ? state.windowMs : 60000;
					var pct = Math.max(0, Math.min(100, (remainMs / denom) * 100));
					progressBar.style.width = pct.toFixed(1) + '%';
					var remainSec = Math.ceil(remainMs / 1000);
					statusLine.textContent = hasDiagActivity(state.latestDf)
						? tr(lang, 'diag_trace_active', String(remainSec))
						: tr(lang, 'diag_trace_waiting', String(remainSec));
				}, 250);

				schedulePoll();
			}).catch(function(err) {
				state.starting = false;
				if (!state.open) return;
				updateStartAvailability(state.busyStatus, null);
				renderVerdict({
					code: 'rpc_err',
					level: 'fail',
					title: tr(lang, 'diag_res_engine_err_title'),
					desc: tr(lang, 'rpc_err', err.message || err),
					failStep: 0,
					canSwitchCompat: false
				});
			});
		};

		var closeModal = function() {
			state.open = false;
			clearTimers();
			try {
				if (state.running || state.tempStarted) {
					var keep = state.connected ? 1 : 0;
					var needStop = state.tempStarted;
					state.running = false;
					state.tempStarted = false;
					if (needStop) {
						callAction('diag_stop', '', keep).catch(function() {});
					}
				}
			} catch (e) {}
			state.onNfqInstallUpdate = null;
			state.runStatic = null;
			self._diagState = null;
			try {
				var ov = document.getElementById('modal_overlay');
				if (ov && ov.classList) ov.classList.remove('pb-diag-overlay');
			} catch (e) {}
			try {
				ui.hideModal();
			} catch (e) {}
		};

		recheckBtn.addEventListener('click', runStatic);
		startBtn.addEventListener('click', startTrace);
		stopBtn.addEventListener('click', function() {
			finishTrace(state.connected, {
				code: 'cancelled',
				level: 'warn',
				title: tr(lang, 'diag_res_cancelled_title'),
				desc: tr(lang, 'diag_res_cancelled_desc'),
				failStep: -1,
				canSwitchCompat: false
			}, false);
		});
		copyBtn.addEventListener('click', function() {
			var txt = buildDiagCopyReport(state.staticData, state.latestDf, state.verdict, state.latestLog, self.statusData && self.statusData.version);
			var doneOk = function() { copyMsg.textContent = tr(lang, 'diag_copy_ok'); };
			var doneFail = function() { copyMsg.textContent = tr(lang, 'diag_copy_fail'); };
			if (navigator.clipboard && navigator.clipboard.writeText) {
				navigator.clipboard.writeText(txt).then(doneOk, function() {
					var ta = document.createElement('textarea');
					ta.value = txt;
					ta.style.position = 'fixed';
					ta.style.left = '-9999px';
					document.body.appendChild(ta);
					ta.select();
					try { document.execCommand('copy') ? doneOk() : doneFail(); } catch (e) { doneFail(); }
					document.body.removeChild(ta);
				});
			} else {
				var ta = document.createElement('textarea');
				ta.value = txt;
				ta.style.position = 'fixed';
				ta.style.left = '-9999px';
				document.body.appendChild(ta);
				ta.select();
				try { document.execCommand('copy') ? doneOk() : doneFail(); } catch (e) { doneFail(); }
				document.body.removeChild(ta);
			}
		});
		closeBtn.addEventListener('click', closeModal);

		renderEnvPlaceholder();
		renderSteps(buildDiagSteps(lang, null, null, false));
		updateStartAvailability(this.statusData || {}, null);

		ui.showModal(tr(lang, 'diag_modal_title'), [
			unsavedBar,
			E('div', { style: 'margin-bottom:14px;' }, [
				E('div', { style: 'display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;' }, [
					E('strong', { style: 'font-size:13.5px;' }, tr(lang, 'diag_env_title')),
					recheckBtn
				]),
				envGrid
			]),
			E('div', { style: 'border-top:1px solid rgba(125,125,125,0.22); padding-top:12px;' }, [
				E('div', { style: 'display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;' }, [
					E('strong', { style: 'font-size:13.5px;' }, tr(lang, 'diag_trace_title')),
					E('div', { style: 'display:flex; gap:8px;' }, [startBtn, stopBtn])
				]),
				guideEl,
				busyHintEl,
				progressWrap,
				statusLine,
				stepsGrid,
				verdictBox
			]),
			E('div', { style: 'border-top:1px solid rgba(125,125,125,0.22); margin-top:14px; padding-top:10px; display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;' }, [
				E('div', { style: 'display:flex; align-items:center; flex-wrap:wrap; gap:6px;' }, [
					copyBtn,
					E('span', { style: 'font-size:11.5px; opacity:0.72;' }, tr(lang, 'diag_privacy_note')),
					copyMsg
				]),
				closeBtn
			])
		], 'pb-diag-modal');
		try {
			var overlayEl = document.getElementById('modal_overlay');
			if (overlayEl && overlayEl.classList) overlayEl.classList.add('pb-diag-overlay');
		} catch (e) {}

		runStatic();
		callStatus().then(function(st) {
			if (!state.open) return;
			self.updateStatusUI(st);
			state.busyStatus = st || {};
			updateStartAvailability(st, state.latestDf);
		}).catch(function() {});
	},

	render: function(data) {
		var self = this;
		this._reloadAfterApply = false;
		if (!this._uciAppliedBound) {
			this._uciAppliedBound = true;
			document.addEventListener('uci-applied', function() {
				if (self._reloadAfterApply) {
					self._reloadAfterApply = false;
					window.location.reload();
				}
			});
		}
		var initStatus = data[0] || {};
		var ifaceRes = data[1] || { ifaces: [] };

		var uciLang = uci.get('portalbitrate', 'main', 'lang');
		if (!uciLang && initStatus.config && initStatus.config.lang) {
			uciLang = initStatus.config.lang;
		}
		this.lang = (uciLang === 'en') ? 'en' : 'zh';

		this.statusEls.badge = E('span', {
			style: 'display:inline-block;padding:2px 10px;border-radius:999px;color:#fff;font-weight:600;font-size:12px;margin-right:10px;'
		}, tr(this.lang, 'checking'));
		this.statusEls.meta = E('span', { style: 'font-family: monospace; font-size: 12px;' }, '');
		this.statusEls.detail = E('div', { style: 'margin-top: 6px; font-weight: 500;' }, '');
		this.statusEls.warns = E('div', {});
		this.statusEls.nfqBanner = E('div', { style: 'display:none;' });
		this._nfqBannerKey = '';
		this.statusEls.log = E('pre', {
			style: 'margin-top: 8px; max-height: 180px; overflow: auto; padding: 10px; background: rgba(0,0,0,0.05); border-radius: 4px; font-size: 12px; white-space: pre-wrap;'
		}, '');

		var logoStyle = 'width:42px; height:42px; border-radius:10px; flex-shrink:0; object-fit:contain;';
		ensureHeaderStyles();
		var logoLightImg = E('img', {
			src: L.resource('view/portalbitrate/logo-light.png'),
			alt: 'PS Portal High Bitrate',
			style: logoStyle + ' display:none;'
		});
		var logoDarkImg = E('img', {
			src: L.resource('view/portalbitrate/logo.png'),
			alt: 'PS Portal High Bitrate',
			style: logoStyle
		});
		var headerNode = E('div', {
			class: 'cbi-section-node',
			style: 'padding: 0; display:flex; align-items:center; gap:12px;'
		}, [
			logoLightImg,
			logoDarkImg,
			E('div', { style: 'min-width:0;' }, [
				E('div', { style: 'display:flex; align-items:center; flex-wrap:wrap; gap:8px;' }, [
					E('span', { style: 'font-size:16px; font-weight:700; line-height:1.3;' }, tr(this.lang, 'title')),
					createGithubVersionLink(initStatus.version || '0.1.1')
				]),
				E('div', { style: 'margin-top:2px; opacity:0.82; font-size:12.5px; line-height:1.45;' }, tr(this.lang, 'subtitle'))
			])
		]);
		var headerBox = E('div', {
			class: 'cbi-section',
			style: 'margin-top: 0; margin-bottom: 1rem; padding: 12px 16px;'
		}, [headerNode]);

		var everConnected = !!headerBox.isConnected;
		var rafPending = false;
		var postTimer = null;
		var themeObserver = null;
		var colorSchemeMql = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
		var applyThemeLogo = function() {
			var dark = isDarkTheme(headerNode);
			logoDarkImg.style.display = dark ? '' : 'none';
			logoLightImg.style.display = dark ? 'none' : '';
		};
		var cleanupWatchers = function() {
			if (themeObserver) {
				themeObserver.disconnect();
				themeObserver = null;
			}
			if (postTimer) {
				clearTimeout(postTimer);
				postTimer = null;
			}
			if (colorSchemeMql) {
				if (colorSchemeMql.removeEventListener)
					colorSchemeMql.removeEventListener('change', scheduleCheck);
				else if (colorSchemeMql.removeListener)
					colorSchemeMql.removeListener(scheduleCheck);
			}
		};
		var runThemeCheck = function() {
			rafPending = false;
			if (headerBox.isConnected) {
				everConnected = true;
			} else if (everConnected) {
				cleanupWatchers();
				return;
			}
			applyThemeLogo();
		};
		var scheduleCheck = function() {
			if (!rafPending) {
				rafPending = true;
				if (typeof window.requestAnimationFrame === 'function')
					window.requestAnimationFrame(runThemeCheck);
				else
					setTimeout(runThemeCheck, 16);
			}
			if (postTimer)
				clearTimeout(postTimer);
			postTimer = setTimeout(function() {
				postTimer = null;
				runThemeCheck();
			}, 260);
		};
		applyThemeLogo();
		scheduleCheck();
		if (typeof window.MutationObserver === 'function') {
			themeObserver = new MutationObserver(function() {
				if (headerBox.isConnected) {
					everConnected = true;
				} else if (everConnected) {
					cleanupWatchers();
					return;
				}
				scheduleCheck();
			});
			var obsOpts = {
				attributes: true,
				attributeFilter: ['class', 'data-theme', 'data-darkmode', 'data-theme-mode', 'data-mode', 'style']
			};
			if (document.documentElement)
				themeObserver.observe(document.documentElement, obsOpts);
			if (document.body)
				themeObserver.observe(document.body, obsOpts);
		}
		if (colorSchemeMql) {
			if (colorSchemeMql.addEventListener)
				colorSchemeMql.addEventListener('change', scheduleCheck);
			else if (colorSchemeMql.addListener)
				colorSchemeMql.addListener(scheduleCheck);
		}

		var statusBox = E('div', { class: 'cbi-section' }, [
			E('h3', {}, tr(this.lang, 'runtime_status')),
			E('div', { class: 'cbi-section-node', style: 'padding: 12px;' }, [
				E('div', { style: 'display:flex; flex-wrap:wrap; align-items:center; gap:8px;' }, [
					this.statusEls.badge,
					this.statusEls.meta
				]),
				this.statusEls.detail,
				this.statusEls.warns,
				this.statusEls.nfqBanner,
				E('div', { style: 'margin-top: 12px; display:flex; flex-wrap:wrap; gap:8px;' }, [
					E('button', {
						type: 'button',
						class: 'btn cbi-button cbi-button-apply',
						click: ui.createHandlerFn(this, function() { return self.handleControl('start'); })
					}, tr(this.lang, 'start_service')),
					E('button', {
						type: 'button',
						class: 'btn cbi-button cbi-button-action',
						click: ui.createHandlerFn(this, function() { return self.handleControl('restart'); })
					}, tr(this.lang, 'restart_service')),
					E('button', {
						type: 'button',
						class: 'btn cbi-button cbi-button-reset',
						click: ui.createHandlerFn(this, function() { return self.handleControl('stop'); })
					}, tr(this.lang, 'stop_service')),
					E('button', {
						type: 'button',
						class: 'btn cbi-button',
						click: ui.createHandlerFn(this, 'openDiagModal')
					}, tr(this.lang, 'diag_btn')),
					E('button', {
						type: 'button',
						class: 'btn cbi-button',
						click: ui.createHandlerFn(this, 'handleExportDiag')
					}, tr(this.lang, 'export_diag')),
					E('button', {
						type: 'button',
						class: 'btn cbi-button',
						click: ui.createHandlerFn(this, function() { return self.handleControl('clear_log'); })
					}, tr(this.lang, 'clear_log'))
				]),
				E('details', {
					style: 'margin-top: 12px;',
					toggle: function(ev) {
						if (ev.currentTarget && ev.currentTarget.open && self.statusEls.log) {
							var el = self.statusEls.log;
							el.scrollTop = el.scrollHeight;
							requestAnimationFrame(function() {
								el.scrollTop = el.scrollHeight;
							});
						}
					}
				}, [
					E('summary', { style: 'cursor:pointer; font-weight:500;' }, tr(this.lang, 'engine_log')),
					this.statusEls.log
				])
			])
		]);

		var m = new form.Map('portalbitrate');
		this.formMap = m;

		var s = m.section(form.NamedSection, 'main', 'portalbitrate', tr(this.lang, 'settings_title'));
		s.addremove = false;
		s.anonymous = false;

		var o = s.option(form.Flag, 'enabled', tr(this.lang, 'enable_label'), tr(this.lang, 'enable_desc'));
		o.rmempty = false;

		o = s.option(form.ListValue, 'lang', tr(this.lang, 'lang_label'), tr(this.lang, 'lang_desc'));
		o.value('zh', '简体中文');
		o.value('en', 'English');
		o.default = 'zh';
		o.rmempty = false;

		o = s.option(form.ListValue, 'iface', tr(this.lang, 'iface_label'), tr(this.lang, 'iface_desc'));
		var seenIf = {};
		var curIf = uci.get('portalbitrate', 'main', 'iface') || 'br-lan';
		var ifList = Array.isArray(ifaceRes.ifaces) ? ifaceRes.ifaces : [];
		ifList.forEach(function(item) {
			if (item && item.name) {
				seenIf[item.name] = true;
				o.value(item.name, item.cidr ? (item.name + ' (' + item.cidr + ')') : item.name);
			}
		});
		if (!seenIf['br-lan']) o.value('br-lan', 'br-lan');
		if (curIf && !seenIf[curIf] && curIf !== 'br-lan') o.value(curIf, curIf);
		o.default = 'br-lan';

		o = s.option(form.Value, 'ps5_ip', tr(this.lang, 'ps5_ip_label'));
		o.datatype = 'ip4addr';
		o.placeholder = '192.168.50.10';

		o = s.option(form.Value, 'portal_ip', tr(this.lang, 'portal_ip_label'));
		o.datatype = 'ip4addr';
		o.placeholder = '192.168.50.20';

		o = s.option(form.ListValue, 'bitrate', tr(this.lang, 'bitrate_label'));
		o.value('65M', '65 Mbps');
		o.value('100M', tr(this.lang, 'bitrate_100_rec'));
		o.value('200M', '200 Mbps');
		o.default = '100M';

		o = s.option(form.ListValue, 'mode', tr(this.lang, 'mode_label'), tr(this.lang, 'mode_desc'));
		o.value('direct', tr(this.lang, 'mode_direct'));
		o.value('compat', tr(this.lang, 'mode_compat'));
		o.default = 'direct';

		o = s.option(form.Flag, 'stream_track', tr(this.lang, 'stream_track_label'), tr(this.lang, 'stream_track_desc'));
		o.default = '1';
		o.rmempty = false;
		o.depends('mode', 'direct');

		o = s.option(form.Flag, 'debug', tr(this.lang, 'debug_label'), tr(this.lang, 'debug_desc'));
		o.default = '0';

		this.updateStatusUI(initStatus);

		poll.add(function() {
			return callStatus().then(function(st) {
				self.updateStatusUI(st);
			});
		}, 3);

		return m.render().then(function(formEl) {
			return E('div', {}, [headerBox, statusBox, formEl]);
		});
	}
});
