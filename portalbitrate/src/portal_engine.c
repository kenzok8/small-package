/* SYNCED FROM portal-engine-core v0.2.5 — DO NOT EDIT DIRECTLY */
#ifdef __linux__
#define _GNU_SOURCE
#endif
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include <stdbool.h>
#include <stdarg.h>
#include <unistd.h>
#include <fcntl.h>
#include <signal.h>
#include <errno.h>
#include <time.h>
#include <sys/types.h>
#include <sys/stat.h>
#include <sys/time.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <net/if.h>
#include <netinet/in.h>
#include <arpa/inet.h>
#include <ifaddrs.h>
#include <poll.h>
#if defined(__APPLE__) && !defined(__linux__)
#include <sys/sysctl.h>
#include <net/bpf.h>
#include <net/if_dl.h>
#include <libproc.h>
#elif defined(__linux__)
#include "platform_linux.h"
#ifdef PORTAL_ENABLE_NFQUEUE
#include "nfqueue_linux.h"
#endif
#endif
#include "nat_flow.h"
#include "portal_config.h"
#include <ctype.h>
#define BPF_BUF_LEN 131072
#define OFFSET 334
#define MAX_SEEN_SEQS 128
#define FRAG_SLOTS 8
#define MAX_FRAGS_PER_PKT 8
#define FRAG_MAX_FRAME_LEN 2048
#define FRAG_ASSEMBLE_CAP 4096
#define FRAG_TIMEOUT_SEC 0.35

#pragma pack(push, 1)
struct eth_header {
    uint8_t dst[6];
    uint8_t src[6];
    uint16_t ethertype;
};

struct arp_header {
    uint16_t htype;
    uint16_t ptype;
    uint8_t  hlen;
    uint8_t  plen;
    uint16_t op;
    uint8_t  sha[6];
    uint32_t spa;
    uint8_t  tha[6];
    uint32_t tpa;
};

struct ip_header {
    uint8_t  ihl_ver;
    uint8_t  tos;
    uint16_t tot_len;
    uint16_t id;
    uint16_t frag_off;
    uint8_t  ttl;
    uint8_t  proto;
    uint16_t check;
    uint32_t saddr;
    uint32_t daddr;
};

struct udp_header {
    uint16_t source;
    uint16_t dest;
    uint16_t len;
    uint16_t check;
};

struct udp_pseudo {
    uint32_t src;
    uint32_t dst;
    uint8_t  zero;
    uint8_t  proto;
    uint16_t len;
};
#pragma pack(pop)

static volatile sig_atomic_t g_running = 1;
static int g_bpf_fd = -1;
#ifdef __linux__
static char g_iface[32] = "eth0";
#else
static char g_iface[32] = "en0";
#endif

static ssize_t platform_write_frame(int fd, const void *frame, size_t len) {
#ifdef __linux__
    return linux_write_frame(fd, frame, len);
#else
    return write(fd, frame, len);
#endif
}

static ssize_t platform_read_frames(int fd, uint8_t *buf, size_t cap) {
#ifdef __linux__
    return linux_read_bpf_packed(fd, buf, cap);
#else
    return read(fd, buf, cap);
#endif
}
static uint8_t g_own_mac[6] = {0};
static uint32_t g_own_ip = 0;
static uint32_t g_own_netmask = 0;
static uint32_t g_gateway_ip = 0;
static uint8_t g_collateral_peer_mac[6] = {0};
static uint32_t g_collateral_peer_ip = 0;
static int g_has_collateral_peer = 0;
static uint8_t g_ps5_mac[6] = {0};
static uint32_t g_ps5_ip = 0;
static uint8_t g_portal_mac[6] = {0};
static uint32_t g_portal_ip = 0;
static int g_has_ps5_mac = 0;
static int g_has_portal_mac = 0;
static int g_bound_ps5_mac = 0;
static int g_bound_portal_mac = 0;
static int g_orig_redirect = -1;
static int g_orig_forwarding = -1;
static int g_mode_oneway = 1;
static int g_mode_nat = 0;
#if defined(PORTAL_ROLE_GATEWAY) || (defined(__linux__) && defined(PORTAL_ENABLE_NFQUEUE))
static int g_mode_l3 = 0;
#endif
static NatFlowTable g_nat_table;
static uint32_t g_dbg_ps5_cq_logged = 0;
static int g_spoof_active = 0;
static int g_direct_ps5_heal_needed = 0;
static int g_watch_mode = 0;
static int g_debug_mode = 0;
static int g_no_stream_track = 0;
static double g_engine_t0 = 0.0;
static pid_t g_parent_pid = 0;
#ifdef PORTAL_ROLE_GATEWAY
static volatile sig_atomic_t g_refresh_guard_pending = 0;
static void on_sigusr1(int sig) {
    (void)sig;
    g_refresh_guard_pending = 1;
}
#endif

static void format_mac_str(const uint8_t mac[6], char out[18]);
static void format_ip_str(uint32_t ip_net, char out[16]);
static const char *platform_guard_status_str(void);
static double monotonic_seconds(void);
static void emit_event(const char *fmt, ...);

static void json_escape_str(const char *src, char *dst, size_t cap) {
    if (!dst || cap == 0) return;
    if (!src) {
        dst[0] = '\0';
        return;
    }
    size_t di = 0;
    for (size_t si = 0; src[si] && di + 2 < cap; si++) {
        unsigned char c = (unsigned char)src[si];
        if (c == '"' || c == '\\') {
            if (di + 3 >= cap) break;
            dst[di++] = '\\';
            dst[di++] = (char)c;
        } else if (c == '\n') {
            if (di + 3 >= cap) break;
            dst[di++] = '\\';
            dst[di++] = 'n';
        } else if (c == '\r') {
            if (di + 3 >= cap) break;
            dst[di++] = '\\';
            dst[di++] = 'r';
        } else if (c == '\t') {
            if (di + 3 >= cap) break;
            dst[di++] = '\\';
            dst[di++] = 't';
        } else if (c < 0x20) {
            dst[di++] = ' ';
        } else {
            dst[di++] = (char)c;
        }
    }
    dst[di] = '\0';
}

static uint64_t platform_rx_trunc_drops(void) {
#ifdef __linux__
    return linux_rx_trunc_drops();
#else
    return 0ULL;
#endif
}

#ifdef PORTAL_ROLE_GATEWAY
#include "router_daemon.h"
#else
static inline void router_daemon_on_event(const char *ev_buf) { (void)ev_buf; }
static inline void router_daemon_set_profile(const char *p) { (void)p; }
static inline void router_daemon_set_state(const char *st, const char *detail) { (void)st; (void)detail; }
static inline void router_daemon_report_error(const char *detail) { (void)detail; }
static inline void router_daemon_mark_stopped(void) {}
__attribute__((unused)) static inline void router_daemon_append_log(const char *msg) { (void)msg; }
__attribute__((unused)) static inline void router_daemon_write_status(void) {}
__attribute__((unused)) static inline void router_daemon_learn_flush(double now) { (void)now; }
__attribute__((unused)) static inline void router_daemon_set_hint_baseline(const char *role, uint32_t ip, const uint8_t mac[6]) { (void)role; (void)ip; (void)mac; }
__attribute__((unused)) static inline int router_daemon_is_locally_administered(const uint8_t m[6]) { return (m[0] & 0x02) != 0; }
__attribute__((unused)) static inline void router_daemon_report_ip_conflict(const char *role, uint32_t ip, const uint8_t cur[6], const uint8_t other[6], double now) { (void)role; (void)ip; (void)cur; (void)other; (void)now; }
#endif

static int engine_is_nat_port_idx_reserved(int idx) {
#ifdef __linux__
    return linux_is_nat_port_idx_reserved(idx);
#else
    return (idx >= 0 && idx < NAT_PORT_COUNT) ? 1 : 0;
#endif
}

static void emit_event(const char *fmt, ...) {
    char ev_buf[1024];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(ev_buf, sizeof(ev_buf), fmt, ap);
    va_end(ap);

    printf("[EVENT] %s\n", ev_buf);
    fflush(stdout);
    router_daemon_on_event(ev_buf);
}

static void debug_log(const char *fmt, ...) {
    if (!g_debug_mode) return;
    double elapsed = (g_engine_t0 > 0.0) ? (monotonic_seconds() - g_engine_t0) : 0.0;
    char msg[512];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(msg, sizeof(msg), fmt, ap);
    va_end(ap);
    char line[560];
    snprintf(line, sizeof(line), "[DEBUG +%.3fs] %s", elapsed, msg);
    printf("%s\n", line);
    fflush(stdout);
    router_daemon_append_log(line);
}

static void debug_hex_prefix(const uint8_t *buf, size_t len, char *out, size_t out_cap) {
    size_t n = len < 32 ? len : 32;
    size_t pos = 0;
    if (out_cap == 0) return;
    out[0] = '\0';
    for (size_t i = 0; i < n && pos + 3 < out_cap; i++) {
        pos += (size_t)snprintf(out + pos, out_cap - pos, "%s%02x", (i > 0 && (i % 4 == 0)) ? " " : "", buf[i]);
    }
}

static int ci_starts_with(const uint8_t *buf, size_t rem, const char *lit) {
    size_t n = strlen(lit);
    if (rem < n) return 0;
    for (size_t i = 0; i < n; i++) {
        if (tolower((unsigned char)buf[i]) != tolower((unsigned char)lit[i])) return 0;
    }
    return 1;
}

static void debug_format_tcp9295_preview(const uint8_t *buf, size_t len, char *out, size_t out_cap) {
    if (!out || out_cap == 0) return;
    out[0] = '\0';
    if (!buf || len == 0) return;

    int is_ascii_http = (len >= 4 &&
                         (memcmp(buf, "GET ", 4) == 0 || memcmp(buf, "POST", 4) == 0 ||
                          memcmp(buf, "HTTP", 4) == 0 || memcmp(buf, "PUT ", 4) == 0));
    if (!is_ascii_http) {
        debug_hex_prefix(buf, len, out, out_cap);
        return;
    }

    size_t pos = 0;
    size_t i = 0;
    size_t limit = len < 320 ? len : 320;
    while (i < limit && pos + 16 < out_cap) {
        const char *secret_hdr = NULL;
        if (ci_starts_with(buf + i, limit - i, "RP-Auth:")) secret_hdr = "RP-Auth:";
        else if (ci_starts_with(buf + i, limit - i, "RP-RegistKey:")) secret_hdr = "RP-RegistKey:";
        else if (ci_starts_with(buf + i, limit - i, "RP-Did:")) secret_hdr = "RP-Did:";
        if (secret_hdr != NULL) {
            size_t hlen = strlen(secret_hdr);
            pos += (size_t)snprintf(out + pos, out_cap - pos, "%s<redacted>", secret_hdr);
            i += hlen;
            while (i < limit && buf[i] != '\r' && buf[i] != '\n') i++;
            continue;
        }
        uint8_t c = buf[i++];
        if (c == '\r') continue;
        if (c == '\n') {
            if (pos > 0 && out[pos - 1] != '|') {
                pos += (size_t)snprintf(out + pos, out_cap - pos, " | ");
            }
            continue;
        }
        out[pos++] = (c >= 0x20 && c <= 0x7E) ? (char)c : '.';
        out[pos] = '\0';
    }
    while (pos > 0 && (out[pos - 1] == ' ' || out[pos - 1] == '|')) {
        out[--pos] = '\0';
    }
}

typedef struct {
    int in_use;
    uint32_t saddr;
    uint32_t daddr;
    uint16_t ip_id;
    uint8_t proto;
    double created_at;
    int is_udp_9296;
    int non_9296;
    int has_last;
    size_t expected_ip_payload_len;
    int frag_count;
    struct {
        uint8_t frame[FRAG_MAX_FRAME_LEN];
        size_t frame_len;
        size_t ip_hl;
        size_t frag_off_bytes;
        size_t payload_len;
        int more_frags;
    } frags[MAX_FRAGS_PER_PKT];
} FragReassemblySlot;

static FragReassemblySlot g_frag_slots[FRAG_SLOTS];

static const char b64_table[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

static double monotonic_seconds(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (double)ts.tv_sec + (double)ts.tv_nsec / 1e9;
}

static void on_signal(int sig) {
    (void)sig;
    g_running = 0;
}

static int b64_val(char c) {
    if (c >= 'A' && c <= 'Z') return c - 'A';
    if (c >= 'a' && c <= 'z') return c - 'a' + 26;
    if (c >= '0' && c <= '9') return c - '0' + 52;
    if (c == '+') return 62;
    if (c == '/') return 63;
    return -1;
}

static int b64_decode_4(const char *in4, uint8_t out3[3]) {
    int v[4];
    for (int i = 0; i < 4; i++) {
        v[i] = b64_val(in4[i]);
        if (v[i] < 0) return -1;
    }
    out3[0] = (uint8_t)((v[0] << 2) | (v[1] >> 4));
    out3[1] = (uint8_t)(((v[1] & 0xF) << 4) | (v[2] >> 2));
    out3[2] = (uint8_t)(((v[2] & 0x3) << 6) | v[3]);
    return 0;
}

static void b64_encode_4(const uint8_t in3[3], char out4[4]) {
    out4[0] = b64_table[(in3[0] >> 2) & 0x3F];
    out4[1] = b64_table[((in3[0] & 0x3) << 4) | ((in3[1] >> 4) & 0xF)];
    out4[2] = b64_table[((in3[1] & 0xF) << 2) | ((in3[2] >> 6) & 0x3)];
    out4[3] = b64_table[in3[2] & 0x3F];
}

static int b64_decode_8(const char *in8, uint8_t out6[6]) {
    int v[8];
    for (int i = 0; i < 8; i++) {
        v[i] = b64_val(in8[i]);
        if (v[i] < 0) return -1;
    }
    out6[0] = (uint8_t)((v[0] << 2) | (v[1] >> 4));
    out6[1] = (uint8_t)(((v[1] & 0xF) << 4) | (v[2] >> 2));
    out6[2] = (uint8_t)(((v[2] & 0x3) << 6) | v[3]);
    out6[3] = (uint8_t)((v[4] << 2) | (v[5] >> 4));
    out6[4] = (uint8_t)(((v[5] & 0xF) << 4) | (v[6] >> 2));
    out6[5] = (uint8_t)(((v[6] & 0x3) << 6) | v[7]);
    return 0;
}

static void b64_encode_8(const uint8_t in6[6], char out8[8]) {
    out8[0] = b64_table[(in6[0] >> 2) & 0x3F];
    out8[1] = b64_table[((in6[0] & 0x3) << 4) | ((in6[1] >> 4) & 0xF)];
    out8[2] = b64_table[((in6[1] & 0xF) << 2) | ((in6[2] >> 6) & 0x3)];
    out8[3] = b64_table[in6[2] & 0x3F];
    out8[4] = b64_table[(in6[3] >> 2) & 0x3F];
    out8[5] = b64_table[((in6[3] & 0x3) << 4) | ((in6[4] >> 4) & 0xF)];
    out8[6] = b64_table[((in6[4] & 0xF) << 2) | ((in6[5] >> 6) & 0x3)];
    out8[7] = b64_table[in6[5] & 0x3F];
}

static uint32_t checksum_accum(uint32_t sum, const void *buf, size_t len) {
    const uint8_t *p = (const uint8_t *)buf;
    while (len > 1) {
        sum += ((uint32_t)p[0] << 8) | p[1];
        p += 2;
        len -= 2;
    }
    if (len == 1) {
        sum += ((uint32_t)p[0] << 8);
    }
    return sum;
}

static uint16_t checksum_fold(uint32_t sum) {
    while (sum >> 16) {
        sum = (sum & 0xFFFFU) + (sum >> 16);
    }
    return (uint16_t)(~sum & 0xFFFFU);
}

static uint16_t calc_checksum(const void *buf, size_t len) {
    return checksum_fold(checksum_accum(0, buf, len));
}

static uint16_t udp_checksum_raw(uint32_t saddr, uint32_t daddr, const uint8_t *udp_bytes, size_t udp_len) {
    if (!udp_bytes || udp_len > 65535U) return 0;
    struct udp_pseudo pseudo;
    pseudo.src = saddr;
    pseudo.dst = daddr;
    pseudo.zero = 0;
    pseudo.proto = IPPROTO_UDP;
    pseudo.len = htons((uint16_t)udp_len);

    uint32_t sum = checksum_accum(0, &pseudo, sizeof(pseudo));
    sum = checksum_accum(sum, udp_bytes, udp_len);
    uint16_t cs = checksum_fold(sum);
    return (cs == 0) ? 0xFFFFU : cs;
}

static uint16_t udp_checksum(struct ip_header *ip, struct udp_header *udp, size_t udp_len) {
    if (!ip || !udp) return 0;
    return udp_checksum_raw(ip->saddr, ip->daddr, (const uint8_t *)udp, udp_len);
}

static uint16_t tcp_checksum_raw(uint32_t saddr, uint32_t daddr, const uint8_t *tcp_bytes, size_t tcp_len) {
    if (!tcp_bytes || tcp_len > 65535U) return 0;
    struct udp_pseudo pseudo;
    pseudo.src = saddr;
    pseudo.dst = daddr;
    pseudo.zero = 0;
    pseudo.proto = IPPROTO_TCP;
    pseudo.len = htons((uint16_t)tcp_len);

    uint32_t sum = checksum_accum(0, &pseudo, sizeof(pseudo));
    sum = checksum_accum(sum, tcp_bytes, tcp_len);
    return checksum_fold(sum);
}

static int get_interface_mac_and_ip(const char *ifname, uint8_t mac[6], uint32_t *ip, uint32_t *mask) {
#ifdef __linux__
    return linux_get_interface_mac_and_ip(ifname, mac, ip, mask);
#else
    struct ifaddrs *ifap = NULL;
    if (getifaddrs(&ifap) != 0) return -1;
    int found_mac = 0, found_ip = 0;

    for (struct ifaddrs *ifa = ifap; ifa != NULL; ifa = ifa->ifa_next) {
        if (!ifa->ifa_name || strcmp(ifa->ifa_name, ifname) != 0) continue;
        if (ifa->ifa_addr && ifa->ifa_addr->sa_family == AF_LINK && !found_mac) {
            struct sockaddr_dl *sdl = (struct sockaddr_dl *)ifa->ifa_addr;
            if (sdl->sdl_alen == 6) {
                memcpy(mac, LLADDR(sdl), 6);
                found_mac = 1;
            }
        }
        if (ifa->ifa_addr && ifa->ifa_addr->sa_family == AF_INET && !found_ip) {
            struct sockaddr_in *sin = (struct sockaddr_in *)ifa->ifa_addr;
            if (ip) *ip = sin->sin_addr.s_addr;
            if (mask) {
                if (ifa->ifa_netmask && ifa->ifa_netmask->sa_family == AF_INET) {
                    struct sockaddr_in *msin = (struct sockaddr_in *)ifa->ifa_netmask;
                    *mask = msin->sin_addr.s_addr;
                } else {
                    *mask = htonl(0xFFFFFF00U);
                }
            }
            found_ip = 1;
        }
    }
    freeifaddrs(ifap);
    return found_mac ? 0 : -1;
#endif
}

static void configure_bpf_filter_ex(int fd, uint32_t ps5_ip_net, uint32_t portal_ip_net, int include_discovery, int no_flush) {
    if (ps5_ip_net == 0 || portal_ip_net == 0) return;
#ifdef __linux__
    linux_configure_filter_ex(fd, ps5_ip_net, portal_ip_net, g_own_ip, include_discovery, g_mode_nat, no_flush);
    return;
#else

    uint32_t ps5_h = ntohl(ps5_ip_net);
    uint32_t portal_h = ntohl(portal_ip_net);
    unsigned long cmd = no_flush ? BIOCSETFNR : BIOCSETF;

    if (include_discovery) {
        /* 哨兵模式过滤：ARP (0x0806)、802.1Q VLAN ARP 诊断、PS5 <-> Portal IPv4、UDP 9302/9297/67 */
        struct bpf_insn insns[] = {
            /* 0: 读取 EtherType (offset 12, 2 bytes) */
            BPF_STMT(BPF_LD + BPF_H + BPF_ABS, 12),
            /* 1: ARP (0x0806) -> ACCEPT (idx 22) */
            BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, 0x0806, 20, 0),
            /* 2: 802.1Q VLAN (0x8100) -> 3, else 5 */
            BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, 0x8100, 0, 2),
            /* 3: inner EtherType (offset 16) */
            BPF_STMT(BPF_LD + BPF_H + BPF_ABS, 16),
            /* 4: VLAN ARP (0x0806) -> ACCEPT (22), else DROP (23) */
            BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, 0x0806, 17, 18),
            /* 5: IPv4 (0x0800) -> next (idx 6), else DROP (idx 23) */
            BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, 0x0800, 0, 17),
            /* 6: 读取 IPv4 源地址 (offset 26) */
            BPF_STMT(BPF_LD + BPF_W + BPF_ABS, 26),
            /* 7: src == PS5 -> 8, else 10 */
            BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, ps5_h, 0, 2),
            /* 8: dst */
            BPF_STMT(BPF_LD + BPF_W + BPF_ABS, 30),
            /* 9: dst == Portal -> ACCEPT (22), else 13 */
            BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, portal_h, 12, 3),
            /* 10: src == Portal -> 11, else 13 */
            BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, portal_h, 0, 2),
            /* 11: dst */
            BPF_STMT(BPF_LD + BPF_W + BPF_ABS, 30),
            /* 12: dst == PS5 -> ACCEPT (22), else 13 */
            BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, ps5_h, 9, 0),
            /* 13: ip.proto (offset 23) */
            BPF_STMT(BPF_LD + BPF_B + BPF_ABS, 23),
            /* 14: UDP (17) -> 15, else DROP (23) */
            BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, 17, 0, 8),
            /* 15: ip.frag_off (offset 20) */
            BPF_STMT(BPF_LD + BPF_H + BPF_ABS, 20),
            /* 16: frag_off & 0x1FFF != 0 -> DROP (23), else 17 */
            BPF_JUMP(BPF_JMP + BPF_JSET + BPF_K, 0x1FFF, 6, 0),
            /* 17: X = IP header length */
            BPF_STMT(BPF_LDX + BPF_B + BPF_MSH, 14),
            /* 18: A = UDP dport (14 + X + 2) */
            BPF_STMT(BPF_LD + BPF_H + BPF_IND, 16),
            /* 19: dport == 9302 -> ACCEPT (22), else 20 */
            BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, 9302, 2, 0),
            /* 20: dport == 9297 -> ACCEPT (22), else 21 */
            BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, 9297, 1, 0),
            /* 21: dport == 67 -> ACCEPT (22), else DROP (23) */
            BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, 67, 0, 1),
            /* 22: ACCEPT */
            BPF_STMT(BPF_RET + BPF_K, (u_int)-1),
            /* 23: DROP */
            BPF_STMT(BPF_RET + BPF_K, 0)
        };
        struct bpf_program prog;
        prog.bf_len = (u_int)(sizeof(insns) / sizeof(insns[0]));
        prog.bf_insns = insns;
        ioctl(fd, cmd, &prog);
        return;
    }

    /* 手动模式窄过滤：仅放行 ARP (0x0806) 与 PS5 <-> Portal 之间的全端口 IPv4 (0x0800) 帧 */
    struct bpf_insn insns[] = {
        /* 0: 读取 EtherType (offset 12, 2 bytes) */
        BPF_STMT(BPF_LD + BPF_H + BPF_ABS, 12),
        /* 1: ARP (0x0806) -> ACCEPT (idx 10) */
        BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, 0x0806, 8, 0),
        /* 2: IPv4 (0x0800) -> next (idx 3), else DROP (idx 11) */
        BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, 0x0800, 0, 8),
        /* 3: 读取 IPv4 源地址 (offset 26, 4 bytes) */
        BPF_STMT(BPF_LD + BPF_W + BPF_ABS, 26),
        /* 4: src == PS5 -> check dst==Portal (idx 6) */
        BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, ps5_h, 1, 0),
        /* 5: src == Portal -> check dst==PS5 (idx 8), else DROP (idx 11) */
        BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, portal_h, 2, 5),
        /* 6: 读取 IPv4 目的地址 (offset 30, 4 bytes) */
        BPF_STMT(BPF_LD + BPF_W + BPF_ABS, 30),
        /* 7: dst == Portal -> ACCEPT (idx 10), else DROP (idx 11) */
        BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, portal_h, 2, 3),
        /* 8: 读取 IPv4 目的地址 (offset 30, 4 bytes) */
        BPF_STMT(BPF_LD + BPF_W + BPF_ABS, 30),
        /* 9: dst == PS5 -> ACCEPT (idx 10), else DROP (idx 11) */
        BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, ps5_h, 0, 1),
        /* 10: ACCEPT */
        BPF_STMT(BPF_RET + BPF_K, (u_int)-1),
        /* 11: DROP */
        BPF_STMT(BPF_RET + BPF_K, 0)
    };

    struct bpf_program prog;
    prog.bf_len = (u_int)(sizeof(insns) / sizeof(insns[0]));
    prog.bf_insns = insns;
    ioctl(fd, cmd, &prog);
#endif
}

__attribute__((unused)) static void configure_bpf_filter(int fd, uint32_t ps5_ip_net, uint32_t portal_ip_net) {
    configure_bpf_filter_ex(fd, ps5_ip_net, portal_ip_net, g_watch_mode, 0);
}

static int open_bpf_device(const char *ifname, uint32_t ps5_ip_net, uint32_t portal_ip_net) {
#ifdef __linux__
    return linux_open_packet_device(ifname, ps5_ip_net, portal_ip_net, g_own_ip, g_watch_mode, g_mode_nat);
#else
    char path[32];
    int fd = -1;
    for (int i = 0; i < 99; i++) {
        snprintf(path, sizeof(path), "/dev/bpf%d", i);
        fd = open(path, O_RDWR);
        if (fd >= 0) break;
    }
    if (fd < 0) return -1;

    int buf_len = BPF_BUF_LEN;
    if (ioctl(fd, BIOCSBLEN, &buf_len) < 0) {
        close(fd);
        return -1;
    }

    struct ifreq ifr;
    memset(&ifr, 0, sizeof(ifr));
    strncpy(ifr.ifr_name, ifname, sizeof(ifr.ifr_name) - 1);
    if (ioctl(fd, BIOCSETIF, &ifr) < 0) {
        close(fd);
        return -1;
    }

    int imm = 1;
    ioctl(fd, BIOCIMMEDIATE, &imm);
    int hdrcmplt = 1;
    ioctl(fd, BIOCSHDRCMPLT, &hdrcmplt);
    int seesent = 0;
    ioctl(fd, BIOCSSEESENT, &seesent);
    configure_bpf_filter(fd, ps5_ip_net, portal_ip_net);

    return fd;
#endif
}

static int send_arp_raw(int fd, const uint8_t eth_dst[6], const uint8_t eth_src[6],
                        uint16_t op, const uint8_t sha[6], uint32_t spa,
                        const uint8_t tha[6], uint32_t tpa) {
    uint8_t frame[60];
    memset(frame, 0, sizeof(frame));
    struct eth_header *eth = (struct eth_header *)frame;
    struct arp_header *arp = (struct arp_header *)(frame + sizeof(struct eth_header));

    memcpy(eth->dst, eth_dst, 6);
    memcpy(eth->src, eth_src, 6);
    eth->ethertype = htons(0x0806);

    arp->htype = htons(1);
    arp->ptype = htons(0x0800);
    arp->hlen = 6;
    arp->plen = 4;
    arp->op = htons(op);
    memcpy(arp->sha, sha, 6);
    arp->spa = spa;
    memcpy(arp->tha, tha, 6);
    arp->tpa = tpa;

    ssize_t nw = platform_write_frame(fd, frame, sizeof(frame));
    return (nw == (ssize_t)sizeof(frame)) ? 0 : -1;
}

/*
 * Linux / Android 内核 arp_process() 默认存在 1.0s locktime，普通 op=2 Reply 在邻居表刚更新 1 秒内会被忽略；
 * 但满足 (op == ARPOP_REQUEST && spa == tpa) 的单播以太网无故 ARP 请求会被判定为 is_garp == true，
 * 可在不广播惊动 PS5 的前提下立即穿透 Portal 的 1.0s locktime 更新邻居表。
 */
static void send_arp_spoof_portal(int fd, int include_probe) {
    if (fd < 0 || !g_ps5_ip || !g_portal_ip) return;
    send_arp_raw(fd, g_portal_mac, g_own_mac, 1, g_own_mac, g_ps5_ip, g_own_mac, g_ps5_ip);
    send_arp_raw(fd, g_portal_mac, g_own_mac, 2, g_own_mac, g_ps5_ip, g_portal_mac, g_portal_ip);
    if (include_probe) {
        send_arp_raw(fd, g_portal_mac, g_own_mac, 1, g_own_mac, g_ps5_ip, g_portal_mac, g_portal_ip);
    }
}

static void send_arp_heal_portal(int fd, int include_ps5, int include_spoof_src) {
    if (fd < 0 || !g_ps5_ip || !g_portal_ip) return;
    static const uint8_t BROADCAST_MAC[6] = { 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF };
    static const uint8_t ZERO_MAC[6] = { 0, 0, 0, 0, 0, 0 };

    /*
     * 部分路由器/Wi-Fi 驱动会丢弃 eth_src != arp.sha 的恢复包；
     * 仅在首轮或检测到残留发往本机时补发一次 eth_src == g_ps5_mac 穿透校验，
     * 延时 15ms 后再以本机源 MAC 发广播 Who-Has 拉回交换机 FDB，避免 LACP/bond0 反复触发 MAC 漂移保护。
     */
    send_arp_raw(fd, g_portal_mac, g_own_mac, 1, g_ps5_mac, g_ps5_ip, g_ps5_mac, g_ps5_ip);
    send_arp_raw(fd, g_portal_mac, g_own_mac, 2, g_ps5_mac, g_ps5_ip, g_portal_mac, g_portal_ip);
    if (include_spoof_src) {
        send_arp_raw(fd, g_portal_mac, g_ps5_mac, 1, g_ps5_mac, g_ps5_ip, g_ps5_mac, g_ps5_ip);
        send_arp_raw(fd, g_portal_mac, g_ps5_mac, 2, g_ps5_mac, g_ps5_ip, g_portal_mac, g_portal_ip);
        usleep(15000);
        send_arp_raw(fd, BROADCAST_MAC, g_own_mac, 1, g_own_mac, g_own_ip, ZERO_MAC, g_ps5_ip);
    }
    if (include_ps5) {
        send_arp_raw(fd, g_ps5_mac, g_own_mac, 1, g_portal_mac, g_portal_ip, g_portal_mac, g_portal_ip);
        send_arp_raw(fd, g_ps5_mac, g_own_mac, 2, g_portal_mac, g_portal_ip, g_ps5_mac, g_ps5_ip);
        if (include_spoof_src) {
            send_arp_raw(fd, g_ps5_mac, g_portal_mac, 1, g_portal_mac, g_portal_ip, g_portal_mac, g_portal_ip);
            send_arp_raw(fd, g_ps5_mac, g_portal_mac, 2, g_portal_mac, g_portal_ip, g_ps5_mac, g_ps5_ip);
            send_arp_raw(fd, BROADCAST_MAC, g_own_mac, 1, g_own_mac, g_own_ip, ZERO_MAC, g_portal_ip);
        }
    }
}

static void send_arp_heal_ps5_only(int fd) {
    if (fd < 0 || !g_has_ps5_mac || !g_has_portal_mac || !g_ps5_ip || !g_portal_ip) return;
    /* 热路径非阻塞纠偏：不带 usleep，且保持 eth_src = g_own_mac 避免触发 bond0/LACP 漂移 */
    send_arp_raw(fd, g_ps5_mac, g_own_mac, 1, g_portal_mac, g_portal_ip, g_portal_mac, g_portal_ip);
    send_arp_raw(fd, g_ps5_mac, g_own_mac, 2, g_portal_mac, g_portal_ip, g_ps5_mac, g_ps5_ip);
}

typedef struct {
    int active;
    uint16_t portal_sport;
    uint16_t nat_sport;
    uint32_t portal_next_seq;
    uint32_t ps5_seq;
    double req_at;
} WtrpPendingFlow;

static void send_compat_wtrp_fast_403(int fd, const WtrpPendingFlow *wf) {
    if (fd < 0 || !wf || !wf->active || !g_has_portal_mac || !g_has_ps5_mac ||
        !g_ps5_ip || !g_portal_ip || !g_own_ip) {
        return;
    }
    static const char resp_body[] =
        "HTTP/1.1 403 Forbidden\r\n"
        "Connection: close\r\n"
        "Pragma: no-cache\r\n"
        "Content-Length: 0\r\n"
        "RP-Version: 1.0\r\n"
        "RP-Application-Reason: 80108b1a\r\n"
        "\r\n";
    const size_t body_len = sizeof(resp_body) - 1;
    uint8_t f1[512];
    memset(f1, 0, sizeof(f1));

    struct eth_header *eth1 = (struct eth_header *)f1;
    memcpy(eth1->dst, g_portal_mac, 6);
    memcpy(eth1->src, g_own_mac, 6);
    eth1->ethertype = htons(0x0800);

    struct ip_header *ip1 = (struct ip_header *)(f1 + sizeof(struct eth_header));
    ip1->ihl_ver = 0x45;
    ip1->tos = 0;
    ip1->tot_len = htons((uint16_t)(20 + 20 + body_len));
    ip1->id = htons(0x4301);
    ip1->frag_off = htons(0x4000);
    ip1->ttl = 64;
    ip1->proto = IPPROTO_TCP;
    ip1->saddr = g_ps5_ip;
    ip1->daddr = g_portal_ip;
    ip1->check = 0;
    ip1->check = htons(calc_checksum(ip1, 20));

    uint8_t *tcp1 = f1 + sizeof(struct eth_header) + 20;
    nat_write_be16(tcp1, 9295);
    nat_write_be16(tcp1 + 2, wf->portal_sport);
    uint32_t seq1 = htonl(wf->ps5_seq);
    uint32_t ack1 = htonl(wf->portal_next_seq);
    memcpy(tcp1 + 4, &seq1, 4);
    memcpy(tcp1 + 8, &ack1, 4);
    tcp1[12] = 0x50;
    tcp1[13] = 0x19; /* FIN | PSH | ACK */
    nat_write_be16(tcp1 + 14, 65535);
    memcpy(tcp1 + 20, resp_body, body_len);
    nat_write_be16(tcp1 + 16, tcp_checksum_raw(g_ps5_ip, g_portal_ip, tcp1, 20 + body_len));
    (void)platform_write_frame(fd, f1, sizeof(struct eth_header) + 20 + 20 + body_len);

    uint8_t f2[64];
    memset(f2, 0, sizeof(f2));
    struct eth_header *eth2 = (struct eth_header *)f2;
    memcpy(eth2->dst, g_ps5_mac, 6);
    memcpy(eth2->src, g_own_mac, 6);
    eth2->ethertype = htons(0x0800);

    struct ip_header *ip2 = (struct ip_header *)(f2 + sizeof(struct eth_header));
    ip2->ihl_ver = 0x45;
    ip2->tos = 0;
    ip2->tot_len = htons(40);
    ip2->id = htons(0x4302);
    ip2->frag_off = htons(0x4000);
    ip2->ttl = 64;
    ip2->proto = IPPROTO_TCP;
    ip2->saddr = g_own_ip;
    ip2->daddr = g_ps5_ip;
    ip2->check = 0;
    ip2->check = htons(calc_checksum(ip2, 20));

    uint8_t *tcp2 = f2 + sizeof(struct eth_header) + 20;
    nat_write_be16(tcp2, wf->nat_sport);
    nat_write_be16(tcp2 + 2, 9295);
    uint32_t seq2 = htonl(wf->portal_next_seq);
    uint32_t ack2 = htonl(wf->ps5_seq);
    memcpy(tcp2 + 4, &seq2, 4);
    memcpy(tcp2 + 8, &ack2, 4);
    tcp2[12] = 0x50;
    tcp2[13] = 0x14; /* RST | ACK */
    nat_write_be16(tcp2 + 16, tcp_checksum_raw(g_own_ip, g_ps5_ip, tcp2, 20));
    (void)platform_write_frame(fd, f2, sizeof(struct eth_header) + 40);
}

