/*
 * SPDX-License-Identifier: GPL-2.0-only
 *
 * Copyright (C) 2023 ImmortalWrt.org
 */

import { writefile } from 'fs';
import { md5 } from 'digest';
import { urldecode, urldecode_params } from 'luci.http';

/* Global variables start */
export const HP_DIR = '/etc/homeproxy';
export const RUN_DIR = '/var/run/homeproxy';
/* Global variables end */

export function rejectConfig(message) {
	warn('Configuration rejected. ' + message + '\n');
	exit(2);
}

/* Utilities start */
/* Kanged from luci-app-commands */
export function shellQuote(s) {
	return `'${replace(s, "'", "'\\''")}'`;
};

export function isBinary(str) {
	for (let off = 0, byte = ord(str); off < length(str); byte = ord(str, ++off))
		if (byte <= 8 || (byte >= 14 && byte <= 31))
			return true;

	return false;
};

export function getTime(epoch) {
	const local_time = localtime(epoch);
	return replace(replace(sprintf(
		'%d-%2d-%2d@%2d:%2d:%2d',
		local_time.year,
		local_time.mon,
		local_time.mday,
		local_time.hour,
		local_time.min,
		local_time.sec
	), ' ', '0'), '@', ' ');

};

/* Utilities end */

/* String helper start */
export function isEmpty(res) {
	return !res || res === 'nil' || (type(res) in ['array', 'object'] && length(res) === 0);
};

export function normalizeList(value) {
	if (isEmpty(value))
		return [];
	return (type(value) === 'array') ? value : [value];
};

export function normalizeDomainList(content) {
	let domains = [], seen = {};

	for (let domain in split(content || '', /[\r\n]+/)) {
		domain = lc(replace(trim(domain), /^\.+|\.+$/g, ''));
		if (!domain || (domain in seen))
			continue;

		seen[domain] = true;
		push(domains, domain);
	}

	return domains;
};

export function domainListPath(id) {
	return `${HP_DIR}/diversion/${id}.txt`;
};

export function splitDomainList(domains) {
	let suffixes = [], keywords = [];
	for (let domain in domains)
		push(match(domain, /\./) ? suffixes : keywords, domain);
	return { suffixes, keywords };
};

// Match only against earlier groups, preserving LuCI's conflict order.
// Suffixes need only their label boundaries. Keywords still match substrings.
export function findDomainGroupConflict(groups) {
	let exact = {}, descendants = {}, entries = [], keywords = [];
	for (let group in groups) {
		for (let value in group.suffixes) {
			let right = descendants[value];
			for (let key = value; index(key, '.') >= 0; key = substr(key, index(key, '.') + 1)) {
				const candidate = exact[key];
				if (candidate && (!right || candidate.order < right.order))
					right = candidate;
			}
			for (let keyword in keywords) {
				if (right && right.order < keyword.order)
					break;
				if (index(value, keyword.value) >= 0) {
					right = keyword;
					break;
				}
			}
			if (right)
				return { left: { group: group.id, value }, right };
		}
		for (let value in group.keywords)
			for (let right in entries)
				if (index(right.value, value) >= 0 || index(value, right.value) >= 0)
					return { left: { group: group.id, value }, right };

		for (let value in group.suffixes) {
			const entry = { group: group.id, value, order: length(entries) };
			push(entries, entry);
			exact[value] = entry;
			for (let key = value; index(key, '.') >= 0; key = substr(key, index(key, '.') + 1))
				descendants[key] ??= entry;
		}
		for (let value in group.keywords) {
			const entry = { group: group.id, value, order: length(entries) };
			push(entries, entry);
			push(keywords, entry);
		}
	}
	return null;
};

export function resolveLanPolicy(uci, config) {
	const mainlandMode = (uci.get(config, 'config', 'routing_mode') || 'bypass_mainland_china') ===
		'bypass_mainland_china';
	const listMode = mainlandMode && uci.get(config, 'control', 'lan_whitelist_mode') === '1';

	return {
		mode: listMode ? 'mainland_list' : (mainlandMode ? 'mainland_default' : 'global'),
		use_direct_list: !listMode,
		use_proxy_list: mainlandMode,
		use_rule_proxy_list: listMode,
		restrict_to_list: listMode
	};
};

export function reserveUniqueLabel(used, label, fallback) {
	let base = trim(label || '') || fallback;
	let candidate = base;
	let suffix = 2;

	while (used[candidate])
		candidate = `${base} (${suffix++})`;
	used[candidate] = true;

	return candidate;
};

export function createNodeLabelRegistry() {
	return {
		'direct-out': true,
		'main-out': true,
		'tailscale-out': true
	};
};

export function synchronizeNodeLabels(uci, config, include) {
	const used = createNodeLabelRegistry();
	let changed = 0;

	uci.foreach(config, 'node', (section) => {
		if (type(include) === 'function' && !include(section))
			return;

		const label = reserveUniqueLabel(used, section.label, section['.name']);
		if (section.label !== label) {
			uci.set(config, section['.name'], 'label', label);
			changed++;
		}
	});

	return { changed, used };
};

