// SPDX-License-Identifier: Apache-2.0

'use strict';
'require baseclass';
'require form';
'require fs';
'require uci';
'require ui';
'require view.daede.backend as backend';
'require view.daede.presets as presets';

/* dae 示例里的占位订阅特征 —— example.com、relative/path/to 或中文占位文本 */
const RE_PLACEHOLDER_URL = /(['"])(?:(?:https?|https-file|file):\/\/[^'"]*?(?:example\.com|relative\/path\/to)[^'"]*|你的订阅链接或者机场链接)\1/;
const TAB_STORAGE_KEY = 'daede.dae.activeTab';
const GEN = '/usr/share/luci-app-daede/gen-dae-config.sh';

/* Minimal ready-to-run default: gen-dae-config.sh defaults + a placeholder subscription to swap. */
const DEFAULT_TEMPLATE =
	'# luci-app-daede 默认配置：把 subscription 里的占位链接换成你的机场订阅，保存即可运行。\n' +
	'global {\n' +
	'    # 端口与网卡：lan_interface 填内网桥（通常 br-lan），wan_interface 保持 auto 即可。\n' +
	'    tproxy_port: 12345\n' +
	'    tproxy_port_protect: true\n' +
	'    so_mark_from_dae: 0\n' +
	'    log_level: info\n' +
	'    lan_interface: br-lan\n' +
	'    wan_interface: auto\n' +
	'    auto_config_kernel_parameter: true\n' +
	'    dial_mode: domain\n' +
	"    tcp_check_url: 'http://cp.cloudflare.com,1.1.1.1,2606:4700:4700::1111'\n" +
	"    udp_check_dns: 'dns.google:53,8.8.8.8,2001:4860:4860::8888'\n" +
	'    check_interval: 30s\n' +
	'    check_tolerance: 50ms\n' +
	'}\n' +
	'\n' +
	'subscription {\n' +
	'    # ⚠ 把下面这行的 URL 换成你机场的订阅链接，然后保存。\n' +
	"    my_airport: 'https://example.com/sub'\n" +
	'}\n' +
	'\n' +
	'dns {\n' +
	'    # 国内域名走 cndns 解析，其余走 fallbackdns，避免 DNS 污染。\n' +
	'    ipversion_prefer: 4\n' +
	'    response_ttl: 0\n' +
	'    upstream {\n' +
	"        cndns: 'udp://dns.alidns.com:53'\n" +
	"        fallbackdns: 'tcp+udp://dns.google:53'\n" +
	'    }\n' +
	'    routing {\n' +
	'        request {\n' +
	'            qname(suffix:googleapis.cn) -> fallbackdns\n' +
	'            qname(geosite:cn) -> cndns\n' +
	'            fallback: fallbackdns\n' +
	'        }\n' +
	'    }\n' +
	'}\n' +
	'\n' +
	'group {\n' +
	'    # 节点分组：filter 决定用订阅里的哪些节点，policy 决定怎么选（min_moving_avg = 自动挑最快）。\n' +
	'    proxy {\n' +
	'        filter: subtag(my_airport)\n' +
	'        policy: min_moving_avg\n' +
	'    }\n' +
	'}\n' +
	'\n' +
	'routing {\n' +
	'    # 分流规则：从上往下匹配，命中即停，最后由 fallback 兜底。\n' +
	'    # 想让某个网站直连，在 fallback 之前加一行，例如：domain(example.com) -> direct\n' +
	'    pname(NetworkManager) -> direct\n' +
	'    dip(224.0.0.0/3) -> direct\n' +
	'    dip(255.255.255.255/32) -> direct\n' +
	"    dip('ff00::/8') -> direct\n" +
	'    dip(geoip:private) -> direct\n' +
	'    l4proto(udp) && dport(123) -> direct\n' +
	'    domain(connectivitycheck.gstatic.com) -> direct\n' +
	'    domain(msftconnecttest.com) -> direct\n' +
	'    domain(suffix:googleapis.cn) -> proxy\n' +
	'    dip(geoip:cn) -> direct\n' +
	'    domain(geosite:cn) -> direct\n' +
	'    fallback: proxy\n' +
	'}\n';

