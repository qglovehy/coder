import type { RemoteSkill } from '../types/protocol'

import { skillLabels } from '../dictionaries/skills'

/** 提供中文展示文案，保留真实技能标识和路径用于调用。
 * @param skill 服务端发现的原始技能元数据。
 */
export function localizeSkill(skill: RemoteSkill): RemoteSkill {
  const name = (skill.name.split(':').pop() || skill.name).toLowerCase()
  const label =
    skillLabels[name] ||
    skillLabels[
      name.replace(
        new RegExp('^(documents|presentations|spreadsheets|figma|computer-use|work-pets|template-creator|visualize|plugin-management)[.]'),
        '',
      )
    ]

  if (label) {
    return { ...skill, displayName: label[0], description: label[1] }
  }

  return {
    ...skill,
    displayName: skill.command
      ? '/' + skill.command
      : skill.displayName || skill.name,
    description: skill.command
      ? skill.description
      : new RegExp('[\\u4e00-\\u9fff]').test(skill.description)
        ? skill.description
        : '电脑上的自定义技能，选择后插入真实技能引用',
  }
}
