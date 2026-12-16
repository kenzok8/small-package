#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-only
#
# Copyright (C) 2022-2025 ImmortalWrt.org

NAME="homeproxy"

RESOURCES_DIR="${RESOURCES_DIR:-/etc/$NAME/resources}"
DASHBOARD_DIR="${DASHBOARD_DIR:-/etc/$NAME/dashboard}"
RUN_DIR="${RUN_DIR:-/var/run/$NAME}"
LOG_PATH="$RUN_DIR/$NAME.log"
RESULT_PATH="$RUN_DIR/update_resources.result"
GEOIP_SOURCE="${GEOIP_SOURCE:-https://cdn.jsdelivr.net/gh/SagerNet/sing-geoip@rule-set/geoip-cn.srs}"
GEOIP_VERSION_URL="${GEOIP_VERSION_URL:-https://github.com/SagerNet/sing-geoip/releases/latest}"
GEOSITE_SOURCE="${GEOSITE_SOURCE:-https://cdn.jsdelivr.net/gh/SagerNet/sing-geosite@rule-set-unstable/geosite-cn.srs}"
GEOSITE_VERSION_URL="${GEOSITE_VERSION_URL:-https://github.com/SagerNet/sing-geosite/releases/latest}"
DASHBOARD_SOURCE="${DASHBOARD_SOURCE:-https://codeload.github.com/SagerNet/sing-box-dashboard/zip/refs/heads/gh-pages}"
DASHBOARD_VERSION_URL="${DASHBOARD_VERSION_URL:-https://github.com/SagerNet/sing-box-dashboard/commits/gh-pages.atom}"
USER_AGENT="HomeProxy resource updater"
UPDATE_SOURCE="${HOMEPROXY_UPDATE_SOURCE:-manual}"
SING_BOX="${SING_BOX:-/usr/bin/sing-box}"
UPDATE_BUDGET="${HOMEPROXY_UPDATE_BUDGET:-180}"
case "$UPDATE_BUDGET" in ''|*[!0-9]*) UPDATE_BUDGET=180 ;; esac
JOB_ID="${HOMEPROXY_JOB_ID:-$(date +%s)-$$}"
STARTED_AT="${HOMEPROXY_JOB_STARTED:-$(date +%s)}"
DEADLINE=$((STARTED_AT + UPDATE_BUDGET))
WORKER_PID="$$"
RUNNING=1
PHASE="starting"
APPLY_FAILED=0
ERROR=""
RESULT_WRITE_FAILED=0
UPDATED_BRANCHES=""
FAILED_BRANCHES=""
CORE_UPDATED=0
DASHBOARD_UPDATED=0

log() {
	printf '%s [RESOURCES] %s\n' "$(date "+%Y-%m-%d %H:%M:%S")" "$*" >> "$LOG_PATH"
}

resource_log() {
	log "$1: $2"
}

mark_failed() {
	FAILED_BRANCHES="${FAILED_BRANCHES:+$FAILED_BRANCHES,}$1"
	resource_log "$1" "$2"
}

mark_updated() {
	UPDATED_BRANCHES="${UPDATED_BRANCHES:+$UPDATED_BRANCHES,}$1"
	case "$1" in
	dashboard) DASHBOARD_UPDATED=1 ;;
	*) CORE_UPDATED=1 ;;
	esac
}

write_result() {
	local stage="$RESULT_PATH.$$.tmp"
	if (umask 077; printf 'status=%s\nrunning=%s\njob_id=%s\npid=%s\nstarted_at=%s\nphase=%s\ncore_updated=%s\ndashboard_updated=%s\napply_failed=%s\nupdated=%s\nfailed=%s\nerror=%s\n' \
		"$1" "$RUNNING" "$JOB_ID" "$WORKER_PID" "$STARTED_AT" "$PHASE" \
		"$CORE_UPDATED" "$DASHBOARD_UPDATED" "$APPLY_FAILED" \
		"$UPDATED_BRANCHES" "$FAILED_BRANCHES" "$ERROR" > "$stage") &&
	   mv -f "$stage" "$RESULT_PATH"; then
		return 0
	fi
	if [ "$RESULT_WRITE_FAILED" -eq 0 ]; then
		log "Could not save the update status during $PHASE."
		RESULT_WRITE_FAILED=1
	fi
	return 1
}

