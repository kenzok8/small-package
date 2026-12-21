// SPDX-License-Identifier: GPL-3.0-only
// Minimal dae config reader: top-level blocks only, brace depth aware, and
// quoted text is data ('#', '{' and '}' inside a link do not count).

'use strict';

function unquote(s) {
	s = trim(s);
	let q = substr(s, 0, 1);
	if (length(s) >= 2 && (q == "'" || q == '"') && substr(s, -1) == q)
		return substr(s, 1, length(s) - 2);
	return s;
}

// [ { name, open, items: [ { text, block } ] } ]; `open` is the offset right
// after the opening brace. An item is one entry line; `block` is true when a
// nested { } follows it.
export function parseBlocks(content) {
	let out = [], cur = null, depth = 0, head = '', buf = '', pos = 0;

	function flush(isBlock) {
		let t = trim(buf);
		buf = '';
		if (depth == 0) {
			if (t) head = t;
		} else if (depth == 1 && (t || isBlock)) {
			push(cur.items, { text: t, block: !!isBlock });
		}
	}

	for (let line in split(content || '', '\n')) {
		let i = 0, n = length(line);
		while (i < n) {
			let m = match(substr(line, i), /['"#{}]/);
			if (!m) break;
			let at = i + index(substr(line, i), m[0]);
			buf += substr(line, i, at - i);
			i = at + 1;
			if (m[0] == '#') { i = n; break; }
			if (m[0] == '{') {
				flush(true);
				if (depth == 0) {
					cur = { name: head, open: pos + i, items: [] };
					push(out, cur);
					head = '';
				}
				depth++;
			} else if (m[0] == '}') {
				flush(false);
				if (depth > 0) depth--;
			} else {
				let end = index(substr(line, i), m[0]);
				if (end < 0) { buf += substr(line, at); i = n; break; }
				buf += substr(line, at, end + 2);
				i += end + 1;
			}
		}
		buf += substr(line, i);
		flush(false);
		pos += n + 1;
	}
	return out;
};

// Entries of every top-level `name` block as { tag, val }.
export function blockEntries(content, name) {
	let out = [];
	for (let b in parseBlocks(content)) {
		if (b.name != name) continue;
		for (let it in b.items) {
			let m = match(it.text, /^('[^']*'|"[^"]*"|[^'":\s]+)\s*:\s*(['"].*)$/);
			let val = unquote(m ? m[2] : it.text);
			if (val) push(out, { tag: m ? unquote(m[1]) : '', val });
		}
	}
	return out;
};

export function groupNames(content) {
	let out = [];
	for (let b in parseBlocks(content))
		if (b.name == 'group')
			for (let it in b.items)
				if (it.block) push(out, unquote(it.text));
	return out;
};

// Put `lines` at the start of the first top-level `name` block, or append one.
export function insertEntries(content, name, lines) {
	for (let b in parseBlocks(content)) {
		if (b.name != name) continue;
		let rest = substr(content, b.open);
		return substr(content, 0, b.open) + '\n' + lines + (match(rest, /^\r?\n/) ? '' : '\n') + rest;
	}
	return content + '\n' + name + ' {\n' + lines + '\n}\n';
};
