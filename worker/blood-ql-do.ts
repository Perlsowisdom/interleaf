/**
 * Durable Object controller (`BloodQlDO`) for the persistent in-memory Blood 0.0.28
 * Interleaf Library & QL Cloudflare Container (`interleaf-blood-ql`, `basic` 1 GiB RAM).
 *
 * Plain class with zero `cloudflare:workers` import so Bun/Node test harnesses import
 * `worker/index.ts` directly without a special runtime shim.
 *
 * Lifecycle:
 *   - Keeps 1 warm `basic` container (`maxInstances: 1`) running 24/7 via a 4-minute DO alarm
 *     paired with a 10-minute container inactivity timeout.
 *   - Preloads all 54 packs (1,045 `.leaf` files) + 13,116 Strong's codes in RAM (~616 ms boot,
 *     ~637 MiB RSS) so novel cold chapter/Strong's/whole-Bible QL queries execute in 0.6–80 ms.
 *   - Any startup error or transient failure returns 503 so `worker/library-api.ts` seamlessly
 *     falls back to the static-shard Rust WASM engine with zero downtime.
 */

export interface BloodContainerFetcherLike {
  fetch(input: Request | string, init?: RequestInit): Promise<Response>;
}

export interface BloodContainerLike {
  readonly running: boolean;
  start(options?: { enableInternet?: boolean; env?: Record<string, string>; entrypoint?: string[] }): void;
  monitor(): Promise<void>;
  getTcpPort(port: number): BloodContainerFetcherLike;
  setInactivityTimeout?(durationMs: number | bigint): Promise<void>;
}

export interface BloodQlDOStateLike {
  readonly container?: BloodContainerLike;
  readonly storage: {
    setAlarm(scheduledTime: number | Date): Promise<void>;
    getAlarm?(): Promise<number | null>;
  };
  waitUntil?(promise: Promise<unknown>): void;
}

const BLOOD_QL_PORT = 8789;
const INACTIVITY_TIMEOUT_MS = 10 * 60 * 1000;
const KEEPALIVE_INTERVAL_MS = 4 * 60 * 1000;
const READY_TIMEOUT_MS = 15_000;
// Global cap on cache-miss queries entering the single Firecracker container per minute.
// Excess requests return 503 so the Worker seamlessly falls back to static-asset WASM,
// bounding worst-case container active CPU cost to ~$0.00-$0.25/mo even under a botnet flood.
const MAX_CONTAINER_REQ_PER_MIN = 120;

export class BloodQlDO {
  private readonly ctx: BloodQlDOStateLike;
  private ready = false;
  private bootPromise: Promise<BloodContainerFetcherLike> | null = null;
  private lastKeepAliveAt = 0;
  private windowStartMs = 0;
  private windowCount = 0;

  constructor(ctx: BloodQlDOStateLike, _env?: unknown) {
    this.ctx = ctx;
    // Do NOT attach `ctx.waitUntil(container.monitor())` here — keeping a long-lived
    // unresolved waitUntil promise prevents DO hibernation and would bill 336k GB-s/mo
    // of DO duration. Without it, BloodQlDO hibernates between requests (~$0/mo DO cost).
    const container = ctx.container;
    if (container?.running) {
      this.refreshInactivityAndAlarm(container);
    }
  }

  private checkGlobalBudget(pathname: string): boolean {
    if (pathname === "/health") return true;
    const now = Date.now();
    if (now - this.windowStartMs >= 60_000) {
      this.windowStartMs = now;
      this.windowCount = 1;
      return true;
    }
    if (this.windowCount >= MAX_CONTAINER_REQ_PER_MIN) {
      return false;
    }
    this.windowCount += 1;
    return true;
  }

  private refreshInactivityAndAlarm(container: BloodContainerLike): void {
    const now = Date.now();
    if (now - this.lastKeepAliveAt < 60_000) return;
    this.lastKeepAliveAt = now;
    if (typeof container.setInactivityTimeout === "function") {
      const p = container.setInactivityTimeout(INACTIVITY_TIMEOUT_MS).catch(() => {});
      this.ctx.waitUntil?.(p);
    }
    const alarmP = this.ctx.storage.setAlarm(now + KEEPALIVE_INTERVAL_MS).catch(() => {});
    this.ctx.waitUntil?.(alarmP);
  }

