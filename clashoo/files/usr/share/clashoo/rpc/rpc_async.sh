#!/bin/sh

ACTION="$1"

run_init_async() {
	local action="$1"
	mkdir -p /tmp/lock >/dev/null 2>&1
	(flock /tmp/lock/clashoo_rpc_async.lock /etc/init.d/clashoo "$action" >/dev/null 2>&1 </dev/null &)
}

case "$ACTION" in
  start)
    run_init_async start
    exit 0
    ;;
  stop)
    run_init_async stop
    exit 0
    ;;
  restart)
    # Fire-and-forget restart used by LuCI RPC to avoid blocking UI apply flow.
    run_init_async restart
    exit 0
    ;;
  *)
    echo "usage: $0 {start|stop|restart}" >&2
    exit 1
    ;;
esac
