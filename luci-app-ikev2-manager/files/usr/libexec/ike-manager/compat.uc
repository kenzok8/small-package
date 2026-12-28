'use strict';
import * as fs from 'fs';
import { command, run, request, require, message, directory, read, put } from './runtime.uc';

const lib = fs.dirname(sourcepath());
export const home = '/etc/ike-manager';
export const state = home + '/compat.json';
const runtime = '/var/run/ike-compat';
const conf = '/etc/swanctl/conf.d/ike-compat.conf';
const rules = '/usr/share/nftables.d/chain-pre';
const chains = ['input','output','forward','srcnat','dstnat','mangle_prerouting'];
const types = ['l2tp','xauth','v2'];

export const methods = {
    disconnect:{token:''}, status:{}, releasePort:{},
    configure:{l2tp:false, xauth:false, psk:'', address:'', dns:'', lpool:'', xpool:'', out:''},
    user:{name:'', password:'', l2tp:false, xauth:false}, remove:{name:''}
};

export function empty() {
    return {v2:false, pool:'10.218.12.0/24', host:'', l2tp:false, xauth:false, psk:'',
            address:'', dns:'', lpool:'10.218.10.0/24', xpool:'10.218.11.0/24', out:'', users:{}};
};

export function config() {
    let raw = read(state, 262144);
    if (raw == null) return empty();
    let c = json(raw);
    require(type(c) == 'object' && type(c.users) == 'object', '配置文件无效');
    return {...empty(), ...c};
};

export function enabled(c) {
    return !!(c.v2 || c.l2tp || c.xauth);
};

function helper(file, op, input, timeout) {
    let args = ['ucode', lib + '/' + file + '.uc'];
    if (op) push(args, op);
    return request(args, input, timeout || 4000);
}

export function detected() {
    let result = {};
    if (!fs.access('/etc/config/homeproxy')) return result;
    let fields = {dnsPort:'dns_port', tcpPort:'redirect_port', udpPort:'tproxy_port', mark:'tproxy_mark'};
    for (let key, name in fields) {
        let value = command(['uci','-q','get','homeproxy.infra.' + name], 3000);
        let raw = trim(value.data);
        if (value.rc !== 0 || !match(raw, /^(0[xX][a-fA-F0-9]+|[0-9]+)$/)) return {};
        result[key] = int(raw, match(raw, /^0[xX]/) ? 16 : 10);
    }
    return result;
};

function device(name) {
    return type(name) == 'string' && match(name, /^[a-zA-Z0-9_.-]{1,15}$/) &&
           name != '.' && name != '..' && fs.stat('/sys/class/net/' + name)?.type == 'directory';
}

export function resolve(c) {
    if (!enabled(c)) return;
    let target = c.listen ?? c.address;
    if (!device(target)) { c.address = target; return; }
    let addresses = run(['ip','-4','addr','show','dev',target]);
    let r = helper('network', 'resolve', {addresses});
    require(r.address, '监听设备必须有且仅有一个有效 IPv4 地址');
    c.address = r.address;
};

export function profile(c) {
    let input = {v2:c.v2, pool:c.pool, access:c.access};
    if ('profile' in c) input.profile = c.profile;
    return helper('validate', 'profile', {config:input}).profile;
};

export function validate(c) {
    let facts = {};
    if (enabled(c)) {
        let raw = run(['ip','-4','addr','show']);
        facts.addresses = [];
        for (let m in match(raw, /inet ([0-9.]+)(\/| peer )/g) || []) push(facts.addresses, m[1]);
        facts.devices = filter([c.out, c.access?.lan], device);
        facts.routes = run(['ip','-4','route','show']);
        facts.pools = run(['swanctl','--list-pools','--raw']);
        facts.proxy = c.v2 && c.profile?.proxy ? detected() : {};
    }
    return helper('validate', 'validate', {config:c, facts}).profile;
};

