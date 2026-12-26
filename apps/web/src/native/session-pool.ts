// Small LRU pool of warm Cairn sessions so switching back to a recently used server is instant
// without tearing down and rebooting WASM/layout workers every time. Evicting or removing a server
// cleanly terminates its DeriveWorker, LayoutWorker, and SSE subscription.
import type { Layouts } from "../canvas/layouts.ts";
import type { Session } from "../data/session.ts";
import type { SavedServer } from "./runtime.ts";

/** Maximum number of warm server sessions kept alive simultaneously. */
export const SESSION_POOL_CAPACITY = 3;

export interface ClosableSession {
  close(): void;
}

export interface TerminableLayouts {
  terminate(): void;
}

export interface WarmSession<
  S extends ClosableSession = Session,
  L extends TerminableLayouts = Layouts,
> {
  readonly server: SavedServer;
  readonly session: S;
  readonly layouts: L;
}

/** LRU pool of warm `(session, layouts)` pairs keyed by `SavedServer.id`. */
export class SessionPool<
  S extends ClosableSession = Session,
  L extends TerminableLayouts = Layouts,
> {
  readonly #start: (server: SavedServer) => Promise<{ session: S; layouts: L }>;
  readonly #capacity: number;
  readonly #entries = new Map<string, WarmSession<S, L>>();

  constructor(
    start: (server: SavedServer) => Promise<{ session: S; layouts: L }>,
    capacity = SESSION_POOL_CAPACITY,
  ) {
    this.#start = start;
    this.#capacity = Math.max(1, capacity);
  }

  /** Number of currently warm sessions in the pool. */
  get size(): number {
    return this.#entries.size;
  }

  /** Whether a warm session for `id` is currently pooled. */
  has(id: string): boolean {
    return this.#entries.has(id);
  }

  /**
   * Returns an existing warm session for `server` (promoting it to most-recently-used), or starts
   * a new one and evicts the least-recently-used entry when over capacity.
   */
  async acquire(server: SavedServer): Promise<WarmSession<S, L>> {
    const existing = this.#entries.get(server.id);
    if (existing !== undefined) {
      if (existing.server.url === server.url && existing.server.token === server.token) {
        this.#entries.delete(server.id);
        const refreshed: WarmSession<S, L> = { ...existing, server };
        this.#entries.set(server.id, refreshed);
        return refreshed;
      }
      this.evict(server.id);
    }

    const started = await this.#start(server);
    const entry: WarmSession<S, L> = { server, session: started.session, layouts: started.layouts };
    // If another acquire raced for the same id while awaiting, tear down the stale one first.
    if (this.#entries.has(server.id)) {
      this.evict(server.id);
    }
    this.#entries.set(server.id, entry);
    this.#trim();
    return entry;
  }

  /** Cleanly terminates and removes the pooled session for `id`, if present. */
  evict(id: string): void {
    const entry = this.#entries.get(id);
    if (entry === undefined) {
      return;
    }
    this.#entries.delete(id);
    entry.session.close();
    entry.layouts.terminate();
  }

  /** Terminates every pooled session (for example on page teardown). */
  clear(): void {
    for (const id of [...this.#entries.keys()]) {
      this.evict(id);
    }
  }

  #trim(): void {
    while (this.#entries.size > this.#capacity) {
      const oldest = this.#entries.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      this.evict(oldest);
    }
  }
}
