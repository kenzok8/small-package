'use strict';
'require baseclass';
'require uci';

return baseclass.extend({
	title: 'IconHub',
	manifest: { version: 0, icons: {}, names: {} },
	enabled: true,
	observerInstalled: false,
	scanTimer: null,
	isMutating: false,

	load: function () {
		var self = this;
		if (window.__iconhubThemeHookInstalled) return Promise.resolve(null);
		return Promise.all([
			L.resolveDefault(uci.load('iconhub'), null),
			fetch('/luci-static/iconhub/usericons/manifest.json?_t=' + Date.now(), {
				cache: 'no-store',
				credentials: 'same-origin'
			}).then(function (r) {
				return r.ok ? r.json() : null;
			}).catch(function () {
				return null;
			})
		]).then(function (res) {
			var hookVal = uci.get('iconhub', 'main', 'luci_status_hook');
			self.enabled = (hookVal !== '0');
			if (res[1] && typeof res[1] === 'object') {
				self.manifest = {
					version: res[1].version || 0,
					icons: res[1].icons || {},
					names: res[1].names || {}
				};
			}
			return null;
		});
	},

	normMac: function (raw) {
		var s = String(raw || '').replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
		return s.length === 12 ? s : '';
	},

	decorateTable: function (tableId) {
		var table = document.getElementById(tableId);
		if (!table) return;
		var rows = table.querySelectorAll('tr.tr:not(.table-titles)');
		for (var i = 0; i < rows.length; i++) {
			var row = rows[i];
			var text = row.textContent || '';
			var m = text.match(/\b([0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}\b/);
			if (!m) continue;
			var mac = this.normMac(m[0]);
			if (!mac) continue;

			var iconEntry = this.manifest.icons ? this.manifest.icons[mac] : null;
			var aliasName = this.manifest.names ? this.manifest.names[mac] : '';
			if (!iconEntry && !aliasName) continue;

			var targetCell = (tableId === 'wifi_assoclist_table')
				? row.querySelector('td:nth-child(3)')
				: row.querySelector('td:first-child');
			if (!targetCell) continue;

			var badge = targetCell.querySelector('.iconhub-status-badge');
			if (!badge) {
				badge = document.createElement('span');
				badge.className = 'iconhub-status-badge';
				badge.style.cssText = 'display:inline-flex;align-items:center;gap:6px;margin-right:6px;vertical-align:middle;';
				targetCell.insertBefore(badge, targetCell.firstChild);
			}

			var sig = (iconEntry ? (iconEntry.file + ':' + iconEntry.v) : '') + '|' + (aliasName || '');
			if (badge.getAttribute('data-ih-sig') === sig) continue;
			badge.setAttribute('data-ih-sig', sig);

			while (badge.firstChild) badge.removeChild(badge.firstChild);

			if (iconEntry && iconEntry.file) {
				var img = document.createElement('img');
				img.src = '/luci-static/iconhub/usericons/' + iconEntry.file + '?v=' + (iconEntry.v || 1);
				img.alt = '';
				img.style.cssText = 'width:22px;height:22px;border-radius:6px;object-fit:contain;background:#f3f3f5;border:1px solid rgba(148,163,184,0.35);vertical-align:middle;';
				badge.appendChild(img);
			}

			if (aliasName) {
				var lbl = document.createElement('span');
				lbl.textContent = aliasName;
				lbl.style.cssText = 'font-weight:600;padding:1px 6px;border-radius:4px;background:rgba(2,132,199,0.12);color:#0284c7;font-size:12px;';
				badge.appendChild(lbl);
			}
		}
	},

	scheduleDecorate: function () {
		if (!this.enabled || window.__iconhubThemeHookInstalled) return;
		var self = this;
		if (this.scanTimer) return;
		this.scanTimer = setTimeout(function () {
			self.scanTimer = null;
			self.isMutating = true;
			try {
				self.decorateTable('status_leases');
				self.decorateTable('status_leases6');
				self.decorateTable('wifi_assoclist_table');
			} finally {
				self.isMutating = false;
			}
		}, 120);
	},

	render: function () {
		if (!this.enabled || window.__iconhubThemeHookInstalled) return null;
		var self = this;
		if (!this.observerInstalled && typeof MutationObserver === 'function' && document.body) {
			this.observerInstalled = true;
			var observer = new MutationObserver(function () {
				if (self.isMutating) return;
				self.scheduleDecorate();
			});
			observer.observe(document.body, { childList: true, subtree: true });
		}
		this.scheduleDecorate();
		return null;
	}
});
