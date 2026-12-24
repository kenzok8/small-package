/* SYNCED FROM portal-engine-core v0.2.2 — DO NOT EDIT DIRECTLY */
#ifndef PORTAL_ROUTER_DAEMON_H
#define PORTAL_ROUTER_DAEMON_H

#ifdef PORTAL_ROLE_GATEWAY

static char g_status_file[256] = "";
static char g_log_file[256] = "";
static char g_learn_cmd[256] = "";
static char g_cur_state[32] = "stopped";
static char g_cur_detail[128] = "";
static char g_cur_notice[32] = "";
static char g_cur_profile[16] = "100";

static void write_diag_file(const char *ev_buf) {
    if (!g_status_file[0] || !ev_buf || !ev_buf[0]) return;
    char diag_path[272];
    size_t len = strlen(g_status_file);
    if (len >= 5 && strcmp(g_status_file + len - 5, ".json") == 0) {
        size_t base_len = len - 5;
        if (base_len > sizeof(diag_path) - 11) base_len = sizeof(diag_path) - 11;
        snprintf(diag_path, sizeof(diag_path), "%.*s.diag.json", (int)base_len, g_status_file);
    } else {
        size_t base_len = len;
        if (base_len > sizeof(diag_path) - 11) base_len = sizeof(diag_path) - 11;
        snprintf(diag_path, sizeof(diag_path), "%.*s.diag.json", (int)base_len, g_status_file);
    }
    char tmp_path[280];
    snprintf(tmp_path, sizeof(tmp_path), "%s.tmp", diag_path);
    int fd = open(tmp_path, O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW, 0644);
    if (fd < 0) return;
    size_t elen = strlen(ev_buf);
    ssize_t ignored = write(fd, ev_buf, elen);
    if (ignored >= 0) {
        ignored = write(fd, "\n", 1);
    }
    (void)ignored;
    close(fd);
    (void)rename(tmp_path, diag_path);
}

static void extract_json_str(const char *json, const char *key, char *out, size_t cap) {
    if (!out || cap == 0) return;
    out[0] = '\0';
    if (!json || !key) return;
    char pat[64];
    snprintf(pat, sizeof(pat), "\"%s\":\"", key);
    const char *p = strstr(json, pat);
    if (!p) return;
    p += strlen(pat);
    size_t i = 0;
    while (*p && *p != '"' && i + 1 < cap) {
        if (*p == '\\' && p[1]) {
            p++;
        }
        out[i++] = *p++;
    }
    out[i] = '\0';
}

static unsigned extract_json_uint(const char *json, const char *key) {
    if (!json || !key) return 0;
    char pat[64];
    snprintf(pat, sizeof(pat), "\"%s\":", key);
    const char *p = strstr(json, pat);
    if (!p) return 0;
    p += strlen(pat);
    while (*p == ' ' || *p == '\t' || *p == '"') p++;
    return (unsigned)strtoul(p, NULL, 10);
}

static int is_locally_administered(const uint8_t m[6]) {
    return (m[0] & 0x02) != 0;
}

typedef struct {
    uint8_t other[6];
    int has_other;
    unsigned count;
    double last_report_at;
} ConflictState;

static ConflictState g_conflict_ps5 = { {0}, 0, 0, -1000.0 };
static ConflictState g_conflict_portal = { {0}, 0, 0, -1000.0 };

typedef struct {
    char ip[16];
    char mac[18];
    char last_ip[16];
    char last_mac[18];
    int pending;
    int ip_changed;
    double last_write_at;
} LearnState;

static LearnState g_learn_ps5 = { "", "", "", "", 0, 0, -1000.0 };
static LearnState g_learn_portal = { "", "", "", "", 0, 0, -1000.0 };

