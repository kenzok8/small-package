#!/usr/bin/ucode
/* compile_mihomo.uc — single-pass in-memory mihomo/Smart config compiler.
 * Replaces 50+ sequential yq/sed/awk/uci forks with 1x yq->JSON + 1x ucode pass.
 * Usage: ucode compile_mihomo.uc <source-yaml-or-json> <output-json>
 * clashoo/compile 是等价的 Rust 版，优先使用；改这里必须同步改那边。
 */
'use strict';

import { readfile, writefile, stat, popen, rename, unlink, access } from 'fs';
import { cursor } from 'uci';

const src_path = ARGV[0] || '';
const out_path = ARGV[1] || '';

if (!length(src_path) || !length(out_path)) {
	warn("usage: compile_mihomo.uc <src> <out>\n");
	exit(1);
}

const uci = cursor();
const reload_candidate = (getenv('CLASHOO_RELOAD_CANDIDATE') || '0') == '1';
const effective_udp_mode = getenv('CLASHOO_EFFECTIVE_UDP_MODE') || '';
const has_tun_device = getenv('CLASHOO_HAS_TUN_DEVICE') != '0';
const bootstrap_flag_file = getenv('CLASHOO_BOOTSTRAP_FLAG') || '/var/run/clashoo_bootstrap_pending';

function b(v, def) {
	if (v == null || v == '') return def === true;
	if (v === true || v == '1' || v == 'true' || v == 'TRUE' || v == 'yes' || v == 'on') return true;
	if (v === false || v == '0' || v == 'false' || v == 'FALSE' || v == 'no' || v == 'off') return false;
	return def === true;
}

function i(v, d) {
	if (v == null || v == '') return d;
	let n = int(v);
	return n != null ? n : d;
}

function s(v, d) {
	let t = trim(v != null ? (v + '') : '');
	return length(t) ? t : (d != null ? d : '');
}

function a(k) { return uci.get('clashoo', 'config', k); }
function ab(k, d) { return b(a(k), d); }

function quote_sh(str) {
	return "'" + replace(str, "'", "'\\''") + "'";
}

function is_domestic_dns(val) {
	let u = lc(s(val, ''));
	return match(u, /223\.5\.5\.5|223\.6\.6\.6|119\.29\.29\.29|119\.28\.28\.28|114\.114\.114\.114|180\.184\.|1\.2\.4\.8|doh\.pub|alidns|dns\.pub|dnspod|onedns/) != null;
}

function dns_scheme(protocol) {
	switch (lc(trim(protocol || ''))) {
	case '':
	case 'none':                     return '';
	case 'udp': case 'udp://':       return 'udp://';
	case 'tcp': case 'tcp://':       return 'tcp://';
	case 'dot': case 'tls': case 'tls://':     return 'tls://';
	case 'doh': case 'https': case 'https://': return 'https://';
	case 'doq': case 'quic': case 'quic://':   return 'quic://';
	default:                         return protocol;
	}
}

