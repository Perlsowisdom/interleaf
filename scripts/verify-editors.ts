import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { createInterleafSync } from "../packages/interleaf/index.js";
import { stageStandaloneObsidianRepo } from "./sync-obsidian-repo.mjs";
import {
  computeSmartEnterIndent,
  createNewLeafSource,
  displayActor,
  normalizeActorSetting,
  strongsDefinitionUrl,
  tryDiagnosticFix,
} from "../editors/obsidian/src/engine.js";
import {
  buildChapterAnnotationIndex,
  computePhraseHighlightRuns,
  extractChapterLeafSlice,
  parseBsbUsfmText,
  stepChapter,
} from "../editors/obsidian/src/bsb-usfm.js";
import {
  applyQueryCompletion,
  buildQueryFilterOptions,
  extractDocQueryMeta,
  setQueryGroupBy,
  setQueryTarget,
  toggleQueryClause,
} from "../editors/obsidian/src/query-helpers.js";
import {
  DEFAULT_REMOTE_ORIGIN,
  OBSIDIAN_OAUTH_CLIENT_ID,
  OBSIDIAN_OAUTH_REDIRECT_URI,
  buildObsidianAuthorizeUrl,
  formatAuthKindLabel,
  isReadOnlySyncedFile,
  nextDuplicateLeafPath,
  normalizeRemoteOrigin,
  normalizeRemoteSyncConfig,
  parseEtagRev,
  reconcileRemoteLeafText,
  resolveSyncModeForScopes,
  scopesAllowWrite,
} from "../editors/obsidian/src/remote-sync-core.js";

const ROOT = process.cwd();
let checks = 0;

function assert(cond: unknown, msg: string): void {
  checks++;
  if (!cond) {
    console.error(`EDITOR CHECK FAIL: ${msg}`);
    process.exit(1);
  }
}

function sha256(filePath: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function run(cmd: string, args: string[], cwd = ROOT): void {
  execFileSync(cmd, args, { cwd, stdio: "inherit" });
}

// 1. Validate shared TextMate grammar + editor manifests are valid JSON and version-aligned
const rootVer = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version as string;
const grammarPath = path.join(ROOT, "editors/interleaf.tmLanguage.json");
const grammar = JSON.parse(fs.readFileSync(grammarPath, "utf8")) as { scopeName?: string; fileTypes?: string[] };
assert(grammar.scopeName === "source.interleaf", "editors/interleaf.tmLanguage.json scopeName must be source.interleaf");
assert(Array.isArray(grammar.fileTypes) && grammar.fileTypes.includes("leaf"), "grammar must register .leaf fileTypes");

const vscodePkg = JSON.parse(fs.readFileSync(path.join(ROOT, "editors/vscode/package.json"), "utf8")) as { version?: string };
const obsManifest = JSON.parse(fs.readFileSync(path.join(ROOT, "editors/obsidian/manifest.json"), "utf8")) as {
  version?: string;
  minAppVersion?: string;
  description?: string;
};
const obsVersions = JSON.parse(fs.readFileSync(path.join(ROOT, "editors/obsidian/versions.json"), "utf8")) as Record<string, string>;
const obsPkg = JSON.parse(fs.readFileSync(path.join(ROOT, "editors/obsidian/package.json"), "utf8")) as { version?: string };
assert(vscodePkg.version === rootVer, `editors/vscode/package.json (${vscodePkg.version}) != root package.json (${rootVer})`);
assert(obsManifest.version === rootVer, `editors/obsidian/manifest.json (${obsManifest.version}) != root package.json (${rootVer})`);
assert(
  obsVersions[rootVer] === obsManifest.minAppVersion,
  `editors/obsidian/versions.json[${rootVer}] (${obsVersions[rootVer]}) != manifest.minAppVersion (${obsManifest.minAppVersion})`,
);
assert(
  typeof obsManifest.description === "string" &&
    obsManifest.description.length <= 250 &&
    obsManifest.description.endsWith(".") &&
    !/obsidian/i.test(obsManifest.description),
  "editors/obsidian/manifest.json description must be <=250 chars, end with '.', and omit 'Obsidian'",
);
assert(obsPkg.version === rootVer, `editors/obsidian/package.json (${obsPkg.version}) != root package.json (${rootVer})`);

// 2. Single-source anti-drift: no duplicated canon/v11n tables or parser logic inside editor extensions,
//    and zero Node-only imports in mobile-compatible Obsidian sources.
const obsSrcDir = path.join(ROOT, "editors/obsidian/src");
const obsTsFiles = fs
  .readdirSync(obsSrcDir)
  .filter((f) => f.endsWith(".ts") && !f.endsWith(".d.ts"))
  .map((f) => path.join("editors/obsidian/src", f));
assert(obsTsFiles.length >= 5, `expected modular Obsidian TS sources, found ${obsTsFiles.length}`);

for (const rel of ["editors/vscode/src/extension.ts", ...obsTsFiles]) {
  const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
  for (const forbidden of ["RAW_BOOKS", "Wisdom of Solomon", "eng_verse_counts", "parseRefUncached"]) {
    assert(!src.includes(forbidden), `${rel} must not duplicate Rust core symbol '${forbidden}'`);
  }
  if (rel.startsWith("editors/obsidian/")) {
    assert(!/from\s+["']node:/.test(src), `${rel} must not import node:* builtins (isDesktopOnly: false)`);
  }
}

// 3. Strict TypeScript typecheck + deterministic builds for VS Code & Obsidian
const tscBin = path.join(ROOT, "node_modules/.bin/tsc");
run(tscBin, ["-p", path.join(ROOT, "editors/vscode/tsconfig.json"), "--noEmit"]);
run(tscBin, ["-p", path.join(ROOT, "editors/obsidian/tsconfig.json"), "--noEmit"]);
run("node", [path.join(ROOT, "editors/vscode/build.mjs")]);
run("node", [path.join(ROOT, "editors/obsidian/build.mjs")]);

// 4. Verify single-source WASM, grammar, and LICENSE parity across built editor bundles
const canonicalWasmHash = sha256(path.join(ROOT, "src/core/interleaf_wasm.wasm"));
const canonicalGrammarHash = sha256(grammarPath);
const canonicalLicenseHash = sha256(path.join(ROOT, "LICENSE"));

assert(
  sha256(path.join(ROOT, "editors/vscode/dist/interleaf_wasm.wasm")) === canonicalWasmHash,
  "editors/vscode/dist/interleaf_wasm.wasm drifted from src/core/interleaf_wasm.wasm",
);
assert(
  sha256(path.join(ROOT, "editors/vscode/syntaxes/interleaf.tmLanguage.json")) === canonicalGrammarHash,
  "editors/vscode/syntaxes/interleaf.tmLanguage.json drifted from editors/interleaf.tmLanguage.json",
);
assert(
  sha256(path.join(ROOT, "editors/vscode/LICENSE")) === canonicalLicenseHash,
  "editors/vscode/LICENSE drifted from root LICENSE",
);
assert(
  !fs.existsSync(path.join(ROOT, "editors/obsidian/dist/interleaf_wasm.wasm")),
  "editors/obsidian/dist/interleaf_wasm.wasm must not exist (3-file embedded-WASM bundle only)",
);
assert(
  sha256(path.join(ROOT, "editors/obsidian/dist/LICENSE")) === canonicalLicenseHash,
  "editors/obsidian/dist/LICENSE drifted from root LICENSE",
);

// 5. Verify Obsidian CJS bundle has zero raw import.meta tokens, zero Bible-reader network bloat,
//    and embeds the exact canonical WASM payload (SHA-256 verified after gunzip).
const obsBundlePath = path.join(ROOT, "editors/obsidian/dist/main.js");
const obsBundle = fs.readFileSync(obsBundlePath, "utf8");
assert(!/\bimport\.meta\b/.test(obsBundle), "editors/obsidian/dist/main.js must not contain raw import.meta");
assert(!obsBundle.includes("bible.helloao.org"), "Obsidian plugin must stay an offline annotation viewer (no Bible-reader API fetches)");
const embeddedWasmMatch = /^const __INTERLEAF_WASM_GZ_B64__="([^"]+)";/.exec(obsBundle);
assert(embeddedWasmMatch !== null, "Obsidian bundle must embed gzipped WASM payload");
const embeddedWasmRaw = zlib.gunzipSync(Buffer.from(embeddedWasmMatch![1], "base64"));
const embeddedWasmHash = crypto.createHash("sha256").update(embeddedWasmRaw).digest("hex");
assert(
  embeddedWasmHash === canonicalWasmHash,
  "Obsidian embedded WASM payload drifted from src/core/interleaf_wasm.wasm",
);

const bsbUsfmGzPath = path.join(ROOT, "editors/obsidian/bsb-usfm.dat.gz");
assert(fs.existsSync(bsbUsfmGzPath), "editors/obsidian/bsb-usfm.dat.gz must exist");
const canonicalBsbUsfmHash = sha256(bsbUsfmGzPath);
const embeddedBsbMatch = /^const __INTERLEAF_BSB_USFM_GZ_B64__="([^"]+)";/m.exec(obsBundle);
assert(embeddedBsbMatch !== null, "Obsidian bundle must embed gzipped BSB USFM Scripture payload");
const embeddedBsbGz = Buffer.from(embeddedBsbMatch![1], "base64");
assert(
  crypto.createHash("sha256").update(embeddedBsbGz).digest("hex") === canonicalBsbUsfmHash,
  "Obsidian embedded BSB USFM payload drifted from editors/obsidian/bsb-usfm.dat.gz",
);