static void learn_schedule(const char *role) {
    if (!g_learn_cmd[0] || !role) return;
    LearnState *st = NULL;
    char cur_ip[16] = "", cur_mac[18] = "";
    if (strcmp(role, "ps5") == 0) {
        if (!g_has_ps5_mac || !g_ps5_ip) return;
        format_ip_str(g_ps5_ip, cur_ip);
        format_mac_str(g_ps5_mac, cur_mac);
        st = &g_learn_ps5;
    } else if (strcmp(role, "portal") == 0) {
        if (!g_has_portal_mac || !g_portal_ip) return;
        format_ip_str(g_portal_ip, cur_ip);
        format_mac_str(g_portal_mac, cur_mac);
        st = &g_learn_portal;
    } else {
        return;
    }
    if (strcmp(cur_ip, st->last_ip) == 0 && strcmp(cur_mac, st->last_mac) == 0) {
        st->pending = 0;
        st->ip_changed = 0;
        return;
    }
    if (st->last_ip[0] && strcmp(cur_ip, st->last_ip) != 0) {
        st->ip_changed = 1;
    }
    snprintf(st->ip, sizeof(st->ip), "%s", cur_ip);
    snprintf(st->mac, sizeof(st->mac), "%s", cur_mac);
    st->pending = 1;
}

static char s_last_verify[96] = "";

static void spawn_helper(const char *a1, const char *a2, const char *a3,
                         const char *a4, const char *a5) {
    if (!g_learn_cmd[0] || !a1 || !a1[0]) return;
    pid_t pid = fork();
    if (pid < 0) return;
    if (pid == 0) {
        setsid();
        pid_t pid2 = fork();
        if (pid2 < 0) _exit(127);
        if (pid2 > 0) _exit(0);
        int devnull = open("/dev/null", O_RDWR);
        if (devnull >= 0) {
            dup2(devnull, STDIN_FILENO);
            dup2(devnull, STDOUT_FILENO);
            dup2(devnull, STDERR_FILENO);
            if (devnull > STDERR_FILENO) close(devnull);
        }
        for (int fd = 3; fd < 256; fd++) {
            close(fd);
        }
        const char *args[5] = { a1, a2, a3, a4, a5 };
        char *argv[7];
        int argc = 0;
        argv[argc++] = g_learn_cmd;
        for (int i = 0; i < 5 && args[i] != NULL; i++) {
            argv[argc++] = (char *)args[i];
        }
        argv[argc] = NULL;
        execv(g_learn_cmd, argv);
        _exit(127);
    }
    int status = 0;
    while (waitpid(pid, &status, 0) < 0 && errno == EINTR) {}
}

static void spawn_learn(const char *role, const char *ip, const char *mac) {
    if (!g_learn_cmd[0] || !role || !ip || !ip[0] || !mac || !mac[0]) return;
    spawn_helper("learn", role, ip, mac, NULL);
}

static void verify_schedule(void) {
    if (!g_learn_cmd[0] || !g_ps5_ip || !g_portal_ip) return;
    char ps5_ip[16] = "", portal_ip[16] = "";
    char ps5_mac[18] = "-", portal_mac[18] = "-";
    format_ip_str(g_ps5_ip, ps5_ip);
    format_ip_str(g_portal_ip, portal_ip);
    if (g_has_ps5_mac) format_mac_str(g_ps5_mac, ps5_mac);
    if (g_has_portal_mac) format_mac_str(g_portal_mac, portal_mac);
    char key[96];
    snprintf(key, sizeof(key), "%s|%s|%s|%s", ps5_ip, ps5_mac, portal_ip, portal_mac);
    if (strcmp(key, s_last_verify) == 0) return;
    snprintf(s_last_verify, sizeof(s_last_verify), "%s", key);
    spawn_helper("verify", ps5_ip, ps5_mac, portal_ip, portal_mac);
}

static void learn_flush(double now) {
    if (!g_learn_cmd[0]) return;
    LearnState *states[2] = { &g_learn_ps5, &g_learn_portal };
    const char *roles[2] = { "ps5", "portal" };
    for (int i = 0; i < 2; i++) {
        LearnState *st = states[i];
        if (!st->pending) continue;
        if (!st->ip_changed && st->last_write_at > -500.0 && (now - st->last_write_at < 60.0)) continue;
        spawn_learn(roles[i], st->ip, st->mac);
        snprintf(st->last_ip, sizeof(st->last_ip), "%s", st->ip);
        snprintf(st->last_mac, sizeof(st->last_mac), "%s", st->mac);
        st->last_write_at = now;
        st->pending = 0;
        st->ip_changed = 0;
    }
}

