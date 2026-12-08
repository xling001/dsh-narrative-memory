/**
 * Pre-Compaction Context Pressure Flush Guard (Chapter 4.3 & P1-7):
 *  - Probes `ctx.get('tokenMeter')?.contextPressure?.(session)` safely.
 *  - Falls back to deterministic turn-accumulated token estimation if absent.
 *  - Enforces dual-threshold debounce:
 *      `turnsSinceLastFlush >= 6 || deltaUnflushedTokens >= 2_500`
 *    plus single-flight locking & `lastFlushedTurn` tracking.
 */

import { estimateTokens } from '../injector/index.js'

export const DEFAULT_PRESSURE_THRESHOLD = 0.78
export const MIN_TURNS_BETWEEN_FLUSHES = 6
export const MIN_DELTA_TOKENS_BETWEEN_FLUSHES = 2500
export const DEFAULT_FALLBACK_CONTEXT_LIMIT = 64_000
/** Phase 2.7 P0-2: Turn-rhythm consolidation trigger for large context windows (e.g. 1M). */
export const DEFAULT_TURN_RHYTHM_INTERVAL = 12
/** Phase 2.7 P0-2: Idle consolidation window (15 min) + minimum unpromoted activity gates. */
export const DEFAULT_IDLE_CONSOLIDATION_MS = 15 * 60 * 1000
export const IDLE_MIN_UNPROMOTED_TURNS = 4
export const IDLE_MIN_UNPROMOTED_SCENES = 1

export interface TokenMeterLike {
  contextPressure?: (
    session: unknown,
  ) =>
    | number
    | {
        ratio?: number
        pressure?: number
        pressureTokens?: number
        projectedTokens?: number
        contextWindow?: number
      }
    | undefined
  countTokens?: (text: string) => number
}

export interface PressureFlushOptions {
  readonly pressureThreshold?: number
  readonly minTurnsBetweenFlushes?: number
  readonly minDeltaTokens?: number
  readonly fallbackContextLimit?: number
  readonly turnRhythmInterval?: number
}

export interface PressureEvalContext {
  readonly promotedThroughTurn?: number
  readonly persistedLastFlushedTurn?: number
  /**
   * Phase 2.8 P0-1: Exact count of local unpromoted turns from `turns.jsonl`
   * (`turns.filter(t => t.turn > promotedThroughTurn).length`). When supplied,
   * replaces `currentTurn - baselineTurn` so forked sessions with inherited
   * parent turn numbers (e.g. starting at turn 12) never misfire or go negative.
   */
  readonly unpromotedTurnCount?: number
  /** Exact count of local turns elapsed since `lastFlushedTurn` (fork-safe). */
  readonly turnsSinceLastFlushCount?: number
}

export interface PressureEvaluation {
  readonly shouldFlush: boolean
  readonly triggerKind?: 'pressure' | 'turn_rhythm'
  readonly mode: 'host_meter' | 'estimated'
  readonly pressure: number
  readonly turnsSinceLastFlush: number
  readonly unpromotedTurns: number
  readonly deltaTokens: number
  readonly reason: string
}

interface SessionFlushState {
  lastFlushedTurn: number
  cumulativeEstimatedTokens: number
  unflushedDeltaTokens: number
  inFlight: boolean
}

export function parsePressureValue(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
    return raw > 1 ? Math.min(1, raw / 100) : raw
  }
  if (raw !== null && typeof raw === 'object') {
    const rec = raw as Record<string, unknown>
    const candidate = rec['ratio'] ?? rec['pressure']
    if (typeof candidate === 'number' && Number.isFinite(candidate) && candidate >= 0) {
      return candidate > 1 ? Math.min(1, candidate / 100) : candidate
    }
    // Live DSH tokenMeter.contextPressure() returns `{ pressureTokens, projectedTokens, contextWindow }`
    const contextWindow = rec['contextWindow']
    if (typeof contextWindow === 'number' && Number.isFinite(contextWindow) && contextWindow > 0) {
      const used = rec['pressureTokens'] ?? rec['projectedTokens']
      if (typeof used === 'number' && Number.isFinite(used) && used >= 0) {
        return Math.min(1, used / contextWindow)
      }
    }
  }
  return null
}

