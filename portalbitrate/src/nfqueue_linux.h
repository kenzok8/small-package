/* SYNCED FROM portal-engine-core v0.2.5 — DO NOT EDIT DIRECTLY */
#ifndef NFQUEUE_LINUX_H
#define NFQUEUE_LINUX_H

#ifdef __linux__

#include <stdint.h>
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <errno.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <sys/uio.h>
#include <arpa/inet.h>
#include <linux/netlink.h>
#include <linux/netfilter.h>
#include <linux/netfilter/nfnetlink.h>
#include <linux/netfilter/nfnetlink_queue.h>

#define LINUX_NFQ_QUEUE_NUM 92
#define LINUX_ECM_MARK_DIR "/var/run/syspulse-portal"
#define LINUX_ECM_MARK_FILE "/var/run/syspulse-portal/ecm_udp9296.added"

#ifndef NFQA_CFG_FLAGS
#define NFQA_CFG_FLAGS 4
#endif
#ifndef NFQA_CFG_MASK
#define NFQA_CFG_MASK 5
#endif
#ifndef NFQA_CFG_F_FAIL_OPEN
#define NFQA_CFG_F_FAIL_OPEN (1U << 0)
#endif
#ifndef NFQNL_COPY_PACKET
#define NFQNL_COPY_PACKET 2
#endif

static uint32_t g_linux_nfq_seq = 1;
static int g_linux_ecm_udp9296_added = 0;

static int linux_nfq_ecm_has_port9296(void) {
    FILE *f = fopen("/proc/sys/net/ecm/udp_denied_ports", "r");
    if (!f) {
        return 0;
    }
    char buf[512];
    int found = 0;
    while (fgets(buf, sizeof(buf), f)) {
        const char *p = buf;
        while (*p) {
            while (*p && (*p < '0' || *p > '9')) p++;
            if (!*p) break;
            const char *start = p;
            while (*p >= '0' && *p <= '9') p++;
            if ((p - start) == 4 && memcmp(start, "9296", 4) == 0) {
                found = 1;
                break;
            }
        }
        if (found) break;
    }
    fclose(f);
    return found;
}

static void linux_nfq_ecm_deny_enable(void) {
    if (access("/proc/sys/net/ecm/udp_denied_ports", R_OK | W_OK) != 0) {
        return;
    }
    if (linux_nfq_ecm_has_port9296()) {
        return;
    }
    FILE *f = fopen("/proc/sys/net/ecm/udp_denied_ports", "w");
    if (!f) {
        return;
    }
    (void)fputs("add 9296\n", f);
    (void)fclose(f);
    if (linux_nfq_ecm_has_port9296()) {
        g_linux_ecm_udp9296_added = 1;
        (void)mkdir(LINUX_ECM_MARK_DIR, 0755);
        FILE *mf = fopen(LINUX_ECM_MARK_FILE, "w");
        if (mf) (void)fclose(mf);
    }
}

static void linux_nfq_ecm_deny_disable(void) {
    if (!g_linux_ecm_udp9296_added && access(LINUX_ECM_MARK_FILE, F_OK) != 0) {
        return;
    }
    FILE *f = fopen("/proc/sys/net/ecm/udp_denied_ports", "w");
    if (f) {
        (void)fputs("del 9296\n", f);
        (void)fclose(f);
    }
    (void)unlink(LINUX_ECM_MARK_FILE);
    g_linux_ecm_udp9296_added = 0;
}

static inline uint32_t linux_nfq_align(uint32_t len) {
    return (len + 3U) & ~3U;
}

static inline void linux_nfq_ip_to_str(uint32_t ip_net, char out[16]) {
    struct in_addr addr;
    addr.s_addr = ip_net;
    if (!inet_ntop(AF_INET, &addr, out, 16)) {
        snprintf(out, 16, "0.0.0.0");
    }
}

static void linux_nfq_prepare_modules(void) {
    const char *const mod1[] = { "modprobe", "xt_NFQUEUE", NULL };
    const char *const mod2[] = { "modprobe", "nfnetlink_queue", NULL };
    const char *const mod3[] = { "modprobe", "nft_queue", NULL };
    (void)linux_run_cmd_quiet(mod1);
    (void)linux_run_cmd_quiet(mod2);
    (void)linux_run_cmd_quiet(mod3);
}

static void linux_nfq_fw4_exempt_remove(void) {
    const char *cleanup =
        "(which nft >/dev/null 2>&1 || [ -x /usr/sbin/nft ] || [ -x /sbin/nft ]) || exit 0; "
        "nft -a list chain inet fw4 forward 2>/dev/null | "
        "awk '/syspulse_portal_no_offload/ && /# handle [0-9]+/ { print $NF }' | "
        "while read -r h; do "
        "[ -n \"$h\" ] && nft delete rule inet fw4 forward handle \"$h\" 2>/dev/null || true; "
        "done";
    const char *const sh_clean[] = { "sh", "-c", cleanup, NULL };
    linux_run_cmd_quiet(sh_clean);
}