export function filterExistingNodes(uci, config, value, onRemove) {
	let nodes = normalizeList(value);
	let result = [], seen = {};

	for (let node in nodes) {
		if (isEmpty(node) || seen[node])
			continue;
		seen[node] = true;

		if (uci.get(config, node) !== 'node') {
			if (type(onRemove) === 'function')
				onRemove(node);
			continue;
		}

		push(result, node);
	}

	return result;
};

export function reconcileUrltestNodes(uci, config, logger) {
	let changed = false, removed = 0;

	function log(message) {
		if (type(logger) === 'function')
			logger(message);
	}

	function reconcileList(section, option) {
		const current = uci.get(config, section, option);
		const normalized = normalizeList(current);
		let unavailable = 0;
		const available = filterExistingNodes(uci, config, normalized, () => unavailable++);
		if (unavailable) {
			removed += unavailable;
			log(sprintf('Removed %d unavailable URLTest nodes from %s.%s.', unavailable, section, option));
		}

		if (sprintf('%J', normalized) !== sprintf('%J', available)) {
			if (length(available))
				uci.set(config, section, option, available);
			else
				uci.delete(config, section, option);
			changed = true;
		}

		return available;
	}

	const mainNodes = reconcileList('config', 'main_urltest_nodes');
	uci.foreach(config, 'domain_route', (section) => {
		reconcileList(section['.name'], 'urltest_nodes');
	});
	const mainNode = uci.get(config, 'config', 'main_node');
	const emptyGroup = mainNode === 'urltest' && !length(mainNodes);
	const missingNode = !isEmpty(mainNode) && mainNode !== 'urltest' && uci.get(config, mainNode) !== 'node';
	if (emptyGroup || missingNode) {
		const fallback = uci.get_first(config, 'node') || 'nil';
		uci.set(config, 'config', 'main_node', fallback);
		changed = true;
		const reason = emptyGroup ? 'Main URLTest group is empty' :
			(fallback === 'nil' ? 'Main node is unavailable' : `Main node ${mainNode} is unavailable`);
		log(reason + (fallback === 'nil' ? '; disabling the client.' : `; switching to node ${fallback}.`));
	}

	return {
		changed,
		removed
	};
};

export function strToBool(str) {
	return (str === '1') || null;
};

export function strToInt(str) {
	return !isEmpty(str) ? (int(str) || null) : null;
};

export function strToTime(str) {
	return !isEmpty(str) ? (str + 's') : null;
};

function removeBlankAttrs(value) {
	if (type(value) === 'array') {
		let result = [];
		for (let item in value)
			if (item !== null && item !== '')
				push(result, removeBlankAttrs(item));
		return result;
	}
	if (type(value) !== 'object')
		return value;

	let result = {};
	for (let key, item in value) {
		// An explicit empty packet encoding disables XUDP.
		if (item === null || (item === '' && !(key === 'packet_encoding' && value.type in ['vless', 'vmess'])))
			continue;
		result[key] = removeBlankAttrs(item);
	}
	return result;
}

export function writeConfig(path, config) {
	const content = sprintf('%.J\n', removeBlankAttrs(config));
	return writefile(path, content) === length(content);
}

export function validateHostname(hostname) {
	return (match(hostname, /^[a-zA-Z0-9_]+$/) != null ||
		(match(hostname, /^[a-zA-Z0-9_][a-zA-Z0-9_%-.]*[a-zA-Z0-9]$/) &&
			match(hostname, /[^0-9.]/)));
};

export function validation(datatype, data) {
	if (!datatype || !data)
		return null;

	const ret = system(`/sbin/validate_data ${shellQuote(datatype)} ${shellQuote(data)} 2>/dev/null`);
	return (ret === 0);
};
/* String helper end */

/* String parser start */
export function decodeBase64Str(str) {
	if (isEmpty(str))
		return null;

	str = trim(str);
	str = replace(str, '_', '/');
	str = replace(str, '-', '+');

	const padding = length(str) % 4;
	if (padding)
		str = str + substr('====', padding);

	return b64dec(str);
};

