import {
  tokenizeLeafLine,
  tokenizeLeafScript,
  type LeafHighlightTokenKind,
} from "../../packages/interleaf/highlight.js";
import { AT_REF_PATTERN, parseRef } from "./bible";
import { splitNoteEmphasis, type NoteEmphasisKind, type NoteEmphasisPart } from "./note-emphasis";
import { isWasmReady } from "./wasm-bridge";

export { splitNoteEmphasis, type NoteEmphasisKind, type NoteEmphasisPart };

export type TokenKind =
  | LeafHighlightTokenKind
  | "md-marker"
  | "md-bold"
  | "md-italic"
  | "md-bold-italic";

export interface HighlightToken {
  readonly kind: TokenKind;
  readonly text: string;
}

const STYLE_WORDS = new Set(["gold", "blue", "green", "pink", "purple", "orange", "underline"]);
const CANON_BOOK_RE = /^(?:[1-4]?[A-Z]{2,3}|S3Y|PS2)$/;

export function tokenizeScriptLine(line: string): readonly HighlightToken[] {
  return tokenizeLeafLine(line, isWasmReady() ? parseRef : null);
}

const NOTE_BODY_REF_RE = new RegExp(`(\\[\\[[^\\]]+\\]\\])|(${AT_REF_PATTERN})`, "g");

function tokenizeNoteBodyChunk(chunk: string, baseKind: TokenKind, out: HighlightToken[]): void {
  if (!chunk) return;
  let last = 0;
  for (const m of chunk.matchAll(NOTE_BODY_REF_RE)) {
    const idx = m.index ?? 0;
    if (m[2]) {
      if (idx > 0 && /[A-Za-z0-9._%+-]/.test(chunk[idx - 1])) continue;
      const rawRef = m[2].slice(1);
      const parsed = parseRef(rawRef);
      if (!parsed || (parsed.chapter === null && !CANON_BOOK_RE.test(rawRef))) continue;
    }
    if (idx > last) {
      out.push({ kind: baseKind, text: chunk.slice(last, idx) });
    }
    if (m[1]) {
      const inner = m[1].slice(2, -2);
      if (parseRef(inner)) {
        out.push({ kind: "bracket", text: "[[" });
        out.push({ kind: "ref", text: inner });
        out.push({ kind: "bracket", text: "]]" });
      } else {
        out.push({ kind: baseKind, text: m[1] });
      }
    } else if (m[2]) {
      out.push({ kind: "anchor", text: m[2] });
    }
    last = idx + m[0].length;
  }
  if (last < chunk.length) {
    out.push({ kind: baseKind, text: chunk.slice(last) });
  }
}

/**
 * Highlights an indented prose line inside a `note:` block without coloring English words
 * like `and`, `or`, `mark`, `read`, or `"quoted Scripture"` as `.leaf` code syntax.
 * Highlights intentional Scripture links (`[[REF]]` and valid `@REF`) plus inline
 * `*italic*` / `**bold**` emphasis while keeping raw `*` asterisks visible (muted).
 */
export function tokenizeNoteBodyLine(line: string): readonly HighlightToken[] {
  if (!line) return [];
  const tokens: HighlightToken[] = [];
  for (const part of splitNoteEmphasis(line)) {
    if (part.kind === "marker") {
      tokens.push({ kind: "md-marker", text: part.text });
    } else {
      const baseKind: TokenKind =
        part.kind === "bold"
          ? "md-bold"
          : part.kind === "italic"
            ? "md-italic"
            : part.kind === "bold-italic"
              ? "md-bold-italic"
              : "plain";
      tokenizeNoteBodyChunk(part.text, baseKind, tokens);
    }
  }
  return tokens;
}

const scriptLineCaches = { ready: new Map<string, readonly HighlightToken[]>(), cold: new Map<string, readonly HighlightToken[]>() };

/**
 * Tokenizes a `.leaf` document. With `memoLines`, each unchanged line returns the identical token
 * array across calls (per-line memo), so live editors re-tokenize in O(changed lines) and
 * incremental renderers can skip unchanged rows by identity.
 */
export function tokenizeScript(
  source: string,
  initialNoteState?: { readonly inNote: boolean; readonly noteIndent: number },
  memoLines = false,
): ReadonlyArray<readonly HighlightToken[]> {
  const ready = isWasmReady();
  let lineCache: Map<string, readonly HighlightToken[]> | undefined;
  if (memoLines) {
    lineCache = ready ? scriptLineCaches.ready : scriptLineCaches.cold;
    // Bound memory: entries for deleted/edited lines accumulate; reset once the memo far outgrows the doc.
    if (lineCache.size > 4096 && lineCache.size > source.length / 8) lineCache.clear();
  }
  return tokenizeLeafScript(source, {
    parseRef: ready ? parseRef : null,
    tokenizeNoteBodyLine: tokenizeNoteBodyLine as unknown as (line: string) => readonly { readonly kind: LeafHighlightTokenKind; readonly text: string }[],
    initialNoteState,
    lineCache: lineCache as Map<string, readonly { readonly kind: LeafHighlightTokenKind; readonly text: string }[]> | undefined,
  }) as ReadonlyArray<readonly HighlightToken[]>;
}

