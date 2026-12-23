import { onBeforeUnmount, ref, watch } from 'vue'

/** Debounce document writes and serialize saves while the editor stays open.
 * @param revision Current draft fingerprint.
 * @param enabled Whether the current draft can be saved.
 * @param persist Write the current draft and resolve after it is committed.
 */
export function useEditorAutosave(
  revision: () => string,
  enabled: () => boolean,
  persist: () => Promise<void>,
) {
  const saved = ref<string>()
  const saving = ref(false)
  const error = ref('')
  const failed = ref<string>()
  let timer: ReturnType<typeof setTimeout> | undefined

  /** Immediately save the current revision, allowing a manual retry. */
  async function save() {
    clearTimeout(timer)

    if (!enabled() || saving.value) {
      return false
    }
    const current = revision()

    if (current === saved.value) {
      return true
    }

    saving.value = true

    error.value = ''

    try {
      await persist()

      saved.value = current

      failed.value = undefined

      return true
    } catch (cause) {
      failed.value = current

      error.value = cause instanceof Error ? cause.message : '条目保存失败'

      return false
    } finally {
      saving.value = false
    }
  }

  watch([revision, enabled, saving, saved, failed], ([current, ready, busy]) => {
    clearTimeout(timer)

    if (ready && !busy && current !== saved.value && current !== failed.value) {
      timer = setTimeout(() => void save(), 1200)
    }
  })

  onBeforeUnmount(() => clearTimeout(timer))

  return { save, saved, saving, error }
}
