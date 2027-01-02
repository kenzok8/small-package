//! 订阅 + Clashoo 设置 -> mihomo/Concord 配置。逐段对应 compile_mihomo.uc；改了一边必须同步另一边。
//! 用法：clashoo-compile <源配置> <输出 JSON>
mod uci;
mod yaml;

use serde_json::{json, Map, Value};
use std::net::IpAddr;
use std::collections::HashSet;
use std::io::{BufWriter, Write};
use std::{env, fs, process::exit};
use uci::{int, Opt, Section};

type Obj = Map<String, Value>;

const CANARIES: [&str; 4] =
    ["use-application-dns.net", "mask.icloud.com", "mask-h2.icloud.com", "_dns.resolver.arpa"];

const LANDING_TEST_PORT: u16 = 17899;

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.len() != 3 || args[1].is_empty() || args[2].is_empty() {
        fail(1, "usage: clashoo-compile <src> <out>");
    }
    let mut doc = load(&args[1]);
    let cfg = uci::Config::load("clashoo").unwrap_or_else(|e| fail(6, &e));
    let Some(main) = cfg.named("config") else { fail(6, "missing uci section clashoo.config") };
    if !main.b("core_only", false) {
        compile(&mut doc, &cfg, main);
    }
    if let Err(e) = save(&args[2], &doc) {
        fail(5, &format!("failed to write compiled config: {e}"));
    }
}

fn fail(code: i32, msg: &str) -> ! {
    eprintln!("{msg}");
    exit(code)
}

fn save(path: &str, doc: &Obj) -> std::io::Result<()> {
    let tmp = format!("{path}.tmp.{}", std::process::id());
    let r = (|| {
        let mut w = BufWriter::new(fs::File::create(&tmp)?);
        serde_json::to_writer(&mut w, doc)?;
        w.flush()?;
        fs::rename(&tmp, path)
    })();
    if r.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    r
}

fn load(path: &str) -> Obj {
    let mut raw = match fs::read(path) {
        Ok(b) => String::from_utf8(b).unwrap_or_else(|_| fail(3, "source config is not valid UTF-8")),
        Err(_) => String::new(),
    };
    if raw.trim().is_empty() {
        fail(2, "source config is missing or empty");
    }
    if raw.trim_start().starts_with('{') {
        if let Ok(Value::Object(o)) = serde_json::from_str(&raw) {
            return o;
        }
    }
    const LEGACY: [(&str, &str); 5] = [
        ("Proxy Group:", "proxy-groups:"),
        ("proxy-provider:", "proxy-providers:"),
        ("Proxy:", "proxies:"),
        ("Rule:", "rules:"),
        ("rule-provider:", "rule-providers:"),
    ];
    if raw.lines().any(|l| LEGACY.iter().any(|(k, _)| l.starts_with(k))) {
        let mut out = String::with_capacity(raw.len() + 64);
        for l in raw.split_inclusive('\n') {
            match LEGACY.iter().find(|(k, _)| l.starts_with(k)) {
                Some((k, n)) => {
                    out.push_str(n);
                    out.push_str(&l[k.len()..]);
                }
                None => out.push_str(l),
            }
        }
        raw = out;
    }
    match yaml::parse(&raw) {
        Ok(Value::Object(o)) => o,
        Ok(_) => fail(4, "parsed config is not a YAML mapping"),
        Err(e) => fail(3, &format!("YAML parse failed: {e}")),
    }
}

// ── 小工具 ──

fn has(o: &Obj, k: &str) -> bool {
    o.get(k).is_some_and(|v| !v.is_null())
}
fn default(o: &mut Obj, k: &str, v: Value) {
    if !has(o, k) {
        o.insert(k.into(), v);
    }
}
fn set(o: &mut Obj, k: &str, v: impl Into<Value>) {
    o.insert(k.into(), v.into());
}
fn del(o: &mut Obj, k: &str) {
    o.shift_remove(k);
}
/// 取子对象，类型不对就换成空对象
fn obj<'a>(o: &'a mut Obj, k: &str) -> &'a mut Obj {
    if !o.get(k).is_some_and(Value::is_object) {
        o.insert(k.into(), Value::Object(Map::new()));
    }
    o.get_mut(k).unwrap().as_object_mut().unwrap()
}
fn strs(v: Option<&Value>) -> impl Iterator<Item = &str> {
    v.and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str)
}
fn nonempty_arr(v: Option<&Value>) -> bool {
    v.and_then(Value::as_array).is_some_and(|a| !a.is_empty())
}
fn starts_ci(s: &str, p: &str) -> bool {
    s.len() >= p.len() && s.as_bytes()[..p.len()].eq_ignore_ascii_case(p.as_bytes())
}
fn is_geosite(s: &str) -> bool {
    starts_ci(s, "geosite:") || starts_ci(s, "geosite,")
}
fn has_scheme(s: &str) -> bool {
    s.find("://").is_some_and(|i| {
        let h = &s.as_bytes()[..i];
        h.first().is_some_and(u8::is_ascii_alphabetic)
            && h.iter().all(|c| c.is_ascii_alphanumeric() || b"+.-".contains(c))
    })
}

fn is_domestic_dns(v: &str) -> bool {
    const KEYS: [&str; 12] = [
        "223.5.5.5", "223.6.6.6", "119.29.29.29", "119.28.28.28", "114.114.114.114", "180.184.", "1.2.4.8",
        "doh.pub", "alidns", "dns.pub", "dnspod", "onedns",
    ];
    let u = v.trim().to_ascii_lowercase();
    KEYS.iter().any(|k| u.contains(k))
}

/// 853 端口会被下面的 DST-PORT,853,REJECT 拦住，不能当默认上游
fn usable_overseas(s: &str) -> bool {
    let port853 = s.match_indices(":853").any(|(i, _)| matches!(s.as_bytes().get(i + 4), None | Some(b'/' | b'#')));
    !is_domestic_dns(s) && !s.starts_with("tls://") && !s.starts_with("quic://") && !port853
}

