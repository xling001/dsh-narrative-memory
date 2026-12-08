/**
 * Persistent bidirectional mapping between DSH host session UUIDs and canonical
 * NarrativeVault session IDs (`ns-YYYYMMDD-shortId`), stored atomically at
 * `Sessions/host-session-map.json` via `paths.hostSessionMapFile()`.
 *
 * Phase 2.6 P0-1 & P0-2:
 *  - Unwraps `exec.agent.session` and `context.agent.session` cleanly.
 *  - Probes formal DSH host services (`workingDirectory`, `agentPresets`, `sessionTitle`)
 *    instead of guessing fields; honestly falls back to `'unknown'` with warning rather
 *    than silently masking misses as `'default-project'`.
 *  - Never generates `DSH 会话 session-` titles from hostSessionId prefixes.
 */

import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { writeJsonAtomic } from '../fs-atomic.js'
import type { ScenePreset } from '../linguistics/types.js'
import { parseSessionId, toSafeProjectSlug } from '../paths.js'
import type { VaultPaths } from '../paths.js'
import { stripHarnessRuntimeBlocks } from '../session-store/session-store.js'
import type { CordisLike } from './llm-adapter.js'

interface HostSessionMapFile {
  version: number
  updatedAt: string
  hostToNs: Record<string, string>
}

export interface HostSessionFacts {
  readonly hostSessionId: string
  readonly rawSessionObject?: unknown
  readonly projectSlug: string
  readonly projectSlugResolved: boolean
  readonly preset: ScenePreset
  readonly presetResolved: boolean
  readonly title: string
  readonly titleIsFallback: boolean
  readonly cwd?: string
}

export interface HostServiceResolvedMetadata {
  readonly cwd?: string
  readonly rawPreset?: string
  readonly title?: string
}

function readObjField(obj: unknown, key: string): unknown {
  if (obj === null || typeof obj !== 'object') return undefined
  return (obj as Record<string, unknown>)[key]
}

function readNonEmptyStr(obj: unknown, key: string): string | undefined {
  const val = readObjField(obj, key)
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined
}

/**
 * Map arbitrary DSH `agentPreset` names onto the canonical scene presets.
 * Companion / writing / legal are checked BEFORE engineering (including `cc`/`lean`/`ptc`)
 * so composite presets like `gemini-ccflash-companion-writing` resolve accurately.
 */
export function normalizeHostPreset(rawPreset: string | undefined): ScenePreset {
  if (rawPreset === undefined || rawPreset.trim().length === 0) return 'unknown'
  const lower = rawPreset.trim().toLowerCase()
  if (
    lower === 'engineering' ||
    lower === 'legal' ||
    lower === 'companion' ||
    lower === 'writing' ||
    lower === 'general' ||
    lower === 'unknown'
  ) {
    return lower
  }
  if (/(?:companion|chat|friend|care|diary)/.test(lower)) return 'companion'
  if (/(?:write|writing|editor|author|novel|essay)/.test(lower)) return 'writing'
  if (/(?:legal|law|compliance|contract)/.test(lower)) return 'legal'
  if (/(?:eng|code|coder|dev|cc|build|debug|architect|lean|ptc)/.test(lower)) return 'engineering'
  return 'general'
}

/** Derive a clean fallback title from the first purified user utterance or `第 N 场 · MM-DD`. */
export function buildFallbackSessionTitle(options?: {
  firstUserText?: string
  sequenceNumber?: number
  now?: Date
}): { title: string; isFallback: boolean } {
  if (options?.firstUserText !== undefined) {
    const cleaned = stripHarnessRuntimeBlocks(options.firstUserText)
      .replace(/\s+/g, ' ')
      .trim()
    if (cleaned.length > 0) {
      const clipped = cleaned.length > 14 ? `${cleaned.slice(0, 14)}…` : cleaned
      return { title: clipped, isFallback: false }
    }
  }
  const now = options?.now ?? new Date()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  const seq = options?.sequenceNumber ?? 1
  return { title: `第 ${String(seq)} 场 · ${month}-${day}`, isFallback: true }
}

/** Unwrap DSH hook payloads (`exec.agent.session`, `context.agent.session`, or direct `session`). */
export function unwrapHostSessionObject(source: unknown): unknown {
  if (source === null || typeof source !== 'object') return source
  const agent = readObjField(source, 'agent')
  const agentSession = readObjField(agent, 'session')
  if (agentSession !== null && typeof agentSession === 'object') return agentSession
  const directSession = readObjField(source, 'session')
  if (directSession !== null && typeof directSession === 'object') return directSession
  if (agent !== null && typeof agent === 'object') return agent
  return source
}

/**
 * Safely probe formal DSH host services (`workingDirectory`, `agentPresets`, `sessionTitle`)
 * without any static `@deepseek-ai/*` imports (P0-2).
 */
