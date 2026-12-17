// Fiber amounts are u128 hex strings in shannons. 1 CKB = 100,000,000 shannons.

export const SHANNONS_PER_CKB = 100_000_000n;

export function ckbToShannons(ckb: number): bigint {
  if (!Number.isFinite(ckb) || ckb < 0) throw new Error(`bad CKB amount: ${ckb}`);
  // 8 decimals max
  const [i, f = ""] = ckb.toFixed(8).split(".");
  return BigInt(i) * SHANNONS_PER_CKB + BigInt(f.padEnd(8, "0").slice(0, 8));
}

export function shannonsToCkb(s: bigint): number {
  return Number(s) / 1e8;
}

export function hexToBig(h: string | null | undefined): bigint {
  if (h === null || h === undefined || h === "") return 0n;
  return BigInt(h);
}

export function bigToHex(n: bigint): string {
  return "0x" + n.toString(16);
}

export function money(shannons: bigint) {
  return { ckb: shannonsToCkb(shannons), shannons: shannons.toString() };
}
