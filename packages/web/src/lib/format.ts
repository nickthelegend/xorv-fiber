const nf = (max: number, min = 0) =>
  new Intl.NumberFormat("en-US", { maximumFractionDigits: max, minimumFractionDigits: min });

/** CKB amount with up to 8 decimals, trailing zeros trimmed (fees can be 0.003). */
export function ckb(n: number | null | undefined, max = 3): string {
  if (n == null || Number.isNaN(n)) return "—";
  const abs = Math.abs(n);
  const digits = abs !== 0 && abs < 0.01 ? 8 : max;
  return nf(digits).format(n);
}

export function ms(n: number | null | undefined): string {
  if (n == null) return "—";
  if (n >= 10_000) return `${nf(1).format(n / 1000)} s`;
  return `${nf(0).format(n)} ms`;
}

export function int(n: number | null | undefined): string {
  return n == null ? "—" : nf(0).format(n);
}

export function short(hash: string | null | undefined, head = 6, tail = 4): string {
  if (!hash) return "—";
  if (hash.length <= head + tail + 3) return hash;
  return `${hash.slice(0, head)}…${hash.slice(-tail)}`;
}

export function timeAgo(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "—";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "—";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 5) return "just now";
  if (s < 60) return `${s} s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
}

export function clock(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: "UTC" }) + " UTC";
}

export function dateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const date = d.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  return `${date}, ${clock(iso)}`;
}

export function median(values: (number | null | undefined)[]): number | null {
  const v = values.filter((x): x is number => typeof x === "number" && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : Math.round((v[m - 1] + v[m]) / 2);
}

export function range(values: (number | null | undefined)[]): [number, number] | null {
  const v = values.filter((x): x is number => typeof x === "number" && Number.isFinite(x));
  if (!v.length) return null;
  return [Math.min(...v), Math.max(...v)];
}

export const agentName = (id: string | null | undefined) =>
  !id ? "—" : id === "bottle" ? "bottle" : id.charAt(0).toUpperCase() + id.slice(1);

export function timeUntil(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "—";
  const s = Math.round((Date.parse(iso) - now) / 1000);
  if (Number.isNaN(s)) return "—";
  if (s <= 0) return "renewing";
  if (s < 90) return `renews in ${s} s`;
  return `renews in ${Math.round(s / 60)} min`;
}
