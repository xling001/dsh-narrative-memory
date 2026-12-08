import { describe, expect, it } from 'vitest'
import {
  DEFAULT_PERSONA_FINGERPRINT,
  DEFAULT_WRITING_FLOOR_CONTRACT,
  detectIsoTimestampsInProse,
  doesQuoteMatchRawText,
  filterPortraitRecentWeather,
  formatCrossSessionMonthAnchor,
  formatSessionTurnCoord,
  getLinguisticRule,
  getSceneQuota,
  isKindAllowedForPreset,
  isLegalNoChangeOutcome,
  LINGUISTIC_CONSTITUTION,
  lintNarrativeCandidate,
  REASONING_THROTTLE_DEFAULTS,
  renderConsolidationRulesPrompt,
  renderWritingFloorContract,
  resolveMotifDigestion,
  stripHiddenMetadataComments,
} from '../src/linguistics/index.js'
import { MEMORY_KINDS } from '../src/paths.js'

describe('M1 linguistics — constitution, persona, quotas & formal lint', () => {
  it('defines linguistic constitution rules for all session, project, and global constructs', () => {
    const requiredIds = [
      'page.now',
      'page.facts',
      'page.open',
      'chapters',
      'scene',
      'climate',
      'horizon',
      'portrait',
      ...MEMORY_KINDS,
    ] as const

    for (const id of requiredIds) {
      const rule = getLinguisticRule(id)
      expect(rule.id).toBe(id)
      expect(rule.personRule.length).toBeGreaterThan(0)
      expect(rule.tenseVoiceRule.length).toBeGreaterThan(0)
      expect(rule.syntaxRule.length).toBeGreaterThan(0)
      expect(rule.hardDiscipline.length).toBeGreaterThan(0)
    }

    expect(Object.keys(LINGUISTIC_CONSTITUTION)).toHaveLength(requiredIds.length)
    expect(getLinguisticRule('horizon').personReversibility).toBe('irreversible_first_person')
    expect(getLinguisticRule('portrait').personReversibility).toBe('reversible_observer')
    expect(getLinguisticRule('scene').writePermission).toBe('append_only')
  })

  it('provides persona fingerprint, immutable floor contract, scene quotas, and reasoning throttle defaults', () => {
    expect(DEFAULT_PERSONA_FINGERPRINT.contrastExamples).toHaveLength(3)
    expect(DEFAULT_WRITING_FLOOR_CONTRACT.lines.length).toBeGreaterThanOrEqual(3)
    expect(DEFAULT_WRITING_FLOOR_CONTRACT.lines.length).toBeLessThanOrEqual(5)

    const floorRendered = renderWritingFloorContract()
    expect(floorRendered).toContain('【写作底线契约】')
    expect(floorRendered).toContain('不必改')

    expect(isKindAllowedForPreset('dream', 'engineering')).toBe(false)
    expect(isKindAllowedForPreset('dream', 'legal')).toBe(false)
    expect(isKindAllowedForPreset('dream', 'companion')).toBe(true)
    expect(isKindAllowedForPreset('dream', 'writing')).toBe(true)
    expect(getSceneQuota('engineering').maxPerConsolidation.verbatim).toBeLessThanOrEqual(1)
    expect(getSceneQuota('engineering').maxPerConsolidation.motif).toBeLessThanOrEqual(1)

    expect(REASONING_THROTTLE_DEFAULTS.reasoningEffort).toBe('low')
    expect(REASONING_THROTTLE_DEFAULTS.maxThinkingBudget).toBeLessThanOrEqual(1024)
    expect(REASONING_THROTTLE_DEFAULTS.minOutputTokens).toBeGreaterThanOrEqual(12_000)

    const engPrompt = renderConsolidationRulesPrompt('engineering')
    expect(engPrompt).toContain('【这支笔的写法与质感】')
    expect(engPrompt).toContain('参考对照')
    expect(engPrompt).toContain('当前为工程预设')
    expect(engPrompt).toContain('先坦诚旧想法、再落新事实')
  })

  it('formats time coordinates cleanly and detects ISO timestamp leakage in prose', () => {
    expect(formatSessionTurnCoord(14)).toBe('第 14 轮')
    expect(formatCrossSessionMonthAnchor('20261207')).toBe('2026-12')
    expect(formatCrossSessionMonthAnchor(new Date('2026-12-07T10:00:00Z'))).toBe('2026-12')
    expect(detectIsoTimestampsInProse('第 14 轮核对完成，2026-12 月归档')).toEqual([])
    expect(detectIsoTimestampsInProse('在 2026-12-07T14:22:10Z 发生错误')).toEqual([
      '2026-12-07T14:22:10Z',
    ])
  })

  it('supports improved two-step motif digestion: verified digestedIds + natural body + fallback', () => {
    const validIds = new Set(['verbatim-20261201-a1b2', 'verbatim-20261205-c3d4'])
    const ok = resolveMotifDigestion({
      body: '这两次在深夜卡住时，我都是先停下重构，把报错拆成最小复现，情绪才慢慢落地。',
      sources: [
        { sourceId: 'verbatim-20261201-a1b2', clause: '那晚拆完日志后才睡下' },
        { sourceId: 'hallucinated-id-9999', clause: '捏造来源' },
        { sourceId: 'verbatim-20261205-c3d4', clause: '昨天先跑通单测再继续' },
      ],
      verifySourceId: (id) => validIds.has(id),
    })

    expect(ok.usedFallbackBody).toBe(false)
    expect(ok.digestedIds).toEqual(['verbatim-20261201-a1b2', 'verbatim-20261205-c3d4'])
    expect(ok.rejectedSourceIds).toEqual(['hallucinated-id-9999'])
    expect(ok.body).toContain('情绪才慢慢落地')

    const fallback = resolveMotifDigestion({
      body: '太短',
      sources: [
        { sourceId: 'verbatim-20261201-a1b2', clause: '那晚先拆日志' },
        { sourceId: 'verbatim-20261205-c3d4', clause: '后来习惯先写最小复现' },
      ],
      verifySourceId: (id) => validIds.has(id),
    })
    expect(fallback.usedFallbackBody).toBe(true)
    expect(fallback.body).toBe('那晚先拆日志；后来习惯先写最小复现')
  })

  it('normalizes quotes for P0-1 deterministic matching and filters P1-5 Portrait 14-day TTL comments', () => {
    const rawUser = '我刚刚核对过了：“其实是输出采样吞了一行”，目录早就建好了！'
    expect(doesQuoteMatchRawText(rawUser, '其实是输出采样吞了一行,目录早就建好了!')).toBe(true)
    expect(doesQuoteMatchRawText(rawUser, 'buffer 目录从未被创建过')).toBe(false)

    const portraitRaw = [
      '做事偏爱先定硬红线，再推进实现。',
      '近两周睡眠偏少，下午容易累 <!-- seen:2026-12-01 -->',
      '上个月底出差连轴转 <!-- seen:2026-11-10 -->',
    ].join('\n')
    const filtered = filterPortraitRecentWeather(portraitRaw, new Date('2026-12-07T00:00:00.000Z'), 14)
    expect(filtered.expiredCount).toBe(1)
    expect(filtered.text).toContain('近两周睡眠偏少')
    expect(filtered.text).not.toContain('上个月底出差')

    const stripped = stripHiddenMetadataComments(filtered.text)
    expect(stripped).not.toContain('seen:')
    expect(stripped).not.toContain('2026-12-01')
  })

  describe('Hard Gate deterministic checks', () => {
    it('rejects echo provenance promotion and missing two-hop origins', () => {
      const echoRes = lintNarrativeCandidate({
        target: 'note',
        body: 'buffer 目录从未被创建过。',
        provenance: 'echo',
      })
      expect(echoRes.passed).toBe(false)
      expect(echoRes.action).toBe('reject')
      expect(echoRes.hardGates.map((g) => g.code)).toContain('ECHO_PROVENANCE_FORBIDDEN')

      const originRes = lintNarrativeCandidate({
        target: 'note',
        body: '输出采样吞了一行日志。',
        provenance: 'original',
        originSessionId: 'ns-20261207-missing',
        originSceneIds: ['scene-20261207-t018-a1b2-澄清'],
        turnId: 'turn-18',
        originVerifier: {
          hasSession: () => false,
          hasScene: () => false,
          hasTurn: () => false,
        },
      })
      expect(originRes.passed).toBe(false)
      expect(originRes.action).toBe('reject')
      expect(originRes.hardGates.map((g) => g.code)).toContain('TWO_HOP_ORIGIN_MISSING')

      // P0-1: Valid turnId + forged quote MUST fail Hard Gate and downgrade provenance to derived
      const forgedQuoteRes = lintNarrativeCandidate({
        target: 'verbatim',
        body: '第 18 轮她确认目录从来没建过。',
        quote: 'buffer 目录从来没建过',
        provenance: 'original',
        originSessionId: 'ns-20261207-valid',
        turnId: 'turn-18',
        originVerifier: {
          hasSession: () => true,
          hasTurn: () => true,
          verifyQuote: () => false,
        },
      })
      expect(forgedQuoteRes.passed).toBe(false)
      expect(forgedQuoteRes.action).toBe('reject')
      expect(forgedQuoteRes.effectiveProvenance).toBe('derived')
      expect(forgedQuoteRes.hardGates.map((g) => g.code)).toContain('QUOTE_NOT_FOUND_IN_RAW_TURN')
    })

    it('downgrades habit with missing or < 2 distinct sessions/sources and verbatim without quote/toolRef to note', () => {
      const habitMissingSessions = lintNarrativeCandidate({
        target: 'habit',
        body: '每当遇到构建异常，她往往先检查 tsconfig。',
        evidenceIds: ['scene-1', 'scene-2'],
      })
      expect(habitMissingSessions.passed).toBe(true)
      expect(habitMissingSessions.action).toBe('downgrade')
      expect(habitMissingSessions.effectiveTarget).toBe('note')
      expect(habitMissingSessions.hardGates.map((g) => g.code)).toContain('HABIT_INSUFFICIENT_EVIDENCE')

      const habitSameSession = lintNarrativeCandidate({
        target: 'habit',
        body: '每当遇到构建异常，她往往先检查 tsconfig。',
        evidenceIds: ['scene-1', 'scene-2'],
        evidenceSessionIds: ['ns-20261207-aaa111', 'ns-20261207-aaa111'],
      })
      expect(habitSameSession.passed).toBe(true)
      expect(habitSameSession.action).toBe('downgrade')
      expect(habitSameSession.effectiveTarget).toBe('note')
      expect(habitSameSession.downgradedFrom).toBe('habit')
      expect(habitSameSession.hardGates.map((g) => g.code)).toContain('HABIT_INSUFFICIENT_EVIDENCE')

      const habitPass = lintNarrativeCandidate({
        target: 'habit',
        body: '每当遇到构建异常，她往往先跑最小单测再查配置。',
        evidenceIds: ['scene-1', 'scene-2'],
        evidenceSessionIds: ['ns-20261201-aaa111', 'ns-20261207-bbb222'],
      })
      expect(habitPass.passed).toBe(true)
      expect(habitPass.action).toBe('accept')
      expect(habitPass.effectiveTarget).toBe('habit')

      const verbatimDown = lintNarrativeCandidate({
        target: 'verbatim',
        body: '下午我们改完测试后气氛轻松了不少。',
      })
      expect(verbatimDown.passed).toBe(true)
      expect(verbatimDown.action).toBe('downgrade')
      expect(verbatimDown.effectiveTarget).toBe('note')
      expect(verbatimDown.hardGates.map((g) => g.code)).toContain('VERBATIM_MISSING_GROUNDING')

      const verbatimPass = lintNarrativeCandidate({
        target: 'verbatim',
        body: '下午测试全绿时，她说了句“终于不用盯着旧 fork 绕路了”。',
        quote: '终于不用盯着旧 fork 绕路了',
      })
      expect(verbatimPass.passed).toBe(true)
      expect(verbatimPass.action).toBe('accept')
    })

    it('rejects Portrait memoir phrases, Sealed leaks, repressed raw quotes, and disallowed preset kinds', () => {
      const portraitBad = lintNarrativeCandidate({
        target: 'portrait',
        body: '我记得那天她为了一个边界测试熬到很晚。',
      })
      expect(portraitBad.passed).toBe(false)
      expect(portraitBad.hardGates.map((g) => g.code)).toContain('PORTRAIT_FIRST_PERSON_MEMOIR')

      const portraitGood = lintNarrativeCandidate({
        target: 'portrait',
        body: '做事习惯先把边界规则钉死再写实现；近两周在密集推进新插件重构，偏爱短平快的反馈。',
      })
      expect(portraitGood.passed).toBe(true)
      expect(portraitGood.action).toBe('accept')

      const sealedPathBad = lintNarrativeCandidate({
        target: 'horizon',
        body: '我隐约觉得 Global/Sealed/sealed-20261207-3c4d.json 里有未说完的话。',
      })
      expect(sealedPathBad.passed).toBe(false)
      expect(sealedPathBad.hardGates.map((g) => g.code)).toContain('SEALED_CONTENT_LEAK')

      const repressedBad = lintNarrativeCandidate({
        target: 'repressed',
        body: '提到那个名字时喉口发紧。',
        quote: '不要再提这件事',
      })
      expect(repressedBad.passed).toBe(false)
      expect(repressedBad.hardGates.map((g) => g.code)).toContain('REPRESSED_RAW_QUOTE_FORBIDDEN')

      const dreamInEng = lintNarrativeCandidate({
        target: 'dream',
        body: '仿佛有一扇旧门在构建日志后面轻轻合上，并非实事。',
        preset: 'engineering',
      })
      expect(dreamInEng.passed).toBe(false)
      expect(dreamInEng.hardGates.map((g) => g.code)).toContain('SCENE_QUOTA_DISALLOWED')
    })

    it('accepts legal Horizon no_change outcome and emits P1-2 Soft Warning at K=5 streak', () => {
      expect(isLegalNoChangeOutcome({ decision: 'no_change', reason: '两场常规工程无实质变化，不必改' })).toBe(true)
      const res = lintNarrativeCandidate({
        target: 'horizon',
        noChange: true,
        consecutiveNoChangeCount: 2,
        body: '不必改',
      })
      expect(res.passed).toBe(true)
      expect(res.action).toBe('accept')
      expect(res.hardGates).toHaveLength(0)
      expect(res.softWarnings).toHaveLength(0)

      const streak = lintNarrativeCandidate({
        target: 'horizon',
        noChange: true,
        consecutiveNoChangeCount: 5,
        body: '不必改',
      })
      expect(streak.passed).toBe(true)
      expect(streak.action).toBe('accept')
      expect(streak.softWarnings.map((w) => w.code)).toContain('HORIZON_NO_CHANGE_STREAK')
    })
  })

  describe('Soft Warning audit checks (non-blocking)', () => {
    it('warns without rejecting on dream missing irrealis, climate temporal words, apophenia streak, nested echo, and ISO timestamps', () => {
      const dreamWarn = lintNarrativeCandidate({
        target: 'dream',
        body: '昨天走过一条没有尽头的安静走廊，灯一直亮着。',
        preset: 'companion',
      })
      expect(dreamWarn.passed).toBe(true)
      expect(dreamWarn.softWarnings.map((w) => w.code)).toContain('DREAM_MISSING_IRREALIS_ANCHOR')

      const climateWarn = lintNarrativeCandidate({
        target: 'climate',
        body: '这里的坑：那天昨晚我们在 Windows 上踩了保留名坑，上个月还碰过编码问题，现在需要全部走统一路径工厂，她的节奏偏重先单测后落地，我的语气保持简短直接并且避免多余寒暄。这里的坑还包括静态导入会被守卫直接拦截，每次提交前都需要完整跑通类型检查与测试套件，不能跳过校验步骤，也不要把通用规则重复写进气候文件里。',
      })
      expect(climateWarn.passed).toBe(true)
      expect(climateWarn.softWarnings.map((w) => w.code)).toContain('CLIMATE_TEMPORAL_NARRATIVE')

      const apopheniaWarn = lintNarrativeCandidate({
        target: 'horizon',
        preset: 'engineering',
        body: '我上次我以为是路径问题，上次又以为是缓存问题，后来 2026-12-07T09:00:00Z 才看清。',
        unbackedPivotStreak: 3,
      })
      expect(apopheniaWarn.passed).toBe(true)
      const warnCodes = apopheniaWarn.softWarnings.map((w) => w.code)
      expect(warnCodes).toContain('APOPHENIA_PIVOT_STREAK')
      expect(warnCodes).toContain('NESTED_ECHO_SYNTAX')
      expect(warnCodes).toContain('ISO_TIMESTAMP_IN_PROSE')

      const factsWarn = lintNarrativeCandidate({
        target: 'page.facts',
        body: '误以为目录未创建，实际已创建。',
      })
      expect(factsWarn.passed).toBe(true)
      expect(factsWarn.softWarnings.map((w) => w.code)).toContain('FACTS_MISSING_TURN_PREFIX')

      const gapWarn = lintNarrativeCandidate({
        target: 'gap',
        body: '2026-11 中旬那几天断开了，其实当时一定是忙着赶版本。',
      })
      expect(gapWarn.passed).toBe(true)
      expect(gapWarn.softWarnings.map((w) => w.code)).toContain('GAP_SPECULATIVE_FILL')
    })

    it('Phase 2.8 P0-3 & P1-1: rejects unbacked user edit attribution on Horizon and flags concrete project names in Portrait', () => {
      // Without human edit diff, attributing edit/delete to user MUST be rejected
      const unbacked = lintNarrativeCandidate({
        target: 'horizon',
        body: '你把这页剪短了，我顺着你删掉的部分继续往下走。',
        hasHumanEditDiff: false,
      })
      expect(unbacked.passed).toBe(false)
      expect(unbacked.action).toBe('reject')
      expect(unbacked.hardGates.map((g) => g.code)).toContain('UNBACKED_USER_EDIT_ATTRIBUTION')

      // Using "我" as subject without human diff passes cleanly
      const selfSubject = lintNarrativeCandidate({
        target: 'horizon',
        body: '我把这段收紧了，只留当下正在推进的主线。',
        hasHumanEditDiff: false,
      })
      expect(selfSubject.passed).toBe(true)

      // Phase 2.10: Normal work discussion ("你把这段代码重写了") MUST NOT be falsely blocked!
      const workProse = lintNarrativeCandidate({
        target: 'horizon',
        body: '今天核对时你把这段代码重写了一遍，我顺着新结构把边界补齐了。',
        hasHumanEditDiff: false,
      })
      expect(workProse.passed).toBe(true)

      // Phase 2.10 Bug B2: original + quote WITHOUT turnId MUST be caught when originVerifier is present!
      const bypassAttempt = lintNarrativeCandidate({
        target: 'verbatim',
        provenance: 'original',
        body: '试图跳过 originTurnIds 写入编造原话。',
        quote: '完全编造的原话',
        originSessionId: 'ns-20261208-aa11bb',
        originVerifier: {
          hasSession: () => true,
          hasTurn: () => true,
          verifyQuote: () => false,
        },
      })
      expect(bypassAttempt.passed).toBe(false)
      expect(bypassAttempt.hardGates.map((g) => g.code)).toContain('QUOTE_NOT_FOUND_IN_RAW_TURN')

      // When a genuine human edit diff exists, referencing user edit is allowed
      const backed = lintNarrativeCandidate({
        target: 'horizon',
        body: '你把这页剪短了，我顺着留白把节奏放慢。',
        hasHumanEditDiff: true,
      })
      expect(backed.passed).toBe(true)

      // Portrait containing concrete project name emits Soft Warning (non-blocking)
      const portraitProjectWarn = lintNarrativeCandidate({
        target: 'portrait',
        body: '最近一直在做 demo-project 的记忆架构，做事偏好先看实跑日志。',
        knownProjectSlugs: ['demo-project', 'unknown'],
      })
      expect(portraitProjectWarn.passed).toBe(true)
      expect(portraitProjectWarn.softWarnings.map((w) => w.code)).toContain(
        'PORTRAIT_CONTAINS_PROJECT_NAME',
      )

      const portraitClean = lintNarrativeCandidate({
        target: 'portrait',
        body: '做事偏好先核对真实输出再下结论，先定不可妥协边界再展开细节。',
        knownProjectSlugs: ['demo-project'],
      })
      expect(portraitClean.passed).toBe(true)
      expect(portraitClean.softWarnings.map((w) => w.code)).not.toContain(
        'PORTRAIT_CONTAINS_PROJECT_NAME',
      )
    })
  })
})
