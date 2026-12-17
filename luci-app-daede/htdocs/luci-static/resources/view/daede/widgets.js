// SPDX-License-Identifier: Apache-2.0

'use strict';
'require baseclass';
'require fs';
'require poll';
'require view.daede.backend as backend';

function notifyAction() {}

function execChecked(command, args) {
	return fs.exec(command, args || []).then(function(res) {
		if (res && res.code !== 0)
			throw new Error((res.stderr || res.stdout || ('exit ' + res.code)).trim());
		return res;
	});
}

function execInit(be, action) {
	return fs.exec(be.initd, [action]).then(function(res) {
		notifyAction(action, res);
	}).catch(function() {});
}

function restartService(be) {
	return execChecked(be.initd, ['restart'])
		.then(function() { return waitForService(be, true, 80); });
}

function rejectIfOtherRunning(be, running) {
	const other = be.name === 'dae' ? 'daed' : 'dae';
	if (!running || !running[other])
		return Promise.resolve();

	return Promise.reject(new Error(_('%s is already running. Stop %s before starting %s because both backends share the same eBPF/cgroup attachment.').format(other, other, be.name)));
}

function toggleService(be, turnOn) {
	const enabled = turnOn ? '1' : '0';
	const action = turnOn ? 'start' : 'stop';

	// Only guard on start: two backends share the eBPF/cgroup attachment, so
	// starting one while the other runs is unsafe. Stopping is always allowed.
	const guard = turnOn
		? backend.detectRunning().then(function(running) { return rejectIfOtherRunning(be, running); })
		: Promise.resolve();

	return guard
		.then(function() { return execChecked('/sbin/uci', ['set', be.uci + '.config.enabled=' + enabled]); })
		.then(function() { return execChecked('/sbin/uci', ['commit', be.uci]); })
		.then(function() {
			if (turnOn)
				return execChecked(be.initd, ['enable']);
			return execChecked(be.initd, ['disable']);
		})
		.then(function() {
			if (turnOn && be.useNetns)
				return fs.exec('/sbin/ip', ['netns', 'del', 'daens']).catch(function() {});
		})
		.then(function() { return execChecked(be.initd, [action]); })
		.then(function() {
			if (turnOn)
				return fs.exec('/usr/share/luci-app-daede/proxy-check.sh', ['flush-dns']).catch(function() {});
		});
}

function waitForService(be, turnOn, attempts) {
	return backend.serviceStatus(be.name).then(function(state) {
		if (!!state.running === turnOn)
			return state;
		if (attempts <= 0)
			throw new Error(turnOn ? _('Service did not start in time.') : _('Service did not stop in time.'));
		return new Promise(function(resolve) { setTimeout(resolve, 250); })
			.then(function() { return waitForService(be, turnOn, attempts - 1); });
	});
}

function buildBackendSegment(ctx, onSwitched, showHint) {
	if (!ctx.installed.dae && !ctx.installed.daed)
		return null;

	const segment = E('div', { 'class': 'dd-backend-segment' });
	let busy = false;

	const stopIfRunning = function(running) {
		const stops = [];
		['dae', 'daed'].forEach(function(name) {
			if (running && running[name])
				stops.push(execChecked(backend.BACKENDS[name].initd, ['stop'])
					.then(function() { return waitForService(backend.BACKENDS[name], false, 40); }));
		});
		if (stops.length)
			showHint(_('Stopping current backend…'));
		return Promise.all(stops);
	};

	['daed', 'dae'].forEach(function(name) {
		const active = ctx.name === name;
		const installed = !!ctx.installed[name];
		const btn = E('button', {
			'class': 'dd-backend-btn' + (active ? ' is-active' : ''),
			'type': 'button',
			'title': installed ? _('Switch to %s').format(name) : _('%s is not installed').format(name)
		}, [
			E('span', {}, name),
			installed ? '' : E('span', { 'class': 'dd-backend-state' }, _('Not installed'))
		]);
		btn.addEventListener('click', function(ev) {
			ev.preventDefault();
			if (busy || active)
				return;
			if (!installed) {
				showHint(_('%s is not installed. Install it first, then switch backend.').format(name));
				return;
			}
			busy = true;
			Array.prototype.forEach.call(segment.querySelectorAll('button'), function(b) { b.disabled = true; });
			showHint(_('Switching to %s…').format(name));

			backend.detectRunning()
				.then(stopIfRunning)
				.then(function() { return backend.setActiveBackend(name); })
				.then(function() {
					const message = _('Switched to %s. Click start when you want it to run.').format(name);
					showHint(message);
					return onSwitched ? onSwitched(name, message) : null;
				})
				.catch(function() {
					busy = false;
					Array.prototype.forEach.call(segment.querySelectorAll('button'), function(b) { b.disabled = false; });
					showHint(_('Switch failed.'));
				});
		});
		segment.appendChild(btn);
	});

	return segment;
}

