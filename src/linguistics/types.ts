/**
 * Types for M1 Linguistics: linguistic constitution, persona fingerprint,
 * writing floor contract, scene quotas, and deterministic formal lint.
 */

import type { MemoryKind } from '../paths.js'

export const MEMORY_PROVENANCES = ['original', 'migrated', 'derived', 'echo'] as const
export type MemoryProvenance = (typeof MEMORY_PROVENANCES)[number]

export const SCENE_PRESETS = [
  'engineering',
  'legal',
  'companion',
  'writing',
  'general',
  'unknown',
] as const
export type ScenePreset = (typeof SCENE_PRESETS)[number]

export const SESSION_CONSTRUCTS = [
  'page.now',
  'page.facts',
  'page.open',
  'chapters',
  'scene',
] as const
export type SessionConstruct = (typeof SESSION_CONSTRUCTS)[number]

export const PROJECT_CONSTRUCTS = ['climate'] as const
export type ProjectConstruct = (typeof PROJECT_CONSTRUCTS)[number]

export const GLOBAL_NON_MEMORY_CONSTRUCTS = ['horizon', 'portrait'] as const
export type GlobalNonMemoryConstruct = (typeof GLOBAL_NON_MEMORY_CONSTRUCTS)[number]

export type LinguisticConstructId =
  | SessionConstruct
  | ProjectConstruct
  | GlobalNonMemoryConstruct
  | MemoryKind

export type FocalLayer = 'session' | 'project' | 'global'

export type PersonReversibility =
  | 'irreversible_first_person'
  | 'reversible_observer'
  | 'weak_objective'
  | 'natural_first_person'
  | 'passive_subjectless'
  | 'floating_first_person'
  | 'fixed_triad_climate'

export interface LengthConstraint {
  minChars?: number
  maxChars?: number
  description: string
}

export interface LinguisticRuleSpec {
  readonly id: LinguisticConstructId
  readonly layer: FocalLayer
  readonly label: string
  readonly personRule: string
  readonly personReversibility: PersonReversibility
  readonly tenseVoiceRule: string
  readonly syntaxRule: string
  readonly hardDiscipline: string
  readonly length: LengthConstraint
  readonly allowsEmptyOrNoChange: boolean
  readonly writePermission: 'overwrite_only' | 'append_only' | 'overwrite_by_anchor' | 'managed_entity'
}

export interface StyleContrastExample {
  readonly aspect: string
  readonly prefer: string
  readonly avoid: string
  readonly why: string
}

/**
 * Global Narrative Style (`Global/narrative-persona.json`, Phase 2.10):
 * Affirmative writing-floor guidance + targeted contrast examples (replacing
 * unused 5-dim numeric sliders) so the same linguistic pen guides both
 * live standing prompts and background consolidation.
 */
export interface GlobalNarrativeStyle {
  readonly version: number
  /** Parameterized reference label for the user in climate/prose (default: '她'). */
  readonly userReferenceLabel: string
  /** Affirmative writing-floor lines (3–5 lines, NEVER truncated). */
  readonly writingFloor: WritingFloorContract
  /** Focused positive-led + targeted negative contrast examples (2–4 pairs). */
  readonly contrastExamples: readonly StyleContrastExample[]
}

/** Backward-compatible alias for GlobalNarrativeStyle. */
export type PersonaFingerprint = GlobalNarrativeStyle

export interface WritingFloorContract {
  /** 3–5 short immutable floor rules injected first in standing prompts (never trimmed). */
  readonly lines: readonly string[]
}

export interface SceneQuota {
  readonly preset: ScenePreset
  readonly label: string
  readonly primaryKinds: readonly MemoryKind[]
  readonly maxPerConsolidation: Readonly<Record<MemoryKind, number>>
  readonly dreamEnabled: boolean
  readonly allowCompactHorizon: boolean
  readonly associationWeight: 'low' | 'medium' | 'high'
}

export interface ReasoningThrottlePolicy {
  readonly reasoningEffort: 'low'
  readonly maxThinkingBudget: number
  readonly minOutputTokens: number
}

export interface HorizonNoChangeOutcome {
  readonly decision: 'no_change'
  readonly reason: string
}

export interface HorizonRewriteOutcome {
  readonly decision: 'rewrite'
  readonly body: string
  readonly respondsToPrevious: boolean
}

export type HorizonOutcome = HorizonNoChangeOutcome | HorizonRewriteOutcome

export interface MotifDigestionSource {
  readonly sourceId: string
  readonly clause: string
}

export interface MotifDigestionInput {
  readonly body: string
  readonly sources: readonly MotifDigestionSource[]
  /** Optional verifier checking that each sourceId exists and is non-echo original/valid memory. */
  readonly verifySourceId?: (sourceId: string) => boolean
}

export interface MotifDigestionResult {
  readonly body: string
  readonly usedFallbackBody: boolean
  readonly digestedIds: readonly string[]
  readonly rejectedSourceIds: readonly string[]
  readonly warnings: readonly string[]
}

export type LintSeverity = 'hard_gate' | 'soft_warning'

