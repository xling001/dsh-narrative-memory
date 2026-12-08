/**
 * M2 Session Store: manages single-session files under `NarrativeVault/Sessions/`:
 *  - `ns-<shortId>-meta.json` (with `parentSessionId` & `forkedAtTurn`)
 *  - `ns-<YYYYMMDD>-<shortId>-page.md` (anchor-based partial overwrite)
 *  - `scenes/scene-<YYYYMMDD>-t<turn>-<shortId>-<slug>.md` (append-only immutable via `wx`;
 *    sole audited exception is `sealSessionContent()` leaving zero-text tombstones)
 *  - `ns-<shortId>-chapters.jsonl` (append-only ~20-turn chapter rail)
 *  - `ns-<shortId>-turns.jsonl` (zero-LLM deterministic raw turn capture + 30-day/7-day
 *    retention, density gate, and cited-evidence preservation into `Global/Evidence/`)
 *
 * All filesystem paths come exclusively from `VaultPaths` (`src/paths.ts`).
 */

import { mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { writeFileAtomic, writeJsonAtomic } from '../fs-atomic.js'
import { ensureVaultReadme } from '../vault-readme.js'
import {
  doesQuoteMatchRawText,
  formatCrossSessionMonthAnchor,
} from '../linguistics/constitution.js'
import { detectSealedLeak } from '../linguistics/lint.js'
import type { MemoryProvenance, OriginVerifier, ScenePreset } from '../linguistics/types.js'
import {
  assertValidShortId,
  createSessionId,
  formatDateStamp,
  generateShortId,
  monthBucketFromDateStamp,
  parseSessionId,
  toSafeProjectSlug,
  toSafeSlug,
} from '../paths.js'
import type { SessionPathRef, VaultPaths } from '../paths.js'
import {
  formatAnchoredSection,
  PAGE_ANCHORS,
  PAGE_DEFAULT_HEADINGS,
  readAnchorSection,
  replaceAnchorSection,
} from './anchors.js'
import {
  parseFrontmatterDoc,
  readFrontmatterBoolean,
  readFrontmatterNumber,
  readFrontmatterString,
  serializeFrontmatterDoc,
} from './frontmatter.js'
import {
  ImmutableSceneError,
  InvalidSessionTransitionError,
  PAGE_SECTION_KEYS,
} from './types.js'
import type {
  AppendChapterInput,
  AppendSceneInput,
  AppendTurnInput,
  AppendTurnResult,
  ArchivedEvidenceRecord,
  ChapterEntry,
  CreateSessionInput,
  LiveTurnCandidate,
  PageSectionKey,
  PruneTurnsResult,
  SceneRecord,
  SealSessionContentInput,
  SealSessionContentResult,
  SessionCaptureMode,
  SessionMeta,
  SessionPageData,
  SessionPageSections,
  SessionRefInput,
  SessionStatus,
  TurnRecord,
  TurnRetentionDecision,
} from './types.js'

const MAX_CHAPTER_TEXT_CHARS = 80
/** P0-1: zero-LLM deterministic raw user text ceiling (>= 2,000 chars). */
export const MAX_RAW_USER_TEXT_CHARS = 2400
export const MAX_RAW_ASSISTANT_TEXT_CHARS = 800
const STANDARD_RETENTION_DAYS = 30
const LOCAL_ONLY_RETENTION_DAYS = 7
const GAP_DENSITY_MIN_TURNS = 6
const MS_PER_DAY = 86_400_000

const ALLOWED_STATUS_TRANSITIONS: Readonly<Record<SessionStatus, readonly SessionStatus[]>> = {
  active: ['dirty', 'captured', 'archived'],
  dirty: ['captured', 'promoted', 'archived'],
  captured: ['dirty', 'promoted', 'archived'],
  promoted: ['dirty', 'archived'],
  archived: [],
}

function normalizeRef(refOrId: SessionRefInput): SessionPathRef {
  if (typeof refOrId === 'string') {
    const parsed = parseSessionId(refOrId)
    return {
      dateStamp: parsed.dateStamp,
      shortId: parsed.shortId,
      monthBucket: parsed.monthBucket,
    }
  }
  return refOrId
}

function retentionDaysForMode(mode: SessionCaptureMode): number {
  return mode === 'local-only' ? LOCAL_ONLY_RETENTION_DAYS : STANDARD_RETENTION_DAYS
}

function clipSingleLine(text: string, maxChars: number): string {
  const singleLine = text.replace(/\s+/g, ' ').trim()
  if (singleLine.length <= maxChars) return singleLine
  return `${singleLine.slice(0, maxChars - 1)}…`
}

const SEALED_PLACEHOLDER = '（已静默封存）'

/**
 * Deterministically strip DSH / harness runtime context blocks before persisting
 * raw turns to `turns.jsonl` (P0-3), leaving only authentic human/assistant dialogue.
 */
export function stripHarnessRuntimeBlocks(text: string): string {
  let out = text.replace(/\r\n/g, '\n')
  // 1. Strip complete or truncated <system-reminder> and <available_skills> blocks
  out = out.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, '')
  out = out.replace(/<system-reminder>[\s\S]*$/gi, '')
  out = out.replace(/<available_skills>[\s\S]*?<\/available_skills>/gi, '')
  // 2. Strip harness timing / timezone / policy status lines
  out = out.replace(/^Time sampled while preparing turn[^\n]*$/gim, '')
  out = out.replace(/^Browser time zone for this request:[^\n]*$/gim, '')
  out = out.replace(/^Elapsed since the preceding model-visible message:[^\n]*$/gim, '')
  out = out.replace(/^The user changed (?:the approval policy|setting)[^\n]*$/gim, '')
  // 3. Strip any leaked mid-ellipsis markers so they never pollute raw storage
  out = out.replace(/\n?…（中略）…\n?/g, '\n')
  // 4. Normalize whitespace cleanly
  out = out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n')
  return out.trim()
}

const SYNTHETIC_HARNESS_MESSAGE_PATTERNS: readonly RegExp[] = [
  /^This is an automatically generated checkpoint condensing\b/i,
  /^This session is being continued from a previous conversation\b/i,
  /^\[Compaction summary\]/i,
  /^<compaction-summary>/i,
  /^Summary of earlier conversation\b/i,
]

/**
 * Detect DSH / harness-injected synthetic checkpoint or compaction summaries so
 * they are isolated from authentic human quote verification and consolidation (P1-2).
 */
export function isSyntheticHarnessMessage(rawText: string): boolean {
  const trimmed = rawText.trim()
  if (trimmed.length === 0) return false
  return SYNTHETIC_HARNESS_MESSAGE_PATTERNS.some((re) => re.test(trimmed))
}

function isMarkdownTableLine(line: string): boolean {
  const trimmed = line.trim()
  if (trimmed.length < 2) return false
  return /^\|.*\|$/.test(trimmed) || /^\|?[\s:-]+\|[\s|:-]*$/.test(trimmed)
}

function isPartialMarkdownTableRow(line: string): boolean {
  const trimmed = line.trim()
  return trimmed.startsWith('|') && trimmed.length >= 2
}

/**
 * Find a safe truncation offset that never cuts through the middle of a fenced
 * Markdown code block (``` / ~~~) or Markdown table (P1-3).
 */
