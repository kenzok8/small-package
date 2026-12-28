'use strict';
import * as fs from 'fs';

export function require(ok, reason) {
    if (!ok) die('IKE: ' + reason);
};

export function message(e) {
    return index(e.message || '', 'IKE: ') == 0 ? substr(e.message, 5) : '操作失败，请检查配置与依赖';
};

// argv is always passed positionally. Neither secrets nor JSON enter shell text.
export function command(args, timeout, input, archive, binary) {
    let out = fs.mkstemp(), src = input == null ? null : fs.mkstemp();
    require(out && (input == null || src), '无法创建临时文件');
    if (src) {
        let raw = binary ? input : sprintf('%J', input);
        require(src.write(raw) == length(raw) && src.flush() && src.seek(0), '无法写入请求');
    }
    let redirect = src ? '/proc/self/fd/' + src.fileno() : '/dev/null';
    let script = 'ulimit -f ' + (archive ? '65536' : '8193') + ' || exit 1; exec "$@" 2>/dev/null <' + redirect +
                 ' >/proc/self/fd/' + out.fileno();
    let rc = system(['/bin/sh', '-c', script, 'ike', ...args], timeout || 18000);
    if (src) src.close();
    let limit = binary ? 16777216 + 32 : 4194304;
    let data = out.seek(0) ? out.read(limit + 1) : null;
    out.close();
    require(length(data) <= limit, '命令输出过大');
    return {rc, data:data || ''};
};

export function run(args, timeout) {
    let r = command(args, timeout);
    require(r.rc === 0, '执行失败 ' + fs.basename(args[0]));
    return r.data;
};

export function request(args, input, timeout, archive) {
    let r = command(args, timeout, input, archive);
    let reply = json(r.data);
    require(type(reply) == 'object', '服务响应无效');
    require(!reply.error, reply.error);
    require(r.rc === 0, '服务调用失败');
    return reply;
};

export function directory(path) {
    let st = fs.lstat(path);
    if (!st) require(fs.mkdir(path, 0700), '无法创建配置目录');
    else require(st.type == 'directory', '配置目录无效');
};

export function acquire(home) {
    directory(home);
    let lock = fs.open(home + '/lock', 'ae', 0600);
    require(lock && lock.lock('x'), '无法锁定配置');
    return lock;
};

export function read(path, limit) {
    let st = fs.lstat(path);
    if (!st) return null;
    require(st.type == 'file' && st.size <= limit, '配置文件无效或过大');
    let raw = fs.readfile(path, limit + 1);
    require(raw != null && length(raw) == st.size, '读取配置失败');
    return raw;
};

export function put(path, data, durable) {
    if (data == null) {
        if (fs.lstat(path)) require(fs.unlink(path), '删除文件失败');
        return;
    }
    let st = fs.lstat(path);
    if (st && st.type == 'file' && !(st.mode & 077) && st.size == length(data) &&
        fs.readfile(path) === data) return;
    let parent = fs.dirname(path);
    directory(parent);
    let tmp = fs.mkdtemp(parent + '/.ike.XXXXXX');
    require(tmp, '无法创建临时目录');
    let file = tmp + '/next';
    try {
        let f = fs.open(file, 'w', 0600);
        require(f && f.write(data) === length(data) && f.flush() && f.close(), '写入文件失败');
        require(fs.chmod(file, 0600) && fs.stat(file).size == length(data), '配置文件写入不完整');
        if (durable) run(['/bin/sync']);
        require(fs.rename(file, path), '无法提交配置');
    } catch (e) {
        fs.unlink(file);
        fs.rmdir(tmp);
        die(e.message);
    }
    fs.rmdir(tmp);
};
