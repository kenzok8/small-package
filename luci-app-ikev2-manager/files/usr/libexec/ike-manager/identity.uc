'use strict';
import * as fs from 'fs';
import { acquire, read, require } from './runtime.uc';
import { home, state, config, empty, resolve, validate, portState, releaseStock, commitConfig, profile } from './compat.uc';
import { initialize, verifyIdentity, activateIdentity, replaceServer } from './pki.uc';
import { seal, decodeArchive, digestOf } from './transfers.uc';

const file = home + '/state.json';
const archive = fs.dirname(sourcepath()) + '/ike-archive';

export function checkConfig(c, db, deferPort) {
    let defaults = empty();
    require(type(c) == 'object', '配置格式异常');
    for (let k in keys(c))
        require(k in defaults || index(['listen','access','profile'], k) >= 0, '配置字段无效');
    require((c.v2 === false || (db && c.v2 === true && c.host === db.host)) &&
            type(c.users) == 'object', '服务器身份或账号配置无效');
    require(length(sprintf('%J', c)) <= 262144, '配置文件过大');
    resolve(c);
    validate(c);
    if (!deferPort && c.l2tp && !config().l2tp) {
        let port = portState();
        require(!port.blocked, port.blocked);
        require(!port.takeover, '请重新核对并确认接管，或先在兼容协议管理页释放系统 L2TP 端口');
    }
};

function activate(db, c, op, name) {
    let old = config();
    let commit = c ? () => commitConfig(c, old, true) : null;
    if (db) return activateIdentity(db, op, name, commit);
    return commit();
}

export function configure(q) {
    let raw = read(file, 16777216), c = q.config;
    let db = raw == null ? null : json(raw);
    require(!db || q.host === db.host, '更换服务器地址请使用服务器换证功能');
    require(db || q.host || c.xauth || c.l2tp || fs.lstat(state), '请选择协议或填写服务器地址');
    if (!db && q.host) db = initialize(q.host);
    c.host = db?.host ?? '';
    let takeover = q.takeover;
    require(!takeover || (c.l2tp && !config().l2tp), 'L2TP 状态已变化，请重新核对');
    checkConfig(c, db, !!takeover);
    if (db) verifyIdentity(db, false);
    let apply = () => {
        activate(db, c, !raw && db ? 'init' : null, '');
        return {ok:true};
    };
    return takeover ? releaseStock(takeover, apply) : apply();
};

export function recoverData(data, restore) {
    require(!fs.lstat(file) && !fs.lstat(state), '仅可恢复到空实例，禁止覆盖现有配置');
    let c = data.legacy ? empty() : data.config, db = data.pki;
    let result = {ok:true};
    if (db !== null) {
        let info = verifyIdentity(db, true);
        for (let k in ['host','fingerprint','crlNumber','serverExpiry','revoked']) result[k] = info[k];
        result.clients = length(info.clients);
    }
    checkConfig(c, db);
    result.profile = profile(c);
    result.access = c.access;
    result.accounts = length(keys(c.users));
    result.hasPsk = !!c.psk;
    for (let k in ['v2','l2tp','xauth','listen','address','pool','lpool','xpool','dns','out'])
        result[k] = c[k] ?? '';
    if (restore) activate(db, c, null, '');
    return {...result, digest:data.digest};
};

function secure(path, kind) {
    let st = fs.lstat(path);
    require(st && st.type == kind && st.uid == 0 && !(st.mode & 077) &&
            (kind == 'directory' || st.nlink == 1), '导入目录须为 root 0700，文件须为 root 0600');
}

function staged(q, apply) {
    let dir = '/tmp/ike-pki-import', f = dir + '/bundle', password = dir + '/password';
    secure(dir, 'directory');
    secure(f, 'file');
    let blob = read(f, 16777216);
    if (fs.lstat(password)) {
        secure(password, 'file');
        let data = decodeArchive(archive, blob, {key:read(password, 256), digest:q.digest}, apply);
        return recoverData(data, apply);
    }
    let digest = digestOf(blob);
    require(!apply || q.digest === digest, '预览后文件已变化');
    let db = json(blob);
    db.events = [];
    let info = verifyIdentity(db, false);
    if (apply) activate(db, null, 'import', '');
    return {...info, digest};
}

export function identity(op, q) {
    let lock = acquire(home);
    require(fs.lstat(home).uid == 0 && fs.chmod(home, 0700), 'PKI 目录不安全');
    let raw = read(file, 16777216);
    if (op == 'backup') {
        require(raw || fs.lstat(state), '没有可备份的配置');
        let sealed = seal(archive, raw ? json(raw) : null, config());
        return {archive:true, file:'ipsec-manager.enc', password:sealed.password, data:b64enc(sealed.blob)};
    }
    if (op == 'server') {
        require(raw, '请先初始化');
        let db = json(raw);
        replaceServer(db, q);
        verifyIdentity(db, false);
        let c = fs.lstat(state) ? config() : null;
        if (c) {
            c.host = db.host;
            checkConfig(c, db);
        }
        return activate(db, c, 'server', db.host);
    }
    require(raw == null, '已初始化，禁止覆盖');
    if (op == 'init') {
        let db = initialize(q.host);
        verifyIdentity(db, false);
        return activate(db, null, 'init', '');
    }
    require(op == 'inspect' || op == 'apply', '未知操作');
    return staged(q, op == 'apply');
};