export class ContextPressureGuard {
  private readonly pressureThreshold: number
  private readonly minTurnsBetweenFlushes: number
  private readonly minDeltaTokens: number
  private readonly fallbackContextLimit: number
  private readonly turnRhythmInterval: number
  private readonly states = new Map<string, SessionFlushState>()

  constructor(options: PressureFlushOptions = {}) {
    this.pressureThreshold = options.pressureThreshold ?? DEFAULT_PRESSURE_THRESHOLD
    this.minTurnsBetweenFlushes = options.minTurnsBetweenFlushes ?? MIN_TURNS_BETWEEN_FLUSHES
    this.minDeltaTokens = options.minDeltaTokens ?? MIN_DELTA_TOKENS_BETWEEN_FLUSHES
    this.fallbackContextLimit = options.fallbackContextLimit ?? DEFAULT_FALLBACK_CONTEXT_LIMIT
    this.turnRhythmInterval = options.turnRhythmInterval ?? DEFAULT_TURN_RHYTHM_INTERVAL
  }

  /** Restore persisted `meta.lastFlushedTurn` after DSH restart (Phase 2.7 P2). */
  hydrateLastFlushedTurn(sessionId: string, persistedLastFlushedTurn: number): void {
    if (!Number.isFinite(persistedLastFlushedTurn) || persistedLastFlushedTurn <= 0) return
    const state = this.getOrCreate(sessionId)
    if (persistedLastFlushedTurn > state.lastFlushedTurn) {
      state.lastFlushedTurn = persistedLastFlushedTurn
    }
  }

  /** Read current tracked `lastFlushedTurn` for diagnostics/tests. */
  getLastFlushedTurn(sessionId: string): number {
    return this.states.get(sessionId)?.lastFlushedTurn ?? 0
  }

  private getOrCreate(sessionId: string): SessionFlushState {
    const existing = this.states.get(sessionId)
    if (existing !== undefined) return existing
    const fresh: SessionFlushState = {
      lastFlushedTurn: 0,
      cumulativeEstimatedTokens: 0,
      unflushedDeltaTokens: 0,
      inFlight: false,
    }
    this.states.set(sessionId, fresh)
    return fresh
  }

  /** Record tokens from a new turn (used for both delta debounce and fallback estimation). */
  recordTurnText(sessionId: string, text: string): void {
    const state = this.getOrCreate(sessionId)
    const tokens = estimateTokens(text)
    state.cumulativeEstimatedTokens += tokens
    state.unflushedDeltaTokens += tokens
  }

