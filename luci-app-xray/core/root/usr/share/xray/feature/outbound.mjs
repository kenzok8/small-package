"use strict";

import { http_outbound } from "../protocol/http.mjs";
import { shadowsocks_outbound } from "../protocol/shadowsocks.mjs";
import { socks_outbound } from "../protocol/socks.mjs";
import { trojan_outbound } from "../protocol/trojan.mjs";
import { vless_outbound } from "../protocol/vless.mjs";
import { vmess_outbound } from "../protocol/vmess.mjs";
import { hysteria_outbound } from "../protocol/hysteria.mjs";
import { port_array } from "../common/stream.mjs";

const direct_mark = 252;
const outbound_mark = 253;

function override_custom_config_recursive(x, y) {
    if (type(x) != "object" || type(y) != "object") {
        return y;
    }
    for (let k in y) {
        x[k] = override_custom_config_recursive(x[k], y[k]);
    }
    return x;
}

export function server_outbound_tag(server, tag) {
    if (server == null) {
        return tag;
    }
    const ports = port_array(server["server_port"]);
    if (length(ports) > 1) {
        return `${tag}@port:${ports[0]}`;
    }
    return tag;
}

function server_outbound_recursive(t, server, tag, config) {
    let outbound_result = null;
    if (server["protocol"] == "vmess") {
        outbound_result = vmess_outbound(server, tag);
    } else if (server["protocol"] == "vless") {
        outbound_result = vless_outbound(server, tag);
    } else if (server["protocol"] == "shadowsocks") {
        outbound_result = shadowsocks_outbound(server, tag);
    } else if (server["protocol"] == "trojan") {
        outbound_result = trojan_outbound(server, tag);
    } else if (server["protocol"] == "http") {
        outbound_result = http_outbound(server, tag);
    } else if (server["protocol"] == "socks") {
        outbound_result = socks_outbound(server, tag);
    } else if (server["protocol"] == "hysteria") {
        outbound_result = hysteria_outbound(server, tag);
    }
    if (outbound_result == null) {
        die(`unknown outbound server protocol ${server["protocol"]}`);
    }
    let outbound = outbound_result["outbound"];
    const custom_config_outbound_string = server["custom_config"];

    if (custom_config_outbound_string != null && custom_config_outbound_string != "") {
        const custom_config_outbound = json(custom_config_outbound_string);
        for (let k in custom_config_outbound) {
            outbound[k] = override_custom_config_recursive(outbound[k], custom_config_outbound[k]);
        }
    }
    const ports = port_array(server["server_port"]);
    const multiple_ports = length(ports) > 1;
    outbound["tag"] = multiple_ports ? `${tag}@port:${ports[0]}` : tag;
    if (type(outbound["streamSettings"]) != "object") {
        outbound["streamSettings"] = {};
    }
    if (type(outbound["streamSettings"]["sockopt"]) != "object") {
        outbound["streamSettings"]["sockopt"] = {};
    }
    outbound["streamSettings"]["sockopt"]["mark"] = outbound_mark;

    const dialer_proxy = outbound_result["dialer_proxy"];
    let base_dialer_proxy_tag = null;
    let dialer_proxy_section = null;
    if (dialer_proxy != null) {
        base_dialer_proxy_tag = `${tag}@dialer_proxy:${dialer_proxy}`;
        dialer_proxy_section = config[dialer_proxy];
        const actual_dialer_proxy_tag = server_outbound_tag(dialer_proxy_section, base_dialer_proxy_tag);
        if (outbound["streamSettings"]["sockopt"]["dialerProxy"] == base_dialer_proxy_tag) {
            outbound["streamSettings"]["sockopt"]["dialerProxy"] = actual_dialer_proxy_tag;
        }
    }

    const result = [...t, outbound];
    for (let i = 1; i < length(ports); i++) {
        const extra = json(sprintf("%J", outbound));
        extra["tag"] = `${tag}@port:${ports[i]}`;
        if (type(extra["settings"]) == "object") {
            extra["settings"]["port"] = ports[i];
        }
        push(result, extra);
    }

    if (dialer_proxy != null) {
        return server_outbound_recursive(result, dialer_proxy_section, base_dialer_proxy_tag, config);
    }
    return result;
}

export function direct_outbound(tag, redirect, enable_dynamic_direct) {
    return {
        protocol: "freedom",
        tag: tag,
        settings: {
            redirect: redirect || ""
        },
        streamSettings: {
            sockopt: {
                domainStrategy: "UseIPv4v6",
                mark: enable_dynamic_direct ? direct_mark : outbound_mark,
            }
        }
    };
};

export function blackhole_outbound() {
    return {
        tag: "blackhole_outbound",
        protocol: "blackhole"
    };
};

export function server_outbound(server, tag, config) {
    if (server == null) {
        return [direct_outbound(tag, null, false)];
    }
    return server_outbound_recursive([], server, tag, config);
};
