/* SYNCED FROM portal-engine-core v0.2.1 — DO NOT EDIT DIRECTLY */
#ifndef SYSPULSE_PLATFORM_LINUX_H
#define SYSPULSE_PLATFORM_LINUX_H

#ifdef __linux__

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include <unistd.h>
#include <fcntl.h>
#include <signal.h>
#include <errno.h>
#include <limits.h>
#include <sys/types.h>
#include <sys/stat.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <sys/uio.h>
#include <sys/wait.h>
#include <net/if.h>
#include <netinet/in.h>
#include <arpa/inet.h>
#include <ifaddrs.h>
#include <linux/if_packet.h>
#include <linux/if_ether.h>
#include <linux/filter.h>

#ifndef PACKET_IGNORE_OUTGOING
#define PACKET_IGNORE_OUTGOING 23
#endif

#ifndef PACKET_QDISC_BYPASS
#define PACKET_QDISC_BYPASS 20
#endif

#ifndef PACKET_STATISTICS
#define PACKET_STATISTICS 6
#endif

#ifndef SO_SNDBUFFORCE
#define SO_SNDBUFFORCE 32
#endif

#ifndef SO_RCVBUFFORCE
#define SO_RCVBUFFORCE 33
#endif

#ifndef SIOCGIFMTU
#define SIOCGIFMTU 0x8921
#endif

#define LINUX_RX_BATCH 64
#define LINUX_RX_SLOT_BYTES 2048

#define LINUX_NAT_PORT_BASE 58001
#define LINUX_NAT_PORT_COUNT 64

struct bpf_hdr {
    uint32_t bh_caplen;
    uint32_t bh_datalen;
    uint16_t bh_hdrlen;
    uint16_t bh_pad;
};

struct linux_pkt_stats_compat {
    unsigned int tp_packets;
    unsigned int tp_drops;
};

#define BPF_WORDALIGN(x) (((x) + 3U) & ~3U)

static int g_linux_ifindex = 0;
static int g_linux_tx_fd = -1;
static int g_linux_if_mtu = 1500;
static uint64_t g_linux_rx_trunc_drops = 0;
static int g_linux_fwd_guard_installed = 0;
static int g_linux_orig_redir_all = -1;
static int g_linux_orig_redir_dev = -1;
static char g_linux_redir_dev_path[96] = "";
static char g_linux_guard_ps5[16] = "";
static char g_linux_guard_portal[16] = "";
static char g_linux_guard_own[16] = "";
static char g_linux_guard_desc[112] = "none";

static int g_linux_nat_ports_held = 0;
static int g_linux_nat_tcp_fds[LINUX_NAT_PORT_COUNT];
static int g_linux_nat_udp_fds[LINUX_NAT_PORT_COUNT];
static uint64_t g_linux_nat_port_mask = 0ULL;

static int linux_read_int_sysctl(const char *path, int *out_val) {
    int fd = open(path, O_RDONLY);
    if (fd < 0) return -1;
    char buf[32] = "";
    ssize_t n = read(fd, buf, sizeof(buf) - 1);
    close(fd);
    if (n <= 0) return -1;
    buf[n] = '\0';
    *out_val = atoi(buf);
    return 0;
}

static int linux_write_int_sysctl(const char *path, int val) {
    int fd = open(path, O_WRONLY);
    if (fd < 0) return -1;
    char buf[16];
    int len = snprintf(buf, sizeof(buf), "%d\n", val);
    ssize_t nw = write(fd, buf, (size_t)len);
    close(fd);
    return (nw == len) ? 0 : -1;
}

static int linux_run_cmd_quiet(const char *const argv[]) {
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
        execvp(argv[0], (char *const *)argv);
        _exit(127);
    }
    int status = 0;
    while (waitpid(pid, &status, 0) < 0) {
        if (errno != EINTR) return -1;
    }
    return WIFEXITED(status) ? WEXITSTATUS(status) : -1;
}

static int linux_get_if_mtu(void) {
    return g_linux_if_mtu;
}

static uint64_t linux_rx_trunc_drops(void) {
    return g_linux_rx_trunc_drops;
}

static const char *linux_guard_status_str(void) {
    return g_linux_guard_desc;
}

static void linux_release_nat_ports(void) {
    if (!g_linux_nat_ports_held) {
        g_linux_nat_port_mask = 0ULL;
        return;
    }
    for (int i = 0; i < LINUX_NAT_PORT_COUNT; i++) {
        if (g_linux_nat_tcp_fds[i] >= 0) {
            close(g_linux_nat_tcp_fds[i]);
            g_linux_nat_tcp_fds[i] = -1;
        }
        if (g_linux_nat_udp_fds[i] >= 0) {
            close(g_linux_nat_udp_fds[i]);
            g_linux_nat_udp_fds[i] = -1;
        }
    }
    g_linux_nat_ports_held = 0;
    g_linux_nat_port_mask = 0ULL;
}

/*
 * 兼容模式端口预留：在 g_own_ip 上绑定 TCP 与 UDP 58001..58064（不启用 SO_REUSEADDR），
 * 防止宿主机其他进程占用同一临时端口。若个别端口已被宿主机已有服务占用，自动在位图中跳过该槽位，
 * 避免 NAS host 网络模式下因单个随机临时端口冲突而启动失败。
 */
static int linux_reserve_nat_ports(uint32_t own_ip_net) {
    if (own_ip_net == 0) return -1;
    if (g_linux_nat_ports_held && g_linux_nat_port_mask != 0ULL) {
        return 0;
    }

    for (int i = 0; i < LINUX_NAT_PORT_COUNT; i++) {
        g_linux_nat_tcp_fds[i] = -1;
        g_linux_nat_udp_fds[i] = -1;
    }
    g_linux_nat_ports_held = 1;
    g_linux_nat_port_mask = 0ULL;

    int bound_pairs = 0;
    for (int i = 0; i < LINUX_NAT_PORT_COUNT; i++) {
        uint16_t port = (uint16_t)(LINUX_NAT_PORT_BASE + i);
        struct sockaddr_in sin;
        memset(&sin, 0, sizeof(sin));
        sin.sin_family = AF_INET;
        sin.sin_addr.s_addr = own_ip_net;
        sin.sin_port = htons(port);

        int tfd = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0);
        if (tfd < 0) continue;
        if (bind(tfd, (struct sockaddr *)&sin, sizeof(sin)) != 0) {
            close(tfd);
            continue;
        }

        int ufd = socket(AF_INET, SOCK_DGRAM | SOCK_CLOEXEC, 0);
        if (ufd < 0) {
            close(tfd);
            continue;
        }
        if (bind(ufd, (struct sockaddr *)&sin, sizeof(sin)) != 0) {
            close(ufd);
            close(tfd);
            continue;
        }

        g_linux_nat_tcp_fds[i] = tfd;
        g_linux_nat_udp_fds[i] = ufd;
        g_linux_nat_port_mask |= (1ULL << i);
        bound_pairs++;
    }

    if (bound_pairs < 16) {
        linux_release_nat_ports();
        return -1;
    }
    return bound_pairs;
}

static int linux_is_nat_port_idx_reserved(int idx) {
    if (idx < 0 || idx >= LINUX_NAT_PORT_COUNT) return 0;
    return ((g_linux_nat_port_mask >> idx) & 1ULL) ? 1 : 0;
}

/*
 * Linux 容器防双发、防 ICMP Redirect 与兼容模式端口隔离：
 * 1. 直连模式 (nat_mode=0)：当宿主机开启 ip_forward=1 时，在 PREROUTING(-450/-300) 与 FORWARD 拦截
 *    Portal <-> PS5 的内核三层旁路转发及 ICMP Redirect。
 * 2. 兼容模式 (nat_mode=1)：无论 ip_forward 为 0 或 1，均必须在 PREROUTING 与 INPUT 丢弃
 *    PS5 发往本机 58001-58064 的回包（AF_PACKET 已在更早阶段捕获该帧），杜绝宿主机协议栈向 PS5
 *    回发 TCP RST 或 ICMP Port Unreachable。
 */
static int linux_is_guard_still_present(int installed_kind, int nat_mode) {
    if (installed_kind == 1) {
        const char *const chk_nft[] = { "sh", "-c", "nft list table ip syspulse_portal >/dev/null 2>&1", NULL };
        return linux_run_cmd_quiet(chk_nft) == 0 ? 1 : 0;
    }
    if (installed_kind == 2) {
        const char *cmd = nat_mode
            ? "for bin in iptables iptables-legacy; do "
              "(which $bin >/dev/null 2>&1 || [ -x /usr/sbin/$bin ] || [ -x /sbin/$bin ]) || continue; "
              "($bin -C INPUT -j SYSPULSE_PORTAL_IN 2>/dev/null || $bin -t raw -C PREROUTING -j SYSPULSE_PORTAL_RAW 2>/dev/null) && exit 0; "
              "done; exit 1"
            : "for bin in iptables iptables-legacy; do "
              "(which $bin >/dev/null 2>&1 || [ -x /usr/sbin/$bin ] || [ -x /sbin/$bin ]) || continue; "
              "($bin -C FORWARD -j SYSPULSE_PORTAL 2>/dev/null || $bin -t raw -C PREROUTING -j SYSPULSE_PORTAL_RAW 2>/dev/null) && exit 0; "
              "done; exit 1";
        const char *const chk_ipt[] = { "sh", "-c", cmd, NULL };
        return linux_run_cmd_quiet(chk_ipt) == 0 ? 1 : 0;
    }
    if (installed_kind == 3) {
        int ip_fwd = 1;
        (void)linux_read_int_sysctl("/proc/sys/net/ipv4/ip_forward", &ip_fwd);
        return (ip_fwd == 0) ? 1 : 0;
    }
    return 0;
}

