import { randomInt } from 'node:crypto';
import type { LatLon } from '../../domain/distance.js';
import type { Biome } from '../../domain/scene.js';
import { LOCATION_CATALOG, type LocationEntry } from './locations.js';
import { LocationError } from './providerErrors.js';
export { LocationError } from './providerErrors.js';

/** Land target coordinates derived from the global biome catalog (R01). */
export const ROAD_TARGETS: readonly (readonly [number, number])[] =
  LOCATION_CATALOG.map((loc) => [loc.lat, loc.lon] as const);

export interface LocationTarget {
  /** Internal server-only identifier (never exposed to clients, R04). */
  locationId: string;
  targetIndex: number;
  lat: number;
  lon: number;
  biome?: Biome;
  placeName?: string;
}

export type LocationProvider = (used: number[]) => Promise<LocationTarget>;

/**
 * Selects a random unused land location from the curated global biome catalog
 * without requiring external imagery APIs or credentials (R01/R04/R19).
 */
export function catalogLocationProvider(
  catalog: readonly LocationEntry[] = LOCATION_CATALOG,
): LocationProvider {
  return async (used) => {
    const excluded = new Set(used);
    const candidates = catalog
      .map((_, index) => index)
      .filter((index) => !excluded.has(index));
    if (candidates.length === 0) {
      throw new LocationError(
        'No valid land locations remain available. Please retry.',
      );
    }
    const targetIndex = candidates[randomInt(candidates.length)]!;
    const entry = catalog[targetIndex]!;
    return {
      locationId: `loc:${targetIndex}`,
      targetIndex,
      lat: entry.lat,
      lon: entry.lon,
      biome: entry.biome,
      placeName: entry.name,
    };
  };
}

/**
 * Resolves a catalog target's coordinates purely server-side from the catalog
 * (or fallback coordinates when custom test providers supply synthetic IDs).
 */
export function catalogLocationLocator(
  catalog: readonly LocationEntry[] = LOCATION_CATALOG,
) {
  return async (locationId: string): Promise<LatLon> => {
    if (locationId.startsWith('loc:')) {
      const index = Number(locationId.slice(4));
      const entry = Number.isInteger(index) ? catalog[index] : undefined;
      if (entry) return { lat: entry.lat, lon: entry.lon };
    }
    throw new LocationError(
      'The location could not be resolved. Please retry.',
      'LOCATION_UNAVAILABLE',
    );
  };
}
