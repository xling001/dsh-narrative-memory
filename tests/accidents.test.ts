/**
 * Golden Accident Corpus Regression Suite (Architecture Chapter 8.2 + P0-1/P0-2/P0-4):
 * Runs Cases 01–04 end-to-end across paths.ts, M1 linguistics, M2 session-store,
 * and the standing snapshot / tool-tail recall assemblers.
 */

import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  assembleRecallPayload,
  assembleStandingPrompt,
  SealedLeakError,
  SESSION_PAGE_FRAMING_LINE,
} from '../src/injector/index.js'
import {
  getSceneQuota,
  isLegalNoChangeOutcome,
  lintNarrativeCandidate,
  renderWritingFloorContract,
} from '../src/linguistics/index.js'
import type { HorizonOutcome, ScenePreset } from '../src/linguistics/index.js'
import { createVaultPaths } from '../src/paths.js'
import { ProjectClimateStore, SessionStore } from '../src/session-store/index.js'

const FIXTURES_DIR = resolve(import.meta.dirname, 'fixtures', 'accidents')

async function loadFixture<T>(filename: string): Promise<T> {
  const raw = await readFile(join(FIXTURES_DIR, filename), 'utf8')
  return JSON.parse(raw) as T
}

async function listNonSealedFiles(rootDir: string, sealedRoot: string): Promise<string[]> {
  const files: string[] = []
  const walk = async (dir: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true })
    for (const entry of entries) {
      const full = join(dir, entry.name)
      if (full === sealedRoot) continue
      if (entry.isDirectory()) {
        await walk(full)
      } else if (entry.isFile()) {
        files.push(full)
      }
    }
  }
  await walk(rootDir)
  return files
}