static void linux_install_pair_forward_guard(const char *ifname, uint32_t ps5_ip_net, uint32_t portal_ip_net,
                                             uint32_t own_ip_net, int nat_mode) {
    if (ps5_ip_net == 0 || portal_ip_net == 0) return;
    if (g_linux_fwd_guard_installed > 0) {
        if (linux_is_guard_still_present(g_linux_fwd_guard_installed, nat_mode)) {
            return;
        }
        g_linux_fwd_guard_installed = 0;
    } else if (g_linux_fwd_guard_installed < 0) {
        return;
    }

    int cur_all = 0;
    int redir_ok = 1;
    if (g_linux_orig_redir_all < 0 &&
        linux_read_int_sysctl("/proc/sys/net/ipv4/conf/all/send_redirects", &cur_all) == 0 &&
        cur_all != 0) {
        if (linux_write_int_sysctl("/proc/sys/net/ipv4/conf/all/send_redirects", 0) == 0) {
            g_linux_orig_redir_all = cur_all;
        } else {
            redir_ok = 0;
        }
    }

    if (ifname && ifname[0] && g_linux_orig_redir_dev < 0) {
        snprintf(g_linux_redir_dev_path, sizeof(g_linux_redir_dev_path),
                 "/proc/sys/net/ipv4/conf/%s/send_redirects", ifname);
        int cur_dev = 0;
        if (linux_read_int_sysctl(g_linux_redir_dev_path, &cur_dev) == 0 && cur_dev != 0) {
            if (linux_write_int_sysctl(g_linux_redir_dev_path, 0) == 0) {
                g_linux_orig_redir_dev = cur_dev;
            } else {
                redir_ok = 0;
            }
        }
    }

    int ip_fwd = 1;
    (void)linux_read_int_sysctl("/proc/sys/net/ipv4/ip_forward", &ip_fwd);

    /* 非特权容器下 /proc/sys 只读时 redir_ok=0，即使 ip_forward=0 仍必须挂载 netfilter 规则兜底拦截 ICMP Redirect */
    if (!nat_mode && ip_fwd == 0 && redir_ok) {
        g_linux_fwd_guard_installed = 3;
        snprintf(g_linux_guard_desc, sizeof(g_linux_guard_desc),
                 "sysctl(ip_forward=0,redir_off=%d/%d)",
                 g_linux_orig_redir_all >= 0 ? 1 : 0,
                 g_linux_orig_redir_dev >= 0 ? 1 : 0);
        return;
    }

    struct in_addr a_ps5 = { .s_addr = ps5_ip_net };
    snprintf(g_linux_guard_ps5, sizeof(g_linux_guard_ps5), "%s", inet_ntoa(a_ps5));
    struct in_addr a_portal = { .s_addr = portal_ip_net };
    snprintf(g_linux_guard_portal, sizeof(g_linux_guard_portal), "%s", inet_ntoa(a_portal));
    struct in_addr a_own = { .s_addr = own_ip_net };
    snprintf(g_linux_guard_own, sizeof(g_linux_guard_own), "%s", inet_ntoa(a_own));

    char nft_cmd[2200];
    if (nat_mode && own_ip_net != 0) {
        /* 兼容模式：优先挂载 prerouting priority -450 (早于 conntrack/defrag)，回退 -300，再回退 input+forward */
        const int prios[2] = { -450, -300 };
        for (int p = 0; p < 2; p++) {
            snprintf(nft_cmd, sizeof(nft_cmd),
                     "nft delete table ip syspulse_portal 2>/dev/null || true; "
                     "nft 'add table ip syspulse_portal; "
                     "add chain ip syspulse_portal prerouting { type filter hook prerouting priority %d; policy accept; }; "
                     "add chain ip syspulse_portal input { type filter hook input priority -150; policy accept; }; "
                     "add chain ip syspulse_portal forward { type filter hook forward priority -150; policy accept; }; "
                     "add chain ip syspulse_portal output { type filter hook output priority -150; policy accept; }; "
                     "add rule ip syspulse_portal prerouting ip saddr %s ip daddr %s drop; "
                     "add rule ip syspulse_portal prerouting ip saddr %s ip daddr %s drop; "
                     "add rule ip syspulse_portal prerouting ip saddr %s ip daddr %s tcp dport %d-%d drop; "
                     "add rule ip syspulse_portal prerouting ip saddr %s ip daddr %s udp dport %d-%d drop; "
                     "add rule ip syspulse_portal input ip saddr %s ip daddr %s tcp dport %d-%d drop; "
                     "add rule ip syspulse_portal input ip saddr %s ip daddr %s udp dport %d-%d drop; "
                     "add rule ip syspulse_portal forward ip saddr %s ip daddr %s drop; "
                     "add rule ip syspulse_portal forward ip saddr %s ip daddr %s drop; "
                     "add rule ip syspulse_portal output ip protocol icmp icmp type redirect ip daddr %s drop; "
                     "add rule ip syspulse_portal output ip protocol icmp icmp type redirect ip daddr %s drop'",
                     prios[p],
                     g_linux_guard_portal, g_linux_guard_ps5,
                     g_linux_guard_ps5, g_linux_guard_portal,
                     g_linux_guard_ps5, g_linux_guard_own, LINUX_NAT_PORT_BASE, LINUX_NAT_PORT_BASE + LINUX_NAT_PORT_COUNT - 1,
                     g_linux_guard_ps5, g_linux_guard_own, LINUX_NAT_PORT_BASE, LINUX_NAT_PORT_BASE + LINUX_NAT_PORT_COUNT - 1,
                     g_linux_guard_ps5, g_linux_guard_own, LINUX_NAT_PORT_BASE, LINUX_NAT_PORT_BASE + LINUX_NAT_PORT_COUNT - 1,
                     g_linux_guard_ps5, g_linux_guard_own, LINUX_NAT_PORT_BASE, LINUX_NAT_PORT_BASE + LINUX_NAT_PORT_COUNT - 1,
                     g_linux_guard_portal, g_linux_guard_ps5,
                     g_linux_guard_ps5, g_linux_guard_portal,
                     g_linux_guard_portal, g_linux_guard_ps5);
            const char *const sh_nft[] = { "sh", "-c", nft_cmd, NULL };
            if (linux_run_cmd_quiet(sh_nft) == 0) {
                g_linux_fwd_guard_installed = 1;
                snprintf(g_linux_guard_desc, sizeof(g_linux_guard_desc),
                         "nft(compat:%d,ip_fwd=%d)", prios[p], ip_fwd);
                return;
            }
        }

        /* 优先尝试具备 raw PREROUTING 的 iptables/iptables-legacy，再降级到 nft/iptables filter 兜底 */
        char ipt_cmd[2400];
        snprintf(ipt_cmd, sizeof(ipt_cmd),
                 "ok=0; "
                 "for bin in iptables iptables-legacy; do "
                 "(which $bin >/dev/null 2>&1 || [ -x /usr/sbin/$bin ] || [ -x /sbin/$bin ]) || continue; "
                 "raw_ok=0; "
                 "if $bin -t raw -N SYSPULSE_PORTAL_RAW 2>/dev/null || $bin -t raw -F SYSPULSE_PORTAL_RAW 2>/dev/null; then "
                 "  ($bin -t raw -C PREROUTING -j SYSPULSE_PORTAL_RAW 2>/dev/null || $bin -t raw -I PREROUTING 1 -j SYSPULSE_PORTAL_RAW 2>/dev/null) && "
                 "  $bin -t raw -A SYSPULSE_PORTAL_RAW -s %s -d %s -j DROP 2>/dev/null && "
                 "  $bin -t raw -A SYSPULSE_PORTAL_RAW -s %s -d %s -j DROP 2>/dev/null && "
                 "  $bin -t raw -A SYSPULSE_PORTAL_RAW -s %s -d %s -p tcp --dport %d:%d -j DROP 2>/dev/null && "
                 "  $bin -t raw -A SYSPULSE_PORTAL_RAW -s %s -d %s -p udp --dport %d:%d -j DROP 2>/dev/null && raw_ok=1; "
                 "fi; "
                 "if [ \"$raw_ok\" = \"1\" ]; then "
                 "  if $bin -N SYSPULSE_PORTAL_IN 2>/dev/null || $bin -F SYSPULSE_PORTAL_IN 2>/dev/null; then "
                 "    ($bin -C INPUT -j SYSPULSE_PORTAL_IN 2>/dev/null || $bin -I INPUT 1 -j SYSPULSE_PORTAL_IN 2>/dev/null) && "
                 "    $bin -A SYSPULSE_PORTAL_IN -s %s -d %s -p tcp --dport %d:%d -j DROP 2>/dev/null && "
                 "    $bin -A SYSPULSE_PORTAL_IN -s %s -d %s -p udp --dport %d:%d -j DROP 2>/dev/null; "
                 "  fi; "
                 "  if $bin -N SYSPULSE_PORTAL 2>/dev/null || $bin -F SYSPULSE_PORTAL 2>/dev/null; then "
                 "    ($bin -C FORWARD -j SYSPULSE_PORTAL 2>/dev/null || $bin -I FORWARD 1 -j SYSPULSE_PORTAL 2>/dev/null) && "
                 "    $bin -A SYSPULSE_PORTAL -s %s -d %s -j DROP 2>/dev/null && "
                 "    $bin -A SYSPULSE_PORTAL -s %s -d %s -j DROP 2>/dev/null; "
                 "  fi; "
                 "  if $bin -N SYSPULSE_PORTAL_OUT 2>/dev/null || $bin -F SYSPULSE_PORTAL_OUT 2>/dev/null; then "
                 "    ($bin -C OUTPUT -p icmp -j SYSPULSE_PORTAL_OUT 2>/dev/null || $bin -I OUTPUT 1 -p icmp -j SYSPULSE_PORTAL_OUT 2>/dev/null) && "
                 "    $bin -A SYSPULSE_PORTAL_OUT -p icmp --icmp-type redirect -d %s -j DROP 2>/dev/null && "
                 "    $bin -A SYSPULSE_PORTAL_OUT -p icmp --icmp-type redirect -d %s -j DROP 2>/dev/null; "
                 "  fi; "
                 "  ok=1; break; "
                 "fi; "
                 "$bin -t raw -D PREROUTING -j SYSPULSE_PORTAL_RAW 2>/dev/null || true; "
                 "$bin -t raw -F SYSPULSE_PORTAL_RAW 2>/dev/null || true; "
                 "$bin -t raw -X SYSPULSE_PORTAL_RAW 2>/dev/null || true; "
                 "done; "
                 "[ \"$ok\" = \"1\" ]",
                 g_linux_guard_portal, g_linux_guard_ps5,
                 g_linux_guard_ps5, g_linux_guard_portal,
                 g_linux_guard_ps5, g_linux_guard_own, LINUX_NAT_PORT_BASE, LINUX_NAT_PORT_BASE + LINUX_NAT_PORT_COUNT - 1,
                 g_linux_guard_ps5, g_linux_guard_own, LINUX_NAT_PORT_BASE, LINUX_NAT_PORT_BASE + LINUX_NAT_PORT_COUNT - 1,
                 g_linux_guard_ps5, g_linux_guard_own, LINUX_NAT_PORT_BASE, LINUX_NAT_PORT_BASE + LINUX_NAT_PORT_COUNT - 1,
                 g_linux_guard_ps5, g_linux_guard_own, LINUX_NAT_PORT_BASE, LINUX_NAT_PORT_BASE + LINUX_NAT_PORT_COUNT - 1,
                 g_linux_guard_portal, g_linux_guard_ps5,
                 g_linux_guard_ps5, g_linux_guard_portal,
                 g_linux_guard_portal, g_linux_guard_ps5);
        const char *const sh_ipt[] = { "sh", "-c", ipt_cmd, NULL };
        if (linux_run_cmd_quiet(sh_ipt) == 0) {
            g_linux_fwd_guard_installed = 2;
            snprintf(g_linux_guard_desc, sizeof(g_linux_guard_desc),
                     "iptables(compat:raw+input,ip_fwd=%d)", ip_fwd);
            return;
        }

        snprintf(nft_cmd, sizeof(nft_cmd),
                 "nft delete table ip syspulse_portal 2>/dev/null || true; "
                 "nft 'add table ip syspulse_portal; "
                 "add chain ip syspulse_portal input { type filter hook input priority -150; policy accept; }; "
                 "add chain ip syspulse_portal forward { type filter hook forward priority -150; policy accept; }; "
                 "add chain ip syspulse_portal output { type filter hook output priority -150; policy accept; }; "
                 "add rule ip syspulse_portal input ip saddr %s ip daddr %s tcp dport %d-%d drop; "
                 "add rule ip syspulse_portal input ip saddr %s ip daddr %s udp dport %d-%d drop; "
                 "add rule ip syspulse_portal forward ip saddr %s ip daddr %s drop; "
                 "add rule ip syspulse_portal forward ip saddr %s ip daddr %s drop; "
                 "add rule ip syspulse_portal output ip protocol icmp icmp type redirect ip daddr %s drop; "
                 "add rule ip syspulse_portal output ip protocol icmp icmp type redirect ip daddr %s drop'",
                 g_linux_guard_ps5, g_linux_guard_own, LINUX_NAT_PORT_BASE, LINUX_NAT_PORT_BASE + LINUX_NAT_PORT_COUNT - 1,
                 g_linux_guard_ps5, g_linux_guard_own, LINUX_NAT_PORT_BASE, LINUX_NAT_PORT_BASE + LINUX_NAT_PORT_COUNT - 1,
                 g_linux_guard_portal, g_linux_guard_ps5,
                 g_linux_guard_ps5, g_linux_guard_portal,
                 g_linux_guard_portal, g_linux_guard_ps5);
        const char *const sh_nft_in[] = { "sh", "-c", nft_cmd, NULL };
        if (linux_run_cmd_quiet(sh_nft_in) == 0) {
            g_linux_fwd_guard_installed = 1;
            snprintf(g_linux_guard_desc, sizeof(g_linux_guard_desc),
                     "nft(compat:input+forward,ip_fwd=%d)", ip_fwd);
            return;
        }

        char ipt_fb_cmd[2000];
        snprintf(ipt_fb_cmd, sizeof(ipt_fb_cmd),
                 "rc=1; "
                 "for bin in iptables iptables-legacy; do "
                 "(which $bin >/dev/null 2>&1 || [ -x /usr/sbin/$bin ] || [ -x /sbin/$bin ]) || continue; "
                 "in_ok=0; fwd_ok=0; "
                 "if $bin -N SYSPULSE_PORTAL_IN 2>/dev/null || $bin -F SYSPULSE_PORTAL_IN 2>/dev/null; then "
                 "  ($bin -C INPUT -j SYSPULSE_PORTAL_IN 2>/dev/null || $bin -I INPUT 1 -j SYSPULSE_PORTAL_IN 2>/dev/null) && "
                 "  $bin -A SYSPULSE_PORTAL_IN -s %s -d %s -p tcp --dport %d:%d -j DROP 2>/dev/null && "
                 "  $bin -A SYSPULSE_PORTAL_IN -s %s -d %s -p udp --dport %d:%d -j DROP 2>/dev/null && in_ok=1; "
                 "fi; "
                 "if $bin -N SYSPULSE_PORTAL 2>/dev/null || $bin -F SYSPULSE_PORTAL 2>/dev/null; then "
                 "  ($bin -C FORWARD -j SYSPULSE_PORTAL 2>/dev/null || $bin -I FORWARD 1 -j SYSPULSE_PORTAL 2>/dev/null) && "
                 "  $bin -A SYSPULSE_PORTAL -s %s -d %s -j DROP 2>/dev/null && "
                 "  $bin -A SYSPULSE_PORTAL -s %s -d %s -j DROP 2>/dev/null && fwd_ok=1; "
                 "fi; "
                 "if [ \"$in_ok\" = \"1\" ]; then "
                 "  if $bin -N SYSPULSE_PORTAL_OUT 2>/dev/null || $bin -F SYSPULSE_PORTAL_OUT 2>/dev/null; then "
                 "    ($bin -C OUTPUT -p icmp -j SYSPULSE_PORTAL_OUT 2>/dev/null || $bin -I OUTPUT 1 -p icmp -j SYSPULSE_PORTAL_OUT 2>/dev/null) && "
                 "    $bin -A SYSPULSE_PORTAL_OUT -p icmp --icmp-type redirect -d %s -j DROP 2>/dev/null; "
                 "    $bin -A SYSPULSE_PORTAL_OUT -p icmp --icmp-type redirect -d %s -j DROP 2>/dev/null; "
                 "  fi; "
                 "  if [ \"$fwd_ok\" = \"1\" ]; then rc=0; else rc=2; fi; "
                 "  break; "
                 "fi; "
                 "$bin -D INPUT -j SYSPULSE_PORTAL_IN 2>/dev/null || true; "
                 "$bin -F SYSPULSE_PORTAL_IN 2>/dev/null || true; "
                 "$bin -X SYSPULSE_PORTAL_IN 2>/dev/null || true; "
                 "$bin -D FORWARD -j SYSPULSE_PORTAL 2>/dev/null || true; "
                 "$bin -F SYSPULSE_PORTAL 2>/dev/null || true; "
                 "$bin -X SYSPULSE_PORTAL 2>/dev/null || true; "
                 "done; "
                 "exit $rc",
                 g_linux_guard_ps5, g_linux_guard_own, LINUX_NAT_PORT_BASE, LINUX_NAT_PORT_BASE + LINUX_NAT_PORT_COUNT - 1,
                 g_linux_guard_ps5, g_linux_guard_own, LINUX_NAT_PORT_BASE, LINUX_NAT_PORT_BASE + LINUX_NAT_PORT_COUNT - 1,
                 g_linux_guard_portal, g_linux_guard_ps5,
                 g_linux_guard_ps5, g_linux_guard_portal,
                 g_linux_guard_portal, g_linux_guard_ps5);
        const char *const sh_ipt_fb[] = { "sh", "-c", ipt_fb_cmd, NULL };
        int rc = linux_run_cmd_quiet(sh_ipt_fb);
        if (rc == 0 || rc == 2) {
            g_linux_fwd_guard_installed = 2;
            if (rc == 0) {
                snprintf(g_linux_guard_desc, sizeof(g_linux_guard_desc),
                         "iptables(compat:input+forward,ip_fwd=%d)", ip_fwd);
            } else {
                snprintf(g_linux_guard_desc, sizeof(g_linux_guard_desc),
                         ip_fwd != 0 ? "WARN:guard_degraded(iptables:compat_input_only,ip_fwd=%d)"
                                     : "iptables(compat:input_only,ip_fwd=%d)",
                         ip_fwd);
            }
            return;
        }

        g_linux_fwd_guard_installed = -1;
        snprintf(g_linux_guard_desc, sizeof(g_linux_guard_desc),
                 "WARN:no_netfilter_backend(compat,ip_fwd=%d)", ip_fwd);
        return;
    }

    /* 直连模式：优先挂载 prerouting(-450/-300) + forward(-150) + output */
    const int prios[2] = { -450, -300 };
    for (int p = 0; p < 2; p++) {
        snprintf(nft_cmd, sizeof(nft_cmd),
                 "nft delete table ip syspulse_portal 2>/dev/null || true; "
                 "nft 'add table ip syspulse_portal; "
                 "add chain ip syspulse_portal prerouting { type filter hook prerouting priority %d; policy accept; }; "
                 "add chain ip syspulse_portal forward { type filter hook forward priority -150; policy accept; }; "
                 "add chain ip syspulse_portal output { type filter hook output priority -150; policy accept; }; "
                 "add rule ip syspulse_portal prerouting ip saddr %s ip daddr %s drop; "
                 "add rule ip syspulse_portal prerouting ip saddr %s ip daddr %s drop; "
                 "add rule ip syspulse_portal forward ip saddr %s ip daddr %s drop; "
                 "add rule ip syspulse_portal forward ip saddr %s ip daddr %s drop; "
                 "add rule ip syspulse_portal output ip protocol icmp icmp type redirect ip daddr %s drop; "
                 "add rule ip syspulse_portal output ip protocol icmp icmp type redirect ip daddr %s drop'",
                 prios[p],
                 g_linux_guard_portal, g_linux_guard_ps5,
                 g_linux_guard_ps5, g_linux_guard_portal,
                 g_linux_guard_portal, g_linux_guard_ps5,
                 g_linux_guard_ps5, g_linux_guard_portal,
                 g_linux_guard_portal, g_linux_guard_ps5);
        const char *const sh_nft[] = { "sh", "-c", nft_cmd, NULL };
        if (linux_run_cmd_quiet(sh_nft) == 0) {
            g_linux_fwd_guard_installed = 1;
            snprintf(g_linux_guard_desc, sizeof(g_linux_guard_desc),
                     "nft(prerouting%d+forward,ip_fwd=%d)", prios[p], ip_fwd);
            return;
        }
    }

    /* 再按优先级尝试具备 raw PREROUTING 的 iptables/iptables-legacy，避免提前接受仅 FORWARD 降级方案 */
    char ipt_cmd[2000];
    snprintf(ipt_cmd, sizeof(ipt_cmd),
             "ok=0; "
             "for bin in iptables iptables-legacy; do "
             "(which $bin >/dev/null 2>&1 || [ -x /usr/sbin/$bin ] || [ -x /sbin/$bin ]) || continue; "
             "raw_ok=0; "
             "if $bin -t raw -N SYSPULSE_PORTAL_RAW 2>/dev/null || $bin -t raw -F SYSPULSE_PORTAL_RAW 2>/dev/null; then "
             "  ($bin -t raw -C PREROUTING -j SYSPULSE_PORTAL_RAW 2>/dev/null || $bin -t raw -I PREROUTING 1 -j SYSPULSE_PORTAL_RAW 2>/dev/null) && "
             "  $bin -t raw -A SYSPULSE_PORTAL_RAW -s %s -d %s -j DROP 2>/dev/null && "
             "  $bin -t raw -A SYSPULSE_PORTAL_RAW -s %s -d %s -j DROP 2>/dev/null && raw_ok=1; "
             "fi; "
             "if [ \"$raw_ok\" = \"1\" ]; then "
             "  if $bin -N SYSPULSE_PORTAL 2>/dev/null || $bin -F SYSPULSE_PORTAL 2>/dev/null; then "
             "    ($bin -C FORWARD -j SYSPULSE_PORTAL 2>/dev/null || $bin -I FORWARD 1 -j SYSPULSE_PORTAL 2>/dev/null) && "
             "    $bin -A SYSPULSE_PORTAL -s %s -d %s -j DROP 2>/dev/null && "
             "    $bin -A SYSPULSE_PORTAL -s %s -d %s -j DROP 2>/dev/null; "
             "  fi; "
             "  if $bin -N SYSPULSE_PORTAL_OUT 2>/dev/null || $bin -F SYSPULSE_PORTAL_OUT 2>/dev/null; then "
             "    ($bin -C OUTPUT -p icmp -j SYSPULSE_PORTAL_OUT 2>/dev/null || $bin -I OUTPUT 1 -p icmp -j SYSPULSE_PORTAL_OUT 2>/dev/null) && "
             "    $bin -A SYSPULSE_PORTAL_OUT -p icmp --icmp-type redirect -d %s -j DROP 2>/dev/null; "
             "    $bin -A SYSPULSE_PORTAL_OUT -p icmp --icmp-type redirect -d %s -j DROP 2>/dev/null; "
             "  fi; "
             "  ok=1; break; "
             "fi; "
             "$bin -t raw -D PREROUTING -j SYSPULSE_PORTAL_RAW 2>/dev/null || true; "
             "$bin -t raw -F SYSPULSE_PORTAL_RAW 2>/dev/null || true; "
             "$bin -t raw -X SYSPULSE_PORTAL_RAW 2>/dev/null || true; "
             "done; "
             "[ \"$ok\" = \"1\" ]",
             g_linux_guard_portal, g_linux_guard_ps5,
             g_linux_guard_ps5, g_linux_guard_portal,
             g_linux_guard_portal, g_linux_guard_ps5,
             g_linux_guard_ps5, g_linux_guard_portal,
             g_linux_guard_portal, g_linux_guard_ps5);
    const char *const sh_ipt[] = { "sh", "-c", ipt_cmd, NULL };
    if (linux_run_cmd_quiet(sh_ipt) == 0) {
        g_linux_fwd_guard_installed = 2;
        snprintf(g_linux_guard_desc, sizeof(g_linux_guard_desc),
                 "iptables(raw+forward,ip_fwd=%d)", ip_fwd);
        return;
    }

    snprintf(nft_cmd, sizeof(nft_cmd),
             "nft delete table ip syspulse_portal 2>/dev/null || true; "
             "nft 'add table ip syspulse_portal; "
             "add chain ip syspulse_portal forward { type filter hook forward priority -150; policy accept; }; "
             "add chain ip syspulse_portal output { type filter hook output priority -150; policy accept; }; "
             "add rule ip syspulse_portal forward ip saddr %s ip daddr %s drop; "
             "add rule ip syspulse_portal forward ip saddr %s ip daddr %s drop; "
             "add rule ip syspulse_portal output ip protocol icmp icmp type redirect ip daddr %s drop; "
             "add rule ip syspulse_portal output ip protocol icmp icmp type redirect ip daddr %s drop'",
             g_linux_guard_portal, g_linux_guard_ps5,
             g_linux_guard_ps5, g_linux_guard_portal,
             g_linux_guard_portal, g_linux_guard_ps5);
    const char *const sh_nft_fb[] = { "sh", "-c", nft_cmd, NULL };
    if (linux_run_cmd_quiet(sh_nft_fb) == 0) {
        g_linux_fwd_guard_installed = 1;
        snprintf(g_linux_guard_desc, sizeof(g_linux_guard_desc),
                 ip_fwd != 0 ? "WARN:guard_degraded(nft:forward_only,ip_fwd=%d)"
                             : "nft(forward+output,ip_fwd=%d)",
                 ip_fwd);
        return;
    }

    char ipt_fb_cmd[1600];
    snprintf(ipt_fb_cmd, sizeof(ipt_fb_cmd),
             "ok=0; "
             "for bin in iptables iptables-legacy; do "
             "(which $bin >/dev/null 2>&1 || [ -x /usr/sbin/$bin ] || [ -x /sbin/$bin ]) || continue; "
             "fwd_ok=0; "
             "if $bin -N SYSPULSE_PORTAL 2>/dev/null || $bin -F SYSPULSE_PORTAL 2>/dev/null; then "
             "  ($bin -C FORWARD -j SYSPULSE_PORTAL 2>/dev/null || $bin -I FORWARD 1 -j SYSPULSE_PORTAL 2>/dev/null) && "
             "  $bin -A SYSPULSE_PORTAL -s %s -d %s -j DROP 2>/dev/null && "
             "  $bin -A SYSPULSE_PORTAL -s %s -d %s -j DROP 2>/dev/null && fwd_ok=1; "
             "fi; "
             "if [ \"$fwd_ok\" = \"1\" ]; then "
             "  if $bin -N SYSPULSE_PORTAL_OUT 2>/dev/null || $bin -F SYSPULSE_PORTAL_OUT 2>/dev/null; then "
             "    ($bin -C OUTPUT -p icmp -j SYSPULSE_PORTAL_OUT 2>/dev/null || $bin -I OUTPUT 1 -p icmp -j SYSPULSE_PORTAL_OUT 2>/dev/null) && "
             "    $bin -A SYSPULSE_PORTAL_OUT -p icmp --icmp-type redirect -d %s -j DROP 2>/dev/null; "
             "    $bin -A SYSPULSE_PORTAL_OUT -p icmp --icmp-type redirect -d %s -j DROP 2>/dev/null; "
             "  fi; "
             "  ok=1; break; "
             "fi; "
             "$bin -D FORWARD -j SYSPULSE_PORTAL 2>/dev/null || true; "
             "$bin -F SYSPULSE_PORTAL 2>/dev/null || true; "
             "$bin -X SYSPULSE_PORTAL 2>/dev/null || true; "
             "done; "
             "[ \"$ok\" = \"1\" ]",
             g_linux_guard_portal, g_linux_guard_ps5,
             g_linux_guard_ps5, g_linux_guard_portal,
             g_linux_guard_portal, g_linux_guard_ps5);
    const char *const sh_ipt_fb[] = { "sh", "-c", ipt_fb_cmd, NULL };
    if (linux_run_cmd_quiet(sh_ipt_fb) == 0) {
        g_linux_fwd_guard_installed = 2;
        snprintf(g_linux_guard_desc, sizeof(g_linux_guard_desc),
                 ip_fwd != 0 ? "WARN:guard_degraded(iptables:forward_only,ip_fwd=%d)"
                             : "iptables(forward_only,ip_fwd=%d)",
                 ip_fwd);
        return;
    }

    g_linux_fwd_guard_installed = -1;
    snprintf(g_linux_guard_desc, sizeof(g_linux_guard_desc),
             "WARN:no_netfilter_backend(ip_fwd=%d)", ip_fwd);
}

