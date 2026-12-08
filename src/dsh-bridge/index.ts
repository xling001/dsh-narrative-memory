/**
 * M7 DSH Bridge — Cordis Plugin Entry (`apply(ctx, config)`).
 *
 * Strictly zero static `@deepseek-ai/*` imports; all host capabilities are
 * dynamically probed via `ctx.get(...)` / `ctx.inject([...], ...)` with
 * graceful degradation.
 *
 * Phase 2.6:
 *  - Registers DSH-compliant tools WITH required `output: { schema, render }`.
 *  - Unwraps `exec.agent.session` & `context.agent.session` cleanly.
 *  - Queries formal DSH host services (`workingDirectory`, `agentPresets`, `sessionTitle`),
 *    honestly degrading unresolved values to `'unknown'` + warning.
 *  - Strips harness runtime blocks before accumulating raw turns and upgrades
 *    fallback titles from the first purified human utterance.
 *  - Feeds curated `pinned` atmosphere anchors (<=3 items, <=300 tokens) into
 *    byte-stable standing opening snapshots.
 */

import { Consolidator } from '../consolidator/consolidator.js'
import { ClaimsStore } from '../global-store/claims-store.js'
import { GlobalStore } from '../global-store/global-store.js'
import { createStandingSnapshotManager } from '../injector/index.js'
import type { PinnedAnchorInput, StandingSnapshotManager } from '../injector/index.js'
import type { ScenePreset } from '../linguistics/types.js'
import { createVaultPaths, resolveNarrativeVaultRoot } from '../paths.js'
import type { VaultPaths } from '../paths.js'
import { ProjectClimateStore } from '../session-store/climate-store.js'
import {
  isSyntheticHarnessMessage,
  SessionStore,
  stripHarnessRuntimeBlocks,
} from '../session-store/session-store.js'
import type { LiveTurnCandidate, SessionMeta } from '../session-store/types.js'
import {
  buildFallbackSessionTitle,
  extractHostSessionFacts,
  HostSessionMap,
  isCanonicalNsSessionId,
  queryHostServicesMetadata,
  unwrapHostSessionObject,
} from './host-session-map.js'
import { createDshHostLlmAdapter } from './llm-adapter.js'
import type { CordisLike, DshHostLlmAdapter } from './llm-adapter.js'
import {
  ContextPressureGuard,
  DEFAULT_IDLE_CONSOLIDATION_MS,
  IDLE_MIN_UNPROMOTED_SCENES,
  IDLE_MIN_UNPROMOTED_TURNS,
} from './pressure-flush.js'
import type { TokenMeterLike } from './pressure-flush.js'
import { redactSecrets } from './redact.js'
import { createNarrativeToolHandlers, NARRATIVE_TOOL_SPECS } from './tools.js'
import type { NarrativeToolHandlers, PageUpdateChapterArg } from './tools.js'

export const name = 'narrative-memory'
export const inject: string[] = []
export const provide: string[] = []
export const STANDING_SECTION_NAME = 'narrative-memory:v2-snapshot'
export const STANDING_SECTION_ORDER = 9500

export interface DshBridgeConfig {
  readonly vaultPath?: string
  readonly enablePromptSection?: boolean
  readonly enableTools?: boolean
  readonly enableTurnCapture?: boolean
  readonly userReferenceLabel?: string
  /** Optional turn-rhythm interval override (default: 12 unpromoted turns). */
  readonly turnRhythmInterval?: number
  /** Optional idle consolidation delay in ms (default: 15 minutes; set 0 to disable). */
  readonly idleConsolidationMs?: number
}

export interface DshBridgeCapabilities {
  systemPrompt: boolean
  tools: boolean
  sessionEvents: boolean
  tokenMeter: boolean
  llmAvailable: boolean
}

export interface DshBridgeRuntime {
  readonly paths: VaultPaths
  readonly sessionStore: SessionStore
  readonly climateStore: ProjectClimateStore
  readonly globalStore: GlobalStore
  readonly claimsStore: ClaimsStore
  readonly consolidator: Consolidator
  readonly snapshotManager: StandingSnapshotManager
  readonly pressureGuard: ContextPressureGuard
  readonly toolHandlers: NarrativeToolHandlers
  readonly llmAdapter: DshHostLlmAdapter
  readonly hostSessionMap: HostSessionMap
  readonly capabilities: DshBridgeCapabilities
  /** Resolve or auto-create canonical `ns-...` session for any host UUID or session object. */
  ensureMappedSession(
    hostSessionOrId: unknown,
    options?: { firstUserText?: string },
  ): Promise<string>
  /** Synchronous read of cached standing snapshot (accepts host UUID or canonical `ns-...` ID). */
  getStandingSectionText(sessionIdOrHostId: string): string
  /** Async warm-up of standing snapshot for a session (called on session start / post-compaction). */
  warmStandingSnapshot(input: {
    sessionId: string
    projectSlug?: string
    preset?: ScenePreset
    staleNotice?: string
  }): Promise<string>
}

interface TurnAcc {
  userParts: string[]
  assistantParts: string[]
  actions: string[]
  synthetic: boolean
  turn: number
}

function hasFakeDefaultProject(slug: string): boolean {
  return slug === 'default-project'
}

function hasFakeDefaultTitle(title: string): boolean {
  return title.startsWith('DSH 会话 session-')
}

