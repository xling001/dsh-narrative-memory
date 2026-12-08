/**
 * Persona linguistic fingerprint, immutable Writing Floor Contract,
 * scene-aware memory quotas, and DSH background reasoning throttle defaults.
 */

import type { MemoryKind } from '../paths.js'
import type {
  GlobalNarrativeStyle,
  ReasoningThrottlePolicy,
  ScenePreset,
  SceneQuota,
  WritingFloorContract,
} from './types.js'

/**
 * Default Writing Floor Contract (4–5 affirmative lines, NEVER truncated, always
 * placed at the very start of standing injection so sentence-level structure and
 * narrative atmosphere carry continuity across segmented sessions).
 */
export const DEFAULT_WRITING_FLOOR_CONTRACT: WritingFloorContract = {
  lines: [
    '表达落回具体的动作、体感与真实细节：句子本身的结构和节奏承载着熟悉感，自然直说胜过套话排比。',
    '把历史记忆当作静默在侧的候选底色：优先用省去解释的默契与贴合节奏来体现熟悉，不必刻意宣告“我记得”。',
    '以诚实为底色：拿不准或缺乏原始依据时坦然说明，有实质变化才落笔，允许留白与“不必改”。',
    '同一支笔应对不同场景：工程与法务场合干脆利落、证据先行；陪伴与写作场合留住人的体温与细微起伏。',
  ],
}

export const DEFAULT_NO_CHANGE_REMINDER_THRESHOLD = 5

/**
 * Default Global Narrative Style (`Global/narrative-persona.json`, Phase 2.10):
 * Affirmative guidance led + 3 focused contrast examples (CCFLASH-style:
 * clear positive orientation with targeted contrast anchors).
 */
export const DEFAULT_NARRATIVE_STYLE: GlobalNarrativeStyle = {
  version: 3,
  userReferenceLabel: '她',
  writingFloor: DEFAULT_WRITING_FLOOR_CONTRACT,
  contrastExamples: [
    {
      aspect: '动作与现场落点',
      prefer: '改完 paths.ts 那一刻你明显松了口气，连打字都慢回来了。',
      avoid: '总而言之，这是一次充满意义与成长的深刻对话。',
      why: '把重心落在具体动作与细节里，温度自然浮出来，不做空泛升华。',
    },
    {
      aspect: '坦诚自我修正',
      prefer: '之前我以为目录没建，核对日志后才发现是采样吞了一行，现在已经改过来了。',
      avoid: '我深表歉意，之前的记录存在严重偏差，现已全面更正。',
      why: '发现旧判断有误时直截了当说清事实，不演致歉也不套固定模板。',
    },
    {
      aspect: '第一人称在场感',
      prefer: '我先把今天这一页记在最前面，免得下次醒来又顺着旧思路走偏。',
      avoid: '本系统已在记忆库中检索到先前关于构建流程的历史上下文。',
      why: '用真实的第一人称作者口吻写独白，句子本身就能带出同一个人的氛围。',
    },
  ],
}

/** Backward-compatible export alias. */
export const DEFAULT_PERSONA_FINGERPRINT: GlobalNarrativeStyle = DEFAULT_NARRATIVE_STYLE

/**
 * Scene-aware memory quotas (Principle 8 & Architecture Chapter 4.3).
 * Controls form quotas deterministically instead of vague "association strength".
 */
export const SCENE_QUOTAS: Readonly<Record<ScenePreset, SceneQuota>> = {
  engineering: {
    preset: 'engineering',
    label: '工程预设',
    primaryKinds: ['note'],
    maxPerConsolidation: {
      note: 6,
      verbatim: 1,
      habit: 1,
      motif: 1,
      gap: 0,
      repressed: 1,
      dream: 0,
    },
    dreamEnabled: false,
    allowCompactHorizon: true,
    associationWeight: 'low',
  },
  legal: {
    preset: 'legal',
    label: '法务预设',
    primaryKinds: ['note'],
    maxPerConsolidation: {
      note: 6,
      verbatim: 1,
      habit: 1,
      motif: 0,
      gap: 0,
      repressed: 1,
      dream: 0,
    },
    dreamEnabled: false,
    allowCompactHorizon: true,
    associationWeight: 'low',
  },
  companion: {
    preset: 'companion',
    label: '陪伴预设',
    primaryKinds: ['verbatim', 'habit', 'motif'],
    maxPerConsolidation: {
      verbatim: 3,
      habit: 2,
      motif: 2,
      note: 2,
      gap: 0,
      repressed: 1,
      dream: 1,
    },
    dreamEnabled: true,
    allowCompactHorizon: false,
    associationWeight: 'high',
  },
  writing: {
    preset: 'writing',
    label: '写作预设',
    primaryKinds: ['verbatim', 'motif', 'habit'],
    maxPerConsolidation: {
      verbatim: 3,
      motif: 2,
      habit: 2,
      note: 2,
      gap: 0,
      repressed: 1,
      dream: 1,
    },
    dreamEnabled: true,
    allowCompactHorizon: false,
    associationWeight: 'high',
  },
  general: {
    preset: 'general',
    label: '通用预设',
    primaryKinds: ['note', 'verbatim', 'habit'],
    maxPerConsolidation: {
      note: 3,
      verbatim: 2,
      habit: 1,
      motif: 1,
      gap: 0,
      repressed: 1,
      dream: 1,
    },
    dreamEnabled: true,
    allowCompactHorizon: false,
    associationWeight: 'medium',
  },
  unknown: {
    preset: 'unknown',
    label: '未识别预设（保守降级）',
    primaryKinds: ['note', 'verbatim'],
    maxPerConsolidation: {
      note: 3,
      verbatim: 1,
      habit: 1,
      motif: 1,
      gap: 0,
      repressed: 1,
      dream: 0,
    },
    dreamEnabled: false,
    allowCompactHorizon: true,
    associationWeight: 'low',
  },
}

