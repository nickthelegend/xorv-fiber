#!/bin/sh
# Add one more fnn v0.10.1 testnet node next to the spike nodes in /opt/hk/fiber.
# usage: fnn-node-setup.sh <letter> <rpc_port> <p2p_port> <announced_name>
# Keys are generated here with openssl and never printed. RPC binds to 127.0.0.1 only.
set -eu
N="$1"; RPC="$2"; P2P="$3"; NAME="$4"
B=/opt/hk/fiber
[ -e "$B/node-$N" ] && { echo "node-$N already exists"; exit 1; }
umask 077
mkdir -p "$B/node-$N/ckb"
sed -e "s#/ip4/0.0.0.0/tcp/8228\"#/ip4/0.0.0.0/tcp/$P2P\"#" \
    -e "s#listening_addr: \"127.0.0.1:8227\"#listening_addr: \"127.0.0.1:$RPC\"#" \
    -e "s#hk-fiber-a-merchant#$NAME#" \
    "$B/node-a/config.yml" > "$B/node-$N/config.yml"
grep -q "tcp/$P2P\"" "$B/node-$N/config.yml"
grep -q "127.0.0.1:$RPC\"" "$B/node-$N/config.yml"
chmod 644 "$B/node-$N/config.yml"
openssl rand -hex 32 > "$B/node-$N/ckb/key"
chmod 600 "$B/node-$N/ckb/key"
printf 'FIBER_SECRET_KEY_PASSWORD=%s\nRUST_LOG=info\n' "$(openssl rand -hex 24)" > "$B/secrets/node-$N.env"
chmod 600 "$B/secrets/node-$N.env"
sed -e "s#node-a#node-$N#g" -e "s#node a #node $N #" /etc/systemd/system/hk-fiber-a.service > "/etc/systemd/system/hk-fiber-$N.service"
chmod 644 "/etc/systemd/system/hk-fiber-$N.service"
systemctl daemon-reload
systemctl enable --now "hk-fiber-$N"
echo "started hk-fiber-$N (rpc 127.0.0.1:$RPC, p2p $P2P, name $NAME)"