static int linux_nfq_fw4_exempt_install(const char *portal_str, const char *ps5_str) {
    linux_nfq_fw4_exempt_remove();

    char cmd[1024];
    snprintf(cmd, sizeof(cmd),
        "(which nft >/dev/null 2>&1 || [ -x /usr/sbin/nft ] || [ -x /sbin/nft ]) || exit 1; "
        "nft list chain inet fw4 forward 2>/dev/null | grep -qE 'flow (offload|add) @' || exit 1; "
        "nft 'insert rule inet fw4 forward ip saddr %s ip daddr %s udp dport 9296 ct state established,related accept comment \"syspulse_portal_no_offload\"; "
        "insert rule inet fw4 forward ip saddr %s ip daddr %s udp sport 9296 ct state established,related accept comment \"syspulse_portal_no_offload\"'",
        portal_str, ps5_str, ps5_str, portal_str);
    const char *const sh_inst[] = { "sh", "-c", cmd, NULL };
    return (linux_run_cmd_quiet(sh_inst) == 0) ? 1 : 0;
}

static void linux_remove_nfqueue_rules(void) {
    const char *cleanup =
        "nft delete table ip syspulse_portal_nfq 2>/dev/null || true; "
        "for bin in iptables iptables-legacy; do "
        "(which $bin >/dev/null 2>&1 || [ -x /usr/sbin/$bin ] || [ -x /sbin/$bin ]) || continue; "
        "$bin -t mangle -D FORWARD -j SYSPULSE_PORTAL_NFQ 2>/dev/null || true; "
        "$bin -t mangle -F SYSPULSE_PORTAL_NFQ 2>/dev/null || true; "
        "$bin -t mangle -X SYSPULSE_PORTAL_NFQ 2>/dev/null || true; "
        "done";
    const char *const sh_clean[] = { "sh", "-c", cleanup, NULL };
    linux_run_cmd_quiet(sh_clean);
    linux_nfq_fw4_exempt_remove();
    linux_nfq_ecm_deny_disable();
    snprintf(g_linux_guard_desc, sizeof(g_linux_guard_desc), "none");
}

static int linux_install_nfqueue_rules(uint32_t portal_ip_net, uint32_t ps5_ip_net, uint16_t qnum) {
    char portal_str[16], ps5_str[16];
    linux_nfq_ip_to_str(portal_ip_net, portal_str);
    linux_nfq_ip_to_str(ps5_ip_net, ps5_str);

    /* QCA ECM/SFE/PPE would offload UDP/9296 around mangle FORWARD unless denied */
    linux_nfq_ecm_deny_enable();

    char nft_cmd[1024];
    snprintf(nft_cmd, sizeof(nft_cmd),
        "(which nft >/dev/null 2>&1 || [ -x /usr/sbin/nft ] || [ -x /sbin/nft ]) || exit 1; "
        "nft delete table ip syspulse_portal_nfq 2>/dev/null || true; "
        "nft 'add table ip syspulse_portal_nfq; "
        "add chain ip syspulse_portal_nfq forward { type filter hook forward priority mangle; policy accept; }; "
        "add rule ip syspulse_portal_nfq forward ip saddr %s ip daddr %s udp dport 9296 queue num %u bypass'",
        portal_str, ps5_str, (unsigned)qnum);

    const char *const sh_nft[] = { "sh", "-c", nft_cmd, NULL };
    if (linux_run_cmd_quiet(sh_nft) == 0) {
        int fw4_ex = linux_nfq_fw4_exempt_install(portal_str, ps5_str);
        snprintf(g_linux_guard_desc, sizeof(g_linux_guard_desc),
                 fw4_ex ? "nft(mangle+nfq%u+fw4exempt)" : "nft(mangle+nfq%u)", (unsigned)qnum);
        return 0;
    }

    char cmd[1280];
    snprintf(cmd, sizeof(cmd),
        "ok=0; "
        "for bin in iptables iptables-legacy; do "
        "(which $bin >/dev/null 2>&1 || [ -x /usr/sbin/$bin ] || [ -x /sbin/$bin ]) || continue; "
        "$bin -t mangle -N SYSPULSE_PORTAL_NFQ 2>/dev/null || true; "
        "$bin -t mangle -F SYSPULSE_PORTAL_NFQ 2>/dev/null || continue; "
        "$bin -t mangle -A SYSPULSE_PORTAL_NFQ -s %s -d %s -p udp --dport 9296 -j SKIPLOG 2>/dev/null || true; "
        "if $bin -t mangle -A SYSPULSE_PORTAL_NFQ -s %s -d %s -p udp --dport 9296 -j NFQUEUE --queue-num %u --queue-bypass 2>/dev/null; then "
        "$bin -t mangle -D FORWARD -j SYSPULSE_PORTAL_NFQ 2>/dev/null || true; "
        "if $bin -t mangle -I FORWARD 1 -j SYSPULSE_PORTAL_NFQ 2>/dev/null; then ok=1; break; fi; "
        "fi; "
        "done; "
        "[ \"$ok\" -eq 1 ]",
        portal_str, ps5_str, portal_str, ps5_str, (unsigned)qnum);

    const char *const sh_inst[] = { "sh", "-c", cmd, NULL };
    if (linux_run_cmd_quiet(sh_inst) == 0) {
        snprintf(g_linux_guard_desc, sizeof(g_linux_guard_desc), "iptables(mangle+nfq%u)", (unsigned)qnum);
        return 0;
    }
    linux_remove_nfqueue_rules();
    snprintf(g_linux_guard_desc, sizeof(g_linux_guard_desc), "WARN:missing-nfqueue-rule");
    return -1;
}