// Unified compact top bar: service status + backend switcher + quick actions + 2-target probe strip.
function renderTopBar(ctx, listenAddr, onSwitched, initialHint) {
	const be = ctx.backend;
	let busy = false;
	let lastError = '';
	let refreshGeneration = 0;
	const probeState = {
		running: false,
		items: [],
		error: '',
		visibleUntil: 0,
		hideTimer: null
	};
	const hint = E('div', { 'class': 'dd-topbar-hint' }, [ initialHint || '' ]);
	const showHint = function(msg) { hint.textContent = msg || ''; };
	const segment = buildBackendSegment(ctx, onSwitched, showHint);

	const body = E('div', { 'class': 'dd-topbar-body' }, E('em', {}, _('Collecting data…')));
	const probeRow = E('div', { 'class': 'dd-probe-grid', 'style': 'display:none' });
	const card = E('div', { 'class': 'dd-card dd-status-card dd-topbar' }, [
		body,
		hint,
		probeRow
	]);

	const probeTargets = [
		{
			id: 'bytedance',
			label: _('ByteDance'),
			icon: 'data:image/svg+xml;utf8,' + encodeURIComponent(
				'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect x="12" y="14" width="7" height="36" rx="3.5" fill="#3B82F6"/><rect x="23" y="20" width="7" height="30" rx="3.5" fill="#2563EB" opacity=".92"/><rect x="34" y="10" width="7" height="40" rx="3.5" fill="#2563EB" opacity=".96"/><path d="M46 25c3.3 0 6 2.7 6 6s-2.7 6-6 6h-2v-12h2z" fill="#1D4ED8"/></svg>'
			)
		},
		{
			id: 'youtube',
			label: 'YouTube',
			icon: 'data:image/svg+xml;utf8,' + encodeURIComponent(
				'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect x="10" y="18" width="44" height="28" rx="9" fill="#FF0000"/><path d="M28 24l14 8-14 8z" fill="#FFFFFF"/></svg>'
			)
		}
	];
	const targetMap = {};
	probeTargets.forEach(function(t) { targetMap[t.id] = t; });

	const probeGrade = function(item) {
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
	};

	const renderSignal = function(grade) {
		const bars = [];
		for (let i = 0; i < 4; i++)
			bars.push(E('i', { 'class': i < grade.bars ? 'active' : '' }));
		return E('span', {
			'class': 'dd-signal dd-signal-' + grade.tone + (grade.offline ? ' dd-signal-offline' : '')
		}, bars);
	};

	const renderProbeCard = function(target, item) {
		const grade = probeGrade(item);
		const cls = !item ? 'is-pending' : (item.ok ? 'is-ok' : 'is-err');
		return E('div', { 'class': 'dd-probe-card ' + cls }, [
			E('img', { 'class': 'dd-probe-icon', 'src': target.icon, 'alt': target.label }),
			E('span', { 'class': 'dd-probe-name' }, target.label),
			E('span', { 'class': 'dd-probe-val dd-tone-' + grade.tone }, grade.text),
			renderSignal(grade)
		]);
	};

	const renderProbeGrid = function() {
		while (probeRow.firstChild) probeRow.removeChild(probeRow.firstChild);
		const visible = probeState.running || probeState.visibleUntil > Date.now();
		if (!visible) {
			probeRow.style.display = 'none';
			return;
		}
		probeRow.style.display = '';
		if (probeState.running) {
			probeTargets.forEach(function(t) {
				probeRow.appendChild(renderProbeCard(t, null));
			});
			return;
		}
		if (probeState.error) {
			probeRow.appendChild(E('div', { 'class': 'dd-meta dd-err' }, [ probeState.error ]));
			return;
		}
		probeState.items.forEach(function(item) {
			const t = targetMap[item.id] || { id: item.id, label: item.id, icon: '' };
			probeRow.appendChild(renderProbeCard(t, item));
		});
	};

	const runProbe = function() {
		if (probeState.running)
			return;
		if (probeState.hideTimer) {
			clearTimeout(probeState.hideTimer);
			probeState.hideTimer = null;
		}
		probeState.running = true;
		probeState.items = [];
		probeState.error = '';
		probeState.visibleUntil = 0;
		renderProbeGrid();
		fs.exec('/usr/share/luci-app-daede/proxy-check.sh', ['matrix']).then(function(r) {
			const lines = String((r && r.stdout) || '').trim().split('\n').filter(Boolean);
			const parsed = lines.map(function(line) {
				const id = (line.match(/\bid=(\S+)/) || [])[1] || '';
				const ok = /\bok=1\b/.test(line);
				const code = (line.match(/\bcode=(\S+)/) || [])[1] || '000';
				const ms = parseInt((line.match(/\bms=(\d+)/) || [])[1] || '0', 10);
				return id ? { id: id, ok: ok, code: code, ms: ms } : null;
			}).filter(Boolean);
			if (parsed.length)
				probeState.items = parsed;
			else
				probeState.error = _('Connectivity check failed');
		}).catch(function() {
			probeState.error = _('Connectivity check failed');
		}).finally(function() {
			probeState.running = false;
			probeState.visibleUntil = Date.now() + 20000;
			refresh(true);
			probeState.hideTimer = setTimeout(function() {
				probeState.items = [];
				probeState.error = '';
				probeState.visibleUntil = 0;
				probeState.hideTimer = null;
				renderProbeGrid();
			}, 20000);
		});
	};

	const render = function(state) {
		while (body.firstChild) body.removeChild(body.firstChild);

		const badge = state.running
			? E('span', { 'class': 'dd-badge dd-badge-run' }, [ E('span', { 'class': 'dd-badge-dot' }), _('RUNNING') ])
			: E('span', { 'class': 'dd-badge dd-badge-stop' }, [ E('span', { 'class': 'dd-badge-dot' }), _('STOPPED') ]);

		const statusGroup = [ badge ];
		if (state.running && state.pid)
			statusGroup.push(E('span', { 'class': 'dd-meta dd-topbar-pid' }, 'PID ' + state.pid));

		const toolsGroup = [];
		if (segment)
			toolsGroup.push(segment);

		const actionsGroup = [];
		if (lastError)
			actionsGroup.push(E('span', { 'class': 'dd-meta dd-err' }, [ lastError ]));

		const ckBtn = E('button', { 'class': 'cbi-button dd-btn-ghost', 'type': 'button' }, _('Connectivity Check'));
		ckBtn.disabled = probeState.running;
		ckBtn.addEventListener('click', function(ev) { ev.preventDefault(); runProbe(); });
		actionsGroup.push(ckBtn);

		if (be.hasWebUI && state.running) {
			const port = (listenAddr || be.defaultListen).split(':').slice(-1)[0];
			actionsGroup.push(E('a', {
				'class': 'cbi-button cbi-button-action',
				'href': 'http://%s:%s'.format(window.location.hostname, port),
				'target': '_blank',
				'rel': 'noreferrer noopener'
			}, _('Open WebUI')));
		}
		if (state.running && be.name === 'dae') {
			const hot = E('button', { 'class': 'cbi-button dd-btn-ghost', 'type': 'button' }, _('Hot Reload'));
			hot.addEventListener('click', function(ev) {
				ev.preventDefault();
				hot.disabled = true;
				execInit(be, 'hot_reload').finally(function() { hot.disabled = false; });
			});
			actionsGroup.push(hot);
		}
		if (state.running) {
			const restart = E('button', { 'class': 'cbi-button dd-btn-ghost', 'type': 'button' }, _('Restart'));
			restart.addEventListener('click', function(ev) {
				ev.preventDefault();
				if (busy) return;
				busy = true;
				restart.disabled = true;
				lastError = '';
				restartService(be)
					.then(function() { busy = false; return refresh(true); })
					.catch(function(e) {
						busy = false;
						lastError = _('Restart failed: %s').format(e.message || e);
						return refresh(true);
					});
			});
			actionsGroup.push(restart);
		}

		const sw = E('button', { 'class': 'dd-switch' + (state.running ? ' is-on' : ''), 'type': 'button', 'aria-label': _('Toggle service') }, [
			E('span', { 'class': 'dd-switch-knob' })
		]);
		sw.addEventListener('click', function(ev) {
			ev.preventDefault();
			if (busy) return;
			refreshGeneration++;
			busy = true;
			sw.disabled = true;
			lastError = '';
			const turnOn = !state.running;
			sw.classList.toggle('is-on', turnOn);
			const lbl = sw.parentNode && sw.parentNode.querySelector('.dd-switch-label');
			if (lbl) lbl.textContent = '…';
			toggleService(be, turnOn)
				.then(function() { return waitForService(be, turnOn, 40); })
				.then(function() { busy = false; return refresh(true); })
				.catch(function(e) {
					busy = false;
					lastError = _('Toggle failed: %s').format(e.message || e);
					return refresh(true);
				});
		});

		const switchWrap = E('span', { 'class': 'dd-switch-wrap dd-topbar-switch' }, [
			E('span', { 'class': 'dd-switch-label' }, state.running ? 'ON' : 'OFF'),
			sw
		]);

		body.appendChild(E('div', { 'class': 'dd-topbar-row' }, [
			E('div', { 'class': 'dd-topbar-status' }, statusGroup),
			E('div', { 'class': 'dd-topbar-tools' }, toolsGroup.concat(actionsGroup)),
			switchWrap
		]));
		renderProbeGrid();
	};

	const refresh = function(force) {
		if (busy && !force)
			return Promise.resolve();
		const generation = refreshGeneration;
		return backend.serviceStatus(be.name).then(function(state) {
			if (generation !== refreshGeneration || (busy && !force)) return;
			render(state);
		});
	};

	poll.add(refresh);
	refresh();
	card._ddCleanup = function() {
		poll.remove(refresh);
		if (probeState.hideTimer)
			clearTimeout(probeState.hideTimer);
	};
	return card;
}

function wrapSettingsCard(title, descr, mapPromise, advTitle, advFields) {
	return mapPromise.then(function(node) {
		const advBody = E('div', { 'class': 'dd-adv-body' });
		const advWrap = E('div', { 'class': 'dd-adv dd-closed' }, [
			E('div', { 'class': 'dd-adv-bar' }, [
				E('span', {}, advTitle),
				E('span', { 'class': 'dd-adv-chevron' }, '›')
			]),
			advBody
		]);
		advWrap.firstChild.addEventListener('click', function() {
			advWrap.classList.toggle('dd-closed');
		});

		(advFields || []).forEach(function(name) {
			const row = node.querySelector('[data-name="' + name + '"]');
			if (row) advBody.appendChild(row);
		});

		const host = node.querySelector('.cbi-section') || node;
		if (advBody.firstChild) host.appendChild(advWrap);

		const children = [ E('h4', { 'class': 'dd-card-title' }, title) ];
		if (descr) children.push(E('div', { 'class': 'dd-settings-descr' }, descr));
		children.push(node);
		return E('div', { 'class': 'dd-card dd-settings-card' }, children);
	});
}

return baseclass.extend({

	renderTopBar: renderTopBar,

	wrapSettingsCard: wrapSettingsCard

});
