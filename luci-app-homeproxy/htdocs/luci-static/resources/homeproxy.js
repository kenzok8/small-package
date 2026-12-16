/*
 * SPDX-License-Identifier: GPL-2.0-only
 *
 * Copyright (C) 2022-2025 ImmortalWrt.org
 */

'use strict';
'require baseclass';
'require form';
'require fs';
'require rpc';
'require uci';
'require ui';

const callServiceList = rpc.declare({
	object: 'service',
	method: 'list',
	params: ['name'],
	expect: { '': {} }
});

const md5Constants = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000));

function declareRPC(method, params = [], options = {}) {
	return rpc.declare({ object: 'luci.homeproxy', method, params, expect: { '': {} }, ...options });
}

const callGetSingBoxFeatures = declareRPC('singbox_get_features');
const callWriteCertificate = declareRPC('certificate_write', ['filename']);

return baseclass.extend({
	declareRPC,

	dns_strategy: {
		'': _('Default'),
		'prefer_ipv4': _('Prefer IPv4'),
		'prefer_ipv6': _('Prefer IPv6'),
		'ipv4_only': _('IPv4 only'),
		'ipv6_only': _('IPv6 only')
	},

	shadowsocks_encrypt_length: {
		/* AEAD */
		'aes-128-gcm': 0,
		'aes-192-gcm': 0,
		'aes-256-gcm': 0,
		'chacha20-ietf-poly1305': 0,
		'xchacha20-ietf-poly1305': 0,
		/* AEAD 2022 */
		'2022-blake3-aes-128-gcm': 16,
		'2022-blake3-aes-256-gcm': 32,
		'2022-blake3-chacha20-poly1305': 32
	},

	shadowsocks_encrypt_methods: [
		/* Stream */
		'none',
		/* AEAD */
		'aes-128-gcm',
		'aes-192-gcm',
		'aes-256-gcm',
		'chacha20-ietf-poly1305',
		'xchacha20-ietf-poly1305',
		/* AEAD 2022 */
		'2022-blake3-aes-128-gcm',
		'2022-blake3-aes-256-gcm',
		'2022-blake3-chacha20-poly1305'
	],

	tls_cipher_suites: [
		'TLS_RSA_WITH_AES_128_CBC_SHA',
		'TLS_RSA_WITH_AES_256_CBC_SHA',
		'TLS_RSA_WITH_AES_128_GCM_SHA256',
		'TLS_RSA_WITH_AES_256_GCM_SHA384',
		'TLS_AES_128_GCM_SHA256',
		'TLS_AES_256_GCM_SHA384',
		'TLS_CHACHA20_POLY1305_SHA256',
		'TLS_ECDHE_ECDSA_WITH_AES_128_CBC_SHA',
		'TLS_ECDHE_ECDSA_WITH_AES_256_CBC_SHA',
		'TLS_ECDHE_RSA_WITH_AES_128_CBC_SHA',
		'TLS_ECDHE_RSA_WITH_AES_256_CBC_SHA',
		'TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256',
		'TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384',
		'TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256',
		'TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384',
		'TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305_SHA256',
		'TLS_ECDHE_RSA_WITH_CHACHA20_POLY1305_SHA256'
	],

	tls_versions: [
		'1.0',
		'1.1',
		'1.2',
		'1.3'
	],

	CBIStaticList: form.DynamicList.extend({
		__name__: 'CBI.StaticList',

		renderWidget: function(/* ... */) {
			let dl = form.DynamicList.prototype.renderWidget.apply(this, arguments);
			dl.querySelector('.add-item ul > li[data-value="-"]')?.remove();
			return dl;
		}
	}),

	getServiceStatus(instance) {
		return L.resolveDefault(callServiceList('homeproxy'), {}).then(res =>
			res?.homeproxy?.instances?.[instance]?.running === true);
	},

	createStatusBar(map, title, version) {
		let status, content;
		const section = map.section(form.TypedSection);
		section.render = () => {
			status = E('p', { id: 'service_status' }, _('Collecting data...'));
			if (content)
				status.innerHTML = content;
			return E('div', { class: 'cbi-section', id: 'status_bar' }, [status]);
		};

		return (running, current) => {
			content = '<em><span style="color:%s"><strong>%s (sing-box v%s) %s</strong></span></em>'.format(
				running ? 'green' : 'red', title, version, running ? _('RUNNING') : _('NOT RUNNING'));
			if (current)
				content += '<div><em><span style="color:#1e90ff"><strong>%h</strong></span></em></div>'.format(current);
			if (status)
				status.innerHTML = content;
		};
	},

	addTLSOptions(section) {
		const addVersion = (name, title, description) => {
			const option = section.option(form.ListValue, name, title, description);
			option.value('', _('Default'));
			for (const version of this.tls_versions)
				option.value(version);
			option.depends('tls', '1');
			option.modalonly = true;
		};
		addVersion('tls_min_version', _('Minimum TLS version'), _('The minimum TLS version that is acceptable.'));
		addVersion('tls_max_version', _('Maximum TLS version'), _('The maximum TLS version that is acceptable.'));

		const suites = section.option(this.CBIStaticList, 'tls_cipher_suites', _('Cipher suites'),
			_('The elliptic curves that will be used in an ECDHE handshake, in preference order. If empty, the default will be used.'));
		for (const cipher of this.tls_cipher_suites)
			suites.value(cipher);
		suites.depends('tls', '1');
		suites.optional = true;
		suites.modalonly = true;
	},

	getSubscriptionGroups(uciconfig) {
		const groups = [], seen = Object.create(null);
		const urls = uci.get(uciconfig, 'subscription', 'subscription_url');
		for (const suburl of (Array.isArray(urls) ? urls : (urls ? [ urls ] : []))) {
			const hash = this.calcStringMD5(suburl.replace(/#.*$/, ''));
			if (seen[hash])
				continue;
			seen[hash] = true;

			let title = suburl;
			try {
				const url = new URL(suburl);
				title = url.hash ? url.hash.slice(1) : url.hostname;
				if (url.hash) {
					try {
						title = decodeURIComponent(title);
					} catch (e) { }
				}
			} catch (e) { }
			groups.push({ hash, title });
		}
		return groups;
	},

	reconcileUrltestNodes(uciconfig) {
		const subscriptionGroups = Object.create(null);
		const available = Object.create(null);
		const orphanedNodes = [];
		let firstNode = null;
		let changed = false, removed = 0, removedNodes = 0;

		for (const group of this.getSubscriptionGroups(uciconfig))
			subscriptionGroups[group.hash] = true;

		uci.sections(uciconfig, 'node', (section) => {
			if (section.grouphash && !subscriptionGroups[section.grouphash]) {
				orphanedNodes.push(section['.name']);
				return;
			}

			available[section['.name']] = true;
			firstNode ??= section['.name'];
		});
		for (const node of orphanedNodes) {
			uci.remove(uciconfig, node);
			changed = true;
			removedNodes++;
		}

		function reconcileList(section, option) {
			const current = uci.get(uciconfig, section, option);
			const normalized = Array.isArray(current) ? current : (current ? [ current ] : []);
			const seen = Object.create(null);
			const filtered = normalized.filter((node) => {
				if (!node || seen[node] || !available[node]) {
					if (node && !seen[node] && !available[node])
						removed++;
					return false;
				}
				seen[node] = true;
				return true;
			});

			if (JSON.stringify(normalized) !== JSON.stringify(filtered)) {
				uci.set(uciconfig, section, option, filtered.length ? filtered : null);
				changed = true;
			}

			return filtered;
		}

		const mainNodes = reconcileList('config', 'main_urltest_nodes');
		uci.sections(uciconfig, 'domain_route', (section) => {
			reconcileList(section['.name'], 'urltest_nodes');
		});
		const mainNode = uci.get(uciconfig, 'config', 'main_node');
		if (mainNode === 'urltest' ? !mainNodes.length : mainNode && mainNode !== 'nil' && !available[mainNode]) {
			uci.set(uciconfig, 'config', 'main_node', firstNode || 'nil');
			changed = true;
		}

		return { changed, removed, removedNodes };
	},

	realityFingerprint(node, with_utls) {
		if (node.tls_reality !== '1')
			return node.tls_utls;
		if (with_utls === false)
			throw new TypeError(_('REALITY requires sing-box uTLS support.'));
		if (['none', 'disable', 'disabled'].includes(node.tls_utls))
			throw new TypeError(_('REALITY requires a uTLS fingerprint.'));
		return node.tls_utls || 'chrome';
	},
	// The UCI backend hashes UTF-8 bytes. Keep the same IDs for non-BMP text.
	calcStringMD5(text) {
		const bytes = new TextEncoder().encode(text.replace(/\r\n/g, '\n'));
		const size = Math.ceil((bytes.length + 9) / 64) * 64;
		const data = new DataView(new ArrayBuffer(size));
		new Uint8Array(data.buffer).set(bytes);
		data.setUint8(bytes.length, 0x80);
		data.setUint32(size - 8, bytes.length * 8, true);
		data.setUint32(size - 4, bytes.length >>> 29, true);

		const state = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476];
		const shifts = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
		for (let offset = 0; offset < size; offset += 64) {
			let [a, b, c, d] = state;
			for (let i = 0; i < 64; i++) {
				let f, word;
				switch (i >> 4) {
				case 0: f = (b & c) | (~b & d); word = i; break;
				case 1: f = (d & b) | (~d & c); word = 5 * i + 1; break;
				case 2: f = b ^ c ^ d; word = 3 * i + 5; break;
				case 3: f = c ^ (b | ~d); word = 7 * i; break;
				}
				const shift = shifts[(i >> 4) * 4 + (i & 3)];
				const sum = a + f + md5Constants[i] + data.getUint32(offset + (word & 15) * 4, true);
				const rotated = (sum << shift) | (sum >>> (32 - shift));
				a = d;
				d = c;
				c = b;
				b = (b + rotated) | 0;
			}
			state[0] = (state[0] + a) | 0;
			state[1] = (state[1] + b) | 0;
			state[2] = (state[2] + c) | 0;
			state[3] = (state[3] + d) | 0;
		}
		state.forEach((word, i) => data.setUint32(i * 4, word, true));
		return Array.from(new Uint8Array(data.buffer, 0, 16), byte => byte.toString(16).padStart(2, '0')).join('');
	},

	decodeBase64Str(str) {
		if (!str)
			return null;

		/* Thanks to luci-app-ssr-plus */
		str = str.replace(/-/g, '+').replace(/_/g, '/');
		let padding = (4 - str.length % 4) % 4;
		if (padding)
			str = str + Array(padding + 1).join('=');

		return decodeURIComponent(Array.prototype.map.call(atob(str), (c) =>
			'%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2)
		).join(''));
	},

	getBuiltinFeatures() {
		return L.resolveDefault(callGetSingBoxFeatures(), {});
	},

	generateRand(type, length) {
		let byteArr;
		if (['base64', 'hex'].includes(type))
			byteArr = crypto.getRandomValues(new Uint8Array(length));
		switch (type) {
			case 'base64':
				/* Thanks to https://stackoverflow.com/questions/9267899 */
				return btoa(String.fromCharCode.apply(null, byteArr));
			case 'hex':
				return Array.from(byteArr, (byte) =>
					(byte & 255).toString(16).padStart(2, '0')
				).join('');
			case 'uuid':
				/* Thanks to https://stackoverflow.com/a/2117523 */
				return ([1e7]+-1e3+-4e3+-8e3+-1e11).replace(/[018]/g, (c) =>
					(c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16)
				);
			default:
				return null;
		};
	},

	loadDefaultLabel(uciconfig, ucisection) {
		let label = uci.get(uciconfig, ucisection, 'label');
		if (label) {
			return label;
		} else {
			uci.set(uciconfig, ucisection, 'label', ucisection);
			return ucisection;
		}
	},

	loadModalTitle(title, addtitle, uciconfig, ucisection) {
		let label = uci.get(uciconfig, ucisection, 'label');
		return label ? title + ' » ' + label : addtitle;
	},

	renderSectionAdd(section, extra_class) {
		let el = form.GridSection.prototype.renderSectionAdd.apply(section, [ extra_class ]),
			nameEl = el.querySelector('.cbi-section-create-name');
		ui.addValidator(nameEl, 'uciname', true, (v) => {
			let button = el.querySelector('.cbi-section-create > .cbi-button-add');
			let uciconfig = section.uciconfig || section.map.config;

			if (!v) {
				button.disabled = true;
				return true;
			} else if (uci.get(uciconfig, v)) {
				button.disabled = true;
				return _('Expecting: %s').format(_('unique UCI identifier'));
			} else {
				button.disabled = null;
				return true;
			}
		}, 'blur', 'keyup');

		return el;
	},

	uploadCertificate(type, filename, ev) {
		return ui.uploadFile('/tmp/homeproxy_certificate.tmp', ev.target)
		.then(L.bind((_btn, res) => {
			return L.resolveDefault(callWriteCertificate(filename), {}).then((ret) => {
				if (ret.result === true)
					ui.addNotification(null, E('p', _('Your %s was successfully uploaded. Size: %sB.').format(type, res.size)));
				else
					ui.addNotification(null, E('p', _('Failed to upload %s, error: %s.').format(type, ret.error)));
			});
		}, this, ev.target))
		.catch((e) => { ui.addNotification(null, E('p', e.message)) });
	},

	validateBase64Key(length, section_id, value) {
		/* Thanks to luci-proto-wireguard */
		if (section_id && value)
			if (value.length !== length || !value.match(/^(?:[A-Za-z0-9+\/]{4})*(?:[A-Za-z0-9+\/]{2}==|[A-Za-z0-9+\/]{3}=)?$/) || value[length-1] !== '=')
				return _('Expecting: %s').format(_('valid base64 key with %d characters').format(length));

		return true;
	},

	validateCertificatePath(section_id, value) {
		if (section_id && value)
			if (!value.match(/^(\/etc\/homeproxy\/certs\/|\/etc\/acme\/|\/etc\/ssl\/).+$/))
				return _('Expecting: %s').format(_('/etc/homeproxy/certs/..., /etc/acme/..., /etc/ssl/...'));

		return true;
	},

	validatePortRange(section_id, value) {
		if (section_id && value) {
			value = value.match(/^(\d+)?\:(\d+)?$/);
			if (value && (value[1] || value[2])) {
				if (!value[1])
					value[1] = 0;
				else if (!value[2])
					value[2] = 65535;

				if (Number(value[1]) <= Number(value[2]) && Number(value[2]) <= 65535)
					return true;
			}

			return _('Expecting: %s').format( _('valid port range (port1:port2)'));
		}

		return true;
	},

	validateUniqueValue(uciconfig, ucisection, ucioption, section_id, value) {
		if (section_id) {
			if (!value)
				return _('Expecting: %s').format(_('non-empty value'));
			if (ucioption === 'node' && value === 'urltest')
				return true;
			if (ucisection === 'node' && ucioption === 'label' &&
			    ['direct-out', 'main-out'].includes(value))
				return _('Expecting: %s').format(_('unique value'));

			let duplicate = false;
			uci.sections(uciconfig, ucisection, (res) => {
				if (res['.name'] !== section_id)
					if (res[ucioption] === value)
						duplicate = true
			});
			if (duplicate)
				return _('Expecting: %s').format(_('unique value'));
		}

		return true;
	},

	validateUUID(section_id, value) {
		if (section_id) {
			if (!value)
				return _('Expecting: %s').format(_('non-empty value'));
			else if (value.match('^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$') === null)
				return _('Expecting: %s').format(_('valid UUID'));
		}

		return true;
	}
});