static int linux_nfq_send_cfg(int fd, uint8_t family, uint16_t res_id,
                              uint16_t attr_type, const void *attr_val, uint16_t attr_len,
                              uint16_t extra_type, const void *extra_val, uint16_t extra_len,
                              int wait_ack) {
    uint8_t buf[256];
    memset(buf, 0, sizeof(buf));

    struct nlmsghdr *nlh = (struct nlmsghdr *)buf;
    uint32_t offset = (uint32_t)sizeof(struct nlmsghdr);

    struct nfgenmsg *nfg = (struct nfgenmsg *)(buf + offset);
    nfg->nfgen_family = family;
    nfg->version = NFNETLINK_V0;
    nfg->res_id = htons(res_id);
    offset += (uint32_t)sizeof(struct nfgenmsg);

    if (attr_len > 0 && attr_val != NULL) {
        struct nlattr *nla = (struct nlattr *)(buf + offset);
        nla->nla_len = (uint16_t)(NLA_HDRLEN + attr_len);
        nla->nla_type = attr_type;
        memcpy(buf + offset + NLA_HDRLEN, attr_val, attr_len);
        offset += linux_nfq_align((uint32_t)nla->nla_len);
    }

    if (extra_len > 0 && extra_val != NULL) {
        struct nlattr *nla2 = (struct nlattr *)(buf + offset);
        nla2->nla_len = (uint16_t)(NLA_HDRLEN + extra_len);
        nla2->nla_type = extra_type;
        memcpy(buf + offset + NLA_HDRLEN, extra_val, extra_len);
        offset += linux_nfq_align((uint32_t)nla2->nla_len);
    }

    uint32_t seq = g_linux_nfq_seq++;
    nlh->nlmsg_len = offset;
    nlh->nlmsg_type = (uint16_t)((NFNL_SUBSYS_QUEUE << 8) | NFQNL_MSG_CONFIG);
    nlh->nlmsg_flags = (uint16_t)(NLM_F_REQUEST | (wait_ack ? NLM_F_ACK : 0));
    nlh->nlmsg_seq = seq;
    nlh->nlmsg_pid = 0;

    struct sockaddr_nl dst;
    memset(&dst, 0, sizeof(dst));
    dst.nl_family = AF_NETLINK;

    ssize_t sent = sendto(fd, buf, offset, 0, (struct sockaddr *)&dst, sizeof(dst));
    if (sent < 0 || (uint32_t)sent != offset) {
        return -1;
    }
    if (!wait_ack) {
        return 0;
    }

    uint8_t ack_buf[2048];
    for (int tries = 0; tries < 8; tries++) {
        ssize_t n = recv(fd, ack_buf, sizeof(ack_buf), 0);
        if (n < 0) {
            if (errno == EINTR) continue;
            return -1;
        }
        uint32_t aoff = 0;
        uint32_t atotal = (uint32_t)n;
        while (aoff + sizeof(struct nlmsghdr) <= atotal) {
            struct nlmsghdr rh;
            memcpy(&rh, ack_buf + aoff, sizeof(rh));
            if (rh.nlmsg_len < sizeof(struct nlmsghdr) || aoff + rh.nlmsg_len > atotal) {
                break;
            }
            if (rh.nlmsg_type == NLMSG_ERROR &&
                rh.nlmsg_len >= sizeof(struct nlmsghdr) + sizeof(struct nlmsgerr)) {
                struct nlmsgerr err;
                memcpy(&err, ack_buf + aoff + sizeof(struct nlmsghdr), sizeof(err));
                if (err.msg.nlmsg_seq == seq) {
                    return (err.error == 0) ? 0 : -1;
                }
            }
            uint32_t step = linux_nfq_align(rh.nlmsg_len);
            if (step == 0 || aoff + step > atotal) break;
            aoff += step;
        }
    }
    return -1;
}

