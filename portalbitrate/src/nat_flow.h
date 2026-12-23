/* SYNCED FROM portal-engine-core v0.2.1 — DO NOT EDIT DIRECTLY */
#ifndef SYSPULSE_NAT_FLOW_H
#define SYSPULSE_NAT_FLOW_H

#include <stdint.h>
#include <stddef.h>
#include <string.h>
#include <arpa/inet.h>

#define NAT_PORT_BASE 58001
#define NAT_PORT_COUNT 64
#define NAT_TCP_EXPIRY_SEC 300.0
#define NAT_UDP_EXPIRY_SEC 90.0
#define NAT_TCP_FIN_EXPIRY_SEC 15.0
#define NAT_FLOW_EXPIRY_SEC NAT_UDP_EXPIRY_SEC
#define NAT_QUARANTINE_SEC 30.0
#define NAT_TCP_RST_QUARANTINE_SEC 5.0
#define NAT_FRAG_TTL_SEC 5.0
#define NAT_FRAG_CACHE_CAP 64

typedef struct {
    int active;
    int closing;
    uint16_t orig_sport;
    uint16_t orig_dport;
    uint32_t syn_seq_net;
    int has_syn_seq;
    double last_seen;
    double quarantine_until;
} NatPortSlot;

typedef struct {
    int active;
    int is_inbound;
    uint8_t proto;
    uint16_t ip_id_net;
    int slot_idx;
    double expires_at;
} NatFragEntry;

typedef struct {
    NatPortSlot tcp_slots[NAT_PORT_COUNT];
    NatPortSlot udp_slots[NAT_PORT_COUNT];
    NatFragEntry frags[NAT_FRAG_CACHE_CAP];
    int next_tcp_cursor;
    int next_udp_cursor;
    int next_frag_cursor;
} NatFlowTable;

static inline uint16_t nat_read_be16(const void *p) {
    const uint8_t *b = (const uint8_t *)p;
    return (uint16_t)(((uint16_t)b[0] << 8) | b[1]);
}

static inline void nat_write_be16(void *p, uint16_t v) {
    uint8_t *b = (uint8_t *)p;
    b[0] = (uint8_t)(v >> 8);
    b[1] = (uint8_t)(v & 0xFFU);
}

static inline uint16_t nat_ipv4_checksum(const void *buf, size_t len) {
    const uint8_t *p = (const uint8_t *)buf;
    uint32_t sum = 0;
    while (len > 1) {
        sum += ((uint32_t)p[0] << 8) | p[1];
        p += 2;
        len -= 2;
    }
    if (len == 1) {
        sum += ((uint32_t)p[0] << 8);
    }
    while (sum >> 16) {
        sum = (sum & 0xFFFFU) + (sum >> 16);
    }
    return (uint16_t)(~sum & 0xFFFFU);
}

/* RFC 1624 增量传输层校验和更新（兼容常规帧与首片分片帧） */
static inline uint16_t nat_rfc1624_update(uint16_t old_csum_be,
                                          const uint8_t *old_bytes,
                                          const uint8_t *new_bytes,
                                          size_t byte_len) {
    uint32_t sum = (~old_csum_be) & 0xFFFFU;
    for (size_t i = 0; i + 1 < byte_len; i += 2) {
        uint16_t before = nat_read_be16(old_bytes + i);
        uint16_t after = nat_read_be16(new_bytes + i);
        sum += ((~before) & 0xFFFFU) + (uint32_t)after;
    }
    while (sum >> 16) {
        sum = (sum & 0xFFFFU) + (sum >> 16);
    }
    return (uint16_t)(~sum & 0xFFFFU);
}

static inline void nat_table_reset(NatFlowTable *tbl) {
    if (!tbl) return;
    memset(tbl, 0, sizeof(*tbl));
}

static inline int nat_active_flow_count(const NatFlowTable *tbl) {
    if (!tbl) return 0;
    int cnt = 0;
    for (int i = 0; i < NAT_PORT_COUNT; i++) {
        if (tbl->tcp_slots[i].active) cnt++;
        if (tbl->udp_slots[i].active) cnt++;
    }
    return cnt;
}

static inline int nat_has_active_outbound_slot(const NatFlowTable *tbl, uint8_t proto,
                                               uint16_t sport_h, uint16_t dport_h) {
    if (!tbl || sport_h == 0 || dport_h == 0) return 0;
    const NatPortSlot *slots = (proto == IPPROTO_TCP) ? tbl->tcp_slots
                             : ((proto == IPPROTO_UDP) ? tbl->udp_slots : NULL);
    if (!slots) return 0;
    for (int i = 0; i < NAT_PORT_COUNT; i++) {
        if (slots[i].active && slots[i].orig_sport == sport_h && slots[i].orig_dport == dport_h) {
            return 1;
        }
    }
    return 0;
}

