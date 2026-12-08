/**
 * Zero-LLM Deterministic Formal Lint (Architecture Chapter 3.3):
 *
 * Strictly split into two tiers so flexible Chinese literary expression is
 * never killed by brittle regexes:
 *  - Hard Gate: 100% deterministic reject or downgrade (provenance, two-hop
 *    origin, structural grounding, Portrait memoir leak, Sealed/ leak, quota).
 *  - Soft Warning: logged to audit reports only; never blocks consolidation.
 */

import { detectIsoTimestampsInProse, getLinguisticRule, hasTurnPrefix } from './constitution.js'
import {
  DEFAULT_NO_CHANGE_REMINDER_THRESHOLD,
  getSceneQuota,
  isKindAllowedForPreset,
} from './persona.js'
import type {
  FormalLintInput,
  FormalLintResult,
  HardGateCode,
  LintIssue,
  MemoryProvenance,
  SoftWarningCode,
} from './types.js'
import type { MemoryKind } from '../paths.js'

const PORTRAIT_FIRST_PERSON_MEMOIR_RE = /(?:我记得|那天我|那次我|我清楚地记得|我忘不了那天|我至今记得)/
const DREAM_IRREALIS_ANCHOR_RE = /(?:仿佛|像是|好像|并非实事|梦里|梦中|梦见|宛若|宛如|假如|恍若)/
const CLIMATE_TEMPORAL_DIARY_RE = /(?:那天|昨晚|昨天|前天|上个月|上周|前几天|那次|当时我们)/
const NESTED_ECHO_SYNTAX_RE = /(?:上次我以为[^。\n]{0,40}上次|之前我觉得[^。\n]{0,40}之前|上次记过[^。\n]{0,40}上次)/
const GAP_SPECULATIVE_FILL_RE = /(?:其实当时一定是|真相应该是|多半是因为|我猜当时一定是)/
const SEALED_PATH_LEAK_RE = /(?:(?:^|[\s"'`(])(?:Global[\\/])?Sealed[\\/]|sealed-\d{8}-[a-z0-9-]+\.json)/i
// Phase 2.10: Scoped strictly to memory/horizon page edits so normal work prose ("你把这段代码重写了") is never falsely blocked
const UNBACKED_USER_EDIT_ATTRIBUTION_RE =
  /(?:你(?:刚才|刚刚|亲手|自己)?(?:把(?:这页|上一页|视界|Horizon|记忆页)(?:改了|删了|剪短|收走|删掉|裁剪|砍掉|重写了|抹掉|缩短了|收掉了)?|(?:改了|删了|剪短了|收走了)(?:这页|上一页|视界|Horizon|记忆页))|你把这页)/i
const IGNORED_PROJECT_SLUGS = new Set(['unknown', 'default-project', 'general', 'global', 'project'])

const MEMORY_KIND_SET = new Set<string>([
  'verbatim',
  'note',
  'habit',
  'motif',
  'gap',
  'repressed',
  'dream',
])

/** Count visible non-whitespace characters for Chinese/mixed length bounds. */
export function countVisibleChars(text: string): number {
  return text.replace(/\s+/g, '').length
}

/**
 * Deterministically inspect arbitrary text for any Sealed/ path marker,
 * sealed filename, or registered sealed raw snippet.
 */
export function detectSealedLeak(
  text: string,
  sealedSnippets: readonly string[] = [],
): string | null {
  if (SEALED_PATH_LEAK_RE.test(text)) {
    return '检测到 Sealed/ 物理隔离路径或封存文件名泄露'
  }
  for (const snippet of sealedSnippets) {
    const trimmed = snippet.trim()
    if (trimmed.length >= 4 && text.includes(trimmed)) {
      return '检测到已封存（Sealed）原文片段泄露'
    }
  }
  return null
}

function makeHardGate(code: HardGateCode, message: string, field?: string): LintIssue {
  return field === undefined
    ? { severity: 'hard_gate', code, message }
    : { severity: 'hard_gate', code, message, field }
}

function makeSoftWarning(code: SoftWarningCode, message: string, field?: string): LintIssue {
  return field === undefined
    ? { severity: 'soft_warning', code, message }
    : { severity: 'soft_warning', code, message, field }
}

/**
 * Run deterministic formal self-check on a memory / page / climate / horizon / portrait candidate.
 */
export function lintNarrativeCandidate(input: FormalLintInput): FormalLintResult {
  const hardGates: LintIssue[] = []
  const softWarnings: LintIssue[] = []
  let effectiveTarget = input.target
  let effectiveProvenance: MemoryProvenance | undefined = input.provenance
  let downgradedFrom: MemoryKind | undefined
  let rejected = false

  const body = input.body.trim()

  // Legal Horizon "no_change" short-circuit (runs Sealed check + K=5 no_change streak reminder)
  if (input.target === 'horizon' && input.noChange === true) {
    const leak = detectSealedLeak(body, input.sealedSnippets)
    if (leak !== null) {
      hardGates.push(makeHardGate('SEALED_CONTENT_LEAK', leak, 'body'))
      return {
        passed: false,
        action: 'reject',
        effectiveTarget,
        ...(effectiveProvenance === undefined ? {} : { effectiveProvenance }),
        hardGates,
        softWarnings,
      }
    }
    if (
      input.consecutiveNoChangeCount !== undefined &&
      input.consecutiveNoChangeCount >= DEFAULT_NO_CHANGE_REMINDER_THRESHOLD
    ) {
      softWarnings.push(
        makeSoftWarning(
          'HORIZON_NO_CHANGE_STREAK',
          `L3 Horizon 已连续 ${String(input.consecutiveNoChangeCount)} 次保持「不必改」；下次整理请提醒模型回看是否已有累积变化（仅提醒，不强制重写）`,
          'consecutiveNoChangeCount',
        ),
      )
    }
    return {
      passed: true,
      action: 'accept',
      effectiveTarget,
      ...(effectiveProvenance === undefined ? {} : { effectiveProvenance }),
      hardGates,
      softWarnings,
    }
  }

  // ── HARD GATE 1: Sealed/ zero-leak boundary ────────────────────────────────
  const leakReason = detectSealedLeak(body, input.sealedSnippets)
  if (leakReason !== null) {
    hardGates.push(makeHardGate('SEALED_CONTENT_LEAK', leakReason, 'body'))
    rejected = true
  }
  if (input.quote !== undefined) {
    const quoteLeak = detectSealedLeak(input.quote, input.sealedSnippets)
    if (quoteLeak !== null) {
      hardGates.push(makeHardGate('SEALED_CONTENT_LEAK', quoteLeak, 'quote'))
      rejected = true
    }
  }

  // ── HARD GATE 2: Repressed must never carry raw quote ──────────────────────
  if (input.target === 'repressed' && input.quote !== undefined && input.quote.trim().length > 0) {
    hardGates.push(
      makeHardGate(
        'REPRESSED_RAW_QUOTE_FORBIDDEN',
        'repressed 形态严禁携带原话 quote（原话须物理封存入 Global/Sealed/）',
        'quote',
      ),
    )
    rejected = true
  }

  // ── HARD GATE 3: provenance === 'echo' forbidden from promotion/evidence ───
  if (input.provenance === 'echo' && input.promotesMemory !== false) {
    hardGates.push(
      makeHardGate(
        'ECHO_PROVENANCE_FORBIDDEN',
        '来源为 echo（仅来自模型自述/旧摘要）的内容禁止升格为正式记忆或作为唯一证据',
        'provenance',
      ),
    )
    rejected = true
  }

  // ── HARD GATE 4: Two-hop origin verification ───────────────────────────────
  // Note: `migrated` records carry verified legacy evidence clues and synthetic legacy session IDs
  // so they are valid evidence without failing live v2 turn-store lookup.
  if (input.originVerifier !== undefined && input.provenance !== 'migrated') {
    const verifier = input.originVerifier
    const sessionId = input.originSessionId?.trim()
    if (sessionId === undefined || sessionId.length === 0 || !verifier.hasSession(sessionId)) {
      hardGates.push(
        makeHardGate(
          'TWO_HOP_ORIGIN_MISSING',
          `两跳回源失败：源会话 "${sessionId ?? '(empty)'}" 在存储中不存在`,
          'originSessionId',
        ),
      )
      rejected = true
    } else {
      if (input.originSceneIds !== undefined && verifier.hasScene !== undefined) {
        for (const sceneId of input.originSceneIds) {
          if (!verifier.hasScene(sessionId, sceneId)) {
            hardGates.push(
              makeHardGate(
                'TWO_HOP_ORIGIN_MISSING',
                `两跳回源失败：第一现场 "${sceneId}" 不存在于会话 "${sessionId}"`,
                'originSceneIds',
              ),
            )
            rejected = true
          }
        }
      }
      const candidateTurnIds = [
        ...(input.turnId !== undefined && input.turnId.trim().length > 0 ? [input.turnId.trim()] : []),
        ...(input.turnIds ?? []).map((id) => id.trim()).filter((id) => id.length > 0),
      ]
      const uniqueTurnIds = [...new Set(candidateTurnIds)]
      const hasQuoteToVerify = input.quote !== undefined && input.quote.trim().length > 0
      const hasToolRefToVerify = input.toolRef !== undefined && input.toolRef.trim().length > 0

      if (uniqueTurnIds.length > 0 && verifier.hasTurn !== undefined) {
        const missingTurns = uniqueTurnIds.filter((tid) => !verifier.hasTurn!(sessionId, tid))
        if (missingTurns.length === uniqueTurnIds.length) {
          hardGates.push(
            makeHardGate(
              'TWO_HOP_ORIGIN_MISSING',
              `两跳回源失败：轮次 "${missingTurns[0]!}" 不存在于会话 "${sessionId}"`,
              'turnId',
            ),
          )
          rejected = true
        } else {
          const validTurnIds = uniqueTurnIds.filter((tid) => verifier.hasTurn!(sessionId, tid))
          // P0-1 & Final Freeze: Deterministic speaker-aware raw-turn substring verification
          if (hasQuoteToVerify && (verifier.verifyQuoteSpeaker !== undefined || verifier.verifyQuote !== undefined)) {
            let matchedSpeaker: 'user' | 'assistant' | null = null
            if (verifier.verifyQuoteSpeaker !== undefined) {
              for (const tid of validTurnIds) {
                const sp = verifier.verifyQuoteSpeaker(sessionId, tid, input.quote!)
                if (sp === 'user') {
                  matchedSpeaker = 'user'
                  break
                }
                if (sp === 'assistant') matchedSpeaker = 'assistant'
              }
            } else if (validTurnIds.some((tid) => verifier.verifyQuote!(sessionId, tid, input.quote!))) {
              matchedSpeaker = 'user'
            }

            if (matchedSpeaker === null) {
              hardGates.push(
                makeHardGate(
                  'QUOTE_NOT_FOUND_IN_RAW_TURN',
                  `引用原话未在会话 "${sessionId}" 轮次 "${validTurnIds.join(',')}" 的确定性原料中匹配，禁止标为 original（已降级为 derived）`,
                  'quote',
                ),
              )
              effectiveProvenance = 'derived'
              if (input.provenance === 'original' || input.target === 'verbatim' || input.promotesMemory !== false) {
                rejected = true
              }
            } else if (matchedSpeaker === 'assistant' && input.provenance === 'original') {
              hardGates.push(
                makeHardGate(
                  'QUOTE_NOT_FOUND_IN_RAW_TURN',
                  `引用仅命中助手自身发言，不得单独作为 original 证据（已降级为 derived）`,
                  'quote',
                ),
              )
              effectiveProvenance = 'derived'
              if (input.target === 'verbatim' || input.target === 'habit' || input.target === 'note' || input.target === 'portrait') {
                rejected = true
              }
            }
          }
          if (hasToolRefToVerify && verifier.verifyToolRef !== undefined) {
            const matched = validTurnIds.some((tid) =>
              verifier.verifyToolRef!(sessionId, tid, input.toolRef!),
            )
            if (!matched) {
              hardGates.push(
                makeHardGate(
                  'QUOTE_NOT_FOUND_IN_RAW_TURN',
                  `工具回执 "${input.toolRef!}" 未在会话 "${sessionId}" 轮次 "${validTurnIds.join(',')}" 的确定性工具记录中匹配`,
                  'toolRef',
                ),
              )
              effectiveProvenance = 'derived'
              if (input.provenance === 'original' || input.promotesMemory !== false) {
                rejected = true
              }
            }
          }
        }
      } else if (
        // Phase 2.10 Bug B2 fix: Close bypass where `original` + quote/toolRef omits `turnId`/`turnIds`
        input.provenance === 'original' &&
        (hasQuoteToVerify || hasToolRefToVerify) &&
        (verifier.verifyQuote !== undefined || verifier.verifyToolRef !== undefined)
      ) {
        hardGates.push(
          makeHardGate(
            'QUOTE_NOT_FOUND_IN_RAW_TURN',
            '标为 original 且携带原话或工具回执时必须提供可核验的 originTurnIds/turnId（已降级为 derived）',
            'turnId',
          ),
        )
        effectiveProvenance = 'derived'
        if (input.target === 'verbatim' || input.promotesMemory !== false) {
          rejected = true
        }
      }
    }
  }

  // ── HARD GATE 5: Scene preset hard quota (e.g., dream off in engineering) ──
  if (
    input.preset !== undefined &&
    MEMORY_KIND_SET.has(input.target) &&
    !isKindAllowedForPreset(input.target as MemoryKind, input.preset)
  ) {
    hardGates.push(
      makeHardGate(
        'SCENE_QUOTA_DISALLOWED',
        `当前预设 "${input.preset}" 禁止产出 "${input.target}" 形态`,
        'target',
      ),
    )
    rejected = true
  }

  // ── HARD GATE 6: Portrait strong first-person memoir phrases ───────────────
  if (input.target === 'portrait' && PORTRAIT_FIRST_PERSON_MEMOIR_RE.test(body)) {
    hardGates.push(
      makeHardGate(
        'PORTRAIT_FIRST_PERSON_MEMOIR',
        'Portrait 必须可换人称，禁止出现「我记得 / 那天我 / 那次我」等回忆独白短语',
        'body',
      ),
    )
    rejected = true
  }

  // ── HARD GATE 6b (Phase 2.8 P0-3): Unbacked user edit attribution on Horizon ─
  if (
    input.target === 'horizon' &&
    input.hasHumanEditDiff === false &&
    UNBACKED_USER_EDIT_ATTRIBUTION_RE.test(body)
  ) {
    hardGates.push(
      makeHardGate(
        'UNBACKED_USER_EDIT_ATTRIBUTION',
        '无人工修改 diff 支撑时，Horizon 严禁替用户编造删改动作（如「你把这页/你改了/你删了/你剪短/你收走」）；写变化须以「我」为主语',
        'body',
      ),
    )
    rejected = true
  }

  // ── HARD GATE 7 (Downgrade): habit requires >= 2 distinct real sessions & evidenceIds
  if (input.target === 'habit') {
    const uniqueEvidence = new Set(
      (input.evidenceIds ?? []).map((id) => id.trim()).filter((id) => id.length > 0),
    )
    const rawUniqueSessions = [
      ...new Set(
        (input.evidenceSessionIds ?? []).map((id) => id.trim()).filter((id) => id.length > 0),
      ),
    ]
    const verifiedSessions =
      input.originVerifier !== undefined
        ? rawUniqueSessions.filter((sid) => input.originVerifier!.hasSession(sid))
        : rawUniqueSessions
    const lacksEvidence = uniqueEvidence.size < 2
    const lacksDistinctSessions = verifiedSessions.length < 2

    if (lacksEvidence || lacksDistinctSessions) {
      const detail = lacksDistinctSessions
        ? `habit 独立来处必须来自 ≥ 2 个真实存在的不同会话（当前 ${String(verifiedSessions.length)} 个有效会话），自动降级为 note`
        : `habit 独立来处不足 2 处（当前 ${String(uniqueEvidence.size)} 处），自动降级为 note`
      hardGates.push(
        makeHardGate(
          'HABIT_INSUFFICIENT_EVIDENCE',
          detail,
          lacksDistinctSessions ? 'evidenceSessionIds' : 'evidenceIds',
        ),
      )
      downgradedFrom = 'habit'
      effectiveTarget = 'note'
    }
  }

  // ── HARD GATE 8 (Downgrade): verbatim requires quote or toolRef ────────────
  if (input.target === 'verbatim') {
    const hasQuote = input.quote !== undefined && input.quote.trim().length > 0
    const hasToolRef = input.toolRef !== undefined && input.toolRef.trim().length > 0
    if (!hasQuote && !hasToolRef) {
      hardGates.push(
        makeHardGate(
          'VERBATIM_MISSING_GROUNDING',
          'verbatim 缺少直接原话（quote）与真实工具证据（toolRef），自动降级为 note',
          'quote',
        ),
      )
      downgradedFrom = 'verbatim'
      effectiveTarget = 'note'
    }
  }

  // ── SOFT WARNINGS (Never block consolidation, audit-only) ──────────────────

  // 1. dream missing irrealis anchor
  if (effectiveTarget === 'dream' && body.length > 0 && !DREAM_IRREALIS_ANCHOR_RE.test(body)) {
    softWarnings.push(
      makeSoftWarning(
        'DREAM_MISSING_IRREALIS_ANCHOR',
        'dream 缺少虚拟式/非实事锚词（如「仿佛 / 像是 / 并非实事 / 梦」）',
        'body',
      ),
    )
  }

  // 2. climate temporal diary words
  if (effectiveTarget === 'climate' && CLIMATE_TEMPORAL_DIARY_RE.test(body)) {
    softWarnings.push(
      makeSoftWarning(
        'CLIMATE_TEMPORAL_NARRATIVE',
        '项目气候应使用恒常现状体，检测到时间叙事词（如「那天 / 昨晚 / 上个月」）',
        'body',
      ),
    )
  }

  // 3. Apophenia streak >= 3
  if (input.unbackedPivotStreak !== undefined && input.unbackedPivotStreak >= 3) {
    softWarnings.push(
      makeSoftWarning(
        'APOPHENIA_PIVOT_STREAK',
        `连续 ${String(input.unbackedPivotStreak)} 次整理出现无证据支撑的转折，疑似叙事肥胖 / apophenia`,
        'unbackedPivotStreak',
      ),
    )
  }

  // 4. Nested self-referential echo syntax
  if (NESTED_ECHO_SYNTAX_RE.test(body)) {
    softWarnings.push(
      makeSoftWarning(
        'NESTED_ECHO_SYNTAX',
        '检测到嵌套回声句式（如「上次我以为…上次…」），请核对原始现场证据',
        'body',
      ),
    )
  }

  // 4b. Portrait containing concrete project names (Phase 2.8 P1-1)
  if (
    effectiveTarget === 'portrait' &&
    input.knownProjectSlugs !== undefined &&
    input.knownProjectSlugs.length > 0 &&
    body.length > 0
  ) {
    const bodyLower = body.toLowerCase()
    const matchedProjects: string[] = []
    for (const rawSlug of input.knownProjectSlugs) {
      const slug = rawSlug.trim().toLowerCase()
      if (slug.length < 3 || IGNORED_PROJECT_SLUGS.has(slug)) continue
      if (bodyLower.includes(slug) && !matchedProjects.includes(rawSlug.trim())) {
        matchedProjects.push(rawSlug.trim())
      }
    }
    if (matchedProjects.length > 0) {
      softWarnings.push(
        makeSoftWarning(
          'PORTRAIT_CONTAINS_PROJECT_NAME',
          `Portrait 应只写跨项目稳定的协作姿态、做法与判断顺序，检测到具体项目名（${matchedProjects.join('、')}）`,
          'body',
        ),
      )
    }
  }

  // 5. Horizon & page.now missing first-person anchor
  if ((effectiveTarget === 'horizon' || effectiveTarget === 'page.now') && body.length > 0 && !body.includes('我')) {
    softWarnings.push(
      makeSoftWarning(
        'FIRST_PERSON_ANCHOR_MISSING',
        `${effectiveTarget} 缺少第一人称「我」锚点，疑似滑向第三人称报告或画像`,
        'body',
      ),
    )
  }

  // 6. page.facts lines missing `第 N 轮` prefix
  if (effectiveTarget === 'page.facts' && body.length > 0) {
    const lines = body
      .split('\n')
      .map((line) => line.replace(/^[-*•]\s*/, '').trim())
      .filter((line) => line.length > 0)
    if (lines.some((line) => !hasTurnPrefix(line))) {
      softWarnings.push(
        makeSoftWarning(
          'FACTS_MISSING_TURN_PREFIX',
          '此刻页 facts 存在未标注「第 N 轮」轮次前缀的条目',
          'body',
        ),
      )
    }
  }

  // 7. ISO timestamp leaking into narrative prose
  const isoHits = detectIsoTimestampsInProse(body)
  if (isoHits.length > 0) {
    softWarnings.push(
      makeSoftWarning(
        'ISO_TIMESTAMP_IN_PROSE',
        `正文中出现 ISO 时间戳（${isoHits[0]!}）；ISO 时间应仅存 frontmatter，正文使用「第 N 轮」或「YYYY-MM」`,
        'body',
      ),
    )
  }

  // 8. gap speculative completion
  if (effectiveTarget === 'gap' && GAP_SPECULATIVE_FILL_RE.test(body)) {
    softWarnings.push(
      makeSoftWarning(
        'GAP_SPECULATIVE_FILL',
        'gap 应保持诚实留白，检测到疑似脑补推理表述',
        'body',
      ),
    )
  }

  // 9. Length guideline checks (soft warning so natural prose isn't killed)
  const rule = getLinguisticRule(effectiveTarget)
  const visibleLen = countVisibleChars(body)
  if (body.length > 0) {
    const allowShorterHorizon =
      effectiveTarget === 'horizon' && getSceneQuota(input.preset).allowCompactHorizon
    if (rule.length.minChars !== undefined && visibleLen < rule.length.minChars && !allowShorterHorizon) {
      softWarnings.push(
        makeSoftWarning(
          'LENGTH_OUT_OF_RANGE',
          `${effectiveTarget} 偏短（${String(visibleLen)} 字，建议 ${rule.length.description}）`,
          'body',
        ),
      )
    }
    if (rule.length.maxChars !== undefined && visibleLen > rule.length.maxChars) {
      softWarnings.push(
        makeSoftWarning(
          'LENGTH_OUT_OF_RANGE',
          `${effectiveTarget} 偏长（${String(visibleLen)} 字，建议 ${rule.length.description}）`,
          'body',
        ),
      )
    }
  }

  if (rejected) {
    return {
      passed: false,
      action: 'reject',
      effectiveTarget,
      ...(effectiveProvenance === undefined ? {} : { effectiveProvenance }),
      ...(downgradedFrom === undefined ? {} : { downgradedFrom }),
      hardGates,
      softWarnings,
    }
  }

  if (downgradedFrom !== undefined) {
    return {
      passed: true,
      action: 'downgrade',
      effectiveTarget,
      ...(effectiveProvenance === undefined ? {} : { effectiveProvenance }),
      downgradedFrom,
      hardGates,
      softWarnings,
    }
  }

  return {
    passed: true,
    action: 'accept',
    effectiveTarget,
    ...(effectiveProvenance === undefined ? {} : { effectiveProvenance }),
    hardGates,
    softWarnings,
  }
}