finish() {
	local elapsed
	ERROR="${2:-}"
	if [ -z "$ERROR" ] && [ -n "$FAILED_BRANCHES" ] && [ "$(date +%s)" -ge "$DEADLINE" ]; then
		ERROR="deadline_exceeded"
	fi
	RUNNING=0
	PHASE="finished"
	write_result "$1"
	elapsed=$(($(date +%s) - STARTED_AT))
	case "${ERROR:-$1:$APPLY_FAILED}" in
	interrupted) log "Update interrupted after ${elapsed}s." ;;
	staging_failed) log "Failed to prepare the update directories." ;;
	deadline_exceeded) log "Update timed out after ${elapsed}s. Failed resources: $FAILED_BRANCHES." ;;
	1:*|4:*) log "Update completed with errors in ${elapsed}s. Updated: ${UPDATED_BRANCHES:-none}. Failed: $FAILED_BRANCHES." ;;
	*:1) log "Update completed with activation errors in ${elapsed}s." ;;
	3:0) log "All resources are current (${elapsed}s)." ;;
	0:0) log "Update completed in ${elapsed}s. Updated resources: $UPDATED_BRANCHES." ;;
	esac
	exit "$1"
}

# Capture metadata per attempt so a timed-out response cannot corrupt a retry.
# Binary downloads go directly to the staging file.
request() {
	local limit="$1" output="$2" attempt remaining response code
	shift 2
	if [ -n "$output" ]; then
		set -- -o "$output" "$@"
	fi
	if [ -n "$UPDATE_PROXY" ]; then
		set -- --proxy "$UPDATE_PROXY" "$@"
	fi

	for attempt in 1 2; do
		remaining=$((DEADLINE - $(date +%s)))
		[ "$remaining" -gt 0 ] || return 28
		[ "$limit" -le "$remaining" ] || limit="$remaining"
		response="$(/usr/bin/curl -fsL --compressed -A "$USER_AGENT" --connect-timeout 5 --max-time "$limit" "$@")"
		code=$?
		if [ "$code" -eq 0 ]; then
			if [ -z "$output" ]; then
				printf '%s' "$response"
				return 0
			fi
			[ ! -s "$output" ] || return 0
			resource_log "$PHASE" "empty download (attempt $attempt)."
		else
			resource_log "$PHASE" "request failed (attempt $attempt, curl exit $code)."
			# Retry version lookups only on timeout. Keep two download attempts.
			[ -n "$output" ] || [ "$code" -eq 28 ] || return 1
		fi
	done
	return 1
}

validate_rule_set() {
	"$SING_BOX" rule-set match -f binary "$1" 192.0.2.1 >/dev/null 2>&1
}

fetch_release_version() {
	local effective_url version
	effective_url="$(request 8 "" -o /dev/null -w '%{url_effective}' "$1")" || return 1
	version="${effective_url##*/}"
	case "$version" in
	''|*[!0-9]*) return 1 ;;
	esac
	printf '%s\n' "$version"
}

fetch_dashboard_version() {
	local feed version

	feed="$(request 8 "" "$1")" || return 1
	version="$(printf '%s\n' "$feed" | awk -F '[<>]' '
		/<updated>/ {
			version = $3
			gsub(/[-:TZ]/, "", version)
			print version
			exit
		}
	')"
	case "$version" in
	??????????????) case "$version" in *[!0-9]*) return 1 ;; esac ;;
	*) return 1 ;;
	esac
	printf '%s\n' "$version"
}

versioned_url() {
	case "$1" in
	http://*|https://*) printf '%s?v=%s' "$1" "$2" ;;
	*) printf '%s' "$1" ;;
	esac
}