static void send_arp_heal_peer_for_ps5(int fd, const uint8_t peer_mac[6], uint32_t peer_ip_net) {
    if (fd < 0 || !g_ps5_ip || !g_has_ps5_mac || !peer_mac) return;
    static const uint8_t BROADCAST_MAC[6] = { 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF };
    static const uint8_t ZERO_MAC[6] = { 0, 0, 0, 0, 0, 0 };
    send_arp_raw(fd, peer_mac, g_ps5_mac, 1, g_ps5_mac, g_ps5_ip, g_ps5_mac, g_ps5_ip);
    if (peer_ip_net != 0) {
        send_arp_raw(fd, peer_mac, g_ps5_mac, 2, g_ps5_mac, g_ps5_ip, peer_mac, peer_ip_net);
    }
    send_arp_raw(fd, BROADCAST_MAC, g_own_mac, 1, g_own_mac, g_own_ip, ZERO_MAC, g_ps5_ip);
}

static void format_tcp_flags(uint8_t flags, char out[32]) {
    size_t pos = 0;
    out[0] = '\0';
    if (flags & 0x02U) pos += (size_t)snprintf(out + pos, 32 - pos, "%sSYN", pos ? "," : "");
    if (flags & 0x10U) pos += (size_t)snprintf(out + pos, 32 - pos, "%sACK", pos ? "," : "");
    if (flags & 0x08U) pos += (size_t)snprintf(out + pos, 32 - pos, "%sPSH", pos ? "," : "");
    if (flags & 0x01U) pos += (size_t)snprintf(out + pos, 32 - pos, "%sFIN", pos ? "," : "");
    if (flags & 0x04U) pos += (size_t)snprintf(out + pos, 32 - pos, "%sRST", pos ? "," : "");
    if (pos == 0) snprintf(out, 32, "0x%02x", flags);
}

typedef struct {
    uint64_t fwd_out;
    uint64_t tcp9295_cnt;
    uint64_t tcp9295_syn_cnt;
    uint64_t tcp9295_in_cnt;
    uint64_t udp9296_cnt;
    uint64_t udp9296_short_cnt;
    uint64_t udp9296_mid_cnt;
    uint64_t udp9296_large_cnt;
    uint64_t udp_other_cnt;
    uint64_t other_proto_cnt;
    uint64_t collateral_ps5_cnt;
    uint64_t ipv6_portal_cnt;
    uint64_t ipv6_ps5_cnt;
    uint64_t ipv6_rp_cnt;
    double started_at;
    double first_udp9296_at;
    double last_tcp9295_at;
    double next_diag_at;
    uint16_t other_udp_ports[8];
    int other_udp_port_cnt;
    uint64_t bcast_ddp_cnt;
    double last_udp9296_at;
    int portal_arp_seen;
    uint64_t portal_arp_reply_cnt;
    uint64_t portal_who_has_ps5_cnt;
    int arp_blocked_warned;
    int ipv6_rp_warned;
    int no_data_early_warned;
    int udp_offload_early_warned;
    uint32_t dbg_tcp9295_logged;
    uint32_t dbg_udp9296_short_logged;
    uint32_t dbg_udp_other_logged;
    uint32_t dbg_ipv6_logged;
} BurstDiagStats;

typedef struct {
    const char *phase;
    const char *result;
    const char *mode;
    int weak;
    double elapsed;
    int ps5_alive;
    int has_ps5_mac;
    int has_portal_mac;
    const BurstDiagStats *bstat;
    uint64_t udp9296_override;
    uint64_t udp9296_large_override;
    uint64_t launchspec_patched;
    const char *launchspec_miss;
    uint64_t stream_pkts_out;
    uint64_t stream_pkts_in;
    uint64_t write_err;
    int last_errno;
} DiagFunnelSnap;

static void emit_diag_funnel(const DiagFunnelSnap *s) {
    if (!s) return;
#ifdef PORTAL_ROLE_GATEWAY
    const char *role_str = "gateway";
#else
    const char *role_str = "bypass";
#endif
    char miss_trunc[97] = "";
    char miss_esc[192] = "";
    if (s->launchspec_miss && s->launchspec_miss[0]) {
        snprintf(miss_trunc, sizeof(miss_trunc), "%.96s", s->launchspec_miss);
        json_escape_str(miss_trunc, miss_esc, sizeof(miss_esc));
    }
    char guard_esc[96] = "";
    json_escape_str(platform_guard_status_str(), guard_esc, sizeof(guard_esc));

    uint64_t bcast9302 = 0, arp_who_has = 0, arp_reply = 0, fwd_out = 0;
    uint64_t tcp9295 = 0, tcp9295_syn = 0, udp9296 = s->udp9296_override;
    uint64_t udp9296_large = s->udp9296_large_override, ipv6_rp = 0;
    if (s->bstat) {
        bcast9302 = s->bstat->bcast_ddp_cnt;
        arp_who_has = s->bstat->portal_who_has_ps5_cnt;
        arp_reply = s->bstat->portal_arp_reply_cnt;
        fwd_out = s->bstat->fwd_out;
        tcp9295 = s->bstat->tcp9295_cnt;
        tcp9295_syn = s->bstat->tcp9295_syn_cnt;
        udp9296 = s->bstat->udp9296_cnt;
        udp9296_large = s->bstat->udp9296_large_cnt;
        ipv6_rp = s->bstat->ipv6_rp_cnt;
    }

    emit_event(
        "{\"type\":\"diag_funnel\",\"ts\":%lld,\"role\":\"%s\",\"mode\":\"%s\",\"guard\":\"%s\","
        "\"phase\":\"%s\",\"result\":\"%s\",\"weak\":%d,\"elapsed\":%.1f,"
        "\"ps5_alive\":%d,\"has_ps5_mac\":%d,\"has_portal_mac\":%d,"
        "\"bcast9302\":%llu,\"arp_who_has\":%llu,\"arp_reply\":%llu,\"fwd_out\":%llu,"
        "\"tcp9295\":%llu,\"tcp9295_syn\":%llu,\"udp9296\":%llu,\"udp9296_large\":%llu,"
        "\"patched\":%llu,\"miss\":\"%s\",\"stream_out\":%llu,\"stream_in\":%llu,"
        "\"ipv6_rp\":%llu,\"write_err\":%llu,\"last_errno\":%d,\"trunc_drops\":%llu}",
        (long long)time(NULL),
        role_str,
        s->mode ? s->mode : "direct",
        guard_esc,
        s->phase ? s->phase : "",
        s->result ? s->result : "",
        s->weak ? 1 : 0,
        s->elapsed >= 0.0 ? s->elapsed : 0.0,
        s->ps5_alive ? 1 : 0,
        s->has_ps5_mac ? 1 : 0,
        s->has_portal_mac ? 1 : 0,
        (unsigned long long)bcast9302,
        (unsigned long long)arp_who_has,
        (unsigned long long)arp_reply,
        (unsigned long long)fwd_out,
        (unsigned long long)tcp9295,
        (unsigned long long)tcp9295_syn,
        (unsigned long long)udp9296,
        (unsigned long long)udp9296_large,
        (unsigned long long)s->launchspec_patched,
        miss_esc,
        (unsigned long long)s->stream_pkts_out,
        (unsigned long long)s->stream_pkts_in,
        (unsigned long long)ipv6_rp,
        (unsigned long long)s->write_err,
        s->last_errno,
        (unsigned long long)platform_rx_trunc_drops()
    );
}

static int is_ddp_9302_payload(const uint8_t *buf, size_t len) {
    if (!buf) return 0;
    if (len >= 4 && memcmp(buf, "SRCH", 4) == 0 &&
        (len == 4 || buf[4] == ' ' || buf[4] == '\t' || buf[4] == '\r' || buf[4] == '\n' || buf[4] == '\0')) {
        return 1;
    }
    if (len >= 6 && memcmp(buf, "WAKEUP", 6) == 0 &&
        (len == 6 || buf[6] == ' ' || buf[6] == '\t' || buf[6] == '\r' || buf[6] == '\n' || buf[6] == '\0')) {
        return 1;
    }
    return 0;
}

static void reset_burst_diag_stats(BurstDiagStats *bstat, double now) {
    if (!bstat) return;
    memset(bstat, 0, sizeof(*bstat));
    bstat->started_at = now;
    bstat->next_diag_at = now + 10.0;
}

static void record_other_udp_port(BurstDiagStats *st, uint16_t dport) {
    if (!st || dport == 0) return;
    for (int i = 0; i < st->other_udp_port_cnt; i++) {
        if (st->other_udp_ports[i] == dport) return;
    }
    if (st->other_udp_port_cnt < 8) {
        st->other_udp_ports[st->other_udp_port_cnt++] = dport;
    }
}

static void format_other_udp_ports(const BurstDiagStats *st, char *out, size_t cap) {
    if (!out || cap == 0) return;
    if (!st || st->other_udp_port_cnt == 0) {
        snprintf(out, cap, "-");
        return;
    }
    size_t pos = 0;
    out[0] = '\0';
    for (int i = 0; i < st->other_udp_port_cnt && pos + 8 < cap; i++) {
        pos += (size_t)snprintf(out + pos, cap - pos, "%s%u", (i > 0) ? "," : "", st->other_udp_ports[i]);
    }
}

static int parse_mac_str(const char *s, uint8_t mac[6]) {
    if (!s || !s[0]) return -1;
    unsigned int b[6] = {0};
    char sep = strchr(s, '-') ? '-' : ':';
    int n = 0;
    if (sep == '-') {
        if (sscanf(s, "%2x-%2x-%2x-%2x-%2x-%2x%n", &b[0], &b[1], &b[2], &b[3], &b[4], &b[5], &n) != 6) return -1;
    } else {
        if (sscanf(s, "%2x:%2x:%2x:%2x:%2x:%2x%n", &b[0], &b[1], &b[2], &b[3], &b[4], &b[5], &n) != 6) return -1;
    }
    if (s[n] != '\0') return -1;
    uint8_t tmp[6];
    int all_zero = 1, all_ff = 1;
    for (int i = 0; i < 6; i++) {
        if (b[i] > 0xFFU) return -1;
        tmp[i] = (uint8_t)b[i];
        if (tmp[i] != 0x00) all_zero = 0;
        if (tmp[i] != 0xFF) all_ff = 0;
    }
    if (all_zero || all_ff || (tmp[0] & 0x01U)) return -1;
    memcpy(mac, tmp, 6);
    return 0;
}

static int is_valid_host_in_subnet(uint32_t ip_net, uint32_t own_ip_net, uint32_t mask_net) {
    if (ip_net == 0) return 0;
    uint32_t h = ntohl(ip_net);
    uint32_t first = (h >> 24) & 0xFFU;
    if (first == 0 || first == 127 || first >= 224) return 0;
    if ((h & 0xFFFF0000U) == 0xA9FE0000U) return 0;
    if (mask_net != 0 && own_ip_net != 0) {
        if ((ip_net & mask_net) != (own_ip_net & mask_net)) return 0;
        uint32_t host_mask = ~ntohl(mask_net);
        if (host_mask > 1) {
            uint32_t host_part = h & host_mask;
            if (host_part == 0 || host_part == host_mask) return 0;
        }
    }
    if (own_ip_net != 0 && ip_net == own_ip_net) return 0;
    return 1;
}

static int dhcp_packet_matches_portal(const uint8_t *udp_payload, size_t plen, const uint8_t eth_src[6],
                                      int *matched_via_req_ip, const uint8_t **client_mac_out) {
    if (matched_via_req_ip) *matched_via_req_ip = 0;
    if (client_mac_out) *client_mac_out = NULL;
    if (!udp_payload || plen < 240) return 0;
    if (udp_payload[0] != 1 || udp_payload[1] != 1 || udp_payload[2] != 6) return 0;
    /* DHCP magic cookie 63 82 53 63 at offset 236 */
    if (udp_payload[236] != 0x63 || udp_payload[237] != 0x82 ||
        udp_payload[238] != 0x53 || udp_payload[239] != 0x63) return 0;

    const uint8_t *chaddr = udp_payload + 28;
    if (client_mac_out) *client_mac_out = chaddr;

    if (g_has_portal_mac &&
        (memcmp(eth_src, g_portal_mac, 6) == 0 || memcmp(chaddr, g_portal_mac, 6) == 0)) {
        return 1;
    }

    if (g_portal_ip != 0) {
        size_t pos = 240;
        while (pos < plen) {
            uint8_t opt = udp_payload[pos++];
            if (opt == 0) continue;
            if (opt == 255) break;
            if (pos >= plen) break;
            uint8_t olen = udp_payload[pos++];
            if (pos + olen > plen) break;
            if (opt == 50 && olen == 4 && memcmp(udp_payload + pos, &g_portal_ip, 4) == 0) {
                if (matched_via_req_ip) *matched_via_req_ip = 1;
                return 1;
            }
            pos += olen;
        }
    }
    return 0;
}