static int linux_nfq_open(uint16_t qnum) {
    linux_nfq_prepare_modules();
    linux_remove_nfqueue_rules();

    int fd = socket(AF_NETLINK, SOCK_RAW | SOCK_CLOEXEC, NETLINK_NETFILTER);
    if (fd < 0) return -1;

    int rcvbuf = 512 * 1024;
    (void)setsockopt(fd, SOL_SOCKET, SO_RCVBUF, &rcvbuf, sizeof(rcvbuf));

    struct timeval tv;
    tv.tv_sec = 1;
    tv.tv_usec = 500000;
    (void)setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));

    struct sockaddr_nl local;
    memset(&local, 0, sizeof(local));
    local.nl_family = AF_NETLINK;
    if (bind(fd, (struct sockaddr *)&local, sizeof(local)) < 0) {
        close(fd);
        return -1;
    }

    struct nfqnl_msg_config_cmd cmd;
    memset(&cmd, 0, sizeof(cmd));

    /* PF_BIND only: global PF_UNBIND is deprecated since Linux 3.8 and can disrupt other NFQUEUE apps */
    cmd.command = NFQNL_CFG_CMD_PF_BIND;
    cmd.pf = htons(AF_INET);
    (void)linux_nfq_send_cfg(fd, AF_UNSPEC, 0, NFQA_CFG_CMD, &cmd, sizeof(cmd), 0, NULL, 0, 1);

    cmd.command = NFQNL_CFG_CMD_BIND;
    cmd.pf = htons(AF_UNSPEC);
    if (linux_nfq_send_cfg(fd, AF_UNSPEC, qnum, NFQA_CFG_CMD, &cmd, sizeof(cmd), 0, NULL, 0, 1) != 0) {
        close(fd);
        return -1;
    }

    struct nfqnl_msg_config_params params;
    memset(&params, 0, sizeof(params));
    params.copy_range = htonl(0xffffU);
    params.copy_mode = NFQNL_COPY_PACKET;
    if (linux_nfq_send_cfg(fd, AF_UNSPEC, qnum, NFQA_CFG_PARAMS, &params, sizeof(params), 0, NULL, 0, 1) != 0) {
        close(fd);
        return -1;
    }

    /* Optional FAIL_OPEN flag (Linux >= 3.6); harmless if ignored by older kernels */
    uint32_t fail_open = htonl(NFQA_CFG_F_FAIL_OPEN);
    (void)linux_nfq_send_cfg(fd, AF_UNSPEC, qnum,
                             NFQA_CFG_FLAGS, &fail_open, sizeof(fail_open),
                             NFQA_CFG_MASK, &fail_open, sizeof(fail_open), 1);

    /* Clear recv timeout before entering poll-driven runtime loop */
    tv.tv_sec = 0;
    tv.tv_usec = 0;
    (void)setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));
    return fd;
}

static int linux_nfq_send_verdict(int fd, uint16_t qnum, uint32_t pkt_id,
                                  uint32_t verdict, const uint8_t *mod_payload, size_t mod_len) {
    uint8_t hdr_buf[128];
    memset(hdr_buf, 0, sizeof(hdr_buf));

    struct nlmsghdr *nlh = (struct nlmsghdr *)hdr_buf;
    uint32_t offset = (uint32_t)sizeof(struct nlmsghdr);

    struct nfgenmsg *nfg = (struct nfgenmsg *)(hdr_buf + offset);
    nfg->nfgen_family = AF_UNSPEC;
    nfg->version = NFNETLINK_V0;
    nfg->res_id = htons(qnum);
    offset += (uint32_t)sizeof(struct nfgenmsg);

    struct nlattr *nla_v = (struct nlattr *)(hdr_buf + offset);
    nla_v->nla_len = (uint16_t)(NLA_HDRLEN + sizeof(struct nfqnl_msg_verdict_hdr));
    nla_v->nla_type = NFQA_VERDICT_HDR;
    struct nfqnl_msg_verdict_hdr vh;
    vh.verdict = htonl(verdict);
    vh.id = htonl(pkt_id);
    memcpy(hdr_buf + offset + NLA_HDRLEN, &vh, sizeof(vh));
    offset += linux_nfq_align((uint32_t)nla_v->nla_len);

    struct iovec iov[4];
    int iovcnt = 0;
    uint8_t pad[4] = {0, 0, 0, 0};
    struct nlattr nla_p;

    iov[iovcnt].iov_base = hdr_buf;
    iov[iovcnt].iov_len = offset;
    iovcnt++;

    uint32_t total_len = offset;
    if (mod_payload != NULL && mod_len > 0 && mod_len <= 65535U - NLA_HDRLEN) {
        nla_p.nla_len = (uint16_t)(NLA_HDRLEN + mod_len);
        nla_p.nla_type = NFQA_PAYLOAD;
        iov[iovcnt].iov_base = &nla_p;
        iov[iovcnt].iov_len = NLA_HDRLEN;
        iovcnt++;

        iov[iovcnt].iov_base = (void *)(uintptr_t)mod_payload;
        iov[iovcnt].iov_len = mod_len;
        iovcnt++;

        uint32_t aligned = linux_nfq_align((uint32_t)nla_p.nla_len);
        uint32_t pad_len = aligned - (uint32_t)nla_p.nla_len;
        if (pad_len > 0) {
            iov[iovcnt].iov_base = pad;
            iov[iovcnt].iov_len = pad_len;
            iovcnt++;
        }
        total_len += aligned;
    }

    nlh->nlmsg_len = total_len;
    nlh->nlmsg_type = (uint16_t)((NFNL_SUBSYS_QUEUE << 8) | NFQNL_MSG_VERDICT);
    nlh->nlmsg_flags = NLM_F_REQUEST;
    nlh->nlmsg_seq = g_linux_nfq_seq++;
    nlh->nlmsg_pid = 0;

    struct sockaddr_nl dst;
    memset(&dst, 0, sizeof(dst));
    dst.nl_family = AF_NETLINK;

    struct msghdr msg;
    memset(&msg, 0, sizeof(msg));
    msg.msg_name = &dst;
    msg.msg_namelen = sizeof(dst);
    msg.msg_iov = iov;
    msg.msg_iovlen = (size_t)iovcnt;

    ssize_t sent = sendmsg(fd, &msg, 0);
    return (sent >= 0 && (uint32_t)sent == total_len) ? 0 : -1;
}

