#!/bin/sh
# Isolated regression tests for istorec/crossdesk.sh.
# Stubs docker/uci/openssl so no real service or config is touched.
# Usage: sh tests/run.sh /path/to/istorec/crossdesk.sh

set -u

SCRIPT="${1:-/usr/libexec/istorec/crossdesk.sh}"
[ -f "$SCRIPT" ] || { echo "FAIL: script not found: $SCRIPT"; exit 1; }

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

export DOCKER_LOG="$TMP/docker.log"
: >"$DOCKER_LOG"

# --- stubs -----------------------------------------------------------------
mkdir -p "$TMP/bin"

cat >"$TMP/bin/docker" <<'EOF'
#!/bin/sh
case "$1" in
  pull)
    echo "docker pull $2" >> "$DOCKER_LOG"
    [ -n "${STUB_PULL_FAIL:-}" ] && exit 1
    exit 0
    ;;
  run)
    echo "docker run $*" >> "$DOCKER_LOG"
    [ -n "${STUB_RUN_FAIL:-}" ] && exit 1
    exit 0
    ;;
  rm|start|stop|restart)
    echo "docker $*" >> "$DOCKER_LOG"
    exit 0
    ;;
  ps)
    echo "${STUB_PS_STATE-running}"
    exit 0
    ;;
  inspect)
    echo "${STUB_INSPECT_STATE:-running}"
    exit 0
    ;;
  *)
    echo "docker $*" >> "$DOCKER_LOG"
    exit 0
    ;;
esac
EOF

# uci stub: answers the anonymous main section of the crossdesk config.
cat >"$TMP/bin/uci" <<'EOF'
#!/bin/sh
if [ "$1" = "-q" ] && [ "$2" = "get" ]; then
  key="$3"
  case "$key" in
    crossdesk.@main\[0\].config_path) echo "${STUB_CONFIG_PATH-/tmp/crossdesk-test}" ;;
    crossdesk.@main\[0\].cert_prefix) echo "${STUB_CERT_PREFIX-crossdesk.ssl}" ;;
    crossdesk.@main\[0\].server_port) echo "${STUB_SERVER_PORT-9099}" ;;
    crossdesk.@main\[0\].coturn_port) echo "${STUB_COTURN_PORT-3478}" ;;
    crossdesk.@main\[0\].min_port) echo "${STUB_MIN_PORT-50000}" ;;
    crossdesk.@main\[0\].max_port) echo "${STUB_MAX_PORT-60000}" ;;
    crossdesk.@main\[0\].external_ip) echo "${STUB_EXTERNAL_IP-203.0.113.10}" ;;
    crossdesk.@main\[0\].internal_ip) echo "${STUB_INTERNAL_IP-192.168.100.1}" ;;
    crossdesk.@main\[0\].image_name) echo "${STUB_IMAGE_NAME-crossdesk/crossdesk-server:latest}" ;;
    crossdesk.@main\[0\].coturn_image) echo "${STUB_COTURN_IMAGE-coturn/coturn:4.17.2-r0-debian}" ;;
    crossdesk.@main\[0\].auth_secret) echo "${STUB_AUTH_SECRET-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa}" ;;
    crossdesk.@main\[0\].nonce_secret) echo "${STUB_NONCE_SECRET-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb}" ;;
    crossdesk.@main\[0\].admin_username) echo "${STUB_ADMIN_USER-}" ;;
    crossdesk.@main\[0\].admin_password) echo "${STUB_ADMIN_PASS-}" ;;
    system.@system[0].zonename) echo "${STUB_TZ-Asia/Shanghai}" ;;
    network.lan.ipaddr) echo "${STUB_LAN_IP-192.168.100.1}" ;;
    *) exit 0 ;;
  esac
  exit 0
fi
if [ "$1" = "-q" ] && [ "$2" = "set" ]; then
  echo "uci set $3" >> "$DOCKER_LOG"
  exit 0
fi
if [ "$1" = "-q" ] && [ "$2" = "commit" ]; then
  exit 0
fi
exit 0
EOF

cat >"$TMP/bin/openssl" <<'EOF'
#!/bin/sh
printf '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef\n'
EOF

cat >"$TMP/bin/hexdump" <<'EOF'
#!/bin/sh
printf '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef\n'
EOF

cat >"$TMP/bin/dd" <<'EOF'
#!/bin/sh
printf '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef\n'
EOF

cat >"$TMP/bin/od" <<'EOF'
#!/bin/sh
printf '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef\n'
EOF

cat >"$TMP/bin/ip" <<'EOF'
#!/bin/sh
echo "2: br-lan    inet 192.168.100.1/24 brd 192.168.100.255 scope global br-lan"
EOF

