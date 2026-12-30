#!/usr/bin/env node
/**
 * Packs the official CC0 1.0 Public Domain Berean Standard Bible (BSB) USFM archive
 * (`https://bereanbible.com/bsb_usfm.zip`, 66 books, 1,189 chapters, 31,086 verses)
 * into a compact, deterministic gzip archive (`editors/obsidian/bsb-usfm.dat.gz`, ~1.31 MB)
 * preserving true USFM structure:
 *   - `C\t<BOOK>.<CH>`   chapter boundary
 *   - `M\t<text>`        major section (`\ms`, e.g. Psalms Book I–V)
 *   - `H\t<text>`        section heading (`\s1`)
 *   - `h\t<text>`        subheading (`\s2`)
 *   - `D\t<v>\t<text>`   superscription (`\d`) or acrostic (`\qa`)
 *   - `B`                stanza blank line (`\b`)
 *   - `P\t<v>\t<txt>...` prose paragraph (`\p`, `\pc`)
 *   - `Q1|Q2|QR\t...`    poetic lines (`\q1`, `\q2`, `\qr`)
 *   - `L1|L2\t...`       list lines (`\li1`, `\lf`, `\li2`)
 *
 * Inside `P`/`Q*`/`L*`, each `<v>` token is either:
 *   - `"<N>"`  start of verse N (render verse number superscript)
 *   - `"~<N>"` continuation of verse N on a subsequent poetic/paragraph line (no repeat superscript)
 *   - `""`     unnumbered line text
 *
 * Usage:
 *   node scripts/sync-bsb-usfm.mjs [--usfm-dir <dir>]
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const CORPUS_PATH = path.join(ROOT, "src/data/corpus.json");
const OUT_PATH = path.join(ROOT, "editors/obsidian/bsb-usfm.dat.gz");
const BSB_USFM_URL = "https://bereanbible.com/bsb_usfm.zip";

function parseArgs(argv) {
  let usfmDir = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--usfm-dir") usfmDir = path.resolve(argv[++i] ?? "");
    else if (a.startsWith("--usfm-dir=")) usfmDir = path.resolve(a.slice("--usfm-dir=".length));
  }
  return { usfmDir };
}

function cleanUsfmText(raw) {
  return raw
    .replace(/\\f\b[\s\S]*?\\f\*/g, "")
    .replace(/\\x\b[\s\S]*?\\x\*/g, "")
    .replace(/\\ref\s+([^|]+?)\|[^\\]+?\\ref\*/g, "$1")
    .replace(/\\(?:add|wj|nd|sc|it|bd|qs|tl|bk|qt|sig|sls|k|w|fv)\*?/g, "")
    .replace(/\\[a-z]+[0-9]*\*?\s*/g, "")
    .replace(/[\t\r\n]+/g, " ")
    .replace(/\s+([,.;:?!\u201d\u2019)\]])/g, "$1")
    .replace(/([\u201c\u2018(\[])\s+/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function parseInlineVerses(rest, curVerse) {
  const segs = [];
  const re = /\\v\s+(\d+(?:-\d+)?)\s+/g;
  let lastIdx = 0;
  let activeVerse = curVerse;
  let isNewVerse = false;
  let m;

  while ((m = re.exec(rest)) !== null) {
    if (m.index > lastIdx) {
      const text = cleanUsfmText(rest.slice(lastIdx, m.index));
      if (text) {
        const vTok = activeVerse > 0 ? (isNewVerse ? String(activeVerse) : `~${activeVerse}`) : "";
        segs.push(vTok, text);
      }
    }
    activeVerse = Number.parseInt(m[1], 10);
    isNewVerse = true;
    lastIdx = m.index + m[0].length;
  }

  const tail = cleanUsfmText(rest.slice(lastIdx));
  if (tail) {
    const vTok = activeVerse > 0 ? (isNewVerse ? String(activeVerse) : `~${activeVerse}`) : "";
    segs.push(vTok, tail);
  }
  return { segs, nextVerse: activeVerse };
}

function loadBookOrder() {
  const corpus = JSON.parse(fs.readFileSync(CORPUS_PATH, "utf8"));
  const books = [];
  const seen = new Set();
  for (const row of corpus.verses) {
    const b = String(row[0] || "").split(".")[0];
    if (b && !seen.has(b)) {
      seen.add(b);
      books.push(b);
    }
  }
  if (books.length !== 66) {
    throw new Error(`Expected 66 Protestant books in corpus.json, got ${books.length}`);
  }
  return books;
}

function main() {
  const { usfmDir: cliDir } = parseArgs(process.argv.slice(2));
  let usfmDir = cliDir;
  let tmpDir = null;

  if (!usfmDir) {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "interleaf-bsb-usfm-"));
    const zipPath = path.join(tmpDir, "bsb_usfm.zip");
    usfmDir = path.join(tmpDir, "files");
    fs.mkdirSync(usfmDir, { recursive: true });
    execFileSync("curl", ["-fsSL", BSB_USFM_URL, "-o", zipPath], { stdio: "inherit" });
    execFileSync("unzip", ["-q", "-o", zipPath, "-d", usfmDir], { stdio: "inherit" });
  }

  try {
    const books = loadBookOrder();
    const out = [];
    let chapters = 0;
    const seenVerses = new Set();
    let headings = 0;
    let paras = 0;
    let poetry = 0;

    for (const book of books) {
      const filePath = path.join(usfmDir, `${book}.usfm`);
      if (!fs.existsSync(filePath)) {
        throw new Error(`Missing USFM file: ${filePath}`);
      }
      const src = fs.readFileSync(filePath, "utf8").replace(/\r\n/g, "\n");
      let ch = 0;
      let curVerse = 0;

      for (const rawLine of src.split("\n")) {
        const line = rawLine.trim();
        if (!line) continue;
        const m = /^\\([a-z]+[0-9]*)\b\s*(.*)$/.exec(line);
        if (!m) continue;
        const [, tag, rest] = m;

        if (tag === "c") {
          ch = Number.parseInt(rest, 10);
          curVerse = 0;
          chapters++;
          out.push(`C\t${book}.${ch}`);
        } else if (tag === "ms" || tag === "ms1") {
          const t = cleanUsfmText(rest);
          if (t) out.push(`M\t${t}`);
        } else if (tag === "s1" || tag === "s") {
          const t = cleanUsfmText(rest);
          if (t) {
            headings++;
            out.push(`H\t${t}`);
          }
        } else if (tag === "s2") {
          const t = cleanUsfmText(rest);
          if (t) {
            headings++;
            out.push(`h\t${t}`);
          }
        } else if (tag === "qa") {
          const t = cleanUsfmText(rest);
          if (t) out.push(`D\t\t${t}`);
        } else if (tag === "d") {
          const vm = /^\\v\s+(\d+)\s+(.*)$/.exec(rest);
          if (vm) {
            curVerse = Number.parseInt(vm[1], 10);
            seenVerses.add(`${book}.${ch}.${curVerse}`);
            const t = cleanUsfmText(vm[2]);
            if (t) out.push(`D\t${curVerse}\t${t}`);
          } else {
            const t = cleanUsfmText(rest);
            if (t) out.push(`D\t\t${t}`);
          }
        } else if (tag === "b") {
          out.push("B");
        } else if (
          tag === "p" ||
          tag === "m" ||
          tag === "pc" ||
          tag === "pi" ||
          tag === "pi1" ||
          tag === "q1" ||
          tag === "q2" ||
          tag === "qr" ||
          tag === "li1" ||
          tag === "li2" ||
          tag === "lf"
        ) {
          const kind =
            tag === "q1"
              ? "Q1"
              : tag === "q2"
                ? "Q2"
                : tag === "qr"
                  ? "QR"
                  : tag === "li1" || tag === "lf"
                    ? "L1"
                    : tag === "li2"
                      ? "L2"
                      : "P";
          const { segs, nextVerse } = parseInlineVerses(rest, curVerse);
          curVerse = nextVerse;
          for (let i = 0; i < segs.length; i += 2) {
            const tok = segs[i];
            if (tok) {
              const num = tok.startsWith("~") ? tok.slice(1) : tok;
              if (num) seenVerses.add(`${book}.${ch}.${num}`);
            }
          }
          if (segs.length > 0) {
            if (kind === "P") paras++;
            else if (kind.startsWith("Q")) poetry++;
            out.push(`${kind}\t${segs.join("\t")}`);
          }
        }
      }
    }

    if (chapters !== 1189) {
      throw new Error(`Expected 1,189 chapters, got ${chapters}`);
    }
    if (seenVerses.size < 31080) {
      throw new Error(`Expected >= 31,080 verses, got ${seenVerses.size}`);
    }

    const raw = Buffer.from(out.join("\n") + "\n", "utf8");
    const gz = zlib.gzipSync(raw, { level: 9 });
    // Deterministic gzip header (zero mtime bytes 4..7, OS = 0xff)
    gz[4] = 0;
    gz[5] = 0;
    gz[6] = 0;
    gz[7] = 0;
    gz[9] = 0xff;

    fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
    fs.writeFileSync(OUT_PATH, gz);
    fs.chmodSync(OUT_PATH, 0o644);
    console.log(
      `Wrote ${path.relative(ROOT, OUT_PATH)} (${books.length} books, ${chapters} chapters, ${seenVerses.size} verses, ${headings} headings, ${paras} paras, ${poetry} poetry lines; ${(raw.length / 1024).toFixed(0)} KB raw -> ${(gz.length / 1024).toFixed(0)} KB gz)`,
    );
  } finally {
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main();
