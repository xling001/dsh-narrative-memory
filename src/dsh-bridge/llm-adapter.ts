/**
 * DSH Host LLM Adapter (zero static `@deepseek-ai/*` imports):
 * Dynamically probes `ctx.get('llm')`, `ctx.get('agentDefaultModel')`, and
 * `@deepseek-ai/dsh-llm` at runtime while enforcing reasoning throttle rules
 * (`reasoningEffort: 'low'`, `thinkingBudget <= 1024`, `maxOutputTokens >= 12_000`).
 */

import type {
  ConsolidationLlmClient,
  ConsolidationLlmRequest,
  ConsolidationLlmResponse,
} from '../consolidator/types.js'
import { REASONING_THROTTLE_DEFAULTS } from '../linguistics/persona.js'

export interface CordisLike {
  get: (name: string) => unknown
  on: (name: string, listener: (...args: never[]) => unknown, options?: unknown) => unknown
  effect: (execute: () => unknown, label?: string) => unknown
  inject: (names: string[], callback: (context: CordisLike) => unknown) => unknown
  logger?: {
    info: (message: string, ...rest: unknown[]) => void
    warn: (message: string, ...rest: unknown[]) => void
  }
}

interface LlmServiceLike {
  prepareCall: (
    config: { provider: string; model: string; maxTokens?: number },
    signal: AbortSignal | undefined,
    configure?: (controls: Record<string, unknown>, model: unknown) => Record<string, unknown>,
  ) => Promise<{
    config: Record<string, unknown>
    stream: (options: Record<string, unknown>) => AsyncIterable<unknown>
  }>
}

interface DefaultModelLike {
  currentSelection: () => { provider: string; model: string }
}

type CreateUserMessageFn = (input: Record<string, unknown>) => unknown

export interface DshLlmAdapterOptions {
  readonly timeoutMs?: number
  readonly maxOutputTokens?: number
  readonly modelOverride?: { readonly provider: string; readonly model: string } | null
}

export interface StreamInspection {
  readonly text: string
  readonly reasoningChars: number
  readonly errorMessage: string | null
}

/**
 * Enforce DSH background reasoning throttle (Platform Red Line #3 + P0-2):
 * ONLY lowers reasoning keys that ALREADY exist on `controls`, never inventing
 * unsupported parameters for non-reasoning models (prevents HTTP 400).
 */
export function throttleReasoningControls(
  controls: Record<string, unknown>,
  maxThinkingBudget: number = REASONING_THROTTLE_DEFAULTS.maxThinkingBudget,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...controls }
  const budgetCap = Math.min(maxThinkingBudget, REASONING_THROTTLE_DEFAULTS.maxThinkingBudget)

  if ('reasoningEffort' in next) {
    const val = next['reasoningEffort']
    if (val === 'high' || val === 'medium' || val === 'xhigh' || val === undefined) {
      next['reasoningEffort'] = REASONING_THROTTLE_DEFAULTS.reasoningEffort
    }
  }

  if (
    'thinkingBudget' in next &&
    typeof next['thinkingBudget'] === 'number' &&
    Number.isFinite(next['thinkingBudget'])
  ) {
    next['thinkingBudget'] = Math.min(next['thinkingBudget'], budgetCap)
  }

  const reasoning = next['reasoning']
  if (reasoning !== null && typeof reasoning === 'object' && !Array.isArray(reasoning)) {
    const r = reasoning as Record<string, unknown>
    if ('effort' in r && (r['effort'] === 'high' || r['effort'] === 'medium' || r['effort'] === 'xhigh')) {
      next['reasoning'] = { ...r, effort: REASONING_THROTTLE_DEFAULTS.reasoningEffort }
    }
  }

  return next
}

/** Inspect heterogeneous DSH stream chunks into prose, reasoning chars, and errors. */
export function inspectDshStreamChunks(chunks: readonly unknown[]): StreamInspection {
  const parts: string[] = []
  let reasoningChars = 0
  let errorMessage: string | null = null

  const visit = (item: unknown): void => {
    if (typeof item === 'string') {
      parts.push(item)
      return
    }
    if (item === null || typeof item !== 'object') return
    const rec = item as Record<string, unknown>
    const kind = typeof rec['type'] === 'string' ? rec['type'] : undefined

    if (kind === 'error') {
      errorMessage =
        typeof rec['message'] === 'string'
          ? rec['message']
          : rec['error'] instanceof Error
            ? rec['error'].message
            : String(rec['error'] ?? 'unknown stream error')
      return
    }
    if (kind === 'text-delta' || kind === 'content-delta' || kind === 'output_text_delta' || kind === 'text') {
      if (typeof rec['text'] === 'string') parts.push(rec['text'])
      else if (typeof rec['delta'] === 'string') parts.push(rec['delta'])
      return
    }
    if (kind === 'reasoning-delta' || kind === 'thinking-delta' || kind === 'reasoning') {
      const rText =
        typeof rec['text'] === 'string'
          ? rec['text']
          : typeof rec['delta'] === 'string'
            ? rec['delta']
            : ''
      reasoningChars += rText.length
      return
    }
    if (rec['chunk'] !== null && typeof rec['chunk'] === 'object') {
      visit(rec['chunk'])
    }
  }

  for (const chunk of chunks) visit(chunk)
  return { text: parts.join(''), reasoningChars, errorMessage }
}