fn dns_server(sec: &Section) -> Option<String> {
    let addr = sec.trimmed("ser_address");
    if addr.is_empty() {
        return None;
    }
    if has_scheme(addr) {
        return Some(addr.into());
    }
    let proto = sec.get("protocol").unwrap_or("");
    let prefix = match proto.trim().to_ascii_lowercase().as_str() {
        "" | "none" => "",
        "udp" | "udp://" => "udp://",
        "tcp" | "tcp://" => "tcp://",
        "dot" | "tls" | "tls://" => "tls://",
        "doh" | "https" | "https://" => "https://",
        "doq" | "quic" | "quic://" => "quic://",
        _ => proto,
    };
    let port = sec.trimmed("ser_port");
    Some(if port.is_empty() { format!("{prefix}{addr}") } else { format!("{prefix}{addr}:{port}") })
}

/// 订阅里只给节点域名用的 DNS 策略要带过去，否则节点域名解析不了（issue #73）
fn node_dns_policy(doc: &Obj) -> Obj {
    let mut res = Map::new();
    let policy = doc.get("dns").and_then(|d| d.get("nameserver-policy")).and_then(Value::as_object);
    let proxies = doc.get("proxies").and_then(Value::as_array);
    let (Some(policy), Some(proxies)) = (policy, proxies) else { return res };
    let domains: HashSet<String> =
        proxies.iter().filter_map(|p| p.get("server")?.as_str()).filter(|s| !s.is_empty()).map(str::to_ascii_lowercase).collect();
    for (k, v) in policy {
        let low = k.to_ascii_lowercase();
        let is_pat = low.starts_with('.') || low.starts_with("+.") || low.starts_with("*.");
        let mut dom = low.strip_prefix("+.").unwrap_or(&low);
        dom = dom.strip_prefix("*.").unwrap_or(dom);
        dom = dom.strip_prefix('.').unwrap_or(dom);
        let hit = if is_pat {
            !dom.is_empty()
                && domains.iter().any(|d| d.strip_suffix(dom).is_some_and(|r| r.is_empty() || r.ends_with('.')))
        } else {
            !low.is_empty() && domains.contains(&low)
        };
        if hit {
            res.insert(k.clone(), v.clone());
        }
    }
    res
}

fn is_loopback4(h: &str) -> bool {
    let mut n = 0;
    let ok = h.split('.').enumerate().all(|(i, p)| {
        n = i;
        (1..=3).contains(&p.len()) && p.bytes().all(|b| b.is_ascii_digit()) && (i > 0 || p == "127")
    });
    ok && n == 3
}

fn adapt_loopback(dns: &mut Obj, repl: &[String]) {
    let listen = dns.get("listen").and_then(Value::as_str).unwrap_or("").trim().to_string();
    let Some((host, port)) = listen.rsplit_once(':') else { return };
    if port.is_empty() || !port.bytes().all(|b| b.is_ascii_digit()) {
        return;
    }
    let host = host.trim().to_ascii_lowercase();
    let v6 = |h: &str| matches!(h, "::1" | "[::1]" | "[::1" | "::1]");
    let host_ok: Box<dyn Fn(&str) -> bool> = match host.as_str() {
        "" | "0.0.0.0" | "[::]" | "::" => Box::new(move |h| h == "localhost" || is_loopback4(h) || v6(h)),
        "localhost" => Box::new(|h| h == "localhost"),
        "[::1]" | "::1" => Box::new(v6),
        h if is_loopback4(h) => {
            let h = h.to_string();
            Box::new(move |x| x == h)
        }
        _ => return,
    };
    let stale = |s: &str| {
        let low = s.to_ascii_lowercase();
        let rest = if has_scheme(&low) { &low[low.find("://").unwrap() + 3..] } else { &low[..] };
        let end = rest.find(['/', '#', '?']).unwrap_or(rest.len());
        rest[..end].rsplit_once(':').is_some_and(|(h, p)| p == port && host_ok(h))
    };
    let Some(Value::Array(list)) = dns.get_mut("proxy-server-nameserver") else { return };
    let before = list.len();
    list.retain(|v| !v.as_str().is_some_and(&stale));
    if list.len() == before {
        return;
    }
    let mut repl: Vec<&str> = repl.iter().map(String::as_str).filter(|s| !stale(s)).collect();
    if repl.is_empty() {
        repl.push("tls://1.1.1.1:853");
    }
    for r in repl {
        if !list.iter().any(|v| v == r) {
            list.push(r.into());
        }
    }
}

fn remap_system_dns(v: &mut Value) {
    match v {
        Value::String(s) if s == "system" => *s = "223.5.5.5".into(),
        Value::Array(a) => a.iter_mut().for_each(remap_system_dns),
        Value::Object(o) => o.values_mut().for_each(remap_system_dns),
        _ => {}
    }
}

fn fake_ip_rule(f: &str) -> String {
    if f.ends_with(",fake-ip") || f.ends_with(",real-ip") {
        f.into()
    } else if f.contains(',') {
        format!("{f},real-ip")
    } else if f == "geosite:cn" {
        "RULE-SET,cn_domain,real-ip".into()
    } else if let Some(x) = f.strip_prefix("geosite:") {
        format!("GEOSITE,{x},real-ip")
    } else if let Some(x) = f.strip_prefix("rule-set:") {
        format!("RULE-SET,{x},real-ip")
    } else if let Some(x) = f.strip_prefix("+.") {
        format!("DOMAIN-SUFFIX,{x},real-ip")
    } else if f.contains('*') {
        format!("DOMAIN-WILDCARD,{f},real-ip")
    } else {
        format!("DOMAIN,{f},real-ip")
    }
}

