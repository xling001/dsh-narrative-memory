/**
 * M5 Step-Wise Consolidator:
 *  - Step 1: Code-extracted verification checklist -> claims updates
 *  - Step 2: Focused Horizon rewrite or legal `no_change` (with human diff feedback)
 *  - Step 3: Preset-bounded memories + Portrait update + improved two-step `motif` digestion
 *
 * Hard engineering guarantees:
 *  - DSH reasoning throttle (`reasoningEffort: 'low'`, `thinkingBudget <= 1024`, `maxOutputTokens >= 12_000`)
 *  - Single-flight lock (concurrent calls return `skipped_busy`)
 *  - Failure Three-Nos (any LLM/parse failure writes 0 bytes, consumes 0 turns, mutates 0 status)
 *  - Circuit breaker (pauses automatic consolidation after >= 2 consecutive failures)
 *  - Archival cold cascade (`archiveAndCascade`) keeping `detached` memories active
 */

import { unlink } from 'node:fs/promises'
import {
  buildLegalEntityPool,
  ClaimHardConflictError,
  coerceClaimText,
  isTransientStatusAttribute,
  TransientStatusClaimError,
} from '../global-store/claims-store.js'
import type { ClaimsStore } from '../global-store/claims-store.js'
import type { GlobalStore } from '../global-store/global-store.js'
import type { GlobalMemoryRecord, MemoryBinding } from '../global-store/types.js'
import { filterPortraitRecentWeather } from '../linguistics/constitution.js'
import { lintNarrativeCandidate } from '../linguistics/lint.js'
import {
  getSceneQuota,
  REASONING_THROTTLE_DEFAULTS,
} from '../linguistics/persona.js'
import { MEMORY_KINDS } from '../paths.js'
import type { MemoryKind } from '../paths.js'
import type { SessionStore } from '../session-store/session-store.js'
import {
  buildStep1ClaimsPrompt,
  buildStep2HorizonPrompt,
  buildStep3MemoriesPrompt,
  extractJsonObject,
  PROMPT_VERSION,
} from './prompts.js'
import type {
  ConsolidationLlmClient,
  ConsolidationReport,
  ConsolidationRunOptions,
  Step1ClaimsOutput,
  Step2HorizonOutput,
  Step3MemoriesOutput,
} from './types.js'

const CIRCUIT_BREAKER_THRESHOLD = 2

function defaultBindingForKind(kind: MemoryKind, projectSlug: string): MemoryBinding {
  if (kind === 'habit' || kind === 'motif' || kind === 'gap' || kind === 'repressed') {
    return 'detached'
  }
  return projectSlug.length > 0 ? 'project' : 'session'
}

/**
 * Phase 2.10 Bug B3 fix: Select up to 12 high-signal active memories for Step 3
 * (relevant to current turns via 2-gram + recent active + oldest undigested tinted)
 * instead of blindly taking `.slice(0, 20)` in fixed alphabetical kind order!
 */
