'use strict';
'require form';
'require uci';
'require ui';
'require view';

'require fchomo as hm';
'require tools.prng as random';
'require tools.widgets as widgets';

document.querySelector('head').appendChild(E('link', {
	'rel': 'stylesheet',
	'type': 'text/css',
	'href': L.resource('view/fchomo/node.css')
}));

const age_encryption = {
	keypairs: {
		types: [
			['age-x25519', _('age-x25519')],
			['age-mlkem768-x25519', _('age-mlkem768-x25519')],
			['age-convert', _('Derive from priv-key')]
		]
	}
};

const CBIBubblesValue = form.DummyValue.extend({
	__name__: 'CBI.BubblesValue',

	load(section_id) {
		const uciconfig = this.config || this.section.config || this.map.config;
		const type = uci.get(uciconfig, section_id, 'type');
		const detour = uci.get(uciconfig, section_id, 'chain_tail_group') || uci.get(uciconfig, section_id, 'chain_tail');

		switch (type) {
			case 'node':
				return '%s ⇒ %s'.format(
					uci.get(uciconfig, section_id, 'chain_head'),
					detour
				);
			case 'provider':
				return '%s ⇒ %s'.format(
					uci.get(uciconfig, section_id, 'chain_head_sub'),
					detour
				);
			default:
				return null;
		}
	},

	textvalue(section_id) {
		const cval = this.cfgvalue(section_id);
		if (!cval)
			return null;

		const chain = cval.split('⇒').map(t => t.trim());
		//const container_id = this.cbid(section_id) + '.bubbles';

		let curWrapper = null;
		for (let i = 0; i < chain.length; i++) {
			const text = chain[i];

			const labelEl = E('span', {
				class: 'bubble-label'
			}, [ text ]);

			const bubbleEl = E('div', {
				class: 'bubble',
				//id: container_id + `.${hm.toUciname(text)}`,
				style: '--bubble-color:%s; background-color:var(--bubble-color)'
					.format(random.derive_color(text))
			}, [ labelEl ]);

			if (curWrapper)
				bubbleEl.insertBefore(curWrapper, bubbleEl.firstChild);

			curWrapper = bubbleEl;
		}

		return E('div', {
			class: 'nested-bubbles-container',
			//id: container_id
		}, [ curWrapper ]);
	},

	hexToRgbArray(hex) {
		// Remove the '#' if it exists
		const shorthandRegex = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i;
		const result = shorthandRegex.exec(hex);

		if (result)
			return [
				parseInt(result[1], 16),
				parseInt(result[2], 16),
				parseInt(result[3], 16)
			];
		else
			return null;
	}
});

const parseProviderYaml = hm.parseYaml.extend({
	key_mapping(cfg) {
		if (!cfg.type)
			return null;

		// key mapping // 2026/07/18
		let config = hm.removeBlankAttrs({
			id: this.id,
			label: this.label,
			type: cfg.type,
			...(cfg.type === 'inline' ? {
				//dialer_proxy: cfg["dialer-proxy"],
				payload: cfg.payload, // string: array
			} : {
				url: cfg.url,
				size_limit: cfg["size-limit"],
				interval: cfg.interval,
				proxy: cfg.proxy ? hm.preset_outbound.direct.map(([key, label]) => key).includes(cfg.proxy) ? cfg.proxy : this.calcID(hm.glossary["proxy_group"].field, cfg.proxy) : null,
				age_private_key: cfg["age-secret-key"],
				header: cfg.header ? JSON.stringify(cfg.header, null, 2) : null, // string: object
				/* Health fields */
				health_enable: this.bool2str(this.jq(cfg, "health-check.enable")), // bool
				health_url: this.jq(cfg, "health-check.url"),
				health_interval: this.jq(cfg, "health-check.interval"),
				health_timeout: this.jq(cfg, "health-check.timeout"),
				health_lazy: this.bool2str(this.jq(cfg, "health-check.lazy")), // bool
				health_expected_status: this.jq(cfg, "health-check.expected-status"),
				/* Override fields */
				override_prefix: this.jq(cfg, "override.additional-prefix"),
				override_suffix: this.jq(cfg, "override.additional-suffix"),
				override_replace: (this.jq(cfg, "override.proxy-name") || []).map((obj) => JSON.stringify(obj)), // array.string: array.object
				// Programmable replacement
				override_expr: this.jq(cfg, "override.override-expr") || [], // array.string
				// Other configuration items
				override_tfo: this.bool2str(this.jq(cfg, "override.tfo")), // bool
				override_mptcp: this.bool2str(this.jq(cfg, "override.mptcp")), // bool
				override_udp: this.bool2str(this.jq(cfg, "override.udp")), // bool
				override_uot: this.bool2str(this.jq(cfg, "override.udp-over-tcp")), // bool
				override_up: this.jq(cfg, "override.up"),
				override_down: this.jq(cfg, "override.down"),
				override_name_cert_verify: this.jq(cfg, "override.name-cert-verify"),
				override_skip_cert_verify: this.bool2str(this.jq(cfg, "override.skip-cert-verify")), // bool
				//override_dialer_proxy: this.jq(cfg, "override.dialer-proxy"),
				override_interface_name: this.jq(cfg, "override.interface-name"),
				override_routing_mark: this.jq(cfg, "override.routing-mark"),
				override_ip_version: this.jq(cfg, "override.ip-version"),
				/* General fields */
				filter: [cfg.filter], // array.string: string
				exclude_filter: [cfg["exclude-filter"]], // array.string: string
				exclude_type: [cfg["exclude-type"]] // array.string: string
			})
		});

		return config;
	}
});

class VlessEncryptionClient {
	// origin:
	// https://github.com/XTLS/Xray-core/pull/5067
	// client:
	// https://github.com/muink/mihomo/blob/7917f24f428e40ac20b8b8f953b02cf59d1be334/transport/vless/encryption/factory.go#L12
	// https://github.com/muink/mihomo/blob/7917f24f428e40ac20b8b8f953b02cf59d1be334/transport/vless/encryption/client.go#L45

	constructor(payload) {
		this.input = payload || '';
		let content = String.prototype.split.call(this.input, '.');

		if (content.length >= 4) {
			this.method = content[0];
			this.xormode = content[1];
			this.rtt = content[2];
			this.paddings = [];
			this.keypairs = [];

			// https://github.com/muink/mihomo/blob/7917f24f428e40ac20b8b8f953b02cf59d1be334/transport/vless/encryption/factory.go#L39
			content.slice(3).forEach((e) => {
				if (e.length < 20)
					this.paddings.push(e);
				else
					this.keypairs.push(e);
			});
		} else
			console.error('Invalid VLESS encryption value: ' + payload);
	}

	setKey(key, value) {
		this[key] = value;

		return this
	}

	toString() {
		let required = [
			this.method,
			this.xormode,
			this.rtt
		].join('.');

		return required +
			(hm.isEmpty(this.paddings) ? '' : '.' + this.paddings.join('.')) + // Optional
			(hm.isEmpty(this.keypairs) ? '' : '.' + this.keypairs.join('.')); // Required
	}
}