fn primary_group(doc: &Obj, cached: &str) -> String {
    let names = || {
        doc.get("proxy-groups").and_then(Value::as_array).into_iter().flatten().filter_map(|g| {
            let n = g.get("name")?.as_str().filter(|n| !n.is_empty())?;
            Some((n, g.get("type").and_then(Value::as_str)))
        })
    };
    if !cached.is_empty() && names().any(|(n, _)| n == cached) {
        return cached.into();
    }
    let skip = |n: &str| {
        let u = n.to_ascii_uppercase();
        ["直连", "DIRECT", "广告", "REJECT", "拦截", "隐私"].iter().any(|k| u.contains(k))
    };
    names()
        .find(|(n, t)| *t == Some("select") && !skip(n))
        .or_else(|| names().next())
        .map_or("GLOBAL".into(), |(n, _)| n.into())
}

fn big_enough(paths: &[(&str, u64)]) -> bool {
    paths.iter().any(|(p, n)| fs::metadata(p).is_ok_and(|m| m.len() >= *n))
}

fn kernel_has_tun_gso() -> bool {
    let rel = fs::read_to_string("/proc/sys/kernel/osrelease").unwrap_or_default();
    let mut it = rel.trim().split('.').map(|x| int(x).unwrap_or(-1));
    let (a, b) = (it.next().unwrap_or(-1), it.next().unwrap_or(-1));
    b >= 0 && (a, b) >= (6, 2)
}

// ── 主流程 ──

fn compile(doc: &mut Obj, cfg: &uci::Config, m: &Section) {
    let tun_device = env::var("CLASHOO_HAS_TUN_DEVICE").map_or(true, |v| v != "0");
    let udp_mode = m.s("udp_mode", "tproxy");
    // 防火墙降级时 TUN 必须一起关，否则 auto-route 抢走流量
    let tun = tun_device && (m.b("tun_mode", false) || m.s("tcp_mode", "redirect") == "tun" || udp_mode == "tun");
    let leak = m.b("dns_leak_protect", true);
    let fake_ip = m.s("enhanced_mode", "fake-ip") == "fake-ip";

    basics(doc, m);
    tun_block(doc, cfg, m, tun);
    let need_cn = dns_block(doc, cfg, m, leak, fake_ip);
    providers(doc, need_cn);
    extras(doc, cfg, m);
    smart(doc, m);
    rules(doc, cfg, m, leak, fake_ip, udp_mode);
}

fn basics(doc: &mut Obj, m: &Section) {
    for (o, k) in [
        ("http_port", "port"), ("socks_port", "socks-port"), ("redir_port", "redir-port"),
        ("mixed_port", "mixed-port"), ("tproxy_port", "tproxy-port"),
    ] {
        if let Some(v) = m.i(o) {
            set(doc, k, v);
        }
    }
    // 订阅可能自带 127.0.0.1，会让局域网设备连不上，必须覆盖
    set(doc, "bind-address", m.s("bind_addr", "*"));
    set(doc, "mode", match m.s("p_mode", "rule") { "script" => "rule", x => x });
    set(doc, "log-level", m.s("level", "warning"));
    set(doc, "allow-lan", m.b("allow_lan", true));
    set(doc, "ipv6", m.b("enable_ipv6", false));
    set(doc, "routing-mark", 6666);
    set(doc, "external-controller", format!("0.0.0.0:{}", m.i("dash_port").unwrap_or(9090)));
    set(doc, "external-ui", "./dashboard");
    set(doc, "secret", m.s("dash_pass", ""));
    let interf = m.trimmed("interf");
    if !interf.is_empty() && interf != "0" {
        set(doc, "interface-name", interf);
    }
    default(doc, "find-process-mode", "off".into());
    default(doc, "tcp-concurrent", true.into());
    default(doc, "unified-delay", true.into());
    default(doc, "keep-alive-idle", 15.into());
    default(doc, "keep-alive-interval", 15.into());
    set(doc, "geodata-loader", m.s("geodata_loader", "memconservative"));
}

fn tun_block(doc: &mut Obj, cfg: &uci::Config, m: &Section, on: bool) {
    let acl = if m.b("acl_migrated", true) {
        cfg.each("lan_acl").any(Section::enabled)
    } else {
        matches!(m.i("access_control"), Some(1 | 2))
    };
    let bypass_cn = m.b("bypass_china", true) || m.b("bypass_china_ipv6", true);
    let mut t = Map::new();
    set(&mut t, "enable", on);
    set(&mut t, "stack", m.s("stack", "mixed"));
    set(&mut t, "auto-route", true);
    set(&mut t, "auto-redirect", !(on && (acl || bypass_cn)));
    set(&mut t, "auto-detect-interface", true);
    if let Some(v) = m.i("tun_mtu") {
        set(&mut t, "mtu", v);
    }
    let gso = if m.trimmed("tun_gso").is_empty() { on && kernel_has_tun_gso() } else { m.b("tun_gso", false) };
    if gso {
        set(&mut t, "gso", true);
        set(&mut t, "gso-max-size", m.i("tun_gso_max_size").unwrap_or(65536));
    }
    if on && m.b("tun_dns_hijack", true) {
        t.insert("dns-hijack".into(), json!(["any:53", "tcp://any:53"]));
    }
    doc.insert("tun".into(), t.into());
}