const QL_TARGETS = new Set(["verses", "marks", "xrefs", "notes", "reads", "artifacts", "chains", "chapters", "drafts"]);
const QL_KWS = new Set(["where", "group", "order", "limit", "asc", "desc"]);
const QL_OPS = new Set(["and", "or", "not", "in", "contains"]);
const QL_FIELDS = new Set([
  "ref",
  "from",
  "to",
  "links",
  "scope",
  "strongs",
  "has",
  "text",
  "word",
  "entity",
  "testament",
  "section",
  "book",
  "by",
  "via",
  "actor",
  "verified",
  "trusted",
  "style",
  "tag",
  "rel",
  "plan",
  "tr",
  "date",
  "kind",
  "file",
  "bidirectional",
]);

const QL_RE =
  /("(?:[^"\\]|\\.)*")|(\/(?:[^/\\]|\\.)+\/[gimsuy]*)|(\b(?:human|source|group):"(?:[^"\\]|\\.)*"|\b(?:ai|human|source|group|rule|tool):[A-Za-z0-9._*-]+\b)|(\b\d{4}-\d{2}-(?:\d{2}|\*)|\b\d{4}-\*)|(\b[GH]\d{1,5}\b)|(\b(?:[1-4]?[A-Z]{2,3}|S3Y|PS2)\.\d+(?:\.\d+(?:-\d+(?:\.\d+)?)?)?\b)|(#[A-Za-z][A-Za-z0-9_-]*)|(<->|->|--|!=|!~|>=|<=|[=~<>()])|(\b(?:text|word)\[[A-Za-z0-9_-]{2,12}\])|(\b[A-Za-z][A-Za-z0-9_-]*\b)/gi;

/**
 * Highlights live Omnibox QL queries (`verses where ref in ROM and strongs = G5485 group by book`)
 * as well as `#tags`, Strong's codes, actors, and canonical refs.
 */
export function tokenizeQueryInput(input: string): readonly HighlightToken[] {
  if (!input) return [];
  const out: HighlightToken[] = [];
  let last = 0;
  let tokenIdx = 0;
  let prevWordLower = "";

  for (const m of input.matchAll(QL_RE)) {
    const idx = m.index ?? 0;
    if (idx > last) out.push({ kind: "plain", text: input.slice(last, idx) });
    const text = m[0];
    let kind: TokenKind = "plain";

    if (m[1]) {
      kind = "string";
      prevWordLower = "";
    } else if (m[2]) {
      kind = "regex";
      prevWordLower = "";
    } else if (m[3]) {
      if (text.toLowerCase().startsWith("ai:")) kind = "blame-ai";
      else if (text.toLowerCase().startsWith("human:")) kind = "blame-human";
      else kind = "blame-source";
      prevWordLower = "";
    } else if (m[4]) {
      kind = "date";
      prevWordLower = "";
    } else if (m[5]) {
      kind = "strongs";
      prevWordLower = "";
    } else if (m[6]) {
      kind = "ref";
      prevWordLower = "";
    } else if (m[7]) {
      kind = "tag";
      prevWordLower = "";
    } else if (m[8]) {
      kind = "op";
      prevWordLower = "";
    } else if (m[9]) {
      kind = "kw";
      prevWordLower = "";
    } else if (m[10]) {
      const lower = text.toLowerCase();
      if (tokenIdx === 0 && QL_TARGETS.has(lower)) kind = "anchor";
      else if (QL_KWS.has(lower)) kind = "header-kw";
      else if (QL_OPS.has(lower) || (prevWordLower === "has" && lower === "no")) kind = "op";
      else if (QL_FIELDS.has(lower)) kind = "kw";
      else if (STYLE_WORDS.has(lower)) kind = `style-${lower}` as TokenKind;
      else if (
        text === "OT" ||
        text === "NT" ||
        text === "DC" ||
        text === "BSB" ||
        text === "KJV" ||
        /^(ROM|GEN|PSA|ISA|JHN|GAL|REV|MAT|MRK|LUK|ACT|EPH|PHP|COL|HEB|TOB|JDT|ESG|WIS|SIR|BAR|LJE|S3Y|SUS|BEL|1MA|2MA|1ES|MAN|PS2|3MA|2ES|4MA|DAG)$/i.test(text)
      ) {
        kind = "ref";
      }
      prevWordLower = lower;
    }

    out.push({ kind, text });
    last = idx + text.length;
    tokenIdx++;
  }

  if (last < input.length) out.push({ kind: "plain", text: input.slice(last) });
  return out;
}

/**
 * Highlights live Passage Omnibox input (`/mark`, `mark blue "..."`, `-> ROM.5.1`, `#tag`, `[by ...]`, `read 2026-12-15`).
 * Plain prose stays calm uncolored text except for inline `#tags` and `[[REF]]` links.
 */
export function tokenizeInlineInput(input: string): readonly HighlightToken[] {
  if (!input) return [];
  const trimmed = input.trimStart();
  if (trimmed.startsWith("/")) {
    const m = /^(\s*)(\/[a-z]*)(.*)$/i.exec(input);
    if (m) {
      const toks: HighlightToken[] = [];
      if (m[1]) toks.push({ kind: "plain", text: m[1] });
      toks.push({ kind: "anchor", text: m[2] });
      if (m[3]) toks.push({ kind: "plain", text: m[3] });
      return toks;
    }
  }
  const isStructuredCmd =
    /^(?:->|<->)(?:\s|$)/.test(trimmed) ||
    /^(?:xref|chain)(?:\s|$)/i.test(trimmed) ||
    /^mark(?:\s+(?:gold|blue|green|pink|purple|orange|underline|yellow|red|violet|teal|")|$)/i.test(trimmed) ||
    /^read(?:\s+(?:\d|today|yesterday)|$)/i.test(trimmed) ||
    /^note(?::|\s+"|$)/i.test(trimmed);
  if (isStructuredCmd) {
    return tokenizeScriptLine(`  ${input}`).map((t, i) =>
      i === 0 && t.text.startsWith("  ") ? { ...t, text: t.text.slice(2) } : t,
    );
  }
  // Plain note prose: highlight only inline `#tags`, `[[REFs]]`, `@Refs`, and trailing `[meta]`
  const inlineRe = new RegExp(
    `(\\[\\[[^\\]]+\\]\\])|(${AT_REF_PATTERN})|(#[A-Za-z][A-Za-z0-9_-]*)|(\\[(?:by|via|rel|verified|plan|date)[^\\]]*\\])`,
    "g",
  );
  const out: HighlightToken[] = [];
  let last = 0;
  for (const m of input.matchAll(inlineRe)) {
    const idx = m.index ?? 0;
    if (m[2]) {
      // Skip emails and invalid `@word` tokens in plain note prose
      if (idx > 0 && /[A-Za-z0-9._%+-]/.test(input[idx - 1])) continue;
      const rawRef = m[2].slice(1);
      const parsed = parseRef(rawRef);
      if (!parsed || (parsed.chapter === null && !CANON_BOOK_RE.test(rawRef))) continue;
    }
    if (idx > last) out.push({ kind: "plain", text: input.slice(last, idx) });
    if (m[1]) out.push({ kind: "ref", text: m[1] });
    else if (m[2]) out.push({ kind: "anchor", text: m[2] });
    else if (m[3]) out.push({ kind: "tag", text: m[3] });
    else if (m[4]) out.push(...tokenizeScriptLine(`  ${m[4]}`).map((t, i) => (i === 0 ? { ...t, text: t.text.trimStart() } : t)));
    last = idx + m[0].length;
  }
  if (last < input.length) out.push({ kind: "plain", text: input.slice(last) });
  return out;
}

export type JsonTokenKind = "plain" | "key" | "string" | "number" | "bool" | "null" | "punct";

export interface JsonToken {
  readonly kind: JsonTokenKind;
  readonly text: string;
}

const JSON_RE =
  /("(?:[^"\\]|\\.)*")(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false)\b|\b(null)\b|([{}[\],:])/g;

export function tokenizeJson(json: string): readonly JsonToken[] {
  const out: JsonToken[] = [];
  let last = 0;
  for (const m of json.matchAll(JSON_RE)) {
    const idx = m.index ?? 0;
    if (idx > last) out.push({ kind: "plain", text: json.slice(last, idx) });
    if (m[1]) {
      out.push({ kind: m[2] ? "key" : "string", text: m[1] });
      if (m[2]) out.push({ kind: "punct", text: m[2] });
    } else if (m[3]) {
      out.push({ kind: "number", text: m[3] });
    } else if (m[4]) {
      out.push({ kind: "bool", text: m[4] });
    } else if (m[5]) {
      out.push({ kind: "null", text: m[5] });
    } else if (m[6]) {
      out.push({ kind: "punct", text: m[6] });
    }
    last = idx + m[0].length;
  }
  if (last < json.length) out.push({ kind: "plain", text: json.slice(last) });
  return out;
}
