/*
 * SPDX-License-Identifier: GPL-2.0-only
 *
 * Copyright (C) 2022-2025 ImmortalWrt.org
 */

'use strict';
'require form';
'require fs';
'require uci';
'require ui';
'require view';

'require homeproxy as hp';
'require homeproxy.share as share';
'require tools.widgets as widgets';

const callNodeLatencyTest = hp.declareRPC('node_latency_test', ['nodes'], { nobatch: true, reject: true, expect: { '': { results: [] } } });

function allowInsecureConfirm(ev, _section_id, value) {
	if (value === '1' && !confirm(_('Are you sure to allow insecure?')))
		ev.target.firstElementChild.checked = null;
}

function validateCronField(field, minimum, maximum) {
	return field.split(',').every((item) => {
		const parts = item.split('/');
		if (parts.length > 2 || !parts[0])
			return false;

		if (parts.length === 2) {
			const step = Number(parts[1]);
			if (!/^\d+$/.test(parts[1]) || step < 1 || step > maximum - minimum + 1)
				return false;
		}

		if (parts[0] === '*')
			return true;

		const range = parts[0].split('-');
		if (range.length > 2 || range.some((value) => !/^\d+$/.test(value)))
			return false;

		const start = Number(range[0]);
		const end = Number(range[range.length - 1]);
		return start >= minimum && end <= maximum && start <= end;
	});
}

function validateCronExpression(_section_id, value) {
	const fields = String(value || '').trim().replace(/\s+/g, ' ').split(' ');
	const limits = [ [ 0, 59 ], [ 0, 23 ], [ 1, 31 ], [ 1, 12 ], [ 0, 6 ] ];

	if (fields.length === limits.length && fields.every((field, index) =>
		validateCronField(field, limits[index][0], limits[index][1])))
		return true;

	return _('Minutes (0-59), hours (0-23), days (1-31), months (1-12), weekdays (0-6).');
}

const NODE_LATENCY_ROW_STATES = Object.freeze({
	UNTESTED: 'untested',
	TESTING: 'testing',
	SUCCESS: 'success',
	TIMEOUT: 'timeout',
	ERROR: 'error'
});

const NODE_LATENCY_ROW_STATE_VALUES = Object.freeze(Object.values(NODE_LATENCY_ROW_STATES));

function resolveNodeLatencyResult(result) {
	let state = result?.state;
	let latency_ms = (result?.latency_ms != null) ? result.latency_ms : null;
	let error = result?.error || null;

	if (error?.code?.endsWith('_timeout'))
		state = NODE_LATENCY_ROW_STATES.TIMEOUT;
	else if (error)
		state = NODE_LATENCY_ROW_STATES.ERROR;
	else if (latency_ms != null)
		state = NODE_LATENCY_ROW_STATES.SUCCESS;

	return { state, latency_ms, error };
}

function getNodeLatencyErrorText(error_code) {
	switch (error_code) {
	case 'backend_execution_failed':
	case 'runtime_launch_failed':
	case 'runtime_prepare_failed':
		return _('Backend execution failed');
	case 'delay_failed':
		return _('Probe failed');
	case 'invalid_outbound':
	case 'invalid_node':
		return _('Invalid node');
	case 'invalid_response':
		return _('Invalid response');
	case 'rpc_failed':
		return _('RPC failed');
	default:
		return _('Error');
	}
}

function getNodeLatencyStatusText(row_state) {
	if (!row_state)
		return _('Not tested');

	switch (row_state.state) {
	case NODE_LATENCY_ROW_STATES.TESTING:
		return _('Testing');
	case NODE_LATENCY_ROW_STATES.SUCCESS:
		return (row_state.latency_ms != null) ? _('%s ms').format(row_state.latency_ms) : _('Success');
	case NODE_LATENCY_ROW_STATES.TIMEOUT:
		return _('Timeout');
	case NODE_LATENCY_ROW_STATES.ERROR:
		return getNodeLatencyErrorText(row_state.error?.code);
	case NODE_LATENCY_ROW_STATES.UNTESTED:
	default:
		return _('Not tested');
	}
}

function getNodeLatencyStatusStyle(row_state) {
	if (!row_state)
		return 'color:gray';

	switch (row_state.state) {
	case NODE_LATENCY_ROW_STATES.TESTING:
		return 'color:#0a84ff';
	case NODE_LATENCY_ROW_STATES.SUCCESS:
		return 'color:green';
	case NODE_LATENCY_ROW_STATES.TIMEOUT:
		return 'color:#ff8c00';
	case NODE_LATENCY_ROW_STATES.ERROR:
		return 'color:red';
	case NODE_LATENCY_ROW_STATES.UNTESTED:
	default:
		return 'color:gray';
	}
}

function renderNodeLatencyStatusNode(row_state, attrs) {
	return E('strong', Object.assign({
		'style': getNodeLatencyStatusStyle(row_state)
	}, attrs || {}), [ getNodeLatencyStatusText(row_state) ]);
}

function getNodeLatencyActionTitle(row_state) {
	return (row_state?.state === NODE_LATENCY_ROW_STATES.TESTING) ? _('Testing') : _('Test');
}

function parseNodeLatencySectionId(widget_id) {
	let matched = String(widget_id || '').match(/^cbi-homeproxy-(.*)-_test_latency$/);
	return matched ? matched[1] : null;
}

function parseActiveSubscriptionTabId(value) {
	let matched = String(value || '').match(/(?:^|[^\w])(sub_[0-9a-f]+)(?:$|[^\w])/i);
	return matched ? matched[1] : null;
}

function parseActiveNodeListTabId(value) {
	let matched = String(value || '').match(/(?:^|[^\w])(node|subscription|sub_[0-9a-f]+)(?:$|[^\w])/i);
	return matched ? matched[1].toLowerCase() : null;
}

function getActiveNodeListTabId(root_el) {
	let active_tab = null;
	let active_tab_nodes = root_el.querySelectorAll('.cbi-tabmenu li.cbi-tab-active, .cbi-tabmenu li.active, .cbi-tabmenu [aria-selected="true"]');

	for (let node of active_tab_nodes) {
		let tab_id = parseActiveNodeListTabId(node?.getAttribute('data-tab'))
			|| parseActiveNodeListTabId(node?.dataset?.tab)
			|| parseActiveNodeListTabId(node?.getAttribute('id'));
		if (!tab_id && node?.querySelector)
			tab_id = parseActiveNodeListTabId(node.querySelector('a')?.getAttribute('href'))
				|| parseActiveNodeListTabId(node.querySelector('a')?.getAttribute('data-tab'));

		if (tab_id) {
			active_tab = tab_id;
			break;
		}
	}

	if (!active_tab) {
		let fallback_tab_nodes = root_el.querySelectorAll('.cbi-tabmenu li.cbi-tab[data-tab], .cbi-tabmenu li[data-tab]:not(.cbi-tab-disabled)');

		for (let node of fallback_tab_nodes) {
			let tab_id = parseActiveNodeListTabId(node?.getAttribute('data-tab')) || parseActiveNodeListTabId(node?.dataset?.tab);
			if (tab_id) {
				active_tab = tab_id;
				break;
			}
		}
	}

	return active_tab;
}

function shouldShowBulkLatencyButton(root_el) {
	let active_tab = getActiveNodeListTabId(root_el);

	if (!active_tab)
		return false;

	return !!parseActiveSubscriptionTabId(active_tab);
}

function getActiveSubscriptionTabId(root_el) {
	let active_tab = getActiveNodeListTabId(root_el);
	return parseActiveSubscriptionTabId(active_tab);
}

