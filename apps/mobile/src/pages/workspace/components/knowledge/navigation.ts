import { knowledgeEntryCategories } from '@coder/protocol/personalKnowledge'

export const knowledgePages = {
  overview: '知识库首页',
  notes: '笔记与复盘',
  sources: '资料库',
  ...knowledgeEntryCategories,
  profile: '个人画像',
  settings: '知识库设置',
} as const

export type KnowledgePage = keyof typeof knowledgePages

export const knowledgeMenu = {
  overview: { label: knowledgePages.overview, icon: 'home' },
  sources: { label: knowledgePages.sources, icon: 'folder-open' },
  notes: { label: knowledgePages.notes, icon: 'edit' },
  profile: { label: knowledgePages.profile, icon: 'fingerprint' },
  settings: { label: knowledgePages.settings, icon: 'settings' },
} as const