chmod +x "$TMP"/bin/*
export PATH="$TMP/bin:/usr/bin:/bin"

# Pre-create the certificate so install does not wait for the first-start
# generation loop (kept for the real device, skipped in tests).
mkdir -p /tmp/crossdesk-test/certs
: > /tmp/crossdesk-test/certs/api.crossdesk.cn_bundle.crt

fail=0
check() {
  if [ "$1" -eq 0 ]; then
    echo "ok   - $2"
  else
    echo "FAIL - $2"
    fail=1
  fi
}

# 1. no eval / no unquoted command assembly
if grep -n 'eval ' "$SCRIPT" >/dev/null 2>&1; then
  check 1 "must not use eval"
else
  check 0 "must not use eval"
fi
if grep -n 'set -- "\$@"' "$SCRIPT" >/dev/null 2>&1; then
  check 0 "uses parameter array (set -- \"\$@\")"
else
  check 1 "uses parameter array (set -- \"\$@\")"
fi

# 2. unknown sub-command exits non-zero
"$SCRIPT" bogus >/dev/null 2>&1
[ "$?" -ne 0 ]; check $? "unknown sub-command rejected" || true

# 3. empty config_path exits before pulling
: >"$DOCKER_LOG"
STUB_CONFIG_PATH="" "$SCRIPT" install >/dev/null 2>&1
rc=$?
[ "$rc" -ne 0 ] && ! grep -q 'docker pull' "$DOCKER_LOG"
check $? "install with empty config_path exits before pull"

# 4. pull failure aborts without docker run
: >"$DOCKER_LOG"
STUB_PULL_FAIL=1 "$SCRIPT" install >/dev/null 2>&1
rc=$?
[ "$rc" -ne 0 ] && ! grep -q 'docker run' "$DOCKER_LOG"
check $? "pull failure aborts without docker run"

# 5. run failure propagates
: >"$DOCKER_LOG"
STUB_RUN_FAIL=1 "$SCRIPT" install >/dev/null 2>&1
[ "$?" -ne 0 ]
check $? "run failure returns non-zero"

# 6. status reports running/stopped, empty when not installed
out=$(STUB_PS_STATE=running "$SCRIPT" status)
[ "$out" = "running" ]
check $? "status reports running"
out=$(STUB_PS_STATE=exited "$SCRIPT" status)
[ "$out" = "stopped" ]
check $? "status reports stopped"
out=$(STUB_PS_STATE="" "$SCRIPT" status)
[ "$out" = "" ]
check $? "status is empty when not installed (shows Install button)"

# 7. port sub-command prints the configured port
out=$("$SCRIPT" port)
case "$out" in
  ''|*[!0-9]*) check 1 "port returns numeric value" ;;
  *) check 0 "port returns numeric value" ;;
esac

# 8. reads the anonymous main section (official UCI layout)
if grep -q '@main\[0\]' "$SCRIPT"; then
  check 0 "reads anonymous main section (@main[0])"
else
  check 1 "reads anonymous main section (@main[0])"
fi
if grep -qE 'uci[^|]*\.main\.' "$SCRIPT"; then
  check 1 "must not use section-name addressing (crossdesk.main.*)"
else
  check 0 "must not use section-name addressing (crossdesk.main.*)"
fi

# 9. IPv6: no NAT mapping for the Coturn external-ip argument
: >"$DOCKER_LOG"
STUB_EXTERNAL_IP="2001:db8::10" STUB_INTERNAL_IP="fd00::10" "$SCRIPT" install >/dev/null 2>&1
if grep -q -- '--external-ip=2001:db8::10' "$DOCKER_LOG" \
   && ! grep -q -- '--external-ip=2001:db8::10/' "$DOCKER_LOG"; then
  check 0 "IPv6 uses a single external-ip address"
else
  check 1 "IPv6 uses a single external-ip address"
fi

# 10. IPv4 keeps the public/private mapping
: >"$DOCKER_LOG"
STUB_EXTERNAL_IP="203.0.113.10" STUB_INTERNAL_IP="192.168.100.1" "$SCRIPT" install >/dev/null 2>&1
if grep -q -- '--external-ip=203.0.113.10/192.168.100.1' "$DOCKER_LOG"; then
  check 0 "IPv4 keeps the external-ip NAT mapping"
else
  check 1 "IPv4 keeps the external-ip NAT mapping"
fi

# 11. external certificate (Lucky-style prefix) is mapped to the server names
rm -f /tmp/crossdesk-test/certs/api.crossdesk.cn.*
echo "test-key" > /tmp/crossdesk-test/certs/crossdesk.ssl.key
echo "test-crt" > /tmp/crossdesk-test/certs/crossdesk.ssl.crt
echo "test-issuer" > /tmp/crossdesk-test/certs/crossdesk.ssl_root_issuerCertificate.crt
: > "$DOCKER_LOG"
STUB_CERT_PREFIX=crossdesk.ssl "$SCRIPT" install >/dev/null 2>&1
if [ -s /tmp/crossdesk-test/certs/api.crossdesk.cn.key ] \
   && [ -s /tmp/crossdesk-test/certs/api.crossdesk.cn_bundle.crt ] \
   && [ -s /tmp/crossdesk-test/certs/api.crossdesk.cn_root.crt ]; then
  check 0 "external certificate is mapped onto the server file names"
else
  check 1 "external certificate is mapped onto the server file names"
fi

echo
if [ "$fail" -eq 0 ]; then
  echo "ALL TESTS PASSED"
  exit 0
fi
echo "TESTS FAILED"
exit 1