// Verify full 66-book / 1,189-chapter BSB USFM parser & Scripture reader helpers
const bsbCorpus = parseBsbUsfmText(zlib.gunzipSync(embeddedBsbGz).toString("utf8"));
assert(bsbCorpus.chapterCount === 1189, `Expected 1,189 BSB USFM chapters, got ${bsbCorpus.chapterCount}`);
const rom8 = bsbCorpus.getChapter("ROM", 8);
assert(
  rom8 !== null &&
    rom8.blocks.some((b) => b.kind === "heading" && b.text === "Walking by the Spirit") &&
    (rom8.verseTexts.get(1) ?? "").includes("no condemnation"),
  "BSB USFM ROM 8 must preserve headings and verse text",
);
const psa23 = bsbCorpus.getChapter("PSA", 23);
assert(
  psa23 !== null &&
    psa23.blocks.some((b) => b.kind === "superscription" && (b.text ?? "").includes("Psalm of David")) &&
    psa23.blocks.some((b) => b.kind === "q1") &&
    psa23.blocks.some((b) => b.kind === "q2") &&
    psa23.blocks.some((b) => b.kind === "blank"),
  "BSB USFM PSA 23 must preserve superscription, q1/q2 poetry, and stanza blank line",
);

// 6. Verify Obsidian engine helpers end-to-end against single-source WASM
const engine = createInterleafSync(fs.readFileSync(path.join(ROOT, "packages/interleaf/interleaf_wasm.wasm")));

assert(normalizeActorSetting(engine, "Dylan Shade") === "human:Dylan Shade", "actor normalization failed");
assert(normalizeActorSetting(engine, "ai:claude-sonnet-4") === "ai:claude-sonnet-4", "ai actor preservation failed");
assert(displayActor("human:dylan") === "dylan", "human actor UI display must omit human: prefix");
assert(displayActor('human:"Dylan Shade"') === "Dylan Shade", "quoted human actor UI display must unwrap quotes");
assert(displayActor("ai:gemini-4-neon") === "ai:gemini-4-neon", "AI actor UI display must keep ai: prefix");
assert(strongsDefinitionUrl("G2631") === "https://biblehub.com/greek/2631.htm", "Greek Strong's URL mismatch");
assert(strongsDefinitionUrl("H02617") === "https://biblehub.com/hebrew/2617.htm", "Hebrew Strong's URL mismatch");
assert(strongsDefinitionUrl("bad") === null, "Invalid Strong's code must return null");

const namedActorDoc = createNewLeafSource(engine, { title: "Spaced Author", actor: "Dylan Shade", date: "2026-12-21" });
assert(engine.parse(namedActorDoc).diagnostics.length === 0, "spaced human actor .leaf template must parse with 0 diagnostics");

const newDocSrc = createNewLeafSource(engine, { title: "Romans Study", actor: "human:dylan", date: "2026-12-21" });
assert(engine.parse(newDocSrc).diagnostics.length === 0, "new .leaf template must parse with 0 diagnostics");

const docSrc = [
  'title "Romans Study"',
  "v11n eng",
  "by human:dylan",
  "date 2026-12-21",
  "",
  "@ROM.8",
  '  read 2026-12-21 [plan "Church 2026"]',
  "",
  "@ROM.8.1-2",
  '  mark blue "no condemnation" #justification [tr BSB]',
  "  xref <-> JHN.3.18 [rel parallel]",
  "  note: #justification",
  "    - Forensic acquittal in Christ.",
  "    - Answers [[ROM.5.16]].",
  "",
].join("\n");
const parsedWritten = engine.parse(docSrc);
assert(
  parsedWritten.diagnostics.length === 0,
  `sample .leaf must parse cleanly, got ${JSON.stringify(parsedWritten.diagnostics)}`,
);
assert(parsedWritten.artifacts.length === 4, `expected 4 sample artifacts, got ${parsedWritten.artifacts.length}`);

// Verify Scripture reader chapter stepping, annotation indexing, and Rust phrase highlight runs
const catalog = engine.booksCatalog();
assert(
  stepChapter(catalog, "GEN", 1, -1) === null &&
    stepChapter(catalog, "GEN", 50, 1)?.book === "EXO" &&
    stepChapter(catalog, "GEN", 50, 1)?.chapter === 1 &&
    stepChapter(catalog, "REV", 22, 1) === null &&
    stepChapter(catalog, "EXO", 1, -1)?.book === "GEN" &&
    stepChapter(catalog, "EXO", 1, -1)?.chapter === 50,
  "stepChapter must navigate across 66 Protestant book boundaries cleanly",
);
const rom8Idx = buildChapterAnnotationIndex(engine, parsedWritten, "ROM", 8);
assert(
  rom8Idx.chapterReads.length === 1 &&
    rom8Idx.byVerse.get(1)?.phraseMarks.length === 1 &&
    rom8Idx.byVerse.get(1)?.notes.length === 1 &&
    rom8Idx.byVerse.get(1)?.xrefs.length === 1 &&
    rom8Idx.byVerse.get(2)?.phraseMarks.length === 1,
  "buildChapterAnnotationIndex must expand @ROM.8.1-2 marks across verses 1-2 and index chapter read/notes/xrefs",
);
const rom8v1Runs = computePhraseHighlightRuns(
  rom8!.verseTexts.get(1)!,
  rom8Idx.byVerse.get(1)!.phraseMarks,
  engine,
);
assert(
  rom8v1Runs.some((r) => r.style === "blue" && r.text.toLowerCase() === "no condemnation"),
  `computePhraseHighlightRuns must highlight exact phrase via Rust findPhraseSpans, got ${JSON.stringify(rom8v1Runs)}`,
);
const rom8Slice = extractChapterLeafSlice(engine, docSrc, "ROM.8");
assert(
  rom8Slice.blockCount >= 1 &&
    rom8Slice.text.includes("@ROM.8.1-2") &&
    !rom8Slice.text.trim().startsWith("{"),
  `extractChapterLeafSlice must unwrap JSON and return plain .leaf text, got ${JSON.stringify(rom8Slice)}`,
);
const emptyChSlice = extractChapterLeafSlice(engine, docSrc, "JHN.15");
assert(
  emptyChSlice.blockCount === 0 && emptyChSlice.text === "",
  `extractChapterLeafSlice for unannotated chapter must return empty text, got ${JSON.stringify(emptyChSlice)}`,
);

