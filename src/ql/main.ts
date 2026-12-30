/**
 * Interleaf QL & Public Library API Workbench (`/ql`).
 *
 * - 0 ms client-side QL / ref / `.leaf` validation via single-source `interleaf_wasm.wasm`
 * - Shareable URLs (`?q=`, `?mode=`, `?packs=`, `?limit=`, `?tab=`)
 * - 5 endpoint modes (`query`, `passage`, `lexicon`, `interlinear`, `catalog`)
 * - 4 output tabs (`study`, `leaf`, `json`, `copy`)
 * - Collapsible Sumi Ink inline `.leaf` overlay drawer (`POST /v1/library/query`)
 */

import "./ql.css";
import { splitNoteEmphasis } from "../core/note-emphasis";
import { callWasm, initInterleafWasm, isWasmReady } from "../core/wasm-bridge";
import {
  buildCopySnippet,
  DEFAULT_OVERLAY_LEAF,
  escapeHtml,
  formatActorDisplay,
  getAgentSetup,
  highlightLeafSource,
  INTERLINEAR_PRESETS,
  LEXICON_PRESETS,
  PASSAGE_PRESETS,
  QUERY_PRESETS,
  type AgentSetupTab,
  type CopyLang,
  type OutputTab,
  type QlMode,
  type QlPreset,
  type SnippetContext,
} from "./presets";

interface QlResultItem {
  readonly kind: string;
  readonly id?: string;
  readonly ref: string;
  readonly toRef?: string | null;
  readonly title?: string;
  readonly snippet?: string;
  readonly rel?: string | null;
  readonly blame?: { readonly by?: string; readonly status?: string } | null;
  readonly groupKey?: string;
  readonly sourceFile?: string | null;
}

interface QlApiResponse {
  readonly ok?: boolean;
  readonly error?: string;
  readonly hint?: string;
  readonly query?: string;
  readonly target?: string;
  readonly groupBy?: string | null;
  readonly total?: number;
  readonly totalBeforeLimit?: number;
  readonly items?: readonly QlResultItem[];
  readonly groups?: readonly { readonly key: string; readonly count: number }[];
  readonly meta?: {
    readonly mode?: string;
    readonly r2Reads?: number;
    readonly elapsedMs?: number;
    readonly packsScanned?: number;
    readonly corpusLoaded?: boolean;
  };
  // Lexicon / Interlinear / Catalog fields
  readonly entry?: LexiconItem;
  readonly entries?: readonly LexiconItem[];
  readonly verses?: readonly InterlinearVerseItem[];
  readonly packs?: readonly CatalogPackItem[];
  readonly totals?: { readonly packs?: number; readonly notes?: number; readonly xrefs?: number; readonly chains?: number };
  readonly chaptersIndexed?: number;
}

interface LexiconItem {
  readonly code: string;
  readonly language: string;
  readonly lemma: string;
  readonly transliteration: string;
  readonly gloss: string;
  readonly definition: string;
  readonly derivation: string;
  readonly occurrences: number;
  readonly sampleRefs: readonly string[];
  readonly leafRule?: string;
}

interface InterlinearVerseItem {
  readonly ref: string;
  readonly bsb: string;
  readonly kjv: string;
  readonly tokens: readonly {
    readonly phrase: string;
    readonly strongs: string;
    readonly lemma?: string | null;
    readonly transliteration?: string | null;
    readonly gloss?: string | null;
  }[];
}

interface CatalogPackItem {
  readonly id: string;
  readonly category: string;
  readonly title: string;
  readonly author: string;
  readonly by: string;
  readonly description: string;
  readonly license: string;
  readonly notes: number;
  readonly xrefs: number;
  readonly chains: number;
}

const API_ORIGIN =
  typeof window !== "undefined" &&
  (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1")
    ? "https://interleaf.bible"
    : typeof window !== "undefined"
      ? window.location.origin
      : "https://interleaf.bible";

// DOM references
const mainInput = document.getElementById("ql-main-input") as HTMLInputElement;
const packsToggle = document.getElementById("ql-packs-toggle") as HTMLButtonElement;
const packsLabel = document.getElementById("ql-packs-label") as HTMLSpanElement;
const packsDrawer = document.getElementById("ql-packs-drawer") as HTMLDivElement;
const packsSearch = document.getElementById("ql-packs-search") as HTMLInputElement;
const packsCats = document.getElementById("ql-packs-cats") as HTMLDivElement;
const packsSelectedEl = document.getElementById("ql-packs-selected") as HTMLDivElement;
const packsListEl = document.getElementById("ql-packs-list") as HTMLDivElement;
const packsClearBtn = document.getElementById("ql-packs-clear") as HTMLButtonElement;
const packsApplyBtn = document.getElementById("ql-packs-apply") as HTMLButtonElement;
const langSelect = document.getElementById("ql-lang-select") as HTMLSelectElement;
const limitInput = document.getElementById("ql-limit-input") as HTMLInputElement;
const overlayToggle = document.getElementById("ql-overlay-toggle") as HTMLButtonElement;
const overlayDrawer = document.getElementById("ql-overlay-drawer") as HTMLDivElement;
const overlayTextarea = document.getElementById("ql-overlay-textarea") as HTMLTextAreaElement;
const overlayStatus = document.getElementById("ql-overlay-status") as HTMLSpanElement;
const overlayClear = document.getElementById("ql-overlay-clear") as HTMLButtonElement;
const overlaySample = document.getElementById("ql-overlay-sample") as HTMLButtonElement;
const copyMcpUrlBtn = document.getElementById("ql-copy-mcp-url") as HTMLButtonElement;
const agentToggleBtn = document.getElementById("ql-agent-toggle") as HTMLButtonElement;
const agentDrawer = document.getElementById("ql-agent-drawer") as HTMLDivElement;
const agentDescEl = document.getElementById("ql-agent-desc") as HTMLParagraphElement;
const agentCodeEl = document.getElementById("ql-agent-code") as HTMLPreElement;
const agentCopySnippetBtn = document.getElementById("ql-agent-copy-snippet") as HTMLButtonElement;
const agentTabBtns = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-agent-tab]"));
const runBtn = document.getElementById("ql-run-btn") as HTMLButtonElement;
const shareBtn = document.getElementById("ql-share-btn") as HTMLButtonElement;
const themeBtn = document.getElementById("ql-theme-btn") as HTMLButtonElement;
const validationBar = document.getElementById("ql-validation-bar") as HTMLDivElement;
const presetsEl = document.getElementById("ql-presets") as HTMLDivElement;
const telemetryEl = document.getElementById("ql-telemetry") as HTMLDivElement;

const panelStudy = document.getElementById("ql-panel-study") as HTMLDivElement;
const panelLeaf = document.getElementById("ql-panel-leaf") as HTMLDivElement;
const panelJson = document.getElementById("ql-panel-json") as HTMLDivElement;
const panelCopy = document.getElementById("ql-panel-copy") as HTMLDivElement;

const modeTabs = Array.from(document.querySelectorAll<HTMLButtonElement>(".ql-mode-tab"));
const viewTabs = Array.from(document.querySelectorAll<HTMLButtonElement>(".ql-view-tab"));

