import { GoogleGenAI, ThinkingLevel, type Content } from '@google/genai';
import { getErrorMessage } from '../../src/shared/errors.ts';
import type { GeminiConnectionStatus } from '../../src/shared/types.ts';

export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash';
export const FALLBACK_GEMINI_MODEL = 'gemini-3.5-flash-lite';
export const VERIFIED_FALLBACK_CHAIN = [
  'gemini-3.5-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-3.6-flash',
  'gemini-3.7-flash',
  'gemini-3.8-flash',
] as const;

export const REQUEST_TIMEOUT_MS = 25_000;
const MAX_RETRIES = 2;
const MAX_TIMEOUT_RETRIES = 1;
const MAX_RETRY_BACKOFF_MS = 5_000;
const DAILY_QUOTA_COOLDOWN_MS = 15 * 60_000;
const MODEL_NOT_FOUND_COOLDOWN_MS = 60 * 60_000;

let activeVerifiedModel: string | null = null;
let activeVerifiedForPrimary: string | null = null;
const modelCooldownUntil = new Map<string, number>();

export type GeminiGenerateContentParams = Parameters<GoogleGenAI['models']['generateContent']>[0];
export type GeminiListModelsParams = Parameters<GoogleGenAI['models']['list']>[0];

export interface MinimalGenAIClient {
  models: {
    generateContent: (params: GeminiGenerateContentParams) => Promise<{
      text?: string;
      functionCalls?: Array<{ id?: string; name?: string; args?: Record<string, unknown> }>;
      candidates?: Array<{ content?: Content }>;
    }>;
    list?: (params?: GeminiListModelsParams) => Promise<
      AsyncIterable<{
        name?: string;
        displayName?: string;
        supportedActions?: string[];
        supportedGenerationMethods?: string[];
      }>
    >;
  };
}

let testClientFactory: (() => MinimalGenAIClient | null) | null = null;

/**
 * Override the Gemini SDK client factory inside automated tests.
 */
export function setGeminiClientFactoryForTests(factory: (() => MinimalGenAIClient | null) | null): void {
  testClientFactory = factory;
}

export function isApiKeyConfigured(): boolean {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  return Boolean(apiKey && apiKey !== 'MY_GEMINI_API_KEY');
}

export function hasActiveGeminiClient(): boolean {
  return testClientFactory ? Boolean(testClientFactory()) : isApiKeyConfigured();
}

export function getGeminiClient(): MinimalGenAIClient | null {
  if (testClientFactory) {
    return testClientFactory();
  }
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  const sdk = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  return {
    models: {
      generateContent: (params) => sdk.models.generateContent(params),
      list: (params) => sdk.models.list(params),
    },
  };
}

export function markModelCooldown(modelName: string, errMsg: string): void {
  if (isDailyQuotaExhaustedError(errMsg)) {
    modelCooldownUntil.set(modelName, Date.now() + DAILY_QUOTA_COOLDOWN_MS);
  } else if (errMsg.includes('404') || errMsg.includes('NOT_FOUND')) {
    modelCooldownUntil.set(modelName, Date.now() + MODEL_NOT_FOUND_COOLDOWN_MS);
  }
}

export function clearModelCooldowns(): void {
  modelCooldownUntil.clear();
}

function isModelInCooldown(modelName: string): boolean {
  const until = modelCooldownUntil.get(modelName);
  if (!until) return false;
  if (Date.now() >= until) {
    modelCooldownUntil.delete(modelName);
    return false;
  }
  return true;
}

export function setActiveVerifiedModel(modelName: string | null, primaryModel: string | null): void {
  activeVerifiedModel = modelName;
  activeVerifiedForPrimary = primaryModel;
}

export function getPrimaryConfiguredGeminiModel(): string {
  const fromEnv = process.env.GEMINI_MODEL?.trim();
  return fromEnv && fromEnv.length >= 3 ? fromEnv : DEFAULT_GEMINI_MODEL;
}

export function getConfiguredGeminiModel(): string {
  const primary = getPrimaryConfiguredGeminiModel();
  if (activeVerifiedModel && activeVerifiedForPrimary === primary) {
    return activeVerifiedModel;
  }
  return primary;
}