static int linux_nfq_parse_packet(const struct nlmsghdr *nlh, uint32_t *pkt_id_out,
                                  uint8_t **payload_out, size_t *payload_len_out) {
    if (!nlh || nlh->nlmsg_type != ((NFNL_SUBSYS_QUEUE << 8) | NFQNL_MSG_PACKET)) {
        return -1;
    }
    uint32_t hdr_min = (uint32_t)(sizeof(struct nlmsghdr) + sizeof(struct nfgenmsg));
    if (nlh->nlmsg_len < hdr_min) {
        return -1;
    }

    const uint8_t *base = (const uint8_t *)nlh;
    uint32_t pos = hdr_min;
    int got_id = 0, got_payload = 0;

    while (pos + NLA_HDRLEN <= nlh->nlmsg_len) {
        struct nlattr attr;
        memcpy(&attr, base + pos, sizeof(attr));
        if (attr.nla_len < NLA_HDRLEN || pos + attr.nla_len > nlh->nlmsg_len) {
            break;
        }
        uint16_t type = (uint16_t)(attr.nla_type & 0x7fffU);
        const uint8_t *val = base + pos + NLA_HDRLEN;
        size_t val_len = (size_t)(attr.nla_len - NLA_HDRLEN);

        if (type == NFQA_PACKET_HDR && val_len >= sizeof(struct nfqnl_msg_packet_hdr)) {
            struct nfqnl_msg_packet_hdr ph;
            memcpy(&ph, val, sizeof(ph));
            if (pkt_id_out) *pkt_id_out = ntohl(ph.packet_id);
            got_id = 1;
        } else if (type == NFQA_PAYLOAD && val_len > 0) {
            if (payload_out) *payload_out = (uint8_t *)(uintptr_t)val;
            if (payload_len_out) *payload_len_out = val_len;
            got_payload = 1;
        }

        uint32_t step = linux_nfq_align((uint32_t)attr.nla_len);
        if (step == 0 || pos + step > nlh->nlmsg_len) break;
        pos += step;
    }

    return (got_id && got_payload) ? 0 : -1;
}

static int linux_nfq_conntrack_udp9296_active(uint32_t portal_ip_net, uint32_t ps5_ip_net,
                                              uint64_t *total_pkts_out, int *has_pkts_out,
                                              long *max_ttl_out) {
    if (total_pkts_out) *total_pkts_out = 0;
    if (has_pkts_out) *has_pkts_out = 0;
    if (max_ttl_out) *max_ttl_out = -1;

    FILE *f = fopen("/proc/net/nf_conntrack", "r");
    if (!f) {
        return -1;
    }

    char portal_str[16], ps5_str[16];
    linux_nfq_ip_to_str(portal_ip_net, portal_str);
    linux_nfq_ip_to_str(ps5_ip_net, ps5_str);

    char match_pair[64];
    snprintf(match_pair, sizeof(match_pair), "src=%s dst=%s ", portal_str, ps5_str);

    char line[1024];
    int active = 0;
    int has_pkts = 0;
    uint64_t total_pkts = 0;
    long max_ttl = -1;
    while (fgets(line, sizeof(line), f)) {
        if (!strstr(line, " udp ")) continue;
        const char *p = strstr(line, match_pair);
        if (!p) continue;
        const char *dp = strstr(p, "dport=9296 ");
        if (!dp) continue;
        const char *next_src = strstr(p + 4, "src=");
        if (next_src && dp >= next_src) continue;

        active = 1;
        long ttl = -1;
        if (sscanf(line, "%*s %*d %*s %*d %ld", &ttl) == 1 && ttl >= 0) {
            if (ttl > max_ttl) max_ttl = ttl;
        }
        const char *pk = line;
        while ((pk = strstr(pk, "packets=")) != NULL) {
            pk += 8;
            char *endp = NULL;
            unsigned long long v = strtoull(pk, &endp, 10);
            if (endp && endp != pk) {
                total_pkts += (uint64_t)v;
                has_pkts = 1;
                pk = endp;
            }
        }
    }
    fclose(f);
    if (total_pkts_out) *total_pkts_out = total_pkts;
    if (has_pkts_out) *has_pkts_out = has_pkts;
    if (max_ttl_out) *max_ttl_out = max_ttl;
    return active;
}