// State
let mode: QlMode = "query";
let activeTab: OutputTab = "study";
let copyLang: CopyLang = "curl";
let activePresetId: string | null = "g4309";
let activeGroupFilter: string | null = null;
let catalogCategoryFilter = "";
let selectedPacks = new Set<string>();
let catalogPacksCache: readonly CatalogPackItem[] | null = null;
let catalogPacksLoading = false;
let packsDrawerCategory = "";
let activeAgentTab: AgentSetupTab = "claude";
let lastData: QlApiResponse | null = null;
let lastStatus = 0;
let lastClientMs = 0;
let lastLeafText: string | null = null;
let lastSnippetCtx: SnippetContext | null = null;
let inflightAbort: AbortController | null = null;

function isOverlayActive(): boolean {
  return mode === "query" && !overlayDrawer.hidden && overlayTextarea.value.trim().length > 0;
}

function getPresetsForMode(m: QlMode): readonly QlPreset[] {
  if (m === "query") return QUERY_PRESETS;
  if (m === "passage") return PASSAGE_PRESETS;
  if (m === "lexicon") return LEXICON_PRESETS;
  if (m === "interlinear") return INTERLINEAR_PRESETS;
  return [];
}

function renderPresets(): void {
  const list = getPresetsForMode(mode);
  if (list.length === 0) {
    presetsEl.innerHTML = "";
    presetsEl.hidden = true;
    return;
  }
  presetsEl.hidden = false;
  presetsEl.innerHTML = list
    .map(
      (p) =>
        `<button type="button" class="ql-preset-chip" data-preset="${escapeHtml(p.id)}" data-active="${p.id === activePresetId}">${escapeHtml(p.label)}</button>`,
    )
    .join("");
}

function getSelectedPacksCsv(): string {
  return Array.from(selectedPacks).join(",");
}

function updatePacksTriggerUi(): void {
  const n = selectedPacks.size;
  if (n === 0) {
    packsLabel.textContent = "Packs (all)";
    packsToggle.dataset.active = "false";
  } else if (n === 1) {
    const only = Array.from(selectedPacks)[0];
    const meta = catalogPacksCache?.find((p) => p.id === only);
    const shortName = meta ? meta.title.slice(0, 14) : only.slice(0, 14);
    packsLabel.textContent = `${shortName} (1)`;
    packsToggle.dataset.active = "true";
  } else {
    packsLabel.textContent = `Packs (${n})`;
    packsToggle.dataset.active = "true";
  }
}

function setSelectedPacksFromCsv(csv: string): void {
  selectedPacks = new Set(
    csv
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  );
  updatePacksTriggerUi();
  if (!packsDrawer.hidden) renderPacksDrawer();
}

async function ensureCatalogPacks(): Promise<void> {
  if (catalogPacksCache || catalogPacksLoading) return;
  catalogPacksLoading = true;
  packsListEl.innerHTML = '<div class="ql-pack-opt-meta" style="padding:6px">Loading 54 packs…</div>';
  try {
    const res = await fetch(`${API_ORIGIN}/v1/library/catalog`);
    const json = (await res.json()) as QlApiResponse;
    catalogPacksCache = json.packs ?? [];
  } catch {
    catalogPacksCache = [];
  } finally {
    catalogPacksLoading = false;
    updatePacksTriggerUi();
    renderPacksDrawer();
  }
}

function renderPacksDrawer(): void {
  const cats = [
    { id: "", label: "All" },
    { id: "commentary", label: "Commentaries" },
    { id: "patristic", label: "Fathers" },
    { id: "creeds", label: "Creeds" },
    { id: "cross-references", label: "Cross-Refs" },
  ];
  packsCats.innerHTML = cats
    .map(
      (c) =>
        `<button type="button" class="ql-preset-chip" data-pack-cat="${c.id}" data-active="${packsDrawerCategory === c.id}">${c.label}</button>`,
    )
    .join("");

  const sel = Array.from(selectedPacks);
  if (sel.length > 0) {
    packsSelectedEl.hidden = false;
    packsSelectedEl.innerHTML = sel
      .map((id) => `<button type="button" class="ql-pack-tag" data-remove-pack="${escapeHtml(id)}" title="Remove ${escapeHtml(id)}">${escapeHtml(id)} ×</button>`)
      .join("");
  } else {
    packsSelectedEl.hidden = true;
    packsSelectedEl.innerHTML = "";
  }

  if (!catalogPacksCache) {
    void ensureCatalogPacks();
    return;
  }

  const q = packsSearch.value.trim().toLowerCase();
  const filtered = catalogPacksCache.filter((p) => {
    if (packsDrawerCategory && p.category !== packsDrawerCategory) return false;
    if (!q) return true;
    return `${p.id} ${p.title} ${p.author} ${p.category}`.toLowerCase().includes(q);
  });

  if (filtered.length === 0) {
    packsListEl.innerHTML = '<div class="ql-pack-opt-meta" style="padding:6px">No packs match filter.</div>';
    return;
  }

  packsListEl.innerHTML = filtered
    .map((p) => {
      const checked = selectedPacks.has(p.id);
      const count = p.notes + p.xrefs + p.chains;
      const countStr = count >= 1000 ? `${(count / 1000).toFixed(1)}k` : String(count);
      return `<label class="ql-pack-opt" data-checked="${checked}">
        <input type="checkbox" data-pack-check="${escapeHtml(p.id)}" ${checked ? "checked" : ""} />
        <span class="ql-pack-opt-body">
          <span class="ql-pack-opt-title">${escapeHtml(p.title)}</span>
          <span class="ql-pack-opt-meta">${escapeHtml(p.category)} · ${countStr}</span>
        </span>
      </label>`;
    })
    .join("");
}

function renderAgentSetup(): void {
  for (const btn of agentTabBtns) {
    btn.setAttribute("aria-selected", String(btn.dataset.agentTab === activeAgentTab));
  }
  const setup = getAgentSetup(activeAgentTab, API_ORIGIN);
  agentDescEl.textContent = setup.desc;
  agentCodeEl.textContent = setup.code;
}

function syncModeChrome(): void {
  for (const btn of modeTabs) {
    btn.setAttribute("aria-selected", String(btn.dataset.mode === mode));
  }
  const showPacks = mode === "query" || mode === "passage";
  const showLimit = mode === "query" || mode === "passage" || mode === "lexicon";
  const showOverlay = mode === "query";
  const showLang = mode === "lexicon";

  packsToggle.hidden = !showPacks;
  if (!showPacks) {
    packsDrawer.hidden = true;
    packsToggle.setAttribute("aria-expanded", "false");
  }
  limitInput.hidden = !showLimit;
  overlayToggle.hidden = !showOverlay;
  langSelect.hidden = !showLang;
  if (!showOverlay) {
    overlayDrawer.hidden = true;
    overlayToggle.setAttribute("aria-expanded", "false");
  }

  const placeholders: Record<QlMode, string> = {
    query: 'notes where ref in (ACT.4, ROM.8, 1CO.2, EPH.1) and strongs = G4309 group by by',
    passage: "ROM.8.28 or Romans 8:28-30",
    lexicon: "G4309, H2617, or search keyword (e.g. grace, chesed)",
    interlinear: "ROM.8.28-30 or John 1:1-5",
    catalog: "Filter 54 packs (e.g. calvin, augustine, rashi, creed, tsk)...",
  };
  mainInput.placeholder = placeholders[mode];

  // Disable `.leaf` output tab when mode doesn't emit `.leaf`
  const leafTabBtn = viewTabs.find((b) => b.dataset.tab === "leaf");
  if (leafTabBtn) {
    const supportsLeaf = mode === "query" || mode === "passage";
    leafTabBtn.hidden = !supportsLeaf;
    if (!supportsLeaf && activeTab === "leaf") {
      setOutputTab("study");
    }
  }
  renderPresets();
  validateInputLocally();
}

