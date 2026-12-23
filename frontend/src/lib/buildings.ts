import maplibregl, { type Map as MLMap } from 'maplibre-gl';
import { Protocol } from 'pmtiles';

/**
 * Real building footprints for the whole map from Overture Maps (open data: OpenStreetMap plus
 * building outlines traced from imagery by Google Open Buildings and Microsoft). It covers most of
 * India, where OpenStreetMap alone has few buildings mapped, so every area reads as a 3D city.
 *
 * Overture keeps each release for about 60 days, so the latest release is looked up from its public
 * catalog when the map opens. VITE_BUILDINGS_PMTILES pins a URL, or turns the layer off with "off".
 */
const OVERRIDE = (import.meta.env.VITE_BUILDINGS_PMTILES as string | undefined)?.trim();
const CATALOG = 'https://stac.overturemaps.org/catalog.json';
const CACHE_KEY = 'twiggy:buildings:url';
export const BUILDINGS_SOURCE = 'overture';
export const BUILDINGS_LAYER = 'overture-buildings';

let registered = false;
function registerProtocol() {
  if (registered) return;
  registered = true;
  maplibregl.addProtocol('pmtiles', new Protocol().tile);
}

let pending: Promise<string | null> | null = null;

async function latestRelease(wait: number): Promise<string | undefined> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), wait);
  try {
    const res = await fetch(CATALOG, { signal: ctl.signal });
    const cat = (await res.json()) as { links?: Array<{ rel: string; href: string }> };
    const releases = (cat.links ?? []).filter((l) => l.rel === 'child').map((l) => l.href.split('/').at(-2) ?? '').filter((r) => /^\d{4}-\d{2}-\d{2}/.test(r)).sort();
    return releases.at(-1);
  } finally {
    clearTimeout(timer);
  }
}

/** The newest Overture buildings archive, or null when it can't be found (the map then keeps OpenStreetMap buildings). */
export function buildingsUrl(): Promise<string | null> {
  if (OVERRIDE) return Promise.resolve(OVERRIDE === 'off' ? null : OVERRIDE);
  pending ??= (async () => {
    let cached: { url: string; at: number } | null = null;
    try {
      // Remembered for a week (releases live ~60 days), so a visit does not wait on the catalog.
      cached = JSON.parse(localStorage.getItem(CACHE_KEY) ?? 'null') as { url: string; at: number } | null;
      if (cached && Date.now() - cached.at < 7 * 86_400_000) return cached.url;
    } catch {
      /* storage blocked or old format */
    }
    // A slow catalog must not leave the map without buildings: two tries, then the last release seen
    // here if it is still within Overture's ~60-day retention.
    for (const wait of [8000, 12000]) {
      try {
        const latest = await latestRelease(wait);
        if (!latest) break;
        const url = `https://tiles.overturemaps.org/${latest}/buildings.pmtiles`;
        try {
          localStorage.setItem(CACHE_KEY, JSON.stringify({ url, at: Date.now() }));
        } catch {
          /* storage blocked */
        }
        return url;
      } catch {
        /* timed out or offline: try again */
      }
    }
    if (cached && Date.now() - cached.at < 50 * 86_400_000) return cached.url;
    pending = null; // try again next time a map opens
    return null;
  })();
  return pending;
}

/*
 * Heights: the mapped height, else floors × 3.2 m, else an estimate of 1–4 floors spread by the
 * building's id (a real building's height is unknown here, so neighbours get believable variety).
 * Colours: plastered-house tones picked the same way.
 */
const HEX = '0123456789abcdef';
const idDigit = (i: number) => ['max', 0, ['index-of', ['slice', ['downcase', ['to-string', ['get', 'id']]], i, i + 1], HEX]];
const estimate = ['+', 3.4, ['*', 0.62, idDigit(1)]]; // 3.4 m … 12.7 m
// Arithmetic on a missing value is an error (not null) in MapLibre, so test for each field first.
const height = ['case', ['has', 'height'], ['to-number', ['get', 'height'], 6], ['has', 'num_floors'], ['*', 3.2, ['to-number', ['get', 'num_floors'], 2]], estimate];
const base = ['case', ['has', 'min_height'], ['to-number', ['get', 'min_height'], 0], 0];
const TONES = ['#efe6d6', '#e8dcc6', '#f3efe8', '#e9d3c2', '#dcd6cc', '#f0e2c4', '#d9c8b4', '#e6e1d8'];
const tone = ['match', ['%', idDigit(2), TONES.length], ...TONES.flatMap((c, i) => (i < TONES.length - 1 ? [i, c] : [])), TONES.at(-1)];

/** Add the Overture buildings in 3D below `beforeId`, and hide the style's own (OpenStreetMap) buildings they include. */
export async function addRealBuildings(m: MLMap, beforeId?: string): Promise<boolean> {
  const url = await buildingsUrl();
  if (!url || !m.getStyle()) return false;
  registerProtocol();
  if (!m.getSource(BUILDINGS_SOURCE)) {
    m.addSource(BUILDINGS_SOURCE, {
      type: 'vector',
      url: `pmtiles://${url}`,
      attribution: 'Buildings © <a href="https://overturemaps.org" target="_blank" rel="noopener">Overture Maps</a> (OpenStreetMap, Google Open Buildings, Microsoft)',
    });
  }
  if (!m.getLayer(BUILDINGS_LAYER)) {
    m.addLayer(
      {
        id: BUILDINGS_LAYER,
        type: 'fill-extrusion',
        source: BUILDINGS_SOURCE,
        'source-layer': 'building',
        minzoom: 14, // the city-wide view stays light; buildings rise from zoom 14
        filter: ['!=', ['get', 'is_underground'], true],
        paint: {
          'fill-extrusion-color': tone, // mapped roof colours are often pure 'red' or 'blue' tags: plaster tones read truer
          'fill-extrusion-height': ['interpolate', ['linear'], ['zoom'], 14, 0, 15, height],
          'fill-extrusion-base': base,
          'fill-extrusion-opacity': 0.95,
          'fill-extrusion-vertical-gradient': true,
        },
      } as unknown as maplibregl.AddLayerObject,
      beforeId && m.getLayer(beforeId) ? beforeId : undefined,
    );
  }
  for (const l of m.getStyle().layers) {
    if (l.type === 'fill-extrusion' && l.id !== BUILDINGS_LAYER) m.setLayoutProperty(l.id, 'visibility', 'none');
  }
  return true;
}

// Start the release lookup as soon as the map code loads, not when the map has finished loading.
if (typeof window !== 'undefined') void buildingsUrl();