static void append_log_file(const char *msg) {
    if (!g_log_file[0] || !msg || !msg[0]) return;

    struct stat st;
    if (stat(g_log_file, &st) == 0 && st.st_size > 65536) {
        static char tail_buf[33000];
        int rfd = open(g_log_file, O_RDONLY | O_NOFOLLOW);
        if (rfd >= 0) {
            off_t keep_start = st.st_size - 32768;
            if (keep_start > 0 && lseek(rfd, keep_start, SEEK_SET) >= 0) {
                ssize_t nr = read(rfd, tail_buf, sizeof(tail_buf) - 1);
                close(rfd);
                if (nr > 0) {
                    tail_buf[nr] = '\0';
                    char *nl = strchr(tail_buf, '\n');
                    const char *write_ptr = (nl && nl + 1 < tail_buf + nr) ? (nl + 1) : tail_buf;
                    char tmp_log[272];
                    snprintf(tmp_log, sizeof(tmp_log), "%s.tmp", g_log_file);
                    int wfd = open(tmp_log, O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW, 0644);
                    if (wfd >= 0) {
                        size_t wlen = strlen(write_ptr);
                        ssize_t ignored = write(wfd, write_ptr, wlen);
                        (void)ignored;
                        close(wfd);
                        rename(tmp_log, g_log_file);
                    }
                }
            } else {
                close(rfd);
            }
        }
    }

    time_t now_t = time(NULL);
    struct tm tm_now;
    char tbuf[24] = "00-00 00:00:00";
    if (localtime_r(&now_t, &tm_now) != NULL) {
        strftime(tbuf, sizeof(tbuf), "%m-%d %H:%M:%S", &tm_now);
    }
    int fd = open(g_log_file, O_WRONLY | O_CREAT | O_APPEND | O_NOFOLLOW, 0644);
    if (fd >= 0) {
        FILE *f = fdopen(fd, "a");
        if (f) {
            fprintf(f, "[%s] %s\n", tbuf, msg);
            fclose(f);
        } else {
            close(fd);
        }
    }
}

static void write_status_file(void) {
    if (!g_status_file[0]) return;
    char tmp_path[272];
    snprintf(tmp_path, sizeof(tmp_path), "%s.tmp", g_status_file);
    int fd = open(tmp_path, O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW, 0644);
    if (fd < 0) return;
    FILE *f = fdopen(fd, "w");
    if (!f) {
        close(fd);
        return;
    }

    char ps5_ip_s[16] = "", portal_ip_s[16] = "";
    char ps5_mac_s[18] = "", portal_mac_s[18] = "";
    if (g_ps5_ip) format_ip_str(g_ps5_ip, ps5_ip_s);
    if (g_portal_ip) format_ip_str(g_portal_ip, portal_ip_s);
    if (g_has_ps5_mac) format_mac_str(g_ps5_mac, ps5_mac_s);
    if (g_has_portal_mac) format_mac_str(g_portal_mac, portal_mac_s);

    char esc_state[64], esc_detail[256], esc_iface[64], esc_guard[224], esc_notice[64];
    json_escape_str(g_cur_state, esc_state, sizeof(esc_state));
    json_escape_str(g_cur_detail, esc_detail, sizeof(esc_detail));
    json_escape_str(g_iface, esc_iface, sizeof(esc_iface));
    json_escape_str(platform_guard_status_str(), esc_guard, sizeof(esc_guard));
    json_escape_str(g_cur_notice, esc_notice, sizeof(esc_notice));

    int active_pid = (strcmp(g_cur_state, "stopped") == 0) ? 0 : (int)getpid();
    const char *mode_s = g_mode_l3 ? "l3" : (g_mode_nat ? "compat" : (g_mode_oneway ? "direct" : "twoway"));

    fprintf(f,
            "{\"pid\":%d,\"state\":\"%s\",\"detail\":\"%s\",\"iface\":\"%s\","
            "\"mode\":\"%s\",\"bitrate\":\"%s\",\"ps5_ip\":\"%s\",\"ps5_mac\":\"%s\","
            "\"portal_ip\":\"%s\",\"portal_mac\":\"%s\",\"guard\":\"%s\",\"notice\":\"%s\",\"updated\":%ld}\n",
            active_pid, esc_state, esc_detail, esc_iface,
            mode_s, g_cur_profile, ps5_ip_s, ps5_mac_s,
            portal_ip_s, portal_mac_s, esc_guard, esc_notice, (long)time(NULL));
    fclose(f);
    rename(tmp_path, g_status_file);
}

