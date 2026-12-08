import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  assertValidDateStamp,
  assertValidShortId,
  createSessionId,
  createVaultPaths,
  formatDateStamp,
  formatMonthBucket,
  formatTurnToken,
  isWindowsReservedName,
  MEMORY_KINDS,
  parseSessionId,
  resolveNarrativeVaultRoot,
  toSafeProjectSlug,
  toSafeSlug,
} from '../src/paths.js'

describe('paths.ts — vault path factory & safe slugs', () => {
  const vaultRoot = resolve('tmp-test-root', 'NarrativeVault')
  const paths = createVaultPaths(vaultRoot)

  it('generates exact Chapter 7.1 canonical paths for sessions, projects, and globals', () => {
    const ref = { dateStamp: '20261207', shortId: '72c65d' }

    expect(paths.hostSessionMapFile()).toBe(
      join(vaultRoot, 'Sessions', 'host-session-map.json'),
    )
    expect(paths.sessionDir(ref)).toBe(
      join(vaultRoot, 'Sessions', '2026-12', 'ns-20261207-72c65d'),
    )
    expect(paths.sessionMetaFile(ref)).toBe(
      join(vaultRoot, 'Sessions', '2026-12', 'ns-20261207-72c65d', 'ns-72c65d-meta.json'),
    )
    expect(paths.sessionPageFile(ref)).toBe(
      join(vaultRoot, 'Sessions', '2026-12', 'ns-20261207-72c65d', 'ns-20261207-72c65d-page.md'),
    )
    expect(paths.sessionChaptersFile(ref)).toBe(
      join(vaultRoot, 'Sessions', '2026-12', 'ns-20261207-72c65d', 'ns-72c65d-chapters.jsonl'),
    )
    expect(paths.sessionTurnsFile(ref)).toBe(
      join(vaultRoot, 'Sessions', '2026-12', 'ns-20261207-72c65d', 'ns-72c65d-turns.jsonl'),
    )
    expect(
      paths.sessionSceneFile(ref, {
        dateStamp: '20261207',
        turn: 14,
        shortId: 'a1b2',
        slug: '四区语态',
      }),
    ).toBe(
      join(
        vaultRoot,
        'Sessions',
        '2026-12',
        'ns-20261207-72c65d',
        'scenes',
        'scene-20261207-t014-a1b2-四区语态.md',
      ),
    )

    expect(paths.projectClimateFile('dsh-narrative-memory')).toBe(
      join(
        vaultRoot,
        'Projects',
        'dsh-narrative-memory',
        'narrative-climate-dsh-narrative-memory.md',
      ),
    )
    expect(
      paths.projectNoteFile('dsh-narrative-memory', {
        dateStamp: '20261207',
        shortId: 'e5f6',
        slug: 'lib构建产物',
      }),
    ).toBe(
      join(
        vaultRoot,
        'Projects',
        'dsh-narrative-memory',
        'notes',
        'pnote-20261207-e5f6-lib构建产物.md',
      ),
    )

    expect(paths.horizonFile()).toBe(join(vaultRoot, 'Global', 'narrative-horizon.md'))
    expect(paths.horizonJournalFile()).toBe(
      join(vaultRoot, 'Global', 'narrative-horizon-journal.jsonl'),
    )
    expect(paths.portraitFile()).toBe(join(vaultRoot, 'Global', 'narrative-portrait.md'))
    expect(paths.personaFile()).toBe(join(vaultRoot, 'Global', 'narrative-persona.json'))
    expect(paths.claimsFile()).toBe(join(vaultRoot, 'Global', 'narrative-claims.json'))
    expect(paths.memoryGraphFile()).toBe(
      join(vaultRoot, 'Global', 'Graph', 'narrative-memory-graph.json'),
    )
    expect(paths.sessionGraphFile()).toBe(
      join(vaultRoot, 'Global', 'Graph', 'narrative-session-graph.json'),
    )
    expect(paths.sealedFile('20261207', '3c4d')).toBe(
      join(vaultRoot, 'Global', 'Sealed', 'sealed-20261207-3c4d.json'),
    )
    expect(paths.sealAuditLogFile()).toBe(
      join(vaultRoot, 'Global', 'Sealed', 'narrative-seal-audit.jsonl'),
    )
    expect(paths.evidenceArchiveFile()).toBe(
      join(vaultRoot, 'Global', 'Evidence', 'narrative-evidence-archive.jsonl'),
    )
    expect(paths.importsRoot()).toBe(join(vaultRoot, 'Imports'))

    for (const kind of MEMORY_KINDS) {
      expect(
        paths.memoryFile(kind, { dateStamp: '20261207', shortId: 'c3d4', slug: 'sample' }),
      ).toBe(join(vaultRoot, 'Global', 'Memories', kind, `${kind}-20261207-c3d4-sample.md`))
    }
  })

  it('neutralizes Windows reserved device names and strips illegal characters', () => {
    const reserved = ['CON', 'prn', 'Aux', 'NUL.txt', 'COM1', 'com9.md', 'LPT1', 'lpt9']
    for (const name of reserved) {
      expect(isWindowsReservedName(name)).toBe(true)
      const slug = toSafeSlug(name)
      expect(isWindowsReservedName(slug)).toBe(false)
      expect(slug.startsWith('n-')).toBe(true)
    }

    expect(toSafeSlug('a<b>c:d"e/f\\g|h?i*j#k^l[m]n...   ')).toBe('a-b-c-d-e-f-g-h-i-j-k-l-m-n')
    expect(toSafeSlug('作者不可外包,书记员可以，还有这一句')).toBe('作者不可外包-书记员可以-还有这一句')
    expect(toSafeSlug('../../../etc/passwd')).toBe('etc-passwd')
    expect(toSafeSlug('   ...///   ')).toBe('untitled')
    expect(toSafeProjectSlug('My_Project: CON/Aux')).toBe('my-project-con-aux')
    expect(toSafeProjectSlug('CON')).toBe('n-con')
    expect(toSafeSlug('四区语态与KV缓存')).toBe('四区语态与KV缓存')
  })

  it('validates IDs, dates, turn tokens, and vault/sealed boundaries', () => {
    expect(formatTurnToken(0)).toBe('t000')
    expect(formatTurnToken(14)).toBe('t014')
    expect(formatTurnToken(1024)).toBe('t1024')
    expect(() => formatTurnToken(-1)).toThrow(RangeError)

    const localMidnight = new Date(2026, 11, 8, 0, 15, 0)
    expect(formatDateStamp(localMidnight)).toBe('20261208')
    expect(formatMonthBucket(localMidnight)).toBe('2026-12')

    const sid = createSessionId('20261207', '72c65d')
    expect(sid).toBe('ns-20261207-72c65d')
    expect(parseSessionId(sid)).toEqual({
      id: 'ns-20261207-72c65d',
      dateStamp: '20261207',
      monthBucket: '2026-12',
      shortId: '72c65d',
    })

    expect(() => assertValidShortId('../evil')).toThrow()
    expect(() => assertValidShortId('con')).toThrow()
    expect(() => assertValidDateStamp('20261399')).toThrow()

    expect(resolveNarrativeVaultRoot(vaultRoot)).toBe(vaultRoot)
    expect(resolveNarrativeVaultRoot(resolve('tmp-test-root'))).toBe(vaultRoot)

    expect(paths.isInsideVault(paths.horizonFile())).toBe(true)
    expect(paths.isInsideVault(resolve(vaultRoot, '..', 'outside.txt'))).toBe(false)
    expect(paths.isSealedPath(paths.sealedFile('20261207', '3c4d'))).toBe(true)
    expect(paths.isSealedPath(paths.sealAuditLogFile())).toBe(true)
    expect(paths.isSealedPath('Global/Sealed/anything.json')).toBe(true)
    expect(paths.isSealedPath(paths.horizonFile())).toBe(false)
  })
})