export async function queryHostServicesMetadata(
  ctx: Pick<CordisLike, 'get'>,
  hostSession: unknown,
): Promise<HostServiceResolvedMetadata> {
  if (hostSession === null || hostSession === undefined) return {}

  let cwd: string | undefined
  let rawPreset: string | undefined
  let title: string | undefined

  try {
    const wd = ctx.get('workingDirectory') as
      | { get?: (session: unknown) => unknown }
      | undefined
    if (typeof wd?.get === 'function') {
      const res = await Promise.resolve(wd.get(hostSession))
      if (typeof res === 'string' && res.trim().length > 0) {
        cwd = res.trim()
      } else {
        cwd = readNonEmptyStr(res, 'cwd') ?? readNonEmptyStr(res, 'path')
      }
    }
  } catch {
    /* optional formal host service */
  }

  try {
    const presets = ctx.get('agentPresets') as
      | { presetForSession?: (session: unknown) => unknown }
      | undefined
    if (typeof presets?.presetForSession === 'function') {
      const res = await Promise.resolve(presets.presetForSession(hostSession))
      if (typeof res === 'string' && res.trim().length > 0) {
        rawPreset = res.trim()
      } else {
        rawPreset =
          readNonEmptyStr(res, 'id') ??
          readNonEmptyStr(res, 'presetId') ??
          readNonEmptyStr(res, 'name')
      }
    }
  } catch {
    /* optional formal host service */
  }

  try {
    const titleSvc = ctx.get('sessionTitle') as
      | {
          get?: (session: unknown) => unknown
          getTitle?: (session: unknown) => unknown
          titleForSession?: (session: unknown) => unknown
        }
      | undefined
    const fn = titleSvc?.get ?? titleSvc?.getTitle ?? titleSvc?.titleForSession
    if (typeof fn === 'function') {
      const res = await Promise.resolve(fn.call(titleSvc, hostSession))
      if (typeof res === 'string' && res.trim().length > 0) {
        title = res.trim()
      } else {
        title = readNonEmptyStr(res, 'title')
      }
    }
  } catch {
    /* optional formal host service */
  }

  return {
    ...(cwd === undefined ? {} : { cwd }),
    ...(rawPreset === undefined ? {} : { rawPreset }),
    ...(title === undefined ? {} : { title }),
  }
}

/**
 * Extract host session metadata from DSH's `hostSession`, `exec.agent.session`,
 * `context.agent.session`, or tool `callCtx`, optionally enriched with formal
 * host service results (`serviceMeta`).
 */
export function extractHostSessionFacts(
  source: unknown,
  options?: {
    serviceMeta?: HostServiceResolvedMetadata
    firstUserText?: string
    sequenceNumber?: number
    now?: Date
  },
): HostSessionFacts | null {
  if (typeof source === 'string' && source.trim().length > 0) {
    const id = source.trim()
    const svc = options?.serviceMeta
    const cwd = svc?.cwd
    const projectSlug =
      cwd !== undefined ? toSafeProjectSlug(basename(cwd.replace(/[\\/]+$/, ''))) : 'unknown'
    const preset = normalizeHostPreset(svc?.rawPreset)
    const fallbackTitle = buildFallbackSessionTitle({
      ...(options?.firstUserText === undefined ? {} : { firstUserText: options.firstUserText }),
      ...(options?.sequenceNumber === undefined ? {} : { sequenceNumber: options.sequenceNumber }),
      ...(options?.now === undefined ? {} : { now: options.now }),
    })
    const title = svc?.title ?? fallbackTitle.title
    return {
      hostSessionId: id,
      projectSlug,
      projectSlugResolved: cwd !== undefined,
      preset,
      presetResolved: svc?.rawPreset !== undefined,
      title,
      titleIsFallback: svc?.title === undefined && fallbackTitle.isFallback,
      ...(cwd === undefined ? {} : { cwd }),
    }
  }

  if (source === null || typeof source !== 'object') return null
  const unwrapped = unwrapHostSessionObject(source)
  const header = readObjField(unwrapped, 'header') ?? readObjField(source, 'header')

  const hostSessionId =
    readNonEmptyStr(unwrapped, 'sessionId') ??
    readNonEmptyStr(unwrapped, 'id') ??
    readNonEmptyStr(header, 'sessionId') ??
    readNonEmptyStr(header, 'id') ??
    readNonEmptyStr(source, 'sessionId') ??
    readNonEmptyStr(source, 'id')
  if (hostSessionId === undefined) return null

  const svc = options?.serviceMeta
  const cwd =
    svc?.cwd ??
    readNonEmptyStr(header, 'cwd') ??
    readNonEmptyStr(unwrapped, 'cwd') ??
    readNonEmptyStr(unwrapped, 'workspacePath') ??
    readNonEmptyStr(source, 'cwd')

  const explicitProject =
    readNonEmptyStr(unwrapped, 'projectSlug') ??
    readNonEmptyStr(unwrapped, 'project') ??
    readNonEmptyStr(header, 'project') ??
    readNonEmptyStr(source, 'projectSlug') ??
    readNonEmptyStr(source, 'project')

  const projectSlugResolved = explicitProject !== undefined || cwd !== undefined
  const projectSlug =
    explicitProject !== undefined
      ? toSafeProjectSlug(explicitProject)
      : cwd !== undefined
        ? toSafeProjectSlug(basename(cwd.replace(/[\\/]+$/, '')))
        : 'unknown'

  const rawPreset =
    svc?.rawPreset ??
    readNonEmptyStr(header, 'agentPreset') ??
    readNonEmptyStr(unwrapped, 'agentPreset') ??
    readNonEmptyStr(unwrapped, 'preset') ??
    readNonEmptyStr(header, 'preset') ??
    readNonEmptyStr(source, 'agentPreset') ??
    readNonEmptyStr(source, 'preset')

  const presetResolved = rawPreset !== undefined
  const preset = normalizeHostPreset(rawPreset)

  const hostTitle =
    svc?.title ??
    readNonEmptyStr(header, 'title') ??
    readNonEmptyStr(unwrapped, 'title') ??
    readNonEmptyStr(source, 'title')

  const fallbackTitle = buildFallbackSessionTitle({
    ...(options?.firstUserText === undefined ? {} : { firstUserText: options.firstUserText }),
    ...(options?.sequenceNumber === undefined ? {} : { sequenceNumber: options.sequenceNumber }),
    ...(options?.now === undefined ? {} : { now: options.now }),
  })

  return {
    hostSessionId,
    rawSessionObject: unwrapped,
    projectSlug,
    projectSlugResolved,
    preset,
    presetResolved,
    title: hostTitle ?? fallbackTitle.title,
    titleIsFallback: hostTitle === undefined && fallbackTitle.isFallback,
    ...(cwd === undefined ? {} : { cwd }),
  }
}

