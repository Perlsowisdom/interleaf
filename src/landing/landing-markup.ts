import { formatActorDisplay } from "../core/actor-display";
import { humanRefLabel, parseRef } from "../core/bible";
import { tokenizeQueryInput, tokenizeScript, tokenizeScriptLine, type HighlightToken } from "../core/highlight";
import type { Artifact, ChainDef } from "../core/parser";
import type { QueryResultItem } from "../core/query";
import {
  DECADE_FOLDS,
  IMPORT_SAMPLES,
  SDK_EXAMPLES,
  SYNTAX_ANATOMY,
  type SdkId,
  type VerseSnippet,
} from "./sample-data";

export function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function renderBrandMarkSvg(idSuffix = "hero", className = "il-brand-mark"): string {
  const clipId = `il-brand-nib-${idSuffix}`;
  return `<svg class="${className}" viewBox="0 0 100 100" fill="none" aria-hidden="true">
    <rect width="100" height="100" rx="22" fill="#F8F6E7" />
    <g transform="translate(-0.34 0.15) rotate(14 50 50)">
      <path d="M 36 15 A 3 3 0 0 1 39 12 L 61 12 A 3 3 0 0 1 64 15 L 64 18.7 A 1.8 1.8 0 0 1 62.2 20.5 L 37.8 20.5 A 1.8 1.8 0 0 1 36 18.7 Z" fill="#1B1A18" />
      <defs>
        <clipPath id="${clipId}">
          <path d="M 35.947 25.383 A 2.2 2.2 0 0 1 37.989 24 L 62.011 24 A 2.2 2.2 0 0 1 64.053 25.383 L 72.84 47.35 A 3.6 3.6 0 0 1 72.591 50.527 L 51.891 85.322 A 2.2 2.2 0 0 1 48.109 85.322 L 27.409 50.527 A 3.6 3.6 0 0 1 27.16 47.35 Z" />
        </clipPath>
      </defs>
      <g clip-path="url(#${clipId})">
        <polygon points="15,20 50,20 50,69 15,63.5" fill="#C33D29" />
        <polygon points="50,20 85,20 85,63.5 50,69" fill="#942818" />
        <polygon points="15,63.5 50,69 85,63.5 50,92" fill="#C9A24E" />
        <polyline points="20,63.5 50,69 80,63.5" fill="none" stroke="#F8F6E7" stroke-width="3" />
        <g transform="translate(50 46.5) scale(0.75) translate(-50 -46.5)">
          <path d="M 51.5 30.5 C 56.2 37.5 59 43 58.8 49 C 58.6 54.8 54.6 58.4 50 59.4 C 44.8 58.4 40.8 54.4 41.2 48.5 C 41.4 45.5 42.4 43 43.8 41.2 C 43.8 44 45 45.2 45.6 45.4 C 45.2 41.2 47.6 35.5 51.5 30.5 Z" fill="#F8F6E7" />
        </g>
        <polygon points="48.40,53.63 51.60,53.63 51.00,90 49.00,90" fill="#F8F6E7" />
      </g>
    </g>
    <rect x="0.75" y="0.75" width="98.5" height="98.5" rx="21.25" fill="none" stroke="rgba(26,26,26,0.12)" stroke-width="1.5" />
  </svg>`;
}

function renderCreaseBackgroundSvg(): string {
  return `<svg class="il-crease-svg" viewBox="0 0 720 900" preserveAspectRatio="none" aria-hidden="true">
    <line x1="360" y1="0" x2="360" y2="900" stroke="rgba(248,246,231,0.1)" stroke-width="1" />
    <line x1="0" y1="68" x2="720" y2="68" stroke="rgba(248,246,231,0.16)" stroke-width="1" />
    <line x1="0" y1="0" x2="720" y2="900" stroke="rgba(248,246,231,0.1)" stroke-width="1" />
    <line x1="720" y1="0" x2="0" y2="900" stroke="rgba(248,246,231,0.1)" stroke-width="1" />
    <line x1="360" y1="0" x2="720" y2="450" stroke="rgba(248,246,231,0.08)" stroke-width="1" />
    <line x1="360" y1="900" x2="720" y2="450" stroke="rgba(248,246,231,0.08)" stroke-width="1" />
  </svg>`;
}

