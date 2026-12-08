/**
 * Bitemporal Claims Ledger (`Global/narrative-claims.json`):
 * Implements Architecture Chapter 4.2 deterministic 3-step `subjectKey`
 * normalization + `hard_conflict` / `soft_candidate` detection + code-extracted
 * verification checklist (Principle 2 & P1-3).
 */

import { readFile, unlink } from 'node:fs/promises'
import { writeFileAtomic, writeJsonAtomic } from '../fs-atomic.js'
import type { MemoryProvenance } from '../linguistics/types.js'
import { formatDateStamp, generateShortId, toSafeProjectSlug } from '../paths.js'
import type { VaultPaths } from '../paths.js'
import type {
  ClaimConflictAnalysis,
  ClaimConflictResolution,
  ClaimRecord,
  IncomingClaimInput,
  VerificationChecklistItem,
} from './types.js'

interface ClaimsLedgerFile {
  version: number
  updatedAt: string
  claims: ClaimRecord[]
}

export interface LegalEntityPoolInput {
  readonly projectSlug?: string
  readonly preset?: string
  readonly platform?: string
  readonly extraEntities?: readonly string[]
}

/**
 * Safely coerce arbitrary LLM JSON values (boolean, number, array, object, null)
 * to string so `claims-store` NEVER crashes with `value.normalize is not a function` (P0-4).
 */
export function coerceClaimText(
  raw: unknown,
  fieldName: string,
): { text: string; coerced: boolean; warning?: string } {
  if (typeof raw === 'string') {
    return { text: raw, coerced: false }
  }
  let text: string
  if (raw === null || raw === undefined) {
    text = ''
  } else if (typeof raw === 'object') {
    try {
      text = JSON.stringify(raw)
    } catch {
      text = String(raw)
    }
  } else {
    text = String(raw)
  }
  return {
    text,
    coerced: true,
    warning: `claim 字段 ${fieldName} 收到非字符串值（${typeof raw}），已安全强转为 "${text.slice(0, 60)}"`,
  }
}

/** Normalize an attribute key into canonical `snake_case` to prevent key drift. */
export function normalizeAttributeKey(raw: unknown): string {
  const text = coerceClaimText(raw, 'attribute').text
  const normalized = text
    .normalize('NFKC')
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
  if (normalized.length === 0) {
    throw new Error(`Invalid empty claim attribute key from "${text}"`)
  }
  return normalized
}

/** Build the code-supplied legal entity candidate pool (Chapter 4.2 #1). */
export function buildLegalEntityPool(input: LegalEntityPoolInput = {}): readonly string[] {
  const pool = new Set<string>(['user:global'])
  if (input.projectSlug !== undefined && input.projectSlug.trim().length > 0) {
    pool.add(`project:${toSafeProjectSlug(input.projectSlug)}`)
  }
  if (input.preset !== undefined && input.preset.trim().length > 0) {
    pool.add(`preset:${input.preset.trim().toLowerCase()}`)
  }
  if (input.platform !== undefined && input.platform.trim().length > 0) {
    pool.add(`env:${input.platform.trim().toLowerCase()}`)
  }
  for (const extra of input.extraEntities ?? []) {
    const trimmed = extra.trim()
    if (trimmed.length > 0) pool.add(trimmed)
  }
  return [...pool]
}

function makeSubjectKey(entity: string, normalizedAttribute: string): string {
  return `${entity}::${normalizedAttribute}`
}

function normalizeValueForComparison(value: unknown): string {
  return coerceClaimText(value, 'value')
    .text.normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
}

function bigrams(text: string): Set<string> {
  const cleaned = text.replace(/_/g, '')
  const set = new Set<string>()
  if (cleaned.length < 2) {
    if (cleaned.length === 1) set.add(cleaned)
    return set
  }
  for (let i = 0; i < cleaned.length - 1; i += 1) {
    set.add(cleaned.slice(i, i + 2))
  }
  return set
}

function attributeSimilarity(a: string, b: string): number {
  if (a === b) return 1
  const tokensA = new Set(a.split('_').filter(Boolean))
  const tokensB = new Set(b.split('_').filter(Boolean))
  let sharedTokens = 0
  for (const tok of tokensA) {
    if (tokensB.has(tok)) sharedTokens += 1
  }
  const tokenJaccard = sharedTokens / Math.max(1, tokensA.size + tokensB.size - sharedTokens)

  const biA = bigrams(a)
  const biB = bigrams(b)
  let sharedBi = 0
  for (const bi of biA) {
    if (biB.has(bi)) sharedBi += 1
  }
  const dice = (2 * sharedBi) / Math.max(1, biA.size + biB.size)

  return Math.max(tokenJaccard, dice)
}

