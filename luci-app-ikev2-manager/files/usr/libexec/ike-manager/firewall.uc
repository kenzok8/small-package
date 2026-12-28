'use strict';
import { stdin } from 'fs';

// Render validated network fields only. Never apply rules or read credentials.
const home = '{ 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16 }';
const local = substr(home, 0, length(home)-2) +
    ', 0.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, 224.0.0.0/3 }';
let c = json(stdin.read('all'));
let r = { input:'', output:'', forward:'', srcnat:'', dstnat:'', mangle_prerouting:'' };

function tunnel(src) {
    let p = c.profile;
    if (p.mss)
        r.mangle_prerouting += sprintf('%s tcp flags syn tcp option maxseg size > %d counter tcp option maxseg size set %d\n', src, p.mss, p.mss);
    if (p.proxy) {
        r.srcnat += 'ipsec out reqid 27103 counter return\n';
        r.dstnat += sprintf('%s ip daddr { %s } meta l4proto { tcp, udp } th dport 53 counter redirect to :%d\n',
                            src, join(', ', c.targets), p.dnsPort);
        r.input += sprintf('%s ct status dnat ct original proto-dst 53 meta l4proto { tcp, udp } th dport %d counter accept\n', src, p.dnsPort);
        r.input += sprintf('%s ct status dnat tcp dport %d counter accept\n', src, p.tcpPort);
        r.input += sprintf('%s meta mark %s meta l4proto udp fib daddr type != local counter accept\n', src, p.mark);
    }
    if (p.restrict) {
        r.input += src + ' ct state { established, related } accept\n';
        if (!p.proxy && c.access?.home)
            r.input += src + ' ip daddr ' + c.dns + ' meta l4proto { tcp, udp } th dport 53 accept\n';
    }
}

function access(src, pool) {
    let policy = c.access;
    let dns = 'ip daddr ' + c.dns + ' meta l4proto { udp, tcp } th dport 53';
    function allow(dev, target) {
        let route = 'oifname "' + dev + '" ' + target;
        r.forward += src + ' ' + route + ' counter accept\n';
        r.srcnat += 'ip saddr ' + pool + ' ' + route + ' masquerade\n';
    }
    if (policy.home) {
        if (pool != c.pool || !c.profile.restrict)
            r.input += src + ' counter accept\n';
        allow(policy.lan, 'ip daddr ' + home);
    }
    if (policy.internet) {
        if (!policy.home) r.input += src + ' ' + dns + ' counter accept\n';
        let devices = [c.out];
        if (policy.lan != c.out) push(devices, policy.lan);
        for (let dev in sort(devices)) if (dev) allow(dev, dns);
        allow(c.out, 'ip daddr != ' + local);
    }
}

function legacy(src, pool) {
    r.input += src + ' icmp type echo-request accept\n';
    if (c.dns == c.address)
        r.input += src + ' meta l4proto { udp, tcp } th dport 53 accept\n';
    if (c.out) {
        r.forward += src + ' oifname "' + c.out + '" counter accept\n';
        r.srcnat += 'ip saddr ' + pool + ' oifname "' + c.out + '" masquerade\n';
    }
}

let a = c.address;
if (c.l2tp) {
    r.input += 'ip daddr ' + a + ' udp dport 1701 ipsec in reqid 27101 counter accept\nudp dport 1701 counter drop\n';
    r.output += 'ip saddr ' + a + ' udp sport 1701 ipsec out reqid 27101 counter accept\n';
    r.output += 'ip saddr ' + a + ' udp sport 1701 counter drop\n';
}
for (let item in [['l2tp', c.lpool, 'iifname "ppp*"'],
                   ['xauth', c.xpool, 'ipsec in reqid 27102'],
                   ['v2', c.pool, 'ipsec in reqid 27103']]) {
    if (!c[item[0]]) continue;
    let src = 'ip saddr ' + item[1] + ' ' + item[2];
    if (item[0] == 'v2') tunnel(src);
    if (c.access) access(src, item[1]);
    else legacy(src, item[1]);
    r.input += src + ' counter drop\n';
    r.forward += src + ' counter drop\n';
}
if (c.l2tp || c.xauth || c.v2)
    r.input += 'ip daddr ' + a + ' udp dport { 500, 4500 } accept\nip daddr ' + a + ' ip protocol esp accept\n';
print(sprintf('%J', r));