function rollbackBrokenMarkdownBlock(cleaned: string, maxChars: number): number {
  const slice = cleaned.slice(0, maxChars)
  const lines = slice.split('\n')
  const lineStarts: number[] = []
  let offset = 0
  for (const line of lines) {
    lineStarts.push(offset)
    offset += line.length + 1
  }

  // 1. Detect unclosed fenced code block (``` or ~~~)
  let openFenceChar: '`' | '~' | null = null
  let openFenceLen = 0
  let openFenceStartOffset = -1
  for (let i = 0; i < lines.length; i += 1) {
    const m = /^\s*(`{3,}|~{3,})/.exec(lines[i]!)
    if (m === null) continue
    const marker = m[1]!
    const ch = marker[0] as '`' | '~'
    if (openFenceChar === null) {
      openFenceChar = ch
      openFenceLen = marker.length
      openFenceStartOffset = lineStarts[i]!
    } else if (ch === openFenceChar && marker.length >= openFenceLen) {
      openFenceChar = null
      openFenceLen = 0
      openFenceStartOffset = -1
    }
  }
  if (openFenceChar !== null && openFenceStartOffset > 0) {
    return openFenceStartOffset
  }

  // 2. Detect truncation inside a Markdown table block
  let lastNonEmptyIdx = lines.length - 1
  while (lastNonEmptyIdx >= 0 && lines[lastNonEmptyIdx]!.trim().length === 0) {
    lastNonEmptyIdx -= 1
  }
  if (lastNonEmptyIdx >= 0) {
    const lastLine = lines[lastNonEmptyIdx]!
    const nextRemainder = cleaned.slice(maxChars)
    const nextLineBreak = nextRemainder.indexOf('\n')
    const restOfCutLine = nextLineBreak === -1 ? nextRemainder : nextRemainder.slice(0, nextLineBreak)
    const nextLineAfter =
      nextLineBreak === -1
        ? ''
        : nextRemainder.slice(nextLineBreak + 1).split('\n')[0] ?? ''

    const cutMidTableRow =
      isPartialMarkdownTableRow(lastLine) &&
      (!isMarkdownTableLine(lastLine) || restOfCutLine.trim().length > 0)
    const tableContinuesAfter =
      isMarkdownTableLine(lastLine) && isPartialMarkdownTableRow(nextLineAfter)

    if (cutMidTableRow || tableContinuesAfter) {
      let tableStartIdx = lastNonEmptyIdx
      while (tableStartIdx > 0 && isPartialMarkdownTableRow(lines[tableStartIdx - 1]!)) {
        tableStartIdx -= 1
      }
      const tableStartOffset = lineStarts[tableStartIdx]!
      if (tableStartOffset > 0) {
        return tableStartOffset
      }
      // If the message starts at offset 0 with a table, drop only the broken partial row
      if (cutMidTableRow && lastNonEmptyIdx > 0) {
        return lineStarts[lastNonEmptyIdx]!
      }
    }
  }

  return maxChars
}

/**
 * Purify harness blocks and truncate at a natural Markdown-safe sentence or
 * newline boundary without ever injecting `…（中略）…` into raw `turns.jsonl` (P0-3 & P1-3).
 */
export function clipRawText(text: string, maxChars: number): string {
  const cleaned = stripHarnessRuntimeBlocks(text)
  if (cleaned.length <= maxChars) return cleaned
  if (maxChars <= 0) return ''

  const structuralEnd = rollbackBrokenMarkdownBlock(cleaned, maxChars)
  if (structuralEnd < maxChars && structuralEnd > 0) {
    const beforeBlock = cleaned.slice(0, structuralEnd).trimEnd()
    if (beforeBlock.length > 0) return beforeBlock
  }

  const slice = cleaned.slice(0, maxChars)
  const minBoundary = Math.floor(maxChars * 0.5)
  let bestEnd = -1
  for (let i = slice.length - 1; i >= minBoundary; i -= 1) {
    const ch = slice[i]!
    if (ch === '。' || ch === '！' || ch === '？' || ch === '\n' || ch === '.' || ch === '!' || ch === '?') {
      bestEnd = i + 1
      break
    }
  }
  return (bestEnd > 0 ? slice.slice(0, bestEnd) : slice).trimEnd()
}

function scrubStrings(text: string, targets: readonly string[]): { text: string; changed: boolean } {
  let out = text
  let changed = false
  for (const snippet of targets) {
    if (snippet.length < 4) continue
    if (out.includes(snippet)) {
      out = out.split(snippet).join(SEALED_PLACEHOLDER)
      changed = true
    }
  }
  return { text: out, changed }
}

function renderInitialPageBody(sections: Partial<Record<PageSectionKey, string>>): string {
  return PAGE_SECTION_KEYS.map((key) =>
    formatAnchoredSection(PAGE_DEFAULT_HEADINGS[key], PAGE_ANCHORS[key], sections[key] ?? ''),
  ).join('\n\n')
}

async function readJsonFile<T>(filePath: string): Promise<T> {
  const raw = await readFile(filePath, 'utf8')
  return JSON.parse(raw) as T
}

async function writeJsonFile(filePath: string, data: unknown): Promise<void> {
  await writeJsonAtomic(filePath, data)
}

async function readJsonlFile<T>(filePath: string): Promise<T[]> {
  try {
    const raw = await readFile(filePath, 'utf8')
    const items: T[] = []
    for (const rawLine of raw.split('\n')) {
      const line = rawLine.trim()
      if (line.length === 0) continue
      try {
        items.push(JSON.parse(line) as T)
      } catch {
        // Line-level crash tolerance: skip torn/corrupted JSONL line instead of breaking entire vault
      }
    }
    return items
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

async function writeJsonlFile(filePath: string, items: readonly unknown[]): Promise<void> {
  const content = items.map((item) => JSON.stringify(item)).join('\n')
  await writeFileAtomic(filePath, content.length > 0 ? `${content}\n` : '')
}

interface RawTurnLike {
  readonly userText: string
  readonly assistantText: string
  readonly actions?: readonly string[]
  readonly sealed?: boolean
  readonly synthetic?: boolean
}

function matchRawTurnQuoteSpeaker(turn: RawTurnLike, quote: string): 'user' | 'assistant' | null {
  if (turn.sealed === true || turn.synthetic === true) return null
  if (doesQuoteMatchRawText(turn.userText, quote)) return 'user'
  if (doesQuoteMatchRawText(turn.assistantText, quote)) return 'assistant'
  return null
}

function matchRawTurnQuote(turn: RawTurnLike, quote: string): boolean {
  return matchRawTurnQuoteSpeaker(turn, quote) !== null
}

function matchRawTurnToolRef(turn: RawTurnLike, toolRef: string): boolean {
  if (turn.sealed === true || turn.synthetic === true) return false
  const actions = turn.actions ?? []
  if (actions.length === 0) return false
  return actions.some(
    (action) =>
      doesQuoteMatchRawText(action, toolRef) || doesQuoteMatchRawText(toolRef, action),
  )
}

/**
 * Pure retention + density-gate evaluator for archived `turns.jsonl`
 * (Architecture Chapter 4.3).
 */
export function evaluateTurnRetention(meta: SessionMeta, now: Date = new Date()): TurnRetentionDecision {
  const retentionDays = meta.turnsRetentionDays || retentionDaysForMode(meta.mode)
  const meetsDensityGate =
    meta.mode !== 'local-only' &&
    (meta.turnCount >= GAP_DENSITY_MIN_TURNS || meta.sceneCount >= 1 || meta.tinted)

  if (meta.status !== 'archived' || meta.archivedAt === undefined) {
    return {
      action: 'keep',
      retentionDays,
      meetsDensityGate,
      reason: '会话尚未归档，保留 turns.jsonl',
    }
  }

  const archivedMs = Date.parse(meta.archivedAt)
  if (!Number.isFinite(archivedMs)) {
    return {
      action: 'keep',
      retentionDays,
      meetsDensityGate,
      reason: '归档时间无效，保守保留 turns.jsonl',
    }
  }

  const daysSinceArchived = (now.getTime() - archivedMs) / MS_PER_DAY
  if (daysSinceArchived < retentionDays) {
    return {
      action: 'keep',
      retentionDays,
      daysSinceArchived,
      meetsDensityGate,
      reason: `归档后未满 ${String(retentionDays)} 天缓冲期，继续保留`,
    }
  }

  if (meetsDensityGate) {
    return {
      action: 'emit_gap_candidate',
      retentionDays,
      daysSinceArchived,
      meetsDensityGate: true,
      reason: '已满留存缓冲期且达到密度门槛（≥6 轮 / 含现场 / 带情绪染色），到期转为 gap 候选',
    }
  }

  return {
    action: 'silent_purge',
    retentionDays,
    daysSinceArchived,
    meetsDensityGate: false,
    reason: '已满留存缓冲期但为短杂问/local-only 会话，静默清理以防 gap/ 垃圾化',
  }
}

export class SessionStore {
  readonly paths: VaultPaths
  private readonly sessionLocks = new Map<string, Promise<void>>()

  constructor(paths: VaultPaths) {
    this.paths = paths
  }

  /** Serialize read-modify-write operations on the same session to prevent meta.json races (P0-4). */
  private async withSessionLock<T>(refOrId: SessionRefInput, fn: () => Promise<T>): Promise<T> {
    const ref = normalizeRef(refOrId)
    const key = createSessionId(ref.dateStamp, ref.shortId)
    const prev = this.sessionLocks.get(key) ?? Promise.resolve()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const tail = prev.then(() => gate)
    this.sessionLocks.set(key, tail)
    await prev
    try {
      return await fn()
    } finally {
      release()
      if (this.sessionLocks.get(key) === tail) {
        this.sessionLocks.delete(key)
      }
    }
  }

  /** Create a new session folder with meta.json, anchored page.md, and immutable scenes/ dir. */
  async createSession(input: CreateSessionInput): Promise<SessionMeta> {
    const now = input.date ?? new Date()
    const dateStamp = formatDateStamp(now)
    const monthBucket = monthBucketFromDateStamp(dateStamp)
    const shortId = input.shortId !== undefined ? assertValidShortId(input.shortId) : generateShortId(6)
    const id = createSessionId(dateStamp, shortId)
    const projectSlug = toSafeProjectSlug(input.projectSlug)
    const preset: ScenePreset = input.preset ?? 'general'
    const mode: SessionCaptureMode = input.mode ?? 'standard'
    const isoNow = now.toISOString()

    const ref: SessionPathRef = { dateStamp, shortId, monthBucket }
    await ensureVaultReadme(this.paths)
    await mkdir(this.paths.sessionScenesDir(ref), { recursive: true })

    const meta: SessionMeta = {
      id,
      shortId,
      dateStamp,
      monthBucket,
      title: input.title.trim() || '未命名会话',
      projectSlug,
      preset,
      mode,
      status: 'active',
      createdAt: isoNow,
      updatedAt: isoNow,
      turnCount: 0,
      sceneCount: 0,
      chapterCount: 0,
      tinted: false,
      pageUpdatedAtTurn: 0,
      lastFlushedTurn: 0,
      promotedThroughTurn: 0,
      consecutiveFailures: 0,
      turnsRetentionDays: retentionDaysForMode(mode),
      ...(input.parentSessionId === undefined ? {} : { parentSessionId: input.parentSessionId }),
      ...(input.forkedAtTurn === undefined ? {} : { forkedAtTurn: input.forkedAtTurn }),
    }

    await writeJsonFile(this.paths.sessionMetaFile(ref), meta)

    const pageDoc = serializeFrontmatterDoc(
      {
        id,
        title: meta.title,
        projectSlug,
        preset,
        updatedAt: isoNow,
      },
      renderInitialPageBody(input.initialPage ?? {}),
    )
    await writeFileAtomic(this.paths.sessionPageFile(ref), pageDoc)

    return meta
  }

  /** Read session metadata from `ns-<shortId>-meta.json`. */
  async getSessionMeta(refOrId: SessionRefInput): Promise<SessionMeta> {
    const ref = normalizeRef(refOrId)
    const raw = await readJsonFile<
      SessionMeta & { promotedThroughTurn?: number; pageUpdatedAtTurn?: number; lastFlushedTurn?: number }
    >(this.paths.sessionMetaFile(ref))
    return {
      ...raw,
      pageUpdatedAtTurn:
        typeof raw.pageUpdatedAtTurn === 'number' && Number.isFinite(raw.pageUpdatedAtTurn)
          ? raw.pageUpdatedAtTurn
          : 0,
      lastFlushedTurn:
        typeof raw.lastFlushedTurn === 'number' && Number.isFinite(raw.lastFlushedTurn)
          ? raw.lastFlushedTurn
          : 0,
      promotedThroughTurn:
        typeof raw.promotedThroughTurn === 'number' && Number.isFinite(raw.promotedThroughTurn)
          ? raw.promotedThroughTurn
          : 0,
    }
  }

  /** Atomically advance `promotedThroughTurn` cursor (and align `lastFlushedTurn`) after consolidation. */
  async advancePromotedThroughTurn(
    refOrId: SessionRefInput,
    throughTurn: number,
    now: Date = new Date(),
  ): Promise<SessionMeta> {
    return this.withSessionLock(refOrId, async () => {
      const ref = normalizeRef(refOrId)
      const meta = await this.getSessionMeta(ref)
      let changed = false
      if (throughTurn > meta.promotedThroughTurn) {
        meta.promotedThroughTurn = throughTurn
        changed = true
      }
      if (throughTurn > meta.lastFlushedTurn) {
        meta.lastFlushedTurn = throughTurn
        changed = true
      }
      if (changed) {
        meta.updatedAt = now.toISOString()
        await writeJsonFile(this.paths.sessionMetaFile(ref), meta)
      }
      return meta
    })
  }

  /** Atomically persist `lastFlushedTurn` in `meta.json` so restarts never forget flush progress (P2). */
  async advanceLastFlushedTurn(
    refOrId: SessionRefInput,
    flushedTurn: number,
    now: Date = new Date(),
  ): Promise<SessionMeta> {
    return this.withSessionLock(refOrId, async () => {
      const ref = normalizeRef(refOrId)
      const meta = await this.getSessionMeta(ref)
      if (flushedTurn > meta.lastFlushedTurn) {
        meta.lastFlushedTurn = flushedTurn
        meta.updatedAt = now.toISOString()
        await writeJsonFile(this.paths.sessionMetaFile(ref), meta)
      }
      return meta
    })
  }

  /**
   * Backfill stale/fake default metadata (`projectSlug`, `preset`, `title`,
   * `pageUpdatedAtTurn`) in `meta.json` and `*-page.md` frontmatter without
   * ever renaming files (P1-1 & Phase 2.8 P0-5).
   */
  async backfillSessionMetadata(
    refOrId: SessionRefInput,
    patch: {
      projectSlug?: string
      preset?: ScenePreset
      title?: string
      pageUpdatedAtTurn?: number
    },
    now: Date = new Date(),
  ): Promise<{ updated: boolean; meta: SessionMeta }> {
    return this.withSessionLock(refOrId, async () => {
      const ref = normalizeRef(refOrId)
      const meta = await this.getSessionMeta(ref)
      let updated = false

      if (patch.projectSlug !== undefined) {
        const nextProject = toSafeProjectSlug(patch.projectSlug)
        if (nextProject !== meta.projectSlug) {
          meta.projectSlug = nextProject
          updated = true
        }
      }
      if (patch.preset !== undefined && patch.preset !== meta.preset) {
        meta.preset = patch.preset
        updated = true
      }
      if (patch.title !== undefined) {
        const nextTitle = patch.title.trim()
        if (nextTitle.length > 0 && nextTitle !== meta.title) {
          meta.title = nextTitle
          updated = true
        }
      }
      if (
        patch.pageUpdatedAtTurn !== undefined &&
        Number.isInteger(patch.pageUpdatedAtTurn) &&
        patch.pageUpdatedAtTurn > 0 &&
        meta.pageUpdatedAtTurn === 0
      ) {
        meta.pageUpdatedAtTurn = patch.pageUpdatedAtTurn
        updated = true
      }

      if (!updated) return { updated: false, meta }

      const isoNow = now.toISOString()
      meta.updatedAt = isoNow
      await writeJsonFile(this.paths.sessionMetaFile(ref), meta)

      const pagePath = this.paths.sessionPageFile(ref)
      try {
        const rawPage = await readFile(pagePath, 'utf8')
        const parsed = parseFrontmatterDoc(rawPage)
        const updatedPage = serializeFrontmatterDoc(
          {
            ...parsed.frontmatter,
            title: meta.title,
            projectSlug: meta.projectSlug,
            preset: meta.preset,
            updatedAt: isoNow,
          },
          parsed.body,
        )
        await writeFileAtomic(pagePath, updatedPage)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }

      return { updated: true, meta }
    })
  }

  /**
   * Phase 2.8 P0-1 & P0-5: Count authentic local turns in `turns.jsonl` strictly
   * after `afterTurn` (when `afterTurn <= 0`, returns total local real turns).
   * Immune to DSH forked-session inherited parent turn numbers!
   */
  async countTurnsAfter(refOrId: SessionRefInput, afterTurn: number): Promise<number> {
    const turns = await this.listTurns(refOrId)
    if (afterTurn <= 0) return turns.length
    return turns.filter((t) => t.turn > afterTurn).length
  }

  /** Count authentic local turns not yet consolidated past `promotedThroughTurn` (P0-1). */
  async countUnpromotedTurns(
    refOrId: SessionRefInput,
    promotedThroughTurn?: number,
  ): Promise<number> {
    const threshold =
      promotedThroughTurn ?? (await this.getSessionMeta(refOrId)).promotedThroughTurn
    return this.countTurnsAfter(refOrId, threshold)
  }

  /** Check whether a session exists on disk. */
  async hasSession(refOrId: SessionRefInput): Promise<boolean> {
    try {
      await this.getSessionMeta(refOrId)
      return true
    } catch {
      return false
    }
  }

  /** List all sessions in the vault, optionally filtered by projectSlug or status. */
  async listSessions(filter?: { projectSlug?: string; status?: SessionStatus }): Promise<SessionMeta[]> {
    const sessionsRoot = this.paths.sessionsRoot()
    let monthDirs: string[]
    try {
      monthDirs = await readdir(sessionsRoot)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }

    const results: SessionMeta[] = []
    for (const month of monthDirs.sort()) {
      if (!/^\d{4}-\d{2}$/.test(month)) continue
      const monthPath = this.paths.sessionMonthDir(month)
      const sessionDirs = await readdir(monthPath)
      for (const dirName of sessionDirs.sort()) {
        let parsed
        try {
          parsed = parseSessionId(dirName)
        } catch {
          continue
        }
        try {
          const meta = await this.getSessionMeta(parsed)
          if (filter?.projectSlug !== undefined && meta.projectSlug !== toSafeProjectSlug(filter.projectSlug)) {
            continue
          }
          if (filter?.status !== undefined && meta.status !== filter.status) {
            continue
          }
          results.push(meta)
        } catch {
          // Skip incomplete directories
        }
      }
    }
    return results
  }

  /**
   * Update session title in metadata and page frontmatter ONLY.
   * Filenames NEVER drift when a title is edited (Chapter 7.2 #3).
   */
  async updateSessionTitle(refOrId: SessionRefInput, newTitle: string, now: Date = new Date()): Promise<SessionMeta> {
    return this.withSessionLock(refOrId, async () => {
      const ref = normalizeRef(refOrId)
      const meta = await this.getSessionMeta(ref)
      const isoNow = now.toISOString()
      meta.title = newTitle.trim() || meta.title
      meta.updatedAt = isoNow
      await writeJsonFile(this.paths.sessionMetaFile(ref), meta)

      const pagePath = this.paths.sessionPageFile(ref)
      const rawPage = await readFile(pagePath, 'utf8')
      const parsed = parseFrontmatterDoc(rawPage)
      const updatedPage = serializeFrontmatterDoc(
        {
          ...parsed.frontmatter,
          title: meta.title,
          updatedAt: isoNow,
        },
        parsed.body,
      )
      await writeFileAtomic(pagePath, updatedPage)
      return meta
    })
  }

  /** Transition session status through the validated state machine. */
  async transitionStatus(
    refOrId: SessionRefInput,
    nextStatus: SessionStatus,
    now: Date = new Date(),
  ): Promise<SessionMeta> {
    return this.withSessionLock(refOrId, async () => {
      const ref = normalizeRef(refOrId)
      const meta = await this.getSessionMeta(ref)
      if (meta.status === nextStatus) return meta

      const allowed = ALLOWED_STATUS_TRANSITIONS[meta.status]
      if (!allowed.includes(nextStatus)) {
        throw new InvalidSessionTransitionError(meta.status, nextStatus)
      }

      const isoNow = now.toISOString()
      meta.status = nextStatus
      meta.updatedAt = isoNow
      if (nextStatus === 'archived') {
        meta.archivedAt = isoNow
      }
      await writeJsonFile(this.paths.sessionMetaFile(ref), meta)
      return meta
    })
  }

  /** Archive a session and stamp `archivedAt` for the 30-day/7-day turn retention window. */
  async archiveSession(refOrId: SessionRefInput, now: Date = new Date()): Promise<SessionMeta> {
    return this.transitionStatus(refOrId, 'archived', now)
  }

  /** Read and parse `ns-<YYYYMMDD>-<shortId>-page.md` by immutable English anchors. */
  async readPage(refOrId: SessionRefInput): Promise<SessionPageData> {
    const ref = normalizeRef(refOrId)
    const pagePath = this.paths.sessionPageFile(ref)
    const raw = await readFile(pagePath, 'utf8')
    const parsed = parseFrontmatterDoc(raw)

    const sections: SessionPageSections = {
      now: readAnchorSection(parsed.body, PAGE_ANCHORS.now) ?? '',
      facts: readAnchorSection(parsed.body, PAGE_ANCHORS.facts) ?? '',
      open: readAnchorSection(parsed.body, PAGE_ANCHORS.open) ?? '',
    }

    return {
      id: readFrontmatterString(parsed.frontmatter, 'id', createSessionId(ref.dateStamp, ref.shortId)),
      title: readFrontmatterString(parsed.frontmatter, 'title'),
      projectSlug: readFrontmatterString(parsed.frontmatter, 'projectSlug'),
      preset: readFrontmatterString(parsed.frontmatter, 'preset', 'general') as ScenePreset,
      updatedAt: readFrontmatterString(parsed.frontmatter, 'updatedAt'),
      sections,
      raw,
    }
  }

  /**
   * Partially overwrite one or more anchored sections of `*-page.md`.
   * Preserves untouched sections and human-edited visible Chinese headings!
   */
  async updatePage(
    refOrId: SessionRefInput,
    patch: Partial<Record<PageSectionKey, string>>,
    options?: { now?: Date; sealedSnippets?: readonly string[]; turn?: number },
  ): Promise<SessionPageData> {
    return this.withSessionLock(refOrId, async () => {
      const ref = normalizeRef(refOrId)
      const pagePath = this.paths.sessionPageFile(ref)
      const raw = await readFile(pagePath, 'utf8')
      const parsed = parseFrontmatterDoc(raw)

      let nextBody = parsed.body
      for (const key of PAGE_SECTION_KEYS) {
        const value = patch[key]
        if (value === undefined) continue
        const leak = detectSealedLeak(value, options?.sealedSnippets)
        if (leak !== null) {
          throw new Error(`Refused to write Sealed content into session page (${key}): ${leak}`)
        }
        nextBody = replaceAnchorSection(nextBody, PAGE_ANCHORS[key], value, pagePath)
      }

      const isoNow = (options?.now ?? new Date()).toISOString()
      const nextDoc = serializeFrontmatterDoc(
        {
          ...parsed.frontmatter,
          updatedAt: isoNow,
        },
        nextBody,
      )
      await writeFileAtomic(pagePath, nextDoc)

      const meta = await this.getSessionMeta(ref)
      meta.updatedAt = isoNow
      if (options?.turn !== undefined && Number.isInteger(options.turn) && options.turn >= 0) {
        meta.pageUpdatedAtTurn = options.turn
      } else if (meta.turnCount > 0) {
        meta.pageUpdatedAtTurn = meta.turnCount
      }
      await writeJsonFile(this.paths.sessionMetaFile(ref), meta)

      return this.readPage(ref)
    })
  }

  /**
   * Append an immutable first-hand scene file under `scenes/`.
   * Uses OS-level `wx` exclusive creation so overwriting an existing scene is impossible.
   *
   * P0-1 provenance calibration: if `quote` (or `toolRef`) is supplied, it is verified
   * deterministically against the session's zero-LLM raw turn capture. Scenes whose
   * quote cannot be substring-matched are still saved as narrative scenes, but their
   * `provenance` is deterministically downgraded to `'derived'`.
   */
  async appendScene(
    refOrId: SessionRefInput,
    input: AppendSceneInput,
    options?: { sealedSnippets?: readonly string[]; liveTurn?: LiveTurnCandidate },
  ): Promise<SceneRecord> {
    return this.withSessionLock(refOrId, async () => {
      const ref = normalizeRef(refOrId)
      const meta = await this.getSessionMeta(ref)

      const bodyLeak = detectSealedLeak(input.body, options?.sealedSnippets)
      if (bodyLeak !== null) {
        throw new Error(`Refused to write Sealed content into scene: ${bodyLeak}`)
      }
      if (input.quote !== undefined) {
        const quoteLeak = detectSealedLeak(input.quote, options?.sealedSnippets)
        if (quoteLeak !== null) {
          throw new Error(`Refused to write Sealed quote into scene: ${quoteLeak}`)
        }
      }

      // P0-1: Deterministically verify quote / toolRef against zero-LLM raw turn capture
      // (both persisted turns.jsonl and the live in-flight turn buffer when mid-turn)
      const turns = await this.listTurns(ref)
      const persistedMatch =
        input.turnId !== undefined
          ? turns.find((t) => t.turnId === input.turnId)
          : turns.find((t) => t.turn === input.turn)
      const liveCandidate =
        options?.liveTurn !== undefined &&
        options.liveTurn.synthetic !== true &&
        (options.liveTurn.turn === input.turn ||
          (input.turnId !== undefined && options.liveTurn.turnId === input.turnId))
          ? options.liveTurn
          : undefined

      const verificationCandidates: RawTurnLike[] = []
      if (persistedMatch !== undefined) verificationCandidates.push(persistedMatch)
      if (liveCandidate !== undefined) verificationCandidates.push(liveCandidate)
      // Also allow matching any earlier persisted turn if model referenced an earlier quote during this turn
      for (let i = turns.length - 1; i >= 0; i -= 1) {
        const t = turns[i]!
        if (t !== persistedMatch) verificationCandidates.push(t)
      }
      const matchedTurn = persistedMatch ?? liveCandidate

      let provenance: MemoryProvenance = input.provenance ?? 'original'
      let quoteVerified: boolean | undefined
      let verifiedTurnId: string | undefined

      if (input.quote !== undefined && input.quote.trim().length > 0) {
        let matchedUser = false
        for (const cand of verificationCandidates) {
          if (matchRawTurnQuoteSpeaker(cand, input.quote) === 'user') {
            matchedUser = true
            if ('turnId' in cand && typeof cand.turnId === 'string') {
              verifiedTurnId = cand.turnId
            }
            break
          }
        }
        quoteVerified = matchedUser
        if (!matchedUser && provenance === 'original') {
          provenance = 'derived'
        }
      } else if (input.toolRef !== undefined && input.toolRef.trim().length > 0) {
        let matched = false
        for (const cand of verificationCandidates) {
          if (matchRawTurnToolRef(cand, input.toolRef)) {
            matched = true
            if ('turnId' in cand && typeof cand.turnId === 'string') {
              verifiedTurnId = cand.turnId
            }
            break
          }
        }
        quoteVerified = matched
        if (!matched && provenance === 'original') {
          provenance = 'derived'
        }
      } else if (provenance === 'original') {
        // Phase 2.10 Bug B2 fix: scenes without quote or toolRef cannot hold `original` provenance
        provenance = 'derived'
        quoteVerified = false
      }

      const now = input.date ?? new Date()
      const dateStamp = formatDateStamp(now)
      const shortId = input.shortId !== undefined ? assertValidShortId(input.shortId) : generateShortId(4)
      const slug = toSafeSlug(input.slug ?? input.title, { fallback: 'scene' })
      const filePath = this.paths.sessionSceneFile(ref, {
        dateStamp,
        turn: input.turn,
        shortId,
        slug,
      })
      const sceneId = basename(filePath, '.md')
      const isoNow = now.toISOString()
      const tinted = input.tinted === true
      const resolvedTurnId = input.turnId ?? verifiedTurnId ?? matchedTurn?.turnId

      const fm: Record<string, string | number | boolean> = {
        id: sceneId,
        originSessionId: meta.id,
        turn: input.turn,
        dateStamp,
        shortId,
        slug,
        title: input.title.trim() || slug,
        createdAt: isoNow,
        provenance,
        tinted,
      }
      if (resolvedTurnId !== undefined) fm['turnId'] = resolvedTurnId
      if (quoteVerified !== undefined) fm['quoteVerified'] = quoteVerified
      if (input.quote !== undefined) fm['quote'] = input.quote
      if (input.toolRef !== undefined) fm['toolRef'] = input.toolRef
      if (input.emotionCue !== undefined) fm['emotionCue'] = input.emotionCue

      const doc = serializeFrontmatterDoc(fm, input.body.trim())

      await mkdir(this.paths.sessionScenesDir(ref), { recursive: true })
      try {
        // `wx` guarantees append-only immutability at the OS syscall level
        await writeFile(filePath, doc, { encoding: 'utf8', flag: 'wx' })
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
          throw new ImmutableSceneError(`Scene "${sceneId}" already exists and scenes/ is strictly append-only`)
        }
        throw error
      }

      const allScenes = await this.listScenes(ref, { includeTombstones: true })
      meta.sceneCount = allScenes.length
      if (tinted) meta.tinted = true
      if (meta.status === 'active' || meta.status === 'dirty') {
        meta.status = 'captured'
      }
      meta.updatedAt = isoNow
      await writeJsonFile(this.paths.sessionMetaFile(ref), meta)

      return {
        id: sceneId,
        filePath,
        originSessionId: meta.id,
        turn: input.turn,
        ...(resolvedTurnId === undefined ? {} : { turnId: resolvedTurnId }),
        dateStamp,
        shortId,
        slug,
        title: input.title.trim() || slug,
        createdAt: isoNow,
        provenance,
        ...(quoteVerified === undefined ? {} : { quoteVerified }),
        ...(input.quote === undefined ? {} : { quote: input.quote }),
        ...(input.toolRef === undefined ? {} : { toolRef: input.toolRef }),
        tinted,
        ...(input.emotionCue === undefined ? {} : { emotionCue: input.emotionCue }),
        body: input.body.trim(),
      }
    })
  }

  /** List scenes for a session (excludes sealed tombstones by default). */
  async listScenes(
    refOrId: SessionRefInput,
    options?: { includeTombstones?: boolean },
  ): Promise<SceneRecord[]> {
    const ref = normalizeRef(refOrId)
    const dir = this.paths.sessionScenesDir(ref)
    let entries: string[]
    try {
      entries = await readdir(dir)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }

    const records: SceneRecord[] = []
    for (const file of entries.filter((f) => f.endsWith('.md')).sort()) {
      const filePath = join(dir, file)
      const raw = await readFile(filePath, 'utf8')
      const parsed = parseFrontmatterDoc(raw)
      const sealed = readFrontmatterBoolean(parsed.frontmatter, 'sealed', false)
      if (sealed && options?.includeTombstones !== true) continue

      const turnId = readFrontmatterString(parsed.frontmatter, 'turnId')
      const quote = readFrontmatterString(parsed.frontmatter, 'quote')
      const toolRef = readFrontmatterString(parsed.frontmatter, 'toolRef')
      const emotionCue = readFrontmatterString(parsed.frontmatter, 'emotionCue')
      const sealId = readFrontmatterString(parsed.frontmatter, 'sealId')
      const sealedAt = readFrontmatterString(parsed.frontmatter, 'sealedAt')
      const hasQuoteVerified = typeof parsed.frontmatter['quoteVerified'] === 'boolean'

      records.push({
        id: readFrontmatterString(parsed.frontmatter, 'id', basename(file, '.md')),
        filePath,
        originSessionId: readFrontmatterString(parsed.frontmatter, 'originSessionId'),
        turn: readFrontmatterNumber(parsed.frontmatter, 'turn', 0),
        ...(turnId.length === 0 ? {} : { turnId }),
        dateStamp: readFrontmatterString(parsed.frontmatter, 'dateStamp'),
        shortId: readFrontmatterString(parsed.frontmatter, 'shortId'),
        slug: readFrontmatterString(parsed.frontmatter, 'slug'),
        title: readFrontmatterString(parsed.frontmatter, 'title'),
        createdAt: readFrontmatterString(parsed.frontmatter, 'createdAt'),
        provenance: readFrontmatterString(parsed.frontmatter, 'provenance', 'derived') as MemoryProvenance,
        ...(hasQuoteVerified
          ? { quoteVerified: readFrontmatterBoolean(parsed.frontmatter, 'quoteVerified', false) }
          : {}),
        ...(quote.length === 0 ? {} : { quote }),
        ...(toolRef.length === 0 ? {} : { toolRef }),
        tinted: readFrontmatterBoolean(parsed.frontmatter, 'tinted', false),
        ...(emotionCue.length === 0 ? {} : { emotionCue }),
        body: parsed.body.trim(),
        ...(sealed ? { sealed: true } : {}),
        ...(sealId.length === 0 ? {} : { sealId }),
        ...(sealedAt.length === 0 ? {} : { sealedAt }),
      })
    }
    return records
  }

  /** Append one chapter skeleton line (≤ 80 chars) to `ns-<shortId>-chapters.jsonl`. */
  async appendChapter(refOrId: SessionRefInput, input: AppendChapterInput): Promise<ChapterEntry> {
    if (!Number.isInteger(input.fromTurn) || !Number.isInteger(input.toTurn) || input.fromTurn < 0 || input.toTurn < input.fromTurn) {
      throw new RangeError(`Invalid chapter turn range: ${String(input.fromTurn)}..${String(input.toTurn)}`)
    }
    return this.withSessionLock(refOrId, async () => {
      const ref = normalizeRef(refOrId)
      const meta = await this.getSessionMeta(ref)
      const now = input.createdAt ?? new Date()
      const entry: ChapterEntry = {
        fromTurn: input.fromTurn,
        toTurn: input.toTurn,
        title: clipSingleLine(input.title, MAX_CHAPTER_TEXT_CHARS),
        pivot: clipSingleLine(input.pivot, MAX_CHAPTER_TEXT_CHARS),
        claimIds: [...(input.claimIds ?? [])],
        createdAt: now.toISOString(),
      }

      const filePath = this.paths.sessionChaptersFile(ref)
      await writeFile(filePath, `${JSON.stringify(entry)}\n`, { encoding: 'utf8', flag: 'a' })

      const allChapters = await this.listChapters(ref)
      meta.chapterCount = allChapters.length
      meta.updatedAt = entry.createdAt
      await writeJsonFile(this.paths.sessionMetaFile(ref), meta)
      return entry
    })
  }

  /** List all chapter entries from `ns-<shortId>-chapters.jsonl`. */
  async listChapters(refOrId: SessionRefInput): Promise<ChapterEntry[]> {
    const ref = normalizeRef(refOrId)
    return readJsonlFile<ChapterEntry>(this.paths.sessionChaptersFile(ref))
  }

  /**
   * Append a zero-LLM deterministic raw turn slice to `ns-<shortId>-turns.jsonl` (P0-1).
   * Strictly idempotent by `turnId` so duplicate host events never double-write.
   */
  async appendTurn(refOrId: SessionRefInput, input: AppendTurnInput): Promise<AppendTurnResult> {
    return this.withSessionLock(refOrId, async () => {
      const ref = normalizeRef(refOrId)
      const meta = await this.getSessionMeta(ref)
      if (meta.status === 'archived') {
        throw new InvalidSessionTransitionError('archived', 'dirty')
      }
      const existing = await this.listTurns(ref, { includeTombstones: true, includeSynthetic: true })
      const duplicate = existing.find((item) => item.turnId === input.turnId)
      if (duplicate !== undefined) {
        return { appended: false, duplicate: true, record: duplicate }
      }

      const now = input.timestamp ?? new Date()
      const isSynthetic = input.synthetic === true || isSyntheticHarnessMessage(input.userText)
      const record: TurnRecord = {
        turnId: input.turnId,
        turn: input.turn,
        timestamp: now.toISOString(),
        userText: clipRawText(input.userText, MAX_RAW_USER_TEXT_CHARS),
        assistantText: clipRawText(input.assistantText, MAX_RAW_ASSISTANT_TEXT_CHARS),
        ...(input.actions !== undefined && input.actions.length > 0 ? { actions: [...input.actions] } : {}),
        tinted: input.tinted === true,
        ...(isSynthetic ? { synthetic: true } : {}),
      }

      const filePath = this.paths.sessionTurnsFile(ref)
      await writeFile(filePath, `${JSON.stringify(record)}\n`, { encoding: 'utf8', flag: 'a' })

      // P0-4: Align turnCount directly to exact written line count inside per-session lock
      meta.turnCount = existing.length + 1
      if (record.tinted) meta.tinted = true
      if (
        meta.status === 'active' ||
        meta.status === 'captured' ||
        (meta.status === 'promoted' && record.turn > meta.promotedThroughTurn)
      ) {
        meta.status = 'dirty'
      }
      meta.updatedAt = record.timestamp
      await writeJsonFile(this.paths.sessionMetaFile(ref), meta)

      return { appended: true, duplicate: false, record }
    })
  }

  /** List raw turns from `ns-<shortId>-turns.jsonl` (excludes sealed tombstones & synthetic checkpoints by default). */
  async listTurns(
    refOrId: SessionRefInput,
    options?: { includeTombstones?: boolean; includeSynthetic?: boolean },
  ): Promise<TurnRecord[]> {
    const ref = normalizeRef(refOrId)
    const all = await readJsonlFile<TurnRecord>(this.paths.sessionTurnsFile(ref))
    return all.filter((item) => {
      if (options?.includeTombstones !== true && item.sealed === true) return false
      if (options?.includeSynthetic !== true && item.synthetic === true) return false
      return true
    })
  }

  /** Read preserved evidence rows from `Global/Evidence/narrative-evidence-archive.jsonl`. */
  async listArchivedEvidence(): Promise<ArchivedEvidenceRecord[]> {
    return readJsonlFile<ArchivedEvidenceRecord>(this.paths.evidenceArchiveFile())
  }

  /**
   * P0-2: The SOLE audited exception to `scenes/` immutability.
   * Moves targeted scenes and raw turn rows into `Global/Sealed/sealed-<date>-<id>.json`,
   * replaces their original slots with zero-text tombstones (`{ sealed, sealId, sealedAt }`),
   * scrubs any matching archived evidence rows, and appends an audit log inside `Global/Sealed/`.
   */
  async sealSessionContent(
    refOrId: SessionRefInput,
    input: SealSessionContentInput,
  ): Promise<SealSessionContentResult> {
    return this.withSessionLock(refOrId, async () => {
      const ref = normalizeRef(refOrId)
      const meta = await this.getSessionMeta(ref)
    const now = input.date ?? new Date()
    const dateStamp = formatDateStamp(now)
    const shortId = input.sealShortId !== undefined ? assertValidShortId(input.sealShortId) : generateShortId(4)
    const sealId = `sealed-${dateStamp}-${shortId}`
    const sealedAt = now.toISOString()

    const targetSceneIds = new Set(input.sceneIds ?? [])
    const targetTurnIds = new Set(input.turnIds ?? [])

    const allScenes = await this.listScenes(ref, { includeTombstones: true })
    const scenesToSeal = allScenes.filter((s) => !s.sealed && targetSceneIds.has(s.id))

    const allTurns = await this.listTurns(ref, { includeTombstones: true, includeSynthetic: true })
    const turnsToSeal = allTurns.filter((t) => !t.sealed && targetTurnIds.has(t.turnId))

    const sealedPayload = {
      sealId,
      sealedAt,
      originSessionId: meta.id,
      reason: input.reason,
      scenes: scenesToSeal,
      turns: turnsToSeal,
    }

    await mkdir(this.paths.sealedRoot(), { recursive: true })
    const sealedFilePath = this.paths.sealedFile(dateStamp, shortId)
    await writeFile(sealedFilePath, `${JSON.stringify(sealedPayload, null, 2)}\n`, {
      encoding: 'utf8',
      flag: 'wx',
    })

    // Replace sealed scene files with zero-text tombstones (atomic overwrite)
    for (const scene of scenesToSeal) {
      const tombstoneDoc = serializeFrontmatterDoc(
        {
          id: scene.id,
          originSessionId: scene.originSessionId,
          turn: scene.turn,
          dateStamp: scene.dateStamp,
          shortId: scene.shortId,
          slug: scene.slug,
          sealed: true,
          sealId,
          sealedAt,
        },
        '',
      )
      await writeFileAtomic(scene.filePath, tombstoneDoc)
    }

    // Collect sensitive sealed raw strings (longest-first) to scrub page.md & chapters.jsonl
    const scrubCandidates = new Set<string>()
    for (const scene of scenesToSeal) {
      if (scene.quote !== undefined && scene.quote.trim().length >= 4) scrubCandidates.add(scene.quote.trim())
      if (scene.body.trim().length >= 4) scrubCandidates.add(scene.body.trim())
    }
    for (const turn of turnsToSeal) {
      if (turn.userText.trim().length >= 4) scrubCandidates.add(turn.userText.trim())
    }
    for (const extra of input.extraScrubSnippets ?? []) {
      if (extra.trim().length >= 4) scrubCandidates.add(extra.trim())
    }
    const scrubList = [...scrubCandidates].sort((a, b) => b.length - a.length)

    // Replace sealed turn lines with zero-text tombstones
    if (turnsToSeal.length > 0) {
      const sealedTurnIdSet = new Set(turnsToSeal.map((t) => t.turnId))
      const rewrittenTurns: TurnRecord[] = allTurns.map((t) => {
        if (!sealedTurnIdSet.has(t.turnId)) return t
        return {
          turnId: t.turnId,
          turn: t.turn,
          timestamp: t.timestamp,
          userText: '',
          assistantText: '',
          tinted: false,
          sealed: true,
          sealId,
          sealedAt,
        }
      })
      await writeJsonlFile(this.paths.sessionTurnsFile(ref), rewrittenTurns)

      // Also scrub any matching rows from Global/Evidence/ so sealed text leaves 0 bytes outside Sealed/
      const archivedEvidence = await this.listArchivedEvidence()
      if (archivedEvidence.length > 0) {
        const filtered = archivedEvidence.filter(
          (row) => !(row.originSessionId === meta.id && sealedTurnIdSet.has(row.turnId)),
        )
        if (filtered.length !== archivedEvidence.length) {
          await writeJsonlFile(this.paths.evidenceArchiveFile(), filtered)
        }
      }
    }

    // Scrub matching sealed phrases from the same session's `*-page.md` and `*-chapters.jsonl`
    let scrubbedPage = false
    if (scrubList.length > 0) {
      try {
        const pagePath = this.paths.sessionPageFile(ref)
        const rawPage = await readFile(pagePath, 'utf8')
        const scrubbed = scrubStrings(rawPage, scrubList)
        if (scrubbed.changed) {
          await writeFileAtomic(pagePath, scrubbed.text)
          scrubbedPage = true
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
    }

    let scrubbedChaptersCount = 0
    if (scrubList.length > 0) {
      const chapters = await this.listChapters(ref)
      if (chapters.length > 0) {
        const nextChapters = chapters.map((ch) => {
          const titleRes = scrubStrings(ch.title, scrubList)
          const pivotRes = scrubStrings(ch.pivot, scrubList)
          if (titleRes.changed || pivotRes.changed) {
            scrubbedChaptersCount += 1
            return { ...ch, title: titleRes.text, pivot: pivotRes.text }
          }
          return ch
        })
        if (scrubbedChaptersCount > 0) {
          await writeJsonlFile(this.paths.sessionChaptersFile(ref), nextChapters)
        }
      }
    }

    // Write zero-text audit log inside Global/Sealed/
    const auditRecord = {
      sealId,
      sealedAt,
      originSessionId: meta.id,
      sealedSceneIds: scenesToSeal.map((s) => s.id),
      sealedTurnIds: turnsToSeal.map((t) => t.turnId),
      scrubbedPage,
      scrubbedChaptersCount,
      reason: input.reason,
    }
    await writeFile(
      this.paths.sealAuditLogFile(),
      `${JSON.stringify(auditRecord)}\n`,
      { encoding: 'utf8', flag: 'a' },
    )

      return {
        sealId,
        sealedFilePath,
        sealedAt,
        sealedSceneIds: scenesToSeal.map((s) => s.id),
        sealedTurnIds: turnsToSeal.map((t) => t.turnId),
        scrubbedPage,
        scrubbedChaptersCount,
      }
    })
  }

  /**
   * Prune an archived session's `turns.jsonl` once its 30-day (or 7-day `local-only`)
   * retention window expires, applying:
   *  - P0-1 preservation: any non-sealed turn cited by a durable `original` memory
   *    (`options.citedTurnIds`) is preserved into `Global/Evidence/` before deletion so
   *    evidence chains never break after 30 days;
   *  - Chapter 4.3 density gate for `gap` emission vs `silent_purge`.
   */
  async pruneExpiredTurns(
    refOrId: SessionRefInput,
    now: Date = new Date(),
    options?: { citedTurnIds?: ReadonlySet<string> },
  ): Promise<PruneTurnsResult> {
    const ref = normalizeRef(refOrId)
    const meta = await this.getSessionMeta(ref)
    const decision = evaluateTurnRetention(meta, now)

    if (decision.action === 'keep') {
      return { decision, purged: false, preservedEvidenceCount: 0 }
    }

    let preservedEvidenceCount = 0
    if (options?.citedTurnIds !== undefined && options.citedTurnIds.size > 0) {
      const activeTurns = await this.listTurns(ref)
      const toPreserve = activeTurns.filter((t) => options.citedTurnIds!.has(t.turnId))
      if (toPreserve.length > 0) {
        await mkdir(this.paths.evidenceRoot(), { recursive: true })
        const existingArchive = await this.listArchivedEvidence()
        const existingKeys = new Set(
          existingArchive.map((row) => `${row.originSessionId}::${row.turnId}`),
        )
        const isoNow = now.toISOString()
        const additions: ArchivedEvidenceRecord[] = []
        for (const t of toPreserve) {
          const key = `${meta.id}::${t.turnId}`
          if (existingKeys.has(key)) continue
          additions.push({
            originSessionId: meta.id,
            turnId: t.turnId,
            turn: t.turn,
            timestamp: t.timestamp,
            archivedEvidenceAt: isoNow,
            userText: t.userText,
            assistantText: t.assistantText,
            ...(t.actions === undefined ? {} : { actions: t.actions }),
          })
          existingKeys.add(key)
        }
        if (additions.length > 0) {
          await writeFile(
            this.paths.evidenceArchiveFile(),
            `${additions.map((a) => JSON.stringify(a)).join('\n')}\n`,
            { encoding: 'utf8', flag: 'a' },
          )
          preservedEvidenceCount = additions.length
        }
      }
    }

    const turnsPath = this.paths.sessionTurnsFile(ref)
    let purged = false
    try {
      await unlink(turnsPath)
      purged = true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }

    if (decision.action === 'emit_gap_candidate') {
      const monthAnchor = formatCrossSessionMonthAnchor(meta.dateStamp)
      return {
        decision,
        purged,
        preservedEvidenceCount,
        gapCandidate: {
          originSessionId: meta.id,
          monthAnchor,
          turnCount: meta.turnCount,
          sceneCount: meta.sceneCount,
          summary: `${monthAnchor} 有一场共 ${String(meta.turnCount)} 轮的会话（${meta.title}）已过留存期，未展开的细节就此留白。`,
        },
      }
    }

    return { decision, purged, preservedEvidenceCount }
  }

  /**
   * Build a synchronous `OriginVerifier` snapshot for M1 two-hop origin &
   * P0-1 deterministic raw-quote verification (reads both active `turns.jsonl`
   * and preserved `Global/Evidence/`, strictly excluding sealed tombstones).
   *
   * Phase 2.10 scaling fix: pass `onlySessionIds` to load O(1) scoped sessions
   * instead of scanning the entire historical vault on every consolidation!
   */
  async buildOriginVerifier(onlySessionIds?: readonly string[]): Promise<OriginVerifier> {
    const allMetaIds = new Set<string>()
    const scopedIds =
      onlySessionIds !== undefined && onlySessionIds.length > 0
        ? new Set(onlySessionIds.map((id) => id.trim()).filter((id) => id.length > 0))
        : null

    const sessions = await this.listSessions()
    for (const meta of sessions) {
      allMetaIds.add(meta.id)
    }

    const archivedEvidence = await this.listArchivedEvidence()
    const sessionSet = new Set<string>(allMetaIds)
    const scenesBySession = new Map<string, Set<string>>()
    const rawTurnsBySession = new Map<string, Map<string, RawTurnLike>>()

    for (const meta of sessions) {
      if (scopedIds !== null && !scopedIds.has(meta.id)) continue
      const [scenes, turns] = await Promise.all([
        this.listScenes(meta.id),
        this.listTurns(meta.id),
      ])
      scenesBySession.set(meta.id, new Set(scenes.map((s) => s.id)))
      const turnMap = new Map<string, RawTurnLike>()
      for (const t of turns) {
        turnMap.set(t.turnId, t)
      }
      rawTurnsBySession.set(meta.id, turnMap)
    }

    for (const row of archivedEvidence) {
      sessionSet.add(row.originSessionId)
      if (scopedIds !== null && !scopedIds.has(row.originSessionId)) continue
      let turnMap = rawTurnsBySession.get(row.originSessionId)
      if (turnMap === undefined) {
        turnMap = new Map<string, RawTurnLike>()
        rawTurnsBySession.set(row.originSessionId, turnMap)
      }
      if (!turnMap.has(row.turnId)) {
        turnMap.set(row.turnId, row)
      }
    }

    return {
      hasSession: (sessionId: string): boolean => sessionSet.has(sessionId),
      hasScene: (sessionId: string, sceneId: string): boolean =>
        scenesBySession.get(sessionId)?.has(sceneId) ?? false,
      hasTurn: (sessionId: string, turnId: string): boolean =>
        rawTurnsBySession.get(sessionId)?.has(turnId) ?? false,
      verifyQuote: (sessionId: string, turnId: string, quote: string): boolean => {
        const turn = rawTurnsBySession.get(sessionId)?.get(turnId)
        if (turn === undefined) return false
        return matchRawTurnQuote(turn, quote)
      },
      verifyQuoteSpeaker: (sessionId: string, turnId: string, quote: string): 'user' | 'assistant' | null => {
        const turn = rawTurnsBySession.get(sessionId)?.get(turnId)
        if (turn === undefined) return null
        return matchRawTurnQuoteSpeaker(turn, quote)
      },
      verifyToolRef: (sessionId: string, turnId: string, toolRef: string): boolean => {
        const turn = rawTurnsBySession.get(sessionId)?.get(turnId)
        if (turn === undefined) return false
        return matchRawTurnToolRef(turn, toolRef)
      },
    }
  }
}
