"use strict";

import { server_outbound, server_outbound_tag } from "./outbound.mjs";

export function bridges(bridge) {
    let result = [];
    for (let v in bridge) {
        push(result, {
            tag: sprintf("bridge_inbound:%s", v[".name"]),
            domain: v["domain"]
        });
    }
    return result;
};

export function bridge_outbounds(config, bridge) {
    let result = [];
    for (let v in bridge) {
        const bridge_server = config[v["upstream"]];
        push(result, {
            tag: sprintf("bridge_freedom_outbound:%s", v[".name"]),
            protocol: "freedom",
            settings: {
                redirect: v["redirect"]
            }
        }, ...server_outbound(bridge_server, sprintf("bridge_upstream_outbound:%s", v[".name"]), config));
    }
    return result;
};

export function bridge_rules(bridge, config) {
    let result = [];
    for (let v in bridge) {
        const bridge_upstream_tag = sprintf("bridge_upstream_outbound:%s", v[".name"]);
        const actual_bridge_upstream_tag = server_outbound_tag(config[v["upstream"]], bridge_upstream_tag);
        push(result, {
            type: "field",
            inboundTag: [sprintf("bridge_inbound:%s", v[".name"])],
            domain: [sprintf("full:%s", v["domain"])],
            outboundTag: actual_bridge_upstream_tag
        }, {
            type: "field",
            inboundTag: [sprintf("bridge_inbound:%s", v[".name"])],
            outboundTag: sprintf("bridge_freedom_outbound:%s", v[".name"])
        });
    }
    return result;
};
