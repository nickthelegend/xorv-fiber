import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

export function hex(b: Buffer | Uint8Array): string {
  return "0x" + Buffer.from(b).toString("hex");
}

export function unhex(h: string): Buffer {
  return Buffer.from(h.startsWith("0x") ? h.slice(2) : h, "hex");
}

/** 32 random bytes as 0x-hex: a payment preimage or an AES-256 key. */
export function random32(): string {
  return hex(randomBytes(32));
}

export function sha256Hex(data: string | Buffer): string {
  return hex(createHash("sha256").update(data).digest());
}

export function id(prefix: string): string {
  return `${prefix}_${randomBytes(6).toString("base64url")}`;
}

export interface Sealed {
  ciphertext: string; // 0x-hex
  iv: string; // 0x-hex, 12 bytes
  tag: string; // 0x-hex, 16 bytes
}

export function aesGcmEncrypt(keyHex: string, plaintext: string): Sealed {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", unhex(keyHex), iv);
  const ct = Buffer.concat([c.update(plaintext, "utf8"), c.final()]);
  return { ciphertext: hex(ct), iv: hex(iv), tag: hex(c.getAuthTag()) };
}

export function aesGcmDecrypt(keyHex: string, s: Sealed): string {
  const d = createDecipheriv("aes-256-gcm", unhex(keyHex), unhex(s.iv));
  d.setAuthTag(unhex(s.tag));
  return Buffer.concat([d.update(unhex(s.ciphertext)), d.final()]).toString("utf8");
}
