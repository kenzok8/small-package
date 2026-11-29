// SPDX-License-Identifier: Apache-2.0

'use strict';
'require baseclass';

// Shared region definitions and routing scenarios (portable to luci-app-honk).
const REGIONS = [
	{ code: 'HK', label: 'HK · 香港', regex: 'HK|Hong\\s*Kong|香港|港' },
	{ code: 'TW', label: 'TW · 台湾', regex: 'TW|Taiwan|台湾|台|新北|台北|彰化' },
	{ code: 'JP', label: 'JP · 日本', regex: 'JP|Japan|日本|东京|大阪|埼玉' },
	{ code: 'SG', label: 'SG · 新加坡', regex: 'SG|Singapore|新加坡|狮城' },
	{ code: 'US', label: 'US · 美国', regex: 'US|United\\s*States|美国|美|硅谷|洛杉矶|西雅图|圣何塞' },
	{ code: 'KR', label: 'KR · 韩国', regex: 'KR|Korea|韩国|首尔|韩' },
	{ code: 'DE', label: 'DE · 德国', regex: 'DE|Germany|德国|法兰克福' },
	{ code: 'UK', label: 'UK · 英国', regex: 'UK|GB|Britain|英国|伦敦' }
];

const REGION_MAP = {};
REGIONS.forEach(function(item) {
	REGION_MAP[item.code] = item;
});

function detectRegion(name) {
	const text = String(name || '');
	for (let i = 0; i < REGIONS.length; i++) {
		if (new RegExp(REGIONS[i].regex, 'i').test(text))
			return REGIONS[i].code;
	}
	return 'OTHER';
}

function regionRegexForCodes(codes) {
	const parts = [];
	(Array.isArray(codes) ? codes : []).forEach(function(code) {
		const item = REGION_MAP[String(code || '').toUpperCase()];
		if (item)
			parts.push(item.regex);
	});
	return parts.join('|');
}

const ROUTING_SCENARIOS = [
	{
		id: 'ai_split',
		groupOption: 'ai_group',
		defaultGroup: 'ai_service',
		rules: [
			'domain(geosite:openai, geosite:anthropic, suffix:claude.ai, suffix:claude.com, suffix:gemini.google.com, suffix:generativelanguage.googleapis.com, suffix:cursor.sh, suffix:cursor.com)'
		]
	},
	{
		id: 'media_split',
		groupOption: 'media_group',
		defaultGroup: 'streaming',
		rules: [
			'domain(geosite:netflix, geosite:disney, geosite:youtube, geosite:spotify, geosite:bahamut)'
		]
	},
	{
		id: 'steam_direct',
		outbound: 'direct',
		rules: [
			'domain(geosite:steam@cn, suffix:steamcontent.com)'
		]
	},
	{
		id: 'block_quic',
		outbound: 'block',
		rules: [
			'l4proto(udp) && dport(443) && !dip(geoip:cn)'
		]
	}
];

const api = {
	REGIONS: REGIONS,
	REGION_MAP: REGION_MAP,
	ROUTING_SCENARIOS: ROUTING_SCENARIOS,
	detectRegion: detectRegion,
	regionRegexForCodes: regionRegexForCodes
};

if (typeof module !== 'undefined' && module.exports)
	module.exports = api;

if (typeof baseclass !== 'undefined')
	return baseclass.extend(api);

return api;