function getActiveSubscriptionTabContainer(root_el, active_tab) {
	if (!active_tab)
		return null;

	let candidates = [];
	for (let selector of [
		'.cbi-tabcontainer[data-tab="%s"]'.format(active_tab),
		'[data-tab="%s"]'.format(active_tab),
		'[id="tab.%s"]'.format(active_tab),
		'[id="tab-%s"]'.format(active_tab),
		'[id="%s"]'.format(active_tab)
	]) {
		candidates = candidates.concat(Array.from(root_el.querySelectorAll(selector)));
	}

	return candidates.find((node) => !node.closest('.cbi-tabmenu') && node.querySelector('div[id$="-_test_latency"]')) || null;
}

function getActiveSubscriptionLatencySectionIds(root_el) {
	let active_tab = getActiveSubscriptionTabId(root_el);
	let active_container = getActiveSubscriptionTabContainer(root_el, active_tab);
	if (!active_container)
		return [];

	let widgets = Array.from(active_container.querySelectorAll('div[id$="-_test_latency"]'));
	return widgets.map((node) => parseNodeLatencySectionId(node.id)).filter((sid) => !!sid);
}

function createNodeLatencyRowStateModel() {
	const rows = new Map();
	const sections = new Map();
	return {
		sections,
		get(id) {
			return rows.get(id) || { state: NODE_LATENCY_ROW_STATES.UNTESTED };
		},
		set(id, state, result) {
			const resolved = resolveNodeLatencyResult(result);
			state = state || resolved.state;
			if (!NODE_LATENCY_ROW_STATE_VALUES.includes(state))
				state = NODE_LATENCY_ROW_STATES.ERROR;
			rows.set(id, { ...resolved, state, measured_at: result?.measured_at ?? null });
		}
	};
}