install_rule_set() {
	local resource="$1" source_file="$2" version="$3"
	local stage_dir="$RESOURCES_DIR/.update.$$.tmp/$resource"

	validate_rule_set "$source_file" || {
		INSTALL_ERROR="downloaded rule set is invalid."
		return 1
	}
	mkdir -p "$stage_dir" &&
		cp "$source_file" "$stage_dir/$resource.srs" &&
		printf '%s\n' "$version" > "$stage_dir/$resource.ver" &&
		chmod 0644 "$stage_dir/$resource.srs" "$stage_dir/$resource.ver" || return 1
	if [ -e "$RESOURCES_DIR/$resource.srs" ]; then
		cp -p "$RESOURCES_DIR/$resource.srs" "$stage_dir/$resource.srs.old" || return 1
	fi
	mv -f "$stage_dir/$resource.srs" "$RESOURCES_DIR/$resource.srs" || return 1
	if ! mv -f "$stage_dir/$resource.ver" "$RESOURCES_DIR/$resource.ver"; then
		if [ -f "$stage_dir/$resource.srs.old" ]; then
			if ! mv -f "$stage_dir/$resource.srs.old" "$RESOURCES_DIR/$resource.srs"; then
				RESOURCE_RESTORE_FAILED=1
				INSTALL_ERROR="failed to restore the previous rule set. Backup retained in $stage_dir."
			fi
		else
			rm -f "$RESOURCES_DIR/$resource.srs" || RESOURCE_RESTORE_FAILED=1
		fi
		return 1
	fi
}