function detectPlaceholders(text) {
	if (!text) return [];
	const lines = text.split('\n');
	const out = [];
	for (let i = 0; i < lines.length; i++) {
		const ln = lines[i];
		const stripped = ln.replace(/^\s*#.*$/, '');
		if (!stripped) continue;
		const m = stripped.match(RE_PLACEHOLDER_URL);
		if (m) out.push({ line: i + 1, url: m[2], raw: ln.trim() });
	}
	return out;
}

function ellipsisCell(section_id) {
	const v = this.cfgvalue(section_id) || '';
	const short = v.length > 34 ? v.slice(0, 20) + '…' + v.slice(-11) : v;
	return E('span', { 'title': v, 'style': 'font-family:ui-monospace,Menlo,monospace;font-size:12px' }, [ short ]);
}

function mutedCell(section_id) {
	const v = this.cfgvalue(section_id) || '';
	return E('span', { 'class': 'dd-meta', 'style': 'opacity:.55;font-size:11.5px' }, [ v ]);
}

/* Name carried by a share link, or '' when it has none. */
function linkName(link) {
	try {
		const s = String(link || '').trim();
		const hash = s.indexOf('#');
		if (hash >= 0) return decodeURIComponent(s.slice(hash + 1)).trim();
		if (/^vmess:\/\//i.test(s))
			return String(JSON.parse(decodeURIComponent(escape(atob(s.slice(8).replace(/-/g, '+').replace(/_/g, '/'))))).ps || '').trim();
	} catch (e) {}
	return '';
}

function autofillTags(stype, prefix) {
	const secs = uci.sections('dae', stype) || [];
	const used = {};
	secs.forEach(function(s) { if (s.tag) used[s.tag] = 1; });
	let n = 1;
	secs.forEach(function(s) {
		/* A tag overrides the link's own name, which region filters rely on. */
		if (s.tag || (stype === 'node' && linkName(s.link))) return;
		while (used[prefix + '_' + n]) n++;
		const t = prefix + '_' + n;
		uci.set('dae', s['.name'], 'tag', t);
		used[t] = 1; n++;
	});
}

function normalizeCodeList(val) {
	const arr = Array.isArray(val) ? val : (val ? String(val).split(/[\s,]+/) : []);
	const seen = {};
	return arr.map(function(v) { return String(v || '').trim().toUpperCase(); })
		.filter(function(v) { if (!v || seen[v]) return false; seen[v] = true; return true; });
}

/* Custom clickable region pill selector backed by a hidden input so LuCI
   form.Map reads, validates, and persists UCI list `region` natively. */
const RegionPillsValue = form.Value.extend({
	cfgvalue: function(section_id) {
		return normalizeCodeList(uci.get('dae', section_id, this.option));
	},

	renderWidget: function(section_id, option_index, cfgvalue) {
		const selected = {};
		normalizeCodeList(cfgvalue).forEach(function(c) { selected[c] = true; });
		const inputId = 'widget.' + this.cbid(section_id);
		const hidden = E('input', {
			'type': 'hidden',
			'id': inputId,
			'name': this.cbid(section_id),
			'value': Object.keys(selected).join(',')
		});
		const pills = presets.REGIONS.map(function(r) {
			const btn = E('button', {
				'type': 'button',
				'class': 'dd-region-pill' + (selected[r.code] ? ' is-active' : ''),
				'data-code': r.code,
				'aria-pressed': selected[r.code] ? 'true' : 'false'
			}, r.label);
			btn.addEventListener('click', function(ev) {
				ev.preventDefault();
				if (selected[r.code]) delete selected[r.code];
				else selected[r.code] = true;
				const active = !!selected[r.code];
				btn.classList.toggle('is-active', active);
				btn.setAttribute('aria-pressed', active ? 'true' : 'false');
				hidden.value = presets.REGIONS.map(function(x) { return x.code; }).filter(function(c) { return selected[c]; }).join(',');
				hidden.dispatchEvent(new Event('change', { bubbles: true }));
			});
			return btn;
		});
		return E('div', { 'class': 'dd-region-pills' }, [ hidden ].concat(pills));
	},

	formvalue: function(section_id) {
		const el = document.getElementById('widget.' + this.cbid(section_id));
		return el ? normalizeCodeList(el.value) : [];
	},

	isChanged: function(section_id) {
		const a = normalizeCodeList(this.cfgvalue(section_id)).sort().join(',');
		const b = normalizeCodeList(this.formvalue(section_id)).sort().join(',');
		return a !== b;
	},

	write: function(section_id, value) {
		const list = normalizeCodeList(value);
		if (list.length)
			uci.set('dae', section_id, this.option, list);
		else
			uci.unset('dae', section_id, this.option);
	},

	remove: function(section_id) {
		uci.unset('dae', section_id, this.option);
	}
});

/* Collapse name_filter + exclude_filter per group into a compact toggle;
   auto-expand when either field already has values so existing rules stay visible. */
function enhanceGroupFilters(groupsSec) {
	if (!groupsSec) return;
	const bindAll = function() {
		const nodes = groupsSec.querySelectorAll('.cbi-section-node');
		Array.prototype.forEach.call(nodes, function(node) {
			if (node.querySelector('.dd-grp-adv')) return;
			const nf = node.querySelector('[data-name="name_filter"]');
			const ef = node.querySelector('[data-name="exclude_filter"]');
			if (!nf && !ef) return;
			const anchor = nf || ef;
			const countItems = function(row) {
				if (!row) return 0;
				return row.querySelectorAll('.cbi-dynlist .item').length;
			};
			const existing = countItems(nf) + countItems(ef);
			const chev = E('span', { 'class': 'dd-grp-adv-chev' }, '▸');
			const labelText = existing > 0
				? _('Advanced filters (keywords / exclude) · %d').format(existing)
				: _('Advanced filters (keywords / exclude)');
			const btn = E('button', { 'type': 'button', 'class': 'dd-grp-adv-btn' }, [ chev, labelText ]);
			const body = E('div', { 'class': 'dd-grp-adv-body' });
			const wrap = E('div', { 'class': 'dd-grp-adv' + (existing > 0 ? ' is-open' : '') }, [ btn, body ]);
			anchor.parentNode.insertBefore(wrap, anchor);
			if (nf) body.appendChild(nf);
			if (ef) body.appendChild(ef);
			btn.addEventListener('click', function(ev) {
				ev.preventDefault();
				wrap.classList.toggle('is-open');
			});
		});
	};
	bindAll();
	if (!groupsSec._ddObs && typeof MutationObserver !== 'undefined') {
		const obs = new MutationObserver(bindAll);
		obs.observe(groupsSec, { childList: true });
		groupsSec._ddObs = obs;
	}
}

/* Group base flags + fallback outbound into one top row, 4 scenario packs into
   a 2x2 card grid, and collapse optional custom rules unless already configured. */
function enhanceScenarioCards(routingSec) {
	if (!routingSec || routingSec.querySelector('.dd-scenario-grid'))
		return;

	const baseNames = ['private_direct', 'cn_direct', 'block_ads'];
	const firstBase = routingSec.querySelector('[data-name="private_direct"]');
	const fallbackRow = routingSec.querySelector('[data-name="fallback"]');
	if (firstBase) {
		const baseFlags = E('div', { 'class': 'dd-base-flags' });
		const baseBar = E('div', { 'class': 'dd-base-bar' }, [ baseFlags ]);
		firstBase.parentNode.insertBefore(baseBar, firstBase);
		baseNames.forEach(function(n) {
			const row = routingSec.querySelector('[data-name="' + n + '"]');
			if (!row) return;
			row.classList.add('dd-base-flag');
			baseFlags.appendChild(row);
		});
		if (fallbackRow) {
			fallbackRow.classList.add('dd-base-fallback');
			baseBar.appendChild(fallbackRow);
		}
	}

	const first = routingSec.querySelector('[data-name="ai_split"]');
	if (!first) return;

	const defs = [
		{ flag: 'ai_split', group: 'ai_group', badge: 'AI' },
		{ flag: 'media_split', group: 'media_group', badge: 'Media' },
		{ flag: 'steam_direct', group: null, badge: 'Direct' },
		{ flag: 'block_quic', group: null, badge: 'UDP 443' }
	];
	const grid = E('div', { 'class': 'dd-scenario-grid' });
	const box = E('div', { 'class': 'dd-scenario-box' }, [ grid ]);
	first.parentNode.insertBefore(box, first);

	defs.forEach(function(def) {
		const flagRow = routingSec.querySelector('[data-name="' + def.flag + '"]');
		if (!flagRow) return;
		const grpRow = def.group ? routingSec.querySelector('[data-name="' + def.group + '"]') : null;
		const card = E('div', { 'class': 'dd-scenario-card' }, [
			E('span', { 'class': 'dd-scenario-tag' }, def.badge)
		]);
		card.appendChild(flagRow);
		flagRow.classList.add('dd-sc-flag');
		const desc = flagRow.querySelector('.cbi-value-description');
		if (desc) {
			desc.classList.add('dd-sc-desc');
			card.appendChild(desc);
		}
		if (grpRow) {
			grpRow.classList.add('dd-sc-group');
			card.appendChild(grpRow);
		}

		const cb = flagRow.querySelector('input[type="checkbox"]');
		const syncState = function() {
			const on = !!(cb && cb.checked);
			card.classList.toggle('is-enabled', on);
			if (grpRow) grpRow.classList.toggle('dd-sc-hidden', !on);
		};
		if (cb) cb.addEventListener('change', syncState);
		syncState();
		grid.appendChild(card);
	});

	const customRow = routingSec.querySelector('[data-name="custom"]');
	if (customRow && !routingSec.querySelector('.dd-custom-adv')) {
		const cnt = customRow.querySelectorAll('.cbi-dynlist .item').length;
		const chev = E('span', { 'class': 'dd-grp-adv-chev' }, '▸');
		const label = cnt > 0
			? _('Custom rules · %d').format(cnt)
			: _('Custom rules');
		const btn = E('button', { 'type': 'button', 'class': 'dd-grp-adv-btn' }, [ chev, label ]);
		const body = E('div', { 'class': 'dd-grp-adv-body' });
		const wrap = E('div', { 'class': 'dd-grp-adv dd-custom-adv' + (cnt > 0 ? ' is-open' : '') }, [ btn, body ]);
		customRow.parentNode.insertBefore(wrap, customRow);
		body.appendChild(customRow);
		btn.addEventListener('click', function(ev) {
			ev.preventDefault();
			wrap.classList.toggle('is-open');
		});
	}
}

/* Concurrent TCPing speedtest panel for Nodes & Subscriptions tab. */
function createSpeedtestPanel(onResult) {
	const SPEED_BIN = '/usr/share/luci-app-daede/node-speedtest.sh';
	const state = { running: false, data: null, region: '', onlyOk: false, query: '' };

	const summaryEl = E('span', { 'class': 'dd-meta' }, '');
	const retestBtn = E('button', { 'type': 'button', 'class': 'cbi-button cbi-button-action' }, _('Retest'));
	const closeBtn = E('button', { 'type': 'button', 'class': 'cbi-button' }, _('Hide'));
	const pillsWrap = E('div', { 'class': 'dd-speed-filters' });
	const listWrap = E('div', { 'class': 'dd-speed-list' });
	const card = E('div', { 'class': 'dd-subcard dd-speed-card', 'style': 'display:none' }, [
		E('div', { 'class': 'dd-subcard-head' }, [
			E('div', { 'class': 'dd-speed-title-row' }, [
				E('h4', { 'class': 'dd-card-title' }, _('Node Latency Test')),
				summaryEl
			]),
			E('div', { 'class': 'dd-subcard-actions' }, [ retestBtn, closeBtn ])
		]),
		pillsWrap,
		listWrap
	]);

	function renderList() {
		while (listWrap.firstChild) listWrap.removeChild(listWrap.firstChild);
		const d = state.data;
		if (!d || !Array.isArray(d.nodes) || !d.nodes.length) {
			listWrap.appendChild(E('div', { 'class': 'dd-speed-empty' }, _('No enabled nodes found.')));
			return;
		}
		const q = state.query.trim().toLowerCase();
		const filtered = d.nodes.filter(function(n) {
			if (state.region && (n.region || 'OTHER') !== state.region) return false;
			if (state.onlyOk && !n.ok) return false;
			if (q && (n.name + ' ' + n.proto + ' ' + n.source).toLowerCase().indexOf(q) < 0) return false;
			return true;
		});
		if (!filtered.length) {
			listWrap.appendChild(E('div', { 'class': 'dd-speed-empty' }, _('No matching nodes.')));
			return;
		}
		filtered.forEach(function(n) {
			let badgeCls = 'dd-lat-err';
			let badgeTxt = _('timeout');
			if (n.ok) {
				badgeTxt = n.ms + 'ms';
				badgeCls = n.ms <= 150 ? 'dd-lat-fast' : (n.ms <= 350 ? 'dd-lat-mid' : 'dd-lat-slow');
			} else if (n.udp_only) {
				badgeTxt = 'UDP';
				badgeCls = 'dd-lat-udp';
			}
			const meta = (n.source === 'manual' ? _('manual') : n.source) + ' · ' + n.proto;
			listWrap.appendChild(E('div', { 'class': 'dd-speed-row' }, [
				n.region ? E('span', { 'class': 'dd-conv-region-tag' }, [ n.region ]) : E('span', { 'class': 'dd-speed-reg-empty' }),
				E('span', { 'class': 'dd-speed-name', 'title': n.name }, [ n.name ]),
				E('span', { 'class': 'dd-speed-meta' }, [ meta ]),
				E('span', { 'class': 'dd-speed-lat ' + badgeCls }, badgeTxt)
			]));
		});
	}

	function renderFilters() {
		while (pillsWrap.firstChild) pillsWrap.removeChild(pillsWrap.firstChild);
		const d = state.data;
		if (!d || !Array.isArray(d.nodes) || !d.nodes.length) return;
		const regs = [];
		const seen = {};
		d.nodes.forEach(function(n) {
			const r = n.region || 'OTHER';
			if (!seen[r]) { seen[r] = true; regs.push(r); }
		});

		const addPill = function(code, label) {
			const b = E('button', {
				'type': 'button',
				'class': 'dd-region-pill' + (state.region === code ? ' is-active' : '')
			}, label);
			b.addEventListener('click', function(ev) {
				ev.preventDefault();
				state.region = code;
				renderFilters();
				renderList();
			});
			pillsWrap.appendChild(b);
		};
		addPill('', _('All'));
		regs.forEach(function(r) { addPill(r, r === 'OTHER' ? _('Other') : r); });

		const okBtn = E('button', {
			'type': 'button',
			'class': 'dd-region-pill' + (state.onlyOk ? ' is-active' : '')
		}, _('Reachable only'));
		okBtn.addEventListener('click', function(ev) {
			ev.preventDefault();
			state.onlyOk = !state.onlyOk;
			okBtn.classList.toggle('is-active', state.onlyOk);
			renderList();
		});
		pillsWrap.appendChild(okBtn);

		const search = E('input', {
			'class': 'dd-speed-search',
			'placeholder': _('Search node…'),
			'value': state.query
		});
		search.addEventListener('input', function() {
			state.query = search.value || '';
			renderList();
		});
		pillsWrap.appendChild(search);
	}

	function run() {
		if (state.running) return;
		state.running = true;
		card.style.display = '';
		retestBtn.disabled = true;
		summaryEl.textContent = _('Testing all nodes…');
		while (pillsWrap.firstChild) pillsWrap.removeChild(pillsWrap.firstChild);
		while (listWrap.firstChild) listWrap.removeChild(listWrap.firstChild);
		listWrap.appendChild(E('div', { 'class': 'dd-speed-empty' }, _('Probing TCP latency concurrently…')));

		fs.exec(SPEED_BIN).then(function(res) {
			if (!res || res.code !== 0 || !res.stdout)
				throw new Error((res && res.stderr) || _('Speedtest failed'));
			const d = JSON.parse(res.stdout);
			state.data = d;
			state.region = '';
			const parts = [ _('Reachable %d / %d').format(d.ok || 0, d.total || 0) ];
			if (d.udp_only) parts.push('UDP ' + d.udp_only);
			if (d.sub_errors && d.sub_errors.length)
				parts.push(_('Fetch failed: %s').format(d.sub_errors.join(', ')));
			summaryEl.textContent = parts.join(' · ');
			renderFilters();
			renderList();
			if (onResult) onResult(d);
		}).catch(function(e) {
			summaryEl.textContent = e && e.message ? e.message : _('Speedtest failed');
			while (listWrap.firstChild) listWrap.removeChild(listWrap.firstChild);
			listWrap.appendChild(E('div', { 'class': 'dd-speed-empty' }, [ summaryEl.textContent ]));
		}).finally(function() {
			state.running = false;
			retestBtn.disabled = false;
		});
	}

	retestBtn.addEventListener('click', function(ev) { ev.preventDefault(); run(); });
	closeBtn.addEventListener('click', function(ev) { ev.preventDefault(); card.style.display = 'none'; });

	return { node: card, run: run };
}

function renderDaeImportBanner(cfg) {
	const hasForms = (uci.sections('dae', 'subscription') || []).length
		|| (uci.sections('dae', 'node') || []).length;
	if (hasForms || !cfg || !(cfg.subs + cfg.nodes))
		return null;

	const btn = E('button', { 'class': 'cbi-button cbi-button-action' }, _('Import from existing config'));
	const note = E('span', { 'class': 'dd-meta', style: 'margin-left:8px' }, '');
	btn.addEventListener('click', function(ev) {
		ev.preventDefault();
		btn.disabled = true;
		note.textContent = _('Importing…');
		fs.exec(GEN, ['import']).then(function(res) {
			if (res && res.code === 0) {
				note.textContent = _('Imported, reloading…');
				setTimeout(function() { window.location.reload(); }, 600);
			} else {
				note.textContent = _('Import failed');
				btn.disabled = false;
			}
		}).catch(function() { note.textContent = _('Import failed'); btn.disabled = false; });
	});

	return E('div', { 'class': 'dd-card dd-import-banner' }, [
		E('div', { 'class': 'dd-ph-warn-title' }, _('Existing config detected')),
		E('div', { 'class': 'dd-settings-descr', style: 'margin:4px 0 8px' },
			_('You have a hand-written config.dae. Import its subscriptions and nodes into the form, or edit directly in the Advanced Editor tab.')),
		E('div', { 'class': 'dd-actions' }, [ btn, note ])
	]);
}

function renderManualNotice(cfg) {
	return E('div', { 'class': 'dd-card dd-import-banner' }, [
		E('div', { 'class': 'dd-ph-warn-title' }, _('Using a hand-written config')),
		E('div', { 'class': 'dd-settings-descr', style: 'margin:4px 0 0' },
			_('Form settings are not in effect. Active file: %s').format(cfg.config_file))
	]);
}

function highlightDae(src) {
	const re = /(#[^\n]*)|('[^'\n]*')|\b(global|subscription|node|group|routing|dns|include|upstream|request|response)\b|\b([A-Za-z_][\w-]*)(?=\s*\()|(->|&&|\|\|)|\b(geoip|geosite)(?=:)/g;
	let out = '', last = 0, m;
	const esc = function(s) { return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); };
	while ((m = re.exec(src)) !== null) {
		out += esc(src.slice(last, m.index));
		const cls = m[1] ? 'c' : m[2] ? 's' : m[3] ? 'k' : m[4] ? 'f' : m[5] ? 'o' : 'g';
		out += '<span class="dh-' + cls + '">' + esc(m[0]) + '</span>';
		last = m.index + m[0].length;
	}
	out += esc(src.slice(last));
	return out;
}

function createDaeEditor(onPlaceholderChange, onSaved) {
	const textarea = E('textarea', {
		'class': 'dd-editor dd-editor-hl',
		'spellcheck': 'false',
		'wrap': 'off',
		'placeholder': _('dae config file is empty. Click "Load default config" to start, or paste your config here.')
	}, '');
	const hlCode = E('code', {});
	const hlPre = E('pre', { 'class': 'dd-hl', 'aria-hidden': 'true' }, hlCode);
	const editWrap = E('div', { 'class': 'dd-edit-wrap' }, [ hlPre, textarea ]);
	let dirty = false;

	function syncHL() {
		hlCode.innerHTML = highlightDae(textarea.value) + '\n';
		hlPre.scrollTop = textarea.scrollTop;
		hlPre.scrollLeft = textarea.scrollLeft;
	}
	textarea.addEventListener('scroll', function() {
		hlPre.scrollTop = textarea.scrollTop;
		hlPre.scrollLeft = textarea.scrollLeft;
	});

	const save = E('button', { 'class': 'cbi-button cbi-button-positive', 'type': 'button' }, _('Save manual config'));
	const reloadBtn = E('button', { 'class': 'cbi-button', 'type': 'button' }, _('Reload from disk'));
	const init = E('button', { 'class': 'cbi-button cbi-button-action', 'type': 'button' }, _('Load default config'));
	const status = E('span', { 'class': 'dd-editor-status' }, '');

	const phWarn = E('div', { 'class': 'dd-ph-warn' }, [
		E('div', { 'class': 'dd-ph-warn-title' }, ''),
		E('div', { 'class': 'dd-ph-howto' }, ''),
		E('div', { 'class': 'dd-ph-list-label' }, _('Placeholder lines (click line number to jump):')),
		E('ul', { 'class': 'dd-ph-list' })
	]);

	const fbVer  = E('span', { 'class': 'dd-fb-item' }, [ E('span', { 'class': 'dd-fb-key' }, 'dae'), E('span', {}, '—') ]);
	const fbLine = E('span', { 'class': 'dd-fb-item' }, [ E('span', { 'class': 'dd-fb-key' }, _('lines')), E('span', {}, '0') ]);
	const fbStat = E('span', { 'class': 'dd-fb-item dd-fb-ok' }, '✓ ready');
	const footer = E('div', { 'class': 'dd-editor-footer' }, [ fbVer, fbLine, fbStat ]);

	let statusTimer = null;
	function flashStatus(text, kind, holdMs) {
		status.textContent = text;
		status.classList.remove('ok', 'err');
		if (kind) status.classList.add(kind);
		status.classList.add('show');
		if (statusTimer) clearTimeout(statusTimer);
		statusTimer = setTimeout(function() { status.classList.remove('show'); }, holdMs || 3000);
	}

	function jumpToLine(lineNo) {
		const lines = textarea.value.split('\n');
		let offset = 0;
		for (let i = 0; i < lineNo - 1 && i < lines.length; i++)
			offset += lines[i].length + 1;
		textarea.focus();
		textarea.setSelectionRange(offset, offset + (lines[lineNo - 1] || '').length);
		textarea.scrollTop = Math.max(0, (lineNo - 4) * 18);
	}

	function refreshFooter(phCount) {
		const lines = textarea.value ? textarea.value.split('\n').length : 0;
		fbLine.lastChild.textContent = String(lines);
		while (fbStat.firstChild) fbStat.removeChild(fbStat.firstChild);
		fbStat.classList.remove('dd-fb-ok', 'dd-fb-warn');
		if (phCount > 0) {
			fbStat.classList.add('dd-fb-warn');
			fbStat.textContent = _('⚠ %d placeholder').format(phCount);
		} else {
			fbStat.classList.add('dd-fb-ok');
			fbStat.textContent = lines > 0 ? '✓ ready' : '— empty';
		}
		if (onPlaceholderChange) onPlaceholderChange(phCount);
	}

	function refreshPlaceholders() {
		syncHL();
		const hits = detectPlaceholders(textarea.value);
		const titleEl = phWarn.querySelector('.dd-ph-warn-title');
		const howtoEl = phWarn.querySelector('.dd-ph-howto');
		const listEl = phWarn.querySelector('.dd-ph-list');
		while (listEl.firstChild) listEl.removeChild(listEl.firstChild);
		refreshFooter(hits.length);
		if (!hits.length) {
			phWarn.classList.remove('show');
			return;
		}
		titleEl.textContent = _('⚠ Still needs a subscription link: %d placeholder URL line(s) detected').format(hits.length);
		while (howtoEl.firstChild) howtoEl.removeChild(howtoEl.firstChild);
		howtoEl.appendChild(document.createTextNode(_('These ')));
		const c1 = document.createElement('code'); c1.textContent = 'example.com'; howtoEl.appendChild(c1);
		howtoEl.appendChild(document.createTextNode(' / '));
		const c2 = document.createElement('code'); c2.textContent = 'relative/path/to'; howtoEl.appendChild(c2);
		howtoEl.appendChild(document.createTextNode(_(' are placeholder addresses from dae\'s template, not real subscriptions. Replace the URL on any one line with your airport subscription link (delete the spare lines) and save.')));
		hits.forEach(function(h) {
			const lnSpan = E('span', { 'class': 'dd-ph-ln', 'title': _('Jump to line') }, 'L' + h.line);
			lnSpan.addEventListener('click', function() { jumpToLine(h.line); });
			listEl.appendChild(E('li', {}, [ lnSpan, E('span', { 'class': 'dd-ph-txt' }, [ h.url ]) ]));
		});
		phWarn.classList.add('show');
	}

	textarea.addEventListener('input', function() {
		dirty = true;
		refreshPlaceholders();
	});

	function loadConfig(force) {
		if (dirty && !force) return Promise.resolve();
		return fs.stat(backend.BACKENDS.dae.config).then(function() {
			return fs.read_direct(backend.BACKENDS.dae.config, 'text');
		}).then(function(content) {
			textarea.value = content || '';
			dirty = false;
		}).catch(function() {
			textarea.value = '';
			dirty = false;
		}).finally(refreshPlaceholders);
	}

	const VALIDATE_PATH = '/tmp/dae-validate.dae';
	function saveManual() {
		if (save.disabled) return;
		save.disabled = true;
		flashStatus(_('Validating…'));
		fs.write(VALIDATE_PATH, textarea.value, 384)
			.then(function() { return fs.exec('/usr/bin/env', ['DAE_LOCATION_ASSET=/usr/share/v2ray', '/usr/bin/dae', 'validate', '-c', VALIDATE_PATH]); })
			.then(function(res) {
				if (res && res.code !== 0) {
					const err = (res.stderr || res.stdout || ('exit ' + res.code)).trim().split('\n')[0];
					flashStatus(_('Validate failed: %s').format(err), 'err', 8000);
					throw new Error('validate-failed');
				}
				flashStatus(_('Saving…'));
				return fs.write(backend.BACKENDS.dae.config, textarea.value, 384);
			})
			.then(function() {
				dirty = false;
				if (onSaved) onSaved();
				return backend.detectRunning();
			})
			.then(function(running) {
				if (running && running.dae)
					return fs.exec(backend.BACKENDS.dae.initd, ['hot_reload']).then(function(res) {
						if (res && res.code !== 0)
							flashStatus(_('Reload failed: %s').format(res.stderr || res.stdout || ('exit ' + res.code)), 'err', 8000);
						else
							flashStatus(_('Validated · saved · hot-reloaded'), 'ok');
					});
				flashStatus(_('Saved OK (start dae to apply)'), 'ok');
			})
			.catch(function(e) {
				if (e && e.message === 'validate-failed') return;
				flashStatus(_('Save failed: %s').format(e.message || e), 'err', 8000);
			})
			.finally(function() {
				save.disabled = false;
				fs.exec('/bin/rm', ['-f', VALIDATE_PATH]).catch(function() {});
			});
	}

	save.addEventListener('click', function(ev) { ev.preventDefault(); saveManual(); });
	reloadBtn.addEventListener('click', function(ev) {
		ev.preventDefault();
		loadConfig(true).then(function() { flashStatus(_('Reloaded from /etc/dae/config.dae'), 'ok'); });
	});
	init.addEventListener('click', function(ev) {
		ev.preventDefault();
		if (textarea.value.trim() && !confirm(_('This will replace your current config. Continue?')))
			return;
		textarea.value = DEFAULT_TEMPLATE;
		dirty = true;
		refreshPlaceholders();
		flashStatus(_('Default config loaded — replace the subscription link, then save'), 'ok');
	});

	fs.exec('/usr/bin/dae', ['--version']).then(function(res) {
		const out = (res && res.stdout || '').trim();
		const m = out.match(/dae\s+version\s+(\S+)/);
		fbVer.lastChild.textContent = m ? m[1].split('-')[0] : 'unknown';
	}).catch(function() {
		fbVer.lastChild.textContent = 'unknown';
	});

	loadConfig(true);

	const node = E('div', { 'class': 'dd-subcard' }, [
		E('div', { 'class': 'dd-subcard-head' }, [
			E('h4', { 'class': 'dd-card-title' }, '/etc/dae/config.dae'),
			E('span', { 'class': 'dd-meta' }, '⌘S / Ctrl+S')
		]),
		E('div', { 'class': 'dd-settings-descr' },
			_('Edits /etc/dae/config.dae directly and validates before saving.')),
		phWarn,
		editWrap,
		footer,
		E('div', { 'class': 'dd-editor-actions' }, [ save, reloadBtn, init, status ])
	]);

	return {
		node: node,
		loadConfig: loadConfig,
		save: saveManual
	};
}

function countRoutingSummary() {
	const r = uci.get('dae', 'routing') || {};
	let n = 0;
	if (r.private_direct !== '0') n++;
	if (r.cn_direct !== '0') n++;
	if (r.block_ads === '1') n++;
	if (r.ai_split === '1') n++;
	if (r.media_split === '1') n++;
	if (r.tg_split === '1') n++;
	if (r.steam_direct === '1') n++;
	if (r.bt_direct === '1') n++;
	if (r.block_quic === '1') n++;
	const custom = uci.get('dae', 'routing', 'custom');
	if (Array.isArray(custom)) n += custom.filter(Boolean).length;
	else if (custom) n++;
	return n;
}

/* 5-tab flat workspace for the dae backend:
   1. Nodes & Subscriptions  2. Strategy Groups  3. Routing Rules
   4. Network & System       5. Advanced Editor */
function renderDaeWorkspace(ctx) {
	let m, s, o;
	m = new form.Map('dae', null, null);

	/* 0: Subscriptions */
	s = m.section(form.GridSection, 'subscription', _('Subscriptions'), null);
	s.addremove = true;
	s.anonymous = true;
	s.sortable = false;
	o = s.option(form.Value, 'tag', _('Tag'));
	o.placeholder = _('auto-generated');
	o.textvalue = mutedCell;
	o = s.option(form.Value, 'url', _('Subscription URL'));
	o.rmempty = false;
	o.placeholder = 'https://example.com/sub';
	o.textvalue = ellipsisCell;
	o.validate = function(sid, v) {
		if (!v) return _('URL is required');
		if (!/^(https?|https-file|file):\/\//.test(v)) return _('Must start with http(s):// or file://');
		return true;
	};
	o = s.option(form.Flag, 'enabled', _('Enabled'));
	o.default = '1';
	o.editable = true;

	/* 1: Manual nodes */
	s = m.section(form.GridSection, 'node', _('Manual nodes'),
		'ss / vmess / vless / trojan / hysteria2 / tuic / anytls / socks5');
	s.addremove = true;
	s.anonymous = true;
	s.sortable = false;
	o = s.option(form.Value, 'tag', _('Tag'));
	o.placeholder = _('auto-generated');
	o.textvalue = mutedCell;
	o = s.option(form.Value, 'link', _('Share Link'));
	o.rmempty = false;
	o.placeholder = 'vmess://...';
	o.textvalue = ellipsisCell;
	o = s.option(form.Flag, 'enabled', _('Enabled'));
	o.default = '1';
	o.editable = true;

	const subTags = (uci.sections('dae', 'subscription') || [])
		.map(function(x) { return x.tag; }).filter(Boolean);
	const nodeTags = (uci.sections('dae', 'node') || [])
		.map(function(x) { return x.tag; }).filter(Boolean);

	/* 2: Strategy Groups */
	s = m.section(form.TypedSection, 'group', _('Groups'), null);
	s.addremove = true;
	s.anonymous = true;
	o = s.option(form.Value, 'name', _('Name'));
	o.rmempty = false;
	o.placeholder = 'proxy / ai_service';
	o.cfgvalue = function(sid) {
		const cur = uci.get('dae', sid, 'name');
		if (cur) return cur;
		const hasProxy = (uci.sections('dae', 'group') || []).some(function(g) {
			return g['.name'] !== sid && g.name === 'proxy';
		});
		return hasProxy ? '' : 'proxy';
	};
	o.validate = function(sid, v) {
		if (!v) return _('Name is required');
		const dup = (uci.sections('dae', 'group') || []).some(function(g) {
			return g['.name'] !== sid && g.name === v;
		});
		return dup ? _('Group name must be unique') : true;
	};
	o = s.option(form.ListValue, 'policy', _('Policy'));
	o.value('min_moving_avg', _('Min moving average latency'));
	o.value('min', _('Min last latency'));
	o.value('min_avg10', _('Min average of last 10'));
	o.value('random', _('Random'));
	o.value('fixed(0)', _('Fixed (first node)'));
	o.default = 'min_moving_avg';
	o = s.option(form.DynamicList, 'source', _('Source'),
		_('Leave empty to use all nodes.'));
	subTags.forEach(function(t) { o.value(t, t + ' (' + _('subscription') + ')'); });
	nodeTags.forEach(function(t) { o.value(t, t + ' (' + _('node') + ')'); });
	(uci.sections('dae', 'node') || []).forEach(function(x) {
		const n = x.tag ? '' : linkName(x.link);
		if (n) o.value('^' + n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', n + ' (' + _('node') + ')');
	});
	o = s.option(RegionPillsValue, 'region', _('Region filter'),
		_('Click region pills to keep only matching nodes (leave unselected for all regions).'));
	o = s.option(form.DynamicList, 'name_filter', _('Name filter'),
		_('Optional. Match non-region keywords or regexes — e.g. IEPL|家宽|原生.'));
	o.placeholder = 'IEPL|家宽|原生';
	o = s.option(form.DynamicList, 'exclude_filter', _('Exclude filter'),
		_('Optional. Exclude nodes matching these keywords or regexes — e.g. 高倍|3x|慢速.'));
	o.placeholder = '高倍|3x|慢速';

	/* 3: Routing */
	const groupNames = [];
	const seenGroups = {};
	(uci.sections('dae', 'group') || []).forEach(function(x) {
		if (x.name && !seenGroups[x.name]) {
			seenGroups[x.name] = true;
			groupNames.push(x.name);
		}
	});
	s = m.section(form.NamedSection, 'routing', 'routing', _('Routing'));
	s.addremove = false;
	o = s.option(form.Flag, 'private_direct', _('Private IPs direct'));
	o.default = '1';
	o = s.option(form.Flag, 'cn_direct', _('China direct'));
	o.default = '1';
	o = s.option(form.Flag, 'block_ads', _('Block ads'));
	o.default = '0';
	o = s.option(form.Flag, 'ai_split', _('AI services split'),
		'OpenAI / Claude / Gemini / Cursor');
	o.default = '0';
	o = s.option(form.Value, 'ai_group', _('Outbound group'));
	o.depends('ai_split', '1');
	o.default = 'ai_service';
	o.placeholder = 'ai_service';
	o.value('ai_service', 'ai_service');
	groupNames.forEach(function(n) { if (n !== 'ai_service') o.value(n, n); });
	o = s.option(form.Flag, 'media_split', _('Streaming media split'),
		'Netflix / Disney+ / YouTube / Spotify');
	o.default = '0';
	o = s.option(form.Value, 'media_group', _('Outbound group'));
	o.depends('media_split', '1');
	o.default = 'streaming';
	o.placeholder = 'streaming';
	o.value('streaming', 'streaming');
	groupNames.forEach(function(n) { if (n !== 'streaming') o.value(n, n); });
	o = s.option(form.Flag, 'steam_direct', _('Gaming & downloads direct'),
		_('Steam CN CDN and BT/P2P downloads bypass proxy'));
	o.default = '0';
	o = s.option(form.Flag, 'block_quic', _('Block overseas QUIC'),
		_('Drop UDP 443, fall back to TCP'));
	o.default = '0';
	o = s.option(form.Value, 'fallback', _('Default outbound'));
	o.default = 'proxy';
	if (groupNames.length)
		groupNames.forEach(function(n) { o.value(n, n); });
	else
		o.value('proxy', 'proxy');
	o = s.option(form.DynamicList, 'custom', _('Custom rules'),
		_('Evaluated before fallback, e.g. dip(geoip:jp) -> proxy.'));
	o.placeholder = 'dip(geoip:jp) -> proxy';

	/* 4: DNS */
	s = m.section(form.NamedSection, 'dns', 'dns', _('DNS'));
	s.addremove = false;
	o = s.option(form.Value, 'cn_upstream', _('China upstream'));
	o.default = 'tcp+udp://dns.alidns.com:53';
	o.placeholder = 'tcp+udp://dns.alidns.com:53';
	o = s.option(form.Value, 'fallback_upstream', _('Fallback upstream'));
	o.default = 'tcp+udp://dns.google:53';
	o.placeholder = 'tcp+udp://dns.google:53';
	o = s.option(form.Value, 'response_ttl', _('DNS response TTL'),
		_('0 keeps dae default behavior.'));
	o.datatype = 'uinteger';
	o.default = '0';
	o.placeholder = '0';

	/* 5: Network interfaces */
	const netDevs = (ctx && ctx.netDevs) || [];
	s = m.section(form.NamedSection, 'config', 'dae', _('Network interfaces'));
	s.addremove = false;
	o = s.option(form.Value, 'lan_interface', _('LAN interface'),
		_('Usually br-lan.'));
	o.default = 'br-lan';
	o.placeholder = 'br-lan';
	netDevs.forEach(function(d) { o.value(d); });
	o = s.option(form.Value, 'wan_interface', _('WAN interface'),
		_('auto detects by default route; set manually on multi-WAN.'));
	o.default = 'auto';
	o.placeholder = 'auto';
	o.value('auto', 'auto');
	netDevs.forEach(function(d) { o.value(d); });

	/* 6: Logging */
	s = m.section(form.NamedSection, 'config', 'dae', _('Logging'));
	s.addremove = false;
	o = s.option(form.ListValue, 'log_level', _('Log level'),
		_('INFO for daily use; DEBUG/TRACE for troubleshooting only.'));
	o.value('error', 'ERROR');
	o.value('warn', 'WARN');
	o.value('info', 'INFO');
	o.value('debug', 'DEBUG');
	o.value('trace', 'TRACE');
	o.default = 'info';
	o.rmempty = false;
	o = s.option(form.Value, 'log_maxsize', _('Max Log Size (MB)'));
	o.datatype = 'uinteger';
	o.default = '1';
	o = s.option(form.Value, 'log_maxbackups', _('Max Log Backups'));
	o.datatype = 'uinteger';
	o.default = '1';

	const status = E('span', { 'class': 'dd-editor-status' }, '');
	let renderSaveActions = function() {};
	let statusTimer = null;
	let isDaeRunning = false;
	let activeTab = 'nodes';
	try {
		const saved = window.sessionStorage.getItem(TAB_STORAGE_KEY);
		if ([ 'nodes', 'groups', 'routing', 'system', 'editor' ].indexOf(saved) >= 0)
			activeTab = saved;
	} catch (e) {}

	function flash(text, kind, hold) {
		status.textContent = text;
		status.classList.remove('ok', 'err');
		if (kind) status.classList.add(kind);
		status.classList.add('show');
		if (statusTimer) clearTimeout(statusTimer);
		statusTimer = setTimeout(function() { status.classList.remove('show'); }, hold || 3000);
	}

	return Promise.all([
		m.render(),
		backend.daeConfigMode(),
		backend.detectRunning()
	]).then(function(parts) {
		const mapNode = parts[0];
		let configMode = parts[1];
		const importBanner = renderDaeImportBanner(configMode);
		const running = parts[2];
		isDaeRunning = !!(running && running.dae);

		const badgeEls = {};
		let lastSpeedData = null;
		let updateSpeedMetric = function() {};
		const speedCtl = createSpeedtestPanel(function(d) {
			lastSpeedData = d;
			updateSpeedMetric(d);
		});
		const editorCtl = createDaeEditor(function(phCount) {
			if (!badgeEls.editor) return;
			badgeEls.editor.style.display = phCount > 0 ? '' : 'none';
			badgeEls.editor.textContent = '⚠ ' + phCount;
			badgeEls.editor.classList.toggle('is-warn', phCount > 0);
		}, function() {
			backend.daeConfigMode().then(function(cfg) {
				configMode = cfg;
				refreshOverview();
			});
		});

		const refreshBadges = function() {};

		const tabDefs = [
			{ id: 'nodes', label: _('Nodes'), hasBadge: false },
			{ id: 'groups', label: _('Groups'), hasBadge: false },
			{ id: 'routing', label: _('Routing'), hasBadge: false },
			{ id: 'system', label: _('System'), hasBadge: false },
			{ id: 'editor', label: _('Edit'), hasBadge: true, hideEmpty: true }
		];

		const tabBar = E('div', { 'class': 'dd-ws-tabs', 'role': 'tablist' });
		const tabBtns = {};
		const panels = {
			nodes: E('div', { 'class': 'dd-ws-panel', 'data-tab': 'nodes' }),
			groups: E('div', { 'class': 'dd-ws-panel', 'data-tab': 'groups' }),
			routing: E('div', { 'class': 'dd-ws-panel', 'data-tab': 'routing' }),
			system: E('div', { 'class': 'dd-ws-panel', 'data-tab': 'system' }),
			editor: E('div', { 'class': 'dd-ws-panel', 'data-tab': 'editor' }, [ editorCtl.node ])
		};
		const actionsWrap = E('div', { 'class': 'dd-editor-actions dd-ws-footer' });

		const switchTab = function(id) {
			activeTab = id;
			try { window.sessionStorage.setItem(TAB_STORAGE_KEY, id); } catch (e) {}
			Object.keys(tabBtns).forEach(function(k) {
				const on = k === id;
				tabBtns[k].classList.toggle('is-active', on);
				tabBtns[k].setAttribute('aria-selected', on ? 'true' : 'false');
			});
			Object.keys(panels).forEach(function(k) {
				panels[k].style.display = (k === id) ? '' : 'none';
			});
			actionsWrap.style.display = (id === 'editor') ? 'none' : '';
			if (id === 'editor')
				editorCtl.loadConfig(false);
		};

		tabDefs.forEach(function(t) {
			const kids = [ E('span', {}, t.label) ];
			if (t.hasBadge) {
				const b = E('span', {
					'class': 'dd-ws-badge',
					'style': t.hideEmpty ? 'display:none' : ''
				}, t.defaultBadge || '0');
				badgeEls[t.id] = b;
				kids.push(b);
			}
			const btn = E('button', {
				'type': 'button',
				'role': 'tab',
				'class': 'dd-ws-tab'
			}, kids);
			btn.addEventListener('click', function(ev) {
				ev.preventDefault();
				switchTab(t.id);
			});
			tabBtns[t.id] = btn;
			tabBar.appendChild(btn);
		});

		const wrapSubCard = function(title, sectionNode, extraHeader) {
			const headKids = [ E('h4', { 'class': 'dd-card-title' }, title) ];
			if (extraHeader) headKids.push(extraHeader);
			return E('div', { 'class': 'dd-subcard' }, [
				E('div', { 'class': 'dd-subcard-head' }, headKids),
				sectionNode
			]);
		};

		const buildSubRefreshAction = function() {
			if (!isDaeRunning) return null;
			const upBtn = E('button', { 'class': 'cbi-button dd-btn-ghost', 'type': 'button' }, _('Update Subscriptions'));
			const upMsg = E('span', { 'class': 'dd-meta', 'style': 'display:none' }, '');
			const setUp = function(text, kind) {
				upMsg.textContent = text;
				upMsg.style.display = '';
				upMsg.style.color = (kind === 'err') ? '#d96d6d' : '#3da66a';
				if (kind !== 'err')
					setTimeout(function() { if (upMsg.textContent === text) upMsg.style.display = 'none'; }, 5000);
			};
			upBtn.addEventListener('click', function(ev) {
				ev.preventDefault();
				ev.stopPropagation();
				upBtn.disabled = true;
				setUp(_('Updating…'));
				fs.exec(backend.BACKENDS.dae.initd, ['hot_reload']).then(function(res) {
					if (res && res.code !== 0)
						setUp(_('Update failed: %s').format(res.stderr || res.stdout || ('exit ' + res.code)), 'err');
					else
						setUp(_('Subscriptions updated (dae reloaded)'), 'ok');
				}).catch(function(e) {
					setUp(_('Update failed: %s').format(e.message || e), 'err');
				}).finally(function() { upBtn.disabled = false; });
			});
			return E('div', { 'class': 'dd-sub-acc-tools' }, [ upBtn, upMsg ]);
		};

		/* Same accordion as subscriptions, collapsed by default; the open state
		   survives form.Map re-renders. Nodes are added from inside the card. */
		let manualNodesExpanded = false;
		const wrapManualNodes = function(secNode) {
			const nodes = uci.sections('dae', 'node') || [];
			const enabledCnt = nodes.filter(function(x) { return x.enabled !== '0'; }).length;
			const chev = E('span', { 'class': 'dd-sub-acc-chev' }, '▸');
			const metaEl = E('span', { 'class': 'dd-meta' },
				nodes.length ? _('%d enabled').format(enabledCnt) : _('No manual nodes yet'));
			const hintText = E('span', { 'class': 'dd-sub-acc-hint' },
				manualNodesExpanded ? _('Collapse') : _('Manage'));
			const bar = E('button', { 'type': 'button', 'class': 'dd-sub-acc-bar' }, [
				E('span', { 'class': 'dd-sub-acc-left' }, [
					chev,
					E('span', { 'class': 'dd-sub-acc-title' }, _('Manual nodes')),
					metaEl
				]),
				hintText
			]);
			const body = E('div', { 'class': 'dd-sub-acc-body' }, [ secNode ]);
			const card = E('div', { 'class': 'dd-subcard dd-sub-acc' + (manualNodesExpanded ? ' is-open' : '') }, [ bar, body ]);
			bar.addEventListener('click', function(ev) {
				ev.preventDefault();
				manualNodesExpanded = card.classList.toggle('is-open');
				hintText.textContent = manualNodesExpanded ? _('Collapse') : _('Manage');
			});
			return card;
		};

		let subsExpanded = false;
		const wrapSubscriptionsAccordion = function(secNode) {
			const subs = uci.sections('dae', 'subscription') || [];
			const enabledCnt = subs.filter(function(x) { return x.enabled !== '0'; }).length;
			const open = subs.length === 0 || subsExpanded;
			const chev = E('span', { 'class': 'dd-sub-acc-chev' }, '▸');
			const fmtMeta = function() {
				if (!subs.length) return _('No subscriptions yet');
				return _('%d enabled').format(enabledCnt);
			};
			const metaEl = E('span', { 'class': 'dd-meta' }, fmtMeta());
			const hintText = E('span', { 'class': 'dd-sub-acc-hint' }, open ? _('Collapse') : _('Manage'));
			const bar = E('button', { 'type': 'button', 'class': 'dd-sub-acc-bar' }, [
				E('span', { 'class': 'dd-sub-acc-left' }, [
					chev,
					E('span', { 'class': 'dd-sub-acc-title' }, _('Subscriptions')),
					metaEl
				]),
				hintText
			]);
			const bodyKids = [ secNode ];
			const refreshTools = buildSubRefreshAction();
			if (refreshTools) bodyKids.push(refreshTools);
			const body = E('div', { 'class': 'dd-sub-acc-body' }, bodyKids);
			const card = E('div', { 'class': 'dd-subcard dd-sub-acc' + (open ? ' is-open' : '') }, [ bar, body ]);
			bar.addEventListener('click', function(ev) {
				ev.preventDefault();
				const nowOpen = card.classList.toggle('is-open');
				subsExpanded = nowOpen;
				metaEl.textContent = fmtMeta();
				hintText.textContent = nowOpen ? _('Collapse') : _('Manage');
			});
			return card;
		};

		const getEffectiveGroups = function() {
			const builtin = { direct: 1, must_direct: 1, block: 1 };
			const seen = {};
			const all = [];
			const auto = [];
			const uciGroups = uci.sections('dae', 'group') || [];
			uciGroups.forEach(function(g) {
				const n = (g.name || '').trim();
				if (n && !seen[n]) {
					seen[n] = true;
					all.push({ name: n, auto: false });
				}
			});
			if (!all.length) {
				seen.proxy = true;
				all.push({ name: 'proxy', auto: true, kind: 'default', note: _('Default group') });
			}
			const r = uci.get('dae', 'routing') || {};
			if (r.ai_split === '1') {
				const ag = (r.ai_group || 'ai_service').trim() || 'ai_service';
				if (!seen[ag] && !builtin[ag]) {
					seen[ag] = true;
					const item = { name: ag, auto: true, kind: 'ai', note: _('AI split · excludes HK') };
					all.push(item);
					auto.push(item);
				}
			}
			if (r.media_split === '1') {
				const mg = (r.media_group || 'streaming').trim() || 'streaming';
				if (!seen[mg] && !builtin[mg]) {
					seen[mg] = true;
					const item = { name: mg, auto: true, kind: 'media', note: _('Streaming split') };
					all.push(item);
					auto.push(item);
				}
			}
			return { all: all, auto: auto };
		};

		const buildAutoGroupsStrip = function(autoGroups) {
			if (!autoGroups || !autoGroups.length) return null;
			const chips = autoGroups.map(function(g) {
				const btn = E('button', { 'type': 'button', 'class': 'cbi-button dd-btn-ghost' }, _('Customize'));
				btn.addEventListener('click', function(ev) {
					ev.preventDefault();
					btn.disabled = true;
					const sid = uci.add('dae', 'group');
					uci.set('dae', sid, 'name', g.name);
					uci.set('dae', sid, 'policy', 'min_moving_avg');
					if (g.kind === 'ai')
						uci.set('dae', sid, 'exclude_filter', [ 'HK|Hong\\s*Kong|香港|港' ]);
					uci.save().then(function() {
						return uci.apply();
					}).then(function() {
						window.location.reload();
					}).catch(function(e) {
						btn.disabled = false;
						flash(_('Save failed: %s').format(e.message || e), 'err', 5000);
					});
				});
				return E('div', { 'class': 'dd-auto-group-chip' }, [
					E('span', { 'class': 'dd-auto-group-name' }, [ g.name ]),
					E('span', { 'class': 'dd-auto-group-note' }, g.note),
					btn
				]);
			});
			return E('div', { 'class': 'dd-auto-groups' }, [
				E('div', { 'class': 'dd-auto-groups-head' }, _('Auto-generated by routing rules (already active in config; click Customize to edit filters):')),
				E('div', { 'class': 'dd-auto-groups-list' }, chips)
			]);
		};

		const buildOverviewCard = function() {
			const subs = uci.sections('dae', 'subscription') || [];
			const enabledSubs = subs.filter(function(x) { return x.enabled !== '0'; }).length;
			const manualNodes = (uci.sections('dae', 'node') || []).filter(function(x) { return x.enabled !== '0'; }).length;
			const effGroups = getEffectiveGroups();
			const r = uci.get('dae', 'routing') || {};
			const packNames = [];
			if (r.ai_split === '1') packNames.push('AI');
			if (r.media_split === '1') packNames.push(_('Media'));
			if (r.steam_direct === '1') packNames.push(_('Direct'));
			if (r.block_quic === '1') packNames.push('QUIC');

			const latVal = E('div', { 'class': 'dd-ov-val' }, _('Tap to test'));
			const latSub = E('div', { 'class': 'dd-ov-sub' }, _('TCP latency'));
			updateSpeedMetric = function(d) {
				if (!d) return;
				const best = d.nodes && d.nodes[0] && d.nodes[0].ok ? d.nodes[0].ms : null;
				latVal.textContent = (d.ok || 0) + ' / ' + (d.total || 0);
				latSub.textContent = best != null ? _('Best %dms').format(best) : _('No reachable nodes');
			};
			if (lastSpeedData) updateSpeedMetric(lastSpeedData);

			const mkItem = function(label, val, sub, onClick) {
				const el = E(onClick ? 'button' : 'div', {
					'type': onClick ? 'button' : null,
					'class': 'dd-ov-item' + (onClick ? ' is-link' : '')
				}, [
					E('div', { 'class': 'dd-ov-label' }, label),
					typeof val === 'string' ? E('div', { 'class': 'dd-ov-val' }, [ val ]) : val,
					typeof sub === 'string' ? E('div', { 'class': 'dd-ov-sub' }, [ sub ]) : sub
				]);
				if (onClick) {
					el.addEventListener('click', function(ev) {
						ev.preventDefault();
						onClick();
					});
				}
				return el;
			};

			const manual = configMode && configMode.mode === 'manual' ? configMode : null;
			const nodeCount = manual ? manual.nodes : manualNodes;
			const subSub = nodeCount > 0
				? _('+%d manual').format(nodeCount)
				: manual ? 'config.dae' : (enabledSubs > 0 ? _('Protected') : _('Add below'));

			const grid = E('div', { 'class': 'dd-ov-grid' }, [
				mkItem(_('Subscriptions'), String(manual ? manual.subs : enabledSubs), subSub, function() {
					const acc = panels.nodes.querySelector('.dd-sub-acc');
					if (acc && !acc.classList.contains('is-open')) {
						const b = acc.querySelector('.dd-sub-acc-bar');
						if (b) b.click();
					}
				}),
				mkItem(_('Strategy Groups'), String(manual ? manual.groups : effGroups.all.length), manual ? 'config.dae' : effGroups.all.map(function(g) { return g.name; }).join(' · '), function() {
					switchTab('groups');
				}),
				mkItem(_('Routing'), manual ? String(manual.rules) : String(packNames.length) + ' / 4', manual ? _('Routing Rules') : packNames.length ? packNames.join(' · ') : _('Base rules'), function() {
					switchTab('routing');
				}),
				mkItem(_('Latency'), latVal, latSub, function() {
					speedCtl.run();
				})
			]);

			return E('div', { 'class': 'dd-subcard dd-ov-card' }, [
				E('div', { 'class': 'dd-subcard-head' }, [
					E('h4', { 'class': 'dd-card-title' }, _('Overview'))
				]),
				grid
			]);
		};

		/* Notice and counts at the top of the nodes tab; safe to call any time. */
		let topNodes = [];
		const refreshOverview = function() {
			topNodes.forEach(function(n) { if (n.parentNode) n.parentNode.removeChild(n); });
			const manual = configMode && configMode.mode === 'manual';
			topNodes = [ manual ? importBanner || renderManualNotice(configMode) : null, buildOverviewCard() ].filter(Boolean);
			const first = panels.nodes.firstChild;
			topNodes.forEach(function(n) { panels.nodes.insertBefore(n, first); });
		};

		/* Place the 7 rendered LuCI .cbi-section nodes into our 4 form panels
		   while keeping them inside mapNode so m.save() commits all tabs together. */
		let remounting = false;
		const mountFormSections = function(liveMap) {
			if (!liveMap || remounting) return;
			const secs = Array.prototype.slice.call(liveMap.querySelectorAll(':scope > .cbi-section'));
			if (secs.length < 7) return;
			remounting = true;
			try {
				[ 'nodes', 'groups', 'routing', 'system' ].forEach(function(k) {
					while (panels[k].firstChild) panels[k].removeChild(panels[k].firstChild);
				});

				refreshOverview();
				panels.nodes.appendChild(speedCtl.node);
				panels.nodes.appendChild(wrapSubscriptionsAccordion(secs[0]));
				panels.nodes.appendChild(wrapManualNodes(secs[1]));
				enhanceGroupFilters(secs[2]);
				const groupCard = wrapSubCard(_('Strategy Groups'), secs[2]);
				const autoStrip = buildAutoGroupsStrip(getEffectiveGroups().auto);
				if (autoStrip) groupCard.appendChild(autoStrip);
				panels.groups.appendChild(groupCard);
				enhanceScenarioCards(secs[3]);
				panels.routing.appendChild(wrapSubCard(_('Routing Rules'), secs[3]));
				panels.system.appendChild(wrapSubCard(_('DNS'), secs[4]));
				panels.system.appendChild(wrapSubCard(_('Network interfaces'), secs[5]));
				panels.system.appendChild(wrapSubCard(_('Logging'), secs[6]));

				/* Keep form panels inside liveMap so LuCI form.Map still owns the DOM. */
				if (!panels.nodes.parentNode || panels.nodes.parentNode !== liveMap) {
					liveMap.appendChild(panels.nodes);
					liveMap.appendChild(panels.groups);
					liveMap.appendChild(panels.routing);
					liveMap.appendChild(panels.system);
				}
				refreshBadges();
				switchTab(activeTab);
			} finally {
				remounting = false;
			}
		};

		function doSave(opts, btns) {
			btns.forEach(function(b) { b.disabled = true; });
			flash(_('Saving…'));
			let genArgs;
			return backend.confirmDaeGenerate()
				.then(function(args) {
					if (!args) throw new Error('cancelled');
					genArgs = args;
					if (!uci.get('dae', 'routing')) uci.add('dae', 'routing', 'routing');
					if (!uci.get('dae', 'dns'))     uci.add('dae', 'dns', 'dns');
					if (!uci.get('dae', 'config'))  uci.add('dae', 'dae', 'config');
					return m.save(null, true);
				})
				.then(function() {
					autofillTags('subscription', 'subscription');
					autofillTags('node', 'node');
				})
				.then(function() { return uci.save(); })
				.then(function() {
					return uci.changes().then(function(ch) {
						return (ch && Object.keys(ch).length) ? uci.apply() : null;
					});
				})
				.then(function() { return fs.exec(GEN, genArgs); })
				.then(function(res) {
					if (res && res.code !== 0) {
						const err = (res.stderr || res.stdout || ('exit ' + res.code)).trim().split('\n')[0];
						flash(_('Apply failed: %s').format(err), 'err', 9000);
						throw new Error('gen-failed');
					}
					configMode = { mode: 'form' };
					refreshOverview();
					editorCtl.loadConfig(true);
					if (!opts.start) {
						flash(opts.okMsg || _('Saved'), 'ok');
						return;
					}
					flash(_('Starting…'));
					return fs.exec('/sbin/uci', ['set', 'dae.config.enabled=1'])
						.then(function() { return fs.exec('/sbin/uci', ['commit', 'dae']); })
						.then(function() { return fs.exec(backend.BACKENDS.dae.initd, ['enable']); })
						.then(function() { return fs.exec(backend.BACKENDS.dae.initd, ['start']); })
						.then(function(r2) {
							if (r2 && r2.code !== 0)
								flash(_('Start failed: %s').format(r2.stderr || r2.stdout || ('exit ' + r2.code)), 'err', 9000);
							else {
								isDaeRunning = true;
								fs.exec('/usr/share/luci-app-daede/proxy-check.sh', ['flush-dns']).catch(function() {});
								flash(_('Saved · started'), 'ok');
								renderSaveActions(true);
							}
						});
				})
				.catch(function(e) {
					if (e && e.message === 'gen-failed') return;
					if (e && e.message === 'cancelled') {
						flash(_('Cancelled, nothing changed'));
						return;
					}
					if (e && e.name === 'CBIValidationError') {
						flash(_('Please fix the highlighted fields.'), 'err', 6000);
						return;
					}
					flash(_('Save failed: %s').format(e.message || e), 'err', 9000);
				})
				.finally(function() {
					const liveMap = workspace.querySelector('.cbi-map');
					if (liveMap && liveMap.querySelector(':scope > .cbi-section'))
						mountFormSections(liveMap);
					else
						refreshBadges();
					btns.forEach(function(b) { b.disabled = false; });
					window.setTimeout(function() { ui.changes.init(); }, 1800);
				});
		}

		let primarySaveFn = function() {};
		renderSaveActions = function(runningNow) {
			while (actionsWrap.firstChild) actionsWrap.removeChild(actionsWrap.firstChild);
			let btns;
			if (runningNow) {
				const apply = E('button', { 'class': 'cbi-button cbi-button-positive', 'type': 'button', 'title': '⌘S / Ctrl+S' }, _('Save and Apply'));
				btns = [ apply ];
				primarySaveFn = function() { doSave({ okMsg: _('Saved · applied') }, btns); };
				apply.addEventListener('click', function(ev) { ev.preventDefault(); primarySaveFn(); });
				actionsWrap.appendChild(apply);
			} else {
				const saveStart = E('button', { 'class': 'cbi-button cbi-button-positive', 'type': 'button', 'title': '⌘S / Ctrl+S' }, _('Save and Start'));
				const saveOnly = E('button', { 'class': 'cbi-button dd-btn-ghost', 'type': 'button', 'title': '⌘S / Ctrl+S' }, _('Save only'));
				btns = [ saveOnly, saveStart ];
				primarySaveFn = function() { doSave({ okMsg: _('Saved') }, btns); };
				saveOnly.addEventListener('click', function(ev) { ev.preventDefault(); primarySaveFn(); });
				saveStart.addEventListener('click', function(ev) { ev.preventDefault(); doSave({ start: true }, btns); });
				actionsWrap.appendChild(saveStart);
				actionsWrap.appendChild(saveOnly);
			}
			actionsWrap.appendChild(status);
		};
		renderSaveActions(isDaeRunning);

		const workspace = E('div', { 'class': 'dd-card dd-settings-card dd-workspace' }, [
			tabBar,
			mapNode,
			panels.editor,
			actionsWrap
		]);

		mountFormSections(mapNode);

		/* Re-mount into the active tab whenever LuCI form.Map re-renders (e.g.
		   TypedSection Add/Remove on Strategy Groups or GridSection modal save). */
		let wsObs = null;
		if (typeof MutationObserver !== 'undefined') {
			wsObs = new MutationObserver(function() {
				if (remounting) return;
				const liveMap = workspace.querySelector('.cbi-map');
				if (liveMap && liveMap.querySelector(':scope > .cbi-section'))
					mountFormSections(liveMap);
			});
			wsObs.observe(workspace, { childList: true, subtree: true });
		}

		const onKeyDown = function(ev) {
			if ((ev.metaKey || ev.ctrlKey) && String(ev.key || '').toLowerCase() === 's') {
				ev.preventDefault();
				if (activeTab === 'editor') editorCtl.save();
				else primarySaveFn();
			}
		};
		document.addEventListener('keydown', onKeyDown);
		workspace._ddCleanup = function() {
			if (wsObs) wsObs.disconnect();
			document.removeEventListener('keydown', onKeyDown);
		};

		return workspace;
	});
}

return baseclass.extend({

	renderDaeWorkspace: renderDaeWorkspace

});