export function stockIdle() {
    try {
        let sections = filter(map(split(fs.readfile('/etc/xl2tpd/xl2tpd.conf') || '', '\n'),
                                  line => trim(line)), line => index(line, '[') == 0);
        if (length(sections) != 1 || sections[0] != '[global]') return false;
        let secrets = fs.readfile('/etc/xl2tpd/xl2tp-secrets');
        if (secrets == null || length(filter(split(secrets, '\n'), line =>
            trim(line) && !match(trim(line), /^[;#]/)))) return false;
        // This kernel prints six header lines before any tunnel or session.
        let tunnels = fs.readfile('/proc/net/pppol2tp');
        if (tunnels && length(filter(split(tunnels, '\n'), line => trim(line))) > 6) return false;
        let uci = run(['uci','-q','show','xl2tp']);
        return index(uci, "xl2tp.globals.use_legacy_config='1'") >= 0 &&
            !match(uci, /=(lac|lns|secret)(\n|$)/) &&
            index(run(['uci','-q','show','network']), ".proto='l2tp'") < 0 &&
            command(['/etc/init.d/xl2tpd','enabled']).rc === 0;
    } catch (e) { return false; }
};

const stock = '/etc/init.d/xl2tpd';

function listener() {
    return filter(split(run(['netstat','-lnup']), '\n'),
        line => match(line, /^udp[^[:space:]]*[[:space:]]+[0-9]+[[:space:]]+[0-9]+[[:space:]]+[^[:space:]]+:1701[[:space:]]/));
}

function stockPid() {
    let service = json(run(['ubus','call','service','list','{"name":"xl2tpd"}']));
    let instances = service.xl2tpd?.instances ?? {};
    let names = keys(instances);
    if (!length(names)) return 0;
    let instance = instances[names[0]];
    if (length(names) != 1 || !instance.running || !instance.pid ||
        index(instance.command ?? [], '/etc/xl2tpd/xl2tpd.conf') < 0) return -1;
    return instance.pid;
}

// Called under the shared lock, both for review and again immediately before stop.
export function portState() {
    let lines = listener();
    let enabledRc = command([stock,'enabled']).rc;
    require(enabledRc === 0 || enabledRc === 1, '无法检查系统 xl2tpd 自启状态');
    if (!length(lines) && enabledRc === 1) return {};
    let pid = stockPid();
    let owner = length(lines) ? match(lines[0], /([0-9]+)\/([^[:space:]]+)[[:space:]]*$/) : null;
    if (length(lines) && (length(lines) != 1 || !owner || owner[1] != '' + pid || owner[2] != 'xl2tpd'))
        return {blocked:'UDP 1701 已占用（' + (owner ? owner[0] : '未知进程') + '），请手动检查，未停用服务。'};
    if (!stockIdle() || pid < 0 || (!!pid != !!length(lines)))
        return {blocked:'系统 xl2tpd 有现有配置或状态异常，请先检查 L2TP 业务。'};
    return {takeover:pid ? 'running' : 'stopped'};
};

function waitStock(running) {
    for (let i = 0; i < 20; i++) {
        if (running ? portState().takeover == 'running' : (!length(listener()) && !stockPid())) return true;
        sleep(100);
    }
    return false;
}

// Only an enabled, idle system instance can enter this transaction.
export function releaseStock(consent, apply) {
    let before = portState();
    require(!before.blocked, before.blocked);
    require(before.takeover && before.takeover === consent, 'L2TP 服务状态已变化，请重新核对配置');
    let running = consent == 'running';
    try {
        if (running) run([stock,'stop']);
        require(waitStock(false), 'UDP 1701 未释放');
        run([stock,'disable']);
        require(command([stock,'enabled']).rc === 1, '系统 xl2tpd 自启仍然开启');
        require(!length(listener()), 'UDP 1701 已被其他进程占用');
        return apply();
    } catch (e) {
        let restored = false;
        try {
            if (command([stock,'enabled']).rc !== 0) run([stock,'enable']);
            if (running && stockPid() == 0) run([stock,'start']);
            restored = waitStock(running) && command([stock,'enabled']).rc === 0;
        } catch (ignored) {}
        require(false, message(e) + (restored ? '；已恢复系统 xl2tpd 原状态。' :
            '；系统 xl2tpd 回滚未确认，请检查服务、自启和 UDP 1701。'));
    }
};

function disconnect(c, old, kind) {
    if (!old[kind]) return false;
    if (!c[kind] || c.address !== old.address) return true;
    if (kind == 'v2')
        return c.pool !== old.pool || c.host !== old.host ||
               sprintf('%J', c.profile) !== sprintf('%J', old.profile);
    let key = kind == 'l2tp' ? 'lpool' : 'xpool';
    if (c.psk !== old.psk || c[key] !== old[key]) return true;
    for (let name, u in old.users)
        if (u[kind] && (!c.users[name]?.[kind] || c.users[name].password !== u.password)) return true;
    return false;
}

function service(c) {
    let data = {};
    for (let k in ['address','dns','lpool','xpool','pool','host','l2tp','xauth','v2','profile'])
        data[k] = c[k];
    if (c.l2tp) data.lpool = split(c.lpool, '/')[0] + '/24';
    if (c.l2tp || c.xauth) {
        data.psk = c.psk;
        data.users = {};
        for (let name, u in c.users)
            if ((c.l2tp && u.l2tp) || (c.xauth && u.xauth)) data.users[name] = u;
    }
    let reply = helper('config', null, {config:data, run:runtime});
    require(type(reply.swan) == 'string' && !!reply.swan == enabled(c) &&
            type(reply.ppp) == 'object' && length(keys(reply.ppp)) == (c.l2tp ? 3 : 0), '服务配置不完整');
    if (c.l2tp)
        for (let name in ['options','lns.conf','chap'])
            require(type(reply.ppp[name]) == 'string', 'PPP 配置不完整');
    return reply;
}

function firewall(c) {
    let data = {};
    for (let k in ['address','dns','lpool','xpool','pool','out','l2tp','xauth','v2','profile','access'])
        if (k in c) data[k] = c[k];
    if (c.v2 && c.profile.proxy)
        data.targets = sort(uniq(filter([c.dns, ...split(trim(c.profile.dnsTargets), /[[:space:]]+/)], v => !!v)));
    let rendered = helper('firewall', null, data);
    for (let chain in chains) require(type(rendered[chain]) == 'string', '防火墙规则不完整');
    return rendered;
}

function applyRules(rendered) {
    directory(rules);
    let previous = {}, started = false;
    for (let chain in chains) {
        let path = rules + '/' + chain + '/60-ike-compat.nft';
        previous[path] = read(path, 1048576);
    }
    try {
        for (let chain in chains)
            put(rules + '/' + chain + '/60-ike-compat.nft', rendered[chain] || null);
        run(['fw4','check']);
        started = true;
        run(['fw4','reload']);
    } catch (e) {
        let failed = false;
        for (let path, data in previous) {
            try { put(path, data); } catch (ignored) { failed = true; }
        }
        require(!failed, '防火墙文件未完全恢复，请检查规则目录');
        if (started) {
            run(['fw4','check']);
            run(['fw4','reload']);
        }
        die(e.message);
    }
}

function lns(op, ip) {
    let result = request(['ucode', lib + '/lns.uc', op, ip || ''], null, 35000);
    require(result.ok === true, 'L2TP 服务操作失败');
}

// Callers hold the shared lock, including the setup and rollback paths.
export function deploy(next, prior) {
    directory(runtime);
    let c = {...next, profile:profile(next)}, old = {...prior, profile:profile(prior)};
    let rendered = firewall(c), files = service(c), plan = {};
    let previous = old.l2tp ? service(old).ppp : {};
    for (let kind in types) plan[kind] = {enabled:!!c[kind], disconnect:disconnect(c, old, kind)};
    if (!c.l2tp || plan.l2tp.disconnect || previous.options !== files.ppp.options ||
        previous['lns.conf'] !== files.ppp['lns.conf'] ||
        read(runtime + '/lns.conf', 8192) !== files.ppp['lns.conf']) lns('stop');
    for (let name in ['chap','options','lns.conf']) put(runtime + '/' + name, files.ppp[name]);
    applyRules(rendered);
    if (c.l2tp) lns('guard', c.address);
    put(conf, files.swan || null);
    require(helper('reload', null, plan, 90000).ok === true, '服务加载失败');
    if (c.l2tp) lns('start', c.address);
};

// CLI removal only. Keep the protected JSON state for a later reinstall.
export function retire() {
    let old = config(), active = enabled(old) || !!fs.lstat(conf);
    let saved = {};
    for (let kind in ['private','x509','x509ca','x509crl']) {
        let path = '/etc/swanctl/' + kind + '/ike-manager.pem';
        saved[path] = read(path, 16777216);
    }
    try {
        if (active) deploy(empty(), old);
        for (let path in keys(saved)) put(path, null);
        // Incremental loads retain CA certificates even after their files disappear.
        let args = ['swanctl','--load-creds','--noprompt'];
        if (saved['/etc/swanctl/x509ca/ike-manager.pem']) push(args, '--clear');
        run(args);
    } catch (e) {
        let failed = false;
        for (let path, raw in saved) {
            try { put(path, raw); } catch (ignored) { failed = true; }
        }
        try {
            if (active) deploy(old, empty());
            else run(['swanctl','--load-creds','--noprompt']);
        } catch (ignored) { failed = true; }
        require(!failed, '卸载清理失败，服务回滚未确认');
        die(e.message);
    }
    return {ok:true};
};

function session(token) {
    let args = [lib + '/sessions', 'compat'];
    if (token != null) push(args, token);
    try { return json(run(args, 20000)); }
    catch (e) { return {error:'无法核实会话状态'}; }
}

function status(c) {
    let result = {};
    for (let name in ['address','dns','out','lpool','xpool','xauth','l2tp']) result[name] = c[name];
    result.listen = c.listen ?? c.address;
    result.hasPsk = !!c.psk;
    result.stockIdle = false;
    if (!c.l2tp) {
        try { result.stockIdle = !!portState().takeover; } catch (ignored) {}
    }
    result.users = [];
    for (let n, u in c.users)
        push(result.users, {name:n, l2tp:u.l2tp, xauth:u.xauth});
    let conns = command(['swanctl','--list-conns'], 4000);
    let names = [];
    if (conns.rc === 0)
        for (let line in split(conns.data, '\n')) push(names, split(line, ':')[0]);
    result.l2tpUp = index(names, 'im-l2tp') >= 0 && command(['/etc/init.d/ike-lns','running'], 3000).rc === 0;
    result.xauthUp = index(names, 'im-xauth') >= 0;
    result.rows = session().rows;
    result.sessions = type(result.rows) == 'array' ? length(filter(result.rows, r => !r.pending)) : null;
    let logs = command(['logread'], 3000), lines = [];
    result.logError = logs.rc !== 0;
    if (!result.logError)
        for (let line in split(logs.data, '\n'))
            if (match(line, /ike-(compat|setup)(\[[0-9]+\])?:|pppd\[[0-9]+\]: (Peer .* authenticated|Peer .* failed CHAP authentication|.*authentication failed)|ipsec: .*(XAuth|IKE_SA im-)/))
                push(lines, line);
    result.log = join('\n', slice(lines, -30));
    return result;
}

export function commitConfig(c, old, autostart) {
    let active = enabled(c) || enabled(old);
    let change = sprintf('%J', c) !== sprintf('%J', old);
    let enable = autostart && enabled(c);
    let wasEnabled = enable && command(['/etc/init.d/ike-compat','enabled']).rc === 0;
    let deployed = false;
    try {
        if (enable && !wasEnabled) run(['/etc/init.d/ike-compat','enable']);
        if (active) {
            deployed = true;
            deploy(c, old);
        }
        if (change || !fs.lstat(state)) put(state, sprintf('%J', c), true);
    } catch (e) {
        let failed = false;
        if (deployed) {
            try { deploy(old, c); } catch (rollback) { failed = true; }
        }
        if (enable && !wasEnabled && command(['/etc/init.d/ike-compat','disable']).rc !== 0) failed = true;
        require(!failed, '配置应用失败，服务回滚未确认，请检查 fw4 和 swanctl');
        die(e.message);
    }
    return {ok:true};
};

export function main(op, q) {
    let old = config();
    if (op == 'status') return status(old);
    if (op == 'disconnect') {
        require(type(q.token) == 'string' && match(q.token, /^(p-[0-9]+-[0-9]+|i-[0-9]+-[0-9a-f]{16})$/),
                '会话标识无效');
        return session(q.token);
    }
    if (op == 'releasePort') {
        require(!old.l2tp && stockIdle(), '检测到现有配置或系统服务未启用，未更改');
        return releaseStock(portState().takeover, () => ({ok:true}));
    }
    let c = {...old, users:{...old.users}};
    if (op == 'configure') {
        c.listen = q.address;
        for (let k in keys(methods.configure)) {
            if (k == 'out' && 'access' in old) continue;
            if (k != 'psk' || q.psk) c[k] = q[k];
        }
    } else if (op == 'user' || op == 'remove') {
        require(type(q.name) == 'string' && match(q.name, /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,39}$/),
                '用户名格式错误');
        if (op == 'remove') {
            require(q.name in c.users, '用户不存在');
            delete c.users[q.name];
        } else {
            c.users[q.name] = {password:q.password || old.users[q.name]?.password || '',
                               l2tp:q.l2tp, xauth:q.xauth};
        }
    } else {
        require(op == 'boot' || op == 'rebind', '未知操作');
        if (!enabled(c) || (op == 'rebind' && (c.listen ?? c.address) == c.address)) return {ok:true};
    }
    resolve(c);
    if (op == 'rebind' && c.address === old.address) return {ok:true};
    validate(c);
    if (c.l2tp && !old.l2tp) {
        require(!match(run(['netstat','-lnu']), /:1701[[:space:]]/), 'UDP 1701 已占用，请先检查其他 L2TP 服务');
        require(command(['/etc/init.d/xl2tpd','enabled']).rc === 1, '请先检查并停用独立 xl2tpd 自启');
    }
    return commitConfig(c, old, op != 'boot' && op != 'rebind');
};
