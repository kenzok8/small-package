#!/usr/bin/ucode
/*
 * SPDX-License-Identifier: GPL-2.0-only
 *
 * Copyright (C) 2023 ImmortalWrt.org
 */

'use strict';

import { md5 } from 'digest';
import { mkdtemp, open, popen, rmdir, unlink, writefile } from 'fs';
import { connect } from 'ubus';
import { cursor } from 'uci';

import { urldecode, urlencode } from 'luci.http';

import {
	fetchSubscription, decodeBase64Str, getTime, isBinary, isEmpty, normalizeCertificateSHA256, parseECHConfig, parseURL,
	realityFingerprint, shellQuote,
	reconcileUrltestNodes, reserveUniqueLabel, synchronizeNodeLabels,
	validation, HP_DIR, RUN_DIR
} from 'homeproxy';

/* UCI config start */
const uci = cursor();

const uciconfig = 'homeproxy';
uci.load(uciconfig);

const uciinfra = 'infra',
      ucinode = 'node',
      ucisubscription = 'subscription';

const allow_insecure = uci.get(uciconfig, ucisubscription, 'allow_insecure') || '0',
      filter_mode = uci.get(uciconfig, ucisubscription, 'filter_nodes') || 'disabled',
      filter_keywords = uci.get(uciconfig, ucisubscription, 'filter_keywords') || [],
      packet_encoding = uci.get(uciconfig, ucisubscription, 'packet_encoding') || 'xudp',
      subscription_urls = uci.get(uciconfig, ucisubscription, 'subscription_url') || [],
      user_agent = uci.get(uciconfig, ucisubscription, 'user_agent'),
      via_proxy = uci.get(uciconfig, ucisubscription, 'update_via_proxy') || '0';
const mixed_port = int(uci.get(uciconfig, uciinfra, 'mixed_port')) || 5330;
const update_proxy = (via_proxy === '1') ? `http://127.0.0.1:${mixed_port}` : null;
const service_running = system('/etc/init.d/homeproxy running >/dev/null 2>&1') === 0;

/* UCI config end */

/* Common var start */
const node_cache = {},
      node_config_cache = {},
      node_result = [],
      reconcile_group = {};

const ubus = connect();
const sing_features = ubus.call('luci.homeproxy', 'singbox_get_features', {}) || {};
/* Common var end */

/* Log */
system(`mkdir -p ${RUN_DIR}`);
const node_log = open(RUN_DIR + '/subscription-nodes.log', 'w', 0600);
const node_log_limit = 256 * 1024;
let node_log_size = 0, node_log_truncated = false;

function log_node_detail(line) {
	if (!node_log || node_log_truncated)
		return;
	line = replace(line, /[[:cntrl:]]/g, ' ') + '\n';
	try {
		if (node_log_size + length(line) > node_log_limit - 50) {
			node_log.write('Node information truncated at 256 KiB.\n');
			node_log_truncated = true;
			return;
		}
		if (node_log.write(line) !== length(line))
			node_log_truncated = true;
		node_log_size += length(line);
	} catch (e) {
		node_log_truncated = true;
	}
}