static inline void nat_retire_slot_ex(NatFlowTable *tbl, uint8_t proto, int idx,
                                        double now, double quarantine_sec) {
    NatPortSlot *slots = (proto == IPPROTO_TCP) ? tbl->tcp_slots : tbl->udp_slots;
    if (idx < 0 || idx >= NAT_PORT_COUNT || !slots[idx].active) return;
    slots[idx].active = 0;
    slots[idx].closing = 0;
    slots[idx].quarantine_until = now + quarantine_sec;
    for (int f = 0; f < NAT_FRAG_CACHE_CAP; f++) {
        if (tbl->frags[f].active && tbl->frags[f].proto == proto && tbl->frags[f].slot_idx == idx) {
            tbl->frags[f].active = 0;
        }
    }
}

static inline void nat_retire_slot(NatFlowTable *tbl, uint8_t proto, int idx, double now) {
    nat_retire_slot_ex(tbl, proto, idx, now, NAT_QUARANTINE_SEC);
}

static inline void nat_note_tcp_flags(NatFlowTable *tbl, int is_inbound,
                                      uint16_t sport_h, uint16_t dport_h,
                                      uint8_t tcp_flags, double now) {
    if (!tbl || (tcp_flags & 0x05U) == 0) return;
    int idx = -1;
    if (is_inbound) {
        if (sport_h == 0 || dport_h < NAT_PORT_BASE || dport_h >= NAT_PORT_BASE + NAT_PORT_COUNT) {
            return;
        }
        idx = (int)(dport_h - NAT_PORT_BASE);
        if (!tbl->tcp_slots[idx].active || tbl->tcp_slots[idx].orig_dport != sport_h) {
            return;
        }
    } else {
        if (sport_h == 0 || dport_h == 0) return;
        for (int i = 0; i < NAT_PORT_COUNT; i++) {
            if (tbl->tcp_slots[i].active &&
                tbl->tcp_slots[i].orig_sport == sport_h &&
                tbl->tcp_slots[i].orig_dport == dport_h) {
                idx = i;
                break;
            }
        }
        if (idx < 0) return;
    }

    if ((tcp_flags & 0x04U) != 0) {
        nat_retire_slot_ex(tbl, IPPROTO_TCP, idx, now, NAT_TCP_RST_QUARANTINE_SEC);
    } else if ((tcp_flags & 0x01U) != 0) {
        tbl->tcp_slots[idx].closing = 1;
        tbl->tcp_slots[idx].last_seen = now;
    }
}

static inline void nat_table_expire(NatFlowTable *tbl, double now) {
    if (!tbl) return;
    for (int i = 0; i < NAT_PORT_COUNT; i++) {
        if (tbl->tcp_slots[i].active) {
            double tcp_ttl = tbl->tcp_slots[i].closing ? NAT_TCP_FIN_EXPIRY_SEC : NAT_TCP_EXPIRY_SEC;
            if (now - tbl->tcp_slots[i].last_seen > tcp_ttl) {
                nat_retire_slot(tbl, IPPROTO_TCP, i, now);
            }
        }
        if (tbl->udp_slots[i].active && (now - tbl->udp_slots[i].last_seen > NAT_UDP_EXPIRY_SEC)) {
            nat_retire_slot(tbl, IPPROTO_UDP, i, now);
        }
    }
    for (int f = 0; f < NAT_FRAG_CACHE_CAP; f++) {
        if (tbl->frags[f].active && now >= tbl->frags[f].expires_at) {
            tbl->frags[f].active = 0;
        }
    }
}

static inline void nat_remember_frag(NatFlowTable *tbl, int is_inbound, uint8_t proto,
                                     uint16_t ip_id_net, int slot_idx, double now) {
    for (int f = 0; f < NAT_FRAG_CACHE_CAP; f++) {
        if (tbl->frags[f].active &&
            tbl->frags[f].is_inbound == is_inbound &&
            tbl->frags[f].proto == proto &&
            tbl->frags[f].ip_id_net == ip_id_net) {
            tbl->frags[f].slot_idx = slot_idx;
            tbl->frags[f].expires_at = now + NAT_FRAG_TTL_SEC;
            return;
        }
    }
    int target = -1;
    for (int f = 0; f < NAT_FRAG_CACHE_CAP; f++) {
        if (!tbl->frags[f].active) {
            target = f;
            break;
        }
    }
    if (target < 0) {
        target = tbl->next_frag_cursor;
        tbl->next_frag_cursor = (tbl->next_frag_cursor + 1) % NAT_FRAG_CACHE_CAP;
    }
    tbl->frags[target].active = 1;
    tbl->frags[target].is_inbound = is_inbound;
    tbl->frags[target].proto = proto;
    tbl->frags[target].ip_id_net = ip_id_net;
    tbl->frags[target].slot_idx = slot_idx;
    tbl->frags[target].expires_at = now + NAT_FRAG_TTL_SEC;
}

