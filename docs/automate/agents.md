---
title: "Agents & MCP"
seoTitle: "Interleaf (.leaf) MCP Server & AI Agent Skill — Safe Bible Study Proposals"
description: "Connect AI assistants to plain-text .leaf Bible notes via SKILL.md, hosted Streamable HTTP MCP (/mcp), offline stdio MCP (interleaf mcp), and PATCH /v1/leaf."
section: "For Readers"
order: 15
---

# Agents & MCP

Agents read, propose, query, and validate `.leaf` files deterministically while the grammar keeps every AI or tool edit `proposed` until a human verifies it.

## 1. Install `SKILL.md`

```bash
mkdir -p ~/.agents/skills/interleaf && curl -fsSL https://raw.githubusercontent.com/dpshde/interleaf/main/skills/interleaf/SKILL.md -o ~/.agents/skills/interleaf/SKILL.md
```

Machine discovery: [`/.well-known/agent-skills/index.json`](/.well-known/agent-skills/index.json) · [`/llms.txt`](/llms.txt) · [`/docs/llms-full.txt`](/docs/llms-full.txt) · [`/SPEC.md`](/SPEC.md) · [`/openapi.json`](/openapi.json) · append `.md` to any `/docs/*` URL.

## 2. Connect MCP (Zero-Auth Public Library, Hosted Vault, or Local Stdio)

**Zero-Auth Public Library MCP (`https://interleaf.bible/mcp/public`)** — zero login, read-only access to the 49-pack Open `.leaf` Library, full Interleaf QL (`verses` + `strongs =`, commentaries, chains, xrefs), 13,282 Greek/Hebrew Strong's entries, BSB/KJV interlinear, and `.leaf` validation ([Open Library & QL API](/docs/automate/library-api)):

```json
{
  "mcpServers": {
    "interleaf-library": {
      "url": "https://interleaf.bible/mcp/public"
    }
  }
}
```

**Personal Study Vault MCP (Hosted HTTP or Local Stdio)** — exposes 8 tools (`leaf_summary`, `leaf_read`, `leaf_query`, `library_query`, `leaf_validate`, `leaf_propose`, `leaf_patch`, `leaf_put`), 3 resources (`leaf://me/study.{leaf,json,md}`), and 2 prompts (`study_passage`, `review_proposals`).

**Hosted Streamable HTTP (`https://account.route.bible/mcp`)** — auto-discovers OAuth 2.1 + PKCE via RFC 9728 `/.well-known/oauth-protected-resource` + stateless `POST /oauth/register`, or accepts a Bearer PAT:

```json
{
  "mcpServers": {
    "interleaf": {
      "url": "https://account.route.bible/mcp",
      "headers": { "Authorization": "Bearer sv2.<user>.<secret>" }
    }
  }
}
```

**Offline Local Stdio (`interleaf mcp`)** — zero account or network:

```json
{
  "mcpServers": {
    "interleaf-local": {
      "command": "interleaf",
      "args": ["-f", "/path/to/study.leaf", "mcp"]
    }
  }
}
```

## 3. User API Keys, OAuth 2.1 & Direct HTTP Edits (`/v1/leaf`)

Both **User API Keys** (`sv2.*`) and **zero-registration OAuth 2.1 + PKCE** are approved for `/v1/leaf` and `/mcp`. Create, rotate, or revoke keys and connected apps in **Sync → Connect** (Interleaf Web/iOS), on [`route.bible/account`](https://route.bible/account) (**Connected apps**), or via `interleaf token create study-agent --scope propose` (`propose` for AI/agents -> Verify queue; `write` for human editors). Full schema: [`/openapi.json`](/openapi.json).

```bash
# Append-only proposal (`leaf:propose`, union-merged)
curl -X PATCH https://account.route.bible/v1/leaf \
  -H "Authorization: Bearer $INTERLEAF_PROPOSE_TOKEN" \
  -H "Content-Type: text/plain; charset=utf-8" \
  --data-binary $'by ai:study-assistant\n\n@ROM.8.1\n  xref -> ISA.53.5 [rel fulfills]\n'

# Line-preserving JSON ops (`leaf:write`; optional If-Match returns 412 on stale rev)
curl -X PATCH https://account.route.bible/v1/leaf \
  -H "Authorization: Bearer $INTERLEAF_WRITE_TOKEN" \
  -H "Content-Type: application/json" \
  --data '{"ops":[{"op":"mark.set","refs":["ROM.8.1"],"style":"gold","tags":["#assurance"]}]}'
```

## 4. Validate-and-Repair Loop & Hard Rules

```bash
interleaf check study.leaf && interleaf fmt --write study.leaf
interleaf query study.leaf 'artifacts where trusted = false' --json
```

1. **Always attribute:** Add `[by ai:<model>]` to AI-authored lines, or `[via tool:<id>]` / `[via ai:<model>]` when placing/transcribing human words.
2. **Never self-verify:** Never write `verified human:<id>` (`E005`) or `status verified` (`E003`) without explicit human instruction.
3. **Never pre-fill unread `read` dates** or top-level `translation` (`W002`).

## 5. Open `.leaf` Datasets & Registry Manifest

- **Open `.leaf` Library & Public QL API (49 packs, 325,305 notes, 406,610 xrefs, 8,526 chains, Strong's lexicon & interlinear):** [Open Library & QL API Docs](/docs/automate/library-api) · [GitHub (`dpshde/interleaf-library`)](https://github.com/dpshde/interleaf-library) · [Hugging Face Parquet (`dpshade22/open-bible-commentaries`)](https://huggingface.co/datasets/dpshade22/open-bible-commentaries) · [`/v1/library/catalog`](https://interleaf.bible/v1/library/catalog)
- **Official MCP Registry manifest:** [`server.json`](https://github.com/dpshde/interleaf/blob/main/server.json) (`io.github.dpshde/interleaf`) · **Context7 config:** [`context7.json`](https://github.com/dpshde/interleaf/blob/main/context7.json)