function subscription_origin(url) {
	const parts = match(url, /^(https?):\/\/([^\/?#[:space:]@]*@)?(\[[0-9a-f:.]+\]|[a-z0-9._-]+)(:[0-9]{1,5})?([\/?#]|$)/i);
	return parts ? lc(parts[1]) + '://' + parts[3] + (parts[4] || '') + '/' : '(unknown origin)';
}

function describe_node(node) {
	const label = substr(node.label || '(unnamed node)', 0, 160);
	const address = index(node.address || '', ':') >= 0 ? '[' + node.address + ']' : node.address;
	return label + (address ? sprintf(' [%s %s:%s]', node.type, address, node.port) : '');
}

function log(...args) {
	const logfile = open(`${RUN_DIR}/homeproxy.log`, 'a');
	if (!logfile)
		return;

	try {
		logfile.write(`${getTime()} [SUBSCRIBE] ${join(' ', args)}\n`);
	} catch (e) {
		/* Logging must not abort subscription processing. */
	}
	logfile.close();
}

function log_error(prefix, error) {
	const error_type = error?.type || 'Error';
	const error_message = replace(error?.message || 'unknown error', /[[:cntrl:]]/g, ' ');

	log(sprintf('%s: %s: %s', prefix, error_type, substr(error_message, 0, 160)));
}

let node_rejections = {}, node_rejection;
function reject_node(reason) {
	node_rejections[reason] = (node_rejections[reason] || 0) + 1;
	node_rejection = reason;
	return null;
}

/* String helper start */
const invalid_filter_patterns = {};

function filter_check(name) {
	if (isEmpty(name) || filter_mode === 'disabled' || isEmpty(filter_keywords))
		return false;

	let ret = false;
	for (let i in filter_keywords) {
		let pattern;
		try {
			pattern = regexp(i);
		} catch (e) {
			if (!invalid_filter_patterns[i]) {
				invalid_filter_patterns[i] = true;
				log('Ignoring an invalid subscription filter expression.');
			}
			continue;
		}
		if (match(name, pattern))
			ret = true;
	}
	if (filter_mode === 'whitelist')
		ret = !ret;

	return ret;
}
/* String helper end */

function has_value(value) {
	return value !== null && value !== '' && value !== 'nil';
}

function to_string(value) {
	return has_value(value) ? sprintf('%s', value) : null;
}

function bool_to_uci(value) {
	if (value === true)
		return '1';
	if (value === false)
		return '0';
	return null;
}

function parse_vmess_insecure(...values) {
	for (let value in values) {
		if (type(value) === 'string')
			value = lc(trim(value));
		if (value in [true, 1, 1.0, '1', 'true', 'yes'])
			return '1';
		if (value in [false, 0, 0.0, '0', 'false', 'no'])
			return '0';
	}
	return '0';
}

function values_equal(left, right) {
	if (!has_value(left) && !has_value(right))
		return true;
	return sprintf('%J', left) === sprintf('%J', right);
}

function normalize_list(value) {
	if (!has_value(value))
		return null;
	if (type(value) === 'array')
		return value;
	return [to_string(value)];
}

function normalize_alpn(value) {
	if (!has_value(value))
		return null;
	if (type(value) === 'array')
		return value;
	if (type(value) === 'string') {
		let items = map(split(value, ','), (v) => trim(v));
		items = filter(items, (v) => length(v));
		return length(items) ? items : null;
	}
	return [to_string(value)];
}

function normalize_host_list(value) {
	if (!has_value(value))
		return null;
	if (type(value) === 'array')
		return value;
	return split(to_string(value), ',');
}

function normalize_first(value) {
	if (!has_value(value))
		return null;
	if (type(value) === 'array')
		return length(value) ? value[0] : null;
	return to_string(value);
}

function normalize_hysteria_hopping_port(mport) {
	if (!has_value(mport))
		return null;

	let ports = [];
	for (let p in split(to_string(mport), ',')) {
		p = trim(p);
		if (!p)
			continue;
		if (match(p, /^\d+$/))
			p = p + ':' + p;
		else
			p = replace(p, '-', ':');
		push(ports, p);
	}

	return length(ports) ? ports : null;
}

function normalize_mihomo_ports(ports) {
	if (!has_value(ports))
		return null;

	if (type(ports) === 'array')
		return map(ports, (p) => {
			const v = to_string(p);
			if (match(v, /^\d+$/))
				return v + ':' + v;
			return replace(v, '-', ':');
		});

	return normalize_hysteria_hopping_port(to_string(ports));
}

function parse_mihomo_speed(value) {
	if (!has_value(value))
		return null;

	const str = to_string(value);
	const match_val = match(str, /[0-9]+(\.[0-9]+)?/);
	if (!match_val)
		return null;

	const num_str = type(match_val) === 'array' ? match_val[0] : match_val;
	if (!num_str)
		return null;

	const num = int(num_str);
	if (num === null || num != num)
		return null;

	return to_string(num);
}

function get_header_host(headers) {
	if (type(headers) !== 'object')
		return null;

	return headers.Host || headers.host || headers['HOST'];
}

function apply_transport_opts(config, proxy) {
	const network = proxy.network;
	if (!has_value(network) || network === 'tcp')
		return;

	let ws_opts = proxy['ws-opts'] || {};
	let grpc_opts = proxy['grpc-opts'] || {};
	let http_opts = proxy['http-opts'] || proxy['h2-opts'] || {};
	let httpupgrade_opts = proxy['http-upgrade-opts'] || {};

	switch (network) {
	case 'ws':
		config.transport = 'ws';
		config.ws_path = ws_opts.path ? to_string(ws_opts.path) : null;
		config.ws_host = get_header_host(ws_opts.headers);
		config.websocket_early_data = ws_opts['early-data'] ? to_string(ws_opts['early-data']) : null;
		config.websocket_early_data_header = ws_opts['early-data-header-name'] ?
			to_string(ws_opts['early-data-header-name']) : null;
		break;
	case 'grpc':
		config.transport = 'grpc';
		config.grpc_servicename = to_string(grpc_opts['grpc-service-name'] || grpc_opts['service-name']);
		break;
	case 'http':
	case 'h2':
		config.transport = 'http';
		config.http_path = normalize_first(http_opts.path);
		config.http_host = normalize_host_list(get_header_host(http_opts.headers) || http_opts.host);
		break;
	case 'httpupgrade':
		config.transport = 'httpupgrade';
		config.httpupgrade_host = get_header_host(httpupgrade_opts.headers) || httpupgrade_opts.host;
		config.http_path = normalize_first(httpupgrade_opts.path);
		break;
	default:
		config.transport = network;
	}
}

function has_required_hysteria_bandwidth(config) {
	if (config?.type !== 'hysteria' ||
	    (has_value(config.hysteria_up_mbps) && has_value(config.hysteria_down_mbps)))
		return true;

	reject_node('missing Hysteria bandwidth');
	return false;
}

function parse_mihomo_proxy(proxy) {
	if (type(proxy) !== 'object')
		return null;

	let config;
	const tls_sni = proxy.servername || proxy.sni;
	const tls_fingerprint = proxy['client-fingerprint'] || proxy.fingerprint;
	const tls_insecure = (proxy['skip-cert-verify'] === true || proxy.insecure === '1' || proxy.allowInsecure === true || proxy.allowInsecure === '1') ? '1'
		: (proxy['skip-cert-verify'] === false || proxy.insecure === '0' || proxy.allowInsecure === false || proxy.allowInsecure === '0') ? '0'
		: null;

	switch (proxy.type) {
	case 'anytls': {
		let anytls_fp = proxy['client-fingerprint'];
		if (anytls_fp === null)
			anytls_fp = proxy.fingerprint;
		anytls_fp = to_string(anytls_fp);
		if (anytls_fp === 'none' || anytls_fp === 'disable' || anytls_fp === 'disabled')
			anytls_fp = null;
		else if (!has_value(anytls_fp))
			anytls_fp = 'chrome';
		config = {
			label: proxy.name,
			type: 'anytls',
			address: proxy.server,
			port: to_string(proxy.port),
			password: proxy.password,
			tls: '1',
			tls_sni: tls_sni || proxy.peer,
			tls_alpn: normalize_alpn(proxy.alpn),
			tls_insecure,
			tls_utls: sing_features.with_utls ? anytls_fp : null,
			anytls_idle_session_check_interval: to_string(proxy['idle-session-check-interval']),
			anytls_idle_session_timeout: to_string(proxy['idle-session-timeout']),
			anytls_min_idle_session: to_string(proxy['min-idle-session']),
			tcp_fast_open: (proxy.tfo === true) ? '1' : null
		};
		break;
	}
	case 'vmess': {
		const tls = proxy.tls === true;
		config = {
			label: proxy.name,
			type: 'vmess',
			address: proxy.server,
			port: to_string(proxy.port),
			uuid: proxy.uuid,
			vmess_alterid: has_value(proxy.alterId) ? to_string(proxy.alterId) : null,
			vmess_encrypt: proxy.cipher,
			packet_encoding: proxy['packet-encoding'],
			tls: tls ? '1' : '0',
			tls_sni,
			tls_alpn: normalize_alpn(proxy.alpn),
			tls_insecure: tls ? parse_vmess_insecure(proxy['skip-cert-verify'],
				proxy.insecure, proxy.allowInsecure) : '0',
			tls_utls: sing_features.with_utls ? tls_fingerprint : null,
			tcp_fast_open: (proxy.tfo === true) ? '1' : null
		};
		apply_transport_opts(config, proxy);
		break;
	}
	case 'hysteria2':
		if (!sing_features.with_quic) {
			return reject_node('requires QUIC support');
		}
		config = {
			label: proxy.name,
			type: 'hysteria2',
			address: proxy.server,
			port: to_string(proxy.port),
			password: proxy.password,
			hysteria_hopping_port: normalize_mihomo_ports(proxy.ports),
			hysteria_down_mbps: parse_mihomo_speed(proxy.down),
			hysteria_up_mbps: parse_mihomo_speed(proxy.up),
			hysteria_obfs_type: proxy.obfs,
			hysteria_obfs_password: proxy['obfs-password'],
			tls: '1',
			tls_sni,
			tls_alpn: normalize_alpn(proxy.alpn),
			tls_insecure,
			tcp_fast_open: (proxy.tfo === true) ? '1' : null
		};
		break;
	case 'hysteria':
		if (!sing_features.with_quic) {
			return reject_node('requires QUIC support');
		}
		config = {
			label: proxy.name,
			type: 'hysteria',
			address: proxy.server,
			port: to_string(proxy.port),
			hysteria_hopping_port: normalize_mihomo_ports(proxy.ports),
			hysteria_auth_type: proxy['auth-str'] ? 'string' : (proxy.auth ? 'base64' : null),
			hysteria_auth_payload: proxy['auth-str'] || proxy.auth,
			hysteria_obfs_password: proxy.obfs,
			hysteria_down_mbps: parse_mihomo_speed(proxy.down),
			hysteria_up_mbps: parse_mihomo_speed(proxy.up),
			tls: '1',
			tls_sni,
			tls_alpn: normalize_alpn(proxy.alpn),
			tls_insecure,
			tcp_fast_open: (proxy.tfo === true) ? '1' : null
		};
		break;
	case 'vless':
		config = {
			label: proxy.name,
			type: 'vless',
			address: proxy.server,
			port: to_string(proxy.port),
			uuid: proxy.uuid,
			vless_flow: proxy.flow,
			packet_encoding: proxy['packet-encoding'],
			tls: (proxy.tls === true || proxy['reality-opts']) ? '1' : '0',
			tls_sni,
			tls_alpn: normalize_alpn(proxy.alpn),
			tls_insecure,
			tls_utls: sing_features.with_utls ? tls_fingerprint : null,
			tls_reality: proxy['reality-opts'] ? '1' : '0',
			tls_reality_public_key: proxy['reality-opts'] ? proxy['reality-opts']['public-key'] : null,
			tls_reality_short_id: proxy['reality-opts'] ? proxy['reality-opts']['short-id'] : null,
			tcp_fast_open: (proxy.tfo === true) ? '1' : null
		};
		apply_transport_opts(config, proxy);
		break;
	case 'trojan':
		config = {
			label: proxy.name,
			type: 'trojan',
			address: proxy.server,
			port: to_string(proxy.port),
			password: proxy.password,
			tls: (proxy.tls === false) ? '0' : '1',
			tls_sni,
			tls_alpn: normalize_alpn(proxy.alpn),
			tls_insecure,
			tls_utls: sing_features.with_utls ? tls_fingerprint : null,
			tcp_fast_open: (proxy.tfo === true) ? '1' : null
		};
		apply_transport_opts(config, proxy);
		break;
	case 'ss': {
		let ss_plugin = proxy.plugin;
		if (ss_plugin === 'simple-obfs')
			ss_plugin = 'obfs-local';
		config = {
			label: proxy.name,
			type: 'shadowsocks',
			address: proxy.server,
			port: to_string(proxy.port),
			shadowsocks_encrypt_method: proxy.cipher,
			password: proxy.password,
			shadowsocks_plugin: ss_plugin,
			shadowsocks_plugin_opts: proxy['plugin-opts'],
			udp_over_tcp: bool_to_uci(proxy['udp-over-tcp']),
			udp_over_tcp_version: to_string(proxy['udp-over-tcp-version']),
			tcp_fast_open: (proxy.tfo === true) ? '1' : null
		};
		break;
	}
	case 'ssr':
		return reject_node('unsupported SSR node');
	case 'socks5':
	case 'socks':
	case 'socks4':
	case 'socks4a':
		config = {
			label: proxy.name,
			type: 'socks',
			address: proxy.server,
			port: to_string(proxy.port),
			username: proxy.username,
			password: proxy.password,
			socks_version: (proxy.type === 'socks4a') ? '4a' : ((proxy.type === 'socks4') ? '4' : '5'),
			tls: (proxy.tls === true) ? '1' : '0',
			tls_sni,
			tls_insecure,
			tls_utls: sing_features.with_utls ? tls_fingerprint : null,
			tcp_fast_open: (proxy.tfo === true) ? '1' : null
		};
		break;
	case 'http':
		config = {
			label: proxy.name,
			type: 'http',
			address: proxy.server,
			port: to_string(proxy.port),
			username: proxy.username,
			password: proxy.password,
			tls: (proxy.tls === true) ? '1' : '0',
			tls_sni,
			tls_insecure,
			tls_utls: sing_features.with_utls ? tls_fingerprint : null,
			tcp_fast_open: (proxy.tfo === true) ? '1' : null
		};
		break;
	case 'tuic': {
		if (!sing_features.with_quic) {
			return reject_node('requires QUIC support');
		}
		let tuic_heartbeat = proxy['heartbeat-interval'];
		if (has_value(tuic_heartbeat)) {
			tuic_heartbeat = int(tuic_heartbeat);
			if (tuic_heartbeat >= 1000)
				tuic_heartbeat = int(tuic_heartbeat / 1000);
		}
		config = {
			label: proxy.name,
			type: 'tuic',
			address: proxy.server,
			port: to_string(proxy.port),
			uuid: proxy.uuid,
			password: proxy.password || proxy.token,
			tuic_congestion_control: proxy['congestion-controller'],
			tuic_udp_relay_mode: proxy['udp-relay-mode'],
			tuic_udp_over_stream: bool_to_uci(proxy['udp-over-stream']),
			tuic_enable_zero_rtt: bool_to_uci(proxy['zero-rtt-handshake']),
			tuic_heartbeat: has_value(tuic_heartbeat) ? to_string(tuic_heartbeat) : null,
			tls: '1',
			tls_sni: proxy['disable-sni'] ? null : tls_sni,
			tls_alpn: normalize_alpn(proxy.alpn),
			tls_insecure,
			tcp_fast_open: (proxy.tfo === true) ? '1' : null
		};
		break;
	}
	case 'ssh':
		config = {
			label: proxy.name,
			type: 'ssh',
			address: proxy.server,
			port: to_string(proxy.port),
			username: proxy.username,
			password: proxy.password,
			ssh_client_version: proxy['client-version'],
			ssh_host_key: normalize_list(proxy['host-key']),
			ssh_host_key_algo: normalize_list(proxy['host-key-algorithms']),
			ssh_priv_key: normalize_list(proxy['private-key']),
			ssh_priv_key_pp: proxy['private-key-passphrase'],
			tcp_fast_open: (proxy.tfo === true) ? '1' : null
		};
		break;
	case 'wireguard': {
		let wg_addresses = [];
		if (has_value(proxy.ip))
			push(wg_addresses, to_string(proxy.ip));
		if (has_value(proxy.ipv6))
			push(wg_addresses, to_string(proxy.ipv6));
		config = {
			label: proxy.name,
			type: 'wireguard',
			address: proxy.server,
			port: to_string(proxy.port),
			wireguard_local_address: length(wg_addresses) ? wg_addresses : null,
			wireguard_private_key: proxy['private-key'],
			wireguard_peer_public_key: proxy['public-key'],
			wireguard_pre_shared_key: proxy['pre-shared-key'],
			wireguard_reserved: normalize_list(proxy.reserved),
			wireguard_mtu: to_string(proxy.mtu),
			wireguard_persistent_keepalive_interval: to_string(proxy['persistent-keepalive'] || proxy['persistent-keepalive-interval'] || proxy.keepalive)
		};
		break;
	}
	default:
		return null;
	}

	return config;
}

function parse_uri(uri) {
	let config, url, params;

	if (type(uri) === 'object') {
		if (uri.nodetype === 'mihomo') {
			config = parse_mihomo_proxy(uri);
		} else if (uri.nodetype === 'sip008') {
			/* https://shadowsocks.org/guide/sip008.html */
			config = {
				label: uri.remarks,
				type: 'shadowsocks',
				address: uri.server,
				port: to_string(uri.server_port),
				shadowsocks_encrypt_method: uri.method,
				password: uri.password,
				shadowsocks_plugin: uri.plugin,
				shadowsocks_plugin_opts: uri.plugin_opts
			};
		}
	} else if (type(uri) === 'string') {
		uri = split(trim(uri), '://');

		switch (uri[0]) {
	case 'anytls':
		/* https://github.com/anytls/anytls-go/blob/v0.0.8/docs/uri_scheme.md */
		url = parseURL('http://' + uri[1]) || {};
		params = url.searchParams || {};
		let anytls_fp = params.fp || params.fingerprint;
		if (anytls_fp === 'none' || anytls_fp === 'disable' || anytls_fp === 'disabled')
			anytls_fp = null;
		else if (!has_value(anytls_fp))
			anytls_fp = 'chrome';

		config = {
			label: url.hash ? urldecode(url.hash) : null,
			type: 'anytls',
			address: url.hostname,
			port: url.port,
			password: urldecode(url.username),
			tls: '1',
			tls_insecure: (params.insecure === '1' || params.allowInsecure === '1') ? '1' : '0',
			tls_sni: params.sni,
			tls_utls: sing_features.with_utls ? anytls_fp : null
		};

		break;
		case 'http':
		case 'https':
			url = parseURL('http://' + uri[1]) || {};

			config = {
				label: url.hash ? urldecode(url.hash) : null,
				type: 'http',
				address: url.hostname,
				port: url.port,
				username: url.username ? urldecode(url.username) : null,
				password: url.password ? urldecode(url.password) : null,
				tls: (uri[0] === 'https') ? '1' : '0'
			};

			break;
		case 'hysteria':
			/* https://github.com/HyNetwork/hysteria/wiki/URI-Scheme */
			url = parseURL('http://' + uri[1]) || {};
			params = url.searchParams || {};

			if (!sing_features.with_quic)
				return reject_node('requires QUIC support');
			if (params.protocol && params.protocol !== 'udp')
				return reject_node('unsupported Hysteria transport');

			config = {
				label: url.hash ? urldecode(url.hash) : null,
				type: 'hysteria',
				address: url.hostname,
				port: url.port,
				hysteria_hopping_port: normalize_hysteria_hopping_port(params.mport),
				hysteria_auth_type: params.auth ? 'string' : null,
				hysteria_auth_payload: params.auth,
				hysteria_obfs_password: params.obfsParam,
				hysteria_down_mbps: params.downmbps,
				hysteria_up_mbps: params.upmbps,
				tls: '1',
				tls_insecure: (params.insecure === '1' || params.allowInsecure === '1') ? '1' : '0',
				tls_sni: params.peer,
				tls_alpn: params.alpn
			};

			break;
		case 'hysteria2':
		case 'hy2':
			/* https://v2.hysteria.network/docs/developers/URI-Scheme/ */
			url = parseURL('http://' + uri[1]) || {};
			params = url.searchParams || {};

			if (!sing_features.with_quic)
				return reject_node('requires QUIC support');

			config = {
				label: url.hash ? urldecode(url.hash) : null,
				type: 'hysteria2',
				address: url.hostname,
				port: url.port,
				password: url.username ? (
					urldecode(url.username + (url.password ? (':' + url.password) : ''))
				) : null,
				hysteria_hopping_port: normalize_hysteria_hopping_port(params.mport),
				hysteria_obfs_type: params.obfs,
				hysteria_obfs_password: params['obfs-password'],
				tls: '1',
				tls_insecure: (params.insecure === '1' || params.allowInsecure === '1') ? '1' : '0',
				tls_sni: params.sni,
				tls_cert_sha256: normalizeCertificateSHA256(params.pinSHA256)
			};

			break;
		case 'socks':
		case 'socks4':
		case 'socks4a':
		case 'socks5':
		case 'socks5h':
			url = parseURL('http://' + uri[1]) || {};

			config = {
				label: url.hash ? urldecode(url.hash) : null,
				type: 'socks',
				address: url.hostname,
				port: url.port,
				username: url.username ? urldecode(url.username) : null,
				password: url.password ? urldecode(url.password) : null,
				socks_version: (match(uri[0], /4/)) ? '4' : '5'
			};

			break;
		case 'ss':
			/* SIP002 format https://shadowsocks.org/doc/sip002.html */
			url = parseURL('http://' + uri[1]) || {};

			let ss_userinfo = {};
			if (url.username && url.password)
				/* User info encoded with URIComponent */
				ss_userinfo = [url.username, urldecode(url.password)];
			else if (url.username)
				/* User info encoded with base64 */
				ss_userinfo = split(decodeBase64Str(urldecode(url.username)), ':', 2);

			let ss_plugin, ss_plugin_opts;
			if (url.search && url.searchParams.plugin) {
				const ss_plugin_info = split(url.searchParams.plugin, ';', 2);
				ss_plugin = ss_plugin_info[0];
				if (ss_plugin === 'simple-obfs')
					/* Fix non-standard plugin name */
					ss_plugin = 'obfs-local';
				ss_plugin_opts = ss_plugin_info[1];
			}

			config = {
				label: url.hash ? urldecode(url.hash) : null,
				type: 'shadowsocks',
				address: url.hostname,
				port: url.port,
				shadowsocks_encrypt_method: ss_userinfo[0],
				password: ss_userinfo[1],
				shadowsocks_plugin: ss_plugin,
				shadowsocks_plugin_opts: ss_plugin_opts
			};

			break;
		case 'trojan':
			/* https://p4gefau1t.github.io/trojan-go/developer/url/ */
			url = parseURL('http://' + uri[1]) || {};
			params = url.searchParams || {};

			config = {
				label: url.hash ? urldecode(url.hash) : null,
				type: 'trojan',
				address: url.hostname,
				port: url.port,
				password: urldecode(url.username),
				transport: (params.type !== 'tcp') ? params.type : null,
				tls: '1',
				tls_insecure: (params.insecure === '1' || params.allowInsecure === '1') ? '1' : '0',
				tls_sni: params.sni,
				tls_alpn: params.alpn ? split(params.alpn, ',') : null,
				tls_utls: sing_features.with_utls ? params.fp : null,
				...parseECHConfig(params.ech)
			};
			switch(params.type) {
			case 'grpc':
				config.grpc_servicename = params.serviceName;
				break;
			case 'http':
				config.http_host = params.host ? split(urldecode(params.host), ',') : null;
				config.http_path = params.path ? urldecode(params.path) : null;
				break;
			case 'httpupgrade':
				config.httpupgrade_host = params.host ? urldecode(params.host) : null;
				config.http_path = params.path ? urldecode(params.path) : null;
				break;
			case 'ws':
				config.ws_host = params.host ? urldecode(params.host) : null;
				config.ws_path = params.path ? urldecode(params.path) : null;
				if (config.ws_path && match(config.ws_path, /\?ed=/)) {
					config.websocket_early_data_header = 'Sec-WebSocket-Protocol';
					config.websocket_early_data = split(config.ws_path, '?ed=')[1];
					config.ws_path = split(config.ws_path, '?ed=')[0];
				}
				break;
			}

			break;
		case 'tuic':
			/* https://github.com/daeuniverse/dae/discussions/182 */
			url = parseURL('http://' + uri[1]) || {};
			params = url.searchParams || {};

			if (!sing_features.with_quic)
				return reject_node('requires QUIC support');

			config = {
				label: url.hash ? urldecode(url.hash) : null,
				type: 'tuic',
				address: url.hostname,
				port: url.port,
				uuid: url.username,
				password: url.password ? urldecode(url.password) : null,
				tuic_congestion_control: params.congestion_control,
				tuic_udp_relay_mode: params.udp_relay_mode,
				tls: '1',
				tls_insecure: (params.insecure === '1' || params.allowInsecure === '1') ? '1' : '0',
				tls_sni: params.sni,
				tls_alpn: params.alpn ? split(urldecode(params.alpn), ',') : null,
			};

			break;
		case 'vless':
			/* https://github.com/XTLS/Xray-core/discussions/716 */
			url = parseURL('http://' + uri[1]) || {};
			params = url.searchParams || {};

			/* Unsupported protocol */
			if (params.type === 'kcp')
				return reject_node('unsupported VLESS transport');
			if (params.type === 'quic' && ((params.quicSecurity && params.quicSecurity !== 'none') || !sing_features.with_quic))
				return reject_node(sing_features.with_quic ? 'unsupported VLESS transport' : 'requires QUIC support');

			config = {
				label: url.hash ? urldecode(url.hash) : null,
				type: 'vless',
				address: url.hostname,
				port: url.port,
				uuid: url.username,
				transport: (params.type !== 'tcp') ? params.type : null,
				tls: (params.security in ['tls', 'xtls', 'reality']) ? '1' : '0',
				tls_insecure: (params.insecure === '1' || params.allowInsecure === '1') ? '1' : '0',
				tls_sni: params.sni,
				tls_alpn: params.alpn ? split(urldecode(params.alpn), ',') : null,
				tls_reality: (params.security === 'reality') ? '1' : '0',
				tls_reality_public_key: params.pbk ? urldecode(params.pbk) : null,
				tls_reality_short_id: params.sid,
				tls_utls: sing_features.with_utls ? params.fp : null,
				vless_flow: (params.security in ['tls', 'reality']) ? params.flow : null,
				...parseECHConfig(params.ech)
			};
			switch(params.type) {
			case 'grpc':
				config.grpc_servicename = params.serviceName;
				break;
			case 'http':
			case 'tcp':
				if (params.type === 'http' || params.headerType === 'http') {
					config.transport = 'http';
					config.http_host = params.host ? split(urldecode(params.host), ',') : null;
					config.http_path = params.path ? urldecode(params.path) : null;
				}
				break;
			case 'httpupgrade':
				config.httpupgrade_host = params.host ? urldecode(params.host) : null;
				config.http_path = params.path ? urldecode(params.path) : null;
				break;
			case 'ws':
				config.ws_host = params.host ? urldecode(params.host) : null;
				config.ws_path = params.path ? urldecode(params.path) : null;
				if (config.ws_path && match(config.ws_path, /\?ed=/)) {
					config.websocket_early_data_header = 'Sec-WebSocket-Protocol';
					config.websocket_early_data = split(config.ws_path, '?ed=')[1];
					config.ws_path = split(config.ws_path, '?ed=')[0];
				}
				break;
			}

			break;
		case 'vmess': {
			/* "Lovely" shadowrocket format */
			if (match(uri, /&/))
				return reject_node('unsupported VMess format');

			/* https://github.com/2dust/v2rayN/wiki/Description-of-VMess-share-link */
			try {
				uri = json(decodeBase64Str(uri[1])) || {};
			} catch(e) {
				return reject_node('unsupported VMess format');
			}

			if (uri.v != '2')
				return reject_node('unsupported VMess format');
			if (uri.net === 'kcp')
				return reject_node('unsupported VMess transport');
			if (uri.net === 'quic' && ((uri.type && uri.type !== 'none') || uri.path || !sing_features.with_quic))
				return reject_node(sing_features.with_quic ? 'unsupported VMess transport' : 'requires QUIC support');
			/*
			 * https://www.v2fly.org/config/protocols/vmess.html#vmess-md5-%E8%AE%A4%E8%AF%81%E4%BF%A1%E6%81%AF-%E6%B7%98%E6%B1%B0%E6%9C%BA%E5%88%B6
			 * else if (uri.aid && int(uri.aid) !== 0) {
			 * 	log(sprintf('Skipping unsupported %s node: %s.', uri[0], uri.ps || uri.add));
			 * 	return null;
			 * }
			 */

			const tls = uri.tls === 'tls';
			config = {
				label: uri.ps ? urldecode(uri.ps) : null,
				type: 'vmess',
				address: uri.add,
				port: to_string(uri.port),
				uuid: uri.id,
				vmess_alterid: to_string(uri.aid),
				vmess_encrypt: uri.scy || 'auto',
				vmess_global_padding: '1',
				transport: (uri.net !== 'tcp') ? uri.net : null,
				tls: tls ? '1' : '0',
				tls_insecure: tls ? parse_vmess_insecure(uri.allowInsecure, uri.insecure) : '0',
				tls_sni: uri.sni || uri.host,
				tls_alpn: uri.alpn ? split(uri.alpn, ',') : null,
				tls_utls: sing_features.with_utls ? uri.fp : null,
				...parseECHConfig(uri.ech)
			};
			switch (uri.net) {
			case 'grpc':
				config.grpc_servicename = uri.path;
				break;
			case 'h2':
			case 'tcp':
				if (uri.net === 'h2' || uri.type === 'http') {
					config.transport = 'http';
					config.http_host = uri.host ? split(uri.host, ',') : null;
					config.http_path = uri.path;
				}
				break;
			case 'httpupgrade':
				config.httpupgrade_host = uri.host;
				config.http_path = uri.path;
				break;
			case 'ws':
				config.ws_host = uri.host;
				config.ws_path = uri.path;
				if (config.ws_path && match(config.ws_path, /\?ed=/)) {
					config.websocket_early_data_header = 'Sec-WebSocket-Protocol';
					config.websocket_early_data = split(config.ws_path, '?ed=')[1];
					config.ws_path = split(config.ws_path, '?ed=')[0];
				}
				break;
			}

			break;
		}
		}
	}

	if (!isEmpty(config)) {
		if (config.type in ['vless', 'vmess', 'trojan'] && !isEmpty(config.transport) &&
		    !(config.transport in ['tcp', 'http', 'ws', 'grpc', 'httpupgrade', 'quic']))
			return reject_node('unsupported transport');
		if (!has_required_hysteria_bandwidth(config))
			return null;

		if (config.address)
			config.address = replace(config.address, /\[|\]/g, '');

		if (!validation('host', config.address) || !validation('port', config.port))
			return reject_node('invalid node address or port');
		if (!config.label)
			config.label = (validation('ip6addr', config.address) ?
				`[${config.address}]` : config.address) + ':' + config.port;
	}

	return config;
}

function decode_subscription(text, allow_base64) {
	let data;
	try {
		data = json(text);
	} catch (e) {}

	const servers = data?.servers || data;
	if (type(servers) === 'array')
		return map(servers, (server) => type(server) === 'object' ? { ...server, nodetype: 'sip008' } : server);

	if (type(data?.proxies) === 'array')
		return map(data.proxies, (proxy) => type(proxy) === 'object' ? { ...proxy, nodetype: 'mihomo' } : null);

	const lines = filter(map(split(text, '\n'), (line) => trim(line)), (line) => line && substr(line, 0, 1) !== '#');
	if (length(lines) && match(lines[0], /^[-a-zA-Z0-9+.]+:\/\//))
		return lines;

	const encoded = join('', lines);
	if (allow_base64 && match(encoded, /^[A-Za-z0-9+/=_-]+$/)) {
		const decoded = decodeBase64Str(encoded);
		if (decoded && !isBinary(decoded))
			return decode_subscription(trim(decoded), false);
	}

	const dir = mkdtemp(RUN_DIR + '/subscription.XXXXXX');
	if (!dir)
		return [];
	const path = dir + '/response';
	let output;
	if (writefile(path, text)) {
		const reader = popen('/usr/bin/timeout 8 /usr/bin/sing-box tools yaml-proxies < ' + shellQuote(path) + ' 2>/dev/null');
		if (reader) {
			output = reader.read('all');
			if (reader.close() !== 0)
				output = null;
		}
	}
	unlink(path);
	rmdir(dir);
	const proxies = output ? json(output)?.proxies : null;
	return map(proxies || [], (proxy) => type(proxy) === 'object' ? { ...proxy, nodetype: 'mihomo' } : null);
}

function main() {
	const seen_urls = {};
	for (let configured_url in subscription_urls) {
		const url = replace(configured_url, /#.*$/, '');
		const source = subscription_origin(url);
		if (seen_urls[url]) {
			log(sprintf('Skipping duplicate subscription %s.', source));
			continue;
		}
		seen_urls[url] = true;
		const groupHash = md5(url);
		node_cache[groupHash] = {};
		node_config_cache[groupHash] = {};
		reconcile_group[groupHash] = false;
		log_node_detail(sprintf('%s Subscription %s', getTime(), source));

		try {
			const response = fetchSubscription(url, user_agent, update_proxy);
			if (response.error) {
				const reason = sprintf('Download failed (%s). Existing nodes preserved.', response.error);
				log(sprintf('Subscription %s: %s', source, reason));
				log_node_detail('  ' + reason);
				continue;
			}

			const nodes = decode_subscription(response.content, true);

			let count = 0, invalid = 0, filtered = 0, duplicate = 0;
			node_rejections = {};
			const label_occurrences = {};
			let position = 0;
			for (let node in nodes) {
				position++;
				node_rejection = null;
				try {
					let config;
					if (!isEmpty(node))
						config = parse_uri(node);
					if (isEmpty(config)) {
						invalid++;
						const label = type(node) === 'object' && (node.name || node.remarks);
						log_node_detail(sprintf('  Invalid entry #%d%s: %s.', position,
							label ? ' (' + substr(sprintf('%s', label), 0, 160) + ')' : '',
							node_rejection || 'unsupported or invalid node'));
						continue;
					}
					config.tls_utls = realityFingerprint(config, sing_features.with_utls);

					const label = config.label;
					config.label = null;
					const confHash = md5(sprintf('%J', config));
					config.label = label;

					if (filter_check(config.label)) {
						filtered++;
						log_node_detail('  Filtered: ' + describe_node(config));
					} else if (node_config_cache[groupHash][confHash]) {
						duplicate++;
						log_node_detail('  Duplicate: ' + describe_node(config));
					} else {
						const occurrence = (label_occurrences[label] || 0) + 1;
						label_occurrences[label] = occurrence;
						const nameHash = md5(groupHash + ':' + label +
							(occurrence > 1 ? ':' + occurrence : ''));

						if (node_cache[groupHash][nameHash]) {
							duplicate++;
							log_node_detail('  Duplicate: ' + describe_node(config));
							continue;
						}

						if (config.tls === '1' && allow_insecure === '1')
							config.tls_insecure = '1';
						if (config.type in ['vless', 'vmess'] && isEmpty(config.packet_encoding))
							config.packet_encoding = packet_encoding;

						config.grouphash = groupHash;
						config.__section_id = nameHash;
						push(node_result, config);
						node_config_cache[groupHash][confHash] = true;
						node_cache[groupHash][nameHash] = config;

						count++;
						log_node_detail('  Accepted: ' + describe_node(config));
					}
				} catch (e) {
					invalid++;
					reject_node('node parsing error');
					log_node_detail(sprintf('  Invalid entry #%d: node parsing error.', position));
				}
			}
			reconcile_group[groupHash] = invalid === 0;

			const reasons = map(keys(node_rejections), (reason) => sprintf('%s: %d', reason, node_rejections[reason]));
			const summary = sprintf('%d/%d accepted, %d invalid, %d filtered, %d duplicate.%s%s',
				count, length(nodes), invalid, filtered, duplicate,
				length(reasons) ? ' Reasons: ' + join(', ', reasons) + '.' : '',
				!count || invalid ? ' Preserving unmatched nodes.' : '');
			log(sprintf('Subscription %s: %s', source, summary));
			log_node_detail('  ' + summary);
			log_node_detail('');
		} catch (e) {
			log_error(sprintf('Failed to process subscription %s', source), e);
			log_node_detail('  Failed to process subscription. Existing unmatched nodes preserved.');
		}
	}

	if (isEmpty(node_result)) {
		log('No usable subscription nodes found. Existing configuration preserved.');
		log_node_detail('No usable subscription nodes found. Existing configuration preserved.');
		return false;
	}

	const incoming_sections = {};
	for (let node in node_result)
		incoming_sections[node.__section_id] = true;
	const label_state = synchronizeNodeLabels(uci, uciconfig, (cfg) => {
		const cached_group = cfg.grouphash ? node_cache[cfg.grouphash] : null;
		const preserving_node = !cfg.grouphash || (cached_group &&
			(length(cached_group) === 0 || reconcile_group[cfg.grouphash] !== true));
		const incoming_subscription_node = cfg.grouphash && incoming_sections[cfg['.name']];
		return preserving_node && !incoming_subscription_node;
	});
	for (let node in node_result)
		node.label = reserveUniqueLabel(label_state.used, node.label, node.__section_id);

	let added = 0, removed = 0, updated = label_state.changed, save_failed = 0;
	log_node_detail('Changes to saved nodes:');
	uci.foreach(uciconfig, ucinode, (cfg) => {
		/* Nodes created by the user */
		if (!cfg.grouphash)
			return null;

		/* Subscription URL was removed from the configuration. */
		if (!(cfg.grouphash in node_cache)) {
			uci.delete(uciconfig, cfg['.name']);
			removed++;
			log_node_detail('  Removed (subscription deleted): ' + describe_node(cfg));
			return null;
		}

		/* Empty object - failed to fetch nodes */
		const cached_group = node_cache[cfg.grouphash];
		if (!cached_group || length(cached_group) === 0)
			return null;

		if (!cached_group[cfg['.name']]) {
			if (reconcile_group[cfg.grouphash] !== true)
				return null;
			uci.delete(uciconfig, cfg['.name']);
			removed++;
			log_node_detail('  Removed: ' + describe_node(cfg));
		} else {
			const next = cached_group[cfg['.name']];
			let changed = false;
			for (let option in keys(cfg))
				if (!match(option, /^\./) && !(option in next)) {
					uci.delete(uciconfig, cfg['.name'], option);
					changed = true;
				}

			for (let option in keys(next))
				if (!match(option, /^__/) && option !== 'isExisting' && !values_equal(cfg[option], next[option])) {
					uci.set(uciconfig, cfg['.name'], option, next[option]);
					changed = true;
				}

			next.isExisting = true;
			if (changed) {
				updated++;
				log_node_detail('  Updated: ' + describe_node(next));
			}
		}
	});

	map(node_result, (node) => {
		if (node.isExisting)
			return null;

		const nameHash = node.__section_id;
		try {
			uci.set(uciconfig, nameHash, 'node');
			map(keys(node), (v) => {
				if (!match(v, /^__/))
					uci.set(uciconfig, nameHash, v, node[v]);
			});

			added++;
			log_node_detail('  Added: ' + describe_node(node));
		} catch (e) {
			uci.delete(uciconfig, nameHash);
			save_failed++;
			log_node_detail('  Write failed: ' + describe_node(node));
		}
	});

	reconcileUrltestNodes(uci, uciconfig, (message) => log(message));

	const config_changed = !isEmpty(uci.changes(uciconfig));
	if (!config_changed) {
		log(sprintf('Subscription configuration is unchanged (%d node writes failed).', save_failed));
		log_node_detail('  No changes saved.');
		return;
	}
	if (uci.commit(uciconfig) !== true) {
		log('Failed to save subscription changes to UCI.');
		log_node_detail('  Failed to save changes.');
		return false;
	}
	log(sprintf('Saved subscriptions: %d added, %d updated, %d removed, %d node writes failed.',
		added, updated, removed, save_failed));
	log_node_detail(sprintf('Saved: %d added, %d updated, %d removed, %d node writes failed.',
		added, updated, removed, save_failed));
	if (!service_running) {
		log('Saved changes will be applied when HomeProxy starts.');
		log_node_detail('Saved changes will be applied when HomeProxy starts.');
		return;
	}
	if (system('/etc/init.d/homeproxy reload >/dev/null 2>&1') !== 0) {
		log('Saved subscription changes, but the service could not apply them. See the service log.');
		log_node_detail('Saved subscription changes, but the service could not apply them.');
		return false;
	}
	log('Subscription changes applied to HomeProxy.');
	log_node_detail('Subscription changes applied to HomeProxy.');
}

if (isEmpty(subscription_urls)) {
	log('No subscription URLs configured.');
	log_node_detail('No subscription URLs configured.');
	exit(0);
}
log_node_detail(sprintf('%s Subscription update started (%s).', getTime(), getenv('HOMEPROXY_UPDATE_SOURCE') || 'manual'));
let failed;
try {
	failed = main() === false;
} catch (e) {
	log_error('Subscription update failed', e);
	failed = true;
}
log_node_detail(sprintf('%s Subscription update %s.', getTime(), failed ? 'failed' : 'completed'));
node_log?.close();
exit(failed ? 1 : 0);
