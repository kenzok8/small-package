/*
 * SPDX-License-Identifier: GPL-2.0-only
 *
 * Copyright (C) 2023 ImmortalWrt.org
 */

import {
	isEmpty, strToBool, strToInt, strToTime, HP_DIR
} from '/etc/homeproxy/scripts/homeproxy.uc';

function strListToInts(value) {
	if (type(value) !== 'array' || isEmpty(value))
		return null;

	return map(value, (item) => int(item));
};

function renderEndpoint(node, tag) {
	return {
		type: node.type,
		tag,
		address: node.wireguard_local_address,
		mtu: strToInt(node.wireguard_mtu),
		private_key: node.wireguard_private_key,
		peers: [
			{
				address: node.address,
				port: strToInt(node.port),
				allowed_ips: [
					'0.0.0.0/0',
					'::/0'
				],
				persistent_keepalive_interval: strToInt(node.wireguard_persistent_keepalive_interval),
				public_key: node.wireguard_peer_public_key,
				pre_shared_key: node.wireguard_pre_shared_key,
				reserved: strListToInts(node.wireguard_reserved)
			}
		],
		system: false,
		tcp_fast_open: strToBool(node.tcp_fast_open),
		tcp_multi_path: strToBool(node.tcp_multi_path),
		udp_fragment: strToBool(node.udp_fragment)
	};
};

export function renderV2RayTransport(node, server_mode) {
	if (type(node) !== 'object' || isEmpty(node.transport) || node.transport === 'tcp')
		return null;

	switch (node.transport) {
	case 'grpc':
		return {
			type: 'grpc',
			service_name: node.grpc_servicename,
			idle_timeout: strToTime(node.http_idle_timeout),
			ping_timeout: strToTime(node.http_ping_timeout),
			permit_without_stream: server_mode ? null : strToBool(node.grpc_permit_without_stream)
		};
	case 'http':
		return {
			type: 'http',
			host: node.http_host,
			path: node.http_path,
			method: node.http_method,
			idle_timeout: strToTime(node.http_idle_timeout),
			ping_timeout: server_mode ? null : strToTime(node.http_ping_timeout)
		};
	case 'httpupgrade':
		return {
			type: 'httpupgrade',
			host: node.httpupgrade_host,
			path: node.http_path
		};
	case 'quic':
		return { type: 'quic' };
	case 'ws':
		return {
			type: 'ws',
			path: node.ws_path,
			headers: node.ws_host ? { Host: node.ws_host } : null,
			max_early_data: strToInt(node.websocket_early_data),
			early_data_header_name: node.websocket_early_data_header
		};
	default:
		die(sprintf('Unsupported transport: %s (%s).', node.transport, node.label || node.type));
	}
};

export function realityFingerprint(node, with_utls) {
	if (node.tls_reality !== '1')
		return node.tls_utls;
	if (with_utls === false)
		die('REALITY requires sing-box uTLS support.');
	if (node.tls_utls in ['none', 'disable', 'disabled'])
		die('REALITY requires a uTLS fingerprint.');
	return isEmpty(node.tls_utls) ? 'chrome' : node.tls_utls;
};

export function normalizeCertificateSHA256(pin) {
	if (pin === null || pin === '')
		return null;
	if (type(pin) !== 'string' || !match(pin, /^([0-9a-f]{64}|([0-9a-f]{2}:){31}[0-9a-f]{2})$/i))
		die('Invalid TLS certificate SHA-256 fingerprint.');
	return lc(replace(pin, /:/g, ''));
};

export function renderMultiplex(node, serverMode) {
	if (node.multiplex !== '1' || !(node.type in ['shadowsocks', 'trojan', 'vless', 'vmess']))
		return null;
	return {
		enabled: true,
		protocol: serverMode ? null : node.multiplex_protocol,
		max_connections: serverMode ? null : strToInt(node.multiplex_max_connections),
		min_streams: serverMode ? null : strToInt(node.multiplex_min_streams),
		max_streams: serverMode ? null : strToInt(node.multiplex_max_streams),
		padding: strToBool(node.multiplex_padding),
		brutal: (node.multiplex_brutal === '1') ? {
			enabled: true,
			up_mbps: strToInt(node.multiplex_brutal_up),
			down_mbps: strToInt(node.multiplex_brutal_down)
		} : null
	};
}