static void format_mac_str(const uint8_t mac[6], char out[18]) {
    snprintf(out, 18, "%02x:%02x:%02x:%02x:%02x:%02x",
             mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
}

static void format_ip_str(uint32_t ip_net, char out[16]) {
    struct in_addr addr;
    addr.s_addr = ip_net;
    const char *s = inet_ntoa(addr);
    snprintf(out, 16, "%s", s ? s : "0.0.0.0");
}

static int is_valid_unicast_ipv4(const char *s, uint32_t *out_net) {
    if (!s || !s[0]) return 0;
    struct in_addr addr;
    if (inet_pton(AF_INET, s, &addr) != 1) return 0;
    uint32_t h = ntohl(addr.s_addr);
    uint32_t first = (h >> 24) & 0xFFU;
    if (first == 0 || first == 127 || first >= 224) return 0;
    if ((h & 0xFFFF0000U) == 0xA9FE0000U) return 0; // 169.254.x.x
    if (out_net) *out_net = addr.s_addr;
    return 1;
}

static int is_safe_interface_name(const char *s) {
    if (!s || !s[0] || strlen(s) >= 32) return 0;
    for (size_t i = 0; s[i]; i++) {
        unsigned char c = (unsigned char)s[i];
        int ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
                 (c >= '0' && c <= '9') || c == '_' || c == '.' || c == '-';
        if (!ok) return 0;
    }
    return 1;
}

static void ensure_sys_support_dir(void) {
    mkdir(SYS_SUPPORT_DIR, 0755);
    chown(SYS_SUPPORT_DIR, 0, 0);
    chmod(SYS_SUPPORT_DIR, 0755);
}

static FILE *fopen_write_nofollow(const char *path, mode_t mode) {
    ensure_sys_support_dir();
    int fd = open(path, O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW, mode);
    if (fd < 0) return NULL;
    FILE *f = fdopen(fd, "w");
    if (!f) {
        close(fd);
        return NULL;
    }
    return f;
}

__attribute__((unused)) static int run_argv_quiet(const char *path, char *const argv[]) {
    pid_t pid = fork();
    if (pid < 0) return -1;
    if (pid == 0) {
        int devnull = open("/dev/null", O_RDWR);
        if (devnull >= 0) {
            dup2(devnull, STDIN_FILENO);
            dup2(devnull, STDOUT_FILENO);
            dup2(devnull, STDERR_FILENO);
            if (devnull > 2) close(devnull);
        }
        execv(path, argv);
        _exit(127);
    }
    int status = 0;
    while (waitpid(pid, &status, 0) < 0) {
        if (errno != EINTR) return -1;
    }
    return WIFEXITED(status) ? WEXITSTATUS(status) : -1;
}

__attribute__((unused)) static int run_argv_capture(const char *path, char *const argv[], char *out, size_t out_cap) {
    if (!out || out_cap == 0) return -1;
    out[0] = '\0';
    int pipefd[2];
    if (pipe(pipefd) != 0) return -1;

    pid_t pid = fork();
    if (pid < 0) {
        close(pipefd[0]);
        close(pipefd[1]);
        return -1;
    }
    if (pid == 0) {
        close(pipefd[0]);
        dup2(pipefd[1], STDOUT_FILENO);
        int devnull = open("/dev/null", O_RDWR);
        if (devnull >= 0) {
            dup2(devnull, STDIN_FILENO);
            dup2(devnull, STDERR_FILENO);
            if (devnull > 2) close(devnull);
        }
        close(pipefd[1]);
        execv(path, argv);
        _exit(127);
    }
    close(pipefd[1]);
    size_t total = 0;
    while (total + 1 < out_cap) {
        ssize_t n = read(pipefd[0], out + total, out_cap - 1 - total);
        if (n < 0) {
            if (errno == EINTR) continue;
            break;
        }
        if (n == 0) break;
        total += (size_t)n;
    }
    out[total] = '\0';
    close(pipefd[0]);

    int status = 0;
    while (waitpid(pid, &status, 0) < 0) {
        if (errno != EINTR) return -1;
    }
    return WIFEXITED(status) ? WEXITSTATUS(status) : -1;
}

static void ping_hosts_parallel(const char *ip1, const char *ip2) {
    const char *ips[2] = { ip1, ip2 };
    pid_t pids[2] = { -1, -1 };
    for (int i = 0; i < 2; i++) {
        if (!ips[i] || !ips[i][0]) continue;
        pid_t pid = fork();
        if (pid == 0) {
            int devnull = open("/dev/null", O_RDWR);
            if (devnull >= 0) {
                dup2(devnull, STDIN_FILENO);
                dup2(devnull, STDOUT_FILENO);
                dup2(devnull, STDERR_FILENO);
                if (devnull > 2) close(devnull);
            }
#ifdef __linux__
            linux_ping_once(ips[i]);
            _exit(0);
#else
            char *const argv[] = { "/sbin/ping", "-c", "1", "-W", "1000", (char *)ips[i], NULL };
            execv("/sbin/ping", argv);
#endif
            _exit(127);
        }
        pids[i] = pid;
    }
    for (int i = 0; i < 2; i++) {
        if (pids[i] > 0) {
            int status = 0;
            while (waitpid(pids[i], &status, 0) < 0 && errno == EINTR) {}
        }
    }
}

static int is_virtual_tunnel_iface(const char *ifname) {
    if (!ifname || !ifname[0]) return 0;
    return (strncmp(ifname, "utun", 4) == 0 ||
            strncmp(ifname, "tun", 3) == 0 ||
            strncmp(ifname, "tap", 3) == 0 ||
            strncmp(ifname, "wg", 2) == 0 ||
            strncmp(ifname, "tailscale", 9) == 0 ||
            strncmp(ifname, "zt", 2) == 0 ||
            strncmp(ifname, "Meta", 4) == 0 ||
            strncmp(ifname, "singbox", 7) == 0 ||
            strncmp(ifname, "ipsec", 5) == 0 ||
            strncmp(ifname, "ppp", 3) == 0 ||
            strncmp(ifname, "gif", 3) == 0 ||
            strncmp(ifname, "stf", 3) == 0);
}

static int check_route_for_ip(const char *label, const char *ip_str, uint32_t target_ip_net, const char *expected_iface, char *actual_iface_out, size_t actual_cap, int *has_gw_out) {
    if (actual_iface_out && actual_cap > 0) actual_iface_out[0] = '\0';
    if (has_gw_out) *has_gw_out = 0;
    if (!ip_str || !ip_str[0]) return 0;

    int in_l2_subnet = (g_own_ip != 0 && g_own_netmask != 0 && target_ip_net != 0 &&
                        (target_ip_net & g_own_netmask) == (g_own_ip & g_own_netmask));

    char route_iface[64] = "";
    int has_gateway_flag = 0;
#ifdef __linux__
    if (linux_lookup_proc_route(target_ip_net, route_iface, sizeof(route_iface), &has_gateway_flag) != 0) {
        if (in_l2_subnet) return 0;
        return -1;
    }
#else
    char out[4096];
    char *const argv[] = { "/sbin/route", "-n", "get", (char *)ip_str, NULL };
    if (run_argv_capture("/sbin/route", argv, out, sizeof(out)) != 0 || !out[0]) {
        if (in_l2_subnet) return 0;
        return -1;
    }

    char *saveptr = NULL;
    for (char *line = strtok_r(out, "\n", &saveptr); line != NULL; line = strtok_r(NULL, "\n", &saveptr)) {
        char *p = strstr(line, "interface:");
        if (p) {
            p += 10;
            while (*p == ' ' || *p == '\t') p++;
            sscanf(p, "%63s", route_iface);
        }
        if (strstr(line, "flags:") && strstr(line, "GATEWAY")) {
            has_gateway_flag = 1;
        }
    }
#endif

    if (actual_iface_out && actual_cap > 0 && route_iface[0]) {
        snprintf(actual_iface_out, actual_cap, "%s", route_iface);
    }
    if (has_gw_out) *has_gw_out = has_gateway_flag;

    /* 当系统启用 Clash/Surge TUN 等虚拟隧道时，/sbin/route 可能指向 utunX；只要物理网卡处于同一二层子网即可直接工作 */
    if (in_l2_subnet) {
        if (route_iface[0] && is_virtual_tunnel_iface(route_iface)) {
            debug_log("%s (%s) 三层路由经过 %s，已使用网卡 %s 二层直连",
                      label, ip_str, route_iface, expected_iface);
            return 0;
        }
        if (route_iface[0] && strcmp(route_iface, expected_iface) != 0 && !has_gateway_flag) {
            debug_log("%s (%s) 系统路由出口为 %s，与所选网卡 %s 不一致",
                      label, ip_str, route_iface, expected_iface);
            emit_event("{\"type\":\"route_mismatch\",\"target\":\"%s\",\"ip\":\"%s\",\"actual_iface\":\"%s\",\"gateway\":%d}",
                       label, ip_str, route_iface, has_gateway_flag);
            return -1;
        }
        return 0;
    }

    if (has_gateway_flag || (route_iface[0] && strcmp(route_iface, expected_iface) != 0)) {
        debug_log("%s (%s) 不在网卡 %s 所属二层子网内 (route=%s gw=%d)",
                  label, ip_str, expected_iface, route_iface[0] ? route_iface : "?", has_gateway_flag);
        emit_event("{\"type\":\"route_mismatch\",\"target\":\"%s\",\"ip\":\"%s\",\"actual_iface\":\"%s\",\"gateway\":%d}",
                   label, ip_str, route_iface[0] ? route_iface : "", has_gateway_flag);
        return -1;
    }
    return 0;
}

static int resolve_mac_via_arp(const char *ip_str, const char *expected_iface, uint8_t mac[6], int send_ping) {
#ifdef __linux__
    return linux_resolve_mac_via_proc_arp(ip_str, expected_iface, mac, send_ping);
#else
    if (!ip_str || !ip_str[0]) return -1;
    if (send_ping) {
        char *const ping_argv[] = { "/sbin/ping", "-c", "1", "-W", "1000", (char *)ip_str, NULL };
        run_argv_quiet("/sbin/ping", ping_argv);
    }

    char out[2048];
    char *const arp_argv[] = { "/usr/sbin/arp", "-n", (char *)ip_str, NULL };
    run_argv_capture("/usr/sbin/arp", arp_argv, out, sizeof(out));
    if (!out[0]) return -1;

    char on_iface_needle[48];
    snprintf(on_iface_needle, sizeof(on_iface_needle), " on %s", expected_iface);
    size_t needle_len = strlen(on_iface_needle);

    int ok = -1;
    char *saveptr = NULL;
    for (char *line = strtok_r(out, "\n", &saveptr); line != NULL; line = strtok_r(NULL, "\n", &saveptr)) {
        char *on_pos = strstr(line, on_iface_needle);
        if (on_pos) {
            char next_ch = on_pos[needle_len];
            if (next_ch != '\0' && next_ch != ' ' && next_ch != '\t' && next_ch != '\n' && next_ch != '\r') {
                continue;
            }
        } else if (strstr(line, " on ") != NULL) {
            continue;
        }

        char *at = strstr(line, " at ");
        if (at) {
            at += 4;
            int m[6];
            if (sscanf(at, "%x:%x:%x:%x:%x:%x", &m[0], &m[1], &m[2], &m[3], &m[4], &m[5]) == 6) {
                uint8_t cand[6];
                int all_zero = 1, all_ff = 1;
                for (int i = 0; i < 6; i++) {
                    cand[i] = (uint8_t)m[i];
                    if (cand[i] != 0x00) all_zero = 0;
                    if (cand[i] != 0xFF) all_ff = 0;
                }
                if (!all_zero && !all_ff && !(cand[0] & 0x01U)) {
                    memcpy(mac, cand, 6);
                    ok = 0;
                    break;
                }
            }
        }
    }
    return ok;
#endif
}

static int validate_distinct_macs(void) {
    if (!g_has_ps5_mac || !g_has_portal_mac) return 0;
    if (memcmp(g_own_mac, g_ps5_mac, 6) == 0 ||
        memcmp(g_own_mac, g_portal_mac, 6) == 0 ||
        memcmp(g_ps5_mac, g_portal_mac, 6) == 0) {
        return -1;
    }
    return 0;
}

static void save_restore_state(void) {
    FILE *f = fopen_write_nofollow(STATE_FILE, 0600);
    if (!f) return;
    int mode_code = g_mode_nat ? 2 : (g_mode_oneway ? 1 : 0);
    fprintf(f, "%s %d %02x:%02x:%02x:%02x:%02x:%02x %u %02x:%02x:%02x:%02x:%02x:%02x %u %02x:%02x:%02x:%02x:%02x:%02x %d %d\n",
            g_iface, mode_code,
            g_own_mac[0], g_own_mac[1], g_own_mac[2], g_own_mac[3], g_own_mac[4], g_own_mac[5],
            (unsigned)ntohl(g_ps5_ip),
            g_ps5_mac[0], g_ps5_mac[1], g_ps5_mac[2], g_ps5_mac[3], g_ps5_mac[4], g_ps5_mac[5],
            (unsigned)ntohl(g_portal_ip),
            g_portal_mac[0], g_portal_mac[1], g_portal_mac[2], g_portal_mac[3], g_portal_mac[4], g_portal_mac[5],
            g_orig_redirect, g_orig_forwarding);
    fclose(f);
}

static int load_restore_state(void) {
    int fd = open(STATE_FILE, O_RDONLY | O_NOFOLLOW);
    if (fd < 0) return -1;
    struct stat st;
    if (fstat(fd, &st) != 0 || !S_ISREG(st.st_mode) || st.st_uid != 0) {
        close(fd);
        return -1;
    }
    FILE *f = fdopen(fd, "r");
    if (!f) {
        close(fd);
        return -1;
    }
    char iface_buf[32] = "";
    int oneway = 1, redir = -1, fwd = -1;
    unsigned int own_m[6], ps5_m[6], port_m[6];
    unsigned int ps5_ip_h = 0, port_ip_h = 0;
    int n = fscanf(f, "%31s %d %x:%x:%x:%x:%x:%x %u %x:%x:%x:%x:%x:%x %u %x:%x:%x:%x:%x:%x %d %d",
                   iface_buf, &oneway,
                   &own_m[0], &own_m[1], &own_m[2], &own_m[3], &own_m[4], &own_m[5],
                   &ps5_ip_h,
                   &ps5_m[0], &ps5_m[1], &ps5_m[2], &ps5_m[3], &ps5_m[4], &ps5_m[5],
                   &port_ip_h,
                   &port_m[0], &port_m[1], &port_m[2], &port_m[3], &port_m[4], &port_m[5],
                   &redir, &fwd);
    fclose(f);
    if (n != 24) return -1;
    if (!is_safe_interface_name(iface_buf) || if_nametoindex(iface_buf) == 0) return -1;

    strncpy(g_iface, iface_buf, sizeof(g_iface) - 1);
    g_iface[sizeof(g_iface) - 1] = '\0';
    g_mode_nat = (oneway == 2) ? 1 : 0;
    g_mode_oneway = (oneway == 1) ? 1 : 0;
    for (int i = 0; i < 6; i++) {
        g_own_mac[i] = (uint8_t)own_m[i];
        g_ps5_mac[i] = (uint8_t)ps5_m[i];
        g_portal_mac[i] = (uint8_t)port_m[i];
    }
    g_ps5_ip = htonl((uint32_t)ps5_ip_h);
    g_portal_ip = htonl((uint32_t)port_ip_h);
    g_has_ps5_mac = 1;
    g_has_portal_mac = 1;
    g_orig_redirect = redir;
    g_orig_forwarding = fwd;
    return 0;
}

static int set_clamshell_keepawake(int enable) {
#ifdef __linux__
    (void)enable;
    return 0;
#else
    if (geteuid() != 0) return -1;
    if (enable) {
        FILE *f = fopen_write_nofollow(CLAMSHELL_STATE_FILE, 0600);
        if (f) {
            fprintf(f, "1\n");
            fclose(f);
        }
        char *const argv[] = { "/usr/bin/pmset", "-a", "disablesleep", "1", NULL };
        if (run_argv_quiet("/usr/bin/pmset", argv) != 0) {
            unlink(CLAMSHELL_STATE_FILE);
            return -1;
        }
        return 0;
    } else {
        char *const argv[] = { "/usr/bin/pmset", "-a", "disablesleep", "0", NULL };
        int rc = run_argv_quiet("/usr/bin/pmset", argv);
        unlink(CLAMSHELL_STATE_FILE);
        return (rc == 0) ? 0 : -1;
    }
#endif
}

static void restore_clamshell_keepawake_if_marked(void) {
    struct stat st;
    if (lstat(CLAMSHELL_STATE_FILE, &st) == 0 && S_ISREG(st.st_mode) && st.st_uid == 0) {
        set_clamshell_keepawake(0);
        printf("[自动] 已还原系统休眠设置 (SleepDisabled=0)。\n");
        fflush(stdout);
    }
}

static void restore_arp_to_direct(int force_arp);

static void restore_network_state(int force_arp) {
    restore_arp_to_direct(force_arp);
    restore_clamshell_keepawake_if_marked();

    if (g_bpf_fd >= 0) {
#ifdef __linux__
        linux_close_packet_device(g_bpf_fd);
#else
        close(g_bpf_fd);
#endif
        g_bpf_fd = -1;
    }
    unlink(PID_FILE);
    router_daemon_mark_stopped();
}

static int read_varint(const uint8_t *buf, size_t len, size_t *pos, uint64_t *val) {
    uint64_t n = 0;
    int shift = 0;
    while (*pos < len && shift < 70) {
        uint8_t b = buf[(*pos)++];
        n |= (uint64_t)(b & 0x7F) << shift;
        shift += 7;
        if (!(b & 0x80)) {
            *val = n;
            return 0;
        }
    }
    return -1;
}

static int mutate_launchspec_adaptive(uint8_t *f3_b64, size_t avail_len, uint64_t f3_size, const char *profile_num, char *diag_buf, size_t diag_cap) {
    size_t scan_b64 = f3_size < avail_len ? (size_t)f3_size : avail_len;
    if (scan_b64 > 3072) scan_b64 = 3072;
    scan_b64 = (scan_b64 / 4) * 4;
    if (scan_b64 < 64) {
        if (diag_buf && !diag_buf[0]) snprintf(diag_buf, diag_cap, "adaptive_short=%zu", scan_b64);
        return 0;
    }

    uint8_t dec[2304];
    size_t dec_len = 0;
    for (size_t i = 0; i + 4 <= scan_b64 && dec_len + 3 <= sizeof(dec); i += 4) {
        if (f3_b64[i + 2] == '=' || f3_b64[i + 3] == '=') break;
        if (b64_decode_4((const char *)(f3_b64 + i), dec + dec_len) != 0) break;
        dec_len += 3;
    }
    if (dec_len < 32) {
        if (diag_buf && !diag_buf[0]) snprintf(diag_buf, diag_cap, "adaptive_b64_err dec=%zu", dec_len);
        return 0;
    }

    const char *needle = "\"bwKbpsSent\":";
    size_t needle_len = strlen(needle);
    size_t found_pos = SIZE_MAX;
    for (size_t i = 0; i + needle_len < dec_len; i++) {
        if (memcmp(dec + i, needle, needle_len) == 0) {
            found_pos = i + needle_len;
            break;
        }
    }
    if (found_pos == SIZE_MAX) {
        if (diag_buf && !diag_buf[0]) snprintf(diag_buf, diag_cap, "adaptive_no_bwkey dec=%zu", dec_len);
        return 0;
    }

    while (found_pos < dec_len && (dec[found_pos] == ' ' || dec[found_pos] == '\t')) found_pos++;
    size_t tok_end = found_pos;
    while (tok_end < dec_len) {
        uint8_t ch = dec[tok_end];
        if ((ch >= '0' && ch <= '9') || ch == 'e' || ch == 'E' || ch == '+' || ch == '-' || ch == '.') {
            tok_end++;
        } else {
            break;
        }
    }
    size_t tok_len = tok_end - found_pos;
    if (tok_len < 4) {
        if (diag_buf && !diag_buf[0]) snprintf(diag_buf, diag_cap, "adaptive_tok_short=%zu", tok_len);
        return 0;
    }

    char orig_tok[24] = "";
    size_t copy_len = tok_len < sizeof(orig_tok) - 1 ? tok_len : sizeof(orig_tok) - 1;
    memcpy(orig_tok, dec + found_pos, copy_len);
    orig_tok[copy_len] = '\0';

    char replacement[16];
    memset(replacement, ' ', sizeof(replacement));
    if (tok_len == 4) {
        if (strcmp(profile_num, "65") == 0) memcpy(replacement, "65e3", 4);
        else if (strcmp(profile_num, "200") == 0) memcpy(replacement, "2e+5", 4);
        else memcpy(replacement, "1e+5", 4);
    } else if (tok_len == 5) {
        if (strcmp(profile_num, "65") == 0) memcpy(replacement, "65000", 5);
        else if (strcmp(profile_num, "200") == 0) memcpy(replacement, "2e+05", 5);
        else memcpy(replacement, "1e+05", 5);
    } else {
        const char *num = (strcmp(profile_num, "65") == 0) ? "65000"
                        : ((strcmp(profile_num, "200") == 0) ? "200000" : "100000");
        size_t nlen = strlen(num);
        if (nlen > tok_len) return 0;
        memcpy(replacement, num, nlen);
    }
    memcpy(dec + found_pos, replacement, tok_len);
    debug_log("adaptive LaunchSpec: pos=%zu orig_bw=%s -> new_len=%zu (profile=%s)",
              found_pos, orig_tok, tok_len, profile_num);

    size_t lo = (found_pos / 3) * 3;
    size_t hi = ((tok_end + 2) / 3) * 3;
    size_t b64_start = (lo / 3) * 4;
    size_t b64_end = (hi / 3) * 4;
    if (hi > dec_len || b64_end > scan_b64) return 0;

    for (size_t i = lo, j = b64_start; i < hi; i += 3, j += 4) {
        b64_encode_4(dec + i, (char *)(f3_b64 + j));
    }
    return 1;
}

static int mutate_launchspec(uint8_t *data, size_t len, const char *profile_num, char *diag_buf, size_t diag_cap) {
    if (diag_buf && diag_cap > 0) diag_buf[0] = '\0';

    if (len < 32 || data[0] != 0 || data[13] != 0 || (data[14] != 0 && data[14] != 1)) {
        if (diag_buf && len >= 32) {
            snprintf(diag_buf, diag_cap, "hdr_flags len=%zu d0=0x%02x d13=0x%02x d14=0x%02x",
                     len, data[0], data[13], data[14]);
        }
        return 0;
    }
    if (memcmp(data + 5, "\0\0\0\0", 4) != 0 || memcmp(data + 21, "\0\0\0\0\0", 5) != 0 || memcmp(data + 26, "\x08\0\x12", 3) != 0) {
        if (diag_buf) {
            snprintf(diag_buf, diag_cap, "hdr_magic len=%zu d26=%02x%02x%02x d5=%02x%02x%02x%02x",
                     len, data[26], data[27], data[28], data[5], data[6], data[7], data[8]);
        }
        return 0;
    }
    size_t expected_len = ((size_t)data[15] << 8 | data[16]) + 13;
    if (len != expected_len) {
        if (diag_buf) {
            snprintf(diag_buf, diag_cap, "len_mismatch len=%zu expected=%zu d14=%u", len, expected_len, data[14]);
        }
        return 0;
    }

    size_t pos = 29;
    uint64_t dummy = 0, tag = 0, version = 0;
    if (read_varint(data, len, &pos, &dummy) != 0) {
        if (diag_buf) snprintf(diag_buf, diag_cap, "varint_dummy len=%zu", len);
        return 0;
    }
    if (read_varint(data, len, &pos, &tag) != 0 || read_varint(data, len, &pos, &version) != 0) {
        if (diag_buf) snprintf(diag_buf, diag_cap, "varint_ver len=%zu", len);
        return 0;
    }
    if (tag != 8 || version < 16 || version > 128) {
        if (diag_buf) {
            snprintf(diag_buf, diag_cap, "ver_tag len=%zu tag=%llu ver=%llu",
                     len, (unsigned long long)tag, (unsigned long long)version);
        }
        return 0;
    }

    while (pos < len) {
        if (read_varint(data, len, &pos, &tag) != 0) {
            if (diag_buf) snprintf(diag_buf, diag_cap, "pb_tag_eof len=%zu pos=%zu", len, pos);
            return 0;
        }
        if ((tag & 7) != 2) {
            if (diag_buf) {
                snprintf(diag_buf, diag_cap, "pb_wire len=%zu field=%llu wire=%llu",
                         len, (unsigned long long)(tag >> 3), (unsigned long long)(tag & 7));
            }
            return 0;
        }
        uint64_t size = 0;
        if (read_varint(data, len, &pos, &size) != 0) {
            if (diag_buf) {
                snprintf(diag_buf, diag_cap, "pb_size_eof len=%zu field=%llu rem=%zu",
                         len, (unsigned long long)(tag >> 3), len - pos);
            }
            return 0;
        }
        /* Takion 应用层会把 2296 字节的 field=3 分片到两个 1226B UDP 包中，目标偏移 556..564 位于首包内，故仅校验实际读写边界 */
        if ((tag >> 3) == 3) {
            if (version == 20 && size == 2296) {
                size_t lo = 333;
                size_t a = pos + (lo / 3 * 4);

                if (strcmp(profile_num, "65") == 0) {
                    size_t b = pos + 448;
                    if (b <= len) {
                        uint8_t raw[3];
                        if (b64_decode_4((char *)(data + a), raw) == 0) {
                            raw[1] ^= 0x04;
                            b64_encode_4(raw, (char *)(data + a));
                            return 1;
                        }
                    }
                } else if (strcmp(profile_num, "200") == 0) {
                    size_t b = pos + 452;
                    if (b <= len) {
                        uint8_t raw[6];
                        if (b64_decode_8((char *)(data + a), raw) == 0) {
                            uint8_t delta[5] = { 0x00, 0x50, 0x1b, 0x00, 0x05 };
                            for (int i = 0; i < 5; i++) raw[1 + i] ^= delta[i];
                            b64_encode_8(raw, (char *)(data + a));
                            return 1;
                        }
                    }
                } else {
                    size_t b = pos + 452;
                    if (b <= len) {
                        uint8_t raw[6];
                        if (b64_decode_8((char *)(data + a), raw) == 0) {
                            uint8_t delta[5] = { 0x03, 0x50, 0x1b, 0x00, 0x05 };
                            for (int i = 0; i < 5; i++) raw[1 + i] ^= delta[i];
                            b64_encode_8(raw, (char *)(data + a));
                            return 1;
                        }
                    }
                }
            }
            /* 自适应 JSON 等长定位回退路径（仅明文模板命中时改写，密文未命中则保持原包直通） */
            if (mutate_launchspec_adaptive(data + pos, len - pos, size, profile_num, diag_buf, diag_cap)) {
                return 1;
            }
            if (diag_buf) {
                if (version != 20 || size != 2296) {
                    snprintf(diag_buf, diag_cap, "firmware_layout ver=%llu f3_size=%llu len=%zu",
                             (unsigned long long)version, (unsigned long long)size, len);
                } else if (!diag_buf[0]) {
                    snprintf(diag_buf, diag_cap, "f3_adaptive_miss len=%zu ver=%llu f3_size=%llu",
                             len, (unsigned long long)version, (unsigned long long)size);
                }
            }
            return 0;
        }
        if (size > len - pos) {
            if (diag_buf) {
                snprintf(diag_buf, diag_cap, "pb_skip_oob len=%zu field=%llu size=%llu rem=%zu",
                         len, (unsigned long long)(tag >> 3), (unsigned long long)size, len - pos);
            }
            return 0;
        }
        pos += (size_t)size;
    }
    if (diag_buf) snprintf(diag_buf, diag_cap, "no_field3 len=%zu", len);
    return 0;
}

typedef struct {
    int armed;
    int accepted;
    int streaming;
    int samples;
    int confirmed;
    int bang_printed;
    int early_warned;
    uint64_t bang_version;
    uint64_t last_target_raw;
    uint64_t confirm_threshold;
} ConfirmationState;

static int parse_submessage_varints(const uint8_t *buf, size_t len, uint64_t *f1, uint64_t *f3, uint64_t *f4) {
    size_t pos = 0;
    while (pos < len) {
        uint64_t tag = 0;
        if (read_varint(buf, len, &pos, &tag) != 0) return -1;
        uint64_t field = tag >> 3;
        uint64_t wire = tag & 7;
        if (field == 0) return -1;
        if (wire == 0) {
            uint64_t v = 0;
            if (read_varint(buf, len, &pos, &v) != 0) return -1;
            if (field == 1 && f1) *f1 = v;
            else if (field == 3 && f3) *f3 = v;
            else if (field == 4 && f4) *f4 = v;
        } else if (wire == 2) {
            uint64_t sz = 0;
            if (read_varint(buf, len, &pos, &sz) != 0 || sz > len - pos) return -1;
            pos += (size_t)sz;
        } else if (wire == 1) {
            if (len - pos < 8) return -1;
            pos += 8;
        } else if (wire == 5) {
            if (len - pos < 4) return -1;
            pos += 4;
        } else {
            return -1;
        }
    }
    return 0;
}

static void observe_ps5_message(const uint8_t *data, size_t len, ConfirmationState *st) {
    if (len < 28 || (data[0] & 0x0F) != 0 || data[13] != 0 || data[14] != 1 || data[25] != 0) {
        return;
    }

    const uint8_t *pb = data + 26;
    size_t pb_len = len - 26;
    size_t pos = 0;

    uint64_t kind = 0;
    int has_kind = 0;
    const uint8_t *f3_ptr = NULL;
    size_t f3_len = 0;
    const uint8_t *f17_ptr = NULL;
    size_t f17_len = 0;

    while (pos < pb_len) {
        uint64_t tag = 0;
        if (read_varint(pb, pb_len, &pos, &tag) != 0) return;
        uint64_t field = tag >> 3;
        uint64_t wire = tag & 7;
        if (field == 0) return;
        if (wire == 0) {
            uint64_t v = 0;
            if (read_varint(pb, pb_len, &pos, &v) != 0) return;
            if (field == 1) { kind = v; has_kind = 1; }
        } else if (wire == 2) {
            uint64_t sz = 0;
            if (read_varint(pb, pb_len, &pos, &sz) != 0 || sz > pb_len - pos) return;
            if (field == 3) { f3_ptr = pb + pos; f3_len = (size_t)sz; }
            else if (field == 17) { f17_ptr = pb + pos; f17_len = (size_t)sz; }
            pos += (size_t)sz;
        } else if (wire == 1) {
            if (pb_len - pos < 8) return;
            pos += 8;
        } else if (wire == 5) {
            if (pb_len - pos < 4) return;
            pos += 4;
        } else {
            return;
        }
    }

    if (!has_kind) return;

    if (kind == 8) {
        st->armed = 0;
        st->accepted = 0;
        st->streaming = 0;
        st->samples = 0;
    } else if (kind == 1 && f3_ptr) {
        uint64_t ver = 20, key_acc = 0, ver_acc = 0;
        if (parse_submessage_varints(f3_ptr, f3_len, &ver, &key_acc, &ver_acc) == 0) {
            st->bang_version = ver;
            st->accepted = (st->armed && key_acc == 1 && ver_acc == 1) ? 1 : 0;
            st->streaming = 0;
            st->samples = 0;
            debug_log("PS5<-BANG ver=%llu key_acc=%llu ver_acc=%llu armed=%d accepted=%d",
                      (unsigned long long)ver, (unsigned long long)key_acc,
                      (unsigned long long)ver_acc, st->armed, st->accepted);
            if (st->accepted && !st->bang_printed) {
                st->bang_printed = 1;
                if (g_parent_pid < 1) {
                    printf("[响应] 收到 PS5 确认响应 (BANG v%llu · Key Accepted)\n", (unsigned long long)ver);
                    fflush(stdout);
                }
            }
        }
    } else if (kind == 13 && st->accepted) {
        st->streaming = 1;
        debug_log("PS5<-STREAMINFO accepted=1 streaming=1");
    } else if (kind == 16 && f17_ptr) {
        uint64_t raw_target = 0;
        if (parse_submessage_varints(f17_ptr, f17_len, &raw_target, NULL, NULL) == 0) {
            if (raw_target > 0) st->last_target_raw = raw_target;
            if (g_debug_mode && g_dbg_ps5_cq_logged < 16U) {
                g_dbg_ps5_cq_logged++;
                debug_log("PS5<-CONNECTIONQUALITY #%u target_raw=%llu samples=%d armed=%d accepted=%d streaming=%d",
                          g_dbg_ps5_cq_logged, (unsigned long long)raw_target, st->samples, st->armed, st->accepted, st->streaming);
            }
            if (!st->armed && !st->early_warned) {
                st->early_warned = 1;
                if (g_parent_pid < 1) {
                    printf("[警告] 检测到未经过码率改写的已有串流会话，请先断开 Portal 后重新连接。\n");
                    fflush(stdout);
                }
                emit_event("{\"type\":\"already_streaming\",\"source\":\"ps5_telemetry\"}");
            }
            if (st->accepted && st->streaming) {
                if (raw_target >= st->confirm_threshold) {
                    st->samples++;
                    if (st->samples >= 3) {
                        st->confirmed = 1;
                    }
                } else {
                    st->samples = 0;
                }
            }
        }
    }
}

static int install_sudoers_rule(const char *self_exe, const char *uid_arg) {
#ifdef __linux__
    (void)self_exe;
    (void)uid_arg;
    return 0;
#else
    if (geteuid() != 0 || !self_exe || self_exe[0] != '/') return 1;
    if (strncmp(self_exe, PRIVILEGED_ENGINE_PREFIX, strlen(PRIVILEGED_ENGINE_PREFIX)) != 0) return 1;
    if (strstr(self_exe, "..") != NULL) return 1;

    struct stat dir_st;
    if (lstat(SYS_SUPPORT_DIR, &dir_st) != 0 ||
        !S_ISDIR(dir_st.st_mode) ||
        dir_st.st_uid != 0 ||
        (dir_st.st_mode & (S_IWGRP | S_IWOTH)) != 0) {
        return 1;
    }

    struct stat exe_st;
    if (lstat(self_exe, &exe_st) != 0 ||
        !S_ISREG(exe_st.st_mode) ||
        exe_st.st_uid != 0 ||
        (exe_st.st_mode & (S_IWGRP | S_IWOTH)) != 0 ||
        (exe_st.st_mode & S_IXUSR) == 0) {
        return 1;
    }

    long caller_uid = -1;
    if (uid_arg && uid_arg[0]) {
        char *endp = NULL;
        long v = strtol(uid_arg, &endp, 10);
        if (endp != uid_arg && *endp == '\0' && v > 0 && v < 10000000L) {
            caller_uid = v;
        }
    }

    char escaped[2048];
    size_t j = 0;
    for (size_t i = 0; self_exe[i] != '\0' && j + 2 < sizeof(escaped); i++) {
        char c = self_exe[i];
        if (c == '\n' || c == '\r') return 1;
        if (c == ' ' || c == '\t' || c == '\\' || c == ',' || c == ':' || c == '=') {
            escaped[j++] = '\\';
        }
        escaped[j++] = c;
    }
    escaped[j] = '\0';

    mkdir("/etc/sudoers.d", 0755);
    const char *tmp_path = PORTAL_SUDOERS_TMP;
    unlink(tmp_path);
    int fd = open(tmp_path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0600);
    if (fd < 0) return 1;

    FILE *f = fdopen(fd, "w");
    if (!f) {
        close(fd);
        unlink(tmp_path);
        return 1;
    }
    fprintf(f, "%%admin ALL=(root) NOPASSWD: %s *\n", escaped);
    if (caller_uid > 0) {
        fprintf(f, "#%ld ALL=(root) NOPASSWD: %s *\n", caller_uid, escaped);
    }
    fclose(f);

    char *const visudo_argv[] = { "/usr/sbin/visudo", "-cf", (char *)tmp_path, NULL };
    if (run_argv_quiet("/usr/sbin/visudo", visudo_argv) != 0) {
        unlink(tmp_path);
        return 1;
    }
    chmod(tmp_path, 0440);
    chown(tmp_path, 0, 0);
    if (rename(tmp_path, PORTAL_SUDOERS_FILE) != 0) {
        unlink(tmp_path);
        return 1;
    }
    return 0;
#endif
}

static const char *platform_guard_status_str(void) {
#ifdef __linux__
    return linux_guard_status_str();
#else
    return "sysctl(macOS)";
#endif
}

static void emit_guard_notice_if_warn(void) {
    const char *guard_s = platform_guard_status_str();
    if (strncmp(guard_s, "WARN:guard_degraded", 19) == 0) {
        emit_event("{\"type\":\"notice\",\"code\":\"guard_degraded\"}");
    } else if (strncmp(guard_s, "WARN:", 5) == 0) {
        emit_event("{\"type\":\"notice\",\"code\":\"no_firewall_tool\"}");
    }
}

static void promote_weak_burst(int *burst_is_weak, double *burst_deadline,
                               BurstDiagStats *bstat, double now, const char *reason) {
#ifdef PORTAL_ROLE_BYPASS
    if (!burst_is_weak || !*burst_is_weak) return;
    *burst_is_weak = 0;
    if (*burst_deadline < now + 120.0) {
        *burst_deadline = now + 120.0;
    }
    if (bstat) {
        bstat->started_at = now;
        bstat->next_diag_at = now + 10.0;
        bstat->portal_arp_seen = 0;
        bstat->no_data_early_warned = 0;
    }
    emit_event("{\"type\":\"state\",\"state\":\"bursting\",\"seconds\":120}");
    debug_log("弱触发升级为正式 120s 协商窗口 (原因: %s)", reason ? reason : "unknown");
    emit_guard_notice_if_warn();
    if (g_parent_pid < 1) {
        printf("[握手] 正在协商码率，请在 Portal 点击连接 (120s)\n");
        fflush(stdout);
    }
#else
    (void)burst_is_weak;
    (void)burst_deadline;
    (void)bstat;
    (void)now;
    (void)reason;
#endif
}

static void note_burst_fwd_out(int *first_out_seen, BurstDiagStats *bstat,
                               int *burst_is_weak, double *burst_deadline,
                               double now, const char *promote_reason) {
    if (first_out_seen && !*first_out_seen) {
        *first_out_seen = 1;
    }
#ifdef PORTAL_ROLE_BYPASS
    promote_weak_burst(burst_is_weak, burst_deadline, bstat, now, promote_reason);
    if (bstat && bstat->no_data_early_warned) {
        bstat->no_data_early_warned = 0;
        emit_event("{\"type\":\"notice\",\"code\":\"clear_no_data\"}");
    }
#else
    (void)bstat;
    (void)burst_is_weak;
    (void)burst_deadline;
    (void)now;
    (void)promote_reason;
#endif
}

static void disable_kernel_ip_bypass(void) {
#ifdef __linux__
    if (g_mode_nat) {
        int reserved = linux_reserve_nat_ports(g_own_ip);
        if (reserved < 0) {
            emit_event("{\"type\":\"notice\",\"code\":\"compat_fallback_direct\"}");
            if (g_parent_pid < 1) {
                printf("[警告] 兼容模式端口池可用端口不足，已回退为直连模式。\n");
                fflush(stdout);
            }
            g_mode_nat = 0;
            g_mode_oneway = 1;
            configure_bpf_filter_ex(g_bpf_fd, g_ps5_ip, g_portal_ip, g_watch_mode, 1);
        } else {
            nat_table_reset(&g_nat_table);
            debug_log("兼容模式端口池已就绪: %d 对 TCP/UDP 端口 (%d-%d)",
                      reserved, NAT_PORT_BASE, NAT_PORT_BASE + NAT_PORT_COUNT - 1);
        }
    }
    linux_install_pair_forward_guard(g_iface, g_ps5_ip, g_portal_ip, g_own_ip, g_mode_nat);
#else
    int mib_redir[4] = { CTL_NET, PF_INET, IPPROTO_IP, IPCTL_SENDREDIRECTS };
    size_t len_redir = sizeof(g_orig_redirect);
    if (g_orig_redirect < 0 && sysctl(mib_redir, 4, &g_orig_redirect, &len_redir, NULL, 0) == 0) {
        if (g_orig_redirect != 0) {
            int zero = 0;
            sysctl(mib_redir, 4, NULL, NULL, &zero, sizeof(zero));
        } else {
            g_orig_redirect = -1;
        }
    }
    int mib_fwd[4] = { CTL_NET, PF_INET, IPPROTO_IP, IPCTL_FORWARDING };
    size_t len_fwd = sizeof(g_orig_forwarding);
    if (g_orig_forwarding < 0 && sysctl(mib_fwd, 4, &g_orig_forwarding, &len_fwd, NULL, 0) == 0) {
        if (g_orig_forwarding != 0) {
            int zero = 0;
            sysctl(mib_fwd, 4, NULL, NULL, &zero, sizeof(zero));
        } else {
            g_orig_forwarding = -1;
        }
    }
#endif
}

static void refresh_kernel_ip_bypass(void) {
#ifdef __linux__
    linux_remove_pair_forward_guard();
    if (g_mode_nat) {
        (void)linux_reserve_nat_ports(g_own_ip);
    }
    linux_install_pair_forward_guard(g_iface, g_ps5_ip, g_portal_ip, g_own_ip, g_mode_nat);
#endif
}

static void restore_arp_to_direct_ex(int force_arp, int sync_wait) {
    int do_arp = (g_bpf_fd >= 0 && g_has_ps5_mac && g_has_portal_mac &&
                  g_ps5_ip && g_portal_ip && (g_spoof_active || force_arp));
    int heal_ps5 = ((!g_mode_oneway && !g_mode_nat) || force_arp || g_direct_ps5_heal_needed) ? 1 : 0;

    if (do_arp) {
        send_arp_heal_portal(g_bpf_fd, heal_ps5, 1);
        if (g_has_collateral_peer) {
            send_arp_heal_peer_for_ps5(g_bpf_fd, g_collateral_peer_mac, g_collateral_peer_ip);
        }
    }

#ifdef __linux__
    linux_remove_pair_forward_guard();
    if (g_orig_redirect >= 0) {
        linux_write_int_sysctl("/proc/sys/net/ipv4/conf/all/send_redirects", g_orig_redirect);
        g_orig_redirect = -1;
    }
#else
    if (g_orig_redirect >= 0) {
        int mib[4] = { CTL_NET, PF_INET, IPPROTO_IP, IPCTL_SENDREDIRECTS };
        sysctl(mib, 4, NULL, NULL, &g_orig_redirect, sizeof(g_orig_redirect));
        g_orig_redirect = -1;
    }
    if (g_orig_forwarding >= 0) {
        int mib_fwd[4] = { CTL_NET, PF_INET, IPPROTO_IP, IPCTL_FORWARDING };
        sysctl(mib_fwd, 4, NULL, NULL, &g_orig_forwarding, sizeof(g_orig_forwarding));
        g_orig_forwarding = -1;
    }
#endif
    nat_table_reset(&g_nat_table);

    if (do_arp) {
        if (sync_wait) {
            /* 同步退出/恢复路径：总跨度 4 * 270ms = 1.08s > Linux/Android 1.0s ARP locktime */
            for (int i = 1; i < 5; i++) {
                usleep(270000);
                send_arp_heal_portal(g_bpf_fd, heal_ps5, 0);
                if (g_has_collateral_peer) {
                    send_arp_heal_peer_for_ps5(g_bpf_fd, g_collateral_peer_mac, g_collateral_peer_ip);
                }
            }
            g_has_collateral_peer = 0;
            g_direct_ps5_heal_needed = 0;
            debug_log("ARP 直连同步恢复完成 (5 轮 GARP+Reply, span=1.08s, heal_ps5=%d)", heal_ps5);
        } else {
            /* 常驻切回 WATCH_IDLE 路径：立即双发 GARP+Reply，不清空接收队列以免误丢在途包，后续由 WATCH_IDLE 异步补发跨越 1s locktime */
            usleep(25000);
            send_arp_heal_portal(g_bpf_fd, heal_ps5, 0);
            if (g_has_collateral_peer) {
                send_arp_heal_peer_for_ps5(g_bpf_fd, g_collateral_peer_mac, g_collateral_peer_ip);
            }
            debug_log("ARP 直连首阶段恢复已发送 (2 轮 GARP+Reply, 进入 WATCH_IDLE 异步补发)");
        }
    } else {
        g_direct_ps5_heal_needed = 0;
    }

    g_spoof_active = 0;
    unlink(STATE_FILE);
}

static void restore_arp_to_direct(int force_arp) {
    restore_arp_to_direct_ex(force_arp, 1);
}

static void forward_out_frame_ex(uint8_t *frame, size_t frame_len, int use_nat, double now, uint64_t *fwd_out,
                                 uint64_t *write_err_cnt, int *last_write_errno) {
    if (!g_has_ps5_mac || frame_len < sizeof(struct eth_header)) return;
    struct eth_header *eth = (struct eth_header *)frame;

    if (use_nat && g_own_ip != 0 && frame_len >= sizeof(struct eth_header) + sizeof(struct ip_header) &&
        ntohs(eth->ethertype) == 0x0800) {
        struct ip_header *ip = (struct ip_header *)(frame + sizeof(struct eth_header));
        size_t ip_hl = (size_t)(ip->ihl_ver & 0x0FU) * 4;
        size_t ip_tot = ntohs(ip->tot_len);
        if ((ip->ihl_ver >> 4) == 4 && ip_hl >= 20 && ip_tot >= ip_hl &&
            frame_len >= sizeof(struct eth_header) + ip_tot &&
            (ip->proto == IPPROTO_TCP || ip->proto == IPPROTO_UDP)) {
            uint16_t frag_raw = ntohs(ip->frag_off);
            int frag_off_nz = (frag_raw & 0x1FFFU) != 0;
            int more_frags = (frag_raw & 0x2000U) != 0;
            uint16_t sport_h = 0, dport_h = 0;
            int is_syn = 0;
            uint8_t tcp_flags = 0;
            uint32_t tcp_seq_net = 0;

            if (!frag_off_nz) {
                size_t min_l4 = (ip->proto == IPPROTO_TCP) ? 20U : 8U;
                if (ip_tot < ip_hl + min_l4) return;
                const uint8_t *l4 = (const uint8_t *)ip + ip_hl;
                sport_h = nat_read_be16(l4);
                dport_h = nat_read_be16(l4 + 2);
                if (ip->proto == IPPROTO_TCP) {
                    tcp_flags = l4[13];
                    is_syn = ((tcp_flags & 0x02U) != 0) && ((tcp_flags & 0x10U) == 0);
                    memcpy(&tcp_seq_net, l4 + 4, 4);
                }
            }

            /* 非 SYN TCP 若未命中活跃 NAT 槽直接二层透传，避免给旧会话误建新映射导致 PS5 挂死 */
            int allow_alloc = (ip->proto == IPPROTO_TCP && !frag_off_nz && !is_syn) ? 0 : 1;
            int flow_port = nat_alloc_or_lookup_outbound_ex(
                &g_nat_table, ip->proto, sport_h, dport_h,
                is_syn, tcp_seq_net, ip->id, frag_off_nz, more_frags,
                now, engine_is_nat_port_idx_reserved, allow_alloc
            );
            if (flow_port < 0) {
                if (!allow_alloc) {
                    goto l2_direct_forward;
                }
                static uint32_t dbg_nat_full_cnt = 0;
                if (g_debug_mode && dbg_nat_full_cnt < 8U) {
                    dbg_nat_full_cnt++;
                    debug_log("兼容模式 NAT 端口池分配失败，丢弃出站包 (proto=%u %u->%u)",
                              ip->proto, sport_h, dport_h);
                }
                return;
            }
            if (nat_rewrite_ipv4_frame(frame, sizeof(struct eth_header) + ip_tot,
                                       g_own_mac, g_ps5_mac, g_own_ip, g_ps5_ip,
                                       1, (uint16_t)flow_port, 0, 0) != 0) {
                return;
            }
            ssize_t nw_nat = platform_write_frame(g_bpf_fd, frame, sizeof(struct eth_header) + ip_tot);
            if (ip->proto == IPPROTO_TCP && !frag_off_nz && (tcp_flags & 0x05U) != 0) {
                nat_note_tcp_flags(&g_nat_table, 0, sport_h, dport_h, tcp_flags, now);
            }
            if (nw_nat > 0) {
                if (fwd_out) (*fwd_out)++;
            } else {
                if (write_err_cnt) (*write_err_cnt)++;
                if (last_write_errno) *last_write_errno = errno;
            }
            return;
        }
    }

l2_direct_forward:
    memcpy(eth->dst, g_ps5_mac, 6);
    memcpy(eth->src, g_own_mac, 6);
    ssize_t nw = platform_write_frame(g_bpf_fd, frame, frame_len);
    if (nw > 0) {
        if (fwd_out) (*fwd_out)++;
    } else {
        if (write_err_cnt) (*write_err_cnt)++;
        if (last_write_errno) *last_write_errno = errno;
    }
}

static void forward_out_frame(uint8_t *frame, size_t frame_len, double now, uint64_t *fwd_out,
                              uint64_t *write_err_cnt, int *last_write_errno) {
    forward_out_frame_ex(frame, frame_len, g_mode_nat && (!g_watch_mode || g_spoof_active),
                         now, fwd_out, write_err_cnt, last_write_errno);
}

static void flush_frag_slot_raw(FragReassemblySlot *slot, double now, uint64_t *fwd_out,
                                uint64_t *write_err_cnt, int *last_write_errno) {
    if (!slot || !slot->in_use) return;
    for (int i = 0; i < slot->frag_count; i++) {
        forward_out_frame(slot->frags[i].frame, slot->frags[i].frame_len, now, fwd_out, write_err_cnt, last_write_errno);
    }
    slot->in_use = 0;
}

static void expire_frag_slots(double now, uint64_t *fwd_out, uint64_t *write_err_cnt, int *last_write_errno) {
    for (int i = 0; i < FRAG_SLOTS; i++) {
        if (g_frag_slots[i].in_use && (now - g_frag_slots[i].created_at >= FRAG_TIMEOUT_SEC)) {
            flush_frag_slot_raw(&g_frag_slots[i], now, fwd_out, write_err_cnt, last_write_errno);
        }
    }
}

static void reset_frag_slots(void) {
    memset(g_frag_slots, 0, sizeof(g_frag_slots));
}

/* 处理分片 UDP 9296 LaunchSpec：集齐分片后在连续区改写并按原分片边界回填，失败则原样转发以免断流 */
static void handle_fragmented_udp_out(
    uint8_t *pkt, size_t frame_len, struct ip_header *ip, size_t ip_hl, size_t ip_tot,
    double now, const char *profile_num,
    uint8_t seen_seqs[MAX_SEEN_SEQS][8], int *unique_seqs,
    int *first_mutated_announced, double *first_mutated_at,
    ConfirmationState *conf, double *streaminfo_at,
    uint64_t *unmatched_9296_large_out, char *first_unmatched_diag, size_t diag_cap,
    uint64_t *fwd_out, uint64_t *write_err_cnt, int *last_write_errno
) {
    uint16_t frag_raw = ntohs(ip->frag_off);
    size_t frag_off_bytes = (size_t)(frag_raw & 0x1FFF) * 8;
    int more_frags = (frag_raw & 0x2000) ? 1 : 0;
    size_t payload_len = ip_tot - ip_hl;

    if (frame_len > FRAG_MAX_FRAME_LEN || frag_off_bytes + payload_len > FRAG_ASSEMBLE_CAP) {
        forward_out_frame(pkt, frame_len, now, fwd_out, write_err_cnt, last_write_errno);
        return;
    }

    FragReassemblySlot *slot = NULL;
    int free_idx = -1;
    int oldest_idx = 0;
    for (int i = 0; i < FRAG_SLOTS; i++) {
        if (g_frag_slots[i].in_use) {
            if (g_frag_slots[i].saddr == ip->saddr &&
                g_frag_slots[i].daddr == ip->daddr &&
                g_frag_slots[i].ip_id == ip->id &&
                g_frag_slots[i].proto == ip->proto) {
                slot = &g_frag_slots[i];
                break;
            }
            if (g_frag_slots[i].created_at < g_frag_slots[oldest_idx].created_at) {
                oldest_idx = i;
            }
        } else if (free_idx < 0) {
            free_idx = i;
        }
    }

    if (!slot) {
        int idx = (free_idx >= 0) ? free_idx : oldest_idx;
        if (g_frag_slots[idx].in_use) {
            flush_frag_slot_raw(&g_frag_slots[idx], now, fwd_out, write_err_cnt, last_write_errno);
        }
        slot = &g_frag_slots[idx];
        memset(slot, 0, sizeof(*slot));
        slot->in_use = 1;
        slot->saddr = ip->saddr;
        slot->daddr = ip->daddr;
        slot->ip_id = ip->id;
        slot->proto = ip->proto;
        slot->created_at = now;
    }

    if (slot->non_9296) {
        forward_out_frame(pkt, frame_len, now, fwd_out, write_err_cnt, last_write_errno);
        return;
    }

    if (frag_off_bytes == 0 && payload_len >= sizeof(struct udp_header)) {
        struct udp_header *uh = (struct udp_header *)((uint8_t *)ip + ip_hl);
        if (ntohs(uh->dest) == 9296) {
            slot->is_udp_9296 = 1;
        } else {
            slot->non_9296 = 1;
            flush_frag_slot_raw(slot, now, fwd_out, write_err_cnt, last_write_errno);
            forward_out_frame(pkt, frame_len, now, fwd_out, write_err_cnt, last_write_errno);
            return;
        }
    }

    if (slot->frag_count >= MAX_FRAGS_PER_PKT) {
        flush_frag_slot_raw(slot, now, fwd_out, write_err_cnt, last_write_errno);
        forward_out_frame(pkt, frame_len, now, fwd_out, write_err_cnt, last_write_errno);
        return;
    }

    int fi = slot->frag_count++;
    memcpy(slot->frags[fi].frame, pkt, frame_len);
    slot->frags[fi].frame_len = frame_len;
    slot->frags[fi].ip_hl = ip_hl;
    slot->frags[fi].frag_off_bytes = frag_off_bytes;
    slot->frags[fi].payload_len = payload_len;
    slot->frags[fi].more_frags = more_frags;
    debug_log("frag slot id=0x%04x idx=%d off=%zu plen=%zu MF=%d",
              ntohs(ip->id), fi, frag_off_bytes, payload_len, more_frags);

    if (!more_frags) {
        slot->has_last = 1;
        slot->expected_ip_payload_len = frag_off_bytes + payload_len;
    }

    if (!slot->has_last || !slot->is_udp_9296 || slot->expected_ip_payload_len < sizeof(struct udp_header)) {
        return;
    }

    /* 按偏移排序检查是否连续覆盖 [0, expected_ip_payload_len) */
    for (int a = 0; a < slot->frag_count - 1; a++) {
        for (int b = a + 1; b < slot->frag_count; b++) {
            if (slot->frags[b].frag_off_bytes < slot->frags[a].frag_off_bytes) {
                __typeof__(slot->frags[0]) tmp = slot->frags[a];
                slot->frags[a] = slot->frags[b];
                slot->frags[b] = tmp;
            }
        }
    }

    size_t cursor = 0;
    for (int i = 0; i < slot->frag_count; i++) {
        if (slot->frags[i].frag_off_bytes != cursor) return;
        cursor += slot->frags[i].payload_len;
    }
    if (cursor != slot->expected_ip_payload_len) return;

    uint8_t assembled[FRAG_ASSEMBLE_CAP];
    for (int i = 0; i < slot->frag_count; i++) {
        size_t off = slot->frags[i].frag_off_bytes;
        size_t plen = slot->frags[i].payload_len;
        memcpy(assembled + off,
               slot->frags[i].frame + sizeof(struct eth_header) + slot->frags[i].ip_hl,
               plen);
    }

    struct udp_header *udp = (struct udp_header *)assembled;
    size_t udp_len = ntohs(udp->len);
    if (udp_len >= sizeof(struct udp_header) && udp_len <= slot->expected_ip_payload_len) {
        uint8_t *payload = assembled + sizeof(struct udp_header);
        size_t udp_payload_len = udp_len - sizeof(struct udp_header);
        if (udp_payload_len >= 32) {
            char diag_buf[160] = "";
            if (g_debug_mode) {
                char hex_buf[128];
                debug_hex_prefix(payload, udp_payload_len, hex_buf, sizeof(hex_buf));
                debug_log("frag reassembled UDP/9296 id=0x%04x frags=%d payload_len=%zu hex=[%s]",
                          ntohs(slot->ip_id), slot->frag_count, udp_payload_len, hex_buf);
            }
            if (mutate_launchspec(payload, udp_payload_len, profile_num, udp_payload_len >= 1000 ? diag_buf : NULL, sizeof(diag_buf))) {
                udp->check = 0;
                udp->check = htons(udp_checksum_raw(slot->saddr, slot->daddr, assembled, udp_len));

                /* 原位回填每一片 UDP 数据并重算各自 IP 校验和 */
                for (int i = 0; i < slot->frag_count; i++) {
                    uint8_t *dst_frame = slot->frags[i].frame;
                    struct ip_header *fip = (struct ip_header *)(dst_frame + sizeof(struct eth_header));
                    memcpy(dst_frame + sizeof(struct eth_header) + slot->frags[i].ip_hl,
                           assembled + slot->frags[i].frag_off_bytes,
                           slot->frags[i].payload_len);
                    fip->check = 0;
                    fip->check = htons(calc_checksum(fip, slot->frags[i].ip_hl));
                }

                uint8_t seq_key[8];
                memcpy(seq_key, payload + 1, 4);
                memcpy(seq_key + 4, payload + 17, 4);
                int already_seen = 0;
                for (int s = 0; s < *unique_seqs && s < MAX_SEEN_SEQS; s++) {
                    if (memcmp(seen_seqs[s], seq_key, 8) == 0) {
                        already_seen = 1;
                        break;
                    }
                }
                if (!already_seen) {
                    if (*unique_seqs < MAX_SEEN_SEQS) {
                        memcpy(seen_seqs[*unique_seqs], seq_key, 8);
                    }
                    (*unique_seqs)++;
                    if (conf) {
                        conf->armed = 1;
                        conf->accepted = 0;
                        conf->streaming = 0;
                        conf->samples = 0;
                    }
                    if (streaminfo_at) *streaminfo_at = 0.0;
                }
                if (!(*first_mutated_announced)) {
                    *first_mutated_announced = 1;
                    *first_mutated_at = now;
                    debug_log("已重组分片并将 LaunchSpec 目标码率改为 %s Mbps", profile_num);
                    if (g_parent_pid < 1) {
                        printf("[注入] 已重组分片并将 LaunchSpec 目标码率改为 %s Mbps。\n", profile_num);
                        fflush(stdout);
                    }
                }
            } else if (udp_payload_len >= 1000) {
                (*unmatched_9296_large_out)++;
                if (first_unmatched_diag && !first_unmatched_diag[0] && diag_buf[0]) {
                    snprintf(first_unmatched_diag, diag_cap, "%s", diag_buf);
                }
                debug_log("frag UDP/9296 missed LaunchSpec: %s", diag_buf[0] ? diag_buf : "no_diag");
            }
        }
    }

    flush_frag_slot_raw(slot, now, fwd_out, write_err_cnt, last_write_errno);
}

static int is_pid_portal_engine(pid_t pid) {
#ifdef __linux__
    return linux_is_pid_portal_engine(pid);
#else
    if (pid <= 1) return 0;
    if (kill(pid, 0) != 0 && errno == ESRCH) return 0;
    char pid_path[PROC_PIDPATHINFO_MAXSIZE] = "";
    int path_len = proc_pidpath(pid, pid_path, sizeof(pid_path));
    if (path_len <= 0) return 0;
    const char *base = strrchr(pid_path, '/');
    return ((base && strcmp(base, "/portal_engine") == 0) || strcmp(pid_path, "portal_engine") == 0);
#endif
}

static void self_heal_stale_state_if_needed(void) {
    struct stat st;
    if (lstat(STATE_FILE, &st) != 0) return;

    long old_pid = 0;
    int pfd = open(PID_FILE, O_RDONLY | O_NOFOLLOW);
    if (pfd >= 0) {
        struct stat pst;
        if (fstat(pfd, &pst) == 0 && S_ISREG(pst.st_mode) && pst.st_uid == 0) {
            FILE *pf = fdopen(pfd, "r");
            if (pf) {
                if (fscanf(pf, "%ld", &old_pid) != 1) old_pid = 0;
                fclose(pf);
            } else {
                close(pfd);
            }
        } else {
            close(pfd);
        }
    }
    if (old_pid > 1 && is_pid_portal_engine((pid_t)old_pid)) {
        return;
    }

    char saved_iface[32];
    strncpy(saved_iface, g_iface, sizeof(saved_iface));
    int saved_oneway = g_mode_oneway;
    int saved_nat = g_mode_nat;
    uint8_t saved_own_mac[6], saved_ps5_mac[6], saved_portal_mac[6];
    memcpy(saved_own_mac, g_own_mac, 6);
    memcpy(saved_ps5_mac, g_ps5_mac, 6);
    memcpy(saved_portal_mac, g_portal_mac, 6);
    uint32_t saved_ps5_ip = g_ps5_ip, saved_portal_ip = g_portal_ip;
    int saved_has_ps5 = g_has_ps5_mac, saved_has_portal = g_has_portal_mac;

    if (load_restore_state() == 0) {
        debug_log("检测到上次异常退出残留状态文件，正在自动恢复网络");
        if (g_parent_pid < 1) {
            printf("[自愈] 检测到上次异常退出残留状态，正在自动恢复网络。\n");
            fflush(stdout);
        }
        int tmp_fd = open_bpf_device(g_iface, g_ps5_ip, g_portal_ip);
        g_bpf_fd = tmp_fd;
        restore_arp_to_direct(1);
        if (tmp_fd >= 0) {
#ifdef __linux__
            linux_close_packet_device(tmp_fd);
#else
            close(tmp_fd);
#endif
            g_bpf_fd = -1;
        }
    } else {
        unlink(STATE_FILE);
    }

    strncpy(g_iface, saved_iface, sizeof(g_iface));
    g_mode_oneway = saved_oneway;
    g_mode_nat = saved_nat;
    memcpy(g_own_mac, saved_own_mac, 6);
    memcpy(g_ps5_mac, saved_ps5_mac, 6);
    memcpy(g_portal_mac, saved_portal_mac, 6);
    g_ps5_ip = saved_ps5_ip;
    g_portal_ip = saved_portal_ip;
    g_has_ps5_mac = saved_has_ps5;
    g_has_portal_mac = saved_has_portal;
}

static void bind_probe_socket_iface(int fd, const char *iface) {
    if (fd < 0 || !iface || !iface[0]) return;
#ifdef __linux__
    (void)setsockopt(fd, SOL_SOCKET, SO_BINDTODEVICE, iface, (socklen_t)strlen(iface));
#elif defined(__APPLE__)
    unsigned int idx = if_nametoindex(iface);
    if (idx > 0) {
        (void)setsockopt(fd, IPPROTO_IP, IP_BOUND_IF, &idx, sizeof(idx));
    }
#endif
}

static void trim_ddp_value(const char *start, size_t len, char *out, size_t cap) {
    if (!out || cap == 0) return;
    out[0] = '\0';
    while (len > 0 && (*start == ' ' || *start == '\t' || *start == '\r' || *start == '\n')) {
        start++;
        len--;
    }
    while (len > 0 && (start[len - 1] == ' ' || start[len - 1] == '\t' ||
                       start[len - 1] == '\r' || start[len - 1] == '\n')) {
        len--;
    }
    if (len >= cap) len = cap - 1;
    memcpy(out, start, len);
    out[len] = '\0';
}

/* 只读单播 DDP 9302 验活（非 root 可跑）；开机态补测一次 TCP 9295 确认远程游玩服务监听 */
static int run_probe_ps5(const char *ip_str, const char *iface) {
    uint32_t target_ip = 0;
    char ip_esc[64] = "";
    json_escape_str(ip_str ? ip_str : "", ip_esc, sizeof(ip_esc));
    if (!ip_str || !is_valid_unicast_ipv4(ip_str, &target_ip)) {
        printf("{\"ip\":\"%s\",\"ddp_ok\":0,\"state\":\"invalid_ip\",\"tcp9295_ok\":-1,\"host_name\":\"\",\"host_type\":\"\",\"rtt_ms\":0.0}\n",
               ip_esc);
        fflush(stdout);
        return 1;
    }

    int ddp_ok = 0;
    int is_standby = 0;
    int tcp9295_ok = -1;
    double rtt_ms = 0.0;
    char host_name[128] = "";
    char host_type[64] = "";

    int ufd = socket(AF_INET, SOCK_DGRAM, 0);
    if (ufd >= 0) {
        int fl = fcntl(ufd, F_GETFL, 0);
        if (fl >= 0) (void)fcntl(ufd, F_SETFL, fl | O_NONBLOCK);
        bind_probe_socket_iface(ufd, iface);

        struct sockaddr_in dst;
        memset(&dst, 0, sizeof(dst));
        dst.sin_family = AF_INET;
        dst.sin_port = htons(9302);
        dst.sin_addr.s_addr = target_ip;

        static const char ddp_req[] = "SRCH * HTTP/1.1\ndevice-discovery-protocol-version:00030010\n";
        double t0 = monotonic_seconds();
        double deadline = t0 + 0.45;
        int retried = 0;
        (void)sendto(ufd, ddp_req, sizeof(ddp_req) - 1, 0, (struct sockaddr *)&dst, sizeof(dst));

        while (1) {
            double now = monotonic_seconds();
            if (now >= deadline) break;
            if (!retried && (now - t0) >= 0.15) {
                retried = 1;
                (void)sendto(ufd, ddp_req, sizeof(ddp_req) - 1, 0, (struct sockaddr *)&dst, sizeof(dst));
            }
            int wait_ms = (int)((deadline - now) * 1000.0);
            if (!retried && (now - t0) < 0.15) {
                int to_retry = (int)((0.15 - (now - t0)) * 1000.0);
                if (to_retry < wait_ms) wait_ms = to_retry;
            }
            if (wait_ms < 5) wait_ms = 5;
            if (wait_ms > 50) wait_ms = 50;

            struct pollfd pfd;
            pfd.fd = ufd;
            pfd.events = POLLIN;
            pfd.revents = 0;
            if (poll(&pfd, 1, wait_ms) <= 0 || !(pfd.revents & POLLIN)) continue;

            uint8_t buf[2048];
            struct sockaddr_in from;
            socklen_t from_len = sizeof(from);
            ssize_t nr = recvfrom(ufd, buf, sizeof(buf) - 1, 0, (struct sockaddr *)&from, &from_len);
            if (nr <= 0 || from.sin_addr.s_addr != target_ip) continue;

            buf[nr] = '\0';
            rtt_ms = (monotonic_seconds() - t0) * 1000.0;
            if (rtt_ms < 0.0) rtt_ms = 0.0;
            ddp_ok = 1;

            const char *p = (const char *)buf;
            const char *end = p + nr;
            int line_idx = 0;
            while (p < end) {
                const char *nl = memchr(p, '\n', (size_t)(end - p));
                size_t l_len = nl ? (size_t)(nl - p) : (size_t)(end - p);
                if (line_idx == 0) {
                    for (size_t i = 0; i + 3 <= l_len; i++) {
                        if (p[i] == '6' && p[i + 1] == '2' && p[i + 2] == '0') {
                            is_standby = 1;
                            break;
                        }
                    }
                } else {
                    if (ci_starts_with((const uint8_t *)p, l_len, "host-name:")) {
                        trim_ddp_value(p + 10, l_len - 10, host_name, sizeof(host_name));
                    } else if (ci_starts_with((const uint8_t *)p, l_len, "host-type:")) {
                        trim_ddp_value(p + 10, l_len - 10, host_type, sizeof(host_type));
                    }
                }
                line_idx++;
                if (!nl) break;
                p = nl + 1;
            }
            break;
        }
        close(ufd);
    }

    if (ddp_ok && !is_standby) {
        tcp9295_ok = 0;
        int tfd = socket(AF_INET, SOCK_STREAM, 0);
        if (tfd >= 0) {
            int fl = fcntl(tfd, F_GETFL, 0);
            if (fl >= 0) (void)fcntl(tfd, F_SETFL, fl | O_NONBLOCK);
            bind_probe_socket_iface(tfd, iface);

            struct sockaddr_in tdst;
            memset(&tdst, 0, sizeof(tdst));
            tdst.sin_family = AF_INET;
            tdst.sin_port = htons(9295);
            tdst.sin_addr.s_addr = target_ip;

            int rc = connect(tfd, (struct sockaddr *)&tdst, sizeof(tdst));
            if (rc == 0) {
                tcp9295_ok = 1;
            } else if (errno == EINPROGRESS) {
                struct pollfd tpfd;
                tpfd.fd = tfd;
                tpfd.events = POLLOUT;
                tpfd.revents = 0;
                if (poll(&tpfd, 1, 300) > 0 && (tpfd.revents & (POLLOUT | POLLERR | POLLHUP))) {
                    int so_err = 0;
                    socklen_t err_len = sizeof(so_err);
                    if (getsockopt(tfd, SOL_SOCKET, SO_ERROR, &so_err, &err_len) == 0 && so_err == 0) {
                        tcp9295_ok = 1;
                    }
                }
            }
            close(tfd);
        }
    }

    char name_esc[256] = "";
    char type_esc[128] = "";
    json_escape_str(host_name, name_esc, sizeof(name_esc));
    json_escape_str(host_type, type_esc, sizeof(type_esc));
    const char *state_str = ddp_ok ? (is_standby ? "standby" : "awake") : "unreachable";
    printf("{\"ip\":\"%s\",\"ddp_ok\":%d,\"state\":\"%s\",\"tcp9295_ok\":%d,\"host_name\":\"%s\",\"host_type\":\"%s\",\"rtt_ms\":%.1f}\n",
           ip_esc, ddp_ok, state_str, tcp9295_ok, name_esc, type_esc, rtt_ms);
    fflush(stdout);
    return 0;
}

#if defined(__linux__) && defined(PORTAL_ENABLE_NFQUEUE)
static int run_l3_nfqueue_mode(const char *profile_num) {
    int nfq_fd = linux_nfq_open(LINUX_NFQ_QUEUE_NUM);
    if (nfq_fd < 0) {
        debug_log("L3 NFQUEUE 队列打开失败 (errno=%d: %s)", errno, strerror(errno));
        return -1;
    }
    if (linux_install_nfqueue_rules(g_portal_ip, g_ps5_ip, LINUX_NFQ_QUEUE_NUM) != 0) {
        debug_log("L3 NFQUEUE mangle 规则挂载失败");
        close(nfq_fd);
        return -1;
    }

    g_mode_l3 = 1;
    char ps5_s[16], portal_s[16];
    format_ip_str(g_ps5_ip, ps5_s);
    format_ip_str(g_portal_ip, portal_s);
    debug_log("已启动 L3 NFQUEUE 模式: Portal(%s) -> PS5(%s), queue=%u, bitrate=%s Mbps",
              portal_s, ps5_s, (unsigned)LINUX_NFQ_QUEUE_NUM, profile_num);

    emit_event("{\"type\":\"state\",\"state\":\"watching\",\"result\":\"l3_nfqueue\"}");
    fflush(stdout);

    LinuxNfqDdpRelay ddp;
    if (linux_nfq_ddp_init(&ddp) == 0) {
        debug_log("L3 DDP 发现代发已就绪 (UDP/9302)");
    } else {
        debug_log("L3 DDP 发现代发未启用 (UDP/9302, errno=%d)，继续运行 NFQUEUE", errno);
    }

    int streaming_active = 0;
    int ct_sampled = 0;
    int ct_has_pkts = 0;
    uint64_t ct_prev_pkts = 0;
    long ct_prev_ttl = -1;
    double last_pkt_at = 0.0;
    double next_ct_check_at = 0.0;
    double l3_session_start = 0.0;
    double l3_next_miss_emit = 0.0;
    uint64_t l3_udp9296_cnt = 0;
    uint64_t l3_udp9296_large_cnt = 0;
    uint8_t seen_seqs[32][8];
    int unique_seqs = 0;
    uint8_t rx_buf[65536];

    while (g_running) {
        if (g_parent_pid > 1 && kill(g_parent_pid, 0) != 0 && errno == ESRCH) {
            char pmsg[96];
            snprintf(pmsg, sizeof(pmsg), "主进程 (PID %d) 已退出，正在退出引擎", (int)g_parent_pid);
            router_daemon_append_log(pmsg);
            g_running = 0;
            break;
        }

#ifdef PORTAL_ROLE_GATEWAY
        if (g_refresh_guard_pending) {
            g_refresh_guard_pending = 0;
            if (linux_install_nfqueue_rules(g_portal_ip, g_ps5_ip, LINUX_NFQ_QUEUE_NUM) == 0) {
                router_daemon_append_log("[护栏] 检测到系统防火墙重载，已自动补全三层转发规则");
                router_daemon_write_status();
            } else {
                router_daemon_append_log("[警告] 防火墙重载后重装防旁路规则失败");
                emit_event("{\"type\":\"notice\",\"code\":\"no_firewall_tool\"}");
            }
        }
#endif

        double now_s = monotonic_seconds();
        if (streaming_active && last_pkt_at > 0.0 && (now_s - last_pkt_at) >= 6.0) {
            if (now_s >= next_ct_check_at) {
                next_ct_check_at = now_s + 3.0;
                uint64_t cur_pkts = 0;
                int has_pkts = 0;
                long cur_ttl = -1;
                int ct_alive = linux_nfq_conntrack_udp9296_active(g_portal_ip, g_ps5_ip,
                                                                    &cur_pkts, &has_pkts, &cur_ttl);
                int ended = 0;
                if (ct_alive == 0) {
                    ended = 1;
                } else if (ct_alive < 0) {
                    if ((now_s - last_pkt_at) >= 15.0) ended = 1;
                } else if (!ct_sampled) {
                    ct_sampled = 1;
                    ct_has_pkts = has_pkts;
                    ct_prev_pkts = cur_pkts;
                    ct_prev_ttl = cur_ttl;
                } else if (has_pkts && ct_has_pkts) {
                    if (cur_pkts == ct_prev_pkts) {
                        ended = 1;
                    } else {
                        ct_prev_pkts = cur_pkts;
                        ct_prev_ttl = cur_ttl;
                    }
                } else if (cur_ttl >= 0 && ct_prev_ttl >= 0) {
                    if (cur_ttl < ct_prev_ttl) {
                        ended = 1;
                    } else {
                        ct_prev_ttl = cur_ttl;
                    }
                } else if ((now_s - last_pkt_at) >= 15.0) {
                    ended = 1;
                }
                if (ended) {
                    DiagFunnelSnap fs;
                    memset(&fs, 0, sizeof(fs));
                    fs.phase = "stream_end";
                    fs.result = "l3_ended";
                    fs.mode = "l3";
                    fs.elapsed = (l3_session_start > 0.0) ? (now_s - l3_session_start) : 0.0;
                    fs.ps5_alive = 1;
                    fs.udp9296_override = l3_udp9296_cnt;
                    fs.udp9296_large_override = l3_udp9296_large_cnt;
                    fs.launchspec_patched = (uint64_t)unique_seqs;
                    emit_diag_funnel(&fs);

                    streaming_active = 0;
                    ct_sampled = 0;
                    ct_has_pkts = 0;
                    ct_prev_pkts = 0;
                    ct_prev_ttl = -1;
                    unique_seqs = 0;
                    l3_udp9296_cnt = 0;
                    l3_udp9296_large_cnt = 0;
                    l3_session_start = 0.0;
                    l3_next_miss_emit = 0.0;
                    next_ct_check_at = 0.0;
                    emit_event("{\"type\":\"state\",\"state\":\"watching\",\"result\":\"stream_ended\"}");
                    fflush(stdout);
                }
            }
        }

        struct pollfd pfds[3];
        nfds_t nfds = 0;
        pfds[nfds].fd = nfq_fd;
        pfds[nfds].events = POLLIN;
        pfds[nfds].revents = 0;
        nfds++;
        int ddp_rx_idx = -1, ddp_tx_idx = -1;
        if (ddp.rx_fd >= 0) {
            ddp_rx_idx = (int)nfds;
            pfds[nfds].fd = ddp.rx_fd;
            pfds[nfds].events = POLLIN;
            pfds[nfds].revents = 0;
            nfds++;
        }
        if (ddp.tx_fd >= 0) {
            ddp_tx_idx = (int)nfds;
            pfds[nfds].fd = ddp.tx_fd;
            pfds[nfds].events = POLLIN;
            pfds[nfds].revents = 0;
            nfds++;
        }
        int pr = poll(pfds, nfds, 250);
        if (pr <= 0) {
            continue;
        }
        double poll_now = monotonic_seconds();
        if (ddp_rx_idx >= 0 && (pfds[ddp_rx_idx].revents & POLLIN)) {
            char kind[16] = "";
            uint16_t sp = 0;
            int fwd = linux_nfq_ddp_on_portal_rx(&ddp, g_portal_ip, g_ps5_ip, poll_now,
                                                 kind, sizeof(kind), &sp);
            if (fwd > 0 && (poll_now - ddp.last_log_tx_at) >= 3.0) {
                ddp.last_log_tx_at = poll_now;
                debug_log("L3 DDP 代发 %s (%s:%u -> %s:9302, %d 包)", kind, portal_s, (unsigned)sp, ps5_s, fwd);
            }
        }
        if (ddp_tx_idx >= 0 && (pfds[ddp_tx_idx].revents & POLLIN)) {
            char st_line[96] = "";
            uint16_t dp = 0;
            int raw_err = 0;
            int rel = linux_nfq_ddp_on_ps5_rx(&ddp, g_portal_ip, g_ps5_ip, poll_now,
                                              st_line, sizeof(st_line), &dp, &raw_err);
            if (rel > 0 && (poll_now - ddp.last_log_rx_at) >= 3.0) {
                ddp.last_log_rx_at = poll_now;
                debug_log("L3 DDP 回送 %s:9302 -> %s:%u (%s)", ps5_s, portal_s, (unsigned)dp, st_line);
            } else if (rel == 0 && raw_err != 0 && (poll_now - ddp.last_log_err_at) >= 3.0) {
                ddp.last_log_err_at = poll_now;
                debug_log("L3 DDP 原始回包发送失败 (errno=%d: %s)", raw_err, strerror(raw_err));
            }
        }
        if (!(pfds[0].revents & POLLIN)) {
            continue;
        }

        ssize_t rlen = recv(nfq_fd, rx_buf, sizeof(rx_buf), 0);
        if (rlen <= 0) {
            if (errno == ENOBUFS) {
                debug_log("L3 NFQUEUE 接收缓冲溢出 (ENOBUFS)，继续监听");
            }
            continue;
        }

        uint32_t offset = 0;
        uint32_t total = (uint32_t)rlen;
        while (offset + sizeof(struct nlmsghdr) <= total) {
            const struct nlmsghdr *nlh = (const struct nlmsghdr *)(rx_buf + offset);
            if (nlh->nlmsg_len < sizeof(struct nlmsghdr) || offset + nlh->nlmsg_len > total) {
                break;
            }

            uint32_t pkt_id = 0;
            uint8_t *pkt_data = NULL;
            size_t pkt_len = 0;
            if (linux_nfq_parse_packet(nlh, &pkt_id, &pkt_data, &pkt_len) == 0) {
                int modified = 0;
                if (pkt_len >= sizeof(struct ip_header) && (pkt_data[0] >> 4) == 4) {
                    struct ip_header *ip = (struct ip_header *)pkt_data;
                    size_t ip_hl = (size_t)(ip->ihl_ver & 0x0F) * 4U;
                    size_t ip_tot = (size_t)ntohs(ip->tot_len);
                    if (ip_hl >= sizeof(struct ip_header) && ip_tot <= pkt_len &&
                        ip->proto == IPPROTO_UDP && (ntohs(ip->frag_off) & 0x3FFF) == 0 &&
                        ip_tot >= ip_hl + sizeof(struct udp_header)) {
                        struct udp_header *udp = (struct udp_header *)(pkt_data + ip_hl);
                        size_t udp_len = (size_t)ntohs(udp->len);
                        if (udp_len >= sizeof(struct udp_header) && ip_hl + udp_len <= ip_tot) {
                            last_pkt_at = monotonic_seconds();
                            next_ct_check_at = 0.0;
                            ct_sampled = 0;
                            ct_has_pkts = 0;
                            ct_prev_pkts = 0;
                            ct_prev_ttl = -1;
                            uint8_t *payload = (uint8_t *)udp + sizeof(struct udp_header);
                            size_t payload_len = udp_len - sizeof(struct udp_header);
                            l3_udp9296_cnt++;
                            if (payload_len >= 1000) l3_udp9296_large_cnt++;
                            char diag_buf[192] = "";
                            if (mutate_launchspec(payload, payload_len, profile_num,
                                                  (payload_len >= 1000) ? diag_buf : NULL, sizeof(diag_buf))) {
                                udp->check = 0;
                                udp->check = htons(udp_checksum(ip, udp, udp_len));
                                ip->check = 0;
                                ip->check = htons(calc_checksum(ip, ip_hl));
                                modified = 1;

                                int already_seen = 0;
                                if (payload_len >= 21) {
                                    uint8_t seq_key[8];
                                    memcpy(seq_key, payload + 1, 4);
                                    memcpy(seq_key + 4, payload + 17, 4);
                                    for (int s = 0; s < unique_seqs; s++) {
                                        if (memcmp(seen_seqs[s], seq_key, 8) == 0) {
                                            already_seen = 1;
                                            break;
                                        }
                                    }
                                    if (!already_seen && unique_seqs < 32) {
                                        memcpy(seen_seqs[unique_seqs], seq_key, 8);
                                        unique_seqs++;
                                    }
                                }
                                if (!already_seen) {
                                    emit_event("{\"type\":\"stream_enhanced\",\"bitrate\":\"%s\"}", profile_num);
                                    debug_log("L3 NFQUEUE 已改写 LaunchSpec 目标码率为 %s Mbps (%s)", profile_num, diag_buf);
                                }
                                double now_mut = monotonic_seconds();
                                if (!streaming_active || (!already_seen && (now_mut - l3_session_start) >= 10.0)) {
                                    streaming_active = 1;
                                    l3_session_start = now_mut;
                                    DiagFunnelSnap fs;
                                    memset(&fs, 0, sizeof(fs));
                                    fs.phase = "l3_active";
                                    fs.result = "streaming";
                                    fs.mode = "l3";
                                    fs.ps5_alive = 1;
                                    fs.udp9296_override = l3_udp9296_cnt;
                                    fs.udp9296_large_override = l3_udp9296_large_cnt;
                                    fs.launchspec_patched = (uint64_t)unique_seqs;
                                    emit_diag_funnel(&fs);
                                    emit_event("{\"type\":\"state\",\"state\":\"streaming\",\"bitrate\":\"%s\",\"mode\":\"l3\"}", profile_num);
                                    fflush(stdout);
                                }
                            } else if (!streaming_active && payload_len >= 1000 && diag_buf[0]) {
                                double now_p = monotonic_seconds();
                                if (now_p >= l3_next_miss_emit) {
                                    l3_next_miss_emit = now_p + 5.0;
                                    DiagFunnelSnap fs;
                                    memset(&fs, 0, sizeof(fs));
                                    fs.phase = "l3_miss";
                                    fs.result = "unmatched";
                                    fs.mode = "l3";
                                    fs.ps5_alive = 1;
                                    fs.udp9296_override = l3_udp9296_cnt;
                                    fs.udp9296_large_override = l3_udp9296_large_cnt;
                                    fs.launchspec_patched = (uint64_t)unique_seqs;
                                    fs.launchspec_miss = diag_buf;
                                    emit_diag_funnel(&fs);
                                }
                                debug_log("L3 UDP/9296 未命中 LaunchSpec (plen=%zu, %s)", payload_len, diag_buf);
                            }
                        }
                    }
                }

                (void)linux_nfq_send_verdict(nfq_fd, LINUX_NFQ_QUEUE_NUM, pkt_id, NF_ACCEPT,
                                             modified ? pkt_data : NULL,
                                             modified ? pkt_len : 0);
            }

            uint32_t step = linux_nfq_align(nlh->nlmsg_len);
            if (step == 0 || offset + step > total) break;
            offset += step;
        }
    }

    linux_nfq_ddp_close(&ddp);
    linux_remove_nfqueue_rules();
    close(nfq_fd);
    g_mode_l3 = 0;
    restore_network_state(0);
    return 0;
}
#endif

int main(int argc, char *argv[]) {
    setvbuf(stdout, NULL, _IOLBF, 0);

    char ps5_ip_str[64] = "";
    char portal_ip_str[64] = "";
    char probe_ps5_ip[64] = "";
    char probe_ps5_iface[32] = "";
    char ps5_mac_arg[32] = "";
    char portal_mac_arg[32] = "";
#ifdef PORTAL_ROLE_GATEWAY
    char ps5_mac_hint_arg[32] = "";
    char portal_mac_hint_arg[32] = "";
#endif
    char bitrate_arg[32] = "100M";
    const char *sudoers_uid_arg = NULL;
    int restore_only = 0;
    int check_privilege = 0;
    int stop_existing = 0;
    int do_install_sudoers = 0;
    int clamshell_cmd = -1;

    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "--interface") == 0 && i + 1 < argc) {
            strncpy(g_iface, argv[++i], sizeof(g_iface) - 1);
            g_iface[sizeof(g_iface) - 1] = '\0';
        } else if (strcmp(argv[i], "--ps5") == 0 && i + 1 < argc) {
            strncpy(ps5_ip_str, argv[++i], sizeof(ps5_ip_str) - 1);
            ps5_ip_str[sizeof(ps5_ip_str) - 1] = '\0';
        } else if (strcmp(argv[i], "--portal") == 0 && i + 1 < argc) {
            strncpy(portal_ip_str, argv[++i], sizeof(portal_ip_str) - 1);
            portal_ip_str[sizeof(portal_ip_str) - 1] = '\0';
        } else if (strcmp(argv[i], "--ps5-mac") == 0 && i + 1 < argc) {
            strncpy(ps5_mac_arg, argv[++i], sizeof(ps5_mac_arg) - 1);
            ps5_mac_arg[sizeof(ps5_mac_arg) - 1] = '\0';
        } else if (strcmp(argv[i], "--portal-mac") == 0 && i + 1 < argc) {
            strncpy(portal_mac_arg, argv[++i], sizeof(portal_mac_arg) - 1);
            portal_mac_arg[sizeof(portal_mac_arg) - 1] = '\0';
#ifdef PORTAL_ROLE_GATEWAY
        } else if (strcmp(argv[i], "--ps5-mac-hint") == 0 && i + 1 < argc) {
            strncpy(ps5_mac_hint_arg, argv[++i], sizeof(ps5_mac_hint_arg) - 1);
            ps5_mac_hint_arg[sizeof(ps5_mac_hint_arg) - 1] = '\0';
        } else if (strcmp(argv[i], "--portal-mac-hint") == 0 && i + 1 < argc) {
            strncpy(portal_mac_hint_arg, argv[++i], sizeof(portal_mac_hint_arg) - 1);
            portal_mac_hint_arg[sizeof(portal_mac_hint_arg) - 1] = '\0';
        } else if (strcmp(argv[i], "--learn-cmd") == 0 && i + 1 < argc) {
            const char *lcmd = argv[++i];
            if (lcmd[0] == '/' && strlen(lcmd) < sizeof(g_learn_cmd)) {
                snprintf(g_learn_cmd, sizeof(g_learn_cmd), "%s", lcmd);
            }
        } else if (strcmp(argv[i], "--status-file") == 0 && i + 1 < argc) {
            snprintf(g_status_file, sizeof(g_status_file), "%s", argv[++i]);
        } else if (strcmp(argv[i], "--log-file") == 0 && i + 1 < argc) {
            snprintf(g_log_file, sizeof(g_log_file), "%s", argv[++i]);
#endif
        } else if (strcmp(argv[i], "--bitrate") == 0 && i + 1 < argc) {
            strncpy(bitrate_arg, argv[++i], sizeof(bitrate_arg) - 1);
            bitrate_arg[sizeof(bitrate_arg) - 1] = '\0';
        } else if (strcmp(argv[i], "--mode") == 0 && i + 1 < argc) {
            const char *m = argv[++i];
            if (strcmp(m, "compat") == 0 || strcmp(m, "nat") == 0) {
                g_mode_nat = 1;
                g_mode_oneway = 0;
            } else if (strcmp(m, "twoway") == 0) {
                g_mode_nat = 0;
                g_mode_oneway = 0;
            } else {
                g_mode_nat = 0;
                g_mode_oneway = 1;
            }
        } else if (strcmp(argv[i], "--watch") == 0) {
            g_watch_mode = 1;
            if (!g_mode_nat) {
                g_mode_oneway = 1;
            }
        } else if (strcmp(argv[i], "--debug") == 0) {
            g_debug_mode = 1;
        } else if (strcmp(argv[i], "--no-stream-track") == 0) {
            g_no_stream_track = 1;
        } else if (strcmp(argv[i], "--parent-pid") == 0 && i + 1 < argc) {
            long p = strtol(argv[++i], NULL, 10);
            if (p >= 1) g_parent_pid = (pid_t)p;
        } else if (strcmp(argv[i], "--restore") == 0) {
            restore_only = 1;
        } else if (strcmp(argv[i], "--check-privilege") == 0) {
            check_privilege = 1;
        } else if (strcmp(argv[i], "--stop") == 0) {
            stop_existing = 1;
        } else if (strcmp(argv[i], "--install-sudoers") == 0) {
            do_install_sudoers = 1;
            if (i + 1 < argc && argv[i + 1][0] != '-') {
                sudoers_uid_arg = argv[++i];
            }
        } else if (strcmp(argv[i], "--clamshell-keepawake") == 0 && i + 1 < argc) {
            const char *mode = argv[++i];
            if (strcmp(mode, "on") == 0) clamshell_cmd = 1;
            else if (strcmp(mode, "off") == 0) clamshell_cmd = 0;
        } else if (strcmp(argv[i], "--probe-ps5") == 0 && i + 1 < argc) {
            snprintf(probe_ps5_ip, sizeof(probe_ps5_ip), "%s", argv[++i]);
            if (i + 1 < argc && argv[i + 1][0] != '-') {
                snprintf(probe_ps5_iface, sizeof(probe_ps5_iface), "%s", argv[++i]);
            }
        }
    }

    if (do_install_sudoers) {
        return install_sudoers_rule(argv[0], sudoers_uid_arg);
    }

    if (check_privilege) {
        if (geteuid() == 0) {
            printf("OK\n");
            return 0;
        }
        return 1;
    }

    if (clamshell_cmd >= 0) {
        if (geteuid() != 0) {
            printf("[错误] 需要管理员权限 (UID=0) 才能修改系统休眠设置。\n");
            fflush(stdout);
            return 1;
        }
        return set_clamshell_keepawake(clamshell_cmd) == 0 ? 0 : 1;
    }

    if (probe_ps5_ip[0]) {
        return run_probe_ps5(probe_ps5_ip, probe_ps5_iface[0] ? probe_ps5_iface : g_iface);
    }

    if (stop_existing) {
        if (geteuid() != 0) return 1;
        long pid = 0;
        int pfd = open(PID_FILE, O_RDONLY | O_NOFOLLOW);
        if (pfd >= 0) {
            struct stat pst;
            if (fstat(pfd, &pst) == 0 && S_ISREG(pst.st_mode) && pst.st_uid == 0) {
                FILE *f = fdopen(pfd, "r");
                if (f) {
                    if (fscanf(f, "%ld", &pid) != 1 || pid <= 1) {
                        pid = 0;
                    }
                    fclose(f);
                } else {
                    close(pfd);
                }
            } else {
                close(pfd);
            }
        }
        if (pid > 1) {
            if (is_pid_portal_engine((pid_t)pid) && kill((pid_t)pid, SIGINT) == 0) {
                /* 等待引擎完成 ARP 恢复包发送并退出，避免中途打断 usleep */
                int exited = 0;
                for (int w = 0; w < 96; w++) {
                    if (kill((pid_t)pid, 0) != 0 && errno == ESRCH) {
                        exited = 1;
                        break;
                    }
                    usleep(25000);
                }
                if (!exited) {
                    kill((pid_t)pid, SIGTERM);
                    for (int w = 0; w < 12; w++) {
                        if (kill((pid_t)pid, 0) != 0 && errno == ESRCH) {
                            exited = 1;
                            break;
                        }
                        usleep(25000);
                    }
                }
                if (exited) {
                    unlink(PID_FILE);
                }
            } else {
                unlink(PID_FILE);
            }
        } else {
            unlink(PID_FILE);
        }
        restore_clamshell_keepawake_if_marked();
        return 0;
    }

    if (geteuid() != 0) {
        printf("[错误] 需要 root / NET_RAW+NET_ADMIN 权限才能创建二层原始套接字。\n");
        fflush(stdout);
        return 1;
    }

    if (ps5_ip_str[0] && !is_valid_unicast_ipv4(ps5_ip_str, &g_ps5_ip)) {
        printf("[错误] 无效的 PS5 IPv4 地址: %s\n", ps5_ip_str);
        fflush(stdout);
        char emsg[128];
        snprintf(emsg, sizeof(emsg), "无效的 PS5 IPv4 地址: %s", ps5_ip_str);
        router_daemon_report_error(emsg);
        return 1;
    }
    if (portal_ip_str[0] && !is_valid_unicast_ipv4(portal_ip_str, &g_portal_ip)) {
        printf("[错误] 无效的 PS Portal IPv4 地址: %s\n", portal_ip_str);
        fflush(stdout);
        char emsg[128];
        snprintf(emsg, sizeof(emsg), "无效的 PS Portal IPv4 地址: %s", portal_ip_str);
        router_daemon_report_error(emsg);
        return 1;
    }
    if (ps5_mac_arg[0] && parse_mac_str(ps5_mac_arg, g_ps5_mac) == 0) {
        g_has_ps5_mac = 1;
        g_bound_ps5_mac = 1;
#ifdef PORTAL_ROLE_GATEWAY
    } else if (ps5_mac_hint_arg[0] && parse_mac_str(ps5_mac_hint_arg, g_ps5_mac) == 0) {
        g_has_ps5_mac = 1;
        if (g_ps5_ip) {
            router_daemon_set_hint_baseline("ps5", g_ps5_ip, g_ps5_mac);
        }
#endif
    }
    if (portal_mac_arg[0] && parse_mac_str(portal_mac_arg, g_portal_mac) == 0) {
        g_has_portal_mac = 1;
        g_bound_portal_mac = 1;
#ifdef PORTAL_ROLE_GATEWAY
    } else if (portal_mac_hint_arg[0] && parse_mac_str(portal_mac_hint_arg, g_portal_mac) == 0) {
        g_has_portal_mac = 1;
        if (g_portal_ip) {
            router_daemon_set_hint_baseline("portal", g_portal_ip, g_portal_mac);
        }
#endif
    }

    if (restore_only) {
        if (load_restore_state() != 0) {
            if (!is_safe_interface_name(g_iface) || if_nametoindex(g_iface) == 0) {
                printf("[错误] 无效或不可用的网卡名称。\n");
                fflush(stdout);
                return 1;
            }
            uint8_t dummy_mac[6];
            uint32_t dummy_ip = 0;
            get_interface_mac_and_ip(g_iface, g_own_mac, &dummy_ip, NULL);
            if (ps5_ip_str[0] && resolve_mac_via_arp(ps5_ip_str, g_iface, dummy_mac, 1) == 0) {
                memcpy(g_ps5_mac, dummy_mac, 6);
                g_has_ps5_mac = 1;
            }
            if (portal_ip_str[0] && resolve_mac_via_arp(portal_ip_str, g_iface, dummy_mac, 1) == 0) {
                memcpy(g_portal_mac, dummy_mac, 6);
                g_has_portal_mac = 1;
            }
        }
        g_bpf_fd = open_bpf_device(g_iface, g_ps5_ip, g_portal_ip);
#if defined(__linux__) && defined(PORTAL_ENABLE_NFQUEUE)
        linux_remove_nfqueue_rules();
#endif
        restore_network_state(1);
        printf(PORTAL_LOG_TAG " 网络直连已恢复。\n");
        fflush(stdout);
        return 0;
    }

    self_heal_stale_state_if_needed();

    if (!is_safe_interface_name(g_iface) || if_nametoindex(g_iface) == 0) {
        printf("[错误] 无效或不可用的网卡名称。\n");
        fflush(stdout);
        char emsg[128];
        snprintf(emsg, sizeof(emsg), "无效或不可用的网卡名称: %s", g_iface);
        router_daemon_report_error(emsg);
        return 1;
    }
    if (!g_ps5_ip || !g_portal_ip || g_ps5_ip == g_portal_ip) {
        printf("[错误] 请提供两个不同的有效局域网单播 IPv4 地址。\n");
        fflush(stdout);
        router_daemon_report_error("请提供两个不同的有效局域网 IPv4 地址");
        return 1;
    }

    const char *profile_num = "100";
    const char *hex_bytes = "03501b0005";
    uint64_t confirm_target = 80000000ULL;
    if (strncmp(bitrate_arg, "65", 2) == 0) {
        profile_num = "65";
        hex_bytes = "04";
        confirm_target = 50000000ULL;
    } else if (strncmp(bitrate_arg, "200", 3) == 0) {
        profile_num = "200";
        hex_bytes = "00501b0005";
        confirm_target = 160000000ULL;
    }
    router_daemon_set_profile(profile_num);

    signal(SIGINT, on_signal);
    signal(SIGTERM, on_signal);
    signal(SIGHUP, on_signal);
