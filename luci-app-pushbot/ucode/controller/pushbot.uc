// Copyright 2022-2025 tty228 <tty228@yeah.net> zzsj0928
// Licensed to the public under the Apache License 2.0.

import { popen, open, readfile, access, chmod, mkdir, error } from 'fs';
import { cursor } from 'uci';
import { translate } from 'luci.core';

/* ── helper: bytes formatting ── */
function format_bytes(n) {
	n = +n || 0;
	if (n > 1073741824) return sprintf("%.2f G", n / 1073741824);
	if (n > 1048576)  return sprintf("%.2f M", n / 1048576);
	if (n > 1024)     return sprintf("%.2f K", n / 1024);
	return sprintf("%d B", n);
}

/* ── helper: shell-safe quoting ── */
function sq(s) {
	return "'" + replace(s, /'/g, "'\\''") + "'";
}

/* ── helper: uci commit ── */
function uci_commit(conf) {
	return system("/sbin/uci -q commit " + conf);
}

/* 与主程序一致：永久且开启持久化才使用持久文件。 */
function ip_blacklist_path(timeout, persist) {
	if (persist == null || persist == "" || persist == "undefined" || persist == "null")
		persist = "1";
	return "" + (timeout ?? "") == "0" && "" + persist == "1"
		? "/usr/bin/pushbot/api/ip_blacklist" : "/tmp/pushbot/ip_blacklist";
}

function validate_bark_settings(data, previous, secrets) {
	let value = name => name in data ? data[name] : previous[name];
	let setting_error = (field, message) => ({ ok: false, field, error: message });
	if (value('bark_level') == "critical" && data.bark_volume != null && data.bark_volume != "" &&
	    (type(data.bark_volume) != 'string' || !match(data.bark_volume, /^(10|[0-9])$/)))
		return setting_error('bark_volume', translate("Enter an integer from 0 to 10."));
	if (value('bark_archive') != "0" && data.bark_report_ttl != null && data.bark_report_ttl != "" &&
	    (type(data.bark_report_ttl) != 'string' || !match(data.bark_report_ttl, /^[1-9][0-9]*$/)))
		return setting_error('bark_report_ttl', translate("Enter a positive number of seconds."));
	if ('bark_report_id' in data && (type(data.bark_report_id) != 'string' || length(data.bark_report_id) > 64))
		return setting_error('bark_report_id', translate("Use a report ID of at most 64 bytes."));
	if (secrets.key != null && secrets.key != "" &&
	    (type(secrets.key) != 'string' || !(length(secrets.key) in [16, 24, 32]) || !match(secrets.key, /^[ -~]+$/)))
		return setting_error('bark_encryption_key', translate("Enter a 16, 24, or 32 character ASCII encryption key."));
	if (data.bark_basic_user != null &&
	    (type(data.bark_basic_user) != 'string' || match(data.bark_basic_user, /[:[:cntrl:]]/)))
		return setting_error('bark_basic_user', translate("Enter a username without colons or control characters."));
	if (secrets.password != null && (type(secrets.password) != 'string' || match(secrets.password, /[[:cntrl:]]/)))
		return setting_error('bark_basic_password', translate("Enter a password without control characters."));
	if ('bark_basic_enable' in data && !(data.bark_basic_enable in ["0", "1"]))
		return setting_error('bark_basic_enable', translate("Invalid HTTP Basic authentication setting."));

	let server = value('bark_srv');
	let mode = value('bark_srv_enable');
	let username = value('bark_basic_user');
	let basic_enabled = value('bark_basic_enable') == "1";
	if (mode == "1" || (!mode && server)) {
		if (!server)
			return setting_error('bark_srv', translate("Enter the self-hosted Bark server address."));
		let parsed = type(server) == 'string' && match(server, /^(https?):\/\/([^\/@%\s?#]+)(\/[^?#]*)?$/);
		if (!parsed || match(server, /[[:space:][:cntrl:]\\]/))
			return setting_error('bark_srv', translate("Enter a valid Bark server address starting with http:// or https://."));
		if (basic_enabled) {
			if (!username)
				return setting_error('bark_basic_user', translate("Enter the HTTP Basic username."));
			if (parsed[1] != 'https')
				return setting_error('bark_srv', translate("HTTP Basic authentication requires an HTTPS server address."));
			if (match(lc(parsed[2]), /^api\.day\.app\.?(:[0-9]+)?$/))
				return setting_error('bark_srv', translate("Turn off self-hosting to use the public Bark server."));
		}
		if (username && previous.bark_basic_password && !secrets.password && !secrets.clear_basic &&
		    (replace(server, /\/$/, '') != replace(previous.bark_srv ?? '', /\/$/, '') ||
		     username != previous.bark_basic_user)) {
			if (basic_enabled)
				return setting_error('bark_basic_password', translate("Enter the password for the new Bark server or username."));
			return setting_error('bark_srv', translate("Open HTTP Basic authentication to clear or replace the saved password before saving."));
		}
	}
	if (value('bark_encryption') == "1") {
		if (secrets.clear_key)
			return setting_error('bark_encryption', translate("Turn off push encryption before clearing the saved key."));
		if (!secrets.key && !previous.bark_encryption_key)
			return setting_error('bark_encryption_key', translate("Enter the Bark encryption key."));
		if (!access("/usr/bin/pushbot-bark-crypto", "x"))
			return setting_error('bark_encryption_key', translate("Install pushbot-bark-crypto to enable Bark push encryption."));
	}
	return null;
}

function bark_test_result(code) {
	switch (code) {
	case 'accepted': return { ok: true, accepted: true };
	case 'missing_server': return { ok: false, field: 'bark_srv', error: translate("Enter the self-hosted Bark server address.") };
	case 'invalid_server': return { ok: false, field: 'bark_srv', error: translate("Enter a valid Bark server address starting with http:// or https://.") };
	case 'missing_basic_user': return { ok: false, field: 'bark_basic_user', error: translate("Enter the HTTP Basic username.") };
	case 'basic_requires_https': return { ok: false, field: 'bark_srv', error: translate("HTTP Basic authentication requires an HTTPS server address.") };
	case 'public_basic': return { ok: false, field: 'bark_srv', error: translate("Turn off self-hosting to use the public Bark server.") };
	case 'missing_token': return { ok: false, field: 'bark_token', error: translate("Enter the Bark device token.") };
	case 'missing_key': return { ok: false, field: 'bark_encryption_key', error: translate("Enter the Bark encryption key.") };
	case 'invalid_key': return { ok: false, field: 'bark_encryption_key', error: translate("Enter a 16, 24, or 32 character ASCII encryption key.") };
	case 'missing_crypto': return { ok: false, field: 'bark_encryption_key', error: translate("Install pushbot-bark-crypto to enable Bark push encryption.") };
	case 'auth_failed': return { ok: false, field: 'bark_basic_password', error: translate("Bark authentication failed. Check the username and password.") };
	case 'connection_failed': return { ok: false, field: 'bark_srv', error: translate("Could not connect to Bark. Check the server address and network.") };
	case 'too_long': return { ok: false, error: translate("The Bark message is too large. Shorten it or use compact mode.") };
	case 'rejected': return { ok: false, field: 'bark_token', error: translate("Bark rejected the push or one of the devices. Check the device tokens.") };
	default: return { ok: false, error: translate("Bark test failed. Check the PushBot log.") };
	}
}

return {

	act_status: function() {
		let f = popen("pgrep -f pushbot/pushbot", "r");
		let out = "";
		if (f) { out = f.read("all"); f.close(); }
		http.prepare_content("application/json");
		http.write_json({ running: length(out) > 0 });
	},

	act_client_list: function() {
		let clients = [];
		let usage_map = {};

		/* 流量数据源由 shell 脚本统一探测，直接调 usage list 获取数据 */
		let pf = popen("/usr/bin/pushbot/pushbot usage list 2>/dev/null", "r");
		if (pf) {
			for (let line = pf.read("line"); line; line = pf.read("line")) {
				let m = match(line, /^(\S+)\s+(\S+)/);
				if (m) usage_map[uc(m[1])] = +m[2] || 0;
			}
			pf.close();
		}

		/* 读取脚本探测的数据源类型 */
		let traffic_src = "wrtbw";
		try { let v = readfile("/tmp/pushbot/traffic_source"); if (v && trim(v) === "nlbw") traffic_src = "nlbw"; } catch(e) {}

		let f = open("/tmp/pushbot/ipAddress", "r");
		if (f) {
			for (let l = f.read("line"); l; l = f.read("line")) {
				l = replace(l, /\s+$/, "");
				if (length(l) > 0) {
					let m = match(l, /^(\S+)\s+(\S+)\s+(\S+)\s+(\S+)/);
					if (m) {
						let now = time();
						let up = +m[4] || 0;
						let mac = uc(m[2]);
						push(clients, {
							ip:       m[1] ?? "",
							mac:      mac,
							hostname: m[3] ?? "",
							uptime:   up ? now - up : 0,
							usage:    format_bytes(usage_map[mac] ?? 0)
						});
					}
				}
			}
			f.close();
		}

		http.prepare_content("application/json");
		http.write_json({ src: traffic_src, list: clients });
	},

	act_send_test: function() {
		http.prepare_content("application/json");
		if (cursor().get("pushbot", "pushbot", "jsonpath") == '/usr/bin/pushbot/api/bark.json') {
			// This test can run while Save is restarting the daemon by its absolute command line.
			let test = popen("cd /usr/bin/pushbot && exec ./pushbot test 2>&1", "r");
			let output = test ? test.read("all") : "";
			if (test) test.close();
			let result = match(output ?? "", /(^|\n)BARK_TEST:([a-z_]+)(\n|$)/);
			http.write_json(bark_test_result(result ? result[2] : ""));
			return;
		}
		system("/usr/bin/pushbot/pushbot test >/dev/null 2>&1 &");
		http.write_json({ ok: true });
	},

	act_send_manual: function() {
		system("/usr/bin/pushbot/pushbot send >/dev/null 2>&1 &");
		http.prepare_content("application/json");
		http.write_json({ ok: true });
	},

	act_version: function() {
		let ver = "";
		/* apk (OpenWrt 24.10+): /lib/apk/db/installed */
		let f = popen("awk '/^P:luci-app-pushbot$/{f=1;next} f&&/^V:/{print substr($0,3);exit}' /lib/apk/db/installed 2>/dev/null", "r");
		if (f) { ver = replace(f.read("all"), /\s+/, ""); f.close(); }
		/* opkg (legacy): /usr/lib/opkg/status */
		if (ver == "") {
			f = popen("awk '/^Package: luci-app-pushbot$/{f=1;next} f&&/^Version:/{print $2;exit}' /usr/lib/opkg/status 2>/dev/null", "r");
			if (f) { ver = replace(f.read("all"), /\s+/, ""); f.close(); }
		}
		http.prepare_content("application/json");
		http.write_json({ version: ver });
	},

	act_soc_test: function() {
		system("/usr/bin/pushbot/pushbot soc");
		http.redirect(dispatcher.build_url("admin", "services", "pushbot"));
	},

	act_soc_result: function() {
		let fallback = translate('No output') ?? 'No output';
		let f = popen("cat /tmp/pushbot/soc_tmp 2>/dev/null || echo '" + fallback + "'", "r");
		if (f) {
			http.write(f.read("all"));
			f.close();
		}
	},

	/* 即时获取 IPv4/IPv6（用于 IPv4/IPv6 变更通知的实时预览输出）：
	 *   type = 4|6, mode = iface|url
	 *   iface 模式：读指定接口地址；仅私网时输出地址并标注"非公网IP"
	 *   url 模式：随机起点换列表内其他 URL 最多 3 次，带 --interface 适配多 WAN
	 * 返回纯文本（获取失败时返回翻译后的失败文案） */
	act_get_ip: function() {
		let ip_type = http.formvalue("type") ?? "4";
		let mode = http.formvalue("mode") ?? "iface";
		let iface = http.formvalue("iface") ?? "";
		let urls  = http.formvalue("url")  ?? "";

		http.prepare_content("text/plain; charset=UTF-8");

		/* 接口名只允许安全字符 */
		iface = replace(iface, /[^A-Za-z0-9_.\-]/g, "");

		/* 私网/链路本地判断 */
		function is_private(ip) {
			if (ip_type == "4") {
				let m = match(ip, /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
				if (!m) return true;
				let a = +m[1], b = +m[2];
				if (a == 10) return true;
				if (a == 172 && b >= 16 && b <= 31) return true;
				if (a == 192 && b == 168) return true;
				if (a == 169 && b == 254) return true;  /* link-local */
				if (a == 127) return true;              /* loopback */
				if (a == 100 && b >= 64 && b <= 127) return true;  /* CGNAT */
				return false;
			}
			if (match(ip, /^fe80:/i)) return true;       /* link-local */
			if (match(ip, /^fc/i) || match(ip, /^fd/i)) return true;  /* ULA */
			if (ip == "::1") return true;
			return false;
		}

		function run(cmd) {
			let f = popen(cmd + " 2>/dev/null", "r");
			if (f) {
				let out = f.read("all");
				f.close();
				return replace(out, /[\r\n]+$/, "");
			}
			return "";
		}

		let ip = "";
		let api_note = "";
		if (mode == "iface" && iface != "") {
			if (ip_type == "4") {
				ip = run("/sbin/ifconfig " + sq(iface) +
					" | awk '/inet addr/ {print $2}' | awk -F: '{print $2}'" +
					" | grep -oE '[0-9]{1,3}\\.[0-9]{1,3}\\.[0-9]{1,3}\\.[0-9]{1,3}' | head -n1");
			}
			else {
				ip = run("ip addr show " + sq(iface) +
					" | grep -v deprecated | grep -A1 'inet6 [^f:]'" +
					" | sed -nr ':a;N;s#^ +inet6 ([a-f0-9:]+)/.+? scope global .*? valid_lft ([0-9]+sec) .*#\\2 \\1#p;ta'" +
					" | sort -nr | head -n1 | awk '{print $2}'");
			}
		}
		else if (mode == "url") {
			/* 与脚本 get_hostipv4/get_hostipv6 一致：随机起点，失败换列表内另一个，最多 3 次 */
			let lines = [];
			for (let l in split(urls, /\r?\n/)) {
				let t = replace(l, /\s+/, "");
				if (length(t) > 0) push(lines, t);
			}
			if (length(lines) > 0) {
				/* 出口策略：显式接口为 LAN(私网) 时走默认路由（如单臂路由），
				   WAN(公网) 或多 WAN 场景绑定该接口探测 */
				let bind = "";
				if (iface != "") {
					/* 以 OpenWrt 防火墙区域判定 WAN：接口（或所属逻辑接口）出现在
					   masq=1 的 zone 的 network 列表即视为 WAN。不依赖接口命名
					   （用户可改名）与 IP 私网/公网。 */
					let iswan = run("li=''; if uci -q get network." + sq(iface) + " >/dev/null; then li=" + sq(iface) + "; else for i in $(ubus list 'network.interface.*' 2>/dev/null | sed 's/^network[.]interface[.]//'); do d=$(uci -q get network.$i.device); [ \"$d\" = " + sq(iface) + " ] && li=\"$li $i\"; [ -z \"$d\" ] && d=$(uci -q get network.$i.ifname); [ \"$d\" = " + sq(iface) + " ] && li=\"$li $i\"; l3=$(ubus call network.interface.$i status 2>/dev/null | grep -oE '\"l3_device\": \"[^\"]*\"' | head -1 | cut -d'\"' -f4); [ \"$l3\" = " + sq(iface) + " ] && li=\"$li $i\"; done; fi; found=0; for i in $li; do for z in $(seq 0 20); do n=$(uci -q get firewall.@zone[$z].name); [ -z \"$n\" ] && break; m=$(uci -q get firewall.@zone[$z].masq); zn=$(uci -q get firewall.@zone[$z].network); if [ \"$m\" = \"1\" ]; then case \" $zn \" in *\" $i \"*) found=1; break 2;; esac; fi; done; done; echo \"$found\"");
					if (iswan == "1") bind = " --interface " + sq(iface);
				}
				let start = time() % length(lines);
				let used_api = "";
				for (let i = 0; i < 3 && i < length(lines); i++) {
					let pick = lines[(start + i) % length(lines)];
					let out = run("curl -k -s -" + (ip_type == "4" ? "4" : "6") + bind + " -m 8 " + sq(pick) +
						(ip_type == "4"
							? " | grep -oE '[0-9]{1,3}\\.[0-9]{1,3}\\.[0-9]{1,3}\\.[0-9]{1,3}' | head -n1"
							: " | grep -oE '([\\da-fA-F0-9]{1,4}(:{1,2})){1,15}[\\da-fA-F0-9]{1,4}' | head -n1"));
					if (out != "") { ip = out; used_api = pick; break; }
				}
				/* 记录探测来源，成功结果后追加显示（全角括号，避免破坏前端半角 ( 的非公网判定） */
				if (used_api != "") api_note = "（来自API：" + used_api + "）";
			}
		}

		if (ip == "") {
			http.write(translate('Failed to obtain IP') ?? 'Failed to obtain IP');
			return;
		}
		if (is_private(ip)) {
			let note = translate('Not a public IP') ?? 'Not a public IP';
			http.write(ip + " (" + note + ")" + api_note);
			return;
		}
		http.write(ip + api_note);
	},

	get_log: function() {
		let u = cursor();
		if (u.get("pushbot", "pushbot", "debuglevel") != "1") {
			http.write(translate('Logging disabled') ?? 'Logging disabled');
			return;
		}
		let f = open("/tmp/pushbot/pushbot.log", "r");
		if (f) { http.write(f.read("all")); f.close(); }
	},

	clear_log: function() {
		let f = open("/tmp/pushbot/pushbot.log", "w");
		if (f) { f.write(""); f.close(); }
	},

	act_restart: function() {
		system("/etc/init.d/pushbot restart");
		http.prepare_content("application/json");
		http.write_json({ ok: true });
	},

	act_check_firewall: function() {
		system("/usr/bin/pushbot/pushbot check_firewall >/dev/null 2>&1");
		http.prepare_content("application/json");
		http.write_json({ ok: true });
	},

	act_check_traffic: function() {
		system("/usr/bin/pushbot/pushbot check_traffic >/dev/null 2>&1");
		http.prepare_content("application/json");
		http.write_json({ ok: true });
	},

	act_check_wireless: function() {
		system("/usr/bin/pushbot/pushbot check_wireless >/dev/null 2>&1");
		http.prepare_content("application/json");
		http.write_json({ ok: true });
	},

	/* Bark 加密组件：存在性检测（给状态 pill 用，同步瞬时） */
	act_crypto_status: function() {
		http.prepare_content("application/json");
		http.write_json({ ok: true, installed: access("/usr/bin/pushbot-bark-crypto", "x") });
	},

	/* Bark 加密组件：在线安装（异步，结果落状态文件供轮询） */
	act_install_crypto: function() {
		system("mkdir -p /tmp/pushbot; rm -f /tmp/pushbot/crypto_inst");
		system("( . /usr/bin/pushbot/bark.sh && bark_crypto_install && echo done > /tmp/pushbot/crypto_inst || echo failed > /tmp/pushbot/crypto_inst ) >/dev/null 2>&1 &");
		http.prepare_content("application/json");
		http.write_json({ ok: true });
	},

	/* Bark 加密组件：安装状态轮询 */
	act_crypto_progress: function() {
		let state = "running";
		let r = popen("cat /tmp/pushbot/crypto_inst 2>/dev/null", "r");
		if (r) {
			let v = replace(r.read("all") || "", /\s+/g, "");
			r.close();
			if (v == "done") state = "done";
			else if (v == "failed") state = "failed";
		}
		http.prepare_content("application/json");
		http.write_json({ ok: true, state: state });
	},

	act_get_config: function() {
		let u = cursor();
		let cfg = {};
		let lists = {};
		let files = {};
		let sysinfo = {};

		/* 确保缓存目录存在 */
		system("mkdir -p /tmp/pushbot");

		/* scalar options */
		let scalar_opts = [
			"pushbot_enable","lite_enable","jsonpath","dd_webhook","we_webhook",
			"pp_token","pp_channel","pp_webhook","pp_topic_enable","pp_topic",
			"pushdeer_key","pushdeer_srv_enable","pushdeer_srv","fs_webhook",
			"bark_token","bark_srv_enable","bark_srv","bark_sound",
			"bark_icon_enable","bark_icon","bark_level","device_name",
			"bark_volume","bark_call","bark_url","bark_archive",
			"bark_report_level","bark_report_group","bark_report_ttl","bark_report_id",
			"bark_encryption","bark_basic_enable","bark_basic_user",
			"sleeptime","oui_data","oui_dir","reset_regularly","debuglevel",
			"pushbot_sheep","starttime","endtime","dnd_low_range","macmechanism",
			"pushbot_interface","macmechanism2","crontab","regular_time",
			"regular_time_2","regular_time_3","interval_time","send_title",
			"router_status","router_temp","router_wan","client_list",
			"client_list_traffic",
			"google_check_count","pushbot_up","pushbot_down","table_format",
			"ntfy_srv_enable","ntfy_server","ntfy_topic","ntfy_token_enable","ntfy_token","ntfy_priority","gotify_server","gotify_token","gotify_priority",
			"wxpusher_app_token","wxpusher_uids_enable","wxpusher_uids","wxpusher_topics_enable","wxpusher_topics",
			"cpuload_enable","cpuload","temperature_enable","temperature",
			"client_usage","client_usage_max","client_usage_disturb",
			"pushbot_ipv4","ipv4_interface","pushbot_ipv6","ipv6_interface",
			"web_logged","ssh_logged","web_login_failed","ssh_login_failed","wifi_connected","wifi_auth_failed",
			"login_max_num","web_login_black","ip_black_timeout","ip_black_persist",
			"up_timeout","down_timeout","timeout_retry_count","thread_num",
			"soc_code","pve_host","pve_port","err_enable","err_sheep_enable",
			"network_err_event","system_time_event","autoreboot_time",
			"network_restart_time","public_ip_event","public_ip_retry_count",
			"font_title","font_success","font_fail","font_client","font_module"
		];

		let section = u.get_all("pushbot", "pushbot") ?? {};

		for (let o in scalar_opts) {
			let v = section[o];
			if (v != null) cfg[o] = v;
		}
		if (!cfg.bark_srv_enable) cfg.bark_srv_enable = cfg.bark_srv ? "1" : "0";
		if (cfg.bark_basic_enable == null) cfg.bark_basic_enable = "0";
		cfg.bark_encryption_key_saved = type(section.bark_encryption_key) == 'string' && length(section.bark_encryption_key) > 0;
		cfg.bark_basic_password_saved = type(section.bark_basic_password) == 'string' && length(section.bark_basic_password) > 0;

		/* lite_enable: may be space-separated string or list */
		let lite_raw = section["lite_enable"];
		if (type(lite_raw) == 'array' && length(lite_raw) > 0)
			cfg["lite_enable"] = lite_raw;
		else if (type(lite_raw) == 'string' && length(lite_raw) > 0)
			cfg["lite_enable"] = filter(split(lite_raw, /\s+/), v => length(v) > 0);

		/* list options */
		let list_opts = [
			"device_aliases","pushbot_whitelist","pushbot_blacklist",
			"MAC_online_list","MAC_offline_list","ip_white_list",
			"client_usage_whitelist","err_device_aliases"
		];

		for (let o in list_opts) {
			let v = section[o];
			let t = [];
			if (type(v) == 'array')
				for (let item in v)
					if (item != null && item != "") push(t, item);
			else if (type(v) == 'string' && v != "")
				for (let item in split(v, /\s+/))
					if (length(item) > 0) push(t, item);
			lists[o] = t;
		}

		/* files */
		let file_paths = {
			diy_json:    "/usr/bin/pushbot/api/diy.json",
			ipv4_list:   "/usr/bin/pushbot/api/ipv4.list",
			ipv6_list:   "/usr/bin/pushbot/api/ipv6.list",
			ip_black_list: ip_blacklist_path(section.ip_black_timeout, section.ip_black_persist)
		};

		/* 黑名单对账由主进程定时同步（login_send + 主循环），页面加载时不触发
		   （避免重复执行 add_ip_black，也避免与主进程竞争 nft 锁）。 */

		for (let name, path in file_paths) {
			try {
				files[name] = readfile(path) ?? "";
			}
			catch {
				files[name] = "";
			}
		}

		/* network interfaces */
		let ifaces = [];
		let pf = popen("ls /sys/class/net 2>/dev/null", "r");
		if (pf) {
			for (let line = pf.read("line"); line; line = pf.read("line")) {
				let n = replace(line, /\s+/, "");
				if (n != "lo" && !match(n, /^ifb/))
					push(ifaces, n);
			}
			pf.close();
		}
		sysinfo.ifaces = ifaces;

		/* wireless interfaces detection - 缓存到 /tmp，避免重复探测 */
		let wifi_ifs = [];
		let wifi_cache_file = "/tmp/pushbot/wireless_ifs";
		let wc = open(wifi_cache_file, "r");
		if (wc) {
			/* 从缓存读取 */
			let line = wc.read("line");
			while (line) {
				let n = replace(line, /\s+/, "");
				if (length(n) > 0) push(wifi_ifs, n);
				line = wc.read("line");
			}
			wc.close();
		} else {
			/* 缓存不存在，执行探测 */
			let wifi_seen = {};
			/* 方式1: iw dev（开源驱动 mac80211） */
			let wf = popen("iw dev 2>/dev/null | grep Interface | awk '{print $2}'", "r");
			if (wf) {
				for (let line = wf.read("line"); line; line = wf.read("line")) {
					let n = replace(line, /\s+/, "");
					if (length(n) > 0 && !wifi_seen[n]) { wifi_seen[n] = true; push(wifi_ifs, n); }
				}
				wf.close();
			}
			/* 方式2: 遍历 /sys/class/net 下带 wireless 的接口（MTK 闭源等 iw 无输出的平台） */
			let wf2 = popen("ls /sys/class/net/*/wireless 2>/dev/null | sed 's|/sys/class/net/||;s|/wireless||;s/:$//'", "r");
			if (wf2) {
				for (let line = wf2.read("line"); line; line = wf2.read("line")) {
					let n = replace(line, /\s+/, "");
					if (length(n) > 0 && !wifi_seen[n]) { wifi_seen[n] = true; push(wifi_ifs, n); }
				}
				wf2.close();
			}
			/* 写入缓存 */
			let wf = open(wifi_cache_file, "w");
			if (wf) {
				for (let iface in wifi_ifs) {
					wf.write(iface + "\n");
				}
				wf.close();
			}
		}
		sysinfo.wifi_ifs = wifi_ifs;

		/* IP hints from arp */
		let ip_hints = [];
		let arpf = popen("grep -E '^[0-9]+\\.[0-9]+\\.[0-9]+\\.[0-9]+' /proc/net/arp 2>/dev/null", "r");
		if (arpf) {
			for (let line = arpf.read("line"); line; line = arpf.read("line")) {
				let m = match(line, /^(\d+\.\d+\.\d+\.\d+)/);
				if (m && m[1] != "0.0.0.0" && m[1] != "127.0.0.1")
					push(ip_hints, m[1]);
			}
			arpf.close();
		}
		sysinfo.ip_hints = ip_hints;

		/* MAC hints from dhcp leases */
		let mac_hints = [];
		let lf = open("/tmp/dhcp.leases", "r");
		if (lf) {
			for (let line = lf.read("line"); line; line = lf.read("line")) {
				let parts = filter(split(line, /\s+/), v => length(v) > 0);
				if (length(parts) >= 4)
					push(mac_hints, { m: parts[1], n: parts[3] });
			}
			lf.close();
		}
		/* also try arp for additional MACs */
		let arpf2 = popen("grep -E '^[0-9]+\\.[0-9]+\\.[0-9]+\\.[0-9]+' /proc/net/arp 2>/dev/null", "r");
		if (arpf2) {
			for (let line = arpf2.read("line"); line; line = arpf2.read("line")) {
				let m = match(line, /^(\d+\.\d+\.\d+\.\d+)\s+\S+\s+\S+\s+(\S+)/);
				if (m && m[2] && m[2] != "0.0.0.0") {
					let known = false;
					for (let h in mac_hints)
						if (h.m == m[2]) { known = true; break; }
					if (!known)
						push(mac_hints, { m: m[2], n: "" });
				}
			}
			arpf2.close();
		}
		sysinfo.mac_hints = mac_hints;

		/* 防火墙模式（读缓存，由主进程 init_firewall_mode 探测） */
		let fw_out = popen("cat /tmp/pushbot/firewall_mode 2>/dev/null", "r");
		let fw_mode = "";
		if (fw_out) {
			fw_mode = replace(fw_out.read("line") ?? "", /\s+/, "");
			fw_out.close();
		}
		sysinfo.firewall_mode = fw_mode || "unknown";

		http.prepare_content("application/json");
		http.write_json({ config: cfg, lists: lists, files: files, system: sysinfo });
	},

	act_save_config: function() {
		http.prepare_content("application/json");

		let body;
		try { body = http.content(); } catch { body = null; }
		if (!body) {
			http.write_json({ ok: false, error: "no data" });
			return;
		}

		let data;
		try { data = json(body); } catch { data = null; }
		if (type(data) != 'object') {
			http.write_json({ ok: false, error: "invalid json" });
			return;
		}
		/* 先合并本次设置再选路径，不依赖 JSON 字段遍历顺序。 */
		let previous = cursor().get_all("pushbot", "pushbot") ?? {};
		let eff_jsonpath = ("jsonpath" in data) ? data.jsonpath : previous.jsonpath;
		let bark = {};
		if (eff_jsonpath == "/usr/bin/pushbot/api/bark.json") {
			bark = {
				key: data.bark_encryption_key,
				password: data.bark_basic_password,
				clear_key: data.bark_clear_encryption_key == "1",
				clear_basic: data.bark_clear_basic_password == "1"
			};
			delete data.bark_encryption_key;
			delete data.bark_basic_password;
			delete data.bark_clear_encryption_key;
			delete data.bark_clear_basic_password;
			let bark_error = validate_bark_settings(data, previous, bark);
			if (bark_error) { http.write_json(bark_error); return; }
			data.bark_srv_migrated = "1";
		} else {
			for (let opt in keys(data)) {
				if (substr(opt, 0, 5) == 'bark_') delete data[opt];
			}
		}
		if ("ip_black_persist" in data) {
			let p = data.ip_black_persist;
			if (p == null || p == "" || p == "undefined" || p == "null") p = "1";
			if (p != "0" && p != "1") {
				http.write_json({ ok: false, error: "invalid ip_black_persist" });
				return;
			}
			data.ip_black_persist = "" + p;
		}
		if ("ip_black_timeout" in data && data.ip_black_timeout != null && type(data.ip_black_timeout) != "string") {
			http.write_json({ ok: false, error: "invalid ip_black_timeout" });
			return;
		}
		let old_path = ip_blacklist_path(previous.ip_black_timeout, previous.ip_black_persist);
		/* 只校验编辑过的名单；旧页面不能把到期名单重新写回来。 */
		if ("ip_black_list_base" in data) {
			let base = data.ip_black_list_base;
			delete data.ip_black_list_base;
			if (type(base) != "object" || type(base.list) != "string" ||
			    (base.timeout != null && type(base.timeout) != "string") ||
			    (base.persist != null && type(base.persist) != "string")) {
				http.write_json({ ok: false, error: "invalid ip_black_list_base" });
				return;
			}
			let current = readfile(old_path);
			if (current == null) {
				if (error() == "No such file or directory") current = "";
				else {
					http.write_json({ ok: false, error: "cannot read active IP blacklist" });
					return;
				}
			}
			function members(s) {
				let seen = {};
				for (let ip in split(s, /\s+/)) if (ip != "") seen[arrtoip(iptoarr(ip)) ?? ip] = true;
				return join("\n", sort(keys(seen)));
			}
			/* ponytail: 校验与写入之间仍有竞态；严格互斥需统一所有写入入口。 */
			if (members(current) != members(base.list) ||
			    (previous.ip_black_timeout ?? null) !== (base.timeout ?? null) ||
			    (previous.ip_black_persist ?? null) !== (base.persist ?? null)) {
				http.status(409, "Conflict");
				http.write_json({ ok: false, error: "IP blacklist changed. Reload the page and try again." });
				return;
			}
		}
		let new_path = ip_blacklist_path(
			"ip_black_timeout" in data ? data.ip_black_timeout : previous.ip_black_timeout,
			"ip_black_persist" in data ? data.ip_black_persist : previous.ip_black_persist);
		/* 未提交名单而切换路径时，只迁移旧活动名单；空名单也覆盖目标。 */
		if (!("ip_black_list" in data) && old_path != new_path) {
			let old_list = readfile(old_path);
			if (old_list == null) {
				http.write_json({ ok: false, error: "cannot read active IP blacklist" });
				return;
			}
			data.ip_black_list = old_list;
		}
		if ("ip_black_list" in data && type(data.ip_black_list) != "string") {
			http.write_json({ ok: false, error: "invalid ip_black_list" });
			return;
		}

		let file_paths = {
			diy_json: "/usr/bin/pushbot/api/diy.json",
			ipv4_list: "/usr/bin/pushbot/api/ipv4.list",
			ipv6_list: "/usr/bin/pushbot/api/ipv6.list",
			ip_black_list: new_path
		};

		/* 先写文件并检查结果；失败时不继续提交配置或启动服务。 */
		for (let opt, path in file_paths) {
			if (!(opt in data)) continue;
			let content = type(data[opt]) == "string" ? data[opt] : "";
			if (opt == "ip_black_list") {
				let keep = [];
				let seen = {};
				let loc = { "::1": true, "127.0.0.1": true };
				let pf = popen("ip -o addr show 2>/dev/null | awk '{print $4}' | cut -d/ -f1", "r");
				if (pf) {
					for (let line = pf.read("line"); line; line = pf.read("line")) {
						let a = replace(line, /[\r\n\s]+/, "");
						if (a != "") loc[a] = true;
					}
					pf.close();
				}
				for (let p in split(content, /\s+/)) {
					if (p == "" || (p in loc) || (p in seen)) continue;
					seen[p] = true;
					push(keep, p);
				}
				content = length(keep) ? join("\n", keep) + "\n" : "";
				if (path == "/tmp/pushbot/ip_blacklist" && !access("/tmp/pushbot") && !mkdir("/tmp/pushbot")) {
					http.write_json({ ok: false, error: "cannot create /tmp/pushbot" });
					return;
				}
			}
			let f = open(path, "w");
			if (!f) {
				http.write_json({ ok: false, error: "cannot open " + path });
				return;
			}
			let written = f.write(content);
			let closed = f.close();
			if (written !== length(content) || !closed) {
				http.write_json({ ok: false, error: "cannot write " + path });
				return;
			}
		}

		let list_opt_set = {
			device_aliases: true,
			pushbot_whitelist: true,
			pushbot_blacklist: true,
			MAC_online_list: true,
			MAC_offline_list: true,
			ip_white_list: true,
			client_usage_whitelist: true,
			err_device_aliases: true
		};

		let font_opts = {
			font_title: true, font_success: true, font_fail: true,
			font_client: true, font_module: true
		};

		function uci_cmd(...args) {
			let cmd = "/sbin/uci -q";
			for (let a in args)
				cmd += " " + a;
			system(cmd);
		}

		/* 表格化仅支持的渠道可用：DingTalk(Markdown) / WxPusher(HTML)。
		   非支持渠道强制关闭 table_format，前端虽已隐藏按钮并归零，
		   这里再兜底一次，避免旧配置残留或直接改 UCI。 */
		let TABLE_SUPPORTED = {
			"/usr/bin/pushbot/api/dingding.json": true,
			"/usr/bin/pushbot/api/wxpusher.json": true
		};
		if (!(eff_jsonpath in TABLE_SUPPORTED))
			data.table_format = "0";

		for (let opt, val in data) {
			if (opt in file_paths) continue;
			/* color options: only #RRGGBB */
			if (opt in font_opts) {
				if (type(val) != 'string' || val == "" || !match(val, /^#[0-9a-fA-F]{6}$/))
					uci_cmd("delete", "pushbot.pushbot." + sq(opt));
				else {
					uci_cmd("delete", "pushbot.pushbot." + sq(opt));
					uci_cmd("set", "pushbot.pushbot." + sq(opt) + "=" + sq(val));
				}
			}
			/* list options */
			else if (opt in list_opt_set) {
				uci_cmd("delete", "pushbot.pushbot." + sq(opt));
				/* 黑名单保存校验：剔除本机接口地址与 ::1 / 127.0.0.1
				   （防止误拉黑自己断掉 Web/SSH 访问；脚本侧还有
				   is_local_address 硬保护，这里保存端提前过滤） */
				let localset = {};
				if (opt == "pushbot_blacklist") {
					localset["::1"] = true;
					localset["127.0.0.1"] = true;
					let pf = popen("ip -o addr show 2>/dev/null | awk '{print $4}' | cut -d/ -f1", "r");
					if (pf) {
						for (let line = pf.read("line"); line; line = pf.read("line")) {
							let a = replace(line, /[\r\n\s]+/, "");
							if (a != "")
								localset[a] = true;
						}
						pf.close();
					}
				}
				function add(v) {
					if (v == "")
						return;
					if (opt == "pushbot_blacklist" && v in localset)
						return;   /* 本机地址：剔除，不写入配置 */
					uci_cmd("add_list", "pushbot.pushbot." + sq(opt) + "=" + sq(v));
				}
				if (type(val) == 'array')
					for (let v in val) add(v);
				else if (type(val) == 'string')
					add(val);
			}
			/* scalar options */
			else {
				if (val == null || val == "") {
					uci_cmd("delete", "pushbot.pushbot." + sq(opt));
				}
				else if (type(val) == 'array') {
					let p = [];
					for (let v in val)
						if (v != "") push(p, v);
					if (length(p) > 0) {
						uci_cmd("delete", "pushbot.pushbot." + sq(opt));
						uci_cmd("set", "pushbot.pushbot." + sq(opt) + "=" + sq(join(" ", p)));
					}
				}
				else {
					uci_cmd("delete", "pushbot.pushbot." + sq(opt));
					uci_cmd("set", "pushbot.pushbot." + sq(opt) + "=" + sq("" + val));
				}
			}
		}
		let config_saved;
		if (bark.key || bark.password || bark.clear_key || bark.clear_basic) {
			let u = cursor();
			config_saved = chmod("/etc/config/pushbot", 0o600) &&
				(!bark.clear_key || !previous.bark_encryption_key || u.delete("pushbot", "pushbot", "bark_encryption_key")) &&
				(!bark.clear_basic || !previous.bark_basic_password || u.delete("pushbot", "pushbot", "bark_basic_password")) &&
				(!bark.clear_key && bark.key ? u.set("pushbot", "pushbot", "bark_encryption_key", bark.key) : true) &&
				(!bark.clear_basic && bark.password ? u.set("pushbot", "pushbot", "bark_basic_password", bark.password) : true) &&
				u.commit("pushbot");
		} else {
			config_saved = uci_commit("pushbot") == 0;
		}
		if (!config_saved) {
			http.write_json({ ok: false, error: "cannot commit pushbot configuration" });
			return;
		}

		/* 保存后联动服务状态（避免"config 启用但服务未启动"）：
		 *   enable=1 → 服务未跑则启动，已在跑则重启使新配置生效
		 *   enable=0 → 停止服务（配合主脚本 enable_detection 双保险）
		 *   后台(&)执行，避免阻塞 HTTP 请求导致前端"保存失败" */
		let u = cursor();
		let en = u.get("pushbot", "pushbot", "pushbot_enable");
		if (en == "1" || en == 1 || en == true)
			system("/etc/init.d/pushbot start >/dev/null 2>&1 &");
		else if (en == "0" || en == 0 || en == false) {
			system("/etc/init.d/pushbot stop >/dev/null 2>&1 &");
			/* 总开关关闭时立即清理 pushbot 定时任务：
			   否则残留 crontab 的 "pushbot send" 会绕过开关继续推送 */
			system("crontab -l 2>/dev/null | grep -v pushbot | crontab - 2>/dev/null &");
		}

		/* pushbot blacklist 已移除：pushbot start 会重启主进程，
		   初始化时统一执行 add_ip_black，避免重复同步和重复日志 */

		http.write_json({ ok: true });
	},

	/* ── OTA Update: detect package manager (apk vs opkg) ── */
	act_detect_pkgmgr: function() {
		let mgr = "opkg";
		let f = popen("command -v apk 2>/dev/null", "r");
		if (f) { let o = f.read("all"); f.close(); if (o && length(replace(o, /\s+/, "")) > 0) mgr = "apk"; }
		http.prepare_content("application/json");
		http.write_json({ pkgmgr: mgr });
	},

	/* ── OTA Update: trigger background download with retry (max 3) ── */
	act_download: function() {
		let ver = http.formvalue("ver") ?? "";
		let rel = http.formvalue("rel") ?? "";
		if (ver == "" || rel == "") {
			http.prepare_content("application/json");
			http.write_json({ ok: false, error: "missing ver/rel" });
			return;
		}

		/* sanitize version/release to prevent injection */
		ver = replace(ver, /[^0-9.]/g, "");
		rel = replace(rel, /[^0-9]/g, "");
		if (ver == "" || rel == "") {
			http.prepare_content("application/json");
			http.write_json({ ok: false, error: "invalid ver/rel" });
			return;
		}

		/* detect package manager */
		let mgr = "opkg";
		let f0 = popen("command -v apk 2>/dev/null", "r");
		if (f0) { let o = f0.read("all"); f0.close(); if (o && length(replace(o, /\s+/, "")) > 0) mgr = "apk"; }

		/* OTA 日志：开始下载 + 版本 marker（供 install 日志读取） */
		system("echo \"$(date '+%Y-%m-%d %H:%M:%S')\" 【OTA】开始下载 v" + ver + "-r" + rel + "（2 个包） >> /tmp/pushbot/pushbot.log");
		system("echo \"v" + ver + "-r" + rel + "\" > /tmp/pushbot/ota_ver");


		let base = "https://github.com/zzsj0928/luci-app-pushbot/releases/download/luci-app-pushbot-v" + ver + "-r" + rel + "/";
		let files;
		if (mgr == "apk") {
			files = [
				"luci-app-pushbot-" + ver + "-r" + rel + ".apk",
				"luci-i18n-pushbot-zh-cn-" + ver + "-r" + rel + ".apk"
			];
		} else {
			files = [
				"luci-app-pushbot_" + ver + "-r" + rel + "_all.ipk",
				"luci-i18n-pushbot-zh-cn_" + ver + "-r" + rel + "_all.ipk"
			];
		}

		/* progress file */
		let pfile = "/tmp/pushbot/ota_progress";
		/* clear previous progress */
		system("echo '0' > " + pfile + " 2>/dev/null");

		/* background download script with retry */
		let dl_script = "#!/bin/sh\n"
			+ "PFILE='" + pfile + "'\n"
			+ "BASE='" + base + "'\n"
			+ "MAX_RETRY=3\n"
			+ "TOTAL=" + length(files) + "\n"
			+ "OK=0\n"
			+ "mkdir -p /tmp/pushbot/pkgs\n"
			+ "for f in " + join(" ", files) + "; do\n"
			+ "  URL=\"${BASE}${f}\"\n"
			+ "  DEST=\"/tmp/pushbot/pkgs/${f}\"\n"
			+ "  ATTEMPT=0\n"
			+ "  while [ $ATTEMPT -lt $MAX_RETRY ]; do\n"
			+ "    ATTEMPT=$((ATTEMPT+1))\n"
			+ "    curl -k -L --connect-timeout 15 --max-time 120 -o \"${DEST}\" \"${URL}\" 2>/dev/null\n"
			+ "    if [ $? -eq 0 ] && [ -s \"${DEST}\" ] && [ $(wc -c < \"${DEST}\") -gt 10000 ]; then\n"
			+ "      OK=$((OK+1))\n"
			+ "      echo \"$((OK * 100 / TOTAL))\" > \"${PFILE}\"\n"
			+ "      [ $OK -lt $TOTAL ] && sleep 1\n"
			+ "      break\n"
			+ "    fi\n"
			+ "    rm -f \"${DEST}\"\n"
			+ "    sleep 2\n"
			+ "  done\n"
			+ "done\n"
			+ "if [ $OK -eq $TOTAL ]; then\n"
			+ "  sleep 1\n"
			+ "  echo 'done' > \"${PFILE}\"\n"
			+ "  V=$(cat /tmp/pushbot/ota_ver 2>/dev/null)\n"
			+ "  echo \"$(date '+%Y-%m-%d %H:%M:%S') 【OTA】下载完成 ${V}\" >> /tmp/pushbot/pushbot.log\n"
			+ "else\n"
			+ "  echo 'fail' > \"${PFILE}\"\n"
			+ "  V=$(cat /tmp/pushbot/ota_ver 2>/dev/null)\n"
			+ "  echo \"$(date '+%Y-%m-%d %H:%M:%S') 【OTA】下载失败 ${V}（请检查网络或 Release 是否存在）\" >> /tmp/pushbot/pushbot.log\n"
			+ "fi\n";

		/* write and execute background script */
		let sf = open("/tmp/pushbot/ota_download.sh", "w");
		if (sf) {
			sf.write(dl_script);
			sf.close();
			system("chmod +x /tmp/pushbot/ota_download.sh && /tmp/pushbot/ota_download.sh &");
		}

		http.prepare_content("application/json");
		http.write_json({ ok: true });
	},

	/* ── OTA Update: poll download progress ── */
	act_download_progress: function() {
		let pfile = "/tmp/pushbot/ota_progress";
		let progress = "0";
		let f = popen("cat " + pfile + " 2>/dev/null || echo '0'", "r");
		if (f) { progress = replace(f.read("all"), /\s+/, ""); f.close(); }
		if (progress == "") progress = "0";
		http.prepare_content("application/json");
		http.write_json({ progress: progress });
	},

	/* ── OTA Update: install downloaded packages ── */
	act_install: function() {
		let mgr = "opkg";
		let f0 = popen("command -v apk 2>/dev/null", "r");
		if (f0) { let o = f0.read("all"); f0.close(); if (o && length(replace(o, /\s+/, "")) > 0) mgr = "apk"; }

		let ifile = "/tmp/pushbot/ota_install.log";
		/* 包文件统一放 /tmp/pushbot/pkgs/（OTA 下载也写入该目录）。
		   历史 bug：etc/uci-defaults/luci-pushbot 的 "rm -rf /tmp/luci-*"
		   在主包安装过程中被新版 OpenWrt 立即执行 → 删掉 /tmp 下待装的
		   i18n 包 → (2/2) "No such file or directory" → i18n 升级失败
		   （页面无翻译）。pkgs/ 不在该清理 glob 内；uci-defaults 的 rm
		   已移除，此处为双保险。 */
		let trust = "";
		let cmd_pb, cmd_i18n;
		if (mgr == "apk") {
			/* 装前检测 Zed 自签公钥：无则写入（添加不覆盖），随后安装
			   免 --allow-untrusted（覆盖 r31 及更早设备首次走 OTA 的场景，
			   它们设备上还没有公钥；含公钥的包本身也靠这步建立信任）。 */
			trust = "[ -f /etc/apk/keys/zed-openwrt-apk.pem ] || { mkdir -p /etc/apk/keys; "
				+ "printf '%s" + "\\n" + "' '-----BEGIN PUBLIC KEY-----' "
				+ "'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE16+nzzY9Lx5wvzZoWs/18vZxsNZD' "
				+ "'jv+CqECJLUj+fA7J228Iu13DVUO8CK9jQyLHtqkw0f4/X2bKLlLiz281zQ==' "
				+ "'-----END PUBLIC KEY-----' > /etc/apk/keys/zed-openwrt-apk.pem; }; ";
			cmd_pb = "apk add /tmp/pushbot/pkgs/luci-app-pushbot-*.apk";
			cmd_i18n = "apk add /tmp/pushbot/pkgs/luci-i18n-pushbot-zh-cn-*.apk";
		} else {
			/* opkg 同版本会 up to date 跳过，需 --force-reinstall 覆盖 */
			cmd_pb = "opkg install --force-reinstall /tmp/pushbot/pkgs/luci-app-pushbot_*.ipk";
			cmd_i18n = "opkg install --force-reinstall /tmp/pushbot/pkgs/luci-i18n-pushbot-zh-cn_*.ipk";
		}

		/* 后台分步安装（主包安装期间任何 /tmp 根目录的清理都伤不到 pkgs/）。
		   world 哈希锁【装前+装后各一次】清理（学习 luci-theme-liquid
		   v0.8-r77/r78 breaks-world 修复）：apk 本地文件安装写 pkg><hash
		   锁，失配会卡死后续所有 apk 事务；heal 降级为裸包名。
		   i18n 为可选步骤：有 i18n 文件才装（国际用户/单包场景无文件则
		   跳过视为成功），不会因缺 i18n 误报 fail 或卡住清理。
		   全部实际执行的步骤成功才清理下载文件——原 uci-defaults 的
		   清残留职责移到这里；失败保留文件供重试（同名覆盖不堆积）。
		   整链放进单个 ( ... ) & 后台：否则 system() 同步等待，阻塞 rpcd。 */
		let heal = "[ -f /etc/apk/world ] && sed -i '/></ s/>.*$//' /etc/apk/world; ";
		let install_cmd = "( "
			+ trust
			+ heal
			+ cmd_pb + " > " + ifile + " 2>&1; RC1=$?; "
			+ "sleep 2; "
			+ "if ls /tmp/pushbot/pkgs/*i18n* >/dev/null 2>&1; then "
			+ cmd_i18n + " >> " + ifile + " 2>&1; RC2=$?; "
			+ "else RC2=0; fi; "
			+ heal
			+ "if [ $RC1 -eq 0 ] && [ $RC2 -eq 0 ]; then "
			+ "rm -f /tmp/pushbot/pkgs/* /tmp/luci-app-pushbot* /tmp/luci-i18n-pushbot* 2>/dev/null; "
			+ "echo 'ok' >> " + ifile + "; "
			+ "V=$(cat /tmp/pushbot/ota_ver 2>/dev/null); "
			+ "echo \"$(date '+%Y-%m-%d %H:%M:%S') 【OTA】安装完成 ${V}\" >> /tmp/pushbot/pushbot.log; "
			+ "else echo 'fail' >> " + ifile + "; "
			+ "echo \"$(date '+%Y-%m-%d %H:%M:%S') 【OTA】安装失败（详见 " + ifile + "）\" >> /tmp/pushbot/pushbot.log; fi ) &";
		system("mkdir -p /tmp/pushbot/pkgs && " + install_cmd);

		http.prepare_content("application/json");
		http.write_json({ ok: true, pkgmgr: mgr });
	},

	/* ── OTA Update: poll install result ── */
	act_install_progress: function() {
		let ifile = "/tmp/pushbot/ota_install.log";
		let output = "";
		let f = popen("cat " + ifile + " 2>/dev/null", "r");
		if (f) { output = f.read("all"); f.close(); }
		let done = false, success = false;
		if (match(output, /(^|\n)ok\s*$/)) { done = true; success = true; }
		else if (match(output, /(^|\n)fail\s*$/)) { done = true; success = false; }
		http.prepare_content("application/json");
		http.write_json({ done: done, success: success, output: output });
	},

	/* ── OTA: clear downloaded packages ── */
	act_clear_packages: function() {
		/* remove all possible package files from /tmp, no error if absent */
		let patterns = [
			"/tmp/luci-app-pushbot-*.apk",
			"/tmp/luci-i18n-pushbot-zh-cn-*.apk",
			"/tmp/luci-app-pushbot_*_all.ipk",
			"/tmp/luci-i18n-pushbot-zh-cn_*_all.ipk",
			"/tmp/pushbot/pkgs/*"
		];
		system("rm -f " + join(" ", patterns) + " 2>/dev/null");
		system("echo \"$(date '+%Y-%m-%d %H:%M:%S') 【OTA】已清除下载包\" >> /tmp/pushbot/pushbot.log");
		http.prepare_content("application/json");
		http.write_json({ ok: true });
	},

	/* ── 配置管理：全部重置（不保留 token） ── */
	act_reset_config: function() {
		let defaults = "/usr/share/pushbot/defaults";
		system("echo `date '+%Y-%m-%d %H:%M:%S'` 【OTA】act_reset_config called >> /tmp/pushbot/pushbot.log");
		if (!access(defaults)) {
			http.prepare_content("application/json");
			http.write_json({ ok: false, error: "defaults dir missing" });
			return;
		}
		/* 重置 UCI 配置 */
		system("/bin/cp -f " + defaults + "/pushbot /etc/config/pushbot 2>/dev/null");
		system("/bin/cp -f " + defaults + "/ipv4.list /usr/bin/pushbot/api/ipv4.list 2>/dev/null");
		system("/bin/cp -f " + defaults + "/ipv6.list /usr/bin/pushbot/api/ipv6.list 2>/dev/null");
		system("/bin/cp -f " + defaults + "/diy.json /usr/bin/pushbot/api/diy.json 2>/dev/null");
		http.prepare_content("application/json");
		http.write_json({ ok: true });
	},

	/* ── 配置管理：重置并保留当前渠道的所有相关配置 ── */
	act_reset_config_keep_token: function() {
		let defaults = "/usr/share/pushbot/defaults";
		system("echo `date '+%Y-%m-%d %H:%M:%S'` 【OTA】act_reset_config_keep_token called >> /tmp/pushbot/pushbot.log");
		if (!access(defaults)) {
			http.prepare_content("application/json");
			http.write_json({ ok: false, error: "defaults dir missing" });
			return;
		}

		let u = cursor();
		let section = u.get_all("pushbot", "pushbot") ?? {};

		/* 根据当前 jsonpath 确定渠道前缀 */
		let jsonpath = section.jsonpath ?? "";
		/* jsonpath → 前缀映射 */
		let prefix_map = {
			"dingding.json": "dd_",
			"ent_wechat.json": "we_",
			"pushplus.json": "pp_",
			"feishu.json": "fs_",
			"pushdeer.json": "pushdeer",
			"bark.json": "bark",
			"ntfy.json": "ntfy",
			"gotify.json": "gotify",
			"wxpusher.json": "wxpusher",
		};
		let prefix = "";
		for (let fname, pfx in prefix_map) {
			/* ucode 无 indexOf/match(对含点字符串)，用 substr 循环查找子串 */
			let found = false;
			for (let i = 0; i <= length(jsonpath) - length(fname); i++) {
				if (substr(jsonpath, i, length(fname)) == fname) { found = true; break; }
			}
			if (found) { prefix = pfx; break; }
		}
		if (prefix == "") {
			http.prepare_content("application/json");
			http.write_json({ ok: false, error: "no current channel" });
			return;
		}

		/* 保留当前渠道的所有参数（前缀匹配 + jsonpath 本身）。
		   ucode 无 startsWith/endsWith，统一用 indexOf(prefix)==0 判断前缀 */
		let keep = {};
		for (let k in section) {
			/* ucode 无 indexOf/startsWith，用 substr 判断前缀 */
			if (k == prefix || substr(k, 0, length(prefix)) == prefix) {
				keep[k] = section[k];
			}
		}
		keep.jsonpath = jsonpath;
		system("echo keep_keys=" + join(",", keys(keep)) + " >> /tmp/pushbot/pushbot.log");

		/* 重置 UCI 配置为默认 */
		system("/bin/cp -f " + defaults + "/pushbot /etc/config/pushbot 2>/dev/null");
		system("/bin/cp -f " + defaults + "/ipv4.list /usr/bin/pushbot/api/ipv4.list 2>/dev/null");
		system("/bin/cp -f " + defaults + "/ipv6.list /usr/bin/pushbot/api/ipv6.list 2>/dev/null");
		system("/bin/cp -f " + defaults + "/diy.json /usr/bin/pushbot/api/diy.json 2>/dev/null");
		system("echo after_cp_lines=$(wc -l < /etc/config/pushbot) >> /tmp/pushbot/pushbot.log");

		/* 写回保留的参数 */
		if (prefix == "bark") {
			let restored = cursor();
			if ((keep.bark_encryption_key || keep.bark_basic_password) && !chmod("/etc/config/pushbot", 0o600)) {
				http.prepare_content("application/json");
				http.write_json({ ok: false, error: "cannot protect Bark credentials" });
				return;
			}
			for (let k in keep) {
				restored.set("pushbot", "pushbot", k, "" + keep[k]);
			}
			if (!restored.commit("pushbot")) {
				http.prepare_content("application/json");
				http.write_json({ ok: false, error: "cannot restore pushbot configuration" });
				return;
			}
		} else {
			for (let k in keep) {
				let v = "" + keep[k];
				system("echo uci_set_" + k + " >> /tmp/pushbot/pushbot.log");
				system("/sbin/uci -q set pushbot.pushbot." + k + "='" + v + "'");
			}
			system("/sbin/uci -q commit pushbot");
		}
		system("echo after_commit_lines=$(wc -l < /etc/config/pushbot) >> /tmp/pushbot/pushbot.log");
		http.prepare_content("application/json");
		http.write_json({ ok: true, prefix: prefix, restored_keys: prefix == "bark" ? keys(keep) : Object.keys(keep) });
	},

	/* compatibility: index — no-op, menu registration is handled by menu.d JSON */
	index: function() {}
};
