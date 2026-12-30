/**
 * Public Original-Language Lexicon & Word-Level Strong's Interlinear engine
 * (`/v1/library/lexicon`, `/v1/library/lexicon/:code`, `/v1/library/interlinear/:ref`).
 *
 * Backed by compact gzipped shards in `LIBRARY_BUCKET`:
 *   - `lexicon/strongs.json.gz`       (13,282 Hebrew & Greek entries + occurrence counts & sample refs)
 *   - `interlinear/<BOOK>.json.gz`    (66 per-book CC0 BSB + KJV + word-level Strong's alignment shards)
 *
 * Delegates all Scripture ref parsing & expansion strictly to single-source Rust WASM (`parseRefWasm`, `expandRefWasm`).
 */

import { LIBRARY_API_LIMITS } from "../scripts/library-contract.mjs";
import { expandRefWasm, parseRefWasm } from "./wasm";
import { readCachedGzipR2Text, type LibraryR2BucketLike, type ShardReadOptions } from "./library-api";

type RawLexiconTuple = readonly [
  code: string,
  lemma: string,
  translit: string,
  gloss: string,
  definition: string,
  derivation: string,
  occurrences: number,
  sampleRefs: readonly string[],
];

interface RawLexiconPayload {
  readonly version: number;
  readonly source: string;
  readonly count: number;
  readonly entries: readonly RawLexiconTuple[];
}

interface RawInterlinearBook {
  readonly version: number;
  readonly book: string;
  readonly source: string;
  readonly verseCount: number;
  readonly verses: Record<
    string,
    {
      readonly bsb: string;
      readonly kjv: string;
      readonly tokens: readonly (readonly [string, string])[];
    }
  >;
}

export interface LexiconEntry {
  readonly code: string;
  readonly language: "greek" | "hebrew";
  readonly lemma: string;
  readonly transliteration: string;
  readonly gloss: string;
  readonly definition: string;
  readonly derivation: string;
  readonly occurrences: number;
  readonly sampleRefs: readonly string[];
  readonly leafRule: string;
}

export interface InterlinearToken {
  readonly phrase: string;
  readonly strongs: string;
  readonly language: "greek" | "hebrew";
  readonly lemma: string | null;
  readonly transliteration: string | null;
  readonly gloss: string | null;
}

export interface InterlinearVerse {
  readonly ref: string;
  readonly bsb: string;
  readonly kjv: string;
  readonly tokens: readonly InterlinearToken[];
}

interface CachedLexicon {
  readonly source: string;
  readonly entries: readonly RawLexiconTuple[];
  readonly byCode: ReadonlyMap<string, RawLexiconTuple>;
  readonly expiresAt: number;
}

let cachedLexicon: CachedLexicon | null = null;
const cachedBooks = new Map<string, { data: RawInterlinearBook; expiresAt: number }>();

export function resetLibraryLangCachesForTest(): void {
  cachedLexicon = null;
  cachedBooks.clear();
}

async function readGzipJson<T>(
  bucket: LibraryR2BucketLike | undefined,
  key: string,
  opts: ShardReadOptions = {},
): Promise<T | null> {
  const res = await readCachedGzipR2Text(bucket, key, { ...opts, skipL1: true });
  if (!res.text) return null;
  return JSON.parse(res.text) as T;
}

async function loadLexicon(
  bucket: LibraryR2BucketLike | undefined,
  opts: ShardReadOptions = {},
): Promise<CachedLexicon | null> {
  const now = Date.now();
  if (cachedLexicon && cachedLexicon.expiresAt > now) return cachedLexicon;
  const payload = await readGzipJson<RawLexiconPayload>(bucket, "lexicon/strongs.json.gz", opts);
  if (!payload || !Array.isArray(payload.entries)) return null;
  const byCode = new Map<string, RawLexiconTuple>();
  for (const row of payload.entries) {
    byCode.set(row[0], row);
  }
  cachedLexicon = {
    source: payload.source,
    entries: payload.entries,
    byCode,
    expiresAt: now + 5 * 60_000,
  };
  return cachedLexicon;
}

