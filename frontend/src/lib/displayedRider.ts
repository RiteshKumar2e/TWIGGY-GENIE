/**
 * The rider as the 3D street view shows it right now (street/RouteOverview publishes it about 10×/s
 * while the street view is open). The page's progress bar, distance and ETA read it, so they agree
 * with what the views show: when the scooter waits at a red light, the numbers wait too. Without a
 * fresh value (street view closed, 2D map, older engines) everything falls back to the server.
 */
export interface DisplayedRider {
  orderId: string;
  /** Share of the route behind the rider (0..1). */
  frac: number;
  remainingM: number;
  etaMin: number;
  /** Its doorstep scene is over (until then the page keeps the street view, even if the server's
   * schedule already says delivered: the displayed scooter may still be on its way). */
  done: boolean;
  /** performance.now() of this value. */
  at: number;
}

let current: DisplayedRider | null = null;

/** Distance left along the route: km with one decimal far out, metres near the door, never "0.0 km". */
export function fmtRemaining(m: number): string {
  if (m >= 995) return `${(m / 1000).toFixed(1)} km`; // (995 m and up would round to "1000 m")
  if (m >= 100) return `${Math.round(m / 10) * 10} m`;
  return `${Math.max(1, Math.round(m))} m`;
}

export function publishDisplayedRider(r: DisplayedRider | null) {
  current = r;
}

/** The displayed rider of this order if it was updated in the last 2 s, else null. */
export function displayedRider(orderId: string | undefined): DisplayedRider | null {
  if (!current || !orderId || current.orderId !== orderId) return null;
  return performance.now() - current.at < 2000 ? current : null;
}
