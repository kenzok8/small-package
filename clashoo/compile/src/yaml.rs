//! YAML -> Value。取值规则照着 yq v4 来，保证和现有转换结果一致。
use libyaml_safer::{EventData, Parser, ScalarStyle};
use serde_json::{Map, Number, Value};
use std::collections::HashMap;

pub fn parse(text: &str) -> Result<Value, String> {
    let mut input = text.as_bytes();
    let mut p = Parser::new();
    p.set_input_string(&mut input);
    let mut c = Ctx { p, anchors: HashMap::new(), merge: text.contains("<<") };
    loop {
        match c.next()? {
            EventData::StreamStart { .. } | EventData::DocumentStart { .. } => {}
            EventData::StreamEnd | EventData::DocumentEnd { .. } => return Err("empty document".into()),
            ev => {
                let v = c.node(ev, 0)?;
                // 现有实现遇到多文档会失败，这里同样拒绝
                while !matches!(c.next()?, EventData::DocumentEnd { .. }) {}
                return match c.next()? {
                    EventData::StreamEnd => Ok(v),
                    _ => Err("multiple documents".into()),
                };
            }
        }
    }
}

struct Ctx<'a, 'b> {
    p: Parser<&'a mut &'b [u8]>,
    anchors: HashMap<String, Value>,
    merge: bool,
}

impl Ctx<'_, '_> {
    fn next(&mut self) -> Result<EventData, String> {
        self.p.parse().map(|e| e.data).map_err(|e| e.to_string())
    }

    fn node(&mut self, ev: EventData, depth: usize) -> Result<Value, String> {
        if depth > 200 {
            return Err("nesting too deep".into());
        }
        let (anchor, v) = match ev {
            EventData::Alias { anchor } => {
                return self.anchors.get(&anchor).cloned().ok_or_else(|| format!("unknown anchor '{anchor}'"))
            }
            EventData::Scalar { anchor, tag, value, style, .. } => (anchor, scalar(value, tag.as_deref(), style)),
            EventData::SequenceStart { anchor, .. } => {
                let mut a = Vec::new();
                loop {
                    match self.next()? {
                        EventData::SequenceEnd => break,
                        e => a.push(self.node(e, depth + 1)?),
                    }
                }
                (anchor, Value::Array(a))
            }
            EventData::MappingStart { anchor, .. } => {
                let mut m = Map::new();
                let mut merged: Vec<String> = Vec::new();
                loop {
                    let (key, plain) = match self.next()? {
                        EventData::MappingEnd => break,
                        EventData::Scalar { value, style, .. } => (value, style == ScalarStyle::Plain),
                        EventData::Alias { anchor } => match self.anchors.get(&anchor) {
                            Some(Value::String(s)) => (s.clone(), false),
                            _ => return Err("unsupported mapping key".into()),
                        },
                        _ => return Err("unsupported mapping key".into()),
                    };
                    let ev = self.next()?;
                    let v = self.node(ev, depth + 1)?;
                    if self.merge && plain && key == "<<" {
                        merge(&mut m, v, &mut merged)?;
                    } else {
                        // 覆盖合并来的键时，yq 把它排到显式书写的位置
                        if let Some(i) = merged.iter().position(|k| *k == key) {
                            merged.swap_remove(i);
                            m.shift_remove(&key);
                        }
                        m.insert(key, v);
                    }
                }
                (anchor, Value::Object(m))
            }
            _ => return Err("unexpected event".into()),
        };
        if let Some(a) = anchor {
            self.anchors.insert(a, v.clone());
        }
        Ok(v)
    }
}

/// yq 的合并会覆盖写在前面的同名键，列表则从后往前合并；照搬以保持一致。
fn merge(m: &mut Map<String, Value>, v: Value, merged: &mut Vec<String>) -> Result<(), String> {
    match v {
        Value::Object(o) => {
            for (k, v) in o {
                if m.insert(k.clone(), v).is_none() {
                    merged.push(k);
                }
            }
        }
        Value::Array(a) => {
            for x in a.into_iter().rev() {
                merge(m, x, merged)?;
            }
        }
        _ => return Err("invalid merge value".into()),
    }
    Ok(())
}

fn scalar(s: String, tag: Option<&str>, style: ScalarStyle) -> Value {
    match tag {
        None if style == ScalarStyle::Plain => resolve(s),
        Some("tag:yaml.org,2002:int") | Some("tag:yaml.org,2002:float") | Some("tag:yaml.org,2002:bool")
        | Some("tag:yaml.org,2002:null") => resolve(s),
        _ => Value::String(s),
    }
}

fn resolve(s: String) -> Value {
    match s.as_str() {
        "" | "~" | "null" | "Null" | "NULL" => return Value::Null,
        "true" | "True" | "TRUE" => return Value::Bool(true),
        "false" | "False" | "FALSE" => return Value::Bool(false),
        _ => {}
    }
    if !matches!(s.as_bytes()[0], b'0'..=b'9' | b'+' | b'-' | b'.') {
        return Value::String(s);
    }
    number(&s).map(Value::Number).unwrap_or(Value::String(s))
}

fn number(s: &str) -> Option<Number> {
    let t: String = s.chars().filter(|c| *c != '_').collect();
    let (neg, body) = match t.as_bytes().first()? {
        b'-' => (true, &t[1..]),
        b'+' => (false, &t[1..]),
        _ => (false, t.as_str()),
    };
    for (pre, radix) in [("0x", 16), ("0o", 8)] {
        if let Some(d) = body.strip_prefix(pre) {
            if d.starts_with(['+', '-']) {
                return None;
            }
            let n = i64::from_str_radix(d, radix).ok()?;
            return Some(if neg { -n } else { n }.into());
        }
    }
    if !body.is_empty() && body.bytes().all(|b| b.is_ascii_digit()) {
        // 放不进 i64 的长数字（多半是没加引号的密码）返回 None，按字符串保留
        return t.parse::<i64>().ok().map(Into::into);
    }
    let (mant, exp) = match body.find(['e', 'E']) {
        Some(i) => (&body[..i], Some(&body[i + 1..])),
        None => (body, None),
    };
    let (int, frac) = mant.split_once('.').unwrap_or((mant, ""));
    let digits = |x: &str| x.bytes().all(|b| b.is_ascii_digit());
    if !digits(int) || !digits(frac) || (int.is_empty() && frac.is_empty()) {
        return None;
    }
    if let Some(e) = exp {
        let e = e.strip_prefix(['+', '-']).unwrap_or(e);
        if e.is_empty() || !digits(e) {
            return None;
        }
    }
    Number::from_f64(t.parse().ok()?)
}
