'use strict';
import { stdin } from 'fs';

function usable(value) {
    if (type(value) != 'string') return false;
    let ip = iptoarr(value);
    return length(ip) == 4 && join('.', ip) === value && value != '0.0.0.0' &&
           ip[0] != 127 && ip[0] < 224 && !(ip[0] == 169 && ip[1] == 254);
}

function address(line) {
    return match(line, /^\s*inet ([0-9.]+)(\/| peer )/)?.[1];
}

function defaults(lines, interfaces) {
    let result = {devices:[], wan:'', lan:'', resolver:''};
    let dev = null;
    for (let line in lines) {
        if (match(line, /^\S/)) {
            let head = match(line, /^[0-9]+: ([A-Za-z0-9_.-]+)(@[^:]+)?: <([^>]*)>/);
            dev = head && index(split(head[3], ','), 'UP') >= 0 ? head[1] : null;
            continue;
        }
        let ip = address(line);
        if (!dev || !usable(ip)) continue;
        let item = result.devices[length(result.devices)-1];
        if (!item || item.device != dev) {
            item = {device:dev, names:[], ips:[]};
            push(result.devices, item);
        }
        push(item.ips, ip);
    }
    let preferred = '';
    for (let iface in interfaces) {
        if (!iface.up) continue;
        for (let item in result.devices)
            if (item.device === iface.l3_device) push(item.names, iface.interface);
        for (let server in iface['dns-server'] || []) {
            if (!usable(server)) continue;
            if (!result.resolver) result.resolver = server;
            if (iface.interface == 'wan' && !preferred) preferred = server;
            break;
        }
    }
    if (preferred) result.resolver = preferred;
    for (let item in result.devices) {
        if (index(item.names, 'wan') >= 0 && length(item.ips) == 1) result.wan = item.device;
        if (index(item.names, 'lan') >= 0) result.lan = item.device;
    }
    if (length(result.devices) == 1 && !result.wan) {
        let only = result.devices[0];
        if (length(only.ips) == 1 && !match(only.device, /^(tun|wg|ppp|docker)/))
            result.lan = result.wan = only.device;
    }
    return result;
}

let raw = stdin.read(1048577);
if (length(raw) > 1048576) die('Network snapshot too large');
let data = json(raw);
let lines = split(data.addresses, '\n');
if (ARGV[0] == 'defaults') {
    print(sprintf('%J', defaults(lines, data.interfaces)));
} else if (ARGV[0] == 'resolve') {
    let ips = [];
    for (let line in lines) {
        let ip = address(line);
        if (ip) push(ips, ip);
    }
    print(sprintf('%J', {address:length(ips) == 1 && usable(ips[0]) ? ips[0] : null}));
} else {
    die('Unknown network operation');
}
