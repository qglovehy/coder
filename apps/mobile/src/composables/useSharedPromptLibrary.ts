import { onScopeDispose, watch } from 'vue'
import { transport } from '../services/transport'
import { usePreferencesStore } from '../store/preferences'
import {
  activePromptInstructions,
  fullStackPromptId,
  normalizePromptCategories,
  promptCategoryNameLimit,
  promptNameKey,
  type PromptCategories,
} from '../services/promptCategories'
import type { PromptLibrarySnapshot } from '@coder/protocol/promptLibrary'
import { DEFAULT_CUSTOM_INSTRUCTIONS } from '../services/defaultInstructions'
import { exportUtf8 } from '../services/exportArchive'

/** Preserve locally customized agents while importing a legacy client for the first time.
 * @param shared Latest library already stored on the computer.
 * @param local Legacy local library from this browser or App.
 */
export function mergeLegacyPrompts(
  shared: PromptCategories,
  local: PromptCategories,
): PromptCategories {
  const merged = normalizePromptCategories(shared)

  for (const entry of local.categories) {
    if (
      entry.id === fullStackPromptId &&
      entry.instructions === DEFAULT_CUSTOM_INSTRUCTIONS &&
      !entry.description
    ) {
      continue
    }
    const same = merged.categories.find(
      (row) =>
        row.id === entry.id ||
        promptNameKey(row.name) === promptNameKey(entry.name),
    )

    if (!same) {
      merged.categories.push({ ...entry })

      continue
    }

    if (
      same.instructions === entry.instructions &&
      promptNameKey(same.name) === promptNameKey(entry.name)
    ) {
      same.description ||= entry.description || ''

      continue
    }

    if (
      same.id === fullStackPromptId &&
      same.instructions === DEFAULT_CUSTOM_INSTRUCTIONS
    ) {
      same.instructions = entry.instructions

      same.description ||= entry.description || ''

      continue
    }
    const existing = merged.categories.filter(
      (row) =>
        row.instructions === entry.instructions &&
        row.description === entry.description,
    )
    let index = 1

    for (;;) {
      const suffix = '（本机' + (index === 1 ? '' : index) + '）'
      const name =
        entry.name.slice(0, promptCategoryNameLimit - suffix.length) + suffix
      const id = 'prompt-local-' + index++

      if (existing.some((row) => row.name === name)) {
        break
      }

      if (
        !merged.categories.some(
          (row) =>
            row.id === id || promptNameKey(row.name) === promptNameKey(name),
        )
      ) {
        merged.categories.push({ ...entry, id, name })

        break
      }
    }
  }

  return merged
}

/** Synchronize the shared library with the connected computer and retain a local read cache.
 * @param available Whether the authenticated computer supports shared agents.
 * @param context Current connection identity, used to discard stale responses.
 */
export function useSharedPromptLibrary(
  available: () => boolean,
  context: () => string,
) {
  const preferences = usePreferencesStore()
  const defaults = normalizePromptCategories(undefined)
  let snapshot: PromptLibrarySnapshot | undefined
  let generation = 0
  let refreshing: Promise<void> | undefined
  let sharedConnection = preferences.legacyPromptsMigrated

  /** Apply a newer snapshot without altering unrelated settings.
   * @param value Version and prompt library returned by the computer.
   * @param migrated Whether the one-time legacy import has finished.
   */
  function apply(value: PromptLibrarySnapshot, migrated = false) {
    if (snapshot && value.revision < snapshot.revision) {
      return
    }

    snapshot = value
    const library = normalizePromptCategories(value.library)

    preferences.$patch((state) => {
      state.promptCategories = library

      state.userSettings.customInstructions = activePromptInstructions(library)

      if (migrated) {
        state.legacyPromptsMigrated = true
      }
    })
  }

  /** Send the candidate version while staying within the agent's WebSocket frame limit.
   * @param revision Version the caller read before making edits.
   * @param library Validated prompt settings to save.
   */
  function requestSave(revision: number, library: PromptCategories) {
    const payload = { revision, library }

    if (exportUtf8(JSON.stringify(payload)).length >= 250 * 1024) {
      throw new Error('智能体提示词总大小超过连接传输限制')
    }

    return transport.request<PromptLibrarySnapshot>(
      'settings.agentsSave',
      payload,
    )
  }

  /** Fetch the active computer library, importing existing local edits once. */
  async function refresh() {
    const ticket = generation
    const legacy = preferences.legacyPromptsMigrated
      ? undefined
      : normalizePromptCategories(preferences.promptCategories)
    let value =
      await transport.request<PromptLibrarySnapshot>('settings.agents')

    if (ticket !== generation) {
      return
    }

    if (legacy && JSON.stringify(legacy) !== JSON.stringify(defaults)) {
      for (let attempt = 0; attempt < 3; attempt++) {
        const library = value.library
          ? mergeLegacyPrompts(value.library, legacy)
          : legacy

        if (JSON.stringify(library) === JSON.stringify(value.library)) {
          break
        }

        value = await requestSave(value.revision, library)

        if (ticket !== generation) {
          return
        }

        if (!value.conflict) {
          break
        }
      }

      if (value.conflict) {
        throw new Error('智能体配置正在被其他设备更新')
      }
    }

    apply(value, true)
  }

  watch(
    [available, context],
    ([enabled, current], previous) => {
      generation++

      snapshot = undefined

      refreshing = undefined

      if (previous?.[1] !== undefined && previous[1] !== current) {
        sharedConnection = false
      }

      if (enabled) {
        sharedConnection = true

        refreshing = refresh()

        void refreshing.catch(() => undefined)
      }
    },
    { immediate: true },
  )

  const unsubscribe = transport.subscribe((event) => {
    if (
      available() &&
      preferences.legacyPromptsMigrated &&
      event.type === 'event' &&
      event.action === 'settings.agentsChanged'
    ) {
      apply(event.payload as PromptLibrarySnapshot)
    }
  })

  onScopeDispose(() => {
    generation++

    unsubscribe()
  })

  /** Save an edit against its original draft to detect concurrent changes.
   * @param library Edited prompt settings.
   * @param base Library present when the draft opened.
   */
  async function save(library: PromptCategories, base: PromptCategories) {
    if (!available()) {
      if (sharedConnection && transport.status.value !== 'connected') {
        throw new Error('请连接电脑后保存共享智能体')
      }

      return library
    }
    const ticket = generation

    if (!snapshot) {
      await refreshing?.catch(() => undefined)
    }

    if (ticket !== generation) {
      throw new Error('电脑连接已变化，请重新打开智能体设置')
    }

    if (!snapshot) {
      const value = await refresh().then(
        () => snapshot,
        () => undefined,
      )

      if (!value || ticket !== generation) {
        throw new Error('无法读取电脑端智能体，请稍后重试')
      }

      snapshot = value
    }

    if (JSON.stringify(base) !== JSON.stringify(preferences.promptCategories)) {
      throw new Error('另一设备已修改智能体，请复制当前草稿后重新打开设置')
    }
    const result = await requestSave(snapshot.revision, library)

    if (ticket !== generation) {
      throw new Error('电脑连接已变化，请重新打开智能体设置')
    }

    apply(result)

    if (result.conflict) {
      throw new Error('另一设备已修改智能体，请复制当前草稿后重新打开设置')
    }

    return preferences.promptCategories
  }

  return { save }
}
