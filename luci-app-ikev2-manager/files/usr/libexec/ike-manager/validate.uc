'use strict';
import { stdin } from 'fs';

function require(ok, reason) {
    if (!ok) {
        print(sprintf('%J', {error:reason}));
        exit(0);
    }
}

function matches(value, pattern) {
    if (type(value) != 'string') return false;
    let m = match(value, pattern);
    return m && m[0] === value;
}

function ipv4(value) {
    let a = type(value) == 'string' ? iptoarr(value) : null;
    require(length(a) == 4 && join('.', a) === value, '请填写有效 IPv4 地址');
    return ((a[0] * 256 + a[1]) * 256 + a[2]) * 256 + a[3];
}

function unicast(value) {
    let ip = ipv4(value);
    require(ip > 0 && ip < 0xe0000000 && (ip >> 24) != 127, '请使用单播 IPv4');
    return ip;
}

function subnet(value) {
    let parts = type(value) == 'string' ? split(value, '/') : [];
    require(length(parts) == 2 && index(['24', '255.255.255.0', '0.0.0.255'], parts[1]) >= 0,
            '请使用私有 /24 网段');
    let ip = ipv4(parts[0]);
    require(ip % 256 == 0, '请输入有效的 /24 网络地址');
    return ip;
}

function profile(c) {
    let p = {first:'', last:'', extra:'', legacy:false, restrict:false, proxy:false,
             dnsPort:5333, tcpPort:5331, udpPort:5332, mark:101, dnsTargets:'', mss:0};
    let raw = 'profile' in c ? c.profile : {};
    require(type(raw) == 'object', '未知高级设置');
    for (let k, value in raw) {
        require(k in p, '未知高级设置');
        require(type(value) == type(p[k]), '高级设置类型错误');
        p[k] = value;
    }
    let used = [1701, 4500];
    for (let port in [p.dnsPort, p.tcpPort, p.udpPort]) {
        require(port >= 1024 && port <= 65535 && index(used, port) < 0,
                '代理端口须不同，使用 1024–65535，避开 VPN 端口');
        push(used, port);
    }
    require(p.mark > 0 && p.mark <= 0xffffffff, 'UDP mark 无效');
    require(!p.mss || (p.mss >= 536 && p.mss <= 1460), 'MSS 须为 0 或 536–1460');
    if (p.first || p.last) {
        let net = subnet(c.pool), first = ipv4(p.first), last = ipv4(p.last);
        require(net < first && first <= last && last < net + 255, '范围须在 IKEv2 /24 内且按升序');
    }
    let targets = trim(p.dnsTargets) ? split(trim(p.dnsTargets), /[[:space:]]+/) : [];
    require(length(targets) <= 8, '最多 8 个额外 DNS 地址');
    for (let addr in targets) unicast(addr);
    if (p.extra) unicast(p.extra);
    if (c.v2 && p.proxy)
        require(c.access?.internet === true && c.access?.home === true,
                'HomeProxy 需要同时允许互联网和家庭局域网');
    return p;
}

function accounts(c) {
    require(type(c.users) == 'object' && length(keys(c.users)) <= 128, '最多允许 128 名用户');
    let allowed = {l2tp:false, xauth:false};
    for (let name, u in c.users) {
        require(matches(name, /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,39}$/), '用户名格式错误');
        require(type(u) == 'object' && type(u.l2tp) == 'bool' && type(u.xauth) == 'bool', '权限无效');
        require(matches(u.password, /^[A-Za-z0-9_+@%.,:!=-]{12,96}$/),
                '密码须为 12 至 96 位，限字母、数字及 _+@%.,:!=-');
        if (u.l2tp) allowed.l2tp = true;
        if (u.xauth) allowed.xauth = true;
    }
    require(type(c.l2tp) == 'bool' && type(c.xauth) == 'bool', '权限无效');
    require(!('v2' in c) || type(c.v2) == 'bool', 'IKEv2 开关无效');
    if (c.psk !== '' || c.l2tp || c.xauth)
        require(matches(c.psk, /^[A-Za-z0-9_+@%.,:!=-]{24,96}$/),
                'PSK 须为 24 至 96 位，限字母、数字及 _+@%.,:!=-');
    for (let kind in ['l2tp','xauth'])
        require(!c[kind] || allowed[kind], '请先添加授权用户，移除最后一名用户前请先关闭协议');
}

