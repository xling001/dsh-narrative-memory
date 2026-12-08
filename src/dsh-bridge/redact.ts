/**
 * High-risk secret redaction before persisting live chat turns, scenes, or
 * session page content to disk (M7 security invariant).
 */

export interface RedactionResult {
  readonly text: string
  readonly redactedCount: number
}

const REDACTION_PATTERNS: readonly { readonly pattern: RegExp; readonly replacement: string }[] = [
  // PEM private keys
  {
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replacement: '[REDACTED_PRIVATE_KEY]',
  },
  // OpenAI / DeepSeek / Anthropic style API keys
  {
    pattern: /\bsk-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{16,}\b/g,
    replacement: '[REDACTED_API_KEY]',
  },
  // GitHub PATs
  {
    pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g,
    replacement: '[REDACTED_GH_TOKEN]',
  },
  // AWS Access Key IDs
  {
    pattern: /\bAKIA[0-9A-Z]{16}\b/g,
    replacement: '[REDACTED_AWS_KEY]',
  },
  // JWT tokens
  {
    pattern: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
    replacement: '[REDACTED_JWT]',
  },
  // Bearer tokens
  {
    pattern: /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}\b/gi,
    replacement: '$1[REDACTED_TOKEN]',
  },
  // Inline key=value secret assignments
  {
    pattern: /\b((?:api[_-]?key|password|passwd|secret|access[_-]?token|refresh[_-]?token)\s*[:=]\s*['"]?)[^\s'",;]{8,}(['"]?)/gi,
    replacement: '$1[REDACTED]$2',
  },
]

/** Redact high-risk credentials and return both sanitized text and count of redactions. */
export function redactSecretsDetailed(input: string): RedactionResult {
  let text = input
  let redactedCount = 0

  for (const { pattern, replacement } of REDACTION_PATTERNS) {
    pattern.lastIndex = 0
    text = text.replace(pattern, (...args: unknown[]) => {
      redactedCount += 1
      if (replacement.includes('$1')) {
        const g1 = typeof args[1] === 'string' ? args[1] : ''
        const g2 = typeof args[2] === 'string' ? args[2] : ''
        return replacement.replace('$1', g1).replace('$2', g2)
      }
      return replacement
    })
  }

  return { text, redactedCount }
}

/** Convenience helper returning only the redacted text. */
export function redactSecrets(input: string): string {
  return redactSecretsDetailed(input).text
}
