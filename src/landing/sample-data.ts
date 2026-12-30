export interface DecadeFold {
  readonly index: string;
  readonly year: string;
  readonly label: string;
  readonly actor: string;
  readonly summary: string;
  readonly query: string;
  readonly ref: string;
  readonly highlightLineMatch: string;
}

export interface VerseSnippet {
  readonly ref: string;
  readonly title: string;
  readonly translation: string;
  readonly text: string;
  readonly highlightPhrase?: string;
  readonly highlightStyle?: "blue" | "gold";
}

export interface SyntaxAnatomyItem {
  readonly id: string;
  readonly token: string;
  readonly sampleLine: string;
  readonly plainEnglish: string;
}

export interface ImportSample {
  readonly id: string;
  readonly label: string;
  readonly filename: string;
  readonly format: "markdown" | "youversion" | "logos" | "obsidian" | "leaf";
  readonly content: string;
}

export type SdkId = "swift" | "kotlin" | "js" | "rust" | "python" | "go";

export interface SdkExample {
  readonly id: SdkId;
  readonly label: string;
  readonly install: string;
  readonly runtimeNote: string;
  readonly exportCode: string;
  readonly importCode: string;
}

export const SDK_EXAMPLES: readonly SdkExample[] = [
  {
    id: "swift",
    label: "Swift",
    install: '.package(url: "https://github.com/dpshde/interleaf", from: "<version>")',
    runtimeNote: "5-slice Apple XCFramework · iOS & macOS · zero Cargo needed",
    exportCode: `import InterleafCore

// Export your app's highlights & notes to canonical UTF-8 .leaf
let updated = InterleafCore.applyMutation([
    "op": "applyGuiMark",
    "source": baseLeaf,
    "ref": "ROM.8.1",
    "style": "gold",
    "actor": "human:dylan",
])
let canonicalLeaf = InterleafCore.formatDocument(updated)`,
    importCode: `import InterleafCore

// Import any user .leaf file with offline 85-book v11n: eng checks
let doc = InterleafCore.parseDocument(userLeafText)
guard doc.diagnostics.isEmpty else { return }

for artifact in doc.artifacts {
    // Map canonical USFM refs (ROM.8.1-2), marks, notes, xrefs & reads
    storeInApp(artifact)
}`,
  },
  {
    id: "kotlin",
    label: "Kotlin",
    install: 'implementation("bible.interleaf:interleaf-android:<version>")',
    runtimeNote: "16 KB-aligned 3-ABI AAR on Maven Central · zero runtime deps",
    exportCode: `import bible.interleaf.InterleafCore
import org.json.JSONObject

// Export a highlight to canonical UTF-8 .leaf
val updated = InterleafCore.applyMutation(
    JSONObject()
        .put("op", "applyGuiMark")
        .put("source", baseLeaf)
        .put("ref", "ROM.8.1")
        .put("style", "gold")
        .put("actor", "human:dylan")
)
val canonicalLeaf = InterleafCore.formatDocument(updated)`,
    importCode: `import bible.interleaf.InterleafCore
import org.json.JSONObject

// Import & validate any .leaf file against 85-book v11n: eng
val doc = JSONObject(InterleafCore.parseDocumentJson(userLeafText))
val artifacts = doc.getJSONArray("artifacts")
val diagnostics = doc.getJSONArray("diagnostics")

// Lossless 3-way merge when re-importing external edits
val merged = InterleafCore.mergeForSync(local, remote, base).merged`,
  },
  {
    id: "js",
    label: "JS / TS",
    install: "npm i interleaf",
    runtimeNote: "Zero-dep ESM + .d.ts over WASM · Browser, Node, Bun, Workers",
    exportCode: `import { loadInterleaf } from "interleaf";

const leaf = await loadInterleaf();

// Export highlights & margin notes to canonical .leaf
const updated = leaf.applyMutation({
  op: "applyGuiPhraseMark",
  source: baseLeaf,
  ref: "ROM.8.1",
  style: "gold",
  phrase: "no condemnation",
  tr: "BSB",
});
const canonicalLeaf = leaf.format(updated);`,
    importCode: `import { loadInterleaf } from "interleaf";

const leaf = await loadInterleaf();

// Parse & validate any user .leaf file offline (85 books, v11n: eng)
const doc = leaf.parse(userLeafText);
// doc.artifacts -> marks, notes, xrefs, reads; doc.diagnostics -> []

// Or convert YouVersion / Logos / Obsidian exports straight to .leaf
const imported = leaf.importToLeaf(rawExport, { format: "auto", by: "human:dylan" });`,
  },
  {
    id: "rust",
    label: "Rust",
    install: "cargo add interleaf-core",
    runtimeNote: "Zero external crate dependencies · #![forbid(unsafe_code)]",
    exportCode: `use interleaf_core::{format_document, parse_document};

// Part I default crate: std-only parser, validator & canonical formatter
let canonical = format_document(source);
let doc = parse_document(&canonical);
assert!(doc.diagnostics.is_empty());

// Enable features = ["full"] for apply_gui_mark & merge_leaf_for_sync`,
    importCode: `use interleaf_core::{parse_document, Artifact};

let doc = parse_document(user_leaf_text);
for artifact in &doc.artifacts {
    match artifact {
        Artifact::Mark(m) => save_highlight(&m.ref_str, &m.style, m.quote.as_deref()),
        Artifact::Note(n) => save_note(&n.ref_str, &n.text),
        Artifact::Xref(x) => save_xref(&x.from, &x.to, &x.rel),
        Artifact::Read(r) => save_read(&r.ref_str, &r.date),
    }
}`,
  },
  {
    id: "python",
    label: "Python",
    install: "pip install interleaf-core",
    runtimeNote: "Zero-dep universal ctypes wheels · macOS, Linux, Windows",
    exportCode: `import interleaf_core as interleaf

# Export highlights & notes into canonical UTF-8 .leaf
updated = interleaf.apply_mutation({
    "op": "applyGuiMark",
    "source": base_leaf,
    "ref": "ROM.8.1",
    "style": "gold",
    "actor": "human:dylan",
})
canonical_leaf = interleaf.format(updated)`,
    importCode: `import interleaf_core as interleaf

# Import & validate any .leaf file offline (85-book v11n: eng)
doc = interleaf.parse(user_leaf_text)
assert doc["diagnostics"] == []

for artifact in doc["artifacts"]:
    save_in_app(artifact["kind"], artifact.get("ref"), artifact)`,
  },
  {
    id: "go",
    label: "Go",
    install: "go get github.com/dpshde/interleaf/cli/leaf",
    runtimeNote: "Pure Go (CGO_ENABLED=0) over embedded WASM via wazero",
    exportCode: `import "github.com/dpshde/interleaf/cli/leaf"

// Format & validate canonical .leaf output
canonical := leaf.FormatSource(rawLeaf)
doc := leaf.Parse(canonical)

// Resolve external disk or Git edits via 3-way semantic merge
res, err := leaf.MergeLeafForSync(local, remote, base)`,
    importCode: `import "github.com/dpshde/interleaf/cli/leaf"

// Parse any user .leaf file with 85-book v11n: eng validation
doc := leaf.Parse(userLeafText)
if len(doc.Diagnostics) == 0 {
    for _, art := range doc.Artifacts {
        saveInApp(art.Kind, art.PrimaryRef(), art)
    }
}`,
  },
];

