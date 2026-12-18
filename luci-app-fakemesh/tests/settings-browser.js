// Run with: node luci-app-fakemesh/tests/settings-browser.js
// Requires Puppeteer and LuCI. Set LUCI_JS to the path to luci.js to test another build.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const puppeteer = require('puppeteer');
const luciDir = path.dirname(process.env.LUCI_JS || path.resolve(__dirname,
	'../../../luci/modules/luci-base/htdocs/luci-static/resources/luci.js'));
const source = fs.readFileSync(path.join(__dirname, '../htdocs/luci-static/resources/view/fakemesh/fakemesh.js'), 'utf8');

(async () => {
	const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
	try {
		const page = await browser.newPage();
		const errors = [];
		page.on('pageerror', error => errors.push(error.message));
		await page.setContent('<div id="maincontent"><div id="view"></div></div>');
		for (const file of ['cbi.js', 'luci.js'])
			await page.addScriptTag({ path: path.join(luciDir, file) });

		// Exercise the real GridSection, modal, validators and UCI cache with in-memory RPC data.
		const modules = {};
		for (const file of ['rpc.js', 'fs.js', 'validation.js', 'uci.js', 'ui.js', 'form.js'])
			modules['/resources/' + file] = fs.readFileSync(path.join(luciDir, file), 'utf8');
		await page.evaluate(async (modules, source) => {
			window.L = Object.create(LuCI.prototype);
			Object.assign(L.env, { base_url: '/resources', scriptname: '/cgi-bin/luci' });
			const request = await L.require('request');
			request.get = async url => ({ ok: !!modules[url], url, text: () => modules[url] });
			const rpc = await L.require('rpc');
			const wifi = { '.type': 'wifim', encryption: 'psk2', key: 'test-password', band: '5g' };
			const data = {
				luci: {},
				wireless: { radio0: { '.name': 'radio0', '.type': 'wifi-device', band: '6g' } },
				fakemesh: {
					default: { '.name': 'default', '.type': 'fakemesh', role: 'controller', enabled: '1',
						id: 'test', band: '6g', key: 'a'.repeat(64) },
					first: { ...wifi, '.name': 'first', ssid: 'First' },
					second: { ...wifi, '.name': 'second', ssid: 'Second', enabled: '0' }
				}
			};
			window.config = data.fakemesh;
			rpc.declare = ({ object, method }) => async (pkg, sid, values) => {
				if (object === 'session' && method === 'access') return true;
				if (object !== 'uci') throw new Error(object + '.' + method);
				switch (method) {
				case 'changes': return {};
				case 'get':
					if (!data[pkg]) throw new Error('missing ' + pkg);
					return structuredClone(data[pkg]);
				case 'set': Object.assign(data[pkg][sid], values); return;
				case 'delete': for (const key of values) delete data[pkg][sid][key]; return;
				default: throw new Error('unexpected UCI call ' + method);
				}
			};
			const form = await L.require('form');
			const view = new Function('view', 'form', 'uci', source)({ extend: v => v }, form, L.uci);
			const root = await view.render(await view.load());
			document.getElementById('view').append(root);
			window.map = L.dom.findClassInstance(root);
		}, modules, source);

		const first = '[data-sid="first"] input[type=checkbox]';
		const second = '[data-sid="second"] input[type=checkbox]';
		const modal = '.modal-overlay-active .cbi-modal';
		const checked = selector => page.$eval(selector, el => el.checked);
		async function edit(sid) {
			await page.click('[data-sid="' + sid + '"] .cbi-button-edit');
			await page.waitForSelector(modal);
		}
		async function close(save) {
			await page.click(modal + (save ? ' .cbi-button-positive' : ' [data-modal-cancel]'));
			await page.waitForSelector(modal, { hidden: true });
		}

		await page.click(first);
		await edit('first');
		assert.equal(await checked(modal + ' input[type=checkbox]'), false, 'modal ignored inline toggle');
		await page.click(modal + ' input[type=checkbox]');
		await close(false);
		assert.equal(await checked(first), false, 'cancel discarded inline toggle');
		assert.equal(await page.evaluate(() => config.first.enabled), undefined, 'cancel saved inline toggle');
		await page.click('.cbi-button-add');
		await page.waitForSelector(modal);
		assert.equal(await checked(modal + ' input[type=checkbox]'), true, 'new SSID lost its default');
		await close(false);
		await page.click(second);
		await edit('second');
		assert.equal(await checked(modal + ' input[type=checkbox]'), true);
		await page.focus(modal + ' input[type=text]');
		await page.keyboard.press('End');
		await page.keyboard.type(' edited');
		await close(true);
		assert.equal(await checked(first), false, 'editing another SSID discarded inline toggle');
		assert.equal(await checked(second), true, 'saving the same SSID discarded inline toggle');

		const enabled = '[data-field="cbid.fakemesh.default.enabled"] input[type=checkbox]';
		await assert.rejects(page.evaluate(() => map.save(null, true)), /6 GHz and WPA3-SAE/);
		await page.click(enabled);
		await page.evaluate(() => map.save(null, true));
		assert.deepEqual(await page.evaluate(() => [
			config.default.enabled ?? '0', config.default.key, config.first.enabled ?? '1',
			config.second.enabled ?? '1', config.second.ssid
		]), ['0', 'a'.repeat(64), '0', '1', 'Second edited']);
		await page.click(enabled);
		await assert.rejects(page.evaluate(() => map.save(null, true)), /6 GHz and WPA3-SAE/);
		assert.deepEqual(errors, []);
		console.log('Settings checks passed: inline SSID toggles, modal save/cancel and disabled 6 GHz key.');
	} finally {
		await browser.close();
	}
})().catch(error => { console.error(error); process.exitCode = 1; });