export type HardGateCode =
  | 'ECHO_PROVENANCE_FORBIDDEN'
  | 'TWO_HOP_ORIGIN_MISSING'
  | 'QUOTE_NOT_FOUND_IN_RAW_TURN'
  | 'HABIT_INSUFFICIENT_EVIDENCE'
  | 'VERBATIM_MISSING_GROUNDING'
  | 'PORTRAIT_FIRST_PERSON_MEMOIR'
  | 'SEALED_CONTENT_LEAK'
  | 'REPRESSED_RAW_QUOTE_FORBIDDEN'
  | 'SCENE_QUOTA_DISALLOWED'
  | 'UNBACKED_USER_EDIT_ATTRIBUTION'

export type SoftWarningCode =
  | 'DREAM_MISSING_IRREALIS_ANCHOR'
  | 'CLIMATE_TEMPORAL_NARRATIVE'
  | 'APOPHENIA_PIVOT_STREAK'
  | 'HORIZON_NO_CHANGE_STREAK'
  | 'NESTED_ECHO_SYNTAX'
  | 'FIRST_PERSON_ANCHOR_MISSING'
  | 'LENGTH_OUT_OF_RANGE'
  | 'FACTS_MISSING_TURN_PREFIX'
  | 'ISO_TIMESTAMP_IN_PROSE'
  | 'GAP_SPECULATIVE_FILL'
  | 'MOTIF_EMPTY_SOURCES'
  | 'PORTRAIT_CONTAINS_PROJECT_NAME'

export type LintCode = HardGateCode | SoftWarningCode

export interface LintIssue {
  readonly severity: LintSeverity
  readonly code: LintCode
  readonly message: string
  readonly field?: string
}

export type QuoteSpeaker = 'user' | 'assistant'

export interface OriginVerifier {
  hasSession(sessionId: string): boolean
  hasScene?(sessionId: string, sceneId: string): boolean
  hasTurn?(sessionId: string, turnId: string): boolean
  /** Deterministic normalized substring check of quote against raw turn capture (P0-1). */
  verifyQuote?(sessionId: string, turnId: string, quote: string): boolean
  /** Speaker-aware quote match (`'user'` vs `'assistant'`), preventing assistant self-echo from becoming `original`. */
  verifyQuoteSpeaker?(sessionId: string, turnId: string, quote: string): QuoteSpeaker | null
  /** Deterministic check of toolRef against recorded tool actions in raw turn capture (P0-1). */
  verifyToolRef?(sessionId: string, turnId: string, toolRef: string): boolean
}

export interface FormalLintInput {
  readonly target: LinguisticConstructId
  readonly body: string
  /** Legal no-change flag for Horizon L3. */
  readonly noChange?: boolean
  /** Consecutive Horizon consolidations that returned no_change (Soft Warning at >= 5, P1-2). */
  readonly consecutiveNoChangeCount?: number
  readonly provenance?: MemoryProvenance
  /** Whether this candidate attempts to promote/create durable memory or claim evidence. */
  readonly promotesMemory?: boolean
  readonly originSessionId?: string
  readonly originSceneIds?: readonly string[]
  readonly turnId?: string
  /** Optional list of turnIds backing this candidate (checked if `turnId` omitted or multi-turn). */
  readonly turnIds?: readonly string[]
  /** Independent original evidence IDs (required >= 2 for `habit`). */
  readonly evidenceIds?: readonly string[]
  /** Distinct session IDs backing `habit` evidence (required >= 2 distinct sessions, P1-4). */
  readonly evidenceSessionIds?: readonly string[]
  /** Direct quote grounding for `verbatim` (forbidden on `repressed`). */
  readonly quote?: string
  /** Tool execution receipt reference grounding for `verbatim`/`note`. */
  readonly toolRef?: string
  /** Optional scene preset to enforce hard preset quotas (e.g. dream disabled in engineering). */
  readonly preset?: ScenePreset
  /** Optional verifier for two-hop origin & deterministic raw-quote checks. */
  readonly originVerifier?: OriginVerifier
  /** Optional registered sealed raw snippets to detect 0-byte leakage. */
  readonly sealedSnippets?: readonly string[]
  /** Count of consecutive consolidations with unbacked pivot words (triggers soft warning at >= 3). */
  readonly unbackedPivotStreak?: number
  /**
   * Phase 2.8 P0-3: Whether a real human edit diff (`previousText` non-empty) exists
   * before this Horizon rewrite. When explicitly `false`, attributing edit/delete
   * actions to the user triggers Hard Gate `UNBACKED_USER_EDIT_ATTRIBUTION`.
   */
  readonly hasHumanEditDiff?: boolean
  /**
   * Phase 2.8 P1-1: Known project slugs in the vault; when `target === 'portrait'`,
   * mentioning concrete project names emits Soft Warning `PORTRAIT_CONTAINS_PROJECT_NAME`.
   */
  readonly knownProjectSlugs?: readonly string[]
}

export interface FormalLintResult {
  readonly passed: boolean
  readonly action: 'accept' | 'downgrade' | 'reject'
  readonly effectiveTarget: LinguisticConstructId
  readonly effectiveProvenance?: MemoryProvenance
  readonly downgradedFrom?: MemoryKind
  readonly hardGates: readonly LintIssue[]
  readonly softWarnings: readonly LintIssue[]
}
