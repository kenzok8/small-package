'use strict';
import * as fs from 'fs';

const dir = '/var/run/ike-compat';
const service = '/etc/init.d/ike-lns';

function check(ok, reason) {
    if (!ok) {
        print(sprintf('%J', {error:reason}));
        exit(1);
    }
}

function protected_chain(chain, accept, drop) {
    let f = fs.mkstemp();
    if (!f) return false;
    let cmd = 'ulimit -f 8193 || exit 1; exec nft -nn list chain inet fw4 "$1" 2>/dev/null >/proc/self/fd/' + f.fileno();
    let rc = system(['/bin/sh', '-c', cmd, 'rules', chain], 4000);
    let raw = rc === 0 && f.seek(0) ? f.read(4194305) : null;
    f.close();
    if (!raw || length(raw) > 4194304) return false;
    let seen = false;
    for (let line in split(raw, '\n')) {
        let rule = replace(trim(line), /counter packets [0-9]+ bytes [0-9]+/, 'counter');
        if (rule === drop) return seen;
        if (rule === accept) seen = true;
    }
    return false;
}

function guard(ip) {
    let src = 'ip saddr ' + ip + ' udp sport 1701 ';
    check(protected_chain('input', 'ip daddr ' + ip + ' udp dport 1701 ipsec in reqid 27101 counter accept',
                          'udp dport 1701 counter drop'), 'L2TP 入站保护未就绪');
    check(protected_chain('output', src + 'ipsec out reqid 27101 counter accept',
                          src + 'counter drop'), 'L2TP 出站保护未就绪');
}

function running() {
    return system(['/bin/sh', '-c', 'exec "$1" running >/dev/null 2>&1', 'lns', service], 2000) === 0;
}

function owner() {
    let pid = trim(fs.readfile(dir + '/pid', 32) || '');
    if (!match(pid, /^[1-9][0-9]*$/)) return false;
    let proc = '/proc/' + pid;
    if (fs.readlink(proc + '/exe') != '/usr/sbin/xl2tpd') return false;
    let args = split(fs.readfile(proc + '/cmdline') || '', '\x00');
    if (index(args, dir + '/lns.conf') < 0) return false;
    return proc;
}

function listener(ip) {
    let proc = owner();
    if (!proc) return false;
    let owned = {};
    for (let fd in fs.glob(proc + '/fd/*') || []) {
        let sock = match(fs.readlink(fd) || '', /^socket:\[([0-9]+)\]$/);
        if (sock) owned[sock[1]] = true;
    }
    // /proc/net/udp uses native byte order for the IPv4 address.
    let a = iptoarr(ip);
    let elf = fs.readfile('/proc/self/exe', 6);
    if (ord(elf, 5) == 1) a = reverse(a);
    let addr = sprintf('%02X%02X%02X%02X', a[0], a[1], a[2], a[3]);
    for (let line in split(fs.readfile('/proc/net/udp') || '', '\n')) {
        let fields = split(trim(line), /[[:space:]]+/);
        if (length(fields) >= 10 && owned[fields[9]] && fields[1] == addr + ':06A5')
            return true;
    }
    return false;
}

function main() {
    if (ARGV[0] == 'stop') {
        let rc = system(['/bin/sh', '-c', 'exec "$1" stop >/dev/null 2>&1', 'lns', service], 10000);
        for (let i = 0; i < 20 && owner(); i++) sleep(100);
        check(!owner() && (rc === 0 || !running()), 'L2TP 服务未停止');
        return;
    }
    let config = fs.readfile(dir + '/lns.conf', 8192) || '';
    let ip = match(config, /\nlisten-addr = ([0-9.]+)\n/)?.[1];
    check(ip && length(iptoarr(ip)) == 4 && join('.', iptoarr(ip)) === ip, 'L2TP 监听配置无效');
    check(!ARGV[1] || ARGV[1] === ip, 'L2TP 监听地址不一致');
    guard(ip);
    if (ARGV[0] == 'guard') return;
    check(ARGV[0] == 'start', '未知服务操作');
    if (!running())
        check(system(['/bin/sh', '-c', 'exec "$1" start >/dev/null 2>&1', 'lns', service], 12000) === 0,
              'L2TP 启动失败');
    for (let i = 0; i < 20; i++) {
        if (listener(ip)) return;
        sleep(100);
    }
    check(false, 'L2TP 未监听，请检查已有进程');
}

try {
    main();
    print('{"ok":true}');
} catch (e) {
    check(false, '无法核实 L2TP 服务状态');
}