export function renderHysteria(options, node, serverMode) {
	options.up_mbps = strToInt(node.hysteria_up_mbps);
	options.down_mbps = strToInt(node.hysteria_down_mbps);
	if (!serverMode)
		options.network = node.hysteria_network;
	options.stream_receive_window = !isEmpty(node.hysteria_stream_receive_window) ? `${node.hysteria_stream_receive_window} B` : null;
	options.connection_receive_window = !isEmpty(node.hysteria_connection_receive_window) ? `${node.hysteria_connection_receive_window} B` : null;
	if (serverMode)
		options.max_concurrent_streams = strToInt(node.hysteria_max_concurrent_streams);
	options.disable_path_mtu_discovery = strToBool(node.hysteria_disable_path_mtu_discovery);
	if (!serverMode)
		options.disable_chrome_parrot = (node.type === 'hysteria2') ? strToBool(node.hysteria_disable_chrome_parrot) : null;
	options.obfs = (node.type === 'hysteria2' && node.hysteria_obfs_type) ? {
		type: node.hysteria_obfs_type,
		password: node.hysteria_obfs_password
	} : node.hysteria_obfs_password;
}

function tlsOptions(node, client) {
	return {
		server_name: node.tls_sni,
		insecure: client ? strToBool(node.tls_insecure) : null,
		alpn: node.tls_alpn,
		min_version: node.tls_min_version,
		max_version: node.tls_max_version,
		cipher_suites: node.tls_cipher_suites
	};
}

function renderOutbound(node, tag) {
	const renderTLS = () => {
		if (node.tls !== '1' || !(node.type in [
			'anytls', 'http', 'hysteria', 'hysteria2', 'shadowtls',
			'trojan', 'tuic', 'vless', 'vmess'
		]))
			return null;

		const tls_utls_value = (node.type === 'anytls' && isEmpty(node.tls_utls)) ?
			'chrome' : realityFingerprint(node);
		const certificate_sha256 = normalizeCertificateSHA256(node.tls_cert_sha256);
		return {
			enabled: true,
			...tlsOptions(node, true),
			certificate_path: node.tls_cert_path,
			certificate_sha256: certificate_sha256 ? [b64enc(hexdec(certificate_sha256))] : null,
			ech: (node.tls_ech === '1') ? {
				enabled: true,
				config: node.tls_ech_config,
				config_path: node.tls_ech_config_path,
				query_server_name: node.tls_ech_query_server_name
			} : null,
			utls: !isEmpty(tls_utls_value) ? {
				enabled: true,
				fingerprint: tls_utls_value
			} : null,
			reality: (node.tls_reality === '1') ? {
				enabled: true,
				public_key: node.tls_reality_public_key,
				short_id: node.tls_reality_short_id
			} : null
		};
	};

	const outbound = {
		type: node.type,
		tag,
		tcp_fast_open: (node.type !== 'anytls') ? strToBool(node.tcp_fast_open) : null,
		tcp_multi_path: strToBool(node.tcp_multi_path),
		udp_fragment: strToBool(node.udp_fragment)
	};

	if (node.type !== 'direct') {
		outbound.server = node.address;
		outbound.server_port = strToInt(node.port);
	}

	switch (node.type) {
	case 'anytls':
		outbound.password = node.password;
		outbound.idle_session_check_interval = strToTime(node.anytls_idle_session_check_interval);
		outbound.idle_session_timeout = strToTime(node.anytls_idle_session_timeout || '120');
		outbound.min_idle_session = strToInt(node.anytls_min_idle_session);
		break;
	case 'http':
		outbound.username = node.username;
		outbound.password = node.password;
		break;
	case 'hysteria':
	case 'hysteria2':
		outbound.server_ports = node.hysteria_hopping_port;
		outbound.hop_interval = strToTime(node.hysteria_hop_interval);
		if (node.type === 'hysteria2' && !isEmpty(node.hysteria_hopping_port) && !isEmpty(node.hysteria_hop_interval_max)) {
			outbound.hop_interval = strToTime(node.hysteria_hop_interval || '30');
			outbound.hop_interval_max = strToTime(node.hysteria_hop_interval_max);
		}
		renderHysteria(outbound, node);
		if (node.type === 'hysteria') {
			outbound.auth = (node.hysteria_auth_type === 'base64') ? node.hysteria_auth_payload : null;
			outbound.auth_str = (node.hysteria_auth_type === 'string') ? node.hysteria_auth_payload : null;
		} else
			outbound.password = node.password;
		break;
	case 'shadowsocks':
		outbound.method = node.shadowsocks_encrypt_method;
		outbound.password = node.password;
		outbound.plugin = node.shadowsocks_plugin;
		outbound.plugin_opts = node.shadowsocks_plugin_opts;
		outbound.udp_over_tcp = (node.udp_over_tcp === '1' && node.multiplex !== '1') ? {
			enabled: true,
			version: strToInt(node.udp_over_tcp_version)
		} : null;
		break;
	case 'shadowtls':
		outbound.password = node.password;
		outbound.version = strToInt(node.shadowtls_version);
		break;
	case 'socks':
		outbound.username = node.username;
		outbound.password = node.password;
		outbound.version = node.socks_version;
		outbound.udp_over_tcp = (node.udp_over_tcp === '1') ? {
			enabled: true,
			version: strToInt(node.udp_over_tcp_version)
		} : null;
		break;
	case 'ssh':
		outbound.user = node.username;
		outbound.password = node.password;
		outbound.client_version = node.ssh_client_version;
		outbound.host_key = node.ssh_host_key;
		outbound.host_key_algorithms = node.ssh_host_key_algo;
		outbound.private_key = node.ssh_priv_key;
		outbound.private_key_passphrase = node.ssh_priv_key_pp;
		break;
	case 'trojan':
		outbound.password = node.password;
		outbound.transport = renderV2RayTransport(node);
		break;
	case 'tuic':
		outbound.uuid = node.uuid;
		outbound.password = node.password;
		outbound.congestion_control = node.tuic_congestion_control;
		outbound.udp_relay_mode = node.tuic_udp_relay_mode;
		outbound.udp_over_stream = strToBool(node.tuic_udp_over_stream);
		outbound.zero_rtt_handshake = strToBool(node.tuic_enable_zero_rtt);
		outbound.heartbeat = strToTime(node.tuic_heartbeat);
		break;
	case 'vless':
		outbound.uuid = node.uuid;
		outbound.flow = node.vless_flow;
		outbound.packet_encoding = node.packet_encoding === 'none' ? '' : node.packet_encoding;
		outbound.transport = renderV2RayTransport(node);
		break;
	case 'vmess':
		outbound.uuid = node.uuid;
		outbound.alter_id = strToInt(node.vmess_alterid);
		outbound.security = node.vmess_encrypt;
		outbound.global_padding = strToBool(node.vmess_global_padding);
		outbound.authenticated_length = strToBool(node.vmess_authenticated_length);
		outbound.packet_encoding = node.packet_encoding === 'none' ? '' : node.packet_encoding;
		outbound.transport = renderV2RayTransport(node);
		break;
	}

	outbound.tls = renderTLS();
	outbound.multiplex = renderMultiplex(node);
	return outbound;
};

