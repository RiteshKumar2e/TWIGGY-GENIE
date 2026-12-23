/**
 * Google Map Tiles API key for the street-level 3D view (Photorealistic 3D Tiles). Optional: without it
 * the street view is not offered and the map works as before. Kept apart from StreetView3D so the
 * map can check it without loading the 3D tiles library.
 */
export const GOOGLE_TILES_KEY = (import.meta.env.VITE_GOOGLE_MAP_TILES_KEY as string | undefined)?.trim() || null;