async function loadInterlinearBook(
  bucket: LibraryR2BucketLike | undefined,
  book: string,
  opts: ShardReadOptions = {},
): Promise<RawInterlinearBook | null> {
  const now = Date.now();
  const hit = cachedBooks.get(book);
  if (hit && hit.expiresAt > now) return hit.data;
  const data = await readGzipJson<RawInterlinearBook>(bucket, `interlinear/${book}.json.gz`, opts);
  if (!data) return null;
  if (cachedBooks.size >= 8) {
    const oldestKey = cachedBooks.keys().next().value;
    if (oldestKey) cachedBooks.delete(oldestKey);
  }
  cachedBooks.set(book, { data, expiresAt: now + 5 * 60_000 });
  return data;
}

export function normalizeStrongsCode(raw: string): string | null {
  const s = raw.trim().toUpperCase();
  const m = s.match(/^([GH])0*(\d{1,5})$/);
  if (!m) return null;
  return `${m[1]}${m[2]}`;
}

function tupleToEntry(row: RawLexiconTuple): LexiconEntry {
  const [code, lemma, translit, gloss, definition, derivation, occurrences, sampleRefs] = row;
  const cleanTitle = (gloss.split(",")[0] || translit || code).replace(/"/g, "'").trim();
  return {
    code,
    language: code.startsWith("G") ? "greek" : "hebrew",
    lemma,
    transliteration: translit,
    gloss,
    definition,
    derivation,
    occurrences,
    sampleRefs,
    leafRule: `rule "${cleanTitle} (${code})" [by source:strongs]\n  where strongs = ${code}\n  mark gold #${(translit || code).toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
  };
}

export async function executeLexiconLookup(
  bucket: LibraryR2BucketLike | undefined,
  params: {
    readonly code?: string | null;
    readonly q?: string | null;
    readonly lang?: string | null;
    readonly limit?: number;
    readonly assets?: ShardReadOptions["assets"];
    readonly cacheOrigin?: string;
    readonly waitUntil?: (p: Promise<unknown>) => void;
  },
): Promise<{
  readonly status: number;
  readonly body: Record<string, unknown>;
}> {
  if (!bucket && !params.assets) {
    return { status: 503, body: { ok: false, error: "Lexicon storage is not configured on this server." } };
  }
  const lex = await loadLexicon(bucket, {
    assets: params.assets,
    cacheOrigin: params.cacheOrigin,
    waitUntil: params.waitUntil,
  });
  if (!lex) {
    return { status: 503, body: { ok: false, error: "Strong's lexicon shard is currently unavailable." } };
  }

  // 1. Direct Strong's code lookup (`G5485`, `H2617`, `g0026`)
  if (params.code && params.code.trim()) {
    const normalized = normalizeStrongsCode(params.code);
    if (!normalized) {
      return {
        status: 400,
        body: { ok: false, error: `Invalid Strong's code '${params.code}'. Expected Greek G1..G5624 or Hebrew H1..H8674.` },
      };
    }
    const row = lex.byCode.get(normalized);
    if (!row) {
      return {
        status: 404,
        body: { ok: false, error: `Strong's entry '${normalized}' not found.` },
      };
    }
    return {
      status: 200,
      body: {
        ok: true,
        source: lex.source,
        entry: tupleToEntry(row),
      },
    };
  }

  // 2. Search across all 13,282 entries (`?q=grace&lang=greek|hebrew&limit=25`)
  const qRaw = (params.q ?? "").trim().slice(0, 120);
  const lang = (params.lang ?? "").trim().toLowerCase();
  const limit = Math.min(
    LIBRARY_API_LIMITS.maxLexiconLimit,
    Math.max(1, Math.trunc(params.limit ?? LIBRARY_API_LIMITS.defaultLexiconLimit)),
  );

  if (!qRaw) {
    const top = lex.entries
      .filter((r) => (lang === "greek" ? r[0].startsWith("G") : lang === "hebrew" ? r[0].startsWith("H") : true))
      .slice(0, limit)
      .map(tupleToEntry);
    return {
      status: 200,
      body: {
        ok: true,
        source: lex.source,
        totalEntries: lex.entries.length,
        count: top.length,
        entries: top,
      },
    };
  }

  const directCode = normalizeStrongsCode(qRaw);
  if (directCode) {
    const exact = lex.byCode.get(directCode);
    const items = exact ? [tupleToEntry(exact)] : [];
    return {
      status: 200,
      body: {
        ok: true,
        source: lex.source,
        query: qRaw,
        count: items.length,
        entries: items,
      },
    };
  }

  const qLower = qRaw.toLowerCase();
  const scored: { score: number; row: RawLexiconTuple }[] = [];
  for (const row of lex.entries) {
    if (lang === "greek" && !row[0].startsWith("G")) continue;
    if (lang === "hebrew" && !row[0].startsWith("H")) continue;
    const lemma = row[1].toLowerCase();
    const translit = row[2].toLowerCase();
    const gloss = row[3].toLowerCase();
    const def = row[4].toLowerCase();
    let score = 0;
    if (translit === qLower || lemma === qLower) score = 100;
    else if (gloss === qLower || gloss.startsWith(`${qLower},`) || gloss.includes(`, ${qLower}`)) score = 80;
    else if (translit.startsWith(qLower) || gloss.startsWith(qLower)) score = 60;
    else if (gloss.includes(qLower) || translit.includes(qLower) || lemma.includes(qLower)) score = 40;
    else if (def.includes(qLower)) score = 15;
    if (score > 0) {
      scored.push({ score: score + Math.min(10, Math.log10(row[6] + 1) * 3), row });
    }
  }
  scored.sort((a, b) => b.score - a.score || b.row[6] - a.row[6]);
  const results = scored.slice(0, limit).map((s) => tupleToEntry(s.row));

  return {
    status: 200,
    body: {
      ok: true,
      source: lex.source,
      query: qRaw,
      totalMatches: scored.length,
      count: results.length,
      entries: results,
    },
  };
}

