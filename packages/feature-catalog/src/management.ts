import { taskScheduleRepeats } from '../../protocol/src/taskSchedule'
import type { FeatureDefinition } from './index'

export const workspaceManagementVersion = 15
export const workspaceManagementCapability = 'assistant.workspace-management'

export const managementFeatures = [
  {
    id: 'mcp.list',
    title: '查看 MCP 连接',
    purpose: '查看已添加的 MCP 和连接状态',
    scenario: '查询已有 MCP 服务、连接状态和工具数量。',
    effect: 'read',
    parameters: {},
    example: {},
  },
  {
    id: 'mcp.manage',
    title: '让小 R 管理 MCP',
    purpose: '添加、导入、修改、启停、重连或删除 MCP',
    scenario:
      '按用户提供的服务信息操作。name 填服务名称，导入时省略。configuration 填连接对象 JSON，批量导入填 mcpServers JSON。凭据请在 MCP 界面填写，不要复制到账户对话。启动本地服务前须展示实际命令及参数供用户确认。',
    effect: 'change',
    parameters: {
      operation: {
        type: 'string',
        enum: [
          'add',
          'import',
          'edit',
          'enable',
          'disable',
          'reconnect',
          'remove',
        ],
        description: '添加、导入、修改、启用、停用、重连或删除',
      },
      name: {
        type: 'string',
        description: 'MCP 服务名称',
        maxLength: 80,
        optional: true,
      },
      configuration: {
        type: 'string',
        description: '用户提供的 MCP JSON 配置',
        maxLength: 12000,
        optional: true,
      },
    },
    example: {
      operation: 'add',
      name: '文档检索',
      configuration: '{"url":"https://example.org/mcp"}',
    },
  },
  {
    id: 'schedule.list',
    title: '查看定时任务',
    purpose: '查看计划、下次执行时间和最近结果',
    scenario: '查询电脑端小 R 工作目录的定时任务。',
    effect: 'read',
    parameters: {},
    example: {},
  },
  {
    id: 'schedule.create',
    title: '让小 R 创建定时任务',
    purpose: '安排小 R 在工作目录执行任务',
    scenario:
      '把用户明确的任务和时间保存为计划。at 使用包含时区的 ISO 8601 时间。法定工作日和节假日使用北京时间（+08:00），at 为开始日期和执行钟点。时间或任务不清楚时先询问。',
    effect: 'change',
    parameters: {
      name: { type: 'string', description: '任务名称', maxLength: 80 },
      text: {
        type: 'string',
        description: '交给小 R 的任务内容',
        maxLength: 12000,
      },
      at: {
        type: 'string',
        description: '带时区的首次执行时间',
        maxLength: 40,
      },
      repeat: {
        type: 'string',
        enum: taskScheduleRepeats.filter((repeat) => repeat !== 'custom'),
        description:
          '仅一次、每天、每周、法定工作日（workday）或节假日（holiday）',
      },
    },
    example: {
      name: '整理笔记',
      text: '整理工作目录里的项目笔记',
      at: '2026-12-28T09:00:00+08:00',
      repeat: 'daily',
    },
  },
  {
    id: 'schedule.manage',
    title: '让小 R 管理定时任务',
    purpose: '暂停、启用、立即执行或删除定时任务',
    scenario: '按用户指定的任务名称管理已有计划。',
    effect: 'change',
    parameters: {
      name: {
        type: 'string',
        description: '已保存的定时任务名称',
        maxLength: 80,
      },
      operation: {
        type: 'string',
        enum: ['pause', 'resume', 'run', 'remove'],
        description: '暂停、启用、立即执行或删除',
      },
    },
    example: { name: '整理笔记', operation: 'pause' },
  },
] as const satisfies readonly FeatureDefinition[]