// Verify Query Creator helpers & single-source Rust Query IntelliSense against full 31,086-verse BSB corpus
const loadedBsbVerses = engine.loadCorpus(bsbCorpus.toWasmCorpusTsv());
assert(loadedBsbVerses === 31086, `Expected 31,086 BSB verses loaded into WASM corpus, got ${loadedBsbVerses}`);
const docMeta = extractDocQueryMeta(parsedWritten);
assert(
  docMeta.tags.includes("#justification") &&
    docMeta.actors.includes("human:dylan") &&
    docMeta.plans.includes("Church 2026"),
  `extractDocQueryMeta must collect tags, actors, and plans: ${JSON.stringify(docMeta)}`,
);
const qBuilt1 = toggleQueryClause(engine, "", "tag = #justification", "notes");
assert(
  qBuilt1 === "notes where tag = #justification",
  `toggleQueryClause on empty query failed: ${qBuilt1}`,
);
const qBuilt2 = toggleQueryClause(engine, qBuilt1, "ref in ROM", "notes");
assert(
  qBuilt2 === "notes where tag = #justification and ref in ROM",
  `toggleQueryClause append failed: ${qBuilt2}`,
);
assert(
  setQueryTarget(engine, qBuilt2, "marks") === "marks where tag = #justification and ref in ROM",
  "setQueryTarget must preserve where clauses",
);
assert(
  setQueryGroupBy(engine, qBuilt2, "book") === "notes where tag = #justification and ref in ROM group by book",
  "setQueryGroupBy must append group by clause",
);
assert(
  toggleQueryClause(engine, qBuilt2, "ref in ROM", "notes") === "notes where tag = #justification",
  "toggleQueryClause must remove an existing clause cleanly",
);
const filterOptsDefault = buildQueryFilterOptions(engine, "", parsedWritten, "human:dylan");
const filterOptsRom = buildQueryFilterOptions(engine, "romans", parsedWritten, "human:dylan");
assert(
  filterOptsRom.some((o) => o.value === "ref in ROM"),
  "buildQueryFilterOptions must expose all 66 books via Rust booksCatalog()",
);
for (const opt of [...filterOptsDefault, ...filterOptsRom]) {
  const builtQ =
    opt.kind === "target"
      ? setQueryTarget(engine, "", opt.value)
      : opt.kind === "group"
        ? setQueryGroupBy(engine, "", opt.value)
        : toggleQueryClause(engine, "", opt.value, opt.defaultTarget ?? "artifacts");
  const evalRes = engine.query(docSrc, builtQ, { activeTranslation: "BSB", includeComputedRules: true });
  assert(evalRes.ok, `Query Creator filter chip '${opt.label}' produced invalid query '${builtQ}': ${evalRes.error}`);
}
const queryAc = engine.completeLeaf({
  mode: "query",
  text: "notes where ",
  cursor: 12,
  manual: true,
  activeActor: "human:dylan",
  todayIso: "2026-12-21",
  source: docSrc,
  provider: { tags: docMeta.tags, actors: docMeta.actors, plans: docMeta.plans },
});
assert(
  queryAc.items.length > 0,
  "Rust completeLeaf(mode: 'query') must return field completions after 'notes where '",
);
const appliedAc = applyQueryCompletion('verses where word ', {
  replaceStart: 18,
  replaceEnd: 18,
  insertText: '""',
  caretOffset: 20,
});
assert(
  appliedAc.text === 'verses where word ""' && appliedAc.cursor === 19,
  `applyQueryCompletion must place caret inside empty quotes, got ${JSON.stringify(appliedAc)}`,
);

// Diagnostic quick-fix helper
const missingV11n = 'title "Test"\nby human:dylan\n@ROM.8.1\n  mark gold\n';
const missingDiag = engine.parse(missingV11n).diagnostics[0];
if (missingDiag) {
  const fixed = tryDiagnosticFix(engine, missingV11n, missingDiag.code, missingDiag.line, "human:dylan");
  assert(fixed === null || engine.parse(fixed).diagnostics.length <= engine.parse(missingV11n).diagnostics.length, "diagnostic fix must not worsen diagnostics");
}

// Smart Enter after @REF / rule / chain / note: + Rust IntelliSense parity with Web & iOS
assert(computeSmartEnterIndent("@ROM.8.1", "") === "  ", "Enter after @ROM.8.1 must smart-indent 2 spaces");
assert(computeSmartEnterIndent('rule "Spirit"', "") === "  ", "Enter after rule header must smart-indent 2 spaces");
assert(computeSmartEnterIndent('chain "Seed"', "") === "  ", "Enter after chain header must smart-indent 2 spaces");
assert(computeSmartEnterIndent("  note:", "") === "    ", "Enter after indented note: must indent to 4 spaces");
assert(computeSmartEnterIndent("@ROM.8", ".1") === "", "Mid-line Enter must not auto-indent block body");

const col0EmptyAfterBlock = engine.completeLeaf({
  mode: "script",
  text: "@ROM.8.1\n  mark gold\n",
  source: "@ROM.8.1\n  mark gold\n",
  cursor: 21,
  manual: false,
  activeActor: "human:dylan",
  todayIso: "2026-12-21",
});
assert(
  col0EmptyAfterBlock.items.length === 0,
  "Rust completeLeaf(manual: false) must stay quiet on col-0 blank line beneath non-empty block",
);
const siblingAfterNote = engine.completeLeaf({
  mode: "script",
  text: "@HAG.1\n  note: [date 2026-12-21]\n    Testing\n  ",
  source: "@HAG.1\n  note: [date 2026-12-21]\n    Testing\n  ",
  cursor: 46,
  manual: false,
  activeActor: "human:dylan",
  todayIso: "2026-12-21",
});
assert(
  siblingAfterNote.context === "statement" &&
    siblingAfterNote.items.some((i) => i.label === "mark") &&
    siblingAfterNote.items.some((i) => i.label === "xref ->"),
  `Expected sibling statement IntelliSense after outdenting note: body, got ${JSON.stringify(siblingAfterNote)}`,
);

// Remote DO sync helpers (OAuth PKCE URL + Rust 3-way mergeForSync reconciliation)
assert(
  normalizeRemoteOrigin("account.route.bible/") === DEFAULT_REMOTE_ORIGIN,
  "normalizeRemoteOrigin must default to https and trim trailing slashes",
);
assert(
  parseEtagRev('"42"') === 42 && parseEtagRev('W/"17"') === 17 && parseEtagRev(null) === 0,
  "parseEtagRev must parse strong and weak /v1/leaf ETag revisions cleanly",
);
const authUrl = new URL(buildObsidianAuthorizeUrl(DEFAULT_REMOTE_ORIGIN, "chal_123", "state_456"));
assert(
  authUrl.origin === DEFAULT_REMOTE_ORIGIN &&
    authUrl.pathname === "/oauth/authorize" &&
    authUrl.searchParams.get("client_id") === OBSIDIAN_OAUTH_CLIENT_ID &&
    authUrl.searchParams.get("redirect_uri") === OBSIDIAN_OAUTH_REDIRECT_URI &&
    authUrl.searchParams.get("code_challenge_method") === "S256",
  `buildObsidianAuthorizeUrl mismatch: ${authUrl.toString()}`,
);

