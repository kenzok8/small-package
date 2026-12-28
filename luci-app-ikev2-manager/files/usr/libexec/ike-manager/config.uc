'use strict';
import { stdin } from 'fs';

// Only the caller writes files. Keep credentials inside the request and reply pipes.
function swan(c) {
    if (!c.v2 && !c.l2tp && !c.xauth) return '';
    let addr = c.address, assigned;
    let s = 'connections {\n';
    if (c.v2) {
        let p = c.profile, legacy = p.legacy;
        let local = p.extra && p.extra != addr ? addr + ',' + p.extra : addr;
        let numeric = match(c.host, /^[0-9.]+$/);
        assigned = p.first ? p.first + '-' + p.last : c.pool;
        let lifetime = legacy ? 'rekey_time = 0s\n    life_time = 24h' : '';
        s += ` im-v2 {
  version = 2
  send_cert = always
  local_addrs = ${local}
  pools = im-v2pool
  proposals = aes256gcm16-prfsha256-ecp256,aes256-sha256-modp2048${legacy ? ",aes128-sha256-modp2048" : ""}
  fragmentation = yes
  mobike = ${legacy ? "no" : "yes"}
  encap = ${legacy ? "yes" : "no"}
  dpd_delay = 10s
  local {
   auth = pubkey
   id = ${numeric ? "" : "@"}${c.host}
   certs = /etc/swanctl/x509/ike-manager.pem
  }
  remote {
   auth = pubkey
   cacerts = /etc/swanctl/x509ca/ike-manager.pem
   revocation = strict
  }
  children {
   im-net {
    reqid = 27103
    local_ts = 0.0.0.0/0
    remote_ts = dynamic
    esp_proposals = ${legacy ? "aes256gcm16-ecp256,aes256gcm16,aes256-sha256,aes128-sha256" : "aes256gcm16,aes256-sha256"}
    ${lifetime}
    dpd_action = clear
   }
  }
 }
`;
    }
    for (let t in ['l2tp', 'xauth']) {
        if (!c[t]) continue;
        let l = t == 'l2tp';
        s += ` im-${t} {
  version = 1
  local_addrs = ${addr}
  proposals = aes256-sha256-ecp256,aes128-sha256-ecp256,aes256-sha256-modp2048,aes128-sha256-modp2048,aes256-sha1-modp2048,aes128-sha1-modp2048,aes256-sha1-modp1024,aes128-sha1-modp1024
  dpd_delay = 10s
  dpd_timeout = 35s
  reauth_time = 0
  local {
   auth = psk
   id = ${addr}
  }
  remote {
   auth = psk
  }
`;
        if (!l) s += `  remote-xauth {
   auth = xauth-generic
  }
  pools = im-xpool
  pull = yes
`;
        s += `  children {
   im-${t} {
    reqid = ${l ? 27101 : 27102}
    mode = ${l ? "transport" : "tunnel"}
    local_ts = ${l ? "dynamic[udp/1701]" : "0.0.0.0/0"}
    remote_ts = ${l ? "dynamic[udp]" : "dynamic"}
    esp_proposals = aes256gcm16-ecp256,aes128gcm16-ecp256,aes256-sha256-ecp256,aes128-sha256-ecp256,aes256-sha256,aes128-sha256,aes256-sha1,aes128-sha1
    dpd_action = clear
   }
  }
 }
`;
    }
    s += '}\n';
    if (c.v2) s += `pools {
 im-v2pool {
  addrs = ${assigned}
  dns = ${c.dns}
 }
}
`;
    if (!c.l2tp && !c.xauth) return s;
    if (c.xauth) s += `pools {
 im-xpool {
  addrs = ${c.xpool}
  dns = ${c.dns}
 }
}
`;
    s += `secrets {
 ike-im {
  id = ${addr}
  secret = 0x${hexenc(c.psk)}
 }
`;
    if (c.xauth) {
        for (let name, u in c.users) {
            if (u.xauth) s += ` xauth-im-${hexenc(name)} {
  id = ${name}
  secret = 0x${hexenc(u.password)}
 }
`;
        }
    }
    return s + '}\n';
}

function ppp(c, RUN) {
    if (!c.l2tp) return {};
    let network = match(c.lpool, /^([0-9]+\.[0-9]+\.[0-9]+\.)0\/24$/);
    if (!network) die('Invalid L2TP pool');
    let net = network[1], chap = '';
    for (let name, u in c.users)
        if (u.l2tp) chap += sprintf('"%s" im-lns "%s" *\n', name, u.password);
    return {
        chap,
        options: `name im-lns
chap-secrets ${RUN}/chap
auth
require-mschap-v2
refuse-pap
refuse-chap
refuse-mschap
refuse-eap
noccp
noipdefault
nodefaultroute
noipv6
ms-dns ${c.dns}
mtu 1360
mru 1360
lcp-echo-interval 10
lcp-echo-failure 3
ip-up-script /usr/libexec/ike-manager/ppp-up.uc
`,
        'lns.conf': `[global]
listen-addr = ${c.address}
port = 1701
[lns default]
pass peer = yes
ip range = ${net + "10"}-${net + "240"}
local ip = ${net + "1"}
require authentication = yes
refuse pap = yes
name = im-lns
pppoptfile = ${RUN}/options
length bit = yes
`
    };
}

let raw = stdin.read(262145);
if (!raw || length(raw) > 262144) die('Invalid configuration size');
let data = json(raw);
print(sprintf('%J', {swan:swan(data.config), ppp:ppp(data.config, data.run)}));