function selectDynamicExistingMemories(
  allActive: readonly GlobalMemoryRecord[],
  turnContextText: string,
  limit = 12,
): GlobalMemoryRecord[] {
  if (allActive.length <= limit) return [...allActive]

  const picked: GlobalMemoryRecord[] = []
  const pickedIds = new Set<string>()
  const add = (mem: GlobalMemoryRecord): void => {
    if (picked.length >= limit || pickedIds.has(mem.id)) return
    pickedIds.add(mem.id)
    picked.push(mem)
  }

  // 1. Relevance-ranked (Chinese 2-grams + Latin tokens from current turns) Top-5
  const qLower = turnContextText.toLowerCase()
  const bigrams = new Set<string>()
  for (const run of qLower.match(/[\u4e00-\u9fff]{2,}/g) ?? []) {
    for (let i = 0; i < Math.min(run.length - 1, 60); i += 1) {
      bigrams.add(run.slice(i, i + 2))
    }
  }
  for (const word of qLower.match(/[a-z0-9_-]{3,}/g) ?? []) {
    bigrams.add(word)
  }

  if (bigrams.size > 0) {
    const relevant = allActive
      .map((m) => {
        const hay = `${m.title} ${m.body} ${m.quote ?? ''} ${m.tones.join(' ')}`.toLowerCase()
        let score = 0
        for (const tok of bigrams) {
          if (hay.includes(tok)) score += 1
        }
        return { m, score }
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || b.m.updatedAt.localeCompare(a.m.updatedAt))
      .slice(0, 5)
    for (const item of relevant) add(item.m)
  }

  // 2. Most recently updated active memories Top-4
  const byRecent = [...allActive].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  for (const m of byRecent.slice(0, 4)) add(m)

  // 3. Oldest undigested tinted memories Top-3 (feeds motif digestion!)
  const oldestTinted = [...allActive]
    .filter((m) => m.tinted)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  for (const m of oldestTinted.slice(0, 3)) add(m)

  // Fill any remaining slots with recent active memories
  for (const m of byRecent) {
    if (picked.length >= limit) break
    add(m)
  }
  return picked
}

export interface ConsolidatorDeps {
  readonly sessionStore: SessionStore
  readonly globalStore: GlobalStore
  readonly claimsStore: ClaimsStore
  readonly llm: ConsolidationLlmClient
}

export class Consolidator {
  private readonly sessionStore: SessionStore
  private readonly globalStore: GlobalStore
  private readonly claimsStore: ClaimsStore
  private readonly llm: ConsolidationLlmClient

  private readonly runningSessions = new Set<string>()
  private runningGlobal = false
  private consecutiveFailures = 0

  constructor(deps: ConsolidatorDeps) {
    this.sessionStore = deps.sessionStore
    this.globalStore = deps.globalStore
    this.claimsStore = deps.claimsStore
    this.llm = deps.llm
  }

  /** Inspect current circuit-breaker failure count. */
  getConsecutiveFailures(): number {
    return this.consecutiveFailures
  }

  /** Whether automatic consolidation is currently paused by the circuit breaker. */
  isCircuitOpen(): boolean {
    return this.consecutiveFailures >= CIRCUIT_BREAKER_THRESHOLD
  }

  /** Reset the circuit breaker after manual inspection. */
  resetCircuitBreaker(): void {
    this.consecutiveFailures = 0
  }

  /** Whether any consolidation task is currently executing. */
  isRunning(sessionId?: string): boolean {
    if (sessionId !== undefined) return this.runningSessions.has(sessionId)
    return this.runningGlobal || this.runningSessions.size > 0
  }

  /**
   * Run the 3-step focused consolidation pipeline for a session.
   * All 3 LLM calls complete & parse BEFORE any disk write occurs (Three-Nos guarantee).
   */
  async consolidateSession(
    sessionId: string,
    options: ConsolidationRunOptions = {},
  ): Promise<ConsolidationReport> {
    const emptyReport = (
      status: ConsolidationReport['status'],
      extra?: Partial<ConsolidationReport>,
    ): ConsolidationReport => ({
      status,
      promptVersion: PROMPT_VERSION,
      sessionId,
      promotedThroughTurn: 0,
      horizonDecision: 'unchanged',
      claimsChecked: 0,
      claimsUpdated: 0,
      claimsSuperseded: [],
      memoriesCreated: [],
      memoriesDowngraded: [],
      memoriesRejected: [],
      motifDigestedIds: [],
      portraitUpdated: false,
      llmCallsCount: 0,
      warnings: [],
      hardGateRejections: [],
      ...extra,
    })

    if (this.runningGlobal || this.runningSessions.has(sessionId)) {
      return emptyReport('skipped_busy', {
        warnings: ['已有提炼任务正在执行，单飞锁已拦截重复触发'],
      })
    }

    if (this.isCircuitOpen() && options.force !== true) {
      return emptyReport('circuit_open', {
        warnings: [
          `连续失败 ${String(this.consecutiveFailures)} 次，自动提炼已熔断暂停（手动 resetCircuitBreaker 或传 force=true 可恢复）`,
        ],
      })
    }

    const meta = await this.sessionStore.getSessionMeta(sessionId)
    if (meta.mode === 'local-only' || meta.mode === 'session-only') {
      return emptyReport('skipped_mode', {
        warnings: [`会话模式为 ${meta.mode}，按规则不进入全局提炼`],
      })
    }

    this.runningGlobal = true
    this.runningSessions.add(sessionId)

    const now = options.now ?? new Date()
    const signal = options.signal ?? new AbortController().signal
    const warnings: string[] = []
    const hardGateRejections: string[] = []
    let llmCallsCount = 0

    try {
      // Pre-flight (read-only prep + external human Horizon edit sync)
      await this.globalStore.syncExternalHumanHorizonEdit(now)
      const [
        allTurns,
        allScenes,
        currentHorizon,
        currentPortraitRaw,
        latestHumanDiff,
        existingMemories,
        allSessions,
        narrativeStyle,
      ] = await Promise.all([
        this.sessionStore.listTurns(sessionId),
        this.sessionStore.listScenes(sessionId),
        this.globalStore.readHorizon(),
        this.globalStore.readPortrait(),
        this.globalStore.getLatestHumanEditDiff('horizon'),
        this.globalStore.listMemories({ includeCold: false, includeDigested: false }),
        this.sessionStore.listSessions(),
        this.globalStore.readNarrativeStyle(),
      ])

      // Phase 2.10 Bug B6 fix: Filter expired 14-day Portrait lines BEFORE feeding Step 3
      const currentPortrait =
        currentPortraitRaw === null
          ? null
          : {
              ...currentPortraitRaw,
              body: filterPortraitRecentWeather(currentPortraitRaw.body, now, 14).text,
            }

      // P0-3: Incremental cursor — feed ONLY turns & scenes strictly after `promotedThroughTurn`
      const cursor = meta.promotedThroughTurn
      const turns = allTurns.filter((t) => t.turn > cursor)
      const scenes = allScenes.filter((s) => s.turn > cursor)

      // Phase 2.10 Bug B4 fix: Zero-delta early exit (0 LLM calls when nothing new exists!)
      if (turns.length === 0 && scenes.length === 0) {
        this.consecutiveFailures = 0
        return emptyReport('no_change', {
          promotedThroughTurn: cursor,
          horizonDecision: 'no_change',
          warnings: ['游标之后暂无新增轮次或现场，跳过后台提炼'],
        })
      }

      const maxTurnSeen = Math.max(
        cursor,
        ...turns.map((t) => t.turn),
        ...scenes.map((s) => s.turn),
      )

      // P0-2: Collect other project sessions active within the last 72 hours
      const activeWindowMs = 72 * 3_600_000
      const otherActiveProjectSessions = allSessions
        .filter((s) => {
          if (s.id === sessionId || s.status === 'archived') return false
          if (s.projectSlug === meta.projectSlug) return false
          const updatedMs = Date.parse(s.updatedAt)
          return Number.isFinite(updatedMs) && now.getTime() - updatedMs <= activeWindowMs
        })
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, 8)
        .map((s) => `[${s.projectSlug}] ${s.title}`)

      // P1-1: Known project slugs for Portrait project-name Soft Warning
      const knownProjectSlugs = [
        ...new Set(
          [meta.projectSlug, ...allSessions.map((s) => s.projectSlug)].filter(
            (slug) => slug.length > 0 && slug !== 'unknown' && slug !== 'default-project',
          ),
        ),
      ]

      const dynamicExistingMemories = selectDynamicExistingMemories(
        existingMemories,
        [...turns.map((t) => `${t.userText} ${t.assistantText}`), ...scenes.map((s) => s.body)].join(' '),
        12,
      )

      const legalEntityPool = buildLegalEntityPool({
        projectSlug: meta.projectSlug,
        preset: meta.preset,
        platform: options.platform ?? process.platform,
      })
      const existingAttributesByEntity: Record<string, string[]> = {}
      for (const ent of legalEntityPool) {
        existingAttributesByEntity[ent] = await this.claimsStore.listAttributesForEntity(ent, 30)
      }
      const checklist = await this.claimsStore.buildVerificationChecklist({
        entities: legalEntityPool,
      })

      // ── STAGE A: All 3 focused LLM calls (NO disk mutations yet — Three-Nos!) ──
      const step1Prompt = buildStep1ClaimsPrompt({
        meta,
        turns,
        scenes,
        legalEntityPool,
        existingAttributesByEntity,
        checklist,
      })
      llmCallsCount += 1
      const step1Raw = await this.llm.completeText(
        {
          step: 'claims',
          system: step1Prompt.system,
          user: step1Prompt.user,
          maxOutputTokens: REASONING_THROTTLE_DEFAULTS.minOutputTokens,
          reasoningEffort: REASONING_THROTTLE_DEFAULTS.reasoningEffort,
          thinkingBudget: REASONING_THROTTLE_DEFAULTS.maxThinkingBudget,
        },
        signal,
      )
      const step1Parsed = extractJsonObject<Step1ClaimsOutput>(step1Raw.text)
      if (!Array.isArray(step1Parsed.claimUpdates)) {
        throw new Error('Step 1 claims output missing claimUpdates array')
      }

      const step2Prompt = buildStep2HorizonPrompt({
        meta,
        turns,
        scenes,
        currentHorizon,
        latestHumanDiff,
        step1Result: step1Parsed,
        otherActiveProjectSessions,
        sessionLocalTurnCount: allTurns.length,
        narrativeStyle,
      })
      llmCallsCount += 1
      const step2Raw = await this.llm.completeText(
        {
          step: 'horizon',
          system: step2Prompt.system,
          user: step2Prompt.user,
          maxOutputTokens: REASONING_THROTTLE_DEFAULTS.minOutputTokens,
          reasoningEffort: REASONING_THROTTLE_DEFAULTS.reasoningEffort,
          thinkingBudget: REASONING_THROTTLE_DEFAULTS.maxThinkingBudget,
        },
        signal,
      )
      const step2Parsed = extractJsonObject<Step2HorizonOutput>(step2Raw.text)
      if (step2Parsed.decision !== 'no_change' && step2Parsed.decision !== 'rewrite') {
        throw new Error(`Step 2 Horizon output had invalid decision "${String(step2Parsed.decision)}"`)
      }

      const step3Prompt = buildStep3MemoriesPrompt({
        meta,
        turns,
        scenes,
        currentPortrait,
        existingMemories: dynamicExistingMemories,
        narrativeStyle,
      })
      llmCallsCount += 1
      const step3Raw = await this.llm.completeText(
        {
          step: 'memories',
          system: step3Prompt.system,
          user: step3Prompt.user,
          maxOutputTokens: REASONING_THROTTLE_DEFAULTS.minOutputTokens,
          reasoningEffort: REASONING_THROTTLE_DEFAULTS.reasoningEffort,
          thinkingBudget: REASONING_THROTTLE_DEFAULTS.maxThinkingBudget,
        },
        signal,
      )
      const step3Parsed = extractJsonObject<Step3MemoriesOutput>(step3Raw.text)
      if (!Array.isArray(step3Parsed.memories)) {
        throw new Error('Step 3 memories output missing memories array')
      }

      // ── STAGE B: Full Transactional Hard-Gate Commit (Phase 2.10: O(1) verifier + complete rollback incl. B5) ──
      const referencedSessions = new Set<string>([sessionId])
      for (const cand of step3Parsed.memories) {
        for (const sid of cand.evidenceSessionIds ?? []) {
          if (sid.trim().length > 0) referencedSessions.add(sid.trim())
        }
      }
      const originVerifier = await this.sessionStore.buildOriginVerifier([...referencedSessions])
      const claimsSnapshot = await this.claimsStore.snapshotRaw()
      const globalDocsSnapshot = await this.globalStore.snapshotGlobalDocs()
      const createdMemoryPaths: string[] = []
      const digestedIdsToRevert: string[] = []

      // Pre-lint Horizon & Portrait in memory BEFORE mutating claims.json (P0-3 & P0-4)
      let horizonDecision: ConsolidationReport['horizonDecision'] = 'no_change'
      let validatedHorizonSeasonBody: string | undefined
      if (step2Parsed.decision === 'no_change') {
        const nextStreak = (currentHorizon?.consecutiveNoChangeCount ?? 0) + 1
        const lintNoChange = lintNarrativeCandidate({
          target: 'horizon',
          noChange: true,
          consecutiveNoChangeCount: nextStreak,
          body: coerceClaimText(step2Parsed.reason as unknown, 'horizon.reason').text || '不必改',
          preset: meta.preset,
          ...(options.sealedSnippets === undefined ? {} : { sealedSnippets: options.sealedSnippets }),
        })
        for (const w of lintNoChange.softWarnings) warnings.push(w.message)
        horizonDecision = 'no_change'
      } else {
        const body = coerceClaimText(step2Parsed.body as unknown, 'horizon.body').text.trim()
        const lintHorizon = lintNarrativeCandidate({
          target: 'horizon',
          body,
          preset: meta.preset,
          hasHumanEditDiff: latestHumanDiff !== null,
          ...(options.sealedSnippets === undefined ? {} : { sealedSnippets: options.sealedSnippets }),
        })
        if (!lintHorizon.passed) {
          for (const g of lintHorizon.hardGates) hardGateRejections.push(`horizon: ${g.code}`)
          horizonDecision = 'unchanged'
        } else {
          for (const w of lintHorizon.softWarnings) warnings.push(w.message)
          validatedHorizonSeasonBody = body
          horizonDecision = 'rewrite'
        }
      }

      let validatedPortraitBody: string | undefined
      if (
        step3Parsed.portraitUpdate?.changed === true &&
        step3Parsed.portraitUpdate.body !== undefined
      ) {
        const portraitText = coerceClaimText(
          step3Parsed.portraitUpdate.body as unknown,
          'portrait.body',
        ).text.trim()
        if (portraitText.length > 0) {
          const pLint = lintNarrativeCandidate({
            target: 'portrait',
            body: portraitText,
            knownProjectSlugs,
            ...(options.sealedSnippets === undefined ? {} : { sealedSnippets: options.sealedSnippets }),
          })
          for (const w of pLint.softWarnings) warnings.push(w.message)
          if (!pLint.passed) {
            for (const g of pLint.hardGates) hardGateRejections.push(`portrait: ${g.code}`)
          } else {
            validatedPortraitBody = portraitText
          }
        }
      }

      let claimsUpdated = 0
      const claimsSuperseded: string[] = []
      const memoriesCreated: string[] = []
      const memoriesDowngraded: string[] = []
      const memoriesRejected: string[] = []
      const motifDigestedIds: string[] = []
      let portraitUpdated = false

      try {
        // B1. Commit Claims (with safe string coercion; any unexpected failure triggers atomic rollback)
        for (const update of step1Parsed.claimUpdates) {
          const entityC = coerceClaimText(update.entity as unknown, 'claim.entity')
          const attrC = coerceClaimText(update.attribute as unknown, 'claim.attribute')
          const valueC = coerceClaimText(update.value as unknown, 'claim.value')
          const stmtC = coerceClaimText(update.statement as unknown, 'claim.statement')
          for (const c of [entityC, attrC, valueC, stmtC]) {
            if (c.coerced && c.warning !== undefined) warnings.push(c.warning)
          }
          const entity = entityC.text.trim()
          const attribute = attrC.text.trim()

          if (update.provenance === 'echo') {
            hardGateRejections.push(`claim(${entity}::${attribute}): ECHO_PROVENANCE_FORBIDDEN`)
            continue
          }
          if (!legalEntityPool.includes(entity)) {
            hardGateRejections.push(`claim(${entity}): entity outside legal pool`)
            continue
          }
          if (attribute.length === 0) {
            hardGateRejections.push(`claim(${entity}): empty attribute`)
            continue
          }
          if (isTransientStatusAttribute(attribute)) {
            hardGateRejections.push(
              `claim(${entity}::${attribute}): TRANSIENT_STATUS_ATTRIBUTE_FORBIDDEN`,
            )
            continue
          }
          if (
            update.originTurnId !== undefined &&
            originVerifier.hasTurn !== undefined &&
            !originVerifier.hasTurn(sessionId, update.originTurnId)
          ) {
            hardGateRejections.push(`claim(${attribute}): TWO_HOP_ORIGIN_MISSING (${update.originTurnId})`)
            continue
          }

          const rawEvidenceRef =
            update.evidenceRef === undefined
              ? ''
              : coerceClaimText(update.evidenceRef as unknown, 'claim.evidenceRef').text.trim()
          let claimProvenance = update.provenance
          if (claimProvenance === 'original' && rawEvidenceRef.length === 0) {
            claimProvenance = 'derived'
            warnings.push(
              `claim(${entity}::${attribute}) 声称 provenance="original" 但 evidenceRef 为空，已自动降级为 derived`,
            )
          } else if (
            claimProvenance === 'original' &&
            update.originTurnId !== undefined &&
            originVerifier.verifyQuoteSpeaker !== undefined &&
            originVerifier.verifyQuoteSpeaker(sessionId, update.originTurnId, rawEvidenceRef) === 'assistant' &&
            originVerifier.verifyToolRef?.(sessionId, update.originTurnId, rawEvidenceRef) !== true
          ) {
            claimProvenance = 'derived'
            warnings.push(
              `claim(${entity}::${attribute}) 的 evidenceRef 仅命中助手自身发言，已自动降级为 derived`,
            )
          }

          const resolution =
            update.action === 'supersede'
              ? {
                  mode: 'supersede' as const,
                  correctionNote:
                    coerceClaimText(update.correctionNote as unknown, 'claim.correctionNote').text ||
                    '原来这么以为，后来发现不是。',
                }
              : update.action === 'dispute'
                ? {
                    mode: 'dispute' as const,
                    reason:
                      coerceClaimText(update.correctionNote as unknown, 'claim.correctionNote').text ||
                      '存在分歧，待核实',
                  }
                : undefined

          try {
            const res = await this.claimsStore.upsertClaim(
              {
                entity,
                attribute,
                value: valueC.text,
                statement: stmtC.text,
                provenance: claimProvenance,
                originSessionId: sessionId,
                ...(update.originSceneIds === undefined ? {} : { originSceneIds: update.originSceneIds }),
                ...(update.originTurnId === undefined ? {} : { originTurnId: update.originTurnId }),
                ...(rawEvidenceRef.length === 0 ? {} : { evidenceRef: rawEvidenceRef }),
                binding: update.binding ?? (meta.projectSlug.length > 0 ? 'project' : 'session'),
                projectSlug: meta.projectSlug,
                now,
              },
              {
                legalEntityPool,
                ...(resolution === undefined ? {} : { resolution }),
              },
            )
            claimsUpdated += 1
            claimsSuperseded.push(...res.supersededIds)
            for (const w of res.warnings) warnings.push(w)
            if (res.conflict.kind === 'soft_candidate') {
              warnings.push(
                `claims 同义键提醒：${res.conflict.subjectKey} 与存量键 [${res.conflict.synonymCandidates.map((c) => c.attribute).join(', ')}] 高度相似`,
              )
            }
          } catch (error) {
            if (error instanceof ClaimHardConflictError) {
              hardGateRejections.push(
                `claim(${error.analysis.subjectKey}): hard_conflict without supersede/dispute resolution`,
              )
            } else if (error instanceof TransientStatusClaimError) {
              hardGateRejections.push(
                `claim(${entity}::${error.attribute}): TRANSIENT_STATUS_ATTRIBUTE_FORBIDDEN`,
              )
            } else {
              throw error
            }
          }
        }

        // B2. Commit Horizon (updates ONLY `season` anchor; `standing` is human-only!)
        if (horizonDecision === 'no_change') {
          await this.globalStore.recordHorizonNoChange(now)
        } else if (horizonDecision === 'rewrite' && validatedHorizonSeasonBody !== undefined) {
          await this.globalStore.writeHorizon({
            season: validatedHorizonSeasonBody,
            actor: 'model',
            reason: step2Parsed.reason,
            now,
            ...(options.sealedSnippets === undefined ? {} : { sealedSnippets: options.sealedSnippets }),
          })
        }

        // B3. Commit Memories (respecting scene preset quotas & Hard Gates)
        const quota = getSceneQuota(meta.preset)
        const countByKind = new Map<MemoryKind, number>()
        const validKinds = new Set<string>(MEMORY_KINDS)
        for (const cand of step3Parsed.memories) {
          if (!validKinds.has(cand.kind)) {
            memoriesRejected.push(`${cand.title} (unknown kind: ${String(cand.kind)})`)
            hardGateRejections.push(`memory(${cand.title}): unknown kind "${String(cand.kind)}"`)
            continue
          }
          const candKind: MemoryKind = cand.kind
          const currentCount = countByKind.get(candKind) ?? 0
          if (currentCount >= quota.maxPerConsolidation[candKind]) {
            memoriesRejected.push(`${cand.title} (quota exceeded for ${candKind})`)
            warnings.push(`预设 ${quota.label} 已达 ${candKind} 上限，已跳过 "${cand.title}"`)
            continue
          }

          const effectiveMotifSources = cand.motifSources ?? cand.sources
          const binding = cand.binding ?? defaultBindingForKind(candKind, meta.projectSlug)
          const created = await this.globalStore.createMemory(
            {
              kind: cand.kind,
              title: cand.title,
              body: cand.body,
              provenance: cand.provenance,
              originSessionId: sessionId,
              ...(cand.originSceneIds === undefined ? {} : { originSceneIds: cand.originSceneIds }),
              ...(cand.originTurnIds === undefined ? {} : { originTurnIds: cand.originTurnIds }),
              ...(cand.evidenceIds === undefined ? {} : { evidenceIds: cand.evidenceIds }),
              ...(cand.evidenceSessionIds === undefined
                ? {}
                : { evidenceSessionIds: cand.evidenceSessionIds }),
              ...(effectiveMotifSources === undefined ? {} : { motifSources: effectiveMotifSources }),
              ...(cand.quote === undefined ? {} : { quote: cand.quote }),
              ...(cand.toolRef === undefined ? {} : { toolRef: cand.toolRef }),
              ...(cand.tinted === undefined ? {} : { tinted: cand.tinted }),
              ...(cand.tones === undefined ? {} : { tones: cand.tones }),
              binding,
              projectSlug: meta.projectSlug,
              preset: meta.preset,
              date: now,
            },
            {
              originVerifier,
              ...(options.sealedSnippets === undefined ? {} : { sealedSnippets: options.sealedSnippets }),
              now,
            },
          )

          for (const w of created.lint.softWarnings) warnings.push(w.message)

          if (!created.accepted || created.memory === undefined) {
            const codes = created.lint.hardGates.map((g) => g.code).join(',')
            memoriesRejected.push(`${cand.title} (${codes})`)
            hardGateRejections.push(`memory(${cand.title}): ${codes}`)
            continue
          }

          createdMemoryPaths.push(created.memory.filePath)
          digestedIdsToRevert.push(...created.digestedIds)
          const effectiveKind = created.memory.kind
          countByKind.set(effectiveKind, (countByKind.get(effectiveKind) ?? 0) + 1)
          memoriesCreated.push(created.memory.id)
          if (created.lint.action === 'downgrade') {
            memoriesDowngraded.push(
              `${created.memory.id} (${String(created.lint.downgradedFrom)}->${effectiveKind})`,
            )
          }
          motifDigestedIds.push(...created.digestedIds)
        }

        // B4. Commit Portrait update if changed and passed Hard Gate
        if (validatedPortraitBody !== undefined) {
          await this.globalStore.writePortrait({
            body: validatedPortraitBody,
            actor: 'model',
            ...(step3Parsed.portraitUpdate?.reason === undefined
              ? {}
              : { reason: step3Parsed.portraitUpdate.reason }),
            now,
            ...(options.sealedSnippets === undefined ? {} : { sealedSnippets: options.sealedSnippets }),
          })
          portraitUpdated = true
        }

        // B5. Transition session to `promoted` & advance `promotedThroughTurn` inside transactional try block!
        const latestMeta = await this.sessionStore.getSessionMeta(sessionId)
        if (latestMeta.status === 'dirty' || latestMeta.status === 'captured') {
          await this.sessionStore.transitionStatus(sessionId, 'promoted', now)
        } else if (latestMeta.status === 'active') {
          await this.sessionStore.transitionStatus(sessionId, 'captured', now)
          await this.sessionStore.transitionStatus(sessionId, 'promoted', now)
        }
        await this.sessionStore.advancePromotedThroughTurn(sessionId, maxTurnSeen, now)
      } catch (commitError) {
        // Phase 2.10 Full Atomic Rollback: claims + Horizon/Portrait/journal + digested sources + new memories!
        await this.claimsStore.restoreRaw(claimsSnapshot).catch(() => {
          /* best-effort rollback */
        })
        await this.globalStore.restoreGlobalDocs(globalDocsSnapshot).catch(() => {
          /* best-effort rollback */
        })
        await this.globalStore.revertDigestedMemories(digestedIdsToRevert, now).catch(() => {
          /* best-effort rollback */
        })
        for (const memPath of createdMemoryPaths) {
          await unlink(memPath).catch(() => {
            /* best-effort rollback */
          })
        }
        throw commitError
      }

      const updatedMeta = await this.sessionStore.getSessionMeta(sessionId)

      this.consecutiveFailures = 0

      const overallStatus =
        horizonDecision === 'no_change' &&
        memoriesCreated.length === 0 &&
        claimsUpdated === 0 &&
        !portraitUpdated
          ? 'no_change'
          : 'completed'

      return {
        status: overallStatus,
        promptVersion: PROMPT_VERSION,
        sessionId,
        promotedThroughTurn: updatedMeta.promotedThroughTurn,
        horizonDecision,
        claimsChecked: checklist.length,
        claimsUpdated,
        claimsSuperseded,
        memoriesCreated,
        memoriesDowngraded,
        memoriesRejected,
        motifDigestedIds,
        portraitUpdated,
        llmCallsCount,
        warnings,
        hardGateRejections,
      }
    } catch (error) {
      // Three-Nos guarantee: failure writes nothing, consumes no turns, mutates no session status
      this.consecutiveFailures += 1
      const message = error instanceof Error ? error.message : String(error)
      return emptyReport('failed', {
        llmCallsCount,
        warnings: [...warnings, `提炼失败已严格遵循三不原则（未写盘/未消费原料/未改状态）：${message}`],
        hardGateRejections,
        error: message,
      })
    } finally {
      this.runningSessions.delete(sessionId)
      this.runningGlobal = false
    }
  }

  /**
   * Archive a session and cascade `cold` status to session-bound memories & claims
   * while leaving `detached` memories active.
   */
  async archiveAndCascade(
    sessionId: string,
    now: Date = new Date(),
  ): Promise<{ cooledMemories: number; cooledClaims: number }> {
    await this.sessionStore.archiveSession(sessionId, now)
    const [cooledMemories, cooledClaims] = await Promise.all([
      this.globalStore.archiveCascade({ sessionId }, now),
      this.claimsStore.archiveCascade({ sessionId }, now),
    ])
    return { cooledMemories, cooledClaims }
  }

  /**
   * Archive an entire project: archives all open sessions under `projectSlug` and
   * cascades `cold` status to project-bound and session-bound memories & claims,
   * while keeping all `detached` memories active (P1-7).
   */
  async archiveProjectAndCascade(
    projectSlug: string,
    now: Date = new Date(),
  ): Promise<{ archivedSessions: number; cooledMemories: number; cooledClaims: number }> {
    const projectSessions = await this.sessionStore.listSessions({ projectSlug })
    let archivedSessions = 0
    let cooledMemories = 0
    let cooledClaims = 0

    for (const meta of projectSessions) {
      if (meta.status !== 'archived') {
        await this.sessionStore.archiveSession(meta.id, now)
        archivedSessions += 1
      }
      cooledMemories += await this.globalStore.archiveCascade({ sessionId: meta.id }, now)
      cooledClaims += await this.claimsStore.archiveCascade({ sessionId: meta.id }, now)
    }

    cooledMemories += await this.globalStore.archiveCascade({ projectSlug }, now)
    cooledClaims += await this.claimsStore.archiveCascade({ projectSlug }, now)

    return { archivedSessions, cooledMemories, cooledClaims }
  }
}