static void linux_remove_pair_forward_guard(void) {
    if (g_linux_fwd_guard_installed == 1) {
        const char *const argv[] = {
            "sh", "-c",
            "nft delete table ip syspulse_portal 2>/dev/null || true; "
            "nft delete table ip syspulse_portal_nfq 2>/dev/null || true",
            NULL
        };
        linux_run_cmd_quiet(argv);
    } else if (g_linux_fwd_guard_installed == 2) {
        const char *cmd =
            "for bin in iptables iptables-legacy; do "
            "(which $bin >/dev/null 2>&1 || [ -x /usr/sbin/$bin ] || [ -x /sbin/$bin ]) || continue; "
            "$bin -t raw -D PREROUTING -j SYSPULSE_PORTAL_RAW 2>/dev/null || true; "
            "$bin -t raw -F SYSPULSE_PORTAL_RAW 2>/dev/null || true; "
            "$bin -t raw -X SYSPULSE_PORTAL_RAW 2>/dev/null || true; "
            "$bin -t mangle -D FORWARD -j SYSPULSE_PORTAL_NFQ 2>/dev/null || true; "
            "$bin -t mangle -F SYSPULSE_PORTAL_NFQ 2>/dev/null || true; "
            "$bin -t mangle -X SYSPULSE_PORTAL_NFQ 2>/dev/null || true; "
            "$bin -D INPUT -j SYSPULSE_PORTAL_IN 2>/dev/null || true; "
            "$bin -F SYSPULSE_PORTAL_IN 2>/dev/null || true; "
            "$bin -X SYSPULSE_PORTAL_IN 2>/dev/null || true; "
            "$bin -D FORWARD -j SYSPULSE_PORTAL 2>/dev/null || true; "
            "$bin -F SYSPULSE_PORTAL 2>/dev/null || true; "
            "$bin -X SYSPULSE_PORTAL 2>/dev/null || true; "
            "$bin -D OUTPUT -p icmp -j SYSPULSE_PORTAL_OUT 2>/dev/null || true; "
            "$bin -F SYSPULSE_PORTAL_OUT 2>/dev/null || true; "
            "$bin -X SYSPULSE_PORTAL_OUT 2>/dev/null || true; "
            "done";
        const char *const sh_ipt[] = { "sh", "-c", cmd, NULL };
        linux_run_cmd_quiet(sh_ipt);
    } else if (g_linux_fwd_guard_installed == 0 || g_linux_fwd_guard_installed == -1) {
        const char *cleanup =
            "nft delete table ip syspulse_portal 2>/dev/null || true; "
            "nft delete table ip syspulse_portal_nfq 2>/dev/null || true; "
            "for bin in iptables iptables-legacy; do "
            "(which $bin >/dev/null 2>&1 || [ -x /usr/sbin/$bin ] || [ -x /sbin/$bin ]) || continue; "
            "$bin -t raw -D PREROUTING -j SYSPULSE_PORTAL_RAW 2>/dev/null || true; "
            "$bin -t raw -F SYSPULSE_PORTAL_RAW 2>/dev/null || true; "
            "$bin -t raw -X SYSPULSE_PORTAL_RAW 2>/dev/null || true; "
            "$bin -t mangle -D FORWARD -j SYSPULSE_PORTAL_NFQ 2>/dev/null || true; "
            "$bin -t mangle -F SYSPULSE_PORTAL_NFQ 2>/dev/null || true; "
            "$bin -t mangle -X SYSPULSE_PORTAL_NFQ 2>/dev/null || true; "
            "$bin -D INPUT -j SYSPULSE_PORTAL_IN 2>/dev/null || true; "
            "$bin -F SYSPULSE_PORTAL_IN 2>/dev/null || true; "
            "$bin -X SYSPULSE_PORTAL_IN 2>/dev/null || true; "
            "$bin -D FORWARD -j SYSPULSE_PORTAL 2>/dev/null || true; "
            "$bin -F SYSPULSE_PORTAL 2>/dev/null || true; "
            "$bin -X SYSPULSE_PORTAL 2>/dev/null || true; "
            "$bin -D OUTPUT -p icmp -j SYSPULSE_PORTAL_OUT 2>/dev/null || true; "
            "$bin -F SYSPULSE_PORTAL_OUT 2>/dev/null || true; "
            "$bin -X SYSPULSE_PORTAL_OUT 2>/dev/null || true; "
            "done";
        const char *const sh_clean[] = { "sh", "-c", cleanup, NULL };
        linux_run_cmd_quiet(sh_clean);
    }

    linux_release_nat_ports();

    if (g_linux_orig_redir_dev >= 0 && g_linux_redir_dev_path[0]) {
        linux_write_int_sysctl(g_linux_redir_dev_path, g_linux_orig_redir_dev);
        g_linux_orig_redir_dev = -1;
    }
    if (g_linux_orig_redir_all >= 0) {
        linux_write_int_sysctl("/proc/sys/net/ipv4/conf/all/send_redirects", g_linux_orig_redir_all);
        g_linux_orig_redir_all = -1;
    }

    g_linux_fwd_guard_installed = 0;
    snprintf(g_linux_guard_desc, sizeof(g_linux_guard_desc), "none");
}

