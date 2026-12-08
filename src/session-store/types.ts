/**
 * Types and domain errors for M2 Session Store & Project Climate.
 */

import type { MemoryProvenance, ScenePreset } from '../linguistics/types.js'
import type { SessionPathRef } from '../paths.js'

export const SESSION_STATUSES = [
  'active',
  'dirty',
  'captured',
  'promoted',
  'archived',
] as const
export type SessionStatus = (typeof SESSION_STATUSES)[number]

export const SESSION_CAPTURE_MODES = [
  'standard',
  'session-only',
  'local-only',
] as const
export type SessionCaptureMode = (typeof SESSION_CAPTURE_MODES)[number]

export const PAGE_SECTION_KEYS = ['now', 'facts', 'open'] as const
export type PageSectionKey = (typeof PAGE_SECTION_KEYS)[number]

export const CLIMATE_SECTION_KEYS = ['pitfalls', 'rhythm', 'tone'] as const
export type ClimateSectionKey = (typeof CLIMATE_SECTION_KEYS)[number]

export interface SessionMeta {
  readonly id: string
  readonly shortId: string
  readonly dateStamp: string
  readonly monthBucket: string
  title: string
  projectSlug: string
  preset: ScenePreset
  mode: SessionCaptureMode
  status: SessionStatus
  readonly createdAt: string
  updatedAt: string
  archivedAt?: string
  turnCount: number
  sceneCount: number
  chapterCount: number
  tinted: boolean
  /** Highest turn number when `*-page.md` was last updated (Phase 2.7 P0-3). */
  pageUpdatedAtTurn: number
  lastFlushedTurn: number
  /** Highest turn number already consolidated to global store (P0-3 cursor). */
  promotedThroughTurn: number
  consecutiveFailures: number
  readonly turnsRetentionDays: number
  readonly parentSessionId?: string
  readonly forkedAtTurn?: number
}

export interface CreateSessionInput {
  title: string
  projectSlug: string
  preset?: ScenePreset
  mode?: SessionCaptureMode
  date?: Date
  shortId?: string
  parentSessionId?: string
  forkedAtTurn?: number
  initialPage?: Partial<Record<PageSectionKey, string>>
}

export interface SessionPageSections {
  now: string
  facts: string
  open: string
}

export interface SessionPageData {
  readonly id: string
  readonly title: string
  readonly projectSlug: string
  readonly preset: ScenePreset
  readonly updatedAt: string
  readonly sections: SessionPageSections
  readonly raw: string
}

export interface AppendSceneInput {
  turn: number
  /** Optional turnId linking this scene to its zero-LLM raw turn capture for P0-1 quote verification. */
  turnId?: string
  title: string
  slug?: string
  body: string
  quote?: string
  toolRef?: string
  provenance?: MemoryProvenance
  tinted?: boolean
  emotionCue?: string
  date?: Date
  shortId?: string
}

export interface SceneRecord {
  readonly id: string
  readonly filePath: string
  readonly originSessionId: string
  readonly turn: number
  readonly turnId?: string
  readonly dateStamp: string
  readonly shortId: string
  readonly slug: string
  readonly title: string
  readonly createdAt: string
  readonly provenance: MemoryProvenance
  /** Whether `quote` or `toolRef` deterministically matched the zero-LLM raw turn capture (P0-1). */
  readonly quoteVerified?: boolean
  readonly quote?: string
  readonly toolRef?: string
  readonly tinted: boolean
  readonly emotionCue?: string
  readonly body: string
  /** Set on zero-text tombstones left behind after `sealSessionContent()` (P0-2). */
  readonly sealed?: boolean
  readonly sealId?: string
  readonly sealedAt?: string
}

export interface AppendChapterInput {
  fromTurn: number
  toTurn: number
  title: string
  pivot: string
  claimIds?: readonly string[]
  createdAt?: Date
}

export interface ChapterEntry {
  readonly fromTurn: number
  readonly toTurn: number
  readonly title: string
  readonly pivot: string
  readonly claimIds: readonly string[]
  readonly createdAt: string
}