#ifdef PORTAL_ROLE_GATEWAY
    /* 路由器防火墙重载/热插拔通过 SIGUSR1 触发护栏热刷新；SIGHUP 严格保留为优雅退出信号 */
    signal(SIGUSR1, on_sigusr1);
#endif
    router_daemon_set_state("starting", "正在初始化引擎");

    FILE *pf = fopen_write_nofollow(PID_FILE, 0644);
    if (pf) {
        fprintf(pf, "%d\n", getpid());
        fclose(pf);
    }

    if (get_interface_mac_and_ip(g_iface, g_own_mac, &g_own_ip, &g_own_netmask) != 0 || g_own_ip == 0) {
        printf("[错误] 无法获取网卡 %s 的本地 MAC / IPv4 地址。\n", g_iface);
        fflush(stdout);
        char emsg[128];
        snprintf(emsg, sizeof(emsg), "无法获取网卡 %s 的 IPv4 地址", g_iface);
        router_daemon_report_error(emsg);
        unlink(PID_FILE);
        return 1;
    }
#ifdef __linux__
    (void)linux_lookup_default_gateway(g_iface, &g_gateway_ip);
#endif

    char ps5_route_iface[64] = "";
    char portal_route_iface[64] = "";
    int ps5_has_gw = 0, portal_has_gw = 0;
    int ps5_route_err = check_route_for_ip("PS5", ps5_ip_str, g_ps5_ip, g_iface, ps5_route_iface, sizeof(ps5_route_iface), &ps5_has_gw);
    int portal_route_err = check_route_for_ip("PS Portal", portal_ip_str, g_portal_ip, g_iface, portal_route_iface, sizeof(portal_route_iface), &portal_has_gw);
    if (g_watch_mode && (ps5_route_err != 0 || portal_route_err != 0)) {
#if defined(__linux__) && defined(PORTAL_ENABLE_NFQUEUE)
        int ip_fwd = -1;
        (void)linux_read_int_sysctl("/proc/sys/net/ipv4/ip_forward", &ip_fwd);
        int same_upstream_gw = (ps5_route_err != 0 && portal_route_err != 0 &&
                                ps5_has_gw && portal_has_gw &&
                                ps5_route_iface[0] &&
                                strcmp(ps5_route_iface, portal_route_iface) == 0);
        if (ip_fwd == 1 && !same_upstream_gw) {
            if (run_l3_nfqueue_mode(profile_num) == 0) {
                return 0;
            }
        } else {
            debug_log("跳过 L3 NFQUEUE 自动接管 (ip_forward=%d, same_upstream_gw=%d, ps5_if=%s, portal_if=%s)",
                      ip_fwd, same_upstream_gw, ps5_route_iface, portal_route_iface);
        }
#endif
        emit_event("{\"type\":\"state\",\"state\":\"out_of_lan\",\"reason\":\"route_mismatch\"}");
        fflush(stdout);
        unlink(PID_FILE);
        return 2;
    }

    if (!g_watch_mode) {
        ping_hosts_parallel(ps5_ip_str, portal_ip_str);
    }
    /* 自动模式也先无声读取系统现有 ARP 缓存，减少启动后首轮探测延迟 */
    if (!g_has_ps5_mac && ps5_ip_str[0] && resolve_mac_via_arp(ps5_ip_str, g_iface, g_ps5_mac, 0) == 0) {
        g_has_ps5_mac = 1;
        char mac_s[18];
        format_mac_str(g_ps5_mac, mac_s);
        emit_event("{\"type\":\"peer_mac\",\"role\":\"ps5\",\"mac\":\"%s\"}", mac_s);
    }
    if (!g_has_portal_mac && portal_ip_str[0] && resolve_mac_via_arp(portal_ip_str, g_iface, g_portal_mac, 0) == 0) {
        g_has_portal_mac = 1;
        char mac_s[18];
        format_mac_str(g_portal_mac, mac_s);
        emit_event("{\"type\":\"peer_mac\",\"role\":\"portal\",\"mac\":\"%s\"}", mac_s);
    }

    char own_ip_buf[16], own_mac_buf[18], ps5_mac_buf[18], portal_mac_buf[18];
    format_ip_str(g_own_ip, own_ip_buf);
    format_mac_str(g_own_mac, own_mac_buf);
    if (g_has_ps5_mac) format_mac_str(g_ps5_mac, ps5_mac_buf);
    if (g_has_portal_mac) format_mac_str(g_portal_mac, portal_mac_buf);

    const char *mode_desc = g_watch_mode
        ? (g_mode_nat ? "兼容模式常驻监听 (watch/compat)" : "直连模式常驻监听 (watch/direct)")
        : (g_mode_nat ? "兼容模式手动增强 (compat)" : (g_mode_oneway ? "直连模式手动增强 (direct)" : "双向确认验证 (twoway)"));
    if (g_parent_pid < 1) {
        printf("[诊断] 网卡 %s (%s | MAC %s) | 模式: %s\n",
               g_iface, own_ip_buf, own_mac_buf, mode_desc);
        printf("[诊断] PS5 (%s): %s | Portal (%s): %s\n",
               ps5_ip_str[0] ? ps5_ip_str : "未配置",
               g_has_ps5_mac ? ps5_mac_buf : "待 ARP 获取",
               portal_ip_str[0] ? portal_ip_str : "未配置",
               g_has_portal_mac ? portal_mac_buf : "待 ARP 获取");
    }
    if (validate_distinct_macs() != 0) {
        emit_event("{\"type\":\"error\",\"code\":\"mac_conflict\"}");
        if (g_parent_pid < 1) {
            printf("[错误] 检测到设备 MAC 冲突，已中止转发。\n");
        }
        fflush(stdout);
        unlink(PID_FILE);
        return 1;
    }
    if (!g_watch_mode && (!g_has_ps5_mac || !g_has_portal_mac)) {
        printf("[诊断] 尚有设备 MAC 未获取（可能处于待机），将持续发送 ARP 探测并在双方均就绪后启用%s。\n",
               g_mode_nat ? "兼容模式转发" : (g_mode_oneway ? "直连模式引导" : "双向中继"));
    }
    fflush(stdout);

    g_bpf_fd = open_bpf_device(g_iface, g_ps5_ip, g_portal_ip);
    if (g_bpf_fd < 0) {
        emit_event("{\"type\":\"error\",\"code\":\"perm_denied\"}");
        if (g_parent_pid < 1) {
            printf("[错误] 无法打开二层抓包设备（请确认容器已授予 NET_RAW 与 NET_ADMIN 权限）。\n");
        }
        fflush(stdout);
        unlink(PID_FILE);
        return 1;
    }

    g_engine_t0 = monotonic_seconds();
    char own_mask_buf[16];
    format_ip_str(g_own_netmask, own_mask_buf);
    if (!g_watch_mode) {
        disable_kernel_ip_bypass();
    }
