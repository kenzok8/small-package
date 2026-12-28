'use strict';
import * as fs from 'fs';
import { acquire, read, command, require, put } from './runtime.uc';

const home = '/etc/ike-manager';
const helper = fs.dirname(sourcepath()) + '/ike-crypto';
const nul = hexdec('00');

function crypto(op, fields) {
    for (let f in fields)
        require(type(f) == 'string' && index(f, nul) < 0, '证书参数异常');
    let result = command([helper, op], 45000, join(nul, fields) + nul, true, true);
    require(result.rc === 0 && length(result.data), '证书处理失败');
    return result.data;
}

function inventory(db) {
    let names = keys(db.clients);
    let fields = [db.ca.cert, db.server.cert, db.ca.key || '', db.server.key || '', db.crl];
    for (let name in names) push(fields, db.clients[name].cert);
    let info = json(crypto('inventory', fields));
    require(type(info.clients) == 'array' && length(info.clients) == length(names), '证书列表不完整');
    for (let i = 0; i < length(names); i++) {
        info.clients[i].name = names[i];
        info.clients[i].exportable = !!db.clients[names[i]].key;
    }
    return {...info, initialized:true, host:db.host, events:db.events ?? []};
}

function uuid() {
    let id = uc(trim(fs.readfile('/proc/sys/kernel/random/uuid')));
    require(length(id) == 36, '无法生成描述文件标识');
    return id;
}

function payload(kind, title, fields) {
    return {PayloadType:kind, PayloadIdentifier:kind + '.' + uuid(), PayloadUUID:uuid(),
            PayloadDisplayName:title, PayloadVersion:1, ...fields};
}

function xml(value) {
    return replace(replace(replace(value, /&/g, '&amp;'), /</g, '&lt;'), />/g, '&gt;');
}

function plist(v) {
    if (type(v) == 'string') return '<string>' + xml(v) + '</string>';
    if (type(v) == 'int') return '<integer>' + v + '</integer>';
    if (type(v) == 'array') return '<array>' + join('', map(v, x => plist(x))) + '</array>';
    let s = '<dict>';
    for (let k, x in v) {
        s += '<key>' + xml(k) + '</key>';
        s += (k == 'PayloadContent' && type(x) == 'string') ? '<data>' + x + '</data>' : plist(x);
    }
    return s + '</dict>';
}

function profile(host, name, fmt, p12, ca) {
    if (fmt == 'p12') return p12;
    if (fmt == 'sswan')
        return b64enc(sprintf('%J', {
            uuid:uuid(), type:'ikev2-cert', name:host + ' ' + name,
            remote:{addr:host, id:host, cert:ca}, local:{id:name, p12, 'rsa-pss':true},
            'ike-proposal':'aes256gcm16-prfsha256-ecp256', 'esp-proposal':'aes256gcm16'
        }));
    let client = payload('com.apple.security.pkcs12', name,
        {PayloadContent:p12, PayloadCertificateFileName:name + '.p12'});
    let root = payload('com.apple.security.root', 'IKEv2 VPN CA',
        {PayloadContent:ca, PayloadCertificateFileName:'ike-ca.cer'});
    let sa = {EncryptionAlgorithm:'AES-256-GCM', DiffieHellmanGroup:19, LifeTimeInMinutes:1440};
    let vpn = payload('com.apple.vpn.managed', host, {
        UserDefinedName:host + ' ' + name, VPNType:'IKEv2', IPv4:{OverridePrimary:1},
        IKEv2:{AuthenticationMethod:'Certificate', RemoteAddress:host, RemoteIdentifier:host,
            LocalIdentifier:name, PayloadCertificateUUID:client.PayloadUUID,
            IKESecurityAssociationParameters:{...sa, IntegrityAlgorithm:'SHA2-256'},
            ChildSecurityAssociationParameters:sa, EnablePFS:0,
            DeadPeerDetectionRate:'Medium', OnDemandEnabled:0}
    });
    let config = payload('Configuration', 'IKEv2 ' + name, {PayloadContent:[root, client, vpn]});
    return b64enc('<?xml version="1.0" encoding="UTF-8"?>\n' +
        '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
        '<plist version="1.0">' + plist(config) + '</plist>');
}

