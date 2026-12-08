#!/usr/bin/env node
/**
 * Static repository hygiene & platform red-line guard:
 *  1. Forbids Tab characters (`\t`) in code, tests, scripts, and JSON files.
 *  2. Requires every checked text file to end with a trailing newline (`\n`).
 *  3. Forbids static `@deepseek-ai/*` imports or `require('@deepseek-ai/...')`
 *     anywhere in `src/`, `tests/`, or `scripts/`.
 */

import { readdir, readFile } from 'node:fs/promises'
import { extname, join, relative, resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')
const IGNORED_DIRS = new Set(['node_modules', 'dist', '.git', 'coverage'])
const TEXT_EXTENSIONS = new Set(['.ts', '.mts', '.js', '.mjs', '.json', '.md'])
const CODE_EXTENSIONS = new Set(['.ts', '.mts', '.js', '.mjs'])

// Match static ES imports/exports and CommonJS require of `@deepseek-ai/*`.
// Dynamic `import(variable)` with a non-static specifier is intentionally NOT matched.
const STATIC_DSH_IMPORT_PATTERNS = [
  /^\s*import\s+(?:type\s+)?[\s\S]*?\s+from\s+['"]@deepseek-ai\/[^'"]+['"]/gm,
  /^\s*import\s+['"]@deepseek-ai\/[^'"]+['"]/gm,
  /^\s*export\s+(?:type\s+)?[\s\S]*?\s+from\s+['"]@deepseek-ai\/[^'"]+['"]/gm,
  /\brequire\s*\(\s*['"]@deepseek-ai\/[^'"]+['"]\s*\)/g,
]

async function walk(dir, results = []) {
  const entries = await readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    if (IGNORED_DIRS.has(entry.name)) continue
    const fullPath = join(dir, entry.name)
    if (entry.isDirectory()) {
      await walk(fullPath, results)
    } else if (entry.isFile()) {
      const ext = extname(entry.name).toLowerCase()
      if (TEXT_EXTENSIONS.has(ext)) {
        results.push(fullPath)
      }
    }
  }
  return results
}

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/\/\/[^\n]*/g, '')
}

async function main() {
  const files = await walk(ROOT)
  const errors = []

  for (const file of files) {
    const rel = relative(ROOT, file).replace(/\\/g, '/')
    const ext = extname(file).toLowerCase()
    const content = await readFile(file, 'utf8')

    // 1. Trailing newline check (non-empty files must end with \n)
    if (content.length > 0 && !content.endsWith('\n')) {
      errors.push(`${rel}: missing trailing newline at EOF`)
    }

    // 2. No Tab characters in checked repository files
    if (content.includes('\t')) {
      const lineIdx = content.split('\n').findIndex((line) => line.includes('\t'))
      errors.push(`${rel}:${String(lineIdx + 1)}: contains Tab character (use 2 spaces)`)
    }

    // 3. Zero static `@deepseek-ai/*` imports in source/tests/scripts (excluding self regex literals)
    if (CODE_EXTENSIONS.has(ext) && rel !== 'scripts/lint-guard.mjs') {
      const cleaned = stripComments(content)
      for (const pattern of STATIC_DSH_IMPORT_PATTERNS) {
        pattern.lastIndex = 0
        if (pattern.test(cleaned)) {
          errors.push(`${rel}: forbidden static import of @deepseek-ai/* (use ctx.get(...) or guarded dynamic probing)`)
          break
        }
      }
    }
  }

  if (errors.length > 0) {
    console.error('Lint guard failed with %d violation(s):', errors.length)
    for (const err of errors) {
      console.error('  - %s', err)
    }
    process.exitCode = 1
    return
  }

  console.log('Lint guard passed (%d files checked: no tabs, EOF newlines ok, zero static @deepseek-ai/* imports).', files.length)
}

await main()
