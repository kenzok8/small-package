'use strict';
'require baseclass';
'require rpc';
'require uci';
'require ui';
'require tools.clashoo as clashoo';

var callTest = rpc.declare({ object: 'luci.clashoo', method: 'landing_test', expect: {} });
var callStatus = rpc.declare({ object: 'luci.clashoo', method: 'landing_status', expect: {} });
var callGroups = rpc.declare({ object: 'luci.clashoo', method: 'landing_groups', expect: {} });

var NODE_KEYS = ['type', 'server', 'port', 'username', 'password', 'cipher', 'tls'];
var KEYS = NODE_KEYS.concat('enabled', 'front', 'group', 'match');
/* 两个内核都支持的 SS 加密方式；不支持的会让内核拒绝整份配置 */
var SS_CIPHER = /^(aes-(128|192|256)-gcm|(x?chacha20)-ietf-poly1305|2022-blake3-(aes-(128|256)-gcm|chacha20-poly1305))$/;
var PROTOCOLS = { socks5: 'SOCKS5', http: 'HTTP', ss: 'Shadowsocks' };

var CSS = [
  '.ldg{--ln:rgba(128,128,128,.24);--ic:rgba(128,128,128,.12);--mut:#6b7280;--dim:#8d939c;--blue:#2f7fd0;--warm:#d98512;--glow:rgba(240,165,50,.2);--hm:#fff3df;--red:#d0473b;--ok:#22935a;font-size:13px;line-height:1.5}',
  /* 底色、边框和阴影沿用页面卡片，只去掉内边距 */
  '.cl-wrap.cl-config-page #cl-panel-proxy .cbi-section.ldg{padding:0!important;overflow:hidden}',
  '.cl-theme-dark .ldg{--mut:#a0a0a8;--dim:#85858d;--blue:#6aa9e9;--warm:#f5b961;--glow:rgba(245,185,97,.2);--hm:#3d3325;--red:#ec7b70;--ok:#6fcf97}',
  '.ldg *{box-sizing:border-box;min-width:0}',
  '.ldg .ldg-hd{display:flex;align-items:center;gap:10px;margin:0;padding:14px 18px}',
  '.ldg-hd b{font-size:14px;font-weight:600;white-space:nowrap}.ldg-st{flex:1;color:var(--mut);font-size:12px}.ldg-st.ok{color:var(--ok)}.ldg-st.err{color:var(--red)}',
  '.ldg-sw{flex:none;width:38px;height:22px;border-radius:11px;background:rgba(128,128,128,.5);position:relative;cursor:pointer;transition:background .2s}',
  '.ldg-sw::after{content:"";position:absolute;left:2px;top:2px;width:18px;height:18px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.3);transition:left .2s}.ldg-sw.on{background:var(--ok)}.ldg-sw.on::after{left:18px}',
  '.ldg-sw:focus-visible,.ldg a:focus-visible,.ldg-k:focus-visible{outline:2px solid var(--blue);outline-offset:2px}',
  '.ldg.closed>:not(.ldg-hd){display:none}',
  '.ldg-rt{display:grid;grid-template-columns:1fr 1.5fr 1fr;padding:14px 18px 20px}.ldg-s{text-align:center;position:relative;padding:0 8px}',
  '.ldg-s::before,.ldg-s::after{content:"";position:absolute;top:27px;height:2px;width:calc(50% - 38px);background:repeating-linear-gradient(90deg,var(--ln) 0 6px,transparent 6px 12px)}.ldg-s::before{left:0}.ldg-s::after{right:0}.ldg-s:first-child::before,.ldg-s:last-child::after{display:none}',
  '.ldg-o{width:56px;height:56px;border-radius:50%;background:var(--ic);display:flex;align-items:center;justify-content:center;margin:0 auto 12px;color:var(--mut);transition:background .5s,color .5s,box-shadow .5s}.ldg-o svg{width:25px;height:25px;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}',
  '.ldg-s small{display:block;font-size:12px;line-height:18px;color:var(--mut)}.ldg-v{display:flex;align-items:center;justify-content:center;min-height:36px;margin:4px 0}.ldg-s strong{font-weight:600;font-size:15px;line-height:1.4;overflow-wrap:anywhere}.ldg-s em{font-style:normal;font-size:12px;color:var(--dim)}',
  '.ldg a{color:var(--blue);cursor:pointer;font-size:12px;text-decoration:none}.ldg a:hover{text-decoration:underline}',
  '.ldg-rt.ok .ldg-s:nth-child(1)::after,.ldg-rt.err .ldg-s:nth-child(1)::after{background:var(--blue)}.ldg-rt.ok .ldg-s:nth-child(2)::before{background:linear-gradient(90deg,var(--blue),var(--warm))}.ldg-rt.ok .ldg-s:nth-child(2)::after,.ldg-rt.ok .ldg-s:nth-child(3)::before{background:var(--warm)}.ldg-rt.err .ldg-s:nth-child(2)::before{background:linear-gradient(90deg,var(--blue),var(--red))}',
  '.ldg-rt.ok .ldg-s:nth-child(1) .ldg-o,.ldg-rt.err .ldg-s:nth-child(1) .ldg-o{color:var(--blue)}.ldg-rt.ok .ldg-s:nth-child(2) .ldg-o{background:var(--hm);color:var(--warm);box-shadow:0 0 0 7px var(--glow),0 0 36px 8px var(--glow)}.ldg-rt.ok .ldg-win{fill:currentColor}.ldg-rt.ok .ldg-s:nth-child(3) .ldg-o{color:var(--warm)}.ldg-rt.err .ldg-s:nth-child(2) .ldg-o{color:var(--red)}.ldg-rt.ok .ldg-s:last-child strong{font-size:17px;line-height:1.35}',
  '@keyframes ldg-x{from{clip-path:inset(0 100% 0 0)}to{clip-path:inset(0)}}@keyframes ldg-y{from{clip-path:inset(0 0 100% 0)}to{clip-path:inset(0)}}@keyframes ldg-p{50%{opacity:.45}}',
  '.ldg-rt.lit .ldg-s::before,.ldg-rt.lit .ldg-s::after{animation:ldg-x .2s linear both}.ldg-rt.lit .ldg-s:nth-child(2)::before{animation-delay:.2s}.ldg-rt.lit .ldg-s:nth-child(2)::after{animation-delay:.45s}.ldg-rt.lit .ldg-s:nth-child(3)::before{animation-delay:.65s}.ldg-rt.wait .ldg-s:nth-child(2) .ldg-o{animation:ldg-p 1.2s infinite}',
  '#cl-panel-proxy .ldg input,#cl-panel-proxy .ldg select{box-sizing:border-box!important;min-width:0!important;min-height:0!important;margin:0!important;line-height:normal!important;font-size:13px!important;border-radius:8px!important;box-shadow:none!important}',
  '#cl-panel-proxy .ldg .ldg-in{width:100%!important;max-width:340px!important;height:36px!important;padding:0 14px!important;text-align:center}',
  '#cl-panel-proxy .ldg .ldg-in:focus,#cl-panel-proxy .ldg .ldg-add:focus{outline:none!important;border-color:var(--warm)!important;box-shadow:0 0 0 3px var(--glow)!important}.ldg input::placeholder{color:var(--mut)!important;opacity:1!important;font-style:normal!important}',
  /* 有的主题去掉了下拉箭头，这里自己画 */
  '#cl-panel-proxy .ldg .ldg-sel{-webkit-appearance:none!important;appearance:none!important;width:200px!important;max-width:100%!important;height:36px!important;padding:0 28px 0 12px!important;text-overflow:ellipsis;background-image:url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 12 12\' fill=\'none\' stroke=\'%238d939c\' stroke-width=\'1.6\' stroke-linecap=\'round\' stroke-linejoin=\'round\'%3E%3Cpath d=\'M3 4.5l3 3 3-3\'/%3E%3C/svg%3E")!important;background-repeat:no-repeat!important;background-position:right 9px center!important;background-size:12px!important}',
  '.ldg-er{color:var(--red);font-size:12px;padding:0 18px 14px;text-align:center}.ldg-er:empty{display:none}',
  '.ldg-ft{border-top:1px solid var(--ln);padding:12px 18px;display:flex;flex-wrap:wrap;gap:8px;align-items:center}.ldg-ft>span:first-child{color:var(--mut);font-size:12px;margin-right:4px}.ldg-k{display:inline-flex;align-items:center;gap:8px;background:var(--ic);border-radius:7px;height:30px;padding:0 6px 0 11px;max-width:100%}.ldg-k.grp{box-shadow:inset 0 0 0 1px var(--glow);color:var(--warm)}.ldg .ldg-k a{color:var(--dim);font-size:15px;line-height:1;padding:2px 5px}',
  '#cl-panel-proxy .ldg .ldg-pick,#cl-panel-proxy .ldg .ldg-add{height:30px!important;border-style:dashed!important;border-radius:7px!important}#cl-panel-proxy .ldg .ldg-pick{width:120px!important}#cl-panel-proxy .ldg .ldg-add{width:190px!important;max-width:100%!important;padding:0 10px!important}',
  '@media(max-width:600px){.ldg .ldg-hd{padding:12px 14px;flex-wrap:wrap}.ldg-st{order:9;flex:1 0 100%}.ldg-st:empty{display:none}.ldg-hd .ldg-sw{margin-left:auto}.ldg-rt{grid-template-columns:1fr;padding:14px 14px 0}.ldg-s{text-align:left;padding:0 0 22px 62px;min-height:72px}.ldg-o{position:absolute;left:0;top:0;width:46px;height:46px;margin:0}.ldg-o svg{width:21px;height:21px}.ldg-s::before{display:none}.ldg-s::after{left:22px;right:auto;top:52px;bottom:6px;width:2px;height:auto;background:repeating-linear-gradient(var(--ln) 0 6px,transparent 6px 12px)}.ldg-rt.ok .ldg-s:nth-child(1)::after{background:linear-gradient(var(--blue),var(--warm))}.ldg-rt.err .ldg-s:nth-child(1)::after{background:linear-gradient(var(--blue),var(--red))}.ldg-rt.lit .ldg-s::after{animation-name:ldg-y}.ldg-rt.ok .ldg-s:nth-child(2) .ldg-o{box-shadow:0 0 0 5px var(--glow),0 0 24px 5px var(--glow)}.ldg-v{justify-content:flex-start}#cl-panel-proxy .ldg .ldg-in{max-width:none!important;text-align:left}.ldg-ft{padding:12px 14px}.ldg-ft>span:first-child{width:100%}}',
  '@media(prefers-reduced-motion:reduce){.ldg *,.ldg *::before,.ldg *::after{animation:none!important;transition:none!important}}'
].join('\n');

