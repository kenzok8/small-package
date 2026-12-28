'use strict';
import * as fs from 'fs';

export const paths = { run:'/var/run/ike-compat', proc:'/proc', net:'/sys/class/net' };

function now() {
    let t = clock(true);
    return t[0] + t[1] / 1000000000;
}

function number(path, base) {
    let s = trim(fs.readfile(path, 64) || '');
    if (!match(s, base == 16 ? /^0x[0-9a-fA-F]+$/ : /^[0-9]+$/))
        die('Missing PPP statistic');
    return int(s, base);
}

function start(p, pid) {
    if (type(pid) != 'int' || pid <= 1) die('Invalid PPP pid');
    let dir = p.proc + '/' + pid;
    let stat = split(fs.readfile(dir + '/stat') || '', ' ');
    let args = split(fs.readfile(dir + '/cmdline') || '', '\x00');
    let parent = trim(fs.readfile(p.run + '/pid') || '');
    if (!match(parent, /^[1-9][0-9]*$/) || stat[3] !== parent ||
        !match(stat[21] || '', /^[0-9]+$/) ||
        fs.basename(fs.readlink(dir + '/exe') || '') != 'pppd' ||
        index(args, 'pppol2tp_lns_mode') < 0 || index(args, p.run + '/options') < 0)
        die('Unmanaged PPP process');
    return stat[21];
}

function ipv4(ip) {
    let octets = iptoarr(ip);
    return length(octets) == 4 && join('.', octets) === ip;
}

export function record(p, args, pid, name) {
    let iface = args[0];
    if (length(args) != 6 || !match(iface, /^ppp[0-9]+$/) ||
        !ipv4(args[4]) || !ipv4(args[5]) || !name || !match(pid, /^[0-9]+$/))
        die('Invalid PPP callback');
    pid = int(pid, 10);
    let data = sprintf('%J', { pid, start:start(p, pid), name,
                                ip:args[4], peer:args[5], since:now() });
    let tmp = fs.mkdtemp(p.run + '/.up.XXXXXX');
    if (!tmp) die('Cannot create PPP staging directory');
    let src = tmp + '/state';
    let ok = fs.writefile(src, data) == length(data) && fs.chmod(src, 0600) &&
             fs.rename(src, p.run + '/' + iface + '.json');
    if (!ok) fs.unlink(src);
    fs.rmdir(tmp);
    if (!ok) die('Cannot publish PPP state');
};

export function rows(p, peers) {
    let result = [];
    for (let file in fs.glob(p.run + '/ppp*.json') || []) {
        try {
            let iface = match(fs.basename(file), /^(ppp[0-9]+)\.json$/)?.[1];
            if (!iface) continue;
            let d = json(fs.readfile(file, 8192));
            if (index(peers, d.peer) < 0 || !ipv4(d.ip) || !ipv4(d.peer) ||
                !d.name || !match(type(d.since), /^(int|double)$/) ||
                d.since < 0 || d.since > now() || start(p, d.pid) !== d.start) continue;
            let dir = p.net + '/' + iface;
            if (!(number(dir + '/flags', 16) & 1)) continue;
            let rx = number(dir + '/statistics/rx_bytes', 10);
            let tx = number(dir + '/statistics/tx_bytes', 10);
            if (start(p, d.pid) !== d.start) continue;
            push(result, {kind:'l2tp', name:d.name, peer:d.peer, ip:d.ip,
                token:'p-' + d.pid + '-' + d.start, age:int(now() - d.since),
                rx, tx, pending:false});
        } catch (e) {
            // A PPP call can disappear between reading its state and counters.
            continue;
        }
    }
    return result;
};
