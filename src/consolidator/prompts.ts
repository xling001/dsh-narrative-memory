/**
 * Focused step-wise prompts for M5 Consolidator (P1-1: never overload one
 * prompt with 20 grammars; each step sees only its own narrow contract).
 */

import type {
  AuditJournalEntry,
  GlobalMemoryRecord,
  HorizonDoc,
  PortraitDoc,
  VerificationChecklistItem,
} from '../global-store/types.js'
import { getLinguisticRule } from '../linguistics/constitution.js'
import {
  DEFAULT_NARRATIVE_STYLE,
  DEFAULT_NO_CHANGE_REMINDER_THRESHOLD,
  getSceneQuota,
  renderConsolidationRulesPrompt,
  renderStyleGuidancePrompt,
} from '../linguistics/persona.js'
import type { GlobalNarrativeStyle, ScenePreset } from '../linguistics/types.js'
import type { SceneRecord, SessionMeta, TurnRecord } from '../session-store/types.js'
import type { Step1ClaimsOutput } from './types.js'

export const PROMPT_VERSION = 'v2.1.0'

const EXCERPT_MID_MARKER = '\n…（中略）…\n'

/** Head+tail excerpt truncation ONLY for LLM consolidation display (never stored in raw turns.jsonl). */
export function clipExcerptForPrompt(text: string, maxChars = 600): string {
  const trimmed = text.trim()
  if (trimmed.length <= maxChars) return trimmed
  const avail = maxChars - EXCERPT_MID_MARKER.length
  const head = Math.ceil(avail * 0.6)
  const tail = avail - head
  return `${trimmed.slice(0, head)}${EXCERPT_MID_MARKER}${trimmed.slice(trimmed.length - tail)}`
}

function renderSessionEvidenceBlock(
  meta: SessionMeta,
  turns: readonly TurnRecord[],
  scenes: readonly SceneRecord[],
): string {
  const lines: string[] = [
    `会话：${meta.id}（项目：${meta.projectSlug}，预设：${meta.preset}，标题：${meta.title}）`,
  ]
  if (scenes.length > 0) {
    lines.push('\n【本场第一现场】')
    for (const s of scenes) {
      const q = s.quote !== undefined ? ` | 原话：“${s.quote}”` : ''
      const t = s.toolRef !== undefined ? ` | 工具：${s.toolRef}` : ''
      lines.push(`- ${s.id}（第 ${String(s.turn)} 轮，provenance=${s.provenance}${q}${t}）：${s.body}`)
    }
  }
  if (turns.length > 0) {
    lines.push('\n【本场零 LLM 确定性原始轮次】')
    for (const t of turns.slice(-24)) {
      const acts = t.actions !== undefined && t.actions.length > 0 ? ` | 工具：[${t.actions.join(', ')}]` : ''
      lines.push(`- ${t.turnId}（第 ${String(t.turn)} 轮${acts}）`)
      lines.push(`  用户：${clipExcerptForPrompt(t.userText, 800)}`)
      lines.push(`  助手：${clipExcerptForPrompt(t.assistantText, 500)}`)
    }
  }
  return lines.join('\n')
}

/** Step 1: Code-extracted verification checklist & normalized claims prompt. */
export function buildStep1ClaimsPrompt(input: {
  meta: SessionMeta
  turns: readonly TurnRecord[]
  scenes: readonly SceneRecord[]
  legalEntityPool: readonly string[]
  existingAttributesByEntity: Readonly<Record<string, readonly string[]>>
  checklist: readonly VerificationChecklistItem[]
}): { system: string; user: string } {
  const system = [
    '你正在做本场对话结束后的「事实与可核验判断（claims）整理」。',
    '这一步只核对长期成立的事实与决定，保持清晰、克制、客观。',
    '整理要点：',
    '1. entity 取自下方给定的合法实体池，attribute 优先沿用存量 snake_case 键名；',
    '2. 标为 provenance="original" 的判断，需附上非空 evidenceRef（原话摘录或工具回执）及对应 originTurnId；',
    '3. 瞬时报错、工具开关或某次运行状态（如 *_status / *_state / status）以及阶段进度、版本号与短期调试状态只留会话此刻页与项目文档，不进全局记忆；',
    '4. 若新证据推翻了旧判断，设 action="supersede"，用自然直白的话写清 correctionNote；',
    '5. 本场若无新判断或翻案，直接返回 {"claimUpdates":[]}。',
    '只输出严格 JSON：{"claimUpdates":[{entity,attribute,value,statement,provenance,originTurnId?,originSceneIds?,evidenceRef?,action?,correctionNote?,binding?}]}',
  ].join('\n')

  const attrLines = Object.entries(input.existingAttributesByEntity).map(
    ([ent, attrs]) => `- ${ent}: [${attrs.join(', ')}]`,
  )
  const checklistLines =
    input.checklist.length === 0
      ? ['（当前无待核对既有判断）']
      : input.checklist.map((item) => `- (${item.claimId}) ${item.promptQuestion}`)

  const user = [
    `【合法实体池】\n${input.legalEntityPool.join(', ')}`,
    `【存量属性词表（优先复用）】\n${attrLines.length > 0 ? attrLines.join('\n') : '（暂无）'}`,
    `【待核对既有判断清单（逐条检查是否被本场证据推翻）】\n${checklistLines.join('\n')}`,
    renderSessionEvidenceBlock(input.meta, input.turns, input.scenes),
  ].join('\n\n')

  return { system, user }
}

