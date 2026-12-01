#!/usr/bin/ucode
// SPDX-License-Identifier: GPL-3.0-only
// Concurrent TCPing speedtest for honk enabled subscriptions & manual nodes.
// Supports both LuCI-managed UCI sections and direct /etc/honk/config.dae parsing.
// SSR is intentionally excluded because honk-core does not support ShadowsocksR.

'use strict';

import * as fs from 'fs';
import * as sock from 'socket';

const CONFIG_DAE = '/etc/honk/config.dae';
const MAX_NODES = 120;
const CONCURRENCY = 8;
const TIMEOUT_MS = 2500;
const INFO_RE = /官网|剩余|流量|套餐|免费|订阅|到期|过期|重置|直连|续费|应急|公告|通知|网址|客服|Expire|Traffic/i;

const REGION_RULES = [
	['HK', /🇭🇰|HK|Hong\s*Kong|香港|港/i],
	['TW', /🇹🇼|TW|Taiwan|台湾|台灣|台|新北|台北|彰化/i],
	['JP', /🇯🇵|JP|Japan|日本|东京|大阪|埼玉/i],
	['SG', /🇸🇬|SG|Singapore|新加坡|狮城/i],
	['US', /🇺🇸|US|United\s*States|美国|美|硅谷|洛杉矶|西雅图|圣何塞/i],
	['KR', /🇰🇷|KR|Korea|韩国|首尔|韩/i],
	['DE', /🇩🇪|DE|Germany|德国|法兰克福/i],
	['UK', /🇬🇧|UK|GB|Britain|英国|伦敦/i]
];

function nowMs() {
	let c = clock(true);
	return c[0] * 1000 + int(c[1] / 1000000);
}

function urlDecode(s) {
	if (!s) return '';
	let out = replace(s, /\+/g, ' ');
	return replace(out, /%([0-9A-Fa-f]{2})/g, function(m, h) {
		return chr(hex(h));
	});
}

function safeB64Dec(s) {
	if (!s) return null;
	let clean = replace(replace(replace(trim(s), /\s+/g, ''), /-/g, '+'), /_/g, '/');
	let mod = length(clean) % 4;
	if (mod == 2) clean += '==';
	else if (mod == 3) clean += '=';
	else if (mod == 1) return null;
	return b64dec(clean);
}

function detectRegion(name) {
	for (let r in REGION_RULES) {
		if (match(name || '', r[1]))
			return r[0];
	}
	return '';
}

function parseHostPort(authority) {
	if (!authority) return null;
	let at = rindex(authority, '@');
	let hp = at >= 0 ? substr(authority, at + 1) : authority;
	let host = '', portStr = '';
	if (substr(hp, 0, 1) == '[') {
		let close = index(hp, ']');
		if (close < 0) return null;
		host = substr(hp, 1, close - 1);
		let rest = substr(hp, close + 1);
		if (substr(rest, 0, 1) == ':')
			portStr = substr(rest, 1);
	} else {
		let colon = rindex(hp, ':');
		if (colon < 0) return null;
		host = substr(hp, 0, colon);
		portStr = substr(hp, colon + 1);
	}
	let port = int(portStr);
	if (!host || port <= 0 || port > 65535)
		return null;
	return { host, port };
}

function parseNodeUri(line, source, fallbackTag) {
	let s = trim(line || '');
	if (!s || substr(s, 0, 1) == '#') return null;
	let sep = index(s, '://');
	if (sep <= 0) return null;
	let proto = lc(substr(s, 0, sep));
	let rest = substr(s, sep + 3);

	if (proto == 'vmess') {
		let raw = safeB64Dec(rest);
		if (!raw) return null;
		let obj;
		try { obj = json(raw); } catch (e) { return null; }
		if (type(obj) != 'object' || !obj.add || !obj.port) return null;
		let port = int(obj.port);
		if (port <= 0 || port > 65535) return null;
		let name = trim(obj.ps || fallbackTag || (obj.add + ':' + port));
		return { name, proto: 'vmess', host: '' + obj.add, port, source };
	}

	if (!(proto in ['ss', 'vless', 'trojan', 'hysteria2', 'hy2', 'tuic', 'anytls', 'socks5', 'juicity']))
		return null;

	let hash = index(rest, '#');
	let name = hash >= 0 ? trim(urlDecode(substr(rest, hash + 1))) : '';
	let body = hash >= 0 ? substr(rest, 0, hash) : rest;
	let q = index(body, '?');
	let auth = q >= 0 ? substr(body, 0, q) : body;
	let slash = index(auth, '/');
	if (slash >= 0) auth = substr(auth, 0, slash);

	if (proto == 'ss' && index(auth, '@') < 0) {
		let dec = safeB64Dec(auth);
		if (dec) auth = dec;
	}
	let hp = parseHostPort(auth);
	if (!hp) return null;
	if (proto == 'hy2') proto = 'hysteria2';
	if (!name) name = fallbackTag || (hp.host + ':' + hp.port);
	return { name, proto, host: hp.host, port: hp.port, source };
}

