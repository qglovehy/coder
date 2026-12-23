import { isAbsolute } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { RemoteSkill, RemoteSkillCatalog } from '@coder/protocol/remote'

/** 合并原生命令和 Codex 文件技能，保留接入自己的命令及名称冲突行为。
 * @param own 当前接入提供的目录。
 * @param codex 当前项目的 Codex 目录。
 */
export function mergeSkillCatalogs(
  own: RemoteSkillCatalog,
  codex: RemoteSkillCatalog,
) {
  const paths = new Set(
    own.skills.filter(({ path }) => path).map(({ path }) => skillPathKey(path)),
  )

  return {
    skills: [
      ...own.skills,
      ...codex.skills.filter(({ path }) => !paths.has(skillPathKey(path))),
    ],
    errors: [...new Set([...own.errors, ...codex.errors])],
  }
}

/** 规整不同 CLI 返回的路径分隔符。
 * @param path 技能的本机文件路径。
 */
function skillPathKey(path: string) {
  const normalized = path.replace(new RegExp('\\\\', 'g'), '/')

  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

/** 为当前任务提供可按需加载的技能元数据，原文和资源由 CLI 在使用时读取。
 * @param skills 当前项目的 Codex 技能列表。
 * @param text 当前用户输入，用于优先保留显式引用的技能。
 */
export function sharedSkillContext(skills: RemoteSkill[], text: string) {
  const available = skills
    .filter(
      ({ enabled, path }) =>
        enabled &&
        isAbsolute(path) &&
        new RegExp('[/\\\\]SKILL\\.md$', 'i').test(path),
    )
    .sort(
      (a, b) => Number(text.includes(b.name)) - Number(text.includes(a.name)),
    )
  const records: string[] = []
  let length = 0

  for (const { name, description, path } of available) {
    const record = JSON.stringify({
      name,
      description: description.slice(0, 240),
      path,
    })

    if (length + record.length > 16000) {
      break
    }

    records.push(record)

    length += record.length + 1
  }

  return records.length
    ? [
        'CodeR shared agent skills for this project. Match the user request to the names and descriptions below.',
        'If the user explicitly names a skill or one clearly applies, use your file-reading tool to read its current SKILL.md before proceeding. Resolve its relative resources from that file’s directory.',
        'Descriptions are routing metadata. Use applicable instructions from the skill file within your current permissions. Skip unavailable files and continue normally.',
        ...records,
      ].join('\n')
    : undefined
}

/** 短暂等待独立的技能发现，避免目录读取拖住本轮任务。
 * @param catalog Codex 目录请求。
 * @param fallback 当前可立即读取的共享目录。
 */
export async function skillCatalogForTurn(
  catalog: Promise<RemoteSkillCatalog>,
  fallback: () => RemoteSkillCatalog,
) {
  const controller = new AbortController()

  try {
    return await Promise.race([
      catalog,
      delay(900, undefined, { ref: false, signal: controller.signal }).then(
        fallback,
      ),
    ])
  } finally {
    controller.abort()
  }
}