export function renderInlineArrowSvg(bidirectional = false): string {
  return bidirectional
    ? `<svg class="il-res-arrow" viewBox="0 0 14 10" fill="none" aria-hidden="true"><path d="M3.5 2L1 5l2.5 3M10.5 2L13 5l-2.5 3M1.5 5h11" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"/></svg>`
    : `<svg class="il-res-arrow" viewBox="0 0 14 10" fill="none" aria-hidden="true"><path d="M8.5 2L12 5l-3.5 3M1.5 5h10" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

function renderUploadIconSvg(): string {
  return `<svg class="il-btn-ico" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M7 9.5V2.5M4 5.25L7 2.25l3 3M2.25 11.25h9.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

export function renderDownloadIconSvg(): string {
  return `<svg class="il-btn-ico" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M7 2.25v7M4 6.5L7 9.5l3-3M2.25 11.25h9.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

export function renderCopyIconSvg(): string {
  return `<svg class="il-btn-ico" viewBox="0 0 14 14" fill="none" aria-hidden="true"><rect x="4.75" y="4.75" width="7" height="7" rx="1.25" stroke="currentColor" stroke-width="1.35"/><path d="M9.25 4.75V3.5a1.25 1.25 0 0 0-1.25-1.25H3.5A1.25 1.25 0 0 0 2.25 3.5V8a1.25 1.25 0 0 0 1.25 1.25h1.25" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

export function renderCheckIconSvg(): string {
  return `<svg class="il-btn-ico" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M2.75 7.25 5.5 10l5.75-6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

export function renderArrowUpRightIconSvg(): string {
  return `<svg class="il-btn-ico" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M4 10 10 4M5.25 4H10v4.75" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

export function renderCloseIconSvg(): string {
  return `<svg class="il-btn-ico" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M3.5 3.5 10.5 10.5M10.5 3.5 3.5 10.5" stroke="currentColor" stroke-width="1.45" stroke-linecap="round"/></svg>`;
}

export function renderResetIconSvg(): string {
  return `<svg class="il-btn-ico" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M3 4.5H5.75V1.75M3.3 4.5A4.75 4.75 0 1 1 2.75 8.5" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

export function renderArrowUpIconSvg(): string {
  return `<svg class="il-btn-ico" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M7 11V3M3.75 6.25 7 3l3.25 3.25" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

function renderYouVersionConnectIconSvg(): string {
  return `<svg class="il-btn-ico" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M3 2.5h5.75A1.75 1.75 0 0 1 10.5 4.25v7.25H4.25A1.25 1.25 0 0 1 3 10.25V2.5Zm0 7.75h7.5M5.25 5.25h3" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

function renderImportSourceLogoSvg(sampleId: string): string {
  switch (sampleId) {
    case "capture":
      return `<svg class="il-port-source-logo" viewBox="16 8 68 82" fill="none" aria-hidden="true"><g transform="rotate(14 50 50)" fill="currentColor"><path d="M36 15a3 3 0 0 1 3-3h22a3 3 0 0 1 3 3v3.7a1.8 1.8 0 0 1-1.8 1.8H37.8a1.8 1.8 0 0 1-1.8-1.8Z"/><path d="M48.4 85.4 48.2 56.8c-4.2-1.2-6-4.8-5.4-9.4.6-4.2 4-8.8 8-12.4 4 4.2 6.6 8.8 6.4 13.2-.2 4.2-2.2 7.4-5.4 8.6l-.2 28.6 20.99-34.87a3.6 3.6 0 0 0 .25-3.18L64.05 25.38A2.2 2.2 0 0 0 62.01 24H37.99a2.2 2.2 0 0 0-2.04 1.38L27.16 47.35a3.6 3.6 0 0 0 .25 3.18Z"/></g></svg>`;
    case "youversion":
      return `<svg class="il-port-source-logo" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path fill="currentColor" fill-rule="evenodd" clip-rule="evenodd" d="M6.2 2.2H18A2.2 2.2 0 0 1 20.2 4.4V17.4A2.2 2.2 0 0 1 18 19.6H16.8V23L14.8 20.9L12.8 23V19.6H6.2A2.2 2.2 0 0 1 4 17.4V4.4A2.2 2.2 0 0 1 6.2 2.2ZM7.2 4.4H6.2V17.4H7.2V4.4ZM10.4 7H17V8.9H10.4V7ZM10.4 10.6H15.6V12.5H10.4V10.6Z"/></svg>`;
    case "logos":
      return `<svg class="il-port-source-logo" viewBox="-6 30 177 177" fill="none" aria-hidden="true"><polygon fill="currentColor" points="124.46,83.44 109.05,83.44 109.05,68.03 96.73,68.03 96.73,83.44 81.32,83.44 81.32,95.77 96.73,95.77 96.73,126.59 109.05,126.59 109.05,95.77 124.46,95.77"/><path fill="currentColor" d="M9.91 201.34c11.38-11.38 52.4-52.4 52.4-52.4s1.16-1.23 1.79-1.27c.69-.04 1.08.32 1.63.73 10.31 7.68 23.08 12.22 36.92 12.22 34.21 0 61.93-27.73 61.93-61.93 0-34.2-27.73-61.94-61.93-61.94-34.2 0-61.93 27.73-61.93 61.94 0 13.87 4.57 26.68 12.28 37 .39.53.56 1.05.52 1.7-.04.63-1.11 1.65-1.11 1.65S9.24 182.23.45 191.02c-2.47 2.47 6.61 13.17 9.46 10.32Zm92.76-54.7c-26.48 0-47.95-21.47-47.95-47.95 0-26.48 21.47-47.94 47.95-47.94 26.48 0 47.95 21.47 47.95 47.94 0 26.48-21.47 47.95-47.95 47.95Z"/></svg>`;
    case "obsidian":
      return `<svg class="il-port-source-logo" viewBox="0 0 256 256" fill="none" aria-hidden="true"><path fill="currentColor" d="M94.82 149.44c6.53-1.94 17.13-4.9 29.26-5.71a102.97 102.97 0 0 1-7.64-48.84c1.63-16.51 7.54-30.38 13.25-42.1l3.47-7.14 4.48-9.18c2.35-5 4.08-9.38 4.9-13.56.81-4.07.81-7.64-.2-11.11-1.03-3.47-3.07-7.14-7.15-11.21a17.02 17.02 0 0 0-15.8 3.77l-52.81 47.5a17.12 17.12 0 0 0-5.5 10.2l-4.5 30.18a149.26 149.26 0 0 1 38.24 57.2ZM54.45 106l-1.02 3.06-27.94 62.2a17.33 17.33 0 0 0 3.27 18.96l43.94 45.16a88.7 88.7 0 0 0 8.97-88.5A139.47 139.47 0 0 0 54.45 106Zm28.45 134.79 2.34.2c8.26.2 22.33 1.02 33.64 3.06 9.28 1.73 27.73 6.83 42.82 11.21 11.52 3.47 23.45-5.8 25.08-17.73 1.23-8.67 3.57-18.46 7.75-27.53a94.81 94.81 0 0 0-25.9-40.99 56.48 56.48 0 0 0-29.56-13.35 96.55 96.55 0 0 0-40.99 4.79 98.89 98.89 0 0 1-15.29 80.34h.1Zm118.97-43.03a574.87 574.87 0 0 0 19.78-31.6 8.67 8.67 0 0 0-.61-9.48 185.58 185.58 0 0 1-21.82-35.9c-5.91-14.16-6.73-36.08-6.83-46.69 0-4.07-1.22-8.05-3.77-11.21l-34.16-43.33c0 1.94-.4 3.87-.81 5.81a76.42 76.42 0 0 1-5.71 15.9l-4.7 9.8-3.36 6.72a111.95 111.95 0 0 0-12.03 38.23 93.9 93.9 0 0 0 8.67 47.92 67.9 67.9 0 0 1 39.56 16.52 99.4 99.4 0 0 1 25.8 37.31Z"/></svg>`;
    case "route-bible":
      return `<svg class="il-port-source-logo" viewBox="16 11.5 68 68" fill="none" aria-hidden="true"><path fill="currentColor" d="M32.5 32.5 45 45V35h10v10l12.5-12.5-14.672-14.672a4 4 0 0 0-5.656 0ZM67.5 32.5 55 45h10v10H55l12.5 12.5 14.672-14.672a4 4 0 0 0 0-5.656Zm0 35L55 55v3l2.111 14.247a2.5 2.5 0 0 0 4.241 1.401Zm-35 0 6.148 6.148a2.5 2.5 0 0 0 4.241-1.401L45 58v-3Zm0 0L45 55H35V45h10L32.5 32.5 17.828 47.172a4 4 0 0 0 0 5.656Z"/></svg>`;
    default:
      return "";
  }
}

export function renderChevronSvg(): string {
  return `<svg class="il-res-chevron" viewBox="0 0 10 6" fill="none" aria-hidden="true"><path d="M1.5 1.25L5 4.75l3.5-3.5" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

export function formatRichNoteText(raw: string): string {
  let html = escapeHtml(raw);
  html = html.replace(/\[\[([A-Z0-9._-]+)\]\]/g, (_m, refCode: string) => {
    const parsed = parseRef(refCode);
    const label = parsed ? humanRefLabel(parsed.canonical) : refCode;
    return `<span class="il-detail-inline-ref">${escapeHtml(label)}</span>`;
  });
  html = html.replace(/\(([GH]\d{1,5})\)/g, (_m, code: string) => `<span class="il-detail-strongs">${escapeHtml(code)}</span>`);
  return html;
}

export function renderResultSummaryHtml(item: QueryResultItem): string {
  const raw = (item.snippet || item.title).trim();
  if (raw.includes("->") || raw.includes("<->")) {
    const parts = raw.split(/\s*(<->|->)\s*/);
    const inner = parts
      .map((part) => {
        if (part === "->") return renderInlineArrowSvg(false);
        if (part === "<->") return renderInlineArrowSvg(true);
        const parsed = parseRef(part);
        return `<span>${escapeHtml(parsed ? humanRefLabel(parsed.canonical) : part)}</span>`;
      })
      .join("");
    return `<span class="il-res-chain">${inner}</span>`;
  }
  return escapeHtml(raw);
}

export function renderResultDetailHtml(
  item: QueryResultItem,
  artifact: Artifact | null,
  chain: ChainDef | null,
): string {
  let bodyHtml = "";

  if (artifact?.kind === "note") {
    if (artifact.outlineLines && artifact.outlineLines.length > 0) {
      const bullets = artifact.outlineLines
        .map((line) => `<li>${formatRichNoteText(line.replace(/^\s*[-*]\s+/, ""))}</li>`)
        .join("");
      bodyHtml = `<ul class="il-detail-bullets">${bullets}</ul>`;
    } else {
      bodyHtml = `<p class="il-detail-body">${formatRichNoteText(artifact.text)}</p>`;
    }
  } else if (artifact?.kind === "mark") {
    const hlCls = artifact.style === "blue" ? "il-hl il-hl-blue" : "il-hl il-hl-gold";
    const quotePart = artifact.quote
      ? `<mark class="${hlCls}">“${escapeHtml(artifact.quote)}”</mark>`
      : `<span>${escapeHtml(artifact.style)} highlight</span>`;
    const trPart = artifact.tr ? `<span class="il-detail-tr">${escapeHtml(artifact.tr)}</span>` : "";
    bodyHtml = `<p class="il-detail-body">${quotePart}${trPart}</p>`;
  } else if (chain) {
    const seq = chain.refs
      .map((r) => `<span>${escapeHtml(humanRefLabel(r))}</span>`)
      .join(renderInlineArrowSvg(false));
    bodyHtml = `
      <p class="il-detail-body il-detail-chain-head"><strong>${escapeHtml(chain.name)}</strong> <span class="il-detail-rel">${escapeHtml(chain.rel)}</span></p>
      <div class="il-detail-chain-seq">${seq}</div>
    `;
  } else if (artifact?.kind === "xref") {
    bodyHtml = `
      <div class="il-detail-chain-seq">
        <span>${escapeHtml(humanRefLabel(artifact.from))}</span>
        ${renderInlineArrowSvg(artifact.bidirectional)}
        <span>${escapeHtml(humanRefLabel(artifact.to))}</span>
        <span class="il-detail-rel">${escapeHtml(artifact.rel)}</span>
      </div>
    `;
  } else if (artifact?.kind === "read") {
    const parts = [`Read on ${artifact.date}`];
    if (artifact.plan) parts.push(`plan ${artifact.plan}`);
    if (artifact.tr) parts.push(artifact.tr);
    bodyHtml = `<p class="il-detail-body">${escapeHtml(parts.join(" · "))}</p>`;
  } else {
    bodyHtml = `<p class="il-detail-body">${renderResultSummaryHtml(item)}</p>`;
  }

  const tags = artifact && "tags" in artifact ? artifact.tags : [];
  const tagsHtml =
    tags.length > 0
      ? `<span class="il-detail-tags">${tags.map((t) => `<span>${escapeHtml(t)}</span>`).join("")}</span>`
      : "";

  const blame = artifact?.blame ?? chain?.blame ?? item.blame;
  let provHtml = "";
  if (blame) {
    if (blame.actorKind === "ai" && blame.status === "verified") {
      const verifier = formatActorDisplay(blame.verifiedBy);
      const verStamp = [verifier, blame.verifiedDate].filter(Boolean).join(" ");
      provHtml = `<span class="il-detail-prov" data-verified="true"><span class="il-ai-pill is-verified">${escapeHtml(formatActorDisplay(blame.by))}</span> · verified by ${escapeHtml(verStamp)}</span>`;
    } else if (blame.actorKind === "ai") {
      provHtml = `<span class="il-detail-prov" data-ai="true"><span class="il-ai-pill">${escapeHtml(formatActorDisplay(blame.by))} · proposed</span></span>`;
    } else {
      const dateStr = blame.date ?? item.date ?? "";
      provHtml = `<span class="il-detail-prov">${escapeHtml(formatActorDisplay(blame.by))}${dateStr ? ` · ${escapeHtml(dateStr)}` : ""}</span>`;
    }
  }

  const startLine = artifact?.line ?? chain?.line ?? item.sourceLine ?? null;
  const endLine = artifact?.endLine ?? chain?.endLine ?? startLine;
  const lineBadge =
    startLine !== null
      ? `<span class="il-detail-line">${
          endLine && endLine > startLine
            ? `L${String(startLine).padStart(2, "0")}–${String(endLine).padStart(2, "0")}`
            : `L${String(startLine).padStart(2, "0")}`
        }</span>`
      : "";

  return `
    <div class="il-result-detail">
      ${bodyHtml}
      <div class="il-detail-meta">
        <div class="il-detail-meta-left">
          ${tagsHtml}
          ${provHtml}
        </div>
        ${lineBadge}
      </div>
    </div>
  `;
}

export function renderHighlightedTokens(tokens: readonly HighlightToken[]): string {
  if (tokens.length === 0) return " ";
  return tokens
    .map((tok) => {
      const safe = escapeHtml(tok.text);
      if (tok.kind === "plain") return safe;
      return `<span class="il-tok-${tok.kind}">${safe}</span>`;
    })
    .join("");
}

export function renderHighlightedLine(line: string): string {
  if (!line.trim()) return " ";
  return renderHighlightedTokens(tokenizeScriptLine(line));
}

export function renderHighlightedQueryHtml(query: string): string {
  if (!query) return " ";
  return renderHighlightedTokens(tokenizeQueryInput(query));
}

export function renderHighlightedProvenanceLine(line: string): string {
  return line
    .split(/(by ai:[a-z0-9._-]+|verified human:[a-z0-9._-]+\s+\d{4}-\d{2}-\d{2})/i)
    .map((part) => {
      if (/^by ai:/i.test(part)) {
        return `<mark class="il-prov-chip il-prov-chip--ai">${escapeHtml(part)}</mark>`;
      }
      if (/^verified human:/i.test(part)) {
        return `<mark class="il-prov-chip il-prov-chip--ok">${escapeHtml(part)}</mark>`;
      }
      return renderHighlightedLine(part);
    })
    .join("");
}

export function renderHighlightedScriptHtml(source: string): string {
  const lines = tokenizeScript(source);
  const html = lines
    .map((tokens) =>
      tokens
        .map((tok) => {
          const safe = escapeHtml(tok.text);
          if (tok.kind === "plain") return safe;
          return `<span class="il-tok-${tok.kind}">${safe}</span>`;
        })
        .join(""),
    )
    .join("\n");
  return source.endsWith("\n") ? `${html}\n ` : html || " ";
}

export function buildAnatomyEditorHtml(source: string): string {
  return `
    <div class="il-anatomy-editor">
      <pre class="il-anatomy-highlight" aria-hidden="true" data-anatomy-highlight>${renderHighlightedScriptHtml(source)}</pre>
      <textarea
        class="il-anatomy-input"
        aria-label="Editable .leaf syntax example"
        spellcheck="false"
        autocomplete="off"
        autocapitalize="off"
        rows="3"
        data-anatomy-input
      >${escapeHtml(source)}</textarea>
    </div>
  `;
}

const SDK_KEYWORDS = new Set([
  "import", "from", "as", "use", "let", "val", "var", "const", "await", "async",
  "for", "in", "if", "else", "guard", "return", "match", "assert", "range", "len",
]);

export function renderHighlightedSdkCode(code: string, lang: SdkId): string {
  const hashComments = lang === "python";
  let out = "";
  let i = 0;
  const n = code.length;
  let prevSig = "";

  while (i < n) {
    const ch = code[i];
    if (/\s/.test(ch)) {
      const start = i;
      while (i < n && /\s/.test(code[i])) i++;
      out += code.slice(start, i);
      continue;
    }
    if ((hashComments && ch === "#") || (!hashComments && ch === "/" && code[i + 1] === "/")) {
      const start = i;
      while (i < n && code[i] !== "\n") i++;
      out += `<span class="il-tok-comment">${escapeHtml(code.slice(start, i))}</span>`;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const start = i;
      i++;
      while (i < n && code[i] !== "\n") {
        if (code[i] === "\\" && i + 1 < n) {
          i += 2;
          continue;
        }
        if (code[i] === quote) {
          i++;
          break;
        }
        i++;
      }
      out += `<span class="il-tok-string">${escapeHtml(code.slice(start, i))}</span>`;
      prevSig = "str";
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      while (i < n && /[A-Za-z0-9_]/.test(code[i])) i++;
      const word = code.slice(start, i);
      if (SDK_KEYWORDS.has(word) && prevSig !== ".") {
        out += `<span class="il-tok-kw">${escapeHtml(word)}</span>`;
      } else if (/^[A-Z][A-Za-z0-9_]*$/.test(word)) {
        out += `<span class="il-tok-ref">${escapeHtml(word)}</span>`;
      } else {
        out += escapeHtml(word);
      }
      prevSig = "id";
      continue;
    }
    if (/[{}()[\];,.:=]/.test(ch)) {
      out += `<span class="il-tok-op">${escapeHtml(ch)}</span>`;
      i++;
      prevSig = ch;
      continue;
    }
    out += escapeHtml(ch);
    i++;
  }
  return out;
}

export function buildDecadeRailHtml(activeFoldIndex: number, autoVal: "true" | "false"): string {
  return DECADE_FOLDS.map(
    (fold, idx) => `
          <button
            type="button"
            class="il-decade-btn"
            data-fold-index="${idx}"
            data-auto="${autoVal}"
            aria-pressed="${idx === activeFoldIndex ? "true" : "false"}"
            title="${escapeHtml(fold.year)} — ${escapeHtml(fold.label)}"
          >
            <span class="il-decade-num">${fold.index}</span>
            <span class="il-decade-year">${fold.year}</span>
            <span class="il-decade-short">${escapeHtml(fold.label)}</span>
            <span class="il-decade-bar" aria-hidden="true"><span class="il-decade-bar-fill"></span></span>
          </button>
        `,
  ).join("");
}

export function buildVerseStageHtml(snippet: VerseSnippet, hlActive: boolean): string {
  let verseHtml = escapeHtml(snippet.text);
  if (snippet.highlightPhrase && hlActive) {
    const escapedPhrase = escapeHtml(snippet.highlightPhrase);
    const cls = snippet.highlightStyle === "blue" ? "il-hl il-hl-blue" : "il-hl il-hl-gold";
    verseHtml = verseHtml.replace(escapedPhrase, `<mark class="${cls}">${escapedPhrase}</mark>`);
  }
  return `
      <div class="il-verse-head">
        <span class="il-verse-title">
          <span>${escapeHtml(snippet.title)}</span>
          <span class="il-verse-tr">${escapeHtml(snippet.translation)}</span>
        </span>
      </div>
      <p class="il-verse-text">${verseHtml}</p>
    `;
}

export function buildWorkbenchFooterHtml(): string {
  return `
        <div class="il-account-left">
          <span class="il-live-pill" title="Runs locally in your browser via Rust WASM — zero account required">
            <span class="il-sync-dot" data-state="connected" aria-hidden="true"></span>
            <span>Live specimen · WASM</span>
          </span>
          <a class="il-bar-btn" href="/SPEC.md">SPEC.md</a>
          <a class="il-bar-btn il-bar-btn--soft" href="/vectors/v0.1.json">Vectors</a>
        </div>
        <div class="il-account-actions">
          <button type="button" class="il-btn-compose" data-action="toggle-composer">+ Note</button>
        </div>
      `;
}

export function buildSdkTabsHtml(activeSdkId: SdkId): string {
  return SDK_EXAMPLES.map(
    (sdk) => `
          <button
            type="button"
            class="il-preset-btn"
            data-sdk-id="${sdk.id}"
            aria-pressed="${sdk.id === activeSdkId ? "true" : "false"}"
          >${escapeHtml(sdk.label)}</button>
        `,
  ).join("");
}

export function buildAnatomyListHtml(activeId: string): string {
  return SYNTAX_ANATOMY.map(
    (item) => `
          <button
            type="button"
            class="il-anatomy-row"
            data-anatomy-id="${item.id}"
            aria-pressed="${item.id === activeId ? "true" : "false"}"
          >
            <span class="il-anatomy-token">${renderHighlightedLine(item.token)}</span>
            <span class="il-anatomy-desc">${escapeHtml(item.plainEnglish)}</span>
          </button>
        `,
  ).join("");
}

export function buildImportTabsHtml(activeSampleId: string, activeFilename: string): string {
  return IMPORT_SAMPLES.map((sample) => {
    const pressed =
      sample.id === activeSampleId &&
      (activeFilename === sample.filename ||
        (sample.id === "youversion" && activeFilename === "youversion-account.json"));
    return `
          <button
            type="button"
            class="il-preset-btn"
            data-import-sample="${sample.id}"
            aria-pressed="${pressed ? "true" : "false"}"
          >${renderImportSourceLogoSvg(sample.id)}<span>${escapeHtml(sample.label)}</span></button>
        `;
  }).join("");
}

export interface LandingSsrSlots {
  readonly decadeRailHtml?: string;
  readonly scriptCodeHtml?: string;
  readonly qbTargetOptionsHtml?: string;
  readonly qbScopeOptionsHtml?: string;
  readonly qbAuthorOptionsHtml?: string;
  readonly qbTagOptionsHtml?: string;
  readonly qbTargetActive?: string;
  readonly qbScopeActive?: string;
  readonly qbAuthorActive?: string;
  readonly qbTagActive?: string;
  readonly qlInputValue?: string;
  readonly qlHighlightHtml?: string;
  readonly queryCountText?: string;
  readonly verseStageHtml?: string;
  readonly resultsListHtml?: string;
  readonly accountBarHtml?: string;
  readonly sdkTabsHtml?: string;
  readonly sdkCodeHtml?: string;
  readonly sdkInstallText?: string;
  readonly sdkRuntimeNote?: string;
  readonly provSpecimenHtml?: string;
  readonly anatomyListHtml?: string;
  readonly anatomyDetailHtml?: string;
  readonly importTabsHtml?: string;
  readonly importFilename?: string;
  readonly importInputText?: string;
  readonly exportFilename?: string;
  readonly portOutputHtml?: string;
  readonly portStatsHtml?: string;
}

export function renderLandingShellHtml(slots: LandingSsrSlots = {}): string {
  const defaultSdk = SDK_EXAMPLES[0];
  return `
    <section class="il-hero" aria-label="Interleaf overview and live workbench">
      <div class="il-sheet-left il-surface-vermilion">
        ${renderCreaseBackgroundSvg()}
        <header class="il-left-top">
          <a class="il-brand-link" href="/landing" aria-label="Interleaf home">
            ${renderBrandMarkSvg("hero")}
            <span class="il-brand-name">INTERLEAF</span>
          </a>
          <a class="il-mobile-reader-link" href="/">Open Reader</a>
        </header>

        <div class="il-left-main">
          <div class="il-hero-copy">
            <h1 class="il-hero-title">Digital notes you can pass on.</h1>
            <p class="il-hero-lead">
              The last home for your Bible annotations outside a physical Bible. One open, plain-text <code>.leaf</code> file—readable in a hundred years, and built for any Bible app to import and export.
            </p>
            <div class="il-hero-actions">
              <a class="il-btn-primary" href="/">Open Web Reader</a>
              <a class="il-btn-outline-light" href="#integrate">Add .leaf to your app</a>
            </div>
          </div>
        </div>

        <div class="il-left-footer">
          <span>Plain UTF-8 text</span>
          <span class="il-dot-sep" aria-hidden="true">·</span>
          <span>85-book v11n</span>
          <span class="il-dot-sep" aria-hidden="true">·</span>
          <span>MIT open source</span>
        </div>
      </div>

      <div class="il-sheet-right il-surface-washi">
        <header class="il-right-top">
          <nav class="il-nav-links" aria-label="Page sections">
            <a class="il-nav-link" href="#syntax">Format</a>
            <a class="il-nav-link" href="#portability">Import</a>
            <a class="il-nav-link" href="#integrate">For Bible Apps</a>
            <a class="il-nav-link" href="#ecosystem">Ecosystem</a>
            <a class="il-nav-link" href="/docs">Docs</a>
          </nav>
          <a class="il-btn-reader" href="/">Open Reader</a>
        </header>

        <div class="il-right-stage">
          <nav class="il-decade-rail" aria-label="Sixty-year study timeline" data-decade-rail>${slots.decadeRailHtml ?? ""}</nav>

          <div class="il-workbench" id="workbench">
            <div class="il-script-pane" aria-label="Live synchronized .leaf plain-text file">
              <div class="il-script-meta">
                <div class="il-file-meta-group" data-file-meta>
                  <strong>dylan-bible.leaf</strong>
                  <span>Illustrative 60-yr file</span>
                </div>
                <div class="il-script-tools">
                  <button type="button" class="il-script-btn il-ico-btn" data-action="copy-leaf" aria-label="Copy .leaf" title="Copy .leaf">${renderCopyIconSvg()}</button>
                  <button type="button" class="il-script-btn il-ico-btn" data-action="download-leaf" aria-label="Download .leaf" title="Download .leaf">${renderDownloadIconSvg()}</button>
                </div>
              </div>
              <div class="il-script-code" role="region" aria-label="Live .leaf source code" tabindex="0" data-script-code>${slots.scriptCodeHtml ?? ""}</div>
            </div>

            <div class="il-ui-pane" aria-label="Interactive study and query workbench">
              <div class="il-qbuilder" aria-label="Visual query builder">
                <div class="il-qblocks-row">
                  <div class="il-qblocks">
                    <select class="il-qselect" aria-label="What to show" data-qb-target data-active="${slots.qbTargetActive ?? "true"}">${slots.qbTargetOptionsHtml ?? ""}</select>
                    <select class="il-qselect" aria-label="Passage scope" data-qb-scope data-active="${slots.qbScopeActive ?? "true"}">${slots.qbScopeOptionsHtml ?? ""}</select>
                    <select class="il-qselect" aria-label="Author filter" data-qb-author data-active="${slots.qbAuthorActive ?? "false"}">${slots.qbAuthorOptionsHtml ?? ""}</select>
                    <select class="il-qselect" aria-label="Tag filter" data-qb-tag data-active="${slots.qbTagActive ?? "false"}">${slots.qbTagOptionsHtml ?? ""}</select>
                  </div>
                  <div class="il-qmeta">
                    <span class="il-query-count" data-query-count>${escapeHtml(slots.queryCountText ?? "")}</span>
                    <button type="button" class="il-ql-toggle" data-action="toggle-ql-editor" aria-expanded="false" data-active="false">QL</button>
                  </div>
                </div>
                <div class="il-ql-editor" data-ql-editor hidden>
                  <div class="il-ql-field">
                    <div class="il-ql-highlight" aria-hidden="true" data-ql-highlight>${slots.qlHighlightHtml ?? ""}</div>
                    <input
                      type="text"
                      class="il-ql-input"
                      aria-label="Edit raw Interleaf query language expression"
                      spellcheck="false"
                      autocomplete="off"
                      value="${escapeHtml(slots.qlInputValue ?? "")}"
                      data-ql-input
                    />
                  </div>
                  <button type="button" class="il-ql-toggle il-ico-btn" data-action="reset-ql-editor" aria-label="Reset query" title="Reset query">${renderResetIconSvg()}</button>
                </div>
              </div>

              <div class="il-verse-stage" data-verse-stage>${slots.verseStageHtml ?? ""}</div>

              <div class="il-results-list" role="list" aria-label="Matching study artifacts" data-results-list>${slots.resultsListHtml ?? ""}</div>

              <div class="il-account-dock">
                <form class="il-inline-panel" data-note-composer hidden>
                  <div class="il-inline-panel-head">
                    <span>Add a margin note (saves live to .leaf specimen)</span>
                    <button type="button" class="il-link-btn il-ico-btn" data-action="close-composer" aria-label="Cancel" title="Cancel">${renderCloseIconSvg()}</button>
                  </div>
                  <div class="il-compose-grid">
                    <input
                      type="text"
                      class="il-compose-input il-compose-input--mono"
                      name="ref"
                      placeholder="Romans 8:1-2 or John 3:16"
                      aria-label="Bible verse reference"
                      required
                      data-compose-ref
                    />
                    <input
                      type="text"
                      class="il-compose-input il-compose-input--mono"
                      name="tag"
                      placeholder="#tag (optional)"
                      aria-label="Optional tag"
                      data-compose-tag
                    />
                  </div>
                  <div class="il-compose-row-bottom">
                    <input
                      type="text"
                      class="il-compose-input"
                      name="body"
                      placeholder="Write a margin note to store directly in plain text…"
                      aria-label="Margin note text"
                      required
                      data-compose-body
                    />
                    <button type="submit" class="il-btn-compose">Save to .leaf</button>
                  </div>
                  <div class="il-inline-notice" data-composer-error data-kind="error" hidden></div>
                </form>

                <div class="il-inline-notice" data-copy-status aria-live="polite" hidden></div>
              </div>
            </div>
          </div>
        </div>

        <div class="il-right-footer il-account-bar" data-account-bar>${slots.accountBarHtml ?? buildWorkbenchFooterHtml()}</div>
      </div>
    </section>

    <main>
      <section class="il-section il-surface-paper" id="syntax">
        <div class="il-wrap">
          <div class="il-section-head">
            <h2 class="il-h2">Simple syntax anyone can read in sixty seconds.</h2>
            <p class="il-sub">
              Six plain-text constructs anchored to canonical verse coordinates—legible to any reader in a text editor, and simple enough for any Bible app to parse in a weekend.
            </p>
          </div>

          <div class="il-anatomy-grid">
            <div class="il-anatomy-list" role="group" aria-label="Syntax constructs" data-anatomy-list>${slots.anatomyListHtml ?? ""}</div>
            <div class="il-anatomy-detail" data-anatomy-detail>${slots.anatomyDetailHtml ?? ""}</div>
          </div>
        </div>
      </section>

      <section class="il-provenance-band il-surface-vermilion" id="provenance" aria-label="Strict human and AI provenance">
        <div class="il-prov-grid">
          <div>
            <h2 class="il-prov-title">Your children always know which notes were yours.</h2>
            <p class="il-prov-copy">
              Every line declares its author. AI drafts stay <code>proposed</code> until a human stamps <code>verified</code>—preserving original attribution for your family and giving Bible apps a clean human–AI boundary.
            </p>
          </div>

          <div class="il-prov-specimen" data-prov-specimen>${slots.provSpecimenHtml ?? ""}</div>
        </div>
      </section>

      <section class="il-section il-surface-washi" id="portability">
        <div class="il-wrap">
          <div class="il-section-head">
            <h2 class="il-h2">Move your notes freely—zero lock-in.</h2>
            <p class="il-sub">
              Convert exports from YouVersion, Logos, Obsidian, or plain text into canonical <code>.leaf</code> or Markdown locally in WASM—powered by <code>interleaf-import</code>.
            </p>
          </div>

          <div class="il-port-bar">
            <div class="il-port-tabs il-port-tabs--sources" role="group" aria-label="Sample import sources" data-import-tabs>${slots.importTabsHtml ?? ""}</div>
            <div class="il-port-tabs il-port-tabs--outputs" role="group" aria-label="Output format" data-export-tabs>
              <button type="button" class="il-preset-btn" data-export-mode="leaf" aria-pressed="true">.leaf</button>
              <button type="button" class="il-preset-btn" data-export-mode="markdown" aria-pressed="false">Markdown</button>
            </div>
          </div>

          <div class="il-yv-review" data-yv-review hidden></div>

          <div class="il-port-grid">
            <div class="il-port-col">
              <div class="il-port-col-head">
                <span class="il-port-filename" data-import-filename>${escapeHtml(slots.importFilename ?? "")}</span>
                <div class="il-port-head-actions">
                  <button
                    type="button"
                    class="il-mini-action"
                    data-action="connect-youversion"
                    data-yv-connect-btn
                    title="One-time OAuth import of your YouVersion notes and chapter highlights. Token is discarded immediately."
                    hidden
                  >${renderYouVersionConnectIconSvg()}<span data-yv-connect-label>Connect YouVersion</span></button>
                  <input
                    type="file"
                    accept=".txt,.md,.markdown,.note,.mark,.rmdoc,.png,.pdf,.epub,.jpg,.jpeg,.webp,.json,.csv,.tsv,.html,.htm,.jsonl,.leaf"
                    hidden
                    data-import-file-input
                  />
                  <button type="button" class="il-mini-action il-ico-btn" data-action="upload-import-file" aria-label="Upload file" title="Upload file">${renderUploadIconSvg()}</button>
                </div>
              </div>
              <div class="il-port-input-wrap" data-port-input-wrap data-hl-leaf="false">
                <pre class="il-port-input-hl" aria-hidden="true" data-port-input-hl></pre>
                <textarea
                  class="il-port-textarea"
                  aria-label="Source highlights or notes to convert into .leaf"
                  spellcheck="false"
                  data-import-input
                >${escapeHtml(slots.importInputText ?? "")}</textarea>
              </div>
              <div class="il-port-stats">
                <span data-import-hint>Local in WASM · paste or drop YouVersion, Logos, Obsidian, or plain text</span>
                <button type="button" class="il-link-btn il-ico-btn" data-action="reset-import-sample" aria-label="Reset sample" title="Reset sample">${renderResetIconSvg()}</button>
              </div>
            </div>

            <div class="il-port-col">
              <div class="il-port-col-head">
                <span class="il-port-filename" data-export-filename>${escapeHtml(slots.exportFilename ?? "converted-study.leaf")}</span>
                <div class="il-port-head-actions">
                  <button type="button" class="il-link-btn il-ico-btn" data-action="copy-converted" aria-label="Copy converted output" title="Copy">${renderCopyIconSvg()}</button>
                  <button type="button" class="il-mini-action il-ico-btn" data-action="download-converted" aria-label="Download converted file" title="Download">${renderDownloadIconSvg()}</button>
                </div>
              </div>
              <pre class="il-port-output" data-port-output>${slots.portOutputHtml ?? ""}</pre>
              <div class="il-port-stats" data-port-stats>${slots.portStatsHtml ?? ""}</div>
            </div>
          </div>
          <div class="il-inline-notice il-port-notice" data-port-notice hidden></div>
        </div>
      </section>

      <section class="il-section il-surface-paper" id="integrate">
        <div class="il-wrap">
          <div class="il-section-head">
            <h2 class="il-h2">Building a Bible app? Add .leaf in an afternoon.</h2>
            <p class="il-sub">
              Embed one zero-dependency engine across iOS, Android, Web, Rust, Python, or Go—ship <code>.leaf</code> import &amp; export today, and step into live OAuth &amp; API-key sync next.
            </p>
          </div>

          <div class="il-sdk-bar">
            <div class="il-port-tabs" role="group" aria-label="SDK platform" data-sdk-tabs>${slots.sdkTabsHtml ?? buildSdkTabsHtml(defaultSdk.id)}</div>
            <div class="il-port-tabs il-sdk-modes" role="group" aria-label="SDK operation" data-sdk-modes>
              <button type="button" class="il-preset-btn" data-sdk-mode="export" aria-pressed="true">Export .leaf</button>
              <button type="button" class="il-preset-btn" data-sdk-mode="import" aria-pressed="false">Import .leaf</button>
            </div>
          </div>

          <div class="il-sdk-grid">
            <div class="il-sdk-source">
              <div class="il-sdk-source-head">
                <span class="il-sdk-runtime" data-sdk-runtime>${escapeHtml(slots.sdkRuntimeNote ?? defaultSdk.runtimeNote)}</span>
                <button type="button" class="il-script-btn il-ico-btn" data-action="copy-sdk-snippet" aria-label="Copy SDK snippet" title="Copy code">${renderCopyIconSvg()}</button>
              </div>
              <pre class="il-sdk-code" data-sdk-code>${slots.sdkCodeHtml ?? renderHighlightedSdkCode(defaultSdk.exportCode, defaultSdk.id)}</pre>
              <div class="il-sdk-foot">
                <code data-sdk-install>${escapeHtml(slots.sdkInstallText ?? defaultSdk.install)}</code>
                <a class="il-sdk-doc-link" href="/docs/automate/build-a-client">Integration guide ${renderArrowUpRightIconSvg()}</a>
              </div>
            </div>

            <div class="il-ladder-panel" aria-label="Bible app adoption path">
              <div class="il-panel-head">Adoption path for Bible apps</div>
              <div class="il-ladder-stage">
                <div class="il-ladder-stage-head">
                  <span class="il-ladder-num">01 · SHIP TODAY</span>
                  <span class="il-ladder-status il-ladder-status--now">Part I v1.0-rc1</span>
                </div>
                <h3 class="il-ladder-title">File Import &amp; Export</h3>
                <p class="il-ladder-copy">
                  Read, write, format, validate (85-book <code>v11n: eng</code>), and 3-way merge <code>.leaf</code> files locally. Users trust apps they can leave—and switch cleanly into apps that import their notes.
                </p>
                <div class="il-ladder-links">
                  <a href="/docs/automate/build-a-client">SDK quickstart</a>
                  <span aria-hidden="true">·</span>
                  <a href="/SPEC.md">SPEC.md</a>
                  <span aria-hidden="true">·</span>
                  <a href="/vectors/v0.1.json">Conformance vectors</a>
                </div>
              </div>

              <div class="il-ladder-stage">
                <div class="il-ladder-stage-head">
                  <span class="il-ladder-num">02 · COMING NEXT</span>
                  <span class="il-ladder-status il-ladder-status--preview">Preview</span>
                </div>
                <h3 class="il-ladder-title">Live Sync via OAuth 2.1 &amp; API Keys</h3>
                <p class="il-ladder-copy">
                  Public cross-app syncing over <code>/v1/leaf</code> with scoped API keys, OAuth 2.1 + PKCE, <code>ETag</code>/<code>If-Match</code>, and WebSocket pokes. Adopt <code>.leaf</code> import/export today—turn on live sync later with zero schema rewrite.
                </p>
                <div class="il-ladder-links">
                  <a href="/docs/automate/live-sync">Live Sync preview</a>
                  <span aria-hidden="true">·</span>
                  <a href="/openapi.json">OpenAPI 3.1</a>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section class="il-section il-surface-washi" id="ecosystem">
        <div class="il-wrap">
          <div class="il-section-head">
            <h2 class="il-h2">Built on one open ecosystem.</h2>
            <p class="il-sub">
              Start with one plain-text <code>.leaf</code> file—add the open commentary library, web embed, local queries, or CLI only when you need them.
            </p>
          </div>

          <div class="il-eco-grid">
            <div class="il-eco-cell">
              <div class="il-eco-head">
                <h3 class="il-eco-title">Open .leaf Library</h3>
                <span class="il-eco-meta">54 packs · 0 errors</span>
              </div>
              <p class="il-eco-copy">
                Open-licensed commentaries, Church Fathers, Rashi, historic creeds, and 408k cross-references—ready as read-only <code>.leaf</code> packs or via keyless HTTP &amp; MCP.
              </p>
              <div class="il-eco-links">
                <a href="/docs/automate/library-api">API docs</a>
                <span aria-hidden="true">·</span>
                <a href="/ql">Live explorer</a>
                <span aria-hidden="true">·</span>
                <a href="https://github.com/dpshde/interleaf-library" rel="noreferrer">GitHub</a>
                <span aria-hidden="true">·</span>
                <a href="/library/catalog.json">catalog.json</a>
              </div>
            </div>

            <div class="il-eco-cell">
              <div class="il-eco-head">
                <h3 class="il-eco-title">Embed Widget</h3>
                <span class="il-eco-meta">&lt;interleaf-passage&gt;</span>
              </div>
              <p class="il-eco-copy">
                Framework-agnostic Web Component rendering plain <code>.leaf</code> over live Scripture via <code>interleaf-embed</code> and <code>@faith-tools/bible-sdk</code>.
              </p>
              <div class="il-eco-links">
                <a href="/docs/automate/embed">Embed docs</a>
                <span aria-hidden="true">·</span>
                <a href="https://github.com/dpshde/bible-app-starter" rel="noreferrer">Starter template</a>
              </div>
            </div>

            <div class="il-eco-cell">
              <div class="il-eco-head">
                <h3 class="il-eco-title">Part II Queries &amp; Rules</h3>
                <span class="il-eco-meta">~100 ms / 20k notes</span>
              </div>
              <p class="il-eco-copy">
                Optional local WASM <code>where</code> queries and Strong's marking rules across decades of notes without a database—never required for Part I import/export.
              </p>
              <div class="il-eco-links">
                <a href="/docs/query/queries">Query language</a>
                <span aria-hidden="true">·</span>
                <a href="/docs/query/rules">Declarative rules</a>
              </div>
            </div>

            <div class="il-eco-cell">
              <div class="il-eco-head">
                <h3 class="il-eco-title">Web Reader, CLI &amp; MCP</h3>
                <span class="il-eco-meta">MIT · local-first</span>
              </div>
              <p class="il-eco-copy">
                Calm Web and iOS reference readers proving the format end-to-end, plus one zero-CGo Go CLI/TUI, Capture, and local stdio or HTTP MCP server.
              </p>
              <div class="il-eco-links">
                <a href="/">Open Web Reader</a>
                <span aria-hidden="true">·</span>
                <a href="/docs/automate/cli">CLI &amp; TUI</a>
                <span aria-hidden="true">·</span>
                <a href="/docs/automate/agents">Agents &amp; MCP</a>
              </div>
            </div>
          </div>
        </div>
      </section>
    </main>

    <footer class="il-footer il-surface-paper">
      <div class="il-footer-inner">
        <div class="il-footer-brand">
          <a class="il-brand-link" href="/landing">
            ${renderBrandMarkSvg("footer")}
            <span class="il-brand-name">INTERLEAF</span>
          </a>
          <p class="il-footer-note">
            Named after historic interleaved Bibles. MIT open source · DPS Labs.
          </p>
        </div>

        <div class="il-footer-actions">
          <a class="il-btn-vermilion" href="/">Open Web Reader</a>
          <nav class="il-footer-links" aria-label="Project links">
            <a href="/docs/automate/build-a-client">For Bible Apps</a>
            <a href="/docs/automate/live-sync">Live Sync Preview</a>
            <a href="/docs/what-is-interleaf">.leaf Format</a>
            <a href="/docs">Docs</a>
            <a href="/SPEC.md">SPEC.md</a>
            <a href="/about">About</a>
            <a href="https://github.com/dpshde/interleaf" rel="noreferrer">GitHub</a>
          </nav>
        </div>
      </div>
    </footer>
  `;
}
