/**
 * Public Interleaf Open Library & Full Interleaf QL API (`/v1/library/*`).
 *
 * Serves the 54-pack (~270 MB) Open `.leaf` Library from Cloudflare R2 (`LIBRARY_BUCKET`)
 * using pre-built per-chapter shards (`chapters/<BOOK>.<CH>.leaf.gz`) + pack files,
 * evaluated exclusively through the single-source Rust WASM engine (`interleaf_wasm.wasm`).
 *
 * Guardrails:
 *   - Edge Cache API (`caches.default`) on all GET routes with allowlisted canonical cache keys
 *   - Native Cloudflare Rate Limiting (`LIBRARY_GET_RL`) + in-isolate fallback
 *   - Strict resource caps preventing Worker OOM & R2 Class B spikes (max 12 R2 reads, 8 MB raw,
 *     512-char query, 500 items/response)
 */

import {
  evaluateQueryFilesWasm,
  expandRefWasm,
  formatActorWasm,
  formatDocumentWasm,
  isCorpusLoadedWasm,
  liftQueryWasm,
  loadCorpusWasm,
  parseDocumentWasm,
  parseQueryPartsWasm,
  parseRefWasm,
  type WorkerArtifact,
  type WorkerBlame,
  type WorkerParsedDoc,
  type WorkerQueryResult,
  type WorkerQueryResultItem,
} from "./wasm";
import {
  LIBRARY_API_LIMITS,
  LIBRARY_CORS,
  LIBRARY_PASSAGE_TARGETS,
} from "../scripts/library-contract.mjs";
import {
  executeInterlinearPassage,
  executeLexiconLookup,
  resetLibraryLangCachesForTest,
} from "./library-lang";
import {
  ALLOWED_QL_UI_ACTIONS,
  classifyApiError,
  emitLibraryTelemetry,
  normalizeLibrarySource,
  normalizeOriginHost,
  sanitizeQueryPreview,
  sanitizeUiDetail,
} from "./library-telemetry";

export interface LibraryR2ObjectLike {
  body?: ReadableStream | null;
  size: number;
  httpEtag?: string;
}

export interface LibraryR2BucketLike {
  get(key: string): Promise<LibraryR2ObjectLike | null>;
  head(key: string): Promise<LibraryR2ObjectLike | null>;
}

