# dsh-narrative-memory

[中文](./README.md) | **English**

[![Version](https://img.shields.io/badge/version-v2.0.0--alpha.0-blue.svg)](#project-status)
[![Status](https://img.shields.io/badge/status-Backend%20Ready%20%7C%20Phase%203%20UI%20WIP-orange.svg)](#roadmap)
[![License: AGPL v3](https://img.shields.io/badge/License-AGPL%20v3-brightgreen.svg)](./LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D20.11.0-339933.svg)](./package.json)

A **cross-session narrative memory plugin** for **DeepSeek Harness (DSH)**.  
Rather than stuffing vector-retrieved fragments or timeless assertions into your system prompt, `dsh-narrative-memory` follows a **"Session-First, One Voice"** paradigm—combining plain-Markdown vaults, sentence-level linguistic grammar, and zero-LLM deterministic hard gates to preserve voice continuity and factual honesty across sessions.

> **Project Status (`v2.0.0-alpha.0`)**  
> The backend core (Phases 0–2.10) is complete, verified across 4 rounds of live DSH runs and full deterministic regression tests. **Phase 3 (minimalist management UI & Global Narrative Style settings panel) is currently in progress.** No formal GitHub Release has been published yet.

---

## Why Another Memory System?

Most long-term memory plugins extract past conclusions as timeless assertions and inject them permanently into the system prompt. Once a decision becomes obsolete, the model confidently repeats zombie conclusions, pollutes the current task, and busts the entire conversation's KV Cache on every turn.

`dsh-narrative-memory` v2 inverts that architecture:

1. **Session-First, One Voice**
   - Memory content is allowed to be episodic (debugging in the morning, reflective brainstorming at night), while the **linguistic formation layer** stays consistent so every cold start still sounds like the same voice.
   - Standing prompt budget strictly prioritizes present context: **`writingFloor` (never trimmed) > current session page > project climate > capped `pinned` anchors (≤ 3 items, ≤ 300 tokens) > global L3 `Horizon` (trimmable) > `Portrait`**. Priority governs *capacity*, never *voice*—preventing a split-personality assistant.
2. **Record Situations & Overruled Paths, Not Zombie Assertions**
   - Highest weight goes to the active session's live working page (**mainline / branches / parked items**) and turn-indexed corrections.
   - Verifiable cross-session judgments live in a **bitemporal `claims` ledger** (`validFrom`, `validTo`, `supersededBy`, explicit supersession notes, deterministic rejection of transient `*_status` status bars).
   - Global memory stays silent by default and is **borrowed on demand** via `memory_recall` with explicit provenance pointers (`[originSessionId#turnId]`) and direct `quote` excerpts.
3. **Linguistic Grammar as Memory × Zero-LLM Hard Gates**
   - Each memory form is defined down to the **sentence level** (grammatical person × tense/voice × syntax), guided by an affirmative `GlobalNarrativeStyle` (4-line writing floor + 3 focused `prefer / avoid` contrast examples) instead of walls of bureaucratic prohibitions.
   - Truthfulness is never left to prompt wishes—it is enforced by **deterministic zero-LLM Hard Gates**:
     - `original` provenance requires normalized (NFKC) substring verification against zero-LLM raw `turns.jsonl` or the live in-flight turn buffer (`liveTurn`);
     - `echo` (model self-echo) is permanently banned as evidence or promotion input;
     - `habit` requires ≥ 2 distinct, verified real sessions;
     - Unbacked user-edit attribution in `Horizon` is rejected when no genuine human edit diff exists;
     - Sealed memories are physically isolated in `Global/Sealed/` with a **0-byte leak guarantee** into search and prompts (while honestly stating that historical API requests already sent cannot be erased).
4. **Plain Markdown + `_history/` Generational Backups + Zero KV Cache Busting**
   - Everything is human-readable, hand-editable Markdown/JSONL. Working pages, dual-anchor `Horizon` (`horizon-standing` human-only + `horizon-season` model-updatable), and project climates use immutable English HTML comment anchors (`<!-- narrative:... -->`) so renaming visible headings never breaks partial overwrites.
   - Every overwrite of `Horizon` or `Portrait` atomically snapshots the full previous file into `Global/_history/` (rotating the latest 20 generations). Stage B consolidation is fully transactional with atomic rollback on any failure—never leaving half-baked artifacts.
   - `systemPrompt.section` stays **SHA-256 byte-identical across turns `1..N`** within a session, refreshing strictly at three points: `session_start`, `post_consolidation`, and `post_compaction`. Mid-turn page updates, stale reminders, and cross-session recall enter only via tool output tails, preserving full-conversation KV Cache.

---

## Architecture Overview

```text
[Focus 1 · Session Memory (Highest Present Priority)]
  ns-<date>-<id>-page.md (Working Page: now / facts pointer / open)
  + scenes/ (append-only first-hand scenes) + chapters.jsonl + turns.jsonl (zero-LLM raw turns)
        │
        ├─► [Focus 2 · Project Climate]  narrative-climate-<project>.md (optional, climate not rules)
        │
        └─► [Focus 3 · Global Memory (Reference-Only, Silent by Default)]
              · Global/narrative-horizon.md       Dual-anchor horizon (human-only standing + season)
              · Global/narrative-portrait.md      Cross-project posture only (14-day TTL auto-fade)
              · Global/narrative-persona.json     GlobalNarrativeStyle (affirmative floor + 3 contrasts)
              · Global/narrative-claims.json      Bitemporal claims ledger (code-extracted checklist)
              · Global/Memories/                  verbatim / note / habit / motif (+ capped pinned)
              · Global/_history/                  20-generation pre-overwrite full snapshots
              · Global/Evidence/ & Global/Sealed/ Evidence archive & 0-byte sealed isolation zone
```

### Runtime Highlights

- **4 Compact Model-Facing Tools (≤ 320 tokens combined)**:
  - `narrative_capture`: Capture a high-value scene with real-time `liveTurn` quote verification.
  - `narrative_page_update`: Partially overwrite the active session page (≥ 4-turn rate limit; optional zero-cost chapter pivot).
  - `memory_recall`: ≤ 900-token tool-tail borrowing with bilingual CJK 2-gram + Latin matching across memories, `quote`, and active `claims`, plus `session:facts` and `session:<nsId>` read-only borrowing.
  - `narrative_consolidate`: On-demand trigger for background 3-step consolidation (complementing turn/idle/pre-compaction/session-end triggers).
- **3-Step Focused Consolidation (0-Delta Short-Circuit + Reasoning Throttle)**:
  - Returns `no_change` with **0 LLM calls** when no new turns or scenes exist since the last cursor.
  - Otherwise runs three small focused calls: **Step 1 (code-extracted claims checklist) → Step 2 (Horizon season decision, allowing legal `no_change`) → Step 3 (memory extraction, two-step `motif` digestion, and Portrait update)**.
  - All background calls throttle reasoning controls and enforce three-nos failure semantics plus a 2-failure circuit breaker.

See [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) (Chinese) for the full design specification and [docs/PROGRESS.md](./docs/PROGRESS.md) for phase-by-phase verification logs.

---

## Vault Layout

Every path is generated exclusively through [`src/paths.ts`](./src/paths.ts):

```text
<your-vault-path>/NarrativeVault/
├── README.md
├── Sessions/
│   ├── host-session-map.json                    # Host session ID <-> ns-YYYYMMDD-shortId map
│   └── 2026-12/
│       └── ns-20261208-3451ff/
│           ├── ns-3451ff-meta.json              # promotedThroughTurn / pageUpdatedAtTurn cursors
│           ├── ns-20261208-3451ff-page.md       # Anchored working page
│           ├── ns-3451ff-chapters.jsonl         # Chapter pivot skeleton
│           ├── ns-3451ff-turns.jsonl            # Zero-LLM purified raw turns
│           └── scenes/                          # Append-only (wx) first-hand scenes
├── Projects/
│   └── demo-project/
│       └── narrative-climate-demo-project.md    # Optional project climate (150–250 chars)
└── Global/
    ├── narrative-horizon.md                     # Dual-anchor horizon (standing + season)
    ├── narrative-horizon-journal.jsonl          # Shared audit log (Horizon / Portrait / Climate)
    ├── narrative-portrait.md                    # Cross-project user posture (14-day TTL lines)
    ├── narrative-persona.json                   # GlobalNarrativeStyle configuration
    ├── narrative-claims.json                    # Bitemporal claims ledger
    ├── _history/                                # Full pre-overwrite snapshots (last 20 gens)
    ├── Evidence/                                # Long-term archive for referenced original turns
    ├── Memories/                                # verbatim / note / habit / motif / gap / repressed
    └── Sealed/                                  # Isolated sealed content (0 bytes in prompts/search)
```

---

## Getting Started

### Prerequisites

- Node.js `>= 20.11.0`
- DeepSeek Harness (DSH) `>= 0.2.1-rc.3 < 0.3.0-0` (zero static `@deepseek-ai/*` imports; probes host services safely via Cordis-style `ctx.get` / `ctx.inject`)

### Local Development, Testing & Build

```bash
git clone https://github.com/xling001/dsh-narrative-memory.git
cd dsh-narrative-memory
npm install

# Full deterministic check: strict tsc + repo lint guard + Vitest suite (incl. 4 golden accident fixtures)
npm run check

# Build dist/
npm run build
```

### Mounting into DSH Desktop (Local Dev)

1. Run `npm run build` to produce `dist/`.
2. Link this repository (symlink or Windows Junction) into your DSH profile's `node_modules/dsh-narrative-memory`, enable `dsh-narrative-memory` in DSH plugin configuration, and set `vaultPath` (e.g. `<your-vault-path>`).
3. Restart DSH and verify in a new session that all 4 memory tools are registered.
4. Run the read-only vault health checker at any time:

```bash
node scripts/vault-doctor.mjs "<your-vault-path>"
```

### Manual Migration from Other Memory Systems

To keep the plugin runtime lean, no third-party importer is bundled. See [docs/MIGRATION-GUIDE.md](./docs/MIGRATION-GUIDE.md) for the vault schema, frontmatter templates, and narrative guidelines to migrate selected notes manually.

---

## Roadmap

- **Phases 0–2.10 (Completed ✅)**:
  - Linguistic constitution, affirmative `GlobalNarrativeStyle`, deterministic Hard Gates, and 4 golden accident regression fixtures.
  - Session store (purified `turns.jsonl`, fork-safe local turn ruler, in-turn `liveTurn` quote verification, anchored working pages, `Sealed/` isolation).
  - Global store (dual-anchor Horizon, posture-only Portrait, 20-gen `_history/` snapshots, bitemporal `claims` ledger).
  - 3-step focused consolidator (0-delta short-circuit, full Stage B transactional rollback), strict 3-point KV Cache snapshot manager, and DSH Cordis bridge.
- **Phase 3 (In Progress 🚧)**:
  - Minimalist DSH management UI: session list & status badges, working page & scene browser, dual-anchor Horizon editor (with empty standing-bedrock guidance) & `_history/` diff viewer, one-click claim retirement, and Global Narrative Style settings page.
- **v2.1 (Planned 🗓️, once real-world vault data accumulates)**:
  - M4 dual-scale graph engine (macro session edges + micro evidence/association/digestion edges).
  - Derived Navigation Layer (4-key inverted index rebuildable from Markdown).
  - Session Ribbon + ≤ 25-node Local Association Star Map canvas.
  - Zero-LLM Memory Living Room & `dream` echo generation.

---

## License

Licensed under [GNU AGPL-3.0](./LICENSE).