__attribute__((unused))
static int linux_refresh_guard_if_installed(const char *ifname, uint32_t ps5_ip_net, uint32_t portal_ip_net,
                                            uint32_t own_ip_net, int nat_mode) {
    if (g_linux_fwd_guard_installed <= 0) return 0;
    if (linux_is_guard_still_present(g_linux_fwd_guard_installed, nat_mode)) {
        return 0;
    }
    g_linux_fwd_guard_installed = 0;
    linux_install_pair_forward_guard(ifname, ps5_ip_net, portal_ip_net, own_ip_net, nat_mode);
    return (g_linux_fwd_guard_installed > 0) ? 1 : -1;
}

static int linux_get_interface_mac_and_ip(const char *ifname, uint8_t mac[6], uint32_t *ip, uint32_t *mask) {
    struct ifaddrs *ifap = NULL;
    if (getifaddrs(&ifap) != 0) return -1;
    int found_mac = 0, found_ip = 0;

    for (struct ifaddrs *ifa = ifap; ifa != NULL; ifa = ifa->ifa_next) {
        if (!ifa->ifa_name || strcmp(ifa->ifa_name, ifname) != 0) continue;
        if (ifa->ifa_addr && ifa->ifa_addr->sa_family == AF_PACKET && !found_mac) {
            struct sockaddr_ll *sll = (struct sockaddr_ll *)ifa->ifa_addr;
            if (sll->sll_halen == 6) {
                memcpy(mac, sll->sll_addr, 6);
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

    if (!found_mac) {
        int s = socket(AF_INET, SOCK_DGRAM, 0);
        if (s >= 0) {
            struct ifreq ifr;
            memset(&ifr, 0, sizeof(ifr));
            snprintf(ifr.ifr_name, sizeof(ifr.ifr_name), "%.*s", (int)(sizeof(ifr.ifr_name) - 1), ifname);
            if (ioctl(s, SIOCGIFHWADDR, &ifr) == 0) {
                memcpy(mac, ifr.ifr_hwaddr.sa_data, 6);
                found_mac = 1;
            }
            close(s);
        }
    }
    return found_mac ? 0 : -1;
}

static void linux_drain_packet_socket(int fd) {
    if (fd < 0) return;
    uint8_t discard[2048];
    for (int i = 0; i < 512; i++) {
        ssize_t n = recv(fd, discard, sizeof(discard), MSG_DONTWAIT);
        if (n <= 0) break;
    }
}

static void linux_configure_filter_ex(int fd, uint32_t ps5_ip_net, uint32_t portal_ip_net,
                                      uint32_t own_ip_net, int include_discovery, int nat_mode, int no_flush) {
    if (fd < 0 || ps5_ip_net == 0 || portal_ip_net == 0) return;

    uint32_t ps5_h = ntohl(ps5_ip_net);
    uint32_t portal_h = ntohl(portal_ip_net);
    uint32_t own_h = (nat_mode && own_ip_net != 0) ? ntohl(own_ip_net) : 0U;

    if (include_discovery) {
        /*
         * 哨兵模式内核过滤器（42 条指令，索引 0..41）：
         * - 放行 ARP (0x0806) 与 802.1Q VLAN ARP
         * - 放行 PS5 -> Portal 全端口 IPv4，以及兼容模式下 PS5 -> Own_IP 的分片或 TCP/UDP 58001..58064 回包
         * - 放行非 PS5 源且目标为 PS5 的 IPv4 帧（非混杂模式下仅本机 MAC 收帧，同时覆盖 Portal->PS5 与被路由器 ARP 窥探误发至本机的外网->PS5 流量）
         * - 放行 UDP 9302 / 9297 / 67 唤醒与发现信号，以及轻量 IPv6 诊断帧
         */
        struct sock_filter insns[] = {
            /* 0  */ BPF_STMT(BPF_LD + BPF_H + BPF_ABS, 12),
            /* 1  */ BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, 0x0806, 38, 0),
            /* 2  */ BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, 0x8100, 0, 2),
            /* 3  */ BPF_STMT(BPF_LD + BPF_H + BPF_ABS, 16),
            /* 4  */ BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, 0x0806, 35, 36),
            /* 5  */ BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, 0x86DD, 26, 0),
            /* 6  */ BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, 0x0800, 0, 34),
            /* 7  */ BPF_STMT(BPF_LD + BPF_W + BPF_ABS, 26),
            /* 8  */ BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, ps5_h, 0, 12),
            /* 9  */ BPF_STMT(BPF_LD + BPF_W + BPF_ABS, 30),
            /* 10 */ BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, portal_h, 29, 0),
            /* 11 */ BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, own_h, 0, 11),
            /* 12 */ BPF_STMT(BPF_LD + BPF_H + BPF_ABS, 20),
            /* 13 */ BPF_JUMP(BPF_JMP + BPF_JSET + BPF_K, 0x1FFF, 26, 0),
            /* 14 */ BPF_STMT(BPF_LD + BPF_B + BPF_ABS, 23),
            /* 15 */ BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, 17, 1, 0),
            /* 16 */ BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, 6, 0, 24),
            /* 17 */ BPF_STMT(BPF_LDX + BPF_B + BPF_MSH, 14),
            /* 18 */ BPF_STMT(BPF_LD + BPF_H + BPF_IND, 16),
            /* 19 */ BPF_JUMP(BPF_JMP + BPF_JGE + BPF_K, LINUX_NAT_PORT_BASE, 0, 21),
            /* 20 */ BPF_JUMP(BPF_JMP + BPF_JGT + BPF_K, LINUX_NAT_PORT_BASE + LINUX_NAT_PORT_COUNT - 1, 20, 19),
            /* 21 */ BPF_STMT(BPF_LD + BPF_W + BPF_ABS, 30),
            /* 22 */ BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, ps5_h, 17, 0),
            /* 23 */ BPF_STMT(BPF_LD + BPF_B + BPF_ABS, 23),
            /* 24 */ BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, 17, 0, 16),
            /* 25 */ BPF_STMT(BPF_LD + BPF_H + BPF_ABS, 20),
            /* 26 */ BPF_JUMP(BPF_JMP + BPF_JSET + BPF_K, 0x1FFF, 14, 0),
            /* 27 */ BPF_STMT(BPF_LDX + BPF_B + BPF_MSH, 14),
            /* 28 */ BPF_STMT(BPF_LD + BPF_H + BPF_IND, 16),
            /* 29 */ BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, 9302, 10, 0),
            /* 30 */ BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, 9297, 9, 0),
            /* 31 */ BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, 67, 8, 9),
            /* 32 */ BPF_STMT(BPF_LD + BPF_B + BPF_ABS, 20),
            /* 33 */ BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, 58, 6, 0),
            /* 34 */ BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, 17, 1, 0),
            /* 35 */ BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, 6, 0, 5),
            /* 36 */ BPF_STMT(BPF_LD + BPF_H + BPF_ABS, 56),
            /* 37 */ BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, 9295, 2, 0),
            /* 38 */ BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, 9296, 1, 0),
            /* 39 */ BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, 9297, 0, 1),
            /* 40 */ BPF_STMT(BPF_RET + BPF_K, 0xFFFFU),
            /* 41 */ BPF_STMT(BPF_RET + BPF_K, 0)
        };
        struct sock_fprog prog = {
            .len = (unsigned short)(sizeof(insns) / sizeof(insns[0])),
            .filter = insns
        };
        setsockopt(fd, SOL_SOCKET, SO_ATTACH_FILTER, &prog, sizeof(prog));
    } else {
        /* 非哨兵手动模式过滤器（29 条指令，索引 0..28） */
        struct sock_filter insns[] = {
            /* 0  */ BPF_STMT(BPF_LD + BPF_H + BPF_ABS, 12),
            /* 1  */ BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, 0x0806, 25, 0),
            /* 2  */ BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, 0x86DD, 17, 0),
            /* 3  */ BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, 0x0800, 0, 24),
            /* 4  */ BPF_STMT(BPF_LD + BPF_W + BPF_ABS, 26),
            /* 5  */ BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, ps5_h, 0, 12),
            /* 6  */ BPF_STMT(BPF_LD + BPF_W + BPF_ABS, 30),
            /* 7  */ BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, portal_h, 19, 0),
            /* 8  */ BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, own_h, 0, 19),
            /* 9  */ BPF_STMT(BPF_LD + BPF_H + BPF_ABS, 20),
            /* 10 */ BPF_JUMP(BPF_JMP + BPF_JSET + BPF_K, 0x1FFF, 16, 0),
            /* 11 */ BPF_STMT(BPF_LD + BPF_B + BPF_ABS, 23),
            /* 12 */ BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, 17, 1, 0),
            /* 13 */ BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, 6, 0, 14),
            /* 14 */ BPF_STMT(BPF_LDX + BPF_B + BPF_MSH, 14),
            /* 15 */ BPF_STMT(BPF_LD + BPF_H + BPF_IND, 16),
            /* 16 */ BPF_JUMP(BPF_JMP + BPF_JGE + BPF_K, LINUX_NAT_PORT_BASE, 0, 11),
            /* 17 */ BPF_JUMP(BPF_JMP + BPF_JGT + BPF_K, LINUX_NAT_PORT_BASE + LINUX_NAT_PORT_COUNT - 1, 10, 9),
            /* 18 */ BPF_STMT(BPF_LD + BPF_W + BPF_ABS, 30),
            /* 19 */ BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, ps5_h, 7, 8),
            /* 20 */ BPF_STMT(BPF_LD + BPF_B + BPF_ABS, 20),
            /* 21 */ BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, 58, 5, 0),
            /* 22 */ BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, 17, 1, 0),
            /* 23 */ BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, 6, 0, 4),
            /* 24 */ BPF_STMT(BPF_LD + BPF_H + BPF_ABS, 56),
            /* 25 */ BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, 9295, 1, 0),
            /* 26 */ BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, 9296, 0, 1),
            /* 27 */ BPF_STMT(BPF_RET + BPF_K, 0xFFFFU),
            /* 28 */ BPF_STMT(BPF_RET + BPF_K, 0)
        };
        struct sock_fprog prog = {
            .len = (unsigned short)(sizeof(insns) / sizeof(insns[0])),
            .filter = insns
        };
        setsockopt(fd, SOL_SOCKET, SO_ATTACH_FILTER, &prog, sizeof(prog));
    }

    if (!no_flush) {
        linux_drain_packet_socket(fd);
    }
}

