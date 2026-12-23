import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { RemoteSkillCatalog } from '@coder/protocol/remote'

/** Read Claude's project and private user skill metadata without touching Codex skills.
 * @param cwd Verified project directory.
 * @param cliDirectory Private Claude CLI configuration directory.
 */
export function claudeSkills(
  cwd: string,
  cliDirectory: string,
): RemoteSkillCatalog {
  const catalog: RemoteSkillCatalog = { skills: [], errors: [] }
  const names = new Set<string>()

  for (const root of [
    join(cwd, '.claude', 'skills'),
    join(cliDirectory, 'skills'),
  ]) {
    if (!existsSync(root)) {
      continue
    }

    try {
      for (const directory of readdirSync(root, { withFileTypes: true })) {
        if (!directory.isDirectory()) {
          continue
        }

        const path = join(root, directory.name, 'SKILL.md')

        if (!existsSync(path) || statSync(path).size > 1024 * 1024) {
          continue
        }

        const content = readFileSync(path, 'utf8')
        const frontmatter =
          new RegExp('^---\\r?\\n([\\s\\S]*?)\\r?\\n---').exec(content)?.[1] ||
          ''
        const name =
          new RegExp('^name:\\s*(.+)$', 'm')
            .exec(frontmatter)?.[1]
            ?.trim()
            .replace(new RegExp('^[\'"]|[\'"]$', 'g'), '') || directory.name
        const description =
          new RegExp('^description:\\s*(.+)$', 'm')
            .exec(frontmatter)?.[1]
            ?.trim()
            .replace(new RegExp('^[\'"]|[\'"]$', 'g'), '') || ''

        if (names.has(name)) {
          continue
        }

        names.add(name)

        catalog.skills.push({
          name,
          displayName: name,
          description,
          path,
          enabled: true,
        })
      }
    } catch (cause) {
      catalog.errors.push(
        'Claude 技能读取失败：' +
          (cause instanceof Error ? cause.message : String(cause)),
      )
    }
  }

  return catalog
}