/**
 * Deterministically classify an incoming claim against existing valid claims:
 *  - Same `(entity, attribute)` with different `value` -> `hard_conflict`
 *  - Same `entity` with high lexical overlap on different `attribute` -> `soft_candidate`
 */
export function detectClaimConflict(
  existingClaims: readonly ClaimRecord[],
  incoming: { entity: unknown; attribute: unknown; value: unknown },
): ClaimConflictAnalysis {
  const entity = coerceClaimText(incoming.entity, 'entity').text.trim()
  const normalizedAttribute = normalizeAttributeKey(incoming.attribute)
  const subjectKey = makeSubjectKey(entity, normalizedAttribute)
  const incomingVal = normalizeValueForComparison(incoming.value)

  const activeSameEntity = existingClaims.filter(
    (c) => c.status === 'valid' && !c.cold && c.entity === entity,
  )

  const conflictingClaims = activeSameEntity.filter(
    (c) =>
      c.subjectKey === subjectKey &&
      normalizeValueForComparison(c.value) !== incomingVal,
  )

  if (conflictingClaims.length > 0) {
    return {
      kind: 'hard_conflict',
      normalizedAttribute,
      subjectKey,
      conflictingClaims,
      synonymCandidates: [],
    }
  }

  const synonymCandidates = activeSameEntity.filter(
    (c) =>
      c.subjectKey !== subjectKey &&
      attributeSimilarity(c.attribute, normalizedAttribute) >= 0.5,
  )

  if (synonymCandidates.length > 0) {
    return {
      kind: 'soft_candidate',
      normalizedAttribute,
      subjectKey,
      conflictingClaims: [],
      synonymCandidates,
    }
  }

  return {
    kind: 'none',
    normalizedAttribute,
    subjectKey,
    conflictingClaims: [],
    synonymCandidates: [],
  }
}

const TRANSIENT_STATUS_ATTR_RE = /(?:^|_)(?:status|state)$/

/**
 * Phase 2.9 #1: Claims store durable judgments, never ephemeral status bars
 * (e.g. `status`, `current_status`, `narrative_consolidate_status`, `*_state`).
 */
export function isTransientStatusAttribute(rawAttribute: unknown): boolean {
  const normalized = normalizeAttributeKey(rawAttribute)
  return TRANSIENT_STATUS_ATTR_RE.test(normalized)
}

export class TransientStatusClaimError extends Error {
  readonly attribute: string

  constructor(attribute: string) {
    super(
      `Refused to record transient status attribute "${attribute}" in claims ledger (ephemeral status belongs in session facts or Horizon season, not durable claims)`,
    )
    this.name = 'TransientStatusClaimError'
    this.attribute = attribute
  }
}

export class ClaimHardConflictError extends Error {
  readonly analysis: ClaimConflictAnalysis

  constructor(analysis: ClaimConflictAnalysis) {
    super(
      `Hard claim conflict on "${analysis.subjectKey}" with ${String(analysis.conflictingClaims.length)} active claim(s); explicit supersede or dispute resolution required`,
    )
    this.name = 'ClaimHardConflictError'
    this.analysis = analysis
  }
}

export class ClaimsStore {
  readonly paths: VaultPaths

  constructor(paths: VaultPaths) {
    this.paths = paths
  }