/** Step 2: Horizon L3 rewrite-or-no_change prompt (affirmative one-pen guidance + dual-anchor season-only). */
export function buildStep2HorizonPrompt(input: {
  meta: SessionMeta
  turns: readonly TurnRecord[]
  scenes: readonly SceneRecord[]
  currentHorizon: HorizonDoc | null
  latestHumanDiff: AuditJournalEntry | null
  step1Result: Step1ClaimsOutput
  /** Active sessions from other projects within the last 72h (P0-2 multi-project guard). */
  otherActiveProjectSessions?: readonly string[]
  /** Authentic local turn count of this session (short sessions < 6 turns prefer no_change). */
  sessionLocalTurnCount?: number
  /** Global narrative style (writing floor + contrast examples, Phase 2.10). */
  narrativeStyle?: GlobalNarrativeStyle
}): { system: string; user: string } {
  const horizonRule = getLinguisticRule('horizon')
  const system = [
    '你正在以第一人称「我」整理自己的 L3 此刻视界（Horizon · 本季主线）。',
    `句法与语态：人称=${horizonRule.personRule}；时态=${horizonRule.tenseVoiceRule}。`,
    '结构约定：Horizon 分为「常驻底盘（仅人类可改，只读参照）」与「本季主线（由你更新）」。若 decision="rewrite"，body 只写「本季主线」正文，保留多项目并行脉络，不重复常驻底盘。',
    '视角诚实：多项目并行或不足 6 轮的短会话优先 no_change；阶段进度、版本号与短期调试状态只留会话此刻页与项目文档，不进全局记忆；若下方没有人类改页 diff，描述调整时以「我」为主语（如「我把这段收紧了」），不替对方虚构改删这页的动作。',
    renderConsolidationRulesPrompt(input.meta.preset, input.narrativeStyle ?? DEFAULT_NARRATIVE_STYLE),
    '只输出严格 JSON：{"decision":"no_change"|"rewrite","reason":"简述理由","body":"若 rewrite 则给「本季主线」正文（工程预设可更精炼）"}',
  ].join('\n')

  const parts: string[] = []
  const standingText = input.currentHorizon?.standing?.trim() ?? ''
  const seasonText = input.currentHorizon?.season?.trim() ?? input.currentHorizon?.body?.trim() ?? ''

  if (standingText.length > 0) {
    parts.push(`【常驻底盘（人类专属只读区，严禁覆写）】\n${standingText}`)
  }
  parts.push(
    `【上一版 · 本季主线（可更新区）】\n${seasonText.length > 0 ? seasonText : '（尚为空白）'}`,
  )

  if (input.latestHumanDiff !== null) {
    parts.push(
      `【重要：人类刚刚亲手微调了上一页 Horizon】\n改动 diff：\n${input.latestHumanDiff.diffSummary}\n请仔细体会对方收掉或留下的分寸，再决定保持不动（no_change）或顺着往下接。`,
    )
  } else {
    parts.push(
      '【核实说明】本轮没有人类修改上一页 Horizon 的 diff 记录；严禁替用户主张任何改/删/剪短动作，需要表述调整时必须以「我」为主语。',
    )
  }

  const otherActive = input.otherActiveProjectSessions ?? []
  if (otherActive.length > 0) {
    parts.push(
      `【近 72 小时并行活跃的其他项目会话（多项目并行，严禁把整页覆写成单一会话回信）】\n${otherActive.map((line) => `- ${line}`).join('\n')}`,
    )
  }

  if (input.sessionLocalTurnCount !== undefined && input.sessionLocalTurnCount < 6) {
    parts.push(
      `【短会话提示】本场目前仅有 ${String(input.sessionLocalTurnCount)} 条本场轮次（不足 6 轮），如无重大跨项目主线转向，默认优先输出 no_change。`,
    )
  }

  const streak = input.currentHorizon?.consecutiveNoChangeCount ?? 0
  if (streak >= DEFAULT_NO_CHANGE_REMINDER_THRESHOLD) {
    parts.push(
      `【温和提醒】上一页已连续 ${String(streak)} 次保持「不必改」。请回看近期是否已有值得落笔的累积变化（仅提醒，若仍无变化依然可以合法输出 no_change）。`,
    )
  }

  if (input.step1Result.claimUpdates.length > 0) {
    parts.push(
      `【第一步核对后的判断变动】\n${input.step1Result.claimUpdates.map((u) => `- [${u.action ?? 'add'}] ${String(u.entity)}::${String(u.attribute)} = ${String(u.value)}（${String(u.statement)}）`).join('\n')}`,
    )
  }

  parts.push(renderSessionEvidenceBlock(input.meta, input.turns, input.scenes))
  return { system, user: parts.join('\n\n') }
}