export function parseURL(url) {
	if (type(url) !== 'string')
		return null;

	const services = {
		http: '80',
		https: '443'
	};

	const objurl = {};

	objurl.href = url;

	url = replace(url, /#(.+)$/, (_, val) => {
		objurl.hash = val;
		return '';
	});

	url = replace(url, /^(\w[A-Za-z0-9\+\-\.]+):/, (_, val) => {
		objurl.protocol = val;
		return '';
	});

	url = replace(url, /\?(.+)/, (_, val) => {
		objurl.search = val;
		objurl.searchParams = urldecode_params(val);
		return '';
	});

	url = replace(url, /^\/\/([^\/]+)/, (_, val) => {
		val = replace(val, /^([^@]+)@/, (_, val) => {
			objurl.userinfo = val;
			return '';
		});

		val = replace(val, /:(\d+)$/, (_, val) => {
			objurl.port = val;
			return '';
		});

		if (validation('ip4addr', val) ||
		    validation('ip6addr', replace(val, /\[|\]/g, '')) ||
		    validation('hostname', val))
			objurl.hostname = val;

		return '';
	});

	objurl.pathname = url || '/';

	if (!objurl.protocol || !objurl.hostname)
		return null;

	if (objurl.userinfo) {
		objurl.userinfo = replace(objurl.userinfo, /:(.+)$/, (_, val) => {
			objurl.password = val;
			return '';
		});

		if (match(objurl.userinfo, /^[A-Za-z0-9+_.%~=-]+$/)) {
			objurl.username = objurl.userinfo;
			delete objurl.userinfo;
		} else {
			delete objurl.userinfo;
			delete objurl.password;
		}
	};

	if (!objurl.port)
		objurl.port = services[objurl.protocol];

	objurl.host = objurl.hostname + (objurl.port ? `:${objurl.port}` : '');
	objurl.origin = `${objurl.protocol}://${objurl.host}`;

	return objurl;
};
/* String parser end */

export function getSubscriptionGroups(uci, config) {
	let groups = [], seen = {};
	for (let suburl in normalizeList(uci.get(config, 'subscription', 'subscription_url'))) {
		const hash = md5(replace(suburl, /#.*$/, ''));
		if (seen[hash])
			continue;
		seen[hash] = true;

		const fragment = match(suburl, /#(.*)$/);
		let title = suburl;
		if (fragment && fragment[1]) {
			try {
				title = urldecode(fragment[1]);
			} catch (e) {
				title = fragment[1];
			}
		} else {
			const url = parseURL(suburl);
			title = url ? lc(url.hostname) : suburl;
		}
		push(groups, { hash, title });
	}
	return groups;
};

export function createNodeOutboundTags(uci, config) {
	const used = createNodeLabelRegistry();
	uci.foreach(config, 'domain_route', (section) => {
		used[`domain-${section['.name']}-urltest`] = true;
	});
	let groups = {}, tags = {};
	for (let group in getSubscriptionGroups(uci, config))
		groups[group.hash] = group.title;

	uci.foreach(config, 'node', (section) => {
		const id = section['.name'];
		const group = groups[section.grouphash];
		const label = trim(section.label || '') || `cfg-${id}-out`;
		tags[id] = reserveUniqueLabel(used, group ? `<${group}> ${label}` : label, `cfg-${id}-out`);
	});
	return tags;
};

export function parseECHConfig(value) {
	if (isEmpty(value) || value in ['0', 'false', 'none'])
		return {};
	const query = match(value, /^(([^+]+)\+)?((https|udp):\/\/.+)$/);
	if (query) {
		const server = parseURL(query[3]);
		if (!server || server.username || server.password || server.hash ||
		    (query[2] && !validateHostname(query[2])))
			die('Invalid ECH DNS query settings.');
		return { tls_ech: '1', tls_ech_query_server_name: query[2], tls_ech_query_server: query[3] };
	}
	if (!match(value, /^[A-Za-z0-9+\/]+={0,2}$/) || !length(b64dec(value) || ''))
		die('Invalid ECH configuration.');
	return {
		tls_ech: '1',
		tls_ech_config: ['-----BEGIN ECH CONFIGS-----', value, '-----END ECH CONFIGS-----']
	};
};

export function addECHDNS(config, node, resolver) {
	if (node.tls !== '1' || node.tls_ech !== '1' || isEmpty(node.tls_ech_query_server) ||
	    !isEmpty(node.tls_ech_config) || !isEmpty(node.tls_ech_config_path))
		return;
	const server = parseURL(node.tls_ech_query_server);
	const name = node.tls_ech_query_server_name || node.tls_sni || node.address;
	if (!server || !(server.protocol in ['https', 'udp']) || !validateHostname(name))
		die('Invalid ECH DNS query settings.');
	const tag = 'ech-dns-' + md5(node.tls_ech_query_server);
	config.dns.rules ||= [];
	for (let rule in config.dns.rules)
		if (rule.query_type?.[0] === 'HTTPS' && rule.domain?.[0] === name) {
			if (rule.server !== tag)
				die(sprintf('Conflicting ECH DNS servers for %s.', name));
			return;
		}
	if (!length(filter(config.dns.servers, (item) => item.tag === tag)))
		push(config.dns.servers, {
			tag,
			type: server.protocol,
			server: replace(server.hostname, /\[|\]/g, ''),
			server_port: strToInt(server.port),
			path: server.protocol === 'https' ? server.pathname + (server.search ? '?' + server.search : '') : null,
			domain_resolver: resolver
		});
	unshift(config.dns.rules, { domain: [name], query_type: ['HTTPS'], action: 'route', server: tag });
};