// Scope-aware OAuth vs API key (PAT) helpers
assert(scopesAllowWrite(["read", "leaf:write"]), "OAuth read+leaf:write must allow two-way write");
assert(scopesAllowWrite(["leaf:write"]), "Write API key must allow two-way write");
assert(scopesAllowWrite(["*"]), "Owner scope must allow two-way write");
assert(scopesAllowWrite([]), "Legacy empty scopes must default to write-compatible");
assert(!scopesAllowWrite(["leaf:read"]), "Read-only API key must not allow two-way write");
assert(!scopesAllowWrite(["leaf:propose"]), "Propose-only API key must not allow PUT two-way write");
assert(
  resolveSyncModeForScopes("off", ["leaf:write"]) === "two-way" &&
    resolveSyncModeForScopes("off", ["leaf:read"]) === "pull" &&
    resolveSyncModeForScopes("two-way", ["leaf:read"]) === "pull" &&
    resolveSyncModeForScopes("pull", ["leaf:write"]) === "pull",
  "resolveSyncModeForScopes must auto-select pull for read-only keys and two-way for write keys",
);
assert(
  formatAuthKindLabel("oauth", true) === "route.bible OAuth" &&
    formatAuthKindLabel("pat", true) === "API key" &&
    formatAuthKindLabel("pat", false) === "API key (read-only)",
  "formatAuthKindLabel must distinguish route.bible OAuth, Write API key, and read-only API key",
);
const normPatCfg = normalizeRemoteSyncConfig({
  mode: "pull",
  authKind: "pat",
  accessToken: " sv2.u_1.abc ",
  scopes: ["leaf:read", ""],
});
assert(
  normPatCfg.authKind === "pat" &&
    normPatCfg.accessToken === "sv2.u_1.abc" &&
    normPatCfg.scopes.length === 1 &&
    normPatCfg.scopes[0] === "leaf:read",
  "normalizeRemoteSyncConfig must trim token and preserve valid scopes",
);

// Read-only synced mirror guard (prevents local edits & drift on pull-only / read-only PAT mirrors)
assert(
  isReadOnlySyncedFile("study.leaf", { connected: true, mode: "pull", canWrite: false, vaultPath: "study.leaf" }),
  "Read-only API key synced file must be locked read-only",
);
assert(
  isReadOnlySyncedFile("Bible/study.leaf", { connected: true, mode: "pull", canWrite: true, vaultPath: "/Bible\\study" }),
  "Pull-only mirror mode must lock matching synced file read-only regardless of path slashes/extension",
);
assert(
  isReadOnlySyncedFile("study.leaf", { connected: true, mode: "two-way", canWrite: false, vaultPath: "study.leaf" }),
  "Non-writable token must stay read-only even if mode was tampered to two-way",
);
assert(
  !isReadOnlySyncedFile("study.leaf", { connected: true, mode: "two-way", canWrite: true, vaultPath: "study.leaf" }),
  "Two-way writable synced file must remain editable",
);
assert(
  !isReadOnlySyncedFile("study.leaf", { connected: true, mode: "off", canWrite: false, vaultPath: "study.leaf" }),
  "Paused (off) sync mode must allow local editing",
);
assert(
  !isReadOnlySyncedFile("study.leaf", { connected: false, mode: "pull", canWrite: false, vaultPath: "study.leaf" }),
  "Disconnected file must remain editable",
);
assert(
  !isReadOnlySyncedFile("notes/local.leaf", { connected: true, mode: "pull", canWrite: false, vaultPath: "study.leaf" }),
  "Unrelated local .leaf files in the same vault must remain editable",
);
assert(
  !isReadOnlySyncedFile(null, { connected: true, mode: "pull", canWrite: false, vaultPath: "study.leaf" }),
  "Missing file path must not report read-only",
);

// Duplicate local-copy path naming (never collides with synced file or existing vault copies)
assert(
  nextDuplicateLeafPath("study.leaf", () => false) === "study (copy).leaf",
  "nextDuplicateLeafPath must produce '<stem> (copy).leaf' at vault root",
);
assert(
  nextDuplicateLeafPath(
    "Bible/study.leaf",
    (p) => p === "Bible/study (copy).leaf" || p === "Bible/study (copy 2).leaf",
  ) === "Bible/study (copy 3).leaf",
  "nextDuplicateLeafPath must preserve parent folder and increment copy suffix on collision",
);

const syncBase = 'title "Study"\nv11n eng\nby human:dylan\n\n@ROM.8.1\n  mark gold\n';
const syncLocal = 'title "Study"\nv11n eng\nby human:dylan\n\n@ROM.8.1\n  mark gold\n  note "Obsidian note"\n';
const syncRemote = 'title "Study"\nv11n eng\nby human:dylan\n\n@ROM.8.1\n  mark gold\n\n@JHN.3.16\n  mark blue\n';

const pullOnlyDecision = reconcileRemoteLeafText(engine, {
  mode: "pull",
  localSource: syncLocal,
  remoteSource: syncRemote,
  baseSource: syncBase,
});
assert(
  pullOnlyDecision.writeLocal && !pullOnlyDecision.pushRemote && pullOnlyDecision.nextLocal === syncRemote,
  "Pull-only mode must mirror remote DO source without pushing local changes",
);

const twoWayDecision = reconcileRemoteLeafText(engine, {
  mode: "two-way",
  localSource: syncLocal,
  remoteSource: syncRemote,
  baseSource: syncBase,
});
assert(
  twoWayDecision.writeLocal &&
    twoWayDecision.pushRemote &&
    twoWayDecision.nextLocal.includes("Obsidian note") &&
    twoWayDecision.nextLocal.includes("@JHN.3.16"),
  `Two-way mode must 3-way merge Obsidian + route.bible edits cleanly via Rust mergeForSync:\n${twoWayDecision.nextLocal}`,
);

const fastForwardDecision = reconcileRemoteLeafText(engine, {
  mode: "two-way",
  localSource: syncBase,
  remoteSource: syncRemote,
  baseSource: syncBase,
});
assert(
  fastForwardDecision.writeLocal && !fastForwardDecision.pushRemote && fastForwardDecision.nextLocal === syncRemote,
  "Untouched local file matching baseSource must fast-forward without echoing a push",
);

const anchorRes = engine.completeLeaf({
  mode: "script",
  text: "@ROM.8.1",
  source: "@ROM.8.1",
  cursor: 8,
  manual: false,
  activeActor: "human:dylan",
  todayIso: "2026-12-21",
});
assert(
  anchorRes.context === "anchor" &&
    anchorRes.items[0]?.label === "ROM.8.1" &&
    anchorRes.items[0]?.insertText === "ROM.8.1\n  " &&
    anchorRes.items[0]?.chain === true,
  `Expected @ROM.8.1 completion to insert newline+indent and chain, got ${JSON.stringify(anchorRes.items[0])}`,
);
const stmtRes = engine.completeLeaf({
  mode: "script",
  text: "@ROM.8.1\n  ",
  source: "@ROM.8.1\n  ",
  cursor: 11,
  manual: true,
  activeActor: "human:dylan",
  todayIso: "2026-12-21",
});
assert(
  stmtRes.context === "statement" &&
    stmtRes.items.some((i) => i.label === "mark") &&
    stmtRes.items.some((i) => i.label === "note:") &&
    stmtRes.items.some((i) => i.label === "xref ->"),
  `Expected statement IntelliSense immediately after @ROM.8.1\\n  , got ${JSON.stringify(stmtRes)}`,
);

