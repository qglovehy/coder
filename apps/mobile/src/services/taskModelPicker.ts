import type { InjectionKey } from 'vue'
import type { KnowledgeModel } from '@coder/protocol/personalKnowledge'
import type { RemoteModel } from '@/types/protocol'
import {
  isApiProvider,
  type ApiConnection,
} from '@coder/protocol/apiConnections'
import { cliLabel, isCliProvider, type CliProvider } from './cliProfiles'

export const taskModelPickerActions: InjectionKey<{
  configureModels: () => void
  manageAgents: () => void
  connections?: () => ApiConnection[]
}> = Symbol('taskModelPickerActions')

export type ModelPickerOption = RemoteModel & {
  displayName?: string
  local?: boolean
  source?: CliProvider
  sourceLabel?: string
}

export type TaskPickerModel = KnowledgeModel & {
  displayName?: string
  sourceLabel?: string
}

/** 提取小 R 和任务模型标识中保存的接入。
 * @param id 带接入前缀的模型标识。
 */
export function taskModelSource(id: string) {
  const provider = id.slice(id.startsWith('cli:') ? 4 : 0).split(':', 1)[0]

  return isCliProvider(provider) ? provider : undefined
}

/** Adapt task model names for the picker without changing the model IDs.
 * @param models Text models available for the current task.
 */
export function taskPickerModels(
  models: TaskPickerModel[],
): ModelPickerOption[] {
  return models.map(({ id, label, efforts, defaultEffort, ...metadata }) => {
    const cli = id.startsWith('cli:')
    const source = taskModelSource(id)
    const separator = label.lastIndexOf(' · ')
    let displayName: string | undefined
    let sourceLabel: string | undefined

    if (cli && source) {
      sourceLabel = cliLabel(source)
      const suffix = label.slice(separator + 3).toLowerCase()

      if (
        separator > 0 &&
        (suffix === source || suffix === sourceLabel.toLowerCase())
      ) {
        displayName = label.slice(0, separator)
      }
    } else if (isApiProvider(source) && separator > 0) {
      const model = id.slice(source.length + 1)
      const nameEnd =
        model && label.endsWith(' · ' + model)
          ? label.length - model.length - 3
          : separator

      sourceLabel = label.slice(0, nameEnd)

      displayName = label.slice(nameEnd + 3)
    }

    return {
      id,
      name: label,
      displayName: metadata.displayName ?? displayName,
      local: metadata.local,
      source,
      sourceLabel: metadata.sourceLabel ?? sourceLabel,
      efforts: efforts ?? [],
      defaultEffort: defaultEffort ?? '',
      isDefault: false,
    }
  })
}