function exportClient(db, info, q) {
    let name = q.name, fmt = q.format;
    require(index(['mobileconfig','sswan','p12'], fmt) >= 0, '格式无效');
    let row = filter(info.clients, r => r.name === name)[0];
    require(row && row.serial === q.serial, '序列号不符');
    require(!info.caExpired && !row.expired && !row.revoked && row.exportable, '不可导出');
    let leaf = db.clients[name];
    let rng = fs.open('/dev/urandom', 'r');
    let bytes = rng.read(48);
    rng.close();
    require(length(bytes) == 48, '无法生成导出密码');
    let password = substr(replace(b64enc(bytes), /[^A-Za-z0-9]/g, ''), 0, 26);
    require(length(password) == 26, '无法生成导出密码');
    let raw = crypto(fmt == 'mobileconfig' ? 'apple' : 'p12',
                     [leaf.key, leaf.cert, db.ca.cert, name, password]);
    let ca = replace(replace(db.ca.cert, /-----[A-Z ]+-----/g, ''), /[[:space:]]/g, '');
    require(length(ca) && b64enc(b64dec(ca)) === ca, 'CA 格式无效');
    return {password, file:name + '.' + fmt, data:profile(db.host, name, fmt, b64enc(raw), ca)};
}

function expiry(now, months) {
    require(type(months) == 'int' && months >= 1 && months <= 120, '有效期须为 1 至 120 个月');
    let t = gmtime(now), day = t.mday;
    t.mon += months;
    while (t.mon > 12) { t.mon -= 12; t.year++; }
    // Clamp month-end dates rather than rolling into the next month.
    let days = [31,28,31,30,31,30,31,31,30,31,30,31];
    if (!(t.year % 4) && ((t.year % 100) || !(t.year % 400))) days[1]++;
    t.mday = min(day, days[t.mon - 1]);
    return timegm(t);
}

function save(db, op, name, now) {
    let t = gmtime(now);
    let stamp = sprintf('%04d-%02d-%02dT%02d:%02d:%02d+00:00',
                        t.year, t.mon, t.mday, t.hour, t.min, t.sec);
    db.events = db.events ?? [];
    push(db.events, stamp + ' ' + op + ' ' + name);
    db.events = slice(db.events, max(0, length(db.events) - 100));
    let data = sprintf('%J', db);
    require(length(data) <= 16777216, '证书数据库过大');
    put(home + '/state.json', data, true);
    require(command(['/bin/sync']).rc === 0, '数据库已写入，请刷新核对持久化状态');
}

function issue(db, info, q, now, renew) {
    require(renew || !(q.name in db.clients), '设备名已使用');
    require(!info.caExpired, '超过 CA 有效期');
    require(index(['mobileconfig','sswan','p12'], q.format) >= 0, '格式无效');
    let end = expiry(now, q.months);
    let pem = crypto('client', [q.name, '' + now, '' + end, db.ca.key, db.ca.cert]);
    let i = index(pem, '-----BEGIN CERTIFICATE-----');
    require(i > 0, '证书输出异常');
    db.clients[q.name] = {key:substr(pem, 0, i), cert:substr(pem, i)};
    let updated = inventory(db);
    let row = filter(updated.clients, r => r.name === q.name)[0];
    let result = exportClient(db, updated, {...q, serial:row.serial});
    if (!renew) save(db, 'issue', q.name, now);
    return result;
}

const swan = '/etc/swanctl/';
const pending = '/var/run/ike-pki.pending';

function checkVersion(db) {
    let old = read(swan + 'x509crl/ike-manager.pem', 16777216);
    require(old !== '', '已发布的吊销列表为空');
    try {
        return crypto('check-crl', [db.ca.cert, db.crl, old ?? '']);
    } catch (e) {
        die('IKE: 请检查系统时间、CRL 签名和吊销列表版本');
    }
}

function swanctl(args) {
    let r = command(['/usr/sbin/swanctl', ...args], 8000);
    require(r.rc === 0, 'strongSwan 凭据操作失败');
    return r.data;
}

function loadCredentials(clear) {
    let args = ['--load-creds','--noprompt'];
    if (clear) push(args, '--clear');
    swanctl(args);
}