export async function executeInterlinearPassage(
  bucket: LibraryR2BucketLike | undefined,
  rawRef: string,
  opts: ShardReadOptions = {},
): Promise<{
  readonly status: number;
  readonly canonicalRef?: string;
  readonly body: Record<string, unknown>;
}> {
  if (!bucket && !opts.assets) {
    return { status: 503, body: { ok: false, error: "Interlinear storage is not configured on this server." } };
  }
  const trimmed = rawRef.trim();
  if (!trimmed || trimmed.length > 80) {
    return { status: 400, body: { ok: false, error: "Missing or invalid Scripture reference (e.g. ROM.8.28 or 'Romans 8:28-30')." } };
  }

  const parsed = parseRefWasm(trimmed);
  if (!parsed || !parsed.canonical || !parsed.book) {
    return {
      status: 400,
      body: { ok: false, error: `Unrecognized Scripture reference '${trimmed}'. Try e.g. ROM.8.28, PSA.23, or 'John 1:1-5'.` },
    };
  }

  const expanded = expandRefWasm(parsed.canonical);
  if (expanded.length === 0) {
    return { status: 404, body: { ok: false, error: `No verses found for '${parsed.canonical}'.` } };
  }
  if (expanded.length > LIBRARY_API_LIMITS.maxInterlinearVerses) {
    return {
      status: 422,
      body: {
        ok: false,
        error: `Interlinear lookup is capped at ${LIBRARY_API_LIMITS.maxInterlinearVerses} verses (1 chapter) per request; '${parsed.canonical}' expands to ${expanded.length} verses.`,
        hint: `Request a single chapter or verse range, e.g. '${parsed.book}.1' or '${parsed.book}.1.1-10'.`,
      },
    };
  }

  const [bookData, lex] = await Promise.all([
    loadInterlinearBook(bucket, parsed.book, opts),
    loadLexicon(bucket, opts),
  ]);
  if (!bookData) {
    return {
      status: 404,
      body: {
        ok: false,
        error: `Word-level BSB Strong's interlinear is not available for book '${parsed.book}' (66-book Protestant canon supported).`,
      },
    };
  }

  const verses: InterlinearVerse[] = [];
  const uniqueStrongs = new Set<string>();

  for (const vRef of expanded) {
    const vData = bookData.verses[vRef];
    if (!vData) continue;
    const tokens: InterlinearToken[] = vData.tokens.map(([phrase, code]) => {
      uniqueStrongs.add(code);
      const entry = lex?.byCode.get(code);
      return {
        phrase,
        strongs: code,
        language: code.startsWith("G") ? "greek" : "hebrew",
        lemma: entry ? entry[1] : null,
        transliteration: entry ? entry[2] : null,
        gloss: entry ? entry[3] : null,
      };
    });
    verses.push({
      ref: vRef,
      bsb: vData.bsb,
      kjv: vData.kjv,
      tokens,
    });
  }

  return {
    status: 200,
    canonicalRef: parsed.canonical,
    body: {
      ok: true,
      ref: parsed.canonical,
      book: parsed.book,
      source: bookData.source,
      verseCount: verses.length,
      uniqueStrongsCount: uniqueStrongs.size,
      verses,
    },
  };
}
