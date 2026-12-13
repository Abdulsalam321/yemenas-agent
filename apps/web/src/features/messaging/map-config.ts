/**
 * Approved CHAT-DEC-07 Option A Map Tile Configuration.
 *
 * Uses environment-driven Protomaps/PMTiles tile/style hosting on YAMNA infrastructure
 * (`NEXT_PUBLIC_MAP_TILE_URL`) — NEVER hardcodes public OpenStreetMap tile servers in production.
 * Strictly supports ONE-TIME location sharing (`getCurrentPosition` or manual pin drop ONLY —
 * ZERO `watchPosition` / continuous live tracking!).
 */
export interface MapTileConfiguration {
  provider: 'protomaps_pmtiles' | 'custom_tile_server';
  tileUrl: string | null;
  attribution: string;
  isConfiguredForProduction: boolean;
}

export function getChatMapTileConfig(): MapTileConfiguration {
  const configuredUrl = process.env.NEXT_PUBLIC_MAP_TILE_URL?.trim() || null;
  return {
    provider: configuredUrl?.endsWith('.pmtiles') ? 'protomaps_pmtiles' : 'custom_tile_server',
    tileUrl: configuredUrl,
    attribution: '© OpenStreetMap contributors (hosted via YAMNA PMTiles)',
    isConfiguredForProduction: Boolean(configuredUrl && !configuredUrl.includes('tile.openstreetmap.org')),
  };
}

export function validateOneTimeCoordinates(lat: number, lng: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}
