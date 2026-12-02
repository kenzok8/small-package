// SPDX-License-Identifier: Apache-2.0

import { chmod } from 'fs';
import { urldecode } from 'luci.http';
import { cursor } from 'uci';

function parse_bark_credentials(server) {
	let parts = match(server, /^(https?):\/\/([^\/@?#]+)@([^\/@%?#]+)(\/[^?#]*)?$/i);
	if (!parts || match(server, /[[:space:][:cntrl:]\\]/))
		return null;

	let userinfo = parts[2];
	if (index(replace(userinfo, /%[0-9a-f]{2}/gi, ''), '%') >= 0 ||
	    match(userinfo, /%([01][0-9a-f]|7f)/i))
		return null;

	let separator = index(userinfo, ':');
	let user = urldecode(separator < 0 ? userinfo : substr(userinfo, 0, separator), false);
	let password = separator < 0 ? '' : urldecode(substr(userinfo, separator + 1), false);
	if (!user || match(user, /[:[:cntrl:]]/) || match(password, /[[:cntrl:]]/))
		return null;

	return { server: lc(parts[1]) + '://' + parts[3] + (parts[4] ?? ''), user, password };
}

let config_dir = ARGV[0];
let u = cursor(config_dir, ARGV[1]);
let credentials = parse_bark_credentials(u.get('pushbot', 'pushbot', 'bark_srv') ?? '');
if (!credentials)
	die('PushBot: check the address and credentials of the legacy Bark server before migration.');

if (!chmod(config_dir + '/pushbot', 0o600))
	die('PushBot: cannot protect Bark credentials.');

let options = {
	bark_srv: credentials.server,
	bark_basic_user: credentials.user,
	bark_basic_password: credentials.password,
	bark_basic_enable: '1',
	bark_srv_enable: '1',
	bark_srv_migrated: '1'
};
for (let key, value in options) {
	if (!u.set('pushbot', 'pushbot', key, value))
		die('PushBot: cannot migrate the legacy Bark configuration.');
}
if (!u.commit('pushbot'))
	die('PushBot: cannot commit the legacy Bark migration.');
