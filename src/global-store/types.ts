/**
 * Types for M3 Global Store: Horizon, Portrait, shared audit journal,
 * native global memories (v2.1 zero-migration metadata), and bitemporal claims.
 */

import type {
  FormalLintResult,
  MemoryProvenance,
  MotifDigestionSource,
  OriginVerifier,
  ScenePreset,
} from '../linguistics/types.js'
import type { MemoryKind } from '../paths.js'

export const MEMORY_BINDINGS = ['detached', 'session', 'project'] as const
export type MemoryBinding = (typeof MEMORY_BINDINGS)[number]

export const MEMORY_LIFECYCLE_STATUSES = ['active', 'cold', 'digested'] as const
export type MemoryLifecycleStatus = (typeof MEMORY_LIFECYCLE_STATUSES)[number]

export const JOURNAL_TARGETS = ['horizon', 'portrait', 'climate'] as const
export type JournalTarget = (typeof JOURNAL_TARGETS)[number]

export const EDITOR_ACTORS = ['model', 'human'] as const
export type EditorActor = (typeof EDITOR_ACTORS)[number]

export const CLAIM_STATUSES = ['valid', 'superseded', 'disputed'] as const
export type ClaimStatus = (typeof CLAIM_STATUSES)[number]

export interface HorizonDoc {
  readonly body: string
  /** Permanent standing bedrock section (human-editable ONLY, P0-2). */
  readonly standing: string
  /** Current season focus section (model-updatable, P0-2). */
  readonly season: string
  /** Whether the file on disk already uses dual English comment anchors. */
  readonly hasDualAnchors: boolean
  readonly lastEditedBy: EditorActor
  readonly updatedAt: string
  readonly consecutiveNoChangeCount: number
  readonly version: number
  readonly raw: string
}

export interface PortraitDoc {
  readonly body: string
  readonly lastEditedBy: EditorActor
  readonly updatedAt: string
  readonly raw: string
}

export interface AuditJournalEntry {
  readonly id: string
  readonly target: JournalTarget
  readonly targetSlug?: string
  readonly actor: EditorActor
  readonly timestamp: string
  readonly previousText: string
  readonly nextText: string
  readonly diffSummary: string
  readonly reason?: string
  /** Optional filename inside `Global/_history/` for full-file snapshot restore (Phase 2.10). */
  readonly historyFile?: string
}

export interface GlobalMemoryRecord {
  readonly id: string
  readonly kind: MemoryKind
  readonly title: string
  readonly slug: string
  readonly dateStamp: string
  readonly shortId: string
  readonly filePath: string
  readonly createdAt: string
  readonly updatedAt: string
  readonly provenance: Exclude<MemoryProvenance, 'echo'>
  /** v2.1 zero-migration lineage & lifecycle metadata */
  readonly originSessionId: string
  readonly originSceneIds: readonly string[]
  readonly originTurnIds: readonly string[]
  readonly digestedIds: readonly string[]
  readonly supersededBy?: string
  readonly tinted: boolean
  readonly tones: readonly string[]
  readonly pinned?: boolean
  readonly binding: MemoryBinding
  readonly detachedAt?: string
  readonly projectSlug?: string
  readonly status: MemoryLifecycleStatus
  readonly quote?: string
  readonly toolRef?: string
  readonly body: string
}

export interface CreateGlobalMemoryInput {
  readonly kind: MemoryKind
  readonly title: string
  readonly slug?: string
  readonly body: string
  readonly provenance: MemoryProvenance
  readonly originSessionId: string
  readonly originSceneIds?: readonly string[]
  readonly originTurnIds?: readonly string[]
  readonly evidenceIds?: readonly string[]
  readonly evidenceSessionIds?: readonly string[]
  readonly motifSources?: readonly MotifDigestionSource[]
  readonly quote?: string
  readonly toolRef?: string
  readonly tinted?: boolean
  readonly tones?: readonly string[]
  readonly pinned?: boolean
  readonly binding: MemoryBinding
  readonly projectSlug?: string
  readonly preset?: ScenePreset
  readonly date?: Date
  readonly shortId?: string
}

export interface CreateGlobalMemoryOptions {
  readonly originVerifier?: OriginVerifier
  readonly sealedSnippets?: readonly string[]
  readonly now?: Date
}

export interface CreateGlobalMemoryResult {
  readonly accepted: boolean
  readonly memory?: GlobalMemoryRecord
  readonly lint: FormalLintResult
  readonly digestedIds: readonly string[]
}

export interface ClaimRecord {
  readonly id: string
  readonly entity: string
  readonly attribute: string
  readonly subjectKey: string
  readonly value: string
  readonly statement: string
  readonly status: ClaimStatus
  readonly provenance: Exclude<MemoryProvenance, 'echo'>
  readonly originSessionId: string
  readonly originSceneIds: readonly string[]
  readonly originTurnId?: string
  readonly evidenceRef?: string
  readonly validFrom: string
  readonly validTo?: string
  readonly recordedAt: string
  /** Last timestamp this claim was created or explicitly re-verified (for Phase 3 stale badge, P2.9). */
  readonly lastVerifiedAt?: string
  readonly supersededBy?: string
  readonly correctionNote?: string
  readonly binding: MemoryBinding
  readonly projectSlug?: string
  readonly cold: boolean
}

export interface IncomingClaimInput {
  readonly id?: string
  readonly entity: string
  readonly attribute: string
  readonly value: string
  readonly statement: string
  readonly provenance: MemoryProvenance
  readonly originSessionId: string
  readonly originSceneIds?: readonly string[]
  readonly originTurnId?: string
  readonly evidenceRef?: string
  readonly binding: MemoryBinding
  readonly projectSlug?: string
  readonly now?: Date
}

export type ClaimConflictKind = 'none' | 'hard_conflict' | 'soft_candidate'

export interface ClaimConflictAnalysis {
  readonly kind: ClaimConflictKind
  readonly normalizedAttribute: string
  readonly subjectKey: string
  readonly conflictingClaims: readonly ClaimRecord[]
  readonly synonymCandidates: readonly ClaimRecord[]
}

export type ClaimConflictResolution =
  | { readonly mode: 'supersede'; readonly correctionNote: string }
  | { readonly mode: 'dispute'; readonly reason: string }

export interface VerificationChecklistItem {
  readonly claimId: string
  readonly subjectKey: string
  readonly entity: string
  readonly attribute: string
  readonly currentValue: string
  readonly statement: string
  readonly originSessionId: string
  readonly promptQuestion: string
}