function renderNodeSettings(section, data, features, main_node, latency) {
	let s = section, o;
	s.rowcolors = true;
	s.sortable = true;
	s.nodescriptions = true;
	s.max_cols = 7;
	s.modaltitle = L.bind(hp.loadModalTitle, this, _('Node'), _('Add a node'), data[0]);
	s.sectiontitle = L.bind(hp.loadDefaultLabel, this, data[0]);
	s.refreshNodeLatencyRow = function(section_id) {
		let row_state = latency.get(section_id);
		let latency_id = 'cbi-%s-%s-_latency'.format(data[0], section_id);
		let test_id = 'cbi-%s-%s-_test_latency'.format(data[0], section_id);

		let status_widget = this.map.findElement('id', latency_id);
		if (status_widget)
			status_widget.replaceChildren(renderNodeLatencyStatusNode(row_state));

		let test_widget = this.map.findElement('id', test_id);
		let test_button = test_widget ? test_widget.querySelector('button') : null;
		if (test_button) {
			test_button.textContent = getNodeLatencyActionTitle(row_state);
			test_button.disabled = (row_state.state === NODE_LATENCY_ROW_STATES.TESTING) ? true : null;
		}
	}

	s.handleNodeLatencyTests = function(section_ids) {
		section_ids = Array.from(new Set(section_ids || [])).filter((sid) => !!sid);
		for (let sid of section_ids) {
			latency.set(sid, NODE_LATENCY_ROW_STATES.TESTING, null);
			this.refreshNodeLatencyRow(sid);
		}

		const batches = [];
		for (let offset = 0; offset < section_ids.length; offset += 16)
			batches.push(section_ids.slice(offset, offset + 16));

		return batches.reduce((pending, batch) => pending.then(() => {
			return callNodeLatencyTest(batch).then((response) => {
				const results = Object.fromEntries((response?.results || [])
					.filter((result) => result?.node).map((result) => [result.node, result]));
				for (const sid of batch) {
					if (results[sid])
						latency.set(sid, null, results[sid]);
					else
						latency.set(sid, NODE_LATENCY_ROW_STATES.ERROR, {
							error: { code: 'invalid_response', message: 'missing node latency result' }
						});
				}
			}).catch((err) => {
				for (const sid of batch)
					latency.set(sid, NODE_LATENCY_ROW_STATES.ERROR, {
						error: { code: 'rpc_failed', message: String(err) }
					});
			}).then(() => {
				for (const sid of batch)
					this.refreshNodeLatencyRow(sid);
			});
		}), Promise.resolve());
	}
	s.handleNodeLatencyTest = function(section_id) {
		return this.handleNodeLatencyTests([section_id]);
	}

	o = s.option(form.Button, '_apply', _('Apply'));
	o.editable = true;
	o.modalonly = false;
	o.inputstyle = 'apply';
	o.inputtitle = function(section_id) {
		if (main_node == section_id) {
			this.readonly = true;
			return _('Applied');
		} else {
			this.readonly = false;
			return _('Apply');
		}
	}
	o.onclick = function(ev, section_id) {
		uci.set(data[0], 'config', 'main_node', section_id);

		return this.map.save(null, true).then(() => {
			ui.changes.apply(true);
		});
	}
	o = s.option(form.DummyValue, '_latency', _('Latency'));
	o.rawhtml = true;
	o.modalonly = false;
	o.textvalue = function(section_id) {
		return E('span', { 'id': 'cbi-%s-%s-_latency'.format(data[0], section_id) }, [
			renderNodeLatencyStatusNode(latency.get(section_id))
		]);
	}

	o = s.option(form.Button, '_test_latency', _('Test'));
	o.editable = true;
	o.modalonly = false;
	o.inputstyle = 'action';
	o.inputtitle = function(section_id) {
		return getNodeLatencyActionTitle(latency.get(section_id));
	}
	o.renderWidget = function(section_id, _option_index, cfgvalue) {
		let hiddenEl = new ui.Hiddenfield((cfgvalue != null) ? cfgvalue : '', {
			id: this.cbid(section_id)
		});
		let outputEl = E('output', { 'for': this.cbid(section_id) });
		let row_state = latency.get(section_id);

		latency.sections.set(section_id, s);
		outputEl.appendChild(E('button', {
			'class': 'cbi-button cbi-button-action',
			'type': 'button',
			'click': () => s.handleNodeLatencyTest(section_id),
			'disabled': (row_state.state === NODE_LATENCY_ROW_STATES.TESTING) ? true : null
		}, [ getNodeLatencyActionTitle(row_state) ]));

		return E([ outputEl, hiddenEl.render() ]);
	}

	o = s.option(form.Value, 'label', _('Label'));
	o.load = L.bind(hp.loadDefaultLabel, this, data[0]);
	o.validate = L.bind(hp.validateUniqueValue, this, data[0], 'node', 'label');
	o.rmempty = false;
	o.modalonly = true;

	o = s.option(form.ListValue, 'type', _('Type'));
	o.value('direct', _('Direct'));
	o.value('anytls', _('AnyTLS'));
	o.value('http', _('HTTP'));
	if (features.with_quic) {
		o.value('hysteria', _('Hysteria'));
		o.value('hysteria2', _('Hysteria2'));
	}
	o.value('shadowsocks', _('Shadowsocks'));
	o.value('shadowtls', _('ShadowTLS'));
	o.value('socks', _('SOCKS'));
	o.value('ssh', _('SSH'));
	o.value('trojan', _('Trojan'));
	if (features.with_quic)
		o.value('tuic', _('TUIC'));
	if (features.with_wireguard)
		o.value('wireguard', _('WireGuard'));
	o.value('vless', _('VLESS'));
	o.value('vmess', _('VMess'));
	o.rmempty = false;

	o = s.option(form.Value, 'address', _('Address'));
	o.datatype = 'host';
	o.depends({'type': 'direct', '!reverse': true});
	o.rmempty = false;

	o = s.option(form.Value, 'port', _('Port'));
	o.datatype = 'port';
	o.depends({'type': 'direct', '!reverse': true});
	o.rmempty = false;

	o = s.option(form.Value, 'username', _('Username'));
	o.depends('type', 'http');
	o.depends('type', 'socks');
	o.depends('type', 'ssh');
	o.modalonly = true;

	o = s.option(form.Value, 'password', _('Password'));
	o.password = true;
	o.depends('type', 'anytls');
	o.depends('type', 'http');
	o.depends('type', 'hysteria2');
	o.depends('type', 'shadowsocks');
	o.depends('type', 'ssh');
	o.depends('type', 'trojan');
	o.depends('type', 'tuic');
	o.depends({'type': 'shadowtls', 'shadowtls_version': '2'});
	o.depends({'type': 'shadowtls', 'shadowtls_version': '3'});
	o.depends({'type': 'socks', 'socks_version': '5'});
	o.validate = function(section_id, value) {
		if (section_id) {
			let type = this.section.formvalue(section_id, 'type');
			let required_type = [ 'anytls', 'shadowsocks', 'shadowtls', 'trojan' ];

			if (required_type.includes(type)) {
				if (type === 'shadowsocks') {
					let encmode = this.section.formvalue(section_id, 'shadowsocks_encrypt_method');
					if (encmode === 'none')
						return true;
				}
				if (!value)
					return _('Expecting: %s').format(_('non-empty value'));
			}
		}

		return true;
	}
	o.modalonly = true;

	/* AnyTLS config start */
	o = s.option(form.Value, 'anytls_idle_session_check_interval', _('Idle session check interval'),
		_('Interval checking for idle sessions, in seconds.'));
	o.datatype = 'uinteger';
	o.placeholder = '30';
	o.depends('type', 'anytls');
	o.modalonly = true;

	o = s.option(form.Value, 'anytls_idle_session_timeout', _('Idle session check timeout'),
		_('In the check, close sessions that have been idle for longer than this, in seconds.'));
	o.datatype = 'uinteger';
	o.placeholder = '120';
	o.depends('type', 'anytls');
	o.modalonly = true;

	o = s.option(form.Value, 'anytls_min_idle_session', _('Minimum idle sessions'),
		_('In the check, at least the first <code>n</code> idle sessions are kept open.'));
	o.datatype = 'uinteger';
	o.placeholder = '0';
	o.depends('type', 'anytls');
	o.modalonly = true;
	/* AnyTLS config end */

	/* Hysteria (2) config start */
	o = s.option(form.DynamicList, 'hysteria_hopping_port', _('Hopping port'));
	o.depends('type', 'hysteria');
	o.depends('type', 'hysteria2');
	o.validate = hp.validatePortRange;
	o.modalonly = true;

	o = s.option(form.Value, 'hysteria_hop_interval', _('Hop interval'),
		_('Port hopping interval in seconds.'));
	o.datatype = 'and(uinteger,min(5))';
	o.placeholder = '30';
	o.depends({'type': 'hysteria', 'hysteria_hopping_port': /[\s\S]/});
	o.depends({'type': 'hysteria2', 'hysteria_hopping_port': /[\s\S]/});
	o.modalonly = true;

	o = s.option(form.Value, 'hysteria_hop_interval_max', _('Maximum hop interval'),
		_('Maximum port hopping interval in seconds. The actual interval is randomly chosen between the hop interval (30 seconds by default) and this value. Leave empty to use a fixed interval.'));
	o.datatype = 'and(uinteger,min(5))';
	o.depends({'type': 'hysteria2', 'hysteria_hopping_port': /[\s\S]/});
	o.validate = function(section_id, value) {
		if (!value)
			return true;

		const interval = this.section.formvalue(section_id, 'hysteria_hop_interval') || '30';
		if (Number(value) < Number(interval))
			return _('Must be greater than or equal to the hop interval.');

		return true;
	};
	o.modalonly = true;

	o = s.option(form.ListValue, 'hysteria_network', _('Network'));
	o.value('', _('TCP and UDP'));
	o.value('udp');
	o.value('tcp');
	o.default = '';
	o.depends('type', 'hysteria');
	o.depends('type', 'hysteria2');
	o.modalonly = true;

	o = s.option(form.ListValue, 'hysteria_auth_type', _('Authentication type'));
	o.value('', _('Disable'));
	o.value('base64', _('Base64'));
	o.value('string', _('String'));
	o.depends('type', 'hysteria');
	o.modalonly = true;

	o = s.option(form.Value, 'hysteria_auth_payload', _('Authentication payload'));
	o.password = true
	o.depends({'type': 'hysteria', 'hysteria_auth_type': /[\s\S]/});
	o.rmempty = false;
	o.modalonly = true;

	o = s.option(form.ListValue, 'hysteria_obfs_type', _('Obfuscate type'));
	o.value('', _('Disable'));
	o.value('salamander', _('Salamander'));
	o.value('gecko', _('Gecko'));
	o.depends('type', 'hysteria2');
	o.modalonly = true;

	o = s.option(form.Value, 'hysteria_obfs_password', _('Obfuscate password'));
	o.password = true;
	o.depends('type', 'hysteria');
	o.depends({'type': 'hysteria2', 'hysteria_obfs_type': /[\s\S]/});
	o.modalonly = true;

	o = s.option(form.Value, 'hysteria_down_mbps', _('Max download speed'),
		_('Max download speed in Mbps.'));
	o.datatype = 'uinteger';
	o.depends('type', 'hysteria');
	o.depends('type', 'hysteria2');
	o.validate = function(section_id, value) {
		if (section_id && this.section.formvalue(section_id, 'type') === 'hysteria' && !value)
			return _('Expecting: %s').format(_('non-empty value'));

		return true;
	}
	o.modalonly = true;

	o = s.option(form.Value, 'hysteria_up_mbps', _('Max upload speed'),
		_('Max upload speed in Mbps.'));
	o.datatype = 'uinteger';
	o.depends('type', 'hysteria');
	o.depends('type', 'hysteria2');
	o.validate = function(section_id, value) {
		if (section_id && this.section.formvalue(section_id, 'type') === 'hysteria' && !value)
			return _('Expecting: %s').format(_('non-empty value'));

		return true;
	}
	o.modalonly = true;

	o = s.option(form.Value, 'hysteria_stream_receive_window', _('QUIC stream receive window'),
		_('The QUIC stream-level flow control window for receiving data.'));
	o.datatype = 'uinteger';
	o.depends('type', 'hysteria');
	o.depends('type', 'hysteria2');
	o.modalonly = true;

	o = s.option(form.Value, 'hysteria_connection_receive_window', _('QUIC connection receive window'),
		_('The QUIC connection-level flow control window for receiving data.'));
	o.datatype = 'uinteger';
	o.depends('type', 'hysteria');
	o.depends('type', 'hysteria2');
	o.modalonly = true;

	o = s.option(form.Flag, 'hysteria_disable_path_mtu_discovery', _('Disable path MTU discovery'),
		_('Disables Path MTU Discovery (RFC 8899). Packets will then be at most 1252 (IPv4) / 1232 (IPv6) bytes in size.'));
	o.depends('type', 'hysteria');
	o.depends('type', 'hysteria2');
	o.modalonly = true;

	o = s.option(form.Flag, 'hysteria_disable_chrome_parrot', _('Disable Chrome QUIC fingerprint imitation'),
		_('Disable Chrome QUIC handshake fingerprint imitation for compatibility with servers using Ed25519 certificates.'));
	o.depends('type', 'hysteria2');
	o.modalonly = true;
	/* Hysteria (2) config end */

	/* Shadowsocks config start */
	o = s.option(form.ListValue, 'shadowsocks_encrypt_method', _('Encrypt method'));
	for (let i of hp.shadowsocks_encrypt_methods)
		o.value(i);
	/* Stream ciphers */
	o.value('aes-128-ctr');
	o.value('aes-192-ctr');
	o.value('aes-256-ctr');
	o.value('aes-128-cfb');
	o.value('aes-192-cfb');
	o.value('aes-256-cfb');
	o.value('chacha20');
	o.value('chacha20-ietf');
	o.value('rc4-md5');
	o.default = 'aes-128-gcm';
	o.depends('type', 'shadowsocks');
	o.rmempty = false;
	o.modalonly = true;

	o = s.option(form.ListValue, 'shadowsocks_plugin', _('Plugin'));
	o.value('', _('None'));
	o.value('obfs-local');
	o.value('v2ray-plugin');
	o.depends('type', 'shadowsocks');
	o.modalonly = true;

	o = s.option(form.Value, 'shadowsocks_plugin_opts', _('Plugin opts'));
	o.depends('shadowsocks_plugin', 'obfs-local');
	o.depends('shadowsocks_plugin', 'v2ray-plugin');
	o.modalonly = true;
	/* Shadowsocks config end */

	/* ShadowTLS config */
	o = s.option(form.ListValue, 'shadowtls_version', _('ShadowTLS version'));
	o.value('1', _('v1'));
	o.value('2', _('v2'));
	o.value('3', _('v3'));
	o.default = '1';
	o.depends('type', 'shadowtls');
	o.rmempty = false;
	o.modalonly = true;

	/* SOCKS config */
	o = s.option(form.ListValue, 'socks_version', _('SOCKS version'));
	o.value('4', _('SOCKS4'));
	o.value('4a', _('SOCKS4A'));
	o.value('5', _('SOCKS5'));
	o.default = '5';
	o.depends('type', 'socks');
	o.rmempty = false;
	o.modalonly = true;

	/* SSH config start */
	o = s.option(form.Value, 'ssh_client_version', _('Client version'),
		_('Random version will be used if empty.'));
	o.depends('type', 'ssh');
	o.modalonly = true;

	o = s.option(form.DynamicList, 'ssh_host_key', _('Host key'),
		_('Accept any if empty.'));
	o.depends('type', 'ssh');
	o.modalonly = true;

	o = s.option(form.DynamicList, 'ssh_host_key_algo', _('Host key algorithms'))
	o.depends('type', 'ssh');
	o.modalonly = true;

	o = s.option(form.DynamicList, 'ssh_priv_key', _('Private key'));
	o.password = true;
	o.depends('type', 'ssh');
	o.modalonly = true;

	o = s.option(form.Value, 'ssh_priv_key_pp', _('Private key passphrase'));
	o.password = true;
	o.depends('type', 'ssh');
	o.modalonly = true;
	/* SSH config end */

	/* TUIC config start */
	o = s.option(form.Value, 'uuid', _('UUID'));
	o.password = true;
	o.depends('type', 'tuic');
	o.depends('type', 'vless');
	o.depends('type', 'vmess');
	o.validate = hp.validateUUID;
	o.modalonly = true;

	o = s.option(form.ListValue, 'tuic_congestion_control', _('Congestion control algorithm'),
		_('QUIC congestion control algorithm.'));
	o.value('cubic', _('CUBIC'));
	o.value('new_reno', _('New Reno'));
	o.value('bbr', _('BBR'));
	o.default = 'cubic';
	o.depends('type', 'tuic');
	o.rmempty = false;
	o.modalonly = true;

	o = s.option(form.ListValue, 'tuic_udp_relay_mode', _('UDP relay mode'),
		_('UDP packet relay mode.'));
	o.value('', _('Default'));
	o.value('native', _('Native'));
	o.value('quic', _('QUIC'));
	o.depends('type', 'tuic');
	o.modalonly = true;

	o = s.option(form.Flag, 'tuic_udp_over_stream', _('UDP over stream'),
		_('This is the TUIC port of the UDP over TCP protocol, designed to provide a QUIC stream based UDP relay mode that TUIC does not provide.'));
	o.depends({'type': 'tuic','tuic_udp_relay_mode': ''});
	o.modalonly = true;

	o = s.option(form.Flag, 'tuic_enable_zero_rtt', _('Enable 0-RTT handshake'),
		_('Enable 0-RTT QUIC connection handshake on the client side. This is not impacting much on the performance, as the protocol is fully multiplexed.<br/>' +
			'Disabling this is highly recommended, as it is vulnerable to replay attacks.'));
	o.depends('type', 'tuic');
	o.modalonly = true;

	o = s.option(form.Value, 'tuic_heartbeat', _('Heartbeat interval'),
		_('Interval for sending heartbeat packets for keeping the connection alive (in seconds).'));
	o.datatype = 'uinteger';
	o.default = '10';
	o.depends('type', 'tuic');
	o.modalonly = true;
	/* TUIC config end */

	/* VMess / VLESS config start */
	o = s.option(form.ListValue, 'vless_flow', _('Flow'));
	o.value('', _('None'));
	o.value('xtls-rprx-vision');
	o.depends('type', 'vless');
	o.modalonly = true;

	o = s.option(form.Value, 'vmess_alterid', _('Alter ID'),
		_('Legacy protocol support (VMess MD5 Authentication) is provided for compatibility purposes only, use of alterId > 1 is not recommended.'));
	o.datatype = 'uinteger';
	o.depends('type', 'vmess');
	o.modalonly = true;

	o = s.option(form.ListValue, 'vmess_encrypt', _('Encrypt method'));
	o.value('auto');
	o.value('none');
	o.value('zero');
	o.value('aes-128-gcm');
	o.value('chacha20-poly1305');
	o.default = 'auto';
	o.depends('type', 'vmess');
	o.rmempty = false;
	o.modalonly = true;

	o = s.option(form.Flag, 'vmess_global_padding', _('Global padding'),
		_('Protocol parameter. Will waste traffic randomly if enabled (enabled by default in v2ray and cannot be disabled).'));
	o.default = o.enabled;
	o.depends('type', 'vmess');
	o.rmempty = false;
	o.modalonly = true;

	o = s.option(form.Flag, 'vmess_authenticated_length', _('Authenticated length'),
		_('Protocol parameter. Enable length block encryption.'));
	o.depends('type', 'vmess');
	o.modalonly = true;
	/* VMess config end */

	/* Transport config start */
	o = s.option(form.ListValue, 'transport', _('Transport'),
		_('No TCP transport, plain HTTP is merged into the HTTP transport.'));
	o.value('', _('None'));
	o.value('grpc', _('gRPC'));
	o.value('http', _('HTTP'));
	o.value('httpupgrade', _('HTTPUpgrade'));
	o.value('quic', _('QUIC'));
	o.value('ws', _('WebSocket'));
	o.depends('type', 'trojan');
	o.depends('type', 'vless');
	o.depends('type', 'vmess');
	o.onchange = function(ev, section_id, value) {
		let desc = this.map.findElement('id', 'cbid.homeproxy.%s.transport'.format(section_id)).nextElementSibling;
		if (value === 'http')
			desc.innerHTML = _('TLS is not enforced. If TLS is not configured, plain HTTP 1.1 is used.');
		else if (value === 'quic')
			desc.innerHTML = _('No additional encryption support: It\'s basically duplicate encryption.');
		else
			desc.innerHTML = _('No TCP transport, plain HTTP is merged into the HTTP transport.');

		let tls = this.map.findElement('id', 'cbid.homeproxy.%s.tls'.format(section_id)).firstElementChild;
		if ((value === 'http' && tls.checked) || (value === 'grpc' && !features.with_grpc)) {
			this.map.findElement('id', 'cbid.homeproxy.%s.http_idle_timeout'.format(section_id)).nextElementSibling.innerHTML =
				_('Specifies the period of time (in seconds) after which a health check will be performed using a ping frame if no frames have been received on the connection.<br/>' +
					'Please note that a ping response is considered a received frame, so if there is no other traffic on the connection, the health check will be executed every interval.');

			this.map.findElement('id', 'cbid.homeproxy.%s.http_ping_timeout'.format(section_id)).nextElementSibling.innerHTML =
				_('Specifies the timeout duration (in seconds) after sending a PING frame, within which a response must be received.<br/>' +
					'If a response to the PING frame is not received within the specified timeout duration, the connection will be closed.');
		} else if (value === 'grpc' && features.with_grpc) {
			this.map.findElement('id', 'cbid.homeproxy.%s.http_idle_timeout'.format(section_id)).nextElementSibling.innerHTML =
				_('If the transport doesn\'t see any activity after a duration of this time (in seconds), it pings the client to check if the connection is still active.');

			this.map.findElement('id', 'cbid.homeproxy.%s.http_ping_timeout'.format(section_id)).nextElementSibling.innerHTML =
				_('The timeout (in seconds) that after performing a keepalive check, the client will wait for activity. If no activity is detected, the connection will be closed.');
		}
	}
	o.modalonly = true;

	/* gRPC config start */
	o = s.option(form.Value, 'grpc_servicename', _('gRPC service name'));
	o.depends('transport', 'grpc');
	o.modalonly = true;

	if (features.with_grpc) {
		o = s.option(form.Flag, 'grpc_permit_without_stream', _('gRPC permit without stream'),
			_('If enabled, the client transport sends keepalive pings even with no active connections.'));
		o.depends('transport', 'grpc');
		o.modalonly = true;
	}
	/* gRPC config end */

	/* HTTP(Upgrade) config start */
	o = s.option(form.DynamicList, 'http_host', _('Host'));
	o.datatype = 'hostname';
	o.depends('transport', 'http');
	o.modalonly = true;

	o = s.option(form.Value, 'httpupgrade_host', _('Host'));
	o.datatype = 'hostname';
	o.depends('transport', 'httpupgrade');
	o.modalonly = true;

	o = s.option(form.Value, 'http_path', _('Path'));
	o.depends('transport', 'http');
	o.depends('transport', 'httpupgrade');
	o.modalonly = true;

	o = s.option(form.Value, 'http_method', _('Method'));
	o.value('GET', _('GET'));
	o.value('PUT', _('PUT'));
	o.depends('transport', 'http');
	o.modalonly = true;

	o = s.option(form.Value, 'http_idle_timeout', _('Idle timeout'),
		_('Specifies the period of time (in seconds) after which a health check will be performed using a ping frame if no frames have been received on the connection.<br/>' +
			'Please note that a ping response is considered a received frame, so if there is no other traffic on the connection, the health check will be executed every interval.'));
	o.datatype = 'uinteger';
	o.depends('transport', 'grpc');
	o.depends({'transport': 'http', 'tls': '1'});
	o.modalonly = true;

	o = s.option(form.Value, 'http_ping_timeout', _('Ping timeout'),
		_('Specifies the timeout duration (in seconds) after sending a PING frame, within which a response must be received.<br/>' +
			'If a response to the PING frame is not received within the specified timeout duration, the connection will be closed.'));
	o.datatype = 'uinteger';
	o.depends('transport', 'grpc');
	o.depends({'transport': 'http', 'tls': '1'});
	o.modalonly = true;
	/* HTTP config end */

	/* WebSocket config start */
	o = s.option(form.Value, 'ws_host', _('Host'));
	o.depends('transport', 'ws');
	o.modalonly = true;

	o = s.option(form.Value, 'ws_path', _('Path'));
	o.depends('transport', 'ws');
	o.modalonly = true;

	o = s.option(form.Value, 'websocket_early_data', _('Early data'),
		_('Allowed payload size is in the request.'));
	o.datatype = 'uinteger';
	o.value('2048');
	o.depends('transport', 'ws');
	o.modalonly = true;

	o = s.option(form.Value, 'websocket_early_data_header', _('Early data header name'));
	o.value('Sec-WebSocket-Protocol');
	o.depends('transport', 'ws');
	o.modalonly = true;
	/* WebSocket config end */

	o = s.option(form.ListValue, 'packet_encoding', _('Packet encoding'));
	o.value('none', _('None'));
	o.value('packetaddr', _('packet addr (v2ray-core v5+)'));
	o.value('xudp', _('XUDP (Xray-core)'));
	o.rmempty = false;
	o.cfgvalue = function(section_id) {
		const value = uci.get('homeproxy', section_id, 'packet_encoding');
		return value == null ? (uci.get('homeproxy', section_id, 'type') === 'vless' ? 'xudp' : 'none') : (value || 'none');
	};
	o.depends('type', 'vless');
	o.depends('type', 'vmess');
	o.modalonly = true;
	/* Transport config end */

	/* Wireguard config start */
	o = s.option(form.DynamicList, 'wireguard_local_address', _('Local address'),
		_('List of IP (v4 or v6) addresses prefixes to be assigned to the interface.'));
	o.datatype = 'cidr';
	o.depends('type', 'wireguard');
	o.rmempty = false;
	o.modalonly = true;

	o = s.option(form.Value, 'wireguard_private_key', _('Private key'),
		_('WireGuard requires base64-encoded private keys.'));
	o.password = true;
	o.depends('type', 'wireguard');
	o.validate = L.bind(hp.validateBase64Key, this, 44);
	o.rmempty = false;
	o.modalonly = true;

	o = s.option(form.Value, 'wireguard_peer_public_key', _('Peer public key'),
		_('WireGuard peer public key.'));
	o.depends('type', 'wireguard');
	o.validate = L.bind(hp.validateBase64Key, this, 44);
	o.rmempty = false;
	o.modalonly = true;

	o = s.option(form.Value, 'wireguard_pre_shared_key', _('Pre-shared key'),
		_('WireGuard pre-shared key.'));
	o.password = true;
	o.depends('type', 'wireguard');
	o.validate = L.bind(hp.validateBase64Key, this, 44);
	o.modalonly = true;

	o = s.option(form.DynamicList, 'wireguard_reserved', _('Reserved field bytes'));
	o.datatype = 'integer';
	o.depends('type', 'wireguard');
	o.modalonly = true;

	o = s.option(form.Value, 'wireguard_mtu', _('MTU'));
	o.datatype = 'range(0,9000)';
	o.placeholder = '1408';
	o.depends('type', 'wireguard');
	o.modalonly = true;

	o = s.option(form.Value, 'wireguard_persistent_keepalive_interval', _('Persistent keepalive interval'),
		_('In seconds. Disabled by default.'));
	o.datatype = 'uinteger';
	o.depends('type', 'wireguard');
	o.modalonly = true;
	/* Wireguard config end */

	/* Mux config start */
	o = s.option(form.Flag, 'multiplex', _('Multiplex'));
	o.depends('type', 'shadowsocks');
	o.depends('type', 'trojan');
	o.depends('type', 'vless');
	o.depends('type', 'vmess');
	o.modalonly = true;

	o = s.option(form.ListValue, 'multiplex_protocol', _('Protocol'),
		_('Multiplex protocol.'));
	o.value('h2mux');
	o.value('smux');
	o.value('yamux');
	o.default = 'h2mux';
	o.depends('multiplex', '1');
	o.rmempty = false;
	o.modalonly = true;

	o = s.option(form.Value, 'multiplex_max_connections', _('Maximum connections'));
	o.datatype = 'uinteger';
	o.depends('multiplex', '1');
	o.modalonly = true;

	o = s.option(form.Value, 'multiplex_min_streams', _('Minimum streams'),
		_('Minimum multiplexed streams in a connection before opening a new connection.'));
	o.datatype = 'uinteger';
	o.depends('multiplex', '1');
	o.modalonly = true;

	o = s.option(form.Value, 'multiplex_max_streams', _('Maximum streams'),
		_('Maximum multiplexed streams in a connection before opening a new connection.<br/>' +
			'Conflict with <code>%s</code> and <code>%s</code>.').format(
				_('Maximum connections'), _('Minimum streams')));
	o.datatype = 'uinteger';
	o.depends({'multiplex': '1', 'multiplex_max_connections': '', 'multiplex_min_streams': ''});
	o.modalonly = true;

	o = s.option(form.Flag, 'multiplex_padding', _('Enable padding'));
	o.depends('multiplex', '1');
	o.modalonly = true;

	o = s.option(form.Flag, 'multiplex_brutal', _('Enable TCP Brutal'),
		_('Enable TCP Brutal congestion control algorithm.'));
	o.depends('multiplex', '1');
	o.modalonly = true;

	o = s.option(form.Value, 'multiplex_brutal_down', _('Download bandwidth'),
		_('Download bandwidth in Mbps.'));
	o.datatype = 'uinteger';
	o.depends('multiplex_brutal', '1');
	o.modalonly = true;

	o = s.option(form.Value, 'multiplex_brutal_up', _('Upload bandwidth'),
		_('Upload bandwidth in Mbps.'));
	o.datatype = 'uinteger';
	o.depends('multiplex_brutal', '1');
	o.modalonly = true;
	/* Mux config end */

	/* TLS config start */
	o = s.option(form.Flag, 'tls', _('TLS'));
	o.depends('type', 'anytls');
	o.depends('type', 'http');
	o.depends('type', 'hysteria');
	o.depends('type', 'hysteria2');
	o.depends('type', 'shadowtls');
	o.depends('type', 'trojan');
	o.depends('type', 'tuic');
	o.depends('type', 'vless');
	o.depends('type', 'vmess');
	o.validate = function(section_id, _value) {
		if (section_id) {
			let type = this.map.lookupOption('type', section_id)[0].formvalue(section_id);
			let transport_options = this.map.lookupOption('transport', section_id);
			let transport = transport_options?.[0]?.formvalue(section_id);
			let tls = this.map.findElement('id', 'cbid.homeproxy.%s.tls'.format(section_id)).firstElementChild;

			if (['anytls', 'hysteria', 'hysteria2', 'shadowtls', 'tuic'].includes(type) || transport === 'quic') {
				tls.checked = true;
				tls.disabled = true;
			} else {
				tls.disabled = null;
			}
		}

		return true;
	}
	o.modalonly = true;

	o = s.option(form.Value, 'tls_sni', _('TLS SNI'),
		_('Used to verify the hostname on the returned certificates unless insecure is given.'));
	o.depends('tls', '1');
	o.modalonly = true;

	o = s.option(form.DynamicList, 'tls_alpn', _('TLS ALPN'),
		_('List of supported application level protocols, in order of preference.'));
	o.depends('tls', '1');
	o.modalonly = true;

	o = s.option(form.Flag, 'tls_insecure', _('Allow insecure'),
		_('Allow insecure connection at TLS client.') +
		'<br/>' +
		_('This is <strong>DANGEROUS</strong>, your traffic is almost like <strong>PLAIN TEXT</strong>! Use at your own risk!'));
	o.depends('tls', '1');
	o.onchange = allowInsecureConfirm;
	o.modalonly = true;

	hp.addTLSOptions(s);

	o = s.option(form.Flag, 'tls_self_sign', _('Append self-signed certificate'),
		_('If you have the root certificate, use this option instead of allowing insecure.'));
	o.depends('tls_insecure', '0');
	o.modalonly = true;

	o = s.option(form.Value, 'tls_cert_path', _('Certificate path'),
		_('The path to the server certificate, in PEM format.'));
	o.value('/etc/homeproxy/certs/client_ca.pem');
	o.depends('tls_self_sign', '1');
	o.validate = hp.validateCertificatePath;
	o.rmempty = false;
	o.modalonly = true;

	o = s.option(form.Button, '_upload_cert', _('Upload certificate'),
		_('<strong>Save your configuration before uploading files!</strong>'));
	o.inputstyle = 'action';
	o.inputtitle = _('Upload...');
	o.depends({'tls_self_sign': '1', 'tls_cert_path': '/etc/homeproxy/certs/client_ca.pem'});
	o.onclick = L.bind(hp.uploadCertificate, this, _('certificate'), 'client_ca');
	o.modalonly = true;

	o = s.option(form.Flag, 'tls_ech', _('Enable ECH'),
		_('ECH (Encrypted Client Hello) is a TLS extension that allows a client to encrypt the first part of its ClientHello message.'));
	o.depends('tls', '1');
	o.modalonly = true;

	o = s.option(form.Value, 'tls_ech_config_path', _('ECH config path'),
		_('The path to the ECH config, in PEM format. If empty, load from DNS will be attempted.'));
	o.value('/etc/homeproxy/certs/client_ech_conf.pem');
	o.depends('tls_ech', '1');
	o.modalonly = true;

	o = s.option(form.Value, 'tls_ech_query_server_name', _('ECH query domain'),
		_('Domain used to query ECH records. The TLS server name is used when empty.'));
	o.datatype = 'hostname';
	o.depends('tls_ech', '1');
	o.modalonly = true;

	o = s.option(form.Value, 'tls_ech_query_server', _('ECH DNS server'),
		_('DNS server used only to obtain ECH records. Supports https:// and udp:// URLs.'));
	o.depends('tls_ech', '1');
	o.modalonly = true;
	o.validate = function(_section_id, value) {
		if (!value)
			return true;
		try {
			const url = new URL(value);
			return (['https:', 'udp:'].includes(url.protocol) && url.hostname &&
				!url.username && !url.password && !url.hash) || _('Invalid ECH DNS query settings.');
		} catch (e) {
			return _('Invalid ECH DNS query settings.');
		}
	};

	o = s.option(form.Button, '_upload_ech_config', _('Upload ECH config'),
		_('<strong>Save your configuration before uploading files!</strong>'));
	o.inputstyle = 'action';
	o.inputtitle = _('Upload...');
	o.depends({'tls_ech': '1', 'tls_ech_config_path': '/etc/homeproxy/certs/client_ech_conf.pem'});
	o.onclick = L.bind(hp.uploadCertificate, this, _('ECH config'), 'client_ech_conf');
	o.modalonly = true;

	if (features.with_utls) {
		o = s.option(form.ListValue, 'tls_utls', _('uTLS fingerprint'),
			_('uTLS is a fork of "crypto/tls", which provides ClientHello fingerprinting resistance.'));
		o.value('', _('Disable'));
		o.value('360');
		o.value('android');
		o.value('chrome');
		o.value('edge');
		o.value('firefox');
		o.value('ios');
		o.value('qq');
		o.value('random');
		o.value('randomized');
		o.value('safari');
		o.depends({'tls': '1', 'type': /^((?!hysteria2?|tuic$).)+$/});
		o.validate = function(section_id, value) {
			if (section_id) {
				let tls_reality = this.map.findElement('id', 'cbid.homeproxy.%s.tls_reality'.format(section_id)).firstElementChild;
				if (tls_reality.checked && !value)
					return _('Expecting: %s').format(_('non-empty value'));

				let vless_flow = this.map.lookupOption('vless_flow', section_id)[0].formvalue(section_id);
				if ((tls_reality.checked || vless_flow) && ['360', 'android'].includes(value))
					return _('Unsupported fingerprint!');
			}

			return true;
		}
		o.modalonly = true;

		o = s.option(form.Flag, 'tls_reality', _('REALITY'));
		o.depends({'tls': '1', 'type': 'anytls'});
		o.depends({'tls': '1', 'type': 'vless'});
		o.modalonly = true;

		o = s.option(form.Value, 'tls_reality_public_key', _('REALITY public key'));
		o.password = true;
		o.depends('tls_reality', '1');
		o.rmempty = false;
		o.modalonly = true;

		o = s.option(form.Value, 'tls_reality_short_id', _('REALITY short ID'));
		o.password = true;
		o.depends('tls_reality', '1');
		o.modalonly = true;
	}
	/* TLS config end */

	/* Extra settings start */
	o = s.option(form.Flag, 'tcp_fast_open', _('TCP fast open'));
	o.depends({'type': 'anytls', '!reverse': true});
	o.modalonly = true;

	o = s.option(form.Flag, 'tcp_multi_path', _('TCP multi-path'));
	o.modalonly = true;

	o = s.option(form.Flag, 'udp_fragment', _('UDP fragment'),
		_('Enable UDP fragmentation.'));
	o.modalonly = true;

	o = s.option(form.Flag, 'udp_over_tcp', _('UDP over TCP'),
		_('Enable the SUoT protocol, requires server support. Conflict with multiplex.'));
	o.depends('type', 'socks');
	o.depends({'type': 'shadowsocks', 'multiplex': '0'});
	o.modalonly = true;

	o = s.option(form.ListValue, 'udp_over_tcp_version', _('SUoT version'));
	o.value('1', _('v1'));
	o.value('2', _('v2'));
	o.default = '2';
	o.depends('udp_over_tcp', '1');
	o.modalonly = true;
	/* Extra settings end */

	return s;
}

