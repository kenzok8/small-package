'use strict';
'require view';
'require dom';
'require poll';
'require rpc';
'require ui';

var callGetTopology = rpc.declare({
	object: 'luci.fakemesh',
	method: 'get_topology_view',
	expect: { }
});

// LuCI parses scalar string content as HTML; put topology text in child arrays.
function formatSpeed(bytesPerSec, capped) {
	var prefix = (capped === true || capped === 1) ? '≥ ' : '';
	var b = parseFloat(bytesPerSec) || 0;
	if (b >= 1073741824)
		return prefix + (b / 1073741824).toFixed(2) + ' GiB/s';
	if (b >= 1048576)
		return prefix + (b / 1048576).toFixed(2) + ' MiB/s';
	if (b >= 1024)
		return prefix + (b / 1024).toFixed(1) + ' KiB/s';
	return prefix + b.toFixed(0) + ' B/s';
}

function formatBytes(bytes) {
	var b = parseFloat(bytes) || 0;
	if (b >= 1073741824)
		return (b / 1073741824).toFixed(2) + ' GiB';
	if (b >= 1048576)
		return (b / 1048576).toFixed(1) + ' MiB';
	if (b >= 1024)
		return (b / 1024).toFixed(1) + ' KiB';
	return b.toFixed(0) + ' B';
}

function formatBitrate(mbps) {
	var v = parseFloat(mbps);
	if (!isFinite(v) || v <= 0)
		return '-';
	return (Math.round(v * 10) / 10) + ' Mbps';
}

function signalClass(signal) {
	var sig = parseFloat(signal);
	if (!isFinite(sig) || sig === 0) return '';
	if (sig < -72) return 'fm-sig-poor';
	if (sig < -62) return 'fm-sig-fair';
	return 'fm-sig-good';
}

function parseRgbColor(color) {
	var m = typeof color === 'string' && color.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)/);
	if (!m) return null;
	var alpha = m[4] !== undefined ? parseFloat(m[4]) : 1;
	if (alpha === 0) return null;
	return [parseInt(m[1], 10), parseInt(m[2], 10), parseInt(m[3], 10)];
}

function isDarkTheme() {
	if (typeof document === 'undefined') return false;
	if (document.documentElement && document.documentElement.getAttribute('data-darkmode') === 'true')
		return true;
	if (typeof window === 'undefined' || typeof window.getComputedStyle !== 'function')
		return false;
	var candidates = [document.body, document.documentElement];
	for (var i = 0; i < candidates.length; i++) {
		if (!candidates[i]) continue;
		var rgb = parseRgbColor(window.getComputedStyle(candidates[i]).backgroundColor);
		if (rgb)
			return (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) < 128;
	}
	return false;
}

function formatUptime(sec) {
	sec = parseInt(sec, 10) || 0;
	var d = Math.floor(sec / 86400);
	var h = Math.floor((sec % 86400) / 3600);
	var m = Math.floor((sec % 3600) / 60);
	var s = sec % 60;
	if (d > 0) return String.prototype.format ? '%dd %dh %dm'.format(d, h, m) : (d + 'd ' + h + 'h ' + m + 'm');
	if (h > 0) return String.prototype.format ? '%dh %dm %ds'.format(h, m, s) : (h + 'h ' + m + 'm ' + s + 's');
	return String.prototype.format ? '%dm %ds'.format(m, s) : (m + 'm ' + s + 's');
}

function formatLastActive(sec) {
	sec = parseInt(sec, 10);
	if (isNaN(sec) || sec < 0)
		return '-';

	var tr = (typeof _ === 'function') ? _ : function(s) { return s; };

	if (sec <= 5)
		return tr('Just now');

	if (sec < 60) {
		var str = tr('%d seconds ago');
		return str.format ? str.format(sec) : str.replace('%d', sec);
	}

	var m = Math.floor(sec / 60);
	var s = sec % 60;
	if (m < 60) {
		if (s > 0) {
			var str = tr('%dm %ds ago');
			return str.format ? str.format(m, s) : str.replace('%d', m).replace('%d', s);
		}
		var str = tr('%d minutes ago');
		return str.format ? str.format(m) : str.replace('%d', m);
	}

	var h = Math.floor(sec / 3600);
	m = Math.floor((sec % 3600) / 60);
	if (h < 24) {
		if (m > 0) {
			var str = tr('%dh %dm ago');
			return str.format ? str.format(h, m) : str.replace('%d', h).replace('%d', m);
		}
		var str = tr('%d hours ago');
		return str.format ? str.format(h) : str.replace('%d', h);
	}

	var d = Math.floor(sec / 86400);
	h = Math.floor((sec % 86400) / 3600);
	if (h > 0) {
		var str = tr('%dd %dh ago');
		return str.format ? str.format(d, h) : str.replace('%d', d).replace('%d', h);
	}
	var str = tr('%d days ago');
	return str.format ? str.format(d) : str.replace('%d', d);
}

// Fixed templates are the only topology content intentionally parsed as HTML.
function getIconSvg(type) {
	switch (type) {
		case 'phone':
			return '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2"><rect x="5" y="2" width="14" height="20" rx="2" ry="2"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>';
		case 'tablet':
			return '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2"><rect x="4" y="2" width="16" height="20" rx="2" ry="2"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>';
		case 'laptop':
			return '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="3" width="20" height="14" rx="2" ry="2"/><line x1="2" y1="20" x2="22" y2="20"/></svg>';
		case 'pc':
			return '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>';
		case 'tv':
			return '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="7" width="20" height="15" rx="2" ry="2"/><polyline points="17 2 12 7 7 2"/></svg>';
		case 'iot':
			return '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/><circle cx="12" cy="12" r="4"/></svg>';
		case 'ap':
			return '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/></svg>';
		case 'router':
			return '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="14" width="20" height="8" rx="2"/><path d="M6 18h.01M10 18h.01"/><path d="M6 14V5M18 14V5M12 14V3"/></svg>';
		case 'cloud':
			return '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 10h-1.26A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z"/></svg>';
		case 'vpn':
			return '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>';
		case 'wifi':
			return '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 12.55a11 11 0 0 1 14.08 0"/><path d="M1.42 9a16 16 0 0 1 21.16 0"/><path d="M8.53 16.11a6 6 0 0 1 6.95 0"/><line x1="12" y1="20" x2="12.01" y2="20"/></svg>';
		case 'ethernet':
			return '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="7" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="17" cy="12" r="1.5"/></svg>';
		default:
			return '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z"/><circle cx="12" cy="12" r="2.5"/><path d="M7.5 16.5h9"/></svg>';
	}
}

function nodeRole(node) {
	if (node.role_known === false)
		return { label: _('Mesh Node'), style: 'standalone', icon: 'ap' };
	switch (node.role || (node.id === 'ac' ? 'controller' : 'agent')) {
	case 'standalone': return { label: _('Standalone'), style: 'standalone', icon: 'router' };
	case 'controller': return { label: _('Controller (AC)'), style: 'controller', icon: 'router' };
	case 'wap': return { label: _('Wired AP'), style: 'wired', icon: 'ethernet' };
	default: return { label: _('Agent Node'), style: 'agent', icon: 'ap' };
	}
}

function isGateway(node) {
	return node.role === 'standalone' || node.role === 'controller' || (!node.role && node.id === 'ac');
}

function validSnapshot(data) {
	return data && Array.isArray(data.nodes) && data.nodes.length > 0 && Array.isArray(data.clients);
}

function topologyState(data) {
	var nodes = data.nodes || [];
	var local = nodes.find(function(n) { return n.id === data.current_node_id; });
	var controller = nodes.find(function(n) { return n.id === 'ac'; });
	var disabled = data.enabled === false || (local && local.role === 'standalone');
	var limited = !disabled && local && !isGateway(local) && (!controller || controller.online === false);
	var single = nodes.length === 1 || limited;
	return { local: local, disabled: disabled, limited: limited, single: single };
}

function linkOf(node) {
	return node.uplink || node.upstream || node.backhaul || {};
}

function wanLabel(node) {
	var link = linkOf(node);
	var address = link.wan_ip || node.parent_ip;
	if (!address && !link.proto && link.online !== true) return '';
	var protocol = link.proto === 'pppoe' ? 'PPPoE' : (link.proto || '').toUpperCase();
	var label = 'WAN' + (protocol ? ' · ' + protocol : '');
	if (link.online === false) return label + ' · ' + _('Offline');
	return label + (address ? ' · ' + address : (link.online ? ' · ' + _('Online') : ''));
}

function canManage(node, local) {
	return !local && node.online !== false && /^\d{1,3}(?:\.\d{1,3}){3}$/.test(node.ip);
}

function activateOnKey(ev) {
	if (ev.key === 'Enter' || ev.key === ' ') {
		ev.preventDefault();
		ev.currentTarget.click();
	}
}

// Keep keyed cards and unchanged subtrees mounted during polling.
function syncChildren(target, source) {
	var keyed = new Map();
	Array.from(target.children).forEach(function(child) {
		var key = child.getAttribute('data-fm-key');
		if (key) keyed.set(key, child);
	});
	var cursor = target.firstChild;
	Array.from(source.childNodes).forEach(function(next) {
		var key = next.nodeType === 1 && next.getAttribute('data-fm-key');
		var current = key ? keyed.get(key) : cursor;
		if (!key && current && current.nodeType === 1 && current.hasAttribute('data-fm-key')) current = null;
		if (!current) {
			target.insertBefore(next, cursor);
			return;
		}
		if (current !== cursor) target.insertBefore(current, cursor);
		if (current.nodeType !== next.nodeType || current.nodeName !== next.nodeName) {
			target.replaceChild(next, current);
			current = next;
		} else if (!current.isEqualNode(next)) {
			if (current.nodeType === 1) {
				Array.from(current.attributes).forEach(function(attr) {
					if (!next.hasAttribute(attr.name)) current.removeAttribute(attr.name);
				});
				Array.from(next.attributes).forEach(function(attr) {
					if (current.getAttribute(attr.name) !== attr.value) current.setAttribute(attr.name, attr.value);
				});
				syncChildren(current, next);
			} else {
				current.nodeValue = next.nodeValue;
			}
		}
		cursor = current.nextSibling;
	});
	while (cursor) {
		var following = cursor.nextSibling;
		target.removeChild(cursor);
		cursor = following;
	}
}