typedef struct {
    uint16_t sport;     /* network byte order, 0 = empty */
    int ifindex;        /* ingress interface index from IP_PKTINFO, 0 = unknown */
    double req_at;
} LinuxNfqDdpSlot;

typedef struct {
    int rx_fd;
    int tx_fd;
    int raw_fd;
    LinuxNfqDdpSlot srch_slots[4];
    uint16_t ip_id_seq;
    double last_log_tx_at;
    double last_log_rx_at;
    double last_log_err_at;
} LinuxNfqDdpRelay;

static uint16_t linux_nfq_csum16(uint32_t sum, const uint8_t *data, size_t len) {
    size_t i = 0;
    while (i + 1 < len) {
        sum += ((uint32_t)data[i] << 8) | (uint32_t)data[i + 1];
        i += 2;
    }
    if (i < len) {
        sum += ((uint32_t)data[i] << 8);
    }
    while (sum >> 16) {
        sum = (sum & 0xFFFFU) + (sum >> 16);
    }
    return (uint16_t)(~sum & 0xFFFFU);
}

static void linux_nfq_ddp_close(LinuxNfqDdpRelay *r) {
    if (!r) return;
    if (r->rx_fd >= 0) { close(r->rx_fd); r->rx_fd = -1; }
    if (r->tx_fd >= 0) { close(r->tx_fd); r->tx_fd = -1; }
    if (r->raw_fd >= 0) { close(r->raw_fd); r->raw_fd = -1; }
    memset(r->srch_slots, 0, sizeof(r->srch_slots));
}

static int linux_nfq_ddp_init(LinuxNfqDdpRelay *r) {
    if (!r) return -1;
    memset(r, 0, sizeof(*r));
    r->rx_fd = -1;
    r->tx_fd = -1;
    r->raw_fd = -1;
    r->ip_id_seq = 1;
    r->last_log_tx_at = -100.0;
    r->last_log_rx_at = -100.0;
    r->last_log_err_at = -100.0;

    r->rx_fd = socket(AF_INET, SOCK_DGRAM | SOCK_CLOEXEC, 0);
    if (r->rx_fd < 0) return -1;
    int fl = fcntl(r->rx_fd, F_GETFL, 0);
    if (fl >= 0) (void)fcntl(r->rx_fd, F_SETFL, fl | O_NONBLOCK);
    int one = 1;
    (void)setsockopt(r->rx_fd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof(one));
    (void)setsockopt(r->rx_fd, SOL_SOCKET, SO_BROADCAST, &one, sizeof(one));
#ifdef IP_PKTINFO
    (void)setsockopt(r->rx_fd, IPPROTO_IP, IP_PKTINFO, &one, sizeof(one));
#endif
#ifdef SO_REUSEPORT
    (void)setsockopt(r->rx_fd, SOL_SOCKET, SO_REUSEPORT, &one, sizeof(one));
#endif
    struct sockaddr_in baddr;
    memset(&baddr, 0, sizeof(baddr));
    baddr.sin_family = AF_INET;
    baddr.sin_port = htons(9302);
    baddr.sin_addr.s_addr = htonl(INADDR_ANY);
    if (bind(r->rx_fd, (struct sockaddr *)&baddr, sizeof(baddr)) < 0) {
        linux_nfq_ddp_close(r);
        return -1;
    }

    r->tx_fd = socket(AF_INET, SOCK_DGRAM | SOCK_CLOEXEC, 0);
    if (r->tx_fd < 0) {
        linux_nfq_ddp_close(r);
        return -1;
    }
    fl = fcntl(r->tx_fd, F_GETFL, 0);
    if (fl >= 0) (void)fcntl(r->tx_fd, F_SETFL, fl | O_NONBLOCK);

    r->raw_fd = socket(AF_INET, SOCK_RAW | SOCK_CLOEXEC, IPPROTO_RAW);
    if (r->raw_fd < 0) {
        linux_nfq_ddp_close(r);
        return -1;
    }
    fl = fcntl(r->raw_fd, F_GETFL, 0);
    if (fl >= 0) (void)fcntl(r->raw_fd, F_SETFL, fl | O_NONBLOCK);
    if (setsockopt(r->raw_fd, IPPROTO_IP, IP_HDRINCL, &one, sizeof(one)) < 0) {
        linux_nfq_ddp_close(r);
        return -1;
    }
    return 0;
}

