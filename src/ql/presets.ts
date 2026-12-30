/**
 * Curated examples, inline overlay sample, AI setup snippets,
 * code builders, and `.leaf` syntax highlighting for `/ql`.
 */

export type QlMode = "query" | "passage" | "lexicon" | "interlinear" | "catalog";
export type OutputTab = "study" | "leaf" | "json" | "copy";
export type CopyLang = "curl" | "mcp" | "js" | "python";
export type AgentSetupTab = "claude" | "chatgpt" | "cursor" | "skill";

export function getAgentSetup(tab: AgentSetupTab, origin: string): string {
  const mcpUrl = `${origin}/mcp/public`;
  const openApiUrl = `${origin}/openapi.json`;
  if (tab === "claude") {
    return `# Claude Code\nclaude mcp add --transport http interleaf ${mcpUrl}\n\n# Claude.ai or Claude Desktop connector URL (no login required)\n${mcpUrl}`;
  }
  if (tab === "chatgpt") {
    return `# Custom GPT Actions OpenAPI URL (Authentication: None)\n${openApiUrl}\n\n# ChatGPT MCP connector URL\n${mcpUrl}`;
  }
  if (tab === "cursor") {
    return JSON.stringify({ mcpServers: { interleaf: { url: mcpUrl } } }, null, 2);
  }
  return `# Install Agent Skill\nmkdir -p ~/.agents/skills/interleaf && curl -fsSL ${origin}/skills/interleaf/SKILL.md -o ~/.agents/skills/interleaf/SKILL.md\n\n# Discovery\n${origin}/llms.txt`;
}

export interface QlPreset {
  readonly id: string;
  readonly label: string;
  readonly mode: QlMode;
  readonly input: string;
  readonly packs?: string;
  readonly limit?: number;
  readonly lang?: "" | "greek" | "hebrew";
  readonly overlay?: string;
}

export const DEFAULT_OVERLAY_LEAF = [
  "v11n eng",
  "by human:you",
  "",
  "@ROM.8.29",
  "  note: #predestination #christology",
  "    Notice how Paul links foreknowledge directly to conformity to the image of the Son.",
].join("\n");

export const QUERY_PRESETS: readonly QlPreset[] = [
  {
    id: "g4309",
    label: "Predestination (G4309)",
    mode: "query",
    input: "notes where ref in (ACT.4, ROM.8, 1CO.2, EPH.1) and strongs = G4309 group by by",
    limit: 250,
  },
  {
    id: "g4151",
    label: "Spirit (G4151) in Romans 8",
    mode: "query",
    input: "notes where ref in ROM.8 and strongs = G4151 group by by",
    limit: 200,
  },
  {
    id: "h430",
    label: "Elohim (H430) in Genesis 1",
    mode: "query",
    input: "notes where ref in GEN.1 and strongs = H430 group by by",
    limit: 200,
  },
  {
    id: "h2617",
    label: "Steadfast love (H2617) by book",
    mode: "query",
    input: "verses where strongs = H2617 and testament = OT group by book",
    limit: 250,
  },
  {
    id: "isa53",
    label: "Isaiah 53 chains",
    mode: "query",
    input: "chains where links in ISA.53 limit 25",
    limit: 25,
  },
  {
    id: "overlay-post",
    label: "Your notes with Calvin and Westminster",
    mode: "query",
    input: 'notes where ref in ROM.8 and text contains "predestin" group by by',
    packs: "john-calvin,westminster_confession_of_faith",
    limit: 100,
    overlay: DEFAULT_OVERLAY_LEAF,
  },
];

export const PASSAGE_PRESETS: readonly QlPreset[] = [
  { id: "p-rom828", label: "Romans 8:28", mode: "passage", input: "ROM.8.28", limit: 100 },
  { id: "p-psa23", label: "Psalm 23:1", mode: "passage", input: "PSA.23.1", limit: 100 },
  { id: "p-jhn11", label: "John 1:1", mode: "passage", input: "John 1:1", limit: 100 },
  { id: "p-isa53", label: "Isaiah 53:5", mode: "passage", input: "ISA.53.5", limit: 100 },
];

export const LEXICON_PRESETS: readonly QlPreset[] = [
  { id: "l-g4309", label: "G4309 προορίζω", mode: "lexicon", input: "G4309" },
  { id: "l-g5485", label: "G5485 χάρις", mode: "lexicon", input: "G5485" },
  { id: "l-g4151", label: "G4151 πνεῦμα", mode: "lexicon", input: "G4151" },
  { id: "l-h2617", label: "H2617 חֶסֶד", mode: "lexicon", input: "H2617" },
  { id: "l-search", label: "Hebrew covenant", mode: "lexicon", input: "covenant", lang: "hebrew" },
];

export const INTERLINEAR_PRESETS: readonly QlPreset[] = [
  { id: "i-rom828", label: "ROM.8.28-30", mode: "interlinear", input: "ROM.8.28-30" },
  { id: "i-jhn11", label: "JHN.1.1-5", mode: "interlinear", input: "JHN.1.1-5" },
  { id: "i-psa23", label: "PSA.23", mode: "interlinear", input: "PSA.23" },
  { id: "i-gen11", label: "GEN.1.1-3", mode: "interlinear", input: "GEN.1.1-3" },
];

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function highlightLeafSource(raw: string): string {
  return raw
    .split("\n")
    .map((line) => {
      const esc = escapeHtml(line);
      if (line.startsWith("#")) return `<span class="hl-comment">${esc}</span>`;
      if (line.startsWith("@")) return `<span class="hl-anchor">${esc}</span>`;
      if (/^(title|v11n|by|date|chain|rule)\b/.test(line)) {
        return esc
          .replace(/^(title|v11n|by|date|chain|rule)\b/, '<span class="hl-kw">$1</span>')
          .replace(/(by ai:[a-zA-Z0-9._:-]+)/g, '<span class="hl-ai">$1</span>');
      }
      return esc
        .replace(/(\[[^\]]*by ai:[^\]]*\])/g, '<span class="hl-ai">$1</span>')
        .replace(/(#[a-zA-Z0-9_-]+)/g, '<span class="hl-anchor">$1</span>');
    })
    .join("\n");
}

