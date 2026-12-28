'use strict';
import { stdin } from 'fs';
import { listing, terminate } from './swanctl.uc';

const kinds = ['l2tp', 'xauth', 'v2'];

function affected(plan) {
    let ids = [];
    for (let line in split(listing('--list-sas', 4000), '\n')) {
        let sa = match(line, /^im-(l2tp|xauth|v2): #([0-9]+),/);
        if (sa && plan[sa[1]].disconnect) push(ids, sa[2]);
    }
    return ids;
}

function reload(plan) {
    for (let kind in kinds)
        if (type(plan[kind]?.enabled) != 'bool' || type(plan[kind]?.disconnect) != 'bool')
            die('Invalid reload plan');

    for (let op in ['--load-creds', '--load-pools', '--load-conns']) {
        let args = ['/bin/sh', '-c', 'exec swanctl "$@" >/dev/null 2>&1', 'load', op];
        if (op == '--load-creds') push(args, '--noprompt');
        if (system(args, 18000) !== 0) return {error:'strongSwan 加载失败 ' + op};
    }

    let loaded = {}, check = false;
    for (let line in split(listing('--list-conns', 4000), '\n')) {
        let header = match(line, /^im-(l2tp|xauth|v2):/);
        if (header) loaded[header[1]] = true;
    }
    for (let kind in kinds) {
        if (!!loaded[kind] !== plan[kind].enabled) return {error:'连接加载不一致'};
        if (plan[kind].disconnect) check = true;
    }
    if (check) {
        for (let id in affected(plan)) terminate(id);
        if (length(affected(plan))) return {error:'兼容会话尚未断开'};
    }
    return {ok:true};
}

try {
    let raw = stdin.read(1025);
    if (!raw || length(raw) > 1024) die('Invalid request size');
    print(sprintf('%J', reload(json(raw))));
} catch (e) {
    print('{"error":"无法确认 strongSwan 服务状态"}');
}
