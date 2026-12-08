/**
 * Minimal 4 model-facing tools for DSH (Phase 2.10):
 *  - Every ToolSpec includes DSH-required `output: { schema, render }`!
 *  - `narrative_capture`: record a first-hand scene (quote + context).
 *  - `narrative_page_update`: update session page (first-write on clear focus/decision,
 *    then >= 4 turns rate-limit; non-blocking optional `chapter` append; never mutates systemPrompt).
 *  - `memory_recall`: 900-token tool-tail borrowing channel returning source pointers,
 *    quotes, and matching verified claims; supports `"session:facts"` and `"session:<nsId>"`.
 *  - `narrative_consolidate`: manual incremental consolidation trigger.
 *
 * Total tool description budget is strictly <= 320 tokens combined.
 */

import type { Consolidator } from '../consolidator/consolidator.js'
import type { ClaimsStore } from '../global-store/claims-store.js'
import type { GlobalStore } from '../global-store/global-store.js'
import {
  assembleRecallPayload,
  DEFAULT_TOOL_RECALL_BUDGET_TOKENS,
  estimateTokens,
  PAGE_STALE_REMINDER_TURNS,
  SealedLeakError,
} from '../injector/index.js'
import { detectSealedLeak } from '../linguistics/lint.js'
import type { ScenePreset } from '../linguistics/types.js'
import type { SessionStore } from '../session-store/session-store.js'
import type { LiveTurnCandidate } from '../session-store/types.js'
import { isCanonicalNsSessionId } from './host-session-map.js'
import { redactSecrets } from './redact.js'

export const PAGE_UPDATE_MIN_TURN_INTERVAL = 4
export const MAX_CHAPTER_TURN_SPAN = 30
export const MAX_CHAPTER_FIELD_CHARS = 80
export const MAX_COMBINED_TOOL_DESCRIPTION_TOKENS = 320
export const SESSION_FACTS_QUERY = 'session:facts'
export const SESSION_BORROW_PREFIX = 'session:'

export interface ToolTextBlock {
  readonly type: 'text'
  readonly text: string
}

export interface ToolOutputSpec {
  readonly schema: Record<string, unknown>
  readonly render: (args: unknown, value: unknown) => ToolTextBlock[]
}

export interface ToolSpec {
  readonly name:
    | 'narrative_capture'
    | 'narrative_page_update'
    | 'memory_recall'
    | 'narrative_consolidate'
  readonly description: string
  readonly parameters: Record<string, unknown>
  readonly output: ToolOutputSpec
}

function renderStandardResultText(value: unknown): ToolTextBlock[] {
  if (typeof value === 'string') {
    return [{ type: 'text', text: value }]
  }
  if (value !== null && typeof value === 'object') {
    const rec = value as Record<string, unknown>
    if (typeof rec['text'] === 'string' && rec['text'].length > 0) {
      return [{ type: 'text', text: rec['text'] }]
    }
    if (typeof rec['message'] === 'string' && rec['message'].length > 0) {
      return [{ type: 'text', text: rec['message'] }]
    }
  }
  return [{ type: 'text', text: JSON.stringify(value ?? { ok: true }) }]
}

export const NARRATIVE_TOOL_SPECS: readonly ToolSpec[] = [
  {
    name: 'narrative_capture',
    description:
      '记值得原样留存的第一现场（≤80字，附原话或工具回执）；工程克制，杂问不记。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        title: { type: 'string' },
        body: { type: 'string' },
        quote: { type: 'string' },
        toolRef: { type: 'string' },
        tinted: { type: 'boolean' },
      },
      required: ['title', 'body'],
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          sceneId: { type: 'string' },
          provenance: { type: 'string' },
          message: { type: 'string' },
        },
        required: ['ok', 'message'],
      },
      render: (_args, value) => renderStandardResultText(value),
    },
  },
  {
    name: 'narrative_page_update',
    description:
      '覆写本场工作页（出主线/决策写首版now，此后≥4轮；可附facts/open及chapter）；寒暄不调。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        now: { type: 'string' },
        facts: { type: 'string' },
        open: { type: 'string' },
        chapter: {
          type: 'object',
          properties: {
            fromTurn: { type: 'number' },
            toTurn: { type: 'number' },
            title: { type: 'string' },
            pivot: { type: 'string' },
            claimIds: { type: 'array', items: { type: 'string' } },
          },
          required: ['fromTurn', 'toTurn', 'title', 'pivot'],
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          deferred: { type: 'boolean' },
          chapterAppended: { type: 'boolean' },
          chapterDroppedReason: { type: 'string' },
          message: { type: 'string' },
        },
        required: ['ok', 'message'],
      },
      render: (_args, value) => renderStandardResultText(value),
    },
  },
  {
    name: 'memory_recall',
    description:
      '跨会话借阅记忆（附来源与原话；"session:facts"读本场更正，"session:<nsId>"借历史，include_cold翻冷存）。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        query: { type: 'string' },
        include_cold: { type: 'boolean' },
      },
      required: ['query'],
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          text: { type: 'string' },
          includedCount: { type: 'number' },
          omittedCount: { type: 'number' },
        },
        required: ['ok', 'text'],
      },
      render: (_args, value) => renderStandardResultText(value),
    },
  },
  {
    name: 'narrative_consolidate',
    description:
      '手动触发本场增量整理沉淀到全局（仅提炼游标后新轮次，受单飞锁保护）。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        force: { type: 'boolean' },
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          status: { type: 'string' },
          promotedThroughTurn: { type: 'number' },
          horizonDecision: { type: 'string' },
          memoriesCreatedCount: { type: 'number' },
          claimsUpdated: { type: 'number' },
          message: { type: 'string' },
        },
        required: ['ok', 'status', 'message'],
      },
      render: (_args, value) => renderStandardResultText(value),
    },
  },
]

