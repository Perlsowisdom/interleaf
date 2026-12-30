import { formatActorDisplay } from "../core/actor-display";
import { humanRefLabel, parseRef } from "../core/bible";
import { tokenizeScript } from "../core/highlight";
import { importToLeaf } from "../core/importers";
import { parseDocument, type Artifact } from "../core/parser";
import { evaluateQuery } from "../core/query";
import { initInterleafWasm } from "../core/wasm-bridge";
import {
  buildAnatomyListHtml,
  buildDecadeRailHtml,
  buildImportTabsHtml,
  buildSdkTabsHtml,
  buildVerseStageHtml,
  buildWorkbenchFooterHtml,
  escapeHtml,
  renderChevronSvg,
  renderHighlightedLine,
  renderHighlightedSdkCode,
  renderHighlightedTokens,
  renderLandingShellHtml,
  renderResetIconSvg,
  renderResultSummaryHtml,
} from "./landing-markup";
import {
  ILLUSTRATIVE_LEAF_SOURCE,
  IMPORT_SAMPLES,
  SDK_EXAMPLES,
  SYNTAX_ANATOMY,
  VERSE_SNIPPETS,
} from "./sample-data";

/**
 * Renders the complete initial landing page HTML at build time using the
 * single-source-of-truth Rust WASM engine (`interleaf-core`).
 *
 * Output matches `mountLandingPage()` 1:1 so client hydration attaches listeners
 * in place with zero DOM replacement and zero layout shift.
 */