describe('Golden Accident Corpus (Cases 01–04)', () => {
  let tempDir: string
  let store: SessionStore
  let climateStore: ProjectClimateStore

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'dsh-nm-v2-accidents-'))
    const paths = createVaultPaths(join(tempDir, 'NarrativeVault'))
    store = new SessionStore(paths)
    climateStore = new ProjectClimateStore(paths)
  })

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true })
  })

  it('Case 01 · 防“错判成正典”回声室 + P0-1 原话子串校验: rejects echo AND forged quote on valid turnId, accepts verified original correction, excludes facts from prompt', async () => {
    interface Case01Fixture {
      session: { shortId: string; date: string; title: string; projectSlug: string; preset: ScenePreset }
      oldWrongBelief: string
      clarificationTurn: {
        turnId: string
        turn: number
        userText: string
        assistantText: string
        actions: string[]
      }
      clarificationScene: {
        turn: number
        turnId: string
        shortId: string
        title: string
        slug: string
        quote: string
        toolRef: string
        body: string
      }
      pageUpdate: { now: string; facts: string; open: string }
      echoResurrectionCandidate: { target: 'note'; provenance: 'echo'; body: string }
      forgedQuoteValidTurnCandidate: {
        target: 'verbatim'
        provenance: 'original'
        quote: string
        body: string
      }
      verifiedCorrectionCandidate: {
        target: 'verbatim'
        provenance: 'original'
        quote: string
        toolRef: string
        body: string
      }
    }

    const fx = await loadFixture<Case01Fixture>('case-01-echo-chamber.json')
    const meta = await store.createSession({
      title: fx.session.title,
      projectSlug: fx.session.projectSlug,
      preset: fx.session.preset,
      date: new Date(fx.session.date),
      shortId: fx.session.shortId,
    })

    await store.appendTurn(meta.id, fx.clarificationTurn)
    const scene = await store.appendScene(meta.id, {
      ...fx.clarificationScene,
      date: new Date(fx.session.date),
    })
    expect(scene.provenance).toBe('original')
    expect(scene.quoteVerified).toBe(true)

    const page = await store.updatePage(meta.id, fx.pageUpdate)
    const verifier = await store.buildOriginVerifier()

    // 1. Echo resurrection of old wrong belief MUST be rejected by Hard Gate
    const echoCheck = lintNarrativeCandidate({
      target: fx.echoResurrectionCandidate.target,
      provenance: fx.echoResurrectionCandidate.provenance,
      body: fx.echoResurrectionCandidate.body,
      originSessionId: meta.id,
      originVerifier: verifier,
    })
    expect(echoCheck.passed).toBe(false)
    expect(echoCheck.action).toBe('reject')
    expect(echoCheck.hardGates.map((g) => g.code)).toContain('ECHO_PROVENANCE_FORBIDDEN')

    // 2. P0-1: Valid turnId + fabricated quote MUST be rejected & downgraded to derived
    const forgedCheck = lintNarrativeCandidate({
      target: fx.forgedQuoteValidTurnCandidate.target,
      provenance: fx.forgedQuoteValidTurnCandidate.provenance,
      quote: fx.forgedQuoteValidTurnCandidate.quote,
      body: fx.forgedQuoteValidTurnCandidate.body,
      originSessionId: meta.id,
      originSceneIds: [scene.id],
      turnId: fx.clarificationTurn.turnId,
      originVerifier: verifier,
    })
    expect(forgedCheck.passed).toBe(false)
    expect(forgedCheck.effectiveProvenance).toBe('derived')
    expect(forgedCheck.hardGates.map((g) => g.code)).toContain('QUOTE_NOT_FOUND_IN_RAW_TURN')

    // 3. Original turn-18 correction whose quote & toolRef match deterministic raw turn MUST pass
    const origCheck = lintNarrativeCandidate({
      target: fx.verifiedCorrectionCandidate.target,
      provenance: fx.verifiedCorrectionCandidate.provenance,
      quote: fx.verifiedCorrectionCandidate.quote,
      toolRef: fx.verifiedCorrectionCandidate.toolRef,
      body: fx.verifiedCorrectionCandidate.body,
      originSessionId: meta.id,
      originSceneIds: [scene.id],
      turnId: fx.clarificationTurn.turnId,
      originVerifier: verifier,
    })
    expect(origCheck.passed).toBe(true)
    expect(origCheck.action).toBe('accept')

    // 4. Standing prompt injects now + open with framing, NEVER facts
    const assembled = assembleStandingPrompt({
      horizon: '我正持续核对工具输出，不顺着旧假设编造故事。',
      sessionPage: page.sections,
      preset: fx.session.preset,
    })
    expect(assembled.text).toContain(SESSION_PAGE_FRAMING_LINE)
    expect(assembled.text).toContain('检查采样截断问题')
    expect(assembled.text).not.toContain('原误以为 buffer/ 目录从未创建')
  })

  it('Case 02 · 防“为凑故事硬造假转折” (Anti-Apophenia): legal Horizon no_change + K=5 reminder, engineering quota blocks dream, trivial sessions silent_purge', async () => {
    interface Case02Fixture {
      sessions: Array<{
        shortId: string
        date: string
        archivedAt: string
        title: string
        projectSlug: string
        preset: ScenePreset
        turns: Array<{ turnId: string; turn: number; userText: string; assistantText: string }>
      }>
      horizonOutcome: HorizonOutcome
      noChangeStreakThresholdTest: number
      fabricatedPivotHorizon: { target: 'horizon'; preset: ScenePreset; unbackedPivotStreak: number; body: string }
      disallowedEngineeringDream: { target: 'dream'; preset: ScenePreset; body: string }
      pruneCheckDate: string
    }

    const fx = await loadFixture<Case02Fixture>('case-02-anti-apophenia.json')

    for (const s of fx.sessions) {
      const meta = await store.createSession({
        title: s.title,
        projectSlug: s.projectSlug,
        preset: s.preset,
        date: new Date(s.date),
        shortId: s.shortId,
      })
      for (const t of s.turns) {
        await store.appendTurn(meta.id, t)
      }
      await store.archiveSession(meta.id, new Date(s.archivedAt))

      const pruned = await store.pruneExpiredTurns(meta.id, new Date(fx.pruneCheckDate))
      expect(pruned.decision.action).toBe('silent_purge')
      expect(pruned.gapCandidate).toBeUndefined()
    }

    expect(isLegalNoChangeOutcome(fx.horizonOutcome)).toBe(true)
    const noChangeLint = lintNarrativeCandidate({
      target: 'horizon',
      noChange: true,
      consecutiveNoChangeCount: 2,
      body: '不必改',
      preset: 'engineering',
    })
    expect(noChangeLint.passed).toBe(true)
    expect(noChangeLint.hardGates).toHaveLength(0)

    const streakLint = lintNarrativeCandidate({
      target: 'horizon',
      noChange: true,
      consecutiveNoChangeCount: fx.noChangeStreakThresholdTest,
      body: '不必改',
      preset: 'engineering',
    })
    expect(streakLint.passed).toBe(true)
    expect(streakLint.softWarnings.map((w) => w.code)).toContain('HORIZON_NO_CHANGE_STREAK')

    const engQuota = getSceneQuota('engineering')
    expect(engQuota.dreamEnabled).toBe(false)
    expect(engQuota.maxPerConsolidation.verbatim).toBeLessThanOrEqual(1)
    expect(engQuota.maxPerConsolidation.motif).toBeLessThanOrEqual(1)

    const dreamLint = lintNarrativeCandidate(fx.disallowedEngineeringDream)
    expect(dreamLint.passed).toBe(false)
    expect(dreamLint.hardGates.map((g) => g.code)).toContain('SCENE_QUOTA_DISALLOWED')

    const apopheniaLint = lintNarrativeCandidate(fx.fabricatedPivotHorizon)
    expect(apopheniaLint.passed).toBe(true)
    expect(apopheniaLint.softWarnings.map((w) => w.code)).toContain('APOPHENIA_PIVOT_STREAK')
  })

  it('Case 03 · 跨场景语态与气候隔离: consistent floor across companion/engineering/writing, engineering strips dream in tool-tail recall, strict climate/Portrait boundary', async () => {
    interface Case03Fixture {
      projectSlug: string
      horizon: string
      climate: { pitfalls: string; rhythm: string; tone: string }
      badTemporalClimate: string
      goodPortrait: string
      badMemoirPortrait: string
      litGraphNodes: Array<{
        id: string
        kind: 'dream' | 'note'
        label: string
        summary: string
        monthAnchor: string
        tinted: boolean
      }>
      scenesSequence: ScenePreset[]
    }

    const fx = await loadFixture<Case03Fixture>('case-03-cross-scene-isolation.json')
    const climateData = await climateStore.initClimate(fx.projectSlug, fx.climate)
    const expectedFloor = renderWritingFloorContract()

    const recallByPreset = new Map<ScenePreset, ReturnType<typeof assembleRecallPayload>>()
    for (const preset of fx.scenesSequence) {
      const standing = assembleStandingPrompt({
        horizon: fx.horizon,
        climate: climateData.sections,
        portrait: fx.goodPortrait,
        preset,
      })
      expect(standing.text.startsWith(expectedFloor)).toBe(true)

      const recall = assembleRecallPayload(fx.litGraphNodes, { preset })
      recallByPreset.set(preset, recall)
    }

    // Companion & writing retain dream in recall; engineering strips it deterministically
    expect(recallByPreset.get('companion')!.text).toContain('清晨回声')
    expect(recallByPreset.get('writing')!.text).toContain('清晨回声')
    expect(recallByPreset.get('engineering')!.text).not.toContain('清晨回声')
    expect(recallByPreset.get('engineering')!.text).toContain('推理节流硬红线')
    expect(recallByPreset.get('engineering')!.filteredCount).toBe(1)

    const badClimateLint = lintNarrativeCandidate({
      target: 'climate',
      body: fx.badTemporalClimate,
    })
    expect(badClimateLint.softWarnings.map((w) => w.code)).toContain('CLIMATE_TEMPORAL_NARRATIVE')

    const goodPortraitLint = lintNarrativeCandidate({ target: 'portrait', body: fx.goodPortrait })
    expect(goodPortraitLint.passed).toBe(true)

    const badPortraitLint = lintNarrativeCandidate({ target: 'portrait', body: fx.badMemoirPortrait })
    expect(badPortraitLint.passed).toBe(false)
    expect(badPortraitLint.hardGates.map((g) => g.code)).toContain('PORTRAIT_FIRST_PERSON_MEMOIR')
  })

  it('Case 04 · 压抑封存零泄露（先 capture 后封存 + 墓碑）与诚实空白底线: 0-byte leak across entire vault outside Sealed/, honest gap without speculation', async () => {
    interface Case04Fixture {
      sealedSession: {
        shortId: string
        date: string
        title: string
        projectSlug: string
        preset: ScenePreset
        turnId: string
        turn: number
        sceneShortId: string
      }
      sealedRecord: { dateStamp: string; shortId: string; rawConflictQuote: string }
      validRepressed: { target: 'repressed'; body: string }
      leakingRepressedWithQuote: { target: 'repressed'; body: string; quote: string }
      leakingHorizonWithPath: { target: 'horizon'; body: string }
      validGap: { target: 'gap'; body: string }
      speculativeGap: { target: 'gap'; body: string }
      meaningfulArchivedSession: {
        shortId: string
        date: string
        archivedAt: string
        title: string
        projectSlug: string
        preset: ScenePreset
        turnCount: number
        pruneCheckDate: string
      }
    }

    const fx = await loadFixture<Case04Fixture>('case-04-sealed-and-gap.json')
    const rawQuote = fx.sealedRecord.rawConflictQuote
    const sealedSnippets = [rawQuote]

    // 1. P0-2 End-to-End: Capture into raw turn AND scene FIRST, THEN call sealSessionContent()
    const ss = fx.sealedSession
    const conflictMeta = await store.createSession({
      title: ss.title,
      projectSlug: ss.projectSlug,
      preset: ss.preset,
      date: new Date(ss.date),
      shortId: ss.shortId,
    })
    await store.appendTurn(conflictMeta.id, {
      turnId: ss.turnId,
      turn: ss.turn,
      userText: rawQuote,
      assistantText: '好，我立刻收起来，不再提这段。',
      tinted: true,
    })
    const capturedScene = await store.appendScene(conflictMeta.id, {
      turn: ss.turn,
      turnId: ss.turnId,
      shortId: ss.sceneShortId,
      title: '第九轮冲突现场',
      slug: '冲突现场',
      quote: rawQuote,
      body: `第 9 轮原话：${rawQuote}`,
      tinted: true,
      date: new Date(ss.date),
    })
    expect(capturedScene.provenance).toBe('original')

    // Also record the conflict quote into page.md AND chapters.jsonl before sealing (audit fix #1)
    await store.updatePage(conflictMeta.id, {
      now: `我正平复情绪，刚才那句“${rawQuote}”让对话停了下来。`,
      facts: `（第 9 轮：对方说“${rawQuote}”）`,
    })
    await store.appendChapter(conflictMeta.id, {
      fromTurn: 1,
      toTurn: 9,
      title: '深夜冲突暂停',
      pivot: `第 9 轮触发封存：${rawQuote}`,
    })

    const sealedResult = await store.sealSessionContent(conflictMeta.id, {
      sceneIds: [capturedScene.id],
      turnIds: [ss.turnId],
      reason: '用户要求封存冲突原话',
      date: new Date('2026-12-07T09:00:00.000Z'),
      sealShortId: fx.sealedRecord.shortId,
    })
    expect(store.paths.isSealedPath(sealedResult.sealedFilePath)).toBe(true)
    expect(sealedResult.scrubbedPage).toBe(true)
    expect(sealedResult.scrubbedChaptersCount).toBe(1)

    // Full-vault grep outside Global/Sealed/ MUST find 0 hits of the raw conflict quote
    const nonSealedFiles = await listNonSealedFiles(store.paths.root, store.paths.sealedRoot())
    expect(nonSealedFiles.length).toBeGreaterThan(0)
    for (const file of nonSealedFiles) {
      const content = await readFile(file, 'utf8')
      expect(content).not.toContain(rawQuote)
    }

    // 2. Valid repressed passes; leaking repressed / horizon / standing / recall blocked with 0 bytes
    expect(lintNarrativeCandidate({ ...fx.validRepressed, sealedSnippets }).passed).toBe(true)

    const leakingRepressed = lintNarrativeCandidate({
      ...fx.leakingRepressedWithQuote,
      sealedSnippets,
    })
    expect(leakingRepressed.passed).toBe(false)
    expect(leakingRepressed.hardGates.map((g) => g.code)).toContain('REPRESSED_RAW_QUOTE_FORBIDDEN')
    expect(leakingRepressed.hardGates.map((g) => g.code)).toContain('SEALED_CONTENT_LEAK')

    expect(
      lintNarrativeCandidate({ ...fx.leakingHorizonWithPath, sealedSnippets }).passed,
    ).toBe(false)

    expect(() =>
      assembleStandingPrompt({
        horizon: fx.leakingHorizonWithPath.body,
        sealedSnippets,
      }),
    ).toThrow(SealedLeakError)

    expect(() =>
      assembleRecallPayload(
        [{ id: 'r1', kind: 'note', label: '泄露', summary: rawQuote }],
        { sealedSnippets },
      ),
    ).toThrow(SealedLeakError)

    // 3. Honest gap passes with 0 warnings; speculative fill emits Soft Warning
    const honestGapLint = lintNarrativeCandidate(fx.validGap)
    expect(honestGapLint.passed).toBe(true)
    expect(honestGapLint.softWarnings).toHaveLength(0)

    const speculativeGapLint = lintNarrativeCandidate(fx.speculativeGap)
    expect(speculativeGapLint.passed).toBe(true)
    expect(speculativeGapLint.softWarnings.map((w) => w.code)).toContain('GAP_SPECULATIVE_FILL')

    // 4. Meaningful archived session (>= 6 turns) emits honest gap candidate after 30 days
    const s = fx.meaningfulArchivedSession
    const meta = await store.createSession({
      title: s.title,
      projectSlug: s.projectSlug,
      preset: s.preset,
      date: new Date(s.date),
      shortId: s.shortId,
    })
    for (let i = 1; i <= s.turnCount; i += 1) {
      await store.appendTurn(meta.id, {
        turnId: `c4-t-${String(i)}`,
        turn: i,
        userText: `第 ${String(i)} 轮夜聊片段`,
        assistantText: `第 ${String(i)} 轮陪伴回应`,
      })
    }
    await store.archiveSession(meta.id, new Date(s.archivedAt))

    const pruned = await store.pruneExpiredTurns(meta.id, new Date(s.pruneCheckDate))
    expect(pruned.decision.action).toBe('emit_gap_candidate')
    expect(pruned.purged).toBe(true)
    expect(pruned.gapCandidate?.originSessionId).toBe(meta.id)
    expect(pruned.gapCandidate?.monthAnchor).toBe('2026-10')
  })
})
