/**
 * M3 Global Store: manages `NarrativeVault/Global/`:
 *  - `narrative-horizon.md` (L3 standing horizon with `last_edited_by: model|human`)
 *  - `narrative-horizon-journal.jsonl` (shared audit journal for `horizon | portrait | climate`)
 *  - `narrative-portrait.md` (reversible observer profile with 14-day TTL lines)
 *  - `Memories/<kind>/<kind>-<YYYYMMDD>-<shortId>-<slug>.md` (with full v2.1 zero-migration metadata)
 *  - Archival cold cascade for bound memories (preserving `detached` memories active)
 *  - Deterministic keyword/cue recall returning `LitGraphNodeInput[]` for tool-tail recall
 */

import { mkdir, readdir, readFile, truncate, unlink, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { writeFileAtomic, writeJsonAtomic } from '../fs-atomic.js'
import { ensureVaultReadme } from '../vault-readme.js'
import type { LitGraphNodeInput } from '../injector/index.js'
import {
  formatCrossSessionMonthAnchor,
  resolveMotifDigestion,
} from '../linguistics/constitution.js'
import { detectSealedLeak, lintNarrativeCandidate } from '../linguistics/lint.js'
import { DEFAULT_NARRATIVE_STYLE } from '../linguistics/persona.js'
import type { GlobalNarrativeStyle, MemoryProvenance } from '../linguistics/types.js'
import {
  assertValidShortId,
  formatDateStamp,
  generateShortId,
  MEMORY_KINDS,
  toSafeProjectSlug,
  toSafeSlug,
} from '../paths.js'
import type { GlobalHistoryTarget, MemoryKind, VaultPaths } from '../paths.js'
import {
  formatAnchoredSection,
  HORIZON_ANCHORS,
  HORIZON_DEFAULT_HEADINGS,
  readAnchorSection,
  replaceAnchorSection,
} from '../session-store/anchors.js'
import {
  parseFrontmatterDoc,
  readFrontmatterBoolean,
  readFrontmatterNumber,
  readFrontmatterString,
  serializeFrontmatterDoc,
} from '../session-store/frontmatter.js'
import type { FrontmatterMap } from '../session-store/frontmatter.js'
import type {
  AuditJournalEntry,
  CreateGlobalMemoryInput,
  CreateGlobalMemoryOptions,
  CreateGlobalMemoryResult,
  EditorActor,
  GlobalMemoryRecord,
  HorizonDoc,
  JournalTarget,
  MemoryBinding,
  MemoryLifecycleStatus,
  PortraitDoc,
} from './types.js'

function readStringArray(fm: Record<string, unknown>, key: string): string[] {
  const val = fm[key]
  if (!Array.isArray(val)) return []
  return val.map((item) => String(item)).filter((item) => item.length > 0)
}

/** Build a compact, human-readable line diff summary for audit journal & M5 human-diff feedback. */
export function summarizeTextDiff(previousText: string, nextText: string): string {
  const prevLines = previousText
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
  const nextLines = nextText
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0)

  const prevSet = new Set(prevLines)
  const nextSet = new Set(nextLines)
  const removed = prevLines.filter((l) => !nextSet.has(l))
  const added = nextLines.filter((l) => !prevSet.has(l))

  if (removed.length === 0 && added.length === 0) return '无正文文本改动'
  const parts: string[] = []
  for (const r of removed.slice(0, 3)) parts.push(`- ${r.slice(0, 60)}`)
  for (const a of added.slice(0, 3)) parts.push(`+ ${a.slice(0, 60)}`)
  return parts.join('\n')
}

function serializeMemoryDoc(mem: GlobalMemoryRecord): string {
  const fm: FrontmatterMap = {
    id: mem.id,
    kind: mem.kind,
    title: mem.title,
    slug: mem.slug,
    dateStamp: mem.dateStamp,
    shortId: mem.shortId,
    createdAt: mem.createdAt,
    updatedAt: mem.updatedAt,
    provenance: mem.provenance,
    originSessionId: mem.originSessionId,
    originSceneIds: [...mem.originSceneIds],
    originTurnIds: [...mem.originTurnIds],
    digestedIds: [...mem.digestedIds],
    supersededBy: mem.supersededBy ?? '',
    tinted: mem.tinted,
    tones: [...mem.tones],
    pinned: mem.pinned === true,
    binding: mem.binding,
    detachedAt: mem.detachedAt ?? '',
    projectSlug: mem.projectSlug ?? '',
    status: mem.status,
  }
  if (mem.quote !== undefined) fm['quote'] = mem.quote
  if (mem.toolRef !== undefined) fm['toolRef'] = mem.toolRef
  return serializeFrontmatterDoc(fm, mem.body)
}

