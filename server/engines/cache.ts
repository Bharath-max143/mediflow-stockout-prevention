import type { NetworkDataset } from '../../src/shared/types.ts';

// Monotonic mutation version per dataset object using WeakMap so cloned Digital Twin datasets never pollute live cache
const datasetVersions = new WeakMap<NetworkDataset, number>();
const datasetCaches = new WeakMap<NetworkDataset, Map<string, unknown>>();

let cacheHits = 0;
let cacheMisses = 0;
let cacheInvalidations = 0;

export function getDatasetVersion(dataset: NetworkDataset): number {
  return datasetVersions.get(dataset) ?? 0;
}

export function invalidateDatasetCache(dataset: NetworkDataset): number {
  const next = (datasetVersions.get(dataset) ?? 0) + 1;
  cacheInvalidations += 1;
  datasetVersions.set(dataset, next);
  datasetCaches.set(dataset, new Map());
  return next;
}

export function getCachedOrCompute<T>(
  dataset: NetworkDataset,
  cacheKey: string,
  computeFn: () => T
): T {
  const version = getDatasetVersion(dataset);
  const fullKey = `v${version}:${cacheKey}`;
  let map = datasetCaches.get(dataset);
  if (!map) {
    map = new Map();
    datasetCaches.set(dataset, map);
  }
  if (map.has(fullKey)) {
    cacheHits += 1;
    return map.get(fullKey) as T;
  }
  cacheMisses += 1;
  const computed = computeFn();
  // Keep per-dataset cache bounded
  if (map.size > 400) {
    map.clear();
  }
  map.set(fullKey, computed);
  return computed;
}

export function getCacheStats(): {
  hits: number;
  misses: number;
  invalidations: number;
  hitRatePct: number;
} {
  const total = cacheHits + cacheMisses;
  return {
    hits: cacheHits,
    misses: cacheMisses,
    invalidations: cacheInvalidations,
    hitRatePct: total > 0 ? Math.round((cacheHits / total) * 1000) / 10 : 0,
  };
}

export function resetCacheStats(): void {
  cacheHits = 0;
  cacheMisses = 0;
  cacheInvalidations = 0;
}
