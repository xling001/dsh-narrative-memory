import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  apply,
  ContextPressureGuard,
  formatErrorDetail,
  MAX_COMBINED_TOOL_DESCRIPTION_TOKENS,
  measureToolDescriptionsTokens,
  NARRATIVE_TOOL_SPECS,
  normalizeHostPreset,
  parsePressureValue,
  redactSecrets,
  redactSecretsDetailed,
  throttleReasoningControls,
} from '../src/dsh-bridge/index.js'
import type { CordisLike } from '../src/dsh-bridge/index.js'

describe('M7 dsh-bridge — redaction, reasoning throttle, compact tools, pressure debounce & Cordis entry', () => {
  let tempDir: string

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'dsh-nm-v2-m7-'))
  })

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true })
  })

  it('redacts high-risk secrets (API keys, GitHub PAT, AWS, Bearer, JWT, PEM, passwords)', () => {
    const dirty = [
      'key=sk-proj-1234567890abcdefghijklmnop',
      'gh=ghp_1234567890abcdefghij1234567890',
      'aws=AKIAIOSFODNN7EXAMPLE',
      'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdef1234567890',
      'password=superSecretPassword99',
    ].join('\n')

    const res = redactSecretsDetailed(dirty)
    expect(res.redactedCount).toBeGreaterThanOrEqual(5)
    expect(res.text).not.toContain('sk-proj-')
    expect(res.text).not.toContain('ghp_')
    expect(res.text).not.toContain('AKIAIOSFODNN7EXAMPLE')
    expect(res.text).not.toContain('superSecretPassword99')
    expect(redactSecrets('普通中文对话不受影响')).toBe('普通中文对话不受影响')
  })

  it('normalizes composite DSH agentPreset names (companion/writing/legal take precedence over cc/engineering)', () => {
    expect(normalizeHostPreset('gemini-ccflash-companion-writing')).toBe('companion')
    expect(normalizeHostPreset('gemini-ccflash-legal')).toBe('legal')
    expect(normalizeHostPreset('lean-win')).toBe('engineering')
    expect(normalizeHostPreset('ptc-coder')).toBe('engineering')
    expect(normalizeHostPreset('gemini-ccflash')).toBe('engineering')
  })

  it('enforces DSH reasoning throttle ONLY on existing keys and never invents keys for non-reasoning models (P0-2)', () => {
    const throttled = throttleReasoningControls({
      reasoningEffort: 'high',
      thinkingBudget: 8192,
      reasoning: { effort: 'xhigh', summary: 'auto' },
      temperature: 0.4,
    })
    expect(throttled['reasoningEffort']).toBe('low')
    expect(throttled['thinkingBudget']).toBe(1024)
    expect((throttled['reasoning'] as Record<string, unknown>)['effort']).toBe('low')
    expect(throttled['temperature']).toBe(0.4)

    // Non-reasoning model controls MUST be returned intact with zero invented keys
    const nonReasoning = throttleReasoningControls({ temperature: 0.5 })
    expect(nonReasoning).toEqual({ temperature: 0.5 })
    expect('reasoningEffort' in nonReasoning).toBe(false)
    expect('thinkingBudget' in nonReasoning).toBe(false)
  })

  it('keeps all 4 model-facing tools <= 320 tokens combined, with DSH-required output { schema, render } and readable error formatting (P0-1 & P0-2)', () => {
    expect(NARRATIVE_TOOL_SPECS).toHaveLength(4)
    const totalTokens = measureToolDescriptionsTokens()
    expect(totalTokens).toBeLessThanOrEqual(MAX_COMBINED_TOOL_DESCRIPTION_TOKENS)

    for (const spec of NARRATIVE_TOOL_SPECS) {
      expect(spec.output).toBeDefined()
      expect(spec.output.schema['type']).toBe('object')
      const blocks = spec.output.render({}, { ok: true, message: 'ok-msg', text: 'ok-text' })
      expect(blocks).toEqual([{ type: 'text', text: 'ok-text' }])
    }

    // Non-Error thrown objects must never format as empty "{}"
    const nonErrorObj = Object.defineProperty({}, 'detail', { value: 'missing output', enumerable: false })
    expect(formatErrorDetail(nonErrorObj)).toContain('missing output')
    expect(formatErrorDetail(new Error('boom'))).toContain('boom')
  })

  it('enforces dual-threshold debounce, live DSH contextPressure shape, turn-rhythm (>=12), hydration, and single-flight on ContextPressureGuard', async () => {
    // Live DSH tokenMeter.contextPressure() returns { pressureTokens, projectedTokens, contextWindow }
    expect(
      parsePressureValue({ pressureTokens: 820_000, projectedTokens: 850_000, contextWindow: 1_000_000 }),
    ).toBeCloseTo(0.82, 4)
    expect(
      parsePressureValue({ projectedTokens: 500_000, contextWindow: 1_000_000 }),
    ).toBeCloseTo(0.5, 4)

    const guard = new ContextPressureGuard({
      pressureThreshold: 0.78,
      minTurnsBetweenFlushes: 6,
      minDeltaTokens: 2500,
      turnRhythmInterval: 12,
    })
    const sid = 'ns-20261207-pf001a'

    let hostPressure: unknown = { pressureTokens: 500_000, contextWindow: 1_000_000 }
    const mockMeter = { contextPressure: () => hostPressure as never }

    // Below threshold & < 12 turns -> no flush
    expect(guard.evaluate(sid, 8, mockMeter, {}).shouldFlush).toBe(false)

    // Low pressure on 1M window, but unpromoted turns >= 12 -> triggers turn_rhythm!
    const rhythmEval = guard.evaluate(sid, 12, mockMeter, {}, { promotedThroughTurn: 0 })
    expect(rhythmEval.shouldFlush).toBe(true)
    expect(rhythmEval.triggerKind).toBe('turn_rhythm')

    // Persisted lastFlushedTurn hydration prevents premature re-trigger after restart
    const restarted = new ContextPressureGuard({ turnRhythmInterval: 12 })
    restarted.hydrateLastFlushedTurn(sid, 10)
    expect(restarted.getLastFlushedTurn(sid)).toBe(10)
    expect(
      restarted.evaluate(sid, 15, mockMeter, {}, { promotedThroughTurn: 10 }).shouldFlush,
    ).toBe(false)

    // Above threshold + turn >= 6 -> triggers pressure flush!
    hostPressure = { pressureTokens: 850_000, contextWindow: 1_000_000 }
    let flushRuns = 0
    const first = await guard.runIfDue(sid, 8, mockMeter, {}, async () => {
      flushRuns += 1
    })
    expect(first.triggered).toBe(true)
    expect(first.evaluation.mode).toBe('host_meter')
    expect(first.evaluation.triggerKind).toBe('pressure')
    expect(flushRuns).toBe(1)

    // Immediate next turn (turn 9, delta < 2500, turnsSinceLastFlush = 1 < 6) -> debounced!
    const second = await guard.runIfDue(sid, 9, mockMeter, {}, async () => {
      flushRuns += 1
    })
    expect(second.triggered).toBe(false)
    expect(flushRuns).toBe(1)

    // Large delta >= 2500 tokens on turn 10 -> triggers even though turns < 6!
    guard.recordTurnText(sid, '很长的工具日志上下文内容测试。'.repeat(250))
    const third = await guard.runIfDue(sid, 10, mockMeter, {}, async () => {
      flushRuns += 1
    })
    expect(third.triggered).toBe(true)
    expect(flushRuns).toBe(2)

    // Without host tokenMeter -> graceful fallback to estimated mode
    const estEval = guard.evaluate('ns-20261207-est01a', 10, undefined, {})
    expect(estEval.mode).toBe('estimated')
  })

  it('wires Cordis apply(ctx, config) cleanly: byte-stable systemPrompt snapshot, >=4-turn page_update rate limit, secret-redacted capture, and compaction refresh', async () => {
    const listeners = new Map<string, ((...args: unknown[]) => unknown)[]>()
    let registeredSection: { text: (ctx?: unknown) => string } | undefined
    const registeredTools: string[] = []

    const mockCtx: CordisLike = {
      get: (serviceName: string) => {
        if (serviceName === 'systemPrompt') {
          return {
            section: (spec: { text: (ctx?: unknown) => string }) => {
              registeredSection = spec
            },
          }
        }
        if (serviceName === 'tools') {
          return {
            register: (spec: { name: string }) => {
              registeredTools.push(spec.name)
            },
          }
        }
        return undefined
      },
      on: (eventName, fn) => {
        const list = listeners.get(eventName) ?? []
        list.push(fn as (...args: unknown[]) => unknown)
        listeners.set(eventName, list)
      },
      effect: (fn) => fn(),
      inject: (_names, cb) => cb(mockCtx),
    }

    const runtime = apply(mockCtx, { vaultPath: tempDir })
    expect(runtime.capabilities.systemPrompt).toBe(true)
    expect(runtime.capabilities.tools).toBe(true)
    expect(runtime.capabilities.sessionEvents).toBe(true)
    expect(registeredTools).toEqual([
      'narrative_capture',
      'narrative_page_update',
      'memory_recall',
      'narrative_consolidate',
    ])

    // Create a real session and warm its standing snapshot
    await runtime.globalStore.writeHorizon({
      body: '我正验证 M7 最小接线与快照缓存稳定。',
      actor: 'model',
    })
    const meta = await runtime.sessionStore.createSession({
      title: 'M7 接线会话',
      projectSlug: 'dsh-narrative-memory',
      preset: 'engineering',
      shortId: 'm701aa',
    })
    await runtime.warmStandingSnapshot({
      sessionId: meta.id,
      projectSlug: meta.projectSlug,
      preset: meta.preset,
    })

    const snapTurn1 = registeredSection!.text({ agent: { sessionId: meta.id } })
    expect(snapTurn1).toContain('我正验证 M7 最小接线')

    // Tool: narrative_page_update at turn 2 succeeds; turn 4 (< 4 turns later) is rate-limited; turn 6 succeeds!
    const u1 = await runtime.toolHandlers.narrative_page_update(
      { sessionId: meta.id, turn: 2 },
      { now: '第 2 轮更新主线，不含密钥 sk-live-secret1234567890abcd' },
    )
    expect(u1.ok).toBe(true)
    expect(u1.deferred).toBe(false)
    expect((await runtime.sessionStore.readPage(meta.id)).sections.now).not.toContain('sk-live-')

    const u2 = await runtime.toolHandlers.narrative_page_update(
      { sessionId: meta.id, turn: 4 },
      { now: '第 4 轮试图过频更新' },
    )
    expect(u2.ok).toBe(true)
    expect(u2.deferred).toBe(true)

    const u3 = await runtime.toolHandlers.narrative_page_update(
      { sessionId: meta.id, turn: 6 },
      { now: '第 6 轮合法更新主线' },
    )
    expect(u3.ok).toBe(true)
    expect(u3.deferred).toBe(false)
    expect((await runtime.sessionStore.getSessionMeta(meta.id)).pageUpdatedAtTurn).toBe(6)

    // Phase 2.10: Strict KV Cache preservation — mid-session `narrative_page_update`
    // stays in conversation tool history and NEVER invalidates `systemPrompt.section`!
    const snapBeforeCompact = registeredSection!.text({ agent: { sessionId: meta.id } })
    expect(snapBeforeCompact).toBe(snapTurn1)

    // Emit live DSH `thread/compacted` -> invalidates & refreshes snapshot cleanly!
    await runtime.sessionStore.updatePage(meta.id, { now: '压缩后恢复的最新主线' }, { turn: 10 })
    for (const fn of listeners.get('session/event') ?? []) {
      fn({ id: meta.id, project: meta.projectSlug, preset: meta.preset }, { type: 'thread/compacted' })
    }
    await new Promise((r) => setTimeout(r, 60))
    const snapAfterCompact = registeredSection!.text({ agent: { sessionId: meta.id } })
    expect(snapAfterCompact).toContain('压缩后恢复的最新主线')
    expect((await runtime.sessionStore.getSessionMeta(meta.id)).lastFlushedTurn).toBeGreaterThanOrEqual(0)
  })

  it('P0-1/2/3/4 + P1-2: real DSH UUID session via formal host services (workingDirectory/agentPresets/sessionTitle), exec.agent.session unwrapping, purified turns, and cross-session borrowing', async () => {
    const listeners = new Map<string, ((...args: unknown[]) => unknown)[]>()
    let registeredSection: { text: (ctx?: unknown) => string } | undefined
    const registeredTools = new Map<
      string,
      {
        output: { schema: Record<string, unknown>; render: (a: unknown, v: unknown) => unknown }
        execute: (args: Record<string, unknown>, execCtx?: unknown) => Promise<unknown>
      }
    >()
    const warnLogs: string[] = []

    const hostUuid = 'session-550e8400-e29b-41d4-a716-446655440000'
    const mockCtx: CordisLike = {
      get: (serviceName: string) => {
        if (serviceName === 'systemPrompt') {
          return {
            section: (spec: { text: (ctx?: unknown) => string }) => {
              registeredSection = spec
            },
          }
        }
        if (serviceName === 'tools') {
          return {
            register: (spec: {
              name: string
              output?: { schema: Record<string, unknown>; render: (a: unknown, v: unknown) => unknown }
              execute: (args: Record<string, unknown>, execCtx?: unknown) => Promise<unknown>
            }) => {
              // Enforce real DSH host contract: output { schema, render } is mandatory!
              if (spec.output === undefined || typeof spec.output.render !== 'function') {
                throw { code: 'INVALID_TOOL', message: 'missing output' }
              }
              registeredTools.set(spec.name, { output: spec.output, execute: spec.execute })
            },
          }
        }
        if (serviceName === 'workingDirectory') {
          return {
            get: (s: { id?: string }) =>
              s?.id === hostUuid ? '/workspace/demo-project' : undefined,
          }
        }
        if (serviceName === 'agentPresets') {
          return {
            presetForSession: (s: { id?: string }) =>
              s?.id === hostUuid ? 'gemini-ccflash-companion-writing' : undefined,
          }
        }
        if (serviceName === 'sessionTitle') {
          return { get: () => undefined }
        }
        return undefined
      },
      on: (eventName, fn) => {
        const list = listeners.get(eventName) ?? []
        list.push(fn as (...args: unknown[]) => unknown)
        listeners.set(eventName, list)
      },
      effect: (fn) => fn(),
      inject: (_names, cb) => cb(mockCtx),
      logger: {
        info: () => {},
        warn: (msg: string, ...rest: unknown[]) => {
          warnLogs.push(`${msg} ${rest.map(String).join(' ')}`)
        },
      },
    }

    const runtime = apply(mockCtx, { vaultPath: tempDir })
    expect(registeredTools.size).toBe(4)
    await runtime.globalStore.writeHorizon({
      body: '我正准备在真实 DSH 桌面端跑起 v2 叙事记忆。',
      actor: 'model',
    })

    // Host session without inline header.cwd / title — forces formal host service lookup + user-text title!
    const hostSession = { id: hostUuid }
    const emit = (event: Record<string, unknown>): void => {
      for (const fn of listeners.get('session/event') ?? []) {
        fn(hostSession, event)
      }
    }

    emit({
      type: 'user/message',
      data: {
        text: [
          '今天先帮我核对路径映射，确认不会漏掉真实原话。',
          '<system-reminder>',
          'Image tools current default provider: seedream',
          '</system-reminder>',
          'Time sampled while preparing turn 1, step 1: 2026-12-08T00:39:05+08:00',
        ].join('\n'),
      },
    })
    emit({ type: 'assistant/message', data: { text: '好的，我这就检查 host-session-map.json 映射。' } })
    emit({ type: 'turn/end', data: { turn: 1 } })

    await new Promise((r) => setTimeout(r, 90))

    // 1. Resolved via formal DSH host services (cwd -> demo-project, preset -> companion, title -> first clean utterance)
    const nsId = runtime.hostSessionMap.getNsIdSync(hostUuid)
    expect(nsId).toBeDefined()
    const mapRaw = JSON.parse(await readFile(runtime.paths.hostSessionMapFile(), 'utf8')) as {
      hostToNs: Record<string, string>
    }
    expect(mapRaw.hostToNs[hostUuid]).toBe(nsId)

    const meta = await runtime.sessionStore.getSessionMeta(nsId!)
    expect(meta.projectSlug).toBe('demo-project')
    expect(meta.preset).toBe('companion')
    expect(meta.title).toContain('今天先帮我核对路径映射')
    expect(meta.title).not.toContain('session-')

    // Harness runtime blocks stripped cleanly from turns.jsonl
    const turns = await runtime.sessionStore.listTurns(nsId!)
    expect(turns).toHaveLength(1)
    expect(turns[0]!.userText).toBe('今天先帮我核对路径映射，确认不会漏掉真实原话。')
    expect(turns[0]!.userText).not.toContain('<system-reminder>')
    expect(turns[0]!.userText).not.toContain('seedream')

    // 2. Tools unwrap nested DSH `exec.agent.session`!
    const execCtx = { agent: { session: hostSession }, turn: 1, turnId: 'turn-1' }
    const captureRes = (await registeredTools.get('narrative_capture')!.execute(
      {
        title: 'UUID首轮原话',
        body: '第 1 轮她强调要确认不会漏掉真实原话。',
        quote: '确认不会漏掉真实原话',
      },
      execCtx,
    )) as { ok: boolean; provenance?: string }
    expect(captureRes.ok).toBe(true)
    expect(captureRes.provenance).toBe('original')

    // Invalid chapter span > 30: drops chapter WITHOUT blocking page write
    const badChapter = (await registeredTools.get('narrative_page_update')!.execute(
      {
        now: '先更新此刻页，超大跨度章节应被丢弃但不阻断写页。',
        chapter: { fromTurn: 1, toTurn: 50, title: '跨度过大', pivot: '应被丢弃' },
      },
      { agent: { session: hostSession }, turn: 2 },
    )) as { ok: boolean; chapterAppended?: boolean; chapterDroppedReason?: string }
    expect(badChapter.ok).toBe(true)
    expect(badChapter.chapterAppended).toBe(false)
    expect(badChapter.chapterDroppedReason).toBeDefined()
    expect((await runtime.sessionStore.listChapters(nsId!))).toHaveLength(0)

    const updateRes = (await registeredTools.get('narrative_page_update')!.execute(
      {
        now: '我正推进真机 UUID 映射核验；分岔：无；搁置：无。',
        facts: '（第 1 轮：确认 UUID 已自动映射到 ns 会话并落盘）',
        chapter: { fromTurn: 1, toTurn: 5, title: '打通 UUID 映射', pivot: '自动建会话与预热生效' },
      },
      { agent: { session: hostSession }, turn: 6 },
    )) as { ok: boolean; chapterAppended?: boolean }
    expect(updateRes.ok).toBe(true)
    expect(updateRes.chapterAppended).toBe(true)
    expect((await runtime.sessionStore.listChapters(nsId!))).toHaveLength(1)

    const factsRecall = (await registeredTools.get('memory_recall')!.execute(
      { query: 'session:facts' },
      { agent: { session: hostSession }, turn: 6 },
    )) as { ok: boolean; text: string }
    expect(factsRecall.ok).toBe(true)
    expect(factsRecall.text).toContain('确认 UUID 已自动映射到 ns 会话并落盘')

    // P1-2: Cross-session read-only borrowing (`query: "session:<nsId>"`) from a second session
    const secondUuid = 'session-99999999-aaaa-bbbb-cccc-000000000001'
    const borrowRes = (await registeredTools.get('memory_recall')!.execute(
      { query: `session:${nsId!}` },
      { agent: { session: { id: secondUuid } }, turn: 1 },
    )) as { ok: boolean; text: string; includedCount: number }
    expect(borrowRes.ok).toBe(true)
    expect(borrowRes.text).toContain('跨会话借阅（只读）')
    expect(borrowRes.text).toContain('确认不会漏掉真实原话')
    expect(borrowRes.includedCount).toBeGreaterThanOrEqual(2)

    // Unresolved second session honestly recorded `unknown` + logged warning (never `default-project`)
    const secondNsId = runtime.hostSessionMap.getNsIdSync(secondUuid)!
    const secondMeta = await runtime.sessionStore.getSessionMeta(secondNsId)
    expect(secondMeta.projectSlug).toBe('unknown')
    expect(secondMeta.preset).toBe('unknown')
    expect(secondMeta.title).toMatch(/^第 \d+ 场 · \d{2}-\d{2}$/)
    expect(warnLogs.some((l) => l.includes('projectSlug="unknown"'))).toBe(true)

    // 3. Standing systemPrompt.section unwraps `context.agent.session` and returns NON-EMPTY snapshot!
    const standingText = registeredSection!.text({
      agent: { session: hostSession },
    })
    expect(standingText.length).toBeGreaterThan(0)
    expect(standingText).toContain('【写作底线契约】')
    expect(standingText).toContain('我正准备在真实 DSH 桌面端跑起 v2 叙事记忆')
  })

  it('Phase 2.7 P0-1, P0-2, P0-3, P1-1, P1-2: mid-turn capture verifies live quote (rejects fake), multi-chunk assistant concat, discrete stale reminder, manual consolidate, and legacy metadata backfill', async () => {
    const listeners = new Map<string, ((...args: unknown[]) => unknown)[]>()
    let registeredSection: { text: (ctx?: unknown) => string } | undefined
    const registeredTools = new Map<
      string,
      { execute: (args: Record<string, unknown>, execCtx?: unknown) => Promise<unknown> }
    >()

    const hostUuid = 'session-27000000-1111-2222-3333-444444444444'
    const hostSession = { id: hostUuid }

    const mockCtx: CordisLike = {
      get: (serviceName: string) => {
        if (serviceName === 'systemPrompt') {
          return {
            section: (spec: { text: (ctx?: unknown) => string }) => {
              registeredSection = spec
            },
          }
        }
        if (serviceName === 'tools') {
          return {
            register: (spec: {
              name: string
              execute: (args: Record<string, unknown>, execCtx?: unknown) => Promise<unknown>
            }) => {
              registeredTools.set(spec.name, { execute: spec.execute })
            },
          }
        }
        if (serviceName === 'workingDirectory') {
          return { get: () => '/workspace/demo-project' }
        }
        if (serviceName === 'agentPresets') {
          return { presetForSession: () => 'lean-win' }
        }
        return undefined
      },
      on: (eventName, fn) => {
        const list = listeners.get(eventName) ?? []
        list.push(fn as (...args: unknown[]) => unknown)
        listeners.set(eventName, list)
      },
      effect: (fn) => fn(),
      inject: (_names, cb) => cb(mockCtx),
    }

    const runtime = apply(mockCtx, { vaultPath: tempDir, idleConsolidationMs: 0 })
    const emit = (event: Record<string, unknown>): void => {
      for (const fn of listeners.get('session/event') ?? []) {
        fn(hostSession, event)
      }
    }

    // Turn 1: multi-chunk assistant messages must concatenate, NOT overwrite!
    emit({ type: 'user/message', data: { text: '先帮我看下这个插件的入口设计。' } })
    emit({ type: 'assistant/message', data: { text: '第一段：我先去查宿主注册表。' } })
    emit({ type: 'tool/call', data: { name: 'read' } })
    emit({ type: 'assistant/message', data: { text: '第二段：查完了，入口在 dsh-bridge。' } })
    emit({ type: 'turn/end', data: { turn: 1 } })
    await new Promise((r) => setTimeout(r, 80))

    const nsId = runtime.hostSessionMap.getNsIdSync(hostUuid)!
    const turn1List = await runtime.sessionStore.listTurns(nsId)
    expect(turn1List).toHaveLength(1)
    expect(turn1List[0]!.assistantText).toContain('第一段：我先去查宿主注册表。')
    expect(turn1List[0]!.assistantText).toContain('第二段：查完了，入口在 dsh-bridge。')

    // Turn 2: BEFORE turn/end arrives, user speaks and model immediately calls `narrative_capture`!
    emit({
      type: 'user/message',
      data: { text: '等一下，别看错过时文档了，这个是现在新版本的企划。' },
    })
    await new Promise((r) => setTimeout(r, 40))

    // Real quote from live Turn 2 buffer -> turn: 2, quoteVerified: true, provenance: 'original'!
    const liveCapture = (await registeredTools.get('narrative_capture')!.execute(
      {
        title: '别看错时文档',
        body: '她立刻把我从旧稿拽回新版定稿。',
        quote: '别看错过时文档了，这个是现在新版本的企划',
      },
      { agent: { session: hostSession } },
    )) as { ok: boolean; sceneId?: string; provenance?: string }
    expect(liveCapture.ok).toBe(true)
    expect(liveCapture.provenance).toBe('original')
    const scenesNow = await runtime.sessionStore.listScenes(nsId)
    expect(scenesNow).toHaveLength(1)
    expect(scenesNow[0]!.turn).toBe(2)
    expect(scenesNow[0]!.quoteVerified).toBe(true)
    expect(scenesNow[0]!.provenance).toBe('original')

    // Fabricated quote during Turn 2 -> Hard Gate STILL downgrades to derived!
    const fakeCapture = (await registeredTools.get('narrative_capture')!.execute(
      {
        title: '编造的一句原话',
        body: '试图编造用户没说过的话。',
        quote: '她亲口答应彻底重写整个后端架构',
      },
      { agent: { session: hostSession } },
    )) as { ok: boolean; provenance?: string }
    expect(fakeCapture.ok).toBe(true)
    expect(fakeCapture.provenance).toBe('derived')

    emit({ type: 'assistant/message', data: { text: '收到，切到新版定稿。' } })
    emit({ type: 'turn/end', data: { turn: 2 } })
    await new Promise((r) => setTimeout(r, 60))

    // Phase 2.10: Strict KV Cache — advancing turns 3..7 NEVER mutates `systemPrompt.section`!
    const snapAt2 = registeredSection!.text({ agent: { session: hostSession } })
    expect(snapAt2).toContain('【本场工作页】')
    for (let t = 3; t <= 7; t += 1) {
      emit({ type: 'user/message', data: { text: `推进第 ${String(t)} 轮讨论。` } })
      emit({ type: 'assistant/message', data: { text: `回复第 ${String(t)} 轮。` } })
      emit({ type: 'turn/end', data: { turn: t } })
    }
    await new Promise((r) => setTimeout(r, 120))
    expect(registeredSection!.text({ agent: { session: hostSession } })).toBe(snapAt2)

    // Tool-tail light reminder on memory_recall at turn 7 (zero KV Cache cost)
    const recallWithHint = (await registeredTools.get('memory_recall')!.execute(
      { query: 'session:facts' },
      { agent: { session: hostSession } },
    )) as { ok: boolean; text: string }
    expect(recallWithHint.text).toContain('轻提醒')

    // Phase 2.10: `memory_recall` surfaces verified bitemporal claims in live chat!
    await runtime.claimsStore.upsertClaim({
      entity: 'project:demo-project',
      attribute: 'kv_cache_rule',
      value: 'strict_session_start_or_compaction',
      statement: '系统提示只在开场与压缩后刷新',
      provenance: 'original',
      evidenceRef: 'turn-1: 架构核验结论',
      originSessionId: nsId,
      binding: 'project',
      projectSlug: 'demo-project',
    })
    const claimRecall = (await registeredTools.get('memory_recall')!.execute(
      { query: '系统提示压缩刷新' },
      { agent: { session: hostSession } },
    )) as { ok: boolean; text: string; includedCount: number }
    expect(claimRecall.ok).toBe(true)
    expect(claimRecall.text).toContain('【已核对判断 · claims】')
    expect(claimRecall.text).toContain('kv_cache_rule')

    // P0-2: Manual `narrative_consolidate` tool is wired (returns graceful llm_unavailable error in offline mock)
    const manualCons = (await registeredTools.get('narrative_consolidate')!.execute(
      {},
      { agent: { session: hostSession } },
    )) as { ok: boolean; status: string; message: string }
    expect(manualCons.status).toBe('failed')
    expect(manualCons.message).toContain('整理未完成')

    // P1-1: Lazy single-session backfill on access (zero full-vault startup scan!)
    const staleOld = await runtime.sessionStore.createSession({
      title: 'DSH 会话 session-',
      projectSlug: 'default-project',
      preset: 'general',
      shortId: 'old01a',
    })
    await runtime.sessionStore.appendTurn(staleOld.id, {
      turnId: 'turn-1',
      turn: 1,
      userText: '帮我核对一下旧会话标题自愈功能。',
      assistantText: '好的。',
    })
    await runtime.ensureMappedSession(staleOld.id)
    const repairedMeta = await runtime.sessionStore.getSessionMeta(staleOld.id)
    // Resolved via mock formal host service (`workingDirectory` -> demo-project)
    expect(repairedMeta.projectSlug).toBe('demo-project')
    expect(repairedMeta.title).toBe('帮我核对一下旧会话标题自愈功…')
  })

  it('Phase 2.7 P0-2: triggers idle consolidation timer & session/disposed lifecycle hook cleanly', async () => {
    const listeners = new Map<string, ((...args: unknown[]) => unknown)[]>()
    const mockCtx: CordisLike = {
      get: () => undefined,
      on: (eventName, fn) => {
        const list = listeners.get(eventName) ?? []
        list.push(fn as (...args: unknown[]) => unknown)
        listeners.set(eventName, list)
      },
      effect: (fn) => fn(),
      inject: (_names, cb) => cb(mockCtx),
    }

    const runtime = apply(mockCtx, { vaultPath: tempDir, idleConsolidationMs: 40 })
    const hostUuid = 'session-idle0000-1111-2222-3333-444444444444'
    const hostSession = { id: hostUuid }
    const emit = (event: Record<string, unknown>): void => {
      for (const fn of listeners.get('session/event') ?? []) {
        fn(hostSession, event)
      }
    }

    // Spy on consolidator.consolidateSession to verify idle & disposed triggers fire
    const consolidatedIds: string[] = []
    const origConsolidate = runtime.consolidator.consolidateSession.bind(runtime.consolidator)
    runtime.consolidator.consolidateSession = async (sessionId, opts) => {
      consolidatedIds.push(sessionId)
      return origConsolidate(sessionId, opts)
    }

    for (let t = 1; t <= 4; t += 1) {
      emit({ type: 'user/message', data: { text: `第 ${String(t)} 轮真实对话。` } })
      emit({ type: 'assistant/message', data: { text: `回复第 ${String(t)} 轮。` } })
      emit({ type: 'turn/end', data: { turn: t } })
    }

    // Wait past idleConsolidationMs (40ms) so idle trigger fires once
    await new Promise((r) => setTimeout(r, 140))
    const nsId = runtime.hostSessionMap.getNsIdSync(hostUuid)!
    expect(consolidatedIds.filter((id) => id === nsId).length).toBeGreaterThanOrEqual(1)

    // Top-level session/disposed lifecycle event also triggers end-of-session consolidation
    const beforeDisposed = consolidatedIds.length
    for (const fn of listeners.get('session/disposed') ?? []) {
      fn(hostSession)
    }
    await new Promise((r) => setTimeout(r, 80))
    expect(consolidatedIds.length).toBeGreaterThan(beforeDisposed)
  })

  it('Phase 2.8 P0-1 & P0-5: forked session starting at turn-12 (only 4 local turns) never prematurely consolidates, tracks exact positive unpromoted count, and backfills old pageUpdatedAtTurn', async () => {
    const listeners = new Map<string, ((...args: unknown[]) => unknown)[]>()
    let registeredSection: { text: (ctx?: unknown) => string } | undefined
    const mockCtx: CordisLike = {
      get: (serviceName: string) => {
        if (serviceName === 'systemPrompt') {
          return {
            section: (spec: { text: (ctx?: unknown) => string }) => {
              registeredSection = spec
            },
          }
        }
        return undefined
      },
      on: (eventName, fn) => {
        const list = listeners.get(eventName) ?? []
        list.push(fn as (...args: unknown[]) => unknown)
        listeners.set(eventName, list)
      },
      effect: (fn) => fn(),
      inject: (_names, cb) => cb(mockCtx),
    }

    const runtime = apply(mockCtx, {
      vaultPath: tempDir,
      idleConsolidationMs: 0,
      turnRhythmInterval: 12,
    })

    let consolidateCalls = 0
    runtime.consolidator.consolidateSession = async (sessionId) => {
      consolidateCalls += 1
      return {
        status: 'no_change',
        promptVersion: 'v2.0.2',
        sessionId,
        promotedThroughTurn: 0,
        horizonDecision: 'no_change',
        claimsChecked: 0,
        claimsUpdated: 0,
        claimsSuperseded: [],
        memoriesCreated: [],
        memoriesDowngraded: [],
        memoriesRejected: [],
        motifDigestedIds: [],
        portraitUpdated: false,
        llmCallsCount: 0,
        warnings: [],
        hardGateRejections: [],
      }
    }

    const forkUuid = 'session-fork0000-1111-2222-3333-444444444444'
    const forkSession = { id: forkUuid }
    const emit = (event: Record<string, unknown>): void => {
      for (const fn of listeners.get('session/event') ?? []) {
        fn(forkSession, event)
      }
    }

    // Forked session inherits parent turn numbers: 12, 13, 14, 15 (only 4 local turns!)
    for (const t of [12, 13, 14, 15]) {
      emit({ type: 'user/message', data: { text: `分叉后第 ${String(t)} 轮讨论。` } })
      emit({ type: 'assistant/message', data: { text: `回复第 ${String(t)} 轮。` } })
      emit({ type: 'turn/end', data: { turn: t } })
    }
    await new Promise((r) => setTimeout(r, 120))

    // MUST NOT have triggered 12-turn auto-consolidation on only 4 local turns!
    expect(consolidateCalls).toBe(0)
    const nsId = runtime.hostSessionMap.getNsIdSync(forkUuid)!
    expect(await runtime.sessionStore.countUnpromotedTurns(nsId)).toBe(4)

    // Advance cursor to turn 15, then add 2 more turns (16, 17) -> unpromotedTurns MUST be +2 (never 6 - 15 = -9!)
    await runtime.sessionStore.advancePromotedThroughTurn(nsId, 15)
    for (const t of [16, 17]) {
      emit({ type: 'user/message', data: { text: `继续推进第 ${String(t)} 轮。` } })
      emit({ type: 'assistant/message', data: { text: `回复第 ${String(t)} 轮。` } })
      emit({ type: 'turn/end', data: { turn: t } })
    }
    await new Promise((r) => setTimeout(r, 90))
    expect(await runtime.sessionStore.countUnpromotedTurns(nsId)).toBe(2)
    expect(consolidateCalls).toBe(0)

    // P0-5: Old session with non-empty page.md and pageUpdatedAtTurn === 0 gets backfilled automatically
    const legacyPageSession = await runtime.sessionStore.createSession({
      title: '旧工作页自愈测试',
      projectSlug: 'demo-project',
      preset: 'engineering',
      shortId: 'pg01aa',
      initialPage: { now: '已写过内容但 pageUpdatedAtTurn 仍为 0 的旧工作页。' },
    })
    for (const t of [12, 13, 14, 15, 16, 17, 18]) {
      await runtime.sessionStore.appendTurn(legacyPageSession.id, {
        turnId: `turn-${String(t)}`,
        turn: t,
        userText: `第 ${String(t)} 轮内容`,
        assistantText: `答 ${String(t)}`,
      })
    }
    expect((await runtime.sessionStore.getSessionMeta(legacyPageSession.id)).pageUpdatedAtTurn).toBe(0)
    await runtime.ensureMappedSession(legacyPageSession.id)
    const healedMeta = await runtime.sessionStore.getSessionMeta(legacyPageSession.id)
    expect(healedMeta.pageUpdatedAtTurn).toBe(12)
    // 6 local turns elapsed after turn 12 (turns 13..18)
    expect(await runtime.sessionStore.countTurnsAfter(legacyPageSession.id, healedMeta.pageUpdatedAtTurn)).toBe(6)
    void registeredSection
  })
})
