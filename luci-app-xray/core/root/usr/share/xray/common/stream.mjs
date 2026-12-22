"use strict";

import { reality_outbound_settings, tls_outbound_settings } from "./tls.mjs";

function stream_tcp_fake_http_request(server) {
    if (server["tcp_guise"] === "http") {
        return {
            version: "1.1",
            method: "GET",
            path: server["http_path"],
            headers: {
                "Host": server["http_host"],
                "User-Agent": [
                    "Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/53.0.2785.143 Safari/537.36",
                    "Mozilla/5.0 (iPhone; CPU iPhone OS 10_0_2 like Mac OS X) AppleWebKit/601.1 (KHTML, like Gecko) CriOS/53.0.2785.109 Mobile/14A456 Safari/601.1.46"
                ],
                "Accept-Encoding": ["gzip, deflate"],
                "Connection": ["keep-alive"],
                "Pragma": "no-cache"
            }
        };
    }
    return null;
}

function stream_tcp_fake_http_response(server) {
    if (server["tcp_guise"] === "http") {
        return {
            version: "1.1",
            status: "200",
            reason: "OK",
            headers: {
                Content_Type: ["application/octet-stream", "video/mpeg"],
                Transfer_Encoding: ["chunked"],
                Connection: ["keep-alive"],
                Pragma: "no-cache"
            }
        };
    }
    return null;
}

function stream_tcp(server) {
    if (server["transport"] === "tcp") {
        return {
            header: {
                type: server["tcp_guise"],
                request: stream_tcp_fake_http_request(server),
                response: stream_tcp_fake_http_response(server)
            }
        };
    }
    return null;
}

function stream_h2(server) {
    if (server["transport"] === "h2") {
        return {
            path: server["h2_path"],
            host: server["h2_host"],
            read_idle_timeout: server["h2_health_check"] === "1" ? int(server["h2_read_idle_timeout"] || 10) : null,
            health_check_timeout: server["h2_health_check"] === "1" ? int(server["h2_health_check_timeout"] || 20) : null,
        };
    }
    return null;
}

function stream_grpc(server) {
    if (server["transport"] === "grpc") {
        return {
            serviceName: server["grpc_service_name"],
            multiMode: server["grpc_multi_mode"] === "1",
            initial_windows_size: int(server["grpc_initial_windows_size"] || 0),
            idle_timeout: server["grpc_health_check"] === "1" ? int(server["grpc_idle_timeout"] || 10) : null,
            health_check_timeout: server["grpc_health_check"] === "1" ? int(server["grpc_health_check_timeout"] || 20) : null,
            permit_without_stream: server["grpc_health_check"] === "1" ? (server["grpc_permit_without_stream"] === "1") : null
        };
    }
    return null;
}

function stream_ws(server) {
    if (server["transport"] === "ws") {
        let headers = null;
        if (server["ws_host"] != null) {
            headers = {
                Host: server["ws_host"]
            };
        }
        return {
            path: server["ws_path"],
            headers: headers
        };
    }
    return null;
}

function stream_kcp(server) {
    if (server["transport"] === "mkcp") {
        return {
            mtu: int(server["mkcp_mtu"] || 1350),
            tti: int(server["mkcp_tti"] || 50),
            uplinkCapacity: int(server["mkcp_uplink_capacity"] || 5),
            downlinkCapacity: int(server["mkcp_downlink_capacity"] || 20),
            congestion: server["mkcp_congestion"] === "1",
            readBufferSize: int(server["mkcp_read_buffer_size"] || 2),
            writeBufferSize: int(server["mkcp_write_buffer_size"] || 2),
        };
    }
    return null;
}

function stream_kcp_finalmask(server) {
    if (server["transport"] !== "mkcp") {
        return null;
    }
    let result = [];
    let mkcp_seed = server["mkcp_seed"] || "";
    if (mkcp_seed !== "") {
        push(result, {
            type: "mkcp-legacy",
            settings: {
                value: mkcp_seed
            }
        });
    }
    let mkcp_guise = server["mkcp_guise"] || "";
    if (mkcp_guise !== "" && mkcp_guise !== "none") {
        if (mkcp_guise === "wechat-video") {
            mkcp_guise = "wechat";
        }
        push(result, {
            type: "mkcp-legacy",
            settings: {
                header: mkcp_guise
            }
        });
    }
    if (length(result) == 0) {
        return null;
    }
    return result;
}

