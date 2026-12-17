#!/bin/sh
set -eu

HOST="${1:?usage: deploy.sh <user@host>}"
PREFIX="${PREFIX:-/opt/xmage-status}"
SERVICE_USER="${SERVICE_USER:-xmage-status}"
STAGE="xmage-status-stage"
DIR="$(cd "$(dirname "$0")" && pwd)"

ssh "$HOST" "rm -rf ~/$STAGE && mkdir -p ~/$STAGE/public"
scp -q "$DIR/server.mjs" "$DIR/ranking.mjs" "$DIR/xmage-status.service" "$HOST:$STAGE/"
scp -q "$DIR"/public/* "$HOST:$STAGE/public/"
ssh -t "$HOST" "sudo install -d -o $SERVICE_USER -g $SERVICE_USER '$PREFIX' '$PREFIX/data' '$PREFIX/public' \
  && sudo install -m 644 ~/$STAGE/server.mjs ~/$STAGE/ranking.mjs '$PREFIX/' \
  && sudo install -m 644 ~/$STAGE/public/* '$PREFIX/public/' \
  && sudo install -m 644 ~/$STAGE/xmage-status.service /etc/systemd/system/xmage-status.service \
  && rm -rf ~/$STAGE \
  && sudo systemctl daemon-reload \
  && sudo systemctl enable xmage-status \
  && sudo systemctl restart xmage-status \
  && systemctl --no-pager --lines=5 status xmage-status"