static void linux_nfq_ddp_record_srch(LinuxNfqDdpRelay *r, uint16_t sport_n, int ifindex, double now_s) {
    int target = -1;
    double oldest_t = now_s + 1.0;
    for (int i = 0; i < 4; i++) {
        if (r->srch_slots[i].sport == sport_n) {
            target = i;
            break;
        }
    }
    if (target < 0) {
        for (int i = 0; i < 4; i++) {
            if (r->srch_slots[i].sport == 0 || (now_s - r->srch_slots[i].req_at) > 5.0) {
                target = i;
                break;
            }
            if (r->srch_slots[i].req_at < oldest_t) {
                oldest_t = r->srch_slots[i].req_at;
                target = i;
            }
        }
    }
    if (target >= 0 && target < 4) {
        r->srch_slots[target].sport = sport_n;
        r->srch_slots[target].ifindex = ifindex;
        r->srch_slots[target].req_at = now_s;
    }
}

static int linux_nfq_ddp_on_portal_rx(LinuxNfqDdpRelay *r, uint32_t portal_ip_net, uint32_t ps5_ip_net,
                                      double now_s, char *kind_out, size_t kind_cap, uint16_t *sport_out) {
    if (!r || r->rx_fd < 0 || r->tx_fd < 0) return 0;
    int forwarded = 0;
    uint8_t buf[1500];
    uint8_t ctrl[256];
    for (int i = 0; i < 32; i++) {
        struct sockaddr_in from;
        struct iovec iov;
        iov.iov_base = buf;
        iov.iov_len = sizeof(buf);
        struct msghdr msg;
        memset(&msg, 0, sizeof(msg));
        msg.msg_name = &from;
        msg.msg_namelen = sizeof(from);
        msg.msg_iov = &iov;
        msg.msg_iovlen = 1;
        msg.msg_control = ctrl;
        msg.msg_controllen = sizeof(ctrl);

        ssize_t n = recvmsg(r->rx_fd, &msg, 0);
        if (n < 0) {
            if (errno == EINTR) continue;
            break;
        }
        if (n == 0) break;
        if (from.sin_addr.s_addr != portal_ip_net) continue;
        if (n < 6 || n > 1400) continue;

        int is_srch = 0;
        const char *kind = NULL;
        if (memcmp(buf, "SRCH ", 5) == 0) {
            kind = "SRCH";
            is_srch = 1;
        } else if (n >= 7 && memcmp(buf, "WAKEUP ", 7) == 0) {
            kind = "WAKEUP";
        } else {
            continue;
        }

        int rx_ifindex = 0;
#ifdef IP_PKTINFO
        for (struct cmsghdr *cmsg = CMSG_FIRSTHDR(&msg); cmsg != NULL; cmsg = CMSG_NXTHDR(&msg, cmsg)) {
            if (cmsg->cmsg_level == IPPROTO_IP && cmsg->cmsg_type == IP_PKTINFO &&
                cmsg->cmsg_len >= CMSG_LEN(sizeof(struct in_pktinfo))) {
                struct in_pktinfo pi;
                memcpy(&pi, CMSG_DATA(cmsg), sizeof(pi));
                rx_ifindex = pi.ipi_ifindex;
                break;
            }
        }
#endif
        if (is_srch) {
            linux_nfq_ddp_record_srch(r, from.sin_port, rx_ifindex, now_s);
        }

        struct sockaddr_in dst;
        memset(&dst, 0, sizeof(dst));
        dst.sin_family = AF_INET;
        dst.sin_port = htons(9302);
        dst.sin_addr.s_addr = ps5_ip_net;
        if (sendto(r->tx_fd, buf, (size_t)n, 0, (struct sockaddr *)&dst, sizeof(dst)) == n) {
            forwarded++;
            if (kind_out && kind_cap > 0) snprintf(kind_out, kind_cap, "%s", kind);
            if (sport_out) *sport_out = ntohs(from.sin_port);
        }
    }
    return forwarded;
}

static int linux_nfq_ddp_send_raw(int raw_fd, const uint8_t *pkt, uint16_t ip_tot,
                                  uint32_t portal_ip_net, int ifindex, int *err_out) {
    struct sockaddr_in dst;
    memset(&dst, 0, sizeof(dst));
    dst.sin_family = AF_INET;
    dst.sin_port = 0;
    dst.sin_addr.s_addr = portal_ip_net;

#ifdef IP_PKTINFO
    if (ifindex > 0) {
        uint8_t ctrl[CMSG_SPACE(sizeof(struct in_pktinfo))];
        memset(ctrl, 0, sizeof(ctrl));
        struct iovec iov;
        iov.iov_base = (void *)(uintptr_t)pkt;
        iov.iov_len = ip_tot;
        struct msghdr msg;
        memset(&msg, 0, sizeof(msg));
        msg.msg_name = &dst;
        msg.msg_namelen = sizeof(dst);
        msg.msg_iov = &iov;
        msg.msg_iovlen = 1;
        msg.msg_control = ctrl;
        msg.msg_controllen = sizeof(ctrl);
        struct cmsghdr *cmsg = CMSG_FIRSTHDR(&msg);
        cmsg->cmsg_level = IPPROTO_IP;
        cmsg->cmsg_type = IP_PKTINFO;
        cmsg->cmsg_len = CMSG_LEN(sizeof(struct in_pktinfo));
        struct in_pktinfo pi;
        memset(&pi, 0, sizeof(pi));
        pi.ipi_ifindex = ifindex;
        memcpy(CMSG_DATA(cmsg), &pi, sizeof(pi));

        if (sendmsg(raw_fd, &msg, 0) == ip_tot) {
            return 0;
        }
        if (errno != EINVAL) {
            if (err_out && *err_out == 0) *err_out = errno;
            return -1;
        }
    }
#else
    (void)ifindex;
#endif
    if (sendto(raw_fd, pkt, ip_tot, 0, (struct sockaddr *)&dst, sizeof(dst)) == ip_tot) {
        return 0;
    }
    if (err_out && *err_out == 0) *err_out = errno;
    return -1;
}

