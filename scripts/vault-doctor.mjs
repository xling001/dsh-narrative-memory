#!/usr/bin/env node
/**
 * Strictly READ-ONLY health check CLI for a v2 NarrativeVault (Phase 2.8 P2).
 *
 * Inspects:
 *  1. Half-baked crash leftovers: sessions referenced in `Global/narrative-claims.json`
 *     whose `meta.promotedThroughTurn === 0`.
 *  2. `meta.turnCount` vs actual line count in `*-turns.jsonl`.
 *  3. Sessions with `projectSlug === 'unknown'` or `'default-project'`.
 *  4. Empty working pages (`*-page.md` all 3 anchors empty) on sessions with > 4 turns,
 *     plus non-empty working pages whose `pageUpdatedAtTurn === 0`.
 *  5. Dual-anchor status of `Global/narrative-horizon.md`.
 *
 * Usage:
 *   node scripts/vault-doctor.mjs "<your-vault-path>"
 */

import { readFile } from 'node:fs/promises'
import { ClaimsStore, GlobalStore } from '../dist/global-store/index.js'
import { createVaultPaths, resolveNarrativeVaultRoot } from '../dist/paths.js'
import { SessionStore } from '../dist/session-store/index.js'

const targetArg = process.argv[2]
if (!targetArg) {
  console.error('Usage: node scripts/vault-doctor.mjs <v2VaultPath>')
  process.exit(1)
}

const vaultRoot = resolveNarrativeVaultRoot(targetArg)
const paths = createVaultPaths(vaultRoot)
const sessionStore = new SessionStore(paths)
const globalStore = new GlobalStore(paths)
const claimsStore = new ClaimsStore(paths)

const [sessions, allClaims, horizon] = await Promise.all([
  sessionStore.listSessions(),
  claimsStore.listClaims({ includeSuperseded: true, includeCold: true }),
  globalStore.readHorizon(),
])

const claimsBySession = new Map()
for (const c of allClaims) {
  claimsBySession.set(c.originSessionId, (claimsBySession.get(c.originSessionId) ?? 0) + 1)
}

const findings = {
  halfBakedClaims: [],
  turnCountDrift: [],
  unresolvedProjects: [],
  emptyPagesOver4Turns: [],
  untrackedNonEmptyPages: [],
}

for (const meta of sessions) {
  const ref = { dateStamp: meta.dateStamp, shortId: meta.shortId, monthBucket: meta.monthBucket }
  let rawTurnLines = 0
  try {
    const rawTurns = await readFile(paths.sessionTurnsFile(ref), 'utf8')
    rawTurnLines = rawTurns
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0).length
  } catch (error) {
    if (error && error.code !== 'ENOENT') throw error
  }

  const claimCount = claimsBySession.get(meta.id) ?? 0
  if (claimCount > 0 && meta.promotedThroughTurn === 0) {
    findings.halfBakedClaims.push({
      id: meta.id,
      title: meta.title,
      claimCount,
      promotedThroughTurn: meta.promotedThroughTurn,
    })
  }

  if (meta.turnCount !== rawTurnLines) {
    findings.turnCountDrift.push({
      id: meta.id,
      title: meta.title,
      metaTurnCount: meta.turnCount,
      actualLines: rawTurnLines,
    })
  }

  if (meta.projectSlug === 'unknown' || meta.projectSlug === 'default-project') {
    findings.unresolvedProjects.push({
      id: meta.id,
      title: meta.title,
      projectSlug: meta.projectSlug,
    })
  }

  const page = await sessionStore.readPage(meta.id).catch(() => null)
  const isEmptyPage =
    page === null ||
    (page.sections.now.trim().length === 0 &&
      page.sections.facts.trim().length === 0 &&
      page.sections.open.trim().length === 0)

  if (isEmptyPage && rawTurnLines > 4) {
    findings.emptyPagesOver4Turns.push({
      id: meta.id,
      title: meta.title,
      actualLines: rawTurnLines,
    })
  } else if (!isEmptyPage && meta.pageUpdatedAtTurn === 0) {
    findings.untrackedNonEmptyPages.push({
      id: meta.id,
      title: meta.title,
      actualLines: rawTurnLines,
    })
  }
}

console.log('=== NarrativeVault Doctor (READ-ONLY) ===')
console.log('Vault root : %s', vaultRoot)
console.log('Sessions   : %d', sessions.length)
console.log('Claims     : %d', allClaims.length)
console.log(
  'Horizon    : %s',
  horizon === null
    ? 'missing'
    : `v${String(horizon.version)} (${horizon.hasDualAnchors ? 'dual-anchor' : 'legacy-single-block'}, lastEditedBy=${horizon.lastEditedBy})`,
)
console.log('')

const printSection = (label, items, format) => {
  const status = items.length === 0 ? 'OK (0)' : `WARN (${String(items.length)})`
  console.log('[%s] %s', status, label)
  for (const item of items) {
    console.log('  - %s', format(item))
  }
}

printSection(
  '崩溃半成品（有 claims 但 promotedThroughTurn === 0）',
  findings.halfBakedClaims,
  (x) => `${x.id}「${x.title}」claims=${String(x.claimCount)}, promotedThroughTurn=${String(x.promotedThroughTurn)}`,
)
printSection(
  'turnCount 与 turns.jsonl 行数不符',
  findings.turnCountDrift,
  (x) => `${x.id}「${x.title}」meta.turnCount=${String(x.metaTurnCount)} vs lines=${String(x.actualLines)}`,
)
printSection(
  '未解析/伪默认 projectSlug（unknown / default-project）',
  findings.unresolvedProjects,
  (x) => `${x.id}「${x.title}」projectSlug=${x.projectSlug}`,
)
printSection(
  '超过 4 轮但工作页仍为空壳',
  findings.emptyPagesOver4Turns,
  (x) => `${x.id}「${x.title}」turns=${String(x.actualLines)}`,
)
printSection(
  '已有工作页内容但 pageUpdatedAtTurn === 0（建议重启触发自愈）',
  findings.untrackedNonEmptyPages,
  (x) => `${x.id}「${x.title}」turns=${String(x.actualLines)}`,
)

const totalIssues =
  findings.halfBakedClaims.length +
  findings.turnCountDrift.length +
  findings.unresolvedProjects.length +
  findings.emptyPagesOver4Turns.length +
  findings.untrackedNonEmptyPages.length

console.log('')
console.log('Summary: %d issue(s) found (read-only scan; zero files modified).', totalIssues)