static void linux_set_socket_buf(int fd, int optname, int target_bytes) {
    int force_opt = (optname == SO_RCVBUF) ? SO_RCVBUFFORCE : ((optname == SO_SNDBUF) ? SO_SNDBUFFORCE : 0);
    if (force_opt != 0 && setsockopt(fd, SOL_SOCKET, force_opt, &target_bytes, sizeof(target_bytes)) == 0) {
        return;
    }
    if (setsockopt(fd, SOL_SOCKET, optname, &target_bytes, sizeof(target_bytes)) != 0) {
        int fallback = 1048576;
        if (force_opt != 0 && setsockopt(fd, SOL_SOCKET, force_opt, &fallback, sizeof(fallback)) == 0) {
            return;
        }
        setsockopt(fd, SOL_SOCKET, optname, &fallback, sizeof(fallback));
    }
}

static int linux_open_tx_socket(int ifidx) {
    int txfd = socket(AF_PACKET, SOCK_RAW | SOCK_CLOEXEC, 0);
    if (txfd < 0) return -1;

    struct sock_filter reject_all[] = {
        BPF_STMT(BPF_RET + BPF_K, 0)
    };
    struct sock_fprog prog = { .len = 1, .filter = reject_all };
    setsockopt(txfd, SOL_SOCKET, SO_ATTACH_FILTER, &prog, sizeof(prog));

    int ignore_out = 1;
    setsockopt(txfd, SOL_PACKET, PACKET_IGNORE_OUTGOING, &ignore_out, sizeof(ignore_out));
    int qdisc_bypass = 1;
    (void)setsockopt(txfd, SOL_PACKET, PACKET_QDISC_BYPASS, &qdisc_bypass, sizeof(qdisc_bypass));
    linux_set_socket_buf(txfd, SO_SNDBUF, 4 * 1024 * 1024);

    struct sockaddr_ll sll;
    memset(&sll, 0, sizeof(sll));
    sll.sll_family = AF_PACKET;
    sll.sll_protocol = 0;
    sll.sll_ifindex = ifidx;
    if (bind(txfd, (struct sockaddr *)&sll, sizeof(sll)) < 0) {
        close(txfd);
        return -1;
    }
    return txfd;
}