var ICONS = {
  air: '<path d="M21 3 10.5 13.5M21 3l-6.5 18-4-7.5L3 9.5z"/>',
  home: '<path d="M3.5 11 12 4l8.500 7M6 9.300V20h12V9.300"/><rect class="ldg-win" x="9.800" y="12.500" width="4.400" height="4.400" rx=".6"/>',
  web: '<circle cx="12" cy="12" r="8.500"/><path d="M3.500 12h17M12 3.500c5 5 5 12 0 17M12 3.500c-5 5-5 12 0 17"/>'
};

function icon(name) {
  var o = E('div', { 'class': 'ldg-o' });
  o.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true">' + ICONS[name] + '</svg>';
  return o;
}

function decode(s) {
  try { return decodeURIComponent(s); } catch (e) { return s; }
}

function unbase64(s) {
  try {
    var raw = atob(s.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, ''));
    return decodeURIComponent(raw.split('').map(function (c) {
      return '%' + ('0' + c.charCodeAt(0).toString(16)).slice(-2);
    }).join(''));
  } catch (e) { return null; }
}

function isIPv4(s) {
  var m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  return !!m && m.slice(1).every(function (n) { return String(+n) === n && +n < 256; });
}

function isIPv6(s) {
  if (!/^[0-9a-f:]+$/i.test(s) || s.indexOf(':::') >= 0) return false;
  var halves = s.split('::');
  if (halves.length > 2) return false;
  var groups = halves.reduce(function (a, h) { return a.concat(h ? h.split(':') : []); }, []);
  return groups.every(function (g) { return /^[0-9a-f]{1,4}$/i.test(g); }) &&
    (halves.length === 2 ? groups.length < 8 : groups.length === 8);
}

