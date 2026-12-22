/**
 * Same route maths as the backend (backend/src/domain/route.ts). The map uses it only to glide the
 * rider marker between two positions the server reported, along the server's road geometry.
 * It never produces a position beyond the latest one the server sent.
 */
export type LngLat = [number, number];

const R = 6371;
const rad = (d: number) => (d * Math.PI) / 180;

function km(a: LngLat, b: LngLat): number {
  const dLat = rad(b[1] - a[1]);
  const dLng = rad(b[0] - a[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function cumulativeKm(route: LngLat[]): number[] {
  const out = [0];
  for (let i = 1; i < route.length; i++) out.push(out[i - 1]! + km(route[i - 1]!, route[i]!));
  return out;
}

function bearing(a: LngLat, b: LngLat): number {
  const y = Math.sin(rad(b[0] - a[0])) * Math.cos(rad(b[1]));
  const x = Math.cos(rad(a[1])) * Math.sin(rad(b[1])) - Math.sin(rad(a[1])) * Math.cos(rad(b[1])) * Math.cos(rad(b[0] - a[0]));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/** Point at `progress` (0..1) of the route, plus heading and the travelled part of the line. */
export function along(route: LngLat[], cum: number[], progress: number): { point: LngLat; bearing: number; travelled: LngLat[] } {
  const total = cum.at(-1) ?? 0;
  const d = Math.min(Math.max(progress, 0), 1) * total;
  let i = 1;
  while (i < cum.length - 1 && cum[i]! < d) i++;
  const a = route[i - 1] ?? route[0]!;
  const b = route[i] ?? a;
  const seg = (cum[i] ?? 0) - (cum[i - 1] ?? 0);
  const t = seg > 0 ? (d - cum[i - 1]!) / seg : 0;
  const point: LngLat = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  return { point, bearing: bearing(a, b), travelled: [...route.slice(0, i), point] };
}