export function formatActorDisplay(raw: string | null | undefined): { label: string; kind: "human" | "ai" | "source" } {
  const s = (raw ?? "").trim();
  if (!s) return { label: "Interleaf Library", kind: "source" };
  if (s.startsWith("human:")) {
    return { label: s.slice(6).replace(/^"|"$/g, ""), kind: "human" };
  }
  if (s.startsWith("ai:")) {
    return { label: s, kind: "ai" };
  }
  if (s.startsWith("source:")) {
    const id = s.slice(7).toLowerCase();
    if (id === "unfoldingword-tn") return { label: "unfoldingWord TN", kind: "source" };
    if (id === "tsk") return { label: "Treasury of Scripture Knowledge", kind: "source" };
    if (id === "bsb") return { label: "BSB", kind: "source" };
    const minor = new Set(["of", "the", "and", "in", "on", "for", "to"]);
    const clean = id
      .split(/[-_]+/)
      .filter(Boolean)
      .map((w, idx) => (idx > 0 && minor.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)))
      .join(" ");
    return { label: clean, kind: "source" };
  }
  return { label: s, kind: "source" };
}

export interface SnippetContext {
  readonly origin: string;
  readonly mode: QlMode;
  readonly input: string;
  readonly packs: string;
  readonly limit: number;
  readonly lang: string;
  readonly overlayLeaf: string;
  readonly endpointUrl: string;
  readonly isPost: boolean;
  readonly postPayload: Record<string, unknown> | null;
}

export function buildCopySnippet(ctx: SnippetContext, target: CopyLang): string {
  if (target === "curl") {
    if (ctx.isPost && ctx.postPayload) {
      const json = JSON.stringify(ctx.postPayload);
      return `curl -sS -X POST "${ctx.endpointUrl}" \\\n  -H "Content-Type: application/json" \\\n  -d '${json.replace(/'/g, "'\\''")}'`;
    }
    return `curl -sS "${ctx.endpointUrl}"`;
  }

  if (target === "mcp") {
    let toolName = "library_query";
    let args: Record<string, unknown> = { query: ctx.input, limit: ctx.limit };
    if (ctx.mode === "query") {
      const packsArr = ctx.packs.split(",").map((s) => s.trim()).filter(Boolean);
      args = {
        query: ctx.input,
        ...(packsArr.length > 0 ? { packs: packsArr } : {}),
        ...(ctx.overlayLeaf.trim() ? { leaf: ctx.overlayLeaf } : {}),
        limit: ctx.limit,
      };
    } else if (ctx.mode === "passage") {
      toolName = "library_passage";
      const packsArr = ctx.packs.split(",").map((s) => s.trim()).filter(Boolean);
      args = { ref: ctx.input, ...(packsArr.length > 0 ? { packs: packsArr } : {}), limit: ctx.limit };
    } else if (ctx.mode === "lexicon") {
      toolName = "lexicon_lookup";
      const isCode = /^[GH]0*\d+$/i.test(ctx.input.trim());
      args = isCode
        ? { code: ctx.input.trim().toUpperCase() }
        : { q: ctx.input.trim(), ...(ctx.lang ? { lang: ctx.lang } : {}), limit: ctx.limit };
    } else if (ctx.mode === "interlinear") {
      toolName = "interlinear_passage";
      args = { ref: ctx.input.trim() };
    } else {
      toolName = "library_catalog";
      args = ctx.input.trim() ? { q: ctx.input.trim() } : {};
    }
    const rpc = {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: toolName, arguments: args },
    };
    return `curl -sS -X POST "${ctx.origin}/mcp/public" \\\n  -H "Content-Type: application/json" \\\n  -d '${JSON.stringify(rpc, null, 2).replace(/'/g, "'\\''")}'`;
  }

  if (target === "js") {
    if (ctx.isPost && ctx.postPayload) {
      return `const res = await fetch(${JSON.stringify(ctx.endpointUrl)}, {\n  method: "POST",\n  headers: { "Content-Type": "application/json" },\n  body: JSON.stringify(${JSON.stringify(ctx.postPayload, null, 2)}),\n});\nconst data = await res.json();\nconsole.log(data);`;
    }
    return `const res = await fetch(${JSON.stringify(ctx.endpointUrl)});\nconst data = await res.json();\nconsole.log(data);`;
  }

  if (ctx.isPost && ctx.postPayload) {
    return `import json, urllib.request\n\nreq = urllib.request.Request(\n    ${JSON.stringify(ctx.endpointUrl)},\n    data=json.dumps(${JSON.stringify(ctx.postPayload)}).encode("utf-8"),\n    headers={"Content-Type": "application/json", "User-Agent": "interleaf-client/1.0"},\n    method="POST",\n)\nwith urllib.request.urlopen(req) as resp:\n    data = json.loads(resp.read().decode("utf-8"))\nprint(data.get("total"), len(data.get("items", [])))`;
  }
  return `import json, urllib.request\n\nreq = urllib.request.Request(\n    ${JSON.stringify(ctx.endpointUrl)},\n    headers={"User-Agent": "interleaf-client/1.0"},\n)\nwith urllib.request.urlopen(req) as resp:\n    data = json.loads(resp.read().decode("utf-8"))\nprint(data)`;
}