// 7. Smoke-test built Obsidian CJS bundle in real V8 (`node`) under a mocked Obsidian host,
//    verifying the 3-file embedded gzipped WASM boot, protocol handler, code blocks, and 5 commands.
const smokeScript = `
const Module = require("node:module");
const CM_EXTERNALS = new Set([
  "@codemirror/autocomplete",
  "@codemirror/commands",
  "@codemirror/language",
  "@codemirror/lint",
  "@codemirror/search",
  "@codemirror/state",
  "@codemirror/view",
]);
const origResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (request === "obsidian" || CM_EXTERNALS.has(request)) return request;
  return origResolve.call(this, request, ...rest);
};
let cmInstances = 0;
let cmReadOnlyValues = [];
let cmTxFilters = [];
let cmDocs = [];
for (const cm of CM_EXTERNALS) {
  require.cache[cm] = {
    id: cm,
    filename: cm,
    loaded: true,
    exports: {
      Annotation: { define: () => ({ of: (v) => v }) },
      EditorState: {
        tabSize: { of: () => ({}) },
        readOnly: { of: (v) => { cmReadOnlyValues.push(v); return { __readOnly: v }; } },
        transactionFilter: { of: (fn) => { cmTxFilters.push(fn); return { __txFilter: fn }; } },
        create: ({ doc }) => { cmDocs.push(doc || ""); return { doc: { toString: () => doc || "" } }; },
      },
      RangeSetBuilder: class {},
      Decoration: { none: {}, mark: () => ({}), line: () => ({}) },
      EditorView: class {
        static lineWrapping = {};
        static updateListener = { of: () => ({}) };
        constructor({ state }) { this.state = state; cmInstances++; }
        destroy() {}
        focus() {}
        dispatch() {}
      },
      ViewPlugin: { fromClass: () => ({}) },
      highlightActiveLine: () => ({}),
      lineNumbers: () => ({}),
      keymap: { of: () => ({}) },
      defaultKeymap: [],
      historyKeymap: [],
      history: () => ({}),
      indentMore: () => true,
      indentLess: () => true,
      indentUnit: { of: () => ({}) },
      autocompletion: () => ({}),
      completionKeymap: [],
      acceptCompletion: () => true,
      startCompletion: () => true,
      completionStatus: () => null,
      linter: () => ({}),
      searchKeymap: [],
      highlightSelectionMatches: () => ({}),
    },
  };
}
const createdEls = [];
function makeEl(tag, opts) {
  const initialClasses = ((opts && opts.cls) || "").split(/\\s+/).filter(Boolean);
  const el = {
    tag: tag || "div",
    cls: (opts && opts.cls) || "",
    classes: new Set(initialClasses),
    text: (opts && opts.text) || "",
    hidden: false,
    style: {},
    cssProps: {},
    scrollTop: 0,
    attrs: { ...((opts && opts.attr) || {}) },
    listeners: {},
    value: (opts && opts.attr && opts.attr.value) || "",
    focus() {},
    setSelectionRange() {},
    empty() {},
    remove() {},
    append() {},
    appendChild(c) { return c; },
    insertAdjacentElement() {},
    replaceChild() {},
    closest() { return null; },
    contains() { return false; },
    addClass(...cs) { for (const c of cs) if (c) this.classes.add(c); },
    removeClass(...cs) { for (const c of cs) this.classes.delete(c); },
    toggleClass(c, force) { if (force) this.classes.add(c); else this.classes.delete(c); },
    setCssProps(props) { Object.assign(this.cssProps, props); },
    setCssStyles(styles) { Object.assign(this.style, styles); },
    setText(t) { this.text = t; },
    setAttribute(k, v) { this.attrs[k] = v; },
    getAttribute(k) { return this.attrs[k] ?? null; },
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    createDiv(o) { return makeEl("div", o); },
    createSpan(o) { return makeEl("span", o); },
    createEl(t, o) { return makeEl(t, o); },
  };
  createdEls.push(el);
  return el;
}
globalThis.window = {
  setTimeout: (...args) => setTimeout(...args),
  clearTimeout: (...args) => clearTimeout(...args),
  setInterval: (...args) => setInterval(...args),
  clearInterval: (...args) => clearInterval(...args),
  addEventListener() {},
  removeEventListener() {},
  getSelection: () => null,
};
globalThis.activeDocument = {
  createTextNode: (t) => t,
  createTreeWalker: () => ({ nextNode: () => null }),
};
globalThis.createEl = (t, o) => makeEl(t, o);
globalThis.createFragment = () => makeEl("fragment");
class MockComponent {
  load() {}
  onload() {}
  unload() {}
  onunload() {}
  addChild(c) { return c; }
  registerEvent() {}
}
class MockBase extends MockComponent {
  constructor(app, manifest) { super(); this.app = app; this.manifest = manifest; }
}
const registered = { views: [], viewCreators: {}, exts: [], blocks: [], commands: [], commandMap: {}, protocols: [], settingTabs: [] };
let activeView = null;
const renderedSettings = [];
require.cache["obsidian"] = {
  id: "obsidian",
  filename: "obsidian",
  loaded: true,
  exports: {
    Component: MockComponent,
    MarkdownRenderChild: class extends MockComponent {},
    MarkdownRenderer: { render: async () => {} },
    Plugin: class extends MockBase {
      loadData() { return Promise.resolve({}); }
      saveData() { return Promise.resolve(); }
      addCommand(c) { registered.commands.push(c.id); registered.commandMap[c.id] = c; return c; }
      addStatusBarItem() { return makeEl(); }
      addSettingTab(tab) { registered.settingTabs.push(tab); }
      registerView(t, creator) { registered.views.push(t); registered.viewCreators[t] = creator; }
      registerExtensions(exts, t) { registered.exts.push([exts, t]); }
      registerObsidianProtocolHandler(action) { registered.protocols.push(action); }
      registerMarkdownCodeBlockProcessor(lang) { registered.blocks.push(lang); }
    },
    TextFileView: class extends MockComponent {
      constructor(leaf) {
        super();
        this.leaf = leaf;
        this.app = leaf && leaf.app;
        this.contentEl = makeEl();
        this.data = "";
        this.file = null;
        this.saveCount = 0;
        this.actions = [];
      }
      async onOpen() {}
      async onClose() {}
      onPaneMenu() {}
      addAction(icon, title, cb) {
        const el = makeEl();
        el.icon = icon;
        el.title = title;
        el.cb = cb;
        this.actions.push(el);
        return el;
      }
      requestSave() { this.saveCount++; }
    },
    WorkspaceLeaf: class {},
    PluginSettingTab: class {
      constructor(app, plugin) {
        this.app = app;
        this.plugin = plugin;
        this.containerEl = makeEl();
      }
    },
    Setting: class {
      constructor() {
        this.name = "";
        this.desc = "";
        this.isHeading = false;
        this.dropdownOptions = [];
        this.settingEl = { isConnected: true };
        this.descEl = { setText: (t) => { this.desc = t; } };
        renderedSettings.push(this);
      }
      setName(n) { this.name = n; return this; }
      setDesc(d) { this.desc = d; return this; }
      setHeading() { this.isHeading = true; return this; }
      addText(cb) {
        const t = { inputEl: { type: "text", addEventListener() {} }, setPlaceholder() { return this; }, setValue() { return this; }, onChange() { return this; } };
        cb(t);
        return this;
      }
      addDropdown(cb) {
        const dd = {
          addOption: (v, label) => { this.dropdownOptions.push([v, label]); return dd; },
          setValue: () => dd,
          onChange: () => dd,
        };
        cb(dd);
        return this;
      }
      addButton(cb) {
        const b = { buttonEl: {}, setButtonText() { return this; }, setCta() { return this; }, setWarning() { return this; }, setDisabled() { return this; }, onClick() { return this; } };
        cb(b);
        return this;
      }
    },
    Notice: class {},
    Menu: class {
      constructor() { this.titles = []; }
      addSeparator() { return this; }
      addItem(cb) {
        const item = {
          title: "",
          setTitle(t) { this.title = t; return this; },
          setIcon() { return this; },
          onClick() { return this; },
        };
        cb(item);
        this.titles.push(item.title);
        return this;
      }
    },
    TFile: class {},
    TFolder: class {},
    requestUrl: async () => ({ status: 200, headers: {}, arrayBuffer: new ArrayBuffer(0), json: {}, text: "" }),
    setIcon() {},
    normalizePath: (p) => p.replace(/\\\\/g, "/").replace(/\\/+/g, "/").replace(/^\\/|\\/$/g, ""),
  },
};
const obsExports = require(process.argv[1]);
if (typeof obsExports.default !== "function") {
  throw new Error("Obsidian dist/main.js must export default Plugin class");
}
const sampleDoc = process.argv[2];
(async () => {
  const manifest = { id: "interleaf", name: "Interleaf", version: "0.0.0", minAppVersion: "1.4.0", dir: ".obsidian/plugins/interleaf" };
  const vaultFiles = new Map();
  const openedFiles = [];
  let copiedClipboard = "";
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { clipboard: { writeText: async (txt) => { copiedClipboard = txt; } } },
  });
  const app = {
    vault: {
      configDir: ".obsidian",
      on: (name) => name,
      getAbstractFileByPath: (path) => vaultFiles.get(path) || null,
      create: async (path, content) => {
        const f = { path, basename: path.replace(/^.*\\//, "").replace(/\\.leaf$/i, ""), content };
        vaultFiles.set(path, f);
        return f;
      },
      adapter: { exists: async () => false, read: async () => "", write: async () => {}, remove: async () => {} },
    },
    workspace: {
      on: (name) => name,
      getActiveViewOfType: () => activeView,
      getLeaf: (kind) => ({
        kind,
        view: null,
        openFile: async (f) => { openedFiles.push({ kind, file: f }); },
      }),
    },
  };
  const p = new obsExports.default(app, manifest);
  await p.onload();
  const e = await p.ensureEngine();
  const parsed = e.parse(sampleDoc);
  if (parsed.artifacts.length !== 4 || parsed.diagnostics.length !== 0) {
    throw new Error("3-file embedded WASM parse mismatch");
  }
  if (!registered.exts.some(([exts]) => exts.includes("leaf"))) {
    throw new Error("Plugin did not register .leaf extension");
  }
  if (!registered.blocks.includes("leaf") || !registered.blocks.includes("interleaf")) {
    throw new Error("Plugin did not register leaf/interleaf code block processors");
  }
  if (!registered.protocols.includes("interleaf-auth")) {
    throw new Error("Plugin did not register obsidian://interleaf-auth protocol handler");
  }
  const expectedCommands = [
    "new-leaf-file",
    "toggle-split-view",
    "open-query-creator",
    "toggle-view-mode",
    "duplicate-leaf-copy",
    "copy-leaf-source",
    "format-leaf",
    "pull-remote-leaf",
    "sync-remote-leaf",
  ];
  if (
    registered.commands.length !== expectedCommands.length ||
    !expectedCommands.every((id) => registered.commands.includes(id))
  ) {
    throw new Error("Expected exact 9 commands, got " + JSON.stringify(registered.commands));
  }
  const bsb = await p.ensureBsbCorpus();
  if (bsb.chapterCount !== 1189 || !(bsb.getVerseText("ROM", 8, 1) || "").includes("no condemnation")) {
    throw new Error("Embedded BSB USFM corpus boot failed inside bundled Obsidian plugin");
  }

  // Verify Dual Split View (BSB USFM Scripture | Read-only Raw .leaf) + copy + duplicate + zero mutations
  p.settings.defaultViewMode = "split";
  p.settings.remoteSync = {
    ...p.settings.remoteSync,
    mode: "pull",
    vaultPath: "study.leaf",
    accessToken: "sv2.u_1.readonly",
    authKind: "pat",
    scopes: ["leaf:read"],
  };
  const view = registered.viewCreators["interleaf-leaf-view"]({ app });
  activeView = view;
  view.file = { path: "study.leaf", basename: "study" };
  await view.onOpen();
  const aiDoc = sampleDoc + "\\n@ROM.8.28\\n  note \\"AI draft\\" [by ai:claude-sonnet-4]\\n";
  createdEls.length = 0;
  view.setViewData(aiDoc, true);
  await new Promise((r) => setTimeout(r, 20));
  if (!view.isReadOnly()) throw new Error("Synced pull-only study.leaf must report isReadOnly() === true");
  if (view.getViewMode() !== "split") throw new Error("Default mode must open in Dual split view");
  if (cmInstances < 1 || !cmReadOnlyValues.includes(true) || cmTxFilters.length < 1) {
    throw new Error("Read-only Dual view must mount CodeMirror with EditorState.readOnly.of(true) and transactionFilter");
  }
  const lastDoc = cmDocs[cmDocs.length - 1] || "";
  if (!lastDoc.includes("@ROM.8.1-2") || lastDoc.trim().startsWith("{")) {
    throw new Error("Dual view Raw pane must display unwrapped .leaf chapter text (never JSON), got: " + lastDoc.slice(0, 120));
  }
  if (cmTxFilters[cmTxFilters.length - 1]({ docChanged: true, annotation: () => undefined }).length !== 0) {
    throw new Error("Read-only transactionFilter must reject non-external document changes");
  }
  if (!createdEls.some((el) => el.cls === "il-scripture-title" && el.text === "Romans 8")) {
    throw new Error("Dual view must auto-open BSB Scripture pane to Romans 8");
  }
  if (!createdEls.some((el) => el.cls && el.cls.includes("il-hl-wash") && el.text === "no condemnation")) {
    throw new Error("BSB Scripture pane must render inline phrase mark wash for 'no condemnation'");
  }
  if (createdEls.some((el) => el.cls === "il-verify-btn" || el.text === "Edit source")) {
    throw new Error("Read-only Scripture view must not render Verify buttons or Edit source links");
  }
  // Clicking a reference token in the Raw .leaf pane must jump the Scripture reader to that ref
  const cmHost = createdEls.find((el) => el.cls && el.cls.includes("interleaf-cm-host"));
  if (!cmHost || !(cmHost.listeners.click && cmHost.listeners.click.length > 0)) {
    throw new Error("RawLeafEditor must attach delegated click handler for [data-il-ref] links");
  }
  createdEls.length = 0;
  cmHost.listeners.click[0]({
    metaKey: false,
    ctrlKey: false,
    target: {
      closest: (sel) => (sel === "[data-il-ref]" ? { getAttribute: () => "JHN.3.18" } : null),
    },
  });
  await new Promise((r) => setTimeout(r, 20));
  if (!createdEls.some((el) => el.cls === "il-scripture-title" && el.text === "John 3")) {
    throw new Error("Clicking JHN.3.18 in Raw pane must navigate BSB Scripture reader to John 3");
  }
  if (!createdEls.some((el) => el.cls === "il-verse-dock-ref" && el.text === "John 3:18")) {
    throw new Error("Clicking JHN.3.18 in Raw pane must select John 3:18 in reader");
  }
  // Open Query Creator via command, type partial structured query, verify live Rust IntelliSense pills,
  // Tab acceptance, visual Filter Builder, offline BSB word query, read-only Rule gating, and Open in Raw
  createdEls.length = 0;
  view.openQueryCreator();
  await new Promise((r) => setTimeout(r, 20));
  const qInput = createdEls.find((el) => el.cls === "il-query-input");
  const filterBtn = createdEls.find((el) => el.attrs && el.attrs["aria-label"] === "Toggle filter builder");
  if (!qInput || !qInput.listeners.input || !qInput.listeners.keydown || !filterBtn) {
    throw new Error("openQueryCreator must mount interactive Query Creator input and filter toggle");
  }
  qInput.value = "notes where ";
  qInput.selectionStart = qInput.value.length;
  createdEls.length = 0;
  qInput.listeners.input[0]();
  if (!createdEls.some((el) => el.cls && el.cls.includes("il-q-sug-pill"))) {
    throw new Error("Query Creator must render live Rust IntelliSense suggestion pills while typing");
  }
  // Tab accepts the top Rust IntelliSense completion into the query input
  qInput.listeners.keydown[0]({ key: "Tab", shiftKey: false, preventDefault() {} });
  if (qInput.value === "notes where " || !qInput.value.startsWith("notes where ")) {
    throw new Error("Tab in Query Creator must accept active IntelliSense pill, got: " + qInput.value);
  }
  // Toggle visual Filter Builder and confirm chips render
  createdEls.length = 0;
  filterBtn.listeners.click[0]();
  if (!createdEls.some((el) => el.cls === "il-q-filter-chip")) {
    throw new Error("Filter Builder toggle must render visual filter chips");
  }
  // Offline BSB corpus word query must match across 31,086 verses (and hide Rule pin on read-only mirrors)
  qInput.value = 'verses where word = "shepherd"';
  qInput.selectionStart = qInput.value.length;
  createdEls.length = 0;
  qInput.listeners.input[0]();
  if (!createdEls.some((el) => el.cls === "il-q-count" && /matches/.test(el.text))) {
    throw new Error('Query Creator must match offline BSB verses for word = "shepherd"');
  }
  if (createdEls.some((el) => el.cls === "il-q-pin-rule")) {
    throw new Error("Read-only synced file must not expose Rule pinning swatches in Query Creator");
  }
  // Structured annotation query + Open in Raw handoff
  qInput.value = "notes where tag = #justification";
  qInput.selectionStart = qInput.value.length;
  createdEls.length = 0;
  qInput.listeners.input[0]();
  if (!createdEls.some((el) => el.cls === "il-q-count" && el.text.includes("1 match"))) {
    throw new Error("Query Creator must execute Rust query and display live match count");
  }
  const openRawBtn = createdEls.find((el) => el.cls === "il-q-raw-btn" && el.text === "Open in Raw");
  if (!openRawBtn) {
    throw new Error("Query Creator must expose Open in Raw handoff for matched structured queries");
  }
  createdEls.length = 0;
  openRawBtn.listeners.click[0]();
  await new Promise((r) => setTimeout(r, 20));
  if (!createdEls.some((el) => el.cls && el.cls.includes("is-query"))) {
    throw new Error("Open in Raw must display active Query scope pill in Raw pane bar");
  }
  const queryScopedDoc = cmDocs[cmDocs.length - 1] || "";
  if (!queryScopedDoc.includes("#justification") || queryScopedDoc.trim().startsWith("{")) {
    throw new Error("Open in Raw must display unwrapped query-scoped .leaf text, got: " + queryScopedDoc.slice(0, 120));
  }
  const dupBtn = view.actions.find((a) => a.icon === "files");
  const copyBtn = view.actions.find((a) => a.icon === "copy");
  const splitBtn = view.actions.find((a) => a.icon === "columns");
  const modeBtn = view.actions.find((a) => a.icon === "pencil" || a.icon === "book-open");
  if (!splitBtn) throw new Error("Plugin must register Dual view (columns) header icon");
  if (!dupBtn || dupBtn.hidden || dupBtn.classes.has("interleaf-is-hidden")) {
    throw new Error("Read-only synced file must show Duplicate to local copy header icon");
  }
  if (!copyBtn || copyBtn.hidden || copyBtn.classes.has("interleaf-is-hidden")) {
    throw new Error("Read-only synced file must show Copy .leaf source header icon");
  }
  view.setViewMode("reading");
  if (!modeBtn || modeBtn.attrs["aria-label"] !== "View .leaf source (read-only)") {
    throw new Error("Read-only Reading view header toggle must be labeled View .leaf source (read-only)");
  }
  view.toggleViewMode();
  if (view.getViewMode() !== "source") {
    throw new Error("toggleViewMode from reading must switch to source");
  }
  await view.formatDocument();
  await view.orderDocument("recent");
  if (view.saveCount !== 0) {
    throw new Error("Read-only synced file must reject format/order mutations without saving");
  }
  // Copy & Duplicate from read-only mirror
  await view.copySourceToClipboard();
  if (copiedClipboard !== aiDoc) {
    throw new Error("Copy .leaf source must copy exact raw .leaf content to clipboard");
  }
  const dupPath = await view.duplicateToLocalCopy();
  if (
    dupPath !== "study (copy).leaf" ||
    !vaultFiles.has("study (copy).leaf") ||
    vaultFiles.get("study (copy).leaf").content !== aiDoc ||
    openedFiles.length !== 1 ||
    openedFiles[0].kind !== "tab"
  ) {
    throw new Error("Duplicate to editable local copy must create study (copy).leaf and open it in a new tab");
  }
  const { Menu } = require("obsidian");
  const roMenu = new Menu();
  view.onPaneMenu(roMenu, "more-options");
  if (roMenu.titles.some((t) => /Format \\.leaf|Order:/i.test(t))) {
    throw new Error("Read-only pane menu must omit mutating Format/Order entries, got " + JSON.stringify(roMenu.titles));
  }
  if (
    !roMenu.titles.includes("Dual view (Scripture + .leaf)") ||
    !roMenu.titles.includes("Duplicate to editable local copy") ||
    !roMenu.titles.includes("Copy .leaf source")
  ) {
    throw new Error("Read-only pane menu must include Dual view, Duplicate, and Copy entries, got " + JSON.stringify(roMenu.titles));
  }
  if (
    registered.commandMap["toggle-split-view"].checkCallback(true) !== true ||
    registered.commandMap["toggle-view-mode"].checkCallback(true) !== true ||
    registered.commandMap["duplicate-leaf-copy"].checkCallback(true) !== true ||
    registered.commandMap["copy-leaf-source"].checkCallback(true) !== true ||
    registered.commandMap["format-leaf"].checkCallback(true) !== false
  ) {
    throw new Error("Command palette gating mismatch for read-only synced .leaf file");
  }
  // Unrelated local .leaf file in the same vault must stay editable (and render Verify buttons in Scripture view)
  p.settings.defaultViewMode = "reading";
  view.file = { path: "local.leaf", basename: "local" };
  createdEls.length = 0;
  view.setViewData(aiDoc, true);
  await new Promise((r) => setTimeout(r, 20));
  if (view.isReadOnly()) throw new Error("Unrelated local .leaf file must not be locked read-only");
  if (
    !dupBtn.hidden ||
    !dupBtn.classes.has("interleaf-is-hidden") ||
    !copyBtn.hidden ||
    !copyBtn.classes.has("interleaf-is-hidden")
  ) {
    throw new Error("Editable local .leaf file should keep header chrome clean (copy/duplicate in pane menu & palette)");
  }
  if (modeBtn.attrs["aria-label"] !== "Edit .leaf source") {
    throw new Error("Editable local .leaf file must label mode toggle as Edit .leaf source");
  }
  if (!createdEls.some((el) => el.cls === "il-verify-btn")) {
    throw new Error("Editable local .leaf file must render Verify buttons on AI-proposed entries in Scripture view");
  }
  // Editable local .leaf file exposes Rule pinning in Query Creator and persists a live rule via Rust applyRule
  createdEls.length = 0;
  view.openQueryCreator();
  await new Promise((r) => setTimeout(r, 20));
  const editQInput = createdEls.find((el) => el.cls === "il-query-input");
  editQInput.value = 'verses where word = "condemnation"';
  editQInput.selectionStart = editQInput.value.length;
  createdEls.length = 0;
  editQInput.listeners.input[0]();
  const pinGold = createdEls.find((el) => el.cls === "il-dock-swatch is-gold" && el.attrs["aria-label"] === "Pin as gold rule");
  if (!pinGold) {
    throw new Error("Editable .leaf file must expose Rule pinning swatches for matched verse queries");
  }
  pinGold.listeners.click[0]();
  if (!view.getViewData().includes("rule ") || view.saveCount < 1) {
    throw new Error("Clicking a Rule swatch in Query Creator must save a live rule into the .leaf document");
  }
  if (registered.commandMap["format-leaf"].checkCallback(true) !== true) {
    throw new Error("Format command must stay enabled for unrelated local .leaf files");
  }
  await view.onClose();

  // Verify settings clarity, progressive disclosure, and impossible-state removal
  const tab = registered.settingTabs[0];
  if (!tab) throw new Error("Plugin did not register InterleafSettingTab");
  // 1) Read-only API key connected: hide Two-way option, plain author/origin values, zero internal jargon
  p.settings.actor = "human:reader";
  if (tab.getControlValue("actor") !== "") {
    throw new Error("Default human:reader author must display blank with placeholder");
  }
  p.settings.actor = "human:dylan";
  if (tab.getControlValue("actor") !== "dylan") {
    throw new Error("Human author input must omit human: prefix");
  }
  if (tab.getControlValue("remoteSync.origin") !== "") {
    throw new Error("Default sync server origin must display blank with placeholder");
  }
  const defs = tab.getSettingDefinitions();
  const syncGroup = defs.find((d) => d.type === "group" && d.id === "remote-sync");
  const findItem = (id) => syncGroup.items.find((it) => it.id === id);
  if (findItem("remote-pat").visible() !== false || findItem("remote-sync-mode").visible() !== true || findItem("remote-vault-path").visible() !== true) {
    throw new Error("Connected settings must hide API key input and show Sync mode + Synced .leaf file");
  }
  renderedSettings.length = 0;
  tab.display();
  const roSyncMode = renderedSettings.find((s) => s.name === "Sync mode");
  if (!roSyncMode || roSyncMode.dropdownOptions.some(([v]) => v === "two-way")) {
    throw new Error("Read-only API key must omit Two-way from Sync mode dropdown: " + JSON.stringify(roSyncMode && roSyncMode.dropdownOptions));
  }
  for (const s of renderedSettings) {
    if (/Durable Object|Interleaf Worker|Rust 3-way|\`by\`|rev #/i.test(s.desc)) {
      throw new Error("Settings copy leaked internal jargon: " + s.desc);
    }
  }
  // 2) Disconnected: show API key, hide Sync mode & Synced .leaf file
  p.settings.remoteSync = { ...p.settings.remoteSync, accessToken: "", mode: "off", authKind: "", scopes: [] };
  if (findItem("remote-pat").visible() !== true || findItem("remote-sync-mode").visible() !== false || findItem("remote-vault-path").visible() !== false) {
    throw new Error("Disconnected settings must hide Sync mode and Synced .leaf file");
  }
  // 3) Connected with OAuth (writable): Sync mode includes Two-way
  p.settings.remoteSync = { ...p.settings.remoteSync, accessToken: "oauth_tok", mode: "two-way", authKind: "oauth", scopes: ["read", "leaf:write"] };
  renderedSettings.length = 0;
  tab.display();
  const rwSyncMode = renderedSettings.find((s) => s.name === "Sync mode");
  if (!rwSyncMode || !rwSyncMode.dropdownOptions.some(([v]) => v === "two-way")) {
    throw new Error("Writable OAuth session must include Two-way in Sync mode dropdown");
  }
  tab.hide();
})().catch((err) => { console.error(err); process.exit(1); });
`;
run("node", ["-e", smokeScript, obsBundlePath, docSrc]);
checks += 26;

