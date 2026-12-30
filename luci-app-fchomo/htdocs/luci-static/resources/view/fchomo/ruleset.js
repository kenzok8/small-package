'use strict';
'require form';
'require uci';
'require ui';
'require view';

'require fchomo as hm';

const parseRulesetYaml = hm.parseYaml.extend({
	key_mapping(cfg) {
		if (!cfg.type)
			return null;

		// key mapping // 2026/06/06
		let config = hm.removeBlankAttrs({
			id: this.id,
			label: this.label,
			type: cfg.type,
			format: cfg.format,
			behavior: cfg.behavior,
			...(cfg.type === 'inline' ? {
				payload: cfg.payload, // string: array
			} : {
				url: cfg.url,
				path_in_bundle: cfg["path-in-bundle"],
				size_limit: cfg["size-limit"],
				interval: cfg.interval,
				proxy: cfg.proxy ? hm.preset_outbound.direct.map(([key, label]) => key).includes(cfg.proxy) ? cfg.proxy : this.calcID(hm.glossary["proxy_group"].field, cfg.proxy) : null,
				header: cfg.header ? JSON.stringify(cfg.header, null, 2) : null, // string: object
			})
		});

		return config;
	}
});

async function parseRulesetLink(section_type, uri) {
	const filefmt = /^(text|yaml|mrs)$/;
	const filebehav = /^(domain|ipcidr|classical)$/;

	let config;
	uri = uri.split('://');

	const done = (conf) => {
		if (conf && conf.type && conf.id) {
			if (!conf.label) conf.label = conf.id;
			return conf;
		}
		return null;
	};

	if (!(uri[0] && uri[1])) return done();

	switch (uri[0]) {
		case 'http':
		case 'https':
			var url = new URL('http://' + uri[1]);
			var format = url.searchParams.get('fmt');
			var behavior = url.searchParams.get('behav');
			var interval = url.searchParams.get('sec');
			var rawquery = url.searchParams.get('rawq');
			var header = url.searchParams.get('hdr');
			var path_in_bundle = url.searchParams.get('bpath');
			var name = hm.toUciname(decodeURI(url.pathname).split('/').pop());

			if (filefmt.test(format) && filebehav.test(behavior)) {
				let fullpath = (url.username ? url.username + '@' : '') + url.host + url.pathname + (rawquery ? '?' + decodeURIComponent(rawquery) : '');
				config = {
					label: url.hash ? decodeURIComponent(url.hash.slice(1)) : (name || null),
					type: 'http',
					format: format,
					behavior: behavior,
					url: String.format('%s://%s', uri[0], fullpath),
					header: header?.match(/^H4sI/) // Gzip magic + Deflate
								? await hm.decompressGzip(header, true)
								: hm.decodeBase64(header, true),
					interval: interval,
					path_in_bundle: path_in_bundle ? decodeURIComponent(path_in_bundle) : null,
					id: hm.calcStringMD5(String.format('http://%s', fullpath))
				};
			}

			return done(config);
		case 'file':
			var url = new URL('file://' + uri[1]);
			var format = url.searchParams.get('fmt');
			var behavior = url.searchParams.get('behav');
			var filler = url.searchParams.get('fill');
			var path_in_bundle = url.searchParams.get('bpath');
			var path = decodeURI(url.pathname);
			var name = hm.toUciname(path.split('/').pop());

			if (filefmt.test(format) && filebehav.test(behavior)) {
				config = {
					label: url.hash ? decodeURIComponent(url.hash.slice(1)) : (name || null),
					type: 'file',
					format: format,
					behavior: behavior,
					path_in_bundle: path_in_bundle ? decodeURIComponent(path_in_bundle) : null,
					id: hm.calcStringMD5(String.format('file://%s%s', url.host, url.pathname))
				};
				if (filler?.match(/^H4sI/)) // Gzip magic + Deflate
					await hm.writeFile(section_type, config.id, await hm.decompressGzip(filler, true));
				else
					hm.writeFile(section_type, config.id, hm.decodeBase64(filler, true));
			}

			return done(config);
		case 'inline':
			var url = new URL('inline:' + uri[1]);
			var behavior = url.searchParams.get('behav');
			var payload = url.pathname.match(/^H4sI/) // Gzip magic + Deflate
				? await hm.decompressGzip(url.pathname, true)
				: hm.decodeBase64(url.pathname, true);

			payload = (payload || '').trim();
			if (filebehav.test(behavior) && payload) {
				config = {
					label: url.hash ? decodeURIComponent(url.hash.slice(1)) : null,
					type: 'inline',
					behavior: behavior,
					payload: payload,
					id: hm.calcStringMD5(String.format('inline:%s', hm.encodeBase64(payload)))
				};
			}

			return done(config);
		default:
			return done();
	}
}

