// SPDX-License-Identifier: Apache-2.0

'use strict';
'require baseclass';

// Protocol list supported by default (daede). Callers such as luci-app-honk
// can pass options.supportedProtocols without 'ssr' to exclude unsupported protocols.
const DEFAULT_PROTOCOLS = [
	'ss', 'ssr', 'vmess', 'vless', 'trojan', 'tuic', 'hysteria2', 'hy2', 'anytls', 'socks5'
];

function utf8Base64(value) {
	const bytes = new TextEncoder().encode(String(value));
	let binary = '';
	for (let i = 0; i < bytes.length; i++)
		binary += String.fromCharCode(bytes[i]);
	return btoa(binary);
}

function utf8FromBase64(value) {
	const clean = String(value || '').replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
	const pad = clean.length % 4 ? clean + '='.repeat(4 - (clean.length % 4)) : clean;
	const binary = atob(pad);
	const bytes = Uint8Array.from(binary, function(ch) { return ch.charCodeAt(0); });
	return new TextDecoder('utf-8').decode(bytes);
}

function base64Url(value) {
	return utf8Base64(value).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function endpoint(server, port) {
	const host = String(server).indexOf(':') >= 0 && String(server)[0] !== '['
		? '[' + server + ']'
		: server;
	return host + ':' + port;
}

function requireFields(node, fields) {
	for (let i = 0; i < fields.length; i++) {
		const key = fields[i];
		if (node[key] === undefined || node[key] === null || node[key] === '')
			throw new Error('Missing required field: ' + key);
	}
}

function setIf(params, key, value) {
	if (value !== undefined && value !== null && value !== '')
		params.set(key, String(value));
}

function arrayValue(value) {
	return Array.isArray(value) ? value.join(',') : value;
}

function buildProtocolSet(options) {
	const list = options && Array.isArray(options.supportedProtocols)
		? options.supportedProtocols
		: DEFAULT_PROTOCOLS;
	const set = {};
	list.forEach(function(p) {
		const low = String(p || '').toLowerCase().trim();
		if (!low) return;
		set[low] = true;
		if (low === 'hysteria2') set.hy2 = true;
		if (low === 'hy2') set.hysteria2 = true;
		if (low === 'socks5') set.socks = true;
	});
	return set;
}

function addTransport(params, node) {
	const network = node.network || 'tcp';
	params.set('type', network);

	if (network === 'ws') {
		const opts = node['ws-opts'] || {};
		setIf(params, 'path', opts.path);
		setIf(params, 'host', opts.headers && (opts.headers.Host || opts.headers.host));
	} else if (network === 'grpc') {
		const opts = node['grpc-opts'] || {};
		setIf(params, 'serviceName', opts['grpc-service-name'] || opts.serviceName);
	} else if (network === 'http' || network === 'h2') {
		const opts = node['h2-opts'] || node['http-opts'] || {};
		setIf(params, 'path', Array.isArray(opts.path) ? opts.path[0] : opts.path);
		setIf(params, 'host', arrayValue(opts.host));
	}
}

function makeResult(node, link) {
	return {
		ok: true,
		name: String(node.name || 'Node'),
		type: String(node.type || '').toLowerCase(),
		link: link,
		error: ''
	};
}

function convertSs(node) {
	requireFields(node, [ 'server', 'port', 'cipher', 'password' ]);
	const auth = base64Url(node.cipher + ':' + node.password);
	let query = '';
	if (node.plugin) {
		const fields = [ String(node.plugin) ];
		const opts = node['plugin-opts'] || {};
		Object.keys(opts).forEach(function(key) {
			const value = opts[key];
			if (value === true)
				fields.push(key);
			else if (value !== false && value !== undefined && value !== null && value !== '')
				fields.push(key + '=' + value);
		});
		const params = new URLSearchParams();
		params.set('plugin', fields.join(';'));
		query = '?' + params.toString();
	}
	return 'ss://' + auth + '@' + endpoint(node.server, node.port) + query + '#' + encodeURIComponent(node.name || 'Node');
}

function convertSsr(node) {
	requireFields(node, [ 'server', 'port', 'cipher', 'password', 'protocol', 'obfs' ]);
	const query = [];
	query.push('remarks=' + base64Url(node.name || 'Node'));
	if (node['protocol-param'])
		query.push('protoparam=' + base64Url(node['protocol-param']));
	if (node['obfs-param'])
		query.push('obfsparam=' + base64Url(node['obfs-param']));

	const payload = [
		node.server,
		node.port,
		node.protocol,
		node.cipher,
		node.obfs,
		base64Url(node.password)
	].join(':') + '/?' + query.join('&');
	return 'ssr://' + base64Url(payload);
}

function convertVmess(node) {
	requireFields(node, [ 'server', 'port', 'uuid' ]);
	const network = node.network || 'tcp';
	const ws = node['ws-opts'] || {};
	const grpc = node['grpc-opts'] || {};
	const h2 = node['h2-opts'] || {};
	const payload = {
		v: '2',
		ps: String(node.name || 'Node'),
		add: String(node.server),
		port: String(node.port),
		id: String(node.uuid),
		aid: Number(node.alterId || node.alter_id || 0),
		scy: String(node.cipher || 'auto'),
		net: network,
		type: 'none',
		host: String((ws.headers && (ws.headers.Host || ws.headers.host)) || arrayValue(h2.host) || ''),
		path: String(ws.path || grpc['grpc-service-name'] || (Array.isArray(h2.path) ? h2.path[0] : h2.path) || ''),
		tls: node.tls ? 'tls' : 'none',
		sni: String(node.servername || node.sni || ''),
		alpn: String(arrayValue(node.alpn) || ''),
		fp: String(node.fingerprint || node['client-fingerprint'] || '')
	};
	return 'vmess://' + utf8Base64(JSON.stringify(payload));
}

function convertVless(node) {
	requireFields(node, [ 'server', 'port', 'uuid' ]);
	const params = new URLSearchParams();
	addTransport(params, node);
	params.set('encryption', String(node.encryption || 'none'));
	setIf(params, 'flow', node.flow);

	const reality = node['reality-opts'];
	if (reality || node.tls) {
		params.set('security', reality ? 'reality' : 'tls');
		setIf(params, 'sni', node.servername || node.sni);
		setIf(params, 'fp', node.fingerprint || node['client-fingerprint']);
		setIf(params, 'alpn', arrayValue(node.alpn));
		if (node['skip-cert-verify'])
			params.set('allowInsecure', '1');
		if (reality) {
			setIf(params, 'pbk', reality['public-key']);
			setIf(params, 'sid', reality['short-id']);
			setIf(params, 'spx', reality['spider-x']);
		}
	}

	return 'vless://' + encodeURIComponent(node.uuid) + '@' + endpoint(node.server, node.port) +
		'?' + params.toString() + '#' + encodeURIComponent(node.name || 'Node');
}

function convertTrojan(node) {
	requireFields(node, [ 'server', 'port', 'password' ]);
	const params = new URLSearchParams();
	addTransport(params, node);
	setIf(params, 'sni', node.sni || node.servername);
	setIf(params, 'fp', node.fingerprint || node['client-fingerprint']);
	setIf(params, 'alpn', arrayValue(node.alpn));
	if (node['skip-cert-verify'])
		params.set('allowInsecure', '1');
	return 'trojan://' + encodeURIComponent(node.password) + '@' + endpoint(node.server, node.port) +
		'?' + params.toString() + '#' + encodeURIComponent(node.name || 'Node');
}

function convertTuic(node) {
	requireFields(node, [ 'server', 'port', 'uuid', 'password' ]);
	const params = new URLSearchParams();
	setIf(params, 'sni', node.sni);
	setIf(params, 'alpn', arrayValue(node.alpn));
	setIf(params, 'congestion_control', node['congestion-controller'] || node['congestion-control']);
	setIf(params, 'udp_relay_mode', node['udp-relay-mode']);
	if (node['skip-cert-verify'])
		params.set('allow_insecure', '1');
	return 'tuic://' + encodeURIComponent(node.uuid) + ':' + encodeURIComponent(node.password) + '@' +
		endpoint(node.server, node.port) + (params.toString() ? '?' + params.toString() : '') +
		'#' + encodeURIComponent(node.name || 'Node');
}

function convertHysteria2(node) {
	requireFields(node, [ 'server', 'port', 'password' ]);
	const params = new URLSearchParams();
	setIf(params, 'sni', node.sni);
	setIf(params, 'alpn', arrayValue(node.alpn));
	setIf(params, 'obfs', node.obfs);
	setIf(params, 'obfs-password', node['obfs-password']);
	if (node['skip-cert-verify'])
		params.set('insecure', '1');
	return 'hysteria2://' + encodeURIComponent(node.password) + '@' + endpoint(node.server, node.port) +
		(params.toString() ? '?' + params.toString() : '') + '#' + encodeURIComponent(node.name || 'Node');
}

function convertAnytls(node) {
	requireFields(node, [ 'server', 'port', 'password' ]);
	const params = new URLSearchParams();
	setIf(params, 'sni', node.sni || node.servername);
	setIf(params, 'alpn', arrayValue(node.alpn));
	setIf(params, 'client-fingerprint', node['client-fingerprint'] || node.fingerprint);
	if (node['skip-cert-verify'])
		params.set('insecure', '1');
	if (node.udp)
		params.set('udp', '1');
	return 'anytls://' + encodeURIComponent(node.password) + '@' + endpoint(node.server, node.port) +
		(params.toString() ? '?' + params.toString() : '') + '#' + encodeURIComponent(node.name || 'Node');
}

function convertSocks5(node) {
	requireFields(node, [ 'server', 'port' ]);
	let auth = '';
	if (node.username || node.password)
		auth = encodeURIComponent(node.username || '') + ':' + encodeURIComponent(node.password || '') + '@';
	return 'socks5://' + auth + endpoint(node.server, node.port) + '#' + encodeURIComponent(node.name || 'Node');
}

function isMetadataProxy(node) {
	const name = String(node && node.name || '').trim();
	if (!name)
		return false;

	return /(?:官网|QQ|流量|续费|应急|公告|通知|网址|客服|重置|到期|过期|剩余|套餐)/i.test(name) ||
		/^(?:traffic|bandwidth|expire|expiry|expiration|subscription(?:\s+info)?|official\s+website|website)\s*[:：|]/i.test(name) ||
		/^(?:(?:剩余|可用|已用|总)?流量|套餐到期|到期时间|到期日|过期时间|有效期|订阅信息)\s*[:：|]/i.test(name) ||
		/^(?:官方网站|官网地址|官方网址|网站地址)\s*[:：|]/i.test(name) ||
		/^(?:加入|联系|客服)?\s*QQ\s*(?:群|交流群|客服|联系)\s*[:：|]/i.test(name);
}

function convertProxy(node, options) {
	const type = String(node && node.type || '').toLowerCase();
	const allowed = buildProtocolSet(options);
	const converters = {
		ss: convertSs,
		ssr: convertSsr,
		vmess: convertVmess,
		vless: convertVless,
		trojan: convertTrojan,
		tuic: convertTuic,
		hysteria2: convertHysteria2,
		hy2: convertHysteria2,
		anytls: convertAnytls,
		socks5: convertSocks5
	};

	try {
		if (!node || typeof node !== 'object')
			throw new Error('Node must be an object');
		if (!converters[type] || !allowed[type])
			throw new Error('Unsupported protocol: ' + (type || 'unknown'));
		return makeResult(node, converters[type](node));
	} catch (e) {
		return {
			ok: false,
			name: String(node && node.name || 'Node'),
			type: type || 'unknown',
			link: '',
			error: String(e && e.message || e)
		};
	}
}

function convertProxies(proxies, options) {
	return Array.isArray(proxies)
		? proxies.map(function(node) { return convertProxy(node, options); })
		: [];
}

// Convert a Sing-box outbound object into a Clash-shaped node, then reuse convertProxy
// so all protocol & field normalization lives in one place.
function singboxOutboundToProxy(ob) {
	if (!ob || typeof ob !== 'object')
		return null;
	const rawType = String(ob.type || '').toLowerCase();
	if ([ 'direct', 'block', 'dns', 'selector', 'urltest', 'wireguard' ].indexOf(rawType) >= 0)
		return null;
	if (!ob.server || !ob.server_port)
		return null;

	const typeMap = { shadowsocks: 'ss', socks: 'socks5' };
	const type = typeMap[rawType] || rawType;
	const tls = (ob.tls && typeof ob.tls === 'object') ? ob.tls : null;
	const tr = (ob.transport && typeof ob.transport === 'object') ? ob.transport : null;
	const node = {
		name: String(ob.tag || (type + '-' + ob.server)),
		type: type,
		server: ob.server,
		port: ob.server_port,
		uuid: ob.uuid,
		password: ob.password,
		username: ob.username,
		cipher: ob.method || ob.security,
		alterId: ob.alter_id,
		flow: ob.flow,
		'congestion-controller': ob.congestion_control,
		'udp-relay-mode': ob.udp_relay_mode,
		plugin: ob.plugin,
		'plugin-opts': ob.plugin_opts && typeof ob.plugin_opts === 'object' ? ob.plugin_opts : undefined
	};
	if (ob.obfs && typeof ob.obfs === 'object') {
		node.obfs = ob.obfs.type;
		node['obfs-password'] = ob.obfs.password;
	}
	if (tls && tls.enabled !== false) {
		node.tls = true;
		node.sni = tls.server_name || '';
		node.servername = tls.server_name || '';
		if (tls.insecure) node['skip-cert-verify'] = true;
		if (tls.alpn) node.alpn = tls.alpn;
		if (tls.utls && tls.utls.fingerprint) node['client-fingerprint'] = tls.utls.fingerprint;
		if (tls.reality && tls.reality.enabled) {
			node['reality-opts'] = {
				'public-key': tls.reality.public_key || '',
				'short-id': tls.reality.short_id || ''
			};
		}
	}
	if (tr && tr.type) {
		const t = String(tr.type).toLowerCase();
		node.network = t;
		if (t === 'ws') {
			node['ws-opts'] = { path: tr.path || '', headers: tr.headers || {} };
		} else if (t === 'grpc') {
			node['grpc-opts'] = { 'grpc-service-name': tr.service_name || '' };
		} else if (t === 'http' || t === 'h2') {
			node['http-opts'] = { path: tr.path || '', host: tr.host || '' };
		}
	}
	return node;
}

function splitHostPort(hp) {
	const raw = String(hp || '').trim();
	if (raw.charAt(0) === '[') {
		const end = raw.indexOf(']');
		if (end > 1 && raw.charAt(end + 1) === ':')
			return { host: raw.slice(1, end), port: raw.slice(end + 2) };
	}
	const colon = raw.lastIndexOf(':');
	if (colon > 0)
		return { host: raw.slice(0, colon), port: raw.slice(colon + 1) };
	return null;
}

function parseQueryString(qs) {
	const params = new URLSearchParams(qs || '');
	return params;
}

// Normalize a share link (including Shadowrocket variants) into a standard dae link.
function normalizeShareLink(rawLine, seq, options) {
	const line = String(rawLine || '').trim();
	const sep = line.indexOf('://');
	if (sep <= 0)
		return null;

	const rawScheme = line.slice(0, sep).toLowerCase();
	const scheme = rawScheme === 'hy2' ? 'hysteria2' : rawScheme;
	const allowed = buildProtocolSet(options);
	const known = [ 'ss', 'ssr', 'vmess', 'vless', 'trojan', 'tuic', 'hysteria2', 'anytls', 'socks5', 'socks' ];
	if (known.indexOf(scheme) < 0)
		return null;

	const canonType = scheme === 'socks' ? 'socks5' : scheme;
	if (!allowed[canonType]) {
		return {
			ok: false,
			name: canonType.toUpperCase() + '-' + seq,
			type: canonType,
			link: '',
			error: 'Unsupported protocol: ' + canonType
		};
	}

	if (canonType === 'vmess') {
		try {
			const payload = JSON.parse(utf8FromBase64(line.slice(sep + 3)));
			const name = String(payload.ps || ('VMess-' + seq));
			if (!payload.add)
				throw new Error('Missing server address');
			return { ok: true, name: name, type: 'vmess', link: line, error: '' };
		} catch (e) {
			return { ok: false, name: 'VMess-' + seq, type: 'vmess', link: '', error: 'Invalid vmess payload' };
		}
	}

	if (canonType === 'ssr') {
		let name = 'SSR-' + seq;
		try {
			const dec = utf8FromBase64(line.slice(sep + 3));
			const m = dec.match(/(?:^|[?&])remarks=([^&]+)/);
			if (m) name = utf8FromBase64(m[1]) || name;
		} catch (e) {}
		return { ok: true, name: name, type: 'ssr', link: line, error: '' };
	}

	let hashIdx = line.indexOf('#');
	let name = '';
	const withoutHash = hashIdx >= 0 ? line.slice(0, hashIdx) : line;
	if (hashIdx >= 0) {
		try { name = decodeURIComponent(line.slice(hashIdx + 1)); }
		catch (e) { name = line.slice(hashIdx + 1); }
	}
	const qIdx = withoutHash.indexOf('?');
	const authority = withoutHash.slice(sep + 3, qIdx >= 0 ? qIdx : withoutHash.length);
	const queryStr = qIdx >= 0 ? withoutHash.slice(qIdx + 1) : '';
	const origQ = parseQueryString(queryStr);
	if (!name && origQ.get('remarks'))
		name = origQ.get('remarks');

	// Shadowrocket base64-encoded authority for vless://BASE64?tls=1&pbk=...
	if (canonType === 'vless' && authority.indexOf('@') < 0 && authority.indexOf(':') < 0) {
		try {
			const dec = utf8FromBase64(authority);
			const at = dec.lastIndexOf('@');
			if (at > 0) {
				const userPart = dec.slice(0, at);
				const hp = splitHostPort(dec.slice(at + 1));
				if (hp) {
					const colon = userPart.lastIndexOf(':');
					const uuid = colon >= 0 ? userPart.slice(colon + 1) : userPart;
					const q = new URLSearchParams();
					q.set('encryption', 'none');
					q.set('type', 'tcp');
					if (origQ.get('pbk')) {
						q.set('security', 'reality');
						q.set('pbk', origQ.get('pbk'));
						setIf(q, 'sid', origQ.get('sid'));
					} else if (origQ.get('tls') === '1') {
						q.set('security', 'tls');
					}
					setIf(q, 'sni', origQ.get('peer') || origQ.get('sni'));
					setIf(q, 'flow', origQ.get('xtls') === '2' ? 'xtls-rprx-vision' : origQ.get('flow'));
					setIf(q, 'fp', origQ.get('fp'));
					const finalName = name || ('VLESS-' + hp.host + ':' + hp.port);
					const norm = 'vless://' + encodeURIComponent(uuid) + '@' + endpoint(hp.host, hp.port) +
						'?' + q.toString() + '#' + encodeURIComponent(finalName);
					return { ok: true, name: finalName, type: 'vless', link: norm, error: '' };
				}
			}
		} catch (e) {}
	}

	// Shadowrocket query parameter normalization (peer -> sni, obfs=grpc/ws)
	let finalLink = rawScheme === 'hy2' ? 'hysteria2://' + line.slice(sep + 3) : line;
	const hasSR = origQ.has('peer') || origQ.has('obfs') || origQ.has('obfsParam') || origQ.has('tfo');
	if (hasSR && [ 'vless', 'trojan', 'ss', 'hysteria2', 'anytls' ].indexOf(canonType) >= 0) {
		const q = new URLSearchParams();
		origQ.forEach(function(val, key) {
			if ([ 'peer', 'obfs', 'obfsParam', 'path', 'tfo', 'remarks' ].indexOf(key) < 0)
				q.append(key, val);
		});
		setIf(q, 'sni', origQ.get('sni') || origQ.get('peer'));
		const obfs = String(origQ.get('obfs') || '').toLowerCase();
		if (obfs === 'grpc') {
			q.set('type', 'grpc');
			setIf(q, 'serviceName', origQ.get('path'));
			setIf(q, 'authority', origQ.get('obfsParam'));
		} else if (obfs === 'websocket' || obfs === 'ws') {
			q.set('type', 'ws');
			setIf(q, 'path', origQ.get('path'));
			setIf(q, 'host', origQ.get('obfsParam'));
		} else {
			setIf(q, 'path', origQ.get('path'));
		}
		const frag = name ? '#' + encodeURIComponent(name) : '';
		finalLink = canonType + '://' + authority + (q.toString() ? '?' + q.toString() : '') + frag;
	}

	if (!name) {
		const hostPart = authority.indexOf('@') >= 0 ? authority.slice(authority.lastIndexOf('@') + 1) : authority;
		name = canonType.toUpperCase() + '-' + (hostPart || seq);
	}
	return { ok: true, name: name, type: canonType, link: finalLink, error: '' };
}

function compileExcludeRegex(expr) {
	const raw = String(expr || '').trim();
	if (!raw)
		return null;
	// Drop empty alternation branches so a trailing '|' never matches everything.
	const parts = raw.split('|').map(function(s) { return s.trim(); }).filter(Boolean);
	if (!parts.length)
		return null;
	return new RegExp(parts.join('|'), 'i');
}

function parseUserInfoHeader(hdr) {
	const text = String(hdr || '').trim();
	if (!text)
		return null;
	const out = { upload: 0, download: 0, total: 0, expire: 0 };
	let found = false;
	text.split(';').forEach(function(part) {
		const eq = part.indexOf('=');
		if (eq <= 0) return;
		const key = part.slice(0, eq).trim().toLowerCase();
		const val = parseInt(part.slice(eq + 1).trim(), 10);
		if (!isFinite(val) || val < 0) return;
		if (Object.prototype.hasOwnProperty.call(out, key)) {
			out[key] = val;
			found = true;
		}
	});
	return found ? out : null;
}

function parseSubscription(rawText, yamlLoad, options) {
	const trimmed = String(rawText || '').trim();
	if (!trimmed)
		throw new Error('Subscription content is empty');

	const opts = options || {};
	const excludeRe = compileExcludeRegex(opts.excludeRegex);
	let format = '';
	let rawItems = [];

	// 1. Sing-box JSON (`{"outbounds": [...]}`)
	if (trimmed.charAt(0) === '{') {
		try {
			const doc = JSON.parse(trimmed);
			if (doc && Array.isArray(doc.outbounds)) {
				const proxies = doc.outbounds.map(singboxOutboundToProxy).filter(Boolean);
				if (proxies.length) {
					format = 'singbox';
					rawItems = proxies.map(function(p) { return { kind: 'proxy', proxy: p }; });
				}
			}
		} catch (e) {}
	}

	// 2. Clash / Mihomo YAML (`proxies:`)
	if (!format && typeof yamlLoad === 'function') {
		try {
			const doc = yamlLoad(trimmed);
			if (doc && Array.isArray(doc.proxies) && doc.proxies.length) {
				format = 'clash';
				rawItems = doc.proxies.map(function(p) { return { kind: 'proxy', proxy: p }; });
			}
		} catch (e) {
			// Fall through to Base64 / URI only if text does not look like broken YAML with `proxies:`
			if (/^\s*proxies\s*:/m.test(trimmed))
				throw e;
		}
	}

	// 3. Base64 or plain share-link URI list
	if (!format) {
		let decoded = trimmed;
		let isB64 = false;
		if (trimmed.indexOf('://') < 0) {
			try {
				const cand = utf8FromBase64(trimmed);
				if (cand.indexOf('://') >= 0) {
					decoded = cand;
					isB64 = true;
				}
			} catch (e) {}
		}
		const lines = decoded.split(/\r?\n/);
		const parsed = [];
		for (let i = 0; i < lines.length; i++) {
			const ln = lines[i].trim();
			if (!ln || ln.charAt(0) === '#') continue;
			const item = normalizeShareLink(ln, i + 1, opts);
			if (item) parsed.push({ kind: 'result', result: item });
		}
		if (parsed.length) {
			format = isB64 ? 'base64' : 'uri';
			rawItems = parsed;
		}
	}

	if (!format)
		throw new Error('No recognized nodes found (supports Clash YAML, Sing-box JSON, Base64, and share links)');

	let ignoredInfo = 0;
	let excludedCount = 0;
	const results = [];
	rawItems.forEach(function(entry) {
		const res = entry.kind === 'proxy' ? convertProxy(entry.proxy, opts) : entry.result;
		if (isMetadataProxy({ name: res.name })) {
			ignoredInfo++;
			return;
		}
		if (excludeRe && excludeRe.test(res.name)) {
			excludedCount++;
			return;
		}
		results.push(res);
	});

	return {
		format: format,
		results: results,
		ignoredInfo: ignoredInfo,
		excludedCount: excludedCount,
		totalDetected: rawItems.length
	};
}

function normalizeLink(link) {
	const value = String(link || '').trim();
	if (value.indexOf('vmess://') === 0) {
		try {
			const payload = JSON.parse(utf8FromBase64(value.slice(8)));
			delete payload.ps;
			return 'vmess://' + utf8Base64(JSON.stringify(payload));
		} catch (e) {}
	}
	return value.replace(/#.*$/, '');
}

const api = {
	DEFAULT_PROTOCOLS: DEFAULT_PROTOCOLS,
	convertProxy: convertProxy,
	convertProxies: convertProxies,
	isMetadataProxy: isMetadataProxy,
	normalizeLink: normalizeLink,
	normalizeShareLink: normalizeShareLink,
	parseUserInfoHeader: parseUserInfoHeader,
	parseSubscription: parseSubscription
};

if (typeof module !== 'undefined' && module.exports)
	module.exports = api;

if (typeof baseclass !== 'undefined')
	return baseclass.extend(api);

return api;