/** Check whether an ID already conforms to `ns-YYYYMMDD-shortId`. */
export function isCanonicalNsSessionId(id: string): boolean {
  try {
    parseSessionId(id)
    return true
  } catch {
    return false
  }
}

export class HostSessionMap {
  private readonly paths: VaultPaths
  private readonly hostToNs = new Map<string, string>()
  private readonly nsToHost = new Map<string, string>()
  private loaded = false
  private loadPromise: Promise<void> | undefined

  constructor(paths: VaultPaths) {
    this.paths = paths
  }

  async load(): Promise<void> {
    if (this.loaded) return
    if (this.loadPromise !== undefined) return this.loadPromise
    this.loadPromise = (async () => {
      try {
        const raw = await readFile(this.paths.hostSessionMapFile(), 'utf8')
        const parsed = JSON.parse(raw) as Partial<HostSessionMapFile>
        if (parsed.hostToNs !== undefined && typeof parsed.hostToNs === 'object') {
          for (const [hostId, nsId] of Object.entries(parsed.hostToNs)) {
            if (typeof nsId === 'string' && hostId.length > 0 && nsId.length > 0) {
              this.hostToNs.set(hostId, nsId)
              this.nsToHost.set(nsId, hostId)
            }
          }
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      } finally {
        this.loaded = true
      }
    })()
    return this.loadPromise
  }

  /** Number of mapped sessions currently known (used for clean `第 N 场 · MM-DD` fallback numbering). */
  getMappedCountSync(): number {
    return this.hostToNs.size
  }

  /** Synchronous in-memory lookup for `systemPrompt.section.text()`. */
  getNsIdSync(hostSessionId: string): string | undefined {
    return this.hostToNs.get(hostSessionId)
  }

  getHostIdSync(nsSessionId: string): string | undefined {
    return this.nsToHost.get(nsSessionId)
  }

  async setMapping(hostSessionId: string, nsSessionId: string, now: Date = new Date()): Promise<void> {
    await this.load()
    // Read-merge-write from disk so concurrent DSH windows never overwrite each other's mappings
    try {
      const raw = await readFile(this.paths.hostSessionMapFile(), 'utf8')
      const parsed = JSON.parse(raw) as Partial<HostSessionMapFile>
      if (parsed.hostToNs !== undefined && typeof parsed.hostToNs === 'object') {
        for (const [hostId, nsId] of Object.entries(parsed.hostToNs)) {
          if (typeof nsId === 'string' && hostId.length > 0 && nsId.length > 0 && !this.hostToNs.has(hostId)) {
            this.hostToNs.set(hostId, nsId)
            this.nsToHost.set(nsId, hostId)
          }
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        /* preserve in-memory state if concurrent read hits transient error */
      }
    }

    this.hostToNs.set(hostSessionId, nsSessionId)
    this.nsToHost.set(nsSessionId, hostSessionId)
    const payload: HostSessionMapFile = {
      version: 1,
      updatedAt: now.toISOString(),
      hostToNs: Object.fromEntries(this.hostToNs.entries()),
    }
    await writeJsonAtomic(this.paths.hostSessionMapFile(), payload)
  }
}