static void router_daemon_on_event(const char *ev_buf) {
    char type[32] = "";
    extract_json_str(ev_buf, "type", type, sizeof(type));
    if (strcmp(type, "state") == 0) {
        char st[32] = "", res[48] = "", br[16] = "", md[16] = "";
        extract_json_str(ev_buf, "state", st, sizeof(st));
        extract_json_str(ev_buf, "result", res, sizeof(res));
        extract_json_str(ev_buf, "bitrate", br, sizeof(br));
        if (!br[0]) {
            unsigned bru = extract_json_uint(ev_buf, "bitrate");
            if (bru > 0) snprintf(br, sizeof(br), "%u", bru);
        }
        extract_json_str(ev_buf, "mode", md, sizeof(md));
        if (st[0]) snprintf(g_cur_state, sizeof(g_cur_state), "%s", st);
        if (strcmp(st, "watching") == 0) {
            if (strcmp(res, "preflight_timeout") == 0) {
                snprintf(g_cur_detail, sizeof(g_cur_detail), "PS5 未响应在线探测，已退回待命");
                append_log_file("[待命] PS5 未响应在线探测，返回自动待命");
            } else if (strcmp(res, "already_streaming") == 0) {
                snprintf(g_cur_detail, sizeof(g_cur_detail), "检测到串流已在运行，等待下次连接");
                append_log_file("[待命] 检测到串流已在运行，进入短暂冷却");
                verify_schedule();
            } else if (strcmp(res, "timeout") == 0) {
                snprintf(g_cur_detail, sizeof(g_cur_detail), "握手超时未检测到启动包，已退回待命");
                append_log_file("[待命] 握手等待超时，已退回自动待命");
            } else if (strcmp(res, "stream_ended") == 0) {
                snprintf(g_cur_detail, sizeof(g_cur_detail), "串流已结束，自动返回待命");
                append_log_file("[待命] 串流已结束，返回自动待命");
            } else if (strcmp(res, "l3_nfqueue") == 0) {
                snprintf(g_cur_detail, sizeof(g_cur_detail), "三层转发待命中 (NFQUEUE)");
                append_log_file("[待命] 已自动启用三层转发模式 (NFQUEUE)，等待跨网段 PS Portal 连接 PS5");
            } else if (strcmp(res, "direct_released") == 0) {
                snprintf(g_cur_detail, sizeof(g_cur_detail), "已生效 · %s Mbps (已恢复完全直连，待命监听中)", br[0] ? br : g_cur_profile);
                char msg[160];
                snprintf(msg, sizeof(msg), "[生效] 高码率串流已生效: %s Mbps (已恢复完全双向直连)", br[0] ? br : g_cur_profile);
                append_log_file(msg);
                verify_schedule();
            } else {
                snprintf(g_cur_detail, sizeof(g_cur_detail), "等待 PS Portal 连接 PS5");
                append_log_file("[待命] 等待 PS Portal 连接 PS5");
            }
        } else if (strcmp(st, "bursting") == 0) {
            g_cur_notice[0] = '\0';
            snprintf(g_cur_detail, sizeof(g_cur_detail), "正在协商高码率 (120s)");
            append_log_file("[握手] 检测到设备唤醒，正在协商高码率");
        } else if (strcmp(st, "streaming") == 0) {
            g_cur_notice[0] = '\0';
            const char *m_cn = (strcmp(md, "l3") == 0) ? "三层模式" : ((strcmp(md, "compat") == 0) ? "兼容模式" : "直连模式");
            snprintf(g_cur_detail, sizeof(g_cur_detail), "已生效 · %s Mbps (%s)", br[0] ? br : g_cur_profile, m_cn);
            char msg[160];
            snprintf(msg, sizeof(msg), "[生效] 高码率串流已生效: %s Mbps (%s)", br[0] ? br : g_cur_profile, m_cn);
            append_log_file(msg);
            verify_schedule();
        } else if (strcmp(st, "stopped") == 0) {
            g_cur_notice[0] = '\0';
        } else if (strcmp(st, "listening") == 0) {
            snprintf(g_cur_detail, sizeof(g_cur_detail), "手动模式监听中");
            append_log_file("[监听] 手动模式等待握手");
        } else if (strcmp(st, "out_of_lan") == 0) {
            snprintf(g_cur_detail, sizeof(g_cur_detail), "目标设备路由不在当前网桥子网内");
            append_log_file("[异常] 目标设备路由不在当前网桥子网内");
        }
        write_status_file();
    } else if (strcmp(type, "preflight") == 0) {
        snprintf(g_cur_state, sizeof(g_cur_state), "preflight");
        snprintf(g_cur_detail, sizeof(g_cur_detail), "正在探测 PS5 与 Portal 在线状态");
        append_log_file("[探测] 检测到 Portal 唤醒信号，正在探测 PS5");
        write_status_file();
    } else if (strcmp(type, "stream_enhanced") == 0) {
        char br[16] = "";
        extract_json_str(ev_buf, "bitrate", br, sizeof(br));
        if (!br[0]) {
            unsigned bru = extract_json_uint(ev_buf, "bitrate");
            if (bru > 0) snprintf(br, sizeof(br), "%u", bru);
        }
        char msg[128];
        snprintf(msg, sizeof(msg), "[注入] 已修改 LaunchSpec 握手码率为 %s Mbps", br[0] ? br : g_cur_profile);
        append_log_file(msg);
    } else if (strcmp(type, "peer_mac") == 0) {
        char role[16] = "", mac[24] = "";
        extract_json_str(ev_buf, "role", role, sizeof(role));
        extract_json_str(ev_buf, "mac", mac, sizeof(mac));
        char msg[128];
        snprintf(msg, sizeof(msg), "[设备] 已识别 %s MAC: %s", strcmp(role, "ps5") == 0 ? "PS5" : "Portal", mac);
        append_log_file(msg);
        write_status_file();
        learn_schedule(role);
        learn_flush(monotonic_seconds());
    } else if (strcmp(type, "ip_updated") == 0) {
        char role[16] = "", ip[24] = "", old_ip[24] = "";
        extract_json_str(ev_buf, "role", role, sizeof(role));
        extract_json_str(ev_buf, "ip", ip, sizeof(ip));
        extract_json_str(ev_buf, "old_ip", old_ip, sizeof(old_ip));
        char msg[128];
        snprintf(msg, sizeof(msg), "[设备] %s IP 已更新: %s -> %s", strcmp(role, "ps5") == 0 ? "PS5" : "Portal", old_ip, ip);
        append_log_file(msg);
        write_status_file();
        learn_schedule(role);
        learn_flush(monotonic_seconds());
    } else if (strcmp(type, "ip_conflict") == 0) {
        char role[16] = "", ip[24] = "", mac[24] = "", other[24] = "";
        extract_json_str(ev_buf, "role", role, sizeof(role));
        extract_json_str(ev_buf, "ip", ip, sizeof(ip));
        extract_json_str(ev_buf, "mac", mac, sizeof(mac));
        extract_json_str(ev_buf, "other", other, sizeof(other));
        int is_rand = (extract_json_uint(ev_buf, "random") != 0);
        unsigned cnt = extract_json_uint(ev_buf, "count");
        const char *rlabel = (strcmp(role, "ps5") == 0) ? "PS5" : "Portal";
        char cnt_part[48] = "";
        if (cnt > 1) {
            snprintf(cnt_part, sizeof(cnt_part), "，近 10 分钟 %u 次", cnt);
        }
        char msg[320];
        snprintf(msg, sizeof(msg),
                 "[警告] IP 冲突: %s (%s) 当前 MAC %s，另一设备 %s%s也在使用该 IP%s；建议在路由器为 %s 绑定静态 DHCP",
                 rlabel, ip, mac, other,
                 is_rand ? "（随机 MAC）" : "",
                 cnt_part, rlabel);
        append_log_file(msg);
        if (g_learn_cmd[0] && (strcmp(role, "ps5") == 0 || strcmp(role, "portal") == 0)) {
            s_last_verify[0] = '\0';
            spawn_helper("unverify", role, NULL, NULL, NULL);
        }
    } else if (strcmp(type, "mac_mismatch") == 0) {
        char role[16] = "", ip[24] = "", mac[24] = "";
        extract_json_str(ev_buf, "role", role, sizeof(role));
        extract_json_str(ev_buf, "ip", ip, sizeof(ip));
        extract_json_str(ev_buf, "mac", mac, sizeof(mac));
        char msg[128];
        snprintf(msg, sizeof(msg), "[警告] %s (%s) MAC 发生变更: %s", strcmp(role, "ps5") == 0 ? "PS5" : "Portal", ip, mac);
        append_log_file(msg);
    } else if (strcmp(type, "firmware_layout_changed") == 0) {
        snprintf(g_cur_detail, sizeof(g_cur_detail), "检测到索尼固件握手结构变更，已放行直连");
        append_log_file("[警告] 检测到索尼固件握手结构变更，已保留原包直连");
        write_status_file();
    } else if (strcmp(type, "notice") == 0) {
        char code[48] = "";
        extract_json_str(ev_buf, "code", code, sizeof(code));
        if (strcmp(code, "no_firewall_tool") == 0) {
            append_log_file("[警告] 系统缺少可用的 iptables/nftables 防旁路规则工具");
            write_status_file();
        } else if (strcmp(code, "compat_fallback_direct") == 0) {
            append_log_file("[警告] 兼容模式端口池不足，已回退为直连模式");
            write_status_file();
        } else if (strcmp(code, "ipv6_detected") == 0) {
            snprintf(g_cur_notice, sizeof(g_cur_notice), "ipv6_detected");
            append_log_file("[提示] 检测到 IPv6 串流流量");
            write_status_file();
        } else if (strcmp(code, "arp_blocked") == 0) {
            snprintf(g_cur_notice, sizeof(g_cur_notice), "arp_blocked");
            append_log_file("[警告] 疑似跨 AP 或交换机拦截了 ARP 引导，请将 PS Portal 连接至本路由器或关闭副路由 ARP 代理/隔离");
            write_status_file();
        } else if (strcmp(code, "udp_offload") == 0 || strcmp(code, "udp_offload_early") == 0) {
            snprintf(g_cur_notice, sizeof(g_cur_notice), "udp_offload");
            append_log_file("[警告] 检测到 UDP/9296 可能被路由器硬件加速提前卸载，建议关闭硬件加速后重试");
            write_status_file();
        }
    } else if (strcmp(type, "error") == 0) {
        char code[48] = "";
        extract_json_str(ev_buf, "code", code, sizeof(code));
        snprintf(g_cur_state, sizeof(g_cur_state), "error");
        if (strcmp(code, "mac_conflict") == 0) {
            snprintf(g_cur_detail, sizeof(g_cur_detail), "检测到设备 MAC 地址冲突");
            append_log_file("[错误] 检测到设备 MAC 冲突，已中止");
        } else if (strcmp(code, "perm_denied") == 0) {
            snprintf(g_cur_detail, sizeof(g_cur_detail), "无法打开二层原始套接字 (需 root 权限)");
            append_log_file("[错误] 无法打开 AF_PACKET 原始套接字");
        } else {
            snprintf(g_cur_detail, sizeof(g_cur_detail), "引擎运行错误 (%s)", code);
            append_log_file("[错误] 引擎运行发生异常");
        }
        write_status_file();
    } else if (strcmp(type, "diag_funnel") == 0) {
        write_diag_file(ev_buf);
    }
}