fn dns_block(doc: &mut Obj, cfg: &uci::Config, m: &Section, leak: bool, fake_ip: bool) -> bool {
    let mut roles: Vec<(String, Vec<String>)> = Vec::new();
    for sec in cfg.each("dnsservers").filter(|s| s.enabled()) {
        let Some(srv) = dns_server(sec) else { continue };
        let role = sec.s("ser_type", "nameserver");
        match roles.iter_mut().find(|(r, _)| r == role) {
            Some((_, l)) => l.push(srv),
            None => roles.push((role.into(), vec![srv])),
        }
    }
    let role = |r: &str| roles.iter().find(|(n, _)| n == r).map_or(&[][..], |(_, l)| &l[..]);
    let bootstrap = m
        .list("default_nameserver")
        .or_else(|| m.list("defaul_nameserver"))
        .unwrap_or_else(|| vec!["223.5.5.5".into(), "119.29.29.29".into()]);

    let (mut policies, mut proxy_policies) = (Map::new(), Map::new());
    for sec in cfg.each("dns_policy").filter(|s| s.enabled()) {
        let to = match sec.s("policy_type", "nameserver-policy") {
            "nameserver-policy" => &mut policies,
            "proxy-server-nameserver-policy" => &mut proxy_policies,
            _ => continue,
        };
        let matcher = match sec.trimmed("matcher") {
            "" => continue,
            "geosite:cn" => "rule-set:cn_domain",
            x => x,
        };
        if let Some(l) = sec.list("nameserver").filter(|l| !l.is_empty()) {
            set(to, matcher, l);
        }
    }

    let inherited = node_dns_policy(doc);
    let dns = obj(doc, "dns");
    if m.b("dns_loopback_compat", false) {
        adapt_loopback(dns, role("proxy-server-nameserver"));
    }

    // 订阅没写任何 DNS 角色时才由 Clashoo 接管
    let managed = dns.get("x-clashoo-managed-dns") == Some(&Value::Bool(true))
        || ![
            "nameserver", "proxy-server-nameserver", "direct-nameserver", "default-nameserver", "nameserver-policy",
            "proxy-server-nameserver-policy", "respect-rules",
        ]
        .iter()
        .any(|f| has(dns, f));

    let ipv6 = if leak && !m.b("ipv6_proxy", false) { false } else { m.b("enable_ipv6", false) };
    set(dns, "enable", m.b("enable_dns", true));
    default(dns, "cache-algorithm", "arc".into());
    set(dns, "listen", format!(":{}", m.i("listen_port").unwrap_or(1053)));
    set(dns, "enhanced-mode", m.s("enhanced_mode", "fake-ip"));
    set(dns, "fake-ip-range", m.s("fake_ip_range", "198.18.0.1/16"));
    set(dns, "ipv6", ipv6);
    if fake_ip && ipv6 {
        set(dns, "fake-ip-range6", m.s("fake_ip_range6", "fc00::/18"));
    } else {
        del(dns, "fake-ip-range6");
    }
    if managed {
        set(dns, "x-clashoo-managed-dns", true);
    }

    for r in ["default-nameserver", "direct-nameserver", "nameserver", "proxy-server-nameserver", "fallback"] {
        if r == "fallback" && fake_ip {
            del(dns, r);
            continue;
        }
        let src = if r == "default-nameserver" { &bootstrap[..] } else { role(r) };
        let empty = dns.get(r).is_none_or(|v| v.is_null() || v.as_array().is_some_and(Vec::is_empty));
        if !src.is_empty() && (managed || empty) {
            set(dns, r, src.to_vec());
        }
    }

    for (k, p) in [("nameserver-policy", policies), ("proxy-server-nameserver-policy", proxy_policies)] {
        if !p.is_empty() && (managed || !dns.get(k).is_some_and(Value::is_object)) {
            set(dns, k, p);
        }
    }
    if !inherited.is_empty() {
        let p = obj(dns, "proxy-server-nameserver-policy");
        for (k, v) in inherited {
            default(p, &k, v);
        }
    }

    let policy = obj(dns, "nameserver-policy");
    // geosite:cn 换成自带的规则集，不用加载 10 MB 的 geosite.dat
    if has(policy, "geosite:cn") {
        let v = policy["geosite:cn"].clone();
        default(policy, "rule-set:cn_domain", v);
        del(policy, "geosite:cn");
    }
    if !has(policy, "rule-set:cn_domain") {
        let mut l: Vec<&str> = role("nameserver").iter().map(String::as_str).filter(|s| is_domestic_dns(s)).collect();
        if l.is_empty() {
            l = vec!["https://dns.alidns.com/dns-query", "https://doh.pub/dns-query"];
        }
        set(policy, "rule-set:cn_domain", l);
    }
    // 本地域名交回 dnsmasq；转发模式下会形成环路，所以只在直接劫持时加
    if m.b("dns_direct_hijack", false) {
        let domain = lan_domain();
        let extra = (domain != "lan").then(|| format!("+.{domain}"));
        for k in ["+.lan", "+.local", "+.arpa", "localhost"].into_iter().chain(extra.as_deref()) {
            default(policy, k, json!(["127.0.0.1:53"]));
        }
    }
    if leak {
        for c in CANARIES {
            set(policy, c, "rcode://name_error");
        }
        let mut l: Vec<String> = Vec::new();
        for r in ["fallback", "proxy-server-nameserver"] {
            if l.is_empty() {
                l = role(r).iter().filter(|s| usable_overseas(s)).cloned().collect();
            }
        }
        if l.is_empty() {
            l = vec!["https://1.1.1.1/dns-query".into(), "https://8.8.8.8/dns-query".into()];
        }
        set(dns, "nameserver", l);
        set(dns, "respect-rules", true);
    } else if m.b("dns_respect_rules", true)
        && !has(dns, "respect-rules")
        && dns.get("prefer-h3") != Some(&Value::Bool(true))
    {
        set(dns, "respect-rules", true);
    }

    // mihomo 规定：开了 respect-rules 或节点策略，就必须有 proxy-server-nameserver
    let needs_proxy_ns = dns.get("respect-rules") == Some(&Value::Bool(true))
        || dns.get("proxy-server-nameserver-policy").and_then(Value::as_object).is_some_and(|o| !o.is_empty());
    if needs_proxy_ns && !nonempty_arr(dns.get("proxy-server-nameserver")) {
        let v = match dns.get("default-nameserver") {
            Some(Value::Array(a)) if !a.is_empty() => Value::Array(a.clone()),
            Some(Value::String(s)) if !s.is_empty() => Value::String(s.clone()),
            _ => json!(["223.5.5.5", "119.29.29.29"]),
        };
        set(dns, "proxy-server-nameserver", v);
    }

    if fake_ip {
        set(dns, "fallback-filter", json!({ "geoip": false }));
    } else {
        let ff = obj(dns, "fallback-filter");
        set(ff, "geoip", m.b("fallback_filter_geoip", false));
        match m.opt("fallback_filter_ipcidr") {
            Some(Opt::List(l)) if !l.is_empty() => set(ff, "ipcidr", l.clone()),
            Some(Opt::One(s)) if !s.trim().is_empty() => set(ff, "ipcidr", vec![s.trim()]),
            _ => {}
        }
    }
    let ecs = m.trimmed("dns_ecs");
    if !ecs.is_empty() {
        set(dns, "edns-client-subnet", ecs);
    }
    dns.values_mut().for_each(remap_system_dns);

    fake_ip_filter(dns, m, leak);
    true
}

