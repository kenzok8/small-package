// SPDX-License-Identifier: GPL-3.0-only

'use strict';
'require fs';
'require network';
'require poll';
'require ui';
'require view';
'require view.honk.rpc as honk';

const PROBE_BIN = '/usr/share/luci-app-honk/proxy-check.sh';
const PROBE_TARGETS = [
	{
		id: 'bytedance',
		labelKey: 'ByteDance',
		icon: 'data:image/svg+xml;utf8,' + encodeURIComponent(
			'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect x="12" y="14" width="7" height="36" rx="3.5" fill="#3B82F6"/><rect x="23" y="20" width="7" height="30" rx="3.5" fill="#2563EB" opacity=".92"/><rect x="34" y="10" width="7" height="40" rx="3.5" fill="#2563EB" opacity=".96"/><path d="M46 25c3.3 0 6 2.7 6 6s-2.7 6-6 6h-2v-12h2z" fill="#1D4ED8"/></svg>'
		)
	},
	{
		id: 'youtube',
		labelKey: 'YouTube',
		icon: 'data:image/svg+xml;utf8,' + encodeURIComponent(
			'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect x="10" y="18" width="44" height="28" rx="9" fill="#FF0000"/><path d="M28 24l14 8-14 8z" fill="#FFFFFF"/></svg>'
		)
	}
];

function probeGrade(item) {
	if (!item)
		return { tone: 'pending', bars: 0, text: _('Testing…'), offline: false };
	if (!item.ok)
		return {
			tone: 'red',
			bars: 1,
			text: item.code === '000' ? _('timeout') : 'HTTP ' + item.code,
			offline: true
		};
	if (item.ms <= 400)
		return { tone: 'green', bars: 4, text: item.ms + 'ms', offline: false };
	if (item.ms <= 800)
		return { tone: 'warn', bars: 3, text: item.ms + 'ms', offline: false };
	return { tone: 'red', bars: 2, text: item.ms + 'ms', offline: false };
}

function renderProbeSignal(grade) {
	const bars = [];
	for (let i = 0; i < 4; i++)
		bars.push(E('i', { 'class': i < grade.bars ? 'active' : '' }));
	return E('span', {
		'class': 'honk-signal honk-signal-' + grade.tone + (grade.offline ? ' honk-signal-offline' : '')
	}, bars);
}

function renderProbeStrip(state) {
	if (!state.open)
		return null;
	if (state.error)
		return E('div', { 'class': 'honk-probe-grid' }, [
			E('div', { 'class': 'honk-probe-card is-err' }, [
				E('span', { 'class': 'honk-probe-name' }, _('Connectivity check failed'))
			])
		]);
	return E('div', { 'class': 'honk-probe-grid' }, PROBE_TARGETS.map(function(target) {
		const item = state.rows ? state.rows[target.id] : null;
		const grade = probeGrade(item);
		const cls = !item ? 'is-pending' : (item.ok ? 'is-ok' : 'is-err');
		const label = target.labelKey === 'ByteDance' ? _('ByteDance') : target.labelKey;
		return E('div', { 'class': 'honk-probe-card ' + cls }, [
			E('img', { 'class': 'honk-probe-icon', 'src': target.icon, 'alt': label }),
			E('span', { 'class': 'honk-probe-name' }, label),
			E('span', { 'class': 'honk-probe-val honk-tone-' + grade.tone }, grade.text),
			renderProbeSignal(grade)
		]);
	}));
}

function getNetworkNames(networks) {
	if (!networks)
		return [];

	const list = Array.isArray(networks) ? networks : Object.keys(networks).map(function(key) { return networks[key]; });
	return list.map(function(net) {
		if (net && typeof net.getName === 'function')
			return net.getName();
		if (net && typeof net.name === 'string')
			return net.name;
		return typeof net === 'string' ? net : '';
	}).filter(function(name, index, names) {
		return !!name && names.indexOf(name) === index;
	}).sort();
}

function metaItem(label, value) {
	return E('span', { 'class': 'honk-meta-item' }, [
		E('span', { 'class': 'honk-meta-label' }, label),
		value == null || value === '' ? '—' : String(value)
	]);
}