export interface RateLimitBindingLike {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface LibraryAssetsFetcherLike {
  fetch(input: Request | string): Promise<Response>;
}

export interface BloodQlNamespaceLike {
  idFromName(name: string): unknown;
  get(id: unknown, options?: { locationHint?: string }): { fetch(request: Request): Promise<Response> };
}

export interface LibraryApiEnv {
  ASSETS?: LibraryAssetsFetcherLike;
  LIBRARY_BUCKET?: LibraryR2BucketLike;
  LIBRARY_GET_RL?: RateLimitBindingLike;
  LIBRARY_POST_RL?: RateLimitBindingLike;
  BLOOD_QL_DO?: BloodQlNamespaceLike;
}

interface CatalogBookShard {
  readonly path: string;
  readonly notes: number;
  readonly xrefs: number;
  readonly chains: number;
  readonly rawBytes: number;
}

interface CatalogPack {
  readonly id: string;
  readonly category: string;
  readonly title: string;
  readonly shortTitle: string;
  readonly author: string;
  readonly by: string;
  readonly description: string;
  readonly license: string;
  readonly licenseUrl: string | null;
  readonly upstreamUrl: string;
  readonly kind: "single" | "sharded";
  readonly notes: number;
  readonly xrefs: number;
  readonly chains: number;
  readonly rawBytes: number;
  readonly path?: string;
  readonly books?: Record<string, CatalogBookShard>;
}

interface LibraryCatalog {
  readonly version: number;
  readonly updatedAt: string;
  readonly totals: {
    readonly packs: number;
    readonly files: number;
    readonly notes: number;
    readonly xrefs: number;
    readonly chains: number;
    readonly rawBytes: number;
  };
  readonly packs: readonly CatalogPack[];
}

interface ChapterIndexMeta {
  readonly rawBytes: number;
  readonly gzBytes: number;
  readonly packs: readonly string[];
}

interface ChaptersIndex {
  readonly version: number;
  readonly updatedAt: string;
  readonly totals: {
    readonly chapters: number;
    readonly packs: number;
    readonly rawBytes: number;
    readonly gzBytes: number;
  };
  readonly chapters: Record<string, ChapterIndexMeta>;
}

export { LIBRARY_API_LIMITS };

const HF_DATASET_URL = "https://huggingface.co/datasets/dpshade22/open-bible-commentaries";
const PACK_MARKER_RE = /^# === pack:([a-z0-9_-]+) ===$/;
const VALID_PASSAGE_TARGETS = new Set<string>(LIBRARY_PASSAGE_TARGETS);

export interface ShardReadOptions {
  readonly assets?: LibraryAssetsFetcherLike;
  readonly cacheOrigin?: string;
  readonly waitUntil?: (p: Promise<unknown>) => void;
  readonly skipL1?: boolean;
}

export interface ShardReadResult {
  readonly text: string | null;
  readonly r2Read: boolean;
  readonly cacheLayer: "l1" | "l2" | "assets" | "r2" | "miss";
}

// Isolate-scoped metadata cache (5 min TTL) to avoid re-reading catalog.json on every request
let cachedCatalog: { data: LibraryCatalog; expiresAt: number } | null = null;
let cachedChapterIdx: { data: ChaptersIndex | null; expiresAt: number } | null = null;
let corpusLoadPromise: Promise<{ count: number; r2Read: boolean }> | null = null;
let activeWasmCorpusKey = "";

// L1 in-isolate bounded byte-budget LRU cache for decompressed chapter/pack/global shards
const SHARD_L1_TTL_MS = 10 * 60_000;
const SHARD_L1_MAX_BYTES = 12 * 1024 * 1024;
const SHARD_L1_MAX_ENTRY_BYTES = 4 * 1024 * 1024;
const shardLruCache = new Map<string, { text: string; bytes: number; expiresAt: number }>();
let shardLruBytes = 0;
const inflightShardReads = new Map<string, Promise<ShardReadResult>>();

// In-isolate fixed-window fallback limiter used when Cloudflare native rateLimit bindings aren't attached
const fallbackBuckets = new Map<string, { count: number; resetAt: number }>();

export function resetLibraryApiCachesForTest(): void {
  cachedCatalog = null;
  cachedChapterIdx = null;
  corpusLoadPromise = null;
  activeWasmCorpusKey = "";
  shardLruCache.clear();
  shardLruBytes = 0;
  inflightShardReads.clear();
  fallbackBuckets.clear();
  resetLibraryLangCachesForTest();
}

function getShardFromL1(gzKey: string): string | null {
  const hit = shardLruCache.get(gzKey);
  if (!hit) return null;
  if (hit.expiresAt <= Date.now()) {
    shardLruCache.delete(gzKey);
    shardLruBytes = Math.max(0, shardLruBytes - hit.bytes);
    return null;
  }
  // Refresh LRU recency
  shardLruCache.delete(gzKey);
  shardLruCache.set(gzKey, hit);
  return hit.text;
}

function putShardInL1(gzKey: string, text: string): void {
  const bytes = text.length;
  if (bytes > SHARD_L1_MAX_ENTRY_BYTES) return;
  const existing = shardLruCache.get(gzKey);
  if (existing) {
    shardLruCache.delete(gzKey);
    shardLruBytes = Math.max(0, shardLruBytes - existing.bytes);
  }
  while (shardLruBytes + bytes > SHARD_L1_MAX_BYTES && shardLruCache.size > 0) {
    const oldest = shardLruCache.entries().next().value as [string, { bytes: number }] | undefined;
    if (!oldest) break;
    shardLruCache.delete(oldest[0]);
    shardLruBytes = Math.max(0, shardLruBytes - oldest[1].bytes);
  }
  shardLruCache.set(gzKey, { text, bytes, expiresAt: Date.now() + SHARD_L1_TTL_MS });
  shardLruBytes += bytes;
}

async function ensureFullCorpusLoaded(
  bucket: LibraryR2BucketLike | undefined,
  opts: ShardReadOptions = {},
): Promise<{ loaded: boolean; r2Reads: number }> {
  if (!isCorpusLoadedWasm()) {
    activeWasmCorpusKey = "";
  }
  if (activeWasmCorpusKey === "full" && isCorpusLoadedWasm()) {
    return { loaded: true, r2Reads: 0 };
  }
  if (corpusLoadPromise) {
    const res = await corpusLoadPromise;
    return { loaded: res.count > 0, r2Reads: 0 };
  }
  corpusLoadPromise = (async () => {
    const res = await readCachedGzipR2Text(bucket, "global/corpus-bsb-strongs.tsv.gz", {
      ...opts,
      skipL1: true,
    });
    if (!res.text) return { count: 0, r2Read: false };
    const count = loadCorpusWasm(res.text);
    if (count > 0) activeWasmCorpusKey = "full";
    return { count, r2Read: res.r2Read };
  })();
  try {
    const res = await corpusLoadPromise;
    corpusLoadPromise = null;
    return { loaded: res.count > 0, r2Reads: res.r2Read ? 1 : 0 };
  } catch (err) {
    corpusLoadPromise = null;
    throw err;
  }
}

/**
 * Loads only the requested chapters' or books' BSB+KJV+Strong's TSV rows (`~8–40 KB` for 1–4 chapters,
 * `< 2 ms` WASM load) from static `corpus/books/<BOOK>.tsv.gz` shards instead of parsing the entire
 * 9.9 MB 31,086-verse Bible TSV on cold isolates. Gracefully falls back to full corpus if per-book
 * shards are absent (e.g. minimal unit-test mock buckets).
 */
async function ensureScopedCorpusLoaded(
  bucket: LibraryR2BucketLike | undefined,
  scope: { readonly chapters?: readonly string[]; readonly books?: readonly string[] },
  opts: ShardReadOptions = {},
): Promise<{ loaded: boolean; r2Reads: number; chapterTsv: string | null }> {
  if (!isCorpusLoadedWasm()) {
    activeWasmCorpusKey = "";
  }

  const chapters = scope.chapters && scope.chapters.length > 0 && scope.chapters.length <= LIBRARY_API_LIMITS.maxChaptersPerQuery
    ? [...new Set(scope.chapters)].sort()
    : null;
  const books = chapters
    ? [...new Set(chapters.map((c) => c.split(".")[0]!).filter(Boolean))].sort()
    : scope.books && scope.books.length > 0 && scope.books.length <= 6
      ? [...new Set(scope.books)].sort()
      : null;

  if (books && books.length > 0) {
    const bookShards = await Promise.all(
      books.map((b) => readCachedGzipR2Text(bucket, `corpus/books/${b}.tsv.gz`, opts)),
    );
    if (bookShards.every((s) => s.text !== null)) {
      const r2Reads = bookShards.reduce((sum, s) => sum + (s.r2Read ? 1 : 0), 0);
      if (chapters) {
        const prefixes = chapters.map((c) => `${c}.`);
        const matchedLines: string[] = [];
        for (const shard of bookShards) {
          for (const line of shard.text!.split("\n")) {
            if (line && prefixes.some((p) => line.startsWith(p))) {
              matchedLines.push(line);
            }
          }
        }
        const chapterTsv = matchedLines.length > 0 ? `${matchedLines.join("\n")}\n` : "";
        const wantedKey = `chapters:${chapters.join(",")}`;
        if (activeWasmCorpusKey !== "full" && activeWasmCorpusKey !== wantedKey && chapterTsv) {
          const count = loadCorpusWasm(chapterTsv);
          if (count > 0) activeWasmCorpusKey = wantedKey;
        }
        return { loaded: isCorpusLoadedWasm() || matchedLines.length === 0, r2Reads, chapterTsv };
      }

      const combinedBookTsv = `${bookShards.map((s) => s.text!.trimEnd()).join("\n")}\n`;
      const wantedKey = `books:${books.join(",")}`;
      if (activeWasmCorpusKey !== "full" && activeWasmCorpusKey !== wantedKey) {
        const count = loadCorpusWasm(combinedBookTsv);
        if (count > 0) activeWasmCorpusKey = wantedKey;
      }
      return { loaded: isCorpusLoadedWasm(), r2Reads, chapterTsv: null };
    }
  }

  const full = await ensureFullCorpusLoaded(bucket, opts);
  return { loaded: full.loaded, r2Reads: full.r2Reads, chapterTsv: null };
}

function queryNeedsScriptureCorpus(target: string, query: string): boolean {
  return (
    target === "verses" ||
    target === "chapters" ||
    /\b(?:strongs|word|entity)\b|\btext\s*\[/i.test(query)
  );
}

function corsHeaders(extra: Record<string, string> = {}): Headers {
  const h = new Headers({
    "Access-Control-Allow-Origin": LIBRARY_CORS.allowOrigin,
    "Access-Control-Allow-Methods": LIBRARY_CORS.allowMethods,
    "Access-Control-Allow-Headers": LIBRARY_CORS.allowHeaders,
    "Access-Control-Max-Age": LIBRARY_CORS.maxAge,
    "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex",
    ...extra,
  });
  return h;
}

function jsonResponse(body: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(`${JSON.stringify(body)}\n`, {
    status,
    headers: corsHeaders({
      "Content-Type": "application/json; charset=utf-8",
      ...extraHeaders,
    }),
  });
}

function clientIpFromRequest(request: Request): string {
  const cfIp = request.headers.get("cf-connecting-ip")?.trim();
  if (cfIp) return cfIp;
  const xff = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return xff || "anonymous";
}

async function checkRateLimit(
  request: Request,
  env: LibraryApiEnv,
): Promise<{ ok: boolean; limit: number; retryAfter: number }> {
  const limit = LIBRARY_API_LIMITS.getRateLimitPerMinute;
  const ip = clientIpFromRequest(request);
  const key = `lib:get:${ip}`;
  const binding = env.LIBRARY_GET_RL;

  if (binding) {
    try {
      const outcome = await binding.limit({ key });
      return { ok: outcome.success, limit, retryAfter: 60 };
    } catch {
      // Fall through to in-isolate limiter if binding throws in local dev/test
    }
  }

  const now = Date.now();
  if (fallbackBuckets.size > 4096) {
    for (const [k, v] of fallbackBuckets) {
      if (v.resetAt <= now) fallbackBuckets.delete(k);
    }
  }
  const existing = fallbackBuckets.get(key);
  if (!existing || existing.resetAt <= now) {
    fallbackBuckets.set(key, { count: 1, resetAt: now + 60_000 });
    return { ok: true, limit, retryAfter: 60 };
  }
  existing.count += 1;
  if (existing.count > limit) {
    const retryAfter = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
    return { ok: false, limit, retryAfter };
  }
  return { ok: true, limit, retryAfter: 60 };
}

async function decodeMaybeGzipBytes(raw: Uint8Array): Promise<string> {
  const isGzip = raw.length >= 2 && raw[0] === 0x1f && raw[1] === 0x8b;
  if (!isGzip) {
    return new TextDecoder().decode(raw);
  }
  const bunRuntime = (globalThis as unknown as { Bun?: { gunzipSync?: (b: Uint8Array) => Uint8Array } }).Bun;
  if (bunRuntime?.gunzipSync) {
    return new TextDecoder().decode(bunRuntime.gunzipSync(raw));
  }
  if (typeof DecompressionStream !== "undefined") {
    const copy = new Uint8Array(raw.byteLength);
    copy.set(raw);
    const body = new Response(copy).body;
    if (body) {
      return await new Response(body.pipeThrough(new DecompressionStream("gzip"))).text();
    }
  }
  return new TextDecoder().decode(raw);
}

async function readGzipR2TextRaw(
  bucket: LibraryR2BucketLike | undefined,
  gzKey: string,
): Promise<string | null> {
  if (!bucket) return null;
  const obj = await bucket.get(gzKey);
  if (!obj || !obj.body) return null;
  if (typeof DecompressionStream !== "undefined") {
    const stream = obj.body.pipeThrough(new DecompressionStream("gzip"));
    return await new Response(stream).text();
  }
  const bunRuntime = (globalThis as unknown as { Bun?: { gunzipSync?: (b: Uint8Array) => Uint8Array } }).Bun;
  if (bunRuntime?.gunzipSync) {
    const raw = new Uint8Array(await new Response(obj.body).arrayBuffer());
    return new TextDecoder().decode(bunRuntime.gunzipSync(raw));
  }
  return await new Response(obj.body).text();
}

/**
 * Multi-tier cached shard reader:
 *   - L1: Bounded 12 MB in-isolate LRU (`0 ms` hit, zero gunzip, zero R2 read)
 *   - Assets: Cloudflare Workers Static Assets `env.ASSETS` (`/ql-shards/*.gzbin`, edge-replicated, `0` R2 reads)
 *   - L2: Cloudflare PoP Edge Cache (`caches.default`) keyed on the zone origin (`~2–5 ms` hit, `0` R2 reads)
 *   - Miss: R2 `.get()` + gunzip fallback
 */
export async function readCachedGzipR2Text(
  bucket: LibraryR2BucketLike | undefined,
  gzKey: string,
  opts: ShardReadOptions = {},
): Promise<ShardReadResult> {
  if (!opts.skipL1) {
    const l1 = getShardFromL1(gzKey);
    if (l1 !== null) {
      return { text: l1, r2Read: false, cacheLayer: "l1" };
    }
  }

  const inflight = inflightShardReads.get(gzKey);
  if (inflight) {
    const res = await inflight;
    return { text: res.text, r2Read: false, cacheLayer: res.text !== null ? "l1" : "miss" };
  }

  const task = (async (): Promise<ShardReadResult> => {
    if (opts.assets) {
      try {
        const origin = opts.cacheOrigin || "https://interleaf.bible";
        const assetRel = gzKey.endsWith(".gz") ? `${gzKey.slice(0, -3)}.gzbin` : gzKey;
        const assetRes = await opts.assets.fetch(new Request(`${origin}/ql-shards/${assetRel}`));
        if (assetRes && assetRes.ok) {
          const raw = new Uint8Array(await assetRes.arrayBuffer());
          const text = await decodeMaybeGzipBytes(raw);
          if (!opts.skipL1) putShardInL1(gzKey, text);
          return { text, r2Read: false, cacheLayer: "assets" };
        }
      } catch {
        // Fall through to L2 / R2 on static asset binding errors
      }
    }

    const cache = opts.cacheOrigin ? getEdgeCache() : null;
    const cacheKey =
      cache && opts.cacheOrigin
        ? new Request(`${opts.cacheOrigin}/__r2_shard_cache/v1/${encodeURIComponent(gzKey)}`, { method: "GET" })
        : null;

    if (cache && cacheKey) {
      try {
        const hit = await cache.match(cacheKey);
        if (hit && hit.ok) {
          const text = await hit.text();
          if (!opts.skipL1) putShardInL1(gzKey, text);
          return { text, r2Read: false, cacheLayer: "l2" };
        }
      } catch {
        // Fall through to R2 on Cache API errors
      }
    }

    const text = await readGzipR2TextRaw(bucket, gzKey);
    if (text === null) {
      return { text: null, r2Read: false, cacheLayer: "miss" };
    }
    if (!opts.skipL1) putShardInL1(gzKey, text);

    if (cache && cacheKey) {
      try {
        const resp = new Response(text, {
          status: 200,
          headers: {
            "Content-Type": "text/plain; charset=utf-8",
            "Cache-Control": "public, max-age=3600",
          },
        });
        const putP = cache.put(cacheKey, resp).catch(() => {});
        if (opts.waitUntil) opts.waitUntil(putP);
      } catch {
        // Never fail a live query due to opportunistic L2 cache write errors
      }
    }
    return { text, r2Read: true, cacheLayer: "r2" };
  })();

  inflightShardReads.set(gzKey, task);
  try {
    return await task;
  } finally {
    inflightShardReads.delete(gzKey);
  }
}

function summarizeShardCacheLayer(
  results: readonly ShardReadResult[],
): "l1" | "l2" | "assets" | "r2" | "mixed" | "none" {
  const layers = new Set<string>();
  for (const r of results) {
    if (r.cacheLayer !== "miss") layers.add(r.cacheLayer);
  }
  if (layers.size === 0) return "none";
  if (layers.size === 1) return layers.values().next().value as "l1" | "l2" | "assets" | "r2";
  return "mixed";
}

async function loadCatalog(
  bucket: LibraryR2BucketLike | undefined,
  opts: ShardReadOptions = {},
): Promise<LibraryCatalog | null> {
  const now = Date.now();
  if (cachedCatalog && cachedCatalog.expiresAt > now) return cachedCatalog.data;
  const res = await readCachedGzipR2Text(bucket, "catalog.json.gz", { ...opts, skipL1: true });
  if (!res.text) return null;
  const data = JSON.parse(res.text) as LibraryCatalog;
  cachedCatalog = { data, expiresAt: now + 5 * 60_000 };
  return data;
}

async function loadChaptersIndex(
  bucket: LibraryR2BucketLike | undefined,
  opts: ShardReadOptions = {},
): Promise<ChaptersIndex | null> {
  const now = Date.now();
  if (cachedChapterIdx && cachedChapterIdx.expiresAt > now) return cachedChapterIdx.data;
  const res = await readCachedGzipR2Text(bucket, "chapters/index.json.gz", { ...opts, skipL1: true });
  const data = res.text ? (JSON.parse(res.text) as ChaptersIndex) : null;
  cachedChapterIdx = { data, expiresAt: now + 5 * 60_000 };
  return data;
}

function getEdgeCache(): Cache | null {
  const cachesObj = (globalThis as unknown as { caches?: { default?: Cache } }).caches;
  return cachesObj?.default ?? null;
}

function buildCanonicalCacheKey(origin: string, pathname: string, entries: readonly [string, string][]): Request {
  const params = new URLSearchParams();
  for (const [k, v] of entries) {
    if (v) params.set(k, v);
  }
  const qs = params.toString();
  return new Request(`${origin}${pathname}${qs ? `?${qs}` : ""}`, { method: "GET" });
}

function parsePacksList(raw: unknown): string[] | null {
  if (raw === undefined || raw === null) return null;
  if (Array.isArray(raw)) {
    const out = raw
      .map((x) => (typeof x === "string" ? x.trim().toLowerCase() : ""))
      .filter((s) => s.length > 0 && s !== "*");
    return out;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed || trimmed === "*") return null;
    return trimmed
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter((s) => s.length > 0 && s !== "*");
  }
  return null;
}

function clampLimit(raw: unknown, fallback: number = LIBRARY_API_LIMITS.defaultLimit): number {
  const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : NaN;
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(LIBRARY_API_LIMITS.maxLimit, Math.max(1, Math.trunc(n)));
}

function resolveFormat(rawFormat: string | null | undefined, acceptHeader: string | null): "json" | "leaf" {
  const f = (rawFormat ?? "").trim().toLowerCase();
  if (f === "leaf" || f === "text") return "leaf";
  if (f === "json") return "json";
  if (acceptHeader && /\btext\/plain\b/i.test(acceptHeader) && !/\bapplication\/json\b/i.test(acceptHeader)) {
    return "leaf";
  }
  return "json";
}

/**
 * Extracts chapter keys (`BOOK.CH`) from a Scripture scope token using single-source Rust WASM
 * (`parseRefWasm` + `expandRefWasm`). Returns `null` if the scope is broader than `maxChapters`.
 */
function chaptersForRefScope(scopeRaw: string, maxChapters: number): {
  chapters: string[];
  book: string | null;
  tooWide: boolean;
} | null {
  const cleaned = scopeRaw.trim().replace(/^["']|["']$/g, "");
  if (!cleaned) return null;
  const parsed = parseRefWasm(cleaned);
  if (!parsed || !parsed.book) return null;

  const book = parsed.book;
  const startCh = parsed.startChapter ?? null;
  const endCh = parsed.endChapter ?? startCh;

  if (startCh !== null && endCh !== null && endCh >= startCh) {
    const span = endCh - startCh + 1;
    if (span > maxChapters) {
      return { chapters: [], book, tooWide: true };
    }
    const chapters: string[] = [];
    for (let ch = startCh; ch <= endCh; ch++) {
      chapters.push(`${book}.${ch}`);
    }
    return { chapters, book, tooWide: false };
  }

  // Whole-book ref (e.g. `PHM` or `ROM`): derive chapters via single-source WASM `expandRefWasm`
  const verses = expandRefWasm(parsed.canonical || book);
  if (verses.length === 0) return null;
  const seen = new Set<string>();
  const chapters: string[] = [];
  for (const v of verses) {
    const parts = v.split(".");
    if (parts.length >= 2) {
      const key = `${parts[0]}.${parts[1]}`;
      if (!seen.has(key)) {
        seen.add(key);
        chapters.push(key);
        if (chapters.length > maxChapters) {
          return { chapters: [], book, tooWide: true };
        }
      }
    }
  }
  return { chapters, book, tooWide: false };
}

/**
 * Extracts chapter and book hints from a parsed `whereExpr` by delegating every scope token
 * to single-source Rust WASM (`parseRefWasm` / `expandRefWasm`).
 */
function extractScopeHints(whereExpr: string): {
  chapters: string[];
  books: string[];
  hasWideScope: boolean;
} {
  if (!whereExpr.trim()) return { chapters: [], books: [], hasWideScope: false };
  const chapterSet = new Set<string>();
  const bookSet = new Set<string>();
  let hasWideScope = false;

  // Match `ref in (...)`, `links in (...)`, `ref = ...`, `book = ...`
  const scopePatterns = [
    /\b(?:ref|links)\s+(?:in|=)\s*\(([^)]+)\)/gi,
    /\b(?:ref|links)\s+(?:in|=)\s*("[^"]+"|'[^']+'|[^\s)]+(?:\s+\d+(?::\d+(?:-\d+)?)?)?)/gi,
    /\bbook\s*=\s*("[^"]+"|'[^']+'|[A-Za-z0-9]+)/gi,
  ];

  for (const re of scopePatterns) {
    for (const m of whereExpr.matchAll(re)) {
      const raw = m[1] ?? "";
      const parts = raw.includes(",") ? raw.split(",") : [raw];
      for (const tok of parts) {
        const res = chaptersForRefScope(tok, LIBRARY_API_LIMITS.maxChaptersPerQuery);
        if (!res) continue;
        if (res.book) bookSet.add(res.book);
        if (res.tooWide) {
          hasWideScope = true;
        } else {
          for (const ch of res.chapters) chapterSet.add(ch);
        }
      }
    }
  }

  return {
    chapters: [...chapterSet],
    books: [...bookSet],
    hasWideScope,
  };
}

/**
 * Losslessly strips `@BOOK.CH.V` / `@BOOK.CH.V1-V2` blocks from a chapter `.leaf` shard when their
 * verse span has zero overlap with `allowedVerses`, while preserving all headers, `# === pack:<id> ===`
 * markers, whole-chapter `@BOOK.CH` blocks, cross-chapter spans, chains, and rules.
 */
function prefilterChapterLeaf(
  chapterKey: string,
  shardText: string,
  allowedVerses: ReadonlySet<number>,
): string {
  const prefix = `@${chapterKey}.`;
  const lines = shardText.split("\n");
  const out: string[] = [];
  let keepBlock = true;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.startsWith("@")) {
      if (line.startsWith(prefix)) {
        const rest = line.slice(prefix.length).trim();
        const m = /^(\d+)(?:-(\d+))?$/.exec(rest);
        if (m) {
          const v1 = Number(m[1]);
          const v2 = m[2] ? Number(m[2]) : v1;
          let hit = false;
          for (let v = v1; v <= v2; v++) {
            if (allowedVerses.has(v)) {
              hit = true;
              break;
            }
          }
          keepBlock = hit;
        } else {
          keepBlock = true;
        }
      } else {
        keepBlock = true;
      }
      if (keepBlock) out.push(line);
      continue;
    }
    if (
      line.startsWith("# === pack:") ||
      line.startsWith("chain ") ||
      line.startsWith("rule ") ||
      line.startsWith("title ") ||
      line.startsWith("v11n ") ||
      line.startsWith("by ")
    ) {
      keepBlock = true;
      out.push(line);
      continue;
    }
    if (keepBlock) out.push(line);
  }

  return out.join("\n");
}

function normalizeStrongsToken(raw: string): string | null {
  const m = raw.trim().toUpperCase().match(/^([GH])0*(\d{1,5})$/);
  return m ? `${m[1]}${m[2]}` : null;
}

