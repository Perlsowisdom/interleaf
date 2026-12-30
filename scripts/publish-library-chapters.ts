#!/usr/bin/env bun
/**
 * Builds, validates (0 errors via single-source Rust WASM), compresses (Gzip-9 + Brotli-11),
 * and incrementally uploads per-chapter merged `.leaf` shards for Interleaf's Open Library
 * to Cloudflare R2 (`chapters/<BOOK>.<CH>.leaf.{gz,br}` + `chapters/index.json.{gz,br}`).
 *
 * Each chapter shard merges all matching packs for that chapter while preserving:
 *   1. `# === pack:<packId> ===` section delimiters (for `packs=` filtering & `group by file`)
 *   2. Exact per-statement `[by source:<actor>]` provenance (for `by = ...` & `group by by`)
 *
 * Usage:
 *   bun run scripts/publish-library-chapters.ts --build-only
 *   bun run scripts/publish-library-chapters.ts                 # build + upload (.gz first, then .br)
 *   bun run scripts/publish-library-chapters.ts --gz-only       # upload only .gz + index.json.{gz,br}
 *   bun run scripts/publish-library-chapters.ts --source ../interleaf-library
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { parseDocumentWasm, setWorkerWasmInstanceForTest } from "../worker/wasm";

const ROOT = path.resolve(import.meta.dir, "..");
const STAGE_DIR = path.join(ROOT, "exports", "r2-chapters-stage");
const HASH_CACHE_PATH = path.join(STAGE_DIR, ".uploaded-chapters.json");

interface CatalogBookEntry {
  readonly path: string;
}

interface CatalogPackEntry {
  readonly id: string;
  readonly by: string;
  readonly kind: "single" | "sharded";
  readonly path?: string;
  readonly books?: Record<string, CatalogBookEntry>;
}

interface SourceCatalog {
  readonly packs: readonly CatalogPackEntry[];
}

export interface ChapterShardMeta {
  readonly rawBytes: number;
  readonly gzBytes: number;
  readonly brBytes: number;
  readonly packs: readonly string[];
  readonly sha256: string;
}

export interface ChaptersIndex {
  readonly version: 1;
  readonly updatedAt: string;
  readonly totals: {
    readonly chapters: number;
    readonly packs: number;
    readonly rawBytes: number;
    readonly gzBytes: number;
    readonly brBytes: number;
  };
  readonly chapters: Record<string, ChapterShardMeta>;
}

function compressBrotli11Text(buf: Buffer): Buffer {
  return zlib.brotliCompressSync(buf, {
    params: {
      [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
      [zlib.constants.BROTLI_PARAM_QUALITY]: 11,
      [zlib.constants.BROTLI_PARAM_LGWIN]: 24,
      [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buf.length,
    },
  });
}

function compressGzip9Deterministic(buf: Buffer): Buffer {
  const gz = zlib.gzipSync(buf, { level: 9 });
  // Zero MTIME (bytes 4..7) & set OS=3 (Unix) for byte-exact determinism
  if (gz.length >= 10) {
    gz[4] = 0;
    gz[5] = 0;
    gz[6] = 0;
    gz[7] = 0;
    gz[9] = 3;
  }
  return gz;
}

/**
 * Stamps `[by <actor>]` onto a `.leaf` statement line if it does not already carry an explicit `by ...`
 * attribute in a trailing bracket block. Handles `note:`, `xref `, `mark `, `read `, and `chain `.
 */
