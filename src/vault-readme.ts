/**
 * Generates a concise human-readable `NarrativeVault/README.md` (<= 35 lines)
 * on first vault initialization. Uses OS-level `wx` exclusive write so an
 * existing (or user-edited) README.md is NEVER overwritten (Phase 2.5/2.6).
 */

import { mkdir, writeFile } from 'node:fs/promises'
import type { VaultPaths } from './paths.js'

export const VAULT_README_CONTENT = `# NarrativeVault — 叙事记忆库说明

本目录由 \`dsh-narrative-memory\`（v2）维护，全为纯文本 Markdown / JSON，随时可读可备份。

## 可以手改的文件
- \`Global/narrative-horizon.md\`（此刻视界：\`<!-- narrative:horizon-standing -->\` 常驻底盘仅人类可改，\`<!-- narrative:horizon-season -->\` 本季主线可由模型更新）、\`Global/narrative-portrait.md\`（画像，首次触发后自动生成）、\`Projects/*/narrative-climate-*.md\`（项目气候，首次触发后自动生成）：可直接手改，改动自动记入审计日志。
- \`Global/narrative-persona.json\`（全局叙事风格 / 全局叙事设置，首次生成后可按需微调，与 DSH 预设自身人格相互独立）。
- \`Sessions/*/*-page.md\`（本场工作页）：可改中文标题与内容，请保留英文注释锚点（\`<!-- narrative:now/facts/open -->\`）。

## 请勿手改（只增不改 / 系统账本）
- \`Sessions/*/scenes/\`：不可再生第一现场（首次捕获后生成），仅允许追加；唯一例外是封存移入 \`Sealed/\` 留空白墓碑。
- \`Sessions/host-session-map.json\`：宿主会话映射表；\`Global/narrative-claims.json\`（首次提炼后自动生成）与 \`Global/Evidence/\`（30 天清理引用保底时自动生成）：系统账本，请勿随意改结构。

## 静默封存（\`Global/Sealed/\`，首次封存后自动生成）
- 封存原文物理锁入 \`Global/Sealed/\`，从此 0 字节进入检索、回源与系统提示词。
- 诚实边界：封存只保证**不再**进入后续检索与提示词，不能抹除历史上已发出的外部 API 请求。

## 备份建议
- 整个 \`NarrativeVault/\` 目录可直接整体复制或纳入私有 Git 备份。
`

/**
 * Create `NarrativeVault/README.md` if it does not yet exist.
 * Returns `true` if newly created, `false` if already present (never overwrites).
 */
export async function ensureVaultReadme(paths: VaultPaths): Promise<boolean> {
  await mkdir(paths.root, { recursive: true })
  try {
    await writeFile(paths.vaultReadmeFile(), VAULT_README_CONTENT, {
      encoding: 'utf8',
      flag: 'wx',
    })
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      return false
    }
    throw error
  }
}