return view.extend({
	load() {
		return Promise.all([
			uci.load('homeproxy'),
			hp.getBuiltinFeatures()
		]);
	},

	render(data) {
		let m, s, o, ss, so;
		let main_node = uci.get(data[0], 'config', 'main_node');
		let features = data[1];
		let node_latency_row_state = createNodeLatencyRowStateModel();

		/* Cache subscription information, it will be called multiple times */
		const subinfo = hp.getSubscriptionGroups(data[0]);

		m = new form.Map('homeproxy', _('Edit Nodes'));
		const saveMap = m.save;
		m.save = function(cb, silent) {
			return saveMap.call(this, () => Promise.resolve(
				typeof cb === 'function' ? cb() : null
			).then(() => hp.reconcileUrltestNodes(data[0])), silent);
		};

		s = m.section(form.NamedSection, 'subscription', 'homeproxy');

		/* Node settings start */
		/* User nodes start */
		s.tab('node', _('Nodes'));
		o = s.taboption('node', form.SectionValue, '_node', form.GridSection, 'node');
		ss = renderNodeSettings(o.subsection, data, features, main_node, node_latency_row_state);
		ss.addremove = true;
		ss.filter = function(section_id) {
			return !uci.get(data[0], section_id, 'grouphash');
		}
		/* Import subscription links start */
		/* Thanks to luci-app-shadowsocks-libev */
		ss.handleLinkImport = function() {
			let textarea = new ui.Textarea();
			ui.showModal(_('Import share links'), [
				E('p', _('Support Hysteria, Shadowsocks, Trojan, v2rayN (VMess), and XTLS (VLESS) online configuration delivery standard.')),
				textarea.render(),
				E('div', { class: 'right' }, [
					E('button', {
						class: 'btn',
						click: ui.hideModal
					}, [ _('Cancel') ]),
					'',
					E('button', {
						class: 'btn cbi-button-action',
						click: ui.createHandlerFn(this, () => {
							const input_links = [...new Set(textarea.getValue().split('\n').map(line => line.trim()).filter(Boolean))];
							if (input_links.length) {
								let allow_insecure = uci.get(data[0], 'subscription', 'allow_insecure');
								let packet_encoding = uci.get(data[0], 'subscription', 'packet_encoding');
								let imported_node = 0, import_errors = [];
								input_links.forEach((l) => {
									let sid = null;
									try {
										let config = share.parseShareLink(l, features);
										if (!config)
											return;
										if (config.tls === '1' && allow_insecure === '1')
											config.tls_insecure = '1'
										if (['vless', 'vmess'].includes(config.type) && !config.packet_encoding)
											config.packet_encoding = packet_encoding;

										sid = uci.add(data[0], 'node');
										Object.keys(config).forEach((k) => {
											uci.set(data[0], sid, k, config[k]);
										});
										imported_node++;
									} catch (e) {
										if (e.message && !import_errors.includes(e.message))
											import_errors.push(e.message);
										if (sid)
											uci.remove(data[0], sid);
									}
								});

								if (imported_node === 0)
									ui.addNotification(null, E('p', _('No valid share link found.') + ' ' + import_errors.join(' ')));
								else
									ui.addNotification(null, E('p', _('Successfully imported %s nodes of total %s.').format(
										imported_node, input_links.length) + ' ' + import_errors.join(' ')));

								return uci.save()
									.then(L.bind(this.map.load, this.map))
									.then(L.bind(this.map.reset, this.map))
									.then(L.ui.hideModal)
									.catch((err) => {
									ui.addNotification(null, E('p', _('Unknown error: %s.').format(err)), 'error');
									});
							} else {
								return ui.hideModal();
							}
						})
					}, [ _('Import') ])
				])
			])
		}
		ss.renderSectionAdd = function(/* ... */) {
			const el = hp.renderSectionAdd(this, arguments[0]);

			el.appendChild(E('button', {
				'class': 'cbi-button cbi-button-add',
				'title': _('Import share links'),
				'click': ui.createHandlerFn(this, 'handleLinkImport')
			}, [ _('Import share links') ]));

			return el;
		}
		/* Import subscription links end */
		/* User nodes end */

		/* Subscription nodes start */
		for (const info of subinfo) {
			s.tab('sub_' + info.hash, _('Sub (%s)').format(info.title));
			o = s.taboption('sub_' + info.hash, form.SectionValue, '_sub_' + info.hash, form.GridSection, 'node');
			ss = renderNodeSettings(o.subsection, data, features, main_node, node_latency_row_state);
			ss.filter = function(section_id) {
				return (uci.get(data[0], section_id, 'grouphash') === info.hash);
			}
		}
		/* Subscription nodes end */
		/* Node settings end */

		/* Subscriptions settings start */
		s.tab('subscription', _('Subscriptions'));

		o = s.taboption('subscription', form.Flag, 'auto_update', _('Auto update'),
			_('Auto update subscriptions and resources.'));
		o.rmempty = false;

			o = s.taboption('subscription', form.Value, 'auto_update_time', _('Cron expression'),
				_('Minutes (0-59), hours (0-23), days (1-31), months (1-12), weekdays (0-6).') +
				'<br/>' +
				'<a target="_blank" rel="noreferrer noopener" href="https://www.toolbox365.cn/tools/cron/">' +
				_('Cron expression online generator') + '</a>');
			o.default = '0 */6 * * *';
			o.placeholder = '0 */6 * * *';
			o.rmempty = false;
			o.validate = validateCronExpression;

		o = s.taboption('subscription', form.Flag, 'update_via_proxy', _('Update via proxy'),
			_('Update resources and subscriptions via proxy.'));
		o.rmempty = false;

		o = s.taboption('subscription', form.DynamicList, 'subscription_url', _('Subscription URLs'),
			_('Support Hysteria, Shadowsocks, Trojan, v2rayN (VMess), and XTLS (VLESS) online configuration delivery standard.'));
		o.validate = function(section_id, value) {
			if (section_id && value) {
				try {
					let url = new URL(value);
					if (!url.hostname)
						return _('Expecting: %s').format(_('valid URL'));
				}
				catch(e) {
					return _('Expecting: %s').format(_('valid URL'));
				}
			}

			return true;
		}

		o = s.taboption('subscription', form.ListValue, 'filter_nodes', _('Filter nodes'),
			_('Drop/keep specific nodes from subscriptions.'));
		o.value('disabled', _('Disable'));
		o.value('blacklist', _('Blacklist mode'));
		o.value('whitelist', _('Whitelist mode'));
		o.default = 'disabled';
		o.rmempty = false;

		o = s.taboption('subscription', form.DynamicList, 'filter_keywords', _('Filter keywords'),
			_('Drop/keep nodes that contain the specific keywords. <a target="_blank" href="https://www.toolbox365.cn/tools/regex/">Regex</a> is supported.'));
		o.depends({'filter_nodes': 'disabled', '!reverse': true});
		o.rmempty = false;

		o = s.taboption('subscription', form.Value, 'user_agent', _('User-Agent'));
		o.default = 'homeproxy';
		o.placeholder = 'homeproxy';
		o.rmempty = false;

		o = s.taboption('subscription', form.Flag, 'allow_insecure', _('Allow insecure'),
			_('Allow insecure connection by default when adding nodes from subscriptions.') +
			'<br/>' +
			_('This is <strong>DANGEROUS</strong>, your traffic is almost like <strong>PLAIN TEXT</strong>! Use at your own risk!'));
		o.rmempty = false;
		o.onchange = allowInsecureConfirm;

		o = s.taboption('subscription', form.ListValue, 'packet_encoding', _('Default packet encoding'));
		o.value('none', _('None'));
		o.value('packetaddr', _('packet addr (v2ray-core v5+)'));
		o.value('xudp', _('XUDP (Xray-core)'));
		o.default = 'xudp';
		o.rmempty = false;
		o.cfgvalue = function(section_id) {
		const value = uci.get('homeproxy', section_id, 'packet_encoding');
		return value == null ? 'xudp' : (value || 'none');
	};

		o = s.taboption('subscription', form.Button, '_save_subscriptions', _('Save subscriptions settings'),
			_('NOTE: Save current settings before updating subscriptions.'));
		o.inputstyle = 'apply';
		o.inputtitle = _('Save current settings');
		o.onclick = function() {
			return this.map.save(null, true).then(() => {
				ui.changes.apply(true);
			});
		}

		o = s.taboption('subscription', form.Button, '_update_subscriptions', _('Update nodes from subscriptions'));
		o.inputstyle = 'apply';
		o.inputtitle = function(section_id) {
			const sublist = L.toArray(uci.get(data[0], section_id, 'subscription_url'));
			if (sublist.length > 0) {
				return _('Update %s subscriptions').format(sublist.length);
			} else {
				this.readonly = true;
				return _('No subscription available')
			}
		}
		o.onclick = function() {
			return fs.exec('/etc/homeproxy/scripts/update_subscriptions.sh').then((res) => {
				if (res.code !== 0) {
					ui.addNotification(null, E('p', _('An error occurred during updating subscriptions: %s.').format(
						res.stderr || _('exit code %d').format(res.code))));
					return this.map.reset();
				}

				return location.reload();
			}).catch((err) => {
				ui.addNotification(null, E('p', _('An error occurred during updating subscriptions: %s.').format(err)));
				return this.map.reset();
			});
		}

		const subscriptionNodes = () => uci.sections(data[0], 'node')
			.filter(node => node.grouphash).map(node => node['.name']);

		o = s.taboption('subscription', form.Button, '_remove_subscriptions', _('Remove all nodes from subscriptions'));
		o.inputstyle = 'reset';
		o.inputtitle = function() {
			const subnodes = subscriptionNodes();

			if (subnodes.length > 0) {
				return _('Remove %s nodes').format(subnodes.length);
			} else {
				this.readonly = true;
				return _('No subscription node');
			}
		}
		o.onclick = function() {
			const subnodes = subscriptionNodes();

			for (let i in subnodes)
				uci.remove(data[0], subnodes[i]);

			if (subnodes.includes(uci.get(data[0], 'config', 'main_node')))
				uci.set(data[0], 'config', 'main_node', 'nil');

			this.inputtitle = _('%s nodes removed').format(subnodes.length);
			this.readonly = true;

			return this.map.save(null, true);
		}
		/* Subscriptions settings end */

		return m.render().then((el) => {
			let bulk_testing = false;
			let tabmenu_observer = null;
			let bulk_button = E('button', {
				'class': 'cbi-button cbi-button-action hp-bulk-latency-test',
				'click': ui.createHandlerFn(this, async () => {
					if (bulk_testing)
						return false;

					let section_ids = getActiveSubscriptionLatencySectionIds(el);
					if (!section_ids.length)
						return false;
					let target = node_latency_row_state.sections.get(section_ids[0]);
					if (!target)
						return false;

					bulk_testing = true;
					bulk_button.textContent = _('Testing current list...');
					bulk_button.disabled = true;

					try {
						await target.handleNodeLatencyTests(section_ids);
					} finally {
						bulk_testing = false;
						bulk_button.textContent = _('Test current list');
						bulk_button.disabled = false;
					}
					return true;
				})
			}, [ _('Test current list') ]);

			let updateBulkButtonVisibility = () => {
				bulk_button.style.display = shouldShowBulkLatencyButton(el) ? '' : 'none';
			};

			let attachBulkButton = () => {
				let actions = (el.parentElement ? el.parentElement.querySelector('.cbi-page-actions') : null) || document.querySelector('.cbi-page-actions');
				if (!actions)
					return false;

				if (!actions.querySelector('.hp-bulk-latency-test'))
					actions.insertBefore(bulk_button, actions.firstChild);

				updateBulkButtonVisibility();

				if (!tabmenu_observer) {
					let tabmenu = el.querySelector('.cbi-tabmenu');
					if (tabmenu) {
						tabmenu_observer = new MutationObserver(() => updateBulkButtonVisibility());
						tabmenu_observer.observe(tabmenu, {
							subtree: true,
							attributes: true,
							attributeFilter: [ 'class', 'aria-selected' ]
						});
					}
				}

				return true;
			};

			if (!attachBulkButton()) {
				window.setTimeout(attachBulkButton, 0);
				window.setTimeout(attachBulkButton, 300);
			}

			return el;
		});
	}
});