export const ILLUSTRATIVE_LEAF_SOURCE = `by human:dylan
v11n eng

@ROM.8.1-2
  read 1998-04-12, 2006-09-18, 2024-03-14, 2026-12-15
  mark blue "no condemnation" #justification [date 1998-04-12, tr BSB]
  xref -> ROM.5.1, JHN.3.18 [rel parallel, by source:tsk, date 2006-09-18]
  note: #justification [date 2006-09-18]
    - Forensic acquittal shifts Paul out of ch. 7 into union with Christ.
    - "No condemnation" (G2631) answers [[ROM.5.16]].

@ROM.8.15-17
  mark underline "Abba, Father!" #adoption [date 2019-06-08]
  xref <-> GAL.4.6 [rel quotes, by ai:gemini-4-neon, date 2026-02-18]
  note: #adoption [by ai:gemini-4-neon, date 2026-02-18]
    Spirit of adoption; echoes [[GAL.4.6]].

@ROM.5.1
  mark gold "peace with God" #justification [date 2011-11-03]
  note: #family #justification [date 2011-11-03]
    Read the night Clara was born — justified by faith, peace with God.

@ROM.8.38-39
  mark gold "nothing can separate us" #assurance [by human:clara, date 2058-05-04]
  note: #family #assurance [by human:clara, date 2058-05-04]
    Dad passed me his Bible file after graduation. Adding my first highlight here.

chain "Seed of the Woman" [rel fulfills, by human:dylan, date 2019-06-08]
  GEN.3.15 -> ISA.53.5 -> GAL.4.4 -> ROM.8.3 -> REV.12.9

rule "Spirit (G4151) in Romans 8" [by ai:gemini-4-neon]
  where ref in ROM.8 and strongs = G4151
  mark gold #pneuma`;

