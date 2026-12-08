/**
 * Single source of truth for all NarrativeVault/ directories, filenames,
 * and cross-platform safe slugs (Architecture Chapter 7).
 *
 * Rules enforced here:
 *  - All system directories under NarrativeVault/ are PascalCase English.
 *  - Global-unique filenames carry kind/prefix + date + shortId (+ slug).
 *  - Windows reserved device names and illegal characters are strictly guarded.
 *  - Path traversal attempts are rejected deterministically.
 */

import { randomBytes } from 'node:crypto'
import { basename, isAbsolute, join, relative, resolve } from 'node:path'

export const VAULT_DIR_NAME = 'NarrativeVault'
export const SESSIONS_DIR_NAME = 'Sessions'
export const PROJECTS_DIR_NAME = 'Projects'
export const GLOBAL_DIR_NAME = 'Global'
export const MEMORIES_DIR_NAME = 'Memories'
export const GRAPH_DIR_NAME = 'Graph'
export const SEALED_DIR_NAME = 'Sealed'
export const EVIDENCE_DIR_NAME = 'Evidence'
export const HISTORY_DIR_NAME = '_history'
export const IMPORTS_DIR_NAME = 'Imports'
export const SCENES_DIR_NAME = 'scenes'
export const PROJECT_NOTES_DIR_NAME = 'notes'

export const MEMORY_KINDS = [
  'verbatim',
  'note',
  'habit',
  'motif',
  'gap',
  'repressed',
  'dream',
] as const

export type MemoryKind = (typeof MEMORY_KINDS)[number]
export type GlobalHistoryTarget = 'horizon' | 'portrait'

const WINDOWS_RESERVED_NAMES = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'COM1',
  'COM2',
  'COM3',
  'COM4',
  'COM5',
  'COM6',
  'COM7',
  'COM8',
  'COM9',
  'LPT1',
  'LPT2',
  'LPT3',
  'LPT4',
  'LPT5',
  'LPT6',
  'LPT7',
  'LPT8',
  'LPT9',
])

