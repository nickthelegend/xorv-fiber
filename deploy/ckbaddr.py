#!/usr/bin/env python3
"""CKB testnet address helpers for the VPS setup (stdlib + the openssl CLI only).

  ckbaddr.py args <0xlock_args>        -> ckt1... full address (secp256k1_blake160 lock)
  ckbaddr.py node <rpc_port>           -> ckt1... address of a fnn node (from node_info)
  ckbaddr.py keyfile <path>            -> ckt1... address of a 32-byte hex private key file
  ckbaddr.py keyfile-args <path>       -> 0x lock args of that key

The private key is read from the file and piped to openssl on stdin. It is never printed.
"""
import hashlib, json, subprocess, sys, urllib.request

SECP_CODE_HASH = "9bd7e06f3ecf4be0f2fcd2188b23f1b9fcc88e5d4b65a8637b17723bbda3cce8"
CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l"


def _polymod(values):
    gen = [0x3B6A57B2, 0x26508E6D, 0x1EA119FA, 0x3D4233DD, 0x2A1462B3]
    chk = 1
    for v in values:
        b = chk >> 25
        chk = (chk & 0x1FFFFFF) << 5 ^ v
        for i in range(5):
            chk ^= gen[i] if ((b >> i) & 1) else 0
    return chk


def _hrp_expand(hrp):
    return [ord(x) >> 5 for x in hrp] + [0] + [ord(x) & 31 for x in hrp]


def _convertbits(data, frombits, tobits):
    acc, bits, ret, maxv = 0, 0, [], (1 << tobits) - 1
    for value in data:
        acc = (acc << frombits) | value
        bits += frombits
        while bits >= tobits:
            bits -= tobits
            ret.append((acc >> bits) & maxv)
    if bits:
        ret.append((acc << (tobits - bits)) & maxv)
    return ret


def bech32m(hrp, payload: bytes) -> str:
    data = _convertbits(payload, 8, 5)
    pm = _polymod(_hrp_expand(hrp) + data + [0] * 6) ^ 0x2BC830A3
    checksum = [(pm >> 5 * (5 - i)) & 31 for i in range(6)]
    return hrp + "1" + "".join(CHARSET[d] for d in data + checksum)


def address_from_args(args_hex: str, code_hash: str = SECP_CODE_HASH, hash_type: int = 1) -> str:
    args = bytes.fromhex(args_hex.removeprefix("0x"))
    payload = b"\x00" + bytes.fromhex(code_hash.removeprefix("0x")) + bytes([hash_type]) + args
    return bech32m("ckt", payload)


def ckb_blake160(data: bytes) -> bytes:
    return hashlib.blake2b(data, digest_size=32, person=b"ckb-default-hash").digest()[:20]


def args_from_keyfile(path: str) -> str:
    raw = open(path).read().strip().removeprefix("0x")
    key = bytes.fromhex(raw)
    if len(key) != 32:
        raise SystemExit("key file must hold 32 bytes as hex")
    # SEC1 ECPrivateKey DER for secp256k1 (OID 1.3.132.0.10)
    der = bytes.fromhex("302e0201010420") + key + bytes.fromhex("a00706052b8104000a")
    out = subprocess.run(
        ["openssl", "ec", "-inform", "DER", "-pubout", "-conv_form", "compressed", "-outform", "DER"],
        input=der, capture_output=True, check=True,
    ).stdout
    pub = out[-33:]
    if pub[0] not in (2, 3):
        raise SystemExit("unexpected public key encoding")
    return "0x" + ckb_blake160(pub).hex()


def node_args(port: int) -> str:
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "node_info", "params": []}).encode()
    req = urllib.request.Request(f"http://127.0.0.1:{port}", data=body, headers={"content-type": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as r:
        res = json.load(r)["result"]
    lock = res["default_funding_lock_script"]
    assert lock["code_hash"].removeprefix("0x") == SECP_CODE_HASH, lock
    return lock["args"]


if __name__ == "__main__":
    cmd, arg = sys.argv[1], sys.argv[2]
    if cmd == "args":
        print(address_from_args(arg))
    elif cmd == "node":
        print(address_from_args(node_args(int(arg))))
    elif cmd == "keyfile":
        print(address_from_args(args_from_keyfile(arg)))
    elif cmd == "keyfile-args":
        print(args_from_keyfile(arg))
    else:
        raise SystemExit(__doc__)