export function renderNode(node, tag) {
	if (type(node) !== 'object' || !node.type)
		return null;
	return node.type === 'wireguard' ? renderEndpoint(node, tag) : renderOutbound(node, tag);
}

export function renderServerTLS(cfg) {
	if (cfg.tls !== '1' || !(cfg.type in [
		'anytls', 'http', 'hysteria', 'hysteria2', 'naive',
		'trojan', 'tuic', 'vless', 'vmess'
	]))
		return null;

	const use_acme = cfg.tls_acme === '1';
	const use_reality = !use_acme && cfg.tls_reality === '1';
	return {
		enabled: true,
		...tlsOptions(cfg),
		certificate_path: (!use_acme && !use_reality) ? cfg.tls_cert_path : null,
		key_path: (!use_acme && !use_reality) ? cfg.tls_key_path : null,
		certificate_provider: use_acme ? {
			type: 'acme',
			domain: cfg.tls_acme_domain,
			data_directory: HP_DIR + '/certs',
			default_server_name: cfg.tls_acme_dsn,
			email: cfg.tls_acme_email,
			provider: cfg.tls_acme_provider,
			disable_http_challenge: strToBool(cfg.tls_acme_dhc),
			disable_tls_alpn_challenge: strToBool(cfg.tls_acme_dtac),
			alternative_http_port: strToInt(cfg.tls_acme_ahp),
			alternative_tls_port: strToInt(cfg.tls_acme_atp),
			http_client: 'direct-http',
			external_account: (cfg.tls_acme_external_account === '1') ? {
				key_id: cfg.tls_acme_ea_keyid,
				mac_key: cfg.tls_acme_ea_mackey
			} : null,
			dns01_challenge: (cfg.tls_dns01_challenge === '1') ? {
				provider: cfg.tls_dns01_provider,
				access_key_id: cfg.tls_dns01_ali_akid,
				access_key_secret: cfg.tls_dns01_ali_aksec,
				region_id: cfg.tls_dns01_ali_rid,
				api_token: cfg.tls_dns01_cf_api_token
			} : null
		} : null,
		ech: (!use_reality && cfg.tls_ech_key) ? {
			enabled: true,
			key: split(cfg.tls_ech_key, '\n')
		} : null,
		reality: use_reality ? {
			enabled: true,
			private_key: cfg.tls_reality_private_key,
			short_id: cfg.tls_reality_short_id,
			max_time_difference: strToTime(cfg.tls_reality_max_time_difference),
			handshake: {
				server: cfg.tls_reality_server_addr,
				server_port: strToInt(cfg.tls_reality_server_port)
			}
		} : null
	};
}
