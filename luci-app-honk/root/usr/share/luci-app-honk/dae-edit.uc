#!/usr/bin/ucode
// SPDX-License-Identifier: GPL-3.0-only
// Used by the honk rpcd plugin to add entries to a config. Prints the new file.
//   dae-edit.uc nodes <config> <tag prefix>    share links on stdin
//   dae-edit.uc insert <config> <block>        ready-made entry on stdin
//   dae-edit.uc count <config>                 number of node entries

'use strict';

import * as fs from 'fs';
import { blockEntries, groupNames, insertEntries } from './dae_blocks.uc';

const SCHEMES = /^(vless|vmess|ss|ssr|tuic|trojan|hysteria2|hy2|socks5|http|https):\/\//;

// The name the core gives an untagged link, or '' when the link has none.
function linkName(link) {
	let hash = index(link, '#');
	if (hash >= 0)
		return trim(replace(substr(link, hash + 1), /%([0-9A-Fa-f]{2})/g, (m, h) => chr(hex(h))));
	if (substr(link, 0, 8) != 'vmess://') return '';
	try {
		let raw = replace(replace(substr(link, 8), /-/g, '+'), /_/g, '/');
		while (length(raw) % 4) raw += '=';
		return trim(json(b64dec(raw)).ps || '');
	} catch (e) {
		return '';
	}
}

let mode = ARGV[0], cfg = fs.readfile(ARGV[1]);
if (cfg == null) exit(1);

if (mode == 'count') {
	print(length(blockEntries(cfg, 'node')), '\n');
} else if (mode == 'insert') {
	print(insertEntries(cfg, ARGV[2], rtrim(fs.stdin.read('all'), '\n')));
} else if (mode == 'nodes') {
	// The core refuses a node named like a group or a built-in outbound.
	let taken = { direct: true, block: true };
	for (let g in groupNames(cfg)) taken[g] = true;
	let lines = [];
	for (let link in split(fs.stdin.read('all'), '\n')) {
		link = trim(link);
		if (!match(link, SCHEMES)) continue;
		// dae strings have no escapes; the core would drop the node silently.
		if (index(link, "'") >= 0) exit(2);
		let name = linkName(link);
		// A tag replaces the link's own name, which group filters match on.
		push(lines, (name && !taken[name])
			? sprintf("    '%s'", link)
			: sprintf("    %s%03d: '%s'", ARGV[2], length(lines) + 1, link));
	}
	if (!length(lines)) exit(2);
	print(insertEntries(cfg, 'node', join('\n', lines)));
} else {
	exit(64);
}