function needsMetadataBackfill(meta: SessionMeta): boolean {
  return hasFakeDefaultProject(meta.projectSlug) || hasFakeDefaultTitle(meta.title)
}

/** Format any thrown error (including non-Error plain objects) into readable log detail (P0-1). */
export function formatErrorDetail(error: unknown): string {
  if (error instanceof Error) {
    return error.stack ?? error.message
  }
  if (error !== null && typeof error === 'object') {
    try {
      const ownKeys = Object.getOwnPropertyNames(error)
      const bag: Record<string, unknown> = {}
      for (const k of ownKeys) {
        bag[k] = (error as Record<string, unknown>)[k]
      }
      const serialized = JSON.stringify(bag)
      if (serialized !== '{}') return serialized
    } catch {
      /* fallback below */
    }
  }
  return String(error)
}

function readField(obj: unknown, key: string): unknown {
  if (obj === null || typeof obj !== 'object') return undefined
  return (obj as Record<string, unknown>)[key]
}

function readStr(obj: unknown, key: string): string | undefined {
  const val = readField(obj, key)
  return typeof val === 'string' && val.length > 0 ? val : undefined
}

function readNum(obj: unknown, key: string): number | undefined {
  const val = readField(obj, key)
  return typeof val === 'number' && Number.isFinite(val) ? val : undefined
}

function extractPlainMessageText(data: unknown): string {
  if (typeof data === 'string') return data.trim()
  if (data === null || typeof data !== 'object') return ''
  const rec = data as Record<string, unknown>
  if (typeof rec['text'] === 'string') return rec['text'].trim()
  const content = rec['content'] ?? readField(rec['message'], 'content')
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const item of content) {
    if (typeof item === 'string') parts.push(item)
    else if (item !== null && typeof item === 'object') {
      const b = item as Record<string, unknown>
      if (b['type'] === 'text' && typeof b['text'] === 'string') parts.push(b['text'])
    }
  }
  return parts.join('\n').trim()
}

function parseChapterArg(raw: unknown): PageUpdateChapterArg | undefined {
  if (raw === null || typeof raw !== 'object') return undefined
  const rec = raw as Record<string, unknown>
  const fromTurn = readNum(rec, 'fromTurn')
  const toTurn = readNum(rec, 'toTurn')
  const title = readStr(rec, 'title')
  const pivot = readStr(rec, 'pivot')
  if (fromTurn === undefined || toTurn === undefined || title === undefined || pivot === undefined) {
    return undefined
  }
  const claimIds = Array.isArray(rec['claimIds'])
    ? rec['claimIds'].map((x) => String(x)).filter((x) => x.length > 0)
    : undefined
  return {
    fromTurn,
    toTurn,
    title,
    pivot,
    ...(claimIds === undefined ? {} : { claimIds }),
  }
}

/**
 * Cordis host entry point `apply(ctx, config)`.
 * Returns the runtime handle for diagnostics and testability.
 */
