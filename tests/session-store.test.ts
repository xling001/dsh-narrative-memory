import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { lintNarrativeCandidate } from '../src/linguistics/index.js'
import { createVaultPaths } from '../src/paths.js'
import { ensureVaultReadme } from '../src/vault-readme.js'
import {
  clipRawText,
  evaluateTurnRetention,
  ImmutableSceneError,
  InvalidSessionTransitionError,
  isSyntheticHarnessMessage,
  parseFrontmatterDoc,
  ProjectClimateStore,
  SessionStore,
  stripHarnessRuntimeBlocks,
} from '../src/session-store/index.js'

async function collectFilesExcludingSealed(rootDir: string, sealedRoot: string): Promise<string[]> {
  const results: string[] = []
  const walk = async (dir: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true })
    for (const entry of entries) {
      const full = join(dir, entry.name)
      if (full === sealedRoot) continue
      if (entry.isDirectory()) {
        await walk(full)
      } else if (entry.isFile()) {
        results.push(full)
      }
    }
  }
  await walk(rootDir)
  return results
}

describe('M2 session-store & project-climate', () => {
  let tempDir: string
  let store: SessionStore
  let climateStore: ProjectClimateStore

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'dsh-nm-v2-m2-'))
    const paths = createVaultPaths(join(tempDir, 'NarrativeVault'))
    store = new SessionStore(paths)
    climateStore = new ProjectClimateStore(paths)
  })

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true })
  })

  it('creates session with fork lineage metadata and keeps filename stable across title edits', async () => {
    const createdAt = new Date('2026-12-07T08:00:00.000Z')
    const meta = await store.createSession({
      title: '初始会话标题',
      projectSlug: 'dsh-narrative-memory',
      preset: 'engineering',
      date: createdAt,
      shortId: '72c65d',
      parentSessionId: 'ns-20261206-11aa22',
      forkedAtTurn: 19,
      initialPage: {
        now: '我正搭 Phase 1 主线：落地 paths.ts 与 M1/M2；分岔：无；搁置：UI 延后。',
      },
    })

    expect(meta.id).toBe('ns-20261207-72c65d')
    expect(meta.parentSessionId).toBe('ns-20261206-11aa22')
    expect(meta.forkedAtTurn).toBe(19)
    expect(meta.turnsRetentionDays).toBe(30)

    const pageFileBefore = store.paths.sessionPageFile(meta)
    await store.updateSessionTitle(meta.id, '改名后的新标题')

    const updatedMeta = await store.getSessionMeta(meta.id)
    expect(updatedMeta.title).toBe('改名后的新标题')
    const pageAfter = await store.readPage(meta.id)
    expect(pageAfter.title).toBe('改名后的新标题')
    expect(store.paths.sessionPageFile(updatedMeta)).toBe(pageFileBefore)
  })

  it('partially overwrites anchored page sections even after human rewrites visible Chinese headings', async () => {
    const meta = await store.createSession({
      title: '锚点覆写测试',
      projectSlug: 'dsh-narrative-memory',
      date: new Date('2026-12-07T09:00:00.000Z'),
      shortId: 'aa11bb',
      initialPage: {
        now: '主线：写 M1；分岔：无；搁置：无。',
        facts: '（第 4 轮：已确认使用 NodeNext ESM）',
        open: '补齐单测',
      },
    })

    const pagePath = store.paths.sessionPageFile(meta)
    const raw = await readFile(pagePath, 'utf8')
    const humanEdited = raw
      .replace('## 此刻在场', '## 我自己改写后的当前状态标题')
      .replace('## 本场事实与更正', '## 手动备注的核对账本')
    await writeFile(pagePath, humanEdited, 'utf8')

    const updated = await store.updatePage(meta.id, {
      now: '我正推进主线：补完 M2 锚点覆写；分岔：无；搁置：Phase 2 全局存储。',
    })

    expect(updated.sections.now).toContain('补完 M2 锚点覆写')
    expect(updated.sections.facts).toBe('（第 4 轮：已确认使用 NodeNext ESM）')
    expect(updated.sections.open).toBe('补齐单测')
    expect(updated.raw).toContain('## 我自己改写后的当前状态标题')
    expect(updated.raw).toContain('## 手动备注的核对账本')
  })

  it('enforces append-only scenes/, verifies quotes against deterministic raw turns, and downgrades forged quotes to derived (P0-1)', async () => {
    const meta = await store.createSession({
      title: '第一现场原话核验测试',
      projectSlug: 'dsh-narrative-memory',
      date: new Date('2026-12-07T10:00:00.000Z'),
      shortId: 'bb22cc',
    })

    const longRawUserText = `${'背景说明：'.repeat(30)}不要把 facts 每轮硬灌进系统提示，否则会话内推断会自我强化。`
    await store.appendTurn(meta.id, {
      turnId: 'turn-14',
      turn: 14,
      userText: longRawUserText,
      assistantText: '确认仅注入 now + open 并附防自我强化框架语。',
      actions: ['edit_file: src/injector/index.ts'],
    })

    // Verified quote matches deterministic raw turn -> stays `original`
    const verifiedScene = await store.appendScene(meta.id, {
      turn: 14,
      turnId: 'turn-14',
      title: '四区语态讨论',
      slug: '四区语态',
      body: '第 14 轮我们钉死了此刻页的三个锚点，不再把 facts 灌进每轮常驻提示。',
      quote: '不要把 facts 每轮硬灌进系统提示',
      tinted: true,
      emotionCue: '笃定',
      date: new Date('2026-12-07T10:15:00.000Z'),
      shortId: 'a1b2',
    })
    expect(verifiedScene.id).toBe('scene-20261207-t014-a1b2-四区语态')
    expect(verifiedScene.provenance).toBe('original')
    expect(verifiedScene.quoteVerified).toBe(true)

    // Forged quote on valid turnId -> scene still stored, provenance deterministically downgraded to `derived`
    const forgedScene = await store.appendScene(meta.id, {
      turn: 14,
      turnId: 'turn-14',
      title: '编造原话现场',
      slug: '编造原话',
      body: '我以为她说要把所有历史都删掉。',
      quote: '把所有历史都删掉',
      date: new Date('2026-12-07T10:16:00.000Z'),
      shortId: 'f9e8',
    })
    expect(forgedScene.provenance).toBe('derived')
    expect(forgedScene.quoteVerified).toBe(false)

    // Attempting to overwrite existing scene MUST throw ImmutableSceneError
    const originalRaw = await readFile(verifiedScene.filePath, 'utf8')
    await expect(
      store.appendScene(meta.id, {
        turn: 14,
        title: '试图覆盖',
        slug: '四区语态',
        body: '恶意覆写内容',
        date: new Date('2026-12-07T10:15:00.000Z'),
        shortId: 'a1b2',
      }),
    ).rejects.toThrow(ImmutableSceneError)
    expect(await readFile(verifiedScene.filePath, 'utf8')).toBe(originalRaw)

    const verifier = await store.buildOriginVerifier()
    const lintOk = lintNarrativeCandidate({
      target: 'verbatim',
      body: '第 14 轮钉死常驻注入边界时，她明确说“不要把 facts 每轮硬灌进系统提示”。',
      quote: '不要把 facts 每轮硬灌进系统提示',
      provenance: 'original',
      originSessionId: meta.id,
      originSceneIds: [verifiedScene.id],
      turnId: 'turn-14',
      originVerifier: verifier,
    })
    expect(lintOk.passed).toBe(true)
    expect(lintOk.action).toBe('accept')

    const lintForged = lintNarrativeCandidate({
      target: 'verbatim',
      body: '第 14 轮她说把所有历史都删掉。',
      quote: '把所有历史都删掉',
      provenance: 'original',
      originSessionId: meta.id,
      originSceneIds: [forgedScene.id],
      turnId: 'turn-14',
      originVerifier: verifier,
    })
    expect(lintForged.passed).toBe(false)
    expect(lintForged.effectiveProvenance).toBe('derived')
    expect(lintForged.hardGates.map((g) => g.code)).toContain('QUOTE_NOT_FOUND_IN_RAW_TURN')
  })

  it('supports audited sealSessionContent() leaving zero-text tombstones and 0-byte leakage outside Sealed/ (P0-2)', async () => {
    const secretText = '那句绝对不能再次暴露的冲突原话XYZ'
    const meta = await store.createSession({
      title: '先落盘后封存测试',
      projectSlug: 'personal-journal',
      preset: 'companion',
      date: new Date('2026-12-07T11:00:00.000Z'),
      shortId: 's002aa',
    })

    await store.appendTurn(meta.id, {
      turnId: 'turn-7',
      turn: 7,
      userText: `情绪上来时说了：${secretText}`,
      assistantText: '我们先暂停这个话题。',
      tinted: true,
    })

    const scene = await store.appendScene(meta.id, {
      turn: 7,
      turnId: 'turn-7',
      title: '第七轮高冲突现场',
      slug: '高冲突现场',
      quote: secretText,
      body: `第 7 轮冲突时原话是：${secretText}`,
      tinted: true,
      date: new Date('2026-12-07T11:05:00.000Z'),
      shortId: '99aa',
    })

    // Seal AFTER capture: moves raw content into Sealed/ and leaves zero-text tombstones
    const sealed = await store.sealSessionContent(meta.id, {
      sceneIds: [scene.id],
      turnIds: ['turn-7'],
      reason: '用户要求静默封存该段高冲突对话',
      date: new Date('2026-12-07T11:10:00.000Z'),
      sealShortId: '3c4d',
    })

    expect(sealed.sealedSceneIds).toEqual([scene.id])
    expect(sealed.sealedTurnIds).toEqual(['turn-7'])
    expect(store.paths.isSealedPath(sealed.sealedFilePath)).toBe(true)

    // Active reads exclude tombstones; tombstone flag exists when inspected explicitly
    expect(await store.listScenes(meta.id)).toHaveLength(0)
    expect(await store.listTurns(meta.id)).toHaveLength(0)
    const tombstones = await store.listScenes(meta.id, { includeTombstones: true })
    expect(tombstones).toHaveLength(1)
    expect(tombstones[0]!.sealed).toBe(true)
    expect(tombstones[0]!.sealId).toBe(sealed.sealId)

    // Full vault scan outside Global/Sealed/ MUST have 0 hits of secretText
    const nonSealedFiles = await collectFilesExcludingSealed(
      store.paths.root,
      store.paths.sealedRoot(),
    )
    for (const filePath of nonSealedFiles) {
      const content = await readFile(filePath, 'utf8')
      expect(content).not.toContain(secretText)
    }

    // OriginVerifier no longer validates sealed scene or turn
    const verifier = await store.buildOriginVerifier()
    expect(verifier.hasScene!(meta.id, scene.id)).toBe(false)
    expect(verifier.hasTurn!(meta.id, 'turn-7')).toBe(false)
    expect(verifier.verifyQuote!(meta.id, 'turn-7', secretText)).toBe(false)
  })

  it('preserves cited original turns into Global/Evidence/ on 30-day prune while enforcing density gate (P0-1 + Chapter 4.3)', async () => {
    const start = new Date('2026-11-01T08:00:00.000Z')
    const meaningful = await store.createSession({
      title: '长工程重构会话',
      projectSlug: 'dsh-narrative-memory',
      preset: 'engineering',
      mode: 'standard',
      date: start,
      shortId: 'cc33dd',
    })

    for (let i = 1; i <= 6; i += 1) {
      const res = await store.appendTurn(meaningful.id, {
        turnId: `t-${String(i)}`,
        turn: i,
        userText:
          i === 4
            ? '第 4 轮我们定下了不可违背的证据保底规则'
            : `第 ${String(i)} 轮推进模块实现`,
        assistantText: `完成第 ${String(i)} 轮改动`,
      })
      expect(res.appended).toBe(true)
    }
    const dup = await store.appendTurn(meaningful.id, {
      turnId: 't-3',
      turn: 3,
      userText: '重复事件',
      assistantText: '重复回复',
    })
    expect(dup.appended).toBe(false)
    expect(dup.duplicate).toBe(true)
    expect((await store.listTurns(meaningful.id)).length).toBe(6)

    await store.appendChapter(meaningful.id, {
      fromTurn: 1,
      toTurn: 6,
      title: '完成 Phase 1 脚手架与路径工厂',
      pivot: '确认 Windows 保留名统一前缀过滤',
      claimIds: ['claim-01'],
    })
    expect((await store.listChapters(meaningful.id)).length).toBe(1)

    await store.transitionStatus(meaningful.id, 'promoted')
    await store.transitionStatus(meaningful.id, 'dirty')
    await store.archiveSession(meaningful.id, new Date('2026-11-02T00:00:00.000Z'))
    await expect(store.transitionStatus(meaningful.id, 'promoted')).rejects.toThrow(
      InvalidSessionTransitionError,
    )

    // Before 30 days: keep
    const day15 = await store.pruneExpiredTurns(meaningful.id, new Date('2026-11-17T00:00:00.000Z'))
    expect(day15.decision.action).toBe('keep')
    expect(day15.purged).toBe(false)

    // After 30 days: turn t-4 is cited -> preserved into Global/Evidence/, turns.jsonl purged, gap emitted
    const day35 = await store.pruneExpiredTurns(
      meaningful.id,
      new Date('2026-12-07T00:00:00.000Z'),
      { citedTurnIds: new Set(['t-4']) },
    )
    expect(day35.decision.action).toBe('emit_gap_candidate')
    expect(day35.purged).toBe(true)
    expect(day35.preservedEvidenceCount).toBe(1)
    expect((await store.listTurns(meaningful.id)).length).toBe(0)

    // Cited turn t-4 MUST still verify cleanly after turns.jsonl was deleted!
    const verifierAfterPrune = await store.buildOriginVerifier()
    expect(verifierAfterPrune.hasTurn!(meaningful.id, 't-4')).toBe(true)
    expect(
      verifierAfterPrune.verifyQuote!(meaningful.id, 't-4', '不可违背的证据保底规则'),
    ).toBe(true)
    expect(verifierAfterPrune.hasTurn!(meaningful.id, 't-1')).toBe(false)

    // Short 2-turn trivial session -> silent_purge after 30 days
    const trivial = await store.createSession({
      title: '顺手查个命令',
      projectSlug: 'dsh-narrative-memory',
      date: start,
      shortId: 'dd44ee',
    })
    await store.appendTurn(trivial.id, {
      turnId: 'q-1',
      turn: 1,
      userText: 'git status 怎么看',
      assistantText: '运行 git status',
    })
    await store.archiveSession(trivial.id, new Date('2026-11-02T00:00:00.000Z'))
    const trivialPrune = await store.pruneExpiredTurns(
      trivial.id,
      new Date('2026-12-07T00:00:00.000Z'),
    )
    expect(trivialPrune.decision.action).toBe('silent_purge')
    expect(trivialPrune.gapCandidate).toBeUndefined()
    expect(trivialPrune.purged).toBe(true)

    // local-only expires in 7 days and always silent_purge
    const localOnly = await store.createSession({
      title: '一次性脚本调试',
      projectSlug: 'dsh-narrative-memory',
      mode: 'local-only',
      date: start,
      shortId: 'ee55ff',
    })
    expect(localOnly.turnsRetentionDays).toBe(7)
    await store.archiveSession(localOnly.id, new Date('2026-11-02T00:00:00.000Z'))
    const localDecision = evaluateTurnRetention(
      await store.getSessionMeta(localOnly.id),
      new Date('2026-11-10T00:00:00.000Z'),
    )
    expect(localDecision.action).toBe('silent_purge')
    expect(localDecision.retentionDays).toBe(7)
  })

  it('parses frontmatter ending at EOF, strips harness runtime blocks, clips at sentence boundary without mid-ellipsis (P0-3), and keeps turnCount exact under concurrent writes (P0-4)', async () => {
    const eofDoc = '---\nid: "test-eof"\nsealed: true\n---'
    const parsed = parseFrontmatterDoc(eofDoc)
    expect(parsed.frontmatter['id']).toBe('test-eof')
    expect(parsed.frontmatter['sealed']).toBe(true)
    expect(parsed.body).toBe('')

    const noisyTurn = [
      '你好，这是测试会话。',
      'The user changed the approval policy from "ask" to "never".',
      '<system-reminder>',
      'Image tools current default provider: seedream',
      '</system-reminder>',
      'Time sampled while preparing turn 1, step 1: 2026-12-08T00:39:05+08:00',
      'Browser time zone for this request: Asia/Shanghai.',
      'Elapsed since the preceding model-visible message: unavailable.',
    ].join('\n')
    expect(stripHarnessRuntimeBlocks(noisyTurn)).toBe('你好，这是测试会话。')

    const longSentence = '第一句交代背景。第二句说明方案。第三句补充细节。第四句确认验证步骤。第五句准备收尾。'
    const clipped = clipRawText(longSentence, 26)
    expect(clipped.length).toBeLessThanOrEqual(26)
    expect(clipped.endsWith('。')).toBe(true)
    expect(clipped).not.toContain('…（中略）…')

    // P0-4: Concurrent appendTurn + updatePage MUST never drift meta.turnCount from turns.jsonl
    const meta = await store.createSession({
      title: '并发写盘一致性测试',
      projectSlug: 'dsh-narrative-memory',
      shortId: 'cc04aa',
    })
    await Promise.all([
      store.appendTurn(meta.id, { turnId: 't-1', turn: 1, userText: '第一句', assistantText: '答1' }),
      store.appendTurn(meta.id, { turnId: 't-2', turn: 2, userText: '第二句', assistantText: '答2' }),
      store.updatePage(meta.id, { now: '并发更新此刻页' }),
      store.appendTurn(meta.id, { turnId: 't-3', turn: 3, userText: '第三句', assistantText: '答3' }),
      store.appendTurn(meta.id, { turnId: 't-4', turn: 4, userText: '第四句', assistantText: '答4' }),
    ])
    const afterMeta = await store.getSessionMeta(meta.id)
    const turnsOnDisk = await store.listTurns(meta.id)
    expect(turnsOnDisk).toHaveLength(4)
    expect(afterMeta.turnCount).toBe(turnsOnDisk.length)
  })

  it('auto-generates concise NarrativeVault/README.md (<= 35 lines) on first init and never overwrites existing README (P2-8)', async () => {
    await store.createSession({
      title: '首次建库触发README',
      projectSlug: 'dsh-narrative-memory',
      shortId: 'rd001a',
    })

    const readmePath = store.paths.vaultReadmeFile()
    const content = await readFile(readmePath, 'utf8')
    const lineCount = content.trimEnd().split('\n').length
    expect(lineCount).toBeLessThanOrEqual(35)
    expect(content).toContain('Global/Sealed/')
    expect(content).toContain('首次触发后自动生成')
    expect(content).toContain('narrative:now')

    // User edits README.md -> subsequent ensureVaultReadme / createSession MUST NOT overwrite it
    const customReadme = '# 我的自定义记忆库说明\n请勿覆盖我。\n'
    await writeFile(readmePath, customReadme, 'utf8')
    expect(await ensureVaultReadme(store.paths)).toBe(false)
    await store.createSession({
      title: '第二次建会话',
      projectSlug: 'dsh-narrative-memory',
      shortId: 'rd002b',
    })
    expect(await readFile(readmePath, 'utf8')).toBe(customReadme)
  })

  it('manages three-column project climate with parameterized label (P1-6), Windows reserved names, and custom headings', async () => {
    const initialized = await climateStore.initClimate(
      'CON',
      {
        pitfalls: '静态导入宿主管线会破坏优雅降级。',
        rhythm: '在这个项目里喜欢先跑通核心单测再考虑后续模块。',
        tone: '简短直接、证据先行。',
      },
      { userReferenceLabel: '他' },
    )

    expect(initialized.projectSlug).toBe('n-con')
    expect(initialized.userReferenceLabel).toBe('他')
    expect(initialized.raw).toContain('## 他的节奏')
    expect(store.paths.projectClimateFile('CON')).toContain('narrative-climate-n-con.md')

    // Human edits heading
    const climatePath = store.paths.projectClimateFile('CON')
    const raw = await readFile(climatePath, 'utf8')
    await writeFile(climatePath, raw.replace('## 这里的坑', '## 本仓高频雷区'), 'utf8')

    const updated = await climateStore.updateClimate('CON', {
      pitfalls: '静态导入宿主包与绕过 paths.ts 硬编码路径都会踩雷。',
    })
    expect(updated.sections.pitfalls).toContain('绕过 paths.ts')
    expect(updated.sections.rhythm).toContain('先跑通核心单测')
    expect(updated.sections.tone).toBe('简短直接、证据先行。')
    expect(updated.raw).toContain('## 本仓高频雷区')
  })

  it('Phase 2.7 P1-3: clipRawText rolls back before broken Markdown tables and unclosed fenced code blocks', () => {
    const withTable = [
      '前文已经说清楚了座位分布和结论。',
      '',
      '| 座位 | 性格 | 用例 |',
      '|---|---|---|',
      '| sidebar.right | 边聊边看 | 本场工作页 |',
      '| settings.section | 停下来配参数 | 自检台与置顶 |',
    ].join('\n')
    const clippedTable = clipRawText(withTable, 70)
    expect(clippedTable).toBe('前文已经说清楚了座位分布和结论。')
    expect(clippedTable).not.toContain('| sidebar.right')

    const withCode = [
      '这一段总结完毕。',
      '',
      '```ts',
      'export function example() {',
      '  return "very long code line that will be cut right inside the fence"',
      '}',
      '```',
    ].join('\n')
    const clippedCode = clipRawText(withCode, 48)
    expect(clippedCode).toBe('这一段总结完毕。')
    expect(clippedCode).not.toContain('```')
  })

  it('Phase 2.7 P1-2: isolates synthetic checkpoint summaries from listTurns, quote verification, and OriginVerifier', async () => {
    const checkpoint =
      'This is an automatically generated checkpoint condensing earlier conversation turns.'
    expect(isSyntheticHarnessMessage(checkpoint)).toBe(true)
    expect(isSyntheticHarnessMessage('普通中文对话')).toBe(false)

    const meta = await store.createSession({
      title: '合成摘要隔离验证',
      projectSlug: 'dsh-narrative-memory',
      shortId: 'syn01a',
    })
    const res = await store.appendTurn(meta.id, {
      turnId: 'turn-1',
      turn: 1,
      userText: checkpoint,
      assistantText: '收到摘要，继续推进。',
    })
    expect(res.record.synthetic).toBe(true)

    // Default listTurns excludes synthetic records; explicit flag can still inspect them
    expect(await store.listTurns(meta.id)).toHaveLength(0)
    expect(await store.listTurns(meta.id, { includeSynthetic: true })).toHaveLength(1)

    // Trying to quote synthetic checkpoint text MUST downgrade to derived & quoteVerified=false
    const scene = await store.appendScene(meta.id, {
      turn: 1,
      turnId: 'turn-1',
      title: '误引压缩摘要',
      body: '试图把系统合成摘要当真人原话。',
      quote: 'automatically generated checkpoint condensing',
    })
    expect(scene.quoteVerified).toBe(false)
    expect(scene.provenance).toBe('derived')

    const verifier = await store.buildOriginVerifier()
    expect(verifier.hasTurn!(meta.id, 'turn-1')).toBe(false)
    expect(
      verifier.verifyQuote!(meta.id, 'turn-1', 'automatically generated checkpoint condensing'),
    ).toBe(false)
  })

  it('Phase 2.10+: appendTurn preserves promoted status when turn <= promotedThroughTurn and marks dirty on newer turns', async () => {
    const meta = await store.createSession({
      title: '同轮手动沉淀状态保持测试',
      projectSlug: 'demo-project',
      shortId: 'prm01a',
    })
    await store.appendTurn(meta.id, {
      turnId: 'turn-1',
      turn: 1,
      userText: '第一轮讨论。',
      assistantText: '好的。',
    })
    await store.transitionStatus(meta.id, 'promoted')
    await store.advancePromotedThroughTurn(meta.id, 3)

    // In-turn consolidation finished at turn 3 before turn/end persisted turn-3 -> status stays promoted!
    await store.appendTurn(meta.id, {
      turnId: 'turn-3',
      turn: 3,
      userText: '第 3 轮手动沉淀后结束本轮。',
      assistantText: '已完成沉淀。',
    })
    expect((await store.getSessionMeta(meta.id)).status).toBe('promoted')

    // Turn 4 > promotedThroughTurn (3) -> status transitions back to dirty
    await store.appendTurn(meta.id, {
      turnId: 'turn-4',
      turn: 4,
      userText: '第 4 轮新内容。',
      assistantText: '记忆里最危险的是没人跟它吵架的那条。',
    })
    expect((await store.getSessionMeta(meta.id)).status).toBe('dirty')

    // Speaker-aware quote check: assistant self-quote MUST downgrade to derived, user quote stays original
    const selfQuoted = await store.appendScene(meta.id, {
      turn: 4,
      turnId: 'turn-4',
      title: '助手自述不得洗白为 original',
      body: '助手自己总结了一句金句。',
      quote: '记忆里最危险的是没人跟它吵架的那条',
    })
    expect(selfQuoted.quoteVerified).toBe(false)
    expect(selfQuoted.provenance).toBe('derived')

    const userQuoted = await store.appendScene(meta.id, {
      turn: 4,
      turnId: 'turn-4',
      title: '用户原话通过校验',
      body: '用户推进了新内容。',
      quote: '第 4 轮新内容',
    })
    expect(userQuoted.quoteVerified).toBe(true)
    expect(userQuoted.provenance).toBe('original')

    const verifier = await store.buildOriginVerifier([meta.id])
    expect(verifier.verifyQuoteSpeaker!(meta.id, 'turn-4', '第 4 轮新内容')).toBe('user')
    expect(verifier.verifyQuoteSpeaker!(meta.id, 'turn-4', '记忆里最危险的是没人跟它吵架的那条')).toBe(
      'assistant',
    )
  })
})