export async function renderLandingSsrHtml(): Promise<string> {
  await initInterleafWasm();

  const activeSource = ILLUSTRATIVE_LEAF_SOURCE;
  const activeFoldIndex = 3; // 04 · 2026
  const qbTarget = "notes";
  const qbScope = "ROM";
  const activeQuery = "notes where ref in ROM";
  const activeRef = "ROM.8.1-2";
  const activeSourceLine = 6;

  const doc = parseDocument(activeSource);
  const result = evaluateQuery(activeQuery, doc, [], "BSB");

  // 1. Decade rail
  const decadeRailHtml = buildDecadeRailHtml(activeFoldIndex, "true");

  // 2. Query builder <select> options (exact match to renderQueryBlocks)
  const targets: readonly [string, string][] = [
    ["notes", "Notes"],
    ["marks", "Highlights"],
    ["artifacts", "All study"],
    ["chains", "Chains"],
    ["reads", "Reading log"],
  ];
  const qbTargetOptionsHtml = targets
    .map(([val, lbl]) => `<option value="${val}"${val === qbTarget ? " selected" : ""}>${lbl}</option>`)
    .join("");

  const scopes = new Map<string, string>([
    ["", "Anywhere"],
    ["ROM", "Romans"],
    ["ROM.8", "Romans 8"],
    ["ROM.5", "Romans 5"],
  ]);
  for (const art of doc.artifacts) {
    const refStr = "ref" in art ? art.ref : art.from;
    const book = refStr.split(".")[0];
    if (book && !scopes.has(book)) scopes.set(book, humanRefLabel(book));
  }
  const qbScopeOptionsHtml = Array.from(scopes.entries())
    .map(([val, lbl]) => `<option value="${escapeHtml(val)}"${val === qbScope ? " selected" : ""}>${escapeHtml(lbl)}</option>`)
    .join("");

  const authors = new Map<string, string>([
    ["", "Anyone"],
    ["human:dylan", "Dylan"],
    ["human:clara", "Clara"],
    ["ai-unverified", "Unverified AI"],
  ]);
  for (const art of doc.artifacts) {
    if (art.blame.actorKind === "human" && !authors.has(art.blame.by)) {
      authors.set(art.blame.by, formatActorDisplay(art.blame.by));
    }
  }
  const qbAuthorOptionsHtml = Array.from(authors.entries())
    .map(([val, lbl]) => `<option value="${escapeHtml(val)}"${val === "" ? " selected" : ""}>${escapeHtml(lbl)}</option>`)
    .join("");

  const tags = new Set<string>(["#justification", "#adoption", "#family", "#assurance"]);
  for (const art of doc.artifacts) {
    if ("tags" in art) {
      for (const t of art.tags) tags.add(t);
    }
  }
  const qbTagOptionsHtml = [
    `<option value="" selected>Any tag</option>`,
    ...Array.from(tags).map((t) => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`),
  ].join("");

  // 3. Verse stage
  const verseSnippet = VERSE_SNIPPETS[activeRef] ?? VERSE_SNIPPETS["ROM.8.1-2"];
  const verseStageHtml = buildVerseStageHtml(verseSnippet, true);

  // 4. Query results list
  const queryCountText = result.ok
    ? `${result.items.length} ${result.items.length === 1 ? "match" : "matches"}`
    : "editing…";

  const resultsListHtml = result.ok
    ? result.items
        .slice(0, 12)
        .map((item) => {
          const itemKey = `${item.kind}:${item.sourceLine ?? item.id}`;
          const dateLabel = item.date ?? item.blame?.date ?? "";
          const isAi = item.blame?.actorKind === "ai";
          const isVerified = item.blame?.status === "verified" && isAi;
          const aiLabel = formatActorDisplay(item.blame?.by, { compactAi: true }) || "ai";
          const provHtml = isAi
            ? isVerified
              ? `<span class="il-ai-pill is-verified">${escapeHtml(aiLabel)} ✓</span>`
              : `<span class="il-ai-pill">${escapeHtml(aiLabel)} · proposed</span><button type="button" class="il-inline-verify" data-action="verify-ai" data-verify-line="${item.sourceLine ?? ""}">Verify</button>`
            : escapeHtml(formatActorDisplay(item.blame?.by ?? "human:dylan"));
          const isSelected = item.sourceLine === activeSourceLine;
          return `
            <div class="il-result-item" role="listitem" data-expanded="false">
              <div
                class="il-result-row"
                role="button"
                tabindex="0"
                aria-expanded="false"
                data-res-key="${escapeHtml(itemKey)}"
                data-res-ref="${escapeHtml(item.ref)}"
                data-res-line="${item.sourceLine ?? ""}"
                data-selected="${isSelected ? "true" : "false"}"
              >
                <span class="il-res-date">${escapeHtml(dateLabel)}</span>
                <span class="il-res-ref">${escapeHtml(humanRefLabel(item.ref))}</span>
                <span class="il-res-summary">${renderResultSummaryHtml(item)}</span>
                <span class="il-res-prov" data-ai="${isAi && !isVerified ? "true" : "false"}" data-verified="${isVerified ? "true" : "false"}">
                  ${provHtml}
                </span>
                ${renderChevronSvg()}
              </div>
            </div>
          `;
        })
        .join("")
    : "";

  // 5. Tokenized .leaf script lines
  const hotLines = new Set<number>([activeSourceLine]);
  if (result.ok) {
    for (const item of result.items.slice(0, 6)) {
      if (item.sourceLine) hotLines.add(item.sourceLine);
    }
  }
  const tokenizedLines = tokenizeScript(activeSource);
  const scriptCodeHtml = tokenizedLines
    .map((tokens, i) => {
      const lineNum = i + 1;
      const hot = hotLines.has(lineNum);
      return `
            <div class="il-code-line" data-line="${lineNum}" data-hot="${hot ? "true" : "false"}" data-focus="false">
              <span class="il-ln">${String(lineNum).padStart(2, "0")}</span>
              <span class="il-code-text">${renderHighlightedTokens(tokens)}</span>
            </div>
          `;
    })
    .join("");

  // 6. SDK integration section (#integrate)
  const defaultSdk = SDK_EXAMPLES[0];
  const sdkTabsHtml = buildSdkTabsHtml(defaultSdk.id);
  const sdkCodeHtml = renderHighlightedSdkCode(defaultSdk.exportCode, defaultSdk.id);

  // 7. Provenance specimen (#provenance)
  const provLine = `xref <-> GAL.4.6 [rel quotes, by ai:gemini-4-neon, date 2026-02-18]`;
  const provLineHtml = provLine
    .split(/(by ai:[a-z0-9._-]+|verified human:[a-z0-9._-]+\s+\d{4}-\d{2}-\d{2})/i)
    .map((part) => {
      if (/^by ai:/i.test(part)) return `<mark class="il-prov-chip il-prov-chip--ai">${escapeHtml(part)}</mark>`;
      if (/^verified human:/i.test(part)) return `<mark class="il-prov-chip il-prov-chip--ok">${escapeHtml(part)}</mark>`;
      return renderHighlightedLine(part);
    })
    .join("");
  const provSpecimenHtml = `
      <div class="il-prov-state">
        <div class="il-prov-state-head">
          <span class="il-prov-label il-prov-label--ai">
            Proposed · AI Draft
          </span>
          <button type="button" class="il-mini-action" data-action="toggle-prov-demo" data-active="false" aria-label="Verify as dylan" title="Verify as dylan">
            <svg class="il-prov-check" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M2.25 6.25L4.75 8.75L9.75 3.25" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>Verify
          </button>
        </div>
        <code class="il-prov-code">${provLineHtml}</code>
      </div>
      <div class="il-prov-meta-line">
        <span>Original author: <code class="il-prov-author-ai">by ai:gemini-4-neon</code></span>
        <span class="il-prov-status" data-verified="false">Status: <strong>proposed</strong></span>
      </div>
    `;

  // 8. Syntax anatomy section (#syntax)
  const activeAnatomy = SYNTAX_ANATOMY[0];
  const anatomyListHtml = buildAnatomyListHtml(activeAnatomy.id);
  const anatomyInputHtml = activeAnatomy.sampleLine.includes("\n")
    ? `<textarea class="il-anatomy-input" aria-label="Editable .leaf syntax example" spellcheck="false" rows="3" data-anatomy-input>${escapeHtml(activeAnatomy.sampleLine)}</textarea>`
    : `<input type="text" class="il-anatomy-input il-anatomy-input--single" aria-label="Editable .leaf syntax line" spellcheck="false" value="${escapeHtml(activeAnatomy.sampleLine)}" data-anatomy-input />`;
  let anatomyAfterHtml = `<div class="il-after-meta">Valid .leaf line</div>`;
  const trimmedAnat = activeAnatomy.sampleLine.trim();
  if (trimmedAnat.startsWith("@")) {
    const ref = parseRef(trimmedAnat.slice(1));
    if (ref) {
      const snip = VERSE_SNIPPETS[ref.canonical];
      anatomyAfterHtml = `
            <div class="il-after-head">
              <span class="il-after-ref">${escapeHtml(humanRefLabel(ref.canonical))} <span class="il-verse-tr">${escapeHtml(ref.canonical)}</span></span>
              <span class="il-after-kind">canonical anchor</span>
            </div>
            ${snip ? `<p class="il-after-verse">${escapeHtml(snip.text)}</p>` : `<p class="il-after-meta">Validated offline across 85 books (v11n: eng).</p>`}
          `;
    }
  }
  const anatomyDetailHtml = `
        <div class="il-anatomy-stage">
          <div class="il-anatomy-stage-head">
            <span>.leaf source</span>
            <button type="button" class="il-link-btn il-ico-btn" data-action="reset-anatomy-draft" aria-label="Reset example" title="Reset example">${renderResetIconSvg()}</button>
          </div>
          <div class="il-anatomy-stage-body" data-anatomy-input-wrap>${anatomyInputHtml}</div>
        </div>
        <div class="il-anatomy-stage il-anatomy-stage--after">
          <div class="il-anatomy-stage-head">
            <span>Rendered view</span>
            <span class="il-anatomy-live-tag" data-anatomy-live-tag data-state="live">Live WASM</span>
          </div>
          <div class="il-anatomy-stage-body il-anatomy-after" data-anatomy-after data-ok="true">${anatomyAfterHtml}</div>
        </div>
      `;

  // 9. Portability converter section (#portability)
  const sample = IMPORT_SAMPLES[0];
  const importTabsHtml = buildImportTabsHtml(sample.id, sample.filename);
  const converted = importToLeaf(sample.content, {
    format: "auto",
    filename: sample.filename,
    by: "human:dylan",
  });
  const portOutputHtml = tokenizeScript(converted.source)
    .map((toks) => renderHighlightedTokens(toks))
    .join("\n");
  const marksLbl = `${converted.importedMarks} ${converted.importedMarks === 1 ? "highlight" : "highlights"}`;
  const notesLbl = `${converted.importedNotes} ${converted.importedNotes === 1 ? "note" : "notes"}`;
  const xrefsPart =
    converted.importedXrefs > 0
      ? ` · ${converted.importedXrefs} ${converted.importedXrefs === 1 ? "xref" : "xrefs"}`
      : "";
  const portStatsHtml = `
        <span>${escapeHtml(converted.format)} · ${marksLbl} · ${notesLbl}${xrefsPart}</span>
        <button type="button" class="il-btn-compose" data-action="merge-into-demo">Merge into demo .leaf</button>
      `;

  const innerHtml = renderLandingShellHtml({
    decadeRailHtml,
    scriptCodeHtml,
    qbTargetOptionsHtml,
    qbScopeOptionsHtml,
    qbAuthorOptionsHtml,
    qbTagOptionsHtml,
    qbTargetActive: "true",
    qbScopeActive: "true",
    qbAuthorActive: "false",
    qbTagActive: "false",
    qlInputValue: activeQuery,
    queryCountText,
    verseStageHtml,
    resultsListHtml,
    accountBarHtml: buildWorkbenchFooterHtml(),
    sdkTabsHtml,
    sdkCodeHtml,
    sdkInstallText: defaultSdk.install,
    sdkRuntimeNote: defaultSdk.runtimeNote,
    provSpecimenHtml,
    anatomyListHtml,
    anatomyDetailHtml,
    importTabsHtml,
    importFilename: sample.filename,
    importInputText: sample.content,
    exportFilename: "converted-study.leaf",
    portOutputHtml,
    portStatsHtml,
  });

  // Unused type import guard
  void (null as Artifact | null);

  return `<div class="il-landing" data-il-ssr="1">${innerHtml}</div>`;
}