/** Step 3: Preset-bounded memory & Portrait extraction prompt (Phase 2.10: affirmative style + exact field schema + rich excerpts). */
export function buildStep3MemoriesPrompt(input: {
  meta: SessionMeta
  turns: readonly TurnRecord[]
  scenes: readonly SceneRecord[]
  currentPortrait: PortraitDoc | null
  existingMemories: readonly GlobalMemoryRecord[]
  narrativeStyle?: GlobalNarrativeStyle
}): { system: string; user: string } {
  const preset: ScenePreset = input.meta.preset
  const quota = getSceneQuota(preset)
  const allowedKinds = (['note', 'verbatim', 'habit', 'motif', 'repressed'] as const).filter(
    (k) => quota.maxPerConsolidation[k] > 0,
  )

  const kindGuide = allowedKinds.map((k) => {
    const r = getLinguisticRule(k)
    return `- ${k}（上限 ${String(quota.maxPerConsolidation[k])} 条）：${r.personRule}；${r.tenseVoiceRule}；${r.hardDiscipline}`
  })

  const system = [
    '你正在以同一支笔整理本场值得跨会话留存的手记，以及观察画像 Portrait。',
    renderStyleGuidancePrompt(input.narrativeStyle ?? DEFAULT_NARRATIVE_STYLE),
    `当前场景（${quota.label}）可写形态与上限：`,
    ...kindGuide,
    'Portrait 写法：用可换人称的观察句，只提炼对面用户（对方）跨项目稳定的协作姿态、做法与判断顺序（不写具体项目名或履历句，严禁把助手自己当轮的回答动作记成用户习惯）；全文 ≤5 段，超出时合并同类项、不得净增；近期状态行可附 `<!-- seen:YYYY-MM-DD -->`，无变化设 changed=false。',
    '边界：阶段进度、版本号与短期调试状态只留会话此刻页与项目文档，不进全局记忆。',
    '字段准确对应：',
    '- verbatim（标 original 时）：必带 originTurnIds（如 ["turn-18"]）与原料中真实存在的 quote（或 toolRef）；',
    '- habit：必带 ≥2 条独立 evidenceIds 与 ≥2 个真实存在的不同 evidenceSessionIds；',
    '- motif：必带 motifSources: [{"sourceId":"<存量手记id>","clause":"<降级从句>"}] 与自然流畅的完整 body；',
    '- 允许全部留空（{"memories":[],"portraitUpdate":{"changed":false}}），有真正价值才落笔。',
    '只输出严格 JSON：{"memories":[{"kind":"verbatim|note|habit|motif","title":"...","body":"...","provenance":"original|derived","originTurnIds?":["turn-1"],"originSceneIds?":[],"quote?":"...","toolRef?":"...","evidenceIds?":[],"evidenceSessionIds?":[],"motifSources?":[{"sourceId":"...","clause":"..."}],"binding?":"session|project|detached","tinted?":false,"tones?":[]}],"portraitUpdate":{"changed":boolean,"body?":"...","reason?":"..."}}',
  ].join('\n')

  const existingSummary =
    input.existingMemories.length === 0
      ? '（暂无存量手记）'
      : input.existingMemories
          .slice(0, 12)
          .map((m) => {
            const toneTag = m.tones.length > 0 ? `｜质感:${m.tones.join('/')}` : ''
            const excerpt = m.body.replace(/\s+/g, ' ').trim().slice(0, 80)
            return `- ${m.id} [${m.kind}] (${m.originSessionId}${toneTag}) ${m.title}：${excerpt}`
          })
          .join('\n')

  const user = [
    `【当前 Portrait】\n${input.currentPortrait?.body || '（暂无）'}`,
    `【相关与近期存量活跃手记（供 motif 消化引用 sourceId 或 habit 跨会话佐证）】\n${existingSummary}`,
    renderSessionEvidenceBlock(input.meta, input.turns, input.scenes),
  ].join('\n\n')

  return { system, user }
}

/** Robustly extract a JSON object from LLM text (handles optional ```json fences). */
export function extractJsonObject<T>(rawText: string): T {
  const trimmed = rawText.trim()
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)
  const candidate = fenced !== null ? fenced[1]!.trim() : trimmed
  const firstBrace = candidate.indexOf('{')
  const lastBrace = candidate.lastIndexOf('}')
  if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) {
    throw new Error('Model response did not contain a valid JSON object')
  }
  const slice = candidate.slice(firstBrace, lastBrace + 1)
  return JSON.parse(slice) as T
}