static void report_ip_conflict(const char *role, uint32_t ip, const uint8_t cur[6],
                               const uint8_t other[6], double now) {
    ConflictState *st = (strcmp(role, "ps5") == 0) ? &g_conflict_ps5 : &g_conflict_portal;
    int is_new = !st->has_other || memcmp(st->other, other, 6) != 0 || st->last_report_at < -500.0;
    if (is_new) {
        memcpy(st->other, other, 6);
        st->has_other = 1;
        st->count = 0;
        st->last_report_at = now;
        char ip_s[16], cur_s[18], oth_s[18];
        format_ip_str(ip, ip_s);
        format_mac_str(cur, cur_s);
        format_mac_str(other, oth_s);
        emit_event("{\"type\":\"ip_conflict\",\"role\":\"%s\",\"ip\":\"%s\",\"mac\":\"%s\",\"other\":\"%s\",\"random\":%d,\"count\":%u}",
                   role, ip_s, cur_s, oth_s, is_locally_administered(other), 1U);
        return;
    }
    st->count++;
    if (now - st->last_report_at >= 600.0) {
        unsigned cnt = st->count;
        st->count = 0;
        st->last_report_at = now;
        char ip_s[16], cur_s[18], oth_s[18];
        format_ip_str(ip, ip_s);
        format_mac_str(cur, cur_s);
        format_mac_str(other, oth_s);
        emit_event("{\"type\":\"ip_conflict\",\"role\":\"%s\",\"ip\":\"%s\",\"mac\":\"%s\",\"other\":\"%s\",\"random\":%d,\"count\":%u}",
                   role, ip_s, cur_s, oth_s, is_locally_administered(other), cnt);
    }
}

