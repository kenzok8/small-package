"use strict";

import { port_array, stream_settings } from "../common/stream.mjs";

export function socks_outbound(server, tag) {
    const stream_settings_object = stream_settings(server, "socks", tag);
    const stream_settings_result = stream_settings_object["stream_settings"];
    const dialer_proxy = stream_settings_object["dialer_proxy"];
    let settings = {
        address: server["server"],
        port: port_array(server["server_port"])[0]
    };
    if (server["username"] && server["password"]) {
        settings["user"] = server["username"];
        settings["pass"] = server["password"];
    }
    return {
        outbound: {
            protocol: "socks",
            tag: tag,
            settings: settings,
            streamSettings: stream_settings_result
        },
        dialer_proxy: dialer_proxy
    };
};