static int linux_nfq_ddp_on_ps5_rx(LinuxNfqDdpRelay *r, uint32_t portal_ip_net, uint32_t ps5_ip_net,
                                   double now_s, char *status_out, size_t status_cap,
                                   uint16_t *dport_out, int *err_out) {
    if (err_out) *err_out = 0;
    if (!r || r->tx_fd < 0 || r->raw_fd < 0) return 0;
    int relayed = 0;
    uint8_t payload[1500];
    uint8_t pkt[1500];
    for (int i = 0; i < 32; i++) {
        struct sockaddr_in from;
        socklen_t flen = sizeof(from);
        ssize_t n = recvfrom(r->tx_fd, payload, sizeof(payload), 0, (struct sockaddr *)&from, &flen);
        if (n < 0) {
            if (errno == EINTR) continue;
            break;
        }
        if (n == 0) break;
        if (from.sin_addr.s_addr != ps5_ip_net || ntohs(from.sin_port) != 9302) continue;
        if (n > 1400) continue;

        uint16_t udp_len = (uint16_t)(8U + (size_t)n);
        uint16_t ip_tot = (uint16_t)(20U + (size_t)udp_len);
        memcpy(pkt + 28, payload, (size_t)n);

        for (int s = 0; s < 4; s++) {
            uint16_t dport_n = r->srch_slots[s].sport;
            if (dport_n == 0 || (now_s - r->srch_slots[s].req_at) > 5.0) continue;

            uint16_t ip_id = r->ip_id_seq++;
            if (r->ip_id_seq == 0) r->ip_id_seq = 1;

            memset(pkt, 0, 28);
            pkt[0] = 0x45; /* IPv4, IHL=5 */
            pkt[2] = (uint8_t)(ip_tot >> 8);
            pkt[3] = (uint8_t)(ip_tot & 0xFFU);
            pkt[4] = (uint8_t)(ip_id >> 8);
            pkt[5] = (uint8_t)(ip_id & 0xFFU);
            pkt[8] = 64; /* TTL */
            pkt[9] = IPPROTO_UDP;
            memcpy(pkt + 12, &ps5_ip_net, 4);
            memcpy(pkt + 16, &portal_ip_net, 4);
            uint16_t ip_csum = linux_nfq_csum16(0, pkt, 20);
            pkt[10] = (uint8_t)(ip_csum >> 8);
            pkt[11] = (uint8_t)(ip_csum & 0xFFU);

            uint16_t sport_n = htons(9302);
            memcpy(pkt + 20, &sport_n, 2);
            memcpy(pkt + 22, &dport_n, 2);
            pkt[24] = (uint8_t)(udp_len >> 8);
            pkt[25] = (uint8_t)(udp_len & 0xFFU);

            uint32_t psum = 0;
            for (int b = 0; b < 4; b += 2) {
                psum += ((uint32_t)pkt[12 + b] << 8) | (uint32_t)pkt[13 + b];
                psum += ((uint32_t)pkt[16 + b] << 8) | (uint32_t)pkt[17 + b];
            }
            psum += (uint32_t)IPPROTO_UDP;
            psum += (uint32_t)udp_len;
            uint16_t udp_csum = linux_nfq_csum16(psum, pkt + 20, udp_len);
            if (udp_csum == 0) udp_csum = 0xFFFFU;
            pkt[26] = (uint8_t)(udp_csum >> 8);
            pkt[27] = (uint8_t)(udp_csum & 0xFFU);

            if (linux_nfq_ddp_send_raw(r->raw_fd, pkt, ip_tot, portal_ip_net,
                                       r->srch_slots[s].ifindex, err_out) == 0) {
                relayed++;
                if (dport_out) *dport_out = ntohs(dport_n);
                if (status_out && status_cap > 0) {
                    size_t l = 0;
                    for (size_t k = 0; k < (size_t)n && l + 1 < status_cap; k++) {
                        uint8_t ch = payload[k];
                        if (ch == '\r' || ch == '\n') break;
                        if (ch >= 0x20 && ch <= 0x7E) {
                            status_out[l++] = (char)ch;
                        }
                    }
                    status_out[l] = '\0';
                }
            }
        }
    }
    return relayed;
}

#endif /* __linux__ */
#endif /* NFQUEUE_LINUX_H */