function isDomain(s) {
  return s.length < 254 && !/(^|\.)\d+$/.test(s) && s.split('.').every(function (l) {
    return /^[a-z0-9_\u0080-\uffff]([a-z0-9_\u0080-\uffff-]{0,61}[a-z0-9_\u0080-\uffff])?$/i.test(l);
  });
}

function isHost(s) { return isIPv4(s) || isIPv6(s) || isDomain(s); }
function isPort(s) { return /^\d{1,5}$/.test(s) && +s > 0 && +s < 65536; }

/* "host:port" 或 "[v6]:port" */
function splitHostPort(s) {
  var m = /^\[([^\]]+)\]:(\d+)$/.exec(s) || /^([^:]+):(\d+)$/.exec(s);
  return m && isHost(m[1]) && isPort(m[2]) ? { server: m[1], port: m[2] } : null;
}

function splitUser(s) {
  var i = s.indexOf(':');
  return i < 0 ? { username: s, password: '' } : { username: s.slice(0, i), password: s.slice(i + 1) };
}

function parseLink(scheme, rest) {
  rest = rest.replace(/#.*$/, '');
  var query = (/\?(.*)$/.exec(rest) || [])[1] || '';
  rest = rest.replace(/\?.*$/, '').replace(/\/+$/, '');
  if (scheme === 'ss') {
    if (/(^|&)plugin=/.test(query)) return null;
    if (rest.indexOf('@') < 0) rest = unbase64(rest) || '';
    var at = rest.lastIndexOf('@'), cred = at < 0 ? '' : rest.slice(0, at);
    if (cred.indexOf(':') < 0) cred = unbase64(decode(cred)) || '';
    else cred = decode(cred);
    var ss = at < 0 ? null : splitHostPort(rest.slice(at + 1)), cp = splitUser(cred);
    if (!ss || !cp.username || !cp.password || !SS_CIPHER.test(cp.username.toLowerCase())) return null;
    return { type: 'ss', server: ss.server, port: ss.port, cipher: cp.username.toLowerCase(), password: cp.password };
  }
  var i = rest.lastIndexOf('@'), node = splitHostPort(rest.slice(i + 1));
  if (!node && i < 0) {
    /* socks5://地址:端口:账号:密码 */
    var raw = /^(\[[^\]]+\]|[^:]+):(\d+):([^:]*):(.*)$/.exec(rest);
    node = raw && splitHostPort(raw[1] + ':' + raw[2]);
    if (node) { node.username = decode(raw[3]); node.password = decode(raw[4]); }
  }
  if (!node) return null;
  if (i >= 0) {
    var user = rest.slice(0, i), plain = user.indexOf(':') < 0 ? unbase64(decode(user)) : null;
    var up = splitUser(plain && plain.indexOf(':') > 0 ? plain : user);
    node.username = plain && plain.indexOf(':') > 0 ? up.username : decode(up.username);
    node.password = plain && plain.indexOf(':') > 0 ? up.password : decode(up.password);
  }
  node.type = scheme.indexOf('socks') === 0 ? 'socks5' : 'http';
  if (scheme === 'https') node.tls = '1';
  return node;
}