fn lan_domain() -> String {
    let out = std::process::Command::new("uci").args(["-q", "get", "dhcp.@dnsmasq[0].domain"]).output();
    let s = out.map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string()).unwrap_or_default();
    if s.is_empty() { "lan".into() } else { s }
}

fn fake_ip_filter(dns: &mut Obj, m: &Section, leak: bool) {
    let mode = match m.trimmed("fake_ip_filter_mode") {
        "" => dns.get("fake-ip-filter-mode").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).unwrap_or("blacklist"),
        x => x,
    }
    .to_string();
    if mode == "blacklist" {
        del(dns, "fake-ip-filter-mode");
    } else {
        set(dns, "fake-ip-filter-mode", mode.as_str());
    }
    let whitelist = mode == "whitelist";

    let mut raw: Vec<String> = match dns.get("fake-ip-filter") {
        Some(Value::Array(a)) if !whitelist => a
            .iter()
            .filter(|v| !v.is_null())
            .map(|v| v.as_str().map_or_else(|| v.to_string(), Into::into))
            .collect(),
        _ => Vec::new(),
    };
    for f in m.list("fake_ip_filter").unwrap_or_default() {
        let f = f.trim();
        let bundled =
            matches!(f, "+.lan" | "+.local" | "localhost.ptlogin2.qq.com" | "rule-set:cn_domain" | "geosite:cn");
        if f.is_empty() || (whitelist && bundled) {
            continue;
        }
        let f = if f == "geosite:cn" { "rule-set:cn_domain" } else { f };
        if !raw.iter().any(|x| x == f) {
            raw.push(f.into());
        }
    }
    if !whitelist {
        // 自带规则集放最前，冷启动时不用等远程规则下载
        if !raw.iter().map(|f| f.to_ascii_lowercase()).any(|f| f.contains("cn_domain") || f.contains("geosite:cn")) {
            raw.insert(0, "rule-set:cn_domain".into());
        }
        // VoWiFi 的 ePDG 需要真实 IP；探测域名要返回真正的 NXDOMAIN
        for f in ["+.3gppnetwork.org"].into_iter().chain(if leak { &CANARIES[..] } else { &[] }.iter().copied()) {
            if !raw.iter().any(|x| x == f) {
                raw.push(f.into());
            }
        }
    }
    let mut seen = HashSet::new();
    let mut out: Vec<String> = Vec::new();
    for f in &raw {
        let f = match f.trim() {
            "" => continue,
            f if mode == "rule" => fake_ip_rule(f),
            "geosite:cn" => "rule-set:cn_domain".into(),
            f => f.into(),
        };
        if seen.insert(f.clone()) {
            out.push(f);
        }
    }
    set(dns, "fake-ip-filter", out);
}

fn providers(doc: &mut Obj, need_cn: bool) {
    if need_cn {
        let cn = json!({ "type": "file", "path": "./ruleset/cn.mrs", "format": "mrs", "behavior": "domain" });
        set(obj(doc, "rule-providers"), "cn_domain", cn);
    }
    // 引用不存在的规则集会让内核拒绝启动
    let names: HashSet<String> = doc["rule-providers"]
        .as_object()
        .map(|o| o.iter().filter(|(_, v)| !v.is_null()).map(|(k, _)| k.clone()).collect())
        .unwrap_or_default();
    if let Some(Value::Array(l)) = obj(doc, "dns").get_mut("fake-ip-filter") {
        l.retain(|v| {
            let s = v.as_str().unwrap_or("");
            match s.strip_prefix("RULE-SET,").or_else(|| s.strip_prefix("rule-set:")) {
                Some(r) => {
                    let n = r.split(',').next().unwrap();
                    n.is_empty() || names.contains(n)
                }
                None => true,
            }
        });
    }
    // 旧版本注入过的规则集
    let rp = obj(doc, "rule-providers");
    if rp.get("clashoo_cn_ip").and_then(|p| p.get("path")).and_then(Value::as_str) == Some("./ruleset/cn-ip.txt") {
        del(rp, "clashoo_cn_ip");
        if let Some(Value::Array(r)) = doc.get_mut("rules") {
            r.retain(|r| r != "RULE-SET,clashoo_cn_ip,DIRECT");
        }
    }
}

