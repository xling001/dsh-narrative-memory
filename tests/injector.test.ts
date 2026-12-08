import { describe, expect, it } from 'vitest'
import {
  assembleRecallPayload,
  assembleStandingPrompt,
  buildPageStaleNotice,
  createStandingSnapshotManager,
  DEFAULT_STANDING_BUDGET_TOKENS,
  DEFAULT_TOOL_RECALL_BUDGET_TOKENS,
  EMPTY_SESSION_PAGE_SCAFFOLD,
  MAX_PINNED_ITEMS,
  MAX_PINNED_TOKENS,
  PHYSICAL_ASSEMBLY_ORDER,
  SealedLeakError,
  SESSION_PAGE_FRAMING_LINE,
  TRIMMING_PRIORITY_ORDER,
} from '../src/injector/index.js'

describe('1,200-token standing snapshot (session-first + pinned) & 900-token borrowing recall', () => {
  const samplePinned = [
    {
      id: 'motif-1',
      kind: 'motif' as const,
      title: '作者不可外包',
      body: '重写动作本身承载连续性，书记员只做护栏。',
    },
  ]
  const sampleHorizon =
    '我正从零把叙事记忆插件重构到 v2：先把语言学宪法、锚点此刻页和路径工厂钉死，再谈后续全局提炼与画布。'
  const sampleClimate = {
    pitfalls: '严禁静态导入宿主包，严禁散落硬编码路径。',
    rhythm: '偏好先过核心单测与事故回归，再进入下一阶段。',
    tone: '克制干脆，不堆修辞。',
  }
  const samplePortrait = [
    '做事习惯先定不可妥协的红线，对命名洁癖和跨平台细节敏感。',
    '近两周在密集打磨插件架构，节奏紧凑 <!-- seen:2026-12-03 -->',
    '半年前的一次临时调试疲劳 <!-- seen:2026-11-01 -->',
  ].join('\n')
  const samplePage = {
    now: '我正验证注入装配器的预算裁切与快照稳定性；分岔：无；搁置：Phase 3 朴素 UI。',
    facts: '（第 18 轮：原误以为目录未建，实际是输出采样吞行——这条绝不能进常驻提示！）',
    open: '完成 Phase 2.6 真机回归并跑通 npm run check。',
  }

  it('enforces P1-1 session-first trimming priority, Static -> Dynamic physical order, Portrait TTL strip, facts pointer, and framing', () => {
    expect(TRIMMING_PRIORITY_ORDER).toEqual([
      'writingFloor',
      'sessionPage',
      'climate',
      'pinned',
      'horizon',
      'portrait',
    ])
    expect(PHYSICAL_ASSEMBLY_ORDER).toEqual([
      'writingFloor',
      'pinned',
      'horizon',
      'climate',
      'portrait',
      'sessionPage',
    ])

    const result = assembleStandingPrompt({
      pinned: samplePinned,
      horizon: sampleHorizon,
      climate: sampleClimate,
      userReferenceLabel: '你',
      portrait: samplePortrait,
      now: new Date('2026-12-07T00:00:00.000Z'),
      sessionPage: samplePage,
      preset: 'general',
    })

    expect(result.budgetTokens).toBe(DEFAULT_STANDING_BUDGET_TOKENS)
    expect(result.totalTokens).toBeLessThanOrEqual(DEFAULT_STANDING_BUDGET_TOKENS)
    expect(result.includedSections).toEqual([
      'writingFloor',
      'pinned',
      'horizon',
      'climate',
      'portrait',
      'sessionPage',
    ])
    expect(result.includedPinnedCount).toBe(1)
    expect(result.expiredPortraitLines).toBe(1)

    const idxFloor = result.text.indexOf('【写作底线契约】')
    const idxPinned = result.text.indexOf('【置顶氛围锚点】')
    const idxHorizon = result.text.indexOf('【全局视界 · L3】')
    const idxClimate = result.text.indexOf('【项目气候】')
    const idxPortrait = result.text.indexOf('【我眼里的你 · Portrait】')
    const idxPage = result.text.indexOf('【本场工作页】')

    expect(idxFloor).toBeGreaterThanOrEqual(0)
    expect(idxPinned).toBeGreaterThan(idxFloor)
    expect(idxHorizon).toBeGreaterThan(idxPinned)
    expect(idxClimate).toBeGreaterThan(idxHorizon)
    expect(idxPortrait).toBeGreaterThan(idxClimate)
    expect(idxPage).toBeGreaterThan(idxPortrait)

    expect(result.text).toContain('你的节奏：')
    expect(result.text).toContain('近两周在密集打磨插件架构')
    expect(result.text).not.toContain('半年前的一次临时调试疲劳')
    expect(result.text).not.toContain('seen:')
    expect(result.text).toContain(SESSION_PAGE_FRAMING_LINE)
    expect(result.text).toContain('本场 facts 含第 18 轮更正')
    expect(result.text).toContain('session:facts')
    expect(result.text).not.toContain('输出采样吞行')
    expect(result.text).not.toContain('绝不能进常驻提示')
  })

  it('decouples session-first trimming priority from static->dynamic physical order and allows trimming L3 horizon under tight budget', () => {
    const charCounter = (s: string): number => s.length
    const full = assembleStandingPrompt({
      pinned: samplePinned,
      horizon: sampleHorizon,
      climate: sampleClimate,
      portrait: samplePortrait,
      sessionPage: samplePage,
      budgetTokens: 100_000,
      tokenCounter: charCounter,
    })

    const floorTok = full.sectionTokens.writingFloor!
    const pageTok = full.sectionTokens.sessionPage!
    const climateTok = full.sectionTokens.climate!
    const pinnedTok = full.sectionTokens.pinned!

    // Tight budget fits writingFloor + sessionPage ONLY -> L3 horizon is trimmed while sessionPage survives!
    const tightBudget = floorTok + pageTok + 8
    const tight = assembleStandingPrompt({
      pinned: samplePinned,
      horizon: sampleHorizon,
      climate: sampleClimate,
      portrait: samplePortrait,
      sessionPage: samplePage,
      budgetTokens: tightBudget,
      tokenCounter: charCounter,
    })
    expect(tight.includedSections).toEqual(['writingFloor', 'sessionPage'])
    expect(tight.omittedSections).toEqual(['climate', 'pinned', 'horizon', 'portrait'])
    expect(tight.totalTokens).toBeLessThanOrEqual(tightBudget)

    // Medium budget fits writingFloor + sessionPage + climate + pinned (drops horizon & portrait)
    // Physically, pinned and climate appear BEFORE sessionPage!
    const mediumBudget = floorTok + pageTok + climateTok + pinnedTok + 12
    const medium = assembleStandingPrompt({
      pinned: samplePinned,
      horizon: sampleHorizon,
      climate: sampleClimate,
      portrait: samplePortrait,
      sessionPage: samplePage,
      budgetTokens: mediumBudget,
      tokenCounter: charCounter,
    })
    expect(medium.includedSections).toEqual(['writingFloor', 'pinned', 'climate', 'sessionPage'])
    expect(medium.omittedSections).toEqual(['horizon', 'portrait'])
    expect(medium.text.indexOf('【置顶氛围锚点】')).toBeLessThan(medium.text.indexOf('【项目气候】'))
    expect(medium.text.indexOf('【项目气候】')).toBeLessThan(medium.text.indexOf('【本场工作页】'))
  })

  it('hard-caps pinned atmosphere anchors at <=3 items and <=300 tokens, and never trims writingFloor', () => {
    const fivePinned = Array.from({ length: 5 }, (_, idx) => ({
      id: `p-${String(idx)}`,
      kind: 'motif' as const,
      title: `置顶锚点${String(idx + 1)}`,
      body: '保持克制与在场感的一条短锚点。',
    }))

    const res = assembleStandingPrompt({
      pinned: fivePinned,
      horizon: sampleHorizon,
    })
    expect(res.includedPinnedCount).toBeLessThanOrEqual(MAX_PINNED_ITEMS)
    expect(res.sectionTokens.pinned ?? 0).toBeLessThanOrEqual(MAX_PINNED_TOKENS)

    const tiny = assembleStandingPrompt({
      pinned: fivePinned,
      horizon: sampleHorizon,
      sessionPage: samplePage,
      budgetTokens: 20,
    })
    expect(tiny.includedSections).toEqual(['writingFloor'])
    expect(tiny.text).toContain('【写作底线契约】')
    expect(tiny.omittedSections).toContain('horizon')
  })

  it('P0-4: keeps systemPrompt snapshot byte-identical (same SHA-256) across turns N within a session until explicit refresh event', () => {
    const manager = createStandingSnapshotManager()
    const sid = 'ns-20261207-kv001a'

    const t1 = manager.getSnapshot(sid, {
      horizon: sampleHorizon,
      climate: sampleClimate,
      sessionPage: { now: '第 1 轮：刚打开目录。', open: '看结构' },
    })
    expect(t1.refreshed).toBe(true)
    expect(t1.refreshReason).toBe('session_start')

    for (let turn = 2; turn <= 5; turn += 1) {
      const snap = manager.getSnapshot(sid, {
        horizon: sampleHorizon,
        climate: sampleClimate,
        sessionPage: { now: `第 ${String(turn)} 轮：此刻页已更新。`, open: '继续推进' },
      })
      expect(snap.refreshed).toBe(false)
      expect(snap.sha256).toBe(t1.sha256)
      expect(snap.text).toBe(t1.text)
    }

    manager.invalidate(sid, 'post_compaction')
    const afterCompaction = manager.getSnapshot(sid, {
      horizon: sampleHorizon,
      climate: sampleClimate,
      sessionPage: { now: '第 6 轮：压缩后重新唤醒此刻页。', open: '继续推进' },
    })
    expect(afterCompaction.refreshed).toBe(true)
    expect(afterCompaction.refreshReason).toBe('post_compaction')
    expect(afterCompaction.sha256).not.toBe(t1.sha256)
    expect(afterCompaction.text).toContain('第 6 轮：压缩后重新唤醒此刻页')
  })

  it('delivers cross-session borrowing pointers + quotes via 900-token tool-tail recall and enforces 0-byte Sealed guard', () => {
    const nodes = [
      {
        id: 'dream-1',
        kind: 'dream' as const,
        label: '深夜回响',
        summary: '仿佛旧日志自己合上了，并非实事',
      },
      {
        id: 'note-1',
        kind: 'note' as const,
        label: '推理节流',
        summary: 'reasoningEffort 固定为 low 且 maxOutputTokens >= 12000',
        monthAnchor: '2026-12',
        originSessionId: 'ns-20261208-aa11bb',
        originTurnIds: ['turn-12'],
        quote: '别给非思考模型造不存在的参数',
      },
      {
        id: 'note-2',
        kind: 'note' as const,
        label: '路径工厂',
        summary: '所有目录与文件名集中由 paths.ts 生成并过滤 Windows 保留名',
        monthAnchor: '2026-12',
        originSessionId: 'ns-20261208-cc22dd',
      },
    ]

    const eng = assembleRecallPayload(nodes, { preset: 'engineering' })
    expect(eng.budgetTokens).toBe(DEFAULT_TOOL_RECALL_BUDGET_TOKENS)
    expect(eng.filteredCount).toBe(1)
    expect(eng.includedCount).toBe(2)
    expect(eng.text).toContain('来源:ns-20261208-aa11bb#turn-12')
    expect(eng.text).toContain('原话：“别给非思考模型造不存在的参数”')
    expect(eng.text).not.toContain('深夜回响')

    expect(() =>
      assembleStandingPrompt({
        horizon: sampleHorizon,
        pinned: [{ id: 'p1', title: '泄露', body: '绝密争吵原文片段' }],
        sealedSnippets: ['绝密争吵原文片段'],
      }),
    ).toThrow(SealedLeakError)

    expect(() =>
      assembleRecallPayload(
        [
          {
            id: 'bad-1',
            kind: 'note',
            label: '泄密',
            summary: '详见 Global/Sealed/sealed-20261207-3c4d.json',
          },
        ],
        { preset: 'general' },
      ),
    ).toThrow(SealedLeakError)
  })

  it('Phase 2.7 P0-3: renders 2-line empty sessionPage scaffold and discrete stale notice without dropping the block', () => {
    const emptyPageRes = assembleStandingPrompt({
      horizon: sampleHorizon,
      sessionPage: { now: '', facts: '', open: '' },
    })
    expect(emptyPageRes.includedSections).toContain('sessionPage')
    expect(emptyPageRes.text).toContain('【本场工作页】')
    expect(emptyPageRes.text).toContain(EMPTY_SESSION_PAGE_SCAFFOLD)

    const notice = buildPageStaleNotice(3, 6)
    expect(notice).toContain('写于第 3 轮')
    expect(notice).toContain('已推进 6 轮')

    const staleRes = assembleStandingPrompt({
      horizon: [
        '## 常驻底盘',
        '<!-- narrative:horizon-standing -->',
        '我保持克制和诚实。',
        '<!-- /narrative:horizon-standing -->',
        '',
        '## 本季主线',
        '<!-- narrative:horizon-season -->',
        sampleHorizon,
        '<!-- /narrative:horizon-season -->',
      ].join('\n'),
      sessionPage: samplePage,
      sessionPageStaleNotice: notice,
    })
    expect(staleRes.text).toContain(notice)
    expect(staleRes.text).toContain('我保持克制和诚实。')
    expect(staleRes.text).not.toContain('narrative:horizon-standing')
    expect(staleRes.text).not.toContain('narrative:horizon-season')

    // Phase 2.10 Bug B5: renderPinnedBlock filters disallowed kinds by preset & skips oversized items via `continue`
    const pinnedGuard = assembleStandingPrompt({
      preset: 'engineering',
      pinned: [
        { id: 'd1', kind: 'dream', title: '工程禁梦', body: '仿佛做了一个梦，不应进工程会话。' },
        { id: 'big1', kind: 'note', title: '超长置顶', body: '超长文本。'.repeat(120) },
        { id: 'ok1', kind: 'note', title: '精炼锚点', body: '只凭实证，先跑单测。' },
      ],
      horizon: sampleHorizon,
    })
    expect(pinnedGuard.includedPinnedCount).toBe(1)
    expect(pinnedGuard.text).toContain('精炼锚点')
    expect(pinnedGuard.text).not.toContain('工程禁梦')
  })
})
