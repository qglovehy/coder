import type { FeatureDefinition, FeatureArgs } from './index'

const toggle = (description: string) =>
  ({ type: 'boolean', optional: true, description }) as const
const value = (description: string, maxLength: number) =>
  ({ type: 'string', optional: true, description, maxLength }) as const
const groups = {
  appearance: {
    themeMode: { ...value('外观主题', 10), enum: ['system', 'light', 'dark'] },
    themeColor: {
      ...value('主题色', 10),
      enum: [
        'default',
        'teal',
        'violet',
        'amber',
        'coral',
        'rose',
        'olive',
        'slate',
      ],
    },
  },
  workspace: {
    memory: toggle('常驻内存监控'),
    prompts: toggle('右侧智能体切换'),
    mixedAnswerEnabled: toggle('混排答复'),
    conciseAnswerEnabled: toggle('简要答复'),
    codexUsageWarningEnabled: toggle('Codex 额度提醒'),
    emailEnabled: toggle('任务完成邮件'),
    emailAddress: value('任务完成收信邮箱', 254),
  },
  assistant: {
    displayName: value('小R显示名称', 24),
    assistantModel: value('小R模型名或默认', 256),
    assistantEffort: value('小R思考强度或默认', 32),
    assistantAgent: value('小R智能体名称或默认', 40),
  },
  agents: { defaultAgent: value('全局默认智能体名称', 40) },
  startup: { startup: toggle('开机自启动') },
  desktop: { desktopMode: toggle('电脑桌面模式') },
  resources: {
    resourceMonitor: toggle('资源监控'),
    intervalSeconds: {
      type: 'number',
      optional: true,
      minimum: 1,
      maximum: 300,
      description: '监控间隔秒数',
    },
  },
  computer: { projectDirectory: value('服务器默认项目目录', 2048) },
  reminders: {
    batteryReminderEnabled: toggle('电脑电量邮件提醒'),
    temperatureReminderEnabled: toggle('电脑温度邮件提醒'),
    recipient: value('电脑提醒收信邮箱', 254),
  },
  desktopPet: {
    petEnabled: toggle('开启桌面宠物'),
    petName: value('宠物名称', 12),
    scale: { ...value('宠物大小百分比', 3), enum: ['75', '100', '125', '150'] },
    layer: { ...value('宠物层级', 6), enum: ['top', 'normal'] },
    opacity: {
      type: 'number',
      optional: true,
      minimum: 35,
      maximum: 100,
      description: '不透明度，每档5',
    },
    color: value('宠物颜色 #RRGGBB', 7),
    glowColor: value('发光颜色 #RRGGBB', 7),
    blinkEnabled: toggle('眨眼'),
    motionEnabled: toggle('动作'),
    glowEnabled: toggle('发光'),
  },
  phone: {
    screenshot: toggle('手机截图提醒'),
    fingerprint: toggle('手机指纹解锁'),
  },
} as const
export const settingGroups = Object.keys(groups) as (keyof typeof groups)[]
export type SettingGroup = keyof typeof groups
export const settingFields = {
  ...groups.appearance,
  ...groups.workspace,
  ...groups.assistant,
  ...groups.agents,
  ...groups.startup,
  ...groups.desktop,
  ...groups.resources,
  ...groups.computer,
  ...groups.reminders,
  ...groups.desktopPet,
  ...groups.phone,
}
export type SettingChanges = FeatureArgs<typeof settingFields>
export const settingSections = [
  'appearance',
  'assistant',
  'desktopPet',
  'features',
  'instructions',
  'skills',
  'archives',
  'logs',
  'cli',
  'backup',
  'storage',
  'computer',
  'speech',
  'mail',
  'api',
  'local',
] as const
export type SettingSection = (typeof settingSections)[number]

/** 仅允许一次提交给一个保存入口，防止分批写入后半途失败。
 * @param changes 经清单校验的设置变更。
 */
export function changedGroup(changes: SettingChanges) {
  const keys = Object.keys(changes)
  const group = settingGroups.find((name) =>
    keys.every((key) =>
      Object.prototype.hasOwnProperty.call(groups[name], key),
    ),
  )

  if (!group || !keys.length || (group === 'phone' && keys.length > 1)) {
    throw new Error('每次请修改同一组设置，手机权限需逐项确认')
  }

  return group
}

export const settingsFeatures = [
  {
    id: 'settings.read',
    title: '查看设置',
    purpose: '读取一组当前设置，隐藏凭据',
    scenario: '查询设置页选项和已保存的值',
    effect: 'read',
    parameters: {
      group: { type: 'string', description: '设置分组', enum: settingGroups },
    },
    example: { group: 'workspace' },
  },
  {
    id: 'settings.update',
    title: '修改并保存设置',
    purpose: '修改指定的全局配置，确认后保存并核对结果',
    scenario:
      '只传用户要求改动的字段，每次一组。分组 ' +
      settingGroups
        .map((key) => key + '(' + Object.keys(groups[key]).join(',') + ')')
        .join(' '),
    effect: 'change',
    parameters: settingFields,
    example: { conciseAnswerEnabled: true },
  },
  {
    id: 'settings.open',
    title: '打开设置',
    purpose: '进入指定设置页或凭据配置表单',
    scenario:
      '需本人填写密码、授权码、密钥或系统权限时，打开原表单供用户填写并保存。',
    effect: 'change',
    parameters: {
      section: {
        type: 'string',
        description: '设置分类、语音 speech、邮箱 mail、API 或本地模型 local',
        enum: settingSections,
      },
    },
    example: { section: 'mail' },
  },
] as const satisfies readonly FeatureDefinition[]