fn extras(doc: &mut Obj, cfg: &uci::Config, m: &Section) {
    let profile = obj(doc, "profile");
    if m.b("selection_cache", true) {
        set(profile, "store-selected", true);
    }
    if m.b("fake_ip_cache", true) {
        set(profile, "store-fake-ip", true);
    }

    let auth: Vec<String> = cfg
        .each("authentication")
        .filter(|s| s.enabled() && !s.trimmed("username").is_empty())
        .map(|s| format!("{}:{}", s.trimmed("username"), s.trimmed("password")))
        .collect();
    if !auth.is_empty() {
        set(doc, "authentication", auth);
    }
    // Clashoo 自己的检查和下载走本地代理端口，不带账号
    if nonempty_arr(doc.get("authentication")) {
        if !doc.get("skip-auth-prefixes").is_some_and(Value::is_array) {
            set(doc, "skip-auth-prefixes", Vec::<Value>::new());
        }
        let skip = doc["skip-auth-prefixes"].as_array_mut().unwrap();
        for p in ["127.0.0.1/32", "::1/128"] {
            if !skip.iter().any(|v| v == p) {
                skip.push(p.into());
            }
        }
    }

    for s in cfg.each("hosts").filter(|s| s.enabled()) {
        let (dom, ip) = (s.trimmed("adress"), s.trimmed("ip"));
        if !dom.is_empty() && !ip.is_empty() {
            set(obj(doc, "hosts"), dom, ip);
        }
    }

    if !m.b("sniffer_streaming", true) {
        return;
    }
    let Some(Value::Object(sn)) = doc.get_mut("sniffer") else {
        let sniff = |p: [u16; 2]| json!({ "ports": p, "override-destination": true });
        let v = json!({
            "enable": true, "force-dns-mapping": true, "parse-pure-ip": true,
            "sniff": { "HTTP": sniff([80, 8080]), "TLS": sniff([443, 8443]), "QUIC": sniff([443, 8443]) },
            "force-domain": ["+.youtube.com", "+.googlevideo.com", "+.netflix.com", "+.nflxvideo.net",
                "+.disneyplus.com", "+.hulu.com", "+.hbomax.com"],
            "skip-domain": ["+.lan", "+.local"]
        });
        return set(doc, "sniffer", v);
    };
    let off = |k: &str| sn.get(k) == Some(&Value::Bool(false));
    if off("enable") || off("override-destination") {
        return;
    }
    default(sn, "force-dns-mapping", true.into());
    default(sn, "parse-pure-ip", true.into());
    if let Some(Value::Object(s)) = sn.get_mut("sniff") {
        for p in ["TLS", "QUIC"] {
            if let Some(Value::Object(o)) = s.get_mut(p) {
                default(o, "override-destination", true.into());
            }
        }
    }
}

fn smart(doc: &mut Obj, m: &Section) {
    const FIELDS: [&str; 5] = ["prefer-asn", "uselightgbm", "collectdata", "sample-rate", "policy-priority"];
    let on = m.i("core") == Some(1) && m.b("smart_auto_switch", false);
    let (lgbm, collect) = (m.b("smart_uselightgbm", true), m.b("smart_collectdata", true));
    if let Some(Value::Array(groups)) = doc.get_mut("proxy-groups") {
        for g in groups.iter_mut().filter_map(Value::as_object_mut) {
            let kind = g.get("type").and_then(Value::as_str).unwrap_or("").to_string();
            if !on {
                if kind == "smart" {
                    set(g, "type", "url-test");
                }
                FIELDS.iter().for_each(|f| del(g, f));
            } else if matches!(kind.as_str(), "url-test" | "load-balance" | "smart") {
                set(g, "type", "smart");
                set(g, "prefer-asn", m.b("smart_prefer_asn", true));
                set(g, "uselightgbm", lgbm);
                set(g, "collectdata", collect);
                set(g, "sample-rate", m.i("smart_collect_rate").unwrap_or(1));
                match m.trimmed("smart_policy_priority") {
                    "" => del(g, "policy-priority"),
                    p => set(g, "policy-priority", p),
                }
            }
        }
    }
    if !on {
        ["lgbm-auto-update", "lgbm-url", "lgbm-update-interval"].iter().for_each(|k| del(doc, k));
        return;
    }
    if collect {
        set(obj(doc, "profile"), "smart-collector-size", m.i("smart_collect_size").unwrap_or(100));
    }
    if lgbm {
        set(doc, "lgbm-auto-update", m.b("smart_lgbm_auto_update", true));
        let url = "https://github.com/vernesong/mihomo/releases/download/LightGBM-Model/Model.bin";
        set(doc, "lgbm-url", m.s("smart_lgbm_url", url));
        set(doc, "lgbm-update-interval", m.i("smart_lgbm_update_interval").unwrap_or(72));
    }
}

/// RULE-SET,<名字>, 里的名字
fn rule_set_name(r: &str) -> Option<String> {
    starts_ci(r, "RULE-SET,").then(|| r[9..].split(',').next().unwrap().to_ascii_lowercase())
}

/// 家宽落地的匹配项：域名或公网地址；内网地址不收，按设备走家宽还要防火墙配合。
/// 返回（是否地址，规则）
fn landing_matcher(v: &str) -> Option<(bool, String)> {
    let v = v.trim();
    if v.is_empty() || v.contains(|c: char| c.is_ascii_whitespace() || ",()".contains(c)) {
        return None;
    }
    let mut parts = v.split('/');
    let host = parts.next()?;
    let Ok(ip) = host.parse::<IpAddr>() else {
        return (!v.contains(['/', ':'])).then(|| (false, format!("DOMAIN-SUFFIX,{v}")));
    };
    let bits = if ip.is_ipv4() { 32 } else { 128 };
    let len = match parts.next() {
        None => bits,
        Some(l) if (1..=3).contains(&l.len()) && l.bytes().all(|b| b.is_ascii_digit()) => l.parse().ok()?,
        Some(_) => return None,
    };
    if len > bits || parts.next().is_some() {
        return None;
    }
    let lan = match ip {
        IpAddr::V4(a) => a.is_private(),
        IpAddr::V6(a) => a.segments()[0] & 0xfe00 == 0xfc00 || a.segments()[0] & 0xffc0 == 0xfe80,
    };
    (!lan).then(|| (true, format!("IP-CIDR,{host}/{len}")))
}

#[derive(Default)]
struct Landing {
    target: String,
    groups: HashSet<String>,
    targets: Vec<String>,
}

