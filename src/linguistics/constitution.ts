/**
 * Linguistic Constitution (Architecture Chapter 3.1 & Eight Principles):
 * Defines every memory construct by Person × Tense/Voice × Syntax rather than
 * loose content tags, plus time-coordinate helpers and the improved two-step
 * motif digestion protocol.
 */

import type {
  HorizonOutcome,
  LinguisticConstructId,
  LinguisticRuleSpec,
  MotifDigestionInput,
  MotifDigestionResult,
} from './types.js'

export const LINGUISTIC_CONSTITUTION: Readonly<Record<LinguisticConstructId, LinguisticRuleSpec>> = {
  // ── A. Single-Session Layer ────────────────────────────────────────────────
  'page.now': {
    id: 'page.now',
    layer: 'session',
    label: '此刻页 · now（此刻在场）',
    personRule: '强第一人称（不可换「你」）',
    personReversibility: 'irreversible_first_person',
    tenseVoiceRule: '现在进行体 + 最多 1 跳近过去转折',
    syntaxRule: '显式维护注意力三项：主线 / 分岔 / 搁置',
    hardDiscipline: '覆写不追加，全页 ≤ 400 字；注入时附防自我强化框架语',
    length: { maxChars: 400, description: '全页 ≤ 400 字' },
    allowsEmptyOrNoChange: true,
    writePermission: 'overwrite_by_anchor',
  },
  'page.facts': {
    id: 'page.facts',
    layer: 'session',
    label: '此刻页 · facts（本场事实与更正）',
    personRule: '弱人称客观陈述',
    personReversibility: 'weak_objective',
    tenseVoiceRule: '一般现在时 / 结果完成体',
    syntaxRule: '强制带轮次前缀（例：（第 41 轮：误以为…；实际…，已核对））',
    hardDiscipline: '覆写不追加；默认不灌入每轮常驻上下文，按需读或核对',
    length: { maxChars: 400, description: '与此刻页共享精炼篇幅，按需核对' },
    allowsEmptyOrNoChange: true,
    writePermission: 'overwrite_by_anchor',
  },
  'page.open': {
    id: 'page.open',
    layer: 'session',
    label: '此刻页 · open（本场未完）',
    personRule: '隐性第一人称',
    personReversibility: 'natural_first_person',
    tenseVoiceRule: '未完成体 / 将来指向',
    syntaxRule: '短句列出待闭环事项，完成即划销',
    hardDiscipline: '覆写不追加；随此刻页 now 一同注入动态尾段',
    length: { maxChars: 240, description: '精炼未完清单' },
    allowsEmptyOrNoChange: true,
    writePermission: 'overwrite_by_anchor',
  },
  chapters: {
    id: 'chapters',
    layer: 'session',
    label: '章节轨（chapters.jsonl）',
    personRule: '客观事件语态',
    personReversibility: 'weak_objective',
    tenseVoiceRule: '完成事件记录体',
    syntaxRule: '{fromTurn, toTurn, title, pivot, claimIds}；只写事件与转折，不写判断',
    hardDiscipline: '每 ~20 轮追加一行（≤ 80 字），解决长会话套娃与提炼定位',
    length: { maxChars: 80, description: '每行摘要 ≤ 80 字' },
    allowsEmptyOrNoChange: true,
    writePermission: 'append_only',
  },
  scene: {
    id: 'scene',
    layer: 'session',
    label: '第一现场（scenes/*.md）',
    personRule: '自然第一人称',
    personReversibility: 'natural_first_person',
    tenseVoiceRule: '特定过去完成体',
    syntaxRule: '具体情境状语 + 动作主句 + 原话/真实工具操作依据',
    hardDiscipline: '只增不改（全系统唯一不可再生原料）',
    length: { minChars: 10, maxChars: 600, description: '现场记录，常驻捕获建议 ≤ 80 字或精简现场' },
    allowsEmptyOrNoChange: true,
    writePermission: 'append_only',
  },

  // ── B. Project Climate Layer ───────────────────────────────────────────────
  climate: {
    id: 'climate',
    layer: 'project',
    label: '项目气候（narrative-climate-*.md）',
    personRule: '不可换人称（这里 / 用户称谓参数 / 我）',
    personReversibility: 'fixed_triad_climate',
    tenseVoiceRule: '恒常现状体（禁写时间叙事「那天」「昨晚」）',
    syntaxRule: '固定三栏：这里的坑 / <称谓>的节奏 / 我的语气（称谓可配置，锚点恒定）',
    hardDiscipline: '全篇 150–250 字；写气候不写规矩，不与 AGENTS.md 重复',
    length: { minChars: 150, maxChars: 250, description: '全篇 150–250 字' },
    allowsEmptyOrNoChange: true,
    writePermission: 'overwrite_by_anchor',
  },

  // ── C. Global Layer (L3 Horizon, Portrait, and 7 Native Memory Kinds) ─────
  horizon: {
    id: 'horizon',
    layer: 'global',
    label: 'L3 Horizon（此刻视界）',
    personRule: '不可换人称（换「我」为「你」句子即崩）',
    personReversibility: 'irreversible_first_person',
    tenseVoiceRule: '现在进行体 + 最多 1 跳过去完成对照',
    syntaxRule: '有实质变化才回应上一页；无变化可合法输出「不必改」',
    hardDiscipline: '定长 350–600 字（工程预设允许更干更短）；更早演进归 journal',
    length: { minChars: 350, maxChars: 600, description: '定长 350–600 字（无变化可输出不必改）' },
    allowsEmptyOrNoChange: true,
    writePermission: 'overwrite_only',
  },
  portrait: {
    id: 'portrait',
    layer: 'global',
    label: 'Portrait（我眼里的你）',
    personRule: '必须可换人称（禁用「我记得」「那天我」等回忆独白）',
    personReversibility: 'reversible_observer',
    tenseVoiceRule: '稳态底色用恒常一般现在时；近况气象用限时进行体（14 天 TTL 自动淡出）',
    syntaxRule: '跨项目性格底色 + 近 14 天整体气象，观察而非独白',
    hardDiscipline: '严防与 L3 复述，严防与项目气候「她的节奏」混写',
    length: { maxChars: 500, description: '凝练观察画像' },
    allowsEmptyOrNoChange: true,
    writePermission: 'overwrite_only',
  },
  verbatim: {
    id: 'verbatim',
    layer: 'global',
    label: 'verbatim（第一现场）',
    personRule: '自然第一人称',
    personReversibility: 'natural_first_person',
    tenseVoiceRule: '特定过去完成体',
    syntaxRule: '时空状语 + 现场动作 + 至少一句直接引语/现场原话或真实工具证据',
    hardDiscipline: '无原话（quote）且无真实工具证据（toolRef）直接降级为 note',
    length: { minChars: 12, maxChars: 600, description: '具象现场片断' },
    allowsEmptyOrNoChange: true,
    writePermission: 'managed_entity',
  },
  note: {
    id: 'note',
    layer: 'global',
    label: 'note（事实与判断）',
    personRule: '弱人称客观陈述',
    personReversibility: 'weak_objective',
    tenseVoiceRule: '极简主谓宾一般现在时 / 结果完成体',
    syntaxRule: '去比喻；可核验判断同步落入 claims，推翻时留「原来这么以为，后来发现不是」',
    hardDiscipline: '事实与意义分离，严禁拿未核实故事覆盖工具证据',
    length: { minChars: 8, maxChars: 400, description: '简明客观陈述' },
    allowsEmptyOrNoChange: true,
    writePermission: 'managed_entity',
  },
  habit: {
    id: 'habit',
    layer: 'global',
    label: 'habit（惯常纹理）',
    personRule: '经验观察体',
    personReversibility: 'reversible_observer',
    tenseVoiceRule: '条件/时间状语从句 + 惯常主句（「每当…，往往…」）',
    syntaxRule: '描述跨多次出现形成的稳定倾向，不以单次事件下“总是”断语',
    hardDiscipline: '须有来自 ≥ 2 个不同 sessionId 的独立 original 来处，不足则自动降级为 note',
    length: { minChars: 10, maxChars: 350, description: '惯常纹理陈述' },
    allowsEmptyOrNoChange: true,
    writePermission: 'managed_entity',
  },
  motif: {
    id: 'motif',
    layer: 'global',
    label: 'motif（织线 / 消化器官）',
    personRule: '自省第一人称',
    personReversibility: 'irreversible_first_person',
    tenseVoiceRule: '跨时间对照 / 虚拟类比体',
    syntaxRule: '改良两步消化协议：结构化 sources[{sourceId, clause}] + 自然流淌完整 body',
    hardDiscipline: 'digestedIds 仅认代码校验通过的 sources[].sourceId；禁为好看硬造因果',
    length: { minChars: 20, maxChars: 500, description: '跨时间织线段落' },
    allowsEmptyOrNoChange: true,
    writePermission: 'managed_entity',
  },
  gap: {
    id: 'gap',
    layer: 'global',
    label: 'gap（诚实空白）',
    personRule: '诚实第一人称',
    personReversibility: 'natural_first_person',
    tenseVoiceRule: '未完成 / 中断体',
    syntaxRule: '仅标时间跨度与留白，禁脑补谓语宾语',
    hardDiscipline: '承接“忘了的”与“吸收不进叙事的”，空白不需要解释',
    length: { minChars: 6, maxChars: 240, description: '克制留白说明' },
    allowsEmptyOrNoChange: true,
    writePermission: 'managed_entity',
  },
  repressed: {
    id: 'repressed',
    layer: 'global',
    label: 'repressed（静默封存）',
    personRule: '被动 / 无主语余韵体',
    personReversibility: 'passive_subjectless',
    tenseVoiceRule: '当下体感状语余韵',
    syntaxRule: '仅留当下体感状语，省去触发宾语与原话',
    hardDiscipline: '原话物理锁入 Global/Sealed/，永不入检索与 prompt',
    length: { minChars: 6, maxChars: 200, description: '无主语体感余韵' },
    allowsEmptyOrNoChange: true,
    writePermission: 'managed_entity',
  },
  dream: {
    id: 'dream',
    layer: 'global',
    label: 'dream（梦境回响）',
    personRule: '漂浮第一人称',
    personReversibility: 'floating_first_person',
    tenseVoiceRule: '非现实条件 / 虚拟式（仿佛 / 像是 / 并非实事）',
    syntaxRule: '显式保留非实事虚拟锚词，禁断言式完成体（如「我记得那天」）',
    hardDiscipline: '工程 / 法务预设默认关闭',
    length: { minChars: 12, maxChars: 400, description: '虚拟回响片段' },
    allowsEmptyOrNoChange: true,
    writePermission: 'managed_entity',
  },
}

