// SPDX-License-Identifier: GPL-3.0-only

'use strict';
'require fs';
'require poll';
'require ui';
'require view';
'require view.honk.rpc as honk';

const BACKUP_PATH = '/tmp/honk-backup.tar.gz';
const RESTORE_PATH = '/tmp/honk-maintenance/restore.tar.gz';
const PKG_INFO = '/usr/share/luci-app-honk/pkg-info.sh';
const UPDATE_PKG = '/usr/share/luci-app-honk/update-pkg.sh';
const REFRESH_INDEX = '/usr/share/luci-app-honk/refresh-index.sh';
const SYS_HEALTH = '/usr/share/luci-app-honk/sys-health.sh';
const PKGS = [ 'honk', 'luci-app-honk' ];
const PKG_NAMES = { honk: 'Honk', 'luci-app-honk': 'luci-app-honk' };

// Compare two version strings like `sort -V`. Returns <0 / 0 / >0.
function cmpVer(a, b) {
	const ax = String(a).match(/(\d+|\D+)/g) || [];
	const bx = String(b).match(/(\d+|\D+)/g) || [];
	const n = Math.max(ax.length, bx.length);
	for (let i = 0; i < n; i++) {
		const as = ax[i], bs = bx[i];
		if (as === undefined) return -1;
		if (bs === undefined) return 1;
		if (/^\d+$/.test(as) && /^\d+$/.test(bs)) {
			const d = parseInt(as, 10) - parseInt(bs, 10);
			if (d !== 0) return d < 0 ? -1 : 1;
		} else if (as !== bs) {
			return as < bs ? -1 : 1;
		}
	}
	return 0;
}