/** Compute combined description token cost across all 3 model-facing tools. */
export function measureToolDescriptionsTokens(): number {
  return estimateTokens(NARRATIVE_TOOL_SPECS.map((t) => `${t.name}: ${t.description}`).join('\n'))
}

export interface ToolCallContext {
  readonly sessionId: string
  readonly turn: number
  readonly turnId?: string
  readonly projectSlug?: string
  readonly preset?: ScenePreset
  readonly sealedSnippets?: readonly string[]
  /** Live in-flight turn buffer so same-turn `narrative_capture` verifies immediately (P0-1). */
  readonly liveTurn?: LiveTurnCandidate
}

export interface PageUpdateChapterArg {
  readonly fromTurn: number
  readonly toTurn: number
  readonly title: string
  readonly pivot: string
  readonly claimIds?: readonly string[]
}

export interface NarrativeToolHandlers {
  narrative_capture(
    ctx: ToolCallContext,
    args: { title: string; body: string; quote?: string; toolRef?: string; tinted?: boolean },
  ): Promise<{ ok: boolean; sceneId?: string; provenance?: string; message: string }>

  narrative_page_update(
    ctx: ToolCallContext,
    args: { now?: string; facts?: string; open?: string; chapter?: PageUpdateChapterArg },
  ): Promise<{
    ok: boolean
    deferred?: boolean
    chapterAppended?: boolean
    chapterDroppedReason?: string
    message: string
  }>

  memory_recall(
    ctx: ToolCallContext,
    args: { query: string; include_cold?: boolean },
  ): Promise<{ ok: boolean; text: string; includedCount: number; omittedCount: number }>

  narrative_consolidate(
    ctx: ToolCallContext,
    args?: { force?: boolean },
  ): Promise<{
    ok: boolean
    status: string
    promotedThroughTurn: number
    horizonDecision: string
    memoriesCreatedCount: number
    claimsUpdated: number
    message: string
  }>
}

async function buildToolTailPageReminder(
  sessionStore: SessionStore,
  sessionId: string,
): Promise<string> {
  if (!isCanonicalNsSessionId(sessionId)) return ''
  try {
    const meta = await sessionStore.getSessionMeta(sessionId)
    // Phase 2.8 P0-5: Count authentic local turns after pageUpdatedAtTurn (fork-safe!)
    const lag = await sessionStore.countTurnsAfter(sessionId, meta.pageUpdatedAtTurn)
    if (lag < PAGE_STALE_REMINDER_TURNS) return ''
    return meta.pageUpdatedAtTurn > 0
      ? `\n（轻提醒：本场工作页写于第 ${String(meta.pageUpdatedAtTurn)} 轮，已推进 ${String(lag)} 轮，若主线有变可顺手调 narrative_page_update）`
      : `\n（轻提醒：本场工作页尚未起笔，已推进 ${String(lag)} 轮，若主线已清晰可顺手调 narrative_page_update）`
  } catch {
    return ''
  }
}

