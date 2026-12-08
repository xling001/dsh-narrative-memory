/**
 * Standing System-Prompt Snapshot Assembler & Tool-Tail Recall Assembler
 * (Architecture Chapter 4.1 + Phase 2.10 KV Cache & Session-First Refinement).
 *
 * Key invariants:
 *  1. Standing `systemPrompt.section` is a **session-scoped byte-stable snapshot**
 *     (`createStandingSnapshotManager`): generated on `session_start` and refreshed
 *     ONLY on `post_consolidation` or `post_compaction`. In-session `narrative_page_update`
 *     edits stay in message history and NEVER invalidate the conversation KV Cache.
 *  2. Budget Trimming Priority is strictly decoupled from Physical Concatenation Order:
 *       - Trimming priority (keep first -> drop first):
 *           writingFloor (never trim) > sessionPage (now+open+facts pointer) > climate > pinned (<=3 & <=300 tok) > horizon > portrait
 *       - Physical order (static -> dynamic snapshot):
 *           writingFloor -> pinned -> horizon -> climate -> portrait -> sessionPage (+ framing)
 *       - Independent budget evaluation (no cascade-kill) so a smaller section still fits.
 *  3. Per-turn dynamic recalls & verified claims NEVER mutate the system prompt;
 *     they enter exclusively at the tail of conversation history via `assembleRecallPayload`
 *     (900-token tool-recall channel).
 */

import { createHash } from 'node:crypto'
import {
  detectIsoTimestampsInProse,
  filterPortraitRecentWeather,
  stripHiddenMetadataComments,
} from '../linguistics/constitution.js'
import { detectSealedLeak } from '../linguistics/lint.js'
import {
  DEFAULT_WRITING_FLOOR_CONTRACT,
  isKindAllowedForPreset,
  renderWritingFloorContract,
} from '../linguistics/persona.js'
import type { ScenePreset, WritingFloorContract } from '../linguistics/types.js'
import type { MemoryKind } from '../paths.js'
import type { ProjectClimateSections, SessionPageSections } from '../session-store/types.js'

export const DEFAULT_STANDING_BUDGET_TOKENS = 1200
export const DEFAULT_LIGHT_RECALL_BUDGET_TOKENS = 300
export const DEFAULT_TOOL_RECALL_BUDGET_TOKENS = 900
export const MAX_PINNED_ITEMS = 3
export const MAX_PINNED_TOKENS = 300

export const SESSION_PAGE_FRAMING_LINE =
  '这是你本场记下的工作页，不是已核实事实；与当下对话冲突时以当下为准。'
export const EMPTY_SESSION_PAGE_SCAFFOLD =
  '（本场工作页尚未起笔；出现明确主线、决策或转折后，用 narrative_page_update 写首版 now/open，首轮寒暄不必调。）'
export const PAGE_STALE_REMINDER_TURNS = 6

/**
 * P1-1「会话优先，一支笔」budget trimming priority (keep first -> drop first):
 * writingFloor (never trim) > sessionPage (now+open) > climate > pinned (<=3 & <=300 tok) > horizon (trimmable!) > portrait
 */
export const TRIMMING_PRIORITY_ORDER = [
  'writingFloor',
  'sessionPage',
  'climate',
  'pinned',
  'horizon',
  'portrait',
] as const

/**
 * Physical concatenation order remains strictly Static -> Dynamic for KV Cache stability.
 */
export const PHYSICAL_ASSEMBLY_ORDER = [
  'writingFloor',
  'pinned',
  'horizon',
  'climate',
  'portrait',
  'sessionPage',
] as const

export type InjectionSectionId = (typeof TRIMMING_PRIORITY_ORDER)[number]
export type LeakSourceSection = InjectionSectionId | 'recallPayload'

const STATIC_PREFIX_SECTIONS = new Set<InjectionSectionId>([
  'writingFloor',
  'pinned',
  'horizon',
  'climate',
  'portrait',
])

const NEVER_TRIM_SECTIONS = new Set<InjectionSectionId>(['writingFloor'])

export interface PinnedAnchorInput {
  readonly id: string
  readonly title: string
  readonly body: string
  readonly kind?: MemoryKind
}