  private async ensureReady(): Promise<BloodContainerFetcherLike> {
    const container = this.ctx.container;
    if (!container) {
      throw new Error("Container binding unavailable on BloodQlDO.");
    }
    const port = container.getTcpPort(BLOOD_QL_PORT);
    if (container.running && this.ready) {
      this.refreshInactivityAndAlarm(container);
      return port;
    }
    if (this.bootPromise) {
      return await this.bootPromise;
    }

    this.bootPromise = (async () => {
      if (!container.running) {
        this.ready = false;
        container.start({ enableInternet: false });
      }
      this.lastKeepAliveAt = 0;
      this.refreshInactivityAndAlarm(container);

      const deadline = Date.now() + READY_TIMEOUT_MS;
      let delayMs = 120;
      while (Date.now() < deadline) {
        try {
          const res = await port.fetch("http://container/health");
          if (res.ok) {
            await res.arrayBuffer().catch(() => {});
            this.ready = true;
            return port;
          }
          await res.arrayBuffer().catch(() => {});
        } catch {
          // Container still starting or preloading library (~616 ms)
        }
        await new Promise((r) => setTimeout(r, delayMs));
        delayMs = Math.min(300, delayMs + 40);
      }
      throw new Error("Timed out waiting for Blood QL container port 8789.");
    })();

    try {
      return await this.bootPromise;
    } finally {
      this.bootPromise = null;
    }
  }

  async alarm(): Promise<void> {
    // Always schedule the next keep-alive first so transient errors never break the loop
    try {
      await this.ctx.storage.setAlarm(Date.now() + KEEPALIVE_INTERVAL_MS);
    } catch {
      // Ignore storage alarm errors in minimal mocks
    }
    const container = this.ctx.container;
    if (!container) return;
    try {
      const port = await this.ensureReady();
      const res = await port.fetch("http://container/health");
      await res.arrayBuffer().catch(() => {});
      if (typeof container.setInactivityTimeout === "function") {
        await container.setInactivityTimeout(INACTIVITY_TIMEOUT_MS).catch(() => {});
      }
    } catch {
      this.ready = false;
    }
  }

  async fetch(request: Request): Promise<Response> {
    const container = this.ctx.container;
    if (!container) {
      return new Response(JSON.stringify({ ok: false, error: "Blood QL container unavailable." }), {
        status: 503,
        headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
      });
    }

    const reqUrl = new URL(request.url);
    if (!this.checkGlobalBudget(reqUrl.pathname)) {
      return new Response(JSON.stringify({ ok: false, error: "Blood QL container budget saturated; falling back." }), {
        status: 503,
        headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
      });
    }

    // Fail-fast on cold boot/rollout: kick off background warmup and immediately return 503 (<1ms)
    // so the Worker serves the user in ~50ms via edge WASM instead of stalling 3s for VM boot.
    if (reqUrl.pathname !== "/health" && !container.running) {
      this.ready = false;
      this.ctx.waitUntil?.(this.ensureReady().catch(() => {}));
      return new Response(JSON.stringify({ ok: false, error: "Blood QL container warming in background." }), {
        status: 503,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Blood-Status": "warming",
        },
      });
    }

    let port: BloodContainerFetcherLike;
    if (reqUrl.pathname === "/health") {
      try {
        const readyP = this.ensureReady();
        this.ctx.waitUntil?.(readyP.catch(() => {}));
        port = await readyP;
      } catch (err) {
        return new Response(
          JSON.stringify({
            ok: false,
            error: err instanceof Error ? err.message : "Blood QL container starting.",
          }),
          {
            status: 503,
            headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
          },
        );
      }
    } else {
      // Container is already running (even after DO hibernation): forward directly with 0 extra /health RTT
      this.refreshInactivityAndAlarm(container);
      port = container.getTcpPort(BLOOD_QL_PORT);
    }

    const targetUrl = `http://container${reqUrl.pathname}${reqUrl.search}`;
    const headers = new Headers(request.headers);
    headers.delete("host");
    const forwarded = new Request(targetUrl, {
      method: request.method,
      headers,
      body: request.method === "GET" || request.method === "HEAD" ? undefined : request.body,
    });

    try {
      const res = await port.fetch(forwarded);
      if (res.ok) this.ready = true;
      return res;
    } catch (err) {
      this.ready = false;
      this.ctx.waitUntil?.(this.ensureReady().catch(() => {}));
      return new Response(
        JSON.stringify({
          ok: false,
          error: err instanceof Error ? err.message : "Blood QL container connection failed.",
        }),
        {
          status: 503,
          headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
        },
      );
    }
  }
}