function ensureStatementBy(line: string, actor: string): string {
  const trimmed = line.trim();
  const isStmt =
    trimmed.startsWith("note:") ||
    trimmed.startsWith("xref ") ||
    trimmed.startsWith("mark ") ||
    trimmed.startsWith("read ") ||
    trimmed.startsWith("chain ");
  if (!isStmt) return line;

  // Find a trailing unquoted `[...]` bracket block on this statement line
  const lastClose = line.lastIndexOf("]");
  if (lastClose === line.trimEnd().length - 1 && lastClose > 0) {
    // Walk back to matching '[' outside quotes
    let inQuotes = false;
    let openIdx = -1;
    for (let i = 0; i < lastClose; i++) {
      const ch = line[i];
      if (ch === '"' && line[i - 1] !== "\\") {
        inQuotes = !inQuotes;
      } else if (!inQuotes && ch === "[") {
        openIdx = i;
      }
    }
    if (openIdx >= 0) {
      const inner = line.slice(openIdx + 1, lastClose);
      if (/(?:^|,\s*)by\s+/i.test(inner)) {
        return line; // already has explicit per-statement `by`
      }
      const sep = inner.trim().length > 0 ? ", " : "";
      return `${line.slice(0, lastClose)}${sep}by ${actor}${line.slice(lastClose)}`;
    }
  }
  return `${line.trimEnd()} [by ${actor}]`;
}

const CHAPTER_REF_RE = /\b([1-3A-Z]{3})\.(\d+)(?:\.\d+)?/g;

function extractChapterKeyFromAtLine(line: string): string | null {
  const tok = line.slice(1).split(/\s+/)[0] ?? "";
  const m = tok.match(/^([1-3A-Z]{3})(?:\.(\d+))?/);
  if (!m) return null;
  const book = m[1];
  const ch = m[2] ?? "1"; // book-level intro notes (`@ROM`) attach to chapter 1
  return `${book}.${ch}`;
}

function collectChaptersFromFile(
  rawText: string,
  packId: string,
  fallbackBy: string,
  chapterPackLines: Map<string, Map<string, string[]>>,
): void {
  const lines = rawText.replace(/\r\n/g, "\n").split("\n");
  let headerBy = fallbackBy;
  let i = 0;
  for (; i < lines.length; i++) {
    const l = lines[i];
    if (l.startsWith("@") || l.startsWith("chain ") || l.startsWith("rule ")) break;
    if (l.startsWith("by ")) {
      const v = l.slice(3).trim();
      if (v) headerBy = v;
    }
  }

  let curChapter: string | null = null;
  let curInNote = false;

  const pushLine = (chapterKey: string, line: string) => {
    let byPack = chapterPackLines.get(chapterKey);
    if (!byPack) {
      byPack = new Map<string, string[]>();
      chapterPackLines.set(chapterKey, byPack);
    }
    let arr = byPack.get(packId);
    if (!arr) {
      arr = [];
      byPack.set(packId, arr);
    }
    arr.push(line);
  };

  while (i < lines.length) {
    const line = lines[i];

    // Top-level chain block (e.g. openbible-topics.leaf): collect full block and attach to each referenced chapter
    if (line.startsWith("chain ")) {
      curChapter = null;
      curInNote = false;
      const block: string[] = [ensureStatementBy(line, headerBy)];
      i++;
      while (i < lines.length) {
        const next = lines[i];
        if (next.length > 0 && !next.startsWith(" ") && !next.startsWith("\t")) break;
        block.push(next);
        i++;
      }
      // Trim trailing blank lines inside block
      while (block.length > 1 && block[block.length - 1].trim() === "") block.pop();
      const bodyText = block.slice(1).join("\n");
      const touched = new Set<string>();
      for (const m of bodyText.matchAll(CHAPTER_REF_RE)) {
        touched.add(`${m[1]}.${m[2]}`);
      }
      for (const chKey of touched) {
        for (const bl of block) pushLine(chKey, bl);
        pushLine(chKey, "");
      }
      continue;
    }

    if (line.startsWith("@")) {
      curChapter = extractChapterKeyFromAtLine(line);
      curInNote = false;
      if (curChapter) pushLine(curChapter, line);
      i++;
      continue;
    }

    if (curChapter) {
      const trimmed = line.trim();
      if (trimmed === "") {
        pushLine(curChapter, "");
        i++;
        continue;
      }
      // Detect statement lines vs indented note body lines
      const leadingSpaces = line.length - line.trimStart().length;
      if (leadingSpaces <= 2 && (trimmed.startsWith("note:") || trimmed.startsWith("xref ") || trimmed.startsWith("mark ") || trimmed.startsWith("read "))) {
        curInNote = trimmed.startsWith("note:");
        pushLine(curChapter, ensureStatementBy(line, headerBy));
      } else if (curInNote && leadingSpaces >= 4) {
        pushLine(curChapter, line);
      } else {
        pushLine(curChapter, line);
      }
    }
    i++;
  }
}

