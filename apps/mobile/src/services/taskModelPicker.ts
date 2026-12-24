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
  source?: CliProvider
  sourceLabel?: string
}

export type TaskPickerModel = KnowledgeModel & {
  displayName?: string
  sourceLabel?: string
}

/** Adapt task model names for the picker without changing the model IDs.
 * @param models Text models available for the current task.
 */
export function taskPickerModels(
  models: TaskPickerModel[],
): ModelPickerOption[] {
  return models.map(({ id, label, efforts, defaultEffort, ...names }) => {
    const cli = id.startsWith('cli:')
    const provider = id.slice(cli ? 4 : 0).split(':', 1)[0]
    const source = isCliProvider(provider) ? provider : undefined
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
      displayName: names.displayName ?? displayName,
      source,
      sourceLabel: names.sourceLabel ?? sourceLabel,
      efforts: efforts ?? [],
      defaultEffort: defaultEffort ?? '',
      isDefault: false,
    }
  })
}