export interface LitGraphNodeInput {
  readonly id: string
  readonly kind: MemoryKind
  readonly label: string
  readonly summary: string
  readonly monthAnchor?: string
  readonly tinted?: boolean
  /** P1-2 cross-session borrowing source pointers (never mutates origin session). */
  readonly originSessionId?: string
  readonly originTurnIds?: readonly string[]
  readonly quote?: string
}

export interface StandingInjectionInput {
  readonly writingFloor?: WritingFloorContract
  /** Limited curated atmosphere anchors (hard-capped at <=3 items and <=300 tokens, P1-1). */
  readonly pinned?: readonly PinnedAnchorInput[]
  readonly horizon?: string
  /** Full or partial session page snapshot; `facts` prose is NEVER injected. */
  readonly sessionPage?: Partial<SessionPageSections>
  /** Discrete one-line staleness reminder appended to sessionPage (never updated per-turn). */
  readonly sessionPageStaleNotice?: string
  readonly climate?: Partial<ProjectClimateSections> | string
  /** Parameterized user label for climate rhythm column (default: '她', P1-6). */
  readonly userReferenceLabel?: string
  readonly portrait?: string
  /** Optional clock for deterministic 14-day Portrait recent-weather TTL filtering (P1-5). */
  readonly now?: Date
  readonly portraitTtlDays?: number
  readonly preset?: ScenePreset
  readonly budgetTokens?: number
  /** Registered sealed raw snippets for deterministic 0-byte leak verification. */
  readonly sealedSnippets?: readonly string[]
  /** Optional custom token counter (e.g. host `ctx.tokenMeter` in Phase 3). */
  readonly tokenCounter?: (text: string) => number
}

export interface StandingInjectionResult {
  readonly text: string
  readonly staticPrefix: string
  readonly dynamicTail: string
  readonly totalTokens: number
  readonly budgetTokens: number
  readonly includedSections: readonly InjectionSectionId[]
  readonly omittedSections: readonly InjectionSectionId[]
  readonly includedPinnedCount: number
  readonly expiredPortraitLines: number
  readonly sectionTokens: Readonly<Partial<Record<InjectionSectionId, number>>>
  readonly warnings: readonly string[]
}

export type SnapshotRefreshReason =
  | 'session_start'
  | 'post_consolidation'
  | 'post_compaction'

export interface StandingSnapshotEntry {
  readonly text: string
  readonly sha256: string
  readonly refreshed: boolean
  readonly refreshReason: SnapshotRefreshReason
  readonly result: StandingInjectionResult
}

export interface StandingSnapshotManager {
  getSnapshot(sessionId: string, input: StandingInjectionInput): StandingSnapshotEntry
  invalidate(sessionId: string, reason: Exclude<SnapshotRefreshReason, 'session_start'>): void
  clear(sessionId?: string): void
}

export interface RecallAssemblyOptions {
  readonly preset?: ScenePreset
  readonly budgetTokens?: number
  readonly sealedSnippets?: readonly string[]
  readonly tokenCounter?: (text: string) => number
}

export interface RecallAssemblyResult {
  readonly text: string
  readonly totalTokens: number
  readonly budgetTokens: number
  readonly includedCount: number
  readonly omittedCount: number
  readonly filteredCount: number
  readonly warnings: readonly string[]
}

export class SealedLeakError extends Error {
  readonly section: LeakSourceSection

  constructor(section: LeakSourceSection, detail: string) {
    super(`Blocked prompt/recall payload due to Sealed leak in "${section}": ${detail}`)
    this.name = 'SealedLeakError'
    this.section = section
  }
}