const ILLEGAL_FILENAME_CHARS_RE = /[<>:"/\\|?*#^[\]\x00-\x1f\x7f]/g
const SHORT_ID_RE = /^[a-z0-9][a-z0-9-]{2,15}$/
const DATE_STAMP_RE = /^\d{8}$/
const MONTH_BUCKET_RE = /^\d{4}-\d{2}$/
const SESSION_ID_RE = /^ns-(\d{8})-([a-z0-9][a-z0-9-]{2,15})$/

export interface SafeSlugOptions {
  /** Maximum character length of the resulting slug (default: 48). */
  maxLength?: number
  /** Fallback slug if sanitization yields an empty string (default: 'untitled'). */
  fallback?: string
  /** Lowercase ASCII letters A-Z while preserving Unicode characters (default: false). */
  lowercaseAscii?: boolean
}

export interface SessionPathRef {
  /** YYYYMMDD date stamp (e.g. '20261207'). */
  dateStamp: string
  /** Stable lowercase alphanumeric short ID (e.g. '72c65d'). */
  shortId: string
  /** Optional explicit YYYY-MM bucket; derived from dateStamp when omitted. */
  monthBucket?: string
}

export interface ScenePathRef {
  dateStamp: string
  turn: number
  shortId: string
  slug: string
}

export interface NamedArtifactRef {
  dateStamp: string
  shortId: string
  slug: string
}

export interface ParsedSessionId {
  id: string
  dateStamp: string
  monthBucket: string
  shortId: string
}

export interface VaultPaths {
  readonly root: string
  vaultReadmeFile(): string
  sessionsRoot(): string
  hostSessionMapFile(): string
  sessionMonthDir(monthBucket: string): string
  sessionDir(ref: SessionPathRef): string
  sessionMetaFile(ref: SessionPathRef): string
  sessionPageFile(ref: SessionPathRef): string
  sessionChaptersFile(ref: SessionPathRef): string
  sessionTurnsFile(ref: SessionPathRef): string
  sessionScenesDir(ref: SessionPathRef): string
  sessionSceneFile(ref: SessionPathRef, scene: ScenePathRef): string
  projectsRoot(): string
  projectDir(projectSlug: string): string
  projectClimateFile(projectSlug: string): string
  projectNotesDir(projectSlug: string): string
  projectNoteFile(projectSlug: string, note: NamedArtifactRef): string
  globalRoot(): string
  horizonFile(): string
  horizonJournalFile(): string
  portraitFile(): string
  personaFile(): string
  claimsFile(): string
  memoriesRoot(): string
  memoryKindDir(kind: MemoryKind): string
  memoryFile(kind: MemoryKind, item: NamedArtifactRef): string
  graphRoot(): string
  memoryGraphFile(): string
  sessionGraphFile(): string
  sealedRoot(): string
  sealedFile(dateStamp: string, shortId: string): string
  sealAuditLogFile(): string
  evidenceRoot(): string
  evidenceArchiveFile(): string
  globalHistoryRoot(): string
  globalHistorySnapshotFile(
    target: GlobalHistoryTarget,
    reasonTag: string,
    timestamp?: Date,
    uniqueSuffix?: string,
  ): string
  importsRoot(): string
  isInsideVault(targetPath: string): boolean
  isSealedPath(targetPath: string): boolean
}

/** Check whether a filename or path segment hits a Windows reserved device name. */
export function isWindowsReservedName(segment: string): boolean {
  const trimmed = segment.trim()
  if (trimmed.length === 0) return false
  const stem = trimmed.split('.')[0] ?? trimmed
  return WINDOWS_RESERVED_NAMES.has(stem.toUpperCase())
}

/** Convert arbitrary user/model text into a cross-platform safe filename slug. */
export function toSafeSlug(input: string, options: SafeSlugOptions = {}): string {
  const maxLength = Math.max(4, options.maxLength ?? 48)
  const fallback = options.fallback ?? 'untitled'

  let text = input.normalize('NFKC')
  text = text.replace(ILLEGAL_FILENAME_CHARS_RE, ' ')
  // Normalize English/Chinese commas and whitespace/underscores to a single hyphen
  text = text.replace(/[,，\s_]+/g, '-').replace(/-+/g, '-')
  // Strip leading/trailing dots, spaces, and hyphens (Windows disallows trailing dot/space)
  text = text.replace(/^[.\-\s]+|[.\-\s]+$/g, '')

  if (options.lowercaseAscii === true) {
    text = text.replace(/[A-Z]/g, (ch) => ch.toLowerCase())
  }

  // Collapse any embedded path traversal dots like `..`, then re-collapse hyphens
  text = text.replace(/\.{2,}/g, '-').replace(/-+/g, '-')
  text = text.replace(/^[.\-\s]+|[.\-\s]+$/g, '')

  if (text.length === 0) {
    text = fallback
  }

  if (text.length > maxLength) {
    text = text.slice(0, maxLength).replace(/[.\-\s]+$/g, '')
  }

  if (text.length === 0) {
    text = fallback
  }

  if (isWindowsReservedName(text)) {
    const guarded = `n-${text}`
    text = guarded.length > maxLength ? guarded.slice(0, maxLength).replace(/[.\-\s]+$/g, '') : guarded
  }

  return text.length > 0 ? text : fallback
}

/** Normalize a project name into a case-safe, Windows-safe project folder slug. */
export function toSafeProjectSlug(projectName: string): string {
  return toSafeSlug(projectName, {
    maxLength: 48,
    fallback: 'default-project',
    lowercaseAscii: true,
  })
}

/** Format a local-timezone Date into YYYYMMDD (human-facing directory/filename date). */
export function formatDateStamp(date: Date = new Date()): string {
  const year = String(date.getFullYear()).padStart(4, '0')
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}${month}${day}`
}

/** Format a local-timezone Date into YYYYMMDD-HHmmss for human-readable history snapshots. */
export function formatLocalTimestampStamp(date: Date = new Date()): string {
  const datePart = formatDateStamp(date)
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  const ss = String(date.getSeconds()).padStart(2, '0')
  return `${datePart}-${hh}${mm}${ss}`
}

/** Format a local-timezone Date into YYYY-MM (human-facing monthly bucket). */
export function formatMonthBucket(date: Date = new Date()): string {
  const year = String(date.getFullYear()).padStart(4, '0')
  const month = String(date.getMonth() + 1).padStart(2, '0')
  return `${year}-${month}`
}

/** Derive YYYY-MM from a validated YYYYMMDD date stamp. */
export function monthBucketFromDateStamp(dateStamp: string): string {
  assertValidDateStamp(dateStamp)
  return `${dateStamp.slice(0, 4)}-${dateStamp.slice(4, 6)}`
}

/** Format a turn index into a sortable token such as `t001`, `t014`, `t1000`. */
export function formatTurnToken(turn: number): string {
  if (!Number.isInteger(turn) || turn < 0) {
    throw new RangeError(`Invalid turn number: ${String(turn)} (expected non-negative integer)`)
  }
  return `t${String(turn).padStart(3, '0')}`
}

/** Generate a lowercase hex short ID (default 6 hex chars, e.g. `72c65d`). */
export function generateShortId(hexChars = 6): string {
  if (!Number.isInteger(hexChars) || hexChars < 4 || hexChars > 16) {
    throw new RangeError(`Invalid shortId length: ${String(hexChars)} (expected 4..16)`)
  }
  const bytes = Math.ceil(hexChars / 2)
  return randomBytes(bytes).toString('hex').slice(0, hexChars)
}

/** Validate a shortId strictly so it can never inject path separators or reserved names. */
export function assertValidShortId(shortId: string): string {
  if (!SHORT_ID_RE.test(shortId) || isWindowsReservedName(shortId)) {
    throw new Error(`Invalid shortId "${shortId}": must match ${SHORT_ID_RE.source} and not be a Windows reserved name`)
  }
  return shortId
}

/** Validate a YYYYMMDD date stamp. */
export function assertValidDateStamp(dateStamp: string): string {
  if (!DATE_STAMP_RE.test(dateStamp)) {
    throw new Error(`Invalid dateStamp "${dateStamp}": expected YYYYMMDD`)
  }
  const month = Number(dateStamp.slice(4, 6))
  const day = Number(dateStamp.slice(6, 8))
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    throw new Error(`Invalid calendar dateStamp "${dateStamp}"`)
  }
  return dateStamp
}

/** Validate a YYYY-MM month bucket. */
export function assertValidMonthBucket(monthBucket: string): string {
  if (!MONTH_BUCKET_RE.test(monthBucket)) {
    throw new Error(`Invalid monthBucket "${monthBucket}": expected YYYY-MM`)
  }
  const month = Number(monthBucket.slice(5, 7))
  if (month < 1 || month > 12) {
    throw new Error(`Invalid calendar monthBucket "${monthBucket}"`)
  }
  return monthBucket
}

/** Validate a memory kind at runtime. */
export function assertValidMemoryKind(kind: string): MemoryKind {
  if (!(MEMORY_KINDS as readonly string[]).includes(kind)) {
    throw new Error(`Unknown memory kind "${kind}"`)
  }
  return kind as MemoryKind
}

/** Build a canonical session ID: `ns-<YYYYMMDD>-<shortId>`. */
export function createSessionId(dateStamp: string, shortId: string): string {
  assertValidDateStamp(dateStamp)
  assertValidShortId(shortId)
  return `ns-${dateStamp}-${shortId}`
}

/** Parse a canonical session ID (`ns-<YYYYMMDD>-<shortId>`) into its path reference. */
export function parseSessionId(sessionId: string): ParsedSessionId {
  const match = SESSION_ID_RE.exec(sessionId)
  if (match === null) {
    throw new Error(`Invalid sessionId "${sessionId}": expected ns-YYYYMMDD-shortId`)
  }
  const dateStamp = match[1]!
  const shortId = match[2]!
  assertValidDateStamp(dateStamp)
  assertValidShortId(shortId)
  return {
    id: sessionId,
    dateStamp,
    monthBucket: monthBucketFromDateStamp(dateStamp),
    shortId,
  }
}

/** Resolve a base directory to its `NarrativeVault/` root without double-nesting. */
export function resolveNarrativeVaultRoot(baseDir: string): string {
  const resolved = resolve(baseDir)
  return basename(resolved) === VAULT_DIR_NAME ? resolved : join(resolved, VAULT_DIR_NAME)
}

/** Create the single centralized path factory rooted at `vaultRoot`. */
export function createVaultPaths(vaultRoot: string): VaultPaths {
  const root = resolve(vaultRoot)

  const resolveSession = (ref: SessionPathRef): { dateStamp: string; shortId: string; monthBucket: string } => {
    const dateStamp = assertValidDateStamp(ref.dateStamp)
    const shortId = assertValidShortId(ref.shortId)
    const monthBucket = ref.monthBucket !== undefined
      ? assertValidMonthBucket(ref.monthBucket)
      : monthBucketFromDateStamp(dateStamp)
    return { dateStamp, shortId, monthBucket }
  }

  const vaultReadmeFile = (): string => join(root, 'README.md')
  const sessionsRoot = (): string => join(root, SESSIONS_DIR_NAME)
  const hostSessionMapFile = (): string => join(sessionsRoot(), 'host-session-map.json')
  const sessionMonthDir = (monthBucket: string): string =>
    join(sessionsRoot(), assertValidMonthBucket(monthBucket))

  const sessionDir = (ref: SessionPathRef): string => {
    const { dateStamp, shortId, monthBucket } = resolveSession(ref)
    return join(sessionMonthDir(monthBucket), createSessionId(dateStamp, shortId))
  }

  const sessionMetaFile = (ref: SessionPathRef): string => {
    const { shortId } = resolveSession(ref)
    return join(sessionDir(ref), `ns-${shortId}-meta.json`)
  }

  const sessionPageFile = (ref: SessionPathRef): string => {
    const { dateStamp, shortId } = resolveSession(ref)
    return join(sessionDir(ref), `ns-${dateStamp}-${shortId}-page.md`)
  }

  const sessionChaptersFile = (ref: SessionPathRef): string => {
    const { shortId } = resolveSession(ref)
    return join(sessionDir(ref), `ns-${shortId}-chapters.jsonl`)
  }

  const sessionTurnsFile = (ref: SessionPathRef): string => {
    const { shortId } = resolveSession(ref)
    return join(sessionDir(ref), `ns-${shortId}-turns.jsonl`)
  }

  const sessionScenesDir = (ref: SessionPathRef): string =>
    join(sessionDir(ref), SCENES_DIR_NAME)

  const sessionSceneFile = (ref: SessionPathRef, scene: ScenePathRef): string => {
    const sceneDate = assertValidDateStamp(scene.dateStamp)
    const turnToken = formatTurnToken(scene.turn)
    const sceneShortId = assertValidShortId(scene.shortId)
    const safeSlug = toSafeSlug(scene.slug, { fallback: 'scene' })
    return join(sessionScenesDir(ref), `scene-${sceneDate}-${turnToken}-${sceneShortId}-${safeSlug}.md`)
  }

  const projectsRoot = (): string => join(root, PROJECTS_DIR_NAME)

  const projectDir = (projectSlug: string): string => {
    const safe = toSafeProjectSlug(projectSlug)
    return join(projectsRoot(), safe)
  }

  const projectClimateFile = (projectSlug: string): string => {
    const safe = toSafeProjectSlug(projectSlug)
    return join(projectDir(safe), `narrative-climate-${safe}.md`)
  }

  const projectNotesDir = (projectSlug: string): string =>
    join(projectDir(projectSlug), PROJECT_NOTES_DIR_NAME)

  const projectNoteFile = (projectSlug: string, note: NamedArtifactRef): string => {
    const dateStamp = assertValidDateStamp(note.dateStamp)
    const shortId = assertValidShortId(note.shortId)
    const safeSlug = toSafeSlug(note.slug, { fallback: 'note' })
    return join(projectNotesDir(projectSlug), `pnote-${dateStamp}-${shortId}-${safeSlug}.md`)
  }

  const globalRoot = (): string => join(root, GLOBAL_DIR_NAME)
  const horizonFile = (): string => join(globalRoot(), 'narrative-horizon.md')
  const horizonJournalFile = (): string => join(globalRoot(), 'narrative-horizon-journal.jsonl')
  const portraitFile = (): string => join(globalRoot(), 'narrative-portrait.md')
  const personaFile = (): string => join(globalRoot(), 'narrative-persona.json')
  const claimsFile = (): string => join(globalRoot(), 'narrative-claims.json')

  const memoriesRoot = (): string => join(globalRoot(), MEMORIES_DIR_NAME)

  const memoryKindDir = (kind: MemoryKind): string =>
    join(memoriesRoot(), assertValidMemoryKind(kind))

  const memoryFile = (kind: MemoryKind, item: NamedArtifactRef): string => {
    const validKind = assertValidMemoryKind(kind)
    const dateStamp = assertValidDateStamp(item.dateStamp)
    const shortId = assertValidShortId(item.shortId)
    const safeSlug = toSafeSlug(item.slug, { fallback: validKind })
    return join(memoryKindDir(validKind), `${validKind}-${dateStamp}-${shortId}-${safeSlug}.md`)
  }

  const graphRoot = (): string => join(globalRoot(), GRAPH_DIR_NAME)
  const memoryGraphFile = (): string => join(graphRoot(), 'narrative-memory-graph.json')
  const sessionGraphFile = (): string => join(graphRoot(), 'narrative-session-graph.json')

  const sealedRoot = (): string => join(globalRoot(), SEALED_DIR_NAME)

  const sealedFile = (dateStamp: string, shortId: string): string => {
    const validDate = assertValidDateStamp(dateStamp)
    const validId = assertValidShortId(shortId)
    return join(sealedRoot(), `sealed-${validDate}-${validId}.json`)
  }

  const sealAuditLogFile = (): string => join(sealedRoot(), 'narrative-seal-audit.jsonl')

  const evidenceRoot = (): string => join(globalRoot(), EVIDENCE_DIR_NAME)
  const evidenceArchiveFile = (): string => join(evidenceRoot(), 'narrative-evidence-archive.jsonl')

  const globalHistoryRoot = (): string => join(globalRoot(), HISTORY_DIR_NAME)
  const globalHistorySnapshotFile = (
    target: GlobalHistoryTarget,
    reasonTag: string,
    timestamp: Date = new Date(),
    uniqueSuffix?: string,
  ): string => {
    const safeTag = toSafeSlug(reasonTag, {
      maxLength: 24,
      fallback: 'rewritebak',
      lowercaseAscii: true,
    })
    const stamp = formatLocalTimestampStamp(timestamp)
    const suffix =
      uniqueSuffix !== undefined && uniqueSuffix.trim().length > 0
        ? `-${toSafeSlug(uniqueSuffix, { maxLength: 8, fallback: 'dup', lowercaseAscii: true })}`
        : ''
    return join(globalHistoryRoot(), `${target}-${safeTag}-${stamp}${suffix}.md`)
  }

  const importsRoot = (): string => join(root, IMPORTS_DIR_NAME)

  const isInsideVault = (targetPath: string): boolean => {
    const rel = relative(root, resolve(targetPath))
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
  }

  const isSealedPath = (targetPath: string): boolean => {
    const sealedBase = sealedRoot()
    const resolvedTarget = resolve(targetPath)
    const rel = relative(sealedBase, resolvedTarget)
    if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) {
      return true
    }
    const normalized = targetPath.replace(/\\/g, '/')
    return /(?:^|\/)Sealed(?:\/|$)/i.test(normalized) || /(?:^|\/)sealed-\d{8}-[a-z0-9-]+\.json$/i.test(normalized)
  }

  return {
    root,
    vaultReadmeFile,
    sessionsRoot,
    hostSessionMapFile,
    sessionMonthDir,
    sessionDir,
    sessionMetaFile,
    sessionPageFile,
    sessionChaptersFile,
    sessionTurnsFile,
    sessionScenesDir,
    sessionSceneFile,
    projectsRoot,
    projectDir,
    projectClimateFile,
    projectNotesDir,
    projectNoteFile,
    globalRoot,
    horizonFile,
    horizonJournalFile,
    portraitFile,
    personaFile,
    claimsFile,
    memoriesRoot,
    memoryKindDir,
    memoryFile,
    graphRoot,
    memoryGraphFile,
    sessionGraphFile,
    sealedRoot,
    sealedFile,
    sealAuditLogFile,
    evidenceRoot,
    evidenceArchiveFile,
    globalHistoryRoot,
    globalHistorySnapshotFile,
    importsRoot,
    isInsideVault,
    isSealedPath,
  }
}
