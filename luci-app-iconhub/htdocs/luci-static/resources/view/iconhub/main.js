'use strict';
'require view';
'require rpc';
'require ui';

var callListClients = rpc.declare({
	object: 'luci.iconhub',
	method: 'list_clients',
	expect: {}
});

var callGetConfig = rpc.declare({
	object: 'luci.iconhub',
	method: 'get_config',
	expect: {}
});

var callSaveConfig = rpc.declare({
	object: 'luci.iconhub',
	method: 'save_config',
	params: ['repo', 'branch', 'mirror', 'custom_mirror', 'icon_size', 'quickstart_hook', 'luci_status_hook'],
	expect: {}
});

var callSaveIcon = rpc.declare({
	object: 'luci.iconhub',
	method: 'save_icon',
	params: ['mac', 'data_uri'],
	expect: {}
});

var callDeleteIcon = rpc.declare({
	object: 'luci.iconhub',
	method: 'delete_icon',
	params: ['mac'],
	expect: {}
});

var callSaveClientMeta = rpc.declare({
	object: 'luci.iconhub',
	method: 'save_client_meta',
	params: ['mac', 'name_set', 'name', 'dhcp_mode', 'dhcp_ip'],
	expect: {}
});

var callProxyFetch = rpc.declare({
	object: 'luci.iconhub',
	method: 'proxy_fetch',
	params: ['url'],
	expect: {}
});

var callProxyIndex = rpc.declare({
	object: 'luci.iconhub',
	method: 'proxy_index',
	params: ['url'],
	expect: {}
});

var INDEX_CACHE_PREFIX = 'ih_openwrt_idx_v1_';
var INDEX_CACHE_TTL_MS = 30 * 60 * 1000;
var ICON_PAGE_SIZE = 80;
var ICONHUB_REPO_URL = 'https://github.com/Rabbit-Spec/IconHub-iStoreOS';

function ensureHeaderStyles() {
	if (document.getElementById('ih-header-style')) return;
	var style = document.createElement('style');
	style.id = 'ih-header-style';
	style.textContent = [
		'.ih-gh-ver { display:inline-flex; align-items:center; gap:5px; padding:2px 6px; border-radius:6px; color:inherit; text-decoration:none; font-size:13px; font-weight:600; line-height:1.2; transition:background-color 0.15s ease; }',
		'.ih-gh-ver:hover { background:rgba(125,125,125,0.12); text-decoration:none; }',
		'.ih-gh-ver svg { width:16px; height:16px; flex-shrink:0; fill:currentColor; opacity:0.62; transition:opacity 0.15s ease; }',
		'.ih-gh-ver:hover svg { opacity:1; }'
	].join('\n');
	document.head.appendChild(style);
}

function createGithubVersionLink(ver, repoUrl) {
	var svgNS = 'http://www.w3.org/2000/svg';
	var svg = document.createElementNS(svgNS, 'svg');
	svg.setAttribute('viewBox', '0 0 16 16');
	svg.setAttribute('aria-hidden', 'true');
	var path = document.createElementNS(svgNS, 'path');
	path.setAttribute('d', 'M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z');
	svg.appendChild(path);
	return E('a', {
		class: 'ih-gh-ver',
		href: repoUrl,
		target: '_blank',
		rel: 'noopener noreferrer',
		title: 'GitHub: ' + repoUrl.replace(/^https?:\/\/github\.com\//, '')
	}, [svg, E('span', {}, 'v' + ver)]);
}

var MIRROR_LABELS = {
	auto: '自动选择',
	fastly: 'jsDelivr (Fastly)',
	gcore: 'jsDelivr (Gcore)',
	cdn: 'jsDelivr (默认)',
	ghfast: 'ghfast.top 反代',
	ghproxy: 'gh-proxy.com 反代',
	raw: 'GitHub Raw 直连',
	custom: '自定义加速前缀',
	router: '路由器中转拉取'
};

var CLIENT_ALIAS_TOKENS = {
	iphone: ['iphone', '苹果', 'apple'],
	ipad: ['ipad', '苹果', '平板'],
	macbook: ['macbook', 'mac', '笔记本', '苹果'],
	mbp: ['macbook', 'mac', '笔记本'],
	mba: ['macbook', 'mac', '笔记本'],
	imac: ['imac', 'mac', '苹果'],
	macmini: ['mac', 'mini', '苹果'],
	macstudio: ['mac', 'studio', '苹果'],
	appletv: ['apple', 'tv', '电视盒'],
	homepod: ['homepod', '音箱', '苹果'],
	applewatch: ['watch', '手表', 'apple'],
	visionpro: ['vision', 'pro', 'apple'],
	roborock: ['roborock', '石头', '扫地', '扫拖'],
	rockrobo: ['roborock', '石头', '扫地', '扫拖'],
	dreame: ['dreame', '追觅', '扫地', '扫拖'],
	aqara: ['aqara', '绿米', '网关', '开关'],
	lumi: ['aqara', '绿米', 'xiaomi', '米家'],
	yeelight: ['yeelight', '易来', '灯'],
	yeelink: ['yeelight', '易来', '灯'],
	xiaomi: ['xiaomi', '米家', '小米'],
	mijia: ['米家', '小米'],
	zhimi: ['智米', '空气净化', '风扇'],
	smartmi: ['智米', '空气净化', '风扇'],
	chunmi: ['米家', '电饭煲', '电磁炉'],
	midjd: ['米家', '冰箱', '洗衣机'],
	mibx: ['米家', '洗衣机', '冰箱'],
	yunmi: ['云米', 'viomi'],
	viomi: ['云米'],
	deerma: ['米家', '吸尘器', '加湿器'],
	philips: ['philips', '飞利浦', '灯'],
	cuco: ['gosund', '插座', '插排'],
	gosund: ['gosund', '插座', '插排'],
	chuangmi: ['小白摄像机', '摄像机', '网关'],
	imilab: ['小白摄像机', '摄像机'],
	nvcsmt: ['雷士照明', '灯'],
	opple: ['欧普照明', '灯'],
	aupu: ['奥普', '浴霸'],
	fengmi: ['峰米', '投影仪'],
	formovie: ['峰米', '投影仪'],
	dooya: ['杜亚', '窗帘'],
	loock: ['鹿客', '门锁'],
	petkit: ['小佩', 'petkit'],
	xgimi: ['极米', '投影仪'],
	bull: ['公牛', '插座'],
	candysigh: ['制糖工厂'],
	'制糖工厂': ['制糖工厂', 'candysigh'],
	benq: ['benq', '明基', 'screenbar'],
	'明基': ['benq', '明基'],
	screenbar: ['screenbar', 'benq', '明基'],
	lgwebostv: ['lg', '电视'],
	synology: ['synology', '群晖', 'nas'],
	diskstation: ['synology', '群晖', 'nas'],
	ugreen: ['ugreen', '绿联', 'nas'],
	zspace: ['zspace', '极空间', 'nas'],
	'极空间': ['zspace', '极空间', 'nas'],
	ecoflow: ['ecoflow', '正浩'],
	caldigit: ['caldigit'],
	playstation: ['ps5', 'ps4', 'playstation'],
	ps5: ['ps5', 'playstation'],
	portal: ['portal', 'playstation'],
	nintendo: ['switch', '任天堂'],
	huawei: ['huawei', '华为', '荣耀'],
	honor: ['honor', '荣耀', '华为'],
	matepad: ['matepad', '华为'],
	matebook: ['matebook', '华为'],
	oppo: ['oppo', 'reno', 'find'],
	vivo: ['vivo', 'iqoo'],
	iqoo: ['iqoo', 'vivo'],
	oneplus: ['一加', 'oneplus', 'oppo'],
	samsung: ['samsung', 'galaxy', '三星'],
	galaxy: ['galaxy', 'samsung', '三星'],
	pixel: ['pixel', 'google'],
	nest: ['nest', 'google', '智能家居'],
	surface: ['surface', 'microsoft', '微软'],
	xbox: ['xbox', '微软'],
	redmi: ['redmi', '小米', '米家'],
	lenovo: ['lenovo', '联想'],
	thinkpad: ['thinkpad', '联想'],
	thinkbook: ['thinkbook', '联想'],
	istoreos: ['istoreos'],
	homeassistant: ['homeassistant'],
	openclaw: ['openclaw'],
	'小氪': ['饮水机', '米家'],
	asus: ['asus', '华硕', '路由器'],
	rog: ['rog', '玩家国度', '华硕'],
	narwal: ['云鲸', 'narwal', '扫拖'],
	narwa: ['云鲸', 'narwal', '扫拖'],
	qnap: ['qnap', '威联通', 'nas'],
	tplink: ['tp-link', 'tplink', '普联', '交换机', '路由器'],
	'tp-link': ['tp-link', 'tplink', '普联', '交换机', '路由器'],
	seekwan: ['兮克', 'xikestor', '交换机'],
	xikestor: ['兮克', 'xikestor', '交换机'],
	mercury: ['水星', 'mercury', '路由器'],
	easepi: ['easepi', '易有云', 'istoreos'],
	ireader: ['掌阅', 'ireader'],
	micar: ['小米汽车', 'su7', 'yu7'],
	su7: ['su7', '小米汽车'],
	yu7: ['yu7', '小米汽车'],
	'8h': ['8h', '床', '智能家居']
};

var IOT_CAT_TOKENS = {
	gateway: ['网关'],
	light: ['灯'],
	bulb: ['灯泡', '灯'],
	ceiling: ['吸顶灯', '灯'],
	lamp: ['台灯', '灯'],
	airpurifier: ['净化器'],
	purifier: ['净化器', '净水器'],
	humidifier: ['加湿器'],
	vacuum: ['扫地', '扫拖'],
	sweeper: ['扫地', '扫拖'],
	fridge: ['冰箱'],
	washer: ['洗衣机'],
	dryer: ['烘干', '干衣'],
	aircondition: ['空调'],
	acpartner: ['空调伴侣', '空调'],
	camera: ['摄像机'],
	doorbell: ['门铃'],
	plug: ['插座', '插排'],
	curtain: ['窗帘'],
	lock: ['门锁'],
	fan: ['风扇', '循环扇'],
	projector: ['投影仪'],
	wifispeaker: ['音箱'],
	speaker: ['音箱'],
	cooker: ['电饭煲'],
	kettle: ['水壶'],
	waterpuri: ['净水器'],
	bhf: ['浴霸'],
	tv: ['电视'],
	airer: ['晾衣机'],
	dishwasher: ['洗碗机'],
	hood: ['油烟机', '净烟机'],
	derh: ['除湿机'],
	heater: ['取暖器', '暖风机'],
	waterheater: ['热水器'],
	feeder: ['喂食器'],
	pet_waterer: ['饮水机'],
	fishbowl: ['鱼缸'],
	oven: ['微蒸烤', '烤箱'],
	fryer: ['空气炸锅'],
	coffee: ['咖啡机'],
	toilet: ['马桶'],
	mop: ['洗地机'],
	blanket: ['电热毯']
};

var GENERIC_BRAND_TOKENS = {
	xiaomi: true, '小米': true, '米家': true, apple: true, '苹果': true,
	huawei: true, '华为': true, '荣耀': true, samsung: true, '三星': true,
	oppo: true, vivo: true, google: true, microsoft: true, '微软': true,
	lenovo: true, '联想': true, nas: true
};

var EDITION_TIE_TOKENS = {
	pro: true, max: true, plus: true, ultra: true, mini: true, air: true, lite: true, se: true
};

var FALLBACK_SVG_URI = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(
	"<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'>" +
	"<rect width='64' height='64' rx='12' fill='#e2e8f0'/>" +
	"<circle cx='32' cy='26' r='8' fill='#94a3b8'/>" +
	"<path d='M16 48c3-8 29-8 32 0' fill='#94a3b8'/></svg>"
);

function normMac(mac) {
	return String(mac || '').replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
}

function formatMac(mac12) {
	var s = normMac(mac12);
	if (s.length !== 12) return s;
	return s.match(/.{2}/g).join(':');
}

function escapeHtml(str) {
	return String(str || '')
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
}

function utf8ByteLen(str) {
	if (!str) return 0;
	return new TextEncoder().encode(str).length;
}

function ipToNum(ip) {
	if (!ip || ip === '-') return 4294967296;
	var m = String(ip).trim().match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
	if (!m) return 4294967296;
	var a = parseInt(m[1], 10), b = parseInt(m[2], 10), c = parseInt(m[3], 10), d = parseInt(m[4], 10);
	if (a > 255 || b > 255 || c > 255 || d > 255) return 4294967296;
	return (a * 16777216) + (b * 65536) + (c * 256) + d;
}

function ipToUint32(ip) {
	var m = String(ip || '').trim().match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
	if (!m) return null;
	var a = parseInt(m[1], 10), b = parseInt(m[2], 10), c = parseInt(m[3], 10), d = parseInt(m[4], 10);
	if (a > 255 || b > 255 || c > 255 || d > 255) return null;
	return (((a * 16777216) + (b * 65536) + (c * 256) + d) >>> 0);
}

function detectMimeFromB64(b64) {
	if (b64.indexOf('iVBOR') === 0) return 'image/png';
	if (b64.indexOf('/9j/') === 0) return 'image/jpeg';
	if (b64.indexOf('UklGR') === 0) return 'image/webp';
	return 'image/png';
}

function mapMetaErrorText(code) {
	if (!code) return '未知错误';
	if (code === 'INVALID_MAC') return '设备 MAC 地址格式无效';
	if (code === 'INVALID_NAME_CHAR') return '设备名称不能包含 < > " \' \\ ; | 等特殊字符';
	if (code === 'NAME_TOO_LONG') return '设备名称超出 64 字节上限，请精简后再试';
	if (code === 'INVALID_IP') return '请输入合法的局域网单播 IPv4 地址';
	if (code === 'IP_OUT_OF_SUBNET') return '绑定 IP 必须与路由器 LAN 网段一致';
	if (code === 'IP_IS_GATEWAY') return '不能使用路由器网关、网络地址或广播地址';
	if (code.indexOf('IP_CONFLICT:') === 0) return '该 IP 已被设备 ' + formatMac(code.slice(12)) + ' 静态绑定';
	return code;
}

function extractRecommendTokens(deviceName) {
	var raw = String(deviceName || '').trim();
	if (!raw || /^([0-9A-Fa-f]{2}[:\-]){5}[0-9A-Fa-f]{2}$/.test(raw)) {
		return { exactDot: [], noSpace: [], tokens: [] };
	}
	var low = raw.toLowerCase();
	if (/^(desktop|laptop|win|android|esp|bogon|localhost|unknown)[-_][0-9a-z]{4,}$/i.test(raw)) {
		return { exactDot: [], noSpace: [], tokens: [] };
	}

	var exactDot = [];
	var noSpace = [];
	var tokens = [];
	var seen = {};
	function pushTok(tok, weightHint) {
		if (!tok || tok.length < 2) return;
		if (!seen[tok]) {
			seen[tok] = true;
			tokens.push({ tok: tok, hint: weightHint || 0 });
		}
	}

	var cleanHost = low.replace(/_mi[a-z0-9]{4,}$/, '');
	if (/^[a-z0-9]+([-_][a-z0-9]+){2,}$/.test(cleanHost)) {
		var dotFull = cleanHost.replace(/[-_]+/g, '.');
		exactDot.push(dotFull);
		var dotTrim = dotFull.replace(/\.[0-9a-f]{4,}$/, '');
		if (dotTrim !== dotFull && dotTrim.indexOf('.') !== -1) exactDot.push(dotTrim);
		var dotParts = dotFull.split('.');
		if (dotParts.length >= 2) pushTok(dotParts[0] + '.' + dotParts[1], 6);
	}

	var compactAscii = low.replace(/[^a-z0-9]+/g, '');
	if (compactAscii.length >= 6 && !/^\d+$/.test(compactAscii) && !/(desktop|laptop|android)/.test(compactAscii)) {
		noSpace.push(compactAscii);
	}

	for (var key in CLIENT_ALIAS_TOKENS) {
		if (compactAscii.indexOf(key) !== -1 || low.indexOf(key) !== -1) {
			var arr = CLIENT_ALIAS_TOKENS[key];
			for (var k = 0; k < arr.length; k++) pushTok(arr[k], 0);
		}
	}

	if (!/nintendo/.test(low) && /\b(?:lumi|aqara|cuco|xiaomi|mijia|yeelink|miot)[-_].*switch\b/.test(low)) {
		pushTok('开关', 4);
	}

	var asciiParts = low.split(/[^a-z0-9]+/);
	for (var i = 0; i < asciiParts.length; i++) {
		var p = asciiParts[i];
		if (!p || p.length < 2) continue;
		if (/^(wlan|dhcp|local|lan|wifi|host|desktop|laptop|android|device|unknown|bogon|\d+)$/.test(p)) continue;
		if (/^[0-9a-f]{6,}$/.test(p) && !/[g-z]/.test(p)) continue;
		pushTok(p, 0);
		if (IOT_CAT_TOKENS[p]) {
			var carr = IOT_CAT_TOKENS[p];
			for (var ci = 0; ci < carr.length; ci++) pushTok(carr[ci], 3);
		}
	}

	var cjkCleaned = raw.replace(/(客厅|主卧|次卧|卧室|书房|厨房|卫生间|洗手间|阳台|餐厅|玄关|走廊|门口|书桌|桌面|有线|无线|台式|笔记本)/g, ' ');
	var cjkMatches = cjkCleaned.match(/[\u4e00-\u9fa5]{2,8}/g);
	if (cjkMatches) {
		for (var j = 0; j < cjkMatches.length; j++) {
			var seg = cjkMatches[j];
			pushTok(seg, 0);
			if (seg.length > 2) {
				for (var s = 0; s <= seg.length - 2 && s < 6; s++) {
					pushTok(seg.slice(s, s + 2), 0);
				}
			}
		}
	}
	return { exactDot: exactDot, noSpace: noSpace, tokens: tokens };
}

function encodeImageElementToDataUri(img, targetSize, opts) {
	var size = parseInt(targetSize, 10) || 128;
	var canvas = document.createElement('canvas');
	canvas.width = size;
	canvas.height = size;
	var ctx = canvas.getContext('2d');

	var iw = img.naturalWidth || img.width || size;
	var ih = img.naturalHeight || img.height || size;
	var fillBg = (opts && opts.fillBg) ? opts.fillBg : '';
	var fillRatio = (opts && opts.fillRatio) ? opts.fillRatio : 1.0;

	if (fillBg) {
		ctx.fillStyle = fillBg;
		ctx.fillRect(0, 0, size, size);
	} else {
		ctx.clearRect(0, 0, size, size);
	}

	var boxSize = size * fillRatio;
	var scale = Math.min(boxSize / iw, boxSize / ih);
	var dw = Math.max(1, Math.round(iw * scale));
	var dh = Math.max(1, Math.round(ih * scale));
	var dx = Math.floor((size - dw) / 2);
	var dy = Math.floor((size - dh) / 2);
	ctx.drawImage(img, dx, dy, dw, dh);

	var webpUri = '';
	try {
		webpUri = canvas.toDataURL('image/webp', 0.88);
	} catch (e) {
		webpUri = '';
	}
	if (webpUri && webpUri.indexOf('data:image/webp') === 0) {
		if (webpUri.length > 48000) webpUri = canvas.toDataURL('image/webp', 0.72);
		if (webpUri.length > 48000 && size > 96) return encodeImageElementToDataUri(img, 96, opts);
		if (webpUri.length > 48000 && size > 64) return encodeImageElementToDataUri(img, 64, opts);
		return webpUri;
	}

	var hasAlpha = false;
	if (!fillBg) {
		try {
			var px = ctx.getImageData(0, 0, size, size).data;
			for (var p = 3; p < px.length; p += 4) {
				if (px[p] < 250) { hasAlpha = true; break; }
			}
		} catch (e) {
			hasAlpha = true;
		}
	}

	if (!hasAlpha) {
		var jpgUri = canvas.toDataURL('image/jpeg', 0.88);
		if (jpgUri.length > 48000) jpgUri = canvas.toDataURL('image/jpeg', 0.72);
		if (jpgUri.length > 48000 && size > 96) return encodeImageElementToDataUri(img, 96, opts);
		return jpgUri;
	}

	var pngUri = canvas.toDataURL('image/png');
	if (pngUri.length > 48000 && size > 96) return encodeImageElementToDataUri(img, 96, opts);
	if (pngUri.length > 48000 && size > 64) return encodeImageElementToDataUri(img, 64, opts);
	return pngUri;
}

function getBgLuminance(el) {
	if (!el || !window.getComputedStyle) return null;
	var bg = window.getComputedStyle(el).backgroundColor || '';
	var m = bg.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)/i);
	if (!m) return null;
	if (m[4] !== undefined && parseFloat(m[4]) < 0.5) return null;
	return 0.299 * parseInt(m[1], 10) + 0.587 * parseInt(m[2], 10) + 0.114 * parseInt(m[3], 10);
}

