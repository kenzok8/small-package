#!/usr/bin/ucode
/*
 * SPDX-License-Identifier: GPL-2.0-only
 *
 * Copyright (C) 2023 ImmortalWrt.org
 */

'use strict';

import { cursor } from 'uci';

import {
	isEmpty, strToBool, strToInt, strToTime,
	rejectConfig, writeConfig, RUN_DIR
} from 'homeproxy';

import { renderHysteria, renderMultiplex, renderServerTLS, renderV2RayTransport } from 'protocol';

/* UCI config start */
const uci = cursor();

const uciconfig = 'homeproxy';
uci.load(uciconfig);

const uciserver = 'server';

const log_level = uci.get(uciconfig, uciserver, 'log_level') || 'warn';
/* UCI config end */

const config = {};

config.http_clients = [
	{
		tag: 'direct-http'
	}
];

/* Log */
config.log = {
	disabled: false,
	level: log_level,
	output: RUN_DIR + '/sing-box-s.log',
	timestamp: true
};

config.inbounds = [];

uci.foreach(uciconfig, uciserver, (cfg) => {
	if (cfg.enabled !== '1')
		return;

	const inbound = {
		type: cfg.type,
		tag: 'cfg-' + cfg['.name'] + '-in',
		listen: cfg.address || '::',
		listen_port: strToInt(cfg.port),
		bind_interface: cfg.bind_interface,
		reuse_addr: strToBool(cfg.reuse_addr),
		tcp_fast_open: strToBool(cfg.tcp_fast_open),
		tcp_multi_path: strToBool(cfg.tcp_multi_path),
		udp_fragment: strToBool(cfg.udp_fragment),
		udp_timeout: strToTime(cfg.udp_timeout),
		network: (cfg.type in ['naive', 'shadowsocks']) ? cfg.network : null
	};

	let user = { name: 'cfg-' + cfg['.name'] + '-server' };
	switch (cfg.type) {
	case 'anytls':
		inbound.padding_scheme = cfg.anytls_padding_scheme;
		user.password = cfg.password;
		break;
	case 'http':
	case 'mixed':
	case 'naive':
	case 'socks':
		user = { username: cfg.username, password: cfg.password };
		break;
	case 'hysteria':
	case 'hysteria2':
		renderHysteria(inbound, cfg, true);
		inbound.masquerade = cfg.hysteria_masquerade;
		if (cfg.type === 'hysteria') {
			user.auth = (cfg.hysteria_auth_type === 'base64') ? cfg.hysteria_auth_payload : null;
			user.auth_str = (cfg.hysteria_auth_type === 'string') ? cfg.hysteria_auth_payload : null;
		} else {
			inbound.ignore_client_bandwidth = strToBool(cfg.hysteria_ignore_client_bandwidth);
			user.password = cfg.password;
		}
		break;
	case 'shadowsocks':
		inbound.method = cfg.shadowsocks_encrypt_method;
		inbound.password = cfg.password;
		user = null;
		break;
	case 'trojan':
		user.password = cfg.password;
		inbound.transport = renderV2RayTransport(cfg, true);
		break;
	case 'tuic':
		inbound.congestion_control = cfg.tuic_congestion_control;
		inbound.auth_timeout = strToTime(cfg.tuic_auth_timeout);
		inbound.zero_rtt_handshake = strToBool(cfg.tuic_enable_zero_rtt);
		inbound.heartbeat = strToTime(cfg.tuic_heartbeat);
		user.uuid = cfg.uuid;
		user.password = cfg.password;
		break;
	case 'vless':
		user.uuid = cfg.uuid;
		user.flow = cfg.vless_flow;
		inbound.transport = renderV2RayTransport(cfg, true);
		break;
	case 'vmess':
		user.uuid = cfg.uuid;
		user.alterId = strToInt(cfg.vmess_alterid);
		inbound.transport = renderV2RayTransport(cfg, true);
		break;
	default:
		user = null;
	}

	inbound.users = user ? [user] : null;
	inbound.multiplex = renderMultiplex(cfg, true);
	inbound.tls = renderServerTLS(cfg);
	push(config.inbounds, inbound);
});

if (length(config.inbounds) === 0)
	rejectConfig('Enable at least one HomeProxy server listener.');

if (!ARGV[0] && system('mkdir -p ' + RUN_DIR) !== 0)
	exit(1);
if (!writeConfig(ARGV[0] || RUN_DIR + '/sing-box-s.json.new', config))
	exit(1);