static int linux_open_packet_device(const char *ifname, uint32_t ps5_ip_net, uint32_t portal_ip_net,
                                    uint32_t own_ip_net, int watch_mode, int nat_mode) {
    unsigned int ifidx = if_nametoindex(ifname);
    if (ifidx == 0) return -1;
    g_linux_ifindex = (int)ifidx;
    g_linux_rx_trunc_drops = 0;
    g_linux_if_mtu = 1500;

    int mtu_sock = socket(AF_INET, SOCK_DGRAM | SOCK_CLOEXEC, 0);
    if (mtu_sock >= 0) {
        struct ifreq ifr;
        memset(&ifr, 0, sizeof(ifr));
        snprintf(ifr.ifr_name, sizeof(ifr.ifr_name), "%.*s", (int)(sizeof(ifr.ifr_name) - 1), ifname);
        if (ioctl(mtu_sock, SIOCGIFMTU, &ifr) == 0 && ifr.ifr_mtu >= 576 && ifr.ifr_mtu <= 9216) {
            g_linux_if_mtu = ifr.ifr_mtu;
        }
        close(mtu_sock);
    }

    int fd = socket(AF_PACKET, SOCK_RAW | SOCK_CLOEXEC, 0);
    if (fd < 0) return -1;

    linux_set_socket_buf(fd, SO_RCVBUF, 4 * 1024 * 1024);
    linux_set_socket_buf(fd, SO_SNDBUF, 4 * 1024 * 1024);

    int ignore_out = 1;
    setsockopt(fd, SOL_PACKET, PACKET_IGNORE_OUTGOING, &ignore_out, sizeof(ignore_out));

    linux_configure_filter_ex(fd, ps5_ip_net, portal_ip_net, own_ip_net, watch_mode, nat_mode, 1);

    struct sockaddr_ll sll;
    memset(&sll, 0, sizeof(sll));
    sll.sll_family = AF_PACKET;
    sll.sll_protocol = htons(ETH_P_ALL);
    sll.sll_ifindex = (int)ifidx;
    if (bind(fd, (struct sockaddr *)&sll, sizeof(sll)) < 0) {
        close(fd);
        return -1;
    }

    if (g_linux_tx_fd >= 0) {
        close(g_linux_tx_fd);
    }
    g_linux_tx_fd = linux_open_tx_socket((int)ifidx);

    return fd;
}