export interface AppendTurnInput {
  turnId: string
  turn: number
  /** Deterministic raw user text (zero LLM; truncated at >= 2,000 chars, default 2,400). */
  userText: string
  /** Deterministic raw assistant text (zero LLM; truncated for storage hygiene). */
  assistantText: string
  /** Deterministic tool call names & targets (never full tool outputs). */
  actions?: readonly string[]
  tinted?: boolean
  /** True when userText is a harness-generated synthetic checkpoint / compaction summary (P1-2). */
  synthetic?: boolean
  timestamp?: Date
}

export interface TurnRecord {
  readonly turnId: string
  readonly turn: number
  readonly timestamp: string
  readonly userText: string
  readonly assistantText: string
  readonly actions?: readonly string[]
  readonly tinted: boolean
  /** True when userText is a harness-generated synthetic checkpoint / compaction summary (P1-2). */
  readonly synthetic?: boolean
  /** Set on zero-text tombstones left behind after `sealSessionContent()` (P0-2). */
  readonly sealed?: boolean
  readonly sealId?: string
  readonly sealedAt?: string
}

/** In-flight zero-LLM turn buffer passed to `appendScene()` so same-turn quotes verify immediately (P0-1). */
export interface LiveTurnCandidate {
  readonly turn: number
  readonly turnId?: string
  readonly userText: string
  readonly assistantText: string
  readonly actions?: readonly string[]
  readonly synthetic?: boolean
}

export interface ArchivedEvidenceRecord {
  readonly originSessionId: string
  readonly turnId: string
  readonly turn: number
  readonly timestamp: string
  readonly archivedEvidenceAt: string
  readonly userText: string
  readonly assistantText: string
  readonly actions?: readonly string[]
}

export interface SealSessionContentInput {
  readonly sceneIds?: readonly string[]
  readonly turnIds?: readonly string[]
  /** Optional explicit phrases to scrub from session page.md & chapters.jsonl alongside sealed scenes/turns. */
  readonly extraScrubSnippets?: readonly string[]
  readonly reason: string
  readonly date?: Date
  readonly sealShortId?: string
}

export interface SealSessionContentResult {
  readonly sealId: string
  readonly sealedFilePath: string
  readonly sealedAt: string
  readonly sealedSceneIds: readonly string[]
  readonly sealedTurnIds: readonly string[]
  readonly scrubbedPage: boolean
  readonly scrubbedChaptersCount: number
}

export interface AppendTurnResult {
  readonly appended: boolean
  readonly duplicate: boolean
  readonly record: TurnRecord
}

export interface TurnRetentionDecision {
  readonly action: 'keep' | 'emit_gap_candidate' | 'silent_purge'
  readonly retentionDays: number
  readonly daysSinceArchived?: number
  readonly meetsDensityGate: boolean
  readonly reason: string
}

export interface PruneTurnsResult {
  readonly decision: TurnRetentionDecision
  readonly purged: boolean
  /** Number of cited `original` turns preserved into `Global/Evidence/` before deletion (P0-1). */
  readonly preservedEvidenceCount: number
  readonly gapCandidate?: {
    readonly originSessionId: string
    readonly monthAnchor: string
    readonly turnCount: number
    readonly sceneCount: number
    readonly summary: string
  }
}

export interface ProjectClimateSections {
  pitfalls: string
  rhythm: string
  tone: string
}

export interface ProjectClimateData {
  readonly projectSlug: string
  readonly userReferenceLabel: string
  readonly updatedAt: string
  readonly sections: ProjectClimateSections
  readonly raw: string
}

export type SessionRefInput = string | SessionPathRef

export class ImmutableSceneError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ImmutableSceneError'
  }
}

export class AnchorNotFoundError extends Error {
  readonly anchorName: string

  constructor(anchorName: string, filePath?: string) {
    super(
      filePath === undefined
        ? `Required anchor "<!-- ${anchorName} -->" not found`
        : `Required anchor "<!-- ${anchorName} -->" not found in ${filePath}`,
    )
    this.name = 'AnchorNotFoundError'
    this.anchorName = anchorName
  }
}

export class InvalidSessionTransitionError extends Error {
  constructor(from: SessionStatus, to: SessionStatus) {
    super(`Invalid session status transition: ${from} -> ${to}`)
    this.name = 'InvalidSessionTransitionError'
  }
}