function setOutputTab(tab: OutputTab): void {
  activeTab = tab;
  for (const btn of viewTabs) {
    btn.setAttribute("aria-selected", String(btn.dataset.tab === tab));
  }
  panelStudy.hidden = tab !== "study";
  panelLeaf.hidden = tab !== "leaf";
  panelJson.hidden = tab !== "json";
  panelCopy.hidden = tab !== "copy";

  if (tab === "leaf" && lastLeafText === null && lastSnippetCtx && (mode === "query" || mode === "passage")) {
    void fetchLeafView();
  }
  if (tab === "copy") renderCopyPanel();
  syncUrlState();
}

function validateInputLocally(): boolean {
  const raw = mainInput.value.trim();
  if (!isWasmReady()) {
    validationBar.innerHTML = "<span>Loading WASM validator…</span>";
    return true;
  }

  if (mode === "catalog") {
    validationBar.innerHTML = '<span class="ql-val-ok">54 open-licensed packs · 1,338 chapter shards · 13,282 Strong’s entries</span>';
    return true;
  }

  if (!raw) {
    validationBar.innerHTML = "<span>Enter a query or pick a preset below.</span>";
    return false;
  }

  if (mode === "query") {
    let parts = JSON.parse(callWasm("wasm_parse_query_parts", raw)) as {
      ok: boolean;
      target: string;
      whereExpr: string;
      groupBy: string | null;
    };
    let lifted = "";
    if (!parts.ok) {
      lifted = callWasm("wasm_lift_query", raw).trim();
      if (lifted) {
        parts = JSON.parse(callWasm("wasm_parse_query_parts", lifted)) as typeof parts;
      }
    }
    if (!parts.ok) {
      validationBar.innerHTML =
        '<span class="ql-val-err">E016 · Invalid QL syntax — expected <code>&lt;target&gt; where &lt;expr&gt; [group by ...] [limit N]</code></span>';
      return false;
    }
    if (parts.whereExpr) {
      const whereErr = callWasm("wasm_validate_where", parts.whereExpr).trim();
      if (whereErr) {
        validationBar.innerHTML = `<span class="ql-val-err">E016 · ${escapeHtml(whereErr)}</span>`;
        return false;
      }
    }
    const methodLabel = isOverlayActive() ? "POST /v1/library/query" : "GET /v1/library/query (edge-cached)";
    const liftHint = lifted ? ` · lifted → <code>${escapeHtml(lifted)}</code>` : "";
    validationBar.innerHTML = `<span class="ql-val-ok">Valid QL (${escapeHtml(parts.target)})</span><span>${methodLabel}${liftHint} · ⌘↵ to run</span>`;
    return true;
  }

  if (mode === "passage" || mode === "interlinear") {
    const parsed = JSON.parse(callWasm("wasm_parse_ref", raw)) as { canonical?: string } | null;
    if (!parsed || !parsed.canonical) {
      validationBar.innerHTML =
        '<span class="ql-val-err">Unrecognized Scripture reference — try <code>ROM.8.28</code> or <code>Romans 8:28-30</code></span>';
      return false;
    }
    validationBar.innerHTML = `<span class="ql-val-ok">Canonical ref: ${escapeHtml(parsed.canonical)}</span><span>⌘↵ to run</span>`;
    return true;
  }

  if (mode === "lexicon") {
    const isCode = /^[GH]0*\d{1,5}$/i.test(raw);
    validationBar.innerHTML = isCode
      ? `<span class="ql-val-ok">Direct Strong’s lookup: ${escapeHtml(raw.toUpperCase())}</span>`
      : `<span class="ql-val-ok">Lexicon search across 13,282 Hebrew &amp; Greek entries</span>`;
    return true;
  }

  return true;
}

function validateOverlayLocally(): void {
  const src = overlayTextarea.value;
  if (!src.trim()) {
    overlayStatus.textContent = "POST /v1/library/query · empty overlay (uses GET)";
    validateInputLocally();
    return;
  }
  if (!isWasmReady()) return;
  const parsed = JSON.parse(callWasm("wasm_parse_document", src)) as {
    artifacts: unknown[];
    chains: unknown[];
    diagnostics: { severity: string; line: number; code: string; message: string }[];
  };
  const errs = parsed.diagnostics.filter((d) => d.severity === "error");
  if (errs.length > 0) {
    overlayStatus.innerHTML = `<span class="ql-val-err">L${errs[0].line} ${escapeHtml(errs[0].code)}: ${escapeHtml(errs[0].message)}</span>`;
  } else {
    overlayStatus.innerHTML = `<span class="ql-val-ok">Valid .leaf (${parsed.artifacts.length} artifact${parsed.artifacts.length === 1 ? "" : "s"})</span> · POST /v1/library/query`;
  }
  validateInputLocally();
}

function buildRequestSpec(forceLeaf = false): SnippetContext {
  const raw = mainInput.value.trim();
  const packs = getSelectedPacksCsv();
  const limit = Math.min(500, Math.max(1, Number(limitInput.value) || 100));
  const lang = langSelect.value;
  const overlayLeaf = isOverlayActive() ? overlayTextarea.value : "";

  if (mode === "query") {
    if (overlayLeaf) {
      const packsArr = packs
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const postPayload: Record<string, unknown> = {
        query: raw,
        ...(packsArr.length > 0 ? { packs: packsArr } : {}),
        leaf: overlayLeaf,
        limit,
        ...(forceLeaf ? { format: "leaf" } : {}),
      };
      return {
        origin: API_ORIGIN,
        mode,
        input: raw,
        packs,
        limit,
        lang,
        overlayLeaf,
        endpointUrl: `${API_ORIGIN}/v1/library/query`,
        isPost: true,
        postPayload,
      };
    }
    const u = new URL(`${API_ORIGIN}/v1/library/query`);
    u.searchParams.set("q", raw);
    if (packs) u.searchParams.set("packs", packs);
    if (limit) u.searchParams.set("limit", String(limit));
    if (forceLeaf) u.searchParams.set("format", "leaf");
    return {
      origin: API_ORIGIN,
      mode,
      input: raw,
      packs,
      limit,
      lang,
      overlayLeaf: "",
      endpointUrl: u.toString(),
      isPost: false,
      postPayload: null,
    };
  }

  if (mode === "passage") {
    const u = new URL(`${API_ORIGIN}/v1/library/passage/${encodeURIComponent(raw || "ROM.8.28")}`);
    if (packs) u.searchParams.set("packs", packs);
    if (limit) u.searchParams.set("limit", String(limit));
    if (forceLeaf) u.searchParams.set("format", "leaf");
    return {
      origin: API_ORIGIN,
      mode,
      input: raw || "ROM.8.28",
      packs,
      limit,
      lang,
      overlayLeaf: "",
      endpointUrl: u.toString(),
      isPost: false,
      postPayload: null,
    };
  }

  if (mode === "lexicon") {
    const isCode = /^[GH]0*\d{1,5}$/i.test(raw);
    const u = isCode
      ? new URL(`${API_ORIGIN}/v1/library/lexicon/${encodeURIComponent(raw.toUpperCase())}`)
      : new URL(`${API_ORIGIN}/v1/library/lexicon`);
    if (!isCode) {
      if (raw) u.searchParams.set("q", raw);
      if (lang) u.searchParams.set("lang", lang);
      if (limit) u.searchParams.set("limit", String(Math.min(100, limit)));
    }
    return {
      origin: API_ORIGIN,
      mode,
      input: raw,
      packs: "",
      limit,
      lang,
      overlayLeaf: "",
      endpointUrl: u.toString(),
      isPost: false,
      postPayload: null,
    };
  }

  if (mode === "interlinear") {
    const ref = raw || "ROM.8.28";
    const u = new URL(`${API_ORIGIN}/v1/library/interlinear/${encodeURIComponent(ref)}`);
    return {
      origin: API_ORIGIN,
      mode,
      input: ref,
      packs: "",
      limit,
      lang: "",
      overlayLeaf: "",
      endpointUrl: u.toString(),
      isPost: false,
      postPayload: null,
    };
  }

  // catalog
  const u = new URL(`${API_ORIGIN}/v1/library/catalog`);
  if (raw) u.searchParams.set("q", raw);
  if (catalogCategoryFilter) u.searchParams.set("category", catalogCategoryFilter);
  return {
    origin: API_ORIGIN,
    mode,
    input: raw,
    packs: "",
    limit,
    lang: "",
    overlayLeaf: "",
    endpointUrl: u.toString(),
    isPost: false,
    postPayload: null,
  };
}