function dns_server(address, protocol, port) {
	let addr = trim(address || '');
	if (!length(addr)) return null;
	if (match(addr, /^[A-Za-z][A-Za-z0-9+.-]*:\/\//)) return addr;
	let prefix = dns_scheme(protocol);
	let pt = trim(port || '');
	return length(pt) ? (prefix + addr + ':' + pt) : (prefix + addr);
}

function parse_source(path) {
	let raw = readfile(path);
	if (raw == null || !length(trim(raw))) {
		warn("source config is missing or empty\n");
		exit(2);
	}
	let first = substr(trim(raw), 0, 1);
	if (first == '{') {
		let parsed = json(raw);
		if (type(parsed) == 'object')
			return parsed;
	}
	// Normalize legacy top-level capitalized Clash keys if present before single yq pass.
	let input_path = path;
	let tmp_legacy = null;
	if (match(raw, /(^|\n)(Proxy|Proxy Group|Rule|proxy-provider|rule-provider):/)) {
		let fixed = replace(raw, /(^|\n)Proxy Group:/g, '$1proxy-groups:');
		fixed = replace(fixed, /(^|\n)proxy-provider:/g, '$1proxy-providers:');
		fixed = replace(fixed, /(^|\n)Proxy:/g, '$1proxies:');
		fixed = replace(fixed, /(^|\n)Rule:/g, '$1rules:');
		fixed = replace(fixed, /(^|\n)rule-provider:/g, '$1rule-providers:');
		tmp_legacy = out_path + '.legacy.' + time();
		if (writefile(tmp_legacy, fixed) != null)
			input_path = tmp_legacy;
	}
	// Single yq invocation: explode YAML merge anchors and emit JSON.
	let expr = (index(raw, '<<') >= 0) ? 'explode(.)' : '.';
	let cmd = sprintf("yq -M -o=json e %s %s 2>/dev/null", quote_sh(expr), quote_sh(input_path));
	let p = popen(cmd, 'r');
	if (!p) {
		if (tmp_legacy) unlink(tmp_legacy);
		warn("failed to run yq\n");
		exit(3);
	}
	let buf = '', chunk;
	while ((chunk = p.read(65536)))
		buf += chunk;
	let rc = p.close();
	if (tmp_legacy) unlink(tmp_legacy);
	if (rc != 0 || !length(buf)) {
		warn("yq parse failed\n");
		exit(3);
	}
	let doc = json(buf);
	if (type(doc) != 'object') {
		warn("parsed config is not a YAML mapping\n");
		exit(4);
	}
	return doc;
}

function has_valid_mmdb() {
	let st = stat('/etc/clashoo/geoip.metadb');
	if (st && st.size >= 1000000) return true;
	st = stat('/etc/clashoo/Country.mmdb');
	if (st && st.size >= 2000000) return true;
	return false;
}

function has_valid_asn() {
	for (let p in ['/etc/clashoo/ASN.mmdb', '/etc/clashoo/GeoLite2-ASN.mmdb']) {
		let st = stat(p);
		if (st && st.size >= 500000) return true;
	}
	return false;
}
function has_valid_geosite() {
	for (let p in ['/etc/clashoo/GeoSite.dat', '/etc/clashoo/geosite.dat']) {
		let st = stat(p);
		if (st && st.size >= 2000000) return true;
	}
	return false;
}

function domain_matches_suffix(key, domain) {
	let kl = length(key), dl = length(domain);
	if (!kl || dl < kl) return false;
	if (domain == key) return true;
	if (substr(domain, dl - kl) != key) return false;
	return substr(domain, dl - kl - 1, 1) == '.';
}

function derive_node_dns_policy(src_dns, proxies) {
	if (type(src_dns) != 'object' || type(src_dns['nameserver-policy']) != 'object')
		return {};
	if (type(proxies) != 'array' || !length(proxies))
		return {};
	let domains = [], seen = {};
	for (let pr in proxies) {
		if (type(pr) != 'object' || type(pr.server) != 'string' || !length(pr.server))
			continue;
		let d = lc(pr.server);
		if (seen[d]) continue;
		seen[d] = true;
		push(domains, d);
	}
	if (!length(domains)) return {};
	let res = {};
	for (let k, v in src_dns['nameserver-policy']) {
		if (type(k) != 'string' || !length(k)) continue;
		let low = lc(k);
		let is_pat = match(low, /^[+*]?\./) != null;
		let dom = replace(replace(replace(low, /^\+\./, ''), /^\*\./, ''), /^\./, '');
		for (let cand in domains) {
			if (is_pat ? domain_matches_suffix(dom, cand) : (cand == low)) {
				res[k] = v;
				break;
			}
		}
	}
	return res;
}

function adapt_loopback_proxy_dns(dns_obj, uci_proxy_ns) {
	if (!ab('dns_loopback_compat', false)) return;
	if (type(dns_obj['proxy-server-nameserver']) != 'array') return;
	let listen = s(dns_obj.listen, '');
	let m = match(listen, /^(.*):([0-9]+)$/);
	if (!m) return;
	let host = lc(trim(m[1])), old_port = m[2];
	let host_re = null;
	if (host == '' || host == '0.0.0.0' || host == '[::]' || host == '::')
		host_re = '(localhost|127(\\.[0-9]{1,3}){3}|\\[?::1\\]?)';
	else if (host == 'localhost')
		host_re = 'localhost';
	else if (match(host, /^127(\.[0-9]{1,3}){3}$/))
		host_re = replace(host, /\./g, '\\.');
	else if (host == '[::1]' || host == '::1')
		host_re = '\\[?::1\\]?';
	else
		return;

	let pat = regexp('^([A-Za-z][A-Za-z0-9+.-]*://)?' + host_re + ':' + old_port + '($|[/#?])', 'i');
	let matched = false;
	let kept = [];
	for (let srv in dns_obj['proxy-server-nameserver']) {
		if (type(srv) == 'string' && match(srv, pat))
			matched = true;
		else
			push(kept, srv);
	}
	if (!matched) return;
	let repl = [];
	for (let r in (uci_proxy_ns || []))
		if (type(r) == 'string' && !match(r, pat))
			push(repl, r);
	if (!length(repl)) repl = ['tls://1.1.1.1:853'];
	for (let r in repl)
		if (index(kept, r) < 0)
			push(kept, r);
	dns_obj['proxy-server-nameserver'] = kept;
}

function remap_system_dns(val) {
	if (val == 'system') return '223.5.5.5';
	if (type(val) == 'array') {
		for (let idx = 0; idx < length(val); idx++)
			val[idx] = remap_system_dns(val[idx]);
	} else if (type(val) == 'object') {
		for (let k in keys(val))
			val[k] = remap_system_dns(val[k]);
	}
	return val;
}

function fake_ip_as_rule(f) {
	f = trim(f || '');
	if (!length(f)) return null;
	if (match(f, /,(fake-ip|real-ip)$/)) return f;
	if (index(f, ',') >= 0) return f + ',real-ip';
	if (f == 'geosite:cn') return 'RULE-SET,cn_domain,real-ip';
	if (match(f, /^geosite:/)) return 'GEOSITE,' + substr(f, 8) + ',real-ip';
	if (match(f, /^rule-set:/)) return 'RULE-SET,' + substr(f, 9) + ',real-ip';
	if (match(f, /^\+\./)) return 'DOMAIN-SUFFIX,' + substr(f, 2) + ',real-ip';
	if (match(f, /\*/)) return 'DOMAIN-WILDCARD,' + f + ',real-ip';
	return 'DOMAIN,' + f + ',real-ip';
}

const LANDING_TEST_PORT = 17899;

function resolve_primary_group(doc) {
	let cached = s(a('primary_proxy_group'), '');
	let groups = type(doc['proxy-groups']) == 'array' ? doc['proxy-groups'] : [];
	if (length(cached)) {
		for (let g in groups)
			if (type(g) == 'object' && g.name == cached)
				return cached;
	}
	for (let g in groups) {
		if (type(g) != 'object' || !length(g.name || '')) continue;
		if (g.type == 'select' && !match(g.name, /直连|DIRECT|广告|REJECT|拦截|隐私/i))
			return g.name;
	}
	for (let g in groups)
		if (type(g) == 'object' && length(g.name || ''))
			return g.name;
	return 'GLOBAL';
}

function strip_geo_strings_in_dns(dns_obj, drop_mmdb, drop_geosite) {
	if (type(dns_obj) != 'object') return;
	if (drop_mmdb && type(dns_obj['fallback-filter']) == 'object') {
		delete dns_obj['fallback-filter'].geoip;
		delete dns_obj['fallback-filter']['geoip-code'];
	}
	if (drop_geosite) {
		if (type(dns_obj['fallback-filter']) == 'object')
			delete dns_obj['fallback-filter'].geosite;
		if (type(dns_obj['nameserver-policy']) == 'object') {
			for (let k in keys(dns_obj['nameserver-policy']))
				if (match(lc(k), /^geosite:/))
					delete dns_obj['nameserver-policy'][k];
		}
		if (type(dns_obj['fake-ip-filter']) == 'array') {
			let kept = [];
			for (let item in dns_obj['fake-ip-filter'])
				if (type(item) != 'string' || !match(lc(item), /^(geosite:|geosite,)/))
					push(kept, item);
			dns_obj['fake-ip-filter'] = kept;
		}
	}
}

// 家宽落地的匹配项：域名或公网地址；内网地址不收，按设备走家宽还要防火墙配合
function landing_matcher(v) {
	v = trim(v || '');
	if (!length(v) || match(v, /[,()[:space:]]/)) return null;
	let parts = split(v, '/'), ip = iptoarr(parts[0]);
	if (!ip) return index(v, '/') < 0 && index(v, ':') < 0 ? { rule: 'DOMAIN-SUFFIX,' + v } : null;
	let bits = length(ip) == 4 ? 32 : 128, len = bits;
	if (length(parts) > 1) {
		if (length(parts) > 2 || !match(parts[1], /^[0-9]{1,3}$/) || +parts[1] > bits) return null;
		len = +parts[1];
	}
	let lan = bits == 32
		? (ip[0] == 10 || (ip[0] == 172 && ip[1] >= 16 && ip[1] <= 31) || (ip[0] == 192 && ip[1] == 168))
		: ((ip[0] & 0xfe) == 0xfc || (ip[0] == 0xfe && (ip[1] & 0xc0) == 0x80));
	return lan ? null : { rule: 'IP-CIDR,' + parts[0] + '/' + len, ip: true };
}

// 家宽落地：指定流量先走前置策略组，再从家宽节点出去；连不上就报错，不会改走别的出口
function add_landing(doc, primary) {
	let sec = uci.get_all('clashoo', 'landing');
	if (!sec || !b(sec.enabled, false)) return null;
	let kind = trim(sec.type || ''), server = trim(sec.server || ''), port = trim(sec.port || '');
	if (!(kind in ['socks5', 'http', 'ss']) || !length(server) || !match(port, /^[0-9]{1,5}$/) || +port < 1 || +port > 65535)
		return null;
	if (type(doc.proxies) != 'array') doc.proxies = [];
	let groups = type(doc['proxy-groups']) == 'array' ? doc['proxy-groups'] : [];
	let used = {};
	for (let list in [doc.proxies, groups])
		for (let p in list)
			if (type(p) == 'object' && type(p.name) == 'string') used[p.name] = true;
	let front = trim(sec.front || '');
	if (!length(front) || !used[front]) front = primary;
	let target = '家宽落地';
	while (used[target]) target += '_';

	// GLOBAL 含全部节点，拿它当前置会绕回自己；没有可用前置时宁可拒绝
	if (!used[front]) target = 'REJECT';
	else {
		let node = { name: target, type: kind, server: server, port: +port };
		if (kind == 'ss') node.cipher = trim(sec.cipher || '');
		else {
			if (length(sec.username || '')) node.username = sec.username;
			if (b(sec.tls, false)) node.tls = true;
		}
		if (kind == 'ss' || length(sec.password || '')) node.password = sec.password || '';
		node['dialer-proxy'] = front;
		push(doc.proxies, node);
		for (let g in groups) {
			if (type(g) != 'object' || !(g['include-all'] === true || g['include-all-proxies'] === true)) continue;
			g['exclude-filter'] = (length(g['exclude-filter'] || '') ? g['exclude-filter'] + '`' : '') + '^' + target + '$';
		}
		if (type(doc.listeners) != 'array') doc.listeners = [];
		push(doc.listeners, { name: 'clashoo-landing-test', type: 'mixed', listen: '127.0.0.1', port: LANDING_TEST_PORT, users: [], proxy: target });
	}

	let out = { target: target, groups: {}, targets: [] };
	for (let g in (type(sec.group) == 'array' ? sec.group : [sec.group]))
		if (length(g || '') && used[g]) out.groups[g] = true;
	for (let v in (type(sec.match) == 'array' ? sec.match : [sec.match])) {
		let m = landing_matcher(v);
		if (!m) continue;
		push(out.targets, 'AND,((NETWORK,UDP),(' + m.rule + ')),REJECT');
		push(out.targets, m.rule + ',' + target + (m.ip ? ',no-resolve' : ''));
	}
	return out;
}

// 原本交给这些策略组的规则改走家宽；UDP 先拒绝，否则会落到后面的规则从别处出去
function landing_rules(rules, landing) {
	let out = [];
	for (let r in rules) {
		let parts = type(r) == 'string' ? split(r, ',') : [], i = length(parts) - 1;
		while (i > 0 && lc(trim(parts[i])) in ['no-resolve', 'src']) i--;
		if (i < 1 || !landing.groups[trim(parts[i])] || uc(trim(parts[0])) == 'SUB-RULE') {
			push(out, r);
			continue;
		}
		let tail = i + 1 < length(parts) ? ',' + join(',', slice(parts, i + 1)) : '';
		let head = trim(join(',', slice(parts, 0, i)));
		if (uc(head) == 'MATCH') {
			// 内核自己的请求（DNS 等）照旧，免得家宽一断连没选中的网站也解析不了
			push(out, 'IN-TYPE,INNER,' + trim(parts[i]), 'NETWORK,UDP,REJECT');
		} else if (length(split(head, '(')) != length(split(head, ')'))) {
			// 括号不成对的正则没法包进 AND，内核会拒绝整份配置；宁可拦掉
			push(out, head + ',REJECT' + tail);
			continue;
		} else push(out, 'AND,((NETWORK,UDP),(' + head + tail + ')),REJECT');
		push(out, head + ',' + landing.target + tail);
	}
	return out;
}

/* ────────────────────── Main Single-Pass Pipeline ────────────────────── */

const doc = parse_source(src_path);

// Core-only mode: run imported config verbatim (just serialize cleanly).
if (ab('core_only', false)) {
	let tmp_out = out_path + '.tmp.' + time();
	if (writefile(tmp_out, sprintf('%J', doc)) == null || !rename(tmp_out, out_path)) {
		unlink(tmp_out);
		exit(5);
	}
	exit(0);
}

const orig_dns = type(doc.dns) == 'object' ? doc.dns : {};
const core_id = i(a('core'), 2);
const tcp_mode = s(a('tcp_mode'), 'redirect');
const udp_mode = s(a('udp_mode'), 'tproxy');
// 防火墙降级时 TUN 必须一起关，否则 auto-route 抢走流量
const tun_enabled = has_tun_device && (ab('tun_mode', false) || tcp_mode == 'tun' || udp_mode == 'tun');
const enable_ipv6 = ab('enable_ipv6', false);
const ipv6_proxy = ab('ipv6_proxy', false);
const leak_protect = ab('dns_leak_protect', true);
const enhanced_mode = s(a('enhanced_mode'), 'fake-ip');
const dns_port = i(a('listen_port'), 1053);

// 1. Basic ports, control plane & router-optimized engine defaults
let v;
v = i(a('http_port'));   if (v != null) doc['port'] = v;
v = i(a('socks_port'));  if (v != null) doc['socks-port'] = v;
v = i(a('redir_port'));  if (v != null) doc['redir-port'] = v;
v = i(a('mixed_port'));  if (v != null) doc['mixed-port'] = v;
v = i(a('tproxy_port')); if (v != null) doc['tproxy-port'] = v;

v = s(a('bind_addr'), '');
// 订阅可能自带 127.0.0.1，会让局域网设备连不上，必须覆盖
doc['bind-address'] = length(v) ? v : '*';

v = s(a('p_mode'), 'rule');
if (v == 'script') v = 'rule';
doc['mode'] = v;

doc['log-level'] = s(a('level'), 'warning');
doc['allow-lan'] = ab('allow_lan', true);
doc['ipv6'] = enable_ipv6;
doc['routing-mark'] = 6666;
doc['external-controller'] = '0.0.0.0:' + i(a('dash_port'), 9090);
doc['external-ui'] = './dashboard';
doc['secret'] = s(a('dash_pass'), '');

v = s(a('interf'), '');
if (length(v) && v != '0') doc['interface-name'] = v;

// Router engine performance defaults (huge CPU/RAM/latency wins on OpenWrt)
if (doc['find-process-mode'] == null) doc['find-process-mode'] = 'off';
if (doc['tcp-concurrent'] == null) doc['tcp-concurrent'] = true;
if (doc['unified-delay'] == null) doc['unified-delay'] = true;
if (doc['keep-alive-idle'] == null) doc['keep-alive-idle'] = 15;
if (doc['keep-alive-interval'] == null) doc['keep-alive-interval'] = 15;
doc['geodata-loader'] = s(a('geodata_loader'), 'memconservative');

// 2. TUN block
let acl_enabled = false;
uci.foreach('clashoo', 'lan_acl', function(sec) {
	if (b(sec.enabled, true)) acl_enabled = true;
});
if (!ab('acl_migrated', true)) {
	let ac = i(a('access_control'), 0);
	acl_enabled = (ac == 1 || ac == 2);
}
let tun_acl = tun_enabled && acl_enabled;
let tun_bypass_cn = tun_enabled && (ab('bypass_china', true) || ab('bypass_china_ipv6', true));

doc.tun = {
	enable: tun_enabled,
	stack: s(a('stack'), 'mixed'),
	'auto-route': true,
	'auto-redirect': !(tun_acl || tun_bypass_cn),
	'auto-detect-interface': true
};
let tun_mtu = a('tun_mtu');
if (tun_mtu != null && length(trim(tun_mtu + '')))
	doc.tun.mtu = int(tun_mtu);
// Auto-enable TUN GSO on Linux >= 6.2 unless explicitly disabled (2-4x TUN throughput, zero RAM cost).
let tun_gso_opt = a('tun_gso');
let enable_tun_gso = false;
if (tun_gso_opt != null && length(trim(tun_gso_opt + ''))) {
	enable_tun_gso = b(tun_gso_opt, false);
} else if (tun_enabled) {
	let rel = trim(readfile('/proc/sys/kernel/osrelease') || '');
	let km = match(rel, /^([0-9]+)\.([0-9]+)/);
	if (km && (int(km[1]) > 6 || (int(km[1]) == 6 && int(km[2]) >= 2)))
		enable_tun_gso = true;
}
if (enable_tun_gso) {
	doc.tun.gso = true;
	doc.tun['gso-max-size'] = i(a('tun_gso_max_size'), 65536);
}
if (tun_enabled && ab('tun_dns_hijack', true))
	doc.tun['dns-hijack'] = ['any:53', 'tcp://any:53'];

// 3. Collect UCI DNS servers & policies once
let uci_dns_roles = {};
uci.foreach('clashoo', 'dnsservers', function(sec) {
	if (sec.enabled != null && !b(sec.enabled, true)) return;
	let role = s(sec.ser_type, 'nameserver');
	let srv = dns_server(sec.ser_address, sec.protocol, sec.ser_port);
	if (!srv) return;
	if (!uci_dns_roles[role]) uci_dns_roles[role] = [];
	push(uci_dns_roles[role], srv);
});

let uci_bootstrap = a('default_nameserver');
if (uci_bootstrap == null) uci_bootstrap = a('defaul_nameserver');
if (type(uci_bootstrap) != 'array')
	uci_bootstrap = uci_bootstrap != null ? [uci_bootstrap] : ['223.5.5.5', '119.29.29.29'];

let uci_policies = {}, uci_proxy_policies = {};
let need_cn_rs = false;
uci.foreach('clashoo', 'dns_policy', function(sec) {
	if (sec.enabled != null && !b(sec.enabled, true)) return;
	let role = s(sec.policy_type, 'nameserver-policy');
	if (role != 'nameserver-policy' && role != 'proxy-server-nameserver-policy') return;
	let matcher = trim(sec.matcher || '');
	let srvs = sec.nameserver;
	if (type(srvs) != 'array') srvs = srvs != null ? [srvs] : [];
	if (!length(matcher) || !length(srvs)) return;
	if (matcher == 'geosite:cn') { matcher = 'rule-set:cn_domain'; need_cn_rs = true; }
	if (role == 'nameserver-policy') uci_policies[matcher] = srvs;
	else uci_proxy_policies[matcher] = srvs;
});

// Capture node-domain DNS policy before mutating orig_dns (issue #73)
let inherited_node_policy = derive_node_dns_policy(orig_dns, doc.proxies);

// Adapt stale loopback proxy-server-nameserver if enabled
adapt_loopback_proxy_dns(orig_dns, uci_dns_roles['proxy-server-nameserver'] || []);

// Determine managed vs user-authored DNS roles
let dns_role_fields = ['nameserver', 'proxy-server-nameserver', 'direct-nameserver',
	'default-nameserver', 'nameserver-policy', 'proxy-server-nameserver-policy', 'respect-rules'];
let is_managed_dns = orig_dns['x-clashoo-managed-dns'] === true;
if (!is_managed_dns) {
	let had_any = false;
	for (let f in dns_role_fields)
		if (orig_dns[f] != null) had_any = true;
	if (!had_any) is_managed_dns = true;
}

// Assemble final DNS block
let dns = type(doc.dns) == 'object' ? doc.dns : {};
doc.dns = dns;

dns.enable = ab('enable_dns', true);
if (dns['cache-algorithm'] == null) dns['cache-algorithm'] = 'arc';
dns.listen = ':' + dns_port;
dns['enhanced-mode'] = enhanced_mode;
dns['fake-ip-range'] = s(a('fake_ip_range'), '198.18.0.1/16');
dns.ipv6 = (leak_protect && !ipv6_proxy) ? false : enable_ipv6;
if (enhanced_mode == 'fake-ip' && dns.ipv6)
	dns['fake-ip-range6'] = s(a('fake_ip_range6'), 'fc00::/18');
else
	delete dns['fake-ip-range6'];

if (is_managed_dns)
	dns['x-clashoo-managed-dns'] = true;

// Inject missing or managed DNS roles from UCI
for (let role in ['default-nameserver', 'direct-nameserver', 'nameserver', 'proxy-server-nameserver', 'fallback']) {
	if (role == 'fallback' && enhanced_mode == 'fake-ip') {
		delete dns.fallback;
		continue;
	}
	let src_vals = (role == 'default-nameserver') ? uci_bootstrap : (uci_dns_roles[role] || []);
	if (!length(src_vals)) continue;
	if (is_managed_dns || dns[role] == null || (type(dns[role]) == 'array' && !length(dns[role])))
		dns[role] = src_vals;
}

// Merge nameserver-policy & proxy-server-nameserver-policy
if (length(keys(uci_policies)) && (is_managed_dns || type(dns['nameserver-policy']) != 'object'))
	dns['nameserver-policy'] = uci_policies;
if (length(keys(uci_proxy_policies)) && (is_managed_dns || type(dns['proxy-server-nameserver-policy']) != 'object'))
	dns['proxy-server-nameserver-policy'] = uci_proxy_policies;

// Inherit subscription node-domain policies into proxy-server-nameserver-policy
if (length(keys(inherited_node_policy))) {
	if (type(dns['proxy-server-nameserver-policy']) != 'object')
		dns['proxy-server-nameserver-policy'] = {};
	for (let k, v in inherited_node_policy)
		if (dns['proxy-server-nameserver-policy'][k] == null)
			dns['proxy-server-nameserver-policy'][k] = v;
}

// Remap any `geosite:cn` in nameserver-policy to bundled `rule-set:cn_domain`
if (type(dns['nameserver-policy']) != 'object')
	dns['nameserver-policy'] = {};
if (dns['nameserver-policy']['geosite:cn'] != null) {
	if (dns['nameserver-policy']['rule-set:cn_domain'] == null)
		dns['nameserver-policy']['rule-set:cn_domain'] = dns['nameserver-policy']['geosite:cn'];
	delete dns['nameserver-policy']['geosite:cn'];
}
if (dns['nameserver-policy']['rule-set:cn_domain'] == null) {
	let dom_ns = [];
	for (let srv in (uci_dns_roles['nameserver'] || []))
		if (is_domestic_dns(srv)) push(dom_ns, srv);
	if (!length(dom_ns))
		dom_ns = ['https://dns.alidns.com/dns-query', 'https://doh.pub/dns-query'];
	dns['nameserver-policy']['rule-set:cn_domain'] = dom_ns;
}
need_cn_rs = true;

// Direct LAN 53 hijack: route local .lan/.local/.arpa/DHCP domain queries back to local dnsmasq:53.
let lan_domain = s(uci.get('dhcp', '@dnsmasq[0]', 'domain'), 'lan');
let lan_matchers = ['+.lan', '+.local', '+.arpa', 'localhost'];
if (length(lan_domain) && lan_domain != 'lan')
	push(lan_matchers, '+.' + lan_domain);
// Forwarder mode (dnsmasq -> core) would loop back, so only when direct hijack is on.
if (ab('dns_direct_hijack', false)) {
	for (let lm in lan_matchers)
		if (dns['nameserver-policy'][lm] == null)
			dns['nameserver-policy'][lm] = ['127.0.0.1:53'];
}

// Closed-loop DNS leak protection
if (leak_protect) {
	// Disable browser/OS DoH canary & DDR discovery with NXDOMAIN (RFC 9462 / Mozilla / Apple).
	for (let canary in ['use-application-dns.net', 'mask.icloud.com', 'mask-h2.icloud.com', '_dns.resolver.arpa'])
		dns['nameserver-policy'][canary] = 'rcode://name_error';

	// Ensure default nameserver is overseas encrypted DNS (never domestic DNS for unmatched foreign domains).
	// DoT/DoQ upstreams would hit the DST-PORT,853,REJECT rule below under respect-rules.
	let usable_overseas = (srv) => !is_domestic_dns(srv) && !match(srv, /^(tls|quic):\/\/|:853(\/|#|$)/);
	let overseas = [];
	for (let srv in (uci_dns_roles['fallback'] || []))
		if (usable_overseas(srv)) push(overseas, srv);
	if (!length(overseas)) {
		for (let srv in (uci_dns_roles['proxy-server-nameserver'] || []))
			if (usable_overseas(srv)) push(overseas, srv);
	}
	if (!length(overseas))
		overseas = ['https://1.1.1.1/dns-query', 'https://8.8.8.8/dns-query'];
	dns.nameserver = overseas;
	dns['respect-rules'] = true;
} else {
	let respect = a('dns_respect_rules') == null ? true : ab('dns_respect_rules', true);
	if (respect && dns['respect-rules'] == null && dns['prefer-h3'] !== true)
		dns['respect-rules'] = true;
}

// mihomo requires proxy-server-nameserver whenever respect-rules or proxy-server-nameserver-policy is set
if ((dns['respect-rules'] === true || (type(dns['proxy-server-nameserver-policy']) == 'object' && length(keys(dns['proxy-server-nameserver-policy'])))) &&
	(type(dns['proxy-server-nameserver']) != 'array' || !length(dns['proxy-server-nameserver']))) {
	dns['proxy-server-nameserver'] = length(dns['default-nameserver'] || []) ? dns['default-nameserver'] : ['223.5.5.5', '119.29.29.29'];
}

// Fallback filter (wire UCI fallback_filter_ipcidr properly!)
if (enhanced_mode == 'fake-ip') {
	delete dns.fallback;
	dns['fallback-filter'] = { geoip: false };
} else {
	let ff = type(dns['fallback-filter']) == 'object' ? dns['fallback-filter'] : {};
	ff.geoip = ab('fallback_filter_geoip', false);
	let ipcidrs = a('fallback_filter_ipcidr');
	if (type(ipcidrs) == 'array' && length(ipcidrs))
		ff.ipcidr = ipcidrs;
	else if (type(ipcidrs) == 'string' && length(trim(ipcidrs)))
		ff.ipcidr = [trim(ipcidrs)];
	dns['fallback-filter'] = ff;
}

// ECS
let ecs = s(a('dns_ecs'), '');
if (length(ecs)) dns['edns-client-subnet'] = ecs;

// Remap `system` nameserver to avoid dnsmasq <-> core loopback deadlocks
remap_system_dns(dns);

// Fake-IP filter normalization & cn_domain whitelist guarantee
let filter_mode = s(a('fake_ip_filter_mode'), s(dns['fake-ip-filter-mode'], 'blacklist'));
if (filter_mode != 'blacklist') dns['fake-ip-filter-mode'] = filter_mode;
else delete dns['fake-ip-filter-mode'];

let uci_filters = a('fake_ip_filter');
if (type(uci_filters) != 'array') uci_filters = uci_filters != null ? [uci_filters] : [];

let raw_filters = (filter_mode != 'whitelist' && type(dns['fake-ip-filter']) == 'array' && length(dns['fake-ip-filter']))
	? dns['fake-ip-filter']
	: [];
// Merge UCI fake-ip-filter entries (skip bundled default blacklist entries in whitelist mode)
let bundled_blacklist = { '+.lan': true, '+.local': true, 'localhost.ptlogin2.qq.com': true, 'rule-set:cn_domain': true, 'geosite:cn': true };
for (let f in uci_filters) {
	f = trim(f || '');
	if (!length(f)) continue;
	if (filter_mode == 'whitelist' && bundled_blacklist[f]) continue;
	if (f == 'geosite:cn') f = 'rule-set:cn_domain';
	if (index(raw_filters, f) < 0)
		push(raw_filters, f);
}
if (filter_mode != 'whitelist') {
	let has_cn = false;
	for (let f in raw_filters)
		if (match(lc(f + ''), /cn_domain|geosite:cn/)) { has_cn = true; break; }
	// Put bundled local cn_domain near the front so cold-start DNS hits local cn.mrs in 0ms
	// without waiting for remote rule-providers to finish downloading.
	if (!has_cn) unshift(raw_filters, 'rule-set:cn_domain');
	// Carrier VoWiFi ePDG requires real IP resolution for IKEv2/IPsec tunnels.
	if (index(raw_filters, '+.3gppnetwork.org') < 0)
		push(raw_filters, '+.3gppnetwork.org');
	// Skip Fake-IP for DoH/DDR canary domains so nameserver-policy returns real NXDOMAIN.
	if (leak_protect) {
		for (let canary in ['use-application-dns.net', 'mask.icloud.com', 'mask-h2.icloud.com', '_dns.resolver.arpa'])
			if (index(raw_filters, canary) < 0)
				push(raw_filters, canary);
	}
}

// Convert/deduplicate fake-ip-filter entries according to filter_mode
let final_filters = [], f_seen = {};
for (let f in raw_filters) {
	f = trim(f != null ? (f + '') : '');
	if (!length(f)) continue;
	if (filter_mode == 'rule') {
		f = fake_ip_as_rule(f);
		if (!f) continue;
		if (index(f, 'RULE-SET,cn_domain,') == 0) need_cn_rs = true;
	} else {
		if (f == 'geosite:cn') { f = 'rule-set:cn_domain'; need_cn_rs = true; }
		else if (f == 'rule-set:cn_domain') need_cn_rs = true;
	}
	if (!f_seen[f]) {
		f_seen[f] = true;
		push(final_filters, f);
	}
}
dns['fake-ip-filter'] = final_filters;

// 4. Register bundled cn_domain rule-provider
if (need_cn_rs) {
	if (type(doc['rule-providers']) != 'object') doc['rule-providers'] = {};
	doc['rule-providers'].cn_domain = {
		type: 'file',
		path: './ruleset/cn.mrs',
		format: 'mrs',
		behavior: 'domain'
	};
}

// Prune fake-ip-filter references to non-existent rule-sets so mihomo never refuses to start
let rp_map = type(doc['rule-providers']) == 'object' ? doc['rule-providers'] : {};
let pruned_filters = [];
for (let entry in (dns['fake-ip-filter'] || [])) {
	let m = match(entry, /^(RULE-SET,|rule-set:)([^,]+)/);
	if (m && rp_map[m[2]] == null) continue;
	push(pruned_filters, entry);
}
dns['fake-ip-filter'] = pruned_filters;

// Drop legacy clashoo_cn_ip injection if present
if (type(doc['rule-providers']) == 'object' && type(doc['rule-providers'].clashoo_cn_ip) == 'object' &&
	doc['rule-providers'].clashoo_cn_ip.path == './ruleset/cn-ip.txt') {
	delete doc['rule-providers'].clashoo_cn_ip;
	if (type(doc.rules) == 'array') {
		let r2 = [];
		for (let r in doc.rules)
			if (r != 'RULE-SET,clashoo_cn_ip,DIRECT') push(r2, r);
		doc.rules = r2;
	}
}

// 5. Profile caching (fake-ip & selection cache default ON)
if (type(doc.profile) != 'object') doc.profile = {};
if (ab('selection_cache', true)) doc.profile['store-selected'] = true;
if (ab('fake_ip_cache', true)) doc.profile['store-fake-ip'] = true;

// 6. Authentication (fixed: active whenever enabled credential rows exist)
let auth_list = [];
uci.foreach('clashoo', 'authentication', function(sec) {
	if (sec.enabled != null && !b(sec.enabled, true)) return;
	let user = trim(sec.username || '');
	let pass = trim(sec.password || '');
	if (length(user)) push(auth_list, user + ':' + pass);
});
if (length(auth_list)) doc.authentication = auth_list;
// Clashoo's own checks and downloads use the local proxy port without credentials
if (type(doc.authentication) == 'array' && length(doc.authentication)) {
	let skip = type(doc['skip-auth-prefixes']) == 'array' ? doc['skip-auth-prefixes'] : [];
	for (let p in ['127.0.0.1/32', '::1/128'])
		if (index(skip, p) < 0) push(skip, p);
	doc['skip-auth-prefixes'] = skip;
}

// 7. Hosts
let hosts_map = type(doc.hosts) == 'object' ? doc.hosts : {};
uci.foreach('clashoo', 'hosts', function(sec) {
	if (sec.enabled != null && !b(sec.enabled, true)) return;
	let dom = trim(sec.adress || '');
	let ip = trim(sec.ip || '');
	if (length(dom) && length(ip)) hosts_map[dom] = ip;
});
if (length(keys(hosts_map))) doc.hosts = hosts_map;

// 8. Sniffer (respect existing user sniffer while backfilling missing per-protocol overrides)
if (ab('sniffer_streaming', true)) {
	if (type(doc.sniffer) != 'object') {
		doc.sniffer = {
			enable: true,
			'force-dns-mapping': true,
			'parse-pure-ip': true,
			sniff: {
				HTTP: { ports: [80, 8080], 'override-destination': true },
				TLS:  { ports: [443, 8443], 'override-destination': true },
				QUIC: { ports: [443, 8443], 'override-destination': true }
			},
			'force-domain': [
				'+.youtube.com', '+.googlevideo.com', '+.netflix.com',
				'+.nflxvideo.net', '+.disneyplus.com', '+.hulu.com', '+.hbomax.com'
			],
			'skip-domain': ['+.lan', '+.local']
		};
	} else if (doc.sniffer.enable !== false && doc.sniffer['override-destination'] !== false) {
		if (doc.sniffer['force-dns-mapping'] == null) doc.sniffer['force-dns-mapping'] = true;
		if (doc.sniffer['parse-pure-ip'] == null) doc.sniffer['parse-pure-ip'] = true;
		if (type(doc.sniffer.sniff) == 'object') {
			for (let proto in ['TLS', 'QUIC']) {
				if (type(doc.sniffer.sniff[proto]) == 'object' && doc.sniffer.sniff[proto]['override-destination'] == null)
					doc.sniffer.sniff[proto]['override-destination'] = true;
			}
		}
	}
}

// 9. Smart kernel injection / reversion
let smart_active = (core_id == 1) && ab('smart_auto_switch', false);
if (type(doc['proxy-groups']) == 'array') {
	let pri = s(a('smart_policy_priority'), '');
	let prefer_asn = ab('smart_prefer_asn', true);
	let use_lgbm = ab('smart_uselightgbm', true);
	let collect = ab('smart_collectdata', true);
	let rate = i(a('smart_collect_rate'), 1);

	for (let g in doc['proxy-groups']) {
		if (type(g) != 'object') continue;
		if (smart_active) {
			if (g.type == 'url-test' || g.type == 'load-balance' || g.type == 'smart') {
				g.type = 'smart';
				g['prefer-asn'] = prefer_asn;
				g.uselightgbm = use_lgbm;
				g.collectdata = collect;
				g['sample-rate'] = rate;
				if (length(pri)) g['policy-priority'] = pri;
				else delete g['policy-priority'];
			}
		} else {
			if (g.type == 'smart') g.type = 'url-test';
			delete g['prefer-asn'];
			delete g.uselightgbm;
			delete g.collectdata;
			delete g['sample-rate'];
			delete g['policy-priority'];
		}
	}
}
if (smart_active) {
	if (ab('smart_collectdata', true))
		doc.profile['smart-collector-size'] = i(a('smart_collect_size'), 100);
	if (ab('smart_uselightgbm', true)) {
		doc['lgbm-auto-update'] = ab('smart_lgbm_auto_update', true);
		doc['lgbm-url'] = s(a('smart_lgbm_url'), 'https://github.com/vernesong/mihomo/releases/download/LightGBM-Model/Model.bin');
		doc['lgbm-update-interval'] = i(a('smart_lgbm_update_interval'), 72);
	}
} else {
	delete doc['lgbm-auto-update'];
	delete doc['lgbm-url'];
	delete doc['lgbm-update-interval'];
}

// 10. Rules: DoT 853 REJECT + custom UCI addtype rules + smart no-resolve + QUIC fallback guard
if (type(doc.rules) != 'array') doc.rules = [];

// Custom user rules (UCI addtype) prepended before subscription rules
let primary_group = resolve_primary_group(doc);
let custom_rules = [];
uci.foreach('clashoo', 'addtype', function(sec) {
	let rtype = trim(sec.type || '');
	let addr = trim(sec.ipaaddr || '');
	let pg = trim(sec.pgroup || '');
	if (!length(rtype) || !length(addr) || !length(pg)) return;
	if (pg == '__PROXY__') pg = primary_group;
	let line = rtype + ',' + addr + ',' + pg + (b(sec.res, false) ? ',no-resolve' : '');
	push(custom_rules, line);
});
// 家宽的网站最优先；整机走家宽的设备排在自定义规则后面，方便单独例外
let landing = add_landing(doc, primary_group);
if (landing) custom_rules = [...landing.targets, ...custom_rules];

let prefix_rules = [];
if (leak_protect) {
	let has_853 = false;
	for (let r in doc.rules)
		if (r == 'DST-PORT,853,REJECT') { has_853 = true; break; }
	if (!has_853) push(prefix_rules, 'DST-PORT,853,REJECT');
}
for (let cr in custom_rules)
	push(prefix_rules, cr);
if (length(prefix_rules)) {
	let merged_rules = [], seen = {};
	for (let pr in prefix_rules) { push(merged_rules, pr); seen[pr] = true; }
	for (let r in doc.rules) if (type(r) != 'string' || !seen[r]) push(merged_rules, r);
	doc.rules = merged_rules;
}

// 订阅可能有十万条规则，逐条跑正则要好几秒；先按类型筛出后面真正要检查的少数几条
let geo_rule_idx = [], has_cn_suffix = false;
for (let idx = 0; idx < length(doc.rules); idx++) {
	let r = doc.rules[idx];
	if (type(r) != 'string') continue;
	switch (lc(substr(r, 0, index(r, ',')))) {
	case 'rule-set': case 'geoip': case 'geosite': case 'ip-asn':
		push(geo_rule_idx, idx);
		break;
	case 'domain-suffix':
		if (lc(substr(r, 14, 3)) == 'cn,') has_cn_suffix = true;
	}
}

// In Fake-IP mode with domain-level CN rules present, add `,no-resolve` to CN IP rules
// so unmatched foreign domains never trigger synchronous local DNS lookups (zero leak & zero RTT hit).
if (enhanced_mode == 'fake-ip' && length(doc.rules) > 2) {
	let has_domain_cn = has_cn_suffix;
	for (let idx in geo_rule_idx) {
		if (has_domain_cn) break;
		if (match(doc.rules[idx], /^(RULE-SET,[^,]*cn[^,]*domain|GEOSITE,cn,)/i))
			has_domain_cn = true;
	}
	if (has_domain_cn) {
		for (let idx in geo_rule_idx) {
			let r = doc.rules[idx];
			if (match(r, /^(GEOIP,CN,|RULE-SET,[^,]*cn[_-]?ip,)/i) && !match(r, /,no-resolve$/i))
				doc.rules[idx] = r + ',no-resolve';
		}
	}
}

// Post-MATCH UDP fallback guard when the active proxy lacks UDP support:
// Reject only leak/stall surfaces (QUIC 443 + standard WebRTC STUN/TURN ports)
// so carrier VoWiFi (UDP 500/4500), NTP (UDP 123), WireGuard, and calls are never broken.
let eff_udp = length(effective_udp_mode) ? effective_udp_mode : udp_mode;
if (eff_udp != 'off' && length(doc.rules)) {
	let guards = [];
	if (leak_protect) {
		guards = [
			'AND,((NETWORK,UDP),(DST-PORT,443)),REJECT',
			'AND,((NETWORK,UDP),(DST-PORT,3478)),REJECT',
			'AND,((NETWORK,UDP),(DST-PORT,3479)),REJECT',
			'AND,((NETWORK,UDP),(DST-PORT,5349)),REJECT',
			'AND,((NETWORK,UDP),(DST-PORT,19302-19309)),REJECT'
		];
	} else if (ab('sniffer_streaming', true) && !ab('block_quic', false)) {
		guards = ['AND,((NETWORK,UDP),(DST-PORT,443)),REJECT'];
	}
	for (let rule in guards) {
		if (index(doc.rules, rule) < 0)
			push(doc.rules, rule);
	}
}

// 11. Geo Bootstrap check (strip missing MMDB / GeoSite / ASN references in-memory so core starts immediately)
if (!reload_candidate) {
	let needs_mmdb = false, needs_geosite = false, needs_asn = false;
	for (let idx in geo_rule_idx) {
		let r = doc.rules[idx];
		if (match(r, /^GEOIP,/i)) needs_mmdb = true;
		if (match(r, /^GEOSITE,/i)) needs_geosite = true;
		if (match(r, /^IP-ASN,/i)) needs_asn = true;
	}
	if (type(dns['fallback-filter']) == 'object' && dns['fallback-filter'].geoip === true)
		needs_mmdb = true;
	for (let k in keys(dns['nameserver-policy'] || {}))
		if (match(lc(k), /^geosite:/)) needs_geosite = true;
	for (let f in (dns['fake-ip-filter'] || []))
		if (type(f) == 'string' && match(lc(f), /^(geosite:|geosite,)/)) needs_geosite = true;

	if (needs_mmdb && has_valid_mmdb()) needs_mmdb = false;
	if (needs_geosite && has_valid_geosite()) needs_geosite = false;
	if (needs_asn && has_valid_asn()) needs_asn = false;

	if (needs_mmdb || needs_geosite || needs_asn) {
		delete doc['geox-url'];
		strip_geo_strings_in_dns(dns, needs_mmdb, needs_geosite);
		let dropped = {}, filtered_rules = [];
		for (let idx in geo_rule_idx) {
			let r = doc.rules[idx];
			if ((needs_mmdb && match(r, /^GEOIP,/i)) ||
			    (needs_geosite && match(r, /^GEOSITE,/i)) ||
			    (needs_asn && match(r, /^IP-ASN,/i)))
				dropped[idx] = true;
		}
		for (let idx = 0; idx < length(doc.rules); idx++)
			if (!dropped[idx]) push(filtered_rules, doc.rules[idx]);
		doc.rules = filtered_rules;
		writefile(bootstrap_flag_file, sprintf("%d %d %d\n", needs_mmdb ? 1 : 0, needs_geosite ? 1 : 0, needs_asn ? 1 : 0));
	}
}

// 放在地理数据检查之后：改写后的规则带着 GEOSITE 等条件，那里认不出来
if (landing && length(landing.groups)) {
	doc.rules = landing_rules(doc.rules, landing);
	if (type(doc['sub-rules']) == 'object')
		for (let k in keys(doc['sub-rules']))
			if (type(doc['sub-rules'][k]) == 'array') doc['sub-rules'][k] = landing_rules(doc['sub-rules'][k], landing);
}

// 12. Atomic write JSON (valid YAML 1.2, natively parsed 2x faster by mihomo)
let tmp_out = out_path + '.tmp.' + time();
if (writefile(tmp_out, sprintf('%J', doc)) == null) {
	unlink(tmp_out);
	warn("failed to write compiled config\n");
	exit(5);
}
if (!rename(tmp_out, out_path)) {
	unlink(tmp_out);
	warn("failed to commit compiled config\n");
	exit(5);
}

exit(0);