function pools(c, facts) {
    let nets = [];
    for (let key in (c.v2 ? ['lpool','xpool','pool'] : ['lpool','xpool'])) {
        let net = subnet(c[key]);
        require((net >> 24) == 10 || (net >> 20) == 0xac1 || (net >> 16) == 0xc0a8,
                '请使用私有 /24 网段');
        require(index(nets, net) < 0, '地址池重叠');
        push(nets, net);
    }
    let entries = match(facts.pools, /([^[:space:]{}]+) \{base=([0-9.]+) size=([0-9]+)/g) || [];
    for (let m in entries) {
        if (m[1] == 'im-xpool' || m[1] == 'im-v2pool') continue;
        let base = ipv4(m[2]), size = int(m[3], 10);
        require(size >= 0 && size <= 4294967296 - base, '无法核实 IPsec 地址池');
        for (let net in nets)
            require(base + size <= net || base > net + 255, '与现有 IPsec 地址池重叠');
    }
    for (let line in split(facts.routes, '\n')) {
        let m = match(line, /^([0-9.]+)\/([0-9]+) /);
        if (!m) continue;
        let prefix = int(m[2], 10);
        require(prefix <= 32, '无法核实路由前缀');
        let size = 1 << (32 - prefix), base = ipv4(m[1]);
        require(base % size == 0, '无法核实路由网段');
        for (let net in nets)
            require(base + size <= net || base > net + 255, '地址池与现有路由重叠');
    }
}

function validate(c, p, facts) {
    for (let k in ['address','dns','lpool','xpool','out'])
        require(type(c[k]) == 'string' && length(c[k]) <= 32, '参数过长');
    accounts(c);
    if (!c.v2 && !c.l2tp && !c.xauth) return;
    if (c.v2) {
        require(type(c.host) == 'string' && length(c.host) > 0 && length(c.host) <= 253, '服务器域名无效');
        for (let label in split(c.host, '.'))
            require(matches(label, /^[A-Za-z0-9][A-Za-z0-9-]{0,62}$/), '服务器域名无效');
    }
    unicast(c.address);
    unicast(c.dns);
    require(index(facts.addresses, c.address) >= 0, '监听地址必须是本机 IPv4');
    if (c.v2 && p.extra) require(index(facts.addresses, p.extra) >= 0, '额外监听地址不在本机');
    if (c.v2 && p.proxy)
        for (let k in ['dnsPort','tcpPort','udpPort','mark'])
            require(p[k] === facts.proxy[k], '请核对 HomeProxy 的端口和 mark');
    let devices = [c.out];
    if ('access' in c) {
        let a = c.access;
        require(type(a) == 'object' && length(keys(a)) == 3 && type(a.internet) == 'bool' &&
                type(a.home) == 'bool' && type(a.lan) == 'string', '访问权限无效');
        require(!a.internet || c.out, '请选择互联网出口');
        require(!a.home || a.lan, '请选择家庭局域网接口');
        push(devices, a.lan);
    }
    for (let dev in devices) {
        if (!dev) continue;
        require(matches(dev, /^[a-zA-Z0-9_.-]{1,15}$/) && index(['.','..','lo'], dev) < 0 &&
                index(facts.devices, dev) >= 0, '出口设备无效');
    }
    pools(c, facts);
}

try {
    let raw = stdin.read(1048577);
    require(raw && length(raw) <= 1048576, '配置或网络状态过大');
    let req = json(raw);
    require(type(req.config) == 'object', '配置无效');
    let p = profile(req.config);
    if (ARGV[0] == 'validate') validate(req.config, p, req.facts);
    else require(ARGV[0] == 'profile', '未知操作');
    print(sprintf('%J', {profile:p}));
} catch (e) {
    print('{"error":"无法核实配置，请检查网络参数"}');
}