export function createNarrativeToolHandlers(deps: {
  sessionStore: SessionStore
  globalStore: GlobalStore
  claimsStore?: ClaimsStore
  consolidator?: Consolidator
  onPageUpdated?: (sessionId: string, turn: number) => Promise<void>
  onPostConsolidate?: (sessionId: string, promotedThroughTurn: number) => Promise<void>
}): NarrativeToolHandlers {
  const lastPageUpdateTurn = new Map<string, number>()

  return {
    async narrative_capture(ctx, args) {
      const safeTitle = redactSecrets(args.title)
      const safeBody = redactSecrets(args.body)
      const safeQuote = args.quote === undefined ? undefined : redactSecrets(args.quote)
      const safeToolRef = args.toolRef === undefined ? undefined : redactSecrets(args.toolRef)

      const scene = await deps.sessionStore.appendScene(
        ctx.sessionId,
        {
          turn: ctx.turn,
          ...(ctx.turnId === undefined ? {} : { turnId: ctx.turnId }),
          title: safeTitle,
          body: safeBody,
          ...(safeQuote === undefined ? {} : { quote: safeQuote }),
          ...(safeToolRef === undefined ? {} : { toolRef: safeToolRef }),
          ...(args.tinted === undefined ? {} : { tinted: args.tinted }),
        },
        {
          ...(ctx.sealedSnippets === undefined ? {} : { sealedSnippets: ctx.sealedSnippets }),
          ...(ctx.liveTurn === undefined ? {} : { liveTurn: ctx.liveTurn }),
        },
      )

      const tailReminder = await buildToolTailPageReminder(deps.sessionStore, ctx.sessionId)

      return {
        ok: true,
        sceneId: scene.id,
        provenance: scene.provenance,
        message: `已记录第一现场 ${scene.id}（provenance=${scene.provenance}）${tailReminder}`,
      }
    },

    async narrative_page_update(ctx, args) {
      const lastTurn = lastPageUpdateTurn.get(ctx.sessionId)
      if (lastTurn !== undefined && ctx.turn - lastTurn < PAGE_UPDATE_MIN_TURN_INTERVAL) {
        return {
          ok: true,
          deferred: true,
          chapterAppended: false,
          message: `已记下，距上次更新不足 ${String(PAGE_UPDATE_MIN_TURN_INTERVAL)} 轮，稍后合并`,
        }
      }

      // Validate optional chapter; invalid chapter is dropped without blocking the page write
      let validChapter: PageUpdateChapterArg | undefined
      let chapterDroppedReason: string | undefined
      if (args.chapter !== undefined) {
        const span = args.chapter.toTurn - args.chapter.fromTurn
        const titleTrimmed = args.chapter.title.trim()
        const pivotTrimmed = args.chapter.pivot.trim()
        if (
          !Number.isInteger(args.chapter.fromTurn) ||
          !Number.isInteger(args.chapter.toTurn) ||
          args.chapter.fromTurn < 0 ||
          span < 0 ||
          span > MAX_CHAPTER_TURN_SPAN
        ) {
          chapterDroppedReason = `章节跨度不合法（须 0 <= fromTurn <= toTurn 且 <= ${String(MAX_CHAPTER_TURN_SPAN)} 轮），已丢弃章节行`
        } else if (
          titleTrimmed.length === 0 ||
          pivotTrimmed.length === 0 ||
          titleTrimmed.length > MAX_CHAPTER_FIELD_CHARS ||
          pivotTrimmed.length > MAX_CHAPTER_FIELD_CHARS
        ) {
          chapterDroppedReason = `章节标题或转折超过 ${String(MAX_CHAPTER_FIELD_CHARS)} 字或为空，已丢弃章节行`
        } else {
          validChapter = args.chapter
        }
      }

      const patch: Partial<{ now: string; facts: string; open: string }> = {}
      if (args.now !== undefined) patch.now = redactSecrets(args.now)
      if (args.facts !== undefined) patch.facts = redactSecrets(args.facts)
      if (args.open !== undefined) patch.open = redactSecrets(args.open)

      if (Object.keys(patch).length > 0) {
        await deps.sessionStore.updatePage(ctx.sessionId, patch, {
          turn: ctx.turn,
          ...(ctx.sealedSnippets === undefined ? {} : { sealedSnippets: ctx.sealedSnippets }),
        })
      }

      let chapterAppended = false
      if (validChapter !== undefined) {
        const safeTitle = redactSecrets(validChapter.title)
        const safePivot = redactSecrets(validChapter.pivot)
        const titleLeak = detectSealedLeak(safeTitle, ctx.sealedSnippets)
        const pivotLeak = detectSealedLeak(safePivot, ctx.sealedSnippets)
        if (titleLeak !== null || pivotLeak !== null) {
          throw new SealedLeakError('sessionPage', titleLeak ?? pivotLeak ?? 'Sealed leak in chapter')
        }
        await deps.sessionStore.appendChapter(ctx.sessionId, {
          fromTurn: validChapter.fromTurn,
          toTurn: validChapter.toTurn,
          title: safeTitle,
          pivot: safePivot,
          ...(validChapter.claimIds === undefined ? {} : { claimIds: validChapter.claimIds }),
        })
        chapterAppended = true
      }

      lastPageUpdateTurn.set(ctx.sessionId, ctx.turn)
      if (Object.keys(patch).length > 0 && deps.onPageUpdated !== undefined) {
        await deps.onPageUpdated(ctx.sessionId, ctx.turn)
      }

      return {
        ok: true,
        deferred: false,
        chapterAppended,
        ...(chapterDroppedReason === undefined ? {} : { chapterDroppedReason }),
        message: chapterAppended
          ? '已按锚点更新本场工作页并追加章节记录'
          : chapterDroppedReason !== undefined
            ? `已更新本场工作页；${chapterDroppedReason}`
            : '已按锚点更新本场工作页',
      }
    },

    async memory_recall(ctx, args) {
      const trimmedQuery = args.query.trim()
      const tailReminder = await buildToolTailPageReminder(deps.sessionStore, ctx.sessionId)

      // Mode 1: Read current session's `facts` on demand
      if (trimmedQuery === SESSION_FACTS_QUERY) {
        const page = await deps.sessionStore.readPage(ctx.sessionId)
        const facts = page.sections.facts.trim()
        if (facts.length === 0) {
          return {
            ok: true,
            text: `本场暂无 facts 更正记录。${tailReminder}`,
            includedCount: 0,
            omittedCount: 0,
          }
        }
        const leak = detectSealedLeak(facts, ctx.sealedSnippets)
        if (leak !== null) {
          throw new SealedLeakError('recallPayload', leak)
        }
        return {
          ok: true,
          text: `【本场事实与更正 · facts】\n${facts}${tailReminder}`,
          includedCount: 1,
          omittedCount: 0,
        }
      }

      // Mode 2 (P1-2): Cross-session read-only borrowing (`query: "session:<nsId>"`)
      if (trimmedQuery.startsWith(SESSION_BORROW_PREFIX)) {
        const targetId = trimmedQuery.slice(SESSION_BORROW_PREFIX.length).trim()
        if (!isCanonicalNsSessionId(targetId) || !(await deps.sessionStore.hasSession(targetId))) {
          return {
            ok: true,
            text: `未找到可借阅的历史会话 "${targetId}"。${tailReminder}`,
            includedCount: 0,
            omittedCount: 0,
          }
        }

        const [meta, page, scenes] = await Promise.all([
          deps.sessionStore.getSessionMeta(targetId),
          deps.sessionStore.readPage(targetId),
          deps.sessionStore.listScenes(targetId),
        ])

        const lines: string[] = [
          `【跨会话借阅（只读）· ${meta.id}｜${meta.title}】`,
        ]
        if (page.sections.now.trim().length > 0) {
          lines.push(`此刻页 now：${page.sections.now.trim()}`)
        }
        if (page.sections.open.trim().length > 0) {
          lines.push(`未完 open：${page.sections.open.trim()}`)
        }
        if (page.sections.facts.trim().length > 0) {
          lines.push(`本场核对 facts：${page.sections.facts.trim()}`)
        }

        let includedScenes = 0
        let omittedScenes = 0
        for (const s of scenes) {
          const quotePart = s.quote !== undefined ? `｜原话：“${s.quote}”` : ''
          const sceneLine = `- [第 ${String(s.turn)} 轮 ${s.id}] ${s.title}：${s.body}${quotePart}`
          const candidate = [...lines, sceneLine].join('\n')
          if (estimateTokens(candidate) <= DEFAULT_TOOL_RECALL_BUDGET_TOKENS) {
            lines.push(sceneLine)
            includedScenes += 1
          } else {
            omittedScenes += 1
          }
        }
        if (omittedScenes > 0) {
          lines.push(`（另省略 ${String(omittedScenes)} 条超出预算的现场）`)
        }

        const text = lines.join('\n')
        const leak = detectSealedLeak(text, ctx.sealedSnippets)
        if (leak !== null) {
          throw new SealedLeakError('recallPayload', leak)
        }
        return {
          ok: true,
          text: `${text}${tailReminder}`,
          includedCount: 1 + includedScenes,
          omittedCount: omittedScenes,
        }
      }

      // Mode 3: Global keyword recall returning borrowing pointers + quotes + verified claims
      const [nodes, matchedClaims] = await Promise.all([
        deps.globalStore.recallMemories(trimmedQuery, {
          ...(args.include_cold === undefined ? {} : { includeCold: args.include_cold }),
          ...(ctx.projectSlug === undefined ? {} : { projectSlug: ctx.projectSlug }),
        }),
        deps.claimsStore !== undefined
          ? deps.claimsStore.recallClaims(trimmedQuery, {
              ...(args.include_cold === undefined ? {} : { includeCold: args.include_cold }),
              ...(ctx.projectSlug === undefined ? {} : { projectSlug: ctx.projectSlug }),
              limit: 4,
            })
          : Promise.resolve([]),
      ])

      const claimLines = matchedClaims.map((c) => {
        const refPart = c.evidenceRef !== undefined ? `｜依据：${c.evidenceRef}` : ''
        return `- [claim] (${c.originSessionId}) ${c.subjectKey} = ${c.value}：${c.statement}${refPart}`
      })
      const claimBlock =
        claimLines.length > 0 ? `【已核对判断 · claims】\n${claimLines.join('\n')}` : ''
      const claimTokens = claimBlock.length > 0 ? estimateTokens(claimBlock) : 0
      const memoryBudget = Math.max(200, DEFAULT_TOOL_RECALL_BUDGET_TOKENS - claimTokens)

      const assembled = assembleRecallPayload(nodes, {
        budgetTokens: memoryBudget,
        ...(ctx.preset === undefined ? {} : { preset: ctx.preset }),
        ...(ctx.sealedSnippets === undefined ? {} : { sealedSnippets: ctx.sealedSnippets }),
      })

      const combinedParts = [claimBlock, assembled.text].filter((p) => p.length > 0)
      const baseText =
        combinedParts.length > 0 ? combinedParts.join('\n\n') : '未检索到匹配的跨会话记忆或判断。'
      const leak = detectSealedLeak(baseText, ctx.sealedSnippets)
      if (leak !== null) {
        throw new SealedLeakError('recallPayload', leak)
      }
      return {
        ok: true,
        text: `${baseText}${tailReminder}`,
        includedCount: assembled.includedCount + matchedClaims.length,
        omittedCount: assembled.omittedCount,
      }
    },

    async narrative_consolidate(ctx, args) {
      if (deps.consolidator === undefined) {
        return {
          ok: false,
          status: 'unavailable',
          promotedThroughTurn: 0,
          horizonDecision: 'unchanged',
          memoriesCreatedCount: 0,
          claimsUpdated: 0,
          message: '整理器未就绪，暂时无法执行全局沉淀。',
        }
      }
      if (!isCanonicalNsSessionId(ctx.sessionId) || !(await deps.sessionStore.hasSession(ctx.sessionId))) {
        return {
          ok: false,
          status: 'missing_session',
          promotedThroughTurn: 0,
          horizonDecision: 'unchanged',
          memoriesCreatedCount: 0,
          claimsUpdated: 0,
          message: `未找到当前会话 "${ctx.sessionId}"，无法执行整理。`,
        }
      }

      const report = await deps.consolidator.consolidateSession(ctx.sessionId, {
        ...(args?.force === true ? { force: true } : {}),
      })
      const ok = report.status === 'completed' || report.status === 'no_change'
      if (ok && deps.onPostConsolidate !== undefined) {
        await deps.onPostConsolidate(ctx.sessionId, report.promotedThroughTurn)
      }

      const warnSuffix =
        report.warnings.length > 0 ? `；提示：${report.warnings.slice(0, 2).join(' / ')}` : ''
      const message =
        report.status === 'completed'
          ? `已完成增量整理（游标推进至第 ${String(report.promotedThroughTurn)} 轮；Horizon=${report.horizonDecision}；新增手记 ${String(report.memoriesCreated.length)} 条；更新判断 ${String(report.claimsUpdated)} 条）${warnSuffix}`
          : report.status === 'no_change'
            ? `本场暂无须改写的新变化（status=no_change，游标第 ${String(report.promotedThroughTurn)} 轮）${warnSuffix}`
            : `整理未完成（status=${report.status}）${warnSuffix}`

      return {
        ok,
        status: report.status,
        promotedThroughTurn: report.promotedThroughTurn,
        horizonDecision: report.horizonDecision,
        memoriesCreatedCount: report.memoriesCreated.length,
        claimsUpdated: report.claimsUpdated,
        message,
      }
    },
  }
}
