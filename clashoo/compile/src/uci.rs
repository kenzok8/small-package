//! 通过 `uci export` 读设置，这样还没提交的改动也能读到，和 ucode 的 cursor() 一致。
use std::process::Command;

pub enum Opt {
    One(String),
    List(Vec<String>),
}

pub struct Section {
    pub kind: String,
    name: String,
    opts: Vec<(String, Opt)>,
}

impl Section {
    pub fn opt(&self, k: &str) -> Option<&Opt> {
        self.opts.iter().find(|(n, _)| n == k).map(|(_, v)| v)
    }
    pub fn get(&self, k: &str) -> Option<&str> {
        match self.opt(k)? {
            Opt::One(s) => Some(s),
            Opt::List(_) => None,
        }
    }
    pub fn list(&self, k: &str) -> Option<Vec<String>> {
        Some(match self.opt(k)? {
            Opt::One(s) => vec![s.clone()],
            Opt::List(l) => l.clone(),
        })
    }
    pub fn trimmed(&self, k: &str) -> &str {
        self.get(k).unwrap_or("").trim()
    }
    /// trim 后为空就用默认值
    pub fn s<'a>(&'a self, k: &str, d: &'a str) -> &'a str {
        let t = self.trimmed(k);
        if t.is_empty() { d } else { t }
    }
    pub fn b(&self, k: &str, d: bool) -> bool {
        match self.get(k) {
            Some("1" | "true" | "TRUE" | "yes" | "on") => true,
            Some("0" | "false" | "FALSE" | "no" | "off") => false,
            _ => d,
        }
    }
    pub fn i(&self, k: &str) -> Option<i64> {
        int(self.get(k)?)
    }
    pub fn enabled(&self) -> bool {
        self.b("enabled", true)
    }
}

pub fn int(s: &str) -> Option<i64> {
    let t = s.trim_start();
    let (neg, d) = match t.strip_prefix('-') {
        Some(r) => (true, r),
        None => (false, t.strip_prefix('+').unwrap_or(t)),
    };
    let end = d.bytes().position(|b| !b.is_ascii_digit()).unwrap_or(d.len());
    d[..end].parse::<i64>().ok().map(|n| if neg { -n } else { n })
}

pub struct Config(Vec<Section>);

impl Config {
    pub fn load(pkg: &str) -> Result<Config, String> {
        let out = Command::new("uci").args(["-q", "export", pkg]).output().map_err(|e| format!("uci: {e}"))?;
        if !out.status.success() {
            return Err(format!("cannot read uci package {pkg}"));
        }
        Ok(Config(parse(&String::from_utf8_lossy(&out.stdout))))
    }
    pub fn named(&self, name: &str) -> Option<&Section> {
        self.0.iter().find(|s| s.name == name)
    }
    pub fn each<'a>(&'a self, kind: &'a str) -> impl Iterator<Item = &'a Section> + 'a {
        self.0.iter().filter(move |s| s.kind == kind)
    }
}

/// 取一个词；引号里可以有换行，单引号写成 '\''
fn word(b: &[u8], i: &mut usize) -> Option<String> {
    while *i < b.len() && (b[*i] == b' ' || b[*i] == b'\t') {
        *i += 1;
    }
    if *i >= b.len() || b[*i] == b'\n' {
        return None;
    }
    let mut w = Vec::new();
    let mut quoted = false;
    while *i < b.len() {
        let c = b[*i];
        *i += 1;
        match c {
            b'\'' => quoted = !quoted,
            _ if quoted => w.push(c),
            b'\\' if *i < b.len() => {
                w.push(b[*i]);
                *i += 1;
            }
            b' ' | b'\t' | b'\n' => {
                *i -= 1;
                break;
            }
            _ => w.push(c),
        }
    }
    Some(String::from_utf8_lossy(&w).into_owned())
}

fn parse(text: &str) -> Vec<Section> {
    let (b, mut i) = (text.as_bytes(), 0);
    let mut out: Vec<Section> = Vec::new();
    while i < b.len() {
        let mut w = Vec::new();
        while let Some(x) = word(b, &mut i) {
            w.push(x);
        }
        i += 1;
        let mut w = w.into_iter();
        let (cmd, a, v) = (w.next(), w.next(), w.next());
        let Some(a) = a else { continue };
        match cmd.as_deref() {
            Some("config") => out.push(Section { kind: a, name: v.unwrap_or_default(), opts: Vec::new() }),
            Some("option") => {
                if let (Some(s), Some(v)) = (out.last_mut(), v) {
                    s.opts.push((a, Opt::One(v)));
                }
            }
            Some("list") => {
                if let (Some(s), Some(v)) = (out.last_mut(), v) {
                    match s.opts.iter_mut().find(|(n, _)| *n == a) {
                        Some((_, Opt::List(l))) => l.push(v),
                        _ => s.opts.push((a, Opt::List(vec![v]))),
                    }
                }
            }
            _ => {}
        }
    }
    out
}
