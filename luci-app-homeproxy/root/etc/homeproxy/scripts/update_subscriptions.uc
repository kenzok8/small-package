#!/usr/bin/ucode
/*
 * SPDX-License-Identifier: GPL-2.0-only
 *
 * Copyright (C) 2023 ImmortalWrt.org
 */

'use strict';

import { md5 } from 'digest';
import { mkdtemp, open, readfile, rmdir, unlink } from 'fs';
import { connect } from 'ubus';
import { cursor } from 'uci';

import {
	getTime, isBinary, isEmpty, normalizeList, shellQuote,
	reconcileUrltestNodes, reserveUniqueLabel, synchronizeNodeLabels, RUN_DIR
} from 'homeproxy';
import { realityFingerprint } from 'protocol';
import { decodeSubscription, parseSubscriptionNode } from 'subscription_parser';

/* UCI config start */
const uci = cursor();

const uciconfig = 'homeproxy';
uci.load(uciconfig);

const uciinfra = 'infra',
      ucinode = 'node',
      ucisubscription = 'subscription';

const allow_insecure = uci.get(uciconfig, ucisubscription, 'allow_insecure') || '0',
      filter_mode = uci.get(uciconfig, ucisubscription, 'filter_nodes') || 'disabled',
      filter_keywords = normalizeList(uci.get(uciconfig, ucisubscription, 'filter_keywords')),
      packet_encoding = uci.get(uciconfig, ucisubscription, 'packet_encoding') || 'xudp',
      subscription_urls = normalizeList(uci.get(uciconfig, ucisubscription, 'subscription_url')),
      user_agent = uci.get(uciconfig, ucisubscription, 'user_agent'),
      via_proxy = uci.get(uciconfig, ucisubscription, 'update_via_proxy') || '0';
const mixed_port = int(uci.get(uciconfig, uciinfra, 'mixed_port')) || 5330;
const update_proxy = (via_proxy === '1') ? `http://127.0.0.1:${mixed_port}` : null;
const service_running = system('/etc/init.d/homeproxy running >/dev/null 2>&1') === 0;

/* UCI config end */

/* Common var start */
const node_cache = {},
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

function compileFilters() {
	let patterns = [], seen = {};
	if (filter_mode !== 'disabled') {
		for (let keyword in filter_keywords) {
			if (seen[keyword])
				continue;
			seen[keyword] = true;
			try {
				push(patterns, regexp(keyword));
			} catch (e) {
				log('Ignoring an invalid subscription filter expression.');
			}
		}
	}
	return patterns;
}

const filters = compileFilters();

function filter_check(name) {
	if (isEmpty(name) || filter_mode === 'disabled' || !length(filter_keywords))
		return false;

	for (let pattern in filters)
		if (match(name, pattern))
			return filter_mode !== 'whitelist';
	return filter_mode === 'whitelist';
}

function values_equal(left, right) {
	if (left in [null, '', 'nil'] && right in [null, '', 'nil'])
		return true;
	return sprintf('%J', left) === sprintf('%J', right);
}

function fetchSubscription(url, ua, proxyUrl) {
	if (!url || type(url) !== 'string')
		return { error: 'invalid URL' };

	if (!ua)
		ua = 'homeproxy';

	const maxSize = 4 * 1024 * 1024;
	const proxyArg = proxyUrl ? `--proxy ${shellQuote(proxyUrl)} ` : '';
	const dir = mkdtemp(RUN_DIR + '/subscription.XXXXXX');
	if (!dir)
		return { error: 'failed to prepare download directory' };
	const path = dir + '/download';
	const exitcode = system(
		`/usr/bin/curl -fsSL --compressed --retry 3 --retry-all-errors --retry-delay 1 ` +
		`--connect-timeout 10 --max-time 60 --max-filesize ${maxSize} ` +
		`${proxyArg}-A ${shellQuote(ua)} -o ${shellQuote(path)} -- ${shellQuote(url)} 2>/dev/null`
	);
	const output = exitcode === 0 ? readfile(path, maxSize + 1) : null;
	unlink(path);
	rmdir(dir);
	if (exitcode === 63 || length(output) > maxSize)
		return { error: 'response exceeds 4 MiB' };
	if (exitcode !== 0)
		return { error: sprintf('curl exit %d', exitcode) };
	if (output === null)
		return { error: 'failed to read response' };
	if (isBinary(output))
		return { error: 'response is not text' };
	const content = trim(output);
	return content ? { content } : { error: 'empty response' };
};
function collectSubscriptions() {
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
		const seen_configs = {};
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

			const nodes = decodeSubscription(response.content, true);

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
						config = parseSubscriptionNode(node, sing_features, reject_node);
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
					} else if (seen_configs[confHash]) {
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
						seen_configs[confHash] = true;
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

}

function main() {
	collectSubscriptions();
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
	if (save_failed) {
		log('Failed to stage all subscription nodes. Existing configuration preserved.');
		return false;
	}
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