function publish(db, result, version, clear) {
    try {
        checkVersion(db);
        require(db.server.key, '服务器私钥缺失');
        for (let kind, value in {x509ca:db.ca.cert, private:db.server.key, x509:db.server.cert, x509crl:db.crl})
            put(swan + kind + '/ike-manager.pem', value);
        loadCredentials(clear);
        swanctl(['--flush-certs','--type','x509_crl']);
        let active = swanctl(['--list-certs','--type','x509_crl','--pem']);
        crypto('active-crl', [db.ca.cert, db.crl, active]);
        put(pending, null);
        return {...result, crlNumber:version, loaded:true};
    } catch (e) {
        return {loaded:false, renewed:!!result.renewed, crlNumber:version,
                error:'数据库已保存，strongSwan 加载未确认，请检查服务后重试刷新 CRL'};
    }
}

function updateCRL(db, info, op, q) {
    let now = time(), due = checkVersion(db) == 'due';
    let version = info.crlNumber, serial = '', name = '', result = {ok:true};
    let rotate = due;
    if (op != 'refresh') {
        name = q.name;
        let row = filter(info.clients, r => r.name === name)[0];
        require(row && row.serial === q.serial, '序列号不符');
        require(op != 'renew' || !row.revoked, '已吊销设备不能续签');
        if (!row.revoked) {
            serial = row.serial;
            rotate = true;
        }
        result = {revoked:true};
    }
    if (rotate) {
        require(type(version) == 'int' && version >= 0 && version < 9223372036854775807, 'CRL 编号异常');
        version++;
        db.crl = crypto('rotate', [db.ca.key, db.ca.cert, '' + now, '' + (now + 604800),
                                  '' + version, db.crl, serial]);
        checkVersion(db);
        if (op == 'refresh') result.renewed = true;
    }
    if (op == 'renew') result = issue(db, info, q, now, true);
    // After a committed revocation, retries must publish the new state, never undo it.
    put(pending, '1');
    if (rotate) save(db, op, name, now);
    return publish(db, result, version);
}

export function manage(op, q) {
    let lock = acquire(home);
    require(fs.lstat(home).uid == 0 && fs.chmod(home, 0700), 'PKI 目录不安全');
    let raw = read(home + '/state.json', 16777216);
    if (raw == null && op == 'list') return {initialized:false, clients:[]};
    require(raw, '请先初始化或离线导入');
    let db = json(raw), info = inventory(db);
    if (op == 'list') {
        delete info.caExpired;
        return info;
    }
    if (op == 'refresh') return updateCRL(db, info, op, q);
    require(type(q.name) == 'string' &&
            match(q.name, /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/), '设备名无效');
    if (op == 'renew' || op == 'revoke') return updateCRL(db, info, op, q);
    if (op == 'issue') return issue(db, info, q, time());
    if (op == 'delete') {
        let row = filter(info.clients, r => r.name === q.name)[0];
        require(row && row.serial === q.serial, '序列号不符');
        require(row.revoked, '请先吊销');
        delete db.clients[q.name];
        save(db, op, q.name, time());
        return {ok:true};
    }
    require(op == 'export', '未知操作');
    return exportClient(db, info, q);
};

function hostType(host) {
    require(type(host) == 'string' && length(host) <= 253 && index(host, '.') > 0, '请输入完整服务器域名');
    if (match(host, /^[0-9.]+$/)) {
        let ip = iptoarr(host);
        require(length(ip) == 4 && join('.', ip) === host, 'IPv4 地址无效');
        let a = ip[0], b = ip[1], c = ip[2];
        require(a > 0 && a < 224 && a != 10 && a != 127 &&
            !(a == 100 && b >= 64 && b <= 127) && !(a == 169 && b == 254) &&
            !(a == 172 && b >= 16 && b <= 31) &&
            !(a == 192 && (b == 168 || (b == 0 && (c == 0 || c == 2)))) &&
            !(a == 198 && (b == 18 || b == 19 || (b == 51 && c == 100))) &&
            !(a == 203 && b == 0 && c == 113), '请填写固定公网 IPv4');
        return 'ipv4';
    }
    for (let label in split(host, '.'))
        require(match(label, /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/), '请输入完整服务器域名');
    return 'server';
}

function pair(op, name, now, months, ca) {
    let args = [name, '' + now, '' + expiry(now, months)];
    if (ca) push(args, ca.key, ca.cert);
    let pem = crypto(op, args);
    let i = index(pem, '-----BEGIN CERTIFICATE-----');
    require(i > 0, '证书输出异常');
    return {key:substr(pem, 0, i), cert:substr(pem, i)};
}