function syncUrlState(): void {
  const u = new URL(window.location.href);
  u.search = "";
  if (mode !== "query") u.searchParams.set("mode", mode);
  const raw = mainInput.value.trim();
  if (raw) u.searchParams.set("q", raw);
  const packsCsv = getSelectedPacksCsv();
  if (packsCsv && (mode === "query" || mode === "passage")) {
    u.searchParams.set("packs", packsCsv);
  }
  if (langSelect.value && mode === "lexicon") {
    u.searchParams.set("lang", langSelect.value);
  }
  if (activeTab !== "study") u.searchParams.set("tab", activeTab);
  window.history.replaceState(null, "", u.pathname + u.search);
}

type QlRunOrigin = "ql-boot" | "ql-preset" | "ql-custom" | "ql-url";

function trackQlUi(action: string, detail?: string): void {
  if (
    typeof window === "undefined" ||
    window.location.hostname === "localhost" ||
    window.location.hostname === "127.0.0.1"
  ) {
    return;
  }
  try {
    const u = new URL(`${API_ORIGIN}/v1/library/event`);
    u.searchParams.set("a", action);
    if (detail) u.searchParams.set("d", detail);
    if (navigator.sendBeacon && navigator.sendBeacon(u.toString())) return;
    void fetch(u.toString(), { method: "POST", keepalive: true }).catch(() => {});
  } catch {
    // Never block UI on telemetry errors
  }
}

async function runActiveQuery(runOrigin: QlRunOrigin = "ql-custom"): Promise<void> {
  if (!validateInputLocally() && mode !== "catalog") return;

  if (inflightAbort) inflightAbort.abort();
  inflightAbort = new AbortController();

  activeGroupFilter = null;
  lastLeafText = null;
  const spec = buildRequestSpec(false);
  lastSnippetCtx = spec;
  syncUrlState();

  telemetryEl.textContent = spec.isPost ? "POST running…" : "GET running…";
  panelStudy.innerHTML = '<div class="ql-notice">Querying Interleaf edge…</div>';
  renderCopyPanel();

  const t0 = performance.now();
  try {
    const res = await fetch(
      spec.endpointUrl,
      spec.isPost
        ? {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Accept: "application/json",
              "X-Interleaf-Source": runOrigin,
            },
            body: JSON.stringify(spec.postPayload),
            signal: inflightAbort.signal,
          }
        : {
            method: "GET",
            headers: {
              Accept: "application/json",
              "X-Interleaf-Source": runOrigin,
            },
            signal: inflightAbort.signal,
          },
    );
    lastClientMs = Math.round(performance.now() - t0);
    lastStatus = res.status;
    lastData = (await res.json()) as QlApiResponse;
    updateTelemetry(res);
    renderStudyPanel();
    renderJsonPanel();
    if (activeTab === "leaf") {
      void fetchLeafView(runOrigin);
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") return;
    telemetryEl.textContent = "Network error";
    panelStudy.innerHTML = `<div class="ql-notice ql-notice-err">Request failed: ${escapeHtml(String(err))}</div>`;
  }
}

async function fetchLeafView(runOrigin: QlRunOrigin = "ql-custom"): Promise<void> {
  if (mode !== "query" && mode !== "passage") return;
  const spec = buildRequestSpec(true);
  panelLeaf.innerHTML = '<div class="ql-pre hl-comment">Loading canonical .leaf…</div>';
  try {
    const res = await fetch(
      spec.endpointUrl,
      spec.isPost
        ? {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Accept: "text/plain",
              "X-Interleaf-Source": runOrigin,
            },
            body: JSON.stringify(spec.postPayload),
          }
        : {
            method: "GET",
            headers: {
              Accept: "text/plain",
              "X-Interleaf-Source": runOrigin,
            },
          },
    );
    lastLeafText = await res.text();
    renderLeafPanel();
  } catch (err) {
    panelLeaf.innerHTML = `<div class="ql-pre hl-anchor">Failed to fetch .leaf: ${escapeHtml(String(err))}</div>`;
  }
}

function updateTelemetry(res: Response): void {
  const parts: string[] = [];
  parts.push(`HTTP ${res.status}`);
  const meta = lastData?.meta;
  if (meta?.mode) parts.push(meta.mode);
  if (typeof meta?.r2Reads === "number") parts.push(`${meta.r2Reads} R2 read${meta.r2Reads === 1 ? "" : "s"}`);
  if (typeof meta?.packsScanned === "number" && meta.packsScanned > 0) parts.push(`${meta.packsScanned} packs`);
  if (typeof lastData?.totalBeforeLimit === "number") {
    parts.push(`${lastData.totalBeforeLimit.toLocaleString()} hits`);
  } else if (Array.isArray(lastData?.verses)) {
    parts.push(`${lastData.verses.length} verses`);
  } else if (Array.isArray(lastData?.entries)) {
    parts.push(`${lastData.entries.length} entries`);
  } else if (Array.isArray(lastData?.packs)) {
    parts.push(`${lastData.packs.length} packs`);
  }
  const srvMs = typeof meta?.elapsedMs === "number" ? `${meta.elapsedMs} ms worker` : null;
  parts.push(srvMs ? `${srvMs} · ${lastClientMs} ms net` : `${lastClientMs} ms`);
  const cfCache = res.headers.get("cf-cache-status");
  if (cfCache) parts.push(`edge ${cfCache}`);
  telemetryEl.textContent = parts.join(" · ");
}