function extractPositiveStrongsCodes(whereExpr: string): string[] {
  if (!whereExpr.trim() || /\b(?:or|not|links)\b|!=|!~|->|--|<->/i.test(whereExpr)) {
    return [];
  }
  const codes: string[] = [];
  const strongsRe = /\bstrongs\s*=\s*(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9]+))/gi;
  for (const m of whereExpr.matchAll(strongsRe)) {
    const norm = normalizeStrongsToken(m[1] ?? m[2] ?? m[3] ?? "");
    if (norm && !codes.includes(norm)) codes.push(norm);
  }
  return codes;
}

function computeNarrowedVersesByChapter(
  target: string,
  whereExpr: string,
  chapters: readonly string[],
  chapterTsv: string | null,
): Map<string, Set<number>> | null {
  if (
    target !== "notes" &&
    target !== "artifacts" &&
    target !== "marks" &&
    target !== "reads"
  ) {
    return null;
  }
  if (!whereExpr.trim() || /\b(?:or|not|links)\b|!=|!~|->|--|<->/i.test(whereExpr)) {
    return null;
  }

  let narrowed: Map<string, Set<number>> | null = null;
  const intersect = (candidate: Map<string, Set<number>>) => {
    if (!narrowed) {
      narrowed = candidate;
      return;
    }
    for (const ch of chapters) {
      const cur = narrowed.get(ch) ?? new Set<number>();
      const next = candidate.get(ch) ?? new Set<number>();
      const merged = new Set<number>();
      for (const v of cur) {
        if (next.has(v)) merged.add(v);
      }
      narrowed.set(ch, merged);
    }
  };

  // 1. Positive `strongs = CODE` conjunctions resolved directly against the loaded chapter TSV slice
  if (chapterTsv) {
    const reqCodes: string[] = [];
    const strongsRe = /\bstrongs\s*=\s*(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9]+))/gi;
    for (const m of whereExpr.matchAll(strongsRe)) {
      const norm = normalizeStrongsToken(m[1] ?? m[2] ?? m[3] ?? "");
      if (norm) reqCodes.push(norm);
    }
    if (reqCodes.length > 0) {
      const byCh = new Map<string, Set<number>>(chapters.map((c) => [c, new Set<number>()]));
      for (const line of chapterTsv.split("\n")) {
        if (!line) continue;
        const cols = line.split("\t");
        const ref = cols[0];
        if (!ref) continue;
        const codes = (cols[3] ?? "").split(",").filter(Boolean);
        if (reqCodes.every((rc) => codes.includes(rc))) {
          const parts = ref.split(".");
          if (parts.length >= 3) {
            const set = byCh.get(`${parts[0]}.${parts[1]}`);
            if (set) set.add(Number(parts[2]));
          }
        }
      }
      intersect(byCh);
    }
  }

  // 2. Explicit verse-scoped `ref in ...` / `ref = ...` clauses (e.g. `ROM.8.28` or `ROM.8.28-30`)
  const refClausePatterns = [
    /\bref\s+(?:in|=)\s*\(([^)]+)\)/gi,
    /\bref\s+(?:in|=)\s*(?!\()("[^"]+"|'[^']+'|[^\s)]+(?:\s+\d+(?::\d+(?:-\d+)?)?)?)/gi,
  ];
  for (const re of refClausePatterns) {
    for (const m of whereExpr.matchAll(re)) {
      const raw = (m[1] ?? "").trim();
      if (!raw) continue;
      const tokens = raw.includes(",") ? raw.split(",") : [raw];
      let hasVerseLevelToken = false;
      let allValid = true;
      const byCh = new Map<string, Set<number>>(chapters.map((c) => [c, new Set<number>()]));

      for (const tok of tokens) {
        const cleaned = tok.trim().replace(/^["']|["']$/g, "");
        if (!cleaned) continue;
        const parsed = parseRefWasm(cleaned);
        if (!parsed || !parsed.canonical) {
          allValid = false;
          break;
        }
        if (parsed.startVerse !== null && parsed.startVerse !== undefined) {
          hasVerseLevelToken = true;
        }
        for (const vRef of expandRefWasm(parsed.canonical)) {
          const p = vRef.split(".");
          if (p.length >= 3) {
            const set = byCh.get(`${p[0]}.${p[1]}`);
            if (set) set.add(Number(p[2]));
          }
        }
      }

      if (allValid && hasVerseLevelToken) {
        intersect(byCh);
      }
    }
  }

  return narrowed;
}

/**
 * Splits a pre-merged chapter `.leaf` shard on `# === pack:<id> ===` delimiters into per-pack
 * virtual `.leaf` documents so `packs=` filtering and `group by file` / `file =` run natively
 * through single-source Rust `evaluateQueryFilesWasm`.
 */
function splitChapterShardByPack(
  shardText: string,
  allowedPacks: ReadonlySet<string> | null,
): { name: string; source: string }[] {
  const lines = shardText.split("\n");
  const headerLines: string[] = [];
  let i = 0;
  for (; i < lines.length; i++) {
    if (PACK_MARKER_RE.test(lines[i])) break;
    headerLines.push(lines[i]);
  }
  const headerPrefix = `${headerLines.join("\n").trimEnd()}\n\n`;

  const out: { name: string; source: string }[] = [];
  let curPack: string | null = null;
  let curLines: string[] = [];

  const flush = () => {
    if (!curPack || curLines.length === 0) return;
    if (allowedPacks && !allowedPacks.has(curPack)) return;
    const body = curLines.join("\n").trim();
    if (!body) return;
    out.push({ name: curPack, source: `${headerPrefix}${body}\n` });
  };

  for (; i < lines.length; i++) {
    const m = lines[i].match(PACK_MARKER_RE);
    if (m) {
      flush();
      curPack = m[1];
      curLines = [];
    } else if (curPack) {
      curLines.push(lines[i]);
    }
  }
  flush();
  return out;
}

function extractByHints(whereExpr: string): string[] {
  if (!whereExpr.trim()) return [];
  const out = new Set<string>();
  const re = /\bby\s*=\s*("[^"]+"|'[^']+'|[a-zA-Z0-9:_.*-]+)/gi;
  for (const m of whereExpr.matchAll(re)) {
    const val = (m[1] ?? "").trim().replace(/^["']|["']$/g, "").toLowerCase();
    if (val) out.add(val);
  }
  return [...out];
}

function globMatch(pattern: string, value: string): boolean {
  const p = pattern.toLowerCase();
  const v = value.toLowerCase();
  if (!p.includes("*")) return p === v;
  const escaped = p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`).test(v);
}

function packMatchesByHint(pack: CatalogPack, hint: string): boolean {
  const candidates = [
    pack.by.toLowerCase(),
    `source:${pack.id.toLowerCase()}`,
    `source:${pack.id.toLowerCase().replace(/_/g, "-")}`,
    pack.id.toLowerCase(),
  ];
  return candidates.some((c) => globMatch(hint, c));
}

function queryUsesFileField(query: string, groupBy: string | null, orderByField: string | null): boolean {
  return groupBy === "file" || orderByField === "file" || /\bfile\s*(?:=|!=|~|in)\b/i.test(query);
}

function summarizeGroups(
  items: readonly WorkerQueryResultItem[],
  groupBy: string | null,
): { key: string; count: number }[] {
  if (!groupBy) return [];
  const counts = new Map<string, number>();
  for (const item of items) {
    const k = item.groupKey || "(none)";
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([key, count]) => ({ key, count }))
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
}

/**
 * Evaluates a QL query in single-source Rust WASM, aggregating `groups` over the FULL matched
 * set BEFORE slicing `items` to `effectiveLimit` so `group by` counts are always accurate
 * regardless of `limit` (e.g. `verses where strongs = H2617 and testament = OT group by book limit 5`).
 */
function evaluateAndGroupWasm(
  files: readonly { name: string; source: string }[],
  effectiveQuery: string,
  effectiveLimit: number,
  groupBy: string | null,
): { result: WorkerQueryResult; groups: { key: string; count: number }[] } {
  const safeFiles = files.length > 0 ? files : [{ name: "empty.leaf", source: "v11n eng\n" }];
  if (!groupBy) {
    const result = evaluateQueryFilesWasm(safeFiles, effectiveQuery);
    return { result, groups: [] };
  }
  const unlimitedQuery = effectiveQuery.replace(/\blimit\s+\d+\s*$/i, "").trim();
  const full = evaluateQueryFilesWasm(safeFiles, unlimitedQuery);
  if (!full.ok) {
    return { result: full, groups: [] };
  }
  const groups = summarizeGroups(full.items, full.groupBy ?? groupBy);
  const totalBeforeLimit = full.items.length;
  const sliced = full.items.slice(0, effectiveLimit);
  return {
    result: {
      ...full,
      limit: effectiveLimit,
      total: sliced.length,
      count: sliced.length,
      totalBeforeLimit,
      items: sliced,
    },
    groups,
  };
}

function escapeLeafString(raw: string): string {
  return raw.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function formatLeafMetaBracket(
  blame: WorkerBlame | null | undefined,
  defaultActor: string,
  extraParts: readonly string[] = [],
  options: { readonly omitDate?: boolean } = {},
): string {
  const parts: string[] = [...extraParts];
  const actor = formatActorWasm(blame?.by || defaultActor);
  parts.push(`by ${actor}`);
  if (blame?.via) {
    parts.push(`via ${formatActorWasm(blame.via)}`);
  }
  if (blame?.verifiedBy) {
    const vActor = formatActorWasm(blame.verifiedBy);
    parts.push(blame.verifiedDate ? `verified ${vActor} ${blame.verifiedDate}` : `verified ${vActor}`);
  }
  if (!options.omitDate && blame?.date) {
    parts.push(`date ${blame.date}`);
  }
  if (blame?.extraMeta) {
    for (const extra of blame.extraMeta) {
      if (extra.trim()) parts.push(extra.trim());
    }
  }
  return parts.length > 0 ? ` [${parts.join(", ")}]` : "";
}

function formatLeafTags(tags: readonly string[] | undefined): string {
  if (!tags || tags.length === 0) return "";
  const cleaned = [...new Set(tags.map((t) => t.trim()).filter(Boolean))];
  return cleaned.length > 0 ? ` ${cleaned.join(" ")}` : "";
}

function stripWrappedQuotes(raw: string): string {
  const t = raw.trim();
  if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) {
    return t.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
  return t;
}

function buildParsedSourceLookups(
  items: readonly WorkerQueryResultItem[],
  sourceFiles?: readonly { readonly name: string; readonly source: string }[],
): {
  artifactsExact: Map<string, WorkerArtifact>;
  artifactsByLine: Map<string, WorkerArtifact>;
  chainsByLine: Map<string, WorkerParsedDoc["chains"][number]>;
} {
  const artifactsExact = new Map<string, WorkerArtifact>();
  const artifactsByLine = new Map<string, WorkerArtifact>();
  const chainsByLine = new Map<string, WorkerParsedDoc["chains"][number]>();
  if (!sourceFiles || sourceFiles.length === 0 || items.length === 0) {
    return { artifactsExact, artifactsByLine, chainsByLine };
  }

  const neededFiles = new Set<string>();
  for (const item of items) {
    if (item.sourceFile && item.sourceLine) {
      neededFiles.add(item.sourceFile);
    }
  }
  if (neededFiles.size === 0) {
    return { artifactsExact, artifactsByLine, chainsByLine };
  }

  const fileMap = new Map(sourceFiles.map((f) => [f.name, f.source]));
  for (const fileName of neededFiles) {
    const src = fileMap.get(fileName);
    if (!src) continue;
    const parsed = parseDocumentWasm(src);
    for (const art of parsed.artifacts) {
      if (art.line === undefined) continue;
      const lineKey = `${fileName}\0${art.kind}\0${art.line}`;
      if (!artifactsByLine.has(lineKey)) artifactsByLine.set(lineKey, art);
      if (art.kind === "xref") {
        artifactsExact.set(`${lineKey}\0${art.to}`, art);
      } else {
        artifactsExact.set(lineKey, art);
      }
    }
    for (const ch of parsed.chains) {
      if (ch.line === undefined) continue;
      chainsByLine.set(`${fileName}\0chain\0${ch.line}`, ch);
    }
  }

  return { artifactsExact, artifactsByLine, chainsByLine };
}

function formatQueryItemsAsLeaf(
  query: string,
  result: WorkerQueryResult,
  sourceFiles?: readonly { readonly name: string; readonly source: string }[],
): string {
  const lookups = buildParsedSourceLookups(result.items, sourceFiles);
  const lines: string[] = [
    `# Interleaf Open Library Query Result`,
    `# Query: ${query.replace(/\r?\n/g, " ")}`,
    `title "Interleaf Library Query"`,
    `v11n eng`,
    `by source:interleaf-library`,
    "",
  ];

  let lastRef = "";
  for (const item of result.items) {
    const lineKey =
      item.sourceFile && item.sourceLine ? `${item.sourceFile}\0${item.kind}\0${item.sourceLine}` : null;

    if (item.kind === "chain") {
      const matchedChain = lineKey ? lookups.chainsByLine.get(lineKey) : undefined;
      const title = escapeLeafString(matchedChain?.name || item.title || "Chain");
      const rel = matchedChain?.rel || item.rel;
      const relParts = rel ? [`rel ${rel}`] : [];
      const meta = formatLeafMetaBracket(matchedChain?.blame ?? item.blame, "source:interleaf-library", relParts);
      lines.push(`chain "${title}"${meta}`);
      const body = matchedChain ? matchedChain.refs.join(" -> ") : item.snippet || item.ref;
      for (const l of body.split("\n")) {
        if (l.trim()) lines.push(`  ${l.trim()}`);
      }
      lines.push("");
      lastRef = "";
      continue;
    }

    if (item.ref && item.ref !== lastRef) {
      if (lastRef) lines.push("");
      lines.push(`@${item.ref}`);
      lastRef = item.ref;
    }

    if (item.kind === "xref" && item.toRef) {
      const exactKey = lineKey ? `${lineKey}\0${item.toRef}` : null;
      const matched = exactKey
        ? lookups.artifactsExact.get(exactKey) ?? lookups.artifactsByLine.get(lineKey!)
        : undefined;
      const xrefArt = matched?.kind === "xref" ? matched : undefined;
      const arrow = xrefArt ? (xrefArt.bidirectional ? "<->" : "->") : item.title.includes("<->") ? "<->" : "->";
      const rel = xrefArt?.rel || item.rel;
      const relParts = rel ? [`rel ${rel}`] : [];
      const meta = formatLeafMetaBracket(xrefArt?.blame ?? item.blame, "source:interleaf-library", relParts);
      lines.push(`  xref ${arrow} ${item.toRef}${meta}`);
    } else if (item.kind === "mark") {
      const matched = lineKey ? lookups.artifactsExact.get(lineKey) : undefined;
      const markArt = matched?.kind === "mark" ? matched : undefined;
      const style = markArt?.style || item.style || "gold";
      const rawQuote = markArt
        ? markArt.quote
        : item.snippet && !item.snippet.startsWith(`mark ${style}`)
          ? stripWrappedQuotes(item.snippet.split(" — ")[0] ?? item.snippet)
          : null;
      const quote = rawQuote ? ` "${escapeLeafString(rawQuote)}"` : "";
      const tags = formatLeafTags(markArt?.tags);
      const extraParts = markArt?.tr ? [`tr ${markArt.tr}`] : [];
      const meta = formatLeafMetaBracket(markArt?.blame ?? item.blame, "source:interleaf-library", extraParts);
      lines.push(`  mark ${style}${quote}${tags}${meta}`);
    } else if (item.kind === "read") {
      const matched = lineKey ? lookups.artifactsExact.get(lineKey) : undefined;
      const readArt = matched?.kind === "read" ? matched : undefined;
      const date = readArt?.date || item.date || "1970-01-01";
      const extraParts: string[] = [];
      if (readArt?.plan) extraParts.push(`plan "${escapeLeafString(readArt.plan)}"`);
      if (readArt?.tr) extraParts.push(`tr ${readArt.tr}`);
      const meta = formatLeafMetaBracket(readArt?.blame ?? item.blame, "source:interleaf-library", extraParts, {
        omitDate: true,
      });
      lines.push(`  read ${date}${meta}`);
    } else if (item.kind === "verse") {
      const meta = formatLeafMetaBracket(null, "source:bsb", ["tr BSB"]);
      lines.push(`  note:${meta}`);
      const text = item.snippet || item.title || "";
      for (const l of text.split("\n")) {
        lines.push(`    ${l}`);
      }
    } else {
      const matched = lineKey ? lookups.artifactsExact.get(lineKey) : undefined;
      const noteArt = matched?.kind === "note" ? matched : undefined;
      const tags = formatLeafTags(noteArt?.tags);
      const meta = formatLeafMetaBracket(noteArt?.blame ?? item.blame, "source:interleaf-library");
      lines.push(`  note:${tags}${meta}`);
      const text = noteArt ? noteArt.text : item.snippet || item.title || "";
      for (const l of text.split("\n")) {
        lines.push(`    ${l}`);
      }
    }
  }

  const rawLeaf = `${lines.join("\n").trimEnd()}\n`;
  const formatted = formatDocumentWasm(rawLeaf);
  return formatted && formatted.trim().length > 0 ? formatted : rawLeaf;
}

export interface LibraryQueryParams {
  readonly query: string;
  readonly packs?: readonly string[] | null;
  readonly category?: string | null;
  readonly limit?: number;
  readonly includeSourceFiles?: boolean;
  readonly cacheOrigin?: string;
  readonly waitUntil?: (p: Promise<unknown>) => void;
  readonly skipBloodFallback?: boolean;
}

export interface LibraryQueryExecution {
  readonly status: number;
  readonly error?: string;
  readonly hint?: string;
  readonly limits?: typeof LIBRARY_API_LIMITS;
  readonly parquetUrl?: string;
  readonly query?: string;
  readonly result?: WorkerQueryResult;
  readonly sourceFiles?: readonly { readonly name: string; readonly source: string }[];
  readonly groups?: readonly { readonly key: string; readonly count: number }[];
  readonly meta?: {
    readonly engine: "interleaf-core-wasm" | "interleaf-core-rust";
    readonly mode: "corpus" | "chapters" | "packs" | "global-chains" | "global-xrefs";
    readonly chapters: readonly string[];
    readonly packsScanned: number;
    readonly r2Reads: number;
    readonly rawBytesEvaluated: number;
    readonly elapsedMs: number;
    readonly ioMs?: number;
    readonly wasmMs?: number;
    readonly shardCache?: "l1" | "l2" | "assets" | "r2" | "mixed" | "none";
    readonly corpusLoaded?: boolean;
    readonly limits: typeof LIBRARY_API_LIMITS;
  };
}

/**
 * Shared public library QL execution engine used by both `/v1/library/*` HTTP routes and `/mcp`.
 * Escalates WASM 422 budget/unbounded-scan errors to the persistent Blood 0.0.28 container
 * when available so MCP agents can run >8 MB and whole-Bible 299 MB scans seamlessly.
 */
export async function executePublicLibraryQuery(
  env: LibraryApiEnv,
  params: LibraryQueryParams,
): Promise<LibraryQueryExecution> {
  const out = await executePublicLibraryQueryWasm(env, params);
  if (out.status === 422 && !params.skipBloodFallback && !params.includeSourceFiles) {
    const escalated = await tryBloodExecutionFallback(env, params);
    if (escalated) return escalated;
  }
  return out;
}

async function executePublicLibraryQueryWasm(
  env: LibraryApiEnv,
  params: LibraryQueryParams,
): Promise<LibraryQueryExecution> {
  const t0 = Date.now();
  const rawQuery = params.query.trim();
  if (!rawQuery) {
    return { status: 400, error: "Missing 'query' string." };
  }
  if (rawQuery.length > LIBRARY_API_LIMITS.maxQueryLength) {
    return {
      status: 400,
      error: `Query exceeds maximum length of ${LIBRARY_API_LIMITS.maxQueryLength} characters.`,
      limits: LIBRARY_API_LIMITS,
    };
  }

  // Lift shorthand queries via single-source Rust WASM and parse query parts
  let effectiveQuery = rawQuery;
  let parts = parseQueryPartsWasm(effectiveQuery);
  if (!parts.ok) {
    const lifted = liftQueryWasm(effectiveQuery);
    if (lifted && lifted.trim()) {
      effectiveQuery = lifted.trim();
      parts = parseQueryPartsWasm(effectiveQuery);
    }
  }
  if (!parts.ok) {
    return {
      status: 400,
      error: "Invalid Interleaf query syntax.",
      hint: 'Try e.g. `notes where ref in ROM.8 and text contains "adoption" group by by` or `xrefs where NT -> OT and rel = quotes limit 50`.',
    };
  }

  const effectiveLimit = clampLimit(params.limit ?? parts.limit, LIBRARY_API_LIMITS.defaultLimit);
  if (parts.limit === null || parts.limit > LIBRARY_API_LIMITS.maxLimit) {
    // Enforce hard result cap cleanly in QL
    const stripped = effectiveQuery.replace(/\blimit\s+\d+\s*$/i, "").trim();
    effectiveQuery = `${stripped} limit ${effectiveLimit}`;
  }

  const requestedPacks = params.packs ? [...new Set(params.packs)] : null;
  if (requestedPacks && requestedPacks.length > LIBRARY_API_LIMITS.maxPackIdsPerQuery) {
    return {
      status: 400,
      error: `Too many packs requested (max ${LIBRARY_API_LIMITS.maxPackIdsPerQuery}).`,
      limits: LIBRARY_API_LIMITS,
    };
  }

  if (!env.LIBRARY_BUCKET && !env.ASSETS) {
    return { status: 503, error: "Open .leaf library storage is not configured on this server." };
  }

  const shardOpts: ShardReadOptions = {
    assets: env.ASSETS,
    cacheOrigin: params.cacheOrigin,
    waitUntil: params.waitUntil,
  };
  const needsCorpus = queryNeedsScriptureCorpus(parts.target, effectiveQuery);
  const categoryFilter = params.category?.trim().toLowerCase() || null;
  const hasExplicitPackOrCat = Boolean((requestedPacks && requestedPacks.length > 0) || categoryFilter);
  const hints = extractScopeHints(parts.whereExpr);
  const corpusScope = {
    chapters: !hints.hasWideScope && hints.chapters.length > 0 ? hints.chapters : undefined,
    books: hints.books.length > 0 && hints.books.length <= 6 ? hints.books : undefined,
  };

  // Mode 1: Full-Bible or scoped BSB + Strong's Scripture corpus QL (`verses where ...` / `chapters where ...`)
  if ((parts.target === "verses" || parts.target === "chapters") && !hasExplicitPackOrCat) {
    const tIo0 = Date.now();
    const cRes = await ensureScopedCorpusLoaded(env.LIBRARY_BUCKET, corpusScope, shardOpts);
    const ioMs = Date.now() - tIo0;
    if (!cRes.loaded) {
      return { status: 503, error: "BSB + Strong's Scripture corpus index is currently unavailable." };
    }
    const files = [{ name: "corpus.leaf", source: "v11n eng\n" }];
    const tWasm0 = Date.now();
    const { result, groups } = evaluateAndGroupWasm(files, effectiveQuery, effectiveLimit, parts.groupBy);
    const wasmMs = Date.now() - tWasm0;
    if (!result.ok) {
      return { status: 400, error: result.error ?? "Query evaluation failed.", hint: result.hint ?? undefined };
    }
    return {
      status: 200,
      query: effectiveQuery,
      result,
      groups,
      meta: {
        engine: "interleaf-core-wasm",
        mode: "corpus",
        chapters: [],
        packsScanned: 0,
        r2Reads: cRes.r2Reads,
        rawBytesEvaluated: 0,
        elapsedMs: Date.now() - t0,
        ioMs,
        wasmMs,
        shardCache: cRes.r2Reads > 0 ? "r2" : env.ASSETS ? "assets" : "l1",
        corpusLoaded: true,
        limits: LIBRARY_API_LIMITS,
      },
    };
  }

  // Prefetch scoped corpus, catalog, chapters/index, and chapter/global shards in ONE parallel round-trip.
  const canPrefetchChains = parts.target === "chains";
  const nowMs = Date.now();
  const warmIdx = cachedChapterIdx && cachedChapterIdx.expiresAt > nowMs ? cachedChapterIdx.data : null;
  const chapterCandidates =
    !canPrefetchChains &&
    !hints.hasWideScope &&
    hints.chapters.length > 0 &&
    hints.chapters.length <= LIBRARY_API_LIMITS.maxChaptersPerQuery
      ? hints.chapters
      : [];

  let prefetchChapters: string[] = [];
  if (chapterCandidates.length > 0) {
    if (warmIdx) {
      const existing = chapterCandidates.filter((ch) => Boolean(warmIdx.chapters[ch]));
      const est = existing.reduce((s, ch) => s + (warmIdx.chapters[ch]?.rawBytes ?? 0), 0);
      if (est <= LIBRARY_API_LIMITS.maxRawBytesEvaluated) {
        prefetchChapters = existing;
      }
    } else if (!hasExplicitPackOrCat && chapterCandidates.length <= 4) {
      prefetchChapters = chapterCandidates;
    }
  }

  const canPrefetchXrefs =
    !canPrefetchChains &&
    chapterCandidates.length === 0 &&
    parts.target === "xrefs" &&
    !hasExplicitPackOrCat;

  const tIo0 = Date.now();
  const [corpusRes, catalog, chapterIdx, prefetchedChains, prefetchedXrefs, prefetchedChapterResults] =
    await Promise.all([
      needsCorpus
        ? ensureScopedCorpusLoaded(env.LIBRARY_BUCKET, corpusScope, shardOpts)
        : Promise.resolve({ loaded: isCorpusLoadedWasm(), r2Reads: 0, chapterTsv: null }),
      loadCatalog(env.LIBRARY_BUCKET, shardOpts),
      loadChaptersIndex(env.LIBRARY_BUCKET, shardOpts),
      canPrefetchChains
        ? readCachedGzipR2Text(env.LIBRARY_BUCKET, "global/chains.leaf.gz", shardOpts)
        : Promise.resolve(null),
      canPrefetchXrefs
        ? readCachedGzipR2Text(env.LIBRARY_BUCKET, "global/xrefs-typed.leaf.gz", shardOpts)
        : Promise.resolve(null),
      prefetchChapters.length > 0
        ? Promise.all(
            prefetchChapters.map((ch) =>
              readCachedGzipR2Text(env.LIBRARY_BUCKET, `chapters/${ch}.leaf.gz`, shardOpts),
            ),
          )
        : Promise.resolve([] as ShardReadResult[]),
    ]);
  let ioMs = Date.now() - tIo0;

  const corpusLoaded = corpusRes.loaded;
  const corpusReads = corpusRes.r2Reads;

  if (!catalog) {
    return { status: 503, error: "Library catalog is currently unavailable." };
  }

  // Resolve requested pack filter (`packs` and/or `category`)
  let allowedPackSet: Set<string> | null = null;
  let selectedPacks: CatalogPack[] = [];
  if (requestedPacks && requestedPacks.length > 0) {
    const byId = new Map(catalog.packs.map((p) => [p.id.toLowerCase(), p]));
    const unknown = requestedPacks.filter((id) => !byId.has(id));
    if (unknown.length > 0) {
      return {
        status: 400,
        error: `Unknown library pack(s): ${unknown.join(", ")}. Fetch GET /v1/library/catalog for valid pack IDs.`,
      };
    }
    selectedPacks = requestedPacks.map((id) => byId.get(id)!);
    if (categoryFilter) {
      selectedPacks = selectedPacks.filter((p) => p.category.toLowerCase() === categoryFilter);
    }
    allowedPackSet = new Set(selectedPacks.map((p) => p.id));
  } else if (categoryFilter) {
    selectedPacks = catalog.packs.filter((p) => p.category.toLowerCase() === categoryFilter);
    if (selectedPacks.length === 0) {
      return {
        status: 400,
        error: `Unknown category '${categoryFilter}'. Valid categories: commentaries, church-fathers, creeds, study-notes, xrefs.`,
      };
    }
    allowedPackSet = new Set(selectedPacks.map((p) => p.id));
  }

  const needsPerPackSplit =
    allowedPackSet !== null ||
    queryUsesFileField(effectiveQuery, parts.groupBy, parts.orderBy?.field ?? null);

  // Mode 1b: Whole-Bible compact global `chains` index (all chains across all packs in 1 cached shard, ~256 KB gz)
  if (parts.target === "chains") {
    const chainShard =
      prefetchedChains ?? (await readCachedGzipR2Text(env.LIBRARY_BUCKET, "global/chains.leaf.gz", shardOpts));
    const globalText = chainShard.text;
    if (globalText) {
      const files: { name: string; source: string }[] = [];
      let packsScanned = 0;
      if (needsPerPackSplit) {
        const split = splitChapterShardByPack(globalText, allowedPackSet);
        packsScanned = split.length;
        files.push(...split);
      } else {
        packsScanned = catalog.packs.length;
        files.push({ name: "global-chains.leaf", source: globalText });
      }
      const tWasm0 = Date.now();
      const { result, groups } = evaluateAndGroupWasm(files, effectiveQuery, effectiveLimit, parts.groupBy);
      const wasmMs = Date.now() - tWasm0;
      if (!result.ok) {
        return { status: 400, error: result.error ?? "Query evaluation failed.", hint: result.hint ?? undefined };
      }
      return {
        status: 200,
        query: effectiveQuery,
        result,
        ...(params.includeSourceFiles ? { sourceFiles: files } : {}),
        groups,
        meta: {
          engine: "interleaf-core-wasm",
          mode: "global-chains",
          chapters: [],
          packsScanned,
          r2Reads: (chainShard.r2Read ? 1 : 0) + corpusReads,
          rawBytesEvaluated: globalText.length,
          elapsedMs: Date.now() - t0,
          ioMs,
          wasmMs,
          shardCache: summarizeShardCacheLayer([chainShard]),
          limits: LIBRARY_API_LIMITS,
        },
      };
    }
  }

  // Mode 2: Chapter-sharded evaluation (1 cached shard per chapter, covers ALL packs!)
  // Also auto-resolves unscoped positive `strongs = Gxxxx/Hxxxx` queries (e.g. `G4309` = 4 ch,
  // `G3439` = 7 ch) to their exact matching chapters via the already-loaded BSB+Strong's corpus
  // so rare-word cross-pack queries succeed in edge WASM fallback without requiring `ref in ...`.
  let resolvedChapters = hints.chapters;
  let strongsDerivedVersesByCh: Map<string, Set<number>> | null = null;
  if (
    chapterIdx &&
    !hints.hasWideScope &&
    resolvedChapters.length === 0 &&
    corpusLoaded &&
    parts.target !== "chains" &&
    !hasExplicitPackOrCat
  ) {
    const reqStrongs = extractPositiveStrongsCodes(parts.whereExpr);
    if (reqStrongs.length > 0) {
      const probeQuery = `verses where ${reqStrongs.map((c) => `strongs = ${c}`).join(" and ")} limit ${LIBRARY_API_LIMITS.maxLimit}`;
      const probeRes = evaluateQueryFilesWasm([{ name: "corpus.leaf", source: "v11n eng\n" }], probeQuery);
      if (probeRes.ok && probeRes.totalBeforeLimit <= LIBRARY_API_LIMITS.maxLimit) {
        const bookAllow = hints.books.length > 0 ? new Set(hints.books) : null;
        const derivedCh: string[] = [];
        const derivedVerses = new Map<string, Set<number>>();
        for (const item of probeRes.items) {
          const refParts = item.ref.split(".");
          if (refParts.length < 3) continue;
          const bk = refParts[0]!;
          if (bookAllow && !bookAllow.has(bk)) continue;
          const chKey = `${bk}.${refParts[1]!}`;
          const verseNum = Number(refParts[2]);
          let vset = derivedVerses.get(chKey);
          if (!vset) {
            vset = new Set<number>();
            derivedVerses.set(chKey, vset);
            derivedCh.push(chKey);
          }
          if (Number.isFinite(verseNum)) vset.add(verseNum);
        }
        if (derivedCh.length === 0) {
          return {
            status: 200,
            query: effectiveQuery,
            result: {
              ok: true,
              target: parts.target,
              groupBy: parts.groupBy,
              orderBy: parts.orderBy,
              limit: effectiveLimit,
              total: 0,
              totalBeforeLimit: 0,
              count: 0,
              items: [],
            },
            ...(params.includeSourceFiles ? { sourceFiles: [] } : {}),
            groups: [],
            meta: {
              engine: "interleaf-core-wasm",
              mode: "chapters",
              chapters: [],
              packsScanned: 0,
              r2Reads: corpusReads,
              rawBytesEvaluated: 0,
              elapsedMs: Date.now() - t0,
              ioMs,
              wasmMs: 0,
              shardCache: "none",
              corpusLoaded: true,
              limits: LIBRARY_API_LIMITS,
            },
          };
        }
        if (derivedCh.length <= LIBRARY_API_LIMITS.maxChaptersPerQuery) {
          resolvedChapters = derivedCh;
          strongsDerivedVersesByCh = derivedVerses;
        }
      }
    }
  }

  if (
    chapterIdx &&
    !hints.hasWideScope &&
    resolvedChapters.length > 0 &&
    resolvedChapters.length <= LIBRARY_API_LIMITS.maxChaptersPerQuery
  ) {
    const existingChapters = resolvedChapters.filter((ch) => Boolean(chapterIdx.chapters[ch]));
    const estimatedBytes = existingChapters.reduce(
      (sum, ch) => sum + (chapterIdx.chapters[ch]?.rawBytes ?? 0),
      0,
    );
    if (estimatedBytes > LIBRARY_API_LIMITS.maxRawBytesEvaluated) {
      return {
        status: 422,
        error: `Requested chapters exceed the ${Math.round(LIBRARY_API_LIMITS.maxRawBytesEvaluated / (1024 * 1024))} MB per-query budget (${(estimatedBytes / (1024 * 1024)).toFixed(1)} MB across ${existingChapters.length} chapters).`,
        hint: "Narrow to fewer chapters (e.g. `ref in ROM.8`) or specify explicit `packs`.",
        limits: LIBRARY_API_LIMITS,
        parquetUrl: HF_DATASET_URL,
      };
    }

    const prefetchedMap = new Map<string, ShardReadResult>();
    for (let i = 0; i < prefetchChapters.length; i++) {
      const res = prefetchedChapterResults[i];
      if (res) prefetchedMap.set(prefetchChapters[i]!, res);
    }

    const tIoExtra0 = Date.now();
    const shardResults = await Promise.all(
      existingChapters.map((ch) => {
        const hit = prefetchedMap.get(ch);
        if (hit) return Promise.resolve(hit);
        return readCachedGzipR2Text(env.LIBRARY_BUCKET, `chapters/${ch}.leaf.gz`, shardOpts);
      }),
    );
    if (existingChapters.some((ch) => !prefetchedMap.has(ch))) {
      ioMs += Date.now() - tIoExtra0;
    }

    const narrowedVersesByCh =
      computeNarrowedVersesByChapter(
        parts.target,
        parts.whereExpr,
        existingChapters,
        corpusRes.chapterTsv,
      ) ?? strongsDerivedVersesByCh;

    const files: { name: string; source: string }[] = [];
    let rawBytesEvaluated = 0;
    const packIdsSeen = new Set<string>();
    let chapterR2Reads = 0;

    for (let i = 0; i < existingChapters.length; i++) {
      const chKey = existingChapters[i]!;
      const shard = shardResults[i];
      if (!shard) continue;
      if (shard.r2Read) chapterR2Reads++;
      const rawText = shard.text;
      if (!rawText) continue;
      rawBytesEvaluated += rawText.length;
      const allowedVerses = narrowedVersesByCh?.get(chKey);
      const effectiveText = allowedVerses ? prefilterChapterLeaf(chKey, rawText, allowedVerses) : rawText;
      if (needsPerPackSplit) {
        const split = splitChapterShardByPack(effectiveText, allowedPackSet);
        for (const f of split) {
          packIdsSeen.add(f.name);
          files.push(f);
        }
      } else {
        for (const pid of chapterIdx.chapters[chKey]?.packs ?? []) packIdsSeen.add(pid);
        files.push({ name: `${chKey}.leaf`, source: effectiveText });
      }
    }

    const tWasm0 = Date.now();
    const { result, groups } = evaluateAndGroupWasm(files, effectiveQuery, effectiveLimit, parts.groupBy);
    const wasmMs = Date.now() - tWasm0;
    if (!result.ok) {
      return { status: 400, error: result.error ?? "Query evaluation failed.", hint: result.hint ?? undefined };
    }
    return {
      status: 200,
      query: effectiveQuery,
      result,
      ...(params.includeSourceFiles ? { sourceFiles: files } : {}),
      groups,
      meta: {
        engine: "interleaf-core-wasm",
        mode: "chapters",
        chapters: existingChapters,
        packsScanned: packIdsSeen.size,
        r2Reads: chapterR2Reads + corpusReads,
        rawBytesEvaluated,
        elapsedMs: Date.now() - t0,
        ioMs,
        wasmMs,
        shardCache: summarizeShardCacheLayer(shardResults),
        ...(corpusLoaded ? { corpusLoaded: true } : {}),
        limits: LIBRARY_API_LIMITS,
      },
    };
  }

  // Mode 2b: Whole-Bible compact global index for typed `xrefs` (all non-TSK xrefs in 1 cached shard, ~38 KB gz)
  if (parts.target === "xrefs" && selectedPacks.length === 0) {
    const tIoExtra0 = Date.now();
    const xrefShard =
      prefetchedXrefs ?? (await readCachedGzipR2Text(env.LIBRARY_BUCKET, "global/xrefs-typed.leaf.gz", shardOpts));
    if (!prefetchedXrefs) ioMs += Date.now() - tIoExtra0;
    const globalText = xrefShard.text;
    if (globalText) {
      const files: { name: string; source: string }[] = [];
      let packsScanned = 0;
      if (needsPerPackSplit) {
        const split = splitChapterShardByPack(globalText, allowedPackSet);
        packsScanned = split.length;
        files.push(...split);
      } else {
        packsScanned = catalog.packs.length;
        files.push({ name: "global-xrefs.leaf", source: globalText });
      }
      const tWasm0 = Date.now();
      const { result, groups } = evaluateAndGroupWasm(files, effectiveQuery, effectiveLimit, parts.groupBy);
      const wasmMs = Date.now() - tWasm0;
      if (!result.ok) {
        return { status: 400, error: result.error ?? "Query evaluation failed.", hint: result.hint ?? undefined };
      }
      return {
        status: 200,
        query: effectiveQuery,
        result,
        ...(params.includeSourceFiles ? { sourceFiles: files } : {}),
        groups,
        meta: {
          engine: "interleaf-core-wasm",
          mode: "global-xrefs",
          chapters: [],
          packsScanned,
          r2Reads: (xrefShard.r2Read ? 1 : 0) + corpusReads,
          rawBytesEvaluated: globalText.length,
          elapsedMs: Date.now() - t0,
          ioMs,
          wasmMs,
          shardCache: summarizeShardCacheLayer([xrefShard]),
          limits: LIBRARY_API_LIMITS,
        },
      };
    }
  }

  // Mode 2c: Automatic `by = source:<author>*` -> pack resolution across the whole Bible (no `packs=` param required)
  if (selectedPacks.length === 0) {
    const byHints = extractByHints(parts.whereExpr);
    if (byHints.length > 0) {
      const autoMatched = catalog.packs.filter((p) => byHints.some((h) => packMatchesByHint(p, h)));
      if (autoMatched.length > 0) {
        selectedPacks = autoMatched;
      }
    }
  }

  // Mode 3: Pack-scoped evaluation (whole-Bible or book-filtered across explicit or auto-matched `packs` / `category`)
  if (selectedPacks.length > 0) {
    const targetFiles: { packId: string; r2Key: string; rawBytes: number }[] = [];
    const singleBook = hints.books.length === 1 ? hints.books[0] : null;

    for (const pack of selectedPacks) {
      if (singleBook && pack.kind === "sharded" && pack.books) {
        const bk = pack.books[singleBook];
        if (bk) {
          targetFiles.push({ packId: pack.id, r2Key: `${bk.path}.gz`, rawBytes: bk.rawBytes });
        }
      } else if (pack.path) {
        targetFiles.push({ packId: pack.id, r2Key: `${pack.path}.gz`, rawBytes: pack.rawBytes });
      }
    }

    if (targetFiles.length > LIBRARY_API_LIMITS.maxPackFilesPerQuery) {
      return {
        status: 422,
        error: `Selection resolves to ${targetFiles.length} pack files (max ${LIBRARY_API_LIMITS.maxPackFilesPerQuery} per query).`,
        hint: "Add a chapter scope (e.g. `ref in ROM.8`) or select fewer `packs`.",
        limits: LIBRARY_API_LIMITS,
        parquetUrl: HF_DATASET_URL,
      };
    }

    const plannedBytes = targetFiles.reduce((s, f) => s + f.rawBytes, 0);
    if (plannedBytes > LIBRARY_API_LIMITS.maxRawBytesEvaluated) {
      return {
        status: 422,
        error: `Selected packs total ${(plannedBytes / (1024 * 1024)).toFixed(1)} MB raw (max ${Math.round(LIBRARY_API_LIMITS.maxRawBytesEvaluated / (1024 * 1024))} MB per query).`,
        hint: "Add a chapter/book scope (e.g. `ref in ROM.8` or `ref in ROM`) or narrow `packs`. For full 260 MB corpus analytics, use the Hugging Face Parquet dataset.",
        limits: LIBRARY_API_LIMITS,
        parquetUrl: HF_DATASET_URL,
      };
    }

    const tIoExtra0 = Date.now();
    const loaded = await Promise.all(
      targetFiles.map((f) => readCachedGzipR2Text(env.LIBRARY_BUCKET!, f.r2Key, shardOpts)),
    );
    ioMs += Date.now() - tIoExtra0;
    const files: { name: string; source: string }[] = [];
    let rawBytesEvaluated = 0;
    let packR2Reads = 0;
    for (let i = 0; i < targetFiles.length; i++) {
      const shard = loaded[i];
      if (!shard) continue;
      if (shard.r2Read) packR2Reads++;
      const txt = shard.text;
      if (!txt) continue;
      rawBytesEvaluated += txt.length;
      files.push({ name: targetFiles[i].packId, source: txt });
    }

    const tWasm0 = Date.now();
    const { result, groups } = evaluateAndGroupWasm(files, effectiveQuery, effectiveLimit, parts.groupBy);
    const wasmMs = Date.now() - tWasm0;
    if (!result.ok) {
      return { status: 400, error: result.error ?? "Query evaluation failed.", hint: result.hint ?? undefined };
    }
    return {
      status: 200,
      query: effectiveQuery,
      result,
      ...(params.includeSourceFiles ? { sourceFiles: files } : {}),
      groups,
      meta: {
        engine: "interleaf-core-wasm",
        mode: "packs",
        chapters: [],
        packsScanned: files.length,
        r2Reads: packR2Reads + corpusReads,
        rawBytesEvaluated,
        elapsedMs: Date.now() - t0,
        ioMs,
        wasmMs,
        shardCache: summarizeShardCacheLayer(loaded),
        limits: LIBRARY_API_LIMITS,
      },
    };
  }

  // Mode 4: Reject unbounded full-260MB scan cleanly with 0 wasted R2 reads
  return {
    status: 422,
    error: "Query requires a chapter/passage scope (up to 12 chapters), an author `by = source:*` filter, a `chains` / typed `xrefs` target, or an explicit `packs` / `category` filter.",
    hint: 'Examples: `notes where ref in ROM.8 and text contains "adoption" group by by`, `chains where links in ISA.53`, `xrefs where NT -> OT and rel = quotes limit 50`, or `notes where by = source:augustine* and text contains "grace"`. For unbounded 260 MB full-Bible scans, query the Parquet mirror with DuckDB.',
    limits: LIBRARY_API_LIMITS,
    parquetUrl: HF_DATASET_URL,
  };
}

export async function executePublicLibraryCatalog(
  env: LibraryApiEnv,
  params: {
    readonly origin: string;
    readonly category?: string | null;
    readonly q?: string | null;
    readonly waitUntil?: (p: Promise<unknown>) => void;
  },
): Promise<{ readonly status: number; readonly body: Record<string, unknown> }> {
  if (!env.LIBRARY_BUCKET && !env.ASSETS) {
    return { status: 503, body: { ok: false, error: "Open .leaf library is not configured on this server." } };
  }
  const shardOpts: ShardReadOptions = {
    assets: env.ASSETS,
    cacheOrigin: params.origin,
    waitUntil: params.waitUntil,
  };
  const [catalog, chapterIdx] = await Promise.all([
    loadCatalog(env.LIBRARY_BUCKET, shardOpts),
    loadChaptersIndex(env.LIBRARY_BUCKET, shardOpts),
  ]);
  if (!catalog) {
    return { status: 503, body: { ok: false, error: "Library catalog unavailable." } };
  }
  const category = (params.category ?? "").trim().toLowerCase();
  const q = (params.q ?? "").trim().toLowerCase().slice(0, 120);
  let packs = [...catalog.packs];
  if (category) packs = packs.filter((p) => p.category.toLowerCase() === category);
  if (q) {
    packs = packs.filter(
      (p) =>
        p.id.toLowerCase().includes(q) ||
        p.title.toLowerCase().includes(q) ||
        p.author.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q),
    );
  }
  return {
    status: 200,
    body: {
      version: catalog.version,
      updatedAt: catalog.updatedAt,
      totals: catalog.totals,
      chaptersIndexed: chapterIdx?.totals.chapters ?? 0,
      limits: LIBRARY_API_LIMITS,
      endpoints: {
        catalog: `${params.origin}/v1/library/catalog`,
        passage: `${params.origin}/v1/library/passage/{ref}`,
        query: `${params.origin}/v1/library/query`,
        lexicon: `${params.origin}/v1/library/lexicon/{strongs}`,
        interlinear: `${params.origin}/v1/library/interlinear/{ref}`,
        publicMcp: `${params.origin}/mcp/public`,
        rawChapterShard: `${params.origin}/library/chapters/{BOOK}.{CH}.leaf`,
        parquetMirror: HF_DATASET_URL,
      },
      examples: [
        `${params.origin}/v1/library/passage/ROM.8.28`,
        `${params.origin}/v1/library/query?q=${encodeURIComponent("verses where ref in ROM.8 and strongs = G4151")}`,
        `${params.origin}/v1/library/query?q=${encodeURIComponent('notes where ref in ROM.8 and text contains "adoption" group by by')}`,
        `${params.origin}/v1/library/query?q=${encodeURIComponent("xrefs where NT -> OT and rel = quotes limit 50")}`,
        `${params.origin}/v1/library/query?q=${encodeURIComponent("chains where links in ISA.53 limit 25")}`,
        `${params.origin}/v1/library/query?q=${encodeURIComponent('notes where by = source:augustine* and text contains "grace" limit 25')}`,
        `${params.origin}/v1/library/lexicon/G5485`,
        `${params.origin}/v1/library/interlinear/ROM.8.28`,
      ],
      packs: packs.map((p) => ({
        id: p.id,
        category: p.category,
        title: p.title,
        shortTitle: p.shortTitle,
        author: p.author,
        by: p.by,
        description: p.description,
        license: p.license,
        licenseUrl: p.licenseUrl,
        upstreamUrl: p.upstreamUrl,
        kind: p.kind,
        notes: p.notes,
        xrefs: p.xrefs,
        chains: p.chains,
        rawBytes: p.rawBytes,
        rawUrl: p.path ? `${params.origin}/library/${p.path}` : null,
      })),
    },
  };
}

function buildExecutionResponse(
  exec: LibraryQueryExecution,
  format: "json" | "leaf",
  cacheControl: string,
  extraHeaders: Record<string, string> = {},
): Response {
  if (exec.status !== 200 || !exec.result) {
    return jsonResponse(
      {
        ok: false,
        error: exec.error ?? "Request failed.",
        ...(exec.hint ? { hint: exec.hint } : {}),
        ...(exec.limits ? { limits: exec.limits } : {}),
        ...(exec.parquetUrl ? { parquetUrl: exec.parquetUrl } : {}),
      },
      exec.status,
      {
        // Never cache 422: a transient container rollover fallback can yield a WASM 422, and
        // caching it at the CDN edge would poison valid container-backed queries for hours.
        "Cache-Control": exec.status === 400 || exec.status === 404 ? "public, max-age=300" : "no-store",
        ...extraHeaders,
      },
    );
  }

  const timingParts = [
    ...(exec.meta?.ioMs !== undefined ? [`io;dur=${exec.meta.ioMs}`] : []),
    ...(exec.meta?.wasmMs !== undefined ? [`wasm;dur=${exec.meta.wasmMs}`] : []),
    `ql;dur=${exec.meta?.elapsedMs ?? 0}`,
  ];
  const timing = timingParts.join(", ");
  if (format === "leaf") {
    const leafBody = formatQueryItemsAsLeaf(exec.query ?? "", exec.result, exec.sourceFiles);
    return new Response(leafBody, {
      status: 200,
      headers: corsHeaders({
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": cacheControl,
        "Server-Timing": timing,
        Vary: "Accept",
        ...extraHeaders,
      }),
    });
  }

  return jsonResponse(
    {
      ...exec.result,
      query: exec.query,
      ...(exec.result.groupBy ? { groups: exec.groups ?? [] } : {}),
      meta: exec.meta,
    },
    200,
    {
      "Cache-Control": cacheControl,
      "Server-Timing": timing,
      Vary: "Accept",
      ...extraHeaders,
    },
  );
}

const BLOOD_QL_TIMEOUT_MS = 4_500;
const BLOOD_QL_WARMUP_TIMEOUT_MS = 6_000;

/**
 * Dual-engine routing between edge-local WASM (`interleaf-core-wasm`) and the persistent
 * single-source native Rust container (`interleaf-core-rust`, linking `crates/interleaf-core`).
 *
 * Because BOTH engines compile the exact same `crates/interleaf-core` Rust crate, there is zero
 * syntax or predicate exclusion regex — we only keep `verses`, `chapters`, and unscoped global
 * typed `xrefs` on edge-local WASM where the bundled 38 KB / per-book static assets answer in
 * 0-10 ms directly at the caller's PoP with zero cross-region hop.
 */
function isLibraryContainerEligible(
  query: string,
  format: "json" | "leaf",
  packs: readonly string[] | null,
): boolean {
  if (format !== "json") return false;
  const trimmed = query.trim();
  if (!trimmed || trimmed.length > LIBRARY_API_LIMITS.maxQueryLength) return false;
  if (packs && packs.length > LIBRARY_API_LIMITS.maxPackIdsPerQuery) return false;
  const firstToken = (trimmed.split(/\s+/)[0] ?? "").toLowerCase();
  if (firstToken === "verses" || firstToken === "chapters") {
    return false;
  }
  const withoutStrings = trimmed.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""');
  // Whole-Bible unscoped typed `xrefs` (e.g. `xrefs where NT -> OT and rel = quotes`) run directly
  // at the edge PoP via the 38 KB `global/xrefs-typed.leaf.gz` static asset (~0-9 ms server).
  if (
    firstToken === "xrefs" &&
    (!packs || packs.length === 0) &&
    !/\bref\s+in\b/i.test(withoutStrings) &&
    !/\brel\s*=\s*parallel\b/i.test(withoutStrings)
  ) {
    return false;
  }
  return true;
}

type ContainerTryResult =
  | { readonly ok: true; readonly response: Response; readonly elapsedMs: number; readonly serverUs: number }
  | { readonly ok: false; readonly warming: boolean };

async function tryBloodQlContainer(
  env: LibraryApiEnv,
  pathAndQuery: string,
  cacheControl: string,
  rateLimit: number,
  opts: { readonly waitReady?: boolean } = {},
): Promise<ContainerTryResult> {
  const ns = env.BLOOD_QL_DO;
  if (!ns) return { ok: false, warming: false };

  const t0 = Date.now();
  const controller = new AbortController();
  const timeoutMs = opts.waitReady ? BLOOD_QL_WARMUP_TIMEOUT_MS : BLOOD_QL_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const stub = ns.get(ns.idFromName("primary"), { locationHint: "enam" });
    const reqHeaders: Record<string, string> = { Accept: "application/json" };
    if (opts.waitReady) reqHeaders["X-Wait-Ready"] = "1";
    const upstream = await stub.fetch(
      new Request(`https://blood-ql.internal${pathAndQuery}`, {
        method: "GET",
        headers: reqHeaders,
        signal: controller.signal,
      }),
    );
    if (!upstream.ok) {
      const warming = upstream.status === 503 && upstream.headers.get("x-blood-status") === "warming";
      await upstream.arrayBuffer().catch(() => {});
      return { ok: false, warming };
    }
    const elapsedMs = Date.now() - t0;
    const serverUs = Number(upstream.headers.get("x-query-us") ?? "0") || 0;
    const serverMs = serverUs > 0 ? Math.round((serverUs / 1000) * 100) / 100 : elapsedMs;
    const timing = `container;dur=${serverMs}, ql;dur=${elapsedMs}`;
    const engineHdr = upstream.headers.get("x-engine") || "interleaf-core-rust";
    const body = await upstream.arrayBuffer();
    const response = new Response(body, {
      status: 200,
      headers: corsHeaders({
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": cacheControl,
        "Server-Timing": timing,
        "X-Engine": engineHdr,
        "X-RateLimit-Limit": String(rateLimit),
        Vary: "Accept",
      }),
    });
    return { ok: true, response, elapsedMs, serverUs };
  } catch {
    return { ok: false, warming: false };
  } finally {
    clearTimeout(timer);
  }
}

