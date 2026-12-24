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
  /** performance.now() of this value. */
  at: number;
}

let current: DisplayedRider | null = null;

export function publishDisplayedRider(r: DisplayedRider | null) {
  current = r;
}

/** The displayed rider of this order if it was updated in the last 2 s, else null. */
export function displayedRider(orderId: string | undefined): DisplayedRider | null {
  if (!current || !orderId || current.orderId !== orderId) return null;
  return performance.now() - current.at < 2000 ? current : null;
}