return view.extend({
	handleSaveApply: null,
	handleSave: null,
	handleReset: null,

	cfg: {
		repo: 'Rabbit-Spec/ASUS_Router_Icon',
		branch: 'main',
		mirror: 'auto',
		custom_mirror: '',
		icon_size: '128',
		quickstart_hook: '1',
		luci_status_hook: '1'
	},
	lanInfo: { ip: '', mask: '255.255.255.0', dev: 'br-lan', dhcpIgnored: false, hasQuickstart: false },
	clientsList: [],
	selectedMac: '',
	clientFilterMode: 'all',
	iconIndex: null,
	activeGroup: 'ALL',
	activeCat: 'ALL',
	groupCatMap: {},
	filteredIcons: [],
	renderedCount: 0,
	subcatsExpanded: false,
	previewRound: false,
	activeMirrorKey: '',
	thumbFailCount: 0,
	autoHealDone: false,
	indexLoadSeq: 0,
	clientsLoadSeq: 0,
	applyBusy: false,
	searchTimer: null,
	toastTimer: null,
	uploadImageEl: null,
	uploadFileName: '',
	uploadTargetMac: '',
	pendingApplyIcon: null,
	editTargetMac: '',
	editOrigNameInput: '',
	rootEl: null,

	load: function () {
		return Promise.all([
			L.resolveDefault(callGetConfig(), {}),
			L.resolveDefault(callListClients(), {})
		]);
	},

	el: function (id) {
		return this.rootEl ? this.rootEl.querySelector('#' + id) : document.getElementById(id);
	},

	showToast: function (msg, level) {
		var el = this.el('ih_toast');
		if (!el) return;
		if (this.toastTimer) { clearTimeout(this.toastTimer); this.toastTimer = null; }
		el.style.display = 'block';
		el.style.borderColor = (level === 'err') ? '#ef4444' : ((level === 'ok') ? '#10b981' : '#38bdf8');
		el.textContent = String(msg || '');
		var ttl = (level === 'err') ? 6000 : 3800;
		this.toastTimer = setTimeout(function () { el.style.display = 'none'; }, ttl);
	},

	applyThemeContrast: function () {
		if (!this.rootEl) return;
		var isLight = null;
		var roots = [document.documentElement, document.body];
		for (var r = 0; r < roots.length; r++) {
			var node = roots[r];
			if (!node || !node.getAttribute) continue;
			var dm = node.getAttribute('data-darkmode');
			if (dm === 'true') { isLight = false; break; }
			if (dm === 'false') { isLight = true; break; }
			var dt = node.getAttribute('data-theme');
			if (dt === 'dark') { isLight = false; break; }
			if (dt === 'light') { isLight = true; break; }
		}
		if (isLight === null) {
			var candidates = [
				document.querySelector('.main-right'),
				document.getElementById('maincontent'),
				document.body,
				document.documentElement
			];
			var lum = null;
			for (var i = 0; i < candidates.length; i++) {
				lum = getBgLuminance(candidates[i]);
				if (lum !== null) break;
			}
			isLight = (lum === null || lum > 155);
		}
		this.rootEl.classList.toggle('ih_light', isLight);
	},

	watchThemeChanges: function () {
		var self = this;
		var everConnected = !!(self.rootEl && self.rootEl.isConnected);
		var rafPending = false;
		var postTimer = null;
		var observer = null;

		var run = function () {
			rafPending = false;
			if (!self.rootEl) return;
			if (self.rootEl.isConnected) {
				everConnected = true;
			} else if (everConnected) {
				cleanup();
				return;
			}
			self.applyThemeContrast();
		};

		var scheduleCheck = function () {
			if (!rafPending) {
				rafPending = true;
				if (typeof window.requestAnimationFrame === 'function') {
					window.requestAnimationFrame(run);
				} else {
					setTimeout(run, 16);
				}
			}
			if (postTimer) clearTimeout(postTimer);
			postTimer = setTimeout(function () {
				postTimer = null;
				run();
			}, 260);
		};

		var onMaofanTheme = function (ev) {
			if (ev && ev.detail && typeof ev.detail.isDark === 'boolean' && self.rootEl) {
				self.rootEl.classList.toggle('ih_light', !ev.detail.isDark);
			}
			scheduleCheck();
		};

		var mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

		var cleanup = function () {
			if (observer) observer.disconnect();
			if (postTimer) { clearTimeout(postTimer); postTimer = null; }
			if (window.removeEventListener) {
				window.removeEventListener('maofan-theme-change', onMaofanTheme);
			}
			if (mq) {
				if (mq.removeEventListener) {
					mq.removeEventListener('change', scheduleCheck);
				} else if (mq.removeListener) {
					mq.removeListener(scheduleCheck);
				}
			}
		};

		scheduleCheck();

		if (window.addEventListener) {
			window.addEventListener('maofan-theme-change', onMaofanTheme);
		}

		if (mq) {
			if (mq.addEventListener) {
				mq.addEventListener('change', scheduleCheck);
			} else if (mq.addListener) {
				mq.addListener(scheduleCheck);
			}
		}

		if (typeof MutationObserver === 'function') {
			observer = new MutationObserver(function () {
				if (!self.rootEl) {
					cleanup();
					return;
				}
				if (self.rootEl.isConnected) {
					everConnected = true;
				} else if (everConnected) {
					cleanup();
					return;
				}
				scheduleCheck();
			});
			var opts = {
				attributes: true,
				attributeFilter: ['class', 'data-theme', 'data-darkmode', 'data-theme-mode', 'data-mode', 'style']
			};
			if (document.documentElement) observer.observe(document.documentElement, opts);
			if (document.body) observer.observe(document.body, opts);
		}
	},

	getRepoBranch: function () {
		var repoEl = this.el('ih_repo');
		var brEl = this.el('ih_branch');
		return {
			repo: ((repoEl && repoEl.value.trim()) || this.cfg.repo || 'Rabbit-Spec/ASUS_Router_Icon'),
			branch: ((brEl && brEl.value.trim()) || this.cfg.branch || 'main')
		};
	},

	buildAssetUrl: function (mirrorKey, relPath) {
		var rb = this.getRepoBranch();
		var cleanPath = String(relPath || '').replace(/^\/+/, '');
		var rawUrl = 'https://raw.githubusercontent.com/' + rb.repo + '/' + rb.branch + '/' + cleanPath;
		var customEl = this.el('ih_custom_mirror');
		var custom = ((customEl && customEl.value) || this.cfg.custom_mirror || '').trim();

		if (mirrorKey === 'fastly') return 'https://fastly.jsdelivr.net/gh/' + rb.repo + '@' + rb.branch + '/' + cleanPath;
		if (mirrorKey === 'gcore') return 'https://gcore.jsdelivr.net/gh/' + rb.repo + '@' + rb.branch + '/' + cleanPath;
		if (mirrorKey === 'cdn') return 'https://cdn.jsdelivr.net/gh/' + rb.repo + '@' + rb.branch + '/' + cleanPath;
		if (mirrorKey === 'ghfast') return 'https://ghfast.top/' + rawUrl;
		if (mirrorKey === 'ghproxy') return 'https://gh-proxy.com/' + rawUrl;
		if (mirrorKey === 'custom' && custom) {
			if (custom.indexOf('{url}') !== -1) {
				return custom.replace(/\{url\}/g, encodeURIComponent(rawUrl));
			}
			return custom.replace(/\/+$/, '') + '/' + rawUrl;
		}
		return rawUrl;
	},

	getCandidateMirrors: function () {
		var modeEl = this.el('ih_mirror');
		var customEl = this.el('ih_custom_mirror');
		var mode = (modeEl && modeEl.value) || this.cfg.mirror || 'auto';
		var custom = (customEl && customEl.value.trim()) || '';
		if (mode !== 'auto') {
			if (mode === 'custom' && !custom) return ['fastly', 'gcore', 'ghfast', 'raw'];
			return [mode];
		}
		var list = [];
		if (custom) list.push('custom');
		list.push('fastly', 'gcore', 'ghfast', 'cdn', 'ghproxy', 'raw');
		return list;
	},

	getIndexCacheKey: function () {
		var rb = this.getRepoBranch();
		var modeEl = this.el('ih_mirror');
		var customEl = this.el('ih_custom_mirror');
		var mode = (modeEl && modeEl.value) || 'auto';
		var custom = (customEl && customEl.value.trim()) || '';
		return INDEX_CACHE_PREFIX + rb.repo + '@' + rb.branch + '|' + mode + '|' + custom;
	},

	clearIndexCaches: function () {
		try {
			if (!window.sessionStorage) return;
			for (var i = window.sessionStorage.length - 1; i >= 0; i--) {
				var k = window.sessionStorage.key(i);
				if (k && k.indexOf(INDEX_CACHE_PREFIX) === 0) {
					window.sessionStorage.removeItem(k);
				}
			}
		} catch (e) {}
	},

	writeIndexCache: function (cacheKey, payload) {
		try {
			if (!window.sessionStorage) return;
			this.clearIndexCaches();
			window.sessionStorage.setItem(cacheKey, JSON.stringify(payload));
		} catch (e) {
			try {
				this.clearIndexCaches();
				window.sessionStorage.setItem(cacheKey, JSON.stringify(payload));
			} catch (e2) {}
		}
	},

	setSourceStatus: function (html) {
		var el = this.el('ih_source_status');
		if (el) el.innerHTML = html;
	},

	ingestClientPayload: function (res) {
		res = res || {};
		this.lanInfo = {
			ip: res.lan_ip || '',
			mask: res.lan_mask || '255.255.255.0',
			dev: res.lan_dev || 'br-lan',
			dhcpIgnored: !!res.dhcp_ignored,
			hasQuickstart: !!res.has_quickstart
		};

		var dhcpWarn = this.el('ih_dhcp_warn');
		if (dhcpWarn) {
			if (this.lanInfo.dhcpIgnored) {
				dhcpWarn.style.display = 'block';
				dhcpWarn.textContent = '提示：当前接口 LAN 口 DHCP 服务已关闭（dhcp.lan.ignore=1，常见于旁路由模式）。静态绑定仍可写入 UCI /etc/config/dhcp，但需由当前主路由负责 DHCP 分配时同步配置。';
			} else {
				dhcpWarn.style.display = 'none';
			}
		}

		var rawList = Array.isArray(res.clients) ? res.clients : [];
		this.clientsList = rawList.map(function (c) {
			var mac = normMac(c.mac);
			var ip = (c.ip || '').trim() || '-';
			var iconFile = c.icon_file || '';
			var iconV = c.icon_v || 0;
			return {
				mac: mac,
				ip: ip,
				online: !!c.online && ip !== '-' && ip !== '0.0.0.0',
				hasIcon: !!iconFile,
				iconUrl: iconFile ? ('/luci-static/iconhub/usericons/' + iconFile + '?v=' + iconV) : '',
				isStatic: !!c.is_static,
				staticIp: (c.static_ip || '').trim() || '-',
				hostname: (c.hostname || '').trim(),
				alias: (c.alias || '').trim(),
				name: (c.name || '').trim() || formatMac(mac)
			};
		});

		this.clientsList.sort(function (a, b) {
			var ia = ipToNum(a.ip);
			var ib = ipToNum(b.ip);
			if (ia !== ib) return ia - ib;
			if (a.online !== b.online) return a.online ? -1 : 1;
			return a.mac < b.mac ? -1 : (a.mac > b.mac ? 1 : 0);
		});

		var urlMac = normMac(new URLSearchParams(window.location.search).get('mac') || '');
		if (urlMac && this.clientsList.some(function (c) { return c.mac === urlMac; })) {
			if (!this.selectedMac) this.selectedMac = urlMac;
		}
		if ((!this.selectedMac || !this.getSelectedClient()) && this.clientsList.length > 0) {
			this.selectedMac = this.clientsList[0].mac;
		}

		this.renderClients();
		this.renderRecommendations();
	},

	refreshClients: function () {
		var self = this;
		var seq = ++this.clientsLoadSeq;
		var box = this.el('ih_client_list');
		if (box && this.clientsList.length === 0) {
			box.innerHTML = "<div class='ih_empty'>正在读取局域网设备...</div>";
		}
		return callListClients().then(function (res) {
			if (seq !== self.clientsLoadSeq) return;
			self.ingestClientPayload(res);
		}).catch(function (err) {
			if (seq !== self.clientsLoadSeq) return;
			if (box && self.clientsList.length === 0) {
				box.innerHTML = "<div class='ih_empty'>读取设备列表失败: " + escapeHtml(err && err.message || err) + '</div>';
			} else {
				self.showToast('刷新设备列表失败: ' + (err && err.message || err), 'err');
			}
		});
	},

	getClientByMac: function (mac) {
		if (!mac) return null;
		for (var i = 0; i < this.clientsList.length; i++) {
			if (this.clientsList[i].mac === mac) return this.clientsList[i];
		}
		return null;
	},

	getSelectedClient: function () {
		return this.getClientByMac(this.selectedMac);
	},

	renderClientFilterBar: function () {
		var cntAll = this.clientsList.length, cntOn = 0, cntSet = 0, cntUnset = 0;
		for (var i = 0; i < this.clientsList.length; i++) {
			if (this.clientsList[i].online) cntOn++;
			if (this.clientsList[i].hasIcon) cntSet++;
			else cntUnset++;
		}
		var items = [
			{ id: 'all', label: '全部 ' + cntAll },
			{ id: 'online', label: '在线 ' + cntOn },
			{ id: 'has_icon', label: '已设 ' + cntSet },
			{ id: 'no_icon', label: '未设 ' + cntUnset }
		];
		var html = [];
		for (var j = 0; j < items.length; j++) {
			var it = items[j];
			html.push("<span class='ih_cfilter" + (this.clientFilterMode === it.id ? ' active' : '') + "' data-cfilter='" + it.id + "'>" + escapeHtml(it.label) + '</span>');
		}
		var el = this.el('ih_client_filters');
		if (el) el.innerHTML = html.join('');
	},

	renderClients: function () {
		this.renderClientFilterBar();
		var box = this.el('ih_client_list');
		if (!box) return;
		var searchEl = this.el('ih_client_search');
		var kw = (searchEl && searchEl.value || '').trim().toLowerCase();
		var html = [];

		for (var i = 0; i < this.clientsList.length; i++) {
			var c = this.clientsList[i];
			if (this.clientFilterMode === 'online' && !c.online) continue;
			if (this.clientFilterMode === 'has_icon' && !c.hasIcon) continue;
			if (this.clientFilterMode === 'no_icon' && c.hasIcon) continue;

			var macFmt = formatMac(c.mac);
			if (kw) {
				var hay = (c.name + ' ' + (c.hostname || '') + ' ' + c.ip + ' ' + macFmt + ' ' + c.mac).toLowerCase();
				if (hay.indexOf(kw) === -1) continue;
			}
			var actCls = (c.mac === this.selectedMac) ? ' active' : '';
			var dotCls = c.online ? 'ih_dot_on' : 'ih_dot_off';
			var thumbCls = c.iconUrl ? ' has-img' : '';
			var thumbHtml = c.iconUrl ? ("<img src='" + escapeHtml(c.iconUrl) + "' />") : '默';
			var staticHtml = c.isStatic ? "<span class='ih_static_tag' title='已配置 DHCP 静态绑定'>静态</span>" : '';
			var ipText = (c.ip && c.ip !== '-') ? c.ip : '未分配 IP';
			html.push(
				"<div class='ih_client_item" + actCls + "' data-select-mac='" + c.mac + "'>" +
				"<div class='ih_client_thumb" + thumbCls + "'>" + thumbHtml + '</div>' +
				"<div class='ih_client_meta'>" +
				"<div class='ih_client_name'><span class='ih_dot " + dotCls + "'></span>" + escapeHtml(c.name) + '</div>' +
				"<div class='ih_client_sub' title='MAC: " + macFmt + "'>" + escapeHtml(ipText) + staticHtml + '</div>' +
				'</div></div>'
			);
		}
		box.innerHTML = html.length ? html.join('') : "<div class='ih_empty'>无匹配设备</div>";
		this.updateSelectedBar();
	},

	updateSelectedBar: function () {
		var bar = this.el('ih_selected_info');
		var targetNameEl = this.el('ih_target_name');
		var targetAvatarEl = this.el('ih_target_avatar');
		var editBtnTop = this.el('ih_edit_btn_top');
		var delBtnTop = this.el('ih_del_btn_top');
		var target = this.getSelectedClient();

		var onlineCnt = 0, iconCnt = 0;
		for (var i = 0; i < this.clientsList.length; i++) {
			if (this.clientsList[i].online) onlineCnt++;
			if (this.clientsList[i].hasIcon) iconCnt++;
		}
		if (bar) bar.innerHTML = '在线 <b>' + onlineCnt + '</b> · 已设图标 <b>' + iconCnt + '</b>/' + this.clientsList.length;

		if (!target) {
			if (targetAvatarEl) { targetAvatarEl.className = 'ih_target_avatar'; targetAvatarEl.textContent = '无'; }
			if (targetNameEl) { targetNameEl.textContent = '请先在左侧选择一台设备'; targetNameEl.title = ''; }
			if (editBtnTop) editBtnTop.style.display = 'none';
			if (delBtnTop) delBtnTop.style.display = 'none';
			return;
		}
		if (targetAvatarEl) {
			if (target.iconUrl) {
				targetAvatarEl.className = 'ih_target_avatar has-img';
				targetAvatarEl.innerHTML = "<img src='" + escapeHtml(target.iconUrl) + "' />";
			} else {
				targetAvatarEl.className = 'ih_target_avatar';
				targetAvatarEl.textContent = '默';
			}
		}
		var dotCls = target.online ? 'ih_dot_on' : 'ih_dot_off';
		var staticBadge = target.isStatic ? " <span class='ih_static_tag'>静态</span>" : '';
		if (targetNameEl) {
			targetNameEl.title = target.name + ' · ' + target.ip + ' · ' + formatMac(target.mac);
			targetNameEl.innerHTML = "<span class='ih_dot " + dotCls + "'></span><b>" + escapeHtml(target.name) + '</b>' + staticBadge;
		}
		if (editBtnTop) editBtnTop.style.display = '';
		if (delBtnTop) delBtnTop.style.display = target.hasIcon ? '' : 'none';
	},

	loadIconIndex: function (forceRefresh, opts) {
		var self = this;
		opts = opts || {};
		var seq = ++this.indexLoadSeq;
		var prevVersion = (this.iconIndex && this.iconIndex.version) || '';
		var prevMirror = this.activeMirrorKey || '';
		var cacheKey = this.getIndexCacheKey();
		if (forceRefresh) {
			if (!opts.isAutoHeal) this.autoHealDone = false;
			this.clearIndexCaches();
		} else {
			try {
				if (window.sessionStorage) {
					var raw = window.sessionStorage.getItem(cacheKey);
					if (raw) {
						var parsed = JSON.parse(raw);
						if (parsed && parsed.ts && (Date.now() - parsed.ts < INDEX_CACHE_TTL_MS) &&
							parsed.data && Array.isArray(parsed.data.icons)) {
							this.activeMirrorKey = parsed.mirrorKey || 'fastly';
							this.onIndexLoaded(parsed.data, parsed.sourceKey || this.activeMirrorKey, true);
							return;
						}
					}
				}
			} catch (e) {}
		}

		var candidates = this.getCandidateMirrors();
		if (opts.preferFreshOrigin) {
			var customEl = this.el('ih_custom_mirror');
			var custom = ((customEl && customEl.value) || this.cfg.custom_mirror || '').trim();
			var freshList = [];
			if (custom) freshList.push('custom');
			freshList = freshList.concat(['ghfast', 'ghproxy', 'raw', 'gcore', 'cdn', 'fastly']);
			var seen = {};
			var merged = [];
			for (var fi = 0; fi < freshList.length; fi++) {
				var fk = freshList[fi];
				if (!seen[fk]) { seen[fk] = true; merged.push(fk); }
			}
			for (var ci = 0; ci < candidates.length; ci++) {
				var ck = candidates[ci];
				if (!seen[ck]) { seen[ck] = true; merged.push(ck); }
			}
			candidates = merged;
		}
		this.setSourceStatus("<span class='ih_status_warn'>" + (opts.isAutoHeal ? '检测到旧索引缩略图失效，正在自动更新索引...' : '正在探测可用源...') + '</span>');
		var grid = this.el('ih_icon_grid');
		if (grid && !opts.isAutoHeal) grid.innerHTML = "<div class='ih_empty'>正在加载图标索引 (dist/icons.json)...</div>";

		var idx = 0;
		function tryNext() {
			if (seq !== self.indexLoadSeq) return;
			if (idx >= candidates.length) {
				if (opts.isAutoHeal) {
					self.setSourceStatus("<span class='ih_status_warn'>自动刷新索引失败，已保留当前列表，可稍后点击「刷新图标库」重试。</span>");
					return;
				}
				self.setSourceStatus("<span class='ih_status_err'>直连源全部不可达</span>");
				if (grid) {
					grid.innerHTML =
						"<div class='ih_empty'>浏览器未能拉取到 <code>dist/icons.json</code>。<br/>" +
						"可点击下方按钮尝试路由器中转拉取，或在「仓库与联动设置」填写自定义加速前缀。<br/><br/>" +
						"<button type='button' class='ih_btn_mini' data-action='router-index'>尝试路由器中转拉取索引</button></div>";
				}
				return;
			}
			var mKey = candidates[idx++];
			var url = self.buildAssetUrl(mKey, 'dist/icons.json');
			if (forceRefresh || opts.bypassCdnCache) url += (url.indexOf('?') === -1 ? '?' : '&') + '_t=' + Date.now();
			self.setSourceStatus("<span class='ih_status_warn'>正在尝试: " + escapeHtml(MIRROR_LABELS[mKey] || mKey) + '...</span>');

			var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
			var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, 5500) : null;
			fetch(url, {
				method: 'GET',
				cache: 'no-store',
				signal: ctrl ? ctrl.signal : undefined
			}).then(function (r) {
				if (!r.ok) throw new Error('HTTP ' + r.status);
				return r.json();
			}).then(function (data) {
				if (timer) clearTimeout(timer);
				if (seq !== self.indexLoadSeq) return;
				if (data && Array.isArray(data.icons)) {
					self.activeMirrorKey = mKey;
					self.writeIndexCache(cacheKey, {
						ts: Date.now(), mirrorKey: mKey, sourceKey: mKey, data: data
					});
					if (opts.isAutoHeal && prevVersion && data.version === prevVersion && mKey === prevMirror) {
						var verSame = data.version ? (' v' + data.version) : '';
						self.setSourceStatus(
							"<span class='ih_status_ok'>已连接: " + escapeHtml(MIRROR_LABELS[mKey] || mKey) +
							'</span> &nbsp;|&nbsp; 共 <b>' + data.icons.length + '</b> 个图标' + escapeHtml(verSame)
						);
						return;
					}
					self.onIndexLoaded(data, mKey, false, { preserveFilter: !!opts.isAutoHeal });
				} else {
					tryNext();
				}
			}).catch(function () {
				if (timer) clearTimeout(timer);
				if (seq !== self.indexLoadSeq) return;
				tryNext();
			});
		}
		tryNext();
	},

	getProxyMirrorChain: function (preferredMirror) {
		var customEl = this.el('ih_custom_mirror');
		var custom = ((customEl && customEl.value) || this.cfg.custom_mirror || '').trim();
		var rawList = [];
		if (preferredMirror) rawList.push(preferredMirror);
		if (custom) rawList.push('custom');
		rawList = rawList.concat(['ghfast', 'ghproxy', 'fastly', 'gcore', 'cdn', 'raw']);
		var seen = {};
		var out = [];
		for (var i = 0; i < rawList.length; i++) {
			var k = rawList[i];
			if (k && !seen[k]) { seen[k] = true; out.push(k); }
		}
		return out;
	},

	loadIndexViaRouter: function () {
		var self = this;
		var seq = ++this.indexLoadSeq;
		var candidates = this.getProxyMirrorChain(this.getCandidateMirrors()[0] || '');
		var idx = 0;

		function tryProxyNext() {
			if (seq !== self.indexLoadSeq) return;
			if (idx >= candidates.length) {
				self.setSourceStatus("<span class='ih_status_err'>路由器中转所有源均拉取失败</span>");
				return;
			}
			var mKey = candidates[idx++];
			var tryUrl = self.buildAssetUrl(mKey, 'dist/icons.json');
			self.setSourceStatus("<span class='ih_status_warn'>路由器中转尝试: " + escapeHtml(MIRROR_LABELS[mKey] || mKey) + '...</span>');
			callProxyIndex(tryUrl).then(function (res) {
				if (seq !== self.indexLoadSeq) return;
				if (!res || !res.ok || !res.url) {
					tryProxyNext();
					return;
				}
				return fetch(res.url, { cache: 'no-store', credentials: 'same-origin' })
					.then(function (r) {
						if (!r.ok) throw new Error('HTTP ' + r.status);
						return r.json();
					})
					.then(function (data) {
						if (seq !== self.indexLoadSeq) return;
						if (data && Array.isArray(data.icons)) {
							self.activeMirrorKey = mKey;
							self.autoHealDone = false;
							self.writeIndexCache(self.getIndexCacheKey(), {
								ts: Date.now(), mirrorKey: mKey, sourceKey: 'router', data: data
							});
							self.onIndexLoaded(data, 'router', false);
						} else {
							tryProxyNext();
						}
					});
			}).catch(function () {
				if (seq !== self.indexLoadSeq) return;
				tryProxyNext();
			});
		}
		tryProxyNext();
	},

	onIndexLoaded: function (data, sourceKey, fromCache, opts) {
		opts = opts || {};
		this.iconIndex = data;
		if (!opts.preserveFilter) {
			this.activeGroup = 'ALL';
			this.activeCat = 'ALL';
		} else {
			var cats = Array.isArray(data.categories) ? data.categories : [];
			if (this.activeGroup !== 'ALL' && !cats.some(function (c) { return c.group === this.activeGroup; }, this)) {
				this.activeGroup = 'ALL';
				this.activeCat = 'ALL';
			} else if (this.activeCat !== 'ALL' && !cats.some(function (c) { return c.id === this.activeCat; }, this)) {
				this.activeCat = 'ALL';
			}
		}
		var ver = data.version ? (' v' + data.version) : '';
		var cacheTag = fromCache ? ' · 已缓存' : '';
		this.setSourceStatus(
			"<span class='ih_status_ok'>已连接: " + escapeHtml(MIRROR_LABELS[sourceKey] || sourceKey) +
			'</span> &nbsp;|&nbsp; 共 <b>' + data.icons.length + '</b> 个图标' + escapeHtml(ver + cacheTag)
		);
		this.renderCategories();
		this.renderRecommendations();
		this.renderIcons();
	},

	renderCategories: function () {
		var box = this.el('ih_cats');
		var subPanel = this.el('ih_subcats_panel');
		var subBox = this.el('ih_subcats');
		if (!box || !subPanel || !subBox) return;
		if (!this.iconIndex) {
			box.innerHTML = '';
			subBox.innerHTML = '';
			subPanel.style.display = 'none';
			return;
		}

		var cats = this.iconIndex.categories || [];
		this.groupCatMap = {};
		var topItems = [];
		var seenGroup = {};

		for (var i = 0; i < cats.length; i++) {
			var c = cats[i];
			var grp = c.group || '';
			if (grp) {
				if (!this.groupCatMap[grp]) this.groupCatMap[grp] = {};
				this.groupCatMap[grp][c.id] = true;
				if (!seenGroup[grp]) {
					seenGroup[grp] = { isGroup: true, id: grp, label: c.group_zh || grp, count: 0, children: [] };
					topItems.push(seenGroup[grp]);
				}
				seenGroup[grp].count += (c.count || 0);
				seenGroup[grp].children.push(c);
			} else {
				topItems.push({ isGroup: false, id: c.id, label: c.zh || c.id, count: c.count || 0 });
			}
		}

		var isAllTop = (this.activeGroup === 'ALL' && this.activeCat === 'ALL');
		var html = "<span class='ih_cat_tab " + (isAllTop ? 'active' : '') + "' data-top-id='ALL' data-top-group='0'>全部</span>";
		for (var j = 0; j < topItems.length; j++) {
			var item = topItems[j];
			var act = item.isGroup ? (this.activeGroup === item.id) : (this.activeGroup === 'ALL' && this.activeCat === item.id);
			var arrow = item.isGroup ? ' ▾' : '';
			html += "<span class='ih_cat_tab" + (act ? ' active' : '') + "' data-top-id='" + escapeHtml(item.id) + "' data-top-group='" + (item.isGroup ? '1' : '0') + "'>" +
				escapeHtml(item.label) + arrow + '</span>';
		}
		box.innerHTML = html;

		if (this.activeGroup !== 'ALL' && seenGroup[this.activeGroup]) {
			var grpObj = seenGroup[this.activeGroup];
			this.el('ih_subcats_title').innerHTML = '选择 <b>' + escapeHtml(grpObj.label) + '</b> 分类（共 ' + grpObj.children.length + ' 个）';
			subBox.className = 'ih_subcats' + (this.subcatsExpanded ? ' expanded' : '');
			var subHtml = "<span class='ih_subcat_tab" + (this.activeCat === 'ALL' ? ' active' : '') + "' data-subcat='ALL'>全部</span>";
			for (var k = 0; k < grpObj.children.length; k++) {
				var sc = grpObj.children[k];
				var sAct = (this.activeCat === sc.id) ? ' active' : '';
				subHtml += "<span class='ih_subcat_tab" + sAct + "' data-subcat='" + escapeHtml(sc.id) + "'>" + escapeHtml(sc.zh || sc.id) + '</span>';
			}
			subBox.innerHTML = subHtml;
			subPanel.style.display = 'block';
			var btn = this.el('ih_subcats_toggle');
			if (btn) {
				var needsExpand = subBox.scrollHeight > 60;
				btn.style.display = needsExpand ? '' : 'none';
				btn.textContent = this.subcatsExpanded ? '收起分类' : ('展开全部 ' + grpObj.children.length + ' 个');
			}
		} else {
			subBox.innerHTML = '';
			subPanel.style.display = 'none';
		}
	},

	onThumbError: function (imgEl) {
		if (!imgEl) return;
		var rel = imgEl.getAttribute('data-rel') || '';
		var curMirror = imgEl.getAttribute('data-mirror') || this.activeMirrorKey || 'fastly';
		var triedAttr = imgEl.getAttribute('data-tried') || '';
		var triedMap = {};
		if (triedAttr) {
			var parts = triedAttr.split(',');
			for (var p = 0; p < parts.length; p++) {
				if (parts[p]) triedMap[parts[p]] = true;
			}
		}
		if (curMirror) triedMap[curMirror] = true;

		var customEl = this.el('ih_custom_mirror');
		var custom = ((customEl && customEl.value) || this.cfg.custom_mirror || '').trim();
		var fallbacks = [];
		if (custom) fallbacks.push('custom');
		fallbacks = fallbacks.concat(['fastly', 'gcore', 'cdn', 'ghfast', 'ghproxy', 'raw']);

		var nextMirror = '';
		for (var i = 0; i < fallbacks.length; i++) {
			if (!triedMap[fallbacks[i]]) {
				nextMirror = fallbacks[i];
				break;
			}
		}
		if (rel && nextMirror) {
			triedMap[nextMirror] = true;
			imgEl.setAttribute('data-tried', Object.keys(triedMap).join(','));
			imgEl.setAttribute('data-mirror', nextMirror);
			imgEl.src = this.buildAssetUrl(nextMirror, rel);
			return;
		}

		imgEl.removeAttribute('data-rel');
		imgEl.onerror = null;
		imgEl.style.opacity = '0.55';
		imgEl.src = FALLBACK_SVG_URI;

		this.thumbFailCount++;
		if (!this.autoHealDone && this.thumbFailCount >= 6) {
			this.autoHealDone = true;
			this.setSourceStatus("<span class='ih_status_warn'>缩略图批量失效，正在自动刷新最新图标索引...</span>");
			this.loadIconIndex(true, { isAutoHeal: true, bypassCdnCache: true, preferFreshOrigin: true });
		}
	},

	renderIcons: function () {
		var grid = this.el('ih_icon_grid');
		if (!grid || !this.iconIndex || !Array.isArray(this.iconIndex.icons)) return;
		this.thumbFailCount = 0;
		var kw = (this.el('ih_icon_search').value || '').trim().toLowerCase();
		var tokens = kw ? kw.split(/\s+/) : [];
		var list = this.iconIndex.icons;
		var grpSet = (this.activeGroup !== 'ALL') ? (this.groupCatMap[this.activeGroup] || {}) : null;
		this.filteredIcons = [];

		for (var i = 0; i < list.length; i++) {
			var ic = list[i];
			if (this.activeCat !== 'ALL') {
				if (ic.cat !== this.activeCat) continue;
			} else if (grpSet) {
				if (!grpSet[ic.cat]) continue;
			}
			if (tokens.length > 0) {
				var hay = (ic.name + ' ' + ic.cat + ' ' + (ic.py || '')).toLowerCase();
				var matched = true;
				for (var t = 0; t < tokens.length; t++) {
					if (hay.indexOf(tokens[t]) === -1) { matched = false; break; }
				}
				if (!matched) continue;
			}
			this.filteredIcons.push({ rawIdx: i, ic: ic });
		}

		this.el('ih_match_count').textContent = '命中 ' + this.filteredIcons.length + ' 个';
		this.renderedCount = 0;
		grid.scrollTop = 0;
		if (this.filteredIcons.length === 0) {
			grid.innerHTML = "<div class='ih_empty'>没有匹配到相关图标，试试拼音缩写或切换分类。</div>";
			return;
		}
		grid.innerHTML = '';
		this.appendMoreIcons();
	},

	appendMoreIcons: function () {
		if (this.renderedCount >= this.filteredIcons.length) return;
		var grid = this.el('ih_icon_grid');
		if (!grid) return;
		var oldMore = this.el('ih_more_wrap');
		if (oldMore && oldMore.parentNode) oldMore.parentNode.removeChild(oldMore);

		var nextEnd = Math.min(this.filteredIcons.length, this.renderedCount + ICON_PAGE_SIZE);
		var mirror = this.activeMirrorKey || 'fastly';
		var html = [];
		for (var i = this.renderedCount; i < nextEnd; i++) {
			var entry = this.filteredIcons[i];
			var ic = entry.ic;
			var url = this.buildAssetUrl(mirror, ic.thumb);
			html.push(
				"<div class='ih_icon_card' data-icon-idx='" + entry.rawIdx + "' title='" + escapeHtml(ic.cat + ' / ' + ic.name) + "'>" +
				"<div class='ih_icon_frame'><img loading='lazy' data-rel='" + escapeHtml(ic.thumb) + "' data-mirror='" + escapeHtml(mirror) + "' data-tried='" + escapeHtml(mirror) + "' src='" + escapeHtml(url) + "' /></div>" +
				"<div class='ih_icon_name'>" + escapeHtml(ic.name) + '</div></div>'
			);
		}
		this.renderedCount = nextEnd;

		if (this.renderedCount < this.filteredIcons.length) {
			html.push(
				"<div id='ih_more_wrap' class='ih_more_wrap'>" +
				"<button type='button' class='ih_btn_mini' data-action='load-more'>加载更多 (已显示 " + this.renderedCount + ' / ' + this.filteredIcons.length + ')</button></div>'
			);
		}
		grid.insertAdjacentHTML('beforeend', html.join(''));
		if (this.renderedCount < this.filteredIcons.length && grid.clientHeight > 0 && grid.scrollHeight <= grid.clientHeight + 20) {
			this.appendMoreIcons();
		}
	},

	renderRecommendations: function () {
		var bar = this.el('ih_rec_bar');
		if (!bar) return;
		var searchVal = (this.el('ih_icon_search') && this.el('ih_icon_search').value || '').trim();
		if (searchVal || this.activeGroup !== 'ALL' || this.activeCat !== 'ALL' || !this.iconIndex || !Array.isArray(this.iconIndex.icons) || !this.selectedMac) {
			bar.style.display = 'none';
			bar.innerHTML = '';
			return;
		}
		var target = this.getSelectedClient();
		if (!target) {
			bar.style.display = 'none';
			bar.innerHTML = '';
			return;
		}

		var exactDot = [], noSpace = [], tokens = [];
		var dotSeen = {}, nsSeen = {}, tokSeen = {};
		function mergeFrom(src) {
			var res = extractRecommendTokens(src);
			for (var a = 0; a < res.exactDot.length; a++) {
				if (!dotSeen[res.exactDot[a]]) { dotSeen[res.exactDot[a]] = true; exactDot.push(res.exactDot[a]); }
			}
			for (var b = 0; b < res.noSpace.length; b++) {
				if (!nsSeen[res.noSpace[b]]) { nsSeen[res.noSpace[b]] = true; noSpace.push(res.noSpace[b]); }
			}
			for (var c = 0; c < res.tokens.length; c++) {
				var item = res.tokens[c];
				if (!tokSeen[item.tok]) { tokSeen[item.tok] = true; tokens.push(item); }
			}
		}
		mergeFrom(target.name);
		if (target.hostname && target.hostname !== target.name) mergeFrom(target.hostname);
		if (exactDot.length === 0 && noSpace.length === 0 && tokens.length === 0) {
			bar.style.display = 'none';
			bar.innerHTML = '';
			return;
		}

		var scored = [];
		var list = this.iconIndex.icons;
		for (var i = 0; i < list.length; i++) {
			var ic = list[i];
			var nameLow = (ic.name || '').toLowerCase();
			var nameNoSpace = nameLow.replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '');
			var hayLow = nameLow + ' ' + (ic.cat || '').toLowerCase() + ' ' + (ic.py || '').toLowerCase();
			var score = 0;
			for (var d = 0; d < exactDot.length; d++) if (nameLow.indexOf(exactDot[d]) !== -1) score += 20;
			for (var n = 0; n < noSpace.length; n++) if (nameNoSpace.indexOf(noSpace[n]) !== -1) score += 10;
			for (var t = 0; t < tokens.length; t++) {
				var tok = tokens[t].tok, hint = tokens[t].hint;
				if (nameLow.indexOf(tok) !== -1) {
					if (hint > 0) score += hint;
					else if (EDITION_TIE_TOKENS[tok]) score += 1;
					else if (GENERIC_BRAND_TOKENS[tok]) score += 2;
					else if (/[a-z]/.test(tok) && /\d/.test(tok)) score += 8;
					else score += (tok.length >= 4 ? 5 : 3);
				} else if (hayLow.indexOf(tok) !== -1) {
					score += 1;
				}
			}
			if (score > 0) scored.push({ rawIdx: i, ic: ic, score: score });
		}
		if (scored.length === 0) { bar.style.display = 'none'; bar.innerHTML = ''; return; }
		scored.sort(function (a, b) {
			return (b.score !== a.score) ? (b.score - a.score) : (a.ic.name.length - b.ic.name.length);
		});

		var picked = [], seenModels = {};
		for (var p = 0; p < scored.length && picked.length < 6; p++) {
			var cand = scored[p];
			var baseModel = String(cand.ic.name || '').replace(/\s*\([^)]*\)\s*$/, '').trim().toLowerCase();
			if (baseModel && seenModels[baseModel]) continue;
			if (baseModel) seenModels[baseModel] = true;
			picked.push(cand);
		}

		var mirror = this.activeMirrorKey || 'fastly';
		var html = "<span class='ih_rec_label'>猜你想用:</span>";
		for (var k = 0; k < picked.length; k++) {
			var item = picked[k];
			var url = this.buildAssetUrl(mirror, item.ic.thumb);
			html += "<span class='ih_rec_chip' data-icon-idx='" + item.rawIdx + "' title='" + escapeHtml(item.ic.cat + ' / ' + item.ic.name) + "'>" +
				"<img data-rel='" + escapeHtml(item.ic.thumb) + "' data-mirror='" + escapeHtml(mirror) + "' data-tried='" + escapeHtml(mirror) + "' src='" + escapeHtml(url) + "' />" +
				'<span>' + escapeHtml(item.ic.name) + '</span></span>';
		}
		bar.innerHTML = html;
		bar.style.display = 'flex';
	},

	syncQuickstartAlias: function (mac12, newName) {
		if (!this.lanInfo.hasQuickstart) return Promise.resolve({ skipped: true });
		var devId = 'mac:' + formatMac(mac12).toLowerCase();
		return fetch('/cgi-bin/luci/istore/lanctrl/v2/device-profile/', {
			method: 'POST',
			credentials: 'same-origin',
			headers: { 'Content-Type': 'application/json;charset=utf-8' },
			body: JSON.stringify({
				deviceId: devId,
				idempotencyKey: devId + ':profile:' + Date.now(),
				action: 'patch',
				alias: newName
			})
		}).then(function (r) {
			return r.ok ? r.json() : { ok: false, status: r.status };
		}).catch(function () {
			return { ok: false };
		});
	},

	submitIconToRouter: function (targetMac, dataUri, iconName, newName) {
		var self = this;
		if (dataUri.length > 65536) {
			this.applyBusy = false;
			this.showToast('图标编码体积过大 (' + dataUri.length + 'B)，请将尺寸调为 96x96 或 64x64', 'err');
			return;
		}
		callSaveIcon(targetMac, dataUri).then(function (res) {
			if (!res || !res.ok) {
				self.applyBusy = false;
				self.showToast('写入图标失败: ' + ((res && res.error) || '未知错误'), 'err');
				return;
			}
			var kb = (dataUri.length / 1024).toFixed(1);
			var newUrl = '/luci-static/iconhub/usericons/' + res.icon_file + '?v=' + (res.icon_v || Date.now());
			for (var i = 0; i < self.clientsList.length; i++) {
				if (self.clientsList[i].mac === targetMac) {
					self.clientsList[i].hasIcon = true;
					self.clientsList[i].iconUrl = newUrl;
					break;
				}
			}
			self.renderClients();

			if (newName) {
				self.showToast('图标已写入，正在同步修改设备名为「' + newName + '」...', 'info');
				Promise.all([
					callSaveClientMeta(targetMac, '1', newName, 'keep', ''),
					self.syncQuickstartAlias(targetMac, newName)
				]).then(function (mres) {
					self.applyBusy = false;
					if (!mres[0] || !mres[0].ok) {
						self.showToast('图标已应用，但修改名称失败: ' + ((mres[0] && mres[0].error) || '未知错误'), 'err');
						return;
					}
					self.refreshClients();
					self.showToast('已应用「' + iconName + '」(' + kb + 'KB) 并将设备改名为「' + newName + '」。', 'ok');
				}).catch(function (err) {
					self.applyBusy = false;
					self.showToast('图标已应用，但修改名称异常: ' + (err && err.message || err), 'err');
				});
			} else {
				self.applyBusy = false;
				self.showToast('已将「' + iconName + '」(' + kb + 'KB) 应用到 ' + formatMac(targetMac) + '。', 'ok');
			}
		}).catch(function (err) {
			self.applyBusy = false;
			self.showToast('提交写入失败: ' + (err && err.message || err), 'err');
		});
	},

	fallbackProxyAndApply: function (ic, imgUrl, mirrorHint, targetMac, targetSize, iconName, newName) {
		var self = this;
		var urlList = [];
		var seenUrl = {};
		function pushUrl(u) {
			if (u && !seenUrl[u]) { seenUrl[u] = true; urlList.push(u); }
		}
		pushUrl(imgUrl);
		var chain = this.getProxyMirrorChain(mirrorHint);
		for (var i = 0; i < chain.length; i++) {
			if (ic && ic.thumb) pushUrl(this.buildAssetUrl(chain[i], ic.thumb));
		}

		this.showToast('直连跨域受限，正在通过路由器中转拉取「' + iconName + '」...', 'info');
		var idx = 0;
		function tryNextProxy() {
			if (idx >= urlList.length) {
				self.applyBusy = false;
				self.showToast('路由器中转拉取失败: 所有镜像均不可达', 'err');
				return;
			}
			var candUrl = urlList[idx++];
			callProxyFetch(candUrl).then(function (res) {
				if (!res || !res.ok || !res.b64) {
					tryNextProxy();
					return;
				}
				var dataUri = 'data:' + detectMimeFromB64(res.b64) + ';base64,' + res.b64;
				var localImg = new Image();
				localImg.onload = function () {
					try {
						var outUri = encodeImageElementToDataUri(localImg, targetSize);
						self.submitIconToRouter(targetMac, outUri, iconName, newName);
					} catch (e) {
						self.applyBusy = false;
						self.showToast('图片 Canvas 处理失败: ' + e.message, 'err');
					}
				};
				localImg.onerror = function () {
					tryNextProxy();
				};
				localImg.src = dataUri;
			}).catch(function () {
				tryNextProxy();
			});
		}
		tryNextProxy();
	},

	executeApplyCatalogIcon: function (ic, imgUrl, mirrorHint, targetMac, targetSize, newName) {
		var self = this;
		this.applyBusy = true;
		this.showToast('正在编码并应用「' + ic.name + '」...', 'info');
		var img = new Image();
		img.crossOrigin = 'anonymous';
		img.onload = function () {
			try {
				var dataUri = encodeImageElementToDataUri(img, targetSize);
				self.submitIconToRouter(targetMac, dataUri, ic.name, newName);
			} catch (e) {
				self.fallbackProxyAndApply(ic, imgUrl, mirrorHint, targetMac, targetSize, ic.name, newName);
			}
		};
		img.onerror = function () {
			self.fallbackProxyAndApply(ic, imgUrl, mirrorHint, targetMac, targetSize, ic.name, newName);
		};
		img.src = imgUrl;
	},

	openApplyIconModal: function (iconIdx) {
		if (this.applyBusy) return;
		if (!this.selectedMac) {
			this.showToast('请先在左侧点击选择一台设备', 'err');
			return;
		}
		var ic = this.iconIndex && this.iconIndex.icons[iconIdx];
		if (!ic) return;
		var targetMac = this.selectedMac;
		var mirror = this.activeMirrorKey || 'fastly';
		var imgUrl = this.buildAssetUrl(mirror, ic.thumb);
		this.pendingApplyIcon = { iconIdx: iconIdx, ic: ic, imgUrl: imgUrl, mirror: mirror, targetMac: targetMac };

		var target = this.getClientByMac(targetMac);
		var pBox = this.el('ih_apply_preview_box');
		if (pBox) pBox.className = 'ih_apply_preview_box' + (this.previewRound ? ' round' : '');
		var pImg = this.el('ih_apply_preview_img');
		if (pImg) {
			pImg.style.opacity = '';
			pImg.removeAttribute('data-retry');
			pImg.setAttribute('data-rel', ic.thumb || '');
			pImg.setAttribute('data-mirror', mirror);
			pImg.setAttribute('data-tried', mirror);
			pImg.src = imgUrl;
		}
		this.el('ih_apply_target_name').textContent = target ? target.name : formatMac(targetMac);
		var metaParts = [];
		if (target && target.hostname && target.hostname !== target.name) metaParts.push('主机名: ' + target.hostname);
		if (target && target.ip && target.ip !== '-') metaParts.push('IP: ' + target.ip);
		metaParts.push('MAC: ' + formatMac(target ? target.mac : targetMac));
		this.el('ih_apply_target_meta').textContent = metaParts.join(' · ');

		var preName = String(ic.name || '').replace(/[<>"'\\;|]/g, '').trim();
		this.el('ih_apply_name').value = preName;
		this.onApplyNameInput();
		this.showApplyErr('');
		this.el('ih_apply_modal').style.display = 'flex';
	},

	closeApplyIconModal: function () {
		var m = this.el('ih_apply_modal');
		if (m) m.style.display = 'none';
		this.pendingApplyIcon = null;
		this.showApplyErr('');
	},

	showApplyErr: function (msg) {
		var box = this.el('ih_apply_err');
		if (!box) return;
		box.textContent = msg || '';
		box.style.display = msg ? 'block' : 'none';
	},

	onApplyNameInput: function () {
		var val = (this.el('ih_apply_name').value || '').trim();
		var b = utf8ByteLen(val);
		var cnt = this.el('ih_apply_name_cnt');
		if (cnt) {
			cnt.textContent = b + ' / 64 字节';
			cnt.style.color = (b > 64) ? '#ef4444' : '';
		}
		this.showApplyErr('');
	},

	confirmApplyCatalogIcon: function (alsoRename) {
		if (this.applyBusy || !this.pendingApplyIcon || !this.pendingApplyIcon.targetMac) return;
		var ic = this.pendingApplyIcon.ic;
		var targetMac = this.pendingApplyIcon.targetMac;
		var effMirror = this.pendingApplyIcon.mirror || this.activeMirrorKey || 'fastly';
		var pImg = this.el('ih_apply_preview_img');
		if (pImg && pImg.getAttribute('data-rel') && pImg.getAttribute('data-mirror')) {
			effMirror = pImg.getAttribute('data-mirror');
		}
		var imgUrl = (ic && ic.thumb) ? this.buildAssetUrl(effMirror, ic.thumb) : this.pendingApplyIcon.imgUrl;
		var newName = '';
		if (alsoRename) {
			newName = (this.el('ih_apply_name').value || '').trim();
			if (!newName) {
				this.showApplyErr('请输入设备名称，或点击「仅应用图标」');
				return;
			}
			if (/[<>"'\\;|]/.test(newName)) {
				this.showApplyErr('设备名称不能包含 < > " \' \\ ; | 等特殊字符');
				return;
			}
			if (utf8ByteLen(newName) > 64) {
				this.showApplyErr('设备名称超过 64 字节限制，请精简后再试');
				return;
			}
		}
		var targetSize = parseInt(this.el('ih_icon_size').value, 10) || 128;
		this.closeApplyIconModal();
		this.executeApplyCatalogIcon(ic, imgUrl, effMirror, targetMac, targetSize, newName);
	},

	validateLanStaticIp: function (ip, excludeMac) {
		var ipStr = String(ip || '').trim();
		var ipU = ipToUint32(ipStr);
		if (ipU === null) return '请输入合法的 IPv4 地址，例如 192.168.50.28';
		var firstOct = (ipU >>> 24) & 255;
		if (firstOct === 0 || firstOct === 127 || firstOct >= 224) return '请输入合法的局域网单播 IPv4 地址';
		if (this.lanInfo.ip) {
			var lanU = ipToUint32(this.lanInfo.ip);
			var maskU = ipToUint32(this.lanInfo.mask || '255.255.255.0');
			if (lanU !== null && maskU !== null) {
				var netU = (lanU & maskU) >>> 0;
				var ipNetU = (ipU & maskU) >>> 0;
				var bcastU = (netU | ((~maskU) >>> 0)) >>> 0;
				if (ipNetU !== netU) return '绑定 IP 必须与路由器 LAN 网段 (' + this.lanInfo.ip + ') 一致';
				if (ipU === lanU || ipU === netU || ipU === bcastU) return '不能绑定路由器网关、网络地址或广播地址';
			}
		}
		for (var i = 0; i < this.clientsList.length; i++) {
			var c = this.clientsList[i];
			if (c.mac !== excludeMac && c.isStatic && c.staticIp === ipStr) {
				return '该 IP 已被 ' + c.name + ' (' + formatMac(c.mac) + ') 静态绑定';
			}
		}
		return '';
	},

	showEditErr: function (msg) {
		var el = this.el('ih_edit_err');
		if (!el) return;
		el.textContent = msg || '';
		el.style.display = msg ? 'block' : 'none';
	},

	openEditClientModal: function () {
		if (this.applyBusy) return;
		var target = this.getSelectedClient();
		if (!target) {
			this.showToast('请先在左侧点击选择一台设备', 'err');
			return;
		}
		this.editTargetMac = target.mac;
		var macFmt = formatMac(target.mac);
		var metaRows = [
			"<div class='ih_meta_row'><span class='ih_meta_k'>MAC 地址</span><span class='ih_meta_v'>" + macFmt + '</span></div>'
		];
		if (target.hostname && target.hostname !== target.name) {
			metaRows.push("<div class='ih_meta_row'><span class='ih_meta_k'>原始主机名</span><span class='ih_meta_v'>" + escapeHtml(target.hostname) + '</span></div>');
		}
		if (target.isStatic && target.staticIp && target.staticIp !== '-') {
			if (target.ip === target.staticIp) {
				metaRows.push("<div class='ih_meta_row'><span class='ih_meta_k'>当前 IP</span><span class='ih_meta_v'>" + escapeHtml(target.ip) + "<span class='ih_meta_badge ih_meta_badge_ok'>已静态绑定</span></span></div>");
			} else {
				metaRows.push("<div class='ih_meta_row'><span class='ih_meta_k'>当前 IP</span><span class='ih_meta_v'>" + escapeHtml(target.ip) + '</span></div>');
				metaRows.push("<div class='ih_meta_row'><span class='ih_meta_k'>静态绑定</span><span class='ih_meta_v'>" + escapeHtml(target.staticIp) + "<span class='ih_meta_badge ih_meta_badge_warn'>待续租生效</span></span></div>");
			}
		} else {
			metaRows.push("<div class='ih_meta_row'><span class='ih_meta_k'>当前 IP</span><span class='ih_meta_v'>" + escapeHtml(target.ip) + "<span class='ih_meta_badge ih_meta_badge_dyn'>动态分配</span></span></div>");
		}
		this.el('ih_edit_meta').innerHTML = metaRows.join('');

		this.editOrigNameInput = target.alias || ((target.name === macFmt) ? '' : target.name);
		this.el('ih_edit_name').value = this.editOrigNameInput;
		this.onEditNameInput();

		var dhcpChk = this.el('ih_edit_dhcp_enable');
		var dhcpIpInput = this.el('ih_edit_dhcp_ip');
		dhcpChk.checked = !!target.isStatic;

		var prefillIp = (target.staticIp && target.staticIp !== '-' && ipToUint32(target.staticIp) !== null)
			? target.staticIp
			: ((target.ip && ipToUint32(target.ip) !== null && target.ip !== '0.0.0.0') ? target.ip : '');
		dhcpIpInput.value = dhcpChk.checked ? prefillIp : '';
		dhcpIpInput.disabled = !dhcpChk.checked;

		var segHint = this.lanInfo.ip ? ('LAN 网段 ' + this.lanInfo.ip + ' / ' + this.lanInfo.mask + '；') : '';
		var ignoreHint = this.lanInfo.dhcpIgnored
			? '当前 LAN 口已关闭 DHCP 服务（旁路由），仍可写入 /etc/config/dhcp 静态条目，仅当本机启用 DHCP 时生效。'
			: '写入 UCI /etc/config/dhcp 并平滑重载 dnsmasq，不会断网。';
		this.el('ih_edit_dhcp_hint').textContent = segHint + ignoreHint;
		this.el('ih_edit_save_btn').disabled = false;
		this.showEditErr('');
		this.el('ih_edit_modal').style.display = 'flex';
	},

	closeEditClientModal: function () {
		var m = this.el('ih_edit_modal');
		if (m) m.style.display = 'none';
		this.editTargetMac = '';
		this.showEditErr('');
	},

	onEditNameInput: function () {
		var val = (this.el('ih_edit_name').value || '').trim();
		var bytes = utf8ByteLen(val);
		var cntEl = this.el('ih_edit_name_cnt');
		if (cntEl) {
			cntEl.textContent = bytes + ' / 64 字节';
			cntEl.style.color = (bytes > 64) ? '#ef4444' : 'var(--ih-text-muted)';
		}
		this.showEditErr('');
	},

	onEditDhcpToggle: function () {
		var chk = this.el('ih_edit_dhcp_enable').checked;
		var ipInput = this.el('ih_edit_dhcp_ip');
		ipInput.disabled = !chk;
		if (chk && !ipInput.value.trim()) {
			var target = this.getClientByMac(this.editTargetMac);
			if (target) {
				var cand = (target.staticIp && target.staticIp !== '-' && ipToUint32(target.staticIp) !== null) ? target.staticIp : target.ip;
				if (cand && ipToUint32(cand) !== null && cand !== '0.0.0.0') ipInput.value = cand;
			}
		}
		this.showEditErr('');
	},

	saveEditClientModal: function () {
		var self = this;
		if (this.applyBusy) return;
		var target = this.getClientByMac(this.editTargetMac);
		if (!target) { this.closeEditClientModal(); return; }

		var rawName = (this.el('ih_edit_name').value || '').trim();
		if (/[<>"'\\;|]/.test(rawName)) {
			this.showEditErr('设备名称不能包含 < > " \' \\ ; | 等特殊字符');
			return;
		}
		if (utf8ByteLen(rawName) > 64) {
			this.showEditErr('设备名称超过 64 字节限制');
			return;
		}

		var wantBind = this.el('ih_edit_dhcp_enable').checked;
		var wantIp = (this.el('ih_edit_dhcp_ip').value || '').trim();
		if (wantBind) {
			var ipErr = this.validateLanStaticIp(wantIp, target.mac);
			if (ipErr) { this.showEditErr(ipErr); return; }
		}

		var nameChanged = (rawName !== this.editOrigNameInput);
		var dhcpMode = 'keep';
		if (wantBind && (!target.isStatic || wantIp !== target.staticIp)) {
			dhcpMode = 'bind';
		} else if (!wantBind && target.isStatic) {
			dhcpMode = 'unbind';
		}

		if (!nameChanged && dhcpMode === 'keep') {
			this.closeEditClientModal();
			this.showToast('未修改设备名称或 DHCP 绑定配置。', 'info');
			return;
		}

		var saveBtn = this.el('ih_edit_save_btn');
		saveBtn.disabled = true;
		this.applyBusy = true;
		this.showEditErr('');

		var tasks = [
			callSaveClientMeta(target.mac, nameChanged ? '1' : '0', rawName, dhcpMode, dhcpMode === 'bind' ? wantIp : '')
		];
		if (nameChanged) {
			tasks.push(this.syncQuickstartAlias(target.mac, rawName));
		}

		Promise.all(tasks).then(function (results) {
			self.applyBusy = false;
			saveBtn.disabled = false;
			var r0 = results[0];
			if (!r0 || !r0.ok) {
				var errCode = (r0 && r0.error) || 'SAVE_FAILED';
				self.showEditErr('保存失败: ' + mapMetaErrorText(errCode));
				return;
			}
			self.closeEditClientModal();
			self.showToast(dhcpMode !== 'keep' ? '已保存设备设置并重载 dnsmasq。' : '已更新设备名称。', 'ok');
			self.refreshClients();
		}).catch(function (err) {
			self.applyBusy = false;
			saveBtn.disabled = false;
			self.showEditErr('保存请求异常: ' + (err && err.message || err));
		});
	},

	onLocalFileChange: function (inputEl) {
		var self = this;
		var file = inputEl && inputEl.files && inputEl.files[0];
		if (!file) return;
		var targetMac = this.selectedMac;
		if (!targetMac) {
			this.showToast('请先在左侧选择一台设备', 'err');
			return;
		}
		this.uploadTargetMac = targetMac;
		this.uploadFileName = (file.name || '本地图标').replace(/\.[^.]+$/, '');
		var reader = new FileReader();
		reader.onload = function (ev) {
			if (self.uploadTargetMac !== targetMac) return;
			var img = new Image();
			img.onload = function () {
				if (self.uploadTargetMac !== targetMac) return;
				self.uploadImageEl = img;
				var target = self.getClientByMac(targetMac);
				self.el('ih_up_target_label').textContent = target ? (target.name + ' (' + formatMac(target.mac) + ')') : formatMac(targetMac);
				self.el('ih_up_fill_bg').checked = true;
				self.el('ih_up_scale').value = '78';
				self.el('ih_up_scale_val').textContent = '78%';
				self.el('ih_up_preview_box').className = 'ih_upload_preview_box' + (self.previewRound ? ' round' : '');
				self.updateUploadPreview();
				self.el('ih_upload_modal').style.display = 'flex';
			};
			img.onerror = function () { self.showToast('无法识别所选图片格式', 'err'); };
			img.src = ev.target.result;
		};
		reader.readAsDataURL(file);
	},

	updateUploadPreview: function () {
		if (!this.uploadImageEl) return;
		var canvas = this.el('ih_up_canvas');
		var ctx = canvas.getContext('2d');
		var fill = this.el('ih_up_fill_bg').checked;
		var scalePct = parseInt(this.el('ih_up_scale').value, 10) || 78;
		this.el('ih_up_scale_val').textContent = scalePct + '%';

		var size = 128;
		if (fill) {
			ctx.fillStyle = '#F3F3F5';
			ctx.fillRect(0, 0, size, size);
		} else {
			ctx.clearRect(0, 0, size, size);
		}
		var iw = this.uploadImageEl.naturalWidth || this.uploadImageEl.width || size;
		var ih = this.uploadImageEl.naturalHeight || this.uploadImageEl.height || size;
		var box = size * (scalePct / 100);
		var s = Math.min(box / iw, box / ih);
		var dw = Math.max(1, Math.round(iw * s));
		var dh = Math.max(1, Math.round(ih * s));
		ctx.drawImage(this.uploadImageEl, Math.floor((size - dw) / 2), Math.floor((size - dh) / 2), dw, dh);
	},

	closeUploadModal: function () {
		var m = this.el('ih_upload_modal');
		if (m) m.style.display = 'none';
		this.uploadImageEl = null;
		this.uploadTargetMac = '';
	},

	confirmUploadModal: function () {
		var mac = this.uploadTargetMac;
		if (!this.uploadImageEl || !mac || this.applyBusy) return;
		var targetSize = parseInt(this.el('ih_icon_size').value, 10) || 128;
		var fill = this.el('ih_up_fill_bg').checked;
		var scalePct = parseInt(this.el('ih_up_scale').value, 10) || 78;
		var uri = encodeImageElementToDataUri(this.uploadImageEl, targetSize, {
			fillBg: fill ? '#F3F3F5' : '',
			fillRatio: scalePct / 100
		});
		var label = this.uploadFileName || '本地图标';
		this.closeUploadModal();
		this.applyBusy = true;
		this.submitIconToRouter(mac, uri, label, '');
	},

	deleteSelectedIcon: function () {
		var self = this;
		var targetMac = this.selectedMac;
		if (!targetMac || this.applyBusy) return;
		if (!window.confirm('确认清除设备 ' + formatMac(targetMac) + ' 的自定义图标并恢复默认吗？')) return;
		this.applyBusy = true;
		callDeleteIcon(targetMac).then(function (res) {
			self.applyBusy = false;
			if (!res || !res.ok) {
				self.showToast('恢复默认失败: ' + ((res && res.error) || '未知错误'), 'err');
				return;
			}
			for (var i = 0; i < self.clientsList.length; i++) {
				if (self.clientsList[i].mac === targetMac) {
					self.clientsList[i].hasIcon = false;
					self.clientsList[i].iconUrl = '';
					break;
				}
			}
			self.renderClients();
			self.showToast('已恢复默认图标。', 'ok');
		}).catch(function (err) {
			self.applyBusy = false;
			self.showToast('恢复默认请求失败: ' + (err && err.message || err), 'err');
		});
	},

	saveSettings: function (reloadCatalog) {
		var self = this;
		var repo = this.el('ih_repo').value.trim() || 'Rabbit-Spec/ASUS_Router_Icon';
		var branch = this.el('ih_branch').value.trim() || 'main';
		var mirror = this.el('ih_mirror').value || 'auto';
		var customMirror = this.el('ih_custom_mirror').value.trim();
		var iconSize = this.el('ih_icon_size').value || '128';
		var qsHook = this.el('ih_qs_hook').checked ? '1' : '0';
		var statusHook = this.el('ih_status_hook').checked ? '1' : '0';

		this.cfg = {
			version: this.cfg.version || '0.0.3',
			repo: repo, branch: branch, mirror: mirror,
			custom_mirror: customMirror, icon_size: iconSize,
			quickstart_hook: qsHook, luci_status_hook: statusHook,
			has_quickstart: !!this.cfg.has_quickstart,
			detected_themes: Array.isArray(this.cfg.detected_themes) ? this.cfg.detected_themes : []
		};
		this.showToast('正在保存配置...', 'info');
		callSaveConfig(repo, branch, mirror, customMirror, iconSize, qsHook, statusHook).then(function (res) {
			if (res && res.ok) {
				self.showToast('配置已保存并应用。', 'ok');
				if (reloadCatalog) self.loadIconIndex(true);
			} else {
				self.showToast('保存配置失败', 'err');
			}
		}).catch(function (err) {
			self.showToast('保存配置失败: ' + (err && err.message || err), 'err');
		});
	},

	bindEvents: function () {
		var self = this;
		var root = this.rootEl;

		root.addEventListener('click', function (ev) {
			var t = ev.target;
			if (!t) return;

			var filterEl = t.closest('[data-cfilter]');
			if (filterEl) {
				self.clientFilterMode = filterEl.getAttribute('data-cfilter') || 'all';
				self.renderClients();
				return;
			}

			var clientEl = t.closest('[data-select-mac]');
			if (clientEl) {
				var nextMac = clientEl.getAttribute('data-select-mac');
				if (nextMac === self.selectedMac) return;
				self.selectedMac = nextMac;
				var rows = root.querySelectorAll('.ih_client_item[data-select-mac]');
				for (var ri = 0; ri < rows.length; ri++) {
					rows[ri].classList.toggle('active', rows[ri].getAttribute('data-select-mac') === nextMac);
				}
				self.updateSelectedBar();
				self.renderRecommendations();
				return;
			}

			var topEl = t.closest('[data-top-id]');
			if (topEl) {
				var id = topEl.getAttribute('data-top-id');
				var isGrp = topEl.getAttribute('data-top-group') === '1';
				if (id === 'ALL') { self.activeGroup = 'ALL'; self.activeCat = 'ALL'; }
				else if (isGrp) { self.activeGroup = id; self.activeCat = 'ALL'; }
				else { self.activeGroup = 'ALL'; self.activeCat = id; }
				self.renderCategories();
				self.renderRecommendations();
				self.renderIcons();
				return;
			}

			var subEl = t.closest('[data-subcat]');
			if (subEl) {
				self.activeCat = subEl.getAttribute('data-subcat') || 'ALL';
				self.renderCategories();
				self.renderRecommendations();
				self.renderIcons();
				return;
			}

			var cardEl = t.closest('[data-icon-idx]');
			if (cardEl) {
				var idx = parseInt(cardEl.getAttribute('data-icon-idx'), 10);
				if (!isNaN(idx)) self.openApplyIconModal(idx);
				return;
			}

			var actEl = t.closest('[data-action]');
			if (actEl) {
				var act = actEl.getAttribute('data-action');
				if (act === 'refresh-catalog') self.loadIconIndex(true);
				else if (act === 'toggle-settings') {
					var box = self.el('ih_settings_box');
					box.style.display = (box.style.display === 'none') ? 'block' : 'none';
				}
				else if (act === 'save-settings') self.saveSettings(true);
				else if (act === 'refresh-clients') self.refreshClients();
				else if (act === 'clear-client-search') {
					self.el('ih_client_search').value = '';
					self.el('ih_client_search_clear').style.display = 'none';
					self.renderClients();
				}
				else if (act === 'clear-icon-search') {
					if (self.searchTimer) { clearTimeout(self.searchTimer); self.searchTimer = null; }
					self.el('ih_icon_search').value = '';
					self.el('ih_icon_search_clear').style.display = 'none';
					self.renderRecommendations();
					self.renderIcons();
				}
				else if (act === 'edit-client') self.openEditClientModal();
				else if (act === 'delete-icon') self.deleteSelectedIcon();
				else if (act === 'upload-local') {
					if (!self.selectedMac) { self.showToast('请先在左侧选择一台设备', 'err'); return; }
					var inp = self.el('ih_local_file');
					inp.value = '';
					inp.click();
				}
				else if (act === 'toggle-shape') {
					self.previewRound = !self.previewRound;
					self.el('ih_icon_grid').classList.toggle('round-preview', self.previewRound);
					actEl.textContent = self.previewRound ? '预览: 圆形' : '预览: 圆角';
				}
				else if (act === 'scroll-left') self.el('ih_cats').scrollBy({ left: -180, behavior: 'smooth' });
				else if (act === 'scroll-right') self.el('ih_cats').scrollBy({ left: 180, behavior: 'smooth' });
				else if (act === 'toggle-subcats') {
					self.subcatsExpanded = !self.subcatsExpanded;
					self.renderCategories();
				}
				else if (act === 'load-more') self.appendMoreIcons();
				else if (act === 'router-index') self.loadIndexViaRouter();
				else if (act === 'hide-toast') self.el('ih_toast').style.display = 'none';
				else if (act === 'close-upload') self.closeUploadModal();
				else if (act === 'confirm-upload') self.confirmUploadModal();
				else if (act === 'close-edit') self.closeEditClientModal();
				else if (act === 'save-edit') self.saveEditClientModal();
				else if (act === 'close-apply') self.closeApplyIconModal();
				else if (act === 'apply-icon-only') self.confirmApplyCatalogIcon(false);
				else if (act === 'apply-icon-rename') self.confirmApplyCatalogIcon(true);
			}
		});

		root.addEventListener('error', function (ev) {
			if (ev.target && ev.target.tagName === 'IMG' && ev.target.hasAttribute('data-rel')) {
				self.onThumbError(ev.target);
			}
		}, true);

		this.el('ih_mirror').addEventListener('change', function () {
			if (this.value === 'custom') {
				self.el('ih_settings_box').style.display = 'block';
				var cInp = self.el('ih_custom_mirror');
				if (!(cInp && cInp.value.trim())) {
					if (cInp) cInp.focus();
					self.showToast('请先填写自定义加速前缀，再点击「保存并应用」', 'info');
					return;
				}
			}
			self.saveSettings(true);
		});

		this.el('ih_client_search').addEventListener('input', function () {
			self.el('ih_client_search_clear').style.display = this.value ? 'block' : 'none';
			self.renderClients();
		});

		this.el('ih_icon_search').addEventListener('input', function () {
			self.el('ih_icon_search_clear').style.display = this.value ? 'block' : 'none';
			if (self.searchTimer) clearTimeout(self.searchTimer);
			self.searchTimer = setTimeout(function () {
				self.searchTimer = null;
				self.renderRecommendations();
				self.renderIcons();
			}, 120);
		});

		this.el('ih_cats').addEventListener('wheel', function (e) {
			if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
				e.preventDefault();
				this.scrollLeft += e.deltaY;
			}
		}, { passive: false });

		this.el('ih_icon_grid').addEventListener('scroll', function () {
			if (self.renderedCount < self.filteredIcons.length && (this.scrollTop + this.clientHeight >= this.scrollHeight - 80)) {
				self.appendMoreIcons();
			}
		});

		this.el('ih_local_file').addEventListener('change', function () { self.onLocalFileChange(this); });
		this.el('ih_up_fill_bg').addEventListener('change', function () { self.updateUploadPreview(); });
		this.el('ih_up_scale').addEventListener('input', function () { self.updateUploadPreview(); });

		this.el('ih_edit_name').addEventListener('input', function () { self.onEditNameInput(); });
		this.el('ih_edit_dhcp_enable').addEventListener('change', function () { self.onEditDhcpToggle(); });
		this.el('ih_edit_dhcp_ip').addEventListener('input', function () { self.showEditErr(''); });

		this.el('ih_apply_name').addEventListener('input', function () { self.onApplyNameInput(); });
		this.el('ih_apply_name').addEventListener('keydown', function (e) {
			if (e && e.key === 'Enter') { e.preventDefault(); self.confirmApplyCatalogIcon(true); }
		});

		document.addEventListener('keydown', function (ev) {
			if (ev && ev.key === 'Escape' && !self.applyBusy) {
				if (self.el('ih_apply_modal').style.display === 'flex') self.closeApplyIconModal();
				else if (self.el('ih_edit_modal').style.display === 'flex') self.closeEditClientModal();
				else if (self.el('ih_upload_modal').style.display === 'flex') self.closeUploadModal();
			}
		});

		var masks = [
			{ id: 'ih_upload_modal', close: function () { self.closeUploadModal(); } },
			{ id: 'ih_edit_modal', close: function () { self.closeEditClientModal(); } },
			{ id: 'ih_apply_modal', close: function () { self.closeApplyIconModal(); } }
		];
		masks.forEach(function (item) {
			var maskEl = self.el(item.id);
			if (!maskEl) return;
			maskEl.addEventListener('mousedown', function (ev) {
				maskEl._ihMaskDown = (ev.target === maskEl);
			});
			maskEl.addEventListener('click', function (ev) {
				var ok = maskEl._ihMaskDown;
				maskEl._ihMaskDown = false;
				if (ok && ev.target === maskEl && !self.applyBusy) item.close();
			});
		});
	},

	render: function (data) {
		var cfgRes = data[0] || {};
		var clientsRes = data[1] || {};

		this.cfg = {
			version: cfgRes.version || '0.0.3',
			repo: cfgRes.repo || 'Rabbit-Spec/ASUS_Router_Icon',
			branch: cfgRes.branch || 'main',
			mirror: cfgRes.mirror || 'auto',
			custom_mirror: cfgRes.custom_mirror || '',
			icon_size: cfgRes.icon_size || '128',
			quickstart_hook: cfgRes.quickstart_hook !== undefined ? String(cfgRes.quickstart_hook) : '1',
			luci_status_hook: cfgRes.luci_status_hook !== undefined ? String(cfgRes.luci_status_hook) : '1',
			has_quickstart: !!cfgRes.has_quickstart,
			detected_themes: Array.isArray(cfgRes.detected_themes) ? cfgRes.detected_themes : []
		};

		var wrap = E('div', { class: 'ih_wrap' });
		wrap.innerHTML = [
			"<link rel='stylesheet' href='/luci-static/iconhub/iconhub.css?v=2' />",
			"<div class='ih_header'>",
			"  <div class='ih_header_left'>",
			"    <img class='ih_header_logo ih_logo_light' src='/luci-static/iconhub/logo.png' alt='IconHub' />",
			"    <img class='ih_header_logo ih_logo_dark' src='/luci-static/iconhub/logo-dark.png' alt='IconHub' />",
			"    <div>",
			"      <div class='ih_title_row'>",
			"        <span class='ih_title'>IconHub 图标补完计划</span>",
			"        <span id='ih_ver_badge'></span>",
			"      </div>",
			"      <div class='ih_desc'>自定义设备图标、设备备注与 DHCP 静态绑定；自动同步至 iStoreOS 终端管理与 LuCI 状态概览。</div>",
			"    </div>",
			"  </div>",
			"</div>",
			"<div id='ih_dhcp_warn' class='ih_notice_warn'></div>",
			"<div class='ih_bar'>",
			"  <span>加速源:</span>",
			"  <select id='ih_mirror' class='ih_select'>",
			"    <option value='auto'>自动选择</option>",
			"    <option value='fastly'>jsDelivr (Fastly)</option>",
			"    <option value='gcore'>jsDelivr (Gcore)</option>",
			"    <option value='cdn'>jsDelivr (默认)</option>",
			"    <option value='ghfast'>ghfast.top 反代</option>",
			"    <option value='ghproxy'>gh-proxy.com 反代</option>",
			"    <option value='raw'>GitHub Raw 直连</option>",
			"    <option value='custom'>自定义加速前缀</option>",
			"  </select>",
			"  <span id='ih_source_status' style='flex:1;min-width:140px;'>初始化中...</span>",
			"  <button type='button' class='ih_btn_mini' data-action='refresh-catalog'>刷新图标库</button>",
			"  <button type='button' class='ih_btn_mini' data-action='toggle-settings'>仓库与联动设置</button>",
			"</div>",
			"<div id='ih_settings_box' class='ih_settings_card' style='display:none;'>",
			"  <div class='ih_settings_head'>",
			"    <span>图库源、编码尺寸与系统联动设置</span>",
			"    <span style='font-size:11px;font-weight:normal;color:var(--ih-text-muted);'>优先导出 WebP 格式以兼顾透明背景与小体积</span>",
			"  </div>",
			"  <div class='ih_settings_body'>",
			"    <div class='ih_field'>",
			"      <label>GitHub 仓库 / 分支</label>",
			"      <div class='ih_field_row'>",
			"        <input type='text' id='ih_repo' class='ih_input' style='flex:1;min-width:140px;' />",
			"        <span>/</span>",
			"        <input type='text' id='ih_branch' class='ih_input' style='width:80px;' />",
			"      </div>",
			"    </div>",
			"    <div class='ih_field'>",
			"      <label>写入图标尺寸</label>",
			"      <div class='ih_field_row'>",
			"        <select id='ih_icon_size' class='ih_select' style='flex:1;'>",
			"          <option value='128'>128 x 128（清晰，推荐）</option>",
			"          <option value='96'>96 x 96（更省闪存空间）</option>",
			"          <option value='64'>64 x 64（极小体积）</option>",
			"        </select>",
			"        <button type='button' class='ih_btn ih_btn_primary' data-action='save-settings'>保存并应用</button>",
			"      </div>",
			"    </div>",
			"    <div class='ih_field ih_field_full'>",
			"      <label>自定义加速前缀</label>",
			"      <input type='text' id='ih_custom_mirror' class='ih_input' style='width:100%;' placeholder='如 https://ghfast.top 或支持 {url} 占位符的代理模板' />",
			"    </div>",
			"    <div class='ih_field ih_field_full'>",
			"      <label>系统集成联动</label>",
			"      <div class='ih_field_row'>",
			"        <label style='display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-weight:normal;color:var(--ih-text);'>",
			"          <input type='checkbox' id='ih_qs_hook' /> 同步图标到 iStoreOS QuickStart 终端管理与首页卡片",
			"        </label>",
			"        <label style='display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-weight:normal;color:var(--ih-text);'>",
			"          <input type='checkbox' id='ih_status_hook' /> 同步图标与备注到所有已安装主题（状态概览 / 终端列表 / 详情页）",
			"        </label>",
			"      </div>",
			"      <div id='ih_detected_themes' style='margin-top:4px;font-size:11px;color:var(--ih-text-muted);'></div>",
			"    </div>",
			"  </div>",
			"</div>",
			"<div id='ih_workspace' class='ih_workspace'>",
			"  <div id='ih_panel_left' class='ih_panel_left'>",
			"    <div class='ih_panel_head'>",
			"      <div class='ih_panel_title'><span>局域网设备</span><button type='button' class='ih_btn_mini' data-action='refresh-clients'>刷新</button></div>",
			"      <div class='ih_search_wrap'>",
			"        <input type='text' id='ih_client_search' class='ih_search' placeholder='搜索设备名 / IP / MAC...' />",
			"        <span id='ih_client_search_clear' class='ih_search_clear' data-action='clear-client-search' title='清空'>×</span>",
			"      </div>",
			"      <div id='ih_client_filters' class='ih_client_filters'></div>",
			"    </div>",
			"    <div id='ih_client_list' class='ih_client_list'></div>",
			"    <div class='ih_selected_bar'><span id='ih_selected_info'>读取中...</span></div>",
			"  </div>",
			"  <div id='ih_panel_right' class='ih_panel_right'>",
			"    <div class='ih_panel_head'>",
			"      <div class='ih_target_bar'>",
			"        <div class='ih_target_left'>",
			"          <div id='ih_target_avatar' class='ih_target_avatar'>无</div>",
			"          <div id='ih_target_name' class='ih_target_text'>请先在左侧选择一台设备</div>",
			"        </div>",
			"        <div class='ih_target_actions'>",
			"          <button type='button' id='ih_edit_btn_top' class='ih_btn_mini' style='display:none;' data-action='edit-client'>编辑设备 / DHCP</button>",
			"          <button type='button' id='ih_del_btn_top' class='ih_btn_mini ih_btn_danger' style='display:none;' data-action='delete-icon'>还原默认</button>",
			"          <button type='button' class='ih_btn_mini' data-action='upload-local'>上传本地图</button>",
			"          <button type='button' id='ih_shape_btn' class='ih_btn_mini' data-action='toggle-shape'>预览: 圆角</button>",
			"          <span id='ih_match_count' style='font-size:11px;color:var(--ih-text-muted);white-space:nowrap;'></span>",
			"        </div>",
			"      </div>",
			"      <div class='ih_search_wrap'>",
			"        <input type='text' id='ih_icon_search' class='ih_search' placeholder='搜索图标（中文、英文、全拼、首字母，如 stjqr / m30s）...' />",
			"        <span id='ih_icon_search_clear' class='ih_search_clear' data-action='clear-icon-search' title='清空'>×</span>",
			"      </div>",
			"      <div class='ih_cats_wrap'>",
			"        <span class='ih_scroll_btn' data-action='scroll-left' title='向左滚动'>‹</span>",
			"        <div id='ih_cats' class='ih_cats'></div>",
			"        <span class='ih_scroll_btn' data-action='scroll-right' title='向右滚动'>›</span>",
			"      </div>",
			"      <div id='ih_subcats_panel' class='ih_subcats_panel' style='display:none;'>",
			"        <div class='ih_subcats_head'><span id='ih_subcats_title'>选择厂商</span><button type='button' id='ih_subcats_toggle' class='ih_btn_mini' data-action='toggle-subcats'>展开全部</button></div>",
			"        <div id='ih_subcats' class='ih_subcats'></div>",
			"      </div>",
			"      <div id='ih_rec_bar' class='ih_rec_bar'></div>",
			"    </div>",
			"    <div id='ih_icon_grid' class='ih_icon_grid'></div>",
			"  </div>",
			"</div>",
			"<div id='ih_toast' class='ih_toast' data-action='hide-toast' title='点击关闭'></div>",
			"<input type='file' id='ih_local_file' accept='image/*' style='display:none;' />",
			"<div id='ih_upload_modal' class='ih_modal_mask'>",
			"  <div class='ih_modal'>",
			"    <div class='ih_modal_head'><span>本地图标裁切并应用</span><button type='button' class='ih_btn_mini' data-action='close-upload'>关闭</button></div>",
			"    <div class='ih_modal_body'>",
			"      <div id='ih_up_preview_box' class='ih_upload_preview_box'><canvas id='ih_up_canvas' width='128' height='128'></canvas></div>",
			"      <div class='ih_modal_opt'><span style='color:var(--ih-text-muted);'>目标设备:</span><b id='ih_up_target_label' style='overflow:hidden;text-overflow:ellipsis;white-space:nowrap;'></b></div>",
			"      <div class='ih_modal_opt'><label style='display:flex;align-items:center;gap:6px;cursor:pointer;'><input type='checkbox' id='ih_up_fill_bg' checked='checked' /><span>填充浅灰底 (#F3F3F5)</span></label></div>",
			"      <div class='ih_modal_opt'><span>缩放比例:</span><input type='range' id='ih_up_scale' min='60' max='100' value='78' style='flex:1;' /><span id='ih_up_scale_val' style='width:36px;text-align:right;'>78%</span></div>",
			"    </div>",
			"    <div class='ih_modal_foot'><button type='button' class='ih_btn' data-action='close-upload'>取消</button><button type='button' class='ih_btn ih_btn_primary' data-action='confirm-upload'>保存应用</button></div>",
			"  </div>",
			"</div>",
			"<div id='ih_edit_modal' class='ih_modal_mask'>",
			"  <div class='ih_modal'>",
			"    <div class='ih_modal_head'><span>编辑设备名称与 DHCP 绑定</span><button type='button' class='ih_btn_mini' data-action='close-edit'>关闭</button></div>",
			"    <div class='ih_modal_body'>",
			"      <div id='ih_edit_meta' class='ih_edit_meta'></div>",
			"      <div class='ih_edit_group'>",
			"        <div class='ih_edit_label_row'><label for='ih_edit_name'>设备名称 / 备注</label><span id='ih_edit_name_cnt'>0 / 64 字节</span></div>",
			"        <input type='text' id='ih_edit_name' class='ih_input' style='width:100%;' placeholder='支持中文备注；若为纯英文主机名将同步写入 DHCP 条目' />",
			"      </div>",
			"      <div class='ih_edit_group'>",
			"        <div class='ih_modal_opt' style='margin-bottom:6px;'><label style='display:flex;align-items:center;gap:6px;cursor:pointer;font-weight:600;'><input type='checkbox' id='ih_edit_dhcp_enable' /><span>启用 DHCP 静态 IP 绑定</span></label></div>",
			"        <input type='text' id='ih_edit_dhcp_ip' class='ih_input' style='width:100%;' placeholder='例如 192.168.50.28' />",
			"        <div id='ih_edit_dhcp_hint' class='ih_edit_hint'></div>",
			"      </div>",
			"      <div id='ih_edit_err' class='ih_edit_err'></div>",
			"    </div>",
			"    <div class='ih_modal_foot'><button type='button' class='ih_btn' data-action='close-edit'>取消</button><button type='button' id='ih_edit_save_btn' class='ih_btn ih_btn_primary' data-action='save-edit'>保存设置</button></div>",
			"  </div>",
			"</div>",
			"<div id='ih_apply_modal' class='ih_modal_mask'>",
			"  <div class='ih_modal'>",
			"    <div class='ih_modal_head'><span>应用设备图标</span><button type='button' class='ih_btn_mini' data-action='close-apply'>关闭</button></div>",
			"    <div class='ih_modal_body'>",
			"      <div class='ih_apply_preview_row'>",
			"        <div id='ih_apply_preview_box' class='ih_apply_preview_box'><img id='ih_apply_preview_img' src='' alt='' /></div>",
			"        <div class='ih_apply_target_info'><div style='font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' id='ih_apply_target_name'></div><div class='ih_apply_sub' id='ih_apply_target_meta'></div></div>",
			"      </div>",
			"      <div class='ih_edit_group' style='margin-bottom:4px;'>",
			"        <div class='ih_edit_label_row'><label for='ih_apply_name'>同步修改设备名称</label><span id='ih_apply_name_cnt'>0 / 64 字节</span></div>",
			"        <input type='text' id='ih_apply_name' class='ih_input' style='width:100%;' placeholder='输入应用后的设备名称' />",
			"        <div class='ih_edit_hint'>支持中英文与空格；检测到 QuickStart 时将自动同步终端管理显示名称。</div>",
			"      </div>",
			"      <div id='ih_apply_err' class='ih_edit_err'></div>",
			"    </div>",
			"    <div class='ih_modal_foot'><button type='button' class='ih_btn' data-action='close-apply'>取消</button><button type='button' class='ih_btn' data-action='apply-icon-only'>仅应用图标</button><button type='button' class='ih_btn ih_btn_primary' data-action='apply-icon-rename'>应用图标并改名</button></div>",
			"  </div>",
			"</div>"
		].join('\n');

		this.rootEl = wrap;

		ensureHeaderStyles();
		var verBadge = this.el('ih_ver_badge');
		if (verBadge && verBadge.parentNode) {
			verBadge.parentNode.replaceChild(createGithubVersionLink(this.cfg.version, ICONHUB_REPO_URL), verBadge);
		}

		this.el('ih_repo').value = this.cfg.repo;
		this.el('ih_branch').value = this.cfg.branch;
		this.el('ih_mirror').value = this.cfg.mirror;
		this.el('ih_custom_mirror').value = this.cfg.custom_mirror;
		this.el('ih_icon_size').value = this.cfg.icon_size;
		this.el('ih_qs_hook').checked = (this.cfg.quickstart_hook !== '0');
		this.el('ih_status_hook').checked = (this.cfg.luci_status_hook !== '0');

		var themeInfoEl = this.el('ih_detected_themes');
		if (themeInfoEl) {
			var parts = [];
			if (this.cfg.has_quickstart) parts.push('QuickStart');
			if (this.cfg.detected_themes.length > 0) parts = parts.concat(this.cfg.detected_themes);
			themeInfoEl.textContent = parts.length > 0
				? ('当前已自动适配界面：' + parts.join('、'))
				: '未检测到额外主题，仅使用独立管理界面';
		}

		if (this.cfg.mirror === 'custom') {
			this.el('ih_settings_box').style.display = 'block';
		}

		this.applyThemeContrast();
		this.watchThemeChanges();
		this.bindEvents();
		this.ingestClientPayload(clientsRes);
		var self = this;
		setTimeout(function () { self.loadIconIndex(false); }, 0);

		return wrap;
	}
});