static inline int nat_lookup_frag_slot(NatFlowTable *tbl, int is_inbound, uint8_t proto,
                                       uint16_t ip_id_net, double now) {
    NatPortSlot *slots = (proto == IPPROTO_TCP) ? tbl->tcp_slots : tbl->udp_slots;
    for (int f = 0; f < NAT_FRAG_CACHE_CAP; f++) {
        if (tbl->frags[f].active &&
            tbl->frags[f].is_inbound == is_inbound &&
            tbl->frags[f].proto == proto &&
            tbl->frags[f].ip_id_net == ip_id_net) {
            if (now >= tbl->frags[f].expires_at) {
                tbl->frags[f].active = 0;
                return -1;
            }
            int idx = tbl->frags[f].slot_idx;
            if (idx >= 0 && idx < NAT_PORT_COUNT && slots[idx].active) {
                slots[idx].last_seen = now;
                return idx;
            }
            return -1;
        }
    }
    return -1;
}

static inline int nat_alloc_or_lookup_outbound_ex(NatFlowTable *tbl, uint8_t proto,
                                                  uint16_t sport_h, uint16_t dport_h,
                                                  int is_tcp_syn, uint32_t tcp_seq_net,
                                                  uint16_t ip_id_net, int frag_offset_nonzero,
                                                  int more_frags, double now,
                                                  int (*port_reserved_fn)(int),
                                                  int allow_alloc) {
    if (!tbl || (proto != IPPROTO_TCP && proto != IPPROTO_UDP)) return -1;

    if (frag_offset_nonzero) {
        int fidx = nat_lookup_frag_slot(tbl, 0, proto, ip_id_net, now);
        return (fidx >= 0) ? (NAT_PORT_BASE + fidx) : -1;
    }

    if (sport_h == 0 || dport_h == 0) return -1;
    NatPortSlot *slots = (proto == IPPROTO_TCP) ? tbl->tcp_slots : tbl->udp_slots;
    int *cursor = (proto == IPPROTO_TCP) ? &tbl->next_tcp_cursor : &tbl->next_udp_cursor;

    int found_idx = -1;
    for (int i = 0; i < NAT_PORT_COUNT; i++) {
        if (slots[i].active && slots[i].orig_sport == sport_h && slots[i].orig_dport == dport_h) {
            if (proto == IPPROTO_TCP && is_tcp_syn && slots[i].has_syn_seq && slots[i].syn_seq_net != tcp_seq_net) {
                nat_retire_slot(tbl, proto, i, now);
                found_idx = -1;
            } else {
                found_idx = i;
            }
            break;
        }
    }

    if (found_idx < 0) {
        if (!allow_alloc) return -1;

        for (int step = 0; step < NAT_PORT_COUNT; step++) {
            int cand = (*cursor + step) % NAT_PORT_COUNT;
            if (slots[cand].active || now < slots[cand].quarantine_until) continue;
            if (port_reserved_fn && !port_reserved_fn(cand)) continue;
            found_idx = cand;
            *cursor = (cand + 1) % NAT_PORT_COUNT;
            break;
        }
        /* 若全部空闲槽仍处于退避期，挑 quarantine_until 最早的一个兜底复用，避免高频重连丢包 */
        if (found_idx < 0) {
            int earliest_cand = -1;
            for (int step = 0; step < NAT_PORT_COUNT; step++) {
                int cand = (*cursor + step) % NAT_PORT_COUNT;
                if (slots[cand].active) continue;
                if (port_reserved_fn && !port_reserved_fn(cand)) continue;
                if (earliest_cand < 0 || slots[cand].quarantine_until < slots[earliest_cand].quarantine_until) {
                    earliest_cand = cand;
                }
            }
            if (earliest_cand < 0) return -1;
            found_idx = earliest_cand;
            *cursor = (earliest_cand + 1) % NAT_PORT_COUNT;
        }

        slots[found_idx].active = 1;
        slots[found_idx].closing = 0;
        slots[found_idx].orig_sport = sport_h;
        slots[found_idx].orig_dport = dport_h;
        slots[found_idx].has_syn_seq = (proto == IPPROTO_TCP && is_tcp_syn) ? 1 : 0;
        slots[found_idx].syn_seq_net = (proto == IPPROTO_TCP && is_tcp_syn) ? tcp_seq_net : 0U;
    }

    slots[found_idx].last_seen = now;
    if (more_frags) {
        nat_remember_frag(tbl, 0, proto, ip_id_net, found_idx, now);
    }
    return NAT_PORT_BASE + found_idx;
}