static void linux_close_packet_device(int fd) {
    if (fd >= 0) close(fd);
    if (g_linux_tx_fd >= 0) {
        close(g_linux_tx_fd);
        g_linux_tx_fd = -1;
    }
}

static void linux_poll_packet_stats(int fd, uint64_t *pkts_accum, uint64_t *drops_accum) {
    if (fd < 0) return;
    struct linux_pkt_stats_compat st;
    socklen_t slen = sizeof(st);
    if (getsockopt(fd, SOL_PACKET, PACKET_STATISTICS, &st, &slen) == 0 && slen >= sizeof(st)) {
        if (pkts_accum) *pkts_accum += st.tp_packets;
        if (drops_accum) *drops_accum += st.tp_drops;
    }
}

static ssize_t linux_write_frame(int fd, const void *frame, size_t len) {
    int out_fd = (g_linux_tx_fd >= 0) ? g_linux_tx_fd : fd;
    if (out_fd < 0 || !frame || len < 14) return -1;
    uint8_t padded[64];
    const uint8_t *send_ptr = (const uint8_t *)frame;
    size_t send_len = len;
    if (send_len < 60) {
        memset(padded, 0, 60);
        memcpy(padded, frame, send_len);
        send_ptr = padded;
        send_len = 60;
    }

    struct sockaddr_ll sll;
    memset(&sll, 0, sizeof(sll));
    sll.sll_family = AF_PACKET;
    sll.sll_ifindex = g_linux_ifindex;
    sll.sll_halen = 6;
    memcpy(sll.sll_addr, send_ptr, 6);
    memcpy(&sll.sll_protocol, send_ptr + 12, 2);

    ssize_t nw = sendto(out_fd, send_ptr, send_len, 0, (struct sockaddr *)&sll, sizeof(sll));
    return (nw >= (ssize_t)len) ? (ssize_t)len : nw;
}

static uint8_t g_linux_rx_slots[LINUX_RX_BATCH][LINUX_RX_SLOT_BYTES];
static struct sockaddr_ll g_linux_rx_sll[LINUX_RX_BATCH];
static struct iovec g_linux_rx_iov[LINUX_RX_BATCH];
static struct mmsghdr g_linux_rx_msgs[LINUX_RX_BATCH];
static int g_linux_recvmmsg_enosys = 0;

static ssize_t linux_read_bpf_packed_recvfrom(int fd, uint8_t *buf, size_t buf_cap) {
    size_t offset = 0;
    for (int i = 0; i < LINUX_RX_BATCH; i++) {
        struct sockaddr_ll sll;
        socklen_t sll_len = sizeof(sll);
        ssize_t rlen = recvfrom(fd, g_linux_rx_slots[0], LINUX_RX_SLOT_BYTES,
                                MSG_DONTWAIT | MSG_TRUNC,
                                (struct sockaddr *)&sll, &sll_len);
        if (rlen <= 0) break;
        if (sll.sll_pkttype == PACKET_OUTGOING) {
            continue;
        }
        size_t pkt_len = (size_t)rlen;
        if (pkt_len > LINUX_RX_SLOT_BYTES) {
            g_linux_rx_trunc_drops++;
            continue;
        }
        size_t need = BPF_WORDALIGN(sizeof(struct bpf_hdr) + pkt_len);
        if (offset + need > buf_cap) {
            break;
        }
        struct bpf_hdr *hdr = (struct bpf_hdr *)(buf + offset);
        hdr->bh_caplen = (uint32_t)pkt_len;
        hdr->bh_datalen = (uint32_t)pkt_len;
        hdr->bh_hdrlen = (uint16_t)sizeof(struct bpf_hdr);
        hdr->bh_pad = 0;
        memcpy(buf + offset + sizeof(struct bpf_hdr), g_linux_rx_slots[0], pkt_len);
        offset += need;
    }
    return (ssize_t)offset;
}

