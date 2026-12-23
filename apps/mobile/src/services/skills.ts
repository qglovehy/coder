import type { RemoteSkillCatalog } from '../types/protocol'
import { transport } from './transport'

/** 读取电脑端当前项目可用的技能。
 * @param projectId 电脑端白名单中的项目标识。
 * @param forceReload 是否强制重新扫描技能文件。
 */
export function listSkills(projectId: string, forceReload = false) {
  return transport.request<RemoteSkillCatalog>('skill.list', {
    projectId,
    forceReload,
  })
}