return view.extend({
	data: null,
	filterBand: 'all',
	searchQuery: '',
	viewMode: 'minimap',
	selectedNodeId: 'ac',
	formatLastActive: formatLastActive,
	formatBytes: formatBytes,
	formatBitrate: formatBitrate,

	load: function() {
		return callGetTopology().catch(function() { return null; });
	},

	syncTheme: function(root) {
		if (typeof document === 'undefined') return;
		var dark = isDarkTheme();
		if (root && root.classList)
			root.classList.toggle('fm-dark', dark);
		document.querySelectorAll('.fm-view, .fm-detail-modal').forEach(function(el) {
			el.classList.toggle('fm-dark', dark);
		});
	},

	renderSummaryBar: function(data) {
		if (!validSnapshot(data)) return E([]);
		var state = topologyState(data);
		var summary = data.summary || {};
		var online = data.nodes.filter(function(n) { return n.online !== false; }).length;
		var role = state.local ? nodeRole(state.local).label : data.current_role ? nodeRole({ role: data.current_role }).label : '';
		var title = state.disabled ? _('FakeMesh is disabled') : (data.mesh_id || _('FakeMesh'));
		var note = state.disabled ? _('Showing only this device and its clients.') :
			state.limited ? _('Controller unavailable. Showing only this device and its clients.') :
			!state.local && data.current_node_id ? _('This device is not listed by the controller yet.') :
			state.single ? _('No other mesh nodes detected.') : '';
		var warning = state.limited || (!state.local && data.current_node_id && !state.disabled);
		var links = [];
		if (summary.wireless_nodes) links.push(summary.wireless_nodes + ' ' + _('Wireless Mesh'));
		if (summary.wired_nodes) links.push(summary.wired_nodes + ' ' + _('Wired'));
		if (summary.max_hops > 1) links.push(summary.max_hops + ' ' + _('Cascade Hops'));

		function metaItems(items) {
			return items.map(function(text) {
				return E('span', { 'class': 'fm-meta-item' }, [text]);
			});
		}

		function stat(label, value, extra, extraClass) {
			var sub = E([]);
			if (Array.isArray(extra) && extra.length)
				sub = E('div', { 'class': 'fm-stat-sub fm-meta-list' + (extraClass ? ' ' + extraClass : '') }, metaItems(extra));
			else if (typeof extra === 'string' && extra)
				sub = E('small', { 'class': 'fm-stat-sub' + (extraClass ? ' ' + extraClass : '') }, [extra]);
			return E('div', { 'class': 'fm-stat-box' }, [
				E('div', { 'class': 'fm-stat-title' }, [label]),
				E('div', { 'class': 'fm-stat-val' }, value),
				sub
			]);
		}

		var bands = [];
		[['wifi_6g', '6G'], ['wifi_5g', '5G'], ['wifi_2g', '2.4G'], ['wired', _('Wired')], ['vpn', 'VPN']].forEach(function(item) {
			if (summary[item[0]]) bands.push(item[1] + ' × ' + summary[item[0]]);
		});
		var networkSub = note ?
			E('div', { 'class': 'fm-stat-sub fm-network-note' }, [note]) :
			(links.length ? E('div', { 'class': 'fm-stat-sub fm-meta-list' }, metaItems(links)) : E([]));
		var stats = [
			E('div', { 'class': 'fm-network' + (warning ? ' fm-warning' : '') }, [
				E('div', { 'class': 'fm-network-title' }, [
					E('strong', {}, [title]),
					state.disabled ? E('a', { 'href': L.url('admin', 'mesh', 'fakemesh') }, [_('FakeMesh Settings') + ' →']) :
						(role ? E('span', { 'class': 'fm-stat-sub' }, [_('This Device') + ' · ' + role]) : E([]))
				]),
				networkSub
			])
		];
		if (!state.single)
			stats.push(stat(_('Mesh Nodes'), [online + ' / ' + data.nodes.length, E('small', {}, [_('Online')])],
				online < data.nodes.length ? (data.nodes.length - online) + ' ' + _('Offline') : '',
				online < data.nodes.length ? 'fm-stat-warn' : ''));
		stats.push(stat(state.disabled || state.limited ? _('Local Clients') : _('Total Clients'), [String(data.clients.length)], bands));
		if (!state.limited && (summary.total_rx_speed != null || summary.total_tx_speed != null))
			stats.push(stat(_('Total rate (2 s average)'), [
				E('span', { 'class': 'fm-down' }, ['↓ ' + formatSpeed(summary.total_rx_speed, summary.total_rx_speed_capped)]),
				E('span', { 'class': 'fm-up' }, ['↑ ' + formatSpeed(summary.total_tx_speed, summary.total_tx_speed_capped)])
			]));
		return E('div', { 'class': 'fm-summary-bar' }, stats);
	},

	renderToolbar: function() {
		var self = this;

		function buttons(items, prop) {
			return items.map(function(item) {
				return E('button', {
					'type': 'button',
					'class': 'fm-toggle',
					'data-fm-val': item.id,
					'aria-pressed': String(self[prop] === item.id),
					'click': function(ev) {
						self[prop] = item.id;
						var button = ev.currentTarget;
						button.parentElement.querySelectorAll('button').forEach(function(b) {
							b.setAttribute('aria-pressed', String(button === b));
						});
						self.updateCanvas();
					}
				}, [item.label]);
			});
		}

		var viewButtons = buttons([
			{ id: 'minimap', label: _('Minimap View') },
			{ id: 'expanded', label: _('Expanded View') }
		], 'viewMode');

		var clearBtn = E('button', {
			'type': 'button',
			'class': 'fm-search-clear',
			'aria-label': _('Clear search'),
			'title': _('Clear search'),
			'hidden': !self.searchQuery,
			'click': function() {
				searchInput.value = '';
				self.searchQuery = '';
				clearBtn.hidden = true;
				window.clearTimeout(self.searchTimer);
				self.updateCanvas();
				searchInput.focus();
			}
		}, ['×']);

		var searchInput = E('input', {
			'type': 'search',
			'aria-label': _('Search by Hostname, IP, MAC...'),
			'class': 'cbi-input-text fm-search-input',
			'placeholder': _('Search by Hostname, IP, MAC...'),
			'value': self.searchQuery,
			'keydown': function(ev) {
				if (ev.key === 'Escape' && ev.target.value) {
					ev.preventDefault();
					clearBtn.click();
				}
			},
			'input': function(ev) {
				self.searchQuery = ev.target.value.toLowerCase().trim();
				clearBtn.hidden = !ev.target.value;
				window.clearTimeout(self.searchTimer);
				self.searchTimer = window.setTimeout(function() { self.updateCanvas(); }, 150);
			}
		});

		var searchBox = E('div', { 'class': 'fm-search-wrap' }, [searchInput, clearBtn]);

		var bandButtons = buttons([
			{ id: 'all', label: _('All Clients') },
			{ id: '6g', label: '6G' },
			{ id: '5g', label: '5G' },
			{ id: '2g', label: '2.4G' },
			{ id: 'wired', label: _('Wired') },
			{ id: 'vpn', label: _('VPN') }
		], 'filterBand');

		return E('div', { 'class': 'fm-toolbar' }, [
			E('div', { 'class': 'fm-toggles fm-views' }, viewButtons),
			searchBox,
			E('div', { 'class': 'fm-toggles fm-filters' }, bandButtons)
		]);
	},

	closeDetailModal: function() {
		this.detailModal = null;
		if (typeof document !== 'undefined' && this._boundEscape)
			document.removeEventListener('keydown', this._boundEscape);
		ui.hideModal();
	},

	closeDetailModalOnBackdrop: function(ev) {
		if (ev.target === ev.currentTarget && ev.currentTarget.firstElementChild.classList.contains('fm-detail-modal'))
			this.closeDetailModal();
	},

	closeDetailModalOnEscape: function(ev) {
		if (ev.key === 'Escape' && document.body.classList.contains('modal-overlay-active')) {
			var overlay = document.getElementById('modal_overlay');
			if (overlay && overlay.firstElementChild && overlay.firstElementChild.classList.contains('fm-detail-modal'))
				this.closeDetailModal();
		}
	},

	refreshStatusText: function() {
		if (!this.lastSuccessfulRefresh) return _('Topology refresh failed.');
		var message = _('Last successful refresh') + ': ' + new Date(this.lastSuccessfulRefresh).toLocaleTimeString();
		if (this.refreshFailed) message = _('Refresh failed; showing the last successful snapshot.') + ' ' + message;
		return message;
	},

	renderRefreshStatus: function() {
		return E('div', { 'data-fm-refresh-status': '', 'class': this.refreshFailed ? 'text-warning' : 'text-muted', 'aria-live': 'polite' }, [this.refreshStatusText()]);
	},

	updateRefreshStatus: function() {
		var self = this;
		document.querySelectorAll('[data-fm-refresh-status]').forEach(function(element) {
			element.replaceWith(self.renderRefreshStatus());
		});
	},

	showDetailModal: function(title, content, detail, extraAction) {
		var self = this;
		if (!this._boundBackdrop) {
			this._boundBackdrop = function(ev) { self.closeDetailModalOnBackdrop(ev); };
		}
		if (!this._boundEscape) {
			this._boundEscape = function(ev) { self.closeDetailModalOnEscape(ev); };
		}
		var rightItems = [];
		if (extraAction) rightItems.push(extraAction);
		rightItems.push(E('button', { 'type': 'button', 'class': 'btn cbi-button cbi-button-action', 'click': function() {
			self.closeDetailModal();
		} }, _('Close')));
		var children = [
			content,
			E('div', { 'class': 'fm-modal-footer' }, [
				this.renderRefreshStatus(),
				E('div', { 'class': 'right fm-modal-actions' }, rightItems)
			])
		];
		var previous = this.detailModal;
		var modal;
		var hasDom = typeof document !== 'undefined' && document.body && document.body.classList;
		if (previous && previous.type === detail.type && previous.id === detail.id &&
			previous.element && previous.element.classList && previous.element.classList.contains('fm-detail-modal') &&
			hasDom && document.body.classList.contains('modal-overlay-active')) {
			modal = previous.element;
			syncChildren(modal, E('div', {}, [E('h4', {}, [title])].concat(children)));
		} else {
			modal = ui.showModal([title], children, 'fm-detail-modal');
			if (modal && modal.parentNode && modal.parentNode.addEventListener)
				modal.parentNode.addEventListener('click', this._boundBackdrop);
			if (hasDom)
				document.addEventListener('keydown', this._boundEscape);
		}
		if (modal && modal.classList && hasDom)
			modal.classList.toggle('fm-dark', isDarkTheme());
		this.detailModal = { type: detail.type, id: detail.id, title: title, element: modal };
	},

	refreshDetailModal: function() {
		var detail = this.detailModal;
		if (!detail) return;
		if (!document.body.classList.contains('modal-overlay-active') || !detail.element.classList.contains('fm-detail-modal')) {
			this.detailModal = null;
			if (this._boundEscape)
				document.removeEventListener('keydown', this._boundEscape);
			return;
		}
		var item = detail.type === 'node' ? this.findNode(detail.id) : this.findClient(detail.id);
		if (!item) {
			this.showDetailModal(detail.title, E('div', { 'class': 'alert-message warning' }, _('This device is no longer present in the latest topology.')), detail);
		} else if (detail.type === 'node') {
			this.showNodeModal(item);
		} else {
			this.showClientModal(item, this.findNode(item.node_id));
		}
	},

	showNodeModal: function(node) {
		var local = this.data && node.id === this.data.current_node_id;
		var rows = [];
		function row(label, value, mono) {
			var cell = mono ? E('span', { 'class': 'fm-mono' }, [value]) : value;
			rows.push(E('tr', {}, [ E('td', { 'class': 'fm-modal-key' }, [label]), E('td', {}, [cell]) ]));
		}
		row(_('Hostname'), node.hostname || '-');
		row(_('Role & Status'), this.renderRole(node));
		if (node.online !== false) {
			if (isGateway(node)) {
				var wan = wanLabel(node);
				if (wan) row(_('Upstream'), wan);
			} else {
				var upstream = this.formatUpstream(node);
				if (upstream) row(_('Upstream Node'), upstream);
				var link = linkOf(node);
				row(_('Backhaul Link'), this.renderUplinkBadge(link));
				if (link.type === 'wireless' && (link.rx_bitrate > 0 || link.tx_bitrate > 0))
					row(_('PHY Rate'), 'RX: ' + formatBitrate(link.rx_bitrate) + ' / TX: ' + formatBitrate(link.tx_bitrate));
			}
		}
		row(_('IP Address'), node.ip || '-', true);
		row(_('MAC Address'), node.mac || '-', true);
		if (node.model) row(_('Hardware Model'), node.model);
		if (node.online !== false && node.uptime != null) row(_('Uptime'), formatUptime(node.uptime));
		if (node.mesh_bssid) row(_('Mesh BSSID'), node.mesh_bssid, true);
		var body = E('div', { 'class': 'fm-modal-body' }, [
			E('table', { 'class': 'table' }, rows)
		]);
		this.showDetailModal(_('Node Details') + ': ' + (node.hostname || node.ip || nodeRole(node).label), body,
			{ type: 'node', id: node.id }, canManage(node, local) ? this.renderManageLink(node) : null);
	},

	showClientModal: function(client, node) {
		var ipContent = [];
		if (client.ips && client.ips.length > 0) {
			client.ips.forEach(function(ip, idx) {
				ipContent.push(E('span', { 'class': 'fm-ip-badge' },
					[ip + (idx === 0 && client.ips.length > 1 ? ' (' + _('Primary') + ')' : '')]));
			});
		} else {
			ipContent = [ E('span', { 'class': 'fm-ip-badge' }, [client.ip || '-']) ];
		}

		var nodeLabel = '-';
		if (node) {
			if (node.hostname && node.ip && node.hostname !== node.ip)
				nodeLabel = node.hostname + ' (' + node.ip + ')';
			else
				nodeLabel = node.hostname || node.ip || '-';
		}

		var accessText;
		if (client.access_type === 'wireless') {
			accessText = (client.band || 'Wi-Fi') + (client.ssid ? ' (' + client.ssid + ')' : '');
		} else if (client.access_type === 'vpn') {
			accessText = 'VPN (' + (client.ifname || 'remote') + ')';
		} else {
			var wiredParts = [_('Wired')];
			if (client.port || client.ifname) wiredParts.push(client.port || client.ifname);
			if (client.port_speed) wiredParts.push(client.port_speed);
			accessText = wiredParts.join(' · ');
		}

		var mainRows = [
			E('tr', {}, [ E('td', { 'class': 'fm-modal-key' }, [_('Device Name')]), E('td', {}, [client.hostname || _('Unknown')]) ]),
			E('tr', {}, [ E('td', { 'class': 'fm-modal-key' }, [_('IPv4 Addresses')]), E('td', {}, [E('div', { 'class': 'fm-modal-badges' }, ipContent)]) ])
		];

		if (client.ip6 && client.ip6.length > 0) {
			var ip6Rows = client.ip6.map(function(ip6) {
				return E('span', { 'class': 'fm-ip6-badge' }, [ip6]);
			});
			mainRows.push(E('tr', {}, [ E('td', { 'class': 'fm-modal-key' }, [_('IPv6 Addresses')]), E('td', {}, [E('div', { 'class': 'fm-modal-badges' }, ip6Rows)]) ]));
		}

		mainRows.push(E('tr', {}, [ E('td', { 'class': 'fm-modal-key' }, [_('MAC Address')]), E('td', {}, [E('span', { 'class': 'fm-ip-badge' }, [client.mac || '-'])]) ]));
		mainRows.push(E('tr', {}, [ E('td', { 'class': 'fm-modal-key' }, [_('Connected Node')]), E('td', {}, [nodeLabel]) ]));
		mainRows.push(E('tr', {}, [ E('td', { 'class': 'fm-modal-key' }, [_('Access Mode')]), E('td', {}, [accessText]) ]));

		if (client.access_type === 'wireless' && client.signal) {
			mainRows.push(E('tr', {}, [ E('td', { 'class': 'fm-modal-key' }, [_('Wi-Fi Signal')]), E('td', {}, [E('span', { 'class': 'fm-client-sig ' + signalClass(client.signal) }, [client.signal + ' dBm'])]) ]));
		}
		if (client.idle_time !== undefined && client.idle_time !== null) {
			mainRows.push(E('tr', {}, [ E('td', { 'class': 'fm-modal-key' }, [_('Last Active')]), E('td', {}, [formatLastActive(client.idle_time)]) ]));
		}

		var speedCell = client.rx_speed == null && client.tx_speed == null ? ['—'] : [
			E('span', { 'class': 'fm-down' }, ['↓ ' + formatSpeed(client.rx_speed, client.rx_speed_capped)]),
			'  ',
			E('span', { 'class': 'fm-up' }, ['↑ ' + formatSpeed(client.tx_speed, client.tx_speed_capped)])
		];
		var trafficCell = client.rx_bytes == null && client.tx_bytes == null ? ['—'] : [
			E('span', { 'class': 'fm-down' }, ['↓ ' + formatBytes(client.rx_bytes)]),
			'  ',
			E('span', { 'class': 'fm-up' }, ['↑ ' + formatBytes(client.tx_bytes)])
		];

		var body = E('div', { 'class': 'fm-modal-body' }, [
			E('table', { 'class': 'table' }, mainRows),
			E('table', { 'class': 'table fm-modal-metrics' }, [
				client.rate_rx > 0 || client.rate_tx > 0 ? E('tr', {}, [ E('td', { 'class': 'fm-modal-key' }, [_('PHY Rate')]), E('td', {}, ['RX: ' + formatBitrate(client.rate_rx) + ' / TX: ' + formatBitrate(client.rate_tx)]) ]) : E([]),
				E('tr', {}, [ E('td', { 'class': 'fm-modal-key' }, [_('Average speed (2 s)')]), E('td', {}, speedCell) ]),
				E('tr', {}, [ E('td', { 'class': 'fm-modal-key' }, [_('Total Traffic')]), E('td', {}, trafficCell) ])
			])
		]);
		this.showDetailModal(_('Client Details') + ': ' + (client.hostname || client.mac), body, { type: 'client', id: client.mac });
	},

	findNode: function(id) {
		return ((this.data || {}).nodes || []).find(function(node) { return node.id === id; });
	},

	formatUpstream: function(node) {
		if (isGateway(node)) return wanLabel(node);
		var parent = this.findNode(node.parent_id);
		if (node.online === false || (parent && parent.online === false) || linkOf(node).type === 'unknown') return '';
		var hostname = (parent && parent.hostname) || node.parent_hostname || '';
		var ip = node.parent_ip || (parent && parent.ip);
		return hostname && ip && ip !== hostname ? hostname + ' (' + ip + ')' : hostname || ip || '';
	},

	renderManageLink: function(node) {
		return E('a', { 'class': 'fm-action', 'href': 'http://' + node.ip + '/', 'target': '_blank',
			'rel': 'noopener noreferrer' }, [_('Open Web Admin') + ' ↗']);
	},

	renderRole: function(node) {
		var role = nodeRole(node);
		var offline = node.online === false;
		var local = this.data && node.id === this.data.current_node_id;
		return E('div', { 'class': 'fm-node-role' }, [
			E('span', { 'class': 'badge badge-' + role.style }, [role.label]),
			local ? E('span', { 'class': 'badge badge-local' }, [_('This Device')]) : E([]),
			!offline && node.hop_count > 0 ? E('span', { 'class': 'fm-hop' }, [_('Hop %d').format(node.hop_count)]) : E([]),
			E('span', { 'class': 'fm-status ' + (offline ? 'offline' : 'online') }, [offline ? _('Offline') : _('Online')])
		]);
	},

	findClient: function(mac) {
		return ((this.data || {}).clients || []).find(function(client) { return client.mac === mac; });
	},

	matchesClient: function(client) {
		var band = ({ '2g': '2.4G', '5g': '5G', '6g': '6G' })[this.filterBand];
		if (band && (client.access_type !== 'wireless' || client.band !== band)) return false;
		if ((this.filterBand === 'wired' || this.filterBand === 'vpn') && client.access_type !== this.filterBand) return false;
		var query = this.searchQuery;
		return !query || [client.hostname, client.mac, client.ip, client.ssid, client.port, client.ifname].concat(client.ips || [], client.ip6 || []).some(function(value) {
			return value && value.toLowerCase().indexOf(query) !== -1;
		});
	},

	renderClientCard: function(client) {
		var self = this;
		var badgeClass = 'badge-wired';
		var badgeText = client.port || _('LAN');
		if (client.access_type === 'wireless') {
			badgeClass = ({ '6G': 'badge-6g', '5G': 'badge-5g', '2.4G': 'badge-2g' })[client.band] || 'badge-secondary';
			badgeText = client.band || 'Wi-Fi';
		} else if (client.access_type === 'vpn') {
			badgeClass = 'badge-vpn';
			badgeText = client.ifname ? ('VPN: ' + client.ifname) : 'VPN';
		}

		var ipsList = (client.ips && client.ips.length > 0) ? client.ips : (client.ip ? [client.ip] : []);
		var ipBadges = ipsList.map(function(ip) {
			return E('span', { 'class': 'fm-ip-badge' }, [ip]);
		});

		var ip6Badges = [];
		if (client.ip6 && client.ip6.length > 0) {
			client.ip6.forEach(function(ip6) {
				ip6Badges.push(E('span', { 'class': 'fm-ip6-badge', 'title': ip6 }, [ip6]));
			});
		}

		var hasHostname = !!(client.hostname && client.hostname !== client.mac);
		var subMeta = [];
		if (hasHostname && client.mac)
			subMeta.push(E('span', { 'class': 'fm-client-mac' }, [client.mac]));
		if (client.access_type === 'wireless' && client.signal) {
			subMeta.push(E('span', { 'class': 'fm-client-sig ' + signalClass(client.signal) }, [client.signal + ' dBm']));
		} else if (client.access_type === 'wired' && client.port_speed) {
			subMeta.push(E('span', { 'class': 'fm-client-port-speed' }, [client.port_speed]));
		}
		if (client.rx_speed > 0 || client.tx_speed > 0) {
			subMeta.push(E('span', { 'class': 'fm-client-speed' }, [
				E('span', { 'class': 'fm-down' }, ['↓ ' + formatSpeed(client.rx_speed, client.rx_speed_capped)]),
				' ',
				E('span', { 'class': 'fm-up' }, ['↑ ' + formatSpeed(client.tx_speed, client.tx_speed_capped)])
			]));
		} else if (client.idle_time !== undefined && client.idle_time !== null) {
			subMeta.push(E('span', { 'class': 'fm-client-idle text-muted', 'title': _('Last Active') }, [formatLastActive(client.idle_time)]));
		}

		var card = E('div', {
			'class': 'fm-client-card',
			'data-fm-key': 'client:' + client.mac,
			'role': 'button', 'tabindex': '0', 'keydown': activateOnKey,
			'click': function(ev) {
				ev.stopPropagation();
				var latest = self.findClient(client.mac);
				if (latest) self.showClientModal(latest, self.findNode(latest.node_id));
			}
		}, [
			E('div', { 'class': 'fm-client-icon' }, getIconSvg(client.icon || 'device')),
			E('div', { 'class': 'fm-client-info' }, [
				E('div', { 'class': 'fm-client-top' }, [
					E('div', { 'class': 'fm-client-name' + (hasHostname ? '' : ' fm-mono'), 'title': client.hostname || client.mac }, [client.hostname || client.mac]),
					E('span', { 'class': 'badge ' + badgeClass }, [badgeText])
				]),
				ipBadges.length > 0 ? E('div', { 'class': 'fm-client-ip-row' }, ipBadges) : E([]),
				ip6Badges.length > 0 ? E('div', { 'class': 'fm-client-ip6-row' }, [
					E('span', { 'class': 'ip6-prefix' }, 'IPv6:'),
					E('div', { 'class': 'fm-ip6-list' }, ip6Badges)
				]) : E([]),
				subMeta.length > 0 ? E('div', { 'class': 'fm-client-sub' }, subMeta) : E([])
			])
		]);

		return card;
	},

	renderUplinkBadge: function(uplink) {
		if (!uplink || uplink.type === 'root') return E([]);
		if (uplink.type !== 'wired' && uplink.type !== 'wireless')
			return E('div', { 'class': 'fm-uplink-badge' }, _('Unknown link'));

		if (uplink.type === 'wireless') {
			var sig = uplink.signal || 0;
			var sigClass = sig ? 'link-good' : '';
			if (sig < -72) sigClass = 'link-poor';
			else if (sig < -62) sigClass = 'link-fair';
			var parts = [E('strong', {}, [uplink.band ? uplink.band + ' Mesh' : _('Wireless Mesh')])];
			if (sig) parts.push(E('span', { 'class': 'fm-uplink-part' }, ['· ' + sig + ' dBm']));
			if (uplink.rx_bitrate > 0) parts.push(E('span', { 'class': 'fm-uplink-part' }, ['· ' + formatBitrate(uplink.rx_bitrate)]));

			return E('div', { 'class': 'fm-uplink-badge ' + sigClass }, [
				E('span', { 'class': 'fm-uplink-icon' }, getIconSvg('wifi')),
				E('span', { 'class': 'fm-uplink-text' }, parts)
			]);
		}

		// Wired uplink
		var wiredParts = [E('strong', {}, _('Wired Ethernet'))];
		if (uplink.port) wiredParts.push(E('span', { 'class': 'fm-uplink-part' }, ['· ' + uplink.port]));
		if (uplink.speed || uplink.port_speed) wiredParts.push(E('span', { 'class': 'fm-uplink-part' }, ['· ' + (uplink.speed || uplink.port_speed)]));
		return E('div', { 'class': 'fm-uplink-badge link-wired' }, [
			E('span', { 'class': 'fm-uplink-icon' }, getIconSvg('ethernet')),
			E('span', { 'class': 'fm-uplink-text' }, wiredParts)
		]);
	},

	renderNodeHeader: function(node, mini) {
		var role = nodeRole(node);
		var name = node.hostname || node.ip || role.label;

		return E('div', { 'class': 'fm-node-header' }, [
			E('div', { 'class': (mini ? 'fm-mini-icon' : 'fm-node-icon') + ' icon-' + role.style }, getIconSvg(role.icon)),
			E('div', { 'class': 'fm-node-titles' }, [
				E('div', { 'class': 'fm-node-name', 'title': name }, [name]),
				this.renderRole(node)
			])
		]);
	},

	renderNodeFacts: function(node, single) {
		var self = this;
		var facts = [];
		function fact(label, value, cls) {
			if (!value) return;
			facts.push(E('div', { 'class': 'fm-hero-item' + (cls ? ' ' + cls : '') }, [
				E('div', { 'class': 'fm-hero-label' }, [label]),
				E('div', { 'class': 'fm-hero-val' + (cls === 'fm-mono-val' ? ' fm-mono' : '') }, [value])
			]));
		}
		fact(_('IP Address'), node.ip, 'fm-mono-val');
		fact(_('MAC Address'), node.mac, 'fm-mono-val');
		fact(_('Hardware Model'), node.model);
		if (node.online !== false) {
			if (node.uptime != null) fact(_('Uptime'), formatUptime(node.uptime));
			if (!isGateway(node)) {
				var parent = self.findNode(node.parent_id);
				var upstream = self.formatUpstream(node);
				if (upstream && parent && self.viewMode === 'minimap') {
					upstream = E('button', {
						'type': 'button', 'class': 'fm-action', 'title': _('Click to inspect upstream node'),
						'click': function() {
							var latest = self.findNode(node.id);
							if (latest && self.findNode(latest.parent_id)) {
								self.selectedNodeId = latest.parent_id;
								self.updateCanvas();
							}
						}
					}, [upstream + ' ↑']);
				}
				fact(_('Upstream Node'), upstream);
				if (single || self.viewMode === 'minimap')
					fact(_('Backhaul Link'), self.renderUplinkBadge(linkOf(node)), 'fm-hero-wide');
			}
			fact(_('Mesh BSSID'), node.mesh_bssid, 'fm-mono-val');
		}
		return E('div', { 'class': 'fm-focused-hero' }, facts);
	},

	renderNodeCard: function(node, nodeClients, single) {
		var self = this;
		var local = node.id === self.data.current_node_id;
		var matches = nodeClients.filter(function(c) { return self.matchesClient(c); });
		var offline = node.online === false;
		var wan = single && !offline && isGateway(node) && wanLabel(node);
		var title = E('div', { 'class': 'fm-focused-title-bar' + (single ? ' fm-minimap-node selected' : '') }, [
			E('div', { 'class': 'fm-device-path' }, [
				wan ? E('div', { 'class': 'fm-wan' }, [
					E('span', { 'class': 'fm-wan-icon' }, getIconSvg('cloud')), wan
				]) : E([]),
				self.renderNodeHeader(node, false)
			]),
			E('div', { 'class': 'fm-focused-actions' }, [
				E('button', {
					'type': 'button', 'class': 'fm-action',
					'click': function() { self.showNodeModal(self.findNode(node.id) || node); }
				}, [_('Node Details')]),
				canManage(node, local) ? self.renderManageLink(node) : E([]),
				!single && self.viewMode === 'minimap' ? E('button', {
					'type': 'button', 'class': 'fm-action fm-map-jump',
					'click': function() {
						var chip = document.querySelector('.fm-chip.selected');
						if (chip) {
							chip.focus({ preventScroll: true });
							chip.scrollIntoView({ block: 'center' });
						}
					}
				}, [_('View on map') + ' ↑']) : E([])
			])
		]);
		var count = (matches.length === nodeClients.length ? '' : matches.length + ' / ') + nodeClients.length;
		var empty = offline ? _('Node offline. Client information is unavailable.') :
			nodeClients.length ? _('No matching devices') : _('No terminal devices currently connected to this node.');
		return E('div', {
			'class': 'fm-node-card' + (offline ? ' fm-offline' : '') + (local ? ' local-node' : ''),
			'data-fm-key': (single ? 'node:' : 'details:') + node.id
		}, [
			title,
			self.renderNodeFacts(node, single),
			offline ? E([]) : E('div', { 'class': 'fm-focused-terminals-hdr' }, [
				E('strong', {}, [_('Connected Devices on this Node')]), E('span', {}, [count])
			]),
			!offline && matches.length ? E('div', { 'class': 'fm-focused-clients-grid', 'data-fm-key': 'clients' },
				matches.map(function(c) { return self.renderClientCard(c); })) :
				E('div', { 'class': 'fm-clients-empty' }, [empty])
		]);
	},

	renderNodeBranch: function(node, depth, clientsByNode) {
		var self = this;
		var isRoot = depth === 0;
		var nodeClients = clientsByNode[node.id] || [];
		var children = node.children || [];

		var uplinkElem = !isRoot ? E('div', { 'class': 'fm-uplink-connector-wrap' }, [
			E('div', { 'class': 'fm-connector-line' }),
			node.online === false ? E([]) : self.renderUplinkBadge(linkOf(node)),
			E('div', { 'class': 'fm-connector-line' })
		]) : E([]);

		var nodeCard = self.renderNodeCard(node, nodeClients, false);

		var childrenElem = E([]);
		if (children.length > 0) {
			var childrenGrid = E('div', { 'class': 'fm-children-grid' });
			children.forEach(function(child) {
				childrenGrid.appendChild(self.renderNodeBranch(child, depth + 1, clientsByNode));
			});

			childrenElem = E('div', { 'class': 'fm-cascade-container' }, [
				E('div', { 'class': 'fm-cascade-header' }, [
					E('strong', {}, [_('Hop %d').format(depth + 1)]),
					E('span', {}, [children.length + ' ' + _('Sub-nodes')])
				]),
				childrenGrid
			]);
		}

		return E('div', { 'class': 'fm-node-branch depth-' + depth, 'data-fm-key': 'node:' + node.id }, [
			uplinkElem,
			nodeCard,
			children.length > 0 ? E('div', { 'class': 'fm-connector-line' }) : E([]),
			childrenElem
		]);
	},

	renderMinimapNodeChip: function(node, nodeClients) {
		var self = this;
		var selected = node.id === self.selectedNodeId;
		var offline = node.online === false;
		var filtered = self.filterBand !== 'all' || self.searchQuery;
		var count = nodeClients.length;
		var visible = filtered ? nodeClients.filter(function(c) { return self.matchesClient(c); }).length : count;
		var classes = 'fm-minimap-node fm-chip' + (selected ? ' selected' : '') + (offline ? ' fm-offline' : '');
		return E('div', {
			'class': classes, 'role': 'button', 'tabindex': '0', 'aria-pressed': String(selected),
			'keydown': activateOnKey,
			'click': function() {
				self.selectedNodeId = node.id;
				self.updateCanvas();
				var panel = document.querySelector('.fm-topology-minimap-view > .fm-node-card');
				if (panel && panel.getBoundingClientRect().top > window.innerHeight * 0.65)
					panel.scrollIntoView({ block: 'start' });
			}
		}, [
			self.renderNodeHeader(node, true),
			E('div', { 'class': 'fm-mini-footer' }, [
				E('span', { 'class': 'fm-address' }, [node.ip || node.mac || '—']),
				offline ? E([]) : E('span', { 'class': filtered && visible ? 'fm-match' : '' },
					[(filtered ? visible + ' / ' : '') + count + ' ' + _('Devices')])
			])
		]);
	},

	renderMinimapBranch: function(node, clientsByNode) {
		var self = this;
		var nodeClients = clientsByNode[node.id] || [];
		var children = node.children || [];
		var nodeChip = self.renderMinimapNodeChip(node, nodeClients);

		var childrenElem = E([]);
		if (children.length) {
			var columns = children.map(function(child) {
				return E('div', {
					'class': 'fm-tree-fork-col' + (child.online === false ? ' fm-disconnected' : ''),
					'data-fm-key': 'branch:' + child.id
				}, [
					child.online === false ? E([]) : self.renderUplinkBadge(linkOf(child)),
					self.renderMinimapBranch(child, clientsByNode)
				]);
			});
			childrenElem = E('div', { 'class': 'fm-tree-children-fork' }, columns);
		}

		return E('div', { 'class': 'fm-tree-node-wrapper' + (!children.length ? ' fm-leaf' : ''), 'data-fm-key': 'node:' + node.id }, [
			nodeChip,
			childrenElem
		]);
	},

	resolveSelectedNode: function(data) {
		var self = this;
		var nodes = data.nodes || [];
		var selectedNode = nodes.find(function(n) { return n.id === self.selectedNodeId; });
		if (!selectedNode && nodes.length > 0) {
			selectedNode = nodes.find(function(n) { return n.id === data.current_node_id; }) || nodes[0];
			self.selectedNodeId = selectedNode.id;
		}
		return selectedNode;
	},

	buildNodeTree: function(nodes) {
		var nodeMap = Object.create(null);
		var root = null;
		nodes.forEach(function(n) {
			nodeMap[n.id] = n;
			n.children = [];
			if (n.role === 'controller' || (!n.role && n.id === 'ac')) root = n;
		});
		if (!root && nodes.length > 0) root = nodes[0];
		var parents = Object.create(null);
		nodes.forEach(function(n) {
			if (n !== root) parents[n.id] = nodeMap[n.parent_id] || root;
		});
		nodes.forEach(function(n) {
			if (n === root) return;
			var visited = Object.create(null);
			var current = n;
			while (current && current !== root) {
				if (visited[current.id]) {
					parents[n.id] = root;
					break;
				}
				visited[current.id] = true;
				current = parents[current.id];
			}
		});
		nodes.forEach(function(n) {
			if (parents[n.id]) parents[n.id].children.push(n);
		});
		return root;
	},

	updateCanvas: function() {
		var canvas = document.getElementById('fm-topology-canvas');
		if (!canvas || !this.data) return;
		if (this.viewMode !== 'expanded') this.resolveSelectedNode(this.data);
		var state = topologyState(this.data);
		this.updateControls(canvas.parentNode, state);
		var signature = JSON.stringify([this.data.enabled, this.data.current_role, this.data.mesh_id, this.data.current_node_id, this.data.summary, this.data.nodes, this.data.clients,
			this.filterBand, this.searchQuery, this.viewMode, this.selectedNodeId], function(key, value) {
			return key === 'children' ? undefined : value;
		});
		if (canvas === this.canvasElement && signature === this.canvasSignature) return;
		var summaryEl = document.getElementById('fm-topology-summary');
		if (summaryEl) syncChildren(summaryEl, E('div', {}, [this.renderSummaryBar(this.data)]));
		syncChildren(canvas, E('div', {}, [this.renderTree(this.data)]));
		this.canvasElement = canvas;
		this.canvasSignature = signature;
	},

	updateControls: function(container, state) {
		var self = this;
		container.querySelector('.fm-toolbar').hidden = !validSnapshot(this.data);
		container.querySelector('.fm-views').hidden = !!state.single;
		container.querySelectorAll('.fm-views button[data-fm-val]').forEach(function(b) {
			b.setAttribute('aria-pressed', String(b.getAttribute('data-fm-val') === self.viewMode));
		});
		container.querySelectorAll('.fm-filters button[data-fm-val]').forEach(function(b) {
			b.setAttribute('aria-pressed', String(b.getAttribute('data-fm-val') === self.filterBand));
		});
		var clearBtn = container.querySelector('.fm-search-clear');
		if (clearBtn) clearBtn.hidden = !this.searchQuery;
	},

	renderTree: function(data) {
		if (!validSnapshot(data))
			return E('div', { 'class': 'fm-clients-empty' }, [_('Retrying automatically…')]);

		var state = topologyState(data);
		var clientsByNode = Object.create(null);
		data.clients.forEach(function(c) {
			var nid = c.node_id || data.current_node_id || 'ac';
			if (!clientsByNode[nid]) clientsByNode[nid] = [];
			clientsByNode[nid].push(c);
		});

		// A lone local device needs no second copy of itself or fictitious hop.
		if (state.single) {
			var only = state.local || data.nodes[0];
			this.selectedNodeId = only.id;
			return this.renderNodeCard(only, clientsByNode[only.id] || [], true);
		}

		var root = this.buildNodeTree(data.nodes);
		var wan = isGateway(root) && root.online !== false && wanLabel(root);
		var wanBox = wan ? E('div', { 'class': 'fm-wan-box' }, [
			E('span', { 'class': 'fm-wan-icon' }, getIconSvg('cloud')),
			E('span', {}, [wan])
		]) : E([]);

		if (this.viewMode === 'expanded')
			return E('div', { 'class': 'fm-topology-tree', 'data-fm-key': 'expanded' }, [
				wanBox, this.renderNodeBranch(root, 0, clientsByNode)
			]);

		var selected = this.resolveSelectedNode(data);
		var leaves = data.nodes.filter(function(n) { return !n.children.length; }).length;
		var layout = leaves <= 2 ? 'fm-pair' : leaves === 3 ? 'fm-trio' : 'fm-list';
		return E('div', { 'class': 'fm-topology-minimap-view' + (leaves > 3 ? ' fm-split' : ''), 'data-fm-key': 'minimap' }, [
			E('div', { 'class': 'fm-minimap-container ' + layout }, [
				E('div', { 'class': 'fm-minimap-hint' }, [_('Select a node to view its clients.')]),
				E('div', { 'class': 'fm-diagram' }, [
					wanBox, this.renderMinimapBranch(root, clientsByNode)
				])
			]),
			this.renderNodeCard(selected, clientsByNode[selected.id] || [], false)
		]);
	},

	injectStyles: function() {
		if (document.getElementById('fakemesh-topology-styles')) return;
		var style = E('style', { 'id': 'fakemesh-topology-styles' }, `
			.fm-view, .fm-detail-modal {
				--fm-card: var(--bg-high, var(--background-color-high, var(--card-bg, #fff)));
				--fm-tint: var(--bg-medium, var(--background-color-medium, #f5f7fa));
				--fm-text: var(--text-high, var(--text-color-high, var(--text-color, #1e293b)));
				--fm-muted: var(--text-medium, var(--text-color-medium, #64748b));
				--fm-line: var(--border-color, var(--border-color-medium, #d9e1eb));
				--fm-conn: #94a3b8;
				--fm-blue: #0369a1;
				--fm-accent: #0284c7;
				--fm-down: #047857;
				--fm-up: #0369a1;
				--fm-warn: #b45309;
				--fm-poor: #b91c1c;
				color: var(--fm-text);
				overflow-wrap: anywhere;
				font-size: 14px;
				line-height: 1.45;
			}
			:root[data-darkmode="true"] :is(.fm-view, .fm-detail-modal),
			:is(.fm-view, .fm-detail-modal).fm-dark {
				--fm-card: var(--bg-high, var(--background-color-high, #252526));
				--fm-tint: var(--bg-medium, var(--background-color-medium, #2d2d30));
				--fm-text: var(--text-high, var(--text-color-high, #e2e8f0));
				--fm-muted: var(--text-medium, var(--text-color-medium, #94a3b8));
				--fm-line: var(--border-color, var(--border-color-medium, #3e3e42));
				--fm-conn: #64748b;
				--fm-blue: #38bdf8;
				--fm-accent: #0284c7;
				--fm-down: #34d399;
				--fm-up: #60a5fa;
				--fm-warn: #fbbf24;
				--fm-poor: #f87171;
			}
			.fm-view *, .fm-detail-modal * { box-sizing: border-box; min-width: 0; }
			.fm-view [hidden] { display: none !important; }
			.fm-view :focus-visible, .fm-detail-modal :focus-visible { outline: 2px solid var(--fm-accent); outline-offset: 2px; }
			.fm-view svg, .fm-detail-modal svg { display: block; }
			.fm-page-header, .fm-toolbar, .fm-focused-title-bar, .fm-focused-actions, .fm-network-title,
			.fm-stat-val, .fm-node-role, .fm-mini-footer, .fm-focused-terminals-hdr, .fm-cascade-header {
				display: flex; align-items: center; flex-wrap: wrap; gap: 6px 10px;
			}
			.fm-page-header, .fm-focused-title-bar, .fm-mini-footer { justify-content: space-between; }
			.fm-view .fm-page-header h2 {
				margin: 0; padding: 0; border: 0; background: none !important; box-shadow: none !important;
				color: var(--fm-text);
			}
			.fm-page-header { margin-bottom: 14px; }
			[data-fm-refresh-status] { color: var(--fm-muted); font-size: 12px; }
			[data-fm-refresh-status].text-warning, .fm-warning .fm-network-note, .fm-stat-sub.fm-stat-warn { color: var(--fm-warn); font-weight: 500; }
			.fm-summary-bar, .fm-node-card, .fm-minimap-container {
				background: var(--fm-card); border: 1px solid var(--fm-line); border-radius: 12px;
			}
			.fm-summary-bar {
				display: flex; align-items: stretch; flex-wrap: wrap;
				font-variant-numeric: tabular-nums; overflow: hidden; margin-bottom: 16px;
			}
			.fm-network, .fm-stat-box { padding: 13px 18px; display: flex; flex-direction: column; gap: 4px; }
			.fm-network { flex: 2 1 220px; justify-content: center; background: var(--fm-tint); border-inline-start: 4px solid var(--fm-accent); }
			.fm-network.fm-warning { border-color: #eab308; }
			.fm-network-title strong { font-size: 17px; }
			.fm-stat-box { flex: 1 1 134px; justify-content: flex-start; border-inline-start: 1px solid var(--fm-line); }
			.fm-stat-box:last-child { flex-basis: 186px; }
			.fm-stat-title, .fm-stat-sub, .fm-hero-label, .fm-minimap-hint { font-size: 12px; color: var(--fm-muted); text-wrap: pretty; }
			.fm-meta-list { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 10px; }
			.fm-meta-item { white-space: nowrap; }
			.fm-stat-val { font-size: 17px; font-weight: 600; }
			.fm-stat-val small { font-weight: 400; font-size: 12px; }
			.fm-stat-val .fm-down, .fm-stat-val .fm-up { font-size: 14px; }
			.fm-down { color: var(--fm-down); }
			.fm-up { color: var(--fm-up); }
			.fm-toolbar { margin-bottom: 14px; gap: 10px; }
			.fm-toggles {
				display: flex; flex-wrap: wrap; align-items: center; gap: 3px;
				background: var(--fm-tint); border: 1px solid var(--fm-line); padding: 3px; border-radius: 8px;
			}
			.fm-view .fm-toggle, .fm-view .fm-action, .fm-detail-modal .fm-action, .fm-network a {
				font: inherit; font-size: 13px; cursor: pointer; text-decoration: none;
				background: none !important; border: 0 !important; box-shadow: none !important;
				margin: 0; padding: 0; color: var(--fm-blue); text-transform: none;
			}
			.fm-view .fm-toggle {
				flex: auto; color: var(--fm-text); padding: 5px 11px;
				border-radius: 6px; min-height: 30px; white-space: nowrap;
			}
			.fm-view .fm-toggle:hover { background: var(--fm-card) !important; }
			.fm-view .fm-toggle[aria-pressed=true] {
				background: var(--fm-accent) !important; color: #fff !important; font-weight: 600;
			}
			.fm-view .fm-action:hover, .fm-detail-modal .fm-action:hover, .fm-network a:hover { text-decoration: underline; }
			.fm-search-wrap { flex: 1 1 175px; position: relative; display: flex; align-items: center; min-width: 0; }
			.fm-view input.fm-search-input {
				width: 100%; min-width: 0; max-width: 100%; height: 38px;
				background: var(--fm-card) !important; color: var(--fm-text) !important;
				padding: 0 32px 0 12px; margin: 0;
				border: 1px solid var(--fm-line) !important; border-radius: 8px; font-size: 13px;
				box-shadow: none !important;
			}
			.fm-view input.fm-search-input::placeholder { color: var(--fm-muted); opacity: 0.85; }
			.fm-view input.fm-search-input::-webkit-search-cancel-button { display: none; }
			.fm-view .fm-search-clear {
				position: absolute; inset-inline-end: 6px; width: 24px; height: 24px;
				display: grid; place-items: center; border-radius: 50%; cursor: pointer;
				background: transparent !important; border: 0 !important; box-shadow: none !important;
				color: var(--fm-muted); font-size: 16px; line-height: 1; padding: 0; margin: 0;
			}
			.fm-view .fm-search-clear:hover { background: var(--fm-tint) !important; color: var(--fm-text); }
			.fm-view .badge, .fm-detail-modal .badge, .fm-match {
				display: inline-flex; align-items: center; font-weight: 500; font-size: 11px;
				padding: 2px 7px; line-height: 1.5; border-radius: 5px; border: 0;
				max-width: 100%; white-space: normal; text-transform: none; box-shadow: none;
			}
			:is(.fm-view,.fm-detail-modal) :is(.badge-6g,.badge-agent,.icon-agent) { background: #dcfce7; color: #166534; }
			:is(.fm-view,.fm-detail-modal) :is(.badge-5g,.badge-controller,.icon-controller,.fm-match) { background: #e0f2fe; color: #075985; }
			.fm-view .badge-2g { background: #fef3c7; color: #92400e; }
			:is(.fm-view,.fm-detail-modal) :is(.badge-wired,.icon-wired) { background: #ede9fe; color: #5b21b6; }
			:is(.fm-view,.fm-detail-modal) :is(.badge-standalone,.icon-standalone,.badge-secondary) { background: #e2e8f0; color: #334155; }
			.fm-view .badge-vpn { background: #fce7f3; color: #9d174d; }
			:is(.fm-view,.fm-detail-modal) .badge-local { background: #ccfbf1; color: #115e59; }
			:is(:root[data-darkmode="true"] .fm-view, :root[data-darkmode="true"] .fm-detail-modal, .fm-view.fm-dark, .fm-detail-modal.fm-dark) :is(.badge-6g,.badge-agent,.icon-agent) { background: rgba(34,197,94,.18); color: #86efac; }
			:is(:root[data-darkmode="true"] .fm-view, :root[data-darkmode="true"] .fm-detail-modal, .fm-view.fm-dark, .fm-detail-modal.fm-dark) :is(.badge-5g,.badge-controller,.icon-controller,.fm-match) { background: rgba(56,189,248,.18); color: #7dd3fc; }
			:is(:root[data-darkmode="true"] .fm-view, .fm-view.fm-dark) .badge-2g { background: rgba(245,158,11,.2); color: #fcd34d; }
			:is(:root[data-darkmode="true"] .fm-view, :root[data-darkmode="true"] .fm-detail-modal, .fm-view.fm-dark, .fm-detail-modal.fm-dark) :is(.badge-wired,.icon-wired) { background: rgba(167,139,250,.2); color: #c4b5fd; }
			:is(:root[data-darkmode="true"] .fm-view, :root[data-darkmode="true"] .fm-detail-modal, .fm-view.fm-dark, .fm-detail-modal.fm-dark) :is(.badge-standalone,.icon-standalone,.badge-secondary) { background: rgba(148,163,184,.18); color: #cbd5e1; }
			:is(:root[data-darkmode="true"] .fm-view, .fm-view.fm-dark) .badge-vpn { background: rgba(244,114,182,.2); color: #f9a8d4; }
			:is(:root[data-darkmode="true"] .fm-view, :root[data-darkmode="true"] .fm-detail-modal, .fm-view.fm-dark, .fm-detail-modal.fm-dark) .badge-local { background: rgba(45,212,191,.18); color: #5eead4; }
			.fm-node-card { padding: 16px; width: 100%; scroll-margin-top: 72px; }
			.fm-node-header { display: flex; align-items: center; gap: 10px; }
			.fm-node-icon, .fm-mini-icon, .fm-client-icon {
				display: grid; place-items: center; flex: none; border-radius: 10px;
				width: 40px; height: 40px;
			}
			.fm-mini-icon, .fm-client-icon { width: 34px; height: 34px; border-radius: 8px; }
			.icon-wired svg { width: 22px; height: 22px; }
			.fm-node-role { gap: 4px 6px; margin-top: 3px; }
			.fm-node-name { font-weight: 600; font-size: 17px; }
			.fm-hop, .fm-status { font-size: 11px; color: var(--fm-muted); }
			.fm-status { display: inline-flex; align-items: center; gap: 4px; }
			.fm-status::before { content: ''; width: 7px; height: 7px; border-radius: 50%; background: #16a34a; }
			.fm-status.offline { color: var(--fm-warn); }
			.fm-status.offline::before { background: #d97706; }
			.fm-offline { border-style: dashed; }
			.fm-focused-hero, .fm-focused-clients-grid, .fm-children-grid {
				display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(min(100%, 320px), 1fr));
			}
			.fm-focused-hero {
				grid-template-columns: repeat(auto-fit, minmax(min(100%, 146px), 1fr));
				margin-top: 14px; padding: 12px 14px; background: var(--fm-tint); border-radius: 8px;
			}
			.fm-hero-item.fm-hero-wide { grid-column: span 2; }
			.fm-hero-val { font-size: 13px; font-weight: 500; margin-top: 3px; }
			.fm-hero-val.fm-mono, .fm-mono { font-family: ui-monospace, monospace; font-size: 12.5px; }
			.fm-hero-val .fm-action { text-align: start; }
			.fm-hero-val .fm-uplink-badge { margin: 0; }
			.fm-focused-terminals-hdr { margin: 18px 0 10px; }
			.fm-focused-terminals-hdr span { color: var(--fm-muted); font-variant-numeric: tabular-nums; }
			.fm-focused-clients-grid { grid-template-columns: repeat(auto-fill, minmax(min(100%, 295px),1fr)); gap: 10px; }
			.fm-clients-empty { text-align: center; padding: 20px; color: var(--fm-muted); }
			.fm-client-card {
				display: flex; align-items: flex-start; gap: 10px; padding: 12px;
				cursor: pointer; background: var(--fm-card); border: 1px solid var(--fm-line);
				border-radius: 9px; font-size: 12px; font-variant-numeric: tabular-nums;
				transition: border-color .15s ease, box-shadow .15s ease;
			}
			.fm-client-card:hover, .fm-chip:hover { border-color: #38bdf8; box-shadow: 0 2px 8px rgba(2,132,199,.14); }
			.fm-client-icon { color: var(--fm-muted); background: var(--fm-tint); }
			.fm-client-info { flex: 1; }
			.fm-client-top, .fm-client-sub { display: flex; align-items: center; justify-content: space-between; gap: 4px 8px; }
			.fm-client-name, .fm-chip .fm-node-name { font-weight: 600; font-size: 14px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
			.fm-client-name.fm-mono { font-size: 13px; }
			.fm-client-top .badge { flex: none; max-width: 52%; }
			.fm-client-sub { flex-wrap: wrap; color: var(--fm-muted); margin-top: 6px; font-size: 11px; }
			.fm-client-speed { display: flex; gap: 4px 8px; flex-wrap: wrap; margin-inline-start: auto; }
			.fm-client-idle { margin-inline-start: auto; }
			.fm-client-mac, .fm-address, .fm-ip-badge, .fm-ip6-badge { font-family: ui-monospace, monospace; }
			.fm-client-ip-row, .fm-client-ip6-row, .fm-ip6-list { display: flex; flex-wrap: wrap; gap: 4px; }
			.fm-client-ip-row, .fm-client-ip6-row { margin-top: 5px; }
			.fm-client-ip6-row { flex-wrap: nowrap; align-items: center; }
			.fm-ip-badge, .fm-ip6-badge {
				display: inline-block; max-width: 100%; background: var(--fm-tint); color: var(--fm-text);
				font-size: 11px; line-height: 1.5; padding: 1px 6px; border-radius: 4px;
			}
			.fm-view .ip6-prefix { flex: none; font-size: 11px; color: var(--fm-muted); }
			.fm-client-card .fm-ip6-badge { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
			.fm-client-sig { font-weight: 500; }
			.fm-sig-good { color: var(--fm-down); }
			.fm-sig-fair { color: var(--fm-warn); }
			.fm-sig-poor { color: var(--fm-poor); }
			.fm-detail-modal { font-variant-numeric: tabular-nums; }
			.fm-detail-modal .fm-modal-body table {
				table-layout: fixed; width: 100%; border-collapse: collapse; margin: 0;
			}
			.fm-detail-modal .fm-modal-body table.fm-modal-metrics {
				margin-top: 10px; border-top: 2px solid var(--fm-line);
			}
			.fm-detail-modal .fm-modal-body tr { border-bottom: 1px solid var(--fm-line); }
			.fm-detail-modal .fm-modal-body tr:last-child { border-bottom: 0; }
			.fm-detail-modal .fm-modal-body td {
				padding: 8px 10px; vertical-align: middle; background: transparent !important;
				color: var(--fm-text) !important; white-space: normal; overflow-wrap: anywhere; border: 0;
			}
			.fm-detail-modal .fm-modal-body td.fm-modal-key {
				width: 34%; max-width: 180px; color: var(--fm-muted) !important; font-weight: 500;
			}
			.fm-detail-modal .fm-modal-body .fm-uplink-badge { margin: 0; }
			.fm-detail-modal .fm-modal-badges { display: flex; flex-wrap: wrap; gap: 4px; }
			.fm-detail-modal .fm-ip-badge, .fm-detail-modal .fm-ip6-badge { font-size: 12px; }
			.fm-detail-modal .fm-modal-footer {
				display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px 14px;
				margin-top: 12px; padding-top: 10px; border-top: 1px solid var(--fm-line);
			}
			.fm-detail-modal .fm-modal-actions {
				display: flex; align-items: center; gap: 12px; margin-inline-start: auto;
			}
			@media screen and (max-width: 600px) {
				.fm-detail-modal .fm-modal-body table { table-layout: auto; }
				.fm-detail-modal .fm-modal-body tr {
					display: flex; flex-wrap: wrap; justify-content: space-between; gap: 2px 10px; padding: 6px 2px;
				}
				.fm-detail-modal .fm-modal-body td,
				.fm-detail-modal .fm-modal-body td.fm-modal-key {
					display: block; width: auto; max-width: 100%; padding: 0;
				}
				.fm-detail-modal .fm-modal-body td.fm-modal-key { font-size: 12px; }
			}

			/* Map and expanded tree share link styling. */
			.fm-view { container: fm-view / inline-size; }
			.fm-minimap-container {
				margin-bottom: 14px; padding: 14px;
				background-image: radial-gradient(var(--fm-line) .7px, transparent .9px);
				background-size: 16px 16px;
			}
			.fm-minimap-hint { margin-bottom: 10px; text-align: center; }
			.fm-wan, .fm-wan-box, .fm-uplink-badge {
				display: inline-flex; align-items: center; gap: 6px; font-size: 12px;
				max-width: 100%; position: relative;
			}
			.fm-uplink-text { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 0 5px; }
			.fm-uplink-part { white-space: nowrap; }
			.fm-device-path { display: flex; align-items: center; }
			.fm-wan { font-weight: 500; }
			.fm-wan::after { content: ''; width: 46px; height: 2px; margin: 0 12px 0 6px; background: var(--fm-conn); }
			.fm-wan-box, .fm-uplink-badge {
				width: fit-content; padding: 4px 10px; border: 1px solid var(--fm-line);
				border-radius: 16px; background: var(--fm-card); margin: 0 auto;
			}
			.fm-wan-box { display: flex; margin-bottom: 14px; }
			.fm-wan-icon svg { width: 18px; height: 18px; }
			.fm-wan-box::after {
				content: ''; position: absolute; left: 50%; height: 14px; top: 100%;
				border-inline-start: 2px solid var(--fm-conn);
			}
			.fm-uplink-icon, .fm-wan-icon { flex: none; }
			.fm-uplink-badge.link-good { background: #ecfdf5; border-color: #a7f3d0; color: #065f46; }
			.fm-uplink-badge.link-fair { background: #fffbeb; border-color: #fde68a; color: #92400e; }
			.fm-uplink-badge.link-poor { background: #fef2f2; border-color: #fecaca; color: #991b1b; }
			.fm-uplink-badge.link-wired { background: #f5f3ff; border-color: #ddd6fe; color: #5b21b6; }
			:is(:root[data-darkmode="true"] .fm-view, :root[data-darkmode="true"] .fm-detail-modal, .fm-view.fm-dark, .fm-detail-modal.fm-dark) .fm-uplink-badge.link-good { background: rgba(16,185,129,.16); border-color: rgba(52,211,153,.4); color: #6ee7b7; }
			:is(:root[data-darkmode="true"] .fm-view, :root[data-darkmode="true"] .fm-detail-modal, .fm-view.fm-dark, .fm-detail-modal.fm-dark) .fm-uplink-badge.link-fair { background: rgba(245,158,11,.16); border-color: rgba(251,191,36,.4); color: #fcd34d; }
			:is(:root[data-darkmode="true"] .fm-view, :root[data-darkmode="true"] .fm-detail-modal, .fm-view.fm-dark, .fm-detail-modal.fm-dark) .fm-uplink-badge.link-poor { background: rgba(239,68,68,.18); border-color: rgba(248,113,113,.45); color: #fca5a5; }
			:is(:root[data-darkmode="true"] .fm-view, :root[data-darkmode="true"] .fm-detail-modal, .fm-view.fm-dark, .fm-detail-modal.fm-dark) .fm-uplink-badge.link-wired { background: rgba(139,92,246,.18); border-color: rgba(167,139,250,.4); color: #c4b5fd; }
			.fm-chip {
				border: 1px solid var(--fm-line); border-radius: 10px; padding: 12px;
				background: var(--fm-card); cursor: pointer; max-width: 100%;
				transition: border-color .15s ease, box-shadow .15s ease;
			}
			.fm-chip.selected { background: #f0f9ff; color: #0c4a6e; border-color: #0284c7; box-shadow: 0 0 0 2px #0284c733; }
			.fm-chip.selected :is(.fm-mini-footer, .fm-status.online, .fm-hop) { color: #475569; }
			:is(:root[data-darkmode="true"] .fm-view, .fm-view.fm-dark) .fm-chip.selected {
				background: rgba(14,165,233,.14); color: #e0f2fe; border-color: #38bdf8; box-shadow: 0 0 0 2px rgba(56,189,248,.25);
			}
			:is(:root[data-darkmode="true"] .fm-view, .fm-view.fm-dark) .fm-chip.selected :is(.fm-mini-footer, .fm-status.online, .fm-hop) { color: #bae6fd; }
			.fm-mini-footer { font-size: 12px; margin-top: 8px; color: var(--fm-muted); }
			.fm-tree-fork-col, .fm-tree-children-fork { position: relative; }
			.fm-tree-fork-col::before, .fm-tree-fork-col::after, .fm-tree-children-fork::before {
				content: ''; position: absolute; border-color: var(--fm-conn); border-style: solid; border-width: 0;
			}
			.fm-diagram .fm-tree-fork-col.fm-disconnected::after { border-style: dashed; }
			.fm-tree-fork-col { padding: 12px 0 0 18px; }
			.fm-tree-fork-col::before { left: 5px; top: 0; bottom: 0; border-left-width: 2px; }
			.fm-tree-fork-col:where(:last-child)::before { bottom: auto; height: 30px; }
			.fm-tree-fork-col::after { left: 5px; width: 13px; top: 29px; border-top-width: 2px; }
			.fm-tree-fork-col > .fm-uplink-badge { margin-bottom: 8px; }
			:where(.fm-tree-fork-col .fm-tree-fork-col) .fm-tree-fork-col { padding-left: 10px; }
			:where(.fm-tree-fork-col .fm-tree-fork-col) .fm-tree-fork-col::after { width: 5px; }

			/* Switch to a horizontal fork only when every leaf has room. */
			@container fm-view (min-width: 610px) {
				.fm-pair { container: fm-fork / inline-size; }
			}
			@container fm-view (min-width: 900px) {
				.fm-trio { container: fm-fork / inline-size; }
				.fm-split { display: grid; grid-template-columns: minmax(340px, 35%) 1fr; gap: 14px; align-items: start; }
				.fm-split .fm-map-jump { display: none; }
			}
			@container fm-fork (min-width: 560px) {
				.fm-diagram .fm-tree-node-wrapper { display: flex; flex-direction: column; align-items: center; }
				.fm-diagram .fm-chip { width: 264px; }
				.fm-diagram .fm-leaf { padding: 0 8px; }
				.fm-diagram .fm-tree-children-fork { display: flex; margin-top: 17px; }
				.fm-diagram .fm-tree-children-fork::before { bottom: 100%; left: 50%; height: 17px; border-left-width: 2px; }
				.fm-diagram .fm-tree-fork-col {
					display: flex; flex-direction: column; align-items: center; padding: 14px 0 0;
				}
				.fm-diagram .fm-tree-fork-col::before {
					left: 0; right: 0; top: 0; height: 0; border-width: 2px 0 0;
				}
				.fm-diagram .fm-tree-fork-col:first-child::before { left: 50%; }
				.fm-diagram .fm-tree-fork-col:where(:last-child)::before { right: 50%; }
				.fm-diagram .fm-tree-fork-col::after {
					left: 50%; top: 0; width: 0; height: 14px; border-width: 0 0 0 2px;
				}
				.fm-diagram .fm-tree-fork-col > .fm-uplink-badge {
					z-index: 1; margin-bottom: 14px; max-width: 280px;
				}
				.fm-diagram .fm-tree-fork-col > .fm-uplink-badge::after {
					content: ''; position: absolute; top: 100%; left: 50%; height: 15px; border-left: 2px solid var(--fm-conn);
				}
				.fm-diagram .fm-disconnected { padding-top: 56px; }
				.fm-diagram .fm-disconnected::after { height: 56px; }
			}
			@container fm-fork (min-width: 680px) {
				.fm-pair .fm-diagram .fm-chip { width: 316px; }
			}
			.fm-cascade-container { margin-top: 8px; border-top: 1px solid var(--fm-line); }
			.fm-cascade-header { color: var(--fm-muted); font-size: 12px; padding-top: 10px; }
			.fm-uplink-connector-wrap { display: flex; flex-direction: column; align-items: center; }
			.fm-connector-line { margin: auto; height: 12px; width: 2px; background: var(--fm-conn); }
			@container fm-view (max-width: 600px) {
				.fm-device-path { flex-direction: column; align-items: flex-start; gap: 14px; }
				.fm-wan { padding-inline-start: 11px; }
				.fm-wan::after { position: absolute; left: 19px; width: 2px; height: 14px; top: 100%; margin: 0; }
				.fm-network { flex-basis: 100%; }
				.fm-stat-box, .fm-stat-box:last-child { flex: 1 1 100px; padding: 10px; border-inline-start: 0; border-top: 1px solid var(--fm-line); }
				.fm-stat-val, .fm-stat-val .fm-up, .fm-stat-val .fm-down { font-size: 13px; }
				.fm-node-card, .fm-minimap-container { padding: 10px; }
				.fm-toggles { width: 100%; }
				.fm-view .fm-toggle { padding: 5px 7px; min-height: 34px; }
				.fm-search-wrap { flex-basis: 100%; }
				.fm-view input.fm-search-input { font-size: 16px; }
				.fm-focused-hero { grid-template-columns: repeat(2, minmax(0,1fr)); padding: 10px; }
				.fm-client-card { padding: 9px; }
			}
		`);
		document.head.appendChild(style);
	},

	pollData: function() {
		var self = this;
		poll.add(function() {
			return callGetTopology().then(function(topo) {
				if (!validSnapshot(topo)) throw new Error('Invalid topology response');
				if (!self.data || self.data.current_node_id !== topo.current_node_id ||
				    self.data.current_role !== topo.current_role || self.data.mesh_id !== topo.mesh_id ||
				    (topo.current_node_id && !self.findNode(topo.current_node_id) && topologyState(topo).local))
					self.selectedNodeId = topo.current_node_id || 'ac';
				self.data = topo;
				self.lastSuccessfulRefresh = Date.now();
				self.refreshFailed = false;
				self.updateCanvas();
				self.refreshDetailModal();
				self.updateRefreshStatus();
			}).catch(function() {
				self.refreshFailed = true;
				self.updateRefreshStatus();
			});
		}, 5);
	},

	render: function(topoData) {
		var self = this;
		this.injectStyles();
		this.data = validSnapshot(topoData) ? topoData : {};
		this.lastSuccessfulRefresh = validSnapshot(topoData) ? Date.now() : null;
		this.refreshFailed = !this.lastSuccessfulRefresh;
		this.selectedNodeId = this.data.current_node_id || 'ac';

		var container = E('div', { 'class': 'cbi-map fm-view' + (isDarkTheme() ? ' fm-dark' : '') }, [
			E('div', { 'class': 'fm-page-header' }, [
				E('h2', {}, _('Network Topology')),
				this.renderRefreshStatus()
			]),
			E('div', { 'id': 'fm-topology-summary' }, [this.renderSummaryBar(this.data)]),
			this.renderToolbar(),
			E('div', { 'id': 'fm-topology-canvas' }, [this.renderTree(this.data)])
		]);
		if (typeof window !== 'undefined' && typeof window.matchMedia === 'function' && !this._themeMedia) {
			try {
				this._themeMedia = window.matchMedia('(prefers-color-scheme: dark)');
				if (this._themeMedia && this._themeMedia.addEventListener) {
					this._themeMedia.addEventListener('change', function() { self.syncTheme(container); });
				}
			} catch (e) {}
		}
		this.updateControls(container, topologyState(this.data));
		this.pollData();
		return container;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