static ssize_t linux_read_bpf_packed(int fd, uint8_t *buf, size_t buf_cap) {
    if (g_linux_recvmmsg_enosys) {
        return linux_read_bpf_packed_recvfrom(fd, buf, buf_cap);
    }

    for (int i = 0; i < LINUX_RX_BATCH; i++) {
        g_linux_rx_iov[i].iov_base = g_linux_rx_slots[i];
        g_linux_rx_iov[i].iov_len = LINUX_RX_SLOT_BYTES;
        memset(&g_linux_rx_msgs[i], 0, sizeof(g_linux_rx_msgs[i]));
        g_linux_rx_msgs[i].msg_hdr.msg_name = &g_linux_rx_sll[i];
        g_linux_rx_msgs[i].msg_hdr.msg_namelen = sizeof(g_linux_rx_sll[i]);
        g_linux_rx_msgs[i].msg_hdr.msg_iov = &g_linux_rx_iov[i];
        g_linux_rx_msgs[i].msg_hdr.msg_iovlen = 1;
    }

    int nmsgs = recvmmsg(fd, g_linux_rx_msgs, LINUX_RX_BATCH, MSG_DONTWAIT, NULL);
    if (nmsgs < 0 && errno == ENOSYS) {
        /* 兼容 Linux 2.6.36 (如 arm384 老固件) 等不支持 recvmmsg 系统调用的内核 */
        g_linux_recvmmsg_enosys = 1;
        return linux_read_bpf_packed_recvfrom(fd, buf, buf_cap);
    }
    if (nmsgs <= 0) return 0;

    size_t offset = 0;
    for (int i = 0; i < nmsgs; i++) {
        if (g_linux_rx_sll[i].sll_pkttype == PACKET_OUTGOING) {
            continue;
        }
        unsigned int pkt_len = g_linux_rx_msgs[i].msg_len;
        if ((g_linux_rx_msgs[i].msg_hdr.msg_flags & MSG_TRUNC) != 0 ||
            pkt_len == 0 || pkt_len > LINUX_RX_SLOT_BYTES) {
            g_linux_rx_trunc_drops++;
            continue;
        }
        size_t need = BPF_WORDALIGN(sizeof(struct bpf_hdr) + (size_t)pkt_len);
        if (offset + need > buf_cap) {
            break;
        }

        struct bpf_hdr *hdr = (struct bpf_hdr *)(buf + offset);
        hdr->bh_caplen = pkt_len;
        hdr->bh_datalen = pkt_len;
        hdr->bh_hdrlen = (uint16_t)sizeof(struct bpf_hdr);
        hdr->bh_pad = 0;
        memcpy(buf + offset + sizeof(struct bpf_hdr), g_linux_rx_slots[i], pkt_len);
        offset += need;
    }
    return (ssize_t)offset;
}

static void linux_ping_once_iface(const char *ip_str, const char *ifname) {
    if (!ip_str || !ip_str[0]) return;
    int s = socket(AF_INET, SOCK_DGRAM, 0);
    if (s >= 0) {
        if (ifname && ifname[0]) {
            (void)setsockopt(s, SOL_SOCKET, SO_BINDTODEVICE, ifname, (socklen_t)(strlen(ifname) + 1));
        }
        int fl = fcntl(s, F_GETFL, 0);
        if (fl >= 0) fcntl(s, F_SETFL, fl | O_NONBLOCK);
        struct sockaddr_in sin;
        memset(&sin, 0, sizeof(sin));
        sin.sin_family = AF_INET;
        sin.sin_port = htons(5353);
        if (inet_pton(AF_INET, ip_str, &sin.sin_addr) == 1) {
            uint8_t zero = 0;
            (void)sendto(s, &zero, 1, 0, (struct sockaddr *)&sin, sizeof(sin));
        }
        close(s);
    }
    if (ifname && ifname[0]) {
        const char *const argv_if[] = { "ping", "-I", ifname, "-c", "1", "-W", "1", ip_str, NULL };
        if (linux_run_cmd_quiet(argv_if) == 0) {
            return;
        }
    }
    const char *const argv[] = { "ping", "-c", "1", "-W", "1", ip_str, NULL };
    linux_run_cmd_quiet(argv);
}

static void linux_ping_once(const char *ip_str) {
    linux_ping_once_iface(ip_str, NULL);
}

static int linux_resolve_mac_via_proc_arp(const char *ip_str, const char *expected_iface, uint8_t mac[6], int send_ping) {
    if (!ip_str || !ip_str[0]) return -1;
    if (send_ping) {
        linux_ping_once_iface(ip_str, expected_iface);
        usleep(120000);
    }
    FILE *f = fopen("/proc/net/arp", "r");
    if (!f) return -1;
    char line[256];
    int ok = -1;
    if (!fgets(line, sizeof(line), f)) {
        fclose(f);
        return -1;
    }
    while (fgets(line, sizeof(line), f)) {
        char ip_col[64] = "", hw_type[32] = "", flags_col[32] = "", mac_col[64] = "", mask_col[32] = "", dev_col[64] = "";
        if (sscanf(line, "%63s %31s %31s %63s %31s %63s",
                   ip_col, hw_type, flags_col, mac_col, mask_col, dev_col) != 6) {
            continue;
        }
        if (strcmp(ip_col, ip_str) != 0) continue;
        if (expected_iface && expected_iface[0] && strcmp(dev_col, expected_iface) != 0) continue;
        unsigned long flags = strtoul(flags_col, NULL, 0);
        if ((flags & 0x2UL) == 0) continue;

        unsigned int m[6];
        if (sscanf(mac_col, "%x:%x:%x:%x:%x:%x", &m[0], &m[1], &m[2], &m[3], &m[4], &m[5]) == 6) {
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
    fclose(f);
    return ok;
}

static int linux_lookup_proc_route(uint32_t target_ip_net, char *iface_out, size_t iface_cap, int *has_gw_out) {
    if (iface_out && iface_cap > 0) iface_out[0] = '\0';
    if (has_gw_out) *has_gw_out = 0;

    FILE *f = fopen("/proc/net/route", "r");
    if (!f) return -1;
    char line[256];
    if (!fgets(line, sizeof(line), f)) {
        fclose(f);
        return -1;
    }

    int found = 0;
    uint32_t best_mask_h = 0;
    int best_metric = INT_MAX;

    while (fgets(line, sizeof(line), f)) {
        char ifname[64] = "";
        unsigned long dest_ul = 0, gw_ul = 0, flags_ul = 0, mask_ul = 0;
        int refcnt = 0, use = 0, metric = 0;
        if (sscanf(line, "%63s %lx %lx %lx %d %d %d %lx",
                   ifname, &dest_ul, &gw_ul, &flags_ul, &refcnt, &use, &metric, &mask_ul) < 8) {
            continue;
        }
        if ((flags_ul & 0x1UL) == 0) continue;
        uint32_t dest_net = (uint32_t)dest_ul;
        uint32_t mask_net = (uint32_t)mask_ul;
        if ((target_ip_net & mask_net) != (dest_net & mask_net)) continue;

        uint32_t mask_h = ntohl(mask_net);
        if (!found || mask_h > best_mask_h || (mask_h == best_mask_h && metric < best_metric)) {
            found = 1;
            best_mask_h = mask_h;
            best_metric = metric;
            if (iface_out && iface_cap > 0) {
                snprintf(iface_out, iface_cap, "%s", ifname);
            }
            if (has_gw_out) {
                *has_gw_out = ((flags_ul & 0x2UL) != 0 && gw_ul != 0) ? 1 : 0;
            }
        }
    }
    fclose(f);
    return found ? 0 : -1;
}

static int linux_lookup_default_gateway(const char *ifname, uint32_t *gw_ip_out) {
    if (gw_ip_out) *gw_ip_out = 0;
    FILE *f = fopen("/proc/net/route", "r");
    if (!f) return -1;
    char line[256];
    if (!fgets(line, sizeof(line), f)) {
        fclose(f);
        return -1;
    }

    int found = 0;
    int best_metric = INT_MAX;
    uint32_t best_gw = 0;

    while (fgets(line, sizeof(line), f)) {
        char dev[64] = "";
        unsigned long dest_ul = 0, gw_ul = 0, flags_ul = 0, mask_ul = 0;
        int refcnt = 0, use = 0, metric = 0;
        if (sscanf(line, "%63s %lx %lx %lx %d %d %d %lx",
                   dev, &dest_ul, &gw_ul, &flags_ul, &refcnt, &use, &metric, &mask_ul) < 8) {
            continue;
        }
        if ((flags_ul & 0x3UL) != 0x3UL) continue;
        if (dest_ul != 0 || mask_ul != 0 || gw_ul == 0) continue;
        if (ifname && ifname[0] && strcmp(dev, ifname) != 0) continue;

        if (!found || metric < best_metric) {
            found = 1;
            best_metric = metric;
            best_gw = (uint32_t)gw_ul;
        }
    }
    fclose(f);
    if (found && gw_ip_out) *gw_ip_out = best_gw;
    return found ? 0 : -1;
}

static int linux_is_pid_portal_engine(pid_t pid) {
    if (pid <= 1) return 0;
    if (kill(pid, 0) != 0 && errno == ESRCH) return 0;

    char link_path[64], exe_path[PATH_MAX];
    snprintf(link_path, sizeof(link_path), "/proc/%d/exe", (int)pid);
    ssize_t n = readlink(link_path, exe_path, sizeof(exe_path) - 1);
    if (n > 0) {
        exe_path[n] = '\0';
        const char *base = strrchr(exe_path, '/');
        const char *name = base ? (base + 1) : exe_path;
        if (strncmp(name, "portal_engine", 13) == 0) return 1;
    }

    char comm_path[64], comm[64] = "";
    snprintf(comm_path, sizeof(comm_path), "/proc/%d/comm", (int)pid);
    FILE *f = fopen(comm_path, "r");
    if (f) {
        if (fgets(comm, sizeof(comm), f)) {
            size_t l = strlen(comm);
            while (l > 0 && (comm[l - 1] == '\n' || comm[l - 1] == '\r')) comm[--l] = '\0';
        }
        fclose(f);
    }
    return (strncmp(comm, "portal_engine", 13) == 0) ? 1 : 0;
}

#endif /* __linux__ */
#endif /* SYSPULSE_PLATFORM_LINUX_H */
