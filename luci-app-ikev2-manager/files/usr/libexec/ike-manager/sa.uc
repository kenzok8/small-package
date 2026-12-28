'use strict';
import { rows, paths } from './ppp.uc';

// Pure parser. PPP process ownership must still be verified by the caller.
const profiles = { v2: ['im-net',27103], xauth: ['im-xauth',27102], l2tp: ['im-l2tp',27101] };
export function parse(raw, group) {
    let rows = [], peers = {}, sa = null, header, installed;
    function flush() {
        if (!sa || !sa.ready || !sa.peer || sa.age == null) return;
        if (sa.kind == 'l2tp') {
            peers[sa.peer] = true;
            return;
        }
        if (!sa.ip || (sa.kind == 'xauth' && !sa.name)) return;
        delete sa.ready;
        sa.pending = sa.pending || (sa.kind == 'v2' && !sa.rx && sa.age < 12);
        push(rows, sa);
    }
    for (let line in split(raw, '\n')) {
        if (match(line, /^\S/)) {
            flush();
            sa = null;
            let m = match(line, /^im-(v2|xauth|l2tp): #([0-9]+), ESTABLISHED, IKEv[12], ([0-9a-f]+)_i/);
            if (!m || (m[1] == 'v2') != (group == 'v2')) continue;
            sa = {kind:m[1], token:'i-'+m[2]+'-'+m[3], rx:0, tx:0, pending:false};
            header = true;
            installed = false;
            continue;
        }
        if (!sa) continue;
        let child = match(line, /^  (\S+): #[0-9]+, (.*)$/);
        if (child) {
            header = false;
            let profile = profiles[sa.kind];
            installed = child[1] == profile[0] && index(child[2], 'reqid '+profile[1]+', INSTALLED,') == 0;
            if (installed) sa.ready = true;
        } else if (header) {
            let remote = match(line, /^  remote '([^']*)' @ ([0-9.]+)\[[0-9]+\](.*)$/);
            if (remote) {
                sa.peer = remote[2];
                sa.name = sa.kind == 'xauth' ? match(remote[3], /XAuth: '([^']+)'/)?.[1] : remote[1];
                sa.ip = match(remote[3], /\[([0-9.]+)\]$/)?.[1];
            }
            let age = match(line, /^  established ([0-9]+)s ago/);
            if (age) sa.age = int(age[1],10);
            if (match(line, /^  active: .*DPD/)) sa.pending = true;
        } else if (installed) {
            let stat = match(line, /^    (in|out)\s+\w+,\s*([0-9]+) bytes/);
            if (stat) sa[stat[1] == 'in' ? 'rx' : 'tx'] += int(stat[2],10);
        }
    }
    flush();
    return { rows, peers:keys(peers) };
};

export function inventory(raw, group) {
    let result = parse(raw, group);
    if (group == 'compat' && length(result.peers))
        for (let row in rows(paths, result.peers)) push(result.rows, row);
    return result;
};