function parseMemoryDoc(filePath: string, raw: string): GlobalMemoryRecord {
  const parsed = parseFrontmatterDoc(raw)
  const fm = parsed.frontmatter
  const supersededBy = readFrontmatterString(fm, 'supersededBy')
  const detachedAt = readFrontmatterString(fm, 'detachedAt')
  const projectSlug = readFrontmatterString(fm, 'projectSlug')
  const quote = readFrontmatterString(fm, 'quote')
  const toolRef = readFrontmatterString(fm, 'toolRef')

  return {
    id: readFrontmatterString(fm, 'id', basename(filePath, '.md')),
    kind: readFrontmatterString(fm, 'kind', 'note') as MemoryKind,
    title: readFrontmatterString(fm, 'title'),
    slug: readFrontmatterString(fm, 'slug'),
    dateStamp: readFrontmatterString(fm, 'dateStamp'),
    shortId: readFrontmatterString(fm, 'shortId'),
    filePath,
    createdAt: readFrontmatterString(fm, 'createdAt'),
    updatedAt: readFrontmatterString(fm, 'updatedAt'),
    provenance: readFrontmatterString(fm, 'provenance', 'derived') as Exclude<
      GlobalMemoryRecord['provenance'],
      'echo'
    >,
    originSessionId: readFrontmatterString(fm, 'originSessionId'),
    originSceneIds: readStringArray(fm, 'originSceneIds'),
    originTurnIds: readStringArray(fm, 'originTurnIds'),
    digestedIds: readStringArray(fm, 'digestedIds'),
    ...(supersededBy.length === 0 ? {} : { supersededBy }),
    tinted: readFrontmatterBoolean(fm, 'tinted', false),
    tones: readStringArray(fm, 'tones'),
    pinned: readFrontmatterBoolean(fm, 'pinned', false),
    binding: readFrontmatterString(fm, 'binding', 'session') as MemoryBinding,
    ...(detachedAt.length === 0 ? {} : { detachedAt }),
    ...(projectSlug.length === 0 ? {} : { projectSlug }),
    status: readFrontmatterString(fm, 'status', 'active') as MemoryLifecycleStatus,
    ...(quote.length === 0 ? {} : { quote }),
    ...(toolRef.length === 0 ? {} : { toolRef }),
    body: parsed.body.trim(),
  }
}

export const DEFAULT_GLOBAL_HISTORY_MAX_GENERATIONS = 20

const HISTORY_STAMP_RE = /(\d{8}-\d{6})(?:-(\d+))?\.md$/

function extractHistorySortKey(filename: string): string {
  const m = HISTORY_STAMP_RE.exec(filename)
  if (m === null) return filename
  const seq = (m[2] ?? '0').padStart(4, '0')
  return `${m[1]!}-${seq}-${filename}`
}

export class GlobalStore {
  readonly paths: VaultPaths
  private readonly maxHistoryGenerations: number

  constructor(paths: VaultPaths, options?: { maxHistoryGenerations?: number }) {
    this.paths = paths
    this.maxHistoryGenerations = Math.max(
      1,
      options?.maxHistoryGenerations ?? DEFAULT_GLOBAL_HISTORY_MAX_GENERATIONS,
    )
  }

  /**
   * Phase 2.9 #3: Before overwriting a non-empty Horizon or Portrait file, save
   * an atomic full-file snapshot into `Global/_history/` and rotate oldest
   * generations past `maxHistoryGenerations` (default 20).
   */
  private async snapshotBeforeOverwrite(
    target: GlobalHistoryTarget,
    existingRaw: string,
    actor: EditorActor,
    now: Date,
    reasonTag?: string,
  ): Promise<string> {
    const tag = reasonTag ?? (actor === 'human' ? 'humanbak' : 'rewritebak')
    await mkdir(this.paths.globalHistoryRoot(), { recursive: true })
    const existingFiles = new Set(
      await readdir(this.paths.globalHistoryRoot()).catch(() => [] as string[]),
    )

    let targetPath = this.paths.globalHistorySnapshotFile(target, tag, now)
    let collision = 1
    while (existingFiles.has(basename(targetPath))) {
      targetPath = this.paths.globalHistorySnapshotFile(
        target,
        tag,
        now,
        String(collision).padStart(2, '0'),
      )
      collision += 1
    }

    await writeFileAtomic(targetPath, existingRaw)

    // Rotate oldest snapshots for this target beyond `maxHistoryGenerations`
    const allFiles = await readdir(this.paths.globalHistoryRoot())
    const targetPrefix = `${target}-`
    const matching = allFiles
      .filter((f) => f.startsWith(targetPrefix) && f.endsWith('.md'))
      .sort((a, b) => extractHistorySortKey(a).localeCompare(extractHistorySortKey(b)))

    if (matching.length > this.maxHistoryGenerations) {
      const excess = matching.slice(0, matching.length - this.maxHistoryGenerations)
      for (const oldFile of excess) {
        await unlink(join(this.paths.globalHistoryRoot(), oldFile)).catch(() => {
          /* ignore concurrent removal */
        })
      }
    }

    return targetPath
  }

