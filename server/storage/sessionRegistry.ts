import { AsyncLocalStorage } from 'node:async_hooks';

export interface SessionScopedStoreLike {
  clearAutoAnalysisTimers(): void;
  registerAutoAnalysisHandler(cb: (reasons: string[]) => boolean | Promise<boolean>): void;
}

interface SessionStoreContext<T extends SessionScopedStoreLike> {
  sessionKey: string;
  store: T;
}

interface ManagedDemoSession<T extends SessionScopedStoreLike> {
  store: T;
  createdAt: number;
  lastAccessedAt: number;
}

export interface SessionRegistryOptions {
  maxConcurrentDemoSessions?: number;
  demoSessionIdleTtlMs?: number;
}

const DEFAULT_MAX_CONCURRENT_DEMO_SESSIONS = 50;
const DEFAULT_DEMO_SESSION_IDLE_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours

/**
 * Manages AsyncLocalStorage-isolated in-memory demo sandboxes with LRU eviction and idle TTL pruning,
 * exposing a transparent Proxy that routes calls to the active sandbox or primary store.
 */
export function createSessionStoreRegistry<T extends SessionScopedStoreLike>(
  primaryStore: T,
  createSandboxStore: () => T,
  options?: SessionRegistryOptions
) {
  const maxSessions = options?.maxConcurrentDemoSessions ?? DEFAULT_MAX_CONCURRENT_DEMO_SESSIONS;
  const idleTtlMs = options?.demoSessionIdleTtlMs ?? DEFAULT_DEMO_SESSION_IDLE_TTL_MS;

  const sessionContextStorage = new AsyncLocalStorage<SessionStoreContext<T>>();
  const demoSessionStores = new Map<string, ManagedDemoSession<T>>();
  let sharedAutoAnalysisHandler: ((reasons: string[]) => boolean | Promise<boolean>) | null = null;

  function pruneExpiredDemoSessions(now = Date.now()): void {
    for (const [sessionId, entry] of demoSessionStores.entries()) {
      if (now - entry.lastAccessedAt > idleTtlMs) {
        entry.store.clearAutoAnalysisTimers();
        demoSessionStores.delete(sessionId);
      }
    }
  }

  function evictLeastRecentlyUsedSession(): void {
    let oldestKey: string | null = null;
    let oldestAccess = Number.POSITIVE_INFINITY;
    for (const [key, entry] of demoSessionStores.entries()) {
      if (entry.lastAccessedAt < oldestAccess) {
        oldestAccess = entry.lastAccessedAt;
        oldestKey = key;
      }
    }
    if (oldestKey) {
      demoSessionStores.get(oldestKey)?.store.clearAutoAnalysisTimers();
      demoSessionStores.delete(oldestKey);
    }
  }

  function getOrCreateDemoStore(demoSessionId: string): T {
    const now = Date.now();
    pruneExpiredDemoSessions(now);

    const existing = demoSessionStores.get(demoSessionId);
    if (existing) {
      existing.lastAccessedAt = now;
      return existing.store;
    }

    if (demoSessionStores.size >= maxSessions) {
      evictLeastRecentlyUsedSession();
    }

    const sandboxStore = createSandboxStore();
    if (sharedAutoAnalysisHandler) {
      const handler = sharedAutoAnalysisHandler;
      sandboxStore.registerAutoAnalysisHandler((reasons) =>
        runWithDemoSession(demoSessionId, () => handler(reasons))
      );
    }
    demoSessionStores.set(demoSessionId, {
      store: sandboxStore,
      createdAt: now,
      lastAccessedAt: now,
    });
    return sandboxStore;
  }

  function runWithDemoSession<R>(demoSessionId: string, fn: () => R): R {
    const demoStore = getOrCreateDemoStore(demoSessionId);
    return sessionContextStorage.run({ sessionKey: demoSessionId, store: demoStore }, fn);
  }

  function getActiveSessionKey(): string {
    return sessionContextStorage.getStore()?.sessionKey ?? 'primary';
  }

  function getActiveStore(): T {
    return sessionContextStorage.getStore()?.store ?? primaryStore;
  }

  function disposeDemoSession(demoSessionId: string): boolean {
    const entry = demoSessionStores.get(demoSessionId);
    if (!entry) return false;
    entry.store.clearAutoAnalysisTimers();
    demoSessionStores.delete(demoSessionId);
    return true;
  }

  function clearAllDemoSessions(): void {
    for (const entry of demoSessionStores.values()) {
      entry.store.clearAutoAnalysisTimers();
    }
    demoSessionStores.clear();
  }

  function getActiveDemoSessionCount(): number {
    pruneExpiredDemoSessions();
    return demoSessionStores.size;
  }

  const storeProxy: T = new Proxy(primaryStore, {
    get(_target, prop) {
      if (prop === 'registerAutoAnalysisHandler') {
        return (cb: (reasons: string[]) => boolean | Promise<boolean>) => {
          const active = getActiveStore();
          if (active === primaryStore) {
            sharedAutoAnalysisHandler = cb;
            primaryStore.registerAutoAnalysisHandler(cb);
            for (const [demoId, entry] of demoSessionStores.entries()) {
              entry.store.registerAutoAnalysisHandler((reasons) =>
                runWithDemoSession(demoId, () => cb(reasons))
              );
            }
            return;
          }
          active.registerAutoAnalysisHandler(cb);
        };
      }
      const active = getActiveStore();
      const value = Reflect.get(active, prop, active);
      return typeof value === 'function' ? value.bind(active) : value;
    },
  });

  return {
    store: storeProxy,
    getOrCreateDemoStore,
    runWithDemoSession,
    getActiveSessionKey,
    getActiveStore,
    disposeDemoSession,
    clearAllDemoSessions,
    getActiveDemoSessionCount,
  };
}