  private async loadLedger(): Promise<ClaimsLedgerFile> {
    try {
      const raw = await readFile(this.paths.claimsFile(), 'utf8')
      const parsed = JSON.parse(raw) as Partial<ClaimsLedgerFile>
      const rawClaims = Array.isArray(parsed.claims) ? parsed.claims : []
      let retired = false
      const nowIso = new Date().toISOString()
      const claims = rawClaims.map((c) => {
        if (c.status !== 'valid') return c
        let isTransient = false
        try {
          isTransient = isTransientStatusAttribute(c.attribute)
        } catch {
          isTransient = false
        }
        if (!isTransient) return c
        retired = true
        return {
          ...c,
          status: 'superseded' as const,
          validTo: c.validTo ?? nowIso,
          cold: true,
          correctionNote:
            c.correctionNote ?? '自动归档：历史遗留瞬时状态属性不再作为长期有效判断保留',
        }
      })
      const ledger: ClaimsLedgerFile = {
        version: typeof parsed.version === 'number' ? parsed.version : 2,
        updatedAt: retired ? nowIso : typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
        claims,
      }
      if (retired) {
        await this.saveLedger(ledger)
      }
      return ledger
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { version: 2, updatedAt: '', claims: [] }
      }
      throw error
    }
  }

  private async saveLedger(ledger: ClaimsLedgerFile): Promise<void> {
    await writeJsonAtomic(this.paths.claimsFile(), ledger)
  }

  /** Capture raw `narrative-claims.json` bytes (or null if absent) for transactional rollback (P0-4). */
  async snapshotRaw(): Promise<string | null> {
    try {
      return await readFile(this.paths.claimsFile(), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
  }

  /** Atomically restore `narrative-claims.json` from a prior `snapshotRaw()` (P0-4). */
  async restoreRaw(snapshot: string | null): Promise<void> {
    if (snapshot === null) {
      try {
        await unlink(this.paths.claimsFile())
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
      return
    }
    await writeFileAtomic(this.paths.claimsFile(), snapshot)
  }

  /** List claims (defaults to valid non-cold claims unless flags request otherwise). */
  async listClaims(options?: {
    entity?: string
    includeSuperseded?: boolean
    includeCold?: boolean
  }): Promise<ClaimRecord[]> {
    const ledger = await this.loadLedger()
    return ledger.claims.filter((c) => {
      if (options?.entity !== undefined && c.entity !== options.entity) return false
      if (options?.includeSuperseded !== true && c.status === 'superseded') return false
      if (options?.includeCold !== true && c.cold) return false
      return true
    })
  }

  /**
   * Return up to `limit` existing attribute keys for `entity` to guide
   * consolidation reuse of canonical `snake_case` keys (Chapter 4.2 #2).
   */
  async listAttributesForEntity(entity: string, limit = 30): Promise<string[]> {
    const claims = await this.listClaims({ entity, includeSuperseded: true, includeCold: true })
    const counts = new Map<string, number>()
    for (const c of claims) {
      counts.set(c.attribute, (counts.get(c.attribute) ?? 0) + 1)
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, limit)
      .map(([attr]) => attr)
  }

  /**
   * Code-extracted verification checklist of active claims to feed into Step 1
   * of M5 consolidation (Principle 2 & P1-3: never ask LLM to hunt contradictions in prose).
   */
  async buildVerificationChecklist(filter?: {
    entities?: readonly string[]
  }): Promise<VerificationChecklistItem[]> {
    const active = await this.listClaims({ includeSuperseded: false, includeCold: false })
    const allowedEntities = filter?.entities === undefined ? null : new Set(filter.entities)
    return active
      .filter((c) => allowedEntities === null || allowedEntities.has(c.entity))
      .map((c) => ({
        claimId: c.id,
        subjectKey: c.subjectKey,
        entity: c.entity,
        attribute: c.attribute,
        currentValue: c.value,
        statement: c.statement,
        originSessionId: c.originSessionId,
        promptQuestion: `既有判断 [${c.subjectKey} = "${c.value}"]（${c.statement}）：本场真实对话或工具回执是否推翻或更新了这条判断？若有，依据是哪一轮？`,
      }))
  }

  /**
   * Upsert a bitemporal claim with strict echo blocking, entity-pool validation,
   * and deterministic hard_conflict / soft_candidate handling.
   */
  async upsertClaim(
    input: IncomingClaimInput,
    options?: {
      legalEntityPool?: readonly string[]
      resolution?: ClaimConflictResolution
    },
  ): Promise<{
    claim: ClaimRecord
    conflict: ClaimConflictAnalysis
    supersededIds: readonly string[]
    warnings: readonly string[]
    deduplicated: boolean
  }> {
    if (input.provenance === 'echo') {
      throw new Error('Refused to record claim with provenance === "echo" (echo cannot be evidence)')
    }

    const warnings: string[] = []
    const entityCoerced = coerceClaimText(input.entity as unknown, 'entity')
    const attrCoerced = coerceClaimText(input.attribute as unknown, 'attribute')
    const valueCoerced = coerceClaimText(input.value as unknown, 'value')
    const stmtCoerced = coerceClaimText(input.statement as unknown, 'statement')
    for (const c of [entityCoerced, attrCoerced, valueCoerced, stmtCoerced]) {
      if (c.coerced && c.warning !== undefined) warnings.push(c.warning)
    }

    const entity = entityCoerced.text.trim()
    if (
      options?.legalEntityPool !== undefined &&
      !options.legalEntityPool.includes(entity)
    ) {
      throw new Error(
        `Claim entity "${entity}" is outside legal entity pool [${options.legalEntityPool.join(', ')}]`,
      )
    }

    const normalizedAttrCheck = normalizeAttributeKey(attrCoerced.text)
    if (TRANSIENT_STATUS_ATTR_RE.test(normalizedAttrCheck)) {
      throw new TransientStatusClaimError(normalizedAttrCheck)
    }

    // Phase 2.9 #2: `provenance === 'original'` MUST carry a non-empty `evidenceRef`;
    // otherwise automatically downgrade to `derived` with a Soft Warning.
    const rawEvidenceRef =
      input.evidenceRef === undefined
        ? ''
        : coerceClaimText(input.evidenceRef as unknown, 'evidenceRef').text.trim()
    let effectiveProvenance: Exclude<MemoryProvenance, 'echo'> = input.provenance
    if (effectiveProvenance === 'original' && rawEvidenceRef.length === 0) {
      effectiveProvenance = 'derived'
      warnings.push(
        `claim(${entity}::${normalizedAttrCheck}) 声称 provenance="original" 但 evidenceRef 为空，已自动降级为 derived`,
      )
    }

    const now = input.now ?? new Date()
    const isoNow = now.toISOString()
    const ledger = await this.loadLedger()
    const conflict = detectClaimConflict(ledger.claims, {
      entity,
      attribute: attrCoerced.text,
      value: valueCoerced.text,
    })

    if (conflict.kind === 'hard_conflict' && options?.resolution === undefined) {
      throw new ClaimHardConflictError(conflict)
    }

    // Phase 2.10 Bug B4 fix: Deduplicate identical active (entity, attribute, value) claims
    // by refreshing `lastVerifiedAt` in-place instead of appending duplicate rows!
    const incomingValNorm = normalizeValueForComparison(valueCoerced.text)
    if (conflict.kind !== 'hard_conflict') {
      const existingIdx = ledger.claims.findIndex(
        (c) =>
          c.status === 'valid' &&
          !c.cold &&
          c.subjectKey === conflict.subjectKey &&
          normalizeValueForComparison(c.value) === incomingValNorm,
      )
      if (existingIdx !== -1) {
        const prev = ledger.claims[existingIdx]!
        const refreshed: ClaimRecord = {
          ...prev,
          lastVerifiedAt: isoNow,
          ...(rawEvidenceRef.length > 0 && prev.evidenceRef === undefined
            ? { evidenceRef: rawEvidenceRef }
            : {}),
        }
        ledger.claims[existingIdx] = refreshed
        ledger.updatedAt = isoNow
        await this.saveLedger(ledger)
        return { claim: refreshed, conflict, supersededIds: [], warnings, deduplicated: true }
      }
    }

    const id = input.id ?? `claim-${formatDateStamp(now)}-${generateShortId(6)}`
    const supersededIds: string[] = []
    let status: ClaimRecord['status'] = 'valid'
    let correctionNote: string | undefined

    if (conflict.kind === 'hard_conflict' && options?.resolution !== undefined) {
      if (options.resolution.mode === 'supersede') {
        correctionNote = coerceClaimText(options.resolution.correctionNote as unknown, 'correctionNote').text.trim()
        const conflictIdSet = new Set(conflict.conflictingClaims.map((c) => c.id))
        ledger.claims = ledger.claims.map((c) => {
          if (!conflictIdSet.has(c.id)) return c
          supersededIds.push(c.id)
          return {
            ...c,
            status: 'superseded',
            validTo: isoNow,
            supersededBy: id,
          }
        })
      } else {
        status = 'disputed'
        correctionNote = coerceClaimText(options.resolution.reason as unknown, 'reason').text.trim()
        const conflictIdSet = new Set(conflict.conflictingClaims.map((c) => c.id))
        ledger.claims = ledger.claims.map((c) =>
          conflictIdSet.has(c.id) ? { ...c, status: 'disputed' } : c,
        )
      }
    }

    const record: ClaimRecord = {
      id,
      entity,
      attribute: conflict.normalizedAttribute,
      subjectKey: conflict.subjectKey,
      value: valueCoerced.text.trim(),
      statement: stmtCoerced.text.trim(),
      status,
      provenance: effectiveProvenance,
      originSessionId: input.originSessionId,
      originSceneIds: [...(input.originSceneIds ?? [])],
      ...(input.originTurnId === undefined ? {} : { originTurnId: input.originTurnId }),
      ...(rawEvidenceRef.length === 0 ? {} : { evidenceRef: rawEvidenceRef }),
      validFrom: isoNow,
      recordedAt: isoNow,
      lastVerifiedAt: isoNow,
      ...(correctionNote === undefined || correctionNote.length === 0 ? {} : { correctionNote }),
      binding: input.binding,
      ...(input.projectSlug === undefined ? {} : { projectSlug: toSafeProjectSlug(input.projectSlug) }),
      cold: false,
    }

    ledger.claims.push(record)
    ledger.updatedAt = isoNow
    await this.saveLedger(ledger)
    return { claim: record, conflict, supersededIds, warnings, deduplicated: false }
  }

  /**
   * Lightweight bilingual (Chinese 2-gram + Latin token) recall over active claims
   * so `memory_recall` surfaces verified bitemporal judgments in live chat (Phase 2.10).
   */
  async recallClaims(
    query: string,
    options?: { includeCold?: boolean; projectSlug?: string; limit?: number },
  ): Promise<ClaimRecord[]> {
    const active = await this.listClaims({
      includeSuperseded: false,
      ...(options?.includeCold === undefined ? {} : { includeCold: options.includeCold }),
    })
    if (active.length === 0) return []
    const q = query.trim().toLowerCase()
    if (q.length === 0) return active.slice(0, options?.limit ?? 4)

    const tokens = new Set<string>()
    for (const part of q.split(/[\s,，。！？、；：:;/\\-]+/)) {
      const p = part.trim()
      if (p.length >= 2) tokens.add(p)
      // Extract CJK 2-grams for unspaced Chinese queries
      const cjkRuns = p.match(/[\u4e00-\u9fff]{2,}/g) ?? []
      for (const run of cjkRuns) {
        for (let i = 0; i < run.length - 1; i += 1) {
          tokens.add(run.slice(i, i + 2))
        }
      }
    }

    const normalizedProject =
      options?.projectSlug === undefined ? undefined : toSafeProjectSlug(options.projectSlug)

    return active
      .map((c) => {
        const hay = `${c.subjectKey} ${c.value} ${c.statement} ${c.evidenceRef ?? ''}`.toLowerCase()
        let score = 0
        for (const tok of tokens) {
          if (hay.includes(tok)) score += tok.length >= 3 ? 3 : 2
        }
        if (score > 0 && normalizedProject !== undefined && c.projectSlug === normalizedProject) {
          score += 2
        }
        if (score > 0 && c.cold) score -= 0.5
        return { claim: c, score }
      })
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score || b.claim.recordedAt.localeCompare(a.claim.recordedAt))
      .slice(0, options?.limit ?? 4)
      .map((item) => item.claim)
  }

  /** Stamp `lastVerifiedAt` when an existing claim is re-confirmed (Phase 2.9 #1). */
  async confirmClaim(claimId: string, now: Date = new Date()): Promise<ClaimRecord | null> {
    const ledger = await this.loadLedger()
    const idx = ledger.claims.findIndex((c) => c.id === claimId)
    if (idx === -1) return null
    const isoNow = now.toISOString()
    const updated: ClaimRecord = {
      ...ledger.claims[idx]!,
      lastVerifiedAt: isoNow,
    }
    ledger.claims[idx] = updated
    ledger.updatedAt = isoNow
    await this.saveLedger(ledger)
    return updated
  }

  /** Cascade cold state on session/project archival (detached claims remain warm). */
  async archiveCascade(filter: { sessionId?: string; projectSlug?: string }, now: Date = new Date()): Promise<number> {
    const ledger = await this.loadLedger()
    let changed = 0
    const normalizedProject =
      filter.projectSlug === undefined ? undefined : toSafeProjectSlug(filter.projectSlug)

    ledger.claims = ledger.claims.map((c) => {
      if (c.cold || c.binding === 'detached') return c
      const hitSession =
        filter.sessionId !== undefined &&
        c.binding === 'session' &&
        c.originSessionId === filter.sessionId
      const hitProject =
        normalizedProject !== undefined &&
        c.binding === 'project' &&
        c.projectSlug === normalizedProject
      if (!hitSession && !hitProject) return c
      changed += 1
      return { ...c, cold: true }
    })

    if (changed > 0) {
      ledger.updatedAt = now.toISOString()
      await this.saveLedger(ledger)
    }
    return changed
  }
}