/* 识别商家给的各种写法；认不出返回 null。guess 表示没写明协议，要试一下才知道 */
function parseNode(text) {
  text = String(text || '').trim();
  var link = /(?:^|\s)(socks5h?|socks|https?|ss):\/\/(\S+)/i.exec(text);
  if (link) return parseLink(link[1].toLowerCase(), link[2]);
  if (/:\/\//.test(text)) return null;
  /* 单独一行写明协议的，按它来，不用试 */
  var kind = '';
  text = text.replace(/(^|[\s,;])(?:协议|类型|type|protocol)\s*[:：=]\s*(socks5h?|socks|https?)(?=$|[\s,;])/i, function (m, a, k) { kind = k.toLowerCase(); return a; }).trim();
  var found = parsePlain(text);
  if (found && kind) {
    delete found.guess;
    found.type = kind.indexOf('socks') === 0 ? 'socks5' : 'http';
    if (kind === 'https') found.tls = '1';
  }
  return found;
}

function parsePlain(text) {

  var label = /^(?:ip|host|server|address|port|user(?:name)?|login|pass(?:word)?|ip\s*地址|服务器(?:地址)?|主机|地址|端口|用户名?|账号|帐号|密码)\s*[:：=]\s*/i;
  var parts = text.split(/[\r\n]+/).map(function (l) {
    l = l.trim();
    /* 用户名正好叫 user 之类的，别当成标签去掉 */
    return /^[^:\s]+(:[^:\s]+){3}$/.test(l) ? l : l.replace(label, '');
  }).filter(Boolean);
  if (parts.length === 1) {
    var line = parts[0], node, i = line.lastIndexOf('@');
    if (i > 0) {
      node = splitHostPort(line.slice(i + 1));
      if (node) return Object.assign({ type: 'socks5', guess: true }, node, splitUser(line.slice(0, i)));
      node = splitHostPort(line.slice(0, line.indexOf('@')));
      if (node) return Object.assign({ type: 'socks5', guess: true }, node, splitUser(line.slice(line.indexOf('@') + 1)));
    }
    var exact = /^(\[[^\]]+\]|[^:\s,|;]+):(\d+):[^:\s]+:\S+$/.exec(line);
    if (/[\s,|;]/.test(line) && !(exact && splitHostPort(exact[1] + ':' + exact[2]))) parts = line.split(/[\s,|;]+/).map(function (p) { return p.replace(label, ''); }).filter(Boolean);
    else {
      var v6 = /^\[([^\]]+)\]:(.*)$/.exec(line);
      parts = v6 ? [v6[1]].concat(v6[2].split(':')) : line.split(':');
    }
  }
  var joined = parts.length > 1 && splitHostPort(parts[0]);
  if (joined) parts = [joined.server, joined.port].concat(parts.slice(1));
  if (parts.length === 4 && isHost(parts[2]) && isPort(parts[3]) && (!isPort(parts[1]) || (parts[0].indexOf('.') < 0 && parts[2].indexOf('.') > 0)))
    parts = [parts[2], parts[3], parts[0], parts[1]];
  if (parts.length < 2 || parts.length === 3 || !isHost(parts[0]) || !isPort(parts[1])) return null;
  return { type: 'socks5', guess: true, server: parts[0], port: parts[1], username: parts[2] || '', password: parts.slice(3).join(':') };
}