function stream_quic(server) {
    if (server["transport"] === "quic") {
        return {
            security: server["quic_security"],
            key: server["quic_key"],
            header: {
                type: server["quic_guise"]
            }
        };
    }
    return null;
}

function stream_splithttp(server) {
    if (server["transport"] === "splithttp") {
        return {
            path: server["splithttp_path"],
            host: server["splithttp_host"],
        };
    }
    return null;
}

function stream_httpupgrade(server) {
    if (server["transport"] === "httpupgrade") {
        return {
            path: server["httpupgrade_path"],
            host: server["httpupgrade_host"],
        };
    }
    return null;
}

function stream_hysteria(server) {
    if (server["transport"] === "hysteria") {
        return {
            version: 2,
            auth: server["password"],
        };
    }
    return null;
}

function stream_hysteria_finalmask(server) {
    if (server["transport"] !== "hysteria") {
        return null;
    }
    let quic_params = {};
    let hysteria_up = server["hysteria_up"] || server["hysteria_up_mbps"] || "";
    if (hysteria_up !== "") {
        quic_params["brutalUp"] = `${hysteria_up}mbps`;
    }
    let hysteria_down = server["hysteria_down"] || server["hysteria_down_mbps"] || "";
    if (hysteria_down !== "") {
        quic_params["brutalDown"] = `${hysteria_down}mbps`;
    }
    let udp = [];
    let udphop_port = server["hysteria_udphop_port"] || "";
    if (udphop_port !== "") {
        push(udp, {
            type: "udphop",
            settings: {
                mode: "intervallocal,intervalremote",
                interval: int(server["hysteria_udphop_interval"] || 30),
                remotePorts: udphop_port
            }
        });
    }
    if (length(keys(quic_params)) == 0 && length(udp) == 0) {
        return null;
    }
    let result = {};
    if (length(udp) > 0) {
        result["udp"] = udp;
    }
    if (length(keys(quic_params)) > 0) {
        result["quicParams"] = quic_params;
    }
    return result;
}

export function port_array(i) {
    if (type(i) === 'array') {
        return map(i, v => int(v));
    }
    return [int(i)];
};

export function stream_settings(server, protocol, tag) {
    const security = server[protocol + "_tls"];
    let tlsSettings = null;
    let realitySettings = null;
    if (security === "tls") {
        tlsSettings = tls_outbound_settings(server, protocol);
    } else if (security === "reality") {
        realitySettings = reality_outbound_settings(server, protocol);
    }

    let dialer_proxy = null;
    let dialer_proxy_tag = null;
    if (server["dialer_proxy"] != null && server["dialer_proxy"] != "disabled") {
        dialer_proxy = server["dialer_proxy"];
        dialer_proxy_tag = tag + `@dialer_proxy:${dialer_proxy}`;
    }
    let finalmask = null;
    const kcp_finalmask = stream_kcp_finalmask(server);
    if (kcp_finalmask != null) {
        finalmask = {
            udp: kcp_finalmask
        };
    }
    const hysteria_finalmask = stream_hysteria_finalmask(server);
    if (hysteria_finalmask != null) {
        finalmask = hysteria_finalmask;
    }
    return {
        stream_settings: {
            network: server["transport"],
            finalmask: finalmask,
            sockopt: {
                domainStrategy: server["domain_strategy"] || "UseIP",
                dialerProxy: dialer_proxy_tag
            },
            security: security,
            tlsSettings: tlsSettings,
            realitySettings: realitySettings,
            quicSettings: stream_quic(server),
            tcpSettings: stream_tcp(server),
            kcpSettings: stream_kcp(server),
            wsSettings: stream_ws(server),
            grpcSettings: stream_grpc(server),
            httpSettings: stream_h2(server),
            splithttpSettings: stream_splithttp(server),
            httpupgradeSettings: stream_httpupgrade(server),
            hysteriaSettings: stream_hysteria(server)
        },
        dialer_proxy: dialer_proxy
    };
};
