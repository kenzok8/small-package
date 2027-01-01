#!/usr/bin/ucode
/* 把编译好的 mihomo 配置转成 Concord 能用的：它只读主目录内的真实文件，
 * 拒绝软链接和硬链接，所以要把用到的文件复制进它自己的主目录。
 * 用法：concord_stage.uc <config.json> <主目录> <输出文件> */
'use strict';

import { readfile, writefile, stat, lstat, access, mkdir, rename, unlink, chmod, readlink, popen } from 'fs';

const src_path = ARGV[0], home = ARGV[1], out_path = ARGV[2];
const CONF_DIR = getenv('CLASHOO_CONF_DIR') || '/etc/clashoo';

function fail(msg) {
	warn('[ERROR] ' + msg + '\n');
	exit(1);
}

function quote(v) {
	return "'" + replace(v, /'/g, "'\\''") + "'";
}

function make_parents(rel) {
	let dir = home, parts = split(rel, '/');
	pop(parts);
	for (let p in parts) {
		dir += '/' + p;
		if (!stat(dir)) mkdir(dir, 0755);
	}
}

// 内核可能正映射着旧文件，必须先写临时文件再改名
function copy_file(from, rel) {
	let s = stat(from), dst = home + '/' + rel, d = lstat(dst);
	if (!s || s.type != 'file' || !s.size) return;
	if (d && d.type == 'file' && d.mtime >= s.mtime) return;
	make_parents(rel);
	let tmp = dst + '.new';
	if (system('cp -pL ' + quote(from) + ' ' + quote(tmp)) != 0 || !rename(tmp, dst)) {
		unlink(tmp);
		fail('无法复制 ' + from + '，请检查内存空间');
	}
}

// 没写 path 的远程资源，mihomo 和 Concord 都按网址的 md5 命名缓存
function cache_path(kind, url) {
	let p = popen("printf '%s' " + quote(url) + ' | md5sum', 'r');
	let sum = substr(p?.read('all') || '', 0, 32);
	p?.close();
	return match(sum, /^[0-9a-f]{32}$/) ? (kind == 'rule-providers' ? 'rules/' : 'proxies/') + sum : null;
}

function copy_dashboard() {
	let from = CONF_DIR + '/dashboard', index = stat(from + '/index.html');
	if (!index) return false;
	let dst = home + '/dashboard', key = (readlink(from) || from) + ' ' + index.mtime + ' ' + index.size;
	if (readfile(home + '/.dashboard') == key && access(dst + '/index.html')) return true;
	if (system(sprintf('rm -rf %s && mkdir -p %s && cp -RL %s/. %s/',
		quote(dst), quote(dst), quote(from), quote(dst))) != 0) {
		system('rm -rf ' + quote(dst));
		return false;
	}
	writefile(home + '/.dashboard', key);
	return true;
}

let text = readfile(src_path);
if (substr(text || '', 0, 1) != '{') fail('配置还没有编译');
let doc = json(text);

if (doc.tun?.enable) {
	// 防火墙规则按网卡名放行，须与 mihomo 的默认名一致
	doc.tun.device = 'Meta';
	// 它的 auto-redirect 会改写 fw4，并放行外网到 TUN 的转发
	doc.tun['auto-redirect'] = false;
}

for (let kind in ['rule-providers', 'proxy-providers']) {
	for (let name, p in (type(doc[kind]) == 'object' ? doc[kind] : {})) {
		if (type(p) != 'object') continue;
		if (type(p.path) != 'string' || !length(p.path)) {
			// 主目录在内存里，不带上旧缓存的话每次开机都要重新下载，期间规则不生效
			let rel = (p.type == 'http' && type(p.url) == 'string') ? cache_path(kind, p.url) : null;
			if (rel) copy_file(CONF_DIR + '/' + rel, rel);
			continue;
		}
		let rel = p.path;
		if (substr(rel, 0, length(CONF_DIR) + 1) == CONF_DIR + '/') rel = substr(rel, length(CONF_DIR) + 1);
		rel = replace(rel, /^(\.\/+)+/, '');
		if (substr(rel, 0, 1) == '/' || match(rel, /(^|\/)\.\.(\/|$)/))
			fail(sprintf('%s "%s" 的文件在 %s 之外，Concord 不允许读取', kind, name, CONF_DIR));
		copy_file(CONF_DIR + '/' + rel, rel);
		p.path = './' + rel;
	}
}

if (match(text, /geoip/i)) copy_file(CONF_DIR + '/Country.mmdb', 'Country.mmdb');
if (match(text, /geosite/i)) copy_file(CONF_DIR + '/GeoSite.dat', 'GeoSite.dat');
if (match(text, /ip-asn/i)) {
	for (let f in ['GeoLite2-ASN.mmdb', 'ASN.mmdb'])
		if (stat(CONF_DIR + '/' + f)?.size) { copy_file(CONF_DIR + '/' + f, 'ASN.mmdb'); break; }
}

// 订阅常带的无用字段，留着每次启动都会报警告
delete doc['clash-for-android'];
if (type(doc.profile) == 'object') delete doc.profile.tracing;

// 部分节点不兼容 HTTP 的连续测速请求，已知支持 HTTPS 的测速地址直接换掉
function secure_test_url(o) {
	if (type(o) == 'object' && type(o.url) == 'string')
		o.url = replace(o.url, /^http:(\/\/(cp\.cloudflare\.com|www\.gstatic\.com|www\.google\.com)\/generate_204)$/, 'https:$1');
}
for (let g in (type(doc['proxy-groups']) == 'array' ? doc['proxy-groups'] : [])) secure_test_url(g);
for (let name, p in (type(doc['proxy-providers']) == 'object' ? doc['proxy-providers'] : {})) secure_test_url(p?.['health-check']);

delete doc['external-ui-name'];
if (copy_dashboard()) doc['external-ui'] = './dashboard';
else delete doc['external-ui'];

if (writefile(out_path, sprintf('%J', doc)) == null) fail('无法写入 ' + out_path);
chmod(out_path, 0600);