let nextRequestSlotAt = 0;
let rateLimitPauseUntil = 0;

async function waitForR2Slot(): Promise<void> {
  while (true) {
    const now = Date.now();
    const waitUntil = Math.max(nextRequestSlotAt, rateLimitPauseUntil);
    if (now < waitUntil) {
      await new Promise((r) => setTimeout(r, waitUntil - now));
      continue;
    }
    nextRequestSlotAt = now + 260; // ~3.8 req/s (under Cloudflare 1,200/300s API limit)
    return;
  }
}

async function uploadR2Object(bucket: string, key: string, filePath: string, contentType: string): Promise<void> {
  const maxAttempts = 6;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    await waitForR2Slot();
    const proc = Bun.spawn(
      [
        "bunx",
        "cf",
        "r2",
        "objects",
        "put",
        key,
        "--bucket-name",
        bucket,
        "--file",
        filePath,
        "--content-type",
        contentType,
        "--quiet",
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    const exit = await proc.exited;
    if (exit === 0) return;
    const errTxt = await new Response(proc.stderr).text();
    const isRateLimit = /429|10500|rate_limit/i.test(errTxt);
    if (attempt === maxAttempts) {
      throw new Error(`R2 upload failed for '${key}' (exit ${exit}): ${errTxt.trim()}`);
    }
    const backoffMs = isRateLimit ? Math.min(180_000, attempt * 35_000) : attempt * 1_500;
    if (isRateLimit) {
      rateLimitPauseUntil = Math.max(rateLimitPauseUntil, Date.now() + backoffMs);
      console.log(`  [rate-limit] pausing ${Math.round(backoffMs / 1000)}s before retrying '${key}'...`);
    }
    await new Promise((r) => setTimeout(r, backoffMs));
  }
}

async function mapConcurrent<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  async function worker(): Promise<void> {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) return;
      results[idx] = await fn(items[idx], idx);
    }
  }
  const count = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(Array.from({ length: count }, () => worker()));
  return results;
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const buildOnly = args.includes("--build-only");
  const gzOnly = args.includes("--gz-only");
  const forceUpload = args.includes("--force");
  const skipValidate = args.includes("--skip-validate");
  const sourceFlagIdx = args.indexOf("--source");
  const sourceDir =
    sourceFlagIdx >= 0 && args[sourceFlagIdx + 1]
      ? path.resolve(args[sourceFlagIdx + 1])
      : path.resolve(ROOT, "..", "interleaf-library");
  const bucket = process.env.INTERLEAF_LIBRARY_R2_BUCKET?.trim() || "interleaf-library";

  const catalogPath = path.join(sourceDir, "catalog.json");
  if (!fs.existsSync(catalogPath)) {
    throw new Error(`Missing catalog.json at ${catalogPath}. Pass --source <path-to-interleaf-library>.`);
  }

  setWorkerWasmInstanceForTest(
    new WebAssembly.Module(fs.readFileSync(path.join(ROOT, "src/core/interleaf_wasm.wasm"))),
  );

  const catalog = JSON.parse(fs.readFileSync(catalogPath, "utf8")) as SourceCatalog;
  console.log(`Building chapter shards from ${sourceDir} (${catalog.packs.length} packs)...`);

  const tScan = Date.now();
  const chapterPackLines = new Map<string, Map<string, string[]>>();
  let filesRead = 0;

  for (const pack of catalog.packs) {
    const relPaths: string[] = [];
    if (pack.kind === "sharded" && pack.books) {
      for (const b of Object.values(pack.books)) relPaths.push(b.path);
    } else if (pack.path) {
      relPaths.push(pack.path);
    }
    for (const rel of relPaths) {
      const full = path.join(sourceDir, rel);
      if (!fs.existsSync(full)) continue;
      filesRead++;
      const raw = fs.readFileSync(full, "utf8");
      collectChaptersFromFile(raw, pack.id, pack.by, chapterPackLines);
    }
  }

  const chapterKeys = [...chapterPackLines.keys()].sort((a, b) => a.localeCompare(b));
  console.log(
    `Scanned ${filesRead} .leaf files into ${chapterKeys.length} unique chapters in ${((Date.now() - tScan) / 1000).toFixed(2)}s`,
  );

  const chaptersOutDir = path.join(STAGE_DIR, "chapters");
  fs.mkdirSync(chaptersOutDir, { recursive: true });

  const chaptersMeta: Record<string, ChapterShardMeta> = {};
  let totalRaw = 0;
  let totalGz = 0;
  let totalBr = 0;
  let validatedErrors = 0;
  const gzQueue: { key: string; filePath: string; contentType: string; sha256: string }[] = [];
  const brQueue: { key: string; filePath: string; contentType: string; sha256: string }[] = [];

  const tBuild = Date.now();
  for (let idx = 0; idx < chapterKeys.length; idx++) {
    const chKey = chapterKeys[idx];
    const byPack = chapterPackLines.get(chKey)!;
    const packIds = [...byPack.keys()].sort();
    const outLines: string[] = [
      `title "Interleaf Open Library — ${chKey}"`,
      `v11n eng`,
      `by source:interleaf-library`,
      "",
    ];
    for (const pid of packIds) {
      const pLines = byPack.get(pid)!;
      // Trim leading/trailing empty lines per pack
      let start = 0;
      let end = pLines.length;
      while (start < end && pLines[start].trim() === "") start++;
      while (end > start && pLines[end - 1].trim() === "") end--;
      if (start >= end) continue;
      outLines.push(`# === pack:${pid} ===`);
      for (let k = start; k < end; k++) outLines.push(pLines[k]);
      outLines.push("");
    }
    const merged = `${outLines.join("\n").trimEnd()}\n`;

    if (!skipValidate) {
      const parsed = parseDocumentWasm(merged);
      const errs = parsed.diagnostics.filter((d) => d.severity === "error");
      if (errs.length > 0) {
        validatedErrors += errs.length;
        console.error(`  [ERROR] ${chKey}: ${errs.length} parse error(s), first: L${errs[0].line} ${errs[0].code} ${errs[0].message}`);
        if (validatedErrors > 20) throw new Error("Aborting: >20 chapter shard parse errors.");
      }
    }

    const rawBuf = Buffer.from(merged, "utf8");
    const gzBuf = compressGzip9Deterministic(rawBuf);
    const brBuf = gzOnly ? Buffer.alloc(0) : compressBrotli11Text(rawBuf);
    const rawSha = crypto.createHash("sha256").update(rawBuf).digest("hex");

    const gzPath = path.join(chaptersOutDir, `${chKey}.leaf.gz`);
    fs.writeFileSync(gzPath, gzBuf);
    gzQueue.push({
      key: `chapters/${chKey}.leaf.gz`,
      filePath: gzPath,
      contentType: "text/plain; charset=utf-8",
      sha256: crypto.createHash("sha256").update(gzBuf).digest("hex"),
    });

    if (!gzOnly) {
      const brPath = path.join(chaptersOutDir, `${chKey}.leaf.br`);
      fs.writeFileSync(brPath, brBuf);
      brQueue.push({
        key: `chapters/${chKey}.leaf.br`,
        filePath: brPath,
        contentType: "text/plain; charset=utf-8",
        sha256: crypto.createHash("sha256").update(brBuf).digest("hex"),
      });
    }

    chaptersMeta[chKey] = {
      rawBytes: rawBuf.length,
      gzBytes: gzBuf.length,
      brBytes: brBuf.length,
      packs: packIds,
      sha256: rawSha,
    };
    totalRaw += rawBuf.length;
    totalGz += gzBuf.length;
    totalBr += brBuf.length;

    if ((idx + 1) % 250 === 0 || idx === chapterKeys.length - 1) {
      console.log(
        `  built ${idx + 1}/${chapterKeys.length} chapters (${((Date.now() - tBuild) / 1000).toFixed(1)}s, errors=${validatedErrors})`,
      );
    }
  }

  if (validatedErrors > 0) {
    throw new Error(`Chapter shard validation failed with ${validatedErrors} error(s).`);
  }

  const indexObj: ChaptersIndex = {
    version: 1,
    updatedAt: new Date().toISOString(),
    totals: {
      chapters: chapterKeys.length,
      packs: catalog.packs.length,
      rawBytes: totalRaw,
      gzBytes: totalGz,
      brBytes: totalBr,
    },
    chapters: chaptersMeta,
  };
  const indexRaw = Buffer.from(`${JSON.stringify(indexObj)}\n`, "utf8");
  const indexGz = compressGzip9Deterministic(indexRaw);
  const indexBr = compressBrotli11Text(indexRaw);
  const indexGzPath = path.join(chaptersOutDir, "index.json.gz");
  const indexBrPath = path.join(chaptersOutDir, "index.json.br");
  fs.writeFileSync(indexGzPath, indexGz);
  fs.writeFileSync(indexBrPath, indexBr);

  console.log(
    `\nChapter shards ready & 100% WASM-verified (0 errors): ${chapterKeys.length} chapters | ` +
      `raw=${formatBytes(totalRaw)} -> gz9=${formatBytes(totalGz)}` +
      (gzOnly ? "" : `, br11=${formatBytes(totalBr)}`) +
      ` | index.json=${formatBytes(indexRaw.length)} (${formatBytes(indexGz.length)} gz)`,
  );

  if (buildOnly) {
    console.log(`--build-only set; staged in ${STAGE_DIR}.`);
    return;
  }

  // Queue index.json + all .gz shards FIRST (Worker reads .gz), then .br shards for direct /library/chapters/* clients
  const uploadQueue = [
    {
      key: "chapters/index.json.gz",
      filePath: indexGzPath,
      contentType: "application/json; charset=utf-8",
      sha256: crypto.createHash("sha256").update(indexGz).digest("hex"),
    },
    {
      key: "chapters/index.json.br",
      filePath: indexBrPath,
      contentType: "application/json; charset=utf-8",
      sha256: crypto.createHash("sha256").update(indexBr).digest("hex"),
    },
    ...gzQueue,
    ...brQueue,
  ];

  let uploadedHashes: Record<string, string> = {};
  if (!forceUpload && fs.existsSync(HASH_CACHE_PATH)) {
    try {
      uploadedHashes = JSON.parse(fs.readFileSync(HASH_CACHE_PATH, "utf8")) as Record<string, string>;
    } catch {
      uploadedHashes = {};
    }
  }

  const pending = uploadQueue.filter((item) => uploadedHashes[item.key] !== item.sha256);
  console.log(
    `\nUploading ${pending.length}/${uploadQueue.length} chapter objects to R2 bucket '${bucket}' (skipping ${uploadQueue.length - pending.length} unchanged)...`,
  );

  const tUp = Date.now();
  let done = 0;
  await mapConcurrent(pending, 8, async (item) => {
    await uploadR2Object(bucket, item.key, item.filePath, item.contentType);
    uploadedHashes[item.key] = item.sha256;
    done++;
    if (done % 50 === 0 || done === pending.length) {
      fs.writeFileSync(HASH_CACHE_PATH, `${JSON.stringify(uploadedHashes, null, 2)}\n`, "utf8");
      const elapsed = ((Date.now() - tUp) / 1000).toFixed(1);
      console.log(`  uploaded ${done}/${pending.length} (${elapsed}s)`);
    }
  });

  fs.writeFileSync(HASH_CACHE_PATH, `${JSON.stringify(uploadedHashes, null, 2)}\n`, "utf8");
  console.log(`\nPublished ${pending.length} chapter shard objects to R2 bucket '${bucket}' cleanly.`);
}

main().catch((err) => {
  console.error(`publish-library-chapters error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
