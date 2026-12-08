/**
 * Immutable English HTML-comment anchors for partial overwrite of session
 * pages (`*-page.md`) and project climate files (`narrative-climate-*.md`).
 *
 * Visible Chinese headings live OUTSIDE the anchor blocks so human edits to
 * headings never break partial section overwrites (Architecture Chapter 7.2).
 */

import { AnchorNotFoundError } from './types.js'
import type { ClimateSectionKey, PageSectionKey } from './types.js'

export const PAGE_ANCHORS: Readonly<Record<PageSectionKey, string>> = {
  now: 'narrative:now',
  facts: 'narrative:facts',
  open: 'narrative:open',
}

export const PAGE_DEFAULT_HEADINGS: Readonly<Record<PageSectionKey, string>> = {
  now: '## 此刻在场',
  facts: '## 本场事实与更正',
  open: '## 本场未完',
}

export const CLIMATE_ANCHORS: Readonly<Record<ClimateSectionKey, string>> = {
  pitfalls: 'narrative:climate-pitfalls',
  rhythm: 'narrative:climate-rhythm',
  tone: 'narrative:climate-tone',
}

export const CLIMATE_DEFAULT_HEADINGS: Readonly<Record<ClimateSectionKey, string>> = {
  pitfalls: '## 这里的坑',
  rhythm: '## 她的节奏',
  tone: '## 我的语气',
}

export type HorizonSectionKey = 'standing' | 'season'

export const HORIZON_ANCHORS: Readonly<Record<HorizonSectionKey, string>> = {
  standing: 'narrative:horizon-standing',
  season: 'narrative:horizon-season',
}

export const HORIZON_DEFAULT_HEADINGS: Readonly<Record<HorizonSectionKey, string>> = {
  standing: '## 常驻底盘',
  season: '## 本季主线',
}

/** Build climate headings with a parameterized user reference label (P1-6). */
export function buildClimateHeadings(userReferenceLabel = '她'): Readonly<Record<ClimateSectionKey, string>> {
  const label = userReferenceLabel.trim() || '她'
  return {
    pitfalls: '## 这里的坑',
    rhythm: `## ${label}的节奏`,
    tone: '## 我的语气',
  }
}

function openingTag(anchorName: string): string {
  return `<!-- ${anchorName} -->`
}

function closingTag(anchorName: string): string {
  return `<!-- /${anchorName} -->`
}

/** Format a single anchored section with visible heading outside the anchor tags. */
export function formatAnchoredSection(heading: string, anchorName: string, content: string): string {
  const trimmed = content.trim()
  const open = openingTag(anchorName)
  const close = closingTag(anchorName)
  return trimmed.length === 0
    ? `${heading}\n${open}\n${close}`
    : `${heading}\n${open}\n${trimmed}\n${close}`
}

interface AnchorSpan {
  openStart: number
  openEnd: number
  contentStart: number
  contentEnd: number
  closeEnd: number
  hasExplicitClose: boolean
}

function locateAnchorSpan(markdown: string, anchorName: string): AnchorSpan | null {
  const open = openingTag(anchorName)
  const close = closingTag(anchorName)
  const openStart = markdown.indexOf(open)
  if (openStart === -1) return null

  const openEnd = openStart + open.length
  const closeStart = markdown.indexOf(close, openEnd)
  if (closeStart !== -1) {
    return {
      openStart,
      openEnd,
      contentStart: openEnd,
      contentEnd: closeStart,
      closeEnd: closeStart + close.length,
      hasExplicitClose: true,
    }
  }

  // Graceful recovery if a human removed the closing marker:
  // stop before the next heading (`\n## `) or next `<!-- narrative:` comment or EOF.
  const remainder = markdown.slice(openEnd)
  const nextBoundary = /\n(?:##\s|<!--\s*narrative:)/.exec(remainder)
  const contentEnd = nextBoundary === null ? markdown.length : openEnd + nextBoundary.index
  return {
    openStart,
    openEnd,
    contentStart: openEnd,
    contentEnd,
    closeEnd: contentEnd,
    hasExplicitClose: false,
  }
}

/** Read the trimmed content inside an immutable English comment anchor. */
export function readAnchorSection(markdown: string, anchorName: string): string | null {
  const span = locateAnchorSpan(markdown, anchorName)
  if (span === null) return null
  return markdown.slice(span.contentStart, span.contentEnd).trim()
}

/**
 * Partially overwrite ONLY the content inside `<!-- anchorName --> ... <!-- /anchorName -->`.
 * Leaves everything outside (including human-edited Chinese headings) untouched.
 */
export function replaceAnchorSection(
  markdown: string,
  anchorName: string,
  nextContent: string,
  filePath?: string,
): string {
  const span = locateAnchorSpan(markdown, anchorName)
  if (span === null) {
    throw new AnchorNotFoundError(anchorName, filePath)
  }

  const trimmed = nextContent.trim()
  const replacement =
    trimmed.length === 0
      ? `${openingTag(anchorName)}\n${closingTag(anchorName)}`
      : `${openingTag(anchorName)}\n${trimmed}\n${closingTag(anchorName)}`

  const before = markdown.slice(0, span.openStart)
  const after = markdown.slice(span.closeEnd)
  return `${before}${replacement}${after}`
}
