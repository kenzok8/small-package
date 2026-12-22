"use strict";

import { port_array, stream_settings } from "../common/stream.mjs";

export function shadowsocks_outbound(server, tag) {
    const stream_settings_object = stream_settings(server, "shadowsocks", tag);
    const stream_settings_result = stream_settings_object["stream_settings"];
    const dialer_proxy = stream_settings_object["dialer_proxy"];
    return {
        outbound: {
            protocol: "shadowsocks",
            tag: tag,
            settings: {
                address: server["server"],
                port: port_array(server["server_port"])[0],
                email: server["username"],
                password: server["password"],
                method: server["shadowsocks_security"]
            },
            streamSettings: stream_settings_result
        },
        dialer_proxy: dialer_proxy
    };
};