/// 家宽落地：指定流量先走前置策略组，再从家宽节点出去；连不上就报错，不会改走别的出口。
fn landing(doc: &mut Obj, cfg: &uci::Config, primary: &str) -> Option<Landing> {
    let sec = cfg.named("landing").filter(|s| s.b("enabled", false))?;
    let (kind, server, port) = (sec.trimmed("type"), sec.trimmed("server"), sec.trimmed("port"));
    if !["socks5", "http", "ss"].contains(&kind)
        || server.is_empty()
        || !(1..=5).contains(&port.len())
        || !port.bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    let port = port.parse::<u16>().ok().filter(|p| *p > 0)?;
    if !doc.get("proxies").is_some_and(Value::is_array) {
        set(doc, "proxies", Vec::<Value>::new());
    }
    let used: HashSet<String> = ["proxies", "proxy-groups"]
        .iter()
        .filter_map(|k| doc.get(*k)?.as_array())
        .flatten()
        .filter_map(|p| p.get("name")?.as_str().map(String::from))
        .collect();
    let front = match sec.trimmed("front") {
        f if used.contains(f) => f,
        _ => primary,
    };
    let mut target = String::from("家宽落地");
    while used.contains(&target) {
        target.push('_');
    }

    // GLOBAL 含全部节点，拿它当前置会绕回自己；没有可用前置时宁可拒绝
    if !used.contains(front) {
        target = "REJECT".into();
    } else {
        let mut node = Map::new();
        set(&mut node, "name", target.as_str());
        set(&mut node, "type", kind);
        set(&mut node, "server", server);
        set(&mut node, "port", port);
        let (user, pass) = (sec.get("username").unwrap_or(""), sec.get("password").unwrap_or(""));
        if kind == "ss" {
            set(&mut node, "cipher", sec.trimmed("cipher"));
        } else {
            if !user.is_empty() {
                set(&mut node, "username", user);
            }
            if sec.b("tls", false) {
                set(&mut node, "tls", true);
            }
        }
        if kind == "ss" || !pass.is_empty() {
            set(&mut node, "password", pass);
        }
        set(&mut node, "dialer-proxy", front);
        doc["proxies"].as_array_mut().unwrap().push(node.into());
        for g in doc.get_mut("proxy-groups").and_then(Value::as_array_mut).into_iter().flatten() {
            let Value::Object(g) = g else { continue };
            if !["include-all", "include-all-proxies"].iter().any(|k| g.get(*k) == Some(&Value::Bool(true))) {
                continue;
            }
            let old = g.get("exclude-filter").and_then(Value::as_str).filter(|s| !s.is_empty());
            let new = format!("{}^{target}$", old.map(|o| format!("{o}`")).unwrap_or_default());
            set(g, "exclude-filter", new);
        }
        if !doc.get("listeners").is_some_and(Value::is_array) {
            set(doc, "listeners", Vec::<Value>::new());
        }
        doc["listeners"].as_array_mut().unwrap().push(serde_json::json!({
            "name": "clashoo-landing-test", "type": "mixed", "listen": "127.0.0.1",
            "port": LANDING_TEST_PORT, "users": [], "proxy": target
        }));
    }

    let groups = sec.list("group").unwrap_or_default().into_iter().filter(|g| used.contains(g)).collect();
    let mut targets = Vec::new();
    for (ip, rule) in sec.list("match").unwrap_or_default().iter().filter_map(|v| landing_matcher(v)) {
        targets.push(format!("AND,((NETWORK,UDP),({rule})),REJECT"));
        targets.push(format!("{rule},{target}{}", if ip { ",no-resolve" } else { "" }));
    }
    Some(Landing { target, groups, targets })
}

/// 原本交给这些策略组的规则改走家宽；UDP 先拒绝，否则会落到后面的规则从别处出去
fn landing_rules(rules: Vec<Value>, l: &Landing) -> Vec<Value> {
    let mut out = Vec::with_capacity(rules.len());
    for v in rules {
        let Some(r) = v.as_str() else {
            out.push(v);
            continue;
        };
        let parts: Vec<&str> = r.split(',').collect();
        let mut i = parts.len() - 1;
        while i > 0 && ["no-resolve", "src"].iter().any(|p| parts[i].trim().eq_ignore_ascii_case(p)) {
            i -= 1;
        }
        if i < 1 || !l.groups.contains(parts[i].trim()) || parts[0].trim().eq_ignore_ascii_case("SUB-RULE") {
            out.push(v);
            continue;
        }
        let tail: String = parts[i + 1..].iter().map(|p| format!(",{p}")).collect();
        let head = parts[..i].join(",");
        let head = head.trim();
        if head.eq_ignore_ascii_case("MATCH") {
            // 内核自己的请求（DNS 等）照旧，免得家宽一断连没选中的网站也解析不了
            out.push(format!("IN-TYPE,INNER,{}", parts[i].trim()).into());
            out.push("NETWORK,UDP,REJECT".into());
        } else if head.matches('(').count() != head.matches(')').count() {
            // 括号不成对的正则没法包进 AND，内核会拒绝整份配置；宁可拦掉
            out.push(format!("{head},REJECT{tail}").into());
            continue;
        } else {
            out.push(format!("AND,((NETWORK,UDP),({head}{tail})),REJECT").into());
        }
        out.push(format!("{head},{}{tail}", l.target).into());
    }
    out
}