const ARROW_SVG =
  '<svg width="12" height="12" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true"><path d="M221.66,133.66l-72,72a8,8,0,0,1-11.32-11.32L196.69,136H40a8,8,0,0,1,0-16H196.69L138.34,61.66a8,8,0,0,1,11.32-11.32l72,72A8,8,0,0,1,221.66,133.66Z"/></svg>';

function routeBibleUrl(ref: string): string {
  return `https://route.bible/${encodeURIComponent(ref.trim().toLowerCase())}`;
}

function linkifyWikiRefs(escapedText: string): string {
  return escapedText.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, rawRef: string, rawLabel?: string) => {
    const cleanRef = rawRef.trim();
    if (!cleanRef) return _m;
    const label = (rawLabel ?? cleanRef).trim();
    return `<a class="ql-wiki-ref" href="${routeBibleUrl(cleanRef)}" target="_blank" rel="noopener" title="Open ${cleanRef} in route.bible">${label}</a>`;
  });
}

function formatInlineMarkdown(raw: string): string {
  return splitNoteEmphasis(raw)
    .map((seg) => {
      if (seg.kind === "marker") return "";
      const linked = linkifyWikiRefs(escapeHtml(seg.text));
      if (seg.kind === "bold") return `<strong>${linked}</strong>`;
      if (seg.kind === "italic") return `<em>${linked}</em>`;
      if (seg.kind === "bold-italic") return `<strong><em>${linked}</em></strong>`;
      return linked;
    })
    .join("");
}

