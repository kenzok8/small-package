// SPDX-License-Identifier: GPL-3.0-only

'use strict';
'require view';
'require view.honk.rpc as honk';

return view.extend({
	handleSave: null,
	handleSaveApply: null,
	handleReset: null,

	load: function() {
		return honk.status().then(function(status) {
			return { status: status };
		}).catch(function() {
			return { error: true };
		});
	},

	render: function(data) {
		honk.installStyles();
		const page = E('div', { 'class': 'cbi-map honk-page' });

		function renderInitialized(status) {
			const section = E('div', { 'class': 'honk-card' });
			const webUi = honk.localWebUi(status);

			section.appendChild(E('h3', { 'class': 'honk-card-title' }, _('Doona')));

			if (webUi) {
				section.appendChild(E('a', {
					'class': 'cbi-button cbi-button-action',
					'href': webUi,
					'target': '_blank',
					'rel': 'noopener noreferrer'
				}, _('Open Doona')));
			}
			else if (!status.running) {
				section.appendChild(E('p', {}, _('Honk is stopped. Start it from the overview to open Doona.')));
				section.appendChild(E('a', {
					'class': 'cbi-button cbi-button-action',
					'href': L.url('admin/services/honk/overview')
				}, _('Go to overview')));
			}
			else {
				section.appendChild(E('p', {}, _('Doona is not ready yet. Check the overview for status.')));
				section.appendChild(E('a', {
					'class': 'cbi-button cbi-button-action',
					'href': L.url('admin/services/honk/overview')
				}, _('Go to overview')));
			}

			page.appendChild(section);
		}

		if (data.error) {
			page.appendChild(E('div', { 'class': 'alert-message' }, _('Could not read Honk status.')));
			return page;
		}

		renderInitialized(data.status);
		return page;
	}
});
