/**
 * Pure zero-dependency inline Markdown emphasis splitter (`*italic*`, `**bold**`,
 * `***bold italic***`) shared by the Interleaf Reader, Share View, Engraver, and `/ql` Workbench.
 *
 * Kept free of `bible.ts` / WASM imports so lightweight surfaces (like `/ql`) can render
 * inline emphasis immediately at Byte 0 before `initInterleafWasm()` resolves.
 */

export type NoteEmphasisKind = "plain" | "marker" | "bold" | "italic" | "bold-italic";

export interface NoteEmphasisPart {
  readonly kind: NoteEmphasisKind;
  readonly text: string;
}

const WORD_CHAR_RE = /[\p{L}\p{N}]/u;

function isIndexInUrlToken(text: string, idx: number): boolean {
  let start = idx;
  while (start > 0 && !/\s/.test(text[start - 1])) start--;
  let end = idx;
  while (end < text.length && !/\s/.test(text[end])) end++;
  return text.slice(start, end).includes("://");
}

function pushEmphasisPart(out: NoteEmphasisPart[], kind: NoteEmphasisKind, text: string): void {
  if (!text) return;
  const prev = out[out.length - 1];
  if (prev && prev.kind === kind && kind !== "marker") {
    out[out.length - 1] = { kind, text: prev.text + text };
  } else {
    out.push({ kind, text });
  }
}

function splitSingleItalic(
  text: string,
  baseKind: "plain" | "bold",
  emphKind: "italic" | "bold-italic",
  out: NoteEmphasisPart[],
): void {
  if (!text.includes("*")) {
    pushEmphasisPart(out, baseKind, text);
    return;
  }
  let i = 0;
  let plainStart = 0;
  while (i < text.length) {
    if (
      text[i] === "*" &&
      (i === 0 || text[i - 1] !== "\\") &&
      text[i + 1] !== "*" &&
      (i === 0 || text[i - 1] !== "*") &&
      !isIndexInUrlToken(text, i)
    ) {
      const prevCh = i > 0 ? text[i - 1] : "";
      const nextCh = text[i + 1] ?? "";
      if (nextCh && !/\s/.test(nextCh) && (!prevCh || !WORD_CHAR_RE.test(prevCh))) {
        let closeIdx = -1;
        for (let j = i + 1; j < text.length; j++) {
          if (text[j] === "\n") break;
          if (
            text[j] === "*" &&
            text[j - 1] !== "\\" &&
            !/\s/.test(text[j - 1]) &&
            text[j + 1] !== "*" &&
            text[j - 1] !== "*" &&
            !isIndexInUrlToken(text, j)
          ) {
            closeIdx = j;
            break;
          }
        }
        if (closeIdx > i + 1) {
          pushEmphasisPart(out, baseKind, text.slice(plainStart, i));
          pushEmphasisPart(out, "marker", "*");
          pushEmphasisPart(out, emphKind, text.slice(i + 1, closeIdx));
          pushEmphasisPart(out, "marker", "*");
          i = closeIdx + 1;
          plainStart = i;
          continue;
        }
      }
    }
    i++;
  }
  pushEmphasisPart(out, baseKind, text.slice(plainStart));
}

/**
 * Splits note prose into lightweight inline emphasis runs (`*italic*`, `**bold**`,
 * `***bold italic***`) while emitting exact `"marker"` runs for the `*` delimiters.
 *
 * Invariant: `splitNoteEmphasis(s).map((p) => p.text).join("") === s` for all `s`.
 * Raw editors keep `"marker"` tokens visible (dimmed); rendered book views omit them.
 */
export function splitNoteEmphasis(text: string): readonly NoteEmphasisPart[] {
  if (!text) return [];
  if (!text.includes("*")) return [{ kind: "plain", text }];

  const out: NoteEmphasisPart[] = [];
  let i = 0;
  let plainStart = 0;

  while (i < text.length) {
    if (text[i] === "*" && (i === 0 || text[i - 1] !== "\\") && !isIndexInUrlToken(text, i)) {
      let runEnd = i;
      while (runEnd < text.length && text[runEnd] === "*") runEnd++;
      const runLen = runEnd - i;

      if (runLen > 3) {
        i = runEnd;
        continue;
      }

      let matched = false;

      // 1. `***bold italic***`
      if (runLen === 3) {
        const nextCh = text[i + 3] ?? "";
        if (nextCh && !/\s/.test(nextCh)) {
          let closeIdx = -1;
          for (let j = i + 3; j + 2 < text.length; j++) {
            if (text[j] === "\n") break;
            if (
              text[j] === "*" &&
              text[j + 1] === "*" &&
              text[j + 2] === "*" &&
              text[j - 1] !== "\\" &&
              text[j - 1] !== "*" &&
              text[j + 3] !== "*" &&
              !/\s/.test(text[j - 1]) &&
              !isIndexInUrlToken(text, j)
            ) {
              closeIdx = j;
              break;
            }
          }
          if (closeIdx > i + 3) {
            splitSingleItalic(text.slice(plainStart, i), "plain", "italic", out);
            pushEmphasisPart(out, "marker", "***");
            pushEmphasisPart(out, "bold-italic", text.slice(i + 3, closeIdx));
            pushEmphasisPart(out, "marker", "***");
            i = closeIdx + 3;
            plainStart = i;
            matched = true;
          }
        }
      }

      // 2. `**bold**` (also handles `**bold with *italic* inside**` and `**bold *and italic***`)
      if (!matched && runLen >= 2) {
        const nextCh = text[i + 2] ?? "";
        if (nextCh && !/\s/.test(nextCh)) {
          let closeIdx = -1;
          for (let j = i + 2; j + 1 < text.length; j++) {
            if (text[j] === "\n") break;
            if (text[j] === "*" && text[j + 1] === "*" && text[j - 1] !== "\\" && !isIndexInUrlToken(text, j)) {
              let cEnd = j;
              while (cEnd < text.length && text[cEnd] === "*") cEnd++;
              const cLen = cEnd - j;
              if (cLen === 2 && !/\s/.test(text[j - 1])) {
                closeIdx = j;
                break;
              }
              if (cLen === 3 && !/\s/.test(text[j - 1])) {
                // Closing `*` of inner italic + closing `**` of outer bold (`**bold *italic***`)
                closeIdx = j + 1;
                break;
              }
              j = cEnd - 1;
            }
          }
          if (closeIdx > i + 2) {
            splitSingleItalic(text.slice(plainStart, i), "plain", "italic", out);
            pushEmphasisPart(out, "marker", "**");
            splitSingleItalic(text.slice(i + 2, closeIdx), "bold", "bold-italic", out);
            pushEmphasisPart(out, "marker", "**");
            i = closeIdx + 2;
            plainStart = i;
            matched = true;
          }
        }
      }

      if (!matched) {
        i = runEnd;
      }
      continue;
    }
    i++;
  }

  splitSingleItalic(text.slice(plainStart), "plain", "italic", out);
  return out;
}