function field(label, control, help) {
	/* 说明文字放进控件列下方，两栏布局时才不会挤到右边去 */
	const controlId = control.id || (control.querySelector && control.querySelector('input, select, textarea') || {}).id;
	const cell = E('div', { 'class': 'cbi-value-field' }, [ control ]);
	if (help)
		cell.appendChild(E('div', { 'class': 'cbi-value-description honk-note' }, help));
	return E('div', { 'class': 'cbi-value' }, [
		E('label', { 'class': 'cbi-value-title', 'for': controlId || null }, label),
		cell
	]);
}

function captureFields(root) {
	const values = {};
	Array.prototype.forEach.call(root.querySelectorAll('input, select, textarea'), function(input) {
		const key = input.id || input.name;
		if (!key)
			return;

		values[key] = {
			value: input.value,
			checked: input.checked,
			focused: document.activeElement === input,
			selectionStart: typeof input.selectionStart === 'number' ? input.selectionStart : null,
			selectionEnd: typeof input.selectionEnd === 'number' ? input.selectionEnd : null
		};
	});
	return values;
}

function restoreFields(root, values) {
	Object.keys(values).forEach(function(key) {
		const input = root.querySelector('#%s'.format(key));
		if (!input || input.type === 'file')
			return;

		input.value = values[key].value;
		input.checked = values[key].checked;
		/* 自绘开关听的是 change，回填不会自己触发。 */
		if (input.classList.contains('honk-switch-input'))
			input.dispatchEvent(new Event('change'));
		if (values[key].focused) {
			input.focus();
			if (values[key].selectionStart !== null && typeof input.setSelectionRange === 'function')
				input.setSelectionRange(values[key].selectionStart, values[key].selectionEnd);
		}
	});
}

