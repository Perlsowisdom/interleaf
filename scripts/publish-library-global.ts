#!/usr/bin/env bun
/**
 * Builds, validates (0 errors via single-source Rust WASM), compresses (Gzip-9), and
 * uploads compact global QL indexes + original-language lexicon & interlinear shards to R2:
 *
 *   1. `global/chains.leaf.gz`        — all 8,526 chains across all 49 packs (~245 KB gz)
 *   2. `global/xrefs-typed.leaf.gz`   — all typed non-TSK cross-references across all 49 packs (~35 KB gz)
 *   3. `lexicon/strongs.json.gz`      — all 13,282 Greek & Hebrew Strong's entries + occurrence counts & samples (~650 KB gz)
 *   4. `interlinear/<BOOK>.json.gz`   — 66 per-book word-level BSB/KJV + Strong's alignment shards (~2.3 MB total gz)
 *
 * Usage:
 *   bun run scripts/publish-library-global.ts --build-only
 *   bun run scripts/publish-library-global.ts
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { parseDocumentWasm, setWorkerWasmInstanceForTest } from "../worker/wasm";

const ROOT = path.resolve(import.meta.dir, "..");
const STAGE_DIR = path.join(ROOT, "exports", "r2-global-stage");
const HASH_CACHE_PATH = path.join(STAGE_DIR, ".uploaded-global.json");

interface SourceCatalogPack {
  readonly id: string;
  readonly by: string;
  readonly kind: "single" | "sharded";
  readonly path?: string;
  readonly books?: Record<string, { readonly path: string }>;
}

interface SourceCatalog {
  readonly packs: readonly SourceCatalogPack[];
}

function compressGzip9Deterministic(buf: Buffer): Buffer {
  const gz = zlib.gzipSync(buf, { level: 9 });
  if (gz.length >= 10) {
    gz[4] = 0;
    gz[5] = 0;
    gz[6] = 0;
    gz[7] = 0;
    gz[9] = 3;
  }
  return gz;
}

function ensureStatementBy(line: string, actor: string): string {
  const lastClose = line.lastIndexOf("]");
  if (lastClose === line.trimEnd().length - 1 && lastClose > 0) {
    let inQuotes = false;
    let openIdx = -1;
    for (let i = 0; i < lastClose; i++) {
      const ch = line[i];
      if (ch === '"' && line[i - 1] !== "\\") inQuotes = !inQuotes;
      else if (!inQuotes && ch === "[") openIdx = i;
    }
    if (openIdx >= 0) {
      const inner = line.slice(openIdx + 1, lastClose);
      if (/(?:^|,\s*)by\s+/i.test(inner)) return line;
      const sep = inner.trim().length > 0 ? ", " : "";
      return `${line.slice(0, lastClose)}${sep}by ${actor}${line.slice(lastClose)}`;
    }
  }
  return `${line.trimEnd()} [by ${actor}]`;
}

let nextSlotAt = 0;
let pauseUntil = 0;

async function waitSlot(): Promise<void> {
  while (true) {
    const now = Date.now();
    const target = Math.max(nextSlotAt, pauseUntil);
    if (now < target) {
      await new Promise((r) => setTimeout(r, target - now));
      continue;
    }
    nextSlotAt = now + 260;
    return;
  }
}

async function uploadR2Object(bucket: string, key: string, filePath: string, contentType: string): Promise<void> {
  for (let attempt = 1; attempt <= 6; attempt++) {
    await waitSlot();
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
    const isRl = /429|10500|rate_limit/i.test(errTxt);
    if (attempt === 6) throw new Error(`R2 upload failed for '${key}': ${errTxt.trim()}`);
    const waitMs = isRl ? Math.min(180_000, attempt * 35_000) : attempt * 1_500;
    if (isRl) pauseUntil = Math.max(pauseUntil, Date.now() + waitMs);
    await new Promise((r) => setTimeout(r, waitMs));
  }
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const buildOnly = args.includes("--build-only");
  const forceUpload = args.includes("--force");
  const srcFlag = args.indexOf("--source");
  const libDir =
    srcFlag >= 0 && args[srcFlag + 1]
      ? path.resolve(args[srcFlag + 1])
      : path.resolve(ROOT, "..", "interleaf-library");
  const bucket = process.env.INTERLEAF_LIBRARY_R2_BUCKET?.trim() || "interleaf-library";

  setWorkerWasmInstanceForTest(
    new WebAssembly.Module(fs.readFileSync(path.join(ROOT, "src/core/interleaf_wasm.wasm"))),
  );

  const uploadQueue: { key: string; filePath: string; contentType: string; sha256: string }[] = [];

  const stageGz = (key: string, buf: Buffer, contentType: string) => {
    const gz = compressGzip9Deterministic(buf);
    const outPath = path.join(STAGE_DIR, key);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, gz);
    uploadQueue.push({
      key,
      filePath: outPath,
      contentType,
      sha256: crypto.createHash("sha256").update(gz).digest("hex"),
    });
    return gz.length;
  };

  // 1. Build global/chains.leaf.gz and global/xrefs-typed.leaf.gz from interleaf-library
  const catalog = JSON.parse(fs.readFileSync(path.join(libDir, "catalog.json"), "utf8")) as SourceCatalog;
  const chainsByPack = new Map<string, string[]>();
  const xrefsByPack = new Map<string, string[]>();

  for (const pack of catalog.packs) {
    const relPaths =
      pack.kind === "sharded" && pack.books
        ? Object.values(pack.books).map((b) => b.path)
        : pack.path
          ? [pack.path]
          : [];
    for (const rel of relPaths) {
      const full = path.join(libDir, rel);
      if (!fs.existsSync(full)) continue;
      const lines = fs.readFileSync(full, "utf8").replace(/\r\n/g, "\n").split("\n");
      let headerBy = pack.by;
      let i = 0;
      for (; i < lines.length; i++) {
        const l = lines[i];
        if (l.startsWith("@") || l.startsWith("chain ") || l.startsWith("rule ")) break;
        if (l.startsWith("by ")) headerBy = l.slice(3).trim() || headerBy;
      }

      let curAt = "";
      let emittedAtForPack = "";
      while (i < lines.length) {
        const l = lines[i];
        if (l.startsWith("chain ")) {
          const blk = [ensureStatementBy(l, headerBy)];
          i++;
          while (i < lines.length) {
            const next = lines[i];
            if (next.length > 0 && !next.startsWith(" ") && !next.startsWith("\t")) break;
            blk.push(next);
            i++;
          }
          while (blk.length > 1 && blk[blk.length - 1].trim() === "") blk.pop();
          let arr = chainsByPack.get(pack.id);
          if (!arr) {
            arr = [];
            chainsByPack.set(pack.id, arr);
          }
          arr.push(...blk, "");
          continue;
        }
        if (l.startsWith("@")) {
          curAt = l.trim();
          i++;
          continue;
        }
        if (pack.id !== "tsk" && curAt && l.trimStart().startsWith("xref ")) {
          let arr = xrefsByPack.get(pack.id);
          if (!arr) {
            arr = [];
            xrefsByPack.set(pack.id, arr);
          }
          if (curAt !== emittedAtForPack) {
            arr.push(curAt);
            emittedAtForPack = curAt;
          }
          arr.push(`  ${ensureStatementBy(l.trim(), headerBy)}`);
        }
        i++;
      }
    }
  }

  const buildGlobalLeaf = (title: string, byPack: Map<string, string[]>): string => {
    const out = [`title "${title}"`, "v11n eng", "by source:interleaf-library", ""];
    for (const pid of [...byPack.keys()].sort()) {
      const pLines = byPack.get(pid)!;
      if (pLines.length === 0) continue;
      out.push(`# === pack:${pid} ===`, ...pLines, "");
    }
    return `${out.join("\n").trimEnd()}\n`;
  };

  const chainsLeaf = buildGlobalLeaf("Interleaf Open Library — All Chains", chainsByPack);
  const xrefsLeaf = buildGlobalLeaf("Interleaf Open Library — All Typed Cross-References", xrefsByPack);

  const chainsParsed = parseDocumentWasm(chainsLeaf);
  const chainErrs = chainsParsed.diagnostics.filter((d) => d.severity === "error");
  if (chainErrs.length > 0) {
    throw new Error(`global/chains.leaf has ${chainErrs.length} parse error(s): ${chainErrs[0].message}`);
  }
  const xrefsParsed = parseDocumentWasm(xrefsLeaf);
  const xrefErrs = xrefsParsed.diagnostics.filter((d) => d.severity === "error");
  if (xrefErrs.length > 0) {
    throw new Error(`global/xrefs-typed.leaf has ${xrefErrs.length} parse error(s): ${xrefErrs[0].message}`);
  }

  const chainsGzLen = stageGz("global/chains.leaf.gz", Buffer.from(chainsLeaf, "utf8"), "text/plain; charset=utf-8");
  const xrefsGzLen = stageGz(
    "global/xrefs-typed.leaf.gz",
    Buffer.from(xrefsLeaf, "utf8"),
    "text/plain; charset=utf-8",
  );
  console.log(
    `Global QL shards verified (0 errors): chains=${chainsParsed.chains.length} (${formatBytes(chainsGzLen)} gz) | typed xrefs=${xrefsParsed.artifacts.length} (${formatBytes(xrefsGzLen)} gz)`,
  );

  // 2. Build lexicon/strongs.json.gz and 66 per-book interlinear/<BOOK>.json.gz shards
  const lexRaw = JSON.parse(fs.readFileSync(path.join(ROOT, "src/data/strongs-lexicon.json"), "utf8")) as {
    source: string;
    lexicon: [string, string, string, string, string, string][];
  };
  const alignRaw = JSON.parse(fs.readFileSync(path.join(ROOT, "src/data/strongs-align.json"), "utf8")) as {
    source: string;
    verses: Record<string, [string, string][]>;
  };
  const corpusRaw = JSON.parse(fs.readFileSync(path.join(ROOT, "src/data/corpus.json"), "utf8")) as {
    verses: [string, string, string, string[], string[]][];
  };

  // Build global/corpus-bsb-strongs.tsv.gz for single-source Rust WASM `wasm_load_corpus`
  // Column order matches `parse_corpus_tsv` in crates/interleaf-core/src/query.rs:
  //   ref \t bsb \t kjv \t strongs(comma-separated) \t entities(pipe-separated)
  const corpusTsv = corpusRaw.verses
    .map(
      ([ref, bsb, kjv, ents, strongs]) =>
        `${ref}\t${(bsb || "").replace(/[\t\r\n]+/g, " ")}\t${(kjv || "").replace(/[\t\r\n]+/g, " ")}\t${(strongs || []).join(",")}\t${(ents || []).join("|")}`,
    )
    .join("\n");
  const corpusTsvGzLen = stageGz(
    "global/corpus-bsb-strongs.tsv.gz",
    Buffer.from(`${corpusTsv}\n`, "utf8"),
    "text/tab-separated-values; charset=utf-8",
  );
  console.log(
    `Corpus TSV ready for WASM QL: ${corpusRaw.verses.length} verses (${formatBytes(corpusTsvGzLen)} gz)`,
  );

  // Build verse text map from corpus.json
  const verseTextByRef = new Map<string, { bsb: string; kjv: string }>();
  for (const row of corpusRaw.verses) {
    verseTextByRef.set(row[0], { bsb: row[1], kjv: row[2] });
  }

  // Count Strong's occurrences + collect up to 8 sample refs per code & bucket per-book interlinear
  const countsByCode = new Map<string, number>();
  const samplesByCode = new Map<string, string[]>();
  const interlinearByBook = new Map<
    string,
    Record<string, { bsb: string; kjv: string; tokens: [string, string][] }>
  >();

  for (const [ref, tokens] of Object.entries(alignRaw.verses)) {
    const book = ref.split(".")[0];
    let bookMap = interlinearByBook.get(book);
    if (!bookMap) {
      bookMap = {};
      interlinearByBook.set(book, bookMap);
    }
    const text = verseTextByRef.get(ref);
    bookMap[ref] = {
      bsb: text?.bsb ?? "",
      kjv: text?.kjv ?? "",
      tokens,
    };

    const seenInVerse = new Set<string>();
    for (const [, code] of tokens) {
      countsByCode.set(code, (countsByCode.get(code) ?? 0) + 1);
      if (!seenInVerse.has(code)) {
        seenInVerse.add(code);
        let arr = samplesByCode.get(code);
        if (!arr) {
          arr = [];
          samplesByCode.set(code, arr);
        }
        if (arr.length < 8) arr.push(ref);
      }
    }
  }

  const enrichedLexicon = {
    version: 1,
    source: lexRaw.source,
    count: lexRaw.lexicon.length,
    entries: lexRaw.lexicon.map(([code, lemma, translit, gloss, definition, derivation]) => [
      code,
      lemma,
      translit,
      gloss,
      definition,
      derivation,
      countsByCode.get(code) ?? 0,
      samplesByCode.get(code) ?? [],
    ]),
  };
  const lexGzLen = stageGz(
    "lexicon/strongs.json.gz",
    Buffer.from(JSON.stringify(enrichedLexicon), "utf8"),
    "application/json; charset=utf-8",
  );

  let interlinearTotalGz = 0;
  for (const [book, verses] of [...interlinearByBook.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const payload = {
      version: 1,
      book,
      source: alignRaw.source,
      verseCount: Object.keys(verses).length,
      verses,
    };
    interlinearTotalGz += stageGz(
      `interlinear/${book}.json.gz`,
      Buffer.from(JSON.stringify(payload), "utf8"),
      "application/json; charset=utf-8",
    );
  }

  console.log(
    `Original-language shards ready: lexicon=${lexRaw.lexicon.length} entries (${formatBytes(lexGzLen)} gz) | interlinear=${interlinearByBook.size} books (${formatBytes(interlinearTotalGz)} gz total)`,
  );

  if (buildOnly) {
    console.log(`--build-only set; staged ${uploadQueue.length} objects in ${STAGE_DIR}.`);
    return;
  }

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
    `Uploading ${pending.length}/${uploadQueue.length} global/lexicon/interlinear objects to R2 bucket '${bucket}'...`,
  );

  const tUp = Date.now();
  let done = 0;
  const concurrency = 6;
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, pending.length) }, async () => {
      while (true) {
        const idx = cursor++;
        if (idx >= pending.length) return;
        const item = pending[idx];
        await uploadR2Object(bucket, item.key, item.filePath, item.contentType);
        uploadedHashes[item.key] = item.sha256;
        done++;
        if (done % 15 === 0 || done === pending.length) {
          fs.writeFileSync(HASH_CACHE_PATH, `${JSON.stringify(uploadedHashes, null, 2)}\n`, "utf8");
          console.log(`  uploaded ${done}/${pending.length} (${((Date.now() - tUp) / 1000).toFixed(1)}s)`);
        }
      }
    }),
  );

  fs.writeFileSync(HASH_CACHE_PATH, `${JSON.stringify(uploadedHashes, null, 2)}\n`, "utf8");
  console.log(`Published ${pending.length} global/lexicon/interlinear objects to R2 bucket '${bucket}'.`);
}

main().catch((err) => {
  console.error(`publish-library-global error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
