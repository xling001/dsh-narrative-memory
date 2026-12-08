/**
 * Atomic file write utility (temp file in same directory + rename).
 * Used for all non-`wx`, non-append overwrites across session-store and
 * global-store to prevent torn writes on crash or power loss.
 */

import { randomBytes } from 'node:crypto'
import { mkdir, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

const WINDOWS_RENAME_RETRY_DELAYS_MS = [20, 50, 100] as const

async function renameWithRetry(tmpPath: string, filePath: string): Promise<void> {
  let attempt = 0
  for (;;) {
    try {
      await rename(tmpPath, filePath)
      return
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if ((code === 'EPERM' || code === 'EBUSY') && attempt < WINDOWS_RENAME_RETRY_DELAYS_MS.length) {
        const delayMs = WINDOWS_RENAME_RETRY_DELAYS_MS[attempt]!
        attempt += 1
        await new Promise((resolve) => setTimeout(resolve, delayMs))
        continue
      }
      throw error
    }
  }
}

/**
 * Atomically overwrite `filePath` with UTF-8 `content` via sibling temp file + rename.
 * Includes short backoff retries for transient Windows NTFS EPERM/EBUSY locks.
 */
export async function writeFileAtomic(filePath: string, content: string): Promise<void> {
  const dir = dirname(filePath)
  await mkdir(dir, { recursive: true })
  const suffix = `${String(process.pid)}-${randomBytes(4).toString('hex')}`
  const tmpPath = `${filePath}.${suffix}.tmp`
  try {
    await writeFile(tmpPath, content, 'utf8')
    await renameWithRetry(tmpPath, filePath)
  } catch (error) {
    try {
      await unlink(tmpPath)
    } catch {
      // Best-effort cleanup of temp file
    }
    throw error
  }
}

/** Atomically write pretty-printed JSON with trailing newline. */
export async function writeJsonAtomic(filePath: string, data: unknown): Promise<void> {
  await writeFileAtomic(filePath, `${JSON.stringify(data, null, 2)}\n`)
}