/**
 * DSH background LLM reasoning throttle defaults (Platform Red Line #3):
 * Prevents reasoning models with `reasoningEffort: high` from exhausting
 * output tokens on thinking before emitting structured prose/JSON.
 */
export const REASONING_THROTTLE_DEFAULTS: ReasoningThrottlePolicy = {
  reasoningEffort: 'low',
  maxThinkingBudget: 1024,
  minOutputTokens: 12_000,
}

/** Retrieve the scene quota for a preset (falling back to `general`). */
export function getSceneQuota(preset: ScenePreset = 'general'): SceneQuota {
  return SCENE_QUOTAS[preset]
}

/** Check whether a memory kind is permitted under the active scene preset. */
export function isKindAllowedForPreset(kind: MemoryKind, preset: ScenePreset): boolean {
  const quota = getSceneQuota(preset)
  if (kind === 'dream' && !quota.dreamEnabled) return false
  return quota.maxPerConsolidation[kind] > 0
}

/** Render the immutable Writing Floor Contract for standing prompt injection. */
export function renderWritingFloorContract(
  contract: WritingFloorContract = DEFAULT_WRITING_FLOOR_CONTRACT,
): string {
  const cleanLines = contract.lines.map((line) => line.trim()).filter((line) => line.length > 0)
  if (cleanLines.length === 0) {
    throw new Error('WritingFloorContract must contain at least one non-empty line')
  }
  return ['【写作底线契约】', ...cleanLines.map((line) => `- ${line}`)].join('\n')
}

/**
 * Render affirmative style guidance + compact contrast examples from
 * `GlobalNarrativeStyle` for background consolidation prompts (Phase 2.10).
 */
export function renderStyleGuidancePrompt(
  style: GlobalNarrativeStyle = DEFAULT_NARRATIVE_STYLE,
): string {
  const floorLines = style.writingFloor.lines
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => `- ${line}`)
  const exampleLines = style.contrastExamples.slice(0, 3).map(
    (ex) => `- 【${ex.aspect}】好写法：「${ex.prefer}」｜避开：「${ex.avoid}」`,
  )
  return [
    '【这支笔的写法与质感】',
    ...floorLines,
    ...(exampleLines.length > 0 ? ['参考对照：', ...exampleLines] : []),
  ].join('\n')
}

/**
 * Render affirmative consolidation orientation enriched with active scene preset
 * boundaries (Phase 2.10: affirmative guidance over bureaucratic prohibitions).
 */
export function renderConsolidationRulesPrompt(
  preset: ScenePreset = 'general',
  style: GlobalNarrativeStyle = DEFAULT_NARRATIVE_STYLE,
): string {
  const quota = getSceneQuota(preset)
  const sceneLine = quota.allowCompactHorizon
    ? `当前为${quota.label}：以干脆可核为主，verbatim ≤ ${String(quota.maxPerConsolidation.verbatim)}，motif ≤ ${String(quota.maxPerConsolidation.motif)}。`
    : `当前为${quota.label}：留住人的体温与细微起伏，verbatim ≤ ${String(quota.maxPerConsolidation.verbatim)}，motif ≤ ${String(quota.maxPerConsolidation.motif)}。`

  return [
    renderStyleGuidancePrompt(style),
    '落笔节奏：',
    '1. 有实质推进或视角转变时顺着上一页往下写；若本批平淡无波，坦然返回「no_change」留白。',
    '2. 发现旧判断被新对话或工具证据推翻时，先坦诚旧想法、再落新事实，用自然口吻直说即可。',
    '3. 按语态与证据选形态：原话/工具现场进 verbatim，多场反复出现的规律进 habit，能把几处旧片段织成线的进 motif。',
    `4. 场景尺度：${sceneLine}`,
  ].join('\n')
}
