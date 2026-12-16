#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-only
#
# Copyright (C) 2023 ImmortalWrt.org

SCRIPTS_DIR="/etc/homeproxy/scripts"

export HOMEPROXY_UPDATE_SOURCE=scheduled
"$SCRIPTS_DIR"/update_resources.sh

if [ -n "$(uci -q get homeproxy.subscription.subscription_url)" ]; then
	"$SCRIPTS_DIR"/update_subscriptions.sh
fi