  /** Evaluate whether pre-compaction pressure OR turn-rhythm flush should fire on `currentTurn`. */
  evaluate(
    sessionId: string,
    currentTurn: number,
    tokenMeter?: TokenMeterLike | null,
    hostSession?: unknown,
    evalCtx?: PressureEvalContext,
  ): PressureEvaluation {
    if (evalCtx?.persistedLastFlushedTurn !== undefined) {
      this.hydrateLastFlushedTurn(sessionId, evalCtx.persistedLastFlushedTurn)
    }
    const state = this.getOrCreate(sessionId)
    const turnsSinceLastFlush =
      evalCtx?.turnsSinceLastFlushCount !== undefined
        ? Math.max(0, evalCtx.turnsSinceLastFlushCount)
        : Math.max(0, currentTurn - state.lastFlushedTurn)
    const baselineTurn = Math.max(evalCtx?.promotedThroughTurn ?? 0, state.lastFlushedTurn)
    const unpromotedTurns =
      evalCtx?.unpromotedTurnCount !== undefined
        ? Math.max(0, evalCtx.unpromotedTurnCount)
        : Math.max(0, currentTurn - baselineTurn)
    const deltaTokens = state.unflushedDeltaTokens

    let mode: PressureEvaluation['mode'] = 'estimated'
    let pressure = Math.min(1, state.cumulativeEstimatedTokens / this.fallbackContextLimit)

    if (tokenMeter !== null && tokenMeter !== undefined && typeof tokenMeter.contextPressure === 'function') {
      try {
        const parsed = parsePressureValue(tokenMeter.contextPressure(hostSession))
        if (parsed !== null) {
          mode = 'host_meter'
          pressure = parsed
        }
      } catch {
        // Gracefully fallback to estimated mode
      }
    }

    if (state.inFlight) {
      return {
        shouldFlush: false,
        mode,
        pressure,
        turnsSinceLastFlush,
        unpromotedTurns,
        deltaTokens,
        reason: '单飞锁生效：当前会话已有抢救任务在运行',
      }
    }

    // Trigger 1: High context pressure (>= threshold) with dual-threshold debounce
    if (pressure >= this.pressureThreshold) {
      const meetsTurnDebounce = turnsSinceLastFlush >= this.minTurnsBetweenFlushes
      const meetsDeltaDebounce = deltaTokens >= this.minDeltaTokens
      if (meetsTurnDebounce || meetsDeltaDebounce) {
        return {
          shouldFlush: true,
          triggerKind: 'pressure',
          mode,
          pressure,
          turnsSinceLastFlush,
          unpromotedTurns,
          deltaTokens,
          reason: `压力 ${pressure.toFixed(2)} 越过阈值且满足防抖双门限，触发压缩前抢救`,
        }
      }
      return {
        shouldFlush: false,
        mode,
        pressure,
        turnsSinceLastFlush,
        unpromotedTurns,
        deltaTokens,
        reason: `防抖冷却中（距上次 ${String(turnsSinceLastFlush)} 轮 < ${String(this.minTurnsBetweenFlushes)} 且增量 ${String(deltaTokens)} tokens < ${String(this.minDeltaTokens)}）`,
      }
    }

    // Trigger 2 (Phase 2.7 P0-2): Turn-rhythm consolidation (>= 12 unpromoted turns)
    if (this.turnRhythmInterval > 0 && unpromotedTurns >= this.turnRhythmInterval) {
      return {
        shouldFlush: true,
        triggerKind: 'turn_rhythm',
        mode,
        pressure,
        turnsSinceLastFlush,
        unpromotedTurns,
        deltaTokens,
        reason: `未提炼轮次已达 ${String(unpromotedTurns)} 轮（>= ${String(this.turnRhythmInterval)}），触发轮次节律沉淀`,
      }
    }

    return {
      shouldFlush: false,
      mode,
      pressure,
      turnsSinceLastFlush,
      unpromotedTurns,
      deltaTokens,
      reason: `上下文压力 ${pressure.toFixed(2)} 未达阈值 ${this.pressureThreshold.toFixed(2)}，且未提炼轮次 ${String(unpromotedTurns)} < ${String(this.turnRhythmInterval)}`,
    }
  }

  /** Run a debounced single-flight flush callback and advance `lastFlushedTurn` on success. */
  async runIfDue(
    sessionId: string,
    currentTurn: number,
    tokenMeter: TokenMeterLike | null | undefined,
    hostSession: unknown,
    onFlush: () => Promise<void>,
    evalCtx?: PressureEvalContext,
  ): Promise<{ triggered: boolean; evaluation: PressureEvaluation }> {
    const evaluation = this.evaluate(sessionId, currentTurn, tokenMeter, hostSession, evalCtx)
    if (!evaluation.shouldFlush) {
      return { triggered: false, evaluation }
    }
    const state = this.getOrCreate(sessionId)
    state.inFlight = true
    try {
      await onFlush()
      state.lastFlushedTurn = Math.max(state.lastFlushedTurn, currentTurn)
      state.unflushedDeltaTokens = 0
      return { triggered: true, evaluation }
    } finally {
      state.inFlight = false
    }
  }

  /** Record that a consolidation/flush completed (from idle, manual, or compaction trigger). */
  noteFlushed(sessionId: string, currentTurn: number): void {
    const state = this.getOrCreate(sessionId)
    state.lastFlushedTurn = Math.max(state.lastFlushedTurn, currentTurn)
    state.unflushedDeltaTokens = 0
  }

  /** Reset estimated pressure after host compaction completes. */
  noteCompacted(sessionId: string, currentTurn: number): void {
    const state = this.getOrCreate(sessionId)
    state.cumulativeEstimatedTokens = 0
    state.unflushedDeltaTokens = 0
    state.lastFlushedTurn = currentTurn
  }
}