install_dashboard() {
	local archive="$1" version="$2" index source_dir=""
	local backup_dir="${DASHBOARD_DIR}.old.$$"

	if ! unzip -q "$archive" -d "$TMP_DIR/dashboard" >/dev/null 2>&1; then
		INSTALL_ERROR="failed to extract the archive."
		return 1
	fi
	for index in "$TMP_DIR/dashboard/index.html" "$TMP_DIR"/dashboard/*/index.html; do
		if [ -s "$index" ]; then
			source_dir="${index%/index.html}"
			break
		fi
	done
	if [ -z "$source_dir" ]; then
		INSTALL_ERROR="archive is missing index.html."
		return 1
	fi
	if ! mkdir -p "$DASHBOARD_STAGE" ||
	   ! cp -a "$source_dir/." "$DASHBOARD_STAGE/" ||
	   ! rm -f "$DASHBOARD_STAGE/.etag" ||
	   ! printf '%s\n' "$version" > "$DASHBOARD_STAGE/dashboard.ver" ||
	   ! chmod -R a+rX "$DASHBOARD_STAGE"; then
		INSTALL_ERROR="failed to stage version $version."
		return 1
	fi
	if ! mv "$DASHBOARD_DIR" "$backup_dir"; then
		INSTALL_ERROR="failed to back up the current files."
		return 1
	fi
	if ! mv "$DASHBOARD_STAGE" "$DASHBOARD_DIR"; then
		if mv "$backup_dir" "$DASHBOARD_DIR"; then
			INSTALL_ERROR="failed to install version $version. Previous files restored."
		else
			INSTALL_ERROR="failed to install version $version and restore the previous files. Backup retained in $backup_dir."
		fi
		return 1
	fi
	rm -rf "$backup_dir" || resource_log dashboard "could not remove backup at $backup_dir."
}

resource_valid() {
	case "$1" in
	dashboard) [ -s "$DASHBOARD_DIR/index.html" ] ;;
	*) validate_rule_set "$RESOURCES_DIR/$1.srs" ;;
	esac
}

dashboard_needs_activation() {
	# An enabled client serves updated files directly. Reload only when it
	# started without dashboard files or an earlier activation failed.
	[ "$RUN_DIR" = "/var/run/homeproxy" ] &&
		[ "$(uci -q get homeproxy.config.dashboard_enabled)" = 1 ] &&
		/etc/init.d/homeproxy running sing-box-c >/dev/null 2>&1 &&
		[ "$(jsonfilter -i "$RUN_DIR/sing-box-c.json" -e '@.services[@.tag="api"].dashboard.enabled')" != true ]
}

# Both rule sets and the dashboard use the same progress, logging and result path.
update_resource() {
	local resource="$1" source_url="$2" version_url="$3"
	local version old_version payload INSTALL_ERROR=""

	PHASE="$resource"
	write_result 0
	case "$resource" in
	dashboard)
		version="$(fetch_dashboard_version "$version_url")" || version=""
		old_version="$(cat "$DASHBOARD_DIR/dashboard.ver" 2>/dev/null)"
		payload="$TMP_DIR/dashboard.zip"
		;;
	*)
		version="$(fetch_release_version "$version_url")" || version=""
		old_version="$(cat "$RESOURCES_DIR/$resource.ver" 2>/dev/null)"
		payload="$TMP_DIR/$resource.srs"
		;;
	esac

	if [ -z "$version" ]; then
		mark_failed "$resource" "failed to get the latest version."
		return
	fi
	if [ "$version" = "$old_version" ] && resource_valid "$resource"; then
		resource_log "$resource" "current version $version."
	else
		resource_log "$resource" "downloading version $version (current: ${old_version:-not installed})."
		if ! request 60 "$payload" "$(versioned_url "$source_url" "$version")"; then
			mark_failed "$resource" "download of version $version failed."
			return
		fi
		case "$resource" in
		dashboard) install_dashboard "$payload" "$version" ;;
		*) install_rule_set "$resource" "$payload" "$version" ;;
		esac || {
			mark_failed "$resource" "${INSTALL_ERROR:-failed to install version $version.}"
			return
		}
		mark_updated "$resource"
		resource_log "$resource" "installed version $version (previous: ${old_version:-none})."
	fi

	if [ "$resource" = dashboard ] && dashboard_needs_activation; then
		PHASE="applying"
		write_result 0
		if /etc/init.d/homeproxy reload >/dev/null 2>&1; then
			resource_log "$resource" "activated in HomeProxy."
		else
			APPLY_FAILED=1
			resource_log "$resource" "activation failed. See the service log."
		fi
	fi
}

if ! mkdir -p "$RUN_DIR"; then
	logger -t homeproxy 'Failed to prepare the resource update runtime directory.'
	exit 1
fi
if [ "${1:-}" != --worker ]; then
	exec 9>"$RUN_DIR/update_resources.lock" || {
		log 'Failed to open the resource update lock.'
		exit 1
	}
fi
if ! flock -n 9 >/dev/null 2>&1; then
	log "Skipped a $UPDATE_SOURCE request because an update is already running."
	exit 2
fi
if [ "${1:-}" = --background ]; then
	WORKER_PID=0
	write_result 0 || exit 1
	HOMEPROXY_JOB_ID="$JOB_ID" HOMEPROXY_JOB_STARTED="$STARTED_AT" \
		"$0" --worker </dev/null >/dev/null 2>&1 &
	exit 0
fi
write_result 0 || exit 1
log "Update started ($UPDATE_SOURCE)."

UPDATE_PROXY="${HOMEPROXY_UPDATE_PROXY:-}"
if [ "${HOMEPROXY_UPDATE_PROXY+x}" != x ] && [ "$RUN_DIR" = "/var/run/homeproxy" ] &&
   [ "$(uci -q get homeproxy.subscription.update_via_proxy)" = 1 ]; then
	mixed_port="$(uci -q get homeproxy.infra.mixed_port)"
	case "$mixed_port" in
	''|*[!0-9]*|0) mixed_port=5330 ;;
	esac
	UPDATE_PROXY="http://127.0.0.1:$mixed_port"
fi

mkdir -p "$RESOURCES_DIR" "$DASHBOARD_DIR" || finish 1 staging_failed
TMP_DIR="$(mktemp -d "$RUN_DIR/resources-update.XXXXXX")" || {
	finish 1 staging_failed
}
DASHBOARD_STAGE="${DASHBOARD_DIR}.new.$$"
RESOURCE_RESTORE_FAILED=0
trap 'rm -rf "$TMP_DIR" "$DASHBOARD_STAGE"; [ "$RESOURCE_RESTORE_FAILED" -ne 0 ] || rm -rf "$RESOURCES_DIR/.update.$$.tmp"' EXIT
trap 'finish 1 interrupted' INT TERM HUP

update_resource geoip_cn "$GEOIP_SOURCE" "$GEOIP_VERSION_URL"
update_resource geosite_cn "$GEOSITE_SOURCE" "$GEOSITE_VERSION_URL"
update_resource dashboard "$DASHBOARD_SOURCE" "$DASHBOARD_VERSION_URL"

if [ -n "$FAILED_BRANCHES" ]; then
	[ -z "$UPDATED_BRANCHES" ] || finish 4
	finish 1
fi

[ -n "$UPDATED_BRANCHES" ] || finish 3

finish 0