function renderChainBody(item: QlResultItem, idx: number): string {
  const rawSteps = (item.snippet || "")
    .split(/\s*->\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
  const truncated = rawSteps.length > 0 && (rawSteps[rawSteps.length - 1] === "..." || rawSteps[rawSteps.length - 1] === "…");
  const steps = rawSteps.filter((s) => s !== "..." && s !== "…");
  const multiUrl =
    steps.length > 0
      ? `https://route.bible/${steps
          .slice(0, 12)
          .map((s) => encodeURIComponent(s.toLowerCase()))
          .join(";")}`
      : "";

  const renderNode = (step: string, isFirst: boolean) =>
    `<span class="ql-chain-step">${isFirst ? "" : `<span class="ql-chain-arrow" aria-hidden="true">${ARROW_SVG}</span>`}<a class="ql-chain-node" href="${routeBibleUrl(step)}" target="_blank" rel="noopener">${escapeHtml(step)}</a></span>`;

  const VISIBLE_LIMIT = 12;
  const headNodes = steps.slice(0, VISIBLE_LIMIT).map((s, i) => renderNode(s, i === 0)).join("");
  const tailSteps = steps.slice(VISIBLE_LIMIT);
  const tailHtml =
    tailSteps.length > 0
      ? `<span class="ql-chain-extra" data-chain-extra="${idx}" hidden>${tailSteps.map((s) => renderNode(s, false)).join("")}</span>`
      : "";
  const moreBadge = truncated ? `<span class="ql-chain-more" title="View full chain in .leaf tab">…</span>` : "";

  const headBar = `<div class="ql-chain-head">
    ${item.title ? `<div class="ql-chain-title">${formatInlineMarkdown(item.title)}</div>` : ""}
    <div class="ql-chain-meta">
      <span>${steps.length}${truncated ? "+" : ""} links</span>
      ${multiUrl ? `<a class="ql-chain-open" href="${multiUrl}" target="_blank" rel="noopener">Open in route.bible ↗</a>` : ""}
    </div>
  </div>`;

  const expandBtn =
    tailSteps.length > 0
      ? `<button type="button" class="ql-expand-btn" data-chain-expand="${idx}" data-more-count="${tailSteps.length}">Show +${tailSteps.length} more links</button>`
      : "";

  return `${headBar}<div class="ql-chain-flow">${headNodes}${tailHtml}${moreBadge}</div>${expandBtn}`;
}

function renderStudyPanel(): void {
  if (!lastData) return;
  if (lastStatus >= 400 || lastData.ok === false) {
    const hint = lastData.hint ? `<p style="margin:8px 0 0;color:var(--ql-ink-soft)">${escapeHtml(lastData.hint)}</p>` : "";
    panelStudy.innerHTML = `<div class="ql-notice ql-notice-err"><strong>HTTP ${lastStatus}</strong> — ${escapeHtml(lastData.error ?? "Request error")}${hint}</div>`;
    return;
  }

  if (mode === "lexicon") {
    renderLexiconStudy(lastData);
    return;
  }
  if (mode === "interlinear") {
    renderInterlinearStudy(lastData);
    return;
  }
  if (mode === "catalog") {
    renderCatalogStudy(lastData);
    return;
  }

  // Query or Passage view
  const items = lastData.items ?? [];
  const groups = lastData.groups ?? [];
  let html = "";

  if (groups.length > 0) {
    const maxCount = Math.max(1, ...groups.map((g) => g.count));
    const clearBtn = activeGroupFilter
      ? `<button type="button" class="ql-clear-filter" data-clear-group="1">Show all (${items.length})</button>`
      : "";
    html += `<div class="ql-groups-wrap">
      <div class="ql-groups-head">
        <span class="ql-groups-title">Grouped by ${escapeHtml(lastData.groupBy ?? "group")} (${groups.length})</span>
        ${clearBtn}
      </div>
      <div class="ql-groups-grid">
        ${groups
          .slice(0, 48)
          .map((g) => {
            const disp = lastData?.groupBy === "by" ? formatActorDisplay(g.key).label : g.key;
            const pct = Math.max(4, Math.round((g.count / maxCount) * 100));
            return `<button type="button" class="ql-group-btn" data-group-key="${escapeHtml(g.key)}" data-active="${activeGroupFilter === g.key}">
              <div class="ql-group-row">
                <span class="ql-group-name">${escapeHtml(disp)}</span>
                <span class="ql-group-count">${g.count}</span>
              </div>
              <div class="ql-group-track"><div class="ql-group-fill" style="width:${pct}%"></div></div>
            </button>`;
          })
          .join("")}
      </div>
    </div>`;
  }

  const visible = activeGroupFilter ? items.filter((i) => i.groupKey === activeGroupFilter) : items;
  if (visible.length === 0) {
    html += '<div class="ql-notice">No matching artifacts for this query.</div>';
    panelStudy.innerHTML = html;
    return;
  }

  html += `<div class="ql-list">${visible
    .map((item, idx) => {
      const actor = formatActorDisplay(item.blame?.by);
      const refSlug = item.ref ? `https://route.bible/${encodeURIComponent(item.ref.toLowerCase())}` : "";
      const refBadge = item.ref
        ? `<a class="ql-ref-badge" href="${refSlug}" target="_blank" rel="noopener">${escapeHtml(item.ref)}</a>`
        : "";
      const fileTag = item.sourceFile ? `<span class="ql-kind-pill">${escapeHtml(item.sourceFile)}</span>` : "";

      let bodyHtml = "";
      if (item.kind === "xref" && item.toRef) {
        const rel = item.rel ? `<span class="ql-kind-pill">${escapeHtml(item.rel)}</span>` : "";
        bodyHtml = `<div class="ql-xref-line"><a class="ql-chain-node" href="${routeBibleUrl(item.ref)}" target="_blank" rel="noopener">${escapeHtml(item.ref)}</a> <span class="ql-chain-arrow" aria-hidden="true">${ARROW_SVG}</span> <a class="ql-chain-node" href="${routeBibleUrl(item.toRef)}" target="_blank" rel="noopener">${escapeHtml(item.toRef)}</a> ${rel}</div>`;
      } else if (item.kind === "chain") {
        bodyHtml = renderChainBody(item, idx);
      } else {
        const text = (item.snippet || item.title || "").trim();
        const isLong = text.length > 340;
        bodyHtml = `<div class="ql-item-body${isLong ? " is-clamped" : ""}" data-body-idx="${idx}">${formatInlineMarkdown(text)}</div>${
          isLong ? `<button type="button" class="ql-expand-btn" data-expand-idx="${idx}">Expand</button>` : ""
        }`;
      }

      return `<article class="ql-item">
        <div class="ql-item-head">
          <div class="ql-item-left">
            ${refBadge}
            <span class="ql-kind-pill">${escapeHtml(item.kind)}</span>
            ${fileTag}
          </div>
          <span class="ql-actor-pill" data-kind="${actor.kind}">${escapeHtml(actor.label)}</span>
        </div>
        ${bodyHtml}
      </article>`;
    })
    .join("")}</div>`;

  panelStudy.innerHTML = html;
}

function renderLexiconStudy(data: QlApiResponse): void {
  const list = data.entry ? [data.entry] : (data.entries ?? []);
  if (list.length === 0) {
    panelStudy.innerHTML = '<div class="ql-notice">No matching Strong’s lexicon entries found.</div>';
    return;
  }
  panelStudy.innerHTML = list
    .map(
      (e) => `<article class="ql-lex-card">
        <div class="ql-lex-top">
          <div>
            <span class="ql-lex-lemma">${escapeHtml(e.lemma)}</span>
            <span class="ql-lex-translit">${escapeHtml(e.transliteration)}</span>
            <span class="ql-ref-badge">${escapeHtml(e.code)}</span>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            <button type="button" class="ql-action-chip" data-ql-jump="verses where strongs = ${escapeHtml(e.code)} group by book">All verses (${e.occurrences})</button>
          </div>
        </div>
        <div class="ql-lex-gloss">${escapeHtml(e.gloss)}</div>
        <p class="ql-lex-def">${escapeHtml(e.definition)}</p>
        <div class="ql-lex-meta">
          ${e.derivation ? `<span>${escapeHtml(e.derivation)}</span>` : ""}
          ${e.sampleRefs
            .map(
              (ref) =>
                `<button type="button" class="ql-action-chip" data-inter-jump="${escapeHtml(ref)}">${escapeHtml(ref)}</button>`,
            )
            .join("")}
        </div>
      </article>`,
    )
    .join("");
}

function renderInterlinearStudy(data: QlApiResponse): void {
  const verses = data.verses ?? [];
  if (verses.length === 0) {
    panelStudy.innerHTML = '<div class="ql-notice">No interlinear verses returned for this reference.</div>';
    return;
  }
  panelStudy.innerHTML = verses
    .map(
      (v) => `<article class="ql-inter-verse">
        <div class="ql-item-head">
          <span class="ql-ref-badge">${escapeHtml(v.ref)}</span>
          <button type="button" class="ql-action-chip" data-passage-jump="${escapeHtml(v.ref)}">49-pack commentaries</button>
        </div>
        <p class="ql-inter-bsb">${escapeHtml(v.bsb)}</p>
        ${v.kjv ? `<p class="ql-inter-kjv">KJV: ${escapeHtml(v.kjv)}</p>` : ""}
        <div class="ql-token-grid">
          ${v.tokens
            .map(
              (t) => `<button type="button" class="ql-token-tile" data-lex-jump="${escapeHtml(t.strongs)}" title="Open ${escapeHtml(t.strongs)} in Lexicon">
                <span class="ql-token-phrase">${escapeHtml(t.phrase)}</span>
                <span class="ql-token-lemma">${escapeHtml(t.lemma ?? "")}</span>
                <span class="ql-token-code">${escapeHtml(t.strongs)}${t.transliteration ? ` · ${escapeHtml(t.transliteration)}` : ""}</span>
              </button>`,
            )
            .join("")}
        </div>
      </article>`,
    )
    .join("");
}

function renderCatalogStudy(data: QlApiResponse): void {
  const packs = data.packs ?? [];
  const cats = ["", "commentaries", "church-fathers", "creeds", "study-notes", "xrefs"];
  const filterHtml = `<div class="ql-cat-filters">${cats
    .map(
      (c) =>
        `<button type="button" class="ql-action-chip" data-cat-filter="${c}" style="${catalogCategoryFilter === c ? "border-color:var(--ql-accent);color:var(--ql-accent-ink)" : ""}">${c || "All categories"}</button>`,
    )
    .join("")}</div>`;

  if (packs.length === 0) {
    panelStudy.innerHTML = `${filterHtml}<div class="ql-notice">No packs match this filter.</div>`;
    return;
  }

  panelStudy.innerHTML = `${filterHtml}<div class="ql-cat-grid">${packs
    .map(
      (p) => `<article class="ql-cat-card">
        <div>
          <div class="ql-item-head" style="margin-bottom:4px">
            <span class="ql-cat-title">${escapeHtml(p.title)}</span>
            <span class="ql-kind-pill">${escapeHtml(p.category)}</span>
          </div>
          <p class="ql-cat-desc">${escapeHtml(p.description)}</p>
        </div>
        <div class="ql-cat-foot">
          <span>${p.notes.toLocaleString()}n · ${p.xrefs.toLocaleString()}x · ${p.chains.toLocaleString()}c</span>
          <button type="button" class="ql-action-chip" data-pack-query="${escapeHtml(p.id)}">Query pack</button>
        </div>
      </article>`,
    )
    .join("")}</div>`;
}

function renderLeafPanel(): void {
  const text = lastLeafText ?? "";
  panelLeaf.innerHTML = `<div class="ql-code-toolbar">
    <span class="ql-overlay-status">format=leaf · ${text.length.toLocaleString()} bytes</span>
    <button type="button" class="ql-btn-ghost" data-copy-payload="leaf">Copy .leaf</button>
  </div>
  <pre class="ql-pre">${highlightLeafSource(text)}</pre>`;
}

function renderJsonPanel(): void {
  const text = lastData ? JSON.stringify(lastData, null, 2) : "";
  panelJson.innerHTML = `<div class="ql-code-toolbar">
    <span class="ql-overlay-status">application/json · ${text.length.toLocaleString()} bytes</span>
    <button type="button" class="ql-btn-ghost" data-copy-payload="json">Copy JSON</button>
  </div>
  <pre class="ql-pre">${escapeHtml(text)}</pre>`;
}

function renderCopyPanel(): void {
  const ctx = lastSnippetCtx ?? buildRequestSpec(false);
  const langs: readonly { id: CopyLang; label: string }[] = [
    { id: "curl", label: "curl" },
    { id: "mcp", label: "MCP (/mcp/public)" },
    { id: "js", label: "JS / fetch" },
    { id: "python", label: "Python" },
  ];
  const snippet = buildCopySnippet(ctx, copyLang);
  panelCopy.innerHTML = `<div class="ql-code-toolbar">
    <div class="ql-copy-subtabs" role="tablist">
      ${langs
        .map(
          (l) =>
            `<button type="button" class="ql-copy-subtab" data-copy-lang="${l.id}" aria-selected="${copyLang === l.id}">${l.label}</button>`,
        )
        .join("")}
    </div>
    <button type="button" class="ql-btn-ghost" data-copy-payload="snippet">Copy snippet</button>
  </div>
  <pre class="ql-pre">${escapeHtml(snippet)}</pre>`;
}

function applyPreset(p: QlPreset, runOrigin: QlRunOrigin = "ql-preset"): void {
  mode = p.mode;
  activePresetId = p.id;
  mainInput.value = p.input;
  setSelectedPacksFromCsv(p.packs ?? "");
  limitInput.value = String(p.limit ?? 100);
  langSelect.value = p.lang ?? "";
  if (p.overlay) {
    overlayTextarea.value = p.overlay;
    overlayDrawer.hidden = false;
    overlayToggle.setAttribute("aria-expanded", "true");
    validateOverlayLocally();
  } else {
    overlayDrawer.hidden = true;
    overlayToggle.setAttribute("aria-expanded", "false");
  }
  syncModeChrome();
  void runActiveQuery(runOrigin);
}

async function copyText(text: string, triggerBtn?: HTMLElement): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    if (triggerBtn) {
      triggerBtn.dataset.copied = "true";
      const orig = triggerBtn.textContent;
      if (orig && !triggerBtn.classList.contains("ql-icon-btn")) triggerBtn.textContent = "Copied";
      window.setTimeout(() => {
        delete triggerBtn.dataset.copied;
        if (orig && !triggerBtn.classList.contains("ql-icon-btn")) triggerBtn.textContent = orig;
      }, 1400);
    }
  } catch {
    // Ignore clipboard failure
  }
}

// Event wiring
for (const btn of modeTabs) {
  btn.addEventListener("click", () => {
    const next = btn.dataset.mode as QlMode;
    if (next === mode) return;
    mode = next;
    activeGroupFilter = null;
    const defaults = getPresetsForMode(mode);
    if (defaults.length > 0) {
      applyPreset(defaults[0]);
    } else {
      activePresetId = null;
      mainInput.value = "";
      syncModeChrome();
      void runActiveQuery();
    }
  });
}

for (const btn of viewTabs) {
  btn.addEventListener("click", () => {
    const tab = btn.dataset.tab as OutputTab;
    if (tab) {
      if (tab === "leaf") trackQlUi("tab_leaf");
      setOutputTab(tab);
    }
  });
}

presetsEl.addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-preset]");
  if (!btn) return;
  const p = getPresetsForMode(mode).find((x) => x.id === btn.dataset.preset);
  if (p) applyPreset(p);
});

mainInput.addEventListener("input", () => {
  activePresetId = null;
  renderPresets();
  validateInputLocally();
});

mainInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && (e.metaKey || e.ctrlKey || !e.shiftKey)) {
    e.preventDefault();
    void runActiveQuery();
  }
});

packsToggle.addEventListener("click", () => {
  const open = packsDrawer.hidden;
  packsDrawer.hidden = !open;
  packsToggle.setAttribute("aria-expanded", String(open));
  if (open) {
    renderPacksDrawer();
    packsSearch.focus();
  }
});

packsSearch.addEventListener("input", () => {
  renderPacksDrawer();
});

packsCats.addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-pack-cat]");
  if (!btn) return;
  packsDrawerCategory = btn.dataset.packCat ?? "";
  renderPacksDrawer();
});

packsSelectedEl.addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-remove-pack]");
  if (!btn?.dataset.removePack) return;
  selectedPacks.delete(btn.dataset.removePack);
  updatePacksTriggerUi();
  renderPacksDrawer();
});

packsListEl.addEventListener("change", (e) => {
  const input = (e.target as HTMLElement).closest<HTMLInputElement>("[data-pack-check]");
  if (!input?.dataset.packCheck) return;
  if (input.checked) selectedPacks.add(input.dataset.packCheck);
  else selectedPacks.delete(input.dataset.packCheck);
  updatePacksTriggerUi();
  renderPacksDrawer();
});

packsClearBtn.addEventListener("click", () => {
  selectedPacks.clear();
  updatePacksTriggerUi();
  renderPacksDrawer();
});

packsApplyBtn.addEventListener("click", () => {
  packsDrawer.hidden = true;
  packsToggle.setAttribute("aria-expanded", "false");
  void runActiveQuery();
});

copyMcpUrlBtn.addEventListener("click", () => {
  trackQlUi("copy_mcp_url");
  void copyText(`${API_ORIGIN}/mcp/public`, copyMcpUrlBtn);
});

agentToggleBtn.addEventListener("click", () => {
  const open = agentDrawer.hidden;
  agentDrawer.hidden = !open;
  agentToggleBtn.setAttribute("aria-expanded", String(open));
  if (open) {
    trackQlUi("open_agent_drawer");
    renderAgentSetup();
  }
});

for (const btn of agentTabBtns) {
  btn.addEventListener("click", () => {
    const tab = btn.dataset.agentTab as AgentSetupTab;
    if (tab) {
      activeAgentTab = tab;
      renderAgentSetup();
    }
  });
}

agentCopySnippetBtn.addEventListener("click", () => {
  trackQlUi("copy_agent_snippet", activeAgentTab);
  const setup = getAgentSetup(activeAgentTab, API_ORIGIN);
  void copyText(setup.code, agentCopySnippetBtn);
});

langSelect.addEventListener("change", () => {
  void runActiveQuery("ql-custom");
});

runBtn.addEventListener("click", () => {
  void runActiveQuery("ql-custom");
});

overlayToggle.addEventListener("click", () => {
  const open = overlayDrawer.hidden;
  overlayDrawer.hidden = !open;
  overlayToggle.setAttribute("aria-expanded", String(open));
  if (open) trackQlUi("open_overlay");
  if (open && !overlayTextarea.value.trim()) {
    overlayTextarea.value = DEFAULT_OVERLAY_LEAF;
  }
  validateOverlayLocally();
});

overlayTextarea.addEventListener("input", () => {
  validateOverlayLocally();
});

overlayClear.addEventListener("click", () => {
  overlayTextarea.value = "";
  validateOverlayLocally();
});

overlaySample.addEventListener("click", () => {
  overlayTextarea.value = DEFAULT_OVERLAY_LEAF;
  validateOverlayLocally();
});

shareBtn.addEventListener("click", () => {
  syncUrlState();
  trackQlUi("copy_share_link");
  void copyText(window.location.href, shareBtn);
});

function applyThemeClass(useInk: boolean): void {
  document.documentElement.classList.toggle("ql-theme-ink", useInk);
  document.documentElement.classList.toggle("ql-theme-paper", !useInk);
  document.body.classList.toggle("ql-theme-ink", useInk);
  document.body.classList.toggle("ql-theme-paper", !useInk);
}

themeBtn.addEventListener("click", () => {
  const currentlyInk =
    document.body.classList.contains("ql-theme-ink") ||
    (!document.body.classList.contains("ql-theme-paper") &&
      window.matchMedia?.("(prefers-color-scheme: dark)").matches);
  const nextInk = !currentlyInk;
  applyThemeClass(nextInk);
  try {
    localStorage.setItem("interleaf_ql_theme", nextInk ? "ink" : "paper");
  } catch {
    // ignore storage restrictions
  }
});

// Delegated clicks inside Study & Code panels
panelStudy.addEventListener("click", (e) => {
  const target = e.target as HTMLElement;
  if (target.closest("a.ql-wiki-ref")) {
    trackQlUi("click_wiki_ref");
    return;
  }
  if (target.closest("a.ql-chain-open")) {
    trackQlUi("click_chain_open");
    return;
  }
  const groupBtn = target.closest<HTMLButtonElement>("[data-group-key]");
  if (groupBtn) {
    const key = groupBtn.dataset.groupKey ?? null;
    activeGroupFilter = activeGroupFilter === key ? null : key;
    renderStudyPanel();
    return;
  }
  if (target.closest("[data-clear-group]")) {
    activeGroupFilter = null;
    renderStudyPanel();
    return;
  }
  const chainExpBtn = target.closest<HTMLButtonElement>("[data-chain-expand]");
  if (chainExpBtn) {
    const idx = chainExpBtn.dataset.chainExpand;
    const extra = panelStudy.querySelector<HTMLElement>(`[data-chain-extra="${idx}"]`);
    if (extra) {
      const willOpen = extra.hidden;
      extra.hidden = !willOpen;
      const more = chainExpBtn.dataset.moreCount ?? "";
      chainExpBtn.textContent = willOpen ? "Show fewer" : `Show +${more} more links`;
    }
    return;
  }
  const expBtn = target.closest<HTMLButtonElement>("[data-expand-idx]");
  if (expBtn) {
    const idx = expBtn.dataset.expandIdx;
    const body = panelStudy.querySelector<HTMLElement>(`[data-body-idx="${idx}"]`);
    if (body) {
      const clamped = body.classList.toggle("is-clamped");
      expBtn.textContent = clamped ? "Expand" : "Collapse";
    }
    return;
  }
  const qlJump = target.closest<HTMLButtonElement>("[data-ql-jump]");
  if (qlJump?.dataset.qlJump) {
    mode = "query";
    activePresetId = null;
    mainInput.value = qlJump.dataset.qlJump;
    setSelectedPacksFromCsv("");
    limitInput.value = "250";
    syncModeChrome();
    setOutputTab("study");
    void runActiveQuery();
    return;
  }
  const lexJump = target.closest<HTMLButtonElement>("[data-lex-jump]");
  if (lexJump?.dataset.lexJump) {
    mode = "lexicon";
    activePresetId = null;
    mainInput.value = lexJump.dataset.lexJump;
    syncModeChrome();
    setOutputTab("study");
    void runActiveQuery();
    return;
  }
  const interJump = target.closest<HTMLButtonElement>("[data-inter-jump]");
  if (interJump?.dataset.interJump) {
    mode = "interlinear";
    activePresetId = null;
    mainInput.value = interJump.dataset.interJump;
    syncModeChrome();
    setOutputTab("study");
    void runActiveQuery();
    return;
  }
  const passJump = target.closest<HTMLButtonElement>("[data-passage-jump]");
  if (passJump?.dataset.passageJump) {
    mode = "passage";
    activePresetId = null;
    mainInput.value = passJump.dataset.passageJump;
    setSelectedPacksFromCsv("");
    syncModeChrome();
    setOutputTab("study");
    void runActiveQuery();
    return;
  }
  const catBtn = target.closest<HTMLButtonElement>("[data-cat-filter]");
  if (catBtn) {
    catalogCategoryFilter = catBtn.dataset.catFilter ?? "";
    void runActiveQuery();
    return;
  }
  const packBtn = target.closest<HTMLButtonElement>("[data-pack-query]");
  if (packBtn?.dataset.packQuery) {
    mode = "query";
    activePresetId = null;
    mainInput.value = "notes where ref in ROM.8 limit 50";
    setSelectedPacksFromCsv(packBtn.dataset.packQuery);
    limitInput.value = "50";
    syncModeChrome();
    setOutputTab("study");
    void runActiveQuery();
  }
});

document.getElementById("ql-stage")?.addEventListener("click", (e) => {
  const target = e.target as HTMLElement;
  const subtab = target.closest<HTMLButtonElement>("[data-copy-lang]");
  if (subtab?.dataset.copyLang) {
    copyLang = subtab.dataset.copyLang as CopyLang;
    renderCopyPanel();
    return;
  }
  const copyBtn = target.closest<HTMLButtonElement>("[data-copy-payload]");
  if (copyBtn) {
    const which = copyBtn.dataset.copyPayload;
    if (which === "leaf" && lastLeafText) {
      trackQlUi("copy_leaf");
      void copyText(lastLeafText, copyBtn);
    } else if (which === "json" && lastData) {
      trackQlUi("copy_json");
      void copyText(JSON.stringify(lastData, null, 2), copyBtn);
    } else if (which === "snippet") {
      trackQlUi("copy_snippet", copyLang);
      const ctx = lastSnippetCtx ?? buildRequestSpec(false);
      void copyText(buildCopySnippet(ctx, copyLang), copyBtn);
    }
  }
});

// Boot: restore theme + URL params + initialize single-source WASM
function boot(): void {
  (window as Window & { __IL_QL_BOOTED?: boolean }).__IL_QL_BOOTED = true;
  try {
    try {
      const savedTheme = localStorage.getItem("interleaf_ql_theme");
      const preferInk = window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
      const useInk = savedTheme === "ink" || (!savedTheme && preferInk);
      applyThemeClass(useInk);
    } catch {
      // ignore
    }

    const sp = new URLSearchParams(window.location.search);
    const urlMode = sp.get("mode") as QlMode | null;
    if (urlMode && ["query", "passage", "lexicon", "interlinear", "catalog"].includes(urlMode)) {
      mode = urlMode;
    }
    const urlTab = sp.get("tab") as OutputTab | null;
    if (urlTab && ["study", "leaf", "json", "copy"].includes(urlTab)) {
      activeTab = urlTab;
    }

    const urlQ = sp.get("q") ?? sp.get("ref") ?? sp.get("code");
    if (urlQ) {
      activePresetId = null;
      mainInput.value = urlQ;
      setSelectedPacksFromCsv(sp.get("packs") ?? "");
      if (sp.get("limit")) limitInput.value = sp.get("limit")!;
      if (sp.get("lang")) langSelect.value = sp.get("lang")!;
      syncModeChrome();
      setOutputTab(activeTab);
      void runActiveQuery("ql-url");
    } else {
      const defaultPreset = getPresetsForMode(mode)[0] ?? QUERY_PRESETS[0];
      applyPreset(defaultPreset, "ql-boot");
      if (activeTab !== "study") setOutputTab(activeTab);
    }

    void initInterleafWasm()
      .then(() => {
        validateInputLocally();
        if (!overlayDrawer.hidden) validateOverlayLocally();
      })
      .catch(() => {
        // Server still validates QL via Rust WASM even if browser WASM is disabled (e.g., Lockdown Mode)
        validationBar.innerHTML = "<span>Server-side Rust WASM validation active</span>";
      });
  } catch (err) {
    telemetryEl.textContent = "Boot error";
    panelStudy.innerHTML = `<div class="ql-notice ql-notice-err"><strong>Failed to initialize QL Workbench:</strong> <code>${escapeHtml(err instanceof Error ? err.message : String(err))}</code></div>`;
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", boot, { once: true });
} else {
  boot();
}
