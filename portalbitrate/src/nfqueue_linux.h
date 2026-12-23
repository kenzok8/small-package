/* SYNCED FROM portal-engine-core v0.2.1 — DO NOT EDIT DIRECTLY */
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
#include <sys/socket.h>
#include <sys/time.h>
#include <sys/uio.h>
#include <arpa/inet.h>
#include <linux/netlink.h>
#include <linux/netfilter.h>
#include <linux/netfilter/nfnetlink.h>
#include <linux/netfilter/nfnetlink_queue.h>

#define LINUX_NFQ_QUEUE_NUM 92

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
    snprintf(g_linux_guard_desc, sizeof(g_linux_guard_desc), "none");
}

static int linux_install_nfqueue_rules(uint32_t portal_ip_net, uint32_t ps5_ip_net, uint16_t qnum) {
    char portal_str[16], ps5_str[16];
    linux_nfq_ip_to_str(portal_ip_net, portal_str);
    linux_nfq_ip_to_str(ps5_ip_net, ps5_str);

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
        snprintf(g_linux_guard_desc, sizeof(g_linux_guard_desc), "nft(mangle+nfq%u)", (unsigned)qnum);
        return 0;
    }

    char cmd[1024];
    snprintf(cmd, sizeof(cmd),
        "ok=0; "
        "for bin in iptables iptables-legacy; do "
        "(which $bin >/dev/null 2>&1 || [ -x /usr/sbin/$bin ] || [ -x /sbin/$bin ]) || continue; "
        "$bin -t mangle -N SYSPULSE_PORTAL_NFQ 2>/dev/null || true; "
        "$bin -t mangle -F SYSPULSE_PORTAL_NFQ 2>/dev/null || continue; "
        "if $bin -t mangle -A SYSPULSE_PORTAL_NFQ -s %s -d %s -p udp --dport 9296 -j NFQUEUE --queue-num %u --queue-bypass 2>/dev/null; then "
        "$bin -t mangle -D FORWARD -j SYSPULSE_PORTAL_NFQ 2>/dev/null || true; "
        "if $bin -t mangle -I FORWARD 1 -j SYSPULSE_PORTAL_NFQ 2>/dev/null; then ok=1; break; fi; "
        "fi; "
        "done; "
        "[ \"$ok\" -eq 1 ]",
        portal_str, ps5_str, (unsigned)qnum);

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

    /* Best-effort PF_UNBIND followed by PF_BIND for AF_INET */
    cmd.command = NFQNL_CFG_CMD_PF_UNBIND;
    cmd.pf = htons(AF_INET);
    (void)linux_nfq_send_cfg(fd, AF_UNSPEC, 0, NFQA_CFG_CMD, &cmd, sizeof(cmd), 0, NULL, 0, 1);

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

static int linux_nfq_conntrack_udp9296_active(uint32_t portal_ip_net, uint32_t ps5_ip_net) {
    FILE *f = fopen("/proc/net/nf_conntrack", "r");
    if (!f) {
        return -1;
    }

    char portal_str[16], ps5_str[16];
    linux_nfq_ip_to_str(portal_ip_net, portal_str);
    linux_nfq_ip_to_str(ps5_ip_net, ps5_str);

    char match_pair[64];
    snprintf(match_pair, sizeof(match_pair), "src=%s dst=%s ", portal_str, ps5_str);

    char line[512];
    int active = 0;
    while (fgets(line, sizeof(line), f)) {
        if (!strstr(line, " udp ")) continue;
        const char *p = strstr(line, match_pair);
        if (!p) continue;
        const char *dp = strstr(p, "dport=9296 ");
        if (!dp) continue;
        const char *next_src = strstr(p + 4, "src=");
        if (!next_src || dp < next_src) {
            active = 1;
            break;
        }
    }
    fclose(f);
    return active;
}

#endif /* __linux__ */
#endif /* NFQUEUE_LINUX_H */
