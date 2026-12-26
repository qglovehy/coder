import type { FeatureDefinition } from '../../../../../../packages/feature-catalog/src/index'
import { publishedWorkspaceFeatures } from '../../../../../../packages/feature-catalog/src/workspace'

const categories = [
  { name: '会话', prefixes: ['chat', 'thread', 'model'] },
  { name: '项目', prefixes: ['project'] },
  { name: '智能体与技能', prefixes: ['agent', 'skill'] },
  { name: '知识库', prefixes: ['knowledge', 'note'] },
  { name: '设置', prefixes: ['settings'] },
  { name: 'MCP 管理', prefixes: ['mcp'] },
  { name: '定时任务', prefixes: ['schedule'] },
  { name: '其他', prefixes: [] },
]
const fieldLabels: Record<string, string> = {
  project: '项目名称或路径',
  thread: '会话标题',
  skill: '技能名称',
  agent: '智能体名称',
  name: '名称',
  description: '用途',
  body: '步骤正文',
  goal: '任务目标',
  task: '具体任务',
  acceptance: '验收条件',
  destination: '归档分类',
  title: '标题',
  markdown: '正文',
  section: '分类名称',
  enabled: '开启或关闭',
  permissionMode: '操作前询问或完全访问',
  text: '消息正文',
  location: '路径或目录关键词',
  instructions: '职责和交付要求',
  at: '首次执行时间',
  repeat: '仅一次、每天、每周、法定工作日或节假日',
  operation: '要执行的操作',
}

/** 判断是否需要通过小 R 及其功能清单执行。
 * @param id 对应的公开功能标识。
 */
export function isManagementFeature(id: string) {
  return id.startsWith('mcp.') || id.startsWith('schedule.')
}

/** 从公开的功能定义生成可直接编辑的提示词及抽屉分组。
 * @param features 本客户端内置的公开功能定义。
 */
export function buildFeaturePromptGroups(
  features: readonly FeatureDefinition[],
) {
  const entries = features.map(({ id, title, purpose, parameters }) => {
    const required = Object.entries(parameters)
      .filter(([, field]) => !field.optional)
      .map(
        ([key, field]) => '【' + (fieldLabels[key] || field.description) + '】',
      )
    const prompt = required.length
      ? `${title}：${required.join('、')}\n缺少信息请先问我。`
      : title

    return { id, title, purpose, prompt }
  })

  return categories
    .map(({ name, prefixes }) => ({
      name,
      items: entries.filter(({ id }) => {
        const prefix = id.split('.')[0]

        return prefixes.length
          ? prefixes.includes(prefix)
          : !categories.some((category) => category.prefixes.includes(prefix))
      }),
    }))
    .filter(({ items }) => items.length)
}

export const featurePromptGroups = buildFeaturePromptGroups(
  publishedWorkspaceFeatures,
)