#ifdef __linux__
    int if_mtu = linux_get_if_mtu();
#else
    int if_mtu = 1500;
#endif
    debug_log("引擎初始化完成: iface=%s mtu=%d ip=%s mask=%s watch=%d mode=%s bitrate=%s bpf_fd=%d route_ps5=%s(gw=%d) route_portal=%s(gw=%d) guard=%s",
              g_iface, if_mtu, own_ip_buf, own_mask_buf, g_watch_mode,
              g_mode_nat ? "compat" : (g_mode_oneway ? "direct" : "twoway"),
              profile_num, g_bpf_fd,
              ps5_route_iface[0] ? ps5_route_iface : "?", ps5_has_gw,
              portal_route_iface[0] ? portal_route_iface : "?", portal_has_gw,
              platform_guard_status_str());

    uint8_t *bpf_buffer = malloc(BPF_BUF_LEN);
    if (!bpf_buffer) {
        restore_network_state(0);
        printf("[错误] 内存分配失败。\n");
        return 1;
    }

    enum WatchPhase {
        WATCH_IDLE = 0,
        WATCH_PREFLIGHT = 1,
        WATCH_ACTIVE_BURST = 2,
        WATCH_STREAMING = 3
    };

    enum WatchPhase watch_phase = g_watch_mode ? WATCH_IDLE : WATCH_ACTIVE_BURST;
    double start_ts = monotonic_seconds();
    double ready_at = start_ts + 1.5;
    double end_ts = start_ts + 121.5;
    double next_arp = 0.0;
    double next_nat_gc_at = start_ts + 1.0;
    double preflight_started_at = 0.0;
    double preflight_deadline = 0.0;
    double preflight_next_probe = 0.0;
    double burst_deadline = 0.0;
    double next_funnel_at = start_ts + 2.0;
    double stream_started_at = 0.0;
    double last_stream_udp9296_at = 0.0;
    double stream_ctrl_fin_at = 0.0;
    double next_stream_diag_at = 0.0;
    double watch_cooldown_until = 0.0;
    double post_handoff_until = 0.0;
#ifdef PORTAL_ROLE_BYPASS
    double last_portal_seen_at = -1000.0;
    double last_mac_mismatch_at = -1000.0;
#else
    double ps5_mac_seen_at = -1000.0;
    double portal_mac_seen_at = -1000.0;
    double next_own_ip_check_at = start_ts + 30.0;