export interface DshHostLlmAdapter extends ConsolidationLlmClient {
  readonly available: boolean
  readonly reason: string | undefined
  init(): Promise<void>
}

export function createDshHostLlmAdapter(
  ctx: Pick<CordisLike, 'get'>,
  options: DshLlmAdapterOptions = {},
): DshHostLlmAdapter {
  const timeoutMs = options.timeoutMs ?? 120_000
  const floorOutputTokens = Math.max(
    options.maxOutputTokens ?? REASONING_THROTTLE_DEFAULTS.minOutputTokens,
    REASONING_THROTTLE_DEFAULTS.minOutputTokens,
  )

  let createUserMessage: CreateUserMessageFn | undefined
  let reason: string | undefined = '模型访问尚未初始化'
  let initialized = false

  const init = async (): Promise<void> => {
    if (initialized) return
    try {
      const dynamicModule = ['@deepseek-ai', 'dsh-llm'].join('/')
      const loaded = (await import(/* @vite-ignore */ dynamicModule)) as {
        createUserMessage?: CreateUserMessageFn
      }
      if (typeof loaded.createUserMessage !== 'function') {
        reason = '无法从宿主取得 createUserMessage'
        return
      }
      createUserMessage = loaded.createUserMessage
      if (ctx.get('llm') === undefined) {
        reason = '宿主未提供 ctx.llm'
        return
      }
      if (ctx.get('agentDefaultModel') === undefined && !options.modelOverride) {
        reason = '宿主未提供 ctx.agentDefaultModel'
        return
      }
      reason = undefined
    } catch (error) {
      reason = `无法动态加载宿主 LLM 工具：${error instanceof Error ? error.message : String(error)}`
    } finally {
      initialized = true
    }
  }

  return {
    get available(): boolean {
      return initialized && createUserMessage !== undefined && reason === undefined
    },
    get reason(): string | undefined {
      return reason
    },
    init,

    async completeText(
      request: ConsolidationLlmRequest,
      signal: AbortSignal,
    ): Promise<ConsolidationLlmResponse> {
      if (!initialized) await init()
      if (createUserMessage === undefined) throw new Error(reason ?? '宿主模型访问不可用')
      const llm = ctx.get('llm') as LlmServiceLike | undefined
      if (llm === undefined) throw new Error('宿主未提供 ctx.llm')

      let provider = options.modelOverride?.provider.trim() ?? ''
      let model = options.modelOverride?.model.trim() ?? ''
      if (provider.length === 0 || model.length === 0) {
        const defaultModel = ctx.get('agentDefaultModel') as DefaultModelLike | undefined
        if (defaultModel === undefined) throw new Error('宿主未提供 ctx.agentDefaultModel')
        const sel = defaultModel.currentSelection()
        provider = sel.provider
        model = sel.model
      }

      const maxTokens = Math.max(request.maxOutputTokens, floorOutputTokens)
      const controller = new AbortController()
      const onAbort = (): void => controller.abort(signal.reason)
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
      const timer = setTimeout(() => {
        controller.abort(new Error(`DSH 记忆整理超时（${String(timeoutMs)} ms）`))
      }, timeoutMs)

      try {
        const call = await llm.prepareCall(
          { provider, model, maxTokens },
          controller.signal,
          (controls) => throttleReasoningControls(controls, request.thinkingBudget),
        )
        const message = createUserMessage({
          content: [{ type: 'text', text: request.user }],
          source: { kind: 'dsh-narrative-memory', form: `consolidate:${request.step}` },
        })
        const chunks: unknown[] = []
        for await (const chunk of call.stream({
          ...call.config,
          messages: [message],
          system: request.system,
          signal: controller.signal,
        })) {
          if (controller.signal.aborted) break
          chunks.push(chunk)
        }
        const inspected = inspectDshStreamChunks(chunks)
        if (inspected.errorMessage !== null) {
          throw new Error(`模型流错误（${provider}/${model}）：${inspected.errorMessage}`)
        }
        if (inspected.text.trim().length === 0) {
          if (inspected.reasoningChars > 0) {
            throw new Error(
              `${provider}/${model} 仅输出思考过程（${String(inspected.reasoningChars)} 字）而无正文`,
            )
          }
          throw new Error(`${provider}/${model} 返回空正文`)
        }
        return { text: inspected.text, provider, model }
      } finally {
        clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
      }
    },
  }
}
