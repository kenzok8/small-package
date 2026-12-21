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
	params: ['op'],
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
		rpc_err: 'RPC 调用异常：%s',
		diag_err: '导出诊断报告失败：%s'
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
		rpc_err: 'RPC error: %s',
		diag_err: 'Failed to export diagnostics: %s'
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
	if (code === 'start_failed') return tr(lang, 'err_start_failed');
	return tr(lang, 'action_fail');
}

return view.extend({
	lang: 'zh',
	statusData: {},
	formMap: null,
	statusEls: {},

	load: function() {
		return Promise.all([
			L.resolveDefault(callStatus(), {}),
			L.resolveDefault(callIfaces(), { ifaces: [] }),
			uci.load('portalbitrate')
		]);
	},

	syncEnabledUI: function(enabledVal) {
		if (this.formMap) {
			var opts = this.formMap.lookupOption('enabled', 'main');
			if (opts && opts[0]) {
				var el = opts[0].getUIElement('main');
				if (el) el.setValue(enabledVal === '1' ? '1' : '0');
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
				' | v' + (st.version || '0.0.2');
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
		return this.super('handleSaveApply', [ev, mode]).then(function() {
			var nextLang = uci.get('portalbitrate', 'main', 'lang') === 'en' ? 'en' : 'zh';
			self._reloadAfterApply = (nextLang !== prevLang);
		});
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
		this.statusEls.log = E('pre', {
			style: 'margin-top: 8px; max-height: 180px; overflow: auto; padding: 10px; background: rgba(0,0,0,0.05); border-radius: 4px; font-size: 12px; white-space: pre-wrap;'
		}, '');

		var logoStyle = 'width:42px; height:42px; border-radius:10px; flex-shrink:0; object-fit:contain;';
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
					E('span', {
						style: 'display:inline-block; padding:1px 8px; border-radius:999px; font-size:12px; font-family:monospace; background:rgba(125,125,125,0.16);'
					}, 'v' + (initStatus.version || '0.0.2'))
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