/** Retrieve the constitution rule specification for any construct. */
export function getLinguisticRule(id: LinguisticConstructId): LinguisticRuleSpec {
  return LINGUISTIC_CONSTITUTION[id]
}

// ── Time Coordinates (Chapter 3.3 #3) ────────────────────────────────────────

const ISO_TIMESTAMP_RE = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?\b/g
const TURN_PREFIX_RE = /(?:（|\()?\s*第\s*\d+\s*轮(?:\s*[：:])?/

/** Intra-session coordinate: `第 N 轮` (ISO timestamp stays in frontmatter only). */
export function formatSessionTurnCoord(turn: number): string {
  if (!Number.isInteger(turn) || turn < 0) {
    throw new RangeError(`Invalid turn number: ${String(turn)}`)
  }
  return `第 ${String(turn)} 轮`
}

/** Cross-session month anchor: `YYYY-MM`. */
export function formatCrossSessionMonthAnchor(date: Date | string): string {
  if (typeof date === 'string') {
    const match = /^(\d{4}-\d{2})/.exec(date.trim())
    if (match !== null) return match[1]!
    const compact = /^(\d{4})(\d{2})\d{2}$/.exec(date.trim())
    if (compact !== null) return `${compact[1]!}-${compact[2]!}`
    throw new Error(`Cannot derive YYYY-MM anchor from "${date}"`)
  }
  const year = String(date.getFullYear()).padStart(4, '0')
  const month = String(date.getMonth() + 1).padStart(2, '0')
  return `${year}-${month}`
}

/** Detect raw ISO-8601 timestamps leaking into narrative prose or injected text. */
export function detectIsoTimestampsInProse(text: string): string[] {
  const matches = text.match(ISO_TIMESTAMP_RE)
  return matches === null ? [] : [...matches]
}

/** Check whether a `page.facts` line carries the required `第 N 轮` turn prefix. */
export function hasTurnPrefix(line: string): boolean {
  return TURN_PREFIX_RE.test(line)
}

/** Check whether a Horizon outcome represents the legal "不必改 / no_change" default state. */
export function isLegalNoChangeOutcome(outcome: HorizonOutcome): boolean {
  return outcome.decision === 'no_change' && outcome.reason.trim().length > 0
}

// ── Deterministic Quote Normalization & Substring Match (P0-1) ───────────────

const PUNCT_NORMALIZATION_MAP: Readonly<Record<string, string>> = {
  '，': ',',
  '。': '.',
  '！': '!',
  '？': '?',
  '：': ':',
  '；': ';',
  '（': '(',
  '）': ')',
  '【': '[',
  '】': ']',
  '《': '<',
  '》': '>',
  '、': ',',
  '—': '-',
  '–': '-',
  '…': '...',
}

/**
 * Normalize text for deterministic `original` quote verification (P0-1):
 * - NFKC converts full-width ASCII to half-width
 * - Strips whitespace and surrounding quote punctuation variations
 * - Unifies Chinese/English punctuation so benign formatting diffs pass
 *   while fabricated quotes deterministically fail substring matching.
 */
export function normalizeForQuoteMatch(text: string): string {
  let out = text.normalize('NFKC').toLowerCase()
  out = out.replace(/[\s\u3000]+/g, '')
  out = out.replace(/["'“”‘’「」『』]/g, '')
  out = out.replace(/[，。！？：；（）【】《》、—–…]/g, (ch) => PUNCT_NORMALIZATION_MAP[ch] ?? ch)
  return out
}

/**
 * Check whether `quote` deterministically appears as a normalized substring
 * inside a zero-LLM raw turn capture (`rawText`).
 */
export function doesQuoteMatchRawText(rawText: string, quote: string): boolean {
  const normQuote = normalizeForQuoteMatch(quote)
  if (normQuote.length < 2) return false
  const normRaw = normalizeForQuoteMatch(rawText)
  if (normRaw.length === 0) return false
  return normRaw.includes(normQuote)
}

// ── Portrait 14-Day TTL Hidden Comment Filtering (P1-5) ──────────────────────

const HIDDEN_SEEN_COMMENT_RE = /<!--\s*seen:(\d{4}-\d{2}-\d{2})\s*-->/g
const MS_PER_DAY = 86_400_000

/**
 * Deterministically expire Portrait recent-weather lines annotated with
 * `<!-- seen:YYYY-MM-DD -->` once older than `ttlDays` (default 14 days),
 * without asking the LLM to judge expiration.
 */
export function filterPortraitRecentWeather(
  markdown: string,
  now: Date = new Date(),
  ttlDays = 14,
): { text: string; expiredCount: number } {
  const nowMs = now.getTime()
  const keptLines: string[] = []
  let expiredCount = 0

  for (const line of markdown.replace(/\r\n/g, '\n').split('\n')) {
    HIDDEN_SEEN_COMMENT_RE.lastIndex = 0
    const match = HIDDEN_SEEN_COMMENT_RE.exec(line)
    if (match === null) {
      keptLines.push(line)
      continue
    }
    const seenMs = Date.parse(`${match[1]!}T00:00:00.000Z`)
    if (!Number.isFinite(seenMs)) {
      keptLines.push(line)
      continue
    }
    const ageDays = (nowMs - seenMs) / MS_PER_DAY
    if (ageDays > ttlDays) {
      expiredCount += 1
      continue
    }
    keptLines.push(line)
  }

  return {
    text: keptLines.join('\n').trim(),
    expiredCount,
  }
}

/**
 * Strip hidden `<!-- seen:YYYY-MM-DD -->` metadata comments before prompt
 * injection so ISO dates never leak into injected prompt text (P1-5).
 */
export function stripHiddenMetadataComments(text: string): string {
  return text
    .replace(HIDDEN_SEEN_COMMENT_RE, '')
    .replace(/[ \t]+\n/g, '\n')
    .trim()
}

/**
 * Improved Two-Step Motif Digestion Protocol (Architecture Chapter 3.1):
 * - Model produces `sources: [{ sourceId, clause }]` AND a natural flowing `body` in one pass.
 * - `digestedIds` ONLY accepts `sourceId` entries that pass deterministic code verification.
 * - Preserves literary breathing room in `body`; only falls back to assembling `clause`s
 *   when `body` is missing or abnormally short.
 */
export function resolveMotifDigestion(input: MotifDigestionInput): MotifDigestionResult {
  const digestedIds: string[] = []
  const rejectedSourceIds: string[] = []
  const validClauses: string[] = []
  const warnings: string[] = []
  const seen = new Set<string>()

  for (const item of input.sources) {
    const id = item.sourceId.trim()
    if (id.length === 0 || seen.has(id)) continue
    seen.add(id)

    const valid = input.verifySourceId ? input.verifySourceId(id) : true
    if (valid) {
      digestedIds.push(id)
      const clause = item.clause.trim()
      if (clause.length > 0) validClauses.push(clause)
    } else {
      rejectedSourceIds.push(id)
      warnings.push(`motif 消化来源未通过校验已排除：${id}`)
    }
  }

  const trimmedBody = input.body.trim()
  if (trimmedBody.length >= 12) {
    return {
      body: trimmedBody,
      usedFallbackBody: false,
      digestedIds,
      rejectedSourceIds,
      warnings,
    }
  }

  // Fallback only when body is missing or malformed
  const fallback = validClauses.join('；')
  warnings.push('motif 正文缺失或异常过短，已降级拼装校验通过的从句作为兜底。')
  return {
    body: fallback,
    usedFallbackBody: true,
    digestedIds,
    rejectedSourceIds,
    warnings,
  }
}