return view.extend({
	handleSave: null,
	handleSaveApply: null,
	handleReset: null,

	render: function() {
		honk.installStyles();
		const page = E('div', { 'class': 'cbi-map honk-page' });
		const recoveryMessage = E('p', { 'class': 'alert-message', 'role': 'status' }, '');
		recoveryMessage.hidden = true;
		/* 中断的维护事务只有 recover 能收尾，以前面板上根本没有入口，只能等 CLI */
		const recoverMessage = E('p', { 'class': 'honk-status-msg', 'role': 'status' }, '');
		const recoverBtn = E('button', { 'class': 'cbi-button cbi-button-action' }, _('Recover the interrupted operation'));
		recoverBtn.hidden = true;
		recoverMessage.hidden = true;
		recoverBtn.addEventListener('click', function(ev) {
			ev.preventDefault();
			recoverBtn.disabled = true;
			recoverMessage.hidden = false;
			recoverMessage.textContent = _('Recovering…');
			honk.recover().then(honk.ensureOk).then(function(result) {
				recoverMessage.textContent = honk.resultMessage(result, _('Recovery completed.'));
				window.setTimeout(function() { window.location.reload(); }, 1200);
			}).catch(function(error) {
				recoverMessage.textContent = honk.errorMessage(error, _('Recovery failed.'));
				recoverBtn.disabled = false;
			});
		});
		const writeControls = [];
		let recoveryRequired = false;

		function phaseMessage(job, fallback) {
			const messages = {
				preparing: _('Preparing maintenance…'),
				stopping: _('Stopping Honk…'),
				applying: _('Applying the staged data…'),
				validating: _('Validating the new state…'),
				starting: _('Starting Honk…'),
				rolling_back: _('Restoring the previous state…'),
				committing: _('Finishing the transaction…'),
				recovery: _('Recovery is required before another write operation.')
			};
			return messages[job.phase] || fallback;
		}

		function blockWrites() {
			recoveryRequired = true;
			writeControls.forEach(function(button) { button.disabled = true; });
		}

		/* Shared log pane and row helper for package updates. */
		const updateLog = E('pre', { 'class': 'honk-up-log', 'hidden': true }, '');

		function mkPkgRow(icon, iconCls, name, meta, btn) {
			return E('div', { 'class': 'honk-pkg-row' }, [
				E('span', { 'class': 'honk-pkg-icon ' + iconCls }, icon),
				E('span', { 'class': 'honk-pkg-name' }, name),
				E('span', { 'class': 'honk-pkg-meta', 'title': meta }, meta),
				E('span', {}, ''),
				btn || E('span', {}, '')
			]);
		}

		/* --- Software package updates card --- */
		const updateSection = E('section', { 'class': 'honk-card' });
		const pkgBody = E('div', { 'id': 'honk-pkg' }, E('em', {}, _('Probing…')));

		function probePkg(pkg) {
			return fs.exec(PKG_INFO, [ pkg ]).then(function(res) {
				const out = (res.stdout || '').trim().split('\t');
				return { installed: out[0] || '', latest: out[1] || '' };
			}).catch(function() {
				return { installed: '', latest: '' };
			});
		}

		function upgradePkg(pkg, btn) {
			const orig = btn.textContent;
			btn.disabled = true;
			btn.textContent = '…';
			let tries = 0;
			const pollLog = function() {
				return fs.read_direct('/tmp/luci-app-honk.pkg-' + pkg + '.log', 'text').then(function(c) {
					if (c) {
						updateLog.textContent = c;
						updateLog.hidden = false;
					}
					if (/[✓✗]/.test(c)) { refreshPkgs(); return; }
					if (tries++ > 90) return;
					return new Promise(function(r) { setTimeout(r, 2000); }).then(pollLog);
				}).catch(function() {});
			};
			return fs.exec(UPDATE_PKG, [ pkg ]).then(function(res) {
				if (res.code === 0) return pollLog();
			}).catch(function() {}).finally(function() {
				btn.disabled = false;
				btn.textContent = orig;
			});
		}

		function refreshPkgs() {
			const probes = PKGS.map(probePkg);
			return Promise.all(probes).then(function(infos) {
				while (pkgBody.firstChild)
					pkgBody.removeChild(pkgBody.firstChild);
				PKGS.forEach(function(pkg, i) {
					const r = infos[i];
					const btn = E('button', { 'class': 'cbi-button cbi-button-action', 'type': 'button' }, _('Upgrade'));
					btn.addEventListener('click', function(ev) { ev.preventDefault(); upgradePkg(pkg, btn); });
					const cmp = (r.installed && r.latest) ? cmpVer(r.latest, r.installed) : null;
					const updatable = cmp !== null && cmp > 0;
					let meta;
					if (!r.installed) {
						meta = _('not installed via package manager');
						btn.disabled = true;
						btn.textContent = _('Unavailable');
					} else if (!r.latest) {
						meta = _('installed') + ': ' + r.installed + ' · ' + _('latest version unknown');
						btn.disabled = true;
					} else if (updatable) {
						meta = _('installed') + ': ' + r.installed + ' → ' + _('latest') + ': ' + r.latest;
					} else {
						meta = _('installed') + ': ' + r.installed + ' · ' + _('up to date');
						btn.disabled = true;
					}
					pkgBody.appendChild(mkPkgRow(
						updatable ? '↑' : (r.installed ? '✓' : '✗'),
						updatable ? 'honk-pkg-new' : (r.installed ? 'honk-pkg-ok' : 'honk-pkg-err'),
						PKG_NAMES[pkg],
						meta,
						btn
					));
				});
			});
		}

		updateSection.appendChild(E('h3', { 'class': 'honk-card-title' }, _('Package updates')));
		updateSection.appendChild(E('p', { 'class': 'honk-note' }, _('Honk core and LuCI can be upgraded here without leaving the management page. The package index refreshes in the background.')));
		updateSection.appendChild(pkgBody);

		/* --- Config backup card --- */
		const backupSection = E('section', { 'class': 'honk-card' });
		const backupMessage = E('p', { 'class': 'honk-status-msg', 'role': 'status' }, '');
		const exportBtn = E('button', { 'class': 'cbi-button cbi-button-action', 'type': 'button' }, _('Export'));
		const importBtn = E('button', { 'class': 'cbi-button', 'type': 'button' }, _('Import'));
		const restoreCfgBtn = E('button', { 'class': 'cbi-button cbi-button-negative', 'type': 'button' }, _('Restore config'));
		/* 忘记密码用：只清管理员记录，不动订阅和规则 */
		const resetAdminBtn = E('button', { 'class': 'cbi-button', 'type': 'button' }, _('Reset administrator'));
		let backupBusy = false;
		writeControls.push(exportBtn, importBtn, restoreCfgBtn, resetAdminBtn);

		function setBackupBusy(busy) {
			backupBusy = busy;
			[exportBtn, importBtn, restoreCfgBtn].forEach(function(b) {
				b.disabled = busy || recoveryRequired;
			});
		}

		exportBtn.addEventListener('click', function(ev) {
			ev.preventDefault();
			if (backupBusy) return;
			setBackupBusy(true);
			backupMessage.textContent = _('Preparing backup…');
			honk.backup().then(honk.ensureOk).then(function(result) {
				return honk.waitJob(result.job_id, function(job) {
					backupMessage.textContent = job.state === 'running' ? _('Creating backup…') : _('Preparing download…');
				});
			}).then(function() {
				return fs.read_direct(BACKUP_PATH, 'blob');
			}).then(function(blob) {
				const url = URL.createObjectURL(blob);
				const link = E('a', { 'href': url, 'download': 'honk-backup.tar.gz' });
				document.body.appendChild(link);
				link.click();
				link.remove();
				setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
				backupMessage.textContent = _('Backup downloaded.');
			}).catch(function(error) {
				if (error && error.recoveryRequired)
					blockWrites();
				backupMessage.textContent = honk.errorMessage(error, _('Backup failed.'));
			}).finally(function() { setBackupBusy(false); });
		});

		importBtn.addEventListener('click', function(ev) {
			ev.preventDefault();
			if (backupBusy) return;
			if (!confirm(_('Stop Honk before restoring. Restoring replaces Honk user data. Continue?')))
				return;
			setBackupBusy(true);
			backupMessage.textContent = _('Restoring…');
			honk.restorePrepare().then(honk.ensureOk).then(function() {
				return ui.uploadFile(RESTORE_PATH);
			}).then(function() {
				return honk.restore();
			}).then(honk.ensureOk).then(function(result) {
				return honk.waitJob(result.job_id, function(job) {
					backupMessage.textContent = phaseMessage(job, _('Restoring Honk data…'));
				});
			}).then(function(result) {
				backupMessage.textContent = honk.resultMessage(result, _('Backup restored.'));
			}).catch(function(error) {
				if (error && error.recoveryRequired)
					blockWrites();
				backupMessage.textContent = honk.errorMessage(error, _('Restore failed.'));
			}).finally(function() {
				setBackupBusy(false);
			});
		});

		resetAdminBtn.addEventListener('click', function(ev) {
			ev.preventDefault();
			if (!confirm(_('Clear the Honk administrator account so the first-setup page opens again? Subscriptions, nodes and routing are kept. Honk will be stopped.')))
				return;
			setBackupBusy(true);
			resetAdminBtn.disabled = true;
			backupMessage.textContent = _('Resetting the administrator…');
			honk.resetAdmin().then(honk.ensureOk).then(function(result) {
				backupMessage.textContent = honk.resultMessage(result, _('Administrator cleared. Open the Overview page and run the first setup again.'));
				window.setTimeout(function() { window.location.href = L.url('admin/services/honk/overview'); }, 1200);
			}).catch(function(error) {
				backupMessage.textContent = honk.errorMessage(error, _('Could not reset the administrator.'));
			}).finally(function() {
				setBackupBusy(false);
				resetAdminBtn.disabled = false;
			});
		});

		/* 重置目标由用户确认，后台按实时地址复核；不按名称猜。 */
		function selectResetTarget() {
			return honk.lanCandidates().then(function(result) {
				const list = (result && result.candidates) || [];
				if (!list.length) {
					backupMessage.textContent = _('No active LAN candidate. Configure a LAN interface before resetting.');
					return null;
				}
				return new Promise(function(resolve) {
					const select = E('select', { 'class': 'cbi-input-select' }, list.map(function(item, idx) {
						const label = [ item.network, item.l3_device, item.ipv4 ].filter(Boolean).join(' · ');
						return E('option', { 'value': String(idx) }, label);
					}));
					ui.showModal(_('Confirm the LAN target'), [
						E('p', {}, _('Reset writes these values into config.dae. Confirm the interface and address are still correct.')),
						select,
						E('p', { 'class': 'honk-note' }, _('This permanently clears subscriptions, nodes, policies, DNS data, history and cache. The administrator account is kept, and Honk stops.')),
						E('div', { 'class': 'right' }, [
							E('button', { 'class': 'cbi-button', 'click': function(ev) {
								ev.preventDefault();
								ui.hideModal();
								resolve(null);
							} }, _('Cancel')),
							' ',
							E('button', { 'class': 'cbi-button cbi-button-negative', 'click': function(ev) {
								ev.preventDefault();
								ui.hideModal();
								const item = list[Number(select.value)] || list[0];
								resolve(item && item.l3_device && item.ipv4 ? { device: item.l3_device, ip: item.ipv4 } : null);
							} }, _('Reset'))
						])
					]);
				});
			}).catch(function() { return null; });
		}

		restoreCfgBtn.addEventListener('click', function(ev) {
			ev.preventDefault();
			selectResetTarget().then(function(target) {
				if (!target)
					return;
				setBackupBusy(true);
				backupMessage.textContent = _('Restoring default config…');
				honk.reset(target.device, target.ip).then(honk.ensureOk).then(function(result) {
					return honk.waitJob(result.job_id, function(job) {
						backupMessage.textContent = phaseMessage(job, _('Restoring default config…'));
					});
				}).then(function(result) {
					backupMessage.textContent = honk.resultMessage(result, _('Honk data reset. The service is stopped.'));
				}).catch(function(error) {
					if (error && error.recoveryRequired)
						blockWrites();
					backupMessage.textContent = honk.errorMessage(error, _('Reset failed.'));
				}).finally(function() { setBackupBusy(false); });
			});
		});

		backupSection.appendChild(E('h3', { 'class': 'honk-card-title' }, _('Config backup')));
		backupSection.appendChild(E('p', { 'class': 'honk-note' }, _('Export a backup archive, import one from your computer, or restore Honk to its default configuration.')));
		backupSection.appendChild(E('div', { 'class': 'honk-actions' }, [ exportBtn, importBtn, restoreCfgBtn, resetAdminBtn ]));
		backupSection.appendChild(backupMessage);

		/* --- System check and repair card (merged with 6-card System Health) --- */
		const health = E('section', { 'class': 'honk-card' });
		const healthGrid = E('div', { 'class': 'honk-health-grid' });
		const healthMeta = E('span', { 'class': 'honk-note' }, '');
		const healthMessage = E('p', { 'class': 'honk-status-msg', 'role': 'status' }, '');
		const healthBody = E('div', { 'id': 'honk-health-body' });
		const healthFoldKey = 'honk.maintenance.health.open';
		const healthFold = E('button', {
			'type': 'button',
			'class': 'cbi-button honk-btn-subtle',
			'aria-expanded': 'true',
			'aria-controls': 'honk-health-body'
		}, _('Collapse'));

		/* keep open, remember only explicit user toggles */
		function setHealthOpen(open, remember) {
			healthFold.setAttribute('aria-expanded', open ? 'true' : 'false');
			healthFold.textContent = open ? _('Collapse') : _('Expand');
			healthBody.hidden = !open;
			if (!remember)
				return;
			try { window.localStorage.setItem(healthFoldKey, open ? '1' : '0'); } catch (e) {}
		}

		healthFold.addEventListener('click', function(ev) {
			ev.preventDefault();
			setHealthOpen(healthFold.getAttribute('aria-expanded') !== 'true', true);
		});

		try {
			if (window.localStorage.getItem(healthFoldKey) === '0')
				setHealthOpen(false, false);
		} catch (e) {}

		function parseKv(text) {
			const out = {};
			String(text || '').split('\n').forEach(function(line) {
				const idx = line.indexOf('=');
				if (idx > 0)
					out[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
			});
			return out;
		}

		function renderHealthGrid(info) {
			while (healthGrid.firstChild) healthGrid.removeChild(healthGrid.firstChild);
			const d = info || {};
			const kOk = d.kernel_ok === '1';
			const btfOk = d.btf_ok === '1';
			const bpfOk = d.bpffs === '1';
			const nfqOk = d.nfqueue === '1';
			const fwdOk = d.ip_forward === '1';
			const hasConflict = !!(d.conflicts && d.conflicts.length);

			const items = [
				{
					label: _('Kernel & channel'),
					value: d.kernel ? '%s (%s)'.format(d.kernel, d.core_lane === 'linux66' ? _('6.6 compat') : _('6.12 stable')) : '—',
					state: !d.kernel ? 'neutral' : (kOk ? 'ok' : 'err')
				},
				{
					label: 'BTF',
					value: !d.kernel ? '—' : (btfOk ? (d.btf_source === 'external' ? _('External BTF') : _('Kernel BTF')) : _('Missing')),
					state: !d.kernel ? 'neutral' : (btfOk ? 'ok' : 'warn')
				},
				{
					label: 'bpffs',
					value: !d.kernel ? '—' : (bpfOk ? _('Mounted') : _('Not mounted')),
					state: !d.kernel ? 'neutral' : (bpfOk ? 'ok' : 'err')
				},
				{
					label: 'NFQUEUE',
					value: !d.kernel ? '—' : (nfqOk ? _('Available') : _('Missing kmod-nft-queue')),
					state: !d.kernel ? 'neutral' : (nfqOk ? 'ok' : 'warn')
				},
				{
					label: _('IPv4 forward'),
					value: !d.kernel ? '—' : (fwdOk ? _('Enabled') : _('Disabled')),
					state: !d.kernel ? 'neutral' : (fwdOk ? 'ok' : 'warn')
				},
				{
					label: _('Proxy conflicts'),
					value: !d.kernel ? '—' : (hasConflict ? d.conflicts : _('None')),
					state: !d.kernel ? 'neutral' : (hasConflict ? 'warn' : 'ok')
				}
			];

			items.forEach(function(it) {
				healthGrid.appendChild(E('div', { 'class': 'honk-health-item is-' + it.state }, [
					E('div', { 'class': 'honk-health-k' }, [
						E('span', { 'class': 'honk-health-dot' }),
						E('span', {}, it.label)
					]),
					E('div', { 'class': 'honk-health-v' }, it.value)
				]));
			});
		}

		function refreshHealth() {
			return fs.exec(SYS_HEALTH).then(function(res) {
				renderHealthGrid(parseKv(res && res.stdout));
			}).catch(function() {
				renderHealthGrid({});
			});
		}

		const check = E('button', { 'class': 'cbi-button cbi-button-action' }, _('Run system check'));
		check.addEventListener('click', function(ev) {
			ev.preventDefault();
			setHealthOpen(true, false);
			check.disabled = true;
			healthMessage.textContent = _('Checking…');
			Promise.all([
				refreshHealth(),
				honk.check()
			]).then(function(results) {
				const result = results[1];
				if (result && result.ok === true) {
					healthMessage.textContent = _('System check passed.');
				}
				else if (Array.isArray(result && result.errors) && result.errors.length) {
					healthMessage.textContent = result.errors.map(honk.statusIssue).join('；');
				}
				else {
					healthMessage.textContent = _('The backend did not confirm the check.');
				}
			}).catch(function() {
				healthMessage.textContent = _('System check failed.');
			}).finally(function() { check.disabled = false; });
		});
		const repairMessage = E('p', { 'class': 'honk-status-msg', 'role': 'status' }, '');
		const repair = E('button', { 'class': 'cbi-button cbi-button-action' }, _('Validate configuration'));
		writeControls.push(repair);
		repair.addEventListener('click', function(ev) {
			ev.preventDefault();
			setHealthOpen(true, false);
			repair.disabled = true;
			repairMessage.textContent = _('Validating…');
			honk.repair().then(honk.ensureOk).then(function(result) {
				repairMessage.textContent = honk.resultMessage(result, _('Configuration checked.'));
			}).catch(function(error) {
				if (error && error.recoveryRequired)
					blockWrites();
				repairMessage.textContent = honk.errorMessage(error, _('Configuration check failed.'));
			}).finally(function() { repair.disabled = recoveryRequired; });
		});
		health.appendChild(E('div', { 'class': 'honk-card-head' }, [
			E('div', {}, [
				E('h3', { 'class': 'honk-card-title' }, _('System check and configuration validation')),
				healthMeta
			]),
			E('div', { 'class': 'honk-actions' }, [ check, repair, healthFold ])
		]));
		healthBody.appendChild(healthGrid);
		healthBody.appendChild(healthMessage);
		healthBody.appendChild(repairMessage);
		healthBody.appendChild(E('p', { 'class': 'honk-note' }, _('Checks Honk system components and validates configuration without rewriting files.')));
		health.appendChild(healthBody);
		renderHealthGrid({});
		refreshHealth();

		page.appendChild(E('div', { 'class': 'honk-header' }, [
			E('img', { 'class': 'honk-header-logo', 'src': L.resource('view/honk/logo.png'), 'alt': '' }),
			E('div', { 'class': 'honk-header-text' }, [
				E('h2', {}, _('Maintenance')),
				E('p', { 'class': 'honk-header-sub' }, _('Package updates, config backup and system recovery for the Honk installation.'))
			])
		]));
		page.appendChild(recoveryMessage);
		page.appendChild(E('div', { 'class': 'honk-actions' }, [ recoverBtn ]));
		page.appendChild(recoverMessage);
		page.appendChild(updateSection);
		page.appendChild(backupSection);
		page.appendChild(health);
		page.appendChild(updateLog);

		// Background index refresh so new versions show on the next poll.
		fs.exec(REFRESH_INDEX, []).catch(function() {});
		refreshPkgs();
		poll.add(refreshPkgs, 15);

		honk.status().then(function(result) {
			if (result && (result.core_version || result.doona_version)) {
				const parts = [];
				if (result.core_version) parts.push(_('Core version') + ' ' + result.core_version);
				if (result.doona_version) parts.push(_('Doona version') + ' ' + result.doona_version);
				healthMeta.textContent = parts.join(' · ');
			}
			const errors = Array.isArray(result && result.errors) ? result.errors : [];
			const recoveryToken = errors.indexOf('update_recovery_required') >= 0 ? 'update_recovery_required' :
				errors.indexOf('maintenance_recovery_required') >= 0 ? 'maintenance_recovery_required' : null;
			if (recoveryToken) {
				blockWrites();
				recoveryMessage.textContent = honk.statusIssue(recoveryToken);
				recoveryMessage.hidden = false;
				// maintenance 事务可以就地恢复；update 事务要重装完整包，按钮不出现
				if (recoveryToken === 'maintenance_recovery_required')
					recoverBtn.hidden = false;
			}
		}).catch(function() {});
		return page;
	}
});