export function getThinkingConfig(modelName: string): { thinkingLevel: ThinkingLevel } {
  return modelName.includes('flash-lite')
    ? { thinkingLevel: ThinkingLevel.MINIMAL }
    : { thinkingLevel: ThinkingLevel.LOW };
}

export function getFallbackModelCandidate(primaryModel: string): string | null {
  if (process.env.GEMINI_DISABLE_FALLBACK === 'true') return null;
  const fallback = process.env.GEMINI_FALLBACK_MODEL?.trim() || FALLBACK_GEMINI_MODEL;
  return fallback && fallback !== primaryModel ? fallback : null;
}

export function getCandidateGeminiModels(opts: { ignoreCooldown?: boolean } = {}): string[] {
  const primary = getPrimaryConfiguredGeminiModel();
  const rawCandidates: string[] = [];
  const pushUnique = (m: string | null | undefined) => {
    const clean = m?.trim();
    if (clean && !rawCandidates.includes(clean)) {
      rawCandidates.push(clean);
    }
  };

  if (activeVerifiedModel && activeVerifiedForPrimary === primary) {
    pushUnique(activeVerifiedModel);
  }
  pushUnique(primary);

  if (process.env.GEMINI_DISABLE_FALLBACK !== 'true') {
    pushUnique(process.env.GEMINI_FALLBACK_MODEL);
    pushUnique(DEFAULT_GEMINI_MODEL);
    pushUnique(FALLBACK_GEMINI_MODEL);
    for (const model of VERIFIED_FALLBACK_CHAIN) {
      pushUnique(model);
    }
  }

  if (opts.ignoreCooldown) {
    return rawCandidates;
  }

  const healthy = rawCandidates.filter((m) => !isModelInCooldown(m));
  return healthy.length > 0 ? healthy : rawCandidates;
}

/**
 * Extract a retry delay (in ms) hinted by a Gemini API error message, e.g.
 * `"retryDelay": "2s"` or `"Please retry in 1.5s"` or `"Please retry in 1h40m"`.
 */
export function parseRetryDelayMs(msg: string): number | null {
  const hourMinMatch = msg.match(/retry in\s+(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?/i);
  if (hourMinMatch && (hourMinMatch[1] || hourMinMatch[2] || hourMinMatch[3])) {
    const hours = Number(hourMinMatch[1] ?? 0);
    const mins = Number(hourMinMatch[2] ?? 0);
    const secs = Number(hourMinMatch[3] ?? 0);
    const totalMs = Math.round((hours * 3600 + mins * 60 + secs) * 1000);
    if (totalMs > 0) return totalMs;
  }

  const jsonDelayMatch = msg.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i);
  if (jsonDelayMatch) {
    const secs = Number(jsonDelayMatch[1]);
    if (Number.isFinite(secs) && secs > 0) return Math.round(secs * 1000);
  }
  return null;
}

/**
 * Identify exhausted daily quotas or zero-allowance free-tier limits that MUST NOT be retried.
 */
export function isDailyQuotaExhaustedError(msg: string): boolean {
  if (
    /GenerateRequestsPerDay/i.test(msg) ||
    /PerDay/i.test(msg) ||
    /\bper\s+day\b/i.test(msg) ||
    /daily\s+quota/i.test(msg) ||
    /limit:\s*0\b/i.test(msg)
  ) {
    return true;
  }
  const hintedDelayMs = parseRetryDelayMs(msg);
  // A retry delay > 60s on a 429/RESOURCE_EXHAUSTED signals daily/long-window quota exhaustion, not a burst.
  if (hintedDelayMs !== null && hintedDelayMs > 60_000 && /429|RESOURCE_EXHAUSTED|quota/i.test(msg)) {
    return true;
  }
  return false;
}

/**
 * Identify temporary per-minute rate limits or transient upstream errors eligible for bounded retry.
 */
