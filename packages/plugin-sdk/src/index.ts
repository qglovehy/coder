/** 插件协议只描述边界，不依赖 CodeR 的内部类型。 */
export interface PluginManifest {
  apiVersion: 1
  id: string
  name: string
  version: string
  entry: string
  capabilities: ('conversation.enqueue' | 'conversation.start')[]
  configFields?: PluginField[]
}

export interface PluginField {
  key: string
  label: string
  type: 'text' | 'textarea' | 'datetime' | 'secret' | 'switch'
  required?: boolean
  value?: string
  placeholder?: string
  /** 关联的开关全部开启时显示。隐藏期间保留并提交字段值。 */
  visibleWithSwitches?: string[]
  /** 开启此开关时自动关闭列出的开关。 */
  turnOffSwitches?: string[]
}

/** 已留在电脑上的附件，不含路径。 */
export interface PluginAttachment {
  id: string
  name: string
  size: number
  mime: string
  kind: 'image' | 'file'
}

export interface PluginContext {
  projectId: string
  projectName?: string
  /** 内置 MCP 连接用于显示自动修复绑定的项目名称。 */
  projects?: { id: string; name: string }[]
  threadId: string
  /** 由兼容层签发的会话授权，插件不得自行构造。 */
  ticket: string
  draft?: string
}

export interface PluginAction {
  id: string
  label: string
  input?: Record<string, unknown>
  /** 为 false 时仅执行导航等操作，不校验或携带表单；默认提交表单。 */
  submitForm?: boolean
}

export interface PluginCard {
  id: string
  title: string
  text?: string
  status?: string
  error?: string
  files?: { name: string }[]
  actions?: PluginAction[]
  /** 操作靠右显示，或在标题行的状态旁显示。 */
  actionsAlign?: 'end' | 'heading'
  /** 标题可点击展开或收起。展开时附带一层可移植视图。 */
  disclosure?: {
    action: PluginAction
    content?: Pick<PluginView, 'fields' | 'actions' | 'cards' | 'formLayout'>
  }
}

/** 可移植视图用于所有平台；HTML 视图由 H5 的隔离容器承载。 */
export interface PluginView {
  title: string
  fields?: PluginField[]
  actions?: PluginAction[]
  /** 表单字段和提交按钮同行，导航按钮另起一行。 */
  formLayout?: 'inline'
  cardLayout?: 'grid'
  cards?: PluginCard[]
  /** 为真时，表单可以添加图片和文件。 */
  acceptAttachments?: boolean
  /** 新建表单中跟随聊天草稿的字段，同时带入本地附件；编辑已有内容时不设置。 */
  composerDraftField?: string
  /** 编辑时已经保留的附件。 */
  attachments?: PluginAttachment[]
  html?: string
  fallback?: string
}

export interface PluginInfo {
  manifest: PluginManifest
  enabled: boolean
  status: 'disabled' | 'ready' | 'error'
  error?: string
  configured: string[]
  builtin?: boolean
  /** 此工具可以在没有项目和会话的工具面板中运行。 */
  standalone?: boolean
}

export interface PluginTool {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  outputSchema?: Record<string, unknown>
  annotations?: Record<string, unknown>
}

export interface PluginHostApi {
  config: Record<string, string>
  /** 仅验收实例为 true。此时使用模拟数据和测试凭据。 */
  testing?: true
  /** 读取、保存插件自己的 JSON 数据；保存失败必须向调用者报告。 */
  load: () => unknown
  save: (value: unknown) => void
  changed: () => void
  /** 凭据以密文存储；密钥仅保留在宿主私有目录。 */
  seal: (value: unknown) => string
  unseal: (value: string) => unknown
  request: (
    capability: 'conversation.enqueue' | 'conversation.start',
    input: {
      ticket: string
      id: string
      text: string
      attachmentIds?: string[]
    },
  ) => Promise<unknown>
}

/** 插件入口导出 createPlugin(api)，其返回值遵循此协议。 */
export interface PluginInstance {
  /** 有账号配置的工具在需要用户补充或更新授权时返回 true。 */
  authorizationRequired?: () => boolean | Promise<boolean>
  /** 显式启用标准 MCP 结果透传，旧插件继续按 JSON 文本返回。 */
  toolResultFormat?: 'mcp'
  /** 仅无共享写入事务的工具可声明并发，管理操作仍串行。 */
  concurrentTools?: boolean
  view?: (context?: PluginContext) => PluginView | Promise<PluginView>
  invoke?: (
    action: string,
    input: Record<string, unknown>,
    context?: PluginContext,
  ) => unknown | Promise<unknown>
  tools?: PluginTool[]
  callTool?: (
    name: string,
    input: Record<string, unknown>,
    options?: { signal: AbortSignal },
  ) => unknown | Promise<unknown>
  tick?: (now: number) => void | Promise<void>
  stop?: () => void | Promise<void>
}