  /** List generational snapshot filenames in `Global/_history/` sorted chronologically (oldest -> newest). */
  async listHistorySnapshots(target?: GlobalHistoryTarget): Promise<string[]> {
    let entries: string[]
    try {
      entries = await readdir(this.paths.globalHistoryRoot())
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    return entries
      .filter((f) => f.endsWith('.md') && (target === undefined || f.startsWith(`${target}-`)))
      .sort((a, b) => extractHistorySortKey(a).localeCompare(extractHistorySortKey(b)))
  }

  // ── Global Narrative Style (`Global/narrative-persona.json`, Phase 2.10) ──

  /**
   * Read human-editable Global Narrative Style (`Global/narrative-persona.json`).
   * Gracefully falls back to `DEFAULT_NARRATIVE_STYLE` if file does not yet exist.
   */
  async readNarrativeStyle(): Promise<GlobalNarrativeStyle> {
    try {
      const raw = await readFile(this.paths.personaFile(), 'utf8')
      const parsed = JSON.parse(raw) as Partial<GlobalNarrativeStyle>
      const floorLines = Array.isArray(parsed.writingFloor?.lines)
        ? parsed.writingFloor.lines.map((l) => String(l).trim()).filter((l) => l.length > 0)
        : []
      const examples = Array.isArray(parsed.contrastExamples)
        ? parsed.contrastExamples.filter(
            (e) =>
              e !== null &&
              typeof e === 'object' &&
              typeof e.prefer === 'string' &&
              typeof e.avoid === 'string',
          )
        : []
      return {
        version: typeof parsed.version === 'number' ? parsed.version : DEFAULT_NARRATIVE_STYLE.version,
        userReferenceLabel:
          typeof parsed.userReferenceLabel === 'string' && parsed.userReferenceLabel.trim().length > 0
            ? parsed.userReferenceLabel.trim()
            : DEFAULT_NARRATIVE_STYLE.userReferenceLabel,
        writingFloor:
          floorLines.length > 0 ? { lines: floorLines } : DEFAULT_NARRATIVE_STYLE.writingFloor,
        contrastExamples:
          examples.length > 0 ? examples : DEFAULT_NARRATIVE_STYLE.contrastExamples,
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return DEFAULT_NARRATIVE_STYLE
      }
      return DEFAULT_NARRATIVE_STYLE
    }
  }

  /** Atomically persist Global Narrative Style to `Global/narrative-persona.json`. */
  async writeNarrativeStyle(style: GlobalNarrativeStyle): Promise<GlobalNarrativeStyle> {
    await ensureVaultReadme(this.paths)
    await writeJsonAtomic(this.paths.personaFile(), style)
    return this.readNarrativeStyle()
  }

  /** Capture raw Horizon, Portrait, and journal byte-length for atomic Stage B rollback (Phase 2.10). */
  async snapshotGlobalDocs(): Promise<{
    horizonRaw: string | null
    portraitRaw: string | null
    journalRaw: string | null
  }> {
    const readOrNull = async (p: string): Promise<string | null> => {
      try {
        return await readFile(p, 'utf8')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw error
      }
    }
    const [horizonRaw, portraitRaw, journalRaw] = await Promise.all([
      readOrNull(this.paths.horizonFile()),
      readOrNull(this.paths.portraitFile()),
      readOrNull(this.paths.horizonJournalFile()),
    ])
    return { horizonRaw, portraitRaw, journalRaw }
  }

  /** Atomically restore Horizon, Portrait, and journal from `snapshotGlobalDocs()` on commit crash. */
  async restoreGlobalDocs(snap: {
    horizonRaw: string | null
    portraitRaw: string | null
    journalRaw: string | null
  }): Promise<void> {
    const restoreFile = async (p: string, content: string | null): Promise<void> => {
      if (content === null) {
        await unlink(p).catch(() => {
          /* ignore ENOENT */
        })
      } else {
        await writeFileAtomic(p, content)
      }
    }
    await restoreFile(this.paths.horizonFile(), snap.horizonRaw)
    await restoreFile(this.paths.portraitFile(), snap.portraitRaw)
    if (snap.journalRaw === null) {
      await unlink(this.paths.horizonJournalFile()).catch(() => {
        /* ignore ENOENT */
      })
    } else {
      await writeFileAtomic(this.paths.horizonJournalFile(), snap.journalRaw)
    }
    void truncate
  }

  /** Revert memories that were marked `digested` during an aborted Stage B commit. */
  async revertDigestedMemories(memoryIds: readonly string[], now: Date = new Date()): Promise<void> {
    if (memoryIds.length === 0) return
    const targetSet = new Set(memoryIds)
    const all = await this.listMemories({ includeCold: true, includeDigested: true })
    const isoNow = now.toISOString()
    for (const mem of all) {
      if (!targetSet.has(mem.id) || mem.status !== 'digested') continue
      await writeFileAtomic(
        mem.filePath,
        serializeMemoryDoc({ ...mem, status: 'active', updatedAt: isoNow }),
      )
    }
  }

  // ── Shared Audit Journal (Principle 7 & P1-9: horizon | portrait | climate) ─

  async appendJournal(input: {
    target: JournalTarget
    targetSlug?: string
    actor: EditorActor
    previousText: string
    nextText: string
    reason?: string
    historyFile?: string
    now?: Date
  }): Promise<AuditJournalEntry> {
    const now = input.now ?? new Date()
    const entry: AuditJournalEntry = {
      id: `jrn-${formatDateStamp(now)}-${generateShortId(6)}`,
      target: input.target,
      ...(input.targetSlug === undefined ? {} : { targetSlug: input.targetSlug }),
      actor: input.actor,
      timestamp: now.toISOString(),
      previousText: input.previousText,
      nextText: input.nextText,
      diffSummary: summarizeTextDiff(input.previousText, input.nextText),
      ...(input.reason === undefined ? {} : { reason: input.reason }),
      ...(input.historyFile === undefined ? {} : { historyFile: input.historyFile }),
    }
    await mkdir(this.paths.globalRoot(), { recursive: true })
    await writeFile(
      this.paths.horizonJournalFile(),
      `${JSON.stringify(entry)}\n`,
      { encoding: 'utf8', flag: 'a' },
    )
    return entry
  }

  async listJournal(filter?: {
    target?: JournalTarget
    actor?: EditorActor
  }): Promise<AuditJournalEntry[]> {
    try {
      const raw = await readFile(this.paths.horizonJournalFile(), 'utf8')
      const all: AuditJournalEntry[] = []
      for (const rawLine of raw.split('\n')) {
        const line = rawLine.trim()
        if (line.length === 0) continue
        try {
          all.push(JSON.parse(line) as AuditJournalEntry)
        } catch {
          // Line-level crash tolerance: skip corrupted journal row
        }
      }
      return all.filter((e) => {
        if (filter?.target !== undefined && e.target !== filter.target) return false
        if (filter?.actor !== undefined && e.actor !== filter.actor) return false
        return true
      })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
  }

  /**
   * Return the latest genuine human edit diff for `target` if the most recent change
   * was authored by a human AND modified existing prose (P0-3: excludes initial import
   * or creation entries where `previousText.trim().length === 0`).
   */
  async getLatestHumanEditDiff(target: JournalTarget = 'horizon'): Promise<AuditJournalEntry | null> {
    const entries = await this.listJournal({ target })
    const latest = entries[entries.length - 1]
    if (latest === undefined || latest.actor !== 'human') return null
    if (latest.previousText.trim().length === 0) return null
    return latest
  }

  /** Record a human edit to a project climate file into the shared journal (P1-9). */
  async recordClimateEdit(input: {
    projectSlug: string
    actor: EditorActor
    previousText: string
    nextText: string
    reason?: string
    now?: Date
  }): Promise<AuditJournalEntry> {
    return this.appendJournal({
      target: 'climate',
      targetSlug: toSafeProjectSlug(input.projectSlug),
      actor: input.actor,
      previousText: input.previousText,
      nextText: input.nextText,
      ...(input.reason === undefined ? {} : { reason: input.reason }),
      ...(input.now === undefined ? {} : { now: input.now }),
    })
  }

  // ── L3 Horizon (`Global/narrative-horizon.md` — Dual Anchor: standing + season) ─

  private parseHorizonBodySections(body: string): {
    standing: string
    season: string
    hasDualAnchors: boolean
  } {
    const standingSec = readAnchorSection(body, HORIZON_ANCHORS.standing)
    const seasonSec = readAnchorSection(body, HORIZON_ANCHORS.season)
    if (standingSec !== null || seasonSec !== null) {
      return {
        standing: standingSec ?? '',
        season: seasonSec ?? '',
        hasDualAnchors: true,
      }
    }
    // Smooth migration: legacy single-block Horizon maps cleanly into `season`
    return {
      standing: '',
      season: body.trim(),
      hasDualAnchors: false,
    }
  }

  private renderDualAnchorHorizonBody(standing: string, season: string): string {
    return [
      formatAnchoredSection(HORIZON_DEFAULT_HEADINGS.standing, HORIZON_ANCHORS.standing, standing),
      formatAnchoredSection(HORIZON_DEFAULT_HEADINGS.season, HORIZON_ANCHORS.season, season),
    ].join('\n\n')
  }

  async readHorizon(): Promise<HorizonDoc | null> {
    try {
      const raw = await readFile(this.paths.horizonFile(), 'utf8')
      const parsed = parseFrontmatterDoc(raw)
      const trimmedBody = parsed.body.trim()
      const sections = this.parseHorizonBodySections(trimmedBody)
      return {
        body: trimmedBody,
        standing: sections.standing,
        season: sections.season,
        hasDualAnchors: sections.hasDualAnchors,
        lastEditedBy: readFrontmatterString(parsed.frontmatter, 'last_edited_by', 'model') as EditorActor,
        updatedAt: readFrontmatterString(parsed.frontmatter, 'updatedAt'),
        consecutiveNoChangeCount: readFrontmatterNumber(
          parsed.frontmatter,
          'consecutiveNoChangeCount',
          0,
        ),
        version: readFrontmatterNumber(parsed.frontmatter, 'version', 1),
        raw,
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
  }

  async writeHorizon(input: {
    body?: string
    /** Standing bedrock section — CODE-ENFORCED human-only! Model edits are rejected (P0-2). */
    standing?: string
    /** Current season focus section — model & human updatable (P0-2). */
    season?: string
    actor: EditorActor
    reason?: string
    now?: Date
    sealedSnippets?: readonly string[]
  }): Promise<HorizonDoc> {
    const existing = await this.readHorizon()
    const existingStanding = existing?.standing ?? ''
    const existingSeason = existing?.season ?? ''

    // Code-level hard boundary: model may NEVER overwrite `horizon-standing` (P0-2)
    if (
      input.actor === 'model' &&
      input.standing !== undefined &&
      input.standing.trim() !== existingStanding.trim()
    ) {
      throw new Error(
        'Refused to modify Horizon standing section (narrative:horizon-standing) as actor="model": human-only',
      )
    }

    let nextBody: string
    if (input.actor === 'model') {
      const rawInput = input.season ?? input.body ?? ''
      const parsedModel = this.parseHorizonBodySections(rawInput)
      if (
        parsedModel.hasDualAnchors &&
        parsedModel.standing.trim().length > 0 &&
        parsedModel.standing.trim() !== existingStanding.trim()
      ) {
        throw new Error(
          'Refused to overwrite Horizon standing section (narrative:horizon-standing) as actor="model": human-only',
        )
      }
      const nextSeason = (input.season ?? (parsedModel.hasDualAnchors ? parsedModel.season : rawInput)).trim()
      if (existing !== null && existing.hasDualAnchors) {
        try {
          nextBody = replaceAnchorSection(
            existing.body,
            HORIZON_ANCHORS.season,
            nextSeason,
            this.paths.horizonFile(),
          )
        } catch {
          nextBody = this.renderDualAnchorHorizonBody(existingStanding, nextSeason)
        }
      } else {
        nextBody = this.renderDualAnchorHorizonBody(existingStanding, nextSeason)
      }
    } else if (input.standing !== undefined || input.season !== undefined) {
      const nextStanding = (input.standing ?? existingStanding).trim()
      const nextSeason = (input.season ?? existingSeason).trim()
      if (existing !== null && existing.hasDualAnchors) {
        try {
          let patched = existing.body
          if (input.standing !== undefined) {
            patched = replaceAnchorSection(
              patched,
              HORIZON_ANCHORS.standing,
              nextStanding,
              this.paths.horizonFile(),
            )
          }
          if (input.season !== undefined) {
            patched = replaceAnchorSection(
              patched,
              HORIZON_ANCHORS.season,
              nextSeason,
              this.paths.horizonFile(),
            )
          }
          nextBody = patched
        } catch {
          nextBody = this.renderDualAnchorHorizonBody(nextStanding, nextSeason)
        }
      } else {
        nextBody = this.renderDualAnchorHorizonBody(nextStanding, nextSeason)
      }
    } else {
      const rawBody = (input.body ?? '').trim()
      const parsedHuman = this.parseHorizonBodySections(rawBody)
      nextBody = parsedHuman.hasDualAnchors
        ? rawBody
        : this.renderDualAnchorHorizonBody(existingStanding, rawBody)
    }

    const leak = detectSealedLeak(nextBody, input.sealedSnippets)
    if (leak !== null) {
      throw new Error(`Refused to write Sealed content into Horizon: ${leak}`)
    }

    const now = input.now ?? new Date()
    const isoNow = now.toISOString()
    const nextVersion = (existing?.version ?? 0) + 1
    const trimmedBody = nextBody.trim()

    const doc = serializeFrontmatterDoc(
      {
        last_edited_by: input.actor,
        updatedAt: isoNow,
        consecutiveNoChangeCount: 0,
        version: nextVersion,
      },
      trimmedBody,
    )
    await ensureVaultReadme(this.paths)
    let historyFile: string | undefined
    if (existing !== null && existing.body.trim().length > 0) {
      const snapPath = await this.snapshotBeforeOverwrite('horizon', existing.raw, input.actor, now)
      historyFile = basename(snapPath)
    }
    await writeFileAtomic(this.paths.horizonFile(), doc)

    await this.appendJournal({
      target: 'horizon',
      actor: input.actor,
      previousText: existing?.body ?? '',
      nextText: trimmedBody,
      ...(input.reason === undefined ? {} : { reason: input.reason }),
      ...(historyFile === undefined ? {} : { historyFile }),
      now,
    })

    return (await this.readHorizon())!
  }

  /**
   * Detect an out-of-band direct human file edit on `narrative-horizon.md`
   * (e.g., edited in Obsidian/VSCode) and record it into the audit journal.
   */
  async syncExternalHumanHorizonEdit(now: Date = new Date()): Promise<AuditJournalEntry | null> {
    const current = await this.readHorizon()
    if (current === null) return null
    const entries = await this.listJournal({ target: 'horizon' })
    const lastLoggedText = entries[entries.length - 1]?.nextText ?? ''
    if (current.body === lastLoggedText) return null

    const doc = serializeFrontmatterDoc(
      {
        last_edited_by: 'human',
        updatedAt: now.toISOString(),
        consecutiveNoChangeCount: current.consecutiveNoChangeCount,
        version: current.version + 1,
      },
      current.body,
    )
    await ensureVaultReadme(this.paths)
    const snapPath = await this.snapshotBeforeOverwrite(
      'horizon',
      current.raw,
      'human',
      now,
      'externalbak',
    )
    await writeFileAtomic(this.paths.horizonFile(), doc)
    return this.appendJournal({
      target: 'horizon',
      actor: 'human',
      previousText: lastLoggedText,
      nextText: current.body,
      reason: '检测到人工直接编辑 narrative-horizon.md',
      historyFile: basename(snapPath),
      now,
    })
  }

  /** Increment `consecutiveNoChangeCount` without mutating Horizon prose (P1-2). */
  async recordHorizonNoChange(now: Date = new Date()): Promise<HorizonDoc | null> {
    const existing = await this.readHorizon()
    if (existing === null) return null
    const doc = serializeFrontmatterDoc(
      {
        last_edited_by: existing.lastEditedBy,
        updatedAt: now.toISOString(),
        consecutiveNoChangeCount: existing.consecutiveNoChangeCount + 1,
        version: existing.version,
      },
      existing.body,
    )
    await ensureVaultReadme(this.paths)
    await writeFileAtomic(this.paths.horizonFile(), doc)
    return this.readHorizon()
  }

  // ── Portrait (`Global/narrative-portrait.md`) ──────────────────────────────

  async readPortrait(): Promise<PortraitDoc | null> {
    try {
      const raw = await readFile(this.paths.portraitFile(), 'utf8')
      const parsed = parseFrontmatterDoc(raw)
      return {
        body: parsed.body.trim(),
        lastEditedBy: readFrontmatterString(parsed.frontmatter, 'last_edited_by', 'model') as EditorActor,
        updatedAt: readFrontmatterString(parsed.frontmatter, 'updatedAt'),
        raw,
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
  }

  async writePortrait(input: {
    body: string
    actor: EditorActor
    reason?: string
    now?: Date
    sealedSnippets?: readonly string[]
  }): Promise<PortraitDoc> {
    const lint = lintNarrativeCandidate({
      target: 'portrait',
      body: input.body,
      ...(input.sealedSnippets === undefined ? {} : { sealedSnippets: input.sealedSnippets }),
    })
    if (!lint.passed) {
      const codes = lint.hardGates.map((g) => g.code).join(', ')
      throw new Error(`Refused to write Portrait due to Hard Gate (${codes})`)
    }

    const existing = await this.readPortrait()
    const now = input.now ?? new Date()
    const isoNow = now.toISOString()
    const trimmedBody = input.body.trim()

    const doc = serializeFrontmatterDoc(
      {
        last_edited_by: input.actor,
        updatedAt: isoNow,
      },
      trimmedBody,
    )
    let historyFile: string | undefined
    if (existing !== null && existing.body.trim().length > 0) {
      const snapPath = await this.snapshotBeforeOverwrite('portrait', existing.raw, input.actor, now)
      historyFile = basename(snapPath)
    }
    await writeFileAtomic(this.paths.portraitFile(), doc)

    await this.appendJournal({
      target: 'portrait',
      actor: input.actor,
      previousText: existing?.body ?? '',
      nextText: trimmedBody,
      ...(input.reason === undefined ? {} : { reason: input.reason }),
      ...(historyFile === undefined ? {} : { historyFile }),
      now,
    })

    return (await this.readPortrait())!
  }

  // ── Global Native Memories (`Global/Memories/<kind>/`) ─────────────────────

  async createMemory(
    input: CreateGlobalMemoryInput,
    options: CreateGlobalMemoryOptions = {},
  ): Promise<CreateGlobalMemoryResult> {
    const lint = lintNarrativeCandidate({
      target: input.kind,
      body: input.body,
      provenance: input.provenance,
      originSessionId: input.originSessionId,
      ...(input.originSceneIds === undefined ? {} : { originSceneIds: input.originSceneIds }),
      ...(input.originTurnIds !== undefined && input.originTurnIds[0] !== undefined
        ? { turnId: input.originTurnIds[0], turnIds: input.originTurnIds }
        : {}),
      ...(input.evidenceIds === undefined ? {} : { evidenceIds: input.evidenceIds }),
      ...(input.evidenceSessionIds === undefined ? {} : { evidenceSessionIds: input.evidenceSessionIds }),
      ...(input.quote === undefined ? {} : { quote: input.quote }),
      ...(input.toolRef === undefined ? {} : { toolRef: input.toolRef }),
      ...(input.preset === undefined ? {} : { preset: input.preset }),
      ...(options.originVerifier === undefined ? {} : { originVerifier: options.originVerifier }),
      ...(options.sealedSnippets === undefined ? {} : { sealedSnippets: options.sealedSnippets }),
    })

    if (!lint.passed) {
      return { accepted: false, lint, digestedIds: [] }
    }

    const effectiveKind = lint.effectiveTarget as MemoryKind
    const now = input.date ?? options.now ?? new Date()
    const dateStamp = formatDateStamp(now)
    const shortId = input.shortId !== undefined ? assertValidShortId(input.shortId) : generateShortId(4)
    const slug = toSafeSlug(input.slug ?? input.title, { fallback: effectiveKind })
    const filePath = this.paths.memoryFile(effectiveKind, { dateStamp, shortId, slug })
    const id = basename(filePath, '.md')
    const isoNow = now.toISOString()

    // Improved two-step motif digestion protocol: verify sourceIds against real stored memories
    let finalBody = input.body.trim()
    let digestedIds: string[] = []
    if (effectiveKind === 'motif' && input.motifSources !== undefined && input.motifSources.length > 0) {
      const existingMemories = await this.listMemories({ includeCold: true, includeDigested: true })
      const validIds = new Set(existingMemories.map((m) => m.id))
      const digested = resolveMotifDigestion({
        body: finalBody,
        sources: input.motifSources,
        verifySourceId: (sourceId) => validIds.has(sourceId),
      })
      finalBody = digested.body
      digestedIds = [...digested.digestedIds]
    }

    const effectiveProvenance: Exclude<MemoryProvenance, 'echo'> =
      lint.effectiveProvenance === 'derived' || input.provenance === 'derived'
        ? 'derived'
        : input.provenance === 'migrated'
          ? 'migrated'
          : 'original'

    const record: GlobalMemoryRecord = {
      id,
      kind: effectiveKind,
      title: input.title.trim() || slug,
      slug,
      dateStamp,
      shortId,
      filePath,
      createdAt: isoNow,
      updatedAt: isoNow,
      provenance: effectiveProvenance,
      originSessionId: input.originSessionId,
      originSceneIds: [...(input.originSceneIds ?? [])],
      originTurnIds: [...(input.originTurnIds ?? [])],
      digestedIds,
      tinted: input.tinted === true,
      tones: [...(input.tones ?? [])],
      pinned: input.pinned === true,
      binding: input.binding,
      ...(input.binding === 'detached' ? { detachedAt: isoNow } : {}),
      ...(input.projectSlug === undefined ? {} : { projectSlug: toSafeProjectSlug(input.projectSlug) }),
      status: 'active',
      ...(input.quote === undefined ? {} : { quote: input.quote }),
      ...(input.toolRef === undefined ? {} : { toolRef: input.toolRef }),
      body: finalBody,
    }

    await writeFileAtomic(filePath, serializeMemoryDoc(record))

    // Mark digested source memories as `status: 'digested'` so they step out of default recall
    if (digestedIds.length > 0) {
      const digestedSet = new Set(digestedIds)
      const all = await this.listMemories({ includeCold: true, includeDigested: false })
      for (const mem of all) {
        if (!digestedSet.has(mem.id)) continue
        const updated: GlobalMemoryRecord = {
          ...mem,
          status: 'digested',
          updatedAt: isoNow,
        }
        await writeFileAtomic(mem.filePath, serializeMemoryDoc(updated))
      }
    }

    return { accepted: true, memory: record, lint, digestedIds }
  }

  /** List global memories across all (or one) memory kind directories. */
  async listMemories(filter?: {
    kind?: MemoryKind
    originSessionId?: string
    projectSlug?: string
    binding?: MemoryBinding
    includeCold?: boolean
    includeDigested?: boolean
  }): Promise<GlobalMemoryRecord[]> {
    const kindsToScan: readonly MemoryKind[] =
      filter?.kind !== undefined ? [filter.kind] : MEMORY_KINDS
    const results: GlobalMemoryRecord[] = []
    const normalizedProject =
      filter?.projectSlug === undefined ? undefined : toSafeProjectSlug(filter.projectSlug)

    for (const kind of kindsToScan) {
      const dir = this.paths.memoryKindDir(kind)
      let files: string[]
      try {
        files = await readdir(dir)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
        throw error
      }
      for (const file of files.filter((f) => f.endsWith('.md')).sort()) {
        const filePath = join(dir, file)
        const raw = await readFile(filePath, 'utf8')
        const mem = parseMemoryDoc(filePath, raw)
        if (mem.status === 'cold' && filter?.includeCold !== true) continue
        if (mem.status === 'digested' && filter?.includeDigested !== true) continue
        if (filter?.originSessionId !== undefined && mem.originSessionId !== filter.originSessionId) {
          continue
        }
        if (normalizedProject !== undefined && mem.projectSlug !== normalizedProject) continue
        if (filter?.binding !== undefined && mem.binding !== filter.binding) continue
        results.push(mem)
      }
    }
    return results
  }

  /** List up to `limit` (default 3) active pinned atmosphere anchors (P1-1). */
  async listPinnedMemories(limit = 3): Promise<GlobalMemoryRecord[]> {
    const active = await this.listMemories({ includeCold: false, includeDigested: false })
    return active
      .filter((m) => m.pinned === true)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, Math.max(0, limit))
  }

  /** Toggle `pinned` status on an existing global memory atomically (P1-1). */
  async setMemoryPinned(
    memoryId: string,
    pinned: boolean,
    now: Date = new Date(),
  ): Promise<GlobalMemoryRecord | null> {
    const all = await this.listMemories({ includeCold: true, includeDigested: true })
    const target = all.find((m) => m.id === memoryId)
    if (target === undefined) return null
    const updated: GlobalMemoryRecord = {
      ...target,
      pinned,
      updatedAt: now.toISOString(),
    }
    await writeFileAtomic(target.filePath, serializeMemoryDoc(updated))
    return updated
  }

  /**
   * Archival cold cascade: transitions session-bound or project-bound memories to
   * `status: 'cold'` (never deleted!), leaving `binding: 'detached'` memories active.
   */
  async archiveCascade(
    filter: { sessionId?: string; projectSlug?: string },
    now: Date = new Date(),
  ): Promise<number> {
    const allActive = await this.listMemories({ includeCold: false, includeDigested: false })
    const normalizedProject =
      filter.projectSlug === undefined ? undefined : toSafeProjectSlug(filter.projectSlug)
    const isoNow = now.toISOString()
    let cooledCount = 0

    for (const mem of allActive) {
      if (mem.binding === 'detached') continue
      const hitSession =
        filter.sessionId !== undefined &&
        mem.binding === 'session' &&
        mem.originSessionId === filter.sessionId
      const hitProject =
        normalizedProject !== undefined &&
        mem.binding === 'project' &&
        mem.projectSlug === normalizedProject
      if (!hitSession && !hitProject) continue

      const cooled: GlobalMemoryRecord = {
        ...mem,
        status: 'cold',
        updatedAt: isoNow,
      }
      await writeFileAtomic(mem.filePath, serializeMemoryDoc(cooled))
      cooledCount += 1
    }

    return cooledCount
  }

  /**
   * Deterministic lightweight recall over global memories (feeds 900-token
   * `assembleRecallPayload` tool-tail channel without touching systemPrompt KV Cache).
   */
  async recallMemories(
    query: string,
    options?: {
      includeCold?: boolean
      projectSlug?: string
      limit?: number
    },
  ): Promise<LitGraphNodeInput[]> {
    const candidates = await this.listMemories({
      ...(options?.includeCold === undefined ? {} : { includeCold: options.includeCold }),
    })
    const queryTrimmed = query.trim().toLowerCase()
    const rawParts = queryTrimmed
      .split(/[\s,，。！？、；：:;/\\-]+/)
      .map((t) => t.trim())
      .filter((t) => t.length >= 2)
    // Phase 2.10: Add Chinese 2-grams so unspaced Chinese queries match accurately without embeddings
    const bigramTokens = new Set<string>()
    for (const part of rawParts) {
      const cjkRuns = part.match(/[\u4e00-\u9fff]{2,}/g) ?? []
      for (const run of cjkRuns) {
        for (let i = 0; i < run.length - 1; i += 1) {
          bigramTokens.add(run.slice(i, i + 2))
        }
      }
    }
    const normalizedProject =
      options?.projectSlug === undefined ? undefined : toSafeProjectSlug(options.projectSlug)

    const scored = candidates
      .map((mem) => {
        const titleQuoteHay = `${mem.title} ${mem.quote ?? ''} ${mem.tones.join(' ')}`.toLowerCase()
        const bodyHay = `${mem.body} ${mem.kind}`.toLowerCase()
        let score = 0
        if (rawParts.length === 0 && bigramTokens.size === 0) {
          score = 1
        } else {
          for (const tok of rawParts) {
            if (titleQuoteHay.includes(tok)) score += 5
            else if (bodyHay.includes(tok)) score += 3
          }
          for (const bi of bigramTokens) {
            if (titleQuoteHay.includes(bi)) score += 2
            else if (bodyHay.includes(bi)) score += 1
          }
          if (score === 0 && queryTrimmed.length >= 2 && (titleQuoteHay.includes(queryTrimmed) || bodyHay.includes(queryTrimmed))) {
            score += 4
          }
        }
        if (score > 0 && normalizedProject !== undefined && mem.projectSlug === normalizedProject) {
          score += 1.5
        }
        if (score > 0 && mem.status === 'cold') {
          score -= 0.5
        }
        return { mem, score }
      })
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score || b.mem.updatedAt.localeCompare(a.mem.updatedAt))
      .slice(0, options?.limit ?? 12)

    return scored.map(({ mem }) => ({
      id: mem.id,
      kind: mem.kind,
      label: mem.status === 'cold' ? `${mem.title}（冷存）` : mem.title,
      summary: mem.body.slice(0, 140),
      monthAnchor: mem.dateStamp.length === 8 ? formatCrossSessionMonthAnchor(mem.dateStamp) : 'unknown',
      tinted: mem.tinted,
      ...(mem.originSessionId.length === 0 ? {} : { originSessionId: mem.originSessionId }),
      ...(mem.originTurnIds.length === 0 ? {} : { originTurnIds: mem.originTurnIds }),
      ...(mem.quote === undefined ? {} : { quote: mem.quote }),
    }))
  }
}