export const DECADE_FOLDS: readonly DecadeFold[] = [
  {
    index: "01",
    year: "1998",
    label: "First Highlight",
    actor: "human:dylan",
    summary: "First highlight anchored to ROM.8.1-2.",
    query: "marks where ref in ROM.8",
    ref: "ROM.8.1-2",
    highlightLineMatch: 'mark blue "no condemnation"',
  },
  {
    index: "02",
    year: "2006",
    label: "Margin Notes",
    actor: "human:dylan",
    summary: "Margin outlines attach beneath the same verse.",
    query: "notes where ref in ROM.8 and tag = #justification",
    ref: "ROM.8.1-2",
    highlightLineMatch: "note: #justification",
  },
  {
    index: "03",
    year: "2019",
    label: "Chains & Links",
    actor: "human:dylan",
    summary: "Theme chains link Genesis 3:15 to Revelation 12:9.",
    query: "chains",
    ref: "GEN.3.15",
    highlightLineMatch: 'chain "Seed of the Woman"',
  },
  {
    index: "04",
    year: "2026",
    label: "AI Provenance",
    actor: "human:dylan",
    summary: "AI drafts stay proposed until a human verifies them.",
    query: "notes where ref in ROM",
    ref: "ROM.8.1-2",
    highlightLineMatch: "@ROM.8.1-2",
  },
  {
    index: "05",
    year: "2058",
    label: "Passed On",
    actor: "human:clara",
    summary: "Clara opens the same file in any app and adds her own highlights.",
    query: "artifacts where by = human:clara",
    ref: "ROM.8.38-39",
    highlightLineMatch: "by human:clara",
  },
];

export const VERSE_SNIPPETS: Readonly<Record<string, VerseSnippet>> = {
  "GEN.3.15": {
    ref: "GEN.3.15",
    title: "Genesis 3:15",
    translation: "BSB",
    text: "And I will put enmity between you and the woman, and between your seed and her seed. He will crush your head, and you will strike his heel.",
    highlightPhrase: "her seed",
    highlightStyle: "gold",
  },
  "ROM.8.1-2": {
    ref: "ROM.8.1-2",
    title: "Romans 8:1–2",
    translation: "BSB",
    text: "Therefore, there is now no condemnation for those who are in Christ Jesus. For in Christ Jesus the law of the Spirit of life set you free from the law of sin and death.",
    highlightPhrase: "no condemnation",
    highlightStyle: "blue",
  },
  "ROM.8": {
    ref: "ROM.8",
    title: "Romans 8:1–2",
    translation: "BSB",
    text: "Therefore, there is now no condemnation for those who are in Christ Jesus. For in Christ Jesus the law of the Spirit of life set you free from the law of sin and death.",
    highlightPhrase: "no condemnation",
    highlightStyle: "blue",
  },
  "ROM.5.1": {
    ref: "ROM.5.1",
    title: "Romans 5:1",
    translation: "BSB",
    text: "Therefore, since we have been justified through faith, we have peace with God through our Lord Jesus Christ.",
    highlightPhrase: "peace with God",
    highlightStyle: "gold",
  },
  "ROM.8.15-17": {
    ref: "ROM.8.15-17",
    title: "Romans 8:15",
    translation: "BSB",
    text: "For you did not receive a spirit of slavery that returns you to fear, but you received the Spirit of sonship, by whom we cry, “Abba, Father!”",
    highlightPhrase: "Abba, Father!",
    highlightStyle: "gold",
  },
  "ROM.8.38-39": {
    ref: "ROM.8.38-39",
    title: "Romans 8:38–39",
    translation: "BSB",
    text: "For I am convinced that neither death nor life, neither angels nor principalities, neither the present nor the future, nor any powers... will be able to separate us from the love of God that is in Christ Jesus our Lord.",
    highlightPhrase: "separate us from the love of God",
    highlightStyle: "gold",
  },
};