fn rules(doc: &mut Obj, cfg: &uci::Config, m: &Section, leak: bool, fake_ip: bool, udp_mode: &str) {
    let primary = primary_group(doc, m.trimmed("primary_proxy_group"));
    default(doc, "rules", Value::Array(Vec::new()));
    let home = landing(doc, cfg, &primary).unwrap_or_default();
    let mut rules = match doc.get_mut("rules").map(Value::take) {
        Some(Value::Array(a)) => a,
        _ => Vec::new(),
    };

    let mut prefix: Vec<String> = Vec::new();
    if leak && !rules.iter().any(|r| r == "DST-PORT,853,REJECT") {
        prefix.push("DST-PORT,853,REJECT".into());
    }
    // 家宽的网站最优先
    prefix.extend_from_slice(&home.targets);
    for s in cfg.each("addtype") {
        let (t, addr, pg) = (s.trimmed("type"), s.trimmed("ipaaddr"), s.trimmed("pgroup"));
        if !t.is_empty() && !addr.is_empty() && !pg.is_empty() {
            let pg = if pg == "__PROXY__" { &primary } else { pg };
            prefix.push(format!("{t},{addr},{pg}{}", if s.b("res", false) { ",no-resolve" } else { "" }));
        }
    }
    if !prefix.is_empty() {
        let seen: HashSet<&str> = prefix.iter().map(String::as_str).collect();
        rules.retain(|r| !r.as_str().is_some_and(|r| seen.contains(r)));
        rules.splice(0..0, prefix.iter().map(|s| Value::from(s.as_str())));
    }

    // 已有国内域名规则时，国内 IP 规则不再触发本地解析
    if fake_ip && rules.len() > 2 {
        let has_cn = rules.iter().filter_map(Value::as_str).any(|r| {
            starts_ci(r, "DOMAIN-SUFFIX,cn,")
                || starts_ci(r, "GEOSITE,cn,")
                || rule_set_name(r).is_some_and(|n| n.find("cn").is_some_and(|i| n[i + 2..].contains("domain")))
        });
        if has_cn {
            for v in &mut rules {
                let Value::String(r) = v else { continue };
                let cn_ip = starts_ci(r, "GEOIP,CN,")
                    || (r.get(9..).is_some_and(|x| x.contains(','))
                        && rule_set_name(r).is_some_and(|n| ["cnip", "cn_ip", "cn-ip"].iter().any(|s| n.ends_with(s))));
                if cn_ip && !r.to_ascii_lowercase().ends_with(",no-resolve") {
                    r.push_str(",no-resolve");
                }
            }
        }
    }

    // MATCH 之后兜底：节点不支持 UDP 时只拦 QUIC 和 WebRTC，不影响 VoWiFi、NTP、WireGuard
    let eff_udp = env::var("CLASHOO_EFFECTIVE_UDP_MODE").ok().filter(|s| !s.is_empty());
    if eff_udp.as_deref().unwrap_or(udp_mode) != "off" && !rules.is_empty() {
        let ports: &[&str] = if leak {
            &["443", "3478", "3479", "5349", "19302-19309"]
        } else if m.b("sniffer_streaming", true) && !m.b("block_quic", false) {
            &["443"]
        } else {
            &[]
        };
        for p in ports {
            let r = format!("AND,((NETWORK,UDP),(DST-PORT,{p})),REJECT");
            if !rules.iter().any(|x| *x == r) {
                rules.push(r.into());
            }
        }
    }

    if env::var("CLASHOO_RELOAD_CANDIDATE").as_deref() != Ok("1") {
        bootstrap(doc, &mut rules);
    }
    // 放在地理数据检查之后：改写后的规则带着 GEOSITE 等条件，那里认不出来
    if !home.groups.is_empty() {
        rules = landing_rules(rules, &home);
        for v in doc.get_mut("sub-rules").and_then(Value::as_object_mut).into_iter().flat_map(Map::values_mut) {
            if let Value::Array(a) = v {
                *a = landing_rules(std::mem::take(a), &home);
            }
        }
    }
    set(doc, "rules", rules);
}

/// 地理数据还没下载时先去掉相关规则，让内核能启动，下载完再恢复
fn bootstrap(doc: &mut Obj, rules: &mut Vec<Value>) {
    let kind = |p: &str, r: &Value| r.as_str().is_some_and(|r| starts_ci(r, p));
    let used = |p: &str| rules.iter().any(|r| kind(p, r));
    let dns = doc["dns"].as_object().unwrap();
    let mut mmdb = used("GEOIP,") || dns["fallback-filter"].get("geoip") == Some(&Value::Bool(true));
    let mut site = used("GEOSITE,")
        || dns["nameserver-policy"].as_object().unwrap().keys().any(|k| starts_ci(k, "geosite:"))
        || strs(dns.get("fake-ip-filter")).any(is_geosite);
    let mut asn = used("IP-ASN,");
    mmdb &= !big_enough(&[("/etc/clashoo/geoip.metadb", 1_000_000), ("/etc/clashoo/Country.mmdb", 2_000_000)]);
    site &= !big_enough(&[("/etc/clashoo/GeoSite.dat", 2_000_000), ("/etc/clashoo/geosite.dat", 2_000_000)]);
    asn &= !big_enough(&[("/etc/clashoo/ASN.mmdb", 500_000), ("/etc/clashoo/GeoLite2-ASN.mmdb", 500_000)]);
    if !(mmdb || site || asn) {
        return;
    }
    del(doc, "geox-url");
    let dns = obj(doc, "dns");
    let ff = obj(dns, "fallback-filter");
    if mmdb {
        del(ff, "geoip");
        del(ff, "geoip-code");
    }
    if site {
        del(ff, "geosite");
        obj(dns, "nameserver-policy").retain(|k, _| !starts_ci(k, "geosite:"));
        if let Some(Value::Array(l)) = dns.get_mut("fake-ip-filter") {
            l.retain(|v| !v.as_str().is_some_and(is_geosite));
        }
    }
    rules.retain(|r| !((mmdb && kind("GEOIP,", r)) || (site && kind("GEOSITE,", r)) || (asn && kind("IP-ASN,", r))));
    let flag = env::var("CLASHOO_BOOTSTRAP_FLAG").ok().filter(|s| !s.is_empty());
    let _ = fs::write(
        flag.as_deref().unwrap_or("/var/run/clashoo_bootstrap_pending"),
        format!("{} {} {}\n", mmdb as u8, site as u8, asn as u8),
    );
}