// 8. Verify standalone Obsidian Community Plugins mirror staging has zero monorepo imports
const mirrorTmp = fs.mkdtempSync(path.join(os.tmpdir(), "interleaf-obs-mirror-check-"));
try {
  stageStandaloneObsidianRepo(mirrorTmp);
  for (const reqFile of [
    "manifest.json",
    "versions.json",
    "styles.css",
    "bsb-usfm.dat.gz",
    "README.md",
    "LICENSE",
    "package.json",
    "build.mjs",
    "src/main.ts",
    ".github/workflows/release.yml",
  ]) {
    assert(fs.existsSync(path.join(mirrorTmp, reqFile)), `Standalone Obsidian mirror missing ${reqFile}`);
  }
  const mirrorCss = fs.readFileSync(path.join(mirrorTmp, "styles.css"), "utf8");
  assert(!mirrorCss.includes("!important"), "Obsidian styles.css must not contain !important");
  assert(!mirrorCss.includes("box-decoration-break"), "Obsidian styles.css must not use box-decoration-break");
  assert(!/text-decoration-(?:color|thickness|style)/.test(mirrorCss), "Obsidian styles.css must not use unsupported text-decoration-* subproperties");
  assert(!/\btext-indent\s*:/.test(mirrorCss), "Obsidian styles.css must not use text-indent (flagged by Obsidian 1.4.5 CSS browser-feature lint)");
  for (const f of fs.readdirSync(path.join(mirrorTmp, "src")).filter((x) => x.endsWith(".ts"))) {
    const body = fs.readFileSync(path.join(mirrorTmp, "src", f), "utf8");
    assert(!body.includes("../../../packages/interleaf"), `Standalone mirror src/${f} leaked monorepo relative import`);
    if (!f.endsWith(".d.ts")) {
      assert(
        !/\.style\.[a-zA-Z]+\s*=/.test(body),
        `Standalone mirror src/${f} must not assign element.style.* directly (use CSS classes, setCssProps, or setCssStyles)`,
      );
      assert(
        !/(?<![.\w])(?:setTimeout|clearTimeout|setInterval|clearInterval)\s*\(/.test(body),
        `Standalone mirror src/${f} must prefix timer calls with window. for Obsidian popout window compatibility`,
      );
    }
  }
} finally {
  fs.rmSync(mirrorTmp, { recursive: true, force: true });
}

// 9. Verify GitHub Linguist sample .leaf files parse cleanly against single-source WASM
const romansSample = engine.parse(fs.readFileSync(path.join(ROOT, "editors/linguist/samples/romans-8.leaf"), "utf8"));
assert(
  romansSample.diagnostics.length === 0,
  `editors/linguist/samples/romans-8.leaf expected 0 diagnostics, got ${JSON.stringify(romansSample.diagnostics)}`,
);
const ruleSample = engine.parse(fs.readFileSync(path.join(ROOT, "editors/linguist/samples/strongs-rule.leaf"), "utf8"));
assert(
  ruleSample.diagnostics.filter((d) => d.severity === "error").length === 0,
  `editors/linguist/samples/strongs-rule.leaf expected 0 errors, got ${JSON.stringify(ruleSample.diagnostics)}`,
);

console.log(
  `ALL EDITOR & LINGUIST CHECKS PASSED (${checks} assertions, v${rootVer}, VS Code + Obsidian 3-file embedded WASM + SHA-256 synced).`,
);