export const SYNTAX_ANATOMY: readonly SyntaxAnatomyItem[] = [
  {
    id: "anchor",
    token: "@ROM.8.1-2",
    sampleLine: "@ROM.8.1-2",
    plainEnglish: "Romans 8:1–2 in any translation.",
  },
  {
    id: "mark",
    token: "mark",
    sampleLine: 'mark blue "no condemnation" #justification [date 1998-04-12]',
    plainEnglish: "Colored highlight, tag, and date.",
  },
  {
    id: "note",
    token: "note:",
    sampleLine: 'note: #justification [date 2006-09-18]\n  - Forensic acquittal shifts Paul into union with Christ.\n  - "No condemnation" (G2631) answers [[ROM.5.16]].',
    plainEnglish: "Single or multi-line margin note.",
  },
  {
    id: "xref",
    token: "xref",
    sampleLine: "xref -> ROM.5.1, JHN.3.18 [rel parallel, by source:tsk]",
    plainEnglish: "Typed cross-reference link.",
  },
  {
    id: "read",
    token: "read",
    sampleLine: 'read 1998-04-12, 2006-09-18, 2026-12-15 [plan "Church 2026"]',
    plainEnglish: "Dated chapter reading history.",
  },
  {
    id: "chain",
    token: "chain",
    sampleLine: 'chain "Seed of the Woman" [rel fulfills]\n  GEN.3.15 -> ISA.53.5 -> GAL.4.4 -> ROM.8.3 -> REV.12.9',
    plainEnglish: "Ordered theme chain across Scripture.",
  },
];

export const IMPORT_SAMPLES: readonly ImportSample[] = [
  {
    id: "youversion",
    label: "YouVersion",
    filename: "youversion-highlights.json",
    format: "youversion",
    content: JSON.stringify(
      [
        {
          reference: "Romans 8:1",
          color: "blue",
          text: "no condemnation for those who are in Christ Jesus",
          note: "Anchor verse from Sunday morning sermon",
          created_at: "2024-03-14",
        },
        {
          reference: "Psalm 23:1-3",
          color: "yellow",
          text: "The LORD is my shepherd",
          note: "Memorized with the kids",
          created_at: "2025-07-02",
        },
      ],
      null,
      2,
    ),
  },
  {
    id: "logos",
    label: "Logos CSV",
    filename: "logos-notes.csv",
    format: "logos",
    content: `Reference,Highlight,Quote,Note,Tags,Date
"Romans 8:1-2",blue,"no condemnation","Forensic acquittal in Christ","justification,romans",2023-11-12
"Isaiah 53:5",gold,"pierced for our transgressions","Fourth Servant Song fulfillment","servant,gospel",2024-04-05`,
  },
  {
    id: "obsidian",
    label: "Obsidian",
    filename: "Romans-8.md",
    format: "obsidian",
    content: `---
tags: [romans, justification]
date: 2025-09-02
---
# Romans 8:1-2

> There is therefore now no condemnation for those who are in Christ Jesus.

Forensic acquittal moves Paul out of chapter 7 into life in the Spirit. See also [[Romans 5:1]].`,
  },
  {
    id: "route-bible",
    label: "route.bible",
    filename: "route-bible.leaf",
    format: "leaf",
    content: `title "My route.bible Study"
v11n eng
by human:dylan

@ROM.8.1-2
  mark blue "no condemnation" #justification [date 2026-01-14]
  note: #justification [date 2026-01-14]
    Life in the Spirit replaces fear with adoption.
  read 2026-01-14 [plan "Church 2026"]`,
  },
  {
    id: "capture",
    label: "Plain text",
    filename: "study-notes.txt",
    format: "markdown",
    content: `Romans 8:1
Forensic acquittal: no condemnation in Christ Jesus.
cf. John 3:18

1 Samuel 14:6
Nothing can hinder the Lord from saving by many or by few.
See 1 Samuel 17:47

Psalm 23:1-3
The LORD is my shepherd — memorized with the kids.`,
  },
];