static inline int nat_alloc_or_lookup_outbound(NatFlowTable *tbl, uint8_t proto,
                                               uint16_t sport_h, uint16_t dport_h,
                                               int is_tcp_syn, uint32_t tcp_seq_net,
                                               uint16_t ip_id_net, int frag_offset_nonzero,
                                               int more_frags, double now,
                                               int (*port_reserved_fn)(int)) {
    return nat_alloc_or_lookup_outbound_ex(tbl, proto, sport_h, dport_h,
                                           is_tcp_syn, tcp_seq_net,
                                           ip_id_net, frag_offset_nonzero,
                                           more_frags, now,
                                           port_reserved_fn, 1);
}

static inline int nat_lookup_inbound(NatFlowTable *tbl, uint8_t proto,
                                     uint16_t sport_h, uint16_t dport_h,
                                     uint16_t ip_id_net, int frag_offset_nonzero,
                                     int more_frags, double now,
                                     uint16_t *orig_portal_sport_out) {
    if (!tbl || (proto != IPPROTO_TCP && proto != IPPROTO_UDP)) return -1;
    NatPortSlot *slots = (proto == IPPROTO_TCP) ? tbl->tcp_slots : tbl->udp_slots;

    int idx = -1;
    if (frag_offset_nonzero) {
        idx = nat_lookup_frag_slot(tbl, 1, proto, ip_id_net, now);
        if (idx < 0) return -1;
    } else {
        if (sport_h == 0 || dport_h < NAT_PORT_BASE || dport_h >= NAT_PORT_BASE + NAT_PORT_COUNT) {
            return -1;
        }
        idx = (int)(dport_h - NAT_PORT_BASE);
        if (!slots[idx].active || slots[idx].orig_dport != sport_h) {
            return -1;
        }
        slots[idx].last_seen = now;
        if (more_frags) {
            nat_remember_frag(tbl, 1, proto, ip_id_net, idx, now);
        }
    }

    if (orig_portal_sport_out) {
        *orig_portal_sport_out = slots[idx].orig_sport;
    }
    return 0;
}

/* 原地改写二层帧的 MAC、IPv4 地址与传输层端口，并按 RFC 1624 同步校验和 */
static inline int nat_rewrite_ipv4_frame(uint8_t *frame, size_t frame_len,
                                         const uint8_t new_src_mac[6], const uint8_t new_dst_mac[6],
                                         uint32_t new_saddr_net, uint32_t new_daddr_net,
                                         int replace_sport, uint16_t new_sport_h,
                                         int replace_dport, uint16_t new_dport_h) {
    if (!frame || frame_len < 34) return -1;
    if (frame[12] != 0x08 || frame[13] != 0x00) return -1;

    uint8_t *ip = frame + 14;
    if ((ip[0] >> 4) != 4) return -1;
    size_t ip_hl = (size_t)(ip[0] & 0x0FU) * 4;
    size_t ip_tot = nat_read_be16(ip + 2);
    if (ip_hl < 20 || ip_tot < ip_hl || frame_len < 14 + ip_tot) return -1;

    uint8_t proto = ip[9];
    uint16_t frag_field = nat_read_be16(ip + 6);
    int frag_offset_nonzero = (frag_field & 0x1FFFU) != 0;

    uint8_t old_tuple[12];
    uint8_t new_tuple[12];
    memcpy(old_tuple, ip + 12, 8);
    memcpy(ip + 12, &new_saddr_net, 4);
    memcpy(ip + 16, &new_daddr_net, 4);
    memcpy(new_tuple, ip + 12, 8);

    if (!frag_offset_nonzero && (proto == IPPROTO_TCP || proto == IPPROTO_UDP)) {
        size_t min_l4 = (proto == IPPROTO_TCP) ? 20 : 8;
        if (ip_tot < ip_hl + min_l4) return -1;
        uint8_t *l4 = ip + ip_hl;
        memcpy(old_tuple + 8, l4, 4);

        if (replace_sport) nat_write_be16(l4, new_sport_h);
        if (replace_dport) nat_write_be16(l4 + 2, new_dport_h);
        memcpy(new_tuple + 8, l4, 4);

        size_t csum_off = (proto == IPPROTO_TCP) ? 16 : 6;
        uint16_t old_csum = nat_read_be16(l4 + csum_off);
        if (proto == IPPROTO_TCP || old_csum != 0) {
            uint16_t updated = nat_rfc1624_update(old_csum, old_tuple, new_tuple, 12);
            if (proto == IPPROTO_UDP && updated == 0) {
                updated = 0xFFFFU;
            }
            nat_write_be16(l4 + csum_off, updated);
        }
    }

    ip[10] = 0;
    ip[11] = 0;
    uint16_t ip_csum = nat_ipv4_checksum(ip, ip_hl);
    nat_write_be16(ip + 10, ip_csum);

    memcpy(frame, new_dst_mac, 6);
    memcpy(frame + 6, new_src_mac, 6);
    return 0;
}

#endif /* SYSPULSE_NAT_FLOW_H */
