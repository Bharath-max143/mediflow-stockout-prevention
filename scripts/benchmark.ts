import { performance } from 'node:perf_hooks';
import {
  analyzeExpiryBatches,
  calculateImpactMetrics,
  forecastAllPairs,
  getCacheStats,
  invalidateDatasetCache,
  optimizeRedistributionPlan,
  resetCacheStats,
} from '../server/engines.ts';
import { createSeedDataset } from '../server/seedData.ts';

function measure(label: string, iterations: number, fn: () => void): { totalMs: number; avgMs: number } {
  const start = performance.now();
  for (let i = 0; i < iterations; i++) {
    fn();
  }
  const totalMs = performance.now() - start;
  const avgMs = totalMs / iterations;
  console.log(
    `${label.padEnd(46)} | ${String(iterations).padStart(3)} runs | total ${totalMs.toFixed(2).padStart(8)} ms | avg ${avgMs.toFixed(3).padStart(7)} ms`
  );
  return { totalMs, avgMs };
}

function runBenchmarks(): void {
  const ds = createSeedDataset();
  const iterations = 15;

  console.log('\nMediFlow AI — Deterministic Engine Efficiency Benchmark (10 Facilities x 30 Medicines = 300 Pairs)');
  console.log('===================================================================================================');

  resetCacheStats();
  const uncachedFc = measure('forecastAllPairs (uncached / invalidated)', iterations, () => {
    invalidateDatasetCache(ds);
    forecastAllPairs(ds);
  });

  resetCacheStats();
  invalidateDatasetCache(ds);
  forecastAllPairs(ds); // warm cache
  const cachedFc = measure('forecastAllPairs (versioned cache hit)', iterations, () => {
    forecastAllPairs(ds);
  });

  const uncachedExp = measure('analyzeExpiryBatches (uncached)', iterations, () => {
    invalidateDatasetCache(ds);
    analyzeExpiryBatches(ds);
  });

  invalidateDatasetCache(ds);
  analyzeExpiryBatches(ds);
  const cachedExp = measure('analyzeExpiryBatches (versioned cache hit)', iterations, () => {
    analyzeExpiryBatches(ds);
  });

  const uncachedOpt = measure('optimizeRedistributionPlan (cold forecast)', iterations, () => {
    invalidateDatasetCache(ds);
    optimizeRedistributionPlan(ds);
  });

  invalidateDatasetCache(ds);
  forecastAllPairs(ds);
  analyzeExpiryBatches(ds);
  const warmOpt = measure('optimizeRedistributionPlan (warm cache)', iterations, () => {
    optimizeRedistributionPlan(ds);
  });

  const uncachedImpact = measure('calculateImpactMetrics (uncached)', iterations, () => {
    invalidateDatasetCache(ds);
    calculateImpactMetrics(ds, { includeProposed: true });
  });

  invalidateDatasetCache(ds);
  calculateImpactMetrics(ds, { includeProposed: true });
  const cachedImpact = measure('calculateImpactMetrics (versioned cache hit)', iterations, () => {
    calculateImpactMetrics(ds, { includeProposed: true });
  });

  const stats = getCacheStats();
  console.log('===================================================================================================');
  console.log(
    `Speedups: forecastAllPairs=${(uncachedFc.avgMs / Math.max(0.001, cachedFc.avgMs)).toFixed(1)}x | analyzeExpiry=${(uncachedExp.avgMs / Math.max(0.001, cachedExp.avgMs)).toFixed(1)}x | redistribution=${(uncachedOpt.avgMs / Math.max(0.001, warmOpt.avgMs)).toFixed(1)}x | impact=${(uncachedImpact.avgMs / Math.max(0.001, cachedImpact.avgMs)).toFixed(1)}x`
  );
  console.log(`Cache telemetry: hits=${stats.hits}, misses=${stats.misses}, invalidations=${stats.invalidations}\n`);
}

runBenchmarks();