export function initialize(host) {
    let kind = hostType(host), now = time();
    let ca = pair('ca', 'IKEv2 VPN CA', now, 120);
    let server = pair(kind, host, now, 60, ca);
    let crl = crypto('rotate', [ca.key, ca.cert, '' + now, '' + (now + 604800), '1', '', '']);
    return {host, ca, server, crl, clients:{}, events:[]};
};

export function replaceServer(db, q) {
    let info = inventory(db);
    require(q.serial === info.serverSerial, '服务器证书已变化');
    db.server = pair(hostType(q.host), q.host, time(), q.months, db.ca);
    db.host = q.host;
};

function pemBlock(value, kind) {
    require(type(value) == 'string' && index(value, nul) < 0, 'PEM 格式异常');
    let lines = split(trim(value), '\n');
    let begin = trim(shift(lines)), end = trim(pop(lines));
    let label = substr(begin, 11, length(begin) - 16);
    require(begin === '-----BEGIN ' + label + '-----' && end === '-----END ' + label + '-----' &&
            (kind == label || (kind == 'PRIVATE KEY' && index(['RSA PRIVATE KEY','EC PRIVATE KEY'], label) >= 0)),
            'PEM 类型不匹配');
    for (let line in lines) require(match(trim(line), /^[A-Za-z0-9+\/=]+$/), 'PEM 内容异常');
    return value;
}

export function verifyIdentity(db, restoring) {
    hostType(db.host);
    require(type(db.clients) == 'object' && type(db.events ?? []) == 'array', '证书数据无效');
    let args = [db.host, pemBlock(db.ca.cert, 'CERTIFICATE'), pemBlock(db.ca.key, 'PRIVATE KEY'),
                pemBlock(db.crl, 'X509 CRL'), pemBlock(db.server.cert, 'CERTIFICATE'),
                pemBlock(db.server.key, 'PRIVATE KEY')];
    for (let name, row in db.clients) {
        require(match(name, /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/), '客户端设备名无效');
        push(args, name, pemBlock(row.cert, 'CERTIFICATE'), row.key ? pemBlock(row.key, 'PRIVATE KEY') : '');
    }
    let verified = json(crypto('validate', args));
    checkVersion(db);
    let info = inventory(db);
    if (verified.expired) {
        require(restoring, '吊销列表已过期');
        let now = time();
        db.crl = crypto('rotate', [db.ca.key, db.ca.cert, '' + now, '' + (now + 604800),
                                  '' + (info.crlNumber + 1), db.crl, '']);
        checkVersion(db);
        info = inventory(db);
    }
    delete info.caExpired;
    return {...info, revoked:verified.revoked};
};

// Called under the common state lock. The network commit is the last fallible step.
export function activateIdentity(db, op, name, commit) {
    let saved = {}, path = home + '/state.json';
    for (let k in ['x509ca','private','x509','x509crl'])
        saved[swan + k + '/ike-manager.pem'] = read(swan + k + '/ike-manager.pem', 16777216);
    saved[path] = read(path, 16777216);
    saved[pending] = read(pending, 4096);
    checkVersion(db);
    let previous = saved[swan + 'x509ca/ike-manager.pem'];
    // Older releases could leave the managed CA in charon after uninstall.
    let replacing = previous && previous != db.ca.cert;
    if (!previous && !saved[path]) {
        let loaded = swanctl(['--list-certs','--type','x509','--flag','ca']);
        replacing = !!match(loaded, /subject:[[:space:]]+"CN=IKEv2 VPN CA"/);
    }
    let publishing = false;
    try {
        put(pending, '1');
        if (op) save(db, op, name, time());
        else {
            let raw = sprintf('%J', db);
            require(length(raw) <= 16777216, '证书数据库过大');
            put(path, raw, true);
        }
        let version = inventory(db).crlNumber;
        publishing = true;
        let result = publish(db, {ok:true}, version, replacing);
        require(result.loaded, 'strongSwan 加载未确认');
        if (commit) commit();
        return result;
    } catch (e) {
        let failed = false;
        for (let target, value in saved) {
            try { put(target, value, true); } catch (ignored) { failed = true; }
        }
        try {
            loadCredentials(publishing && previous != db.ca.cert);
            swanctl(['--flush-certs','--type','x509_crl']);
        } catch (ignored) { failed = true; }
        require(!failed, '凭据回滚未确认，请检查 strongSwan');
        die(e.message);
    }
};
