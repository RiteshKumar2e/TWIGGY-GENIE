import { env } from '../config/env.js';

/**
 * Delivery ETA engine.
 *
 *   ETA (minutes) = preparation time + travel time
 *   travel time   = haversine_km × ROAD_DISTANCE_FACTOR ÷ DELIVERY_SPEED_KMPH × 60
 *
 * The road factor converts straight-line distance into an approximate road distance.
 * Both constants are configurable. The result is an estimate, never a guarantee.
 */

export interface LatLng {
  lat: number;
  lng: number;
}

/**
 * Reference points used when a user has not saved precise delivery coordinates.
 * These are the commonly cited city-centre coordinates, not dataset values; the API
 * reports `delivery_point: "city_centre"` whenever one is used so the estimate is honest.
 */
export const CITY_REFERENCE_POINTS: Record<string, LatLng> = {
  bengaluru: { lat: 12.9716, lng: 77.5946 },
  mumbai: { lat: 19.076, lng: 72.8777 },
  delhi: { lat: 28.6139, lng: 77.209 },
  hyderabad: { lat: 17.385, lng: 78.4867 },
  chennai: { lat: 13.0827, lng: 80.2707 },
  pune: { lat: 18.5204, lng: 73.8567 },
};

export const SUPPORTED_CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'] as const;

const CITY_ALIASES: Record<string, string> = {
  bangalore: 'Bengaluru', bengaluru: 'Bengaluru', blr: 'Bengaluru',
  mumbai: 'Mumbai', bombay: 'Mumbai',
  delhi: 'Delhi', 'new delhi': 'Delhi',
  hyderabad: 'Hyderabad',
  chennai: 'Chennai', madras: 'Chennai',
  pune: 'Pune', poona: 'Pune',
};

export function normalizeCity(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const k = raw.trim().toLowerCase();
  return CITY_ALIASES[k] ?? raw.trim();
}

export function haversineKm(a: LatLng, b: LatLng): number {
  const R = 6371;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export const validCoord = (lat: number | null | undefined, lng: number | null | undefined): boolean =>
  typeof lat === 'number' && typeof lng === 'number' && Number.isFinite(lat) && Number.isFinite(lng) &&
  Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);

export interface DeliveryPoint extends LatLng {
  source: 'saved_coordinates' | 'city_centre';
}

export function resolveDeliveryPoint(profile: {
  city: string | null;
  deliveryLat: number | null;
  deliveryLng: number | null;
}): DeliveryPoint | null {
  if (validCoord(profile.deliveryLat, profile.deliveryLng)) {
    return { lat: profile.deliveryLat as number, lng: profile.deliveryLng as number, source: 'saved_coordinates' };
  }
  const ref = profile.city ? CITY_REFERENCE_POINTS[profile.city.toLowerCase()] : undefined;
  return ref ? { ...ref, source: 'city_centre' } : null;
}

export interface EtaEstimate {
  /** null when location data is missing: we never fabricate a number. */
  etaMinutes: number | null;
  prepMinutes: number | null;
  travelMinutes: number | null;
  distanceKm: number | null;
  basis: 'haversine' | 'unavailable';
  note?: string;
}

export function estimateEta(
  restaurant: { lat: number | null; lng: number | null },
  prepMinutes: number | null,
  to: DeliveryPoint | null,
): EtaEstimate {
  if (!to || !validCoord(restaurant.lat, restaurant.lng)) {
    return {
      etaMinutes: null, prepMinutes, travelMinutes: null, distanceKm: null, basis: 'unavailable',
      note: !to ? 'No delivery location on profile.' : 'Restaurant location missing in dataset.',
    };
  }
  const distanceKm = haversineKm({ lat: restaurant.lat as number, lng: restaurant.lng as number }, to);
  const travelMinutes = Math.ceil(((distanceKm * env.ROAD_DISTANCE_FACTOR) / env.DELIVERY_SPEED_KMPH) * 60);
  if (prepMinutes === null) {
    return { etaMinutes: null, prepMinutes, travelMinutes, distanceKm: round1(distanceKm), basis: 'unavailable', note: 'Preparation time missing.' };
  }
  return {
    etaMinutes: prepMinutes + travelMinutes,
    prepMinutes,
    travelMinutes,
    distanceKm: round1(distanceKm),
    basis: 'haversine',
  };
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/** "10:00-23:00" or overnight "18:00-02:00"; evaluated in IST. */
export function isWithinOpenHours(openHours: string | null, at: Date = new Date()): boolean | null {
  if (!openHours) return null;
  const m = /^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/.exec(openHours.trim());
  if (!m) return null;
  const [, h1, m1, h2, m2] = m.map(Number) as [number, number, number, number, number];
  const istMinutes = (at.getUTCHours() * 60 + at.getUTCMinutes() + 330) % 1440;
  const start = h1 * 60 + m1;
  const end = h2 * 60 + m2;
  return start <= end ? istMinutes >= start && istMinutes < end : istMinutes >= start || istMinutes < end;
}