static inline void router_daemon_set_profile(const char *p) {
    snprintf(g_cur_profile, sizeof(g_cur_profile), "%s", p ? p : "100");
}

static inline void router_daemon_set_state(const char *st, const char *detail) {
    snprintf(g_cur_state, sizeof(g_cur_state), "%s", st ? st : "");
    snprintf(g_cur_detail, sizeof(g_cur_detail), "%s", detail ? detail : "");
    write_status_file();
}

static inline void router_daemon_report_error(const char *detail) {
    snprintf(g_cur_state, sizeof(g_cur_state), "error");
    snprintf(g_cur_detail, sizeof(g_cur_detail), "%s", detail ? detail : "");
    append_log_file(g_cur_detail);
    write_status_file();
}

static inline void router_daemon_mark_stopped(void) {
    if (g_status_file[0]) {
        snprintf(g_cur_state, sizeof(g_cur_state), "stopped");
        snprintf(g_cur_detail, sizeof(g_cur_detail), "已停止");
        write_status_file();
        append_log_file("[停止] 引擎已停止并恢复网络直连");
    }
}

static inline void router_daemon_set_hint_baseline(const char *role, uint32_t ip, const uint8_t mac[6]) {
    if (!role || !ip || !mac) return;
    LearnState *st = (strcmp(role, "ps5") == 0) ? &g_learn_ps5 : &g_learn_portal;
    format_ip_str(ip, st->last_ip);
    format_mac_str(mac, st->last_mac);
}

static inline void router_daemon_append_log(const char *msg) {
    append_log_file(msg);
}

static inline void router_daemon_write_status(void) {
    write_status_file();
}

static inline void router_daemon_learn_flush(double now) {
    learn_flush(now);
}

static inline int router_daemon_is_locally_administered(const uint8_t m[6]) {
    return is_locally_administered(m);
}

static inline void router_daemon_report_ip_conflict(const char *role, uint32_t ip, const uint8_t cur[6],
                                                    const uint8_t other[6], double now) {
    report_ip_conflict(role, ip, cur, other, now);
}

#endif /* PORTAL_ROLE_GATEWAY */

#endif /* PORTAL_ROUTER_DAEMON_H */