#endif
    double last_parent_check_at = start_ts;
    double idle_next_heal_at = 0.0;
    double last_stale_heal_at = -1000.0;
    double last_stale_in_heal_at = -1000.0;
    double last_direct_ps5_heal_at = -1000.0;
    double last_collateral_heal_at = -1000.0;
    double last_roam_spoof_at = -1000.0;
    int idle_heal_remaining = 0;
    int direct_in_warned = 0;
    int ps5_liveness_ok = 0;
    int preflight_is_explicit = 0;
    int burst_is_weak = 0;
    int stream_silence_probe_stage = 0;
    int vlan_hint_logged = 0;
    int firmware_layout_mismatch = 0;
    int firmware_event_emitted = 0;
    uint32_t arp_tick_count = 0;

    double first_mutated_at = 0.0;
    double streaminfo_at = 0.0;
    int ready_announced = 0;
    int first_mutated_announced = 0;
    int first_out_seen = 0;
    int first_in_seen = 0;
    int spoof_started_announced = 0;
    int early_direct_handoff = 0;
    int handoff_draining = 0;
    double handoff_deadline = 0.0;
    double handoff_max_deadline = 0.0;
    double handoff_last_pkt_at = 0.0;
    double handoff_next_heal_at = 0.0;
    int mac_conflict_aborted = 0;
    int frag_info_announced = 0;
    int ps5_mac_logged = g_has_ps5_mac;
    int portal_mac_logged = g_has_portal_mac;
    int cooldown_notify_pending = 0;

    uint64_t fwd_in = 0;
    uint64_t fwd_out = 0;
    uint64_t stream_pkts_out = 0;
    uint64_t stream_pkts_in = 0;
    uint64_t pkt_sock_drops = 0;
    uint64_t write_err_cnt = 0;
    uint64_t unmatched_9296_large_out = 0;
    uint64_t debug_udp9296_out_cnt = 0;
    uint64_t debug_arp_seen_cnt = 0;
    uint64_t idle_rescued_cnt = 0;
    uint64_t collateral_ps5_total = 0;
    uint32_t dbg_idle_tcp_ignored = 0;
    uint32_t dbg_idle_ipv6_logged = 0;
    char first_unmatched_diag[160] = "";
    int last_write_errno = 0;
    uint8_t seen_seqs[MAX_SEEN_SEQS][8];
    int unique_seqs = 0;

    BurstDiagStats bstat;
    memset(&bstat, 0, sizeof(bstat));
    bstat.started_at = start_ts;
    bstat.next_diag_at = start_ts + 10.0;
    WtrpPendingFlow wtrp;
    memset(&wtrp, 0, sizeof(wtrp));

    static const uint8_t BROADCAST_MAC[6] = { 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF };
    static const uint8_t ZERO_MAC[6] = { 0, 0, 0, 0, 0, 0 };

    ConfirmationState conf;
    memset(&conf, 0, sizeof(conf));
    conf.confirm_threshold = confirm_target;
    nat_table_reset(&g_nat_table);

    if (g_watch_mode) {
        emit_event("{\"type\":\"state\",\"state\":\"watching\"}");
        if (g_parent_pid < 1) {
            printf("[待命] 等待 PS Portal 连接 PS5\n");
            fflush(stdout);
        }
    }

    while (g_running) {
        double now = monotonic_seconds();

#ifdef PORTAL_ROLE_GATEWAY
        router_daemon_learn_flush(now);
        if (g_refresh_guard_pending) {
            g_refresh_guard_pending = 0;
#ifdef __linux__
            if (g_spoof_active) {
                int rrc = linux_refresh_guard_if_installed(g_iface, g_ps5_ip, g_portal_ip, g_own_ip, g_mode_nat);
                if (rrc > 0) {
                    router_daemon_append_log("[护栏] 检测到系统防火墙重载，已自动补全防旁路规则");
                    router_daemon_write_status();
                } else if (rrc < 0) {
                    router_daemon_append_log("[警告] 防火墙重载后重装防旁路规则失败");
                    router_daemon_write_status();
                }
            }
#endif
        }
        if (now >= next_own_ip_check_at) {
            next_own_ip_check_at = now + 30.0;
            uint8_t chk_mac[6];
            uint32_t chk_ip = 0, chk_mask = 0;
            if (get_interface_mac_and_ip(g_iface, chk_mac, &chk_ip, &chk_mask) == 0 &&
                chk_ip != 0 &&
                (chk_ip != g_own_ip || chk_mask != g_own_netmask || memcmp(chk_mac, g_own_mac, 6) != 0)) {
                char old_s[16], new_s[16], msg[160];
                format_ip_str(g_own_ip, old_s);
                format_ip_str(chk_ip, new_s);
                memcpy(g_own_mac, chk_mac, 6);
                g_own_ip = chk_ip;
                g_own_netmask = chk_mask;
#ifdef __linux__
                (void)linux_lookup_default_gateway(g_iface, &g_gateway_ip);
#endif
                configure_bpf_filter_ex(g_bpf_fd, g_ps5_ip, g_portal_ip, g_watch_mode, 1);
                if (g_spoof_active) {
                    refresh_kernel_ip_bypass();
                    save_restore_state();
                }
                snprintf(msg, sizeof(msg), "[网络] 检测到网桥 %s IP 变更: %s -> %s，已自动刷新监听", g_iface, old_s, new_s);
                router_daemon_append_log(msg);
                router_daemon_write_status();
            }
        }
#endif

        if (g_parent_pid >= 1 && (now - last_parent_check_at >= 2.0)) {
            last_parent_check_at = now;
            if (getppid() != g_parent_pid && (g_parent_pid == 1 || (kill(g_parent_pid, 0) != 0 && errno == ESRCH))) {
                debug_log("主进程 (PID %d) 已退出，正在退出引擎", (int)g_parent_pid);
                break;
            }
        }

        expire_frag_slots(now, &fwd_out, &write_err_cnt, &last_write_errno);
        if (g_mode_nat && now >= next_nat_gc_at) {
            nat_table_expire(&g_nat_table, now);
            next_nat_gc_at = now + 1.0;
        }

        if (!g_watch_mode) {
            if (!g_mode_nat) {
                if (handoff_draining) {
                    if (now >= handoff_next_heal_at) {
                        if (g_has_ps5_mac && g_has_portal_mac && g_ps5_ip && g_portal_ip) {
                            send_arp_heal_portal(g_bpf_fd, (!g_mode_oneway || g_direct_ps5_heal_needed) ? 1 : 0, 0);
                            if (g_has_collateral_peer) {
                                send_arp_heal_peer_for_ps5(g_bpf_fd, g_collateral_peer_mac, g_collateral_peer_ip);
                            }
                        }
                        handoff_next_heal_at = now + 0.25;
                    }
                    int drain_quiet = (handoff_last_pkt_at <= 0.0) || ((now - handoff_last_pkt_at) >= 0.25);
                    if ((now >= handoff_deadline && drain_quiet) || now >= handoff_max_deadline) {
                        g_spoof_active = 0;
                        g_has_collateral_peer = 0;
                        g_direct_ps5_heal_needed = 0;
                        break;
                    }
                } else {
                    if (now >= end_ts) break;
                    if (g_mode_oneway && first_mutated_announced && first_mutated_at > 0.0 && (now - first_mutated_at >= 3.0)) {
                        handoff_draining = 1;
                        int heal_ps5 = g_direct_ps5_heal_needed ? 1 : 0;
                        if (g_has_ps5_mac && g_has_portal_mac && g_ps5_ip && g_portal_ip) {
                            send_arp_heal_portal(g_bpf_fd, heal_ps5, 1);
                            if (g_has_collateral_peer) {
                                send_arp_heal_peer_for_ps5(g_bpf_fd, g_collateral_peer_mac, g_collateral_peer_ip);
                            }
                        }
                        handoff_next_heal_at = now + 0.25;
                        handoff_deadline = now + 1.05;
                        handoff_max_deadline = now + (g_mode_oneway ? 1.80 : 3.00);
                        handoff_last_pkt_at = now;
                        debug_log("直连模式启动非阻塞 ARP 切回窗口 (1.05s, heal_ps5=%d)", heal_ps5);
                    } else if (!g_mode_oneway && conf.accepted && conf.streaming && streaminfo_at > 0.0 && (now - streaminfo_at >= 5.0)) {
                        early_direct_handoff = 1;
                        handoff_draining = 1;
                        if (g_has_ps5_mac && g_has_portal_mac && g_ps5_ip && g_portal_ip) {
                            send_arp_heal_portal(g_bpf_fd, 1, 1);
                            if (g_has_collateral_peer) {
                                send_arp_heal_peer_for_ps5(g_bpf_fd, g_collateral_peer_mac, g_collateral_peer_ip);
                            }
                        }
                        handoff_next_heal_at = now + 0.25;
                        handoff_deadline = now + 1.05;
                        handoff_max_deadline = now + (g_mode_oneway ? 1.80 : 3.00);
                        handoff_last_pkt_at = now;
                        debug_log("双向模式提前交还直连，启动非阻塞 ARP 切回窗口 (1.05s, heal_ps5=1)");
                    }
                }
            } else {
                if (!first_mutated_announced && now >= end_ts) break;
                if (first_mutated_announced && first_mutated_at > 0.0 && (now - first_mutated_at >= 6.0) &&
                    last_stream_udp9296_at > 0.0 && (now - last_stream_udp9296_at >= 4.0)) {
                    break;
                }
            }
        } else {
            if (watch_phase == WATCH_IDLE) {
                if (idle_heal_remaining > 0 && now >= idle_next_heal_at) {
                    if (g_has_ps5_mac && g_has_portal_mac && g_ps5_ip && g_portal_ip) {
                        send_arp_heal_portal(g_bpf_fd, g_direct_ps5_heal_needed, 0);
                        if (g_has_collateral_peer) {
                            send_arp_heal_peer_for_ps5(g_bpf_fd, g_collateral_peer_mac, g_collateral_peer_ip);
                        }
                        debug_log("WATCH_IDLE 异步补发 ARP 直连恢复 (剩余 %d 轮, heal_ps5=%d)", idle_heal_remaining - 1, g_direct_ps5_heal_needed);
                    }
                    idle_heal_remaining--;
                    if (idle_heal_remaining == 0) {
                        g_has_collateral_peer = 0;
                        g_direct_ps5_heal_needed = 0;
                    }
                    idle_next_heal_at = now + 0.35;
                }
                if (cooldown_notify_pending && now >= watch_cooldown_until) {
                    cooldown_notify_pending = 0;
                    emit_event("{\"type\":\"cooldown_ended\"}");
                    if (g_parent_pid < 1) {
                        printf("[待命] 冷却结束，等待 PS Portal 连接 PS5\n");
                        fflush(stdout);
                    }
                }
            } else if (watch_phase == WATCH_PREFLIGHT) {
                if (ps5_liveness_ok && g_has_ps5_mac && g_has_portal_mac) {
                    watch_phase = WATCH_ACTIVE_BURST;
                    idle_heal_remaining = 0;
#ifdef PORTAL_ROLE_BYPASS
                    burst_is_weak = preflight_is_explicit ? 0 : 1;
#else
                    burst_is_weak = 0;
#endif
                    burst_deadline = now + (burst_is_weak ? 30.0 : 120.0);
                    next_funnel_at = now + 2.0;
                    arp_tick_count = 0;
                    debug_arp_seen_cnt = 0;
                    first_mutated_announced = 0;
                    first_mutated_at = 0.0;
                    first_out_seen = 0;
                    first_in_seen = 0;
                    spoof_started_announced = 0;
                    unique_seqs = 0;
                    frag_info_announced = 0;
                    unmatched_9296_large_out = 0;
                    debug_udp9296_out_cnt = 0;
                    firmware_layout_mismatch = 0;
                    firmware_event_emitted = 0;
                    first_unmatched_diag[0] = '\0';
                    cooldown_notify_pending = 0;
                    stream_started_at = 0.0;
                    last_stream_udp9296_at = 0.0;
                    stream_ctrl_fin_at = 0.0;
                    stream_silence_probe_stage = 0;
                    stream_pkts_out = 0;
                    stream_pkts_in = 0;
                    g_dbg_ps5_cq_logged = 0;
                    g_direct_ps5_heal_needed = 0;
                    last_direct_ps5_heal_at = -1000.0;
                    direct_in_warned = 0;
                    memset(&conf, 0, sizeof(conf));
                    conf.confirm_threshold = confirm_target;
                    reset_burst_diag_stats(&bstat, now);
                    memset(&wtrp, 0, sizeof(wtrp));
                    reset_frag_slots();

                    /* 先就绪内核防旁路规则与兼容模式端口池，再向 Portal 发送单播 GARP+Reply 引导流量 */
                    disable_kernel_ip_bypass();
                    if (validate_distinct_macs() == 0 && g_ps5_ip && g_portal_ip) {
                        g_spoof_active = 1;
                        spoof_started_announced = 1;
                        save_restore_state();
                        send_arp_spoof_portal(g_bpf_fd, 1);
                        arp_tick_count = 1;
                        next_arp = now + 0.30;
                    } else {
                        next_arp = 0.0;
                    }

                    if (burst_is_weak) {
                        emit_event("{\"type\":\"state\",\"state\":\"bursting\",\"seconds\":30,\"weak\":1}");
                        debug_log("WATCH_PREFLIGHT -> WATCH_ACTIVE_BURST (weak=1 win=30s mode=%s ps5_alive=1 ps5_mac=1 portal_mac=1 guard=%s)",
                                  g_mode_nat ? "compat" : "direct", platform_guard_status_str());
                    } else {
                        emit_event("{\"type\":\"state\",\"state\":\"bursting\",\"seconds\":120}");
                        debug_log("WATCH_PREFLIGHT -> WATCH_ACTIVE_BURST (mode=%s ps5_alive=1 ps5_mac=1 portal_mac=1 guard=%s)",
                                  g_mode_nat ? "compat" : "direct", platform_guard_status_str());
                        emit_guard_notice_if_warn();
                        if (g_parent_pid < 1) {
                            printf("[握手] 正在协商码率，请在 Portal 点击连接 (120s)\n");
                            fflush(stdout);
                        }
                    }
                } else if (now >= preflight_deadline) {
                    double elapsed_win = now - preflight_started_at;
                    watch_phase = WATCH_IDLE;
                    if (!preflight_is_explicit) {
                        debug_log("弱触发 WATCH_PREFLIGHT 静默期结束(%.1fs): ps5_alive=%d -> 无提示退回 WATCH_IDLE",
                                  elapsed_win, ps5_liveness_ok);
                        emit_event("{\"type\":\"state\",\"state\":\"watching\",\"result\":\"weak_idle\"}");
                    } else {
                        watch_cooldown_until = now + 3.0;
                        debug_log("WATCH_PREFLIGHT 超时(%.1fs): ps5_alive=%d has_ps5_mac=%d has_portal_mac=%d -> 退回 WATCH_IDLE(3s冷却)",
                                  elapsed_win, ps5_liveness_ok, g_has_ps5_mac, g_has_portal_mac);
                        {
                            DiagFunnelSnap fs;
                            memset(&fs, 0, sizeof(fs));
                            fs.phase = "preflight_timeout";
                            fs.result = "preflight_timeout";
                            fs.mode = g_mode_nat ? "compat" : (g_mode_oneway ? "direct" : "twoway");
                            fs.elapsed = elapsed_win;
                            fs.ps5_alive = ps5_liveness_ok;
                            fs.has_ps5_mac = g_has_ps5_mac;
                            fs.has_portal_mac = g_has_portal_mac;
                            fs.write_err = write_err_cnt;
                            fs.last_errno = last_write_errno;
                            emit_diag_funnel(&fs);
                        }
                        emit_event("{\"type\":\"state\",\"state\":\"watching\",\"result\":\"preflight_timeout\"}");
                        if (g_parent_pid < 1) {
                            printf("[自动] PS5 未响应在线探测，返回待命\n");
                            fflush(stdout);
                        }
                    }
                } else if (now >= preflight_next_probe && g_ps5_ip) {
                    const uint8_t *dst_mac = g_has_ps5_mac ? g_ps5_mac : BROADCAST_MAC;
                    send_arp_raw(g_bpf_fd, dst_mac, g_own_mac, 1, g_own_mac, g_own_ip, ZERO_MAC, g_ps5_ip);
                    if (!g_has_portal_mac && g_portal_ip) {
                        send_arp_raw(g_bpf_fd, BROADCAST_MAC, g_own_mac, 1, g_own_mac, g_own_ip, ZERO_MAC, g_portal_ip);
                    }
                    debug_log("WATCH_PREFLIGHT 探测发送: ps5_alive=%d ps5_mac=%d portal_mac=%d",
                              ps5_liveness_ok, g_has_ps5_mac, g_has_portal_mac);
                    double probe_interval = (now - preflight_started_at < 2.0) ? 0.25 : 1.0;
                    preflight_next_probe = now + probe_interval;
                }
            } else if (watch_phase == WATCH_ACTIVE_BURST) {
                if (!burst_is_weak && now >= next_funnel_at) {
                    next_funnel_at = now + 2.0;
                    DiagFunnelSnap fs;
                    memset(&fs, 0, sizeof(fs));
                    fs.phase = "burst_progress";
                    fs.result = "running";
                    fs.mode = g_mode_nat ? "compat" : (g_mode_oneway ? "direct" : "twoway");
                    fs.weak = 0;
                    fs.elapsed = now - bstat.started_at;
                    fs.ps5_alive = ps5_liveness_ok;
                    fs.has_ps5_mac = g_has_ps5_mac;
                    fs.has_portal_mac = g_has_portal_mac;
                    fs.bstat = &bstat;
                    fs.launchspec_patched = (uint64_t)unique_seqs;
                    fs.launchspec_miss = first_unmatched_diag;
                    fs.stream_pkts_out = stream_pkts_out;
                    fs.stream_pkts_in = stream_pkts_in;
                    fs.write_err = write_err_cnt;
                    fs.last_errno = last_write_errno;
                    emit_diag_funnel(&fs);
                }
#ifdef PORTAL_ROLE_BYPASS
                if (!burst_is_weak && !first_mutated_announced && !firmware_layout_mismatch) {
                    if (bstat.fwd_out == 0 && spoof_started_announced &&
                        (bstat.portal_arp_seen || bstat.bcast_ddp_cnt > 0) &&
                        !bstat.no_data_early_warned &&
                        (now - bstat.started_at) >= 10.0) {
                        bstat.no_data_early_warned = 1;
                        debug_log("握手 10s 内捕获到 Portal ARP 活动但转发计数仍为 0 (guard=%s)",
                                  platform_guard_status_str());
                        emit_event("{\"type\":\"notice\",\"code\":\"no_data_early\"}");
                    }
                    if (g_mode_oneway && !g_mode_nat && !bstat.udp_offload_early_warned &&
                        bstat.tcp9295_cnt >= 6 && bstat.udp9296_mid_cnt >= 2 &&
                        bstat.udp9296_large_cnt == 0 && bstat.last_udp9296_at > 0.0 &&
                        (now - bstat.last_udp9296_at) >= 5.0) {
                        bstat.udp_offload_early_warned = 1;
                        debug_log("握手期检测到 UDP/9296 初始包后静默 %.1fs 而 TCP/9295 活跃 (%llu 包)，疑似路由器硬件加速/流卸载",
                                  now - bstat.last_udp9296_at,
                                  (unsigned long long)bstat.tcp9295_cnt);
                        emit_event("{\"type\":\"notice\",\"code\":\"udp_offload_early\"}");
                    }
                }
#endif
                if (g_mode_nat && wtrp.active && (now - wtrp.req_at >= 4.0)) {
                    send_compat_wtrp_fast_403(g_bpf_fd, &wtrp);
                    nat_note_tcp_flags(&g_nat_table, 1, 9295, wtrp.nat_sport, 0x04U, now);
                    debug_log("wtrp/sess/init 超过 4.0s 未收到 PS5 响应，已代发 403 (80108b1a) 引导 Portal 回退至 rp/sess/init (sport=%u nat=%u)",
                              wtrp.portal_sport, wtrp.nat_sport);
                    memset(&wtrp, 0, sizeof(wtrp));
                }
                int burst_done = 0;
                const char *burst_res = "timeout";
                if (first_mutated_announced && first_mutated_at > 0.0 && (now - first_mutated_at >= 2.2)) {
                    if (g_no_stream_track && !g_mode_nat) {
                        /* 关闭串流状态追踪：握手完成后立即释放 ARP 与护栏，恢复完全双向直连以消除旁路转发延迟 */
                        restore_arp_to_direct_ex(0, 0);
                        reset_frag_slots();
                        memset(&wtrp, 0, sizeof(wtrp));
                        watch_phase = WATCH_IDLE;
                        double done_now = monotonic_seconds();
                        idle_heal_remaining = 4;
                        idle_next_heal_at = done_now + 0.30;
                        post_handoff_until = done_now + 10.0;
                        watch_cooldown_until = done_now + 10.0;
                        cooldown_notify_pending = 0;
                        debug_log("ACTIVE_BURST -> WATCH_IDLE (no-stream-track, unique_seqs=%d fwd_out=%llu udp9296=%llu)",
                                  unique_seqs,
                                  (unsigned long long)bstat.fwd_out,
                                  (unsigned long long)bstat.udp9296_cnt);
                        {
                            DiagFunnelSnap fs;
                            memset(&fs, 0, sizeof(fs));
                            fs.phase = "burst_end";
                            fs.result = "direct_released";
                            fs.mode = "direct";
                            fs.weak = burst_is_weak;
                            fs.elapsed = done_now - bstat.started_at;
                            fs.ps5_alive = ps5_liveness_ok;
                            fs.has_ps5_mac = g_has_ps5_mac;
                            fs.has_portal_mac = g_has_portal_mac;
                            fs.bstat = &bstat;
                            fs.launchspec_patched = (uint64_t)unique_seqs;
                            fs.launchspec_miss = first_unmatched_diag;
                            fs.stream_pkts_out = stream_pkts_out;
                            fs.stream_pkts_in = stream_pkts_in;
                            fs.write_err = write_err_cnt;
                            fs.last_errno = last_write_errno;
                            emit_diag_funnel(&fs);
                        }
                        emit_event("{\"type\":\"state\",\"state\":\"watching\",\"result\":\"direct_released\",\"bitrate\":\"%s\",\"mode\":\"direct\"}",
                                   profile_num);
                        if (g_parent_pid < 1) {
                            printf("[生效] %s Mbps 已生效 · 已恢复完全双向直连\n", profile_num);
                            fflush(stdout);
                        }
                    } else {
                        /* 握手注入已完成：无缝转入 WATCH_STREAMING 保持上行轻转以实现断流秒级检测（直连模式下行视频仍 100% 直达 Portal） */
                        reset_frag_slots();
                        memset(&wtrp, 0, sizeof(wtrp));
                        watch_phase = WATCH_STREAMING;
                        stream_started_at = now;
                        if (last_stream_udp9296_at < now - 1.0) {
                            last_stream_udp9296_at = now;
                        }
                        stream_ctrl_fin_at = 0.0;
                        stream_silence_probe_stage = 0;
                        next_stream_diag_at = now + 60.0;
                        next_arp = now + 1.5;
                        debug_log("ACTIVE_BURST -> WATCH_STREAMING (mode=%s unique_seqs=%d fwd_out=%llu fwd_in=%llu udp9296=%llu)",
                                  g_mode_nat ? "compat" : "direct",
                                  unique_seqs,
                                  (unsigned long long)bstat.fwd_out,
                                  (unsigned long long)fwd_in,
                                  (unsigned long long)bstat.udp9296_cnt);
                        {
                            DiagFunnelSnap fs;
                            memset(&fs, 0, sizeof(fs));
                            fs.phase = "burst_end";
                            fs.result = "streaming";
                            fs.mode = g_mode_nat ? "compat" : (g_mode_oneway ? "direct" : "twoway");
                            fs.weak = burst_is_weak;
                            fs.elapsed = now - bstat.started_at;
                            fs.ps5_alive = ps5_liveness_ok;
                            fs.has_ps5_mac = g_has_ps5_mac;
                            fs.has_portal_mac = g_has_portal_mac;
                            fs.bstat = &bstat;
                            fs.launchspec_patched = (uint64_t)unique_seqs;
                            fs.launchspec_miss = first_unmatched_diag;
                            fs.stream_pkts_out = stream_pkts_out;
                            fs.stream_pkts_in = stream_pkts_in;
                            fs.write_err = write_err_cnt;
                            fs.last_errno = last_write_errno;
                            emit_diag_funnel(&fs);
                        }
                        emit_event("{\"type\":\"state\",\"state\":\"streaming\",\"result\":\"enhanced\",\"bitrate\":%s,\"mode\":\"%s\"}",
                                   profile_num, g_mode_nat ? "compat" : "direct");
                        if (g_parent_pid < 1) {
                            printf("[生效] %s Mbps 已生效 · %s\n",
                                   profile_num, g_mode_nat ? "兼容模式转发中" : "画面直连传输中");
                            fflush(stdout);
                        }
                    }
                } else if ((g_mode_oneway || g_mode_nat) &&
                           unique_seqs == 0 &&
                           unmatched_9296_large_out == 0 &&
                           !firmware_layout_mismatch &&
                           bstat.tcp9295_syn_cnt == 0 &&
                           (bstat.last_tcp9295_at == 0.0 || (now - bstat.last_tcp9295_at) >= 4.0) &&
                           bstat.udp9296_cnt >= 100 &&
                           bstat.first_udp9296_at > 0.0 &&
                           (now - bstat.first_udp9296_at) >= (g_no_stream_track ? 2.5 : 4.5)) {
                    burst_done = 1;
                    burst_res = "already_streaming";
                } else if (now >= burst_deadline) {
                    burst_done = 1;
                    burst_res = (burst_is_weak && bstat.fwd_out == 0 && bstat.bcast_ddp_cnt == 0) ? "weak_idle" : "timeout";
                }
                if (burst_done) {
                    int was_weak = burst_is_weak;
                    int was_weak_idle = (strcmp(burst_res, "weak_idle") == 0);
                    burst_is_weak = 0;
                    restore_arp_to_direct_ex(0, 0);
                    reset_frag_slots();
                    memset(&wtrp, 0, sizeof(wtrp));
                    watch_phase = WATCH_IDLE;
                    debug_arp_seen_cnt = 0;
                    double done_now = monotonic_seconds();
                    idle_heal_remaining = 4;
                    idle_next_heal_at = done_now + 0.30;
                    post_handoff_until = done_now + 1.5;

                    {
                        const char *funnel_res = was_weak_idle
                            ? "weak_idle"
                            : ((strcmp(burst_res, "already_streaming") == 0)
                                   ? "already_streaming"
                                   : (firmware_layout_mismatch ? "firmware" : "timeout"));
                        DiagFunnelSnap fs;
                        memset(&fs, 0, sizeof(fs));
                        fs.phase = "burst_end";
                        fs.result = funnel_res;
                        fs.mode = g_mode_nat ? "compat" : (g_mode_oneway ? "direct" : "twoway");
                        fs.weak = was_weak;
                        fs.elapsed = done_now - bstat.started_at;
                        fs.ps5_alive = ps5_liveness_ok;
                        fs.has_ps5_mac = g_has_ps5_mac;
                        fs.has_portal_mac = g_has_portal_mac;
                        fs.bstat = &bstat;
                        fs.launchspec_patched = (uint64_t)unique_seqs;
                        fs.launchspec_miss = first_unmatched_diag;
                        fs.stream_pkts_out = stream_pkts_out;
                        fs.stream_pkts_in = stream_pkts_in;
                        fs.write_err = write_err_cnt;
                        fs.last_errno = last_write_errno;
                        emit_diag_funnel(&fs);
                    }

                    if (was_weak_idle) {
                        cooldown_notify_pending = 0;
                        debug_log("弱触发 30s 静默期结束且无真实连接流量，无提示退回 WATCH_IDLE");
                        emit_event("{\"type\":\"state\",\"state\":\"watching\",\"result\":\"weak_idle\"}");
                    } else if (strcmp(burst_res, "already_streaming") == 0) {
                        watch_cooldown_until = done_now + 10.0;
                        cooldown_notify_pending = 1;
                        debug_log("ACTIVE_BURST 快退(already_streaming): udp9296=%llu(short=%llu,mid=%llu,large=%llu) tcp9295=%llu(syn=%llu) span=%.2fs",
                                  (unsigned long long)bstat.udp9296_cnt,
                                  (unsigned long long)bstat.udp9296_short_cnt,
                                  (unsigned long long)bstat.udp9296_mid_cnt,
                                  (unsigned long long)bstat.udp9296_large_cnt,
                                  (unsigned long long)bstat.tcp9295_cnt,
                                  (unsigned long long)bstat.tcp9295_syn_cnt,
                                  done_now - bstat.first_udp9296_at);
                        emit_event("{\"type\":\"already_streaming\",\"source\":\"oneway_udp9296\"}");
                        emit_event("{\"type\":\"state\",\"state\":\"watching\",\"result\":\"already_streaming\",\"cooldown\":10}");
                        if (g_parent_pid < 1) {
                            printf("[提示] 检测到已有串流，断开重连后生效\n");
                        }
                    } else if (firmware_layout_mismatch) {
                        watch_cooldown_until = done_now + 20.0;
                        cooldown_notify_pending = 1;
                        emit_event("{\"type\":\"state\",\"state\":\"watching\",\"result\":\"timeout\",\"cooldown\":20,\"hint\":\"firmware\"}");
                        if (g_parent_pid < 1) {
                            printf("[提示] 检测到固件协议变更，已按原版直连放行\n");
                        }
                    } else {
                        char ports_s[64];
                        format_other_udp_ports(&bstat, ports_s, sizeof(ports_s));
                        watch_cooldown_until = done_now + 20.0;
                        cooldown_notify_pending = 1;
                        int is_udp_offload = (g_mode_oneway && !g_mode_nat &&
                                              bstat.udp9296_mid_cnt >= 2 && bstat.udp9296_large_cnt == 0 &&
                                              bstat.tcp9295_cnt >= 10);
                        const char *hint_code = "none";
                        if (bstat.fwd_out == 0 && spoof_started_announced) {
                            if (strncmp(platform_guard_status_str(), "WARN:guard_degraded", 19) == 0) {
                                hint_code = "guard_degraded";
                            } else {
                                hint_code = "no_data";
                            }
                        } else if (is_udp_offload) {
                            hint_code = "udp_offload";
                        } else if (bstat.tcp9295_cnt > 0 && bstat.udp9296_cnt == 0 && bstat.ipv6_rp_cnt > 0) {
                            hint_code = "ipv6";
                        }
                        debug_log("BURST 超时统计: fwd_out=%llu tcp9295=%llu(syn=%llu) udp9296=%llu(short=%llu,mid=%llu,large=%llu,unmatched=%llu:%s) udp_other=%llu(ports=%s) bcast9302=%llu other_proto=%llu collateral_ps5=%llu ipv6=%llu(rp=%llu) guard=%s",
                                  (unsigned long long)bstat.fwd_out,
                                  (unsigned long long)bstat.tcp9295_cnt,
                                  (unsigned long long)bstat.tcp9295_syn_cnt,
                                  (unsigned long long)bstat.udp9296_cnt,
                                  (unsigned long long)bstat.udp9296_short_cnt,
                                  (unsigned long long)bstat.udp9296_mid_cnt,
                                  (unsigned long long)bstat.udp9296_large_cnt,
                                  (unsigned long long)unmatched_9296_large_out,
                                  first_unmatched_diag[0] ? first_unmatched_diag : "-",
                                  (unsigned long long)bstat.udp_other_cnt,
                                  ports_s,
                                  (unsigned long long)bstat.bcast_ddp_cnt,
                                  (unsigned long long)bstat.other_proto_cnt,
                                  (unsigned long long)bstat.collateral_ps5_cnt,
                                  (unsigned long long)(bstat.ipv6_portal_cnt + bstat.ipv6_ps5_cnt + bstat.ipv6_rp_cnt),
                                  (unsigned long long)bstat.ipv6_rp_cnt,
                                  platform_guard_status_str());
                        if (is_udp_offload) {
                            debug_log("检测到直连模式仅收到 %llu 包 UDP/9296 初始握手后归零而 TCP/9295 持续活跃 (%llu 包)，路由器可能对单向 UDP 触发了硬件流卸载/快转，请切换至兼容模式或关闭路由器硬件加速",
                                      (unsigned long long)bstat.udp9296_cnt,
                                      (unsigned long long)bstat.tcp9295_cnt);
#ifdef PORTAL_ROLE_GATEWAY
                            emit_event("{\"type\":\"notice\",\"code\":\"udp_offload\"}");
#endif
                        }
#ifdef PORTAL_ROLE_GATEWAY
                        if (!bstat.arp_blocked_warned && spoof_started_announced &&
                            bstat.portal_arp_reply_cnt >= 2 && bstat.fwd_out == 0 &&
                            bstat.tcp9295_cnt == 0 && bstat.ipv6_rp_cnt == 0) {
                            bstat.arp_blocked_warned = 1;
                            emit_event("{\"type\":\"notice\",\"code\":\"arp_blocked\"}");
                        }
#endif
                        emit_event("{\"type\":\"state\",\"state\":\"watching\",\"result\":\"timeout\",\"cooldown\":20,\"hint\":\"%s\"}", hint_code);
                        if (g_parent_pid < 1) {
                            printf("[提示] 连接超时未完成协商，20 秒后恢复待命\n");
                        }
                    }
                    fflush(stdout);
                }
            } else if (watch_phase == WATCH_STREAMING) {
                double silence = (last_stream_udp9296_at > 0.0) ? (now - last_stream_udp9296_at) : (now - stream_started_at);
                /* 静默早期主动补发单播 GARP+Reply 核验（1.8s / 3.2s，避开 Portal 空闲 ~1.0s 保活节拍） */
                if (silence >= 1.8 && stream_silence_probe_stage == 0 && g_has_portal_mac) {
                    stream_silence_probe_stage = 1;
                    send_arp_spoof_portal(g_bpf_fd, 1);
                } else if (silence >= 3.2 && stream_silence_probe_stage == 1 && g_has_portal_mac) {
                    stream_silence_probe_stage = 2;
                    send_arp_spoof_portal(g_bpf_fd, 1);
                }

                const char *end_reason = NULL;
                if (stream_ctrl_fin_at > 0.0 && (now - stream_ctrl_fin_at >= 1.2) && silence >= 1.3) {
                    end_reason = "tcp_close";
                } else if ((now - stream_started_at >= 5.0) && silence >= 4.5) {
                    end_reason = "udp_idle";
                }
                if (end_reason != NULL) {
                    double done_now = monotonic_seconds();
                    double stream_dur = (done_now > stream_started_at) ? (done_now - stream_started_at) : 0.0;
                    restore_arp_to_direct_ex(0, 0);
                    reset_frag_slots();
                    memset(&wtrp, 0, sizeof(wtrp));
                    watch_phase = WATCH_IDLE;
                    debug_arp_seen_cnt = 0;
                    idle_heal_remaining = 4;
                    idle_next_heal_at = done_now + 0.30;
                    post_handoff_until = done_now + 2.0;
                    watch_cooldown_until = done_now + 2.0;
                    cooldown_notify_pending = 0;
#ifdef PORTAL_ROLE_BYPASS
                    last_portal_seen_at = done_now;
#endif

                    debug_log("WATCH_STREAMING 结束(reason=%s dur=%.1fs silence=%.2fs pkts_out=%llu pkts_in=%llu) -> WATCH_IDLE",
                              end_reason, stream_dur, silence,
                              (unsigned long long)stream_pkts_out,
                              (unsigned long long)stream_pkts_in);
                    {
                        DiagFunnelSnap fs;
                        memset(&fs, 0, sizeof(fs));
                        fs.phase = "stream_end";
                        fs.result = end_reason;
                        fs.mode = g_mode_nat ? "compat" : (g_mode_oneway ? "direct" : "twoway");
                        fs.elapsed = stream_dur;
                        fs.ps5_alive = ps5_liveness_ok;
                        fs.has_ps5_mac = g_has_ps5_mac;
                        fs.has_portal_mac = g_has_portal_mac;
                        fs.bstat = &bstat;
                        fs.launchspec_patched = (uint64_t)unique_seqs;
                        fs.launchspec_miss = first_unmatched_diag;
                        fs.stream_pkts_out = stream_pkts_out;
                        fs.stream_pkts_in = stream_pkts_in;
                        fs.write_err = write_err_cnt;
                        fs.last_errno = last_write_errno;
                        emit_diag_funnel(&fs);
                    }
                    emit_event("{\"type\":\"stream_ended\",\"reason\":\"%s\",\"duration\":%.1f,\"pkts_out\":%llu,\"pkts_in\":%llu}",
                               end_reason, stream_dur,
                               (unsigned long long)stream_pkts_out,
                               (unsigned long long)stream_pkts_in);
                    emit_event("{\"type\":\"state\",\"state\":\"watching\",\"result\":\"stream_ended\",\"reason\":\"%s\"}",
                               end_reason);
                    if (g_parent_pid < 1) {
                        printf("[自动] 串流已结束，返回待命\n");
                    }
                    fflush(stdout);
                }
            }
        }

#ifdef PORTAL_ROLE_GATEWAY
        if (watch_phase == WATCH_ACTIVE_BURST && !bstat.arp_blocked_warned &&
            spoof_started_announced && (now - bstat.started_at >= 15.0) &&
            bstat.portal_who_has_ps5_cnt >= 2 && bstat.fwd_out == 0 && bstat.tcp9295_cnt == 0) {
            bstat.arp_blocked_warned = 1;
            emit_event("{\"type\":\"notice\",\"code\":\"arp_blocked\"}");
        }
#endif

        if (g_debug_mode && watch_phase == WATCH_ACTIVE_BURST && now >= bstat.next_diag_at) {
            char ports_s[64];
            format_other_udp_ports(&bstat, ports_s, sizeof(ports_s));
#ifdef __linux__
            uint64_t trunc_drops = linux_rx_trunc_drops();
            linux_poll_packet_stats(g_bpf_fd, NULL, &pkt_sock_drops);
#else
            uint64_t trunc_drops = 0;
#endif
            debug_log("BURST 周期统计(+%.0fs): fwd_out=%llu fwd_in=%llu tcp9295=%llu(syn=%llu,in=%llu) udp9296=%llu(short=%llu,mid=%llu,large=%llu,mut_seqs=%d) udp_other=%llu(ports=%s) bcast9302=%llu other_proto=%llu collateral_ps5=%llu ipv6=%llu/%llu(rp=%llu) drops=%llu trunc=%llu guard=%s",
                      now - bstat.started_at,
                      (unsigned long long)bstat.fwd_out,
                      (unsigned long long)fwd_in,
                      (unsigned long long)bstat.tcp9295_cnt,
                      (unsigned long long)bstat.tcp9295_syn_cnt,
                      (unsigned long long)bstat.tcp9295_in_cnt,
                      (unsigned long long)bstat.udp9296_cnt,
                      (unsigned long long)bstat.udp9296_short_cnt,
                      (unsigned long long)bstat.udp9296_mid_cnt,
                      (unsigned long long)bstat.udp9296_large_cnt,
                      unique_seqs,
                      (unsigned long long)bstat.udp_other_cnt,
                      ports_s,
                      (unsigned long long)bstat.bcast_ddp_cnt,
                      (unsigned long long)bstat.other_proto_cnt,
                      (unsigned long long)bstat.collateral_ps5_cnt,
                      (unsigned long long)bstat.ipv6_portal_cnt,
                      (unsigned long long)bstat.ipv6_ps5_cnt,
                      (unsigned long long)bstat.ipv6_rp_cnt,
                      (unsigned long long)pkt_sock_drops,
                      (unsigned long long)trunc_drops,
                      platform_guard_status_str());
            bstat.next_diag_at = now + 10.0;
        } else if (g_debug_mode && watch_phase == WATCH_STREAMING && now >= next_stream_diag_at) {
#ifdef __linux__
            uint64_t trunc_drops = linux_rx_trunc_drops();
            linux_poll_packet_stats(g_bpf_fd, NULL, &pkt_sock_drops);
#else
            uint64_t trunc_drops = 0;
#endif
            debug_log("STREAMING 周期统计(+%.0fs): pkts_out=%llu pkts_in=%llu nat_flows=%d drops=%llu trunc=%llu",
                      now - stream_started_at,
                      (unsigned long long)stream_pkts_out,
                      (unsigned long long)stream_pkts_in,
                      nat_active_flow_count(&g_nat_table),
                      (unsigned long long)pkt_sock_drops,
                      (unsigned long long)trunc_drops);
            next_stream_diag_at = now + 60.0;
        }

        if (watch_phase == WATCH_ACTIVE_BURST && !handoff_draining && now >= next_arp) {
            if (!g_has_ps5_mac && g_ps5_ip) {
                send_arp_raw(g_bpf_fd, BROADCAST_MAC, g_own_mac, 1, g_own_mac, g_own_ip, ZERO_MAC, g_ps5_ip);
                debug_log("ACTIVE_BURST 广播 ARP 探测 PS5 MAC");
            }
            if (!g_has_portal_mac && g_portal_ip) {
                send_arp_raw(g_bpf_fd, BROADCAST_MAC, g_own_mac, 1, g_own_mac, g_own_ip, ZERO_MAC, g_portal_ip);
                debug_log("ACTIVE_BURST 广播 ARP 探测 Portal MAC");
            }
            if (g_has_ps5_mac && g_has_portal_mac && g_ps5_ip && g_portal_ip) {
                if (validate_distinct_macs() != 0) {
                    if (g_parent_pid < 1) {
                        printf("[错误] 检测到设备 MAC 冲突，已中止转发。\n");
                        fflush(stdout);
                    }
                    if (g_watch_mode) {
                        restore_arp_to_direct_ex(0, 0);
                        watch_phase = WATCH_IDLE;
                        watch_cooldown_until = now + 60.0;
                        emit_event("{\"type\":\"error\",\"code\":\"mac_conflict\"}");
                    } else {
                        mac_conflict_aborted = 1;
                        break;
                    }
                } else {
                    if (!spoof_started_announced) {
                        spoof_started_announced = 1;
                        g_spoof_active = 1;
                        save_restore_state();
                        debug_log("双方 MAC 已就绪，已启动%s (防护: %s)",
                                  g_mode_nat ? "兼容模式流量引导" : (g_mode_oneway ? "直连模式上行引导" : "双向中继"),
                                  platform_guard_status_str());
                    }
                    int with_garp = (arp_tick_count <= 1U || (arp_tick_count % 3U) == 0U) ? 1 : 0;
                    int with_probe = ((arp_tick_count % 6U) == 0U) ? 1 : 0;
                    if (with_garp) {
                        send_arp_spoof_portal(g_bpf_fd, with_probe);
                    } else {
                        send_arp_raw(g_bpf_fd, g_portal_mac, g_own_mac, 2, g_own_mac, g_ps5_ip, g_portal_mac, g_portal_ip);
                    }
                    if (!g_mode_oneway && !g_mode_nat) {
                        send_arp_raw(g_bpf_fd, g_ps5_mac, g_own_mac, 1, g_own_mac, g_portal_ip, g_own_mac, g_portal_ip);
                        send_arp_raw(g_bpf_fd, g_ps5_mac, g_own_mac, 2, g_own_mac, g_portal_ip, g_ps5_mac, g_ps5_ip);
                    }
                    uint32_t cur_tick = arp_tick_count++;
                    debug_log("周期发送 ARP 引导 (tick=%u %s%s -> Portal%s)",
                              cur_tick,
                              with_garp ? "GARP+Reply" : "Reply",
                              with_probe ? "+Probe" : "",
                              (!g_mode_oneway && !g_mode_nat) ? " & PS5" : "");
                }
            }
            if (!g_has_ps5_mac || !g_has_portal_mac) {
                next_arp = now + 0.20;
            } else if (arp_tick_count == 2U) {
                next_arp = now + 0.80;
            } else {
                next_arp = now + 1.0;
            }
        } else if (watch_phase == WATCH_STREAMING && now >= next_arp) {
            if (g_has_ps5_mac && g_has_portal_mac && g_ps5_ip && g_portal_ip && validate_distinct_macs() == 0) {
                if ((arp_tick_count % 2U) == 0U) {
                    send_arp_spoof_portal(g_bpf_fd, 0);
                } else {
                    send_arp_raw(g_bpf_fd, g_portal_mac, g_own_mac, 2, g_own_mac, g_ps5_ip, g_portal_mac, g_portal_ip);
                }
                arp_tick_count++;
            }
            next_arp = now + 2.0;
        }

        if (!g_watch_mode && !ready_announced && now >= ready_at) {
            ready_announced = 1;
            emit_event("{\"type\":\"state\",\"state\":\"listening\"}");
            printf("----------------------------------------------------------------------\n");
            printf("[就绪] 监听通道已就绪，请在 120 秒内于 PS Portal 上点击连接 PS5。\n");
            fflush(stdout);
        }

        fd_set read_fds;
        FD_ZERO(&read_fds);
        FD_SET(g_bpf_fd, &read_fds);
        long wait_usec = (watch_phase == WATCH_IDLE)
            ? ((idle_heal_remaining > 0) ? 60000 : 200000)
            : ((watch_phase == WATCH_STREAMING) ? 100000 : 50000);
        struct timeval tv = { 0, (int)wait_usec };

        int ret = select(g_bpf_fd + 1, &read_fds, NULL, NULL, &tv);
        if (ret <= 0) continue;

        ssize_t nread = platform_read_frames(g_bpf_fd, bpf_buffer, BPF_BUF_LEN);
        if (nread <= 0) continue;

        uint8_t *ptr = bpf_buffer;
        while (ptr < bpf_buffer + nread) {
            struct bpf_hdr *hdr = (struct bpf_hdr *)ptr;
            uint8_t *pkt = ptr + hdr->bh_hdrlen;
            size_t pkt_len = hdr->bh_caplen;
            ptr += BPF_WORDALIGN(hdr->bh_hdrlen + hdr->bh_caplen);

            if (pkt_len < sizeof(struct eth_header)) continue;
            struct eth_header *eth = (struct eth_header *)pkt;

            if (memcmp(eth->src, g_own_mac, 6) == 0) continue;

#ifdef PORTAL_ROLE_GATEWAY
            if (g_has_ps5_mac && memcmp(eth->src, g_ps5_mac, 6) == 0) {
                ps5_mac_seen_at = now;
            }
            if (g_has_portal_mac && memcmp(eth->src, g_portal_mac, 6) == 0) {
                portal_mac_seen_at = now;
            }
#endif

            uint16_t etype = ntohs(eth->ethertype);

            if (etype == 0x8100) {
                if (!vlan_hint_logged) {
                    vlan_hint_logged = 1;
                    debug_log("检测到 802.1Q VLAN 标签帧 (0x8100)");
                    emit_event("{\"type\":\"notice\",\"code\":\"vlan_detected\"}");
                }
                continue;
            }

            if (etype == 0x0806 && pkt_len >= sizeof(struct eth_header) + sizeof(struct arp_header)) {
                struct arp_header *arp = (struct arp_header *)(pkt + sizeof(struct eth_header));
                uint16_t arp_op = ntohs(arp->op);

                if (g_ps5_ip && arp->spa == g_ps5_ip && memcmp(arp->sha, g_own_mac, 6) != 0) {
#ifdef PORTAL_ROLE_GATEWAY
                    if (g_has_ps5_mac && memcmp(g_ps5_mac, arp->sha, 6) != 0) {
                        int can_switch = !g_bound_ps5_mac &&
                                         (now - ps5_mac_seen_at > 90.0) &&
                                         !(router_daemon_is_locally_administered(arp->sha) &&
                                           !router_daemon_is_locally_administered(g_ps5_mac));
                        if (!can_switch) {
                            router_daemon_report_ip_conflict("ps5", arp->spa, g_ps5_mac, arp->sha, now);
                            if (g_bound_ps5_mac && g_watch_mode && watch_phase == WATCH_PREFLIGHT) {
                                watch_phase = WATCH_IDLE;
                                watch_cooldown_until = now + 5.0;
                                ps5_liveness_ok = 0;
                            }
                            continue;
                        }
                    }
                    ps5_mac_seen_at = now;
#else
                    if (g_bound_ps5_mac && memcmp(g_ps5_mac, arp->sha, 6) != 0) {
                        char mac_s[18], ip_s[16];
                        format_mac_str(arp->sha, mac_s);
                        format_ip_str(arp->spa, ip_s);
                        if (now - last_mac_mismatch_at >= 10.0) {
                            last_mac_mismatch_at = now;
                            debug_log("目标 IP %s 的 MAC (%s) 与已绑定 PS5 不一致", ip_s, mac_s);
                            emit_event("{\"type\":\"mac_mismatch\",\"role\":\"ps5\",\"ip\":\"%s\",\"mac\":\"%s\"}", ip_s, mac_s);
                        }
                        if (g_watch_mode && watch_phase == WATCH_PREFLIGHT) {
                            watch_phase = WATCH_IDLE;
                            watch_cooldown_until = now + 5.0;
                            ps5_liveness_ok = 0;
                        }
                        continue;
                    }
#endif
                    ps5_liveness_ok = 1;
                    int ps5_mac_changed = 0;
                    if (!g_has_ps5_mac || (!g_bound_ps5_mac && memcmp(g_ps5_mac, arp->sha, 6) != 0)) {
                        memcpy(g_ps5_mac, arp->sha, 6);
                        g_has_ps5_mac = 1;
                        ps5_mac_logged = 0;
                        ps5_mac_changed = 1;
                    }
                    if (!ps5_mac_logged) {
                        char mac_s[18];
                        ps5_mac_logged = 1;
                        format_mac_str(g_ps5_mac, mac_s);
                        debug_log("已从 ARP 捕获 PS5 MAC: %s", mac_s);
                        emit_event("{\"type\":\"peer_mac\",\"role\":\"ps5\",\"mac\":\"%s\"}", mac_s);
                    }
                    if (ps5_mac_changed && g_has_portal_mac && watch_phase == WATCH_ACTIVE_BURST) next_arp = 0.0;
                } else if (g_watch_mode && g_has_ps5_mac &&
                           memcmp(arp->sha, g_ps5_mac, 6) == 0 && arp->spa != 0 &&
                           arp->spa != g_ps5_ip && arp->spa != g_portal_ip &&
                           is_valid_host_in_subnet(arp->spa, g_own_ip, g_own_netmask)) {
                    /* 同家庭子网下 DHCP 租期变化导致 PS5 IP 漂移时全阶段自动热更新 */
                    char old_s[16], new_s[16];
                    format_ip_str(g_ps5_ip, old_s);
                    format_ip_str(arp->spa, new_s);
                    g_ps5_ip = arp->spa;
                    ps5_liveness_ok = 1;
                    snprintf(ps5_ip_str, sizeof(ps5_ip_str), "%s", new_s);
                    configure_bpf_filter_ex(g_bpf_fd, g_ps5_ip, g_portal_ip, 1, 1);
                    if (watch_phase == WATCH_ACTIVE_BURST || watch_phase == WATCH_STREAMING) {
                        refresh_kernel_ip_bypass();
                        save_restore_state();
                        next_arp = 0.0;
                    }
                    debug_log("检测到 PS5 IP 变更为 %s (原 %s)", new_s, old_s);
                    emit_event("{\"type\":\"ip_updated\",\"role\":\"ps5\",\"ip\":\"%s\",\"old_ip\":\"%s\"}", new_s, old_s);
                }

                if (g_portal_ip && arp->spa == g_portal_ip && memcmp(arp->sha, g_own_mac, 6) != 0) {
#ifdef PORTAL_ROLE_GATEWAY
                    if (g_has_portal_mac && memcmp(g_portal_mac, arp->sha, 6) != 0) {
                        int can_switch = !g_bound_portal_mac &&
                                         (now - portal_mac_seen_at > 90.0) &&
                                         !(router_daemon_is_locally_administered(arp->sha) &&
                                           !router_daemon_is_locally_administered(g_portal_mac));
                        if (!can_switch) {
                            router_daemon_report_ip_conflict("portal", arp->spa, g_portal_mac, arp->sha, now);
                            continue;
                        }
                    }
                    portal_mac_seen_at = now;
#else
                    if (g_bound_portal_mac && memcmp(g_portal_mac, arp->sha, 6) != 0) {
                        char mac_s[18], ip_s[16];
                        format_mac_str(arp->sha, mac_s);
                        format_ip_str(arp->spa, ip_s);
                        if (now - last_mac_mismatch_at >= 10.0) {
                            last_mac_mismatch_at = now;
                            debug_log("目标 IP %s 的 MAC (%s) 与已绑定 Portal 不一致", ip_s, mac_s);
                            emit_event("{\"type\":\"mac_mismatch\",\"role\":\"portal\",\"ip\":\"%s\",\"mac\":\"%s\"}", ip_s, mac_s);
                        }
                        continue;
                    }
#endif
                    int portal_mac_changed = 0;
                    if (!g_has_portal_mac || (!g_bound_portal_mac && memcmp(g_portal_mac, arp->sha, 6) != 0)) {
                        memcpy(g_portal_mac, arp->sha, 6);
                        g_has_portal_mac = 1;
                        portal_mac_logged = 0;
                        portal_mac_changed = 1;
                    }
                    if (!portal_mac_logged) {
                        char mac_s[18];
                        portal_mac_logged = 1;
                        format_mac_str(g_portal_mac, mac_s);
                        debug_log("已从 ARP 捕获 Portal MAC: %s", mac_s);
                        emit_event("{\"type\":\"peer_mac\",\"role\":\"portal\",\"mac\":\"%s\"}", mac_s);
                    }
                    if (portal_mac_changed && g_has_ps5_mac && watch_phase == WATCH_ACTIVE_BURST) next_arp = 0.0;
                } else if (g_watch_mode && g_has_portal_mac &&
                           memcmp(arp->sha, g_portal_mac, 6) == 0 && arp->spa != 0 &&
                           arp->spa != g_portal_ip && arp->spa != g_ps5_ip &&
                           is_valid_host_in_subnet(arp->spa, g_own_ip, g_own_netmask)) {
                    char old_s[16], new_s[16];
                    format_ip_str(g_portal_ip, old_s);
                    format_ip_str(arp->spa, new_s);
                    g_portal_ip = arp->spa;
                    snprintf(portal_ip_str, sizeof(portal_ip_str), "%s", new_s);
                    configure_bpf_filter_ex(g_bpf_fd, g_ps5_ip, g_portal_ip, 1, 1);
                    if (watch_phase == WATCH_ACTIVE_BURST || watch_phase == WATCH_STREAMING) {
                        refresh_kernel_ip_bypass();
                        save_restore_state();
                        next_arp = 0.0;
                    }
                    debug_log("检测到 Portal IP 变更为 %s (原 %s)", new_s, old_s);
                    emit_event("{\"type\":\"ip_updated\",\"role\":\"portal\",\"ip\":\"%s\",\"old_ip\":\"%s\"}", new_s, old_s);
                }

                /* RFC 5227 地址探测广播 (spa=0.0.0.0, tpa=portal_ip) 捕获 Portal MAC */
                int is_arp_probe = (arp_op == 1 && arp->spa == 0 && g_portal_ip && arp->tpa == g_portal_ip &&
                                    memcmp(arp->sha, g_own_mac, 6) != 0 &&
                                    (!g_has_ps5_mac || memcmp(arp->sha, g_ps5_mac, 6) != 0));
                if (is_arp_probe && !g_has_portal_mac && !g_bound_portal_mac) {
                    memcpy(g_portal_mac, arp->sha, 6);
                    g_has_portal_mac = 1;
                    portal_mac_logged = 1;
                    char mac_s[18];
                    format_mac_str(g_portal_mac, mac_s);
                    debug_log("从 ARP 探测捕获 Portal MAC: %s", mac_s);
                    emit_event("{\"type\":\"peer_mac\",\"role\":\"portal\",\"mac\":\"%s\"}", mac_s);
                }

                int is_portal_sha = (g_has_portal_mac && memcmp(arp->sha, g_portal_mac, 6) == 0 && memcmp(arp->sha, g_own_mac, 6) != 0);
                int is_portal_src = (memcmp(arp->sha, g_own_mac, 6) != 0 &&
                                     ((g_portal_ip && arp->spa == g_portal_ip) || is_portal_sha));
                int is_ps5_src = (g_ps5_ip && arp->spa == g_ps5_ip);
                int strong_arp = (arp_op == 1 && is_portal_src && g_ps5_ip && arp->tpa == g_ps5_ip);
                if (watch_phase == WATCH_ACTIVE_BURST && (is_portal_src || is_arp_probe)) {
                    bstat.portal_arp_seen = 1;
                }
                if (g_debug_mode && (is_portal_src || is_ps5_src || is_arp_probe ||
                                     (g_ps5_ip && arp->tpa == g_ps5_ip) || (g_portal_ip && arp->tpa == g_portal_ip)) &&
                    debug_arp_seen_cnt < 120) {
                    debug_arp_seen_cnt++;
                    char sha_s[18], spa_s[16], tpa_s[16];
                    format_mac_str(arp->sha, sha_s);
                    format_ip_str(arp->spa, spa_s);
                    format_ip_str(arp->tpa, tpa_s);
                    debug_log("RX ARP op=%u (%s) sha=%s spa=%s -> tpa=%s phase=%d",
                              arp_op, arp_op == 1 ? "Who-Has" : (arp_op == 2 ? "Reply" : "Other"),
                              sha_s, spa_s, tpa_s, (int)watch_phase);
                }

                if (g_watch_mode && watch_phase == WATCH_IDLE) {
#ifdef PORTAL_ROLE_BYPASS
                    int is_gratuitous = (g_portal_ip && arp->spa == g_portal_ip && (arp->tpa == g_portal_ip || arp->tpa == 0));
                    int wifi_wake = ((is_arp_probe || is_gratuitous || (arp_op == 1 && is_portal_src)) &&
                                     (last_portal_seen_at < 0.0 || (now - last_portal_seen_at >= 60.0)));
                    if (is_portal_src || is_arp_probe) last_portal_seen_at = now;
                    if (now >= post_handoff_until && (strong_arp || (wifi_wake && now >= watch_cooldown_until))) {
                        double win = strong_arp ? 20.0 : 4.0;
                        watch_phase = WATCH_PREFLIGHT;
                        idle_heal_remaining = 0;
                        ps5_liveness_ok = (strong_arp && g_has_ps5_mac && g_has_portal_mac) ? 1 : 0;
                        preflight_is_explicit = strong_arp ? 1 : 0;
                        preflight_started_at = now;
                        preflight_deadline = now + win;
                        preflight_next_probe = 0.0;
                        debug_log("ARP 触发 WATCH_PREFLIGHT (strong_arp=%d fast_ready=%d wifi_wake=%d probe=%d win=%.1fs)",
                                  strong_arp, ps5_liveness_ok, wifi_wake, is_arp_probe, win);
                        if (preflight_is_explicit && !ps5_liveness_ok) {
                            emit_event("{\"type\":\"preflight\",\"seconds\":%d}", (int)win);
                        } else if (ps5_liveness_ok && validate_distinct_macs() == 0) {
                            /* 立即跳出收包批，进入 WATCH_ACTIVE_BURST 先装内核防旁路规则与兼容端口池，再发 ARP 引导 */
                            break;
                        }
                    }
#else
                    if (now >= post_handoff_until && strong_arp) {
                        double win = 20.0;
                        watch_phase = WATCH_PREFLIGHT;
                        idle_heal_remaining = 0;
                        ps5_liveness_ok = (g_has_ps5_mac && g_has_portal_mac) ? 1 : 0;
                        preflight_is_explicit = 1;
                        preflight_started_at = now;
                        preflight_deadline = now + win;
                        preflight_next_probe = 0.0;
                        debug_log("ARP 触发 WATCH_PREFLIGHT (strong_arp=1 fast_ready=%d win=%.1fs)",
                                  ps5_liveness_ok, win);
                        if (!ps5_liveness_ok) {
                            emit_event("{\"type\":\"preflight\",\"seconds\":%d}", (int)win);
                        } else if (validate_distinct_macs() == 0) {
                            break;
                        }
                    }
#endif
                } else if (g_watch_mode && watch_phase == WATCH_PREFLIGHT && !preflight_is_explicit && strong_arp) {
#ifdef PORTAL_ROLE_BYPASS
                    last_portal_seen_at = now;
#endif
                    preflight_is_explicit = 1;
                    if (preflight_deadline < preflight_started_at + 20.0) {
                        preflight_deadline = preflight_started_at + 20.0;
                    }
                    if (g_has_ps5_mac && g_has_portal_mac) {
                        ps5_liveness_ok = 1;
                        if (validate_distinct_macs() == 0) {
                            break;
                        }
                    } else if (!ps5_liveness_ok) {
                        emit_event("{\"type\":\"preflight\",\"seconds\":20}");
                    }
#ifdef PORTAL_ROLE_BYPASS
                } else if (is_portal_src || is_arp_probe) {
                    last_portal_seen_at = now;
#endif
                }

                /* 抢占应答：仅对 Portal 的 Who-Has (op=1)、漫游 ARP 与 PS5 的广播/应答 (op=1/2) 发送 GARP+Reply */
                int is_portal_garp = (is_portal_src && memcmp(eth->dst, BROADCAST_MAC, 6) == 0 &&
                                      g_portal_ip && arp->spa == g_portal_ip &&
                                      (arp->tpa == g_portal_ip || arp->tpa == 0));
                int is_portal_bcast_whohas = (arp_op == 1 && is_portal_src && memcmp(eth->dst, BROADCAST_MAC, 6) == 0 &&
                                              (!g_ps5_ip || arp->tpa != g_ps5_ip) && !is_portal_garp);
                int is_gateway_roam_arp = 0;
#ifdef PORTAL_ROLE_GATEWAY
                is_gateway_roam_arp = (arp_op == 1 && is_portal_src &&
                                       (arp->tpa == g_own_ip || (g_gateway_ip && arp->tpa == g_gateway_ip)));
#endif
                if (!handoff_draining &&
                    (watch_phase == WATCH_ACTIVE_BURST || watch_phase == WATCH_STREAMING || !g_watch_mode) &&
                    g_has_ps5_mac && g_has_portal_mac &&
                    validate_distinct_macs() == 0 && (arp_op == 1 || arp_op == 2)) {
                    if (watch_phase == WATCH_ACTIVE_BURST && arp_op == 2 && is_portal_src) {
                        bstat.portal_arp_reply_cnt++;
                    }
                    if (arp_op == 1 && arp->spa == g_portal_ip && arp->tpa == g_ps5_ip) {
                        if (watch_phase == WATCH_ACTIVE_BURST) {
                            bstat.portal_who_has_ps5_cnt++;
                        }
                        send_arp_spoof_portal(g_bpf_fd, 0);
                        debug_log("ARP 抢占应答 Portal (来源 Portal Who-Has PS5, GARP+Reply)");
                        if (watch_phase == WATCH_ACTIVE_BURST) {
                            promote_weak_burst(&burst_is_weak, &burst_deadline, &bstat, now, "Portal ARP Who-Has PS5");
                            bstat.portal_arp_seen = 1;
                            if (next_arp < now + 0.50) next_arp = now + 0.50;
                        }
                    } else if ((watch_phase == WATCH_ACTIVE_BURST || watch_phase == WATCH_STREAMING) &&
                               (is_arp_probe || is_portal_garp || is_portal_bcast_whohas || is_gateway_roam_arp)) {
                        if ((now - last_roam_spoof_at) >= 0.30) {
                            last_roam_spoof_at = now;
                            send_arp_spoof_portal(g_bpf_fd, 0);
                            if (watch_phase == WATCH_ACTIVE_BURST && next_arp < now + 0.50) {
                                next_arp = now + 0.50;
                            }
                            debug_log("捕获 Portal 漫游 ARP (op=%u probe=%d garp=%d bcast=%d)，立即补发 ARP 引导",
                                      arp_op, is_arp_probe, is_portal_garp, is_portal_bcast_whohas);
                        }
                    } else if (arp->spa == g_ps5_ip && (arp->tpa == g_portal_ip || arp->tpa == g_ps5_ip || arp->tpa == 0)) {
                        send_arp_spoof_portal(g_bpf_fd, 0);
                        debug_log("ARP 抢占维持 Portal (来源 PS5 op=%u, GARP+Reply)", arp_op);
                        if (!g_mode_oneway && !g_mode_nat && arp->tpa == g_portal_ip) {
                            send_arp_raw(g_bpf_fd, g_ps5_mac, g_own_mac, 1, g_own_mac, g_portal_ip, g_own_mac, g_portal_ip);
                            send_arp_raw(g_bpf_fd, g_ps5_mac, g_own_mac, 2, g_own_mac, g_portal_ip, g_ps5_mac, g_ps5_ip);
                        }
                    }
                }
                continue;
            }

            if (etype == 0x86DD && pkt_len >= 54) {
                uint8_t nxt = pkt[20];
                uint16_t sport6 = 0, dport6 = 0;
                if ((nxt == 6 || nxt == 17) && pkt_len >= 58) {
                    sport6 = (uint16_t)(((uint16_t)pkt[54] << 8) | pkt[55]);
                    dport6 = (uint16_t)(((uint16_t)pkt[56] << 8) | pkt[57]);
                }
                int from_portal6 = (g_has_portal_mac && memcmp(eth->src, g_portal_mac, 6) == 0);
                int from_ps56 = (g_has_ps5_mac && memcmp(eth->src, g_ps5_mac, 6) == 0);
                int to_ps56 = (g_has_ps5_mac && memcmp(eth->dst, g_ps5_mac, 6) == 0);
                int to_portal6 = (g_has_portal_mac && memcmp(eth->dst, g_portal_mac, 6) == 0);
                int is_rp6 = ((nxt == 6 || nxt == 17) &&
                              (dport6 == 9295 || dport6 == 9296 || dport6 == 9297 ||
                               sport6 == 9295 || sport6 == 9296));

                if (watch_phase == WATCH_ACTIVE_BURST) {
                    if (from_portal6) bstat.ipv6_portal_cnt++;
                    if (from_ps56) bstat.ipv6_ps5_cnt++;
                    if (is_rp6) bstat.ipv6_rp_cnt++;
                    if (is_rp6 && !bstat.ipv6_rp_warned) {
                        bstat.ipv6_rp_warned = 1;
                        debug_log("检测到 IPv6 Remote Play 报文 (%s/%u)", nxt == 6 ? "TCP" : "UDP", dport6 ? dport6 : sport6);
                        emit_event("{\"type\":\"notice\",\"code\":\"ipv6_detected\"}");
                    }
                }

                if (g_debug_mode && (from_portal6 || from_ps56 || to_ps56 || to_portal6 || is_rp6)) {
                    uint32_t *cnt_ptr = (watch_phase == WATCH_ACTIVE_BURST) ? &bstat.dbg_ipv6_logged : &dbg_idle_ipv6_logged;
                    uint32_t cap_cnt = (watch_phase == WATCH_ACTIVE_BURST) ? 16U : 8U;
                    if (*cnt_ptr < cap_cnt) {
                        (*cnt_ptr)++;
                        char smac[18], dmac[18];
                        format_mac_str(eth->src, smac);
                        format_mac_str(eth->dst, dmac);
                        debug_log("RX IPv6 (0x86DD) nxt=%u sport=%u dport=%u len=%zu src=%s dst=%s phase=%d",
                                  nxt, sport6, dport6, pkt_len, smac, dmac, (int)watch_phase);
                    }
                }
                continue;
            }

            if (etype != 0x0800) continue;
            if (pkt_len < sizeof(struct eth_header) + sizeof(struct ip_header)) continue;

            struct ip_header *ip = (struct ip_header *)(pkt + sizeof(struct eth_header));
            if ((ip->ihl_ver >> 4) != 4) continue;
            size_t ip_hl = (ip->ihl_ver & 0x0F) * 4;
            size_t ip_tot = ntohs(ip->tot_len);
            if (ip_hl < 20 || ip_tot < ip_hl || pkt_len < sizeof(struct eth_header) + ip_tot) continue;

            if (g_portal_ip && ip->saddr == g_portal_ip && !g_has_portal_mac && !g_bound_portal_mac) {
                if (!g_has_ps5_mac || memcmp(eth->src, g_ps5_mac, 6) != 0) {
                    memcpy(g_portal_mac, eth->src, 6);
                    g_has_portal_mac = 1;
                    portal_mac_logged = 1;
                    char mac_s[18];
                    format_mac_str(g_portal_mac, mac_s);
                    debug_log("从 IPv4 流量捕获 Portal MAC: %s", mac_s);
                    emit_event("{\"type\":\"peer_mac\",\"role\":\"portal\",\"mac\":\"%s\"}", mac_s);
                    if (g_has_ps5_mac && watch_phase == WATCH_ACTIVE_BURST) next_arp = 0.0;
                }
            } else if (g_watch_mode && g_has_portal_mac && memcmp(eth->src, g_portal_mac, 6) == 0 &&
                       ip->saddr != g_portal_ip && ip->saddr != g_ps5_ip &&
                       is_valid_host_in_subnet(ip->saddr, g_own_ip, g_own_netmask)) {
                char old_s[16], new_s[16];
                format_ip_str(g_portal_ip, old_s);
                format_ip_str(ip->saddr, new_s);
                g_portal_ip = ip->saddr;
                snprintf(portal_ip_str, sizeof(portal_ip_str), "%s", new_s);
                configure_bpf_filter_ex(g_bpf_fd, g_ps5_ip, g_portal_ip, 1, 1);
                if (watch_phase == WATCH_ACTIVE_BURST || watch_phase == WATCH_STREAMING) {
                    refresh_kernel_ip_bypass();
                    save_restore_state();
                    next_arp = 0.0;
                }
                debug_log("从 IPv4 检测到 Portal IP 变更为 %s (原 %s)", new_s, old_s);
                emit_event("{\"type\":\"ip_updated\",\"role\":\"portal\",\"ip\":\"%s\",\"old_ip\":\"%s\"}", new_s, old_s);
            }
            if (g_ps5_ip && ip->saddr == g_ps5_ip && !g_has_ps5_mac && !g_bound_ps5_mac) {
                if (!g_has_portal_mac || memcmp(eth->src, g_portal_mac, 6) != 0) {
                    memcpy(g_ps5_mac, eth->src, 6);
                    g_has_ps5_mac = 1;
                    ps5_mac_logged = 1;
                    char mac_s[18];
                    format_mac_str(g_ps5_mac, mac_s);
                    debug_log("从 IPv4 流量捕获 PS5 MAC: %s", mac_s);
                    emit_event("{\"type\":\"peer_mac\",\"role\":\"ps5\",\"mac\":\"%s\"}", mac_s);
                    if (g_has_portal_mac && watch_phase == WATCH_ACTIVE_BURST) next_arp = 0.0;
                }
            }

            /* 非 Portal -> PS5 透明救护：若路由器 ARP 窥探导致外网/PSN 回包误发到本机 MAC，全阶段原样二层直转给 PS5 并纠偏来源设备 */
            int collateral_to_ps5 = (memcmp(eth->dst, g_own_mac, 6) == 0 && g_has_ps5_mac &&
                                     g_ps5_ip && ip->daddr == g_ps5_ip &&
                                     ip->saddr != g_portal_ip && ip->saddr != g_own_ip && ip->saddr != g_ps5_ip &&
                                     memcmp(eth->src, g_ps5_mac, 6) != 0 &&
                                     (!g_has_portal_mac || memcmp(eth->src, g_portal_mac, 6) != 0));
            if (collateral_to_ps5) {
                uint8_t orig_src_mac[6];
                memcpy(orig_src_mac, eth->src, 6);
                uint32_t orig_saddr = ip->saddr;
                uint8_t orig_proto = ip->proto;
                forward_out_frame_ex(pkt, sizeof(struct eth_header) + ip_tot, 0, now, NULL, NULL, NULL);
                collateral_ps5_total++;
                if (watch_phase == WATCH_ACTIVE_BURST) {
                    bstat.collateral_ps5_cnt++;
                }
                uint32_t heal_tpa = is_valid_host_in_subnet(orig_saddr, g_own_ip, g_own_netmask)
                                    ? orig_saddr : g_gateway_ip;
                memcpy(g_collateral_peer_mac, orig_src_mac, 6);
                g_collateral_peer_ip = heal_tpa;
                g_has_collateral_peer = 1;
                if (now - last_collateral_heal_at >= 0.5) {
                    last_collateral_heal_at = now;
                    send_arp_heal_peer_for_ps5(g_bpf_fd, orig_src_mac, heal_tpa);
                }
                if (g_debug_mode && (collateral_ps5_total <= 8 || (collateral_ps5_total % 50) == 0)) {
                    char smac[18], sip[16];
                    format_mac_str(orig_src_mac, smac);
                    format_ip_str(orig_saddr, sip);
                    debug_log("透明放行非 Portal -> PS5 流量 (src_mac=%s ip=%s -> PS5 proto=%u ip_tot=%zu total=%llu)",
                              smac, sip, orig_proto, ip_tot, (unsigned long long)collateral_ps5_total);
                }
                continue;
            }

            if (g_watch_mode && watch_phase != WATCH_ACTIVE_BURST && watch_phase != WATCH_STREAMING) {
                /* 全时段零黑洞保护：若 Portal 侧仍有残留 ARP 缓存将 Portal->PS5 单播发往本机 MAC，始终无损二层直转至 PS5 并补发 GARP+Reply */
                int stale_to_self = (memcmp(eth->dst, g_own_mac, 6) == 0 && g_has_ps5_mac &&
                                     g_portal_ip && g_ps5_ip && ip->saddr == g_portal_ip && ip->daddr == g_ps5_ip);
                if (stale_to_self) {
                    forward_out_frame_ex(pkt, sizeof(struct eth_header) + ip_tot, 0, now, NULL, NULL, NULL);
                    idle_rescued_cnt++;
                    if (watch_phase == WATCH_IDLE && now < post_handoff_until) {
                        continue;
                    }
                    if (watch_phase == WATCH_IDLE && g_has_portal_mac && (now - last_stale_heal_at >= 2.0)) {
                        last_stale_heal_at = now;
                        send_arp_heal_portal(g_bpf_fd, 0, 1);
                        debug_log("WATCH_IDLE 无损直转残留发往本机 MAC 的 Portal->PS5 包 (proto=%u ip_tot=%zu rescued=%llu)，已补发 GARP+Reply",
                                  ip->proto, ip_tot, (unsigned long long)idle_rescued_cnt);
                    }
                }
                int stale_in_to_self = (!g_mode_nat && memcmp(eth->dst, g_own_mac, 6) == 0 && g_has_portal_mac &&
                                        g_portal_ip && g_ps5_ip && ip->saddr == g_ps5_ip && ip->daddr == g_portal_ip);
                if (stale_in_to_self) {
                    memcpy(eth->dst, g_portal_mac, 6);
                    memcpy(eth->src, g_own_mac, 6);
                    ssize_t nw = platform_write_frame(g_bpf_fd, pkt, sizeof(struct eth_header) + ip_tot);
                    if (nw > 0) {
                        idle_rescued_cnt++;
                    }
                    if (watch_phase == WATCH_PREFLIGHT) {
                        ps5_liveness_ok = 1;
                    }
                    if (watch_phase == WATCH_IDLE && now < post_handoff_until) {
                        continue;
                    }
                    if (watch_phase == WATCH_IDLE && (now - last_stale_in_heal_at >= 2.0)) {
                        last_stale_in_heal_at = now;
                        send_arp_heal_ps5_only(g_bpf_fd);
                        debug_log("WATCH_IDLE 无损直转残留发往本机 MAC 的 PS5->Portal 包 (proto=%u ip_tot=%zu rescued=%llu)，已补发 PS5 ARP 纠偏",
                                  ip->proto, ip_tot, (unsigned long long)idle_rescued_cnt);
                    }
                    continue;
                }

                /* 旁路待命或预检窗口：识别 UDP 9302/9297/67/9296 与 TCP 9295 触发信号 */
                int src_is_portal = ((g_portal_ip && ip->saddr == g_portal_ip) ||
                                     (g_has_portal_mac && memcmp(eth->src, g_portal_mac, 6) == 0));
                int src_is_ps5 = (g_ps5_ip && ip->saddr == g_ps5_ip &&
                                  (!g_has_ps5_mac || memcmp(eth->src, g_ps5_mac, 6) == 0));
                if (src_is_ps5 && watch_phase == WATCH_PREFLIGHT) {
                    ps5_liveness_ok = 1;
                }
                if (ip->proto == IPPROTO_UDP && (ntohs(ip->frag_off) & 0x1FFF) == 0 && ip_tot >= ip_hl + sizeof(struct udp_header)) {
                    struct udp_header *udp = (struct udp_header *)((uint8_t *)ip + ip_hl);
                    uint16_t dport = ntohs(udp->dest);
                    size_t udp_len = ntohs(udp->len);
                    const uint8_t *udp_payload = (const uint8_t *)udp + sizeof(struct udp_header);
                    size_t udp_plen = (udp_len >= sizeof(struct udp_header) && ip_hl + udp_len <= ip_tot)
                                      ? (udp_len - sizeof(struct udp_header)) : 0;

                    if (watch_phase == WATCH_IDLE) {
                        int ddp_trigger = (dport == 9302 && src_is_portal && is_ddp_9302_payload(udp_payload, udp_plen));
                        int wakeup_trigger = (dport == 9297 && src_is_portal);
                        int dhcp_via_opt50 = 0;
                        const uint8_t *dhcp_chaddr = NULL;
                        int dhcp_match = (dport == 67 && udp_plen >= 240 &&
                                          dhcp_packet_matches_portal(udp_payload, udp_plen, eth->src, &dhcp_via_opt50, &dhcp_chaddr));
                        if (dhcp_match && !g_has_portal_mac && !g_bound_portal_mac &&
                            memcmp(eth->src, g_own_mac, 6) != 0 && !(eth->src[0] & 0x01U) &&
                            (!g_has_ps5_mac || memcmp(eth->src, g_ps5_mac, 6) != 0)) {
                            memcpy(g_portal_mac, eth->src, 6);
                            g_has_portal_mac = 1;
                            portal_mac_logged = 1;
                            char mac_s[18];
                            format_mac_str(g_portal_mac, mac_s);
                            debug_log("从 DHCP 请求捕获 Portal MAC: %s", mac_s);
                            emit_event("{\"type\":\"peer_mac\",\"role\":\"portal\",\"mac\":\"%s\"}", mac_s);
                        }
                        int dhcp_wake = 0;
#ifdef PORTAL_ROLE_BYPASS
                        dhcp_wake = (dhcp_match && (last_portal_seen_at < 0.0 || (now - last_portal_seen_at >= 60.0)));
                        if (src_is_portal || dhcp_match) last_portal_seen_at = now;
#else
                        (void)dhcp_match;
#endif
                        int takion_trigger = (dport == 9296 && src_is_portal && g_ps5_ip && ip->daddr == g_ps5_ip &&
                                              !stale_to_self && now >= watch_cooldown_until);

                        int explicit_sig = (takion_trigger || ddp_trigger || wakeup_trigger);
                        if (now >= post_handoff_until && (explicit_sig || (dhcp_wake && now >= watch_cooldown_until))) {
                            double win = explicit_sig ? 20.0 : 4.0;
                            watch_phase = WATCH_PREFLIGHT;
                            idle_heal_remaining = 0;
                            ps5_liveness_ok = (takion_trigger && g_has_ps5_mac && g_has_portal_mac) ? 1 : 0;
                            preflight_is_explicit = explicit_sig ? 1 : 0;
                            preflight_started_at = now;
                            preflight_deadline = now + win;
                            preflight_next_probe = 0.0;
                            debug_log("UDP/%u 触发 WATCH_PREFLIGHT (ddp=%d wakeup=%d dhcp=%d takion=%d fast_ready=%d win=%.1fs)",
                                      dport, ddp_trigger, wakeup_trigger, dhcp_wake, takion_trigger, ps5_liveness_ok, win);
                            if (preflight_is_explicit && !ps5_liveness_ok) {
                                emit_event("{\"type\":\"preflight\",\"seconds\":%d}", (int)win);
                            }
                        }
                    } else {
#ifdef PORTAL_ROLE_BYPASS
                        if (src_is_portal) last_portal_seen_at = now;
#endif
                        if (watch_phase == WATCH_PREFLIGHT && !preflight_is_explicit &&
                            ((dport == 9302 && is_ddp_9302_payload(udp_payload, udp_plen)) || dport == 9297 || dport == 9296) &&
                            src_is_portal) {
                            preflight_is_explicit = 1;
                            if (preflight_deadline < preflight_started_at + 20.0) {
                                preflight_deadline = preflight_started_at + 20.0;
                            }
                            if (!ps5_liveness_ok) {
                                emit_event("{\"type\":\"preflight\",\"seconds\":20}");
                            }
                        }
                    }
                } else if (ip->proto == IPPROTO_TCP && (ntohs(ip->frag_off) & 0x1FFF) == 0 && ip_tot >= ip_hl + 4) {
                    const uint8_t *tcp_bytes = (const uint8_t *)ip + ip_hl;
                    uint16_t dport = (uint16_t)(((uint16_t)tcp_bytes[2] << 8) | tcp_bytes[3]);
                    uint8_t tcp_flags = (ip_tot >= ip_hl + 14) ? tcp_bytes[13] : 0x02U;
                    int is_syn = ((tcp_flags & 0x02U) != 0) && ((tcp_flags & 0x10U) == 0);
                    int is_fin_rst = ((tcp_flags & 0x05U) != 0);

                    if (watch_phase == WATCH_IDLE && now >= post_handoff_until &&
                        dport == 9295 && src_is_portal && g_ps5_ip && ip->daddr == g_ps5_ip) {
#ifdef PORTAL_ROLE_BYPASS
                        last_portal_seen_at = now;
#endif
                        if (is_syn || (!stale_to_self && !is_fin_rst && now >= watch_cooldown_until)) {
                            char flg_s[32];
                            format_tcp_flags(tcp_flags, flg_s);
                            watch_phase = WATCH_PREFLIGHT;
                            idle_heal_remaining = 0;
                            ps5_liveness_ok = (g_has_ps5_mac && g_has_portal_mac) ? 1 : 0;
                            preflight_is_explicit = 1;
                            preflight_started_at = now;
                            preflight_deadline = now + 20.0;
                            preflight_next_probe = 0.0;
                            debug_log("TCP/9295 触发 WATCH_PREFLIGHT (flags=%s syn=%d stale=%d fast_ready=%d win=20s)",
                                      flg_s, is_syn, stale_to_self, ps5_liveness_ok);
                            if (!ps5_liveness_ok) {
                                emit_event("{\"type\":\"preflight\",\"seconds\":20}");
                            } else if (validate_distinct_macs() == 0) {
                                break;
                            }
                        } else if (g_debug_mode && dbg_idle_tcp_ignored < 12U) {
                            char flg_s[32];
                            format_tcp_flags(tcp_flags, flg_s);
                            dbg_idle_tcp_ignored++;
                            debug_log("WATCH_IDLE 忽略非新建 TCP/9295 报文 (flags=%s stale_to_self=%d cooldown_rem=%.1fs)",
                                      flg_s, stale_to_self, watch_cooldown_until > now ? (watch_cooldown_until - now) : 0.0);
                        }
                    } else if (watch_phase == WATCH_PREFLIGHT && !preflight_is_explicit &&
                               dport == 9295 && src_is_portal && g_ps5_ip && ip->daddr == g_ps5_ip) {
#ifdef PORTAL_ROLE_BYPASS
                        last_portal_seen_at = now;
#endif
                        preflight_is_explicit = 1;
                        if (preflight_deadline < preflight_started_at + 20.0) {
                            preflight_deadline = preflight_started_at + 20.0;
                        }
                        if (!ps5_liveness_ok) {
                            emit_event("{\"type\":\"preflight\",\"seconds\":20}");
                        }
#ifdef PORTAL_ROLE_BYPASS
                    } else if (src_is_portal) {
                        last_portal_seen_at = now;
#endif
                    }
                }
                continue;
            }

            if (memcmp(eth->dst, g_own_mac, 6) != 0) {
                if (watch_phase == WATCH_ACTIVE_BURST && ip->proto == IPPROTO_UDP &&
                    (ntohs(ip->frag_off) & 0x1FFF) == 0 && ip_tot >= ip_hl + sizeof(struct udp_header)) {
                    const struct udp_header *budp = (const struct udp_header *)((const uint8_t *)ip + ip_hl);
                    size_t budp_len = ntohs(budp->len);
                    const uint8_t *bpayload = (const uint8_t *)budp + sizeof(struct udp_header);
                    size_t bplen = (budp_len >= sizeof(struct udp_header) && ip_hl + budp_len <= ip_tot)
                                   ? (budp_len - sizeof(struct udp_header)) : 0;
                    if (ntohs(budp->dest) == 9302 &&
                        is_ddp_9302_payload(bpayload, bplen) &&
                        ((g_portal_ip && ip->saddr == g_portal_ip) ||
                         (g_has_portal_mac && memcmp(eth->src, g_portal_mac, 6) == 0))) {
                        bstat.bcast_ddp_cnt++;
                        promote_weak_burst(&burst_is_weak, &burst_deadline, &bstat, now, "UDP/9302 DDP");
                        if (g_debug_mode && bstat.bcast_ddp_cnt <= 4U) {
                            debug_log("RX 广播 UDP/9302 (Portal 搜索 PS5 #%llu)",
                                      (unsigned long long)bstat.bcast_ddp_cnt);
                        }
                    }
                }
                continue;
            }

            int is_out = (g_portal_ip && g_ps5_ip &&
                          ip->saddr == g_portal_ip && ip->daddr == g_ps5_ip &&
                          (!g_has_portal_mac || memcmp(eth->src, g_portal_mac, 6) == 0));
            int is_in = 0;
            if (g_mode_nat) {
                is_in = (g_own_ip && g_ps5_ip &&
                         ip->saddr == g_ps5_ip && ip->daddr == g_own_ip &&
                         (!g_has_ps5_mac || memcmp(eth->src, g_ps5_mac, 6) == 0));
            } else {
                is_in = (g_portal_ip && g_ps5_ip &&
                         ip->saddr == g_ps5_ip && ip->daddr == g_portal_ip &&
                         (!g_has_ps5_mac || memcmp(eth->src, g_ps5_mac, 6) == 0));
            }
            if (!is_out && !is_in) continue;

            if (is_out && ip->proto == IPPROTO_UDP && (ntohs(ip->frag_off) & 0x3FFF) != 0) {
                if (!frag_info_announced && (ntohs(ip->frag_off) & 0x1FFF) == 0 && ip_tot >= ip_hl + sizeof(struct udp_header)) {
                    struct udp_header *frag_udp = (struct udp_header *)((uint8_t *)ip + ip_hl);
                    if (ntohs(frag_udp->dest) == 9296) {
                        frag_info_announced = 1;
                        debug_log("检测到分片 UDP/9296 握手包，已启用 IP 分片重组");
                    }
                }
                int was_mutated = first_mutated_announced;
                uint64_t prev_unmatched = unmatched_9296_large_out;
                uint64_t prev_fwd = fwd_out;
                handle_fragmented_udp_out(
                    pkt, sizeof(struct eth_header) + ip_tot, ip, ip_hl, ip_tot,
                    now, profile_num, seen_seqs, &unique_seqs,
                    &first_mutated_announced, &first_mutated_at,
                    &conf, &streaminfo_at,
                    &unmatched_9296_large_out, first_unmatched_diag, sizeof(first_unmatched_diag),
                    &fwd_out, &write_err_cnt, &last_write_errno
                );
                if (fwd_out > prev_fwd) {
                    uint64_t delta_fwd = fwd_out - prev_fwd;
                    last_stream_udp9296_at = now;
                    stream_silence_probe_stage = 0;
                    if (handoff_draining) {
                        handoff_last_pkt_at = now;
                    }
                    if (watch_phase == WATCH_STREAMING) {
                        stream_pkts_out += delta_fwd;
                    } else {
                        bstat.fwd_out += delta_fwd;
                        bstat.udp9296_cnt++;
                        bstat.udp9296_large_cnt++;
                        bstat.last_udp9296_at = now;
                        if (bstat.first_udp9296_at == 0.0) bstat.first_udp9296_at = now;
                        note_burst_fwd_out(&first_out_seen, &bstat, &burst_is_weak, &burst_deadline, now, "分片 UDP/9296");
                    }
                }
                if (unmatched_9296_large_out > prev_unmatched && strncmp(first_unmatched_diag, "firmware_layout", 15) == 0) {
                    firmware_layout_mismatch = 1;
                    if (!firmware_event_emitted) {
                        firmware_event_emitted = 1;
                        emit_event("{\"type\":\"firmware_layout_changed\"}");
                    }
                }
                if (!was_mutated && first_mutated_announced) {
                    emit_event("{\"type\":\"stream_enhanced\",\"bitrate\":%s,\"fragmented\":1}", profile_num);
                }
                continue;
            }

            if (ip->proto == IPPROTO_TCP && ip_tot >= ip_hl + 4) {
                const uint8_t *tcp_b = (const uint8_t *)ip + ip_hl;
                uint16_t tcp_sport = (uint16_t)(((uint16_t)tcp_b[0] << 8) | tcp_b[1]);
                uint16_t tcp_dport = (uint16_t)(((uint16_t)tcp_b[2] << 8) | tcp_b[3]);
                uint8_t tcp_flags = (ip_tot >= ip_hl + 14) ? tcp_b[13] : 0U;
                size_t tcp_hl = (ip_tot >= ip_hl + 20) ? ((size_t)(tcp_b[12] >> 4) * 4) : 20U;
                size_t tcp_plen = (tcp_hl >= 20 && ip_tot > ip_hl + tcp_hl) ? (ip_tot - ip_hl - tcp_hl) : 0U;
                if (is_out && tcp_dport == 9295) {
                    if (watch_phase == WATCH_STREAMING) {
                        if ((tcp_flags & 0x02U) && !(tcp_flags & 0x10U)) {
                            watch_phase = WATCH_ACTIVE_BURST;
                            burst_is_weak = 0;
                            burst_deadline = now + 120.0;
                            first_mutated_announced = 0;
                            first_mutated_at = 0.0;
                            first_out_seen = 0;
                            first_in_seen = 0;
                            direct_in_warned = 0;
                            frag_info_announced = 0;
                            unmatched_9296_large_out = 0;
                            debug_udp9296_out_cnt = 0;
                            firmware_layout_mismatch = 0;
                            firmware_event_emitted = 0;
                            first_unmatched_diag[0] = '\0';
                            unique_seqs = 0;
                            stream_ctrl_fin_at = 0.0;
                            memset(&conf, 0, sizeof(conf));
                            conf.confirm_threshold = confirm_target;
                            reset_burst_diag_stats(&bstat, now);
                            memset(&wtrp, 0, sizeof(wtrp));
                            reset_frag_slots();
                            emit_event("{\"type\":\"state\",\"state\":\"bursting\",\"seconds\":120}");
                            debug_log("WATCH_STREAMING 捕获新建 TCP/9295 SYN，无缝重入 WATCH_ACTIVE_BURST");
                        } else if ((tcp_flags & 0x05U) != 0 && stream_ctrl_fin_at == 0.0) {
                            stream_ctrl_fin_at = now;
                            debug_log("WATCH_STREAMING 捕获 Portal->PS5 TCP/9295 断开标志 (flags=0x%02x)", tcp_flags);
                        }
                    } else {
                        bstat.tcp9295_cnt++;
                        bstat.last_tcp9295_at = now;
                        if ((tcp_flags & 0x02U) && !(tcp_flags & 0x10U)) {
                            bstat.tcp9295_syn_cnt++;
                            if (watch_phase == WATCH_ACTIVE_BURST) {
                                promote_weak_burst(&burst_is_weak, &burst_deadline, &bstat, now, "TCP/9295 SYN");
                            }
                        } else if (watch_phase == WATCH_ACTIVE_BURST && tcp_plen > 0) {
                            promote_weak_burst(&burst_is_weak, &burst_deadline, &bstat, now, "TCP/9295 数据");
                        }
                        if (g_mode_nat && watch_phase == WATCH_ACTIVE_BURST) {
                            if (tcp_plen >= 27 && ip_tot >= ip_hl + 20 &&
                                memcmp(tcp_b + tcp_hl, "GET /sie/ps5/wtrp/sess/init", 27) == 0) {
                                int nat_p = nat_alloc_or_lookup_outbound_ex(
                                    &g_nat_table, IPPROTO_TCP, tcp_sport, tcp_dport,
                                    0, 0, 0, 0, 0, now, engine_is_nat_port_idx_reserved, 0);
                                if (nat_p >= NAT_PORT_BASE && (!wtrp.active || wtrp.portal_sport != tcp_sport)) {
                                    uint32_t seq_h = ((uint32_t)tcp_b[4] << 24) | ((uint32_t)tcp_b[5] << 16) |
                                                     ((uint32_t)tcp_b[6] << 8) | tcp_b[7];
                                    uint32_t ack_h = ((uint32_t)tcp_b[8] << 24) | ((uint32_t)tcp_b[9] << 16) |
                                                     ((uint32_t)tcp_b[10] << 8) | tcp_b[11];
                                    wtrp.active = 1;
                                    wtrp.portal_sport = tcp_sport;
                                    wtrp.nat_sport = (uint16_t)nat_p;
                                    wtrp.portal_next_seq = seq_h + (uint32_t)tcp_plen;
                                    wtrp.ps5_seq = ack_h;
                                    wtrp.req_at = now;
                                }
                            } else if (wtrp.active && tcp_sport == wtrp.portal_sport && (tcp_flags & 0x05U) != 0) {
                                wtrp.active = 0;
                            }
                        }
                        if (g_debug_mode && bstat.dbg_tcp9295_logged < 40U) {
                            char flg_s[32];
                            format_tcp_flags(tcp_flags, flg_s);
                            bstat.dbg_tcp9295_logged++;
                            if (tcp_plen > 0 && ip_tot >= ip_hl + 20) {
                                uint32_t seq_h = ((uint32_t)tcp_b[4] << 24) | ((uint32_t)tcp_b[5] << 16) |
                                                 ((uint32_t)tcp_b[6] << 8) | tcp_b[7];
                                uint32_t ack_h = ((uint32_t)tcp_b[8] << 24) | ((uint32_t)tcp_b[9] << 16) |
                                                 ((uint32_t)tcp_b[10] << 8) | tcp_b[11];
                                char preview[224];
                                debug_format_tcp9295_preview(tcp_b + tcp_hl, tcp_plen, preview, sizeof(preview));
                                debug_log("RX TCP/9295 #%u Portal->PS5 sport=%u flags=%s ip_tot=%zu plen=%zu seq=%u ack=%u data=[%s]",
                                          bstat.dbg_tcp9295_logged, tcp_sport, flg_s, ip_tot, tcp_plen, seq_h, ack_h, preview);
                            } else {
                                debug_log("RX TCP/9295 #%u Portal->PS5 sport=%u flags=%s ip_tot=%zu",
                                          bstat.dbg_tcp9295_logged, tcp_sport, flg_s, ip_tot);
                            }
                        }
                    }
                } else if (is_in && tcp_sport == 9295) {
                    if (watch_phase == WATCH_STREAMING) {
                        if ((tcp_flags & 0x05U) != 0 && stream_ctrl_fin_at == 0.0) {
                            stream_ctrl_fin_at = now;
                            debug_log("WATCH_STREAMING 捕获 PS5->Portal TCP/9295 断开标志 (flags=0x%02x)", tcp_flags);
                        }
                    } else {
                        bstat.tcp9295_in_cnt++;
                        if (g_mode_nat && watch_phase == WATCH_ACTIVE_BURST && wtrp.active &&
                            tcp_dport == wtrp.nat_sport && (tcp_plen > 0 || (tcp_flags & 0x05U) != 0)) {
                            wtrp.active = 0;
                        }
                        if (g_debug_mode && bstat.dbg_tcp9295_logged < 40U) {
                            char flg_s[32];
                            format_tcp_flags(tcp_flags, flg_s);
                            bstat.dbg_tcp9295_logged++;
                            if (tcp_plen > 0 && ip_tot >= ip_hl + 20) {
                                uint32_t seq_h = ((uint32_t)tcp_b[4] << 24) | ((uint32_t)tcp_b[5] << 16) |
                                                 ((uint32_t)tcp_b[6] << 8) | tcp_b[7];
                                uint32_t ack_h = ((uint32_t)tcp_b[8] << 24) | ((uint32_t)tcp_b[9] << 16) |
                                                 ((uint32_t)tcp_b[10] << 8) | tcp_b[11];
                                char preview[224];
                                debug_format_tcp9295_preview(tcp_b + tcp_hl, tcp_plen, preview, sizeof(preview));
                                debug_log("RX TCP/9295 #%u PS5->Portal dport=%u flags=%s ip_tot=%zu plen=%zu seq=%u ack=%u data=[%s]",
                                          bstat.dbg_tcp9295_logged, tcp_dport, flg_s, ip_tot, tcp_plen, seq_h, ack_h, preview);
                            } else {
                                debug_log("RX TCP/9295 #%u PS5->Portal dport=%u flags=%s ip_tot=%zu",
                                          bstat.dbg_tcp9295_logged, tcp_dport, flg_s, ip_tot);
                            }
                        }
                    }
                } else if (is_out && watch_phase != WATCH_STREAMING) {
                    bstat.other_proto_cnt++;
                }
            } else if (is_out && ip->proto != IPPROTO_UDP && watch_phase != WATCH_STREAMING) {
                bstat.other_proto_cnt++;
            }

            if (ip->proto == IPPROTO_UDP && (ntohs(ip->frag_off) & 0x3FFF) == 0 && ip_tot >= ip_hl + sizeof(struct udp_header)) {
                struct udp_header *udp = (struct udp_header *)((uint8_t *)ip + ip_hl);
                uint16_t sport = ntohs(udp->source);
                uint16_t dport = ntohs(udp->dest);
                size_t udp_len = ntohs(udp->len);
                if (udp_len >= sizeof(struct udp_header) && ip_hl + udp_len <= ip_tot) {
                    uint8_t *payload = (uint8_t *)udp + sizeof(struct udp_header);
                    size_t payload_len = udp_len - sizeof(struct udp_header);

                    if (is_out && dport == 9296) {
                        last_stream_udp9296_at = now;
                        stream_silence_probe_stage = 0;
                        if (watch_phase != WATCH_STREAMING) {
                            bstat.udp9296_cnt++;
                            bstat.last_udp9296_at = now;
                            if (bstat.first_udp9296_at == 0.0) bstat.first_udp9296_at = now;
                            if (watch_phase == WATCH_ACTIVE_BURST) {
                                promote_weak_burst(&burst_is_weak, &burst_deadline, &bstat, now, "UDP/9296");
                            }
                            if (payload_len < 32) {
                                bstat.udp9296_short_cnt++;
                                if (g_debug_mode && bstat.dbg_udp9296_short_logged < 10U) {
                                    char hex_buf[128];
                                    bstat.dbg_udp9296_short_logged++;
                                    debug_hex_prefix(payload, payload_len, hex_buf, sizeof(hex_buf));
                                    debug_log("RX UDP/9296 短包 #%u sport=%u plen=%zu hex=[%s]",
                                              bstat.dbg_udp9296_short_logged, sport, payload_len, hex_buf);
                                }
                            } else if (payload_len < 1000) {
                                bstat.udp9296_mid_cnt++;
                            } else {
                                bstat.udp9296_large_cnt++;
                            }
                        }
                    } else if (is_out && watch_phase != WATCH_STREAMING) {
                        if (dport == 9302 && is_ddp_9302_payload(payload, payload_len)) {
                            bstat.bcast_ddp_cnt++;
                            if (watch_phase == WATCH_ACTIVE_BURST) {
                                promote_weak_burst(&burst_is_weak, &burst_deadline, &bstat, now, "单播 UDP/9302 DDP");
                            }
                        } else {
                            bstat.udp_other_cnt++;
                            record_other_udp_port(&bstat, dport);
                            if (g_debug_mode && bstat.dbg_udp_other_logged < 15U) {
                                char hex_buf[128];
                                bstat.dbg_udp_other_logged++;
                                debug_hex_prefix(payload, payload_len, hex_buf, sizeof(hex_buf));
                                debug_log("RX UDP 其他端口 #%u Portal->PS5 %u->%u plen=%zu hex=[%s]",
                                          bstat.dbg_udp_other_logged, sport, dport, payload_len, hex_buf);
                            }
                        }
                    }

                    size_t min_mutate_plen = (watch_phase == WATCH_STREAMING) ? 200U : 32U;
                    if (is_out && dport == 9296 && payload_len >= min_mutate_plen) {
                        char diag_buf[160] = "";
                        int should_log_pkt = (g_debug_mode && watch_phase != WATCH_STREAMING && debug_udp9296_out_cnt < 40);
                        if (should_log_pkt) {
                            debug_udp9296_out_cnt++;
                            char hex_buf[128];
                            debug_hex_prefix(payload, payload_len, hex_buf, sizeof(hex_buf));
                            debug_log("RX UDP/9296 #%llu sport=%u ip_tot=%zu udp_len=%zu plen=%zu hex=[%s]",
                                      (unsigned long long)debug_udp9296_out_cnt, sport, ip_tot, udp_len, payload_len, hex_buf);
                        }
                        if (mutate_launchspec(payload, payload_len, profile_num, (payload_len >= 1000 || should_log_pkt) ? diag_buf : NULL, sizeof(diag_buf))) {
                            udp->check = 0;
                            udp->check = htons(udp_checksum(ip, udp, udp_len));
                            ip->check = 0;
                            ip->check = htons(calc_checksum(ip, ip_hl));

                            uint8_t seq_key[8];
                            memcpy(seq_key, payload + 1, 4);
                            memcpy(seq_key + 4, payload + 17, 4);
                            int already_seen = 0;
                            for (int s = 0; s < unique_seqs && s < MAX_SEEN_SEQS; s++) {
                                if (memcmp(seen_seqs[s], seq_key, 8) == 0) {
                                    already_seen = 1;
                                    break;
                                }
                            }
                            if (!already_seen) {
                                if (unique_seqs < MAX_SEEN_SEQS) {
                                    memcpy(seen_seqs[unique_seqs], seq_key, 8);
                                }
                                unique_seqs++;
                                conf.armed = 1;
                                conf.accepted = 0;
                                conf.streaming = 0;
                                conf.samples = 0;
                                streaminfo_at = 0.0;
                            }
                            if (!first_mutated_announced) {
                                first_mutated_announced = 1;
                                first_mutated_at = monotonic_seconds();
                                emit_event("{\"type\":\"stream_enhanced\",\"bitrate\":%s,\"fragmented\":0}", profile_num);
                                debug_log("已改写 LaunchSpec 目标码率为 %s Mbps", profile_num);
                                if (g_parent_pid < 1) {
                                    printf("[注入] 已将目标码率改为 %s Mbps。\n", profile_num);
                                    fflush(stdout);
                                }
                            }
                        } else if (watch_phase != WATCH_STREAMING) {
                            if (should_log_pkt && diag_buf[0]) {
                                debug_log("UDP/9296 #%llu 未命中 LaunchSpec (%s)",
                                          (unsigned long long)debug_udp9296_out_cnt, diag_buf);
                            }
                            if (payload_len >= 1000) {
                                unmatched_9296_large_out++;
                                if (!first_unmatched_diag[0] && diag_buf[0]) {
                                    snprintf(first_unmatched_diag, sizeof(first_unmatched_diag), "%s", diag_buf);
                                }
                                if (strncmp(diag_buf, "firmware_layout", 15) == 0) {
                                    firmware_layout_mismatch = 1;
                                    if (!firmware_event_emitted) {
                                        firmware_event_emitted = 1;
                                        emit_event("{\"type\":\"firmware_layout_changed\"}");
                                    }
                                }
                            }
                        }
                    } else if ((!g_mode_oneway || g_mode_nat) && is_in && sport == 9296 &&
                               (!g_mode_nat || (dport >= NAT_PORT_BASE && dport < NAT_PORT_BASE + NAT_PORT_COUNT))) {
                        int prev_streaming = conf.streaming;
                        observe_ps5_message(payload, payload_len, &conf);
                        if (!prev_streaming && conf.streaming) {
                            streaminfo_at = monotonic_seconds();
                        }
                    }
                }
            }

            if (is_out && g_has_ps5_mac) {
                size_t frame_len = sizeof(struct eth_header) + ip_tot;
                uint64_t prev_fwd_out = fwd_out;
                uint64_t prev_err_cnt = write_err_cnt;
                forward_out_frame_ex(pkt, frame_len, g_mode_nat, now, &fwd_out, &write_err_cnt, &last_write_errno);
                if (fwd_out > prev_fwd_out) {
                    int was_first_out = !first_out_seen;
                    if (handoff_draining) {
                        handoff_last_pkt_at = now;
                    }
                    if (watch_phase == WATCH_STREAMING) {
                        stream_pkts_out++;
                    } else {
                        bstat.fwd_out++;
                        note_burst_fwd_out(&first_out_seen, &bstat, &burst_is_weak, &burst_deadline, now, "Portal->PS5 首包");
                    }
                    if (was_first_out) {
                        first_out_seen = 1;
                        debug_log("已转发 Portal -> PS5 首包 (%sProto %u, %zu 字节)",
                                  g_mode_nat ? "兼容模式 · " : "", ip->proto, frame_len);
                    }
                } else if (write_err_cnt > prev_err_cnt && write_err_cnt <= 3) {
                    debug_log("转发写入失败 (Portal->PS5, %zu 字节, errno=%d: %s%s)",
                              frame_len, last_write_errno, strerror(last_write_errno),
                              (last_write_errno == EMSGSIZE) ? "；帧长超过网卡 MTU，请检查是否开启巨帧/GRO" : "");
                }
            } else if (g_mode_nat && is_in && g_has_portal_mac) {
                uint16_t frag_raw_in = ntohs(ip->frag_off);
                int frag_off_nz_in = (frag_raw_in & 0x1FFFU) != 0;
                int more_frags_in = (frag_raw_in & 0x2000U) != 0;
                if (ip->proto == IPPROTO_TCP || ip->proto == IPPROTO_UDP) {
                    uint16_t sport_in = 0, dport_in = 0;
                    uint8_t tcp_flags_in = 0;
                    size_t min_l4 = (ip->proto == IPPROTO_TCP) ? 20U : 8U;
                    if (frag_off_nz_in || ip_tot >= ip_hl + min_l4) {
                        if (!frag_off_nz_in) {
                            const uint8_t *l4_in = (const uint8_t *)ip + ip_hl;
                            sport_in = nat_read_be16(l4_in);
                            dport_in = nat_read_be16(l4_in + 2);
                            if (ip->proto == IPPROTO_TCP) {
                                tcp_flags_in = l4_in[13];
                            }
                        }
                        uint16_t orig_portal_port = 0;
                        if (nat_lookup_inbound(&g_nat_table, ip->proto, sport_in, dport_in,
                                               ip->id, frag_off_nz_in, more_frags_in, now,
                                               &orig_portal_port) == 0) {
                            if (ip->proto == IPPROTO_TCP && !frag_off_nz_in && (tcp_flags_in & 0x05U) != 0) {
                                nat_note_tcp_flags(&g_nat_table, 1, sport_in, dport_in, tcp_flags_in, now);
                            }
                            size_t frame_len = sizeof(struct eth_header) + ip_tot;
                            if (nat_rewrite_ipv4_frame(pkt, frame_len, g_own_mac, g_portal_mac,
                                                       g_ps5_ip, g_portal_ip,
                                                       0, 0, 1, orig_portal_port) == 0) {
                                ssize_t nw = platform_write_frame(g_bpf_fd, pkt, frame_len);
                                if (nw > 0) {
                                    fwd_in++;
                                    if (watch_phase == WATCH_STREAMING) {
                                        stream_pkts_in++;
                                        if (ip->proto == IPPROTO_UDP && (sport_in == 9296 || frag_off_nz_in)) {
                                            last_stream_udp9296_at = now;
                                            stream_silence_probe_stage = 0;
                                        }
                                    }
                                    if (!first_in_seen) {
                                        first_in_seen = 1;
                                        debug_log("已回转 PS5 -> Portal 首包 (兼容模式 · Proto %u, %zu 字节)", ip->proto, frame_len);
                                    }
                                } else {
                                    write_err_cnt++;
                                    last_write_errno = errno;
                                    if (write_err_cnt <= 3) {
                                        debug_log("转发写入失败 (PS5->Portal, %zu 字节, errno=%d: %s%s)",
                                                  frame_len, last_write_errno, strerror(last_write_errno),
                                                  (last_write_errno == EMSGSIZE) ? "；帧长超过网卡 MTU，请检查是否开启巨帧/GRO" : "");
                                    }
                                }
                            }
                        }
                    }
                }
            } else if (!g_mode_nat && is_in && g_has_portal_mac) {
                memcpy(eth->dst, g_portal_mac, 6);
                memcpy(eth->src, g_own_mac, 6);
                size_t frame_len = sizeof(struct eth_header) + ip_tot;
                ssize_t nw = platform_write_frame(g_bpf_fd, pkt, frame_len);
                if (nw > 0) {
                    fwd_in++;
                    if (watch_phase == WATCH_STREAMING) {
                        stream_pkts_in++;
                    }
                    if (handoff_draining) {
                        handoff_last_pkt_at = now;
                    }
                    if (!first_in_seen) {
                        first_in_seen = 1;
                        debug_log("已转发 PS5 -> Portal 首包 (Proto %u, %zu 字节)", ip->proto, frame_len);
                    }
                    if (g_mode_oneway) {
                        /* 路由器 ARP 学习或 Proxy ARP 可能把 PS5 回包误导至本机 MAC；先无损兜底转发再节流纠偏 */
                        g_direct_ps5_heal_needed = 1;
                        if (!direct_in_warned) {
                            direct_in_warned = 1;
                            debug_log("直连模式检测到 PS5 -> Portal 回包误发至本机，已自动兜底转发并纠偏 PS5 ARP");
                        }
                        if (now - last_direct_ps5_heal_at >= 1.5) {
                            last_direct_ps5_heal_at = now;
                            send_arp_heal_ps5_only(g_bpf_fd);
                            debug_log("直连模式已向 PS5 补发 ARP 纠偏 (fwd_in=%llu)", (unsigned long long)fwd_in);
                        }
                    }
                } else {
                    write_err_cnt++;
                    last_write_errno = errno;
                    if (write_err_cnt <= 3) {
                        debug_log("转发写入失败 (PS5->Portal, %zu 字节, errno=%d: %s%s)",
                                  frame_len, last_write_errno, strerror(last_write_errno),
                                  (last_write_errno == EMSGSIZE) ? "；帧长超过网卡 MTU，请检查是否开启巨帧/GRO" : "");
                    }
                }
            }

            if (!g_watch_mode && !g_mode_nat && conf.confirmed && !handoff_draining) {
                handoff_draining = 1;
                int heal_ps5 = (!g_mode_oneway || g_direct_ps5_heal_needed) ? 1 : 0;
                if (g_has_ps5_mac && g_has_portal_mac && g_ps5_ip && g_portal_ip) {
                    send_arp_heal_portal(g_bpf_fd, heal_ps5, 1);
                    if (g_has_collateral_peer) {
                        send_arp_heal_peer_for_ps5(g_bpf_fd, g_collateral_peer_mac, g_collateral_peer_ip);
                    }
                }
                handoff_next_heal_at = now + 0.25;
                handoff_deadline = now + 1.05;
                handoff_max_deadline = now + (g_mode_oneway ? 1.80 : 3.00);
                handoff_last_pkt_at = now;
                debug_log("已确认高码率协商，启动非阻塞 ARP 切回窗口 (1.05s, heal_ps5=%d)", heal_ps5);
            }
        }
    }

    free(bpf_buffer);
    restore_network_state(0);

    if (mac_conflict_aborted) {
        return 1;
    }
    if (g_watch_mode) {
        if (g_parent_pid < 1) {
            printf("[停止] 服务已停止\n");
            fflush(stdout);
        }
        return 0;
    }

    double target_mbps = conf.last_target_raw > 0 ? ((double)conf.last_target_raw / 1000000.0) : 0.0;
    const char *status_line;
    char status_buf[256];
    char inject_buf[256];
    const char *quality_line;
    int exit_code = 0;

    if (g_mode_nat && unique_seqs > 0) {
        printf("[成功] 兼容模式已完成 %s Mbps 串流会话并恢复网络。\n", profile_num);
        snprintf(status_buf, sizeof(status_buf), "%s Mbps Profile (兼容模式会话已完成)", profile_num);
        snprintf(inject_buf, sizeof(inject_buf), "已修改 %d 个序列启动包 (Offset %d · Hex %s)", unique_seqs, OFFSET, hex_bytes);
        status_line = status_buf;
        quality_line = conf.confirmed ? "连续捕获 3 次高码率回报 (Quality Confirmed)" : "兼容模式全链路转发";
        exit_code = 0;
    } else if (g_mode_oneway && unique_seqs > 0) {
        printf("[成功] 已写入 %s Mbps LaunchSpec 参数并保持视频直连。\n", profile_num);
        printf("[路由] 下行视频流全程直连 PS Portal，不经过中继节点中转；Portal 侧 ARP 已恢复。\n");
        snprintf(status_buf, sizeof(status_buf), "%s Mbps Profile (单向注入成功 · 视频流直连)", profile_num);
        snprintf(inject_buf, sizeof(inject_buf), "已修改 %d 个序列启动包 (Offset %d · Hex %s)", unique_seqs, OFFSET, hex_bytes);
        status_line = status_buf;
        quality_line = "直连模式 (视频流不经过中继节点)";
        exit_code = 0;
    } else if (unique_seqs > 0 && conf.confirmed) {
        double shown_mbps = target_mbps > 0.0 ? target_mbps : (atof(profile_num) * 0.97);
        printf("[成功] PS5 已确认并接受高码率协商。\n");
        printf("[路由] 局域网直连已恢复。\n");
        snprintf(status_buf, sizeof(status_buf), "%s Mbps Profile (PS5 上限: %.1f Mbps)", profile_num, shown_mbps);
        snprintf(inject_buf, sizeof(inject_buf), "已修改 %d 个序列启动包 (Offset %d · Hex %s)", unique_seqs, OFFSET, hex_bytes);
        status_line = status_buf;
        quality_line = "连续捕获 3 次高码率回报 (Quality Confirmed)";
        exit_code = 0;
    } else if (unique_seqs > 0 && early_direct_handoff) {
        printf("[成功] PS5 已确认接收握手并开播，已提前交还直连。\n");
        printf("[路由] 局域网直连已恢复。\n");
        if (target_mbps > 0.0) {
            snprintf(status_buf, sizeof(status_buf), "%s Mbps Profile (握手已接受 · 回报 %.1f Mbps · 已切直连)", profile_num, target_mbps);
        } else {
            snprintf(status_buf, sizeof(status_buf), "%s Mbps Profile (握手已接受 · 已提前交还直连)", profile_num);
        }
        snprintf(inject_buf, sizeof(inject_buf), "已修改 %d 个序列启动包 (Offset %d · Hex %s)", unique_seqs, OFFSET, hex_bytes);
        status_line = status_buf;
        quality_line = "已确认 Key Accepted & 开播，已提前恢复直连";
        exit_code = 0;
    } else if (unique_seqs > 0) {
        printf("[警告] 已发送码率修改包，但未收到 PS5 连续 3 次高码率确认。\n");
        if (target_mbps > 0.0) {
            snprintf(status_buf, sizeof(status_buf), "未确认目标码率 (注入已发送，PS5 回报: %.1f Mbps)", target_mbps);
        } else {
            snprintf(status_buf, sizeof(status_buf), "未确认目标码率 (未收到 PS5 回报)");
        }
        snprintf(inject_buf, sizeof(inject_buf), "已修改 %d 个序列启动包 (Offset %d · Hex %s)", unique_seqs, OFFSET, hex_bytes);
        status_line = status_buf;
        quality_line = "未满足连续 3 次高码率回报阈值";
        exit_code = 1;
    } else if (firmware_layout_mismatch) {
        printf("[警告] 检测到索尼新固件握手结构变更，已放行原版直连以保证正常连接。\n");
        status_line = "未修改 (检测到固件握手结构变更，已安全放行直连)";
        snprintf(inject_buf, sizeof(inject_buf), "固件模板未匹配，保留原包放行 (%s)", first_unmatched_diag);
        quality_line = "按原版码率直连";
        exit_code = 1;
    } else {
        printf("[失败] 未检测到 PS Portal 握手请求（可能处于休眠或未点击连接 PS5），本次未修改码率。\n");
        if (fwd_out == 0 && spoof_started_announced) {
            printf("[诊断] 本次未捕获到 Portal 转来的任何数据包，请检查路由器是否开启了「AP 隔离」「无线隔离」或「ARP 防护」。\n");
        }
        if (unmatched_9296_large_out > 0) {
            printf("[诊断] 捕获到 %llu 个 Portal->PS5 UDP/9296 大载荷包但未命中 LaunchSpec 模板 (%s)。\n",
                   (unsigned long long)unmatched_9296_large_out,
                   first_unmatched_diag[0] ? first_unmatched_diag : "未知原因");
        }
        status_line = "未生效 (未捕获到握手包，请唤醒 Portal 并点击连接 PS5)";
        snprintf(inject_buf, sizeof(inject_buf), "未检测到 LaunchSpec 启动包 (修改 0 个)");
        quality_line = "未收到 PS5 质量回报";
        exit_code = 1;
    }

    printf("----------------------------------------------------------------------\n");
    printf("【PS Portal 串流画质增强报告】\n");
    printf("├─ 协商状态: %s\n", status_line);
    if (g_mode_oneway) {
        printf("├─ 流量统计: 上行握手转发 %llu 包 (下行视频流全程直连不经 Mac)\n", (unsigned long long)fwd_out);
    } else {
        printf("├─ 流量统计: 下行转发 %llu 包 | 上行转发 %llu 包\n", (unsigned long long)fwd_in, (unsigned long long)fwd_out);
    }
    printf("├─ 启动注入: %s\n", inject_buf);
    printf("├─ 链路质量: %s\n", quality_line);
    if (write_err_cnt > 0) {
        printf("├─ 转发异常: BPF 写入失败 %llu 次 (errno=%d: %s)\n",
               (unsigned long long)write_err_cnt, last_write_errno, strerror(last_write_errno));
    }
    printf("└─ 引擎模式: " ENGINE_BACKEND_LABEL "（%s）\n",
           g_mode_nat ? "兼容模式" : (g_mode_oneway ? "直连模式" : "双向确认验证"));
    printf("----------------------------------------------------------------------\n");
    if (exit_code != 0) {
        printf("%s\n", unique_seqs > 0 ? "UNCONFIRMED: mutation sent without 3 high-bitrate confirmations." : "NOT APPLIED: no matching fresh handshake.");
    }
    fflush(stdout);
    return exit_code;
}