/* 认得出但用不了的链接，返回协议名 */
function unsupported(text) {
  var m = /(?:^|\s)([a-z][a-z0-9+.-]*):\/\/(\S+)/i.exec(String(text || ''));
  if (!m) return '';
  var scheme = m[1].toLowerCase();
  if (scheme === 'ss') {
    if (/[?&]plugin=/.test(m[2])) return 'SS + plugin';
    var body = m[2].replace(/[#?].*$/, ''), at = body.lastIndexOf('@');
    var cred = at < 0 ? unbase64(body) || '' : body.slice(0, at);
    if (cred.indexOf(':') < 0) cred = unbase64(decode(cred)) || '';
    var cipher = cred.split(':')[0].toLowerCase();
    return cred.indexOf(':') > 0 && !SS_CIPHER.test(cipher) ? 'SS ' + cipher : '';
  }
  return /^(ssr|vmess|vless|trojan|hysteria2?|hy2|tuic|anytls|snell|wireguard|wg)$/.test(scheme) ? scheme : '';
}

/* 内网地址是设备，第一版不支持整台设备走家宽 */
function isLan(s) { return /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(s) || /^(f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):/.test(s); }

/* 网站可以直接贴网址；公网 IP 或网段原样保留 */
function parseMatch(text) {
  var v = String(text || '').trim().toLowerCase();
  var net = /^([0-9a-f.:]+)(?:\/(\d{1,3}))?$/.exec(v);
  if (net && (isIPv4(net[1]) || isIPv6(net[1])))
    return !isLan(net[1]) && (net[2] == null || +net[2] <= (isIPv4(net[1]) ? 32 : 128)) ? v : null;
  v = v.replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/[\/?#].*$/, '').replace(/^[^@]*@/, '').replace(/:\d+$/, '').replace(/^(\*\.|\+\.|\.)+/, '').replace(/\.$/, '');
  if (isIPv4(v)) return isLan(v) ? null : v;
  return v.indexOf('.') > 0 && isDomain(v) ? v : null;
}

return baseclass.extend({
  parseNode: parseNode,
  parseMatch: parseMatch,
  unsupported: unsupported,

  render: function (clearDirty) {
    /* 改动先记在这里，排队保存时才写进 uci：uci 保存后会重新加载，直接改它会丢 */
    var conf = {}, good;
    KEYS.forEach(function (k) { conf[k] = uci.get('clashoo', 'landing', k) || ''; });
    good = Object.assign({}, conf);
    var get = function (k) { return conf[k]; };
    var st = { open: false, editing: false, busy: '', result: null, running: false, groups: [], primary: '', lit: false };
    var queue = Promise.resolve(), timer = null, alive = function () { return document.body.contains(card); };

    var status = E('span', { 'class': 'ldg-st', 'role': 'status' });
    var sw = E('span', { 'class': 'ldg-sw', 'role': 'switch', 'tabindex': '0', 'aria-label': _("Home Broadband Exit") });
    var fold = E('button', { 'class': 'btn cbi-button cl-section-toggle', 'style': 'margin-left:0', 'click': function (ev) {
      ev.preventDefault(); st.open = !st.open; draw();
      if (st.open && enabled() && get('server') && st.running && !st.result && !st.busy) run(test);
    } });
    var route = E('div', { 'class': 'ldg-rt' }), error = E('div', { 'class': 'ldg-er', 'role': 'alert' }), foot = E('div', { 'class': 'ldg-ft' });
    var card = E('div', { 'class': 'cbi-section ldg closed' }, [
      E('style', {}, CSS),
      E('div', { 'class': 'ldg-hd clashoo-section-header' }, [E('b', {}, _("Home Broadband Exit")), status, sw, fold]),
      route, error, foot
    ]);

    function enabled() { return get('enabled') === '1'; }
    function list(k) { var v = get(k); return Array.isArray(v) ? v : v ? [v] : []; }
    function matches() { return list('match'); }
    function picked() { return list('group'); }
    function groupLabel(g) { return g.now ? g.name + ' → ' + g.now : g.name; }
    /* 组里选着直连或拦截时拿来当前置没有意义 */
    function usable(g) { return !/直连|DIRECT|广告|REJECT|拦截|隐私/i.test(g.name); }
    function link(text, fn) {
      var run = function (ev) { ev.preventDefault(); fn(); };
      return E('a', { 'role': 'button', 'tabindex': '0', 'click': run, 'keydown': function (ev) { if (ev.key === 'Enter') run(ev); } }, text);
    }
    function set(values) {
      Object.keys(values).forEach(function (k) {
        var v = values[k];
        conf[k] = v == null || (Array.isArray(v) && !v.length) ? '' : v;
      });
    }

    function store(values) {
      if (!uci.get('clashoo', 'landing')) uci.add('clashoo', 'landing', 'landing');
      KEYS.forEach(function (k) {
        if (values[k] === '') uci.unset('clashoo', 'landing', k);
        else uci.set('clashoo', 'landing', k, values[k]);
      });
      return uci.save().then(function () { return clashoo.commitConfig(); }).then(function (r) {
        if (r && r.success === false) throw new Error(_("Could not save the settings"));
      });
    }

    /* 保存并热重载；返回服务是否在运行 */
    function apply() {
      var tried = Object.assign({}, conf);
      /* 只改名单时节点没变，测试结果还有效 */
      if (NODE_KEYS.concat('front').some(function (k) { return tried[k] !== good[k]; })) st.result = null;
      st.busy = _("Applying…"); draw();
      return store(tried)
        .then(function () { return clashoo.status(); })
        .then(function (s) {
          st.running = !!(s && s.running);
          return st.running ? clashoo.reload() : { success: true };
        })
        .then(function (r) {
          if (r && r.success) { good = tried; return clearDirty(); }
          if (!r || r.success !== false) throw new Error(_("No answer from Clashoo, please check again later"));
          /* 内核不收就还原，否则下次启动整个代理都起不来 */
          KEYS.forEach(function (k) { if (conf[k] === tried[k]) conf[k] = good[k]; });
          return store(good).then(clearDirty).then(function () {
            throw new Error(_("The core did not accept the new settings, the previous ones were restored"));
          });
        })
        .then(function () { return st.running; });
    }

    function poll(tries) {
      return new Promise(function (ok) { window.setTimeout(ok, 1000); })
        .then(function () { return L.resolveDefault(callStatus(), {}); })
        .then(function (s) { return (s.testing || !s.result) && tries > 0 && alive() ? poll(tries - 1) : s.result; });
    }
    function test() {
      st.busy = _("Testing…"); st.result = null; draw();
      return L.resolveDefault(callTest(), {}).then(function () { return poll(40); }).then(function (r) {
        st.result = r || { ok: false, reason: 'node' };
        st.lit = st.result.ok;
        return st.result.ok;
      });
    }
    function run(job) {
      queue = queue.then(job).catch(function (e) {
        ui.addNotification(null, E('p', {}, [_("Operation failed: ") + (e.message || e)]));
      }).then(function () { st.busy = ''; draw(); });
      return queue;
    }

    function usePasted(text) {
      var node = parseNode(text);
      if (!node) {
        var other = unsupported(text);
        error.textContent = other ? _("%s nodes are not supported yet. Use SOCKS5, HTTP or SS.").format(other) : _("Not recognized. Paste address:port:username:password, or a socks5://, http:// or ss:// link.");
        return;
      }
      error.textContent = '';
      var values = { enabled: '1' };
      NODE_KEYS.forEach(function (k) { values[k] = node[k] || ''; });
      st.editing = false;
      run(function () {
        set(values);
        return apply().then(function (up) {
          if (!up) return;
          return test().then(function (ok) {
            if (ok || !node.guess) return;
            /* 没写明协议：SOCKS5 不通就换 HTTP 再试，都不通则还原 */
            set({ type: 'http' });
            return apply().then(test).then(function (ok2) {
              if (ok2) return;
              set({ type: 'socks5' });
              return apply().then(test);
            });
          });
        });
      });
    }

    function setUsers(key, list) {
      var values = {};
      values[key] = list;
      set(values);
      window.clearTimeout(timer);
      timer = window.setTimeout(function () { timer = null; run(apply); draw(); }, 1200);
      draw();
    }

    function value(node) { return E('div', { 'class': 'ldg-v' }, [node]); }
    function step(name, children) { return E('div', { 'class': 'ldg-s' }, [icon(name)].concat(children)); }

    function drawRoute() {
      var has = !!get('server'), r = st.result, state = '';
      if (has && enabled() && !st.editing && !st.busy && st.running && r) state = r.ok ? 'ok' : (r.reason === 'core' ? '' : 'err');
      route.className = 'ldg-rt ' + state + (st.busy ? ' wait' : '') + (state === 'ok' && st.lit ? ' lit' : '');
      st.lit = false;

      var front = get('front') || '', sel = E('select', { 'class': 'cbi-input-select ldg-sel', 'aria-label': _("Front proxy group"), 'change': function () {
        set({ front: sel.value });
        if (has && enabled()) run(function () { return apply().then(function (up) { return up && test(); }); });
        else run(apply);
      } }, [E('option', { 'value': '' }, [st.primary ? _("Default: %s").format(st.primary) : _("Default proxy group")])].concat(
        (front && !st.groups.some(function (g) { return g.name === front; }) ? [{ name: front }] : []).concat(st.groups.filter(function (g) { return usable(g) || g.name === front; })).map(function (g) {
          return E('option', { 'value': g.name }, [groupLabel(g)]);
        })));
      sel.value = front;

      var middle;
      if (!has || st.editing) {
        var input = E('input', { 'class': 'ldg-in', 'type': 'text', 'autocomplete': 'off', 'spellcheck': 'false', 'aria-label': _("Paste home node info"), 'placeholder': _("address:port:username:password"),
          'paste': function (ev) {
            var t = ev.clipboardData && ev.clipboardData.getData('text');
            if (!t) return;
            ev.preventDefault(); input.value = t.trim().replace(/[\r\n]+/g, ' '); usePasted(t);
          },
          'keydown': function (ev) { if (ev.key === 'Enter') { ev.preventDefault(); usePasted(input.value); } } });
        middle = [E('small', {}, _("Home node")), value(input), has
          ? E('span', {}, [link(_("Cancel"), function () { st.editing = false; error.textContent = ''; draw(); }), ' · ', link(_("Remove node"), function () {
              var values = { enabled: '' };
              NODE_KEYS.forEach(function (k) { values[k] = ''; });
              st.editing = false; st.result = null; error.textContent = '';
              run(function () { set(values); return apply(); });
            })])
          : E('em', {}, _("Or paste a socks5://, http:// or ss:// link"))];
      } else {
        middle = [
          E('small', {}, _("Home node") + ' · ' + (PROTOCOLS[get('type')] || '')),
          value(E('strong', {}, [get('server')])),
          link(_("Replace"), function () { st.editing = true; draw(); var i = route.querySelector('.ldg-in'); if (i) i.focus(); })
        ];
        var other = { socks5: 'http', http: 'socks5' }[get('type')];
        if (state === 'err' && other)
          middle.push(' · ', link(_("Try %s").format(PROTOCOLS[other]), function () {
            run(function () { set({ type: other, tls: '' }); return apply().then(test); });
          }));
      }

      var end = [E('small', {}, _("IP seen by websites")), value(E('strong', {}, [state === 'ok' ? r.ip : '—']))];
      if (has && enabled() && st.running && !st.busy && !st.editing)
        end.push(E('span', {}, [state === 'ok' && r.ms ? E('em', {}, r.ms + ' ms · ') : '', link(r ? _("Test again") : _("Test"), function () { run(test); })]));

      route.replaceChildren(step('air', [E('small', {}, _("Front proxy")), value(sel)]), step('home', middle), step('web', end));
      return state;
    }

    function drawFoot() {
      foot.style.display = get('server') ? '' : 'none';
      var add = E('input', { 'class': 'ldg-add', 'type': 'text', 'autocomplete': 'off', 'spellcheck': 'false', 'placeholder': _("+ Website"), 'aria-label': _("+ Website"),
        'keydown': function (ev) { if (ev.key === 'Enter') { ev.preventDefault(); commit(true); } },
        'blur': function () { commit(false); } });
      function commit(refocus) {
        if (!add.value.trim()) return;
        var v = parseMatch(add.value);
        if (!v) { error.textContent = _("Enter a website domain, such as claude.ai."); return; }
        error.textContent = ''; add.value = '';
        if (matches().indexOf(v) < 0) setUsers('match', matches().concat(v));
        if (refocus) { var i = foot.querySelector('.ldg-add'); if (i) i.focus(); }
      }
      function chip(key, list, v) {
        var drop = function () { setUsers(key, list.filter(function (x) { return x !== v; })); };
        return E('span', { 'class': 'ldg-k' + (key === 'group' ? ' grp' : '') }, [v, E('a', { 'role': 'button', 'tabindex': '0', 'aria-label': _("Delete") + ' ' + v,
          'click': drop, 'keydown': function (ev) { if (ev.key === 'Enter') drop(); } }, '×')]);
      }
      var rest = st.groups.filter(function (g) { return g.routed && picked().indexOf(g.name) < 0; });
      var pick = rest.length ? E('select', { 'class': 'cbi-input-select ldg-sel ldg-pick', 'aria-label': _("+ Policy group"), 'change': function () {
        if (pick.value) setUsers('group', picked().concat(pick.value));
      } }, [E('option', { 'value': '' }, _("+ Policy group"))].concat(rest.map(function (g) {
        return E('option', { 'value': g.name }, [groupLabel(g)]);
      }))) : '';
      foot.replaceChildren.apply(foot, [E('span', {}, _("Uses home exit"))]
        .concat(picked().map(chip.bind(null, 'group', picked())), matches().map(chip.bind(null, 'match', matches())), [pick, add]));
    }

    function draw() {
      var typing = document.activeElement && foot.contains(document.activeElement) && document.activeElement.classList.contains('ldg-add') && document.activeElement.value;
      card.classList.toggle('closed', !st.open);
      fold.textContent = st.open ? _("Collapse") : _("Expand");
      sw.classList.toggle('on', enabled());
      sw.setAttribute('aria-checked', enabled() ? 'true' : 'false');
      var state = drawRoute(), text = '', cls = '';
      if (!typing) drawFoot();
      if (st.busy || timer) text = st.busy || _("Applying…");
      else if (!enabled() || !get('server')) text = '';
      else if (!st.running) text = _("Saved. Takes effect when Clashoo starts.");
      else if (!st.result) text = _("Not tested yet");
      else if (st.result.reason === 'core') { text = _("Cannot test: the core has not opened the test port"); cls = 'err'; }
      else if (state === 'err') { text = _("Cannot reach the home node. These sites are blocked and will not switch to another exit."); cls = 'err'; }
      else if (state === 'ok' && !matches().length && !picked().length) text = _("Connected, but no website uses it yet");
      else if (state === 'ok') { text = _("Connected"); cls = 'ok'; }
      status.textContent = text; status.className = 'ldg-st ' + cls;
    }

    function toggle(ev) {
      ev.preventDefault();
      if (st.busy) return;
      if (!get('server')) { st.open = true; draw(); var i = route.querySelector('.ldg-in'); if (i) i.focus(); return; }
      var on = !enabled();
      run(function () {
        set({ enabled: on ? '1' : '' });
        return apply().then(function (up) { return up && on ? test() : null; });
      });
    }
    sw.addEventListener('click', toggle);
    sw.addEventListener('keydown', function (ev) { if (ev.key === 'Enter' || ev.key === ' ') toggle(ev); });

    draw();
    Promise.all([clashoo.status(), L.resolveDefault(callGroups(), {}), L.resolveDefault(callStatus(), {})]).then(function (r) {
      st.running = !!(r[0] && r[0].running);
      st.groups = L.toArray(r[1] && r[1].groups);
      st.primary = (r[1] && r[1].primary) || '';
      if (!st.busy) st.result = (r[2] && r[2].result) || null;
      if (!st.editing) draw();
    });
    return card;
  }
});