const CJK_CHAR_RE = /[\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/g

/**
 * Deterministic CJK + Latin token estimator (offline fallback when host
 * `ctx.tokenMeter` is unavailable).
 */
export function estimateTokens(text: string): number {
  const trimmed = text.trim()
  if (trimmed.length === 0) return 0
  const cjkMatches = trimmed.match(CJK_CHAR_RE)
  const cjkCount = cjkMatches === null ? 0 : cjkMatches.length
  const nonCjkCount = trimmed.length - cjkCount
  return Math.ceil(cjkCount * 0.85 + nonCjkCount / 4)
}

function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function renderHorizonBlock(horizon: string | undefined): string {
  const raw = horizon?.trim() ?? ''
  if (raw.length === 0) return ''
  // Strip immutable dual-anchor HTML comments before standing prompt injection
  const cleaned = raw
    .replace(/<!--\s*\/?narrative:horizon-(?:standing|season)\s*-->\n?/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (cleaned.length === 0) return ''
  return `【全局视界 · L3】\n${cleaned}`
}

function renderClimateBlock(
  climate: Partial<ProjectClimateSections> | string | undefined,
  userReferenceLabel = '她',
): string {
  if (climate === undefined) return ''
  if (typeof climate === 'string') {
    const trimmed = climate.trim()
    return trimmed.length === 0 ? '' : `【项目气候】\n${trimmed}`
  }
  const label = userReferenceLabel.trim() || '她'
  const lines: string[] = []
  if (climate.pitfalls !== undefined && climate.pitfalls.trim().length > 0) {
    lines.push(`这里的坑：${climate.pitfalls.trim()}`)
  }
  if (climate.rhythm !== undefined && climate.rhythm.trim().length > 0) {
    lines.push(`${label}的节奏：${climate.rhythm.trim()}`)
  }
  if (climate.tone !== undefined && climate.tone.trim().length > 0) {
    lines.push(`我的语气：${climate.tone.trim()}`)
  }
  return lines.length === 0 ? '' : `【项目气候】\n${lines.join('\n')}`
}

function renderPortraitBlock(
  portrait: string | undefined,
  now?: Date,
  ttlDays = 14,
): { text: string; expiredCount: number } {
  const raw = portrait?.trim() ?? ''
  if (raw.length === 0) return { text: '', expiredCount: 0 }
  const filtered = now === undefined
    ? { text: raw, expiredCount: 0 }
    : filterPortraitRecentWeather(raw, now, ttlDays)
  const stripped = stripHiddenMetadataComments(filtered.text)
  if (stripped.length === 0) return { text: '', expiredCount: filtered.expiredCount }
  return {
    text: `【我眼里的你 · Portrait】\n${stripped}`,
    expiredCount: filtered.expiredCount,
  }
}

const FACTS_TURN_RE = /第\s*(\d+)\s*轮/g

function buildFactsPointerLine(factsText: string): string {
  const trimmed = factsText.trim()
  if (trimmed.length === 0) return ''
  const seen = new Set<string>()
  const turns: string[] = []
  FACTS_TURN_RE.lastIndex = 0
  let match = FACTS_TURN_RE.exec(trimmed)
  while (match !== null) {
    const num = match[1]!
    if (!seen.has(num)) {
      seen.add(num)
      turns.push(num)
    }
    match = FACTS_TURN_RE.exec(trimmed)
  }
  if (turns.length > 0) {
    return `（本场 facts 含第 ${turns.join('、')} 轮更正——需要核对时可用 memory_recall 查 "session:facts"）`
  }
  return '（本场 facts 有待核对记录——需要核对时可用 memory_recall 查 "session:facts"）'
}

/**
 * Build a discrete one-line staleness reminder for 【本场工作页】 (Phase 2.7/2.8 P0-3 & P0-5).
 * `lagTurns` is the exact count of local turns elapsed after `pageUpdatedAtTurn` (fork-safe).
 */
export function buildPageStaleNotice(
  pageUpdatedAtTurn: number,
  lagTurns: number = PAGE_STALE_REMINDER_TURNS,
): string {
  if (pageUpdatedAtTurn > 0) {
    return `（本页写于第 ${String(pageUpdatedAtTurn)} 轮，已推进 ${String(lagTurns)} 轮，若主线有变请顺手更新）`
  }
  return `（本页尚未起笔，已推进 ${String(lagTurns)} 轮，若主线已清晰请顺手用 narrative_page_update 写首版）`
}

/**
 * Render ONLY `now` and `open` from the session page snapshot, wrapped with
 * the mandatory anti-self-reinforcement framing line. `facts` prose is NEVER
 * injected; when `facts` is non-empty, only a compact ~15-token turn-number
 * pointer is appended so the model can fetch it via `memory_recall("session:facts")`.
 * When `page` is supplied but all sections are empty, renders a 2-line scaffold
 * so the model knows a working page exists (Phase 2.7 P0-3).
 */
function renderSessionPageBlock(
  page: Partial<SessionPageSections> | undefined,
  staleNotice?: string,
): string {
  if (page === undefined) return ''
  const nowText = page.now?.trim() ?? ''
  const openText = page.open?.trim() ?? ''
  const factsPointer = page.facts !== undefined ? buildFactsPointerLine(page.facts) : ''
  const trimmedNotice = staleNotice?.trim() ?? ''

  const parts: string[] = ['【本场工作页】', `> ${SESSION_PAGE_FRAMING_LINE}`]
  if (nowText.length === 0 && openText.length === 0 && factsPointer.length === 0) {
    parts.push(EMPTY_SESSION_PAGE_SCAFFOLD)
  } else {
    if (nowText.length > 0) {
      parts.push(`此刻在场：\n${nowText}`)
    }
    if (openText.length > 0) {
      parts.push(`本场未完：\n${openText}`)
    }
    if (factsPointer.length > 0) {
      parts.push(factsPointer)
    }
  }
  if (trimmedNotice.length > 0) {
    parts.push(trimmedNotice)
  }
  return parts.join('\n')
}

function renderPinnedBlock(
  pinned: readonly PinnedAnchorInput[] | undefined,
  countTokens: (text: string) => number,
  sealedSnippets: readonly string[],
  preset: ScenePreset = 'general',
): { text: string; count: number } {
  if (pinned === undefined || pinned.length === 0) return { text: '', count: 0 }
  const header = '【置顶氛围锚点】'
  const keptLines: string[] = []

  for (const item of pinned) {
    // Phase 2.10 Bug B5 fix: Enforce preset eligibility so disallowed kinds never leak via pinned!
    if (item.kind !== undefined && !isKindAllowedForPreset(item.kind, preset)) {
      continue
    }
    const title = item.title.trim()
    const body = item.body.trim()
    if (title.length === 0 && body.length === 0) continue
    const tag = item.kind !== undefined ? `[${item.kind}] ` : ''
    const line = `- ${tag}${title}：${body}`
    assertNoSealedLeak('pinned', line, sealedSnippets)

    if (keptLines.length >= MAX_PINNED_ITEMS) break
    const candidate = `${header}\n${[...keptLines, line].join('\n')}`
    // Phase 2.10 Bug B5 fix: `continue` instead of `break` so one oversized item never starves shorter items
    if (countTokens(candidate) > MAX_PINNED_TOKENS) continue
    keptLines.push(line)
  }

  if (keptLines.length === 0) return { text: '', count: 0 }
  return {
    text: `${header}\n${keptLines.join('\n')}`,
    count: keptLines.length,
  }
}

function formatLitGraphNodeLine(node: LitGraphNodeInput): string {
  const anchor = node.monthAnchor !== undefined && node.monthAnchor.trim().length > 0
    ? ` (${node.monthAnchor.trim()})`
    : ''
  const originParts: string[] = []
  if (node.originSessionId !== undefined && node.originSessionId.trim().length > 0) {
    const turnSuffix =
      node.originTurnIds !== undefined && node.originTurnIds.length > 0
        ? `#${node.originTurnIds.join(',')}`
        : ''
    originParts.push(`来源:${node.originSessionId.trim()}${turnSuffix}`)
  }
  const sourceTag = originParts.length > 0 ? ` [${originParts.join(' ')}]` : ''
  const quoteTag =
    node.quote !== undefined && node.quote.trim().length > 0
      ? `｜原话：“${node.quote.trim()}”`
      : ''
  return `- [${node.kind}]${anchor}${sourceTag} ${node.label.trim()}：${node.summary.trim()}${quoteTag}`
}

function assertNoSealedLeak(
  section: LeakSourceSection,
  text: string,
  sealedSnippets: readonly string[],
): void {
  if (text.length === 0) return
  const leak = detectSealedLeak(text, sealedSnippets)
  if (leak !== null) {
    throw new SealedLeakError(section, leak)
  }
}

/**
 * Assemble the 1,200-token standing opening prompt snapshot.
 */
export function assembleStandingPrompt(input: StandingInjectionInput): StandingInjectionResult {
  const budgetTokens = input.budgetTokens ?? DEFAULT_STANDING_BUDGET_TOKENS
  const countTokens = input.tokenCounter ?? estimateTokens
  const sealedSnippets = input.sealedSnippets ?? []
  const warnings: string[] = []

  const writingFloorText = renderWritingFloorContract(
    input.writingFloor ?? DEFAULT_WRITING_FLOOR_CONTRACT,
  )
  const pinnedRendered = renderPinnedBlock(
    input.pinned,
    countTokens,
    sealedSnippets,
    input.preset ?? 'general',
  )
  const horizonText = renderHorizonBlock(input.horizon)
  const climateText = renderClimateBlock(input.climate, input.userReferenceLabel)
  const portraitRendered = renderPortraitBlock(
    input.portrait,
    input.now,
    input.portraitTtlDays ?? 14,
  )
  const sessionPageText = renderSessionPageBlock(input.sessionPage, input.sessionPageStaleNotice)

  // Hard Sealed zero-leak check across every section BEFORE budgeting
  assertNoSealedLeak('writingFloor', writingFloorText, sealedSnippets)
  assertNoSealedLeak('pinned', pinnedRendered.text, sealedSnippets)
  assertNoSealedLeak('horizon', horizonText, sealedSnippets)
  assertNoSealedLeak('climate', climateText, sealedSnippets)
  assertNoSealedLeak('portrait', portraitRendered.text, sealedSnippets)
  assertNoSealedLeak('sessionPage', sessionPageText, sealedSnippets)

  const candidateTexts: Record<InjectionSectionId, string> = {
    writingFloor: writingFloorText,
    sessionPage: sessionPageText,
    climate: climateText,
    pinned: pinnedRendered.text,
    horizon: horizonText,
    portrait: portraitRendered.text,
  }

  // Budget allocation strictly in TRIMMING_PRIORITY_ORDER, measuring exact physical joins.
  // Phase 2.10: Removed `higherPriorityOmitted` cascade-kill so a smaller section still fits
  // when a larger sibling overflows remaining budget (preventing silent evaporation of Horizon/Portrait).
  const selectedText = new Map<InjectionSectionId, string>()
  const sectionTokens: Partial<Record<InjectionSectionId, number>> = {}
  const omittedSections: InjectionSectionId[] = []

  const renderPhysicalWithCandidate = (
    candidateId: InjectionSectionId,
    candidateBlock: string,
  ): string => {
    const parts: string[] = []
    for (const id of PHYSICAL_ASSEMBLY_ORDER) {
      const block = id === candidateId ? candidateBlock : selectedText.get(id)
      if (block !== undefined && block.length > 0) parts.push(block)
    }
    return parts.join('\n\n')
  }

  for (const id of TRIMMING_PRIORITY_ORDER) {
    const text = candidateTexts[id]
    if (text.length === 0) continue
    const tokens = countTokens(text)

    if (NEVER_TRIM_SECTIONS.has(id)) {
      selectedText.set(id, text)
      sectionTokens[id] = tokens
      continue
    }

    if (countTokens(renderPhysicalWithCandidate(id, text)) <= budgetTokens) {
      selectedText.set(id, text)
      sectionTokens[id] = tokens
    } else {
      omittedSections.push(id)
    }
  }

  // Physical assembly strictly in STATIC -> DYNAMIC order
  const staticParts: string[] = []
  const dynamicParts: string[] = []
  const includedSections: InjectionSectionId[] = []

  for (const id of PHYSICAL_ASSEMBLY_ORDER) {
    const block = selectedText.get(id)
    if (block === undefined) continue
    includedSections.push(id)
    if (STATIC_PREFIX_SECTIONS.has(id)) {
      staticParts.push(block)
    } else {
      dynamicParts.push(block)
    }
  }

  const staticPrefix = staticParts.join('\n\n')
  const dynamicTail = dynamicParts.join('\n\n')
  const text = [staticPrefix, dynamicTail].filter((part) => part.length > 0).join('\n\n')

  const isoHits = detectIsoTimestampsInProse(text)
  if (isoHits.length > 0) {
    warnings.push(
      `注入文本中出现 ISO 时间戳（${isoHits[0]!}）；建议仅在 frontmatter 保存 ISO 时间以保护 KV Cache 与语感`,
    )
  }

  return {
    text,
    staticPrefix,
    dynamicTail,
    totalTokens: countTokens(text),
    budgetTokens,
    includedSections,
    omittedSections,
    includedPinnedCount: selectedText.has('pinned') ? pinnedRendered.count : 0,
    expiredPortraitLines: portraitRendered.expiredCount,
    sectionTokens,
    warnings,
  }
}

/**
 * P0-4: Session-scoped byte-stable system prompt snapshot manager.
 * Guarantees that `systemPrompt.section` produces a byte-identical string (constant
 * SHA-256 hash) across turns 1..N of a session, refreshing ONLY on `session_start`,
 * `post_consolidation`, or `post_compaction` so full-conversation KV Cache is preserved.
 */
export function createStandingSnapshotManager(): StandingSnapshotManager {
  const cache = new Map<string, { entry: StandingSnapshotEntry; pendingReason?: SnapshotRefreshReason }>()

  return {
    getSnapshot(sessionId: string, input: StandingInjectionInput): StandingSnapshotEntry {
      const existing = cache.get(sessionId)
      if (existing !== undefined && existing.pendingReason === undefined) {
        return {
          ...existing.entry,
          refreshed: false,
        }
      }

      const refreshReason: SnapshotRefreshReason = existing?.pendingReason ?? 'session_start'
      const result = assembleStandingPrompt(input)
      const entry: StandingSnapshotEntry = {
        text: result.text,
        sha256: sha256Hex(result.text),
        refreshed: true,
        refreshReason,
        result,
      }
      cache.set(sessionId, { entry })
      return entry
    },

    invalidate(sessionId: string, reason: Exclude<SnapshotRefreshReason, 'session_start'>): void {
      const existing = cache.get(sessionId)
      if (existing !== undefined) {
        existing.pendingReason = reason
      } else {
        // Remember refresh reason if invalidated before first read
        const placeholder = assembleStandingPrompt({})
        cache.set(sessionId, {
          entry: {
            text: placeholder.text,
            sha256: sha256Hex(placeholder.text),
            refreshed: false,
            refreshReason: reason,
            result: placeholder,
          },
          pendingReason: reason,
        })
      }
    },

    clear(sessionId?: string): void {
      if (sessionId === undefined) {
        cache.clear()
      } else {
        cache.delete(sessionId)
      }
    },
  }
}

/**
 * P0-4 & Chapter 4.1: Dynamic recall / lit graph nodes channel (`memory_recall`
 * tool result, 900-token default ceiling). Delivered at the tail of message
 * history so it NEVER invalidates the system prompt or conversation prefix KV Cache.
 */
export function assembleRecallPayload(
  nodes: readonly LitGraphNodeInput[],
  options: RecallAssemblyOptions = {},
): RecallAssemblyResult {
  const budgetTokens = options.budgetTokens ?? DEFAULT_TOOL_RECALL_BUDGET_TOKENS
  const countTokens = options.tokenCounter ?? estimateTokens
  const preset: ScenePreset = options.preset ?? 'general'
  const sealedSnippets = options.sealedSnippets ?? []
  const warnings: string[] = []

  let filteredCount = 0
  const eligibleLines: string[] = []

  for (const node of nodes) {
    const line = formatLitGraphNodeLine(node)
    assertNoSealedLeak('recallPayload', line, sealedSnippets)
    if (!isKindAllowedForPreset(node.kind, preset)) {
      filteredCount += 1
      continue
    }
    eligibleLines.push(line)
  }

  if (eligibleLines.length === 0) {
    return {
      text: '',
      totalTokens: 0,
      budgetTokens,
      includedCount: 0,
      omittedCount: 0,
      filteredCount,
      warnings,
    }
  }

  const header = '【召回的关联记忆】'
  const keptLines: string[] = []
  let omittedCount = 0

  const renderWithFooter = (lines: readonly string[], omitted: number): string => {
    const body = [header, ...lines]
    if (omitted > 0) {
      body.push(`（另省略 ${String(omitted)} 条超出预算的关联记忆）`)
    }
    return body.join('\n')
  }

  for (let i = 0; i < eligibleLines.length; i += 1) {
    const line = eligibleLines[i]!
    const remainingIfStoppedAfterThis = eligibleLines.length - (i + 1)
    const candidateLines = [...keptLines, line]
    const candidateText = renderWithFooter(candidateLines, remainingIfStoppedAfterThis)
    if (countTokens(candidateText) <= budgetTokens) {
      keptLines.push(line)
    } else {
      omittedCount = eligibleLines.length - keptLines.length
      break
    }
  }

  const text = keptLines.length > 0 ? renderWithFooter(keptLines, omittedCount) : ''
  const isoHits = detectIsoTimestampsInProse(text)
  if (isoHits.length > 0) {
    warnings.push(`召回文本中出现 ISO 时间戳（${isoHits[0]!}）`)
  }

  return {
    text,
    totalTokens: countTokens(text),
    budgetTokens,
    includedCount: keptLines.length,
    omittedCount,
    filteredCount,
    warnings,
  }
}