return view.extend({
	handleSave: null,
	handleSaveApply: null,
	handleReset: null,

	load: function() {
		return Promise.all([
			honk.status().then(function(status) { return { status: status }; }).catch(function(error) { return { error: error.message || String(error) }; }),
			honk.lanCandidates().then(function(result) { return { candidates: (result && result.candidates) || [] }; }).catch(function() { return { candidates: [] }; })
		]).then(function(results) {
			return Object.assign({}, results[0], results[1]);
		});
	},

	render: function(data) {
		honk.installStyles();
		const page = E('div', { 'class': 'cbi-map honk-page' });
		const statusArea = E('div');
		const actionMessage = E('p', { 'class': 'honk-status-msg', 'role': 'status' }, '');
		let currentStatus = data.status;
		/* 表单加载时的配置摘要；自动刷新后仍用它，避免拿新 SHA 提交旧表单值。 */
		let formSnapshotSha = null;
		let busy = false;
		let settingsBusy = false;
		const probeState = { open: false, running: false, rows: null, error: false };

		function runConnectivityProbe() {
			if (probeState.running)
				return;
			probeState.open = true;
			probeState.running = true;
			probeState.rows = null;
			probeState.error = false;
			renderStatus(currentStatus, null);
			fs.exec(PROBE_BIN, [ 'matrix' ]).then(function(res) {
				const parsed = {};
				String((res && res.stdout) || '').split('\n').forEach(function(line) {
					const rec = {};
					line.trim().split(/\s+/).forEach(function(tok) {
						const kv = tok.split('=');
						if (kv.length === 2)
							rec[kv[0]] = kv[1];
					});
					if (rec.id)
						parsed[rec.id] = { ok: rec.ok === '1', code: rec.code || '000', ms: Number(rec.ms || 0) };
				});
				if (!Object.keys(parsed).length)
					probeState.error = true;
				else
					probeState.rows = parsed;
			}).catch(function() {
				probeState.error = true;
			}).finally(function() {
				probeState.running = false;
				renderStatus(currentStatus, null);
			});
		}

		function renderStatus(status, error) {
			const fields = captureFields(statusArea);
			const focusedAction = statusArea.contains(document.activeElement) && document.activeElement.dataset.action;
			while (statusArea.firstChild)
				statusArea.removeChild(statusArea.firstChild);

			if (error) {
				statusArea.appendChild(E('div', { 'class': 'alert-message' }, _('Could not read Honk status.')));
				restoreFields(statusArea, fields);
				return;
			}

			currentStatus = status;
			const running = status.running === true;

			/* Status card */
			const badge = E('span', {
				'class': 'honk-badge %s'.format(running ? 'honk-badge--run' : 'honk-badge--stop')
			}, running ? _('Running') : _('Stopped'));

			const probeBtn = E('button', {
				'class': 'cbi-button honk-btn-subtle',
				'type': 'button',
				'data-action': 'probe'
			}, probeState.running ? _('Testing…') : _('Connectivity check'));
			probeBtn.disabled = probeState.running;
			probeBtn.addEventListener('click', function(ev) {
				ev.preventDefault();
				runConnectivityProbe();
			});

			const webUi = honk.localWebUi(status);
			const openDoona = E(webUi ? 'a' : 'button', {
				'class': 'cbi-button honk-btn-ext',
				'href': webUi || null,
				'target': webUi ? '_blank' : null,
				'rel': webUi ? 'noopener noreferrer' : null,
				'type': webUi ? null : 'button',
				'disabled': webUi ? null : true
			}, [ _('Open Doona'), E('span', { 'class': 'honk-ext-arrow', 'aria-hidden': 'true' }, ' ↗') ]);
			const clashUi = honk.localClashUi(status);
			const openClash = E(clashUi ? 'a' : 'button', {
				'class': 'cbi-button honk-btn-ext',
				'href': clashUi || null,
				'target': clashUi ? '_blank' : null,
				'rel': clashUi ? 'noopener noreferrer' : null,
				'type': clashUi ? null : 'button',
				'disabled': clashUi ? null : true
			}, [ _('Open Clash panel'), E('span', { 'class': 'honk-ext-arrow', 'aria-hidden': 'true' }, ' ↗') ]);

			const toggle = E('button', {
				'class': 'cbi-button ' + (running ? 'honk-btn-stop' : 'honk-btn-primary'),
				'type': 'button',
				'data-action': running ? 'stop' : 'start'
			}, running ? _('Stop') : _('Start'));
			toggle.disabled = busy;
			toggle.addEventListener('click', function(ev) {
				ev.preventDefault();
				runAction(running ? 'stop' : 'start');
			});

			const actions = [ probeBtn, openDoona, openClash ];
			if (running) {
				const restart = E('button', { 'class': 'cbi-button honk-btn-subtle', 'type': 'button', 'data-action': 'restart' }, _('Restart'));
				restart.disabled = busy;
				restart.addEventListener('click', function(ev) {
					ev.preventDefault();
					runAction('restart');
				});
				actions.push(restart);
			}
			actions.push(toggle);

			const statusCard = E('section', { 'class': 'honk-card honk-status-card' }, [
				E('div', { 'class': 'honk-card-head' }, [
					E('div', { 'class': 'honk-status-head-left' }, [
						E('h3', { 'class': 'honk-card-title' }, _('Status')),
						badge
					]),
					E('div', { 'class': 'honk-actions' }, actions)
				]),
				E('div', { 'class': 'honk-meta' }, [
					metaItem(_('Core version'), status.core_version),
					metaItem(_('Doona version'), status.doona_version),
					metaItem(_('Kernel'), status.kernel)
				])
			]);

			const probeStrip = renderProbeStrip(probeState);
			if (probeStrip)
				statusCard.appendChild(probeStrip);

			if (status.clash_api_enabled && running && !clashUi)
				statusCard.appendChild(E('p', { 'class': 'honk-note', 'role': 'status' }, status.clash_api_ready ? _('Zashboard is still downloading or unavailable.') : _('The Clash API listener is unavailable. Check the service logs.')));

			const errors = (Array.isArray(status.errors) ? status.errors : []).filter(function(token) {
				return token !== 'disabled' && token !== 'not_initialized' && token !== 'service_not_running';
			});
			if (errors.length)
				statusCard.appendChild(E('ul', { 'class': 'alert-message' }, errors.map(function(token) {
					return E('li', {}, honk.statusIssue(token));
				})));

			statusArea.appendChild(statusCard);
			statusArea.appendChild(renderServiceSettings(status));

			if (focusedAction) {
				const replacement = statusArea.querySelector('[data-action="%s"]'.format(focusedAction));
				if (replacement)
					replacement.focus();
			}
			restoreFields(statusArea, fields);
		}

		function splitAddress(value) {
			value = String(value || '');
			const at = value.lastIndexOf(':');
			if (at <= 0)
				return [ value, '' ];
			return [ value.slice(0, at), value.slice(at + 1) ];
		}

		function renderServiceSettings(status) {
			const card = E('section', { 'class': 'honk-card' });
			const form = E('form');
			const candidates = data.candidates || [];
			if (formSnapshotSha === null)
				formSnapshotSha = status.config_sha256 || '';
			const currentDevice = status.runtime_lan || status.lan_network || '';
			const listenParts = splitAddress(status.runtime_listen);
			const clashParts = splitAddress(status.clash_listen_addr);

			/* LAN 下拉按设备去重，值提交设备名；网络名只作说明。 */
			const lanSelect = E('select', { 'class': 'cbi-input-select', 'name': 'lan_device', 'id': 'honk-lan-device' });
			const seenDevice = {};
			candidates.forEach(function(c) {
				const dev = c.l3_device || c.device || '';
				if (!dev || seenDevice[dev])
					return;
				seenDevice[dev] = 1;
				/* 下拉只显示网络名，设备名和地址放 title，避免一行三段太挤。 */
				lanSelect.appendChild(E('option', { 'value': dev, 'title': '%s · %s'.format(dev, c.ipv4 || '—') }, c.network || dev));
			});
			if (currentDevice && !seenDevice[currentDevice])
				lanSelect.appendChild(E('option', { 'value': currentDevice }, currentDevice));
			if (currentDevice)
				lanSelect.value = currentDevice;
			if (!lanSelect.children.length)
				lanSelect.appendChild(E('option', { 'value': '' }, _('No network interfaces found')));

			const listenPortInput = E('input', { 'class': 'cbi-input-text', 'type': 'number', 'name': 'listen_port', 'id': 'honk-listen-port', 'min': '1', 'max': '65535', 'step': '1' });
			listenPortInput.value = listenParts[1] || (status.listen_port ? String(status.listen_port) : '9527');

			const clashEnabledInput = E('input', { 'type': 'checkbox', 'name': 'clash_api_enabled', 'id': 'honk-clash-enabled' });
			clashEnabledInput.checked = status.clash_api_enabled === true;
			const clashSwitch = honk.switchControl(clashEnabledInput);
			const clashPortInput = E('input', { 'class': 'cbi-input-text', 'type': 'number', 'name': 'clash_api_port', 'id': 'honk-clash-port', 'min': '1', 'max': '65535', 'step': '1' });
			clashPortInput.value = clashParts[1] || (status.clash_api_port ? String(status.clash_api_port) : '9090');
			const clashSecretInput = E('input', { 'class': 'cbi-input-password', 'type': 'password', 'name': 'clash_api_secret', 'id': 'honk-clash-secret', 'autocomplete': 'new-password', 'readonly': 'readonly' });
			clashSecretInput.addEventListener('focus', function() { clashSecretInput.removeAttribute('readonly'); });
			const clashClearInput = E('input', { 'type': 'checkbox', 'id': 'honk-clash-clear' });
			const clashClearSwitch = honk.switchControl(clashClearInput);
			const message = E('p', { 'class': 'honk-status-msg', 'role': 'status' }, '');
			const save = E('button', { 'class': 'cbi-button cbi-button-positive', 'type': 'submit' }, _('Save service settings'));

			/* 关闭时不丢绑定地址，只是禁用；重新打开仍用用户填过的值。 */
			function syncClashFields() {
				const on = clashEnabledInput.checked;
				clashPortInput.disabled = !on;
				clashSecretInput.disabled = !on;
				clashClearInput.disabled = !on;
			}
			clashEnabledInput.addEventListener('change', syncClashFields);
			syncClashFields();

			card.appendChild(E('h3', { 'class': 'honk-card-title' }, _('Service settings')));
			if (status.settings_owner !== 'file')
				card.appendChild(E('p', { 'class': 'honk-note' }, _('This configuration is managed by the panel. Saving keeps the previous layout.')));
			form.appendChild(field(_('LAN interface'), lanSelect));
			form.appendChild(field(_('Listen port'), listenPortInput));
			form.appendChild(field(_('Enable Clash API'), clashSwitch));
			form.appendChild(field(_('Clash API port'), clashPortInput));
			form.appendChild(field(_('Clash API secret'), clashSecretInput,
				status.clash_api_secret_set ? _('A secret is already set. Leave blank to keep it.') : _('Optional. Used by Clash API clients.')));
			form.appendChild(field(_('Clear saved secret'), clashClearSwitch));
			form.appendChild(E('p', { 'class': 'honk-note' }, _('Leave the secret blank to keep the saved one. Use your existing HTTPS reverse proxy for external access.')));
			form.appendChild(E('div', { 'class': 'cbi-page-actions' }, [ save ]));
			form.appendChild(message);

			form.addEventListener('submit', function(ev) {
				ev.preventDefault();
				const device = lanSelect.value;
				const listenPort = Number(listenPortInput.value);
				const clashOn = clashEnabledInput.checked;
				const clashPort = Number(clashPortInput.value);
				const secret = clashSecretInput.value;
				const mode = clashClearInput.checked ? 'clear' : (secret ? 'set' : 'keep');

				if (!device) { message.textContent = _('Choose a LAN interface.'); return; }
				if (!Number.isInteger(listenPort) || listenPort < 1 || listenPort > 65535) { message.textContent = _('The listen port must be between 1 and 65535.'); return; }
				if (clashOn) {
					if (!Number.isInteger(clashPort) || clashPort < 1 || clashPort > 65535) { message.textContent = _('The Clash API port must be between 1 and 65535.'); return; }
					if (clashPort === listenPort) { message.textContent = _('The Clash API port must differ from the listen port.'); return; }
				}
				if (mode === 'set' && /['\\\n\r\t]/.test(secret)) { message.textContent = _('The secret cannot contain quotes, backslashes or line breaks.'); return; }

				save.disabled = true;
				settingsBusy = true;
				message.textContent = _('Saving…');
				const matched = candidates.find(function(c) { return (c.l3_device || c.device) === device; });
				honk.settings({
					lan_network: matched ? matched.network : status.lan_network,
					lan_device: device,
					listen_port: listenPort,
					clash_api_enabled: clashOn,
					clash_api_port: clashPort,
					clash_api_secret: secret,
					clash_api_secret_mode: mode,
					expect_sha256: formSnapshotSha
				}).then(honk.ensureOk).then(function(result) {
					formSnapshotSha = null;
					clashSecretInput.value = '';
					clashClearInput.checked = false;
					message.textContent = honk.resultMessage(result, _('Service settings saved.'));
				}).catch(function(error) {
					message.textContent = honk.errorMessage(error, _('Settings could not be applied.'));
				}).finally(function() {
					settingsBusy = false;
					save.disabled = false;
					refresh();
				});
			});
			card.appendChild(form);
			return card;
		}

		function refresh() {
			if (busy || settingsBusy)
				return Promise.resolve();
			return honk.status().then(function(status) {
				renderStatus(status, null);
			}).catch(function() {
				renderStatus(null, true);
			});
		}

		function runAction(method) {
			if (busy)
				return;
			busy = true;
			actionMessage.textContent = _('Working…');
			renderStatus(currentStatus, null);
			honk[method]().then(honk.ensureOk).then(function(result) {
				actionMessage.textContent = honk.resultMessage(result, _('Operation completed.'));
			}).catch(function(error) {
				actionMessage.textContent = honk.errorMessage(error, _('Operation failed. Check Honk status.'));
			}).finally(function() {
				busy = false;
				refresh();
			});
		}

		page.appendChild(E('div', { 'class': 'honk-header' }, [
			E('img', { 'class': 'honk-header-logo', 'src': L.resource('view/honk/logo.png'), 'alt': '' }),
			E('div', { 'class': 'honk-header-text' }, [
				E('h2', {}, _('Honk')),
				E('p', { 'class': 'honk-header-sub' }, _('Transparent proxy core for OpenWrt. Start, stop and manage the Honk service.'))
			])
		]));
		page.appendChild(statusArea);
		page.appendChild(actionMessage);
		renderStatus(data.status, data.error);
		poll.add(refresh, 5);
		return page;
	}
});