return view.extend({
	load() {
		return Promise.all([
			uci.load('fchomo'),
			hm.getFeatures(),
			hm.decompressGzip(hm.rulesetdoc[1], true).then((res) => { return hm.rulesetdoc[0] + hm.encodeBase64(res); })
		]);
	},

	render(data) {
		const features = data[1];
		const rulesetdoc = data[2];

		let m, s, o;

		m = new form.Map('fchomo', _('Edit ruleset'));

		/* Rule set START */
		/* Rule set settings */
		s = m.section(hm.GridSection, 'ruleset');
		s.addremove = true;
		s.rowcolors = true;
		s.sortable = true;
		s.nodescriptions = true;
		s.hm_modaltitle = [ _('Rule set'), _('Add a rule set') ];
		s.hm_prefmt = hm.glossary[s.sectiontype].prefmt;
		s.hm_field  = hm.glossary[s.sectiontype].field;
		s.hm_lowcase_only = false;
		/* Import mihomo config and Import rule-set links and Remove idle files start */
		s.handleYamlImport = function() {
			const field = this.hm_field;
			const o = new hm.HandleImport(this.map, this, _('Import mihomo config'),
				_('Please type <code>%s</code> fields of mihomo config.</br>')
					.format(field));
			o.placeholder = 'rule-providers:\n' +
							'  google:\n' +
							'    type: http\n' +
							'    path: ./rule1.yaml\n' +
							'    url: "https://raw.githubusercontent.com/../Google.yaml"\n' +
							'    interval: 600\n' +
							'    proxy: DIRECT\n' +
							'    behavior: classical\n' +
							'    format: yaml\n' +
							'    size-limit: 0\n' +
							'  alidns:\n' +
							'    type: file\n' +
							'    path: ./rule2.yaml\n' +
							'    behavior: classical\n' +
							'  google2:\n' +
							'    type: http\n' +
							'    path: ./rule3.yaml\n' +
							'    url: "https://raw.githubusercontent.com/../Google.yaml"\n' +
							'    proxy: proxy\n' +
							'    behavior: classical\n' +
							'    header:\n' +
							'      User-Agent:\n' +
							'      - "mihomo/1.18.3"\n' +
							'      Accept:\n' +
							"      - 'application/vnd.github.v3.raw'\n" +
							'      Authorization:\n' +
							"      - 'token 1231231'\n" +
							'  cn:\n' +
							'    type: http\n' +
							'    path: ./provider/rule-set/geosite-cn.mrs\n' +
							'    url: "https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geosite/cn.mrs"\n' +
							'    behavior: domain\n' +
							'    format: mrs\n' +
							'    path-in-bundle: "geo/geosite/cn.mrs"\n' +
							'  rule4:\n' +
							'    type: inline\n' +
							'    behavior: domain\n' +
							'    payload:\n' +
							"      - '.blogger.com'\n" +
							"      - '*.*.microsoft.com'\n" +
							"      - 'books.itunes.apple.com'\n" +
							'  ...'
			o.parseYaml = parseRulesetYaml;

			return o.render();
		}
		s.handleLinkImport = function() {
			const section_type = this.sectiontype;
			const o = new hm.HandleImport(this.map, this, _('Import rule-set links'),
				_('Supports rule-set links of type: <code>%s</code> and format: <code>%s</code>.</br>')
					.format('file, http, inline', 'text, yaml, mrs') +
					_('Please refer to <a href="%s" target="_blank">%s</a> for link format standards.')
						.format(rulesetdoc, _('Ruleset-URI-Scheme')));
			o.placeholder = 'https://github.com/ACL4SSR/ACL4SSR/raw/refs/heads/master/Clash/Providers/BanAD.yaml?fmt=yaml&behav=classical&rawq=good%3Djob#BanAD\n' +
							'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geosite/cn.mrs?fmt=mrs&behav=domain&bpath=geo%2Fgeosite%2Fcn.mrs&hdr=eyJVc2VyLUFnZW50IjpbIm1paG9tby8xLjE4LjMiXX0K#CN-Site\n' +
							'file:///example.txt?fmt=text&behav=domain&fill=LmNuCg#CN%20TLD\n' +
							'inline://LSAnLmhrJwoK?behav=domain#HK%20TLD\n' +
							'inline://H4sIAAAAAAACA9NVUNcrKVcHANszKpEHAAAA?behav=domain#TW%20TLD\n';
			o.handleFn = async function(textarea) {
				let input_links = textarea.getValue().trim().split('\n');
				if (!input_links[0]) return ui.hideModal();

				let imported_count = 0;
				input_links = [...new Set(input_links)]; // Remove duplicate lines
				for (const link of input_links) {
					let config = await parseRulesetLink(section_type, link);
					if (config) {
						this.write(config);
						imported_count++;
					}
				}

				if (imported_count === 0)
					ui.addNotification(null, E('p', _('No valid rule-set link found.')));
				else
					ui.addNotification(null, E('p', _('Successfully imported %s %s of total %s.')
						.format(imported_count, _('rule-set'), input_links.length)), 'info');

				if (imported_count)
					return this.save();
				else
					return ui.hideModal();
			}

			return o.render();
		}
		s.renderSectionAdd = function(/* ... */) {
			let node = hm.GridSection.prototype.renderSectionAdd.apply(this, arguments);

			node.appendChild(E('button', {
				'class': 'cbi-button cbi-button-add',
				'title': _('Import mihomo config'),
				'click': ui.createHandlerFn(this, 'handleYamlImport')
			}, [ _('Import mihomo config') ]));

			node.appendChild(E('button', {
				'class': 'cbi-button cbi-button-add',
				'title': _('Import rule-set links'),
				'click': ui.createHandlerFn(this, 'handleLinkImport')
			}, [ _('Import rule-set links') ]));

			node.appendChild(E('button', {
				'class': 'cbi-button cbi-button-add',
				'title': _('Remove idles'),
				'click': ui.createHandlerFn(this, hm.handleRemoveIdles)
			}, [ _('Remove idles') ]));

			return node;
		}
		/* Import mihomo config and Import rule-set links and Remove idle files end */

		o = s.option(form.Value, 'label', _('Label'));
		o.load = hm.loadDefaultLabel;
		o.validate = hm.validateUniqueValue;
		o.modalonly = true;

		o = s.option(form.Flag, 'enabled', _('Enable'));
		o.default = o.enabled;
		o.editable = true;
		o.validate = function(/* ... */) {
			return hm.validatePresetIDs.call(this, [
				['select', 'type'],
				['select', 'behavior'],
				['select', 'format'],
				['input', 'path_in_bundle'],
				['textarea', '_editer']
			], ...arguments);
		}

		o = s.option(form.ListValue, 'type', _('Type'));
		o.value('file', _('Local'));
		o.value('http', _('Remote'));
		o.value('inline', _('Inline'));
		o.default = 'http';

		o = s.option(form.ListValue, 'behavior', _('Behavior'));
		o.value('classical');
		o.value('domain');
		o.value('ipcidr');
		o.default = 'classical';
		o.validate = function(section_id, value) {
			const format = this.section.getUIElement(section_id, 'format').getValue();

			if (value === 'classical' && format === 'mrs')
				return _('Expecting: %s').format(_('Binary format only supports domain / ipcidr'));

			return true;
		}

		o = s.option(form.ListValue, 'format', _('Format'));
		o.value('text', _('Plain text'));
		o.value('yaml', _('Yaml text'));
		o.value('mrs', _('Binary mrs'));
		o.default = 'yaml';
		o.validate = function(section_id, value) {
			const behavior = this.section.getUIElement(section_id, 'behavior').getValue();

			if (value === 'mrs' && behavior === 'classical')
				return _('Expecting: %s').format(_('Binary format only supports domain / ipcidr'));

			return true;
		}
		o.textvalue = function(section_id) {
			let cval = this.cfgvalue(section_id) || this.default;
			let inline = function() {
				let cval = this.cfgvalue(section_id) || this.default;
				return (cval === 'inline') ? true : false;
			}.call(s.getOption('type'));
			return inline ? _('none') : cval;
		};
		o.depends({'type': 'inline', '!reverse': true});

		o = s.option(form.DummyValue, '_value', _('Value'));
		o.load = function(section_id) {
			const option = uci.get(data[0], section_id, 'type');

			switch (option) {
				case 'file':
					return `${hm.HM_DIR}/${this.section.sectiontype}/` + uci.get(data[0], section_id, '.name');
				case 'http':
					return uci.get(data[0], section_id, 'url');
				case 'inline':
					return uci.get(data[0], section_id, '.name');
				default:
					return null;
			}
		}
		o.modalonly = false;

		o = s.option(hm.TextValue, '_editer', _('Editer'),
			_('Please type <a target="_blank" href="%s" rel="noreferrer noopener">%s</a>.')
				.format('https://wiki.metacubex.one/config/rule-providers/content/', _('Contents')));
		o.placeholder = _('Content will not be verified, Please make sure you enter it correctly.');
		o.load = function(section_id) {
			const option = uci.get(data[0], section_id, 'type');

			if (option === 'file')
				return L.resolveDefault(hm.readFile(this.section.sectiontype, section_id), '');
		}
		o.write = function(section_id, formvalue) {
			const option = uci.get(data[0], section_id, 'type');

			if (option === 'file')
				return hm.writeFile.call(this, this.section.sectiontype, section_id, formvalue);
		}
		o.remove = function(section_id) {
			const option = uci.get(data[0], section_id, 'type');
			const cached_option = this.section.getOption('type').cfgvalue(section_id);

			if (option === 'file' && cached_option === 'file')
				return hm.writeFile.call(this, this.section.sectiontype, section_id);
		}
		o.depends({'type': 'file', 'format': /^(text|yaml)$/});
		o.modalonly = true;

		o = s.option(hm.TextValue, 'payload', 'payload:',
			_('Please type <a target="_blank" href="%s" rel="noreferrer noopener">%s</a>.')
				.format('https://wiki.metacubex.one/config/rule-providers/content/', _('Payload')));
		o.placeholder = '- DOMAIN-SUFFIX,google.com\n# ' + _('Content will not be verified, Please make sure you enter it correctly.');
		o.rmempty = false;
		o.depends('type', 'inline');
		o.modalonly = true;

		o = s.option(form.Value, 'url', _('Rule set URL'));
		o.validate = hm.validateUrl;
		o.rmempty = false;
		o.depends('type', 'http');
		o.modalonly = true;

		o = s.option(form.Value, 'path_in_bundle', _('Path in bundle'),
			_('Path in bundle: <code>%s</code>').format('BundleMRS.7z'));
		o.placeholder = 'geo/geosite/cn.mrs';
		o.depends('format', 'mrs');
		o.modalonly = true;

		o = s.option(form.Value, 'size_limit', _('Size limit'),
			_('In bytes. <code>%s</code> will be used if empty.').format('0'));
		o.placeholder = '0';
		o.validate = hm.validateBytesize;
		o.depends('type', 'http');

		o = s.option(form.Value, 'interval', _('Update interval'),
			_('In seconds. <code>%s</code> will be used if empty.').format('259200'));
		o.placeholder = '259200';
		o.validate = hm.validateTimeDuration;
		o.depends('type', 'http');

		o = s.option(form.ListValue, 'proxy', _('Proxy group'),
			_('Name of the Proxy group to download rule set.'));
		o.default = hm.preset_outbound.direct[0][0];
		hm.preset_outbound.direct.forEach((res) => {
			o.value.apply(o, res);
		})
		o.load = function(section_id) {
			return hm.loadChoices.call(this, [
				...hm.preset_outbound.direct,
				...hm.loadChoicesGetMap(this.config, 'proxy_group')
			], section_id);
		}
		o.textvalue = hm.textvalue2Value;
		//o.editable = true;
		o.depends('type', 'http');

		o = s.option(hm.TextValue, 'header', _('HTTP header'),
			_('Custom HTTP header.'));
		o.placeholder = '{\n  "User-Agent": [\n    "mihomo/1.18.3"\n  ],\n  "Accept": [\n    //"application/vnd.github.v3.raw"\n  ],\n  "Authorization": [\n    //"token 1231231"\n  ]\n}';
		o.validate = hm.validateJson;
		o.depends('type', 'http');
		o.modalonly = true;

		o = s.option(hm.ResBar, '_resbar');
		s.renderContents = function(cfgsections, nodes) {
			const sectionEl = this.super('renderContents', arguments);

			sectionEl.querySelectorAll('tbody > tr > td[data-name="_resbar"]').forEach(tdEl => {
				tdEl.className = 'td cbi-section-table-cell nowrap cbi-section-actions';
			});

			return sectionEl;
		}
		o.hm_dislink = features.has_luci_app_tinyfilemanager ? false : _('luci-app-tinyfilemanager is not installed, please install it first.');
		/* Rule set END */

		return m.render();
	}
});
