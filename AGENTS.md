# dsh-narrative-memory (v2) — Agent Working Rules

Cross-session narrative memory plugin for DeepSeek Harness (DSH).
Architecture source of truth: `docs/ARCHITECTURE.md` (v2.2 aligned with Phase 2.10). Progress: `docs/PROGRESS.md`. Migration guide: `docs/MIGRATION-GUIDE.md`.
Never mutate a live user vault outside explicitly configured test temp directories.

## Module Boundaries

- `src/paths.ts` — Single path & cross-platform safe slug factory for `NarrativeVault/` (incl. `Global/_history/`, `Global/Evidence/` & `Global/Sealed/`).
- `src/linguistics/` (M1) — Sentence-level constitution (session / climate / global), affirmative `GlobalNarrativeStyle` (`writingFloor` + 3 contrast examples + `userReferenceLabel`), scene quotas, normalized quote match, Portrait `<!-- seen:YYYY-MM-DD -->` TTL, deterministic `Hard Gate` / `Soft Warning` lint.
- `src/session-store/` (M2) — `Sessions/` CRUD, anchor partial overwrite on `*-page.md`, append-only `scenes/` (`wx`; sole audited exception `sealSessionContent()`), `chapters.jsonl`, zero-LLM Markdown-safe raw `turns.jsonl` + fork-safe `countTurnsAfter()` + scoped `buildOriginVerifier(sessionIds)`, optional `narrative-climate-*.md`.
- `src/global-store/` (M3) — Dual-anchor `Horizon` (`standing` human-only + `season` model-updatable) + `Global/_history/` 20-gen backups + `journal.jsonl`, `Portrait`, `Global/narrative-persona.json`, native memories (`verbatim/note/habit/motif`), bitemporal `ClaimsStore` (dedup, no transient `*_status`, `evidenceRef` gate, bilingual recall).
- `src/injector/` — 1,200-token standing snapshot (no cascade-kill; preset-filtered `pinned`), `createStandingSnapshotManager()` (SHA-256 byte-stable across turns for full-conversation KV Cache), and 900-token tool-tail `assembleRecallPayload`.
- `src/consolidator/` (M5) & `src/dsh-bridge/` (M7) — 3-step focused LLM consolidator (0-delta exit, full Stage B rollback incl. Horizon/Portrait/digested/B5) + Cordis bridge (4 tools <= 320 tokens with `output: { schema, render }`, multi-trigger rhythms, `session/archived` cascade). Defer `dream`/`gap` active generation, M4 graph, Derived Navigation Index, and Phase 3 UI.

## DSH Platform 10-Line Cheat Sheet

1. Cordis-style `apply(ctx, config)` with capability probing and graceful degradation.
2. **Zero static `@deepseek-ai/*` imports** anywhere in `src/` or `tests/` (enforced by `npm run lint`).
3. Probe all host services via `ctx.get(...)` / `ctx.inject([...], ...)` or guarded dynamic `import()`.
4. Keep `systemPrompt.section` byte-stable inside a session; refresh only on `session_start`, `post_consolidation`, or `post_compaction`.
5. Never duplicate `AGENTS.md` project rules inside `narrative-climate-*.md` (write climate, not rules).
6. Probe `ctx.tokenMeter.contextPressure` before using it; fallback to turn-based estimation if absent.
7. Always throttle background LLM calls: `reasoningEffort: 'low'`, `thinkingBudget <= 1024`, `maxOutputTokens >= 12_000`.
8. Keep 4 model-facing tool descriptions ≤ 320 tokens total (`narrative_capture`, `narrative_page_update`, `memory_recall`, `narrative_consolidate`); rate-limit `page_update` (≥ 4 turns apart).
9. LLM failure obeys three-nos: never write disk, never consume raw turns, never mutate status.
10. Keep `Sealed/` physically isolated (0-byte leak outside `Sealed/`); document honestly that past API calls aren't erased.

## Naming, Anchors & Core Invariants

- All vault paths MUST come from `src/paths.ts`; PascalCase dirs under `NarrativeVault/`; filenames never drift on title edit.
- `toSafeSlug` strips illegal chars (`<>:"/\|?*#^[]`), normalizes commas `,`/`，` to `-`, and guards Windows reserved names.
- Immutable English comment anchors (`<!-- narrative:now/facts/open -->`, `<!-- narrative:horizon-standing/season -->`, `<!-- narrative:climate-pitfalls/rhythm/tone -->`) survive human Chinese heading edits.
- Session-first trimming priority: `writingFloor (never trim) > sessionPage > climate > pinned (<=3 & <=300 tok) > horizon (trimmable) > portrait`; physical order stays static→dynamic for KV Cache.
- Provenance tiers: `original | migrated | derived | echo` (`echo` forbidden); `turns.jsonl` strips harness runtime blocks & clips at sentence boundary; DSH tools MUST define `output: { schema, render }`.
- Standing prompt never injects `facts` prose (only a ~15-token turn pointer) and strips `<!-- seen:YYYY-MM-DD -->`; dynamic recall & `session:<nsId>` borrowing enter only via tool result tail.

## Verification & Hygiene

- Always run `npm run check` (`typecheck` + `lint` + `vitest run`) and `npm run build` before finishing a phase.
- Zero Tab characters (`\t`), UTF-8 with trailing `\n`, strict TS (`exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`).
- Keep `tests/fixtures/accidents/` (Cases 01–04) green on every rule or prompt change.