export function apply(ctx: CordisLike, rawConfig?: DshBridgeConfig): DshBridgeRuntime {
  const config: DshBridgeConfig = rawConfig ?? {}
  const vaultRoot = resolveNarrativeVaultRoot(config.vaultPath ?? process.cwd())
  const paths = createVaultPaths(vaultRoot)

  const sessionStore = new SessionStore(paths)
  const climateStore = new ProjectClimateStore(paths)
  const globalStore = new GlobalStore(paths)
  const claimsStore = new ClaimsStore(paths)
  const llmAdapter = createDshHostLlmAdapter(ctx)
  const consolidator = new Consolidator({
    sessionStore,
    globalStore,
    claimsStore,
    llm: llmAdapter,
  })
  const snapshotManager = createStandingSnapshotManager()
  const pressureGuard = new ContextPressureGuard({
    ...(config.turnRhythmInterval === undefined
      ? {}
      : { turnRhythmInterval: config.turnRhythmInterval }),
  })
  const hostSessionMap = new HostSessionMap(paths)
  const idleConsolidationMs = config.idleConsolidationMs ?? DEFAULT_IDLE_CONSOLIDATION_MS

  const capabilities: DshBridgeCapabilities = {
    systemPrompt: false,
    tools: false,
    sessionEvents: false,
    tokenMeter: ctx.get('tokenMeter') !== undefined,
    llmAvailable: false,
  }

  // Cached synchronous text map keyed by canonical `ns-...` session ID
  const syncSnapshotTexts = new Map<string, string>()
  const pendingMappings = new Map<string, Promise<string>>()
  const eventChains = new Map<string, Promise<void>>()
  const fallbackTitleSessionIds = new Set<string>()
  // Shared live turn accumulators (also inspected by mid-turn `narrative_capture` for P0-1)
  const accMap = new Map<string, TurnAcc>()
  // Per-session idle consolidation timers (P0-2)
  const idleTimers = new Map<string, ReturnType<typeof setTimeout>>()

  const clearIdleTimer = (nsId: string): void => {
    const existing = idleTimers.get(nsId)
    if (existing !== undefined) {
      clearTimeout(existing)
      idleTimers.delete(nsId)
    }
  }

  const clearAllIdleTimers = (): void => {
    for (const timer of idleTimers.values()) {
      clearTimeout(timer)
    }
    idleTimers.clear()
  }

  try {
    ctx.effect(() => () => clearAllIdleTimers(), 'dsh-narrative-memory: idle consolidation timers')
  } catch {
    /* optional cleanup effect */
  }

  const enqueueSessionWork = (key: string, work: () => Promise<void>): void => {
    const prev = eventChains.get(key) ?? Promise.resolve()
    const next = prev
      .then(work)
      .catch((error: unknown) => {
        ctx.logger?.warn(
          'dsh-narrative-memory: session work failed for %s: %s',
          key,
          formatErrorDetail(error),
        )
      })
      .finally(() => {
        if (eventChains.get(key) === next) eventChains.delete(key)
      })
    eventChains.set(key, next)
  }

  const warmStandingSnapshot = async (input: {
    sessionId: string
    projectSlug?: string
    preset?: ScenePreset
    staleNotice?: string
  }): Promise<string> => {
    const resolvedId = hostSessionMap.getNsIdSync(input.sessionId) ?? input.sessionId
    const validProject =
      input.projectSlug !== undefined && input.projectSlug !== 'unknown'
        ? input.projectSlug
        : undefined
    const [horizon, portrait, climate, page, pinnedRecords, narrativeStyle] = await Promise.all([
      globalStore.readHorizon(),
      globalStore.readPortrait(),
      validProject !== undefined
        ? climateStore.readClimateOrNull(validProject)
        : Promise.resolve(null),
      isCanonicalNsSessionId(resolvedId)
        ? sessionStore.readPage(resolvedId).catch(() => null)
        : Promise.resolve(null),
      globalStore.listPinnedMemories(3),
      globalStore.readNarrativeStyle(),
    ])

    const pinned: PinnedAnchorInput[] = pinnedRecords.map((m) => ({
      id: m.id,
      title: m.title,
      body: m.body,
      kind: m.kind,
    }))

    const effectiveUserLabel = config.userReferenceLabel ?? narrativeStyle.userReferenceLabel

    const snap = snapshotManager.getSnapshot(resolvedId, {
      writingFloor: narrativeStyle.writingFloor,
      ...(pinned.length === 0 ? {} : { pinned }),
      ...(horizon?.body === undefined ? {} : { horizon: horizon.body }),
      ...(portrait?.body === undefined ? {} : { portrait: portrait.body }),
      ...(climate === null ? {} : { climate: climate.sections }),
      userReferenceLabel: effectiveUserLabel,
      ...(page === null ? {} : { sessionPage: page.sections }),
      ...(input.staleNotice === undefined ? {} : { sessionPageStaleNotice: input.staleNotice }),
      ...(input.preset === undefined ? {} : { preset: input.preset }),
      now: new Date(),
    })
    syncSnapshotTexts.set(resolvedId, snap.text)
    return snap.text
  }

  const logConsolidationOutcome = (
    nsId: string,
    report: Awaited<ReturnType<Consolidator['consolidateSession']>>,
  ): void => {
    const summary = `status=${report.status} throughTurn=${String(report.promotedThroughTurn)} horizon=${report.horizonDecision} claims=${String(report.claimsUpdated)} memories=${String(report.memoriesCreated.length)} warnings=${String(report.warnings.length)} hardGates=${String(report.hardGateRejections.length)}`
    if (report.status === 'failed' || report.hardGateRejections.length > 0) {
      ctx.logger?.warn('dsh-narrative-memory: consolidation %s (%s)', nsId, summary)
    } else {
      ctx.logger?.info('dsh-narrative-memory: consolidation %s (%s)', nsId, summary)
    }
  }

  const runConsolidationAndRefresh = async (
    nsId: string,
    currentTurn: number,
    refreshStandingSnapshot = true,
  ): Promise<void> => {
    const meta = await sessionStore.getSessionMeta(nsId)
    const report = await consolidator.consolidateSession(nsId)
    logConsolidationOutcome(nsId, report)
    if (report.status === 'completed' || report.status === 'no_change') {
      const flushedTurn = Math.max(currentTurn, report.promotedThroughTurn, meta.turnCount)
      pressureGuard.noteFlushed(nsId, flushedTurn)
      await sessionStore.advanceLastFlushedTurn(nsId, flushedTurn)
      if (refreshStandingSnapshot && report.status === 'completed') {
        snapshotManager.invalidate(nsId, 'post_consolidation')
        await warmStandingSnapshot({
          sessionId: nsId,
          projectSlug: meta.projectSlug,
          preset: meta.preset,
        })
      }
    }
  }

  const scheduleIdleConsolidation = (hostSessionId: string, nsId: string): void => {
    if (idleConsolidationMs <= 0) return
    clearIdleTimer(nsId)
    const timer = setTimeout(() => {
      idleTimers.delete(nsId)
      enqueueSessionWork(hostSessionId, async () => {
        if (!(await sessionStore.hasSession(nsId))) return
        const meta = await sessionStore.getSessionMeta(nsId)
        if (meta.mode !== 'standard') return
        // Phase 2.8 P0-1: Fork-safe count of authentic unpromoted local turns
        const [localTurns, scenes] = await Promise.all([
          sessionStore.listTurns(nsId),
          sessionStore.listScenes(nsId),
        ])
        const unpromotedTurns = localTurns.filter((t) => t.turn > meta.promotedThroughTurn).length
        const unpromotedScenes = scenes.filter((s) => s.turn > meta.promotedThroughTurn).length
        const latestTurn = localTurns[localTurns.length - 1]?.turn ?? meta.turnCount
        if (
          unpromotedTurns >= IDLE_MIN_UNPROMOTED_TURNS ||
          unpromotedScenes >= IDLE_MIN_UNPROMOTED_SCENES
        ) {
          await runConsolidationAndRefresh(nsId, latestTurn)
        }
      })
    }, idleConsolidationMs)
    if (typeof timer.unref === 'function') timer.unref()
    idleTimers.set(nsId, timer)
  }

  const toolHandlers = createNarrativeToolHandlers({
    sessionStore,
    globalStore,
    claimsStore,
    consolidator,
    // Phase 2.10: Strict KV Cache preservation — mid-session `narrative_page_update`
    // stays in conversation tool history and NEVER invalidates `systemPrompt.section`!
    onPostConsolidate: async (nsId, promotedThroughTurn) => {
      if (!isCanonicalNsSessionId(nsId) || !(await sessionStore.hasSession(nsId))) return
      const meta = await sessionStore.getSessionMeta(nsId)
      const flushedTurn = Math.max(promotedThroughTurn, meta.turnCount)
      pressureGuard.noteFlushed(nsId, flushedTurn)
      await sessionStore.advanceLastFlushedTurn(nsId, flushedTurn)
      snapshotManager.invalidate(nsId, 'post_consolidation')
      await warmStandingSnapshot({
        sessionId: nsId,
        projectSlug: meta.projectSlug,
        preset: meta.preset,
      })
    },
  })

  /**
   * P1-1 & Phase 2.8 P0-5: Repair fake default metadata (`default-project`,
   * `DSH 会话 session-`) AND backfill `pageUpdatedAtTurn` on existing sessions
   * that already have non-empty `*-page.md` content while `pageUpdatedAtTurn === 0`.
   */
  const maybeBackfillExistingSession = async (
    nsId: string,
    facts?: ReturnType<typeof extractHostSessionFacts>,
  ): Promise<SessionMeta> => {
    const meta = await sessionStore.getSessionMeta(nsId)
    pressureGuard.hydrateLastFlushedTurn(nsId, meta.lastFlushedTurn)

    const shouldRepairFakeDefaults = needsMetadataBackfill(meta)
    const canUpgradeUnknown =
      facts !== undefined &&
      facts !== null &&
      ((meta.projectSlug === 'unknown' && facts.projectSlugResolved) ||
        (meta.preset === 'unknown' && facts.presetResolved))
    const needsPageTurnCheck = meta.pageUpdatedAtTurn === 0

    if (!shouldRepairFakeDefaults && !canUpgradeUnknown && !needsPageTurnCheck) return meta

    const patch: {
      projectSlug?: string
      preset?: ScenePreset
      title?: string
      pageUpdatedAtTurn?: number
    } = {}

    if (hasFakeDefaultProject(meta.projectSlug)) {
      patch.projectSlug =
        facts !== undefined && facts !== null && facts.projectSlugResolved
          ? facts.projectSlug
          : 'unknown'
    } else if (
      meta.projectSlug === 'unknown' &&
      facts !== undefined &&
      facts !== null &&
      facts.projectSlugResolved
    ) {
      patch.projectSlug = facts.projectSlug
    }

    if (facts !== undefined && facts !== null && facts.presetResolved) {
      patch.preset = facts.preset
    } else if (hasFakeDefaultProject(meta.projectSlug) && meta.preset === 'general') {
      patch.preset = 'unknown'
    }

    let cachedRealTurns: Awaited<ReturnType<typeof sessionStore.listTurns>> | undefined
    const loadRealTurns = async () => {
      if (cachedRealTurns === undefined) {
        cachedRealTurns = await sessionStore.listTurns(nsId)
      }
      return cachedRealTurns
    }

    if (hasFakeDefaultTitle(meta.title)) {
      if (facts !== undefined && facts !== null && !facts.titleIsFallback) {
        patch.title = facts.title
      } else {
        const realTurns = await loadRealTurns()
        const firstUtterance = realTurns.find((t) => t.userText.trim().length > 0)?.userText
        const derived = buildFallbackSessionTitle({
          ...(firstUtterance === undefined ? {} : { firstUserText: firstUtterance }),
          sequenceNumber: Math.max(1, hostSessionMap.getMappedCountSync()),
        })
        patch.title = derived.title
      }
    }

    // P0-5: Backfill pageUpdatedAtTurn when *-page.md already has content but meta says 0
    if (needsPageTurnCheck) {
      const page = await sessionStore.readPage(nsId).catch(() => null)
      const hasPageContent =
        page !== null &&
        (page.sections.now.trim().length > 0 ||
          page.sections.facts.trim().length > 0 ||
          page.sections.open.trim().length > 0)
      if (hasPageContent) {
        const realTurns = await loadRealTurns()
        const earliestEffectiveTurn = realTurns[0]?.turn ?? (meta.turnCount > 0 ? 1 : 0)
        if (earliestEffectiveTurn > 0) {
          patch.pageUpdatedAtTurn = earliestEffectiveTurn
        }
      }
    }

    if (Object.keys(patch).length === 0) return meta
    const res = await sessionStore.backfillSessionMetadata(nsId, patch)
    if (res.updated) {
      snapshotManager.invalidate(nsId, 'post_consolidation')
    }
    return res.meta
  }

  // Eagerly load existing host-session-map in background (zero full-vault startup scan!)
  void hostSessionMap.load().catch(() => {
    /* optional warm load */
  })

  /**
   * P0-1 & P0-2: Map any DSH host session UUID (or nested `exec.agent.session`) to a
   * canonical `ns-YYYYMMDD-shortId` session, querying formal DSH services (`workingDirectory`,
   * `agentPresets`, `sessionTitle`) and honestly falling back to `'unknown'` + warning if missing.
   */
  const ensureMappedSession = async (
    hostSessionOrId: unknown,
    options?: { firstUserText?: string },
  ): Promise<string> => {
    const unwrapped = unwrapHostSessionObject(hostSessionOrId)
    const serviceMeta = await queryHostServicesMetadata(ctx, unwrapped)
    await hostSessionMap.load()
    const facts = extractHostSessionFacts(hostSessionOrId, {
      serviceMeta,
      sequenceNumber: hostSessionMap.getMappedCountSync() + 1,
      ...(options?.firstUserText === undefined ? {} : { firstUserText: options.firstUserText }),
    })
    if (facts === null) {
      throw new Error('Cannot resolve host session ID from empty/invalid hostSession')
    }
    const { hostSessionId, projectSlug, preset, title } = facts

    // Direct canonical `ns-...` ID that already exists on disk
    if (isCanonicalNsSessionId(hostSessionId) && (await sessionStore.hasSession(hostSessionId))) {
      const meta = await maybeBackfillExistingSession(hostSessionId, facts)
      if (!syncSnapshotTexts.has(hostSessionId)) {
        await warmStandingSnapshot({
          sessionId: hostSessionId,
          projectSlug: meta.projectSlug,
          preset: meta.preset,
        })
      }
      return hostSessionId
    }

    const inflight = pendingMappings.get(hostSessionId)
    if (inflight !== undefined) return inflight

    const task = (async (): Promise<string> => {
      const mapped = hostSessionMap.getNsIdSync(hostSessionId)
      if (mapped !== undefined && (await sessionStore.hasSession(mapped))) {
        const meta = await maybeBackfillExistingSession(mapped, facts)
        if (!syncSnapshotTexts.has(mapped)) {
          await warmStandingSnapshot({
            sessionId: mapped,
            projectSlug: meta.projectSlug,
            preset: meta.preset,
          })
        }
        return mapped
      }

      if (!facts.projectSlugResolved) {
        ctx.logger?.warn(
          'dsh-narrative-memory: unable to resolve project cwd for host session %s; recording projectSlug="unknown"',
          hostSessionId,
        )
      }
      if (!facts.presetResolved) {
        ctx.logger?.warn(
          'dsh-narrative-memory: unable to resolve agent preset for host session %s; recording preset="unknown"',
          hostSessionId,
        )
      }

      const created = await sessionStore.createSession({
        title,
        projectSlug,
        preset,
      })
      if (facts.titleIsFallback) {
        fallbackTitleSessionIds.add(created.id)
      }
      await hostSessionMap.setMapping(hostSessionId, created.id)
      await warmStandingSnapshot({
        sessionId: created.id,
        projectSlug: created.projectSlug,
        preset: created.preset,
      })
      return created.id
    })().finally(() => {
      pendingMappings.delete(hostSessionId)
    })

    pendingMappings.set(hostSessionId, task)
    return task
  }

  const getStandingSectionText = (sessionIdOrHostId: string): string => {
    const nsId = hostSessionMap.getNsIdSync(sessionIdOrHostId) ?? sessionIdOrHostId
    return syncSnapshotTexts.get(nsId) ?? ''
  }

  // Eagerly load existing host-session-map in background (zero full-vault startup scan)
  void hostSessionMap.load().catch(() => {
    /* optional warm load */
  })

  // 1. Register byte-stable standing system prompt snapshot
  if (config.enablePromptSection !== false) {
    ctx.inject(['systemPrompt'], (scoped) => {
      const sp = scoped.get('systemPrompt') as { section?: (spec: unknown) => unknown } | undefined
      if (sp === undefined || typeof sp.section !== 'function') return
      try {
        scoped.effect(
          () =>
            sp.section?.({
              name: STANDING_SECTION_NAME,
              order: STANDING_SECTION_ORDER,
              interpolate: false,
              text: (context?: unknown): string => {
                try {
                  const facts = extractHostSessionFacts(context)
                  if (facts === null) return ''
                  const cached = getStandingSectionText(facts.hostSessionId)
                  if (cached.length === 0) {
                    void ensureMappedSession(context).catch(() => {
                      /* background warm-up on first sight */
                    })
                  }
                  return cached
                } catch {
                  return ''
                }
              },
            }),
          'dsh-narrative-memory: v2 standing snapshot',
        )
        capabilities.systemPrompt = true
      } catch (error) {
        ctx.logger?.warn(
          'dsh-narrative-memory: systemPrompt registration failed: %s',
          formatErrorDetail(error),
        )
      }
    })
  }

  // 2. Register 4 compact DSH-compliant tools (WITH required `output: { schema, render }`)
  if (config.enableTools !== false) {
    ctx.inject(['tools'], (scoped) => {
      const registry = scoped.get('tools') as
        | { register?: (spec: unknown) => unknown }
        | undefined
      if (registry === undefined || typeof registry.register !== 'function') return
      try {
        for (const spec of NARRATIVE_TOOL_SPECS) {
          scoped.effect(
            () =>
              registry.register?.({
                ...spec,
                execute: async (args: Record<string, unknown>, execCtx?: unknown) => {
                  const facts = extractHostSessionFacts(execCtx)
                  const nsSessionId =
                    facts !== null ? await ensureMappedSession(execCtx) : 'default'
                  const meta = isCanonicalNsSessionId(nsSessionId)
                    ? await sessionStore.getSessionMeta(nsSessionId).catch(() => null)
                    : null
                  const unwrappedExec = unwrapHostSessionObject(execCtx)
                  const acc = facts !== null ? accMap.get(facts.hostSessionId) : undefined
                  const hasInFlightTurn =
                    acc !== undefined &&
                    !acc.synthetic &&
                    (acc.userParts.length > 0 || acc.assistantParts.length > 0 || acc.actions.length > 0)
                  const recordedTurnsForTool =
                    hasInFlightTurn && isCanonicalNsSessionId(nsSessionId)
                      ? await sessionStore
                          .listTurns(nsSessionId, { includeTombstones: true, includeSynthetic: true })
                          .catch(() => [])
                      : []
                  const lastRecordedTurnForTool =
                    recordedTurnsForTool[recordedTurnsForTool.length - 1]?.turn ?? 0
                  const baseTurn = Math.max(acc?.turn ?? 0, lastRecordedTurnForTool, meta?.turnCount ?? 0)
                  const inFlightTurn = baseTurn + 1
                  const liveTurn: LiveTurnCandidate | undefined = hasInFlightTurn
                    ? {
                        turn: inFlightTurn,
                        turnId: `turn-${String(inFlightTurn)}`,
                        userText: acc.userParts.join('\n'),
                        assistantText: acc.assistantParts.join('\n\n'),
                        ...(acc.actions.length > 0 ? { actions: [...acc.actions] } : {}),
                        synthetic: false,
                      }
                    : undefined
                  const resolvedTurn =
                    readNum(execCtx, 'turn') ??
                    readNum(unwrappedExec, 'turn') ??
                    (hasInFlightTurn ? inFlightTurn : (meta?.turnCount ?? 0))
                  const resolvedTurnId =
                    readStr(execCtx, 'turnId') ??
                    (hasInFlightTurn ? `turn-${String(resolvedTurn)}` : undefined)

                  const toolCtx = {
                    sessionId: nsSessionId,
                    turn: resolvedTurn,
                    ...(resolvedTurnId === undefined ? {} : { turnId: resolvedTurnId }),
                    ...(liveTurn === undefined ? {} : { liveTurn }),
                    ...(meta !== null
                      ? { projectSlug: meta.projectSlug, preset: meta.preset }
                      : facts !== null
                        ? { projectSlug: facts.projectSlug, preset: facts.preset }
                        : {}),
                  }
                  if (spec.name === 'narrative_capture') {
                    const res = await toolHandlers.narrative_capture(toolCtx, {
                      title: String(args['title'] ?? ''),
                      body: String(args['body'] ?? ''),
                      ...(typeof args['quote'] === 'string' ? { quote: args['quote'] } : {}),
                      ...(typeof args['toolRef'] === 'string' ? { toolRef: args['toolRef'] } : {}),
                      ...(typeof args['tinted'] === 'boolean' ? { tinted: args['tinted'] } : {}),
                    })
                    if (facts !== null && isCanonicalNsSessionId(nsSessionId)) {
                      scheduleIdleConsolidation(facts.hostSessionId, nsSessionId)
                    }
                    return res
                  }
                  if (spec.name === 'narrative_page_update') {
                    const chapter = parseChapterArg(args['chapter'])
                    return toolHandlers.narrative_page_update(toolCtx, {
                      ...(typeof args['now'] === 'string' ? { now: args['now'] } : {}),
                      ...(typeof args['facts'] === 'string' ? { facts: args['facts'] } : {}),
                      ...(typeof args['open'] === 'string' ? { open: args['open'] } : {}),
                      ...(chapter === undefined ? {} : { chapter }),
                    })
                  }
                  if (spec.name === 'narrative_consolidate') {
                    return toolHandlers.narrative_consolidate(toolCtx, {
                      ...(typeof args['force'] === 'boolean' ? { force: args['force'] } : {}),
                    })
                  }
                  return toolHandlers.memory_recall(toolCtx, {
                    query: String(args['query'] ?? ''),
                    ...(typeof args['include_cold'] === 'boolean'
                      ? { include_cold: args['include_cold'] }
                      : {}),
                  })
                },
              }),
            `dsh-narrative-memory: tool ${spec.name}`,
          )
        }
        capabilities.tools = true
      } catch (error) {
        ctx.logger?.warn(
          'dsh-narrative-memory: tool registration failed: %s',
          formatErrorDetail(error),
        )
      }
    })
  }

  // 3. Subscribe to `session/event` (+ optional lifecycle hooks) with host UUID mapping,
  //    synthetic checkpoint isolation, multi-chunk assistant accumulation & consolidation rhythms
  if (config.enableTurnCapture !== false) {
    const handleSessionLifecycleEnd = (hostSession: unknown, isArchived = false): void => {
      const facts = extractHostSessionFacts(hostSession)
      if (facts === null) return
      const { hostSessionId } = facts
      enqueueSessionWork(hostSessionId, async () => {
        const mapped =
          hostSessionMap.getNsIdSync(hostSessionId) ??
          (isCanonicalNsSessionId(hostSessionId) ? hostSessionId : undefined)
        if (mapped === undefined || !(await sessionStore.hasSession(mapped))) return
        clearIdleTimer(mapped)
        const meta = await sessionStore.getSessionMeta(mapped)
        if (meta.mode === 'standard') {
          const [localTurns, scenes] = await Promise.all([
            sessionStore.listTurns(mapped),
            sessionStore.listScenes(mapped),
          ])
          const unpromotedTurns = localTurns.filter((t) => t.turn > meta.promotedThroughTurn).length
          const unpromotedScenes = scenes.filter((s) => s.turn > meta.promotedThroughTurn).length
          const latestTurn = localTurns[localTurns.length - 1]?.turn ?? meta.turnCount
          if (unpromotedTurns > 0 || unpromotedScenes > 0) {
            await runConsolidationAndRefresh(mapped, latestTurn, false)
          }
        }
        if (isArchived && meta.status !== 'archived') {
          await consolidator.archiveAndCascade(mapped)
        }
      })
    }

    try {
      ctx.on(
        'session/event',
        ((hostSession: unknown, event: unknown) => {
          try {
            const type = readStr(event, 'type')
            const facts = extractHostSessionFacts(hostSession)
            if (type === undefined || facts === null) return
            const { hostSessionId } = facts

            if (type === 'session/start') {
              enqueueSessionWork(hostSessionId, async () => {
                await ensureMappedSession(hostSession)
              })
              return
            }

            if (type === 'compaction/start') {
              const acc = accMap.get(hostSessionId)
              enqueueSessionWork(hostSessionId, async () => {
                const nsId = await ensureMappedSession(hostSession)
                const meta = await sessionStore.getSessionMeta(nsId)
                if (meta.mode !== 'standard') return
                const [localTurns, scenes] = await Promise.all([
                  sessionStore.listTurns(nsId),
                  sessionStore.listScenes(nsId),
                ])
                const unpromotedTurns = localTurns.filter(
                  (t) => t.turn > meta.promotedThroughTurn,
                ).length
                const unpromotedScenes = scenes.filter(
                  (s) => s.turn > meta.promotedThroughTurn,
                ).length
                const latestTurn = Math.max(
                  acc?.turn ?? 0,
                  localTurns[localTurns.length - 1]?.turn ?? meta.turnCount,
                )
                if (unpromotedTurns > 0 || unpromotedScenes > 0) {
                  await runConsolidationAndRefresh(nsId, latestTurn)
                }
              })
              return
            }

            if (
              type === 'session/compacted' ||
              type === 'thread/compacted' ||
              type === 'compaction/end'
            ) {
              const acc = accMap.get(hostSessionId)
              enqueueSessionWork(hostSessionId, async () => {
                const nsId = await ensureMappedSession(hostSession)
                const meta = await sessionStore.getSessionMeta(nsId)
                const currentTurn = Math.max(acc?.turn ?? 0, meta.turnCount)
                snapshotManager.invalidate(nsId, 'post_compaction')
                pressureGuard.noteCompacted(nsId, currentTurn)
                await sessionStore.advanceLastFlushedTurn(nsId, currentTurn)
                await warmStandingSnapshot({
                  sessionId: nsId,
                  projectSlug: meta.projectSlug,
                  preset: meta.preset,
                })
              })
              return
            }

            if (type === 'session/disposed' || type === 'session/archived') {
              handleSessionLifecycleEnd(hostSession, type === 'session/archived')
              return
            }

            const ensureAcc = (): TurnAcc => {
              const existing = accMap.get(hostSessionId)
              if (existing !== undefined) return existing
              const fresh: TurnAcc = {
                userParts: [],
                assistantParts: [],
                actions: [],
                synthetic: false,
                turn: 0,
              }
              accMap.set(hostSessionId, fresh)
              return fresh
            }

            if (type === 'user/message') {
              const rawText = extractPlainMessageText(readField(event, 'data'))
              const synthetic = isSyntheticHarnessMessage(rawText)
              const purified = redactSecrets(stripHarnessRuntimeBlocks(rawText))
              const acc = ensureAcc()
              if (synthetic) {
                acc.synthetic = true
                if (purified.length > 0) acc.userParts.push(purified)
                return
              }
              if (purified.length > 0) acc.userParts.push(purified)
              enqueueSessionWork(hostSessionId, async () => {
                const nsId = await ensureMappedSession(
                  hostSession,
                  purified.length > 0 ? { firstUserText: purified } : undefined,
                )
                // Upgrade fallback `第 N 场 · MM-DD` title once the first real human utterance arrives
                if (purified.length > 0 && fallbackTitleSessionIds.has(nsId)) {
                  const derived = buildFallbackSessionTitle({ firstUserText: purified })
                  if (!derived.isFallback) {
                    await sessionStore.updateSessionTitle(nsId, derived.title)
                    fallbackTitleSessionIds.delete(nsId)
                  }
                }
              })
              return
            }
            if (type === 'assistant/message') {
              const rawText = extractPlainMessageText(readField(event, 'data'))
              const purified = redactSecrets(stripHarnessRuntimeBlocks(rawText))
              if (purified.length > 0) {
                const acc = ensureAcc()
                if (!acc.assistantParts.includes(purified)) {
                  acc.assistantParts.push(purified)
                }
              }
              return
            }
            if (type === 'tool/call' || type === 'tool/end') {
              const data = readField(event, 'data')
              const toolName = readStr(data, 'name') ?? readStr(data, 'toolName')
              if (
                toolName !== undefined &&
                !toolName.startsWith('narrative_') &&
                toolName !== 'memory_recall'
              ) {
                const acc = ensureAcc()
                if (!acc.actions.includes(toolName)) acc.actions.push(toolName)
              }
              return
            }
            if (type === 'turn/end') {
              const acc = accMap.get(hostSessionId)
              if (acc === undefined || acc.userParts.length === 0) return
              const eventTurn = readNum(readField(event, 'data'), 'turn')
              const nextTurn = eventTurn ?? acc.turn + 1
              acc.turn = nextTurn
              const userText = acc.userParts.join('\n')
              const assistantText = acc.assistantParts.join('\n\n')
              const actions = [...acc.actions]
              const isSynthetic = acc.synthetic
              acc.userParts = []
              acc.assistantParts = []
              acc.actions = []
              acc.synthetic = false

              const tokenMeter = ctx.get('tokenMeter') as TokenMeterLike | undefined

              enqueueSessionWork(hostSessionId, async () => {
                const nsId = await ensureMappedSession(
                  hostSession,
                  !isSynthetic && userText.length > 0 ? { firstUserText: userText } : undefined,
                )
                const [metaBefore, existingTurnsBefore] = await Promise.all([
                  sessionStore.getSessionMeta(nsId),
                  sessionStore.listTurns(nsId, { includeTombstones: true, includeSynthetic: true }),
                ])
                const lastRecordedTurn = existingTurnsBefore[existingTurnsBefore.length - 1]?.turn ?? 0
                const resolvedTurn =
                  eventTurn !== undefined
                    ? eventTurn
                    : Math.max(nextTurn, lastRecordedTurn + 1, metaBefore.turnCount + 1)
                acc.turn = Math.max(acc.turn, resolvedTurn)
                pressureGuard.hydrateLastFlushedTurn(nsId, metaBefore.lastFlushedTurn)
                if (!isSynthetic) {
                  pressureGuard.recordTurnText(nsId, `${userText}\n${assistantText}`)
                }
                await sessionStore.appendTurn(nsId, {
                  turnId: `turn-${String(resolvedTurn)}`,
                  turn: resolvedTurn,
                  userText,
                  assistantText,
                  ...(actions.length > 0 ? { actions } : {}),
                  ...(isSynthetic ? { synthetic: true } : {}),
                })

                const [meta, localTurns] = await Promise.all([
                  sessionStore.getSessionMeta(nsId),
                  sessionStore.listTurns(nsId),
                ])

                // Phase 2.8 P0-1: Unified fork-safe local turn counts (no systemPrompt KV Cache churn!)
                const unpromotedTurnCount =
                  meta.promotedThroughTurn > 0
                    ? localTurns.filter((t) => t.turn > meta.promotedThroughTurn).length
                    : localTurns.length
                const turnsSinceLastFlushCount =
                  meta.lastFlushedTurn > 0
                    ? localTurns.filter((t) => t.turn > meta.lastFlushedTurn).length
                    : localTurns.length

                // P0-2 & P0-1: Pressure (>=0.78) OR Turn-rhythm (>=12 authentic local unpromoted turns)
                // Note: In-session automatic consolidation preserves prefix KV Cache (does not churn systemPrompt mid-chat)
                await pressureGuard.runIfDue(
                  nsId,
                  resolvedTurn,
                  tokenMeter,
                  hostSession,
                  async () => {
                    await runConsolidationAndRefresh(nsId, resolvedTurn, false)
                  },
                  {
                    promotedThroughTurn: meta.promotedThroughTurn,
                    persistedLastFlushedTurn: meta.lastFlushedTurn,
                    unpromotedTurnCount,
                    turnsSinceLastFlushCount,
                  },
                )

                // P0-2: Reset idle consolidation timer (15 min default)
                if (!isSynthetic) {
                  scheduleIdleConsolidation(hostSessionId, nsId)
                }
              })
            }
          } catch (error) {
            ctx.logger?.warn(
              'dsh-narrative-memory: session/event listener failed: %s',
              formatErrorDetail(error),
            )
          }
        }) as (...args: never[]) => unknown,
      )
      // Gracefully bind optional top-level session lifecycle events if host emits them
      for (const lifecycleEvent of ['session/disposed', 'session/archived'] as const) {
        try {
          ctx.on(
            lifecycleEvent,
            ((hostSession: unknown) => {
              handleSessionLifecycleEnd(hostSession, lifecycleEvent === 'session/archived')
            }) as (...args: never[]) => unknown,
          )
        } catch {
          /* optional host lifecycle event */
        }
      }
      capabilities.sessionEvents = true
    } catch (error) {
      ctx.logger?.warn(
        'dsh-narrative-memory: failed to bind session/event: %s',
        formatErrorDetail(error),
      )
    }
  }

  // 4. Background non-blocking LLM probe
  void llmAdapter
    .init()
    .then(() => {
      capabilities.llmAvailable = llmAdapter.available
    })
    .catch(() => {
      capabilities.llmAvailable = false
    })

  return {
    paths,
    sessionStore,
    climateStore,
    globalStore,
    claimsStore,
    consolidator,
    snapshotManager,
    pressureGuard,
    toolHandlers,
    llmAdapter,
    hostSessionMap,
    capabilities,
    ensureMappedSession,
    getStandingSectionText,
    warmStandingSnapshot,
  }
}

export * from './redact.js'
export * from './llm-adapter.js'
export * from './pressure-flush.js'
export * from './tools.js'
export * from './host-session-map.js'
