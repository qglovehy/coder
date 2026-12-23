import { browseDirectories, createDirectory } from '../project/DirectoryBrowser'
import type { ProjectRegistry } from '../project/ProjectRegistry'
import type { AgentGateway } from '../websocket/AgentGateway'
import { assistantWorkProject } from '../../../../packages/feature-catalog/src/workspace'
import { requiredText } from './requiredText'

/** 一次成功的项目修改只通知一次，查询和失败不广播。
 * @param registry 当前接入的项目目录。
 * @param gateway 通知已认证连接的网关。
 * @param action 项目或目录操作。
 * @param payload 请求字段。
 */
export function providerProjects(
  registry: ProjectRegistry,
  gateway: AgentGateway,
  action: string,
  payload: Record<string, unknown>,
) {
  if (action === 'project.list') {
    return registry.list()
  }

  if (action === 'directory.list') {
    return browseDirectories(
      typeof payload.path === 'string' ? payload.path.trim() : '',
      typeof payload.cursor === 'string' ? payload.cursor : undefined,
    )
  }

  if (action === 'directory.create') {
    return createDirectory(
      requiredText(payload.path, '电脑父目录'),
      requiredText(payload.name, '文件夹名称'),
    )
  }

  let result
  switch (action) {
    case 'project.chat':
      result =
        payload.projectId === assistantWorkProject.id
          ? registry.ensureAssistantWorkspace()
          : registry.ensureChat()
      break
    case 'project.add':
      result = registry.add(
        requiredText(payload.path, '电脑目录'),
        requiredText(payload.name, '项目名称'),
      )
      break
    case 'project.rename':
      result = registry.rename(
        requiredText(payload.projectId, '项目'),
        requiredText(payload.name, '项目名称'),
      )
      break
    case 'project.remove':
      result = registry.remove(requiredText(payload.projectId, '项目'))
      break
    case 'project.reorder':
      result = registry.reorder(payload.ids)
      break
    default:
      throw new Error('不支持的项目操作')
  }

  gateway.broadcast('projects.changed', {})

  return result
}
