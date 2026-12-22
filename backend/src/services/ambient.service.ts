import { CITY_REFERENCE_POINTS, normalizeCity } from '../domain/eta.js';
import { logger } from '../lib/logger.js';

/**
 * Ambient context for suggestions: the time of day in India and the current weather in the
 * user's city. Only the city's reference point leaves the server (never the user's address),
 * and a weather failure never blocks a request.
 */

export type MealMoment = 'breakfast' | 'lunch' | 'evening snacks' | 'dinner' | 'late night';
export type WeatherKind = 'rain' | 'hot' | 'cold' | 'pleasant';

export interface Weather {
  city: string;
  temperature_c: number;
  kind: WeatherKind;
  summary: string;
}

export interface Ambient {
  local_time: string;
  moment: MealMoment;
  weather: Weather | null;
}

/** Hour and minute in Asia/Kolkata, independent of the server's time zone. */
function istParts(at: Date): { hour: number; minute: number; label: string } {
  const parts = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hourCycle: 'h23', weekday: 'short' }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  const hour = Number(get('hour')) % 24;
  const minute = Number(get('minute'));
  const h12 = hour % 12 || 12;
  return { hour, minute, label: `${get('weekday')} ${h12}:${String(minute).padStart(2, '0')} ${hour < 12 ? 'am' : 'pm'} IST` };
}

export function mealMoment(at: Date = new Date()): MealMoment {
  const { hour } = istParts(at);
  if (hour >= 5 && hour < 11) return 'breakfast';
  if (hour >= 11 && hour < 16) return 'lunch';
  if (hour >= 16 && hour < 19) return 'evening snacks';
  if (hour >= 19 && hour < 23) return 'dinner';
  return 'late night';
}

/** WMO weather codes 51-67 and 80-99 are drizzle, rain, showers and thunderstorms. */
const isRainCode = (code: number) => (code >= 51 && code <= 67) || (code >= 80 && code <= 99);

export function classifyWeather(temperatureC: number, weatherCode: number, precipitationMm: number): WeatherKind {
  if (isRainCode(weatherCode) || precipitationMm > 0.2) return 'rain';
  if (temperatureC >= 32) return 'hot';
  if (temperatureC <= 16) return 'cold';
  return 'pleasant';
}

const SUMMARY: Record<WeatherKind, string> = { rain: 'raining', hot: 'hot', cold: 'chilly', pleasant: 'pleasant' };
const CACHE_MS = 20 * 60_000;
const FAILURE_CACHE_MS = 2 * 60_000;
const cache = new Map<string, { at: number; value: Weather | null }>();

export async function currentWeather(cityRaw: string | null | undefined): Promise<Weather | null> {
  const city = normalizeCity(cityRaw);
  const point = city ? CITY_REFERENCE_POINTS[city.toLowerCase()] : undefined;
  if (!city || !point || process.env.WEATHER_DISABLED === 'true') return null;
  const hit = cache.get(city);
  if (hit && Date.now() - hit.at < (hit.value ? CACHE_MS : FAILURE_CACHE_MS)) return hit.value;

  let value: Weather | null = null;
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${point.lat}&longitude=${point.lng}&current=temperature_2m,precipitation,weather_code`;
    const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
    if (res.ok) {
      const body = (await res.json()) as { current?: { temperature_2m?: number; precipitation?: number; weather_code?: number } };
      const c = body.current;
      if (c && typeof c.temperature_2m === 'number') {
        const kind = classifyWeather(c.temperature_2m, c.weather_code ?? 0, c.precipitation ?? 0);
        const temperature = Math.round(c.temperature_2m);
        value = { city, temperature_c: temperature, kind, summary: `${SUMMARY[kind]}, ${temperature}°C` };
      }
    }
  } catch (e) {
    logger.warn('ambient.weather_failed', { city, error: e instanceof Error ? e.message : String(e) });
  }
  cache.set(city, { at: Date.now(), value });
  return value;
}

export async function ambientFor(city: string | null | undefined, at: Date = new Date()): Promise<Ambient> {
  return { local_time: istParts(at).label, moment: mealMoment(at), weather: await currentWeather(city) };
}

const MOMENT_IDEAS: Record<MealMoment, string[]> = {
  breakfast: ['A quick South Indian breakfast under ₹200', 'Poha or upma, delivered fast'],
  lunch: ['A filling thali for lunch under ₹300', 'Biryani for lunch that arrives in 40 minutes'],
  'evening snacks': ['Chai-time snacks under ₹150', 'Something chatpata for the evening'],
  dinner: ['A comforting dinner for two under ₹600', 'Paneer curry and rotis for dinner'],
  'late night': ['A late-night bite that is still open', 'Kuch halka sa, late night ke liye'],
};

const WEATHER_IDEAS: Record<WeatherKind, string> = {
  rain: 'Baarish ho rahi hai: something hot and crispy',
  hot: 'Something cool and light for the heat',
  cold: 'A warm, comforting soup or curry',
  pleasant: 'Something new I have not tried before',
};

/** Four starter prompts for the Genie empty state, shaped by the hour and the weather. */
export function suggestionsFor(a: Ambient): string[] {
  const ideas = [...MOMENT_IDEAS[a.moment]];
  if (a.weather) ideas.unshift(WEATHER_IDEAS[a.weather.kind]);
  ideas.push('Something spicy under ₹300 that arrives within 30 minutes', 'Kuch meetha chahiye, ₹200 ke andar');
  return [...new Set(ideas)].slice(0, 4);
}