return view.extend({
	load() {
		return Promise.all([
			uci.load('fchomo'),
			hm.getFeatures()
		]);
	},

	render(data) {
		const features = data[1];

		let m, s, o, ss, so;

		m = new form.Map('fchomo', _('Edit outbound'));

		s = m.section(form.NamedSection, 'global', 'fchomo');

		/* Proxy Node START */
		s.tab('node', _('Proxy Node'));

		/* Proxy Node */
		o = s.taboption('node', form.SectionValue, '_node', hm.GridSection, 'node', null);
		ss = o.subsection;
		ss.addremove = true;
		ss.rowcolors = true;
		ss.sortable = true;
		ss.nodescriptions = true;
		ss.hm_modaltitle = [ _('Node'), _('Add a Node') ];
		ss.hm_prefmt = hm.glossary[ss.sectiontype].prefmt;
		ss.hm_field  = hm.glossary[ss.sectiontype].field;
		ss.hm_lowcase_only = true;
		/* Remove idle files start */
		ss.renderSectionAdd = function(/* ... */) {
			let node = hm.GridSection.prototype.renderSectionAdd.apply(this, arguments);

			node.appendChild(E('button', {
				'class': 'cbi-button cbi-button-add',
				'title': _('Remove idles'),
				'click': ui.createHandlerFn(this, hm.handleRemoveIdles)
			}, [ _('Remove idles') ]));

			return node;
		}
		/* Remove idle files end */

		ss.tab('field_general', _('General fields'));
		ss.tab('field_plugin', _('Plugin fields'));
		ss.tab('field_vless_encryption', _('Vless Encryption fields'));
		ss.tab('field_hysteria2_realm', _('Hysteria2 Realm fields'));
		ss.tab('field_tls', _('TLS fields'));
		ss.tab('field_vpn', _('VPN fields'));
		ss.tab('field_transport', _('Transport fields'));
		ss.tab('field_multiplex', _('Multiplex fields'));
		ss.tab('field_dial', _('Dial fields'));

		so = ss.taboption('field_general', form.Value, 'label', _('Label'));
		so.load = hm.loadDefaultLabel;
		so.validate = hm.validateUniqueValue;
		so.modalonly = true;

		so = ss.taboption('field_general', form.Flag, 'enabled', _('Enable'));
		so.default = so.enabled;
		so.editable = true;

		so = ss.taboption('field_general', form.RichListValue, 'type', _('Type'));
		so.default = hm.outbound_type[0][0];
		hm.outbound_type.forEach((res) => {
			so.value.apply(so, res);
		})

		so = ss.taboption('field_general', form.Value, 'server', _('Server address'));
		so.datatype = 'host';
		so.rmempty = false;
		so.depends({type: /^(rematch|direct|zerotier|tailscale|easytier)$/, '!reverse': true});

		so = ss.taboption('field_general', form.Value, 'port', _('Port'));
		so.datatype = 'port';
		so.rmempty = false;
		so.depends({type: /^(rematch|direct|mieru|zerotier|tailscale|easytier)$/, '!reverse': true});

		/* Rematch fields */
		// https://github.com/MetaCubeX/mihomo/pull/2862
		so = ss.taboption('field_general', form.Value, 'target_rematch_name', _('REMATCH-NAME marking'));
		so.value('rematch1');
		so.validate = function(section_id, value) {
			const target_sub_rule = this.section.getOption('target_sub_rule').formvalue(section_id);

			if (!value && !target_sub_rule)
				return _('Expecting: Least one of %s or %s.').format(_('REMATCH-NAME marking'), _('Use sub rule'));

			return hm.validateAuthUsername.call(this, section_id, value);
		};
		so.depends('type', 'rematch');
		so.modalonly = true;

		so = ss.taboption('field_general', form.ListValue, 'target_sub_rule', _('Use sub rule'));
		so.load = function(section_id) {
			return hm.loadChoices.call(this, [
				['', _('-- Please choose --')],
				...hm.loadChoicesGetMap(this.config, 'subrule-group')
			], section_id);
		}
		so.validate = function(section_id, value) {
			const target_rematch_name = this.section.getOption('target_rematch_name').formvalue(section_id);

			if (!value && !target_rematch_name)
				return _('Expecting: Least one of %s or %s.').format(_('REMATCH-NAME marking'), _('Use sub rule'));

			return true;
		};
		so.depends('type', 'rematch');
		so.modalonly = true;

		/* HTTP / SOCKS fields */
		/* hm.validateAuth */
		so = ss.taboption('field_general', form.Value, 'username', _('Username'));
		so.validate = hm.validateAuthUsername;
		so.depends({type: /^(http|socks5|mieru|naive|trusttunnel|ssh)$/});
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'password', _('Password'));
		so.password = true;
		so.validate = hm.validateAuthPassword;
		so.depends({type: /^(http|socks5|mieru|trojan|anytls|naive|tuic|hysteria2|trusttunnel|ssh)$/});
		so.modalonly = true;

		so = ss.taboption('field_general', hm.TextValue, 'headers', _('HTTP header'));
		so.placeholder = '{\n  "User-Agent": [\n    "mihomo/1.18.3"\n  ],\n  "Authorization": [\n    //"token 1231231"\n  ]\n}';
		so.validate = hm.validateJson;
		so.depends('type', 'http');
		so.modalonly = true;

		/* Shadowsocks fields */
		so = ss.taboption('field_general', form.ListValue, 'shadowsocks_chipher', _('Chipher'));
		so.default = hm.shadowsocks_cipher_methods[1][0];
		hm.shadowsocks_cipher_methods.forEach((res) => {
			so.value.apply(so, res);
		})
		so.depends('type', 'ss');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'shadowsocks_password', _('Password'));
		so.password = true;
		so.validate = function(section_id, value) {
			const encmode = this.section.getOption('shadowsocks_chipher').formvalue(section_id);
			return hm.validateShadowsocksPassword.call(this, encmode, section_id, value);
		}
		so.depends({type: 'ss', shadowsocks_chipher: /.+/});
		so.modalonly = true;

		/* Mieru fields */
		so = ss.taboption('field_general', form.Value, 'mieru_port_range', _('Port range'));
		so.datatype = 'portrange';
		so.depends('type', 'mieru');
		so.modalonly = true;

		so = ss.taboption('field_general', form.ListValue, 'mieru_transport', _('Transport'));
		so.default = 'TCP';
		so.value('TCP');
		so.value('UDP');
		so.depends('type', 'mieru');
		so.modalonly = true;

		so = ss.taboption('field_general', form.ListValue, 'mieru_multiplexing', _('Multiplexing'));
		so.default = 'MULTIPLEXING_LOW';
		so.value('MULTIPLEXING_OFF');
		so.value('MULTIPLEXING_LOW');
		so.value('MULTIPLEXING_MIDDLE');
		so.value('MULTIPLEXING_HIGH');
		so.depends('type', 'mieru');
		so.modalonly = true;

		so = ss.taboption('field_general', form.ListValue, 'mieru_handshake_mode', _('Handshake mode'));
		so.default = 'HANDSHAKE_STANDARD';
		so.value('HANDSHAKE_STANDARD');
		so.value('HANDSHAKE_NO_WAIT');
		so.depends('type', 'mieru');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'mieru_traffic_pattern', _('Traffic pattern'),
			_('A base64 string is used to fine-tune network behavior.<br/>Please refer to the <a target="_blank" href="%s" rel="noreferrer noopener">document</a>.')
			.format('https://github.com/enfein/mieru/blob/main/docs/traffic-pattern.md'));
		so.depends('type', 'mieru');
		so.modalonly = true;

		/* Sudoku fields */
		so = ss.taboption('field_general', form.ListValue, 'sudoku_version', _('Version'));
		so.value('1', _('v1'));
		so.value('2', _('v2'));
		so.depends('type', 'sudoku');

		so = ss.taboption('field_general', form.Value, 'sudoku_key', _('Key'),
			_('The ED25519 available private key or UUID provided by Sudoku server.'));
		so.rmempty = false;
		so.depends({type: 'sudoku', sudoku_version: '1'});
		so.modalonly = true;

		so = ss.taboption('field_general', hm.GenValue, 'sudoku_client_privkey', _('Client private key'),
			_('Sudoku v2 user private key.'));
		so.password = true;
		so.hm_options = {
			type: 'sudoku-v2-user',
			callback: function(result) {
				return [
					[this.option, result.private_key],
					['sudoku_client_credential', result.credential]
				]
			}
		}
		so.rmempty = false;
		so.depends({type: 'sudoku', sudoku_version: '2'});
		so.modalonly = true;

		so = ss.taboption('field_general', hm.CopyValue, 'sudoku_client_credential', _('Client credential'));
		so.depends({type: 'sudoku', sudoku_version: '2'});
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'sudoku_server_pubkey', _('Server public key'),
			_('Sudoku v2 server public key.'));
		so.rmempty = false;
		so.depends({type: 'sudoku', sudoku_version: '2'});
		so.modalonly = true;

		so = ss.taboption('field_general', form.ListValue, 'sudoku_aead_method', _('Chipher'));
		so.default = hm.sudoku_cipher_methods[0][0];
		hm.sudoku_cipher_methods.forEach((res) => {
			so.value.apply(so, res);
		})
		so.validate = function(section_id, value) {
			const pure_downlink = this.section.getUIElement(section_id, 'sudoku_enable_pure_downlink')?.node.querySelector('input').checked;

			if (value === 'none' && pure_downlink === false)
				return _('Expecting: %s').format(_('Chipher must be enabled if obfuscate downlink is disabled.'));

			return true;
		}
		so.depends({type: 'sudoku', sudoku_version: '1'});
		so.modalonly = true;

		so = ss.taboption('field_general', form.ListValue, 'sudoku_table_type', _('Obfuscate type'));
		so.value('prefer_ascii', _('Obfuscated as %s').format(_('ASCII data stream')));
		so.value('prefer_entropy', _('Obfuscated as %s').format(_('Low-entropy data stream')));
		so.value('up_ascii_down_entropy', _('UP: %s; DOWN: %s').format(_('ASCII data stream'), _('Low-entropy data stream')));
		so.value('up_entropy_down_ascii', _('UP: %s; DOWN: %s').format(_('Low-entropy data stream'), _('ASCII data stream')));
		so.validate = function(section_id, value) {
			const version = this.section.getOption('sudoku_version').formvalue(section_id);

			if (version === '2' && !['prefer_ascii', 'prefer_entropy'].includes(value))
				return _('Expecting: Only support %s.').format(
					_('Obfuscated as %s').format(_('ASCII data stream')) +
					' / ' + _('Obfuscated as %s').format(_('Low-entropy data stream')));

			return true;
		}
		so.depends('type', 'sudoku');
		so.modalonly = true;

		so = ss.taboption('field_general', form.DynamicList, 'sudoku_custom_tables', _('Custom byte layout'),
			_('Only applies to the %s.').format(_('Low-entropy data stream')));
		so.validate = hm.validateSudokuCustomTable;
		so.depends({sudoku_version: '1', sudoku_table_type: /^(prefer_entropy|up_ascii_down_entropy|up_entropy_down_ascii)$/});
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'sudoku_padding_rate', _('Padding rate'));
		so.datatype = 'range(0, 1)';
		so.placeholder = '0';
		so.depends({type: 'sudoku', sudoku_version: /^(1|2)$/});
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'sudoku_conns', _('Max connections'));
		so.datatype = 'uinteger';
		so.placeholder = '2';
		so.depends({type: 'sudoku', sudoku_version: '2'});
		so.modalonly = true;

		so = ss.taboption('field_general', form.Flag, 'sudoku_enable_pure_downlink', _('Enable obfuscate for downlink'),
			_('false = bandwidth optimized downlink; true = pure Sudoku downlink.'));
		so.default = so.enabled;
		so.depends({type: 'sudoku', sudoku_version: '1'});
		so.modalonly = true;

		so = ss.taboption('field_general', form.ListValue, 'sudoku_udp_mode', _('UDP mode'));
		so.default = 'on';
		so.value('on', _('UDP over native UDP/QUIC'));
		so.value('off', _('UDP over TCP'));
		so.value('force', _('TCP/UDP over native UDP/QUIC'));
		so.depends({type: 'sudoku', sudoku_version: '2'});
		so.modalonly = true;

		so = ss.taboption('field_general', form.Flag, 'sudoku_http_mask', _('HTTP mask'));
		so.default = so.enabled;
		so.depends('type', 'sudoku');
		so.modalonly = true;

		so = ss.taboption('field_general', form.ListValue, 'sudoku_http_mask_mode', _('HTTP mask mode'));
		so.default = 'legacy';
		so.value('legacy', _('Legacy'));
		so.value('stream', _('split-stream') + ' - ' + _('CDN support'));
		so.value('poll', _('poll') + ' - ' + _('CDN support'));
		so.value('auto', _('Auto') + ' - ' + _('CDN support'));
		so.value('ws', _('WebSocket') + ' - ' + _('CDN support'));
		so.depends({sudoku_version: '1', sudoku_http_mask: '1'});
		so.modalonly = true;

		so = ss.taboption('field_general', form.Flag, 'sudoku_http_mask_tls', _('HTTP mask: %s').format(_('TLS')));
		so.default = so.disabled;
		so.depends({sudoku_version: '1', sudoku_http_mask_mode: /^(stream|poll|auto|ws)$/});
		so.depends({sudoku_version: '2', sudoku_http_mask: '1'});
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'sudoku_http_mask_host', _('HTTP mask: %s').format(_('Host/SNI override')));
		so.datatype = 'or(hostname, hostport)';
		so.placeholder = 'example.com[:443]';
		so.depends({sudoku_http_mask_mode: /^(stream|poll|auto|ws)$/});
		so.depends({sudoku_version: '2', sudoku_http_mask: '1'});
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'sudoku_path_root', _('HTTP root path'));
		so.depends({sudoku_version: '1', sudoku_http_mask: '1'});
		so.modalonly = true;

		so = ss.taboption('field_general', form.RichListValue, 'sudoku_http_mask_multiplex', _('HTTP mask multiplex'),
			_('Reusing a single tunnel to carry multiple target connections within it.'));
		so.default = 'off';
		so.value('off', _('OFF'));
		so.value('auto', _('Auto'), _('Reuse HTTP connections to reduce RTT for each connection establishment.'));
		so.value('on', _('ON'), _('Reusing a single tunnel to carry multiple target connections within it.'));
		so.validate = function(section_id, value) {
			const http_mask_mode = this.section.getOption('sudoku_http_mask_mode').formvalue(section_id);

			if (http_mask_mode === 'ws' && value !== 'off')
				return _('Expecting: %s').format(_('only applies when %s is not %s.').format(_('HTTP mask mode'), _('WebSocket')));
			if (value === 'on' && !['stream', 'poll', 'auto'].includes(http_mask_mode))
				return _('Expecting: %s').format(_('only applies when %s is %s.').format(_('HTTP mask mode'), _('stream/poll/auto')));

			return true;
		}
		so.depends({type: 'sudoku', sudoku_version: '1'});
		so.modalonly = true;

		/* Snell fields */
		so = ss.taboption('field_general', form.Value, 'snell_psk', _('Pre-shared key'));
		so.password = true;
		so.rmempty = false;
		so.validate = hm.validateAuthPassword;
		so.depends('type', 'snell');
		so.modalonly = true;

		so = ss.taboption('field_general', form.ListValue, 'snell_version', _('Version'));
		so.value('1', _('v1'));
		so.value('2', _('v2'));
		so.value('3', _('v3'));
		so.value('4', _('v4'));
		so.value('5', _('v5'));
		so.value('6', _('v6'));
		so.default = '4';
		so.depends('type', 'snell');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Flag, 'snell_reuse', _('Connection reuse'));
		so.default = so.disabled;
		so.depends({type: 'snell', snell_version: /^(4|5|6)$/});
		so.modalonly = true;

		so = ss.taboption('field_general', form.ListValue, 'snell_mode', _('Traffic mode'),
			_('Must be consistent with the server.'));
		so.value('', _('Keep default'));
		so.value('default', _('Default'));
		so.value('unshaped', _('No obfuscation'));
		so.value('unsafe-raw', _('No encryption No obfuscation'));
		so.depends({type: 'snell', snell_version: /^(6)$/});
		so.modalonly = true;

		/* VMess / VLESS fields */
		so = ss.taboption('field_general', form.Value, 'vmess_uuid', _('UUID'));
		so.rmempty = false;
		so.validate = hm.validateUUID;
		so.depends({type: /^(vmess|vless)$/});
		so.modalonly = true;

		so = ss.taboption('field_general', form.ListValue, 'vless_flow', _('Flow'));
		so.default = hm.vless_flow[0][0];
		hm.vless_flow.forEach((res) => {
			so.value.apply(so, res);
		})
		so.depends('type', 'vless');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'vmess_alterid', _('Alter ID'));
		so.datatype = 'uinteger';
		so.default = '0';
		so.depends('type', 'vmess');
		so.modalonly = true;

		so = ss.taboption('field_general', form.ListValue, 'vmess_chipher', _('Chipher'));
		so.default = 'auto';
		so.value('auto', _('auto'));
		so.value('none', _('none'));
		so.value('zero', _('zero'));
		so.value('aes-128-gcm', _('aes-128-gcm'));
		so.value('chacha20-poly1305', _('chacha20-poly1305'));
		so.depends('type', 'vmess');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Flag, 'vmess_global_padding', _('Global padding'),
			_('Protocol parameter. Will waste traffic randomly if enabled (enabled by default in v2ray and cannot be disabled).'));
		so.default = so.enabled;
		so.depends('type', 'vmess');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Flag, 'vmess_authenticated_length', _('Authenticated length'),
			_('Protocol parameter. Enable length block encryption.'));
		so.default = so.disabled;
		so.depends('type', 'vmess');
		so.modalonly = true;

		so = ss.taboption('field_general', form.ListValue, 'vmess_packet_encoding', _('Packet encoding'));
		so.value('', _('none'));
		so.value('packetaddr', _('packet addr (v2ray-core v5+)'));
		so.value('xudp', _('Xudp (Xray-core)'));
		so.depends({type: /^(vmess|vless)$/});
		so.modalonly = true;

		/* Trojan fields */
		so = ss.taboption('field_general', form.Flag, 'trojan_ss_enabled', _('Shadowsocks encrypt'));
		so.default = so.disabled;
		so.depends('type', 'trojan');
		so.modalonly = true;

		so = ss.taboption('field_general', form.ListValue, 'trojan_ss_chipher', _('Shadowsocks chipher'));
		so.default = hm.trojan_cipher_methods[0][0];
		hm.trojan_cipher_methods.forEach((res) => {
			so.value.apply(so, res);
		})
		so.depends({type: 'trojan', trojan_ss_enabled: '1'});
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'trojan_ss_password', _('Shadowsocks password'));
		so.password = true;
		so.validate = function(section_id, value) {
			const encmode = this.section.getOption('trojan_ss_chipher').formvalue(section_id);
			return hm.validateShadowsocksPassword.call(this, encmode, section_id, value);
		}
		so.depends({type: 'trojan', trojan_ss_enabled: '1'});
		so.modalonly = true;

		/* AnyTLS fields */
		so = ss.taboption('field_general', form.Value, 'anytls_client_metadata', _('Client metadata'),
			_('The client metadata sent to the server.'));
		so.depends('type', 'anytls');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'anytls_idle_session_check_interval', _('Idle session check interval'),
			_('In seconds.'));
		so.placeholder = '30';
		so.validate = hm.validateTimeDuration;
		so.depends('type', 'anytls');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'anytls_idle_session_timeout', _('Idle session timeout'),
			_('In seconds.'));
		so.placeholder = '30';
		so.validate = hm.validateTimeDuration;
		so.depends('type', 'anytls');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'anytls_min_idle_session', _('Min of idle sessions to keep'));
		so.datatype = 'uinteger';
		so.placeholder = '0';
		so.depends('type', 'anytls');
		so.modalonly = true;

		/* Naive */
		so = ss.taboption('field_general', form.ListValue, 'naive_protocol', _('Protocol'));
		so.default = 'https';
		so.value('http', _('HTTP'));
		so.value('https', _('HTTPS'));
		so.value('quic', _('QUIC'));
		so.depends('type', 'naive');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'naive_idle_timeout', _('Idle timeout'),
			_('In seconds.') + ' ' + _('Flow idle timeout. Checked once per minute.') + '</br>' +
			_('The limit for tunnels that have expired or been rotated is reduced to <code>1/10</code> of the original value.'));
		so.placeholder = '600';
		so.validate = hm.validateTimeDuration;
		so.depends('type', 'naive');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'naive_tunnel_timeout', _('Tunnel timeout'),
			_('In seconds.') + ' ' + _('Rotation cycle for HTTPS and QUIC tunnel partitions.') + '</br>' +
			_('Upon expiration, the next dial attempt will trigger a rotation. existing streams may continue to be used.'));
		so.placeholder = '1800';
		so.validate = hm.validateTimeDuration;
		so.depends('type', 'naive');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'naive_insecure_concurrency', _('Concurrency'),
			_('Increasing the number of concurrent tunnels reduces the effectiveness of traffic analysis protection.'));
		so.datatype = 'uinteger';
		so.placeholder = '2';
		so.depends('type', 'naive');
		so.modalonly = true;

		so = ss.taboption('field_general', hm.TextValue, 'naive_ca', _('Custom Trust Root'));
		so.placeholder = '-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----\n';
		so.depends('type', 'naive');
		so.modalonly = true;

		so = ss.taboption('field_general', form.DynamicList, 'naive_extra_headers', _('Custom HTTP headers'));
		so.placeholder = 'X-Example: value';
		so.depends('type', 'naive');
		so.modalonly = true;

		/* TUIC fields */
		so = ss.taboption('field_general', form.Value, 'uuid', _('UUID'));
		so.rmempty = false;
		so.validate = hm.validateUUID;
		so.depends('type', 'tuic');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'tuic_ip', _('IP override'),
			_('Override the IP address of the server that DNS response.'));
		so.datatype = 'ipaddr(1)';
		so.depends('type', 'tuic');
		so.modalonly = true;

		so = ss.taboption('field_general', form.ListValue, 'tuic_udp_relay_mode', _('UDP relay mode'),
			_('UDP packet relay mode.'));
		so.default = 'native';
		so.value('native', _('Native UDP'));
		so.value('quic', _('QUIC'));
		so.depends({type: 'tuic', tuic_udp_over_stream: '0'});
		so.modalonly = true;

		so = ss.taboption('field_general', form.Flag, 'tuic_udp_over_stream', _('UDP over stream'),
			_('This is the TUIC port of the SUoT protocol, designed to provide a QUIC stream based UDP relay mode that TUIC does not provide.'));
		so.default = so.disabled;
		so.depends('type', 'tuic');
		so.modalonly = true;

		so = ss.taboption('field_general', form.ListValue, 'tuic_udp_over_stream_version', _('UDP over stream version'));
		so.value('1', _('v1'));
		so.depends({type: 'tuic', tuic_udp_over_stream: '1'});
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'tuic_max_udp_relay_packet_size', _('Max UDP relay packet size'));
		so.datatype = 'uinteger';
		so.placeholder = '1500';
		so.depends('type', 'tuic');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Flag, 'tuic_fast_open', _('Enable fast open'));
		so.default = so.disabled;
		so.depends('type', 'tuic');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Flag, 'tuic_reduce_rtt', _('Enable 0-RTT handshake'),
			_('Enable 0-RTT QUIC connection handshake on the client side. This is not impacting much on the performance, as the protocol is fully multiplexed.<br/>' +
				'Disabling this is highly recommended, as it is vulnerable to replay attacks.'));
		so.default = so.disabled;
		so.depends('type', 'tuic');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'tuic_heartbeat', _('Heartbeat interval'),
			_('In millisecond.'));
		so.datatype = 'uinteger';
		so.placeholder = '10000';
		so.depends('type', 'tuic');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'tuic_request_timeout', _('Request timeout'),
			_('In millisecond.'));
		so.datatype = 'uinteger';
		so.placeholder = '8000';
		so.depends('type', 'tuic');
		so.modalonly = true;

		/* Brutal fields */
		so = ss.taboption('field_general', form.Value, 'brutal_up_mbps', _('Max upload speed'),
			_('In Mbps.'));
		so.datatype = 'uinteger';
		so.depends({type: /^(hysteria|hysteria2|shadowquic)$/});
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'brutal_down_mbps', _('Max download speed'),
			_('In Mbps.'));
		so.datatype = 'uinteger';
		so.depends({type: /^(hysteria|hysteria2|shadowquic)$/});
		so.modalonly = true;

		/* Hysteria / Hysteria2 fields */
		so = ss.taboption('field_general', form.DynamicList, 'hysteria_ports', _('Ports pool'));
		so.datatype = 'or(port, portrange)';
		so.depends({type: /^(hysteria|hysteria2)$/});
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'hysteria_hop_interval', _('Port hop interval'),
			_('In seconds. <code>%s</code> will be used if empty.').format('30'));
		so.placeholder = '15 OR 15-30';
		so.depends('type', 'hysteria2');
		so.modalonly = true;

		so = ss.taboption('field_general', form.ListValue, 'hysteria_obfs_type', _('Obfuscate type'));
		so.value('', _('Disable'));
		so.value('salamander', _('Salamander'));
		so.value('gecko', _('Gecko'));
		so.depends('type', 'hysteria2');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'hysteria_obfs_password', _('Obfuscate password'),
			_('Enabling obfuscation will make the server incompatible with standard QUIC connections, losing the ability to masquerade with HTTP/3.'));
		so.password = true;
		so.rmempty = false;
		so.depends('type', 'hysteria');
		so.depends({type: 'hysteria2', hysteria_obfs_type: /.+/});
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'hysteria_obfs_min_packet_size', _('Obfuscate minimum packet size'));
		so.placeholder = '512'
		so.depends('hysteria_obfs_type', 'gecko');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'hysteria_obfs_max_packet_size', _('Obfuscate maximum packet size'));
		so.placeholder = '1200'
		so.depends('hysteria_obfs_type', 'gecko');
		so.modalonly = true;

		/* ShadowQUIC fields */
		so = ss.taboption('field_general', form.DynamicList, 'shadowquic_quic_versions', _('QUIC versions'),
			_('Support %s, default %s.').format('v1/v2', 'v1'));
		so.placeholder = 'v1';
		so.depends('type', 'shadowquic');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Flag, 'shadowquic_udp_over_stream', _('UDP over stream'));
		so.default = so.disabled;
		so.depends('type', 'shadowquic');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Flag, 'shadowquic_zero_rtt', _('QUIC based 0-RTT'));
		so.default = so.disabled;
		so.depends('type', 'shadowquic');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'shadowquic_heartbeat', _('Heartbeat interval'),
			_('In millisecond.'));
		so.datatype = 'uinteger';
		so.placeholder = '10000';
		so.depends('type', 'shadowquic');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'shadowquic_cwnd', _('Initial congestion window size'));
		so.datatype = 'uinteger';
		so.placeholder = '32';
		so.depends('type', 'shadowquic');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'shadowquic_max_datagram_frame_size', _('Max datagram frame size'));
		so.datatype = 'uinteger';
		so.placeholder = '1400';
		so.depends('type', 'shadowquic');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'shadowquic_recv_window_conn', _('Stream-level receive window size'));
		so.datatype = 'uinteger';
		so.placeholder = '0';
		so.depends('type', 'shadowquic');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'shadowquic_recv_window', _('Connection-level receive window size'));
		so.datatype = 'uinteger';
		so.placeholder = '0';
		so.depends('type', 'shadowquic');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Flag, 'shadowquic_mtu_discovery', _('Path MTU Discovery'));
		so.default = so.enabled;
		so.depends('type', 'shadowquic');
		so.modalonly = true;

		/* TrustTunnel fields */
		so = ss.taboption('field_general', form.Flag, 'trusttunnel_health_check', _('Health check'));
		so.default = so.enabled;
		so.depends('type', 'trusttunnel');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Flag, 'trusttunnel_quic', _('QUIC'));
		so.default = so.disabled;
		so.depends('type', 'trusttunnel');
		so.modalonly = true;

		/* ZeroTier fields */
		so = ss.taboption('field_general', form.Value, 'zerotier_network_id', 'Network ID');
		so.placeholder = '0123456789abcdef';
		so.validate = L.bind(hm.validateHexstr, so, 64);
		so.rmempty = false;
		so.depends('type', 'zerotier');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'zerotier_trace_target', _('Remote trace target'),
			_('%s of the %s used to receiving remote debugging log.').format('Node ID', 'Node'));
		so.placeholder = '0123456789';
		so.validate = L.bind(hm.validateHexstr, so, 40);
		so.depends('type', 'zerotier');
		so.modalonly = true;

		so = ss.taboption('field_general', form.ListValue, 'zerotier_trace_level', _('Remote trace level'));
		so.value('0', _('Normal'));
		so.value('10', _('Verbose'));
		so.value('15', _('Rules'));
		so.value('20', _('Debug'));
		so.value('30', _('Insane'));
		so.depends({zerotier_trace_target: /.+/});
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'zerotier_physical_mtu', _('Physical MTU'),
			_('ZeroTier UDP payload MTU.'));
		so.datatype = 'range(510, 10324)';
		so.placeholder = '1432';
		so.depends('type', 'zerotier');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Flag, 'zerotier_low_bandwidth', _('Low Bandwidth Mode'),
			_('Reduces background traffic and network configuration refresh frequency.'));
		so.default = so.disabled;
		so.depends('type', 'zerotier');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Flag, 'zerotier_encrypted_hello', _('Encrypted Hello'),
			_('Use protocol-13 extended encryption for outgoing HELLO packets.'));
		so.default = so.disabled;
		so.depends('type', 'zerotier');
		so.modalonly = true;

		so = ss.taboption('field_general', form.RichListValue, 'zerotier_fallback_mode', _('Fallback mode'));
		so.value('auto', _('Auto'), _('Uses relay after UDP direct failure.'));
		so.value('force', _('Force'), _('Uses TCP relay only.'));
		so.value('disable', _('Disable'), _('Turns TCP relay off.'));
		so.depends('type', 'zerotier');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'zerotier_fallback_relay', _('Fallback relay'));
		so.datatype = 'hostport';
		so.placeholder = '204.80.128.1:443';
		so.depends('type', 'zerotier');
		so.modalonly = true;

		so = ss.taboption('field_general', form.TextValue, 'zerotier_identity_secret', 'identity.secret',
			_('Used to replace the contents of default %s.').format('<code>identity.secret</code> file'));
		so.placeholder = '0123456789:0:public-key:private-key';
		so.depends('type', 'zerotier');
		so.modalonly = true;

		so = ss.taboption('field_general', form.TextValue, 'zerotier_planet_file', 'Planet file',
			_('Used to replace the built-in official %s.').format('<code>Earth</code> Planet file'));
		so.placeholder = _('Add the base64 text of the planet file here.');
		so.load = function(section_id) {
			const vaule = form.TextValue.prototype.load.apply(this, arguments);

			if (vaule)
				return L.resolveDefault(hm.readFile(this.section.sectiontype, section_id + '/planet', '1'), '');
			else
				return vaule;
		}
		so.write = function(section_id, formvalue) {
			form.TextValue.prototype.write.call(this, section_id, '1');

			return hm.writeFile.call(this, this.section.sectiontype, section_id + '/planet', formvalue, '1');
		}
		so.remove = function(section_id) {
			form.TextValue.prototype.remove.apply(this, arguments);

			return hm.removeFile.call(this, this.section.sectiontype, section_id + '/planet');
		}
		so.depends('type', 'zerotier');
		so.modalonly = true;

		so = ss.taboption('field_general', form.DynamicList, 'zerotier_orbit', 'Orbit',
			_('Join %s. Format: <code>%s</code>').format('Moons', '000000<10-digit Moon World ID>:<10-digit Node ID of one Moon Root server>...'));
		so.placeholder = '000000deadbeef00:deadbeef00:deadbeef11';
		so.validate = function(section_id, value) {
			if (!value)
				return true;

			if (!/^[0-9a-fA-F]{16}(:[0-9a-fA-F]{10})+$/.test(value))
				return _('Expecting: %s').format(_('Valid 16-digit Moon World ID and 10-digit Node ID of Moon Root server.'));

			return true;
		}
		so.depends('type', 'zerotier');
		so.modalonly = true;

		/* WireGuard fields */
		so = ss.taboption('field_general', hm.GenValue, 'wireguard_private_key', _('Private key'),
			_('WireGuard requires base64-encoded private keys.'));
		so.hm_options = {
			type: 'wg-keypair',
			callback: function(result) {
				return [
					[this.option, result.private_key],
					['wireguard_public_key', result.public_key]
				]
			}
		}
		so.password = true;
		so.validate = L.bind(hm.validateBase64Key, so, 44);
		so.rmempty = false;
		so.depends('type', 'wireguard');
		so.modalonly = true;

		so = ss.taboption('field_general', hm.CopyValue, 'wireguard_public_key', _('Public key'));
		so.depends('type', 'wireguard');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'wireguard_peer_public_key', _('Peer public key'),
			_('WireGuard peer public key.'));
		so.validate = L.bind(hm.validateBase64Key, so, 44);
		so.rmempty = false;
		so.depends('type', 'wireguard');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'wireguard_pre_shared_key', _('Pre-shared key'),
			_('WireGuard pre-shared key.'));
		so.password = true;
		so.validate = L.bind(hm.validateBase64Key, so, 44);
		so.depends('type', 'wireguard');
		so.modalonly = true;

		so = ss.taboption('field_general', form.DynamicList, 'wireguard_allowed_ips', _('Allowed IPs'),
			_('Destination addresses allowed to be forwarded via Wireguard.'));
		so.datatype = 'cidr';
		so.placeholder = '0.0.0.0/0';
		so.depends('type', 'wireguard');
		so.modalonly = true;

		so = ss.taboption('field_general', form.DynamicList, 'wireguard_reserved', _('Reserved field bytes'));
		so.datatype = 'integer';
		so.depends('type', 'wireguard');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'wireguard_persistent_keepalive', _('Persistent keepalive'),
			_('Periodically sends data packets to maintain connection persistence.'));
		so.datatype = 'uinteger';
		so.depends('type', 'wireguard');
		so.modalonly = true;

		/* Tailscale fields */
		so = ss.taboption('field_general', form.Value, 'tailscale_hostname', _('%s Hostname').format(_('Tailscale')));
		so.datatype = 'hostname';
		so.depends('type', 'tailscale');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'tailscale_control_url', _('Control server'),
			_('Custom %s control server.').format(_('Headscale/Tailscale')));
		so.validate = hm.validateUrl;
		so.depends('type', 'tailscale');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'tailscale_auth_key', _('Authentication key'));
		so.password = true;
		so.depends('type', 'tailscale');
		so.modalonly = true;

		so = ss.taboption('field_general', form.DynamicList, 'tailscale_advertise_tags', _('Advertise tags'));
		so.placeholder = 'tag:mihomo';
		so.depends('type', 'tailscale');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Flag, 'tailscale_ephemeral', _('As ephemeral node'));
		so.default = so.disabled;
		so.depends('type', 'tailscale');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Flag, 'tailscale_accept_routes', _('Accept routes'),
			_('Whether to accept routes advertised by other nodes.'));
		so.default = so.disabled;
		so.depends('type', 'tailscale');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'tailscale_exit_node', _('Exit node'));
		so.datatype = "or(ipaddr(1), 'auto:any')";
		so.depends('type', 'tailscale');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Flag, 'tailscale_exit_node_allow_lan_access', _('Allow LAN access'),
			_('Allow access to the local LAN via the exit node.'));
		so.default = so.disabled;
		so.depends({tailscale_exit_node: /.+/});
		so.modalonly = true;

		/* Masque fields */
		so = ss.taboption('field_general', form.Value, 'masque_private_key', _('Private key'),
			_('Base64 encoded ECDSA private key on the NIST P-256 curve.'));
		so.password = true;
		so.validate = L.bind(hm.validateBase64Key, so, 164);
		so.rmempty = false;
		so.depends('type', 'masque');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'masque_endpoint_public_key', _('Server public key'),
			_('Base64 encoded ECDSA public key on the NIST P-256 curve.'));
		so.validate = L.bind(hm.validateBase64Key, so, 124);
		so.rmempty = false;
		so.depends('type', 'masque');
		so.modalonly = true;

		so = ss.taboption('field_general', form.ListValue, 'masque_network', _('Network'));
		so.default = '';
		so.value('', _('h3'));
		so.value('h3-l4proxy', _('h3-l4proxy'));
		so.value('h2', _('h2'));
		so.validate = function(section_id, value) {
			const udp = this.section.getUIElement(section_id, 'udp').node.querySelector('input');

			// Force disabled
			if (value === 'h3-l4proxy') {
				udp.checked = false;
				udp.disabled = true;
			} else
				udp.removeAttribute('disabled');

			return true;
		}
		so.depends('type', 'masque');
		so.modalonly = true;

		/* EasyTier fields */
		so = ss.taboption('field_general', form.DummyValue, '_easytier_doc', null);
		so.load = function() {
			return '<a target="_blank" href="%s" rel="noreferrer noopener">%s</a>'
				.format('https://easytier.cn/guide/introduction.html', _('Configuration Document'));
		}
		so.rawhtml = true;
		so.depends('type', 'easytier');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'easytier_network_name', _('Room name'));
		so.rmempty = false;
		so.depends('type', 'easytier');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'easytier_network_secret', _('Room secret'));
		so.password = true;
		so.depends('type', 'easytier');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Flag, 'easytier_private_mode', _('Serve members only'),
			_('This node perform handshake or relay traffic only with nodes that:') + '</br>' +
			_('Node use the same %s and %s as this network.')
				.format(_('Room name'), _('Room secret')) + '</br>' +
			_('Or temporary-credential node is already trusted via admin-issued credential propagation.'));
		so.default = so.disabled;
		so.depends('type', 'easytier');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'easytier_hostname', _('Hostname'));
		so.datatype = 'hostname';
		so.depends('type', 'easytier');
		so.modalonly = true;

		so = ss.taboption('field_general', form.DynamicList, 'easytier_peers', _('Peers'));
		so.placeholder = 'tcp://192.0.2.10:11010';
		so.validate = hm.validateUrl;
		so.depends('type', 'easytier');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Flag, 'easytier_secure_mode', _('Secure mode'));
		so.default = so.disabled;
		so.validate = function(section_id, value) {
			const secure_mode = this.getUIElement(section_id).node.querySelector('input');
			const peers = this.section.getOption('easytier_peers').formvalue(section_id);

			// Force enabled
			if (peers.filter(e => {
					try {
						return new URL(e).searchParams.get('peer-public-key');
					} catch {}
				}).length > 0
			) {
				secure_mode.checked = true;
				secure_mode.disabled = true;
			} else
				secure_mode.removeAttribute('disabled');

			return true;
		}
		so.depends('type', 'easytier');
		so.modalonly = true;

		so = ss.taboption('field_general', hm.GenValue, 'easytier_local_private_key', _('Client private key'),
			_('Base64 encoded X25519 private key.'));
		so.hm_options = {
			type: 'wg-keypair',
			callback: function(result) {
				return [
					[this.option, result.private_key],
					['easytier_local_public_key', result.public_key]
				]
			}
		}
		so.password = true;
		so.validate = L.bind(hm.validateBase64Key, so, 44);
		so.rmempty = false;
		so.depends('easytier_secure_mode', '1');
		so.modalonly = true;

		so = ss.taboption('field_general', hm.CopyValue, 'easytier_local_public_key', _('Client public key'),
			_('Base64 encoded X25519 public key.'));
		so.depends('easytier_secure_mode', '1');
		so.modalonly = true;

		so = ss.taboption('field_general', form.DynamicList, 'easytier_exit_nodes', _('Exit nodes'),
			_('List of exit nodes to use (%s of peer nodes).').format(_('Virtual IPv4 address')) + '</br>' +
			_('Used to forward traffic to the specified nodes for external access.'));
		so.datatype = 'ip4addr(1)';
		so.placeholder = '10.144.0.1';
		so.depends('type', 'easytier');
		so.modalonly = true;

		so = ss.taboption('field_general', form.DynamicList, 'easytier_proxy_networks', _('Subnet proxy'),
			_('List of local subnets (CIDR) to be open to other peers in the EasyTier network.'));
		so.datatype = 'cidr4';
		so.placeholder = '10.0.0.0/24';
		so.depends('type', 'easytier');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Flag, 'easytier_enable_encryption', _('Enable encryption'));
		so.default = so.enabled;
		so.depends('type', 'easytier');
		so.modalonly = true;

		so = ss.taboption('field_general', form.ListValue, 'easytier_encryption_algorithm', _('Encryption algorithm'));
		so.value('', _('Keep default'));
		so.value('xor', _('xor'));
		so.value('chacha20', _('chacha20'));
		so.value('aes-gcm', _('aes-gcm'));
		so.value('aes-gcm-256', _('aes-gcm-256'));
		so.value('openssl-aes128-gcm', _('openssl-aes128-gcm'));
		so.value('openssl-aes256-gcm', _('openssl-aes256-gcm'));
		so.value('openssl-chacha20', _('openssl-chacha20'));
		so.depends('easytier_enable_encryption', '1');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Flag, 'easytier_enable_exit_node', _('As exit node'),
			_('Allow this node to be an exit node.'));
		so.default = so.disabled;
		so.depends('type', 'easytier');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Flag, 'easytier_latency_first', _('Latency first'),
			_('Ignore the number of intermediate hops and select the path with the lowest total latency.'));
		so.default = so.disabled;
		so.depends('type', 'easytier');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Flag, 'easytier_disable_p2p', _('Disable P2P'),
			_('After disabling, communication will only be possible via relay.'));
		so.default = so.disabled;
		so.depends('type', 'easytier');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Flag, 'easytier_accept_dns', _('Enable MagicDNS'),
			_('Whether to accept DNS configurations distributed by the network.'));
		so.default = so.disabled;
		so.depends('type', 'easytier');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'easytier_tld_dns_zone', _('TLD DNS zone'),
			_('TLD DNS zone used by MagicDNS, default is %s.').format('<code>et.net.</code>') + '</br>' +
			_('You can add %s in the %s to resolve A/PTR records within the virtual network.').format('<code>et://proxy-name</code>', _('DNS server')) + '</br>' +
			_('Using this in conjunction with %s is recommended.').format(_('DNS policy')));
		so.placeholder = 'et.net.';
		so.depends('easytier_accept_dns', '1');
		so.modalonly = true;

		/* SSH fields */
		so = ss.taboption('field_general', form.TextValue, 'ssh_priv_key', _('Priv-key'));
		so.depends('type', 'ssh');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'ssh_priv_key_passphrase', _('Priv-key passphrase'));
		so.password = true;
		so.depends({type: 'ssh', ssh_priv_key: /.+/});
		so.modalonly = true;

		so = ss.taboption('field_general', form.DynamicList, 'ssh_host_key_algorithms', _('Host-key algorithms'));
		so.placeholder = 'rsa';
		so.depends('type', 'ssh');
		so.modalonly = true;

		so = ss.taboption('field_general', form.DynamicList, 'ssh_host_key', _('Host-key'));
		so.placeholder = 'ssh-rsa AAAAB3NzaC1yc2EAA...';
		so.depends({type: 'ssh', ssh_host_key_algorithms: /.+/});
		so.modalonly = true;

		/* Extra fields */
		so = ss.taboption('field_general', form.ListValue, 'ipstack', _('IP stack'));
		so.value('', _('Keep default'));
		so.value('auto', _('Auto'));
		so.value('mips', _('mihomo IP stack (MIPS)'));
		if (features.with_gvisor) {
			so.value('gvisor', _('gVisor'));
		}
		so.depends({type: /^(zerotier|wireguard|masque|openvpn)$/});
		so.modalonly = true;

		so = ss.taboption('field_general', form.ListValue, 'ipstack_congestion_controller', _('IP stack') + ': ' + _('Congestion controller'));
		so.default = hm.ipstack_congestion_controller[0][0];
		hm.ipstack_congestion_controller.forEach((res) => {
			so.value.apply(so, res);
		})
		so.depends({ipstack: /^(auto|mips)$/}); // not empty not gvisor
		so.modalonly = true;

		so = ss.taboption('field_general', form.ListValue, 'congestion_controller', _('Congestion controller'));
		so.default = hm.congestion_controller[0][0];
		hm.congestion_controller.forEach((res) => {
			so.value.apply(so, res);
		})
		so.depends({type: /^(tuic|shadowquic|trusttunnel)$/});
		so.depends({type: 'masque', masque_network: /^(|h3-l4proxy)$/});
		so.modalonly = true;

		so = ss.taboption('field_general', form.ListValue, 'bbr_profile', _('BBR profile'));
		so.default = hm.bbr_profiles[0][0];
		hm.bbr_profiles.forEach((res) => {
			so.value.apply(so, res);
		})
		so.depends('congestion_controller', 'bbr');
		so.depends('type', 'hysteria2');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'max_open_streams', _('Max open streams'));
		so.datatype = 'uinteger';
		so.placeholder = '1024';
		so.depends({type: /^(tuic|shadowquic)$/});
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'handshake_timeout', _('Handshake timeout'),
			_('In seconds. After configuration, the handshake is not affected by the outer connection timeout.') + '</br>' +
			_('The default value is <code>%s</code>, indicating that only the outer connection timeout is used.').format('0'));
		so.datatype = 'uinteger';
		so.placeholder = '30';
		so.depends({type: /^(hysteria2|openvpn|masque)$/});
		so.modalonly = true;

		so = ss.taboption('field_general', form.Flag, 'udp', _('Force UDP'));
		so.default = so.disabled;
		so.depends({type: /^(rematch|direct|socks5|ss|mieru|vmess|vless|trojan|anytls|naive|trusttunnel|zerotier|wireguard|tailscale|masque|easytier)$/});
		so.depends({type: 'snell', snell_version: /^(3|4|5|6)$/});
		so.modalonly = true;

		so = ss.taboption('field_general', form.Flag, 'uot', _('UoT'),
			_('Enable the SUoT protocol, requires server support. Conflict with Multiplex.'));
		so.default = so.disabled;
		so.depends({type: /^(ss|naive)$/});
		so.modalonly = true;

		so = ss.taboption('field_general', form.ListValue, 'uot_version', _('SUoT version'));
		so.value('1', _('v1'));
		so.value('2', _('v2'));
		so.default = '2';
		so.depends('uot', '1');
		so.modalonly = true;

		/* Plugin fields */
		so = ss.taboption('field_general', form.Flag, 'plugin', _('Plugin'));
		so.default = so.disabled;
		so.depends({type: /^(ss|snell)$/});
		so.depends({type: /^(vmess|vless|trojan|anytls)$/});
		so.modalonly = true;

		so = ss.taboption('field_plugin', form.ListValue, 'plugin_type', _('Plugin type'));
		so.value('obfs', _('obfs-simple'));
		//so.value('v2ray-plugin', _('v2ray-plugin'));
		//so.value('gost-plugin', _('gost-plugin'));
		so.value('shadow-tls', _('ShadowTLS'));
		so.value('restls', _('Restls'));
		so.value('jls', _('JLS'));
		//so.value('kcptun', _('kcptun'));
		so.validate = function(section_id, value) {
			const type = this.section.getOption('type').formvalue(section_id);
			const snell_version = this.section.getOption('snell_version').formvalue(section_id);

			if (value) {
				if (type === 'snell' && !['shadow-tls', 'restls', 'jls'].includes(value)) {
					let obfs_simple_supported = true;
					if (Number(snell_version) < 6) {
						if (value === 'obfs')
							return true;
					} else
						obfs_simple_supported = false;

					return _('Expecting: Only support %s.').format(
						(obfs_simple_supported ? _('obfs-simple') + ' / ' : '') +
						_('ShadowTLS') +
						' / ' + _('Restls') +
						' / ' + _('JLS'));
				}
				if (['vmess', 'vless', 'trojan', 'anytls'].includes(type) && !['shadow-tls', 'restls', 'jls'].includes(value)) {
					return _('Expecting: Only support %s.').format(_('ShadowTLS') +
						' / ' + _('Restls') +
						' / ' + _('JLS'));
				}
			}

			return true;
		}
		so.depends('plugin', '1');
		so.modalonly = true;

		so = ss.taboption('field_plugin', form.ListValue, 'plugin_opts_obfsmode', _('Obfs Mode'));
		so.value('http', _('HTTP'));
		so.value('tls', _('TLS'));
		so.depends('plugin_type', 'obfs');
		so.modalonly = true;

		so = ss.taboption('field_plugin', form.Value, 'plugin_opts_host', _('Host that supports TLS 1.3'));
		so.datatype = 'hostname';
		so.placeholder = 'cloud.tencent.com';
		so.rmempty = false;
		so.depends({plugin_type: /^(obfs|v2ray-plugin|shadow-tls|restls|jls)$/});
		so.depends('type', 'shadowquic');
		so.modalonly = true;

		so = ss.taboption('field_plugin', form.Value, 'plugin_opts_thetlsusername', _('Username'));
		so.validate = hm.validateAuthUsername;
		so.rmempty = false;
		so.depends({plugin_type: 'jls'});
		so.depends('type', 'shadowquic');
		so.modalonly = true;

		so = ss.taboption('field_plugin', form.Value, 'plugin_opts_thetlspassword', _('Password'));
		so.password = true;
		so.rmempty = false;
		so.depends({plugin_type: /^(shadow-tls|restls|jls)$/});
		so.depends('type', 'shadowquic');
		so.modalonly = true;

		so = ss.taboption('field_plugin', form.ListValue, 'plugin_opts_shadowtls_version', _('Version'));
		so.value('1', _('v1'));
		so.value('2', _('v2'));
		so.value('3', _('v3'));
		so.default = '2';
		so.depends({plugin_type: 'shadow-tls'});
		so.modalonly = true;

		so = ss.taboption('field_plugin', form.Value, 'plugin_opts_restls_versionhint', _('Version hint'));
		so.default = 'tls13';
		so.value('tls12', _('tls12'));
		so.value('tls13', _('tls13'));
		so.rmempty = false;
		so.depends({plugin_type: 'restls'});
		so.modalonly = true;

		so = ss.taboption('field_plugin', form.Value, 'plugin_opts_restls_script', _('Restls script'));
		so.default = '300?100<1,400~100,350~100,600~100,300~200,300~100';
		so.rmempty = false;
		so.depends({plugin_type: 'restls'});
		so.modalonly = true;

		/* Vless Encryption fields */
		so = ss.taboption('field_general', form.Flag, 'vless_encryption', _('encryption'));
		so.default = so.disabled;
		so.depends('type', 'vless');
		so.modalonly = true;

		so = ss.taboption('field_vless_encryption', form.Value, 'vless_encryption_encryption', _('encryption'));
		so.renderWidget = function(/* ... */) {
			let node = form.Value.prototype.renderWidget.apply(this, arguments);

			node.firstChild.style.width = '30em';

			return node;
		}
		so.rmempty = false;
		so.depends('vless_encryption', '1');
		so.modalonly = true;

		// common part
		const initVlessEncryptionClientOption = function(o, key) {
			o.load = function(section_id) {
				const value = uci.get(data[0], section_id, 'vless_encryption_encryption');

				if (!value)
					return null;

				return new VlessEncryptionClient(value)[key];
			}
			o.onchange = function(ev, section_id, value) {
				let UIEl = this.section.getUIElement(section_id, 'vless_encryption_encryption');
				let newpayload = new VlessEncryptionClient(UIEl.getValue()).setKey(key, value);

				UIEl.setValue(newpayload.toString());
			}
			o.write = function() {};
			o.depends('vless_encryption', '1');
			o.modalonly = true;
		}

		so = ss.taboption('field_vless_encryption', form.ListValue, 'vless_encryption_rtt', _('Client') +' '+ _('RTT'));
		so.default = hm.vless_encryption.rtts[0][0];
		hm.vless_encryption.rtts.forEach((res) => {
			so.value.apply(so, res);
		})
		initVlessEncryptionClientOption(so, 'rtt');
		so.rmempty = false;

		so = ss.taboption('field_vless_encryption', hm.less_25_12 ? hm.DynamicList : form.DynamicList, 'vless_encryption_paddings', _('Paddings'), // @less_25_12
			_('The server and client can set different padding parameters.') + '</br>' +
			_('In the order of one <code>Padding-Length</code> and one <code>Padding-Interval</code>, infinite concatenation.') + '</br>' +
			_('The first padding must have a probability of 100% and at least 35 bytes.'));
		hm.vless_encryption.paddings.forEach((res) => {
			so.value.apply(so, res);
		})
		initVlessEncryptionClientOption(so, 'paddings');
		so.validate = function(section_id, value) {
			if (!value)
				return true;

			if (!value.match(/^\d+(-\d+){2}$/))
				return _('Expecting: %s').format('^\\d+(-\\d+){2}$');

			return true;
		}
		so.allowduplicates = true;

		// @ 下面支持填写针对download-settings的上下行分离配置

		/* Hysteria2 Realm fields */
		hm.renderHy2Realm(ss, data[0]);

		/* TLS fields */
		so = ss.taboption('field_general', form.Flag, 'tls', _('TLS'));
		so.default = so.disabled;
		so.validate = function(section_id, value) {
			const type = this.section.getOption('type').formvalue(section_id);
			const tls = this.getUIElement(section_id).node.querySelector('input');

			// Force enabled
			if (['trojan', 'anytls', 'naive', 'tuic', 'hysteria', 'hysteria2', 'shadowquic', 'trusttunnel', 'masque'].includes(type)) {
				tls.checked = true;
				tls.disabled = true;
			} else {
				tls.removeAttribute('disabled');
			}

			return true;
		}
		so.depends({type: /^(http|socks5|vmess|vless|trojan|anytls|naive|tuic|hysteria|hysteria2|shadowquic|trusttunnel|masque)$/});
		so.modalonly = true;

		so = ss.taboption('field_tls', form.Flag, 'tls_disable_sni', _('Disable SNI'),
			_('Donot send server name in ClientHello.'));
		so.default = so.disabled;
		so.depends({tls: '1', type: /^(tuic)$/});
		so.modalonly = true;

		so = ss.taboption('field_tls', form.Value, 'tls_sni', _('TLS SNI'),
			_('Hostname that the client attempts to connect to at the start of the TLS handshake process.'));
		so.depends({tls: '1', type: /^(http|vmess|vless|trojan|anytls|naive|hysteria|hysteria2|trusttunnel|masque)$/});
		so.depends({tls: '1', type: /^(tuic)$/, tls_disable_sni: '0'});
		so.modalonly = true;

		so = ss.taboption('field_tls', form.DynamicList, 'tls_alpn', _('TLS ALPN'),
			_('List of supported application level protocols, in order of preference.'));
		so.validate = function(section_id, value) {
			const type = this.section.getOption('type').formvalue(section_id);
			//const plugin_type = this.section.getOption('plugin_type').formvalue(section_id);
			let tls_alpn = this.getUIElement(section_id);

			// Default alpn
			if (!`${tls_alpn.getValue()}`) {
				let def_alpn;

				switch (type) {
					case 'ss':
					case 'snell':
						def_alpn = ['h2', 'http/1.1']; // when plugin_type in ['shadow-tls', 'jls']
						break;
					case 'tuic':
					case 'hysteria':
					case 'hysteria2':
					case 'shadowquic':
						def_alpn = ['h3'];
						break;
					case 'vmess':
					case 'trojan':
					case 'anytls':
						def_alpn = ['h2', 'http/1.1'];
						break;
					case 'vless':
						def_alpn = ['h3', 'h2', 'http/1.1'];
						break;
					case 'trusttunnel':
						def_alpn = ['h3', 'h2'];
						break;
					default:
						def_alpn = [];
				}

				tls_alpn.setValue(def_alpn);
			}

			return true;
		}
		so.depends({tls: '1', type: /^(vmess|vless|trojan|anytls|tuic|hysteria|hysteria2|shadowquic|trusttunnel)$/});
		so.depends({type: 'ss', plugin_type: /^(shadow-tls|jls)$/});
		so.depends({type: 'snell', plugin_type: 'shadow-tls'});
		so.modalonly = true;

		so = ss.taboption('field_tls', form.Value, 'tls_fingerprint', _('Cert fingerprint'),
			_('Certificate fingerprint. Used to implement SSL Pinning and prevent MitM.'));
		so.validate = hm.validateSha256Key;
		so.depends({tls: '1', type: /^(http|socks5|vmess|vless|trojan|hysteria|hysteria2)$/});
		so.modalonly = true;

		so = ss.taboption('field_tls', form.Value, 'tls_name_cert_verify', _('Override cert DNSName'),
			_('Used to verify the hostname on the returned certificates.'));
		so.datatype = 'hostname';
		so.depends({tls: '1', type: /^(http|socks5|vmess|vless|trojan|anytls|tuic|hysteria|hysteria2|trusttunnel)$/});
		so.modalonly = true;

		so = ss.taboption('field_tls', form.Flag, 'tls_skip_cert_verify', _('Skip cert verify'),
			_('Donot verifying server certificate.') +
			'<br/>' +
			_('This is <strong>DANGEROUS</strong>, your traffic is almost like <strong>PLAIN TEXT</strong>! Use at your own risk!'));
		so.default = so.disabled;
		so.depends({tls: '1', type: /^(http|socks5|vmess|vless|trojan|anytls|tuic|hysteria|hysteria2|trusttunnel)$/});
		so.modalonly = true;

		so = ss.taboption('field_tls', form.Value, 'tls_cert_path', _('Certificate path') + _(' (mTLS)'),
			_('The %s public key, in PEM format.').format(_('Client')));
		so.value('/etc/fchomo/certs/client_publickey.pem');
		so.depends('tls', '1');
		so.modalonly = true;

		so = ss.taboption('field_tls', form.Button, '_upload_cert', _('Upload certificate') + _(' (mTLS)'),
			_('<strong>Save your configuration before uploading files!</strong>'));
		so.inputstyle = 'action';
		so.inputtitle = _('Upload...');
		so.depends({tls: '1', tls_cert_path: '/etc/fchomo/certs/client_publickey.pem'});
		so.onclick = L.bind(hm.uploadCertificate, so, _('certificate'), 'client_publickey');
		so.modalonly = true;

		so = ss.taboption('field_tls', form.Value, 'tls_key_path', _('Key path') + _(' (mTLS)'),
			_('The %s private key, in PEM format.').format(_('Client')));
		so.value('/etc/fchomo/certs/client_privatekey.pem');
		so.depends({tls: '1', tls_cert_path: /.+/});
		so.modalonly = true;

		so = ss.taboption('field_tls', form.Button, '_upload_key', _('Upload key') + _(' (mTLS)'),
			_('<strong>Save your configuration before uploading files!</strong>'));
		so.inputstyle = 'action';
		so.inputtitle = _('Upload...');
		so.depends({tls: '1', tls_key_path: '/etc/fchomo/certs/client_privatekey.pem'});
		so.onclick = L.bind(hm.uploadCertificate, so, _('private key'), 'client_privatekey');
		so.modalonly = true;

		so = ss.taboption('field_tls', form.Flag, 'tls_ech', _('Enable ECH'));
		so.default = so.disabled;
		so.depends({tls: '1', type: /^(vmess|vless|trojan|anytls|naive|tuic|hysteria|hysteria2)$/});
		so.depends({type: 'ss', plugin_type: /^(v2ray-plugin|gost-plugin)$/});
		so.modalonly = true;

		so = ss.taboption('field_tls', form.Value, 'tls_ech_config', _('ECH config'),
			_('The ECH parameter of the HTTPS record for the domain. Leave empty to resolve via DNS.'));
		so.placeholder = 'AEn+DQBFKwAgACABWIHUGj4u+PIggYXcR5JF0gYk3dCRioBW8uJq9H4mKAAIAAEAAQABAANAEnB1YmxpYy50bHMtZWNoLmRldgAA';
		so.depends('tls_ech', '1');
		so.modalonly = true;

		so = ss.taboption('field_tls', form.Value, 'tls_ech_query_server_name', _('ECH HTTPS record query servername'),
			_('Overrides the server domain name used for HTTPS record queries.'));
		so.depends('tls_ech', '1');
		so.modalonly = true;

		// uTLS fields
		so = ss.taboption('field_tls', form.ListValue, 'tls_client_fingerprint', _('Client fingerprint'));
		so.default = hm.tls_client_fingerprints[0][0];
		hm.tls_client_fingerprints.forEach((res) => {
			so.value.apply(so, res);
		})
		so.depends({tls: '1', type: /^(vmess|vless|trojan|anytls|trusttunnel)$/});
		so.depends({type: /^(ss|snell)$/, plugin_type: /^(shadow-tls|restls|jls)$/});
		so.modalonly = true;

		so = ss.taboption('field_tls', form.Flag, 'tls_reality', _('REALITY'));
		so.default = so.disabled;
		so.validate = function(section_id, value) {
			const plugin_type = this.section.getOption('plugin_type').formvalue(section_id);
			value = this.formvalue(section_id);

			if (value == 1 && ['shadow-tls', 'restls', 'jls'].includes(plugin_type))
				return _('Expecting: Cannot be enabled when %s is enabled.').format(_('ShadowTLS') +
					' / ' + _('Restls') +
					' / ' + _('JLS'));

			return true;
		}
		so.depends({tls: '1', type: /^(vmess|vless|trojan)$/});
		so.modalonly = true;

		so = ss.taboption('field_tls', form.Value, 'tls_reality_public_key', _('REALITY public key'));
		so.rmempty = false;
		so.depends('tls_reality', '1');
		so.modalonly = true;

		so = ss.taboption('field_tls', form.Value, 'tls_reality_short_id', _('REALITY short ID'));
		so.rmempty = false;
		so.depends('tls_reality', '1');
		so.modalonly = true;

		so = ss.taboption('field_tls', form.Flag, 'tls_reality_support_x25519mlkem768', _('REALITY X25519MLKEM768 PQC support'),
			_('Requires server support.'));
		so.default = so.disabled;
		so.depends('tls_reality', '1');
		so.modalonly = true;

		// @VMess-TLSmirror fields

		/* VPN fields */
		so = ss.taboption('field_vpn', form.Flag, 'auto_firewall', _('Firewall'),
			_('Auto configure firewall'));
		so.default = so.enabled;
		so.validate = function(section_id, value) {
			const type = this.section.getOption('type').formvalue(section_id);
			const auto_firewall = this.getUIElement(section_id).node.querySelector('input');

			switch (type) {
				case 'zerotier':
					const primary_port = this.section.getOption('zerotier_primary_port').formvalue(section_id);
					const secondary_port = this.section.getOption('zerotier_secondary_port').formvalue(section_id);

					// Force disabled
					if ((!primary_port || primary_port <= 0) && (!secondary_port || secondary_port <= 0)) {
						auto_firewall.checked = false;
						auto_firewall.disabled = true;
					} else
						auto_firewall.removeAttribute('disabled');
					break;
				case 'easytier':
					const no_listeners = this.section.getOption('endpoint_no_listener').formvalue(section_id);
					const listeners = this.section.getOption('endpoint_listeners').formvalue(section_id);

					// Force disabled
					if (no_listeners === '1' || listeners.filter(Boolean).length == 0) {
						auto_firewall.checked = false;
						auto_firewall.disabled = true;
					} else
						auto_firewall.removeAttribute('disabled');
					break;
			}

			return true;
		}
		so.depends({type: /^(zerotier|easytier)$/});
		so.modalonly = true;

		const zerotier_listen_port = {
			load(section_id) {
				const listen_port = uci.get(this.section.config, section_id, 'zerotier_listen_port') || '';
				const value = [
					this.map.data.get(this.section.config, section_id, 'zerotier_primary_port'),
					this.map.data.get(this.section.config, section_id, 'zerotier_secondary_port')
				].filter(Boolean).join(',');

				if (listen_port != value) {
					uci.set(this.section.config, section_id, 'zerotier_listen_port', value);
					uci.save()
						.then(L.bind(this.map.reset, this.map))
						.catch(() => {});
				}

				return this.super('load', section_id);
			},

			write(section_id, formvalue) {
				const value = [
					this.section.getOption('zerotier_primary_port').formvalue(section_id),
					this.section.getOption('zerotier_secondary_port').formvalue(section_id)
				].filter(Boolean).join(',');

				uci.set(this.section.config, section_id, 'zerotier_listen_port', value);

				return this.super(formvalue ? 'write' : 'remove', ...arguments);
			}
		};

		so = ss.taboption('field_vpn', form.Value, 'zerotier_primary_port', _('Listen port') + ' (%s)'.format(_('Primary')),
			_('%s UDP port. <code>0</code> selects an available port.').format(_('Primary')));
		so.datatype = 'port';
		so.placeholder = '9993';
		so.load = zerotier_listen_port.load;
		so.write = zerotier_listen_port.write;
		so.remove = zerotier_listen_port.write;
		so.depends('type', 'zerotier');
		so.modalonly = true;

		so = ss.taboption('field_vpn', form.Value, 'zerotier_secondary_port', _('Listen port') + ' (%s)'.format(_('Secondary')),
			_('%s UDP port. <code>0</code> selects an available port.').format(_('Secondary')) + '</br>' +
			_('<code>-1</code> disables it.'));
		so.datatype = 'or(port, -1)';
		so.placeholder = '0';
		so.load = zerotier_listen_port.load;
		so.write = zerotier_listen_port.write;
		so.remove = zerotier_listen_port.write;
		so.depends('type', 'zerotier');
		so.modalonly = true;

		const easytier_listen_port = {
			load(section_id) {
				const listen_port = uci.get(this.section.config, section_id, 'easytier_listen_port') || '';
				const value = [...new Set(this.map.data.get(this.section.config, section_id, 'endpoint_listeners')?.map(uri => new URL(uri).port) || [])]
					.filter(Boolean).join(',');

				if (listen_port != value) {
					uci.set(this.section.config, section_id, 'easytier_listen_port', value);
					uci.save()
						.then(L.bind(this.map.reset, this.map))
						.catch(() => {});
				}

				return this.super('load', section_id);
			},

			write(section_id, formvalue) {
				const value = [...new Set(formvalue?.map(uri => new URL(uri).port) || [])]
					.filter(Boolean).join(',');

				uci.set(this.section.config, section_id, 'easytier_listen_port', value);

				return this.super(formvalue ? 'write' : 'remove', ...arguments);
			}
		};

		so = ss.taboption('field_vpn', form.DynamicList, 'endpoint_listeners', _('Listeners'),
			_('Only the address %s is valid.').format('0.0.0.0'));
		so.placeholder = 'tcp://0.0.0.0:11010';
		so.default = ['tcp://0.0.0.0:11010', 'udp://0.0.0.0:11010'];
		so.load = easytier_listen_port.load;
		so.write = easytier_listen_port.write;
		so.remove = easytier_listen_port.write;
		so.validate = hm.validateUrl;
		so.depends({type: 'easytier', endpoint_no_listener: '0'});
		so.modalonly = true;

		//so = ss.taboption('field_vpn', form.DynamicList, 'endpoint_mapped_listeners', _('Mapped listeners'),
		//	_('list of public IP address of the listeners.'));
		//so.placeholder = 'tcp://203.0.113.10:11010';
		//so.validate = hm.validateUrl;
		//so.depends({type: 'easytier', endpoint_no_listener: '0'});
		//so.modalonly = true;

		so = ss.taboption('field_vpn', form.Flag, 'endpoint_no_listener', _('NO Listener'));
		so.default = so.enabled;
		so.depends('type', 'easytier');
		so.modalonly = true;

		so = ss.taboption('field_vpn', form.Value, 'endpoint_ip', _('Virtual address'),
			_('The %s address used by local machine in the %s network.').format(_('IPv4'), _('VPN')));
		so.datatype = 'or(ip4addr(1), cidr4)';
		so.placeholder = '172.16.0.2';
		so.validate = function(section_id, value) {
			const type = this.section.getOption('type').formvalue(section_id);
			const desc = this.getUIElement(section_id).node.nextSibling;

			switch (type) {
				case 'wireguard':
					desc.innerHTML = _('The %s address used by local machine in the %s network.')
						.format(_('IPv4'), _('Wireguard'));
					break;
				case 'masque':
					desc.innerHTML = _('The %s address used by local machine in the %s network.')
						.format(_('IPv4'), _('Cloudflare WARP'));
					break;
			}

			return true;
		}
		so.rmempty = false;
		so.depends('type', 'wireguard');
		so.depends({type: 'masque', masque_network: /^(|h2)$/});
		so.modalonly = true;

		so = ss.taboption('field_vpn', form.Value, 'endpoint_ipv4', _('Virtual IPv4 address'),
			_('The %s address used by local machine in the %s network.').format(_('IPv4'), _('VPN')));
		so.datatype = 'or(ip4addr(1), cidr4)';
		so.placeholder = '10.144.0.1/24';
		so.depends('type', 'easytier');
		so.modalonly = true;

		so = ss.taboption('field_vpn', form.Value, 'endpoint_ipv6', _('Virtual IPv6 address'),
			_('The %s address used by local machine in the %s network.').format(_('IPv6'), _('VPN')));
		so.datatype = 'or(ip6addr(1), cidr6)';
		so.validate = function(section_id, value) {
			const type = this.section.getOption('type').formvalue(section_id);
			const desc = this.getUIElement(section_id).node.nextSibling;

			switch (type) {
				case 'wireguard':
					desc.innerHTML = _('The %s address used by local machine in the %s network.')
						.format(_('IPv6'), _('Wireguard'));
					break;
				case 'masque':
					desc.innerHTML = _('The %s address used by local machine in the %s network.')
						.format(_('IPv6'), _('Cloudflare WARP'));
					break;
			}

			return true;
		}
		so.depends('type', 'wireguard');
		so.depends({type: 'masque', masque_network: /^(|h2)$/});
		so.modalonly = true;

		so = ss.taboption('field_vpn', form.Flag, 'endpoint_dhcp', _('Use DHCP'),
			_('Use DHCP to obtain IP address.') + '</br>' +
			_('Auto Enable when %s is empty.').format(_('Virtual IPv4 address')));
		so.default = so.disabled;
		so.validate = function(section_id, value) {
			const ipv4 = this.section.getOption('endpoint_ipv4').formvalue(section_id);
			const dhcp = this.getUIElement(section_id).node.querySelector('input');

			// Force enabled
			if (!ipv4) {
				dhcp.checked = true;
				dhcp.disabled = true;
			} else
				dhcp.removeAttribute('disabled');

			return true;
		}
		so.depends('type', 'easytier');
		so.modalonly = true;

		so = ss.taboption('field_vpn', form.Value, 'endpoint_mtu', _('MTU'));
		so.datatype = 'range(0,9000)';
		so.placeholder = '1400';
		so.validate = function(section_id, value) {
			const type = this.section.getOption('type').formvalue(section_id);
			const UIEl = this.getUIElement(section_id);

			let def_mtu;
			switch (type) {
				case 'zerotier':
					def_mtu = '1400';
					break;
				case 'wireguard':
					def_mtu = '1408';
					break;
				case 'masque':
					def_mtu = '1280';
					break;
				case 'easytier':
					def_mtu = '1380';
					break;
			}
			UIEl.node.querySelector('input').placeholder = def_mtu;

			return true;
		}
		so.depends({type: /^(zerotier|wireguard|easytier)$/});
		so.depends({type: 'masque', masque_network: /^(|h2)$/});
		so.modalonly = true;

		so = ss.taboption('field_vpn', form.Flag, 'endpoint_remote_dns_resolve', _('Remote DNS resolve'),
			_('Force DNS remote resolution.'));
		so.default = so.disabled;
		so.depends({type: /^(zerotier|wireguard|masque)$/});
		so.modalonly = true;

		so = ss.taboption('field_vpn', form.DynamicList, 'endpoint_dns', _('DNS server'));
		so.datatype = 'or(host, hostport)';
		so.depends('endpoint_remote_dns_resolve', '1');
		so.modalonly = true;

		/* Transport fields */
		so = ss.taboption('field_general', form.Flag, 'transport_enabled', _('Transport'));
		so.default = so.disabled;
		so.depends({type: /^(vmess|vless|trojan)$/});
		so.modalonly = true;

		so = ss.taboption('field_transport', form.ListValue, 'transport_type', _('Transport type'));
		so.default = 'http';
		so.value('http', _('HTTP'));
		so.value('h2', _('HTTPUpgrade'));
		so.value('grpc', _('gRPC'));
		so.value('ws', _('WebSocket'));
		so.value('xhttp', _('XHTTP'));
		//so.value('mkcp', _('mKCP')); // VMess only
		//so.value('mekya', _('Mekya')); // VMess only
		so.validate = function(section_id, value) {
			const type = this.section.getOption('type').formvalue(section_id);

			switch (type) {
				case 'vmess':
					if (!['http', 'h2', 'grpc', 'ws'].includes(value))
						return _('Expecting: Only support %s.').format(_('HTTP') +
							' / ' + _('HTTPUpgrade') +
							' / ' + _('gRPC') +
							' / ' + _('WebSocket'));
					break;
				case 'vless':
					if (!['http', 'h2', 'grpc', 'ws', 'xhttp'].includes(value))
						return _('Expecting: Only support %s.').format(_('HTTP') +
							' / ' + _('HTTPUpgrade') +
							' / ' + _('gRPC') +
							' / ' + _('WebSocket') +
							' / ' + _('XHTTP'));
					break;
				case 'trojan':
					if (!['grpc', 'ws'].includes(value))
						return _('Expecting: Only support %s.').format(_('gRPC') +
							' / ' + _('WebSocket'));
					break;
				default:
					break;
			}

			return true;
		}
		so.depends('transport_enabled', '1');
		so.modalonly = true;

		so = ss.taboption('field_transport', form.DynamicList, 'transport_hosts', _('Server hostname'));
		so.datatype = 'list(hostname)';
		so.placeholder = 'example.com';
		so.depends({transport_enabled: '1', transport_type: 'h2'});
		so.modalonly = true;

		so = ss.taboption('field_transport', form.Value, 'transport_host', _('Server hostname'));
		so.datatype = 'hostname';
		so.placeholder = 'example.com';
		so.depends({transport_enabled: '1', transport_type: 'xhttp'});
		so.modalonly = true;

		so = ss.taboption('field_transport', form.Value, 'transport_http_method', _('HTTP request method'));
		so.value('GET', _('GET'));
		so.value('POST', _('POST'));
		so.value('PUT', _('PUT'));
		so.default = 'GET';
		so.rmempty = false;
		so.depends({transport_enabled: '1', transport_type: 'http'});
		so.modalonly = true;

		so = ss.taboption('field_transport', form.DynamicList, 'transport_paths', _('Request path'));
		so.placeholder = '/video';
		so.default = '/';
		so.rmempty = false;
		so.depends({transport_enabled: '1', transport_type: 'http'});
		so.modalonly = true;

		so = ss.taboption('field_transport', form.Value, 'transport_path', _('Request path'));
		so.placeholder = '/';
		so.default = '/';
		so.rmempty = false;
		so.depends({transport_enabled: '1', transport_type: /^(h2|ws|xhttp)$/});
		so.modalonly = true;

		so = ss.taboption('field_transport', hm.TextValue, 'transport_http_headers', _('HTTP header'));
		so.placeholder = '{\n  "Host": "example.com",\n  "Connection": [\n    "keep-alive"\n  ],\n  "X-Forwarded-For": "" // XHTTP\n}';
		so.validate = hm.validateJson;
		so.depends({transport_enabled: '1', transport_type: /^(http|ws|xhttp)$/});
		so.modalonly = true;

		so = ss.taboption('field_transport', form.Value, 'transport_grpc_servicename', _('gRPC service name'));
		so.depends({transport_enabled: '1', transport_type: 'grpc'});
		so.modalonly = true;

		so = ss.taboption('field_transport', form.Value, 'transport_grpc_user_agent', _('gRPC User-Agent'));
		so.placeholder = 'grpc-go/1.36.0';
		so.depends({transport_enabled: '1', transport_type: 'grpc'});
		so.modalonly = true;

		so = ss.taboption('field_transport', form.Value, 'transport_grpc_ping_interval', _('gRPC ping interval'),
			_('In seconds.'));
		so.datatype = 'uinteger';
		so.placeholder = '0';
		so.depends({transport_enabled: '1', transport_type: 'grpc'});
		so.modalonly = true;

		so = ss.taboption('field_transport', form.Value, 'transport_ws_max_early_data', _('Max Early Data'),
			_('Early Data first packet length limit.'));
		so.datatype = 'uinteger';
		so.value('2048');
		so.depends({transport_enabled: '1', transport_type: 'ws'});
		so.modalonly = true;

		so = ss.taboption('field_transport', form.Value, 'transport_ws_early_data_header', _('Early Data header name'));
		so.value('Sec-WebSocket-Protocol');
		so.depends({transport_enabled: '1', transport_type: 'ws'});
		so.modalonly = true;

		so = ss.taboption('field_transport', form.Flag, 'transport_ws_v2ray_http_upgrade', _('V2ray HTTPUpgrade'));
		so.default = so.disabled;
		so.depends({transport_enabled: '1', transport_type: 'ws'});
		so.modalonly = true;

		so = ss.taboption('field_transport', form.Flag, 'transport_ws_v2ray_http_upgrade_fast_open', _('V2ray HTTPUpgrade fast open'));
		so.default = so.disabled;
		so.depends({transport_enabled: '1', transport_type: 'ws', transport_ws_v2ray_http_upgrade: '1'});
		so.modalonly = true;

		so = ss.taboption('field_transport', form.Value, 'transport_xhttp_max_receive_buffer_per_stream', _('Max receive buffer per stream'),
			_('In bytes. Larger windows may improve high-bandwidth/high-latency downloads but increase memory use and loaded latency.'));
		so.datatype = 'uinteger';
		so.depends({transport_enabled: '1', transport_type: 'xhttp'});
		so.modalonly = true;

		so = ss.taboption('field_transport', form.ListValue, 'transport_xhttp_mode', _('XHTTP mode'));
		so.value('auto', _('Auto'));
		so.value('stream-one', _('stream-one'));
		so.value('stream-up', _('stream-up'));
		so.value('packet-up', _('packet-up'));
		so.depends({transport_enabled: '1', transport_type: 'xhttp'});
		so.modalonly = true;

		so = ss.taboption('field_transport', form.Flag, 'transport_xhttp_no_grpc_header', _('No gRPC header'));
		so.default = so.disabled;
		so.depends({transport_enabled: '1', transport_type: 'xhttp'});
		so.modalonly = true;

		so = ss.taboption('field_transport', form.Value, 'transport_xhttp_x_padding_bytes', _('Padding bytes'));
		so.placeholder = '100-1000';
		so.depends({transport_enabled: '1', transport_type: 'xhttp'});
		so.modalonly = true;

		so = ss.taboption('field_transport', form.Value, 'transport_xhttp_sc_max_each_post_bytes', _('Max each POST bytes'));
		so.datatype = 'uinteger';
		so.placeholder = '1000000';
		so.depends({transport_enabled: '1', transport_type: 'xhttp'});
		so.modalonly = true;

		so = ss.taboption('field_transport', form.Value, 'transport_xhttp_sc_min_posts_interval_ms', _('Min posts interval'),
			_('In milliseconds.'));
		so.datatype = 'uinteger';
		so.placeholder = '30';
		so.depends({transport_enabled: '1', transport_type: 'xhttp'});
		so.modalonly = true;

		so = ss.taboption('field_transport', form.Flag, 'transport_xhttp_xmux', _('XMUX'));
		so.default = so.disabled;
		so.depends({transport_enabled: '1', transport_type: 'xhttp'});
		so.modalonly = true;

		so = ss.taboption('field_transport', form.Value, 'transport_xhttp_xmux_max_concurrency', _('XMUX: ') + _('Max concurrency'));
		so.placeholder = '16-32';
		so.depends('transport_xhttp_xmux', '1');
		so.modalonly = true;

		so = ss.taboption('field_transport', form.Value, 'transport_xhttp_xmux_max_connections', _('XMUX: ') + _('Max connections'));
		so.placeholder = '0';
		so.depends({transport_xhttp_xmux: '1', transport_xhttp_xmux_max_concurrency: ''});
		so.modalonly = true;

		so = ss.taboption('field_transport', form.Value, 'transport_xhttp_xmux_max_reuse_times', _('XMUX: ') + _('Max reuse times'));
		so.placeholder = '0';
		so.depends('transport_xhttp_xmux', '1');
		so.modalonly = true;

		so = ss.taboption('field_transport', form.Value, 'transport_xhttp_xmux_max_request_times', _('XMUX: ') + _('Max request times'));
		so.placeholder = '600-900';
		so.depends('transport_xhttp_xmux', '1');
		so.modalonly = true;

		so = ss.taboption('field_transport', form.Value, 'transport_xhttp_xmux_max_reusable_secs', _('XMUX: ') + _('Max reusable seconds'));
		so.placeholder = '1800-3000';
		so.depends('transport_xhttp_xmux', '1');
		so.modalonly = true;

		so = ss.taboption('field_transport', form.Value, 'transport_xhttp_xmux_keep_alive_period', _('XMUX: ') + _('Keep-alive period'));
		so.datatype = 'uinteger';
		so.placeholder = '0';
		so.depends('transport_xhttp_xmux', '1');
		so.modalonly = true;

		/* Multiplex fields */ // TCP protocol only
		so = ss.taboption('field_general', form.Flag, 'smux_enabled', _('Multiplex'));
		so.default = so.disabled;
		so.depends({type: /^(vmess|vless|trojan)$/});
		so.depends({type: 'ss', uot: '0'});
		so.modalonly = true;

		so = ss.taboption('field_multiplex', form.ListValue, 'smux_protocol', _('Protocol'));
		so.default = 'h2mux';
		so.value('smux', _('smux'));
		so.value('yamux', _('yamux'));
		so.value('h2mux', _('h2mux'));
		so.depends('smux_enabled', '1');
		so.modalonly = true;

		so = ss.taboption('field_multiplex', form.Value, 'smux_max_connections', _('Maximum connections'));
		so.datatype = 'uinteger';
		so.placeholder = '4';
		so.depends('smux_enabled', '1');
		so.depends({transport_enabled: '1', transport_type: 'grpc'});
		so.depends('type', 'trusttunnel');
		so.modalonly = true;

		so = ss.taboption('field_multiplex', form.Value, 'smux_min_streams', _('Minimum streams'),
			_('Minimum multiplexed streams in a connection before opening a new connection.'));
		so.datatype = 'uinteger';
		so.placeholder = '4';
		so.depends('smux_enabled', '1');
		so.depends({transport_enabled: '1', transport_type: 'grpc'});
		so.depends('type', 'trusttunnel');
		so.modalonly = true;

		so = ss.taboption('field_multiplex', form.Value, 'smux_max_streams', _('Maximum streams'),
			_('Maximum multiplexed streams in a connection before opening a new connection.<br/>' +
			'Conflict with <code>%s</code> and <code>%s</code>.')
			.format(_('Maximum connections'), _('Minimum streams')));
		so.datatype = 'uinteger';
		so.placeholder = '0';
		so.depends({smux_enabled: '1', smux_max_connections: '', smux_min_streams: ''});
		so.depends({transport_enabled: '1', transport_type: 'grpc', smux_max_connections: '', smux_min_streams: ''});
		so.depends({type: 'trusttunnel', smux_max_connections: '', smux_min_streams: ''});
		so.modalonly = true;

		so = ss.taboption('field_multiplex', form.Flag, 'smux_padding', _('Enable padding'));
		so.default = so.disabled;
		so.depends('smux_enabled', '1');
		so.modalonly = true;

		so = ss.taboption('field_multiplex', form.Flag, 'smux_only_tcp', _('TCP only'),
			_('Enable multiplexing only for TCP.'));
		so.default = so.disabled;
		so.depends('smux_enabled', '1');
		so.modalonly = true;

		so = ss.taboption('field_multiplex', form.Flag, 'smux_statistic', _('Enable statistic'),
			_('Show connections in the dashboard for breaking connections easier.'));
		so.default = so.disabled;
		so.depends('smux_enabled', '1');
		so.modalonly = true;

		so = ss.taboption('field_multiplex', form.Flag, 'smux_brutal', _('Enable TCP Brutal'),
			_('Enable TCP Brutal congestion control algorithm'));
		so.default = so.disabled;
		so.depends('smux_enabled', '1');
		so.modalonly = true;

		so = ss.taboption('field_multiplex', form.Value, 'smux_brutal_up', _('Upload bandwidth'),
			_('Upload bandwidth in Mbps.'));
		so.datatype = 'uinteger';
		so.depends('smux_brutal', '1');
		so.modalonly = true;

		so = ss.taboption('field_multiplex', form.Value, 'smux_brutal_down', _('Download bandwidth'),
			_('Download bandwidth in Mbps.'));
		so.datatype = 'uinteger';
		so.depends('smux_brutal', '1');
		so.modalonly = true;

		/* Dial fields */
		so = ss.taboption('field_dial', form.Flag, 'tfo', _('TFO'));
		so.default = so.disabled;
		so.depends({type: /^(rematch)$/, '!reverse': true});
		so.modalonly = true;

		so = ss.taboption('field_dial', form.Flag, 'mptcp', _('mpTCP'));
		so.default = so.disabled;
		so.depends({type: /^(rematch)$/, '!reverse': true});
		so.modalonly = true;

		/* Features are implemented in proxy chain
		so = ss.taboption('field_dial', form.Value, 'dialer_proxy', _('dialer-proxy'));
		so.readonly = true;
		so.modalonly = true;
		*/

		so = ss.taboption('field_dial', widgets.DeviceSelect, 'interface_name', _('Bind interface'),
			_('Bind outbound interface.</br>') +
			_('Priority: Proxy Node > Global.'));
		so.multiple = false;
		so.noaliases = true;
		so.depends({type: /^(rematch)$/, '!reverse': true});
		so.modalonly = true;

		so = ss.taboption('field_dial', form.Value, 'routing_mark', _('Routing mark (Fwmark)'),
			_('Priority: Proxy Node > Global.'));
		so.datatype = 'uinteger';
		so.depends({type: /^(rematch)$/, '!reverse': true});
		so.modalonly = true;

		so = ss.taboption('field_dial', form.ListValue, 'ip_version', _('IP version'));
		so.default = hm.ip_version[0][0];
		hm.ip_version.forEach((res) => {
			so.value.apply(so, res);
		})
		so.depends({type: /^(rematch)$/, '!reverse': true});
		so.modalonly = true;
		/* Proxy Node END */

		/* Provider START */
		s.tab('provider', _('Provider'));

		/* Provider */
		o = s.taboption('provider', form.SectionValue, '_provider', hm.GridSection, 'provider', null);
		ss = o.subsection;
		ss.addremove = true;
		ss.rowcolors = true;
		ss.sortable = true;
		ss.nodescriptions = true;
		ss.hm_modaltitle = [ _('Provider'), _('Add a provider') ];
		ss.hm_prefmt = hm.glossary[ss.sectiontype].prefmt;
		ss.hm_field  = hm.glossary[ss.sectiontype].field;
		ss.hm_lowcase_only = false;
		/* Import mihomo config and Remove idle files start */
		ss.handleYamlImport = function() {
			const field = this.hm_field;
			const o = new hm.HandleImport(this.map, this, _('Import mihomo config'),
				_('Please type <code>%s</code> fields of mihomo config.</br>')
					.format(field));
			o.placeholder = 'proxy-providers:\n' +
							'  provider1:\n' +
							'    type: http\n' +
							'    url: "http://test.com"\n' +
							'    path: ./proxy_providers/provider1.yaml\n' +
							'    interval: 3600\n' +
							'    proxy: DIRECT\n' +
							'    size-limit: 0\n' +
							'    age-secret-key: AGE-SECRET-KEY-1ZTQLLN0A4U3ZTT3DCZKYN0CGZEZQLWX2DFTXUWMT4ZHR0N2UG6LSW9NT0N\n' +
							'    header:\n' +
							'      User-Agent:\n' +
							'      - "mihomo/1.18.3"\n' +
							'      Accept:\n' +
							"      - 'application/vnd.github.v3.raw'\n" +
							'      Authorization:\n' +
							"      - 'token 1231231'\n" +
							'      X-Age-Public-Key:\n' +
							"      - 'age1xh86kh9v23vattr58yedspm3f57sxvnswu9krr6ns438amekx5gsd09uma'\n" +
							'    health-check:\n' +
							'      enable: true\n' +
							'      interval: 600\n' +
							'      timeout: 5000\n' +
							'      lazy: true\n' +
							'      url: https://cp.cloudflare.com/generate_204\n' +
							'      expected-status: 204\n' +
							'    override:\n' +
							'      tfo: false\n' +
							'      mptcp: false\n' +
							'      udp: true\n' +
							'      udp-over-tcp: false\n' +
							'      down: "50 Mbps"\n' +
							'      up: "10 Mbps"\n' +
							'      name-cert-verify: example.com\n' +
							'      skip-cert-verify: true\n' +
							'      dialer-proxy: proxy\n' +
							'      interface-name: tailscale0\n' +
							'      routing-mark: 233\n' +
							'      ip-version: ipv4-prefer\n' +
							'      additional-prefix: "[provider1]"\n' +
							'      additional-suffix: "test"\n' +
							'      proxy-name:\n' +
							'        - pattern: "test"\n' +
							'          target: "TEST"\n' +
							'        - pattern: "IPLC-(.*?)倍"\n' +
							'          target: "iplc x $1"\n' +
							'      override-expr:\n' +
							"        - '.name = \"[provider1] \" + .name'                   # 普通赋值\n" +
							"        - '.plugin-opts.mode = \"tls\"'                        # 自动创建缺失的 mapping\n" +
							"        - '.alpn[] |= upcase'                                # 更新数组中的每一项\n" +
							"        - 'del(.skip-cert-verify)'                           # 删除字段\n" +
							"        - '.name = (.name | trim | upcase)'                  # 赋值右侧的管道需加括号\n" +
							"        - '.name = \"[\\(.type)] \\(.name):\\(.port)\"'           # 字符串插值\n" +
							"        - '(select(.port == 443) | .tls) = true'             # 条件不匹配时不修改\n" +
							"        - '.tags |= (unique | sort)'                         # 去重后排序\n" +
							"        - '.names = [.servers[] | select(.enabled) | .name]' # 收集多个结果\n" +
							"        - '.servers |= map(select(.enabled))'                # 筛选数组\n" +
							"        - '.options |= with_entries(.key |= upcase)'         # 转换 mapping\n" +
							"        - '. | with_entries(.key |= upcase)'                 # 整体过滤结果仍须为 mapping\n" +
							'    filter: "(?i)港|hk|hongkong|hong kong"\n' +
							'    exclude-filter: "xxx"\n' +
							'    exclude-type: "ss|http"\n' +
							'  provider2:\n' +
							'    type: inline\n' +
							'    dialer-proxy: proxy\n' +
							'    payload:\n' +
							'      - name: "ss1"\n' +
							'        type: ss\n' +
							'        server: test.server.com\n' +
							'        port: 443\n' +
							'        cipher: chacha20-ietf-poly1305\n' +
							'        password: "password"\n' +
							'  provider3:\n' +
							'    type: http\n' +
							'    url: "http://test.com"\n' +
							'    path: ./proxy_providers/provider3.yaml\n' +
							'    proxy: proxy\n' +
							'  test:\n' +
							'    type: file\n' +
							'    path: /test.yaml\n' +
							'    health-check:\n' +
							'      enable: true\n' +
							'      interval: 36000\n' +
							'      url: https://cp.cloudflare.com/generate_204\n' +
							'  ...'
			o.parseYaml = parseProviderYaml;

			return o.render();
		}
		ss.renderSectionAdd = function(/* ... */) {
			let node = hm.GridSection.prototype.renderSectionAdd.apply(this, arguments);

			node.appendChild(E('button', {
				'class': 'cbi-button cbi-button-add',
				'title': _('mihomo config'),
				'click': ui.createHandlerFn(this, 'handleYamlImport')
			}, [ _('Import mihomo config') ]));

			node.appendChild(E('button', {
				'class': 'cbi-button cbi-button-add',
				'title': _('Remove idles'),
				'click': ui.createHandlerFn(this, hm.handleRemoveIdles)
			}, [ _('Remove idles') ]));

			return node;
		}
		/* Import mihomo config and Remove idle files end */

		ss.tab('field_general', _('General fields'));
		ss.tab('field_override', _('Override fields'));
		ss.tab('field_health', _('Health fields'));

		/* General fields */
		so = ss.taboption('field_general', form.Value, 'label', _('Label'));
		so.load = hm.loadDefaultLabel;
		so.validate = hm.validateUniqueValue;
		so.modalonly = true;

		so = ss.taboption('field_general', form.Flag, 'enabled', _('Enable'));
		so.default = so.enabled;
		so.editable = true;

		so = ss.taboption('field_general', form.ListValue, 'type', _('Type'));
		so.value('file', _('Local'));
		so.value('http', _('Remote'));
		so.value('inline', _('Inline'));
		so.default = 'http';

		so = ss.option(form.DummyValue, '_value', _('Value'));
		so.load = function(section_id) {
			const option = uci.get(data[0], section_id, 'type');

			switch (option) {
				case 'file':
					return `${hm.HM_DIR}/${this.section.sectiontype}/` + uci.get(data[0], section_id, '.name');
				case 'http':
					return uci.get(data[0], section_id, 'url');
				case 'inline':
					return uci.get(data[0], section_id, '.name');
				default:
					return null;
			}
		}
		so.modalonly = false;

		so = ss.taboption('field_general', hm.TextValue, '_editer', _('Editer'),
			_('Please type <a target="_blank" href="%s" rel="noreferrer noopener">%s</a>.')
				.format('https://wiki.metacubex.one/config/proxy-providers/content/', _('Contents')));
		so.placeholder = _('Content will not be verified, Please make sure you enter it correctly.');
		so.load = function(section_id) {
			const option = uci.get(data[0], section_id, 'type');

			if (option === 'file')
				return L.resolveDefault(hm.readFile(this.section.sectiontype, section_id), '');
		}
		so.write = function(section_id, formvalue) {
			const option = uci.get(data[0], section_id, 'type');

			if (option === 'file')
				return hm.writeFile.call(this, this.section.sectiontype, section_id, formvalue);
		}
		so.remove = function(section_id) {
			const option = uci.get(data[0], section_id, 'type');
			const cached_option = this.section.getOption('type').cfgvalue(section_id);

			if (option === 'file' && cached_option === 'file')
				return hm.writeFile.call(this, this.section.sectiontype, section_id);
		}
		so.depends('type', 'file');
		so.modalonly = true;

		so = ss.taboption('field_general', hm.TextValue, 'payload', 'payload:',
			_('Please type <a target="_blank" href="%s" rel="noreferrer noopener">%s</a>.')
				.format('https://wiki.metacubex.one/config/proxy-providers/content/', _('Payload')));
		so.placeholder = '- name: "ss1"\n  type: ss\n  server: server\n  port: 443\n  cipher: chacha20-ietf-poly1305\n  password: "password"\n# ' + _('Content will not be verified, Please make sure you enter it correctly.');
		so.rmempty = false;
		so.depends('type', 'inline');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'url', _('Provider URL'));
		so.validate = hm.validateUrl;
		so.rmempty = false;
		so.depends('type', 'http');
		so.modalonly = true;

		so = ss.taboption('field_general', form.Value, 'size_limit', _('Size limit'),
			_('In bytes. <code>%s</code> will be used if empty.').format('0'));
		so.placeholder = '0';
		so.validate = hm.validateBytesize;
		so.depends('type', 'http');

		so = ss.taboption('field_general', form.Value, 'interval', _('Update interval'),
			_('In seconds. <code>%s</code> will be used if empty.').format('86400'));
		so.placeholder = '86400';
		so.validate = hm.validateTimeDuration;
		so.depends('type', 'http');

		so = ss.taboption('field_general', form.ListValue, 'proxy', _('Proxy group'),
			_('Name of the Proxy group to download provider.'));
		so.default = hm.preset_outbound.direct[0][0];
		hm.preset_outbound.direct.forEach((res) => {
			so.value.apply(so, res);
		})
		so.load = function(section_id) {
			return hm.loadChoices.call(this, [
				...hm.preset_outbound.direct,
				...hm.loadChoicesGetMap(this.config, 'proxy_group')
			], section_id);
		}
		so.textvalue = hm.textvalue2Value;
		//so.editable = true;
		so.depends('type', 'http');

		so = ss.taboption('field_general', hm.GenValue, 'age_private_key', _('age private key'));
		so.password = true;
		so.hm_options = {
			type: age_encryption.keypairs.types[0][0],
			params: '',
			callback: function(result) {
				const section_id = this.section.section;

				let header = {};
				try {
					header = JSON.parse(this.section.formvalue(section_id, 'header').trim());
				} catch {}

				header['X-Age-Public-Key'] = [result.public_key].filter(Boolean);

				return [
					[this.option, this.hm_options.params || result.private_key],
					['age_public_key', result.public_key],
					['header', JSON.stringify(header, null, 2)]
				]
			}
		}
		so.renderWidget = function(section_id, option_index, cfgvalue) {
			let node = form.Value.prototype.renderWidget.apply(this, arguments);
			const cbid = this.cbid(section_id) + '._keytype_select';
			const selected = this.hm_options.type;

			let selectEl = E('select', {
				id: cbid,
				class: 'cbi-input-select',
				style: 'width: 10em',
			});

			age_encryption.keypairs.types.forEach(([k, v]) => {
				selectEl.appendChild(E('option', {
					'value': k,
					'selected': (k === selected) ? '' : null
				}, [ v ]));
			});

			node.appendChild(E('div',  { 'class': 'control-group' }, [
				selectEl,
				E('button', {
					class: 'cbi-button cbi-button-add',
					click: ui.createHandlerFn(this, () => {
						this.hm_options.type = document.getElementById(cbid).value;
						if (this.hm_options.type === 'age-convert')
							this.hm_options.params = this.formvalue(section_id);
						else
							this.hm_options.params = '';

						return hm.handleGenKey.call(this, section_id, this.hm_options);
					})
				}, [ _('Generate') ])
			]));

			return node;
		}
		so.depends('type', 'http');
		so.modalonly = true;

		so = ss.taboption('field_general', hm.CopyValue, 'age_public_key', _('age public key'));
		so.depends('type', 'http');
		so.modalonly = true;

		so = ss.taboption('field_general', hm.TextValue, 'header', _('HTTP header'),
			_('Custom HTTP header.'));
		so.placeholder = '{\n  "User-Agent": [\n    "mihomo/1.18.3"\n  ],\n  "Accept": [\n    //"application/vnd.github.v3.raw"\n  ],\n  "Authorization": [\n    //"token 1231231"\n  ]\n  "X-Age-Public-Key": [\n    //"age1xh86kh9v23vattr58yedspm3f57sxvnswu9krr6ns438amekx5gsd09uma"\n  ]\n}';
		so.validate = hm.validateJson;
		so.depends('type', 'http');
		so.modalonly = true;

		/* Override fields */
		// https://github.com/muink/mihomo/blob/43f21c0b412b7a8701fe7a2ea6510c5b985a53d6/adapter/provider/parser.go#L30

		so = ss.taboption('field_override', form.Value, 'override_prefix', _('Add prefix'));
		so.depends({type: 'inline', '!reverse': true});
		so.modalonly = true;

		so = ss.taboption('field_override', form.Value, 'override_suffix', _('Add suffix'));
		so.depends({type: 'inline', '!reverse': true});
		so.modalonly = true;

		so = ss.taboption('field_override', form.DynamicList, 'override_replace', _('Replace name'),
			_('Replace node name. ') +
			_('For format see <a target="_blank" href="%s" rel="noreferrer noopener">%s</a>.')
				.format('https://wiki.metacubex.one/config/proxy-providers/#overrideproxy-name', _('override.proxy-name')));
		so.placeholder = '{"pattern": "IPLC-(.*?)倍", "target": "iplc x $1"}';
		so.validate = hm.validateJson;
		so.depends({type: 'inline', '!reverse': true});
		so.modalonly = true;

		so = ss.taboption('field_override', form.DynamicList, 'override_expr', _('Programmable replacement'),
			_('For format see <a target="_blank" href="%s" rel="noreferrer noopener">%s</a>.')
				.format('https://wiki.metacubex.one/config/proxy-providers/#overrideoverride-expr', _('override.override-expr')));
		so.placeholder = '.name = "[provider1] " + .name';
		so.depends({type: 'inline', '!reverse': true});
		so.modalonly = true;

		so = ss.taboption('field_override', form.DummyValue, '_config_items', null);
		so.load = function() {
			return '<a target="_blank" href="%s" rel="noreferrer noopener">%s</a>'
				.format('https://wiki.metacubex.one/config/proxy-providers/#override_1', _('Other configuration items'));
		}
		so.rawhtml = true;
		so.depends({type: 'inline', '!reverse': true});
		so.modalonly = true;

		so = ss.taboption('field_override', form.Flag, 'override_tfo', _('TFO'));
		so.default = so.disabled;
		so.depends({type: 'inline', '!reverse': true});
		so.modalonly = true;

		so = ss.taboption('field_override', form.Flag, 'override_mptcp', _('mpTCP'));
		so.default = so.disabled;
		so.depends({type: 'inline', '!reverse': true});
		so.modalonly = true;

		so = ss.taboption('field_override', form.Flag, 'override_udp', _('UDP'));
		so.default = so.enabled;
		so.depends({type: 'inline', '!reverse': true});
		so.modalonly = true;

		so = ss.taboption('field_override', form.Flag, 'override_uot', _('UoT'),
			_('Enable the SUoT protocol, requires server support. Conflict with Multiplex.'));
		so.default = so.disabled;
		so.depends({type: 'inline', '!reverse': true});
		so.modalonly = true;

		so = ss.taboption('field_override', form.Value, 'override_up', _('up'),
			_('In Mbps.'));
		so.datatype = 'uinteger';
		so.depends({type: 'inline', '!reverse': true});
		so.modalonly = true;

		so = ss.taboption('field_override', form.Value, 'override_down', _('down'),
			_('In Mbps.'));
		so.datatype = 'uinteger';
		so.depends({type: 'inline', '!reverse': true});
		so.modalonly = true;

		so = ss.taboption('field_override', form.Value, 'override_name_cert_verify', _('Override cert DNSName'),
			_('Used to verify the hostname on the returned certificates.'));
		so.datatype = 'hostname';
		so.depends({type: 'inline', '!reverse': true});
		so.modalonly = true;

		so = ss.taboption('field_override', form.ListValue, 'override_skip_cert_verify', _('Skip cert verify'),
			_('Donot verifying server certificate.') +
			'<br/>' +
			_('This is <strong>DANGEROUS</strong>, your traffic is almost like <strong>PLAIN TEXT</strong>! Use at your own risk!'));
		so.default = '';
		so.value('', _('Keep default'));
		so.value('1', _('Yes'));
		so.value('0', _('No'));
		so.depends({type: 'inline', '!reverse': true});
		so.modalonly = true;

		/* Features are implemented in proxy chain
		so = ss.taboption('field_override', form.Value, 'override_dialer_proxy', _('dialer-proxy'));
		so.readonly = true;
		so.modalonly = true;
		*/

		so = ss.taboption('field_override', widgets.DeviceSelect, 'override_interface_name', _('Bind interface'),
			_('Bind outbound interface.</br>') +
			_('Priority: Proxy Node > Global.'));
		so.multiple = false;
		so.noaliases = true;
		so.depends({type: 'inline', '!reverse': true});
		so.modalonly = true;

		so = ss.taboption('field_override', form.Value, 'override_routing_mark', _('Routing mark (Fwmark)'),
			_('Priority: Proxy Node > Global.'));
		so.datatype = 'uinteger';
		so.depends({type: 'inline', '!reverse': true});
		so.modalonly = true;

		so = ss.taboption('field_override', form.ListValue, 'override_ip_version', _('IP version'));
		so.default = hm.ip_version[0][0];
		hm.ip_version.forEach((res) => {
			so.value.apply(so, res);
		})
		so.depends({type: 'inline', '!reverse': true});
		so.modalonly = true;

		/* Health fields */
		so = ss.taboption('field_health', form.Flag, 'health_enable', _('Enable'));
		so.default = so.disabled;
		so.modalonly = true;

		so = ss.taboption('field_health', form.Value, 'health_url', _('Health check URL'));
		so.default = hm.health_checkurls[0][0];
		hm.health_checkurls.forEach((res) => {
			so.value.apply(so, res);
		})
		so.validate = hm.validateUrl;
		so.retain = true;
		so.modalonly = true;

		so = ss.taboption('field_health', form.Value, 'health_interval', _('Health check interval'),
			_('In seconds. <code>%s</code> will be used if empty.').format('600'));
		so.placeholder = '600';
		so.validate = hm.validateTimeDuration;
		so.modalonly = true;

		so = ss.taboption('field_health', form.Value, 'health_timeout', _('Health check timeout'),
			_('In millisecond. <code>%s</code> will be used if empty.').format('5000'));
		so.datatype = 'uinteger';
		so.placeholder = '5000';
		so.modalonly = true;

		so = ss.taboption('field_health', form.Flag, 'health_lazy', _('Lazy'),
			_('No testing is performed when this provider node is not in use.'));
		so.default = so.enabled;
		so.modalonly = true;

		so = ss.taboption('field_health', form.Value, 'health_expected_status', _('Health check expected status'),
			_('Expected HTTP code. <code>204</code> will be used if empty. ') +
			_('For format see <a target="_blank" href="%s" rel="noreferrer noopener">%s</a>.')
				.format('https://wiki.metacubex.one/config/proxy-groups/#expected-status', _('Expected status')));
		so.placeholder = '200/302/400-503';
		so.modalonly = true;

		/* General fields */
		so = ss.taboption('field_general', form.DynamicList, 'filter', _('Node filter'),
			_('Filter nodes that meet keywords or regexps.'));
		so.placeholder = '(?i)港|hk|hongkong|hong kong';
		so.depends({type: 'inline', '!reverse': true});
		so.modalonly = true;

		so = ss.taboption('field_general', form.DynamicList, 'exclude_filter', _('Node exclude filter'),
			_('Exclude nodes that meet keywords or regexps.'));
		so.default = '重置|到期|过期|剩余|套餐 海外用户|回国'
		so.placeholder = 'xxx';
		so.depends({type: 'inline', '!reverse': true});
		so.modalonly = true;

		so = ss.taboption('field_general', form.DynamicList, 'exclude_type', _('Node exclude type'),
			_('Exclude matched node types.'));
		so.placeholder = 'ss|http';
		so.depends({type: 'inline', '!reverse': true});
		so.modalonly = true;

		so = ss.option(form.DummyValue, '_update');
		so.cfgvalue = function(section_id, set_value) {
			const section_type = this.section.sectiontype;

			// For providers that use private DNS to resolve node domains.
			const command = '.dns | [keys[] | select(. == "proxy-server-nameserver" or . == "proxy-server-nameserver-policy" or . == "nameserver-policy")]';

			this.callback = L.bind(function(command, section_type, section_id) {
				return hm.yamlfile2json(section_type, section_id, command).then((res) => {
					if (res.length > 0) {
						const label = this.map.data.get(this.section.config, section_id, 'label');
						ui.addNotification(null, E('p',
							_('Note: The subscription of provider %s is includes %s.').format(label || section_id, res.map(v => `<code>dns.${v}</code>`).join(', ')) + '</br>' +
							_('Recommended to adjust Client DNS configuration based on actual conditions.')),
						'warning');
					}
				});
			}, this, command);

			return hm.renderResDownload.apply(this, arguments);
		}
		so.editable = true;
		so.modalonly = false;

		so = ss.option(form.DummyValue, '_link');
		so.cfgvalue = hm.renderResLink;
		so.readonly = features.has_luci_app_tinyfilemanager ? false : _('luci-app-tinyfilemanager is not installed, please install it first.');
		so.editable = true;
		so.modalonly = false;
		/* Provider END */

		/* Proxy chain START */
		s.tab('dialer_proxy', _('Proxy chain'));

		/* Proxy chain */
		o = s.taboption('dialer_proxy', form.SectionValue, '_dialer_proxy', hm.GridSection, 'dialer_proxy', null);
		ss = o.subsection;
		ss.addremove = true;
		ss.rowcolors = true;
		ss.sortable = true;
		ss.nodescriptions = true;
		ss.hm_modaltitle = [ _('Proxy chain'), _('Add a proxy chain') ];
		ss.hm_prefmt = hm.glossary[ss.sectiontype].prefmt;
		ss.hm_field  = hm.glossary[ss.sectiontype].field;
		ss.hm_lowcase_only = true;

		so = ss.option(form.Value, 'label', _('Label'));
		so.load = hm.loadDefaultLabel;
		so.validate = hm.validateUniqueValue;
		so.modalonly = true;

		so = ss.option(form.Flag, 'enabled', _('Enable'));
		so.default = so.enabled;
		so.editable = true;

		so = ss.option(form.ListValue, 'type', _('Type'));
		so.value('node', _('Proxy Node'));
		so.value('provider', _('Provider'));
		so.default = 'node';
		so.textvalue = hm.textvalue2Value;

		so = ss.option(CBIBubblesValue, '_value', _('Value'));
		so.modalonly = false;

		so = ss.option(form.ListValue, 'chain_head_sub', _('Destination provider'));
		so.load = function(section_id) {
			return hm.loadChoices.call(this, [
				['', _('-- Please choose --')],
				...hm.loadChoicesGetMap(this.config, 'provider')
			], section_id);
		}
		so.rmempty = false;
		so.depends('type', 'provider');
		so.modalonly = true;

		so = ss.option(form.ListValue, 'chain_head', _('Destination proxy node'));
		so.load = function(section_id) {
			return hm.loadChoices.call(this, [
				['', _('-- Please choose --')],
				...hm.loadChoicesGetMap(this.config, 'node')
			], section_id);
		}
		so.rmempty = false;
		so.validate = function(section_id, value) {
			const chain_tail = this.section.getUIElement(section_id, 'chain_tail').getValue();

			if (value === chain_tail)
				return _('Expecting: %s').format(_('Different chain head/tail'));

			return true;
		}
		so.depends('type', 'node');
		so.modalonly = true;

		so = ss.option(form.ListValue, 'chain_tail_group', _('Transit proxy group'));
		so.load = function(section_id) {
			return hm.loadChoices.call(this, [
				['', _('-- Please choose --')],
				...hm.loadChoicesGetMap(this.config, 'proxy_group')
			], section_id);
		}
		so.rmempty = false;
		so.depends({chain_tail: /.+/, '!reverse': true});
		so.modalonly = true;

		so = ss.option(form.ListValue, 'chain_tail', _('Transit proxy node'));
		so.load = function(section_id) {
			return hm.loadChoices.call(this, [
				['', _('-- Please choose --')],
				...hm.loadChoicesGetMap(this.config, 'node')
			], section_id);
		}
		so.rmempty = false;
		so.validate = function(section_id, value) {
			const chain_head = this.section.getUIElement(section_id, 'chain_head').getValue();

			if (value === chain_head)
				return _('Expecting: %s').format(_('Different chain head/tail'));

			return true;
		}
		so.depends({chain_tail_group: /.+/, '!reverse': true});
		so.modalonly = true;
		/* Proxy chain END */

		return m.render();
	}
});