function readSubContent(url, tag) {
	if (substr(url, 0, 7) == 'file://') {
		let p = substr(url, 7);
		if (substr(p, 0, 1) != '/')
			p = '/etc/honk/' + p;
		return fs.readfile(p);
	}
	if (tag) {
		let cached = fs.readfile('/etc/honk/subscriptions/' + tag + '.sub');
		if (cached && length(trim(cached)) > 0)
			return cached;
	}
	if (match(url, /^https?:\/\//)) {
		if (match(url, /['\r\n]/)) return null;
		let cmd = fs.stat('/usr/bin/curl')
			? "curl -4 -fsSL --connect-timeout 5 --max-time 8 -A 'honk' '" + url + "' 2>/dev/null"
			: "uclient-fetch -q -T 8 -U 'honk' -O - '" + url + "' 2>/dev/null";
		let proc = fs.popen(cmd, 'r');
		if (!proc) return null;
		let data = proc.read('all');
		proc.close();
		return data;
	}
	return null;
}

function extractLines(raw) {
	if (!raw) return [];
	let trimmed = trim(raw);
	if (!trimmed) return [];
	if (index(trimmed, '://') < 0) {
		let dec = safeB64Dec(trimmed);
		if (dec && index(dec, '://') >= 0)
			trimmed = dec;
	}
	return split(replace(trimmed, /\r\n/g, '\n'), '\n');
}

function parseDaeBlock(content, blockName) {
	let out = [];
	if (!content) return out;
	let inb = false;
	for (let raw in split(replace(content, /\r\n/g, '\n'), '\n')) {
		let line = trim(replace(raw, /#.*$/, ''));
		if (!inb) {
			if (match(line, regexp('^' + blockName + '\\s*\\{')))
				inb = true;
			continue;
		}
		if (substr(line, 0, 1) == '}') {
			inb = false;
			continue;
		}
		if (!line) continue;
		let tag = '', val = line;
		let m = match(line, /^([A-Za-z0-9_]+)\s*:\s*(.+)$/);
		if (m && substr(line, 0, 1) != "'" && substr(line, 0, 1) != '"') {
			tag = m[1];
			val = trim(m[2]);
		}
		val = replace(val, /^['"]|['"]$/g, '');
		if (val) push(out, { tag, val });
	}
	return out;
}

let nodes = [];
let skippedInfo = 0;
let subErrors = [];

let srcNodes = [];
let srcSubs = [];
let rawCfg = fs.readfile(CONFIG_DAE);
if (rawCfg) {
	srcNodes = parseDaeBlock(rawCfg, 'node');
	srcSubs = parseDaeBlock(rawCfg, 'subscription');
}

for (let entry in srcNodes) {
	if (length(nodes) >= MAX_NODES) break;
	let item = parseNodeUri(entry.val, 'manual', entry.tag || '');
	if (!item) continue;
	item.region = detectRegion(item.name);
	push(nodes, item);
}

for (let entry in srcSubs) {
	if (length(nodes) >= MAX_NODES) break;
	let tag = entry.tag || 'sub';
	let raw = readSubContent(entry.val, tag);
	if (!raw) {
		push(subErrors, tag);
		continue;
	}
	let lines = extractLines(raw);
	for (let line in lines) {
		if (length(nodes) >= MAX_NODES) break;
		let item = parseNodeUri(line, tag, '');
		if (!item) continue;
		if (match(item.name, INFO_RE)) {
			skippedInfo++;
			continue;
		}
		item.region = detectRegion(item.name);
		push(nodes, item);
	}
}

// Direct concurrent UDP DNS A-record resolver to bypass local/upstream Fake-IP (198.18/15).
function buildDnsQuery(id, host) {
	let pkt = chr((id >> 8) & 0xff, id & 0xff, 0x01, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00);
	for (let lbl in split(host, '.')) {
		if (!length(lbl) || length(lbl) > 63) return null;
		pkt += chr(length(lbl)) + lbl;
	}
	return pkt + chr(0x00, 0x00, 0x01, 0x00, 0x01);
}

function skipDnsName(buf, off) {
	let len = length(buf);
	while (off < len) {
		let b = ord(buf, off);
		if (b == 0) return off + 1;
		if ((b & 0xc0) == 0xc0) return off + 2;
		off += 1 + b;
	}
	return len;
}

function parseDnsReply(buf) {
	if (!buf || length(buf) < 12) return null;
	let id = (ord(buf, 0) << 8) | ord(buf, 1);
	let qd = (ord(buf, 4) << 8) | ord(buf, 5);
	let an = (ord(buf, 6) << 8) | ord(buf, 7);
	let off = 12;
	for (let i = 0; i < qd; i++) {
		off = skipDnsName(buf, off) + 4;
		if (off > length(buf)) return null;
	}
	for (let i = 0; i < an; i++) {
		off = skipDnsName(buf, off);
		if (off + 10 > length(buf)) break;
		let rtype = (ord(buf, off) << 8) | ord(buf, off + 1);
		let rdlen = (ord(buf, off + 8) << 8) | ord(buf, off + 9);
		off += 10;
		if (off + rdlen > length(buf)) break;
		if (rtype == 1 && rdlen == 4) {
			let ip = sprintf('%d.%d.%d.%d', ord(buf, off), ord(buf, off + 1), ord(buf, off + 2), ord(buf, off + 3));
			if (!match(ip, /^198\.1[89]\./))
				return { id, ip };
		}
		off += rdlen;
	}
	return { id, ip: null };
}

function resolveBatchPublicDns(hosts, server) {
	let res = {};
	if (!length(hosts)) return res;
	let s = sock.create(sock.AF_INET, sock.SOCK_DGRAM | sock.SOCK_NONBLOCK, 0);
	if (!s) return res;
	// DSCP 4 (TOS 16) hits honk's `dscp(4) -> direct(must)` rule.
	s.setopt(0, 1, 16);
	let idToHost = {};
	let txid = 1000;
	let dst = { family: sock.AF_INET, address: server, port: 53 };
	s.connect(dst);
	let expected = 0;
	for (let h in hosts) {
		let pkt = buildDnsQuery(txid, h);
		if (!pkt) continue;
		idToHost['' + txid] = h;
		s.send(pkt);
		txid++;
		expected++;
	}
	let deadline = nowMs() + 1200;
	let got = 0;
	while (got < expected) {
		let left = deadline - nowMs();
		if (left <= 0) break;
		let ready = sock.poll(left, [s, sock.POLLIN]);
		if (!ready || !length(ready) || !(ready[0][1] & sock.POLLIN))
			break;
		while (true) {
			let buf = s.recv(512);
			if (!buf) break;
			let r = parseDnsReply(buf);
			if (r && exists(idToHost, '' + r.id)) {
				let host = idToHost['' + r.id];
				delete idToHost['' + r.id];
				got++;
				if (r.ip) res[host] = r.ip;
			}
		}
	}
	s.close();
	return res;
}

let addrCache = {};
let domainHosts = [];
let seenDomain = {};
for (let n in nodes) {
	if (match(n.host, /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/) || index(n.host, ':') >= 0) {
		if (!exists(addrCache, n.host)) {
			let ai = sock.addrinfo(n.host, n.port, { family: sock.AF_UNSPEC, socktype: sock.SOCK_STREAM });
			addrCache[n.host] = (ai && length(ai)) ? ai[0] : null;
		}
	} else if (!exists(seenDomain, n.host)) {
		seenDomain[n.host] = true;
		push(domainHosts, n.host);
	}
}

let resolved = resolveBatchPublicDns(domainHosts, '119.29.29.29');
let missing = filter(domainHosts, h => !resolved[h]);
if (length(missing)) {
	let retry = resolveBatchPublicDns(missing, '223.5.5.5');
	for (let h in retry) resolved[h] = retry[h];
}
for (let h in domainHosts) {
	if (resolved[h]) {
		addrCache[h] = { family: sock.AF_INET, protocol: 0, addr: { address: resolved[h] } };
	} else {
		let ai = sock.addrinfo(h, 443, { family: sock.AF_INET, socktype: sock.SOCK_STREAM });
		let cand = (ai && length(ai)) ? ai[0] : null;
		if (cand && match(cand.addr.address, /^198\.1[89]\./))
			cand = null;
		addrCache[h] = cand;
	}
}

let pending = [];
let nextIdx = 0;

function launchMore() {
	while (length(pending) < CONCURRENCY && nextIdx < length(nodes)) {
		let n = nodes[nextIdx++];
		let base = addrCache[n.host];
		if (!base) {
			n.ok = false;
			n.ms = -1;
			continue;
		}
		let addr = { family: base.family, address: base.addr.address, port: n.port };
		let s = sock.create(base.family, sock.SOCK_STREAM | sock.SOCK_NONBLOCK, base.protocol);
		if (!s) {
			n.ok = false;
			n.ms = -1;
			continue;
		}
		// Mark DSCP 4 (TOS/TCLASS 16) so honk's `dscp(4) -> direct(must)` measures true remote RTT.
		if (base.family == sock.AF_INET)
			s.setopt(0, 1, 16);
		else if (base.family == sock.AF_INET6)
			s.setopt(41, 67, 16);
		let t0 = nowMs();
		let r = s.connect(addr);
		if (r === true) {
			n.ok = true;
			n.ms = max(1, nowMs() - t0);
			s.close();
		} else {
			push(pending, { node: n, sock: s, start: t0 });
		}
	}
}

launchMore();
while (length(pending) > 0) {
	let now = nowMs();
	let minLeft = TIMEOUT_MS;
	let pollArgs = [];
	for (let p in pending) {
		let left = TIMEOUT_MS - (now - p.start);
		if (left < minLeft) minLeft = left;
		push(pollArgs, [p.sock, sock.POLLOUT | sock.POLLERR | sock.POLLHUP]);
	}
	if (minLeft < 20) minLeft = 20;
	let ready = sock.poll(minLeft, ...pollArgs) || [];
	let after = nowMs();
	let still = [];
	for (let p in pending) {
		let revents = 0;
		for (let r in ready) {
			if (r && r[0] == p.sock) {
				revents = r[1] || 0;
				break;
			}
		}
		if (revents != 0) {
			let soerr = p.sock.getopt(sock.SOL_SOCKET, sock.SO_ERROR);
			if (soerr === 0 && !(revents & (sock.POLLERR | sock.POLLHUP))) {
				p.node.ok = true;
				p.node.ms = max(1, after - p.start);
			} else {
				p.node.ok = false;
				p.node.ms = -1;
			}
			p.sock.close();
		} else if (after - p.start >= TIMEOUT_MS) {
			p.node.ok = false;
			p.node.ms = -1;
			p.sock.close();
		} else {
			push(still, p);
		}
	}
	pending = still;
	launchMore();
}

let okCount = 0, failCount = 0, udpCount = 0;
for (let n in nodes) {
	if (n.ok) {
		okCount++;
	} else if (n.proto == 'hysteria2' || n.proto == 'tuic' || n.proto == 'juicity') {
		n.udp_only = true;
		udpCount++;
	} else {
		failCount++;
	}
}

sort(nodes, function(a, b) {
	let ra = a.ok ? 0 : (a.udp_only ? 1 : 2);
	let rb = b.ok ? 0 : (b.udp_only ? 1 : 2);
	if (ra != rb) return ra - rb;
	if (a.ok && b.ok) return a.ms - b.ms;
	return (a.name < b.name) ? -1 : ((a.name > b.name) ? 1 : 0);
});

printf('%J\n', {
	total: length(nodes),
	ok: okCount,
	udp_only: udpCount,
	fail: failCount,
	skipped_info: skippedInfo,
	sub_errors: subErrors,
	nodes
});
