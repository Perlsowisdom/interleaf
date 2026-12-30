/**
 * Interleaf Query (`/ql`) — minimal interactive Scripture & library workbench.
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
  readonly ref: string;
  readonly toRef?: string | null;
  readonly title?: string;
  readonly snippet?: string;
  readonly rel?: string | null;
  readonly blame?: { readonly by?: string; readonly status?: string } | null;
  readonly groupKey?: string;
}

interface QlApiResponse {
  readonly ok?: boolean;
  readonly error?: string;
  readonly hint?: string;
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
  };
  readonly entry?: LexiconItem;
  readonly entries?: readonly LexiconItem[];
  readonly verses?: readonly InterlinearVerseItem[];
  readonly packs?: readonly CatalogPackItem[];
}

interface LexiconItem {
  readonly code: string;
  readonly lemma: string;
  readonly transliteration: string;
  readonly gloss: string;
  readonly definition: string;
  readonly occurrences: number;
  readonly sampleRefs: readonly string[];
}

interface InterlinearVerseItem {
  readonly ref: string;
  readonly bsb: string;
  readonly kjv: string;
  readonly tokens: readonly {
    readonly phrase: string;
    readonly strongs: string;
    readonly lemma?: string | null;
  }[];
}

interface CatalogPackItem {
  readonly id: string;
  readonly category: string;
  readonly title: string;
  readonly author: string;
  readonly description: string;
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

const ARROW_SVG =
  '<svg width="12" height="12" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true"><path d="M221.66,133.66l-72,72a8,8,0,0,1-11.32-11.32L196.69,136H40a8,8,0,0,1,0-16H196.69L138.34,61.66a8,8,0,0,1,11.32-11.32l72,72A8,8,0,0,1,221.66,133.66Z"/></svg>';
const CHEVRON_RIGHT_SVG =
  '<svg class="ql-row-cue" width="12" height="12" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true"><path d="M181.66,133.66l-80,80a8,8,0,0,1-11.32-11.32L164.69,128,90.34,53.66a8,8,0,0,1,11.32-11.32l80,80A8,8,0,0,1,181.66,133.66Z"/></svg>';

const GROUPS_INITIAL_CAP = 6;
const ITEMS_PAGE_SIZE = 25;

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
const overlayToggle = document.getElementById("ql-overlay-toggle") as HTMLButtonElement;
const overlayDrawer = document.getElementById("ql-overlay-drawer") as HTMLDivElement;
const overlayTextarea = document.getElementById("ql-overlay-textarea") as HTMLTextAreaElement;
const overlayStatus = document.getElementById("ql-overlay-status") as HTMLSpanElement;
const overlayClear = document.getElementById("ql-overlay-clear") as HTMLButtonElement;
const overlaySample = document.getElementById("ql-overlay-sample") as HTMLButtonElement;
const copyMcpUrlBtn = document.getElementById("ql-copy-mcp-url") as HTMLButtonElement;
const agentToggleBtn = document.getElementById("ql-agent-toggle") as HTMLButtonElement;
const agentCloseBtn = document.getElementById("ql-agent-close") as HTMLButtonElement;
const agentDrawer = document.getElementById("ql-agent-drawer") as HTMLDivElement;
const agentCodeEl = document.getElementById("ql-agent-code") as HTMLPreElement;
const agentCopySnippetBtn = document.getElementById("ql-agent-copy-snippet") as HTMLButtonElement;
const agentTabBtns = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-agent-tab]"));
const runBtn = document.getElementById("ql-run-btn") as HTMLButtonElement;
const shareBtn = document.getElementById("ql-share-btn") as HTMLButtonElement;
const themeBtn = document.getElementById("ql-theme-btn") as HTMLButtonElement;
const errorBar = document.getElementById("ql-error-bar") as HTMLDivElement;
const presetsEl = document.getElementById("ql-presets") as HTMLDivElement;
const summaryEl = document.getElementById("ql-summary") as HTMLDivElement;

const panelStudy = document.getElementById("ql-panel-study") as HTMLDivElement;
const panelLeaf = document.getElementById("ql-panel-leaf") as HTMLDivElement;
const panelJson = document.getElementById("ql-panel-json") as HTMLDivElement;
const panelCopy = document.getElementById("ql-panel-copy") as HTMLDivElement;

const modeTabs = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-mode]"));
const viewTabs = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-tab]"));

// State
let mode: QlMode = "query";
let activeTab: OutputTab = "study";
let copyLang: CopyLang = "curl";
let activePresetId: string | null = "g4309";
let activeGroupFilter: string | null = null;
let showAllGroups = false;
let visibleItemLimit = ITEMS_PAGE_SIZE;
let queryLimit = 250;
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
    packsLabel.textContent = "All packs";
    packsToggle.dataset.active = "false";
  } else if (n === 1) {
    packsLabel.textContent = "1 pack";
    packsToggle.dataset.active = "true";
  } else {
    packsLabel.textContent = `${n} packs`;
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
  packsListEl.innerHTML = '<div class="ql-skeleton"><div class="ql-skel-row"></div><div class="ql-skel-row ql-skel-short"></div></div>';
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
    { id: "commentaries", label: "Commentaries" },
    { id: "church-fathers", label: "Church Fathers" },
    { id: "creeds", label: "Creeds" },
    { id: "study-notes", label: "Study notes" },
    { id: "xrefs", label: "Cross-references" },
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
      .map((id) => {
        const meta = catalogPacksCache?.find((p) => p.id === id);
        return `<button type="button" class="ql-pack-tag" data-remove-pack="${escapeHtml(id)}">${escapeHtml(meta?.title ?? id)} ×</button>`;
      })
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
    packsListEl.innerHTML = '<div class="ql-notice">No matching packs.</div>';
    return;
  }

  packsListEl.innerHTML = filtered
    .map((p) => {
      const checked = selectedPacks.has(p.id);
      const count = p.notes + p.xrefs + p.chains;
      const countStr = count >= 1000 ? `${(count / 1000).toFixed(1)}k` : String(count);
      return `<label class="ql-pack-opt" data-checked="${checked}">
        <span class="ql-pack-opt-left">
          <input type="checkbox" data-pack-check="${escapeHtml(p.id)}" ${checked ? "checked" : ""} />
          <span class="ql-pack-opt-title">${escapeHtml(p.title)}</span>
        </span>
        <span class="ql-pack-opt-count">${countStr}</span>
      </label>`;
    })
    .join("");
}

function renderAgentSetup(): void {
  for (const btn of agentTabBtns) {
    btn.setAttribute("aria-selected", String(btn.dataset.agentTab === activeAgentTab));
  }
  agentCodeEl.textContent = getAgentSetup(activeAgentTab, API_ORIGIN);
}

function setErrorBar(html: string | null): void {
  if (!html) {
    errorBar.hidden = true;
    errorBar.innerHTML = "";
  } else {
    errorBar.hidden = false;
    errorBar.innerHTML = html;
  }
}

function syncModeChrome(): void {
  for (const btn of modeTabs) {
    btn.setAttribute("aria-selected", String(btn.dataset.mode === mode));
  }
  const showPacks = mode === "query" || mode === "passage";
  const showOverlay = mode === "query";
  const showLang = mode === "lexicon";

  packsToggle.hidden = !showPacks;
  if (!showPacks) {
    packsDrawer.hidden = true;
    packsToggle.setAttribute("aria-expanded", "false");
  }
  overlayToggle.hidden = !showOverlay;
  langSelect.hidden = !showLang;
  if (!showOverlay) {
    overlayDrawer.hidden = true;
    overlayToggle.setAttribute("aria-expanded", "false");
  }

  const placeholders: Record<QlMode, string> = {
    query: "notes where ref in (ACT.4, ROM.8, 1CO.2, EPH.1) and strongs = G4309 group by by",
    passage: "ROM.8.28 or Romans 8:28-30",
    lexicon: "G4309, H2617, or keyword",
    interlinear: "ROM.8.28-30 or John 1:1-5",
    catalog: "Filter packs by author or title",
  };
  mainInput.placeholder = placeholders[mode];

  const runLabels: Record<QlMode, string> = {
    query: "Run query",
    passage: "Load passage",
    lexicon: "Look up",
    interlinear: "Load passage",
    catalog: "Filter packs",
  };
  runBtn.textContent = runLabels[mode];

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
  if (!isWasmReady() || mode === "catalog" || mode === "lexicon" || !raw) {
    setErrorBar(null);
    return true;
  }

  if (mode === "query") {
    let parts = JSON.parse(callWasm("wasm_parse_query_parts", raw)) as {
      ok: boolean;
      target: string;
      whereExpr: string;
    };
    if (!parts.ok) {
      const lifted = callWasm("wasm_lift_query", raw).trim();
      if (lifted) {
        parts = JSON.parse(callWasm("wasm_parse_query_parts", lifted)) as typeof parts;
      }
    }
    if (!parts.ok) {
      setErrorBar('E016: expected <code>&lt;target&gt; where &lt;expr&gt;</code>');
      return false;
    }
    if (parts.whereExpr) {
      const whereErr = callWasm("wasm_validate_where", parts.whereExpr).trim();
      if (whereErr) {
        setErrorBar(`E016: ${escapeHtml(whereErr)}`);
        return false;
      }
    }
    setErrorBar(null);
    return true;
  }

  if (mode === "passage" || mode === "interlinear") {
    const parsed = JSON.parse(callWasm("wasm_parse_ref", raw)) as { canonical?: string } | null;
    if (!parsed || !parsed.canonical) {
      setErrorBar("Unrecognized Scripture reference. Try ROM.8.28 or Romans 8:28-30.");
      return false;
    }
    setErrorBar(null);
    return true;
  }

  setErrorBar(null);
  return true;
}

function validateOverlayLocally(): void {
  const text = overlayTextarea.value.trim();
  if (!text) {
    overlayStatus.textContent = "Your .leaf notes";
    return;
  }
  if (!isWasmReady()) {
    overlayStatus.textContent = "Your .leaf notes";
    return;
  }
  const doc = JSON.parse(callWasm("wasm_parse_document", text)) as {
    diagnostics?: { severity: string; line: number; code: string; message: string }[];
  };
  const errs = (doc.diagnostics ?? []).filter((d) => d.severity === "error");
  if (errs.length > 0) {
    const e = errs[0];
    overlayStatus.textContent = `Line ${e.line} (${e.code}): ${e.message}`;
  } else {
    overlayStatus.textContent = "Your .leaf notes";
  }
}

function buildRequestSpec(forceLeaf = false): SnippetContext {
  const raw = mainInput.value.trim();
  const packs = getSelectedPacksCsv();
  const limit = Math.max(1, Math.min(500, queryLimit || 250));
  const lang = langSelect.value;
  const overlayLeaf = isOverlayActive() ? overlayTextarea.value : "";

  if (mode === "query") {
    if (overlayLeaf) {
      const packsArr = packs.split(",").map((s) => s.trim()).filter(Boolean);
      const postPayload: Record<string, unknown> = {
        query: raw,
        leaf: overlayLeaf,
        limit,
        ...(packsArr.length > 0 ? { packs: packsArr } : {}),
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
      u.searchParams.set("limit", String(Math.min(100, limit)));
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
  if (mode === "lexicon" && langSelect.value) {
    u.searchParams.set("lang", langSelect.value);
  }
  if (activeGroupFilter && (mode === "query" || mode === "passage")) {
    u.searchParams.set("group", activeGroupFilter);
  }
  if (activeTab !== "study") {
    u.searchParams.set("tab", activeTab);
  }
  window.history.replaceState(null, "", `${u.pathname}${u.search}`);
}

function renderSkeleton(): string {
  return `<div class="ql-skeleton" aria-hidden="true">
    <div class="ql-skel-row"></div>
    <div class="ql-skel-row ql-skel-short"></div>
    <div class="ql-skel-block"></div>
    <div class="ql-skel-block"></div>
    <div class="ql-skel-block"></div>
  </div>`;
}

async function runActiveQuery(preserveGroup = false): Promise<void> {
  if (!validateInputLocally() && mode !== "catalog") return;

  if (inflightAbort) inflightAbort.abort();
  inflightAbort = new AbortController();

  if (!preserveGroup) activeGroupFilter = null;
  showAllGroups = false;
  visibleItemLimit = ITEMS_PAGE_SIZE;
  lastLeafText = null;

  const spec = buildRequestSpec(false);
  lastSnippetCtx = spec;
  syncUrlState();

  runBtn.disabled = true;
  panelStudy.innerHTML = renderSkeleton();

  const t0 = performance.now();
  try {
    const res = await fetch(
      spec.endpointUrl,
      spec.isPost && spec.postPayload
        ? {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(spec.postPayload),
            signal: inflightAbort.signal,
          }
        : { method: "GET", signal: inflightAbort.signal },
    );
    lastStatus = res.status;
    lastClientMs = Math.round(performance.now() - t0);
    lastData = (await res.json()) as QlApiResponse;

    updateSummary(res);
    renderStudyPanel();
    renderJsonPanel();
    renderCopyPanel();
    if (activeTab === "leaf" && (mode === "query" || mode === "passage")) {
      void fetchLeafView();
    }
  } catch (err) {
    if ((err as { name?: string })?.name === "AbortError") return;
    summaryEl.textContent = "";
    panelStudy.innerHTML = `<div class="ql-notice ql-notice-err">Request failed: ${escapeHtml(String(err))}</div>`;
  } finally {
    runBtn.disabled = false;
  }
}

async function fetchLeafView(): Promise<void> {
  const spec = buildRequestSpec(true);
  panelLeaf.innerHTML = '<div class="ql-pre hl-comment">Loading .leaf output...</div>';
  try {
    const res = await fetch(
      spec.endpointUrl,
      spec.isPost && spec.postPayload
        ? {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "text/plain" },
            body: JSON.stringify(spec.postPayload),
          }
        : { method: "GET", headers: { Accept: "text/plain" } },
    );
    lastLeafText = await res.text();
    renderLeafPanel();
  } catch (err) {
    panelLeaf.innerHTML = `<div class="ql-pre hl-anchor">Could not load .leaf output: ${escapeHtml(String(err))}</div>`;
  }
}

function updateSummary(res: Response): void {
  let label = "";
  if (typeof lastData?.totalBeforeLimit === "number") {
    const n = lastData.totalBeforeLimit;
    label = `${n.toLocaleString()} ${n === 1 ? "result" : "results"}`;
  } else if (Array.isArray(lastData?.verses)) {
    const n = lastData.verses.length;
    label = `${n} ${n === 1 ? "verse" : "verses"}`;
  } else if (Array.isArray(lastData?.entries)) {
    const n = lastData.entries.length;
    label = `${n} ${n === 1 ? "entry" : "entries"}`;
  } else if (lastData?.entry) {
    label = "1 entry";
  } else if (Array.isArray(lastData?.packs)) {
    const n = lastData.packs.length;
    label = `${n} ${n === 1 ? "pack" : "packs"}`;
  }
  summaryEl.textContent = label;

  // Put technical diagnostics in tooltip only, never directly on the page
  const diag: string[] = [`HTTP ${res.status}`];
  const meta = lastData?.meta;
  if (meta?.mode) diag.push(meta.mode);
  if (typeof meta?.packsScanned === "number" && meta.packsScanned > 0) diag.push(`${meta.packsScanned} packs`);
  if (typeof meta?.elapsedMs === "number") diag.push(`${meta.elapsedMs} ms worker`);
  diag.push(`${lastClientMs} ms network`);
  const cfCache = res.headers.get("cf-cache-status");
  if (cfCache) diag.push(`cache ${cfCache}`);
  summaryEl.title = diag.join(", ");
}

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

  const headBar = `<div class="ql-chain-head">
    ${item.title ? `<div class="ql-chain-title">${formatInlineMarkdown(item.title)}</div>` : ""}
    ${multiUrl ? `<a class="ql-chain-open" href="${multiUrl}" target="_blank" rel="noopener">Open passage chain</a>` : ""}
  </div>`;

  const expandBtn =
    tailSteps.length > 0
      ? `<div class="ql-show-more-wrap"><button type="button" class="ql-btn-quiet" data-chain-expand="${idx}" data-more-count="${tailSteps.length}">Show ${tailSteps.length} more links</button></div>`
      : "";

  return `${headBar}<div class="ql-chain-flow">${headNodes}${tailHtml}${truncated ? "…" : ""}</div>${expandBtn}`;
}

function renderStudyPanel(): void {
  if (!lastData) return;
  if (lastStatus >= 400 || lastData.ok === false) {
    const hint = lastData.hint ? `<p style="margin:8px 0 0;color:var(--ql-ink-soft)">${escapeHtml(lastData.hint)}</p>` : "";
    panelStudy.innerHTML = `<div class="ql-notice ql-notice-err"><strong>${escapeHtml(lastData.error ?? "Query error")}</strong>${hint}</div>`;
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

  const items = lastData.items ?? [];
  const groups = lastData.groups ?? [];
  let html = "";

  if (groups.length > 0) {
    const maxCount = Math.max(1, ...groups.map((g) => g.count));
    const shownGroups = showAllGroups ? groups : groups.slice(0, GROUPS_INITIAL_CAP);
    const remainingGroups = groups.length - shownGroups.length;
    const groupLabel = lastData.groupBy === "by" ? "Grouped by source" : `Grouped by ${lastData.groupBy ?? "group"}`;
    const clearBtn = activeGroupFilter
      ? `<button type="button" class="ql-btn-quiet" data-clear-group="1">Clear filter</button>`
      : "";

    html += `<section class="ql-groups-wrap" aria-label="${escapeHtml(groupLabel)}">
      <div class="ql-section-head">
        <span class="ql-section-title">${escapeHtml(groupLabel)}</span>
        ${clearBtn}
      </div>
      <div class="ql-groups-grid">
        ${shownGroups
          .map((g) => {
            const disp = lastData?.groupBy === "by" ? formatActorDisplay(g.key).label : g.key;
            const pct = Math.max(3, Math.round((g.count / maxCount) * 100));
            return `<button type="button" class="ql-group-btn" data-group-key="${escapeHtml(g.key)}" data-active="${activeGroupFilter === g.key}">
              <div class="ql-group-row">
                <span class="ql-group-name">${escapeHtml(disp)}</span>
                <span class="ql-group-right"><span>${g.count}</span>${CHEVRON_RIGHT_SVG}</span>
              </div>
              <div class="ql-group-track"><div class="ql-group-fill" style="width:${pct}%"></div></div>
            </button>`;
          })
          .join("")}
      </div>
      ${
        remainingGroups > 0
          ? `<div class="ql-show-more-wrap"><button type="button" class="ql-btn-quiet" data-show-more-groups="1">Show ${remainingGroups} more</button></div>`
          : ""
      }
    </section>`;
  }

  const filtered = activeGroupFilter ? items.filter((i) => i.groupKey === activeGroupFilter) : items;
  if (filtered.length === 0) {
    html += '<div class="ql-notice">No matching results.</div>';
    panelStudy.innerHTML = html;
    return;
  }

  const shownItems = filtered.slice(0, visibleItemLimit);
  const remainingItems = filtered.length - shownItems.length;

  html += `<div class="ql-list">${shownItems
    .map((item, idx) => {
      const actor = formatActorDisplay(item.blame?.by);
      const refLink = item.ref
        ? `<a class="ql-ref-link" href="${routeBibleUrl(item.ref)}" target="_blank" rel="noopener">${escapeHtml(item.ref)}</a>`
        : "";
      const actorHtml =
        actor.kind === "ai"
          ? `<span class="ql-badge-exception">${escapeHtml(actor.label)}</span>`
          : actor.kind === "human"
            ? `<span class="ql-badge-you">${escapeHtml(actor.label)}</span>`
            : `<span class="ql-actor">${escapeHtml(actor.label)}</span>`;

      let bodyHtml = "";
      if (item.kind === "xref" && item.toRef) {
        const rel = item.rel ? `<span class="ql-xref-rel">${escapeHtml(item.rel)}</span>` : "";
        bodyHtml = `<div class="ql-xref-line"><a class="ql-chain-node" href="${routeBibleUrl(item.ref)}" target="_blank" rel="noopener">${escapeHtml(item.ref)}</a><span class="ql-chain-arrow" aria-hidden="true">${ARROW_SVG}</span><a class="ql-chain-node" href="${routeBibleUrl(item.toRef)}" target="_blank" rel="noopener">${escapeHtml(item.toRef)}</a>${rel}</div>`;
      } else if (item.kind === "chain") {
        bodyHtml = renderChainBody(item, idx);
      } else {
        const text = (item.snippet || item.title || "").trim();
        const isLong = text.length > 340;
        bodyHtml = `<div class="ql-item-body${isLong ? " is-clamped" : ""}" data-body-idx="${idx}">${formatInlineMarkdown(text)}</div>${
          isLong ? `<div class="ql-show-more-wrap"><button type="button" class="ql-btn-quiet" data-expand-idx="${idx}">Show more</button></div>` : ""
        }`;
      }

      return `<article class="ql-item">
        <div class="ql-item-head">
          <div class="ql-item-left">${refLink}</div>
          ${actorHtml}
        </div>
        ${bodyHtml}
      </article>`;
    })
    .join("")}</div>`;

  if (remainingItems > 0) {
    html += `<div class="ql-show-more-wrap"><button type="button" class="ql-btn-secondary ql-btn-sm" data-show-more-items="1">Show ${Math.min(ITEMS_PAGE_SIZE, remainingItems)} more</button></div>`;
  }

  panelStudy.innerHTML = html;
}

function renderLexiconStudy(data: QlApiResponse): void {
  const list = data.entry ? [data.entry] : (data.entries ?? []);
  if (list.length === 0) {
    panelStudy.innerHTML = '<div class="ql-notice">No matching lexicon entries.</div>';
    return;
  }
  panelStudy.innerHTML = list
    .map(
      (e) => `<article class="ql-lex-item">
        <div class="ql-lex-top">
          <div>
            <span class="ql-lex-lemma">${escapeHtml(e.lemma)}</span>
            <span class="ql-lex-translit">${escapeHtml(e.transliteration)}</span>
          </div>
          <span class="ql-ref-link">${escapeHtml(e.code)}</span>
        </div>
        <div class="ql-lex-gloss">${escapeHtml(e.gloss)}</div>
        <p class="ql-lex-def">${escapeHtml(e.definition)}</p>
        <div class="ql-lex-actions">
          <button type="button" class="ql-btn-secondary ql-btn-sm" data-ql-jump="verses where strongs = ${escapeHtml(e.code)} group by book">Find ${e.occurrences} verses</button>
          ${(e.sampleRefs ?? [])
            .slice(0, 5)
            .map((r) => `<button type="button" class="ql-btn-quiet" data-inter-jump="${escapeHtml(r)}">${escapeHtml(r)}</button>`)
            .join("")}
        </div>
      </article>`,
    )
    .join("");
}

function renderInterlinearStudy(data: QlApiResponse): void {
  const verses = data.verses ?? [];
  if (verses.length === 0) {
    panelStudy.innerHTML = '<div class="ql-notice">No verses found for this reference.</div>';
    return;
  }
  panelStudy.innerHTML = verses
    .map(
      (v) => `<article class="ql-inter-verse">
        <div class="ql-item-head">
          <a class="ql-ref-link" href="${routeBibleUrl(v.ref)}" target="_blank" rel="noopener">${escapeHtml(v.ref)}</a>
          <button type="button" class="ql-btn-quiet" data-passage-jump="${escapeHtml(v.ref)}">View commentary</button>
        </div>
        <p class="ql-inter-bsb">${escapeHtml(v.bsb)}</p>
        <p class="ql-inter-kjv">${escapeHtml(v.kjv)}</p>
        <div class="ql-token-grid">
          ${(v.tokens ?? [])
            .map(
              (t) => `<button type="button" class="ql-token-tile" data-lex-jump="${escapeHtml(t.strongs)}" title="Look up ${escapeHtml(t.strongs)}">
                <span class="ql-token-phrase">${escapeHtml(t.phrase)}</span>
                ${t.lemma ? `<span class="ql-token-lemma">${escapeHtml(t.lemma)}</span>` : ""}
                <span class="ql-token-code">${escapeHtml(t.strongs)}</span>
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
  const cats = [
    { id: "", label: "All" },
    { id: "commentaries", label: "Commentaries" },
    { id: "church-fathers", label: "Church Fathers" },
    { id: "creeds", label: "Creeds" },
    { id: "study-notes", label: "Study notes" },
    { id: "xrefs", label: "Cross-references" },
  ];
  const filterRow = `<div class="ql-chip-row">${cats
    .map(
      (c) =>
        `<button type="button" class="ql-preset-chip" data-cat-filter="${c.id}" data-active="${catalogCategoryFilter === c.id}">${c.label}</button>`,
    )
    .join("")}</div>`;

  const rows = packs
    .map((p) => {
      const count = p.notes + p.xrefs + p.chains;
      return `<button type="button" class="ql-cat-row" data-pack-query="${escapeHtml(p.id)}">
        <span class="ql-cat-main">
          <div class="ql-cat-title">${escapeHtml(p.title)}</div>
          <p class="ql-cat-desc">${escapeHtml(p.description)}</p>
        </span>
        <span class="ql-cat-right">
          <span>${count.toLocaleString()}</span>
          ${CHEVRON_RIGHT_SVG}
        </span>
      </button>`;
    })
    .join("");

  panelStudy.innerHTML = `${filterRow}<div class="ql-list">${rows}</div>`;
}

function renderLeafPanel(): void {
  const text = lastLeafText ?? "";
  panelLeaf.innerHTML = `<div class="ql-code-toolbar">
    <span class="ql-drawer-label" style="color:var(--w-sumi-muted)">Canonical .leaf</span>
    <button type="button" class="ql-code-copy-btn" data-copy-payload="leaf">Copy .leaf</button>
  </div>
  <pre class="ql-pre">${highlightLeafSource(text)}</pre>`;
}

function renderJsonPanel(): void {
  const raw = JSON.stringify(lastData ?? {}, null, 2);
  panelJson.innerHTML = `<div class="ql-code-toolbar">
    <span class="ql-drawer-label" style="color:var(--w-sumi-muted)">JSON response</span>
    <button type="button" class="ql-code-copy-btn" data-copy-payload="json">Copy JSON</button>
  </div>
  <pre class="ql-pre">${escapeHtml(raw)}</pre>`;
}

function renderCopyPanel(): void {
  const ctx = lastSnippetCtx ?? buildRequestSpec(false);
  const langs: { id: CopyLang; label: string }[] = [
    { id: "curl", label: "curl" },
    { id: "mcp", label: "MCP" },
    { id: "js", label: "JavaScript" },
    { id: "python", label: "Python" },
  ];
  const snippet = buildCopySnippet(ctx, copyLang);
  panelCopy.innerHTML = `<div class="ql-code-toolbar">
    <div class="ql-copy-subtabs" role="tablist" aria-label="Snippet language">
      ${langs
        .map(
          (l) =>
            `<button type="button" class="ql-copy-subtab" data-copy-lang="${l.id}" aria-selected="${copyLang === l.id}">${l.label}</button>`,
        )
        .join("")}
    </div>
    <button type="button" class="ql-code-copy-btn" data-copy-payload="snippet">Copy snippet</button>
  </div>
  <pre class="ql-pre">${escapeHtml(snippet)}</pre>`;
}

function applyPreset(p: QlPreset): void {
  mode = p.mode;
  activePresetId = p.id;
  mainInput.value = p.input;
  setSelectedPacksFromCsv(p.packs ?? "");
  queryLimit = p.limit ?? 250;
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
  void runActiveQuery();
}

async function copyText(text: string, triggerBtn?: HTMLElement): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    if (triggerBtn) {
      triggerBtn.dataset.copied = "true";
      const orig = triggerBtn.textContent;
      if (orig && !triggerBtn.classList.contains("ql-icon-btn")) triggerBtn.textContent = "Copied";
      setTimeout(() => {
        delete triggerBtn.dataset.copied;
        if (orig && !triggerBtn.classList.contains("ql-icon-btn")) triggerBtn.textContent = orig;
      }, 1400);
    }
  } catch {
    // ignore clipboard rejection
  }
}

function applyThemeClass(useInk: boolean): void {
  document.documentElement.classList.toggle("ql-theme-ink", useInk);
  document.documentElement.classList.toggle("ql-theme-paper", !useInk);
  document.body.classList.toggle("ql-theme-ink", useInk);
  document.body.classList.toggle("ql-theme-paper", !useInk);
}

// Event listeners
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
    if (tab) setOutputTab(tab);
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

packsSearch.addEventListener("input", () => renderPacksDrawer());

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
  void copyText(`${API_ORIGIN}/mcp/public`, copyMcpUrlBtn);
});

agentToggleBtn.addEventListener("click", () => {
  const open = agentDrawer.hidden;
  agentDrawer.hidden = !open;
  agentToggleBtn.setAttribute("aria-expanded", String(open));
  if (open) renderAgentSetup();
});

agentCloseBtn.addEventListener("click", () => {
  agentDrawer.hidden = true;
  agentToggleBtn.setAttribute("aria-expanded", "false");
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
  void copyText(getAgentSetup(activeAgentTab, API_ORIGIN), agentCopySnippetBtn);
});

langSelect.addEventListener("change", () => void runActiveQuery());
runBtn.addEventListener("click", () => void runActiveQuery());

overlayToggle.addEventListener("click", () => {
  const open = overlayDrawer.hidden;
  overlayDrawer.hidden = !open;
  overlayToggle.setAttribute("aria-expanded", String(open));
  if (open && !overlayTextarea.value.trim()) {
    overlayTextarea.value = DEFAULT_OVERLAY_LEAF;
  }
  validateOverlayLocally();
});

overlayTextarea.addEventListener("input", () => validateOverlayLocally());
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
  void copyText(window.location.href, shareBtn);
});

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
    // ignore
  }
});

panelStudy.addEventListener("click", (e) => {
  const target = e.target as HTMLElement;
  const groupBtn = target.closest<HTMLButtonElement>("[data-group-key]");
  if (groupBtn) {
    const key = groupBtn.dataset.groupKey ?? null;
    activeGroupFilter = activeGroupFilter === key ? null : key;
    visibleItemLimit = ITEMS_PAGE_SIZE;
    syncUrlState();
    renderStudyPanel();
    return;
  }
  if (target.closest("[data-clear-group]")) {
    activeGroupFilter = null;
    visibleItemLimit = ITEMS_PAGE_SIZE;
    syncUrlState();
    renderStudyPanel();
    return;
  }
  if (target.closest("[data-show-more-groups]")) {
    showAllGroups = true;
    renderStudyPanel();
    return;
  }
  if (target.closest("[data-show-more-items]")) {
    visibleItemLimit += ITEMS_PAGE_SIZE;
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
      chainExpBtn.textContent = willOpen ? "Show less" : `Show ${more} more links`;
    }
    return;
  }
  const expBtn = target.closest<HTMLButtonElement>("[data-expand-idx]");
  if (expBtn) {
    const idx = expBtn.dataset.expandIdx;
    const body = panelStudy.querySelector<HTMLElement>(`[data-body-idx="${idx}"]`);
    if (body) {
      const clamped = body.classList.toggle("is-clamped");
      expBtn.textContent = clamped ? "Show more" : "Show less";
    }
    return;
  }
  const qlJump = target.closest<HTMLButtonElement>("[data-ql-jump]");
  if (qlJump?.dataset.qlJump) {
    mode = "query";
    activePresetId = null;
    mainInput.value = qlJump.dataset.qlJump;
    setSelectedPacksFromCsv("");
    queryLimit = 250;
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
    queryLimit = 50;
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
    if (which === "leaf" && lastLeafText) void copyText(lastLeafText, copyBtn);
    else if (which === "json" && lastData) void copyText(JSON.stringify(lastData, null, 2), copyBtn);
    else if (which === "snippet") {
      const ctx = lastSnippetCtx ?? buildRequestSpec(false);
      void copyText(buildCopySnippet(ctx, copyLang), copyBtn);
    }
  }
});

function boot(): void {
  (window as Window & { __IL_QL_BOOTED?: boolean }).__IL_QL_BOOTED = true;
  try {
    try {
      const savedTheme = localStorage.getItem("interleaf_ql_theme");
      const preferInk = window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
      applyThemeClass(savedTheme === "ink" || (!savedTheme && preferInk));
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
    if (sp.get("limit")) {
      const parsedLimit = Number(sp.get("limit"));
      if (Number.isFinite(parsedLimit) && parsedLimit >= 1 && parsedLimit <= 500) {
        queryLimit = Math.floor(parsedLimit);
      }
    }
    activeGroupFilter = sp.get("group") || null;

    const urlQ = sp.get("q") ?? sp.get("ref") ?? sp.get("code");
    if (urlQ) {
      activePresetId = null;
      mainInput.value = urlQ;
      setSelectedPacksFromCsv(sp.get("packs") ?? "");
      if (sp.get("lang")) langSelect.value = sp.get("lang")!;
      syncModeChrome();
      setOutputTab(activeTab);
      void runActiveQuery(Boolean(activeGroupFilter));
    } else {
      const defaultPreset = getPresetsForMode(mode)[0] ?? QUERY_PRESETS[0];
      applyPreset(defaultPreset);
      if (activeTab !== "study") setOutputTab(activeTab);
    }

    void initInterleafWasm()
      .then(() => {
        validateInputLocally();
        if (!overlayDrawer.hidden) validateOverlayLocally();
      })
      .catch(() => {
        // Server still validates via Rust WASM if browser WASM is disabled
      });
  } catch (err) {
    panelStudy.innerHTML = `<div class="ql-notice ql-notice-err"><strong>Could not initialize query view:</strong> <code>${escapeHtml(err instanceof Error ? err.message : String(err))}</code></div>`;
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", boot, { once: true });
} else {
  boot();
}