export function isTemporaryRateLimitOrTransientError(msg: string): boolean {
  if (isDailyQuotaExhaustedError(msg)) return false;
  return (
    msg.includes('429') ||
    msg.includes('500') ||
    msg.includes('502') ||
    msg.includes('503') ||
    msg.includes('504') ||
    msg.includes('INTERNAL') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('UNAVAILABLE') ||
    msg.includes('timed out') ||
    msg.includes('ECONNRESET') ||
    msg.includes('ECONNREFUSED') ||
    msg.includes('ETIMEDOUT') ||
    /fetch failed|network error/i.test(msg)
  );
}

/**
 * Identify errors where failing over to a secondary configured Gemini model is appropriate.
 */
export function isModelFailoverError(msg: string): boolean {
  return (
    isDailyQuotaExhaustedError(msg) ||
    msg.includes('429') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('404') ||
    msg.includes('NOT_FOUND') ||
    msg.includes('500') ||
    msg.includes('502') ||
    msg.includes('503') ||
    msg.includes('504') ||
    msg.includes('INTERNAL') ||
    msg.includes('UNAVAILABLE') ||
    msg.includes('timed out')
  );
}

/**
 * Produce a concise, user-safe failure reason label for failover diagnostics.
 */
export function summarizeModelFailureReason(msg: string): string {
  if (isDailyQuotaExhaustedError(msg)) return '429 daily quota exhausted';
  if (msg.includes('404') || msg.includes('NOT_FOUND')) return '404 model unavailable';
  if (msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED')) return '429 rate limit exceeded';
  if (msg.includes('503') || msg.includes('UNAVAILABLE')) return '503 temporarily unavailable';
  if (msg.includes('timed out')) return 'request timed out';
  return msg.slice(0, 140);
}

export async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function callGeminiWithRetry<T>(fn: () => Promise<T>, label: string): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      return await withTimeout(fn(), REQUEST_TIMEOUT_MS, label);
    } catch (err: unknown) {
      lastError = err;
      const msg = getErrorMessage(err);
      // Never repeatedly retry exhausted daily quotas — fail fast so fallback model can take over immediately.
      if (isDailyQuotaExhaustedError(msg)) {
        throw err;
      }
      const isTimeout = msg.includes('timed out');
      const isRetryable = isTemporaryRateLimitOrTransientError(msg);
      const maxAttemptsForError = isTimeout ? MAX_TIMEOUT_RETRIES : MAX_RETRIES;
      if (!isRetryable || attempt >= maxAttemptsForError) {
        throw err;
      }
      const hintedDelay = parseRetryDelayMs(msg);
      const baseBackoff = testClientFactory ? 25 : 650 * 2 ** attempt;
      const delayMs =
        hintedDelay !== null && hintedDelay <= MAX_RETRY_BACKOFF_MS
          ? Math.max(testClientFactory ? 10 : 300, hintedDelay)
          : Math.min(baseBackoff, MAX_RETRY_BACKOFF_MS);
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  throw lastError;
}

/**
 * Shared runtime Gemini connectivity state inspected by both the multi-agent
 * orchestrator and the conversational Decision Assistant.
 */
export const connectionState: GeminiConnectionStatus = {
  connected: false,
  mode: 'algorithm_fallback',
  modelName: getConfiguredGeminiModel(),
  apiKeyConfigured: isApiKeyConfigured(),
  structuredOutputVerified: false,
  functionCallingVerified: false,
  lastTestedAt: null,
  lastSuccessfulRequestAt: null,
  lastLatencyMs: null,
  errorMessage: null,
  activeWorkflowStatus: 'idle',
};

export function resetGeminiConnectionState(): void {
  activeVerifiedModel = null;
  activeVerifiedForPrimary = null;
  modelCooldownUntil.clear();
  connectionState.connected = false;
  connectionState.mode = 'algorithm_fallback';
  connectionState.modelName = getConfiguredGeminiModel();
  connectionState.apiKeyConfigured = isApiKeyConfigured();
  connectionState.structuredOutputVerified = false;
  connectionState.functionCallingVerified = false;
  connectionState.lastTestedAt = null;
  connectionState.lastSuccessfulRequestAt = null;
  connectionState.lastLatencyMs = null;
  connectionState.errorMessage = null;
  connectionState.activeWorkflowStatus = 'idle';
}