async function tryBloodExecutionFallback(
  env: LibraryApiEnv,
  params: LibraryQueryParams,
): Promise<LibraryQueryExecution | null> {
  const ns = env.BLOOD_QL_DO;
  if (!ns) return null;
  const q = params.query.trim();
  if (!isLibraryContainerEligible(q, "json", params.packs ?? null)) return null;

  const qs = new URLSearchParams({ q });
  if (params.packs && params.packs.length > 0) qs.set("packs", params.packs.join(","));
  if (params.category) qs.set("category", params.category);
  if (params.limit) qs.set("limit", String(params.limit));

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), BLOOD_QL_WARMUP_TIMEOUT_MS);
  try {
    const stub = ns.get(ns.idFromName("primary"), { locationHint: "enam" });
    const upstream = await stub.fetch(
      new Request(`https://blood-ql.internal/v1/library/query?${qs.toString()}`, {
        method: "GET",
        headers: { Accept: "application/json", "X-Wait-Ready": "1" },
        signal: controller.signal,
      }),
    );
    if (!upstream.ok) {
      await upstream.arrayBuffer().catch(() => {});
      return null;
    }
    const body = (await upstream.json()) as {
      ok?: boolean;
      target?: string;
      groupBy?: string | null;
      orderBy?: { field: string; direction: "asc" | "desc" } | null;
      limit?: number | null;
      total?: number;
      totalBeforeLimit?: number;
      count?: number;
      items?: WorkerQueryResultItem[];
      query?: string;
      groups?: { key: string; count: number }[];
      meta?: LibraryQueryExecution["meta"];
    };
    if (!body?.ok || !Array.isArray(body.items) || !body.meta) return null;
    return {
      status: 200,
      query: body.query ?? q,
      result: {
        ok: true,
        target: body.target ?? "artifacts",
        groupBy: body.groupBy ?? null,
        orderBy: body.orderBy ?? null,
        limit: body.limit ?? null,
        total: body.total ?? body.items.length,
        totalBeforeLimit: body.totalBeforeLimit ?? body.items.length,
        count: body.count ?? body.items.length,
        items: body.items,
      },
      groups: body.groups ?? [],
      meta: body.meta,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Main Worker router for `/v1/library/*`.
 */
export async function handlePublicLibraryApiRoute(
  request: Request,
  url: URL,
  env: LibraryApiEnv,
  ctx?: { waitUntil?: (p: Promise<unknown>) => void },
): Promise<Response> {
  const pathname = url.pathname.replace(/\/+$/, "");
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers:
        pathname === "/v1/library/event"
          ? corsHeaders({ "Access-Control-Allow-Methods": "POST, OPTIONS" })
          : corsHeaders(),
    });
  }

  const isGetOrHead = request.method === "GET" || request.method === "HEAD";
  const reqStart = Date.now();
  const src = normalizeLibrarySource(request);
  const originHost = normalizeOriginHost(request);
  // Bind ExecutionContext.waitUntil to `ctx` so workerd never throws `Illegal invocation`
  const waitUntil = ctx?.waitUntil ? (p: Promise<unknown>) => ctx.waitUntil!(p) : undefined;

  // 0. POST /v1/library/event — zero-PII `/ql` UI conversion beacon (returns 204)
  if (pathname === "/v1/library/event") {
    if (request.method !== "POST") {
      return new Response(null, { status: 405, headers: corsHeaders({ Allow: "POST, OPTIONS" }) });
    }
    const rl = await checkRateLimit(request, env);
    if (rl.ok) {
      let action = (url.searchParams.get("a") ?? "").trim().toLowerCase();
      let detail = sanitizeUiDetail(url.searchParams.get("d"));
      if (!action) {
        try {
          const raw = await request.text();
          if (raw.length > 0 && raw.length <= 512) {
            const parsed = JSON.parse(raw) as { a?: unknown; d?: unknown };
            if (typeof parsed.a === "string") action = parsed.a.trim().toLowerCase();
            if (typeof parsed.d === "string") detail = sanitizeUiDetail(parsed.d);
          }
        } catch {
          // Ignore malformed beacon body
        }
      }
      if (ALLOWED_QL_UI_ACTIONS.has(action)) {
        emitLibraryTelemetry({ ev: "ql_ui", action, detail, origin: originHost });
      }
    }
    return new Response(null, {
      status: 204,
      headers: corsHeaders({ "Cache-Control": "no-store" }),
    });
  }

  // 1. GET /v1/library/catalog
  if (pathname === "/v1/library/catalog") {
    if (!isGetOrHead) {
      return jsonResponse({ ok: false, error: "Method Not Allowed" }, 405, { Allow: "GET, HEAD, OPTIONS" });
    }
    const category = (url.searchParams.get("category") ?? "").trim().toLowerCase();
    const q = (url.searchParams.get("q") ?? "").trim().toLowerCase().slice(0, 120);
    const cache = getEdgeCache();
    const cacheKey = buildCanonicalCacheKey(url.origin, "/v1/library/catalog", [
      ["category", category],
      ["q", q],
    ]);
    if (cache) {
      const hit = await cache.match(cacheKey);
      if (hit) {
        emitLibraryTelemetry({
          ev: "lib_api",
          route: "catalog",
          method: request.method,
          status: hit.status,
          cache: "hit",
          src,
          origin: originHost,
          format: "json",
          mode: "catalog",
          target: "",
          strongs: false,
          grouped: false,
          inline: false,
          packCount: 0,
          r2Reads: 0,
          total: 0,
          ms: Date.now() - reqStart,
          q: sanitizeQueryPreview(q || category),
          err: classifyApiError(hit.status),
        });
        return request.method === "HEAD" ? new Response(null, { status: hit.status, headers: hit.headers }) : hit;
      }
    }

    const rl = await checkRateLimit(request, env);
    if (!rl.ok) {
      emitLibraryTelemetry({
        ev: "lib_api",
        route: "catalog",
        method: request.method,
        status: 429,
        cache: "bypass",
        src,
        origin: originHost,
        format: "json",
        mode: "none",
        target: "",
        strongs: false,
        grouped: false,
        inline: false,
        packCount: 0,
        r2Reads: 0,
        total: 0,
        ms: Date.now() - reqStart,
        q: sanitizeQueryPreview(q || category),
        err: "rate_limit",
      });
      return jsonResponse(
        { ok: false, error: "Rate limit exceeded. Slow down and retry.", retryAfter: rl.retryAfter },
        429,
        { "Retry-After": String(rl.retryAfter), "X-RateLimit-Limit": String(rl.limit) },
      );
    }

    const catOut = await executePublicLibraryCatalog(env, {
      origin: url.origin,
      category,
      q,
      waitUntil,
    });
    const resp = jsonResponse(
      catOut.body,
      catOut.status,
      catOut.status === 200
        ? { "Cache-Control": "public, max-age=300, s-maxage=3600, stale-while-revalidate=86400" }
        : { "Cache-Control": "no-store" },
    );
    emitLibraryTelemetry({
      ev: "lib_api",
      route: "catalog",
      method: request.method,
      status: catOut.status,
      cache: "miss",
      src,
      origin: originHost,
      format: "json",
      mode: "catalog",
      target: "",
      strongs: false,
      grouped: false,
      inline: false,
      packCount: 0,
      r2Reads: 0,
      total: Array.isArray(catOut.body.packs) ? catOut.body.packs.length : 0,
      ms: Date.now() - reqStart,
      q: sanitizeQueryPreview(q || category),
      err: classifyApiError(catOut.status, typeof catOut.body.error === "string" ? catOut.body.error : null),
    });

    if (cache && resp.status === 200) {
      const putP = cache.put(cacheKey, resp.clone());
      if (ctx?.waitUntil) ctx.waitUntil(putP);
    }
    return request.method === "HEAD" ? new Response(null, { status: resp.status, headers: resp.headers }) : resp;
  }

  // 1b. GET /v1/library/lexicon & /v1/library/lexicon/:code
  if (pathname === "/v1/library/lexicon" || pathname.startsWith("/v1/library/lexicon/")) {
    if (!isGetOrHead) {
      return jsonResponse({ ok: false, error: "Method Not Allowed" }, 405, { Allow: "GET, HEAD, OPTIONS" });
    }
    const code =
      pathname.length > "/v1/library/lexicon".length
        ? decodeURIComponent(pathname.slice("/v1/library/lexicon/".length)).trim()
        : null;
    const q = (url.searchParams.get("q") ?? "").trim().slice(0, 120);
    const lang = (url.searchParams.get("lang") ?? "").trim().toLowerCase();
    const limit = clampLimit(url.searchParams.get("limit"), 25);
    const lexPreview = sanitizeQueryPreview(code ? code.toUpperCase() : q);

    const cache = getEdgeCache();
    const cacheKey = buildCanonicalCacheKey(
      url.origin,
      code ? `/v1/library/lexicon/${encodeURIComponent(code.toUpperCase())}` : "/v1/library/lexicon",
      [
        ["q", q.toLowerCase()],
        ["lang", lang],
        ["limit", String(limit)],
      ],
    );
    if (cache) {
      const hit = await cache.match(cacheKey);
      if (hit) {
        emitLibraryTelemetry({
          ev: "lib_api",
          route: "lexicon",
          method: request.method,
          status: hit.status,
          cache: "hit",
          src,
          origin: originHost,
          format: "json",
          mode: code ? "lexicon-code" : "lexicon-search",
          target: lang || "lexicon",
          strongs: Boolean(code),
          grouped: false,
          inline: false,
          packCount: 0,
          r2Reads: 0,
          total: 0,
          ms: Date.now() - reqStart,
          q: lexPreview,
          err: classifyApiError(hit.status),
        });
        return request.method === "HEAD" ? new Response(null, { status: hit.status, headers: hit.headers }) : hit;
      }
    }

    const rl = await checkRateLimit(request, env);
    if (!rl.ok) {
      emitLibraryTelemetry({
        ev: "lib_api",
        route: "lexicon",
        method: request.method,
        status: 429,
        cache: "bypass",
        src,
        origin: originHost,
        format: "json",
        mode: "none",
        target: lang || "lexicon",
        strongs: Boolean(code),
        grouped: false,
        inline: false,
        packCount: 0,
        r2Reads: 0,
        total: 0,
        ms: Date.now() - reqStart,
        q: lexPreview,
        err: "rate_limit",
      });
      return jsonResponse(
        { ok: false, error: "Rate limit exceeded. Slow down and retry.", retryAfter: rl.retryAfter },
        429,
        { "Retry-After": String(rl.retryAfter), "X-RateLimit-Limit": String(rl.limit) },
      );
    }

    const out = await executeLexiconLookup(env.LIBRARY_BUCKET, {
      code,
      q,
      lang,
      limit,
      assets: env.ASSETS,
      cacheOrigin: url.origin,
      waitUntil,
    });
    const resp = jsonResponse(out.body, out.status, {
      "Cache-Control":
        out.status === 200
          ? "public, max-age=300, s-maxage=86400, stale-while-revalidate=604800"
          : out.status === 400 || out.status === 404
            ? "public, max-age=300"
            : "no-store",
      "X-RateLimit-Limit": String(rl.limit),
    });
    emitLibraryTelemetry({
      ev: "lib_api",
      route: "lexicon",
      method: request.method,
      status: out.status,
      cache: "miss",
      src,
      origin: originHost,
      format: "json",
      mode: code ? "lexicon-code" : "lexicon-search",
      target: lang || "lexicon",
      strongs: Boolean(code),
      grouped: false,
      inline: false,
      packCount: 0,
      r2Reads: 0,
      total: out.body.entry ? 1 : Array.isArray(out.body.entries) ? out.body.entries.length : 0,
      ms: Date.now() - reqStart,
      q: lexPreview,
      err: classifyApiError(out.status, typeof out.body.error === "string" ? out.body.error : null),
    });
    if (cache && (resp.status === 200 || resp.status === 400 || resp.status === 404)) {
      const putP = cache.put(cacheKey, resp.clone());
      if (ctx?.waitUntil) ctx.waitUntil(putP);
    }
    return request.method === "HEAD" ? new Response(null, { status: resp.status, headers: resp.headers }) : resp;
  }

  // 1c. GET /v1/library/interlinear?ref=... & /v1/library/interlinear/:ref
  if (pathname === "/v1/library/interlinear" || pathname.startsWith("/v1/library/interlinear/")) {
    if (!isGetOrHead) {
      return jsonResponse({ ok: false, error: "Method Not Allowed" }, 405, { Allow: "GET, HEAD, OPTIONS" });
    }
    const rawRef =
      pathname.length > "/v1/library/interlinear".length
        ? decodeURIComponent(pathname.slice("/v1/library/interlinear/".length)).trim()
        : (url.searchParams.get("ref") ?? "").trim();
    if (!rawRef) {
      emitLibraryTelemetry({
        ev: "lib_api",
        route: "interlinear",
        method: request.method,
        status: 400,
        cache: "bypass",
        src,
        origin: originHost,
        format: "json",
        mode: "none",
        target: "interlinear",
        strongs: true,
        grouped: false,
        inline: false,
        packCount: 0,
        r2Reads: 0,
        total: 0,
        ms: Date.now() - reqStart,
        q: "",
        err: "bad_ref",
      });
      return jsonResponse(
        { ok: false, error: "Missing Scripture reference. Use /v1/library/interlinear/ROM.8.28 or ?ref=ROM.8.28." },
        400,
        { "Cache-Control": "public, max-age=300" },
      );
    }

    const parsedRef = parseRefWasm(rawRef);
    const interPreview = sanitizeQueryPreview(parsedRef?.canonical ?? rawRef);
    const cache = getEdgeCache();
    const cacheKey = buildCanonicalCacheKey(
      url.origin,
      `/v1/library/interlinear/${encodeURIComponent(parsedRef?.canonical ?? rawRef.slice(0, 80))}`,
      [],
    );
    if (cache) {
      const hit = await cache.match(cacheKey);
      if (hit) {
        emitLibraryTelemetry({
          ev: "lib_api",
          route: "interlinear",
          method: request.method,
          status: hit.status,
          cache: "hit",
          src,
          origin: originHost,
          format: "json",
          mode: "interlinear",
          target: "interlinear",
          strongs: true,
          grouped: false,
          inline: false,
          packCount: 0,
          r2Reads: 0,
          total: 0,
          ms: Date.now() - reqStart,
          q: interPreview,
          err: classifyApiError(hit.status),
        });
        return request.method === "HEAD" ? new Response(null, { status: hit.status, headers: hit.headers }) : hit;
      }
    }

    const rl = await checkRateLimit(request, env);
    if (!rl.ok) {
      emitLibraryTelemetry({
        ev: "lib_api",
        route: "interlinear",
        method: request.method,
        status: 429,
        cache: "bypass",
        src,
        origin: originHost,
        format: "json",
        mode: "none",
        target: "interlinear",
        strongs: true,
        grouped: false,
        inline: false,
        packCount: 0,
        r2Reads: 0,
        total: 0,
        ms: Date.now() - reqStart,
        q: interPreview,
        err: "rate_limit",
      });
      return jsonResponse(
        { ok: false, error: "Rate limit exceeded. Slow down and retry.", retryAfter: rl.retryAfter },
        429,
        { "Retry-After": String(rl.retryAfter), "X-RateLimit-Limit": String(rl.limit) },
      );
    }

    const out = await executeInterlinearPassage(env.LIBRARY_BUCKET, rawRef, {
      assets: env.ASSETS,
      cacheOrigin: url.origin,
      waitUntil,
    });
    const resp = jsonResponse(out.body, out.status, {
      "Cache-Control":
        out.status === 200
          ? "public, max-age=300, s-maxage=86400, stale-while-revalidate=604800"
          : out.status === 400 || out.status === 404
            ? "public, max-age=300"
            : "no-store",
      "X-RateLimit-Limit": String(rl.limit),
    });
    emitLibraryTelemetry({
      ev: "lib_api",
      route: "interlinear",
      method: request.method,
      status: out.status,
      cache: "miss",
      src,
      origin: originHost,
      format: "json",
      mode: "interlinear",
      target: "interlinear",
      strongs: true,
      grouped: false,
      inline: false,
      packCount: 0,
      r2Reads: 0,
      total: Array.isArray(out.body.verses) ? out.body.verses.length : 0,
      ms: Date.now() - reqStart,
      q: interPreview,
      err: classifyApiError(out.status, typeof out.body.error === "string" ? out.body.error : null),
    });
    if (cache && (resp.status === 200 || resp.status === 400 || resp.status === 404)) {
      const putP = cache.put(cacheKey, resp.clone());
      if (ctx?.waitUntil) ctx.waitUntil(putP);
    }
    return request.method === "HEAD" ? new Response(null, { status: resp.status, headers: resp.headers }) : resp;
  }

  // 2. GET /v1/library/passage/:ref
  if (pathname.startsWith("/v1/library/passage/")) {
    if (!isGetOrHead) {
      return jsonResponse({ ok: false, error: "Method Not Allowed" }, 405, { Allow: "GET, HEAD, OPTIONS" });
    }
    const rawRefParam = decodeURIComponent(pathname.slice("/v1/library/passage/".length)).trim();
    if (!rawRefParam || rawRefParam.length > 80) {
      emitLibraryTelemetry({
        ev: "lib_api",
        route: "passage",
        method: request.method,
        status: 400,
        cache: "bypass",
        src,
        origin: originHost,
        format: "json",
        mode: "none",
        target: "",
        strongs: false,
        grouped: false,
        inline: false,
        packCount: 0,
        r2Reads: 0,
        total: 0,
        ms: Date.now() - reqStart,
        q: sanitizeQueryPreview(rawRefParam),
        err: "bad_ref",
      });
      return jsonResponse({ ok: false, error: "Invalid passage reference." }, 400);
    }

    const parsedRef = parseRefWasm(rawRefParam);
    if (!parsedRef || !parsedRef.canonical) {
      emitLibraryTelemetry({
        ev: "lib_api",
        route: "passage",
        method: request.method,
        status: 400,
        cache: "bypass",
        src,
        origin: originHost,
        format: "json",
        mode: "none",
        target: "",
        strongs: false,
        grouped: false,
        inline: false,
        packCount: 0,
        r2Reads: 0,
        total: 0,
        ms: Date.now() - reqStart,
        q: sanitizeQueryPreview(rawRefParam),
        err: "bad_ref",
      });
      return jsonResponse(
        { ok: false, error: `Unrecognized Scripture reference '${rawRefParam}'. Try e.g. ROM.8.28 or 'Romans 8:28-30'.` },
        400,
        { "Cache-Control": "public, max-age=300" },
      );
    }

    const targetRaw = (url.searchParams.get("target") ?? "artifacts").trim().toLowerCase();
    const target = VALID_PASSAGE_TARGETS.has(targetRaw) ? targetRaw : "artifacts";
    const packs = parsePacksList(url.searchParams.get("packs"));
    const category = (url.searchParams.get("category") ?? "").trim().toLowerCase() || null;
    const byFilter = (url.searchParams.get("by") ?? "").trim().slice(0, 64);
    const limit = clampLimit(url.searchParams.get("limit"), LIBRARY_API_LIMITS.defaultLimit);
    const format = resolveFormat(url.searchParams.get("format"), request.headers.get("accept"));

    const cache = getEdgeCache();
    const cacheKey = buildCanonicalCacheKey(url.origin, `/v1/library/passage/${encodeURIComponent(parsedRef.canonical)}`, [
      ["target", target],
      ["packs", packs ? [...packs].sort().join(",") : ""],
      ["category", category ?? ""],
      ["by", byFilter],
      ["limit", String(limit)],
      ["format", format],
    ]);
    if (cache) {
      const hit = await cache.match(cacheKey);
      if (hit && hit.status === 200) {
        emitLibraryTelemetry({
          ev: "lib_api",
          route: "passage",
          method: request.method,
          status: hit.status,
          cache: "hit",
          src,
          origin: originHost,
          format,
          mode: "chapters",
          target,
          strongs: false,
          grouped: false,
          inline: false,
          packCount: packs?.length ?? 0,
          r2Reads: 0,
          total: 0,
          ms: Date.now() - reqStart,
          q: parsedRef.canonical,
          err: classifyApiError(hit.status),
        });
        return request.method === "HEAD" ? new Response(null, { status: hit.status, headers: hit.headers }) : hit;
      }
    }

    const rl = await checkRateLimit(request, env);
    if (!rl.ok) {
      emitLibraryTelemetry({
        ev: "lib_api",
        route: "passage",
        method: request.method,
        status: 429,
        cache: "bypass",
        src,
        origin: originHost,
        format,
        mode: "none",
        target,
        strongs: false,
        grouped: false,
        inline: false,
        packCount: packs?.length ?? 0,
        r2Reads: 0,
        total: 0,
        ms: Date.now() - reqStart,
        q: parsedRef.canonical,
        err: "rate_limit",
      });
      return jsonResponse(
        { ok: false, error: "Rate limit exceeded. Slow down and retry.", retryAfter: rl.retryAfter },
        429,
        { "Retry-After": String(rl.retryAfter), "X-RateLimit-Limit": String(rl.limit) },
      );
    }

    const whereClauses = [`ref in ${parsedRef.canonical}`];
    if (byFilter && /^[a-zA-Z0-9:_.*-]+$/.test(byFilter)) {
      whereClauses.push(`by = ${byFilter}`);
    }
    const ql = `${target} where ${whereClauses.join(" and ")} limit ${limit}`;
    const passageCacheControl = "public, max-age=300, s-maxage=86400, stale-while-revalidate=604800";

    if (
      format === "json" &&
      isLibraryContainerEligible(ql, format, packs)
    ) {
      const qs = new URLSearchParams({ q: ql, limit: String(limit) });
      if (packs && packs.length > 0) qs.set("packs", packs.join(","));
      if (category) qs.set("category", category);
      const blood = await tryBloodQlContainer(
        env,
        `/v1/library/query?${qs.toString()}`,
        passageCacheControl,
        rl.limit,
      );
      if (blood.ok) {
        emitLibraryTelemetry({
          ev: "lib_api",
          route: "passage",
          method: request.method,
          status: 200,
          cache: "miss",
          src,
          origin: originHost,
          format,
          mode: "chapters",
          target,
          strongs: false,
          grouped: false,
          inline: false,
          packCount: packs?.length ?? 0,
          r2Reads: 0,
          total: 0,
          ms: Date.now() - reqStart,
          q: parsedRef.canonical,
          err: classifyApiError(200),
        });
        if (cache) {
          const putP = cache.put(cacheKey, blood.response.clone());
          if (ctx?.waitUntil) ctx.waitUntil(putP);
        }
        return request.method === "HEAD"
          ? new Response(null, { status: blood.response.status, headers: blood.response.headers })
          : blood.response;
      }
    }

    const exec = await executePublicLibraryQuery(env, {
      query: ql,
      packs,
      category,
      limit,
      includeSourceFiles: format === "leaf",
      cacheOrigin: url.origin,
      waitUntil,
      skipBloodFallback: true,
    });
    const resp = buildExecutionResponse(
      exec,
      format,
      passageCacheControl,
      { "X-RateLimit-Limit": String(rl.limit) },
    );
    emitLibraryTelemetry({
      ev: "lib_api",
      route: "passage",
      method: request.method,
      status: resp.status,
      cache: "miss",
      src,
      origin: originHost,
      format,
      mode: exec.meta?.mode ?? "none",
      target: exec.result?.target ?? target,
      strongs: false,
      grouped: false,
      inline: false,
      packCount: packs?.length ?? 0,
      r2Reads: exec.meta?.r2Reads ?? 0,
      total: exec.result?.totalBeforeLimit ?? 0,
      ms: Date.now() - reqStart,
      q: parsedRef.canonical,
      err: classifyApiError(resp.status, exec.error),
    });

    if (cache && resp.status === 200) {
      const putP = cache.put(cacheKey, resp.clone());
      if (ctx?.waitUntil) ctx.waitUntil(putP);
    }
    return request.method === "HEAD" ? new Response(null, { status: resp.status, headers: resp.headers }) : resp;
  }

  // 3. GET /v1/library/query
  if (pathname === "/v1/library/query") {
    if (!isGetOrHead) {
      return jsonResponse({ ok: false, error: "Method Not Allowed" }, 405, { Allow: "GET, HEAD, OPTIONS" });
    }
    const q = (url.searchParams.get("q") ?? url.searchParams.get("query") ?? "").trim();
    const packs = parsePacksList(url.searchParams.get("packs"));
    const category = (url.searchParams.get("category") ?? "").trim().toLowerCase() || null;
    const limitParam = url.searchParams.get("limit");
    const limit = limitParam ? clampLimit(limitParam) : undefined;
    const format = resolveFormat(url.searchParams.get("format"), request.headers.get("accept"));
    const qPreview = sanitizeQueryPreview(q);
    const hasStrongs = /\bstrongs\b/i.test(q);
    const hasGroupBy = /\bgroup\s+by\b/i.test(q);

    const cache = getEdgeCache();
    const cacheKey = buildCanonicalCacheKey(url.origin, "/v1/library/query", [
      ["q", q],
      ["packs", packs ? [...packs].sort().join(",") : ""],
      ["category", category ?? ""],
      ["limit", limit ? String(limit) : ""],
      ["format", format],
    ]);
    if (cache && q.length <= LIBRARY_API_LIMITS.maxQueryLength) {
      const hit = await cache.match(cacheKey);
      // Only serve cached 200 responses so any stale/poisoned 422 is immediately bypassed and replaced.
      if (hit && hit.status === 200) {
        emitLibraryTelemetry({
          ev: "lib_api",
          route: "query",
          method: request.method,
          status: hit.status,
          cache: "hit",
          src,
          origin: originHost,
          format,
          mode: "cached",
          target: q.split(/\s+/)[0]?.toLowerCase() ?? "",
          strongs: hasStrongs,
          grouped: hasGroupBy,
          inline: false,
          packCount: packs?.length ?? 0,
          r2Reads: 0,
          total: 0,
          ms: Date.now() - reqStart,
          q: qPreview,
          err: classifyApiError(hit.status),
        });
        return request.method === "HEAD" ? new Response(null, { status: hit.status, headers: hit.headers }) : hit;
      }
    }

    const rl = await checkRateLimit(request, env);
    if (!rl.ok) {
      emitLibraryTelemetry({
        ev: "lib_api",
        route: "query",
        method: request.method,
        status: 429,
        cache: "bypass",
        src,
        origin: originHost,
        format,
        mode: "none",
        target: "",
        strongs: hasStrongs,
        grouped: hasGroupBy,
        inline: false,
        packCount: packs?.length ?? 0,
        r2Reads: 0,
        total: 0,
        ms: Date.now() - reqStart,
        q: qPreview,
        err: "rate_limit",
      });
      return jsonResponse(
        { ok: false, error: "Rate limit exceeded. Slow down and retry.", retryAfter: rl.retryAfter },
        429,
        { "Retry-After": String(rl.retryAfter), "X-RateLimit-Limit": String(rl.limit) },
      );
    }

    const queryCacheControl = "public, max-age=300, s-maxage=3600, stale-while-revalidate=86400";
    let containerQs: string | null = null;
    let containerWarming = false;
    if (isLibraryContainerEligible(q, format, packs)) {
      const qs = new URLSearchParams({ q });
      if (packs && packs.length > 0) qs.set("packs", packs.join(","));
      if (category) qs.set("category", category);
      if (limit) qs.set("limit", String(limit));
      containerQs = `/v1/library/query?${qs.toString()}`;
      const blood = await tryBloodQlContainer(
        env,
        containerQs,
        queryCacheControl,
        rl.limit,
      );
      if (blood.ok) {
        emitLibraryTelemetry({
          ev: "lib_api",
          route: "query",
          method: request.method,
          status: 200,
          cache: "miss",
          src,
          origin: originHost,
          format,
          mode: "blood",
          target: q.split(/\s+/)[0]?.toLowerCase() ?? "",
          strongs: hasStrongs,
          grouped: hasGroupBy,
          inline: false,
          packCount: packs?.length ?? 0,
          r2Reads: 0,
          total: 0,
          ms: Date.now() - reqStart,
          q: qPreview,
          err: classifyApiError(200),
        });
        if (cache && q.length <= LIBRARY_API_LIMITS.maxQueryLength) {
          const putP = cache.put(cacheKey, blood.response.clone());
          if (ctx?.waitUntil) ctx.waitUntil(putP);
        }
        return request.method === "HEAD"
          ? new Response(null, { status: blood.response.status, headers: blood.response.headers })
          : blood.response;
      }
      containerWarming = blood.warming;
    }

    const exec = await executePublicLibraryQuery(env, {
      query: q,
      packs,
      category,
      limit,
      includeSourceFiles: format === "leaf",
      cacheOrigin: url.origin,
      waitUntil,
      skipBloodFallback: true,
    });

    // If edge WASM rejected a container-only query with 422 solely because the container was
    // mid-rollout (`warming`), wait briefly for the 70ms Rust server to finish booting and serve 200.
    if (exec.status === 422 && containerWarming && containerQs) {
      const waited = await tryBloodQlContainer(env, containerQs, queryCacheControl, rl.limit, {
        waitReady: true,
      });
      if (waited.ok) {
        emitLibraryTelemetry({
          ev: "lib_api",
          route: "query",
          method: request.method,
          status: 200,
          cache: "miss",
          src,
          origin: originHost,
          format,
          mode: "blood",
          target: q.split(/\s+/)[0]?.toLowerCase() ?? "",
          strongs: hasStrongs,
          grouped: hasGroupBy,
          inline: false,
          packCount: packs?.length ?? 0,
          r2Reads: 0,
          total: 0,
          ms: Date.now() - reqStart,
          q: qPreview,
          err: classifyApiError(200),
        });
        if (cache && q.length <= LIBRARY_API_LIMITS.maxQueryLength) {
          const putP = cache.put(cacheKey, waited.response.clone());
          if (ctx?.waitUntil) ctx.waitUntil(putP);
        }
        return request.method === "HEAD"
          ? new Response(null, { status: waited.response.status, headers: waited.response.headers })
          : waited.response;
      }
    }

    const resp = buildExecutionResponse(
      exec,
      format,
      queryCacheControl,
      { "X-RateLimit-Limit": String(rl.limit) },
    );
    emitLibraryTelemetry({
      ev: "lib_api",
      route: "query",
      method: request.method,
      status: resp.status,
      cache: "miss",
      src,
      origin: originHost,
      format,
      mode: exec.meta?.mode ?? "none",
      target: exec.result?.target ?? "",
      strongs: hasStrongs,
      grouped: Boolean(exec.result?.groupBy ?? hasGroupBy),
      inline: false,
      packCount: packs?.length ?? 0,
      r2Reads: exec.meta?.r2Reads ?? 0,
      total: exec.result?.totalBeforeLimit ?? 0,
      ms: Date.now() - reqStart,
      q: qPreview,
      err: classifyApiError(resp.status, exec.error),
    });

    if (cache && q.length <= LIBRARY_API_LIMITS.maxQueryLength && resp.status === 200) {
      const putP = cache.put(cacheKey, resp.clone());
      if (ctx?.waitUntil) ctx.waitUntil(putP);
    }
    return request.method === "HEAD" ? new Response(null, { status: resp.status, headers: resp.headers }) : resp;
  }

  return jsonResponse({ ok: false, error: "Not Found" }, 404);
}
