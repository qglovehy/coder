export const skillMarkdownLimit = 256 * 1024
export const skillNameLimit = 64
export const skillDescriptionLimit = 1024

export interface ManagedSkillSummary {
  id: string
  name: string
  description: string
  source: 'shared' | 'desktop' | 'external'
  editable: boolean
}

export interface ManagedSkillDocument extends ManagedSkillSummary {
  markdown: string
  body: string
  revision: string
}

export interface ManagedSkillCatalog {
  skills: ManagedSkillSummary[]
  warning?: string
}
