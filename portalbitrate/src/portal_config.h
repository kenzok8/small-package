/* SYNCED FROM portal-engine-core v0.2.1 — DO NOT EDIT DIRECTLY */
#ifndef PORTAL_ENGINE_CONFIG_H
#define PORTAL_ENGINE_CONFIG_H

/*
 * 拓扑角色宏（与抓包后端 PORTAL_ENABLE_NFQUEUE 解耦）：
 * - PORTAL_ROLE_GATEWAY: 路由器/网关角色（可见全量单播，仅强触发）
 * - PORTAL_ROLE_BYPASS:  旁路设备角色（macOS / Docker，需广播 DDP + 弱触发 + 邻居防误伤）
 */
#if !defined(PORTAL_ROLE_GATEWAY) && !defined(PORTAL_ROLE_BYPASS)
#ifdef PORTAL_ENABLE_NFQUEUE
#define PORTAL_ROLE_GATEWAY 1
#else
#define PORTAL_ROLE_BYPASS 1
#endif
#endif

#ifdef __linux__

#ifndef PORTAL_SUPPORT_DIR
#define PORTAL_SUPPORT_DIR "/var/run/syspulse-portal"
#endif
#ifndef PORTAL_ENGINE_PREFIX
#define PORTAL_ENGINE_PREFIX "/usr/local/bin/"
#endif
#ifndef PORTAL_PID_FILE
#define PORTAL_PID_FILE PORTAL_SUPPORT_DIR "/syspulse_psportal.pid"
#endif
#ifndef PORTAL_STATE_FILE
#define PORTAL_STATE_FILE PORTAL_SUPPORT_DIR "/syspulse_psportal_state.txt"
#endif
#ifndef PORTAL_CLAMSHELL_STATE_FILE
#define PORTAL_CLAMSHELL_STATE_FILE PORTAL_SUPPORT_DIR "/syspulse_psportal_clamshell.state"
#endif
#ifndef PORTAL_SUDOERS_TMP
#define PORTAL_SUDOERS_TMP "/etc/sudoers.d/.syspulse_portal.tmp"
#endif
#ifndef PORTAL_SUDOERS_FILE
#define PORTAL_SUDOERS_FILE "/etc/sudoers.d/syspulse_portal"
#endif
#ifndef PORTAL_HOST_LABEL
#ifdef PORTAL_ROLE_GATEWAY
#define PORTAL_HOST_LABEL "路由器节点"
#else
#define PORTAL_HOST_LABEL "容器节点"
#endif
#endif
#ifndef PORTAL_LOG_TAG
#define PORTAL_LOG_TAG "[SysPulse]"
#endif
#ifndef PORTAL_ENGINE_BACKEND_LABEL
#define PORTAL_ENGINE_BACKEND_LABEL "SysPulse Native C Engine (Linux AF_PACKET)"
#endif

#else /* !__linux__ (macOS / Apple BPF) */

#ifdef PORTAL_BRAND_STANDALONE

#ifndef PORTAL_SUPPORT_DIR
#define PORTAL_SUPPORT_DIR "/Library/Application Support/Portal-High-Bitrate"
#endif
#ifndef PORTAL_ENGINE_PREFIX
#define PORTAL_ENGINE_PREFIX "/Library/Application Support/Portal-High-Bitrate/"
#endif
#ifndef PORTAL_PID_FILE
#define PORTAL_PID_FILE PORTAL_SUPPORT_DIR "/portal_high_bitrate.pid"
#endif
#ifndef PORTAL_STATE_FILE
#define PORTAL_STATE_FILE PORTAL_SUPPORT_DIR "/portal_high_bitrate_state.txt"
#endif
#ifndef PORTAL_CLAMSHELL_STATE_FILE
#define PORTAL_CLAMSHELL_STATE_FILE PORTAL_SUPPORT_DIR "/portal_high_bitrate_clamshell.state"
#endif
#ifndef PORTAL_SUDOERS_TMP
#define PORTAL_SUDOERS_TMP "/etc/sudoers.d/.portal_high_bitrate.tmp"
#endif
#ifndef PORTAL_SUDOERS_FILE
#define PORTAL_SUDOERS_FILE "/etc/sudoers.d/portal_high_bitrate"
#endif
#ifndef PORTAL_HOST_LABEL
#define PORTAL_HOST_LABEL "Mac"
#endif
#ifndef PORTAL_LOG_TAG
#define PORTAL_LOG_TAG "[Portal-High-Bitrate]"
#endif
#ifndef PORTAL_ENGINE_BACKEND_LABEL
#define PORTAL_ENGINE_BACKEND_LABEL "Portal High Bitrate Native C BPF Engine"
#endif

#else /* SysPulse default on Apple */

#ifndef PORTAL_SUPPORT_DIR
#define PORTAL_SUPPORT_DIR "/Library/Application Support/SysPulse"
#endif
#ifndef PORTAL_ENGINE_PREFIX
#define PORTAL_ENGINE_PREFIX "/Library/Application Support/SysPulse/"
#endif
#ifndef PORTAL_PID_FILE
#define PORTAL_PID_FILE PORTAL_SUPPORT_DIR "/syspulse_psportal.pid"
#endif
#ifndef PORTAL_STATE_FILE
#define PORTAL_STATE_FILE PORTAL_SUPPORT_DIR "/syspulse_psportal_state.txt"
#endif
#ifndef PORTAL_CLAMSHELL_STATE_FILE
#define PORTAL_CLAMSHELL_STATE_FILE PORTAL_SUPPORT_DIR "/syspulse_psportal_clamshell.state"
#endif
#ifndef PORTAL_SUDOERS_TMP
#define PORTAL_SUDOERS_TMP "/etc/sudoers.d/.syspulse_portal.tmp"
#endif
#ifndef PORTAL_SUDOERS_FILE
#define PORTAL_SUDOERS_FILE "/etc/sudoers.d/syspulse_portal"
#endif
#ifndef PORTAL_HOST_LABEL
#define PORTAL_HOST_LABEL "Mac"
#endif
#ifndef PORTAL_LOG_TAG
#define PORTAL_LOG_TAG "[SysPulse]"
#endif
#ifndef PORTAL_ENGINE_BACKEND_LABEL
#define PORTAL_ENGINE_BACKEND_LABEL "SysPulse Native C BPF Engine"
#endif

#endif /* PORTAL_BRAND_STANDALONE */

#endif /* __linux__ */

/* Legacy macro aliases kept for minimal diff inside portal_engine.c */
#ifndef SYS_SUPPORT_DIR
#define SYS_SUPPORT_DIR PORTAL_SUPPORT_DIR
#endif
#ifndef PRIVILEGED_ENGINE_PREFIX
#define PRIVILEGED_ENGINE_PREFIX PORTAL_ENGINE_PREFIX
#endif
#ifndef PID_FILE
#define PID_FILE PORTAL_PID_FILE
#endif
#ifndef STATE_FILE
#define STATE_FILE PORTAL_STATE_FILE
#endif
#ifndef CLAMSHELL_STATE_FILE
#define CLAMSHELL_STATE_FILE PORTAL_CLAMSHELL_STATE_FILE
#endif
#ifndef HOST_NODE_LABEL
#define HOST_NODE_LABEL PORTAL_HOST_LABEL
#endif
#ifndef ENGINE_BACKEND_LABEL
#define ENGINE_BACKEND_LABEL PORTAL_ENGINE_BACKEND_LABEL
#endif

#endif /* PORTAL_ENGINE_CONFIG_H */
