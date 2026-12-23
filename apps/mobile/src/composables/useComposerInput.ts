import { computed, ref, watch } from 'vue'
import type { RemoteSkill } from '../types/protocol'
import { localizeSkill } from '../services/skillLabels'
import { InputHistory } from '../services/inputHistory'
import { useOutsideDismiss } from './useOutsideDismiss'

/** 协调输入历史、技能检索和键盘选择，组件仅负责展示和聚焦。
 * @param options 当前输入及技能数据的读取方法和用户操作回调。
 */
export function useComposerInput(options: {
  text: () => string
  editableText?: () => string
  history: () => string[]
  skills: () => RemoteSkill[]
  disabled: () => boolean
  update: (value: string) => void
  send: () => void
  busy: () => boolean
  steer: () => void
  loadSkills: () => void
  canCompact: () => boolean
  compactAvailable?: () => boolean
  skillsAvailable?: () => boolean
  canSteer?: () => boolean
  compact: () => void
}) {
  const history = new InputHistory()
  const focused = ref(false)
  const menuVisible = ref(false)
  const activeIndex = ref(0)
  const query = computed(() =>
    new RegExp('(?:^|\\s)\\/([^\\s/]*)$').exec(options.text()),
  )
  const matches = computed(() => {
    const keyword = query.value?.[1].toLowerCase() || ''

    const compact: RemoteSkill = {
      name: 'compact',
      displayName: '压缩上下文',
      description: '整理当前会话上下文，保留任务信息 · 可能消耗模型额度',
      path: '',
      enabled: options.canCompact(),
    }

    return [
      ...(options.compactAvailable?.() === false ? [] : [compact]),
      ...(options.skillsAvailable?.() === false ? [] : options.skills()),
    ]
      .map((skill) => {
        const localized = localizeSkill(skill)

        return {
          skill: localized,
          keywords: [
            skill.name,
            skill.displayName,
            skill.description,
            skill.path,
            localized.displayName,
            localized.description,
          ]
            .join(' ')
            .toLowerCase(),
        }
      })
      .filter((entry) => entry.keywords.includes(keyword))
      .map((entry) => entry.skill)
  })

  useOutsideDismiss(menuVisible, '.composer-wrap')

  watch([options.text, focused, options.disabled], () => {
    menuVisible.value =
      focused.value &&
      query.value !== null &&
      !options.disabled() &&
      (options.compactAvailable?.() !== false ||
        options.skillsAvailable?.() !== false)

    activeIndex.value = 0
  })

  watch(options.history, () => {
    history.reset()
  })

  watch(menuVisible, (visible) => {
    if (visible) {
      if (options.skillsAvailable?.() !== false) {
        options.loadSkills()
      }
    }
  })

  /** 输入重新获得焦点时恢复仍有效的技能检索菜单。 */
  function focus() {
    focused.value = true

    menuVisible.value =
      query.value !== null &&
      !options.disabled() &&
      (options.compactAvailable?.() !== false ||
        options.skillsAvailable?.() !== false)
  }

  /** 更新手动输入并重新开始历史导航。
   * @param value 输入框当前的完整内容。
   */
  function update(value: string) {
    history.reset()

    options.update(value)
  }

  /** 把技能菜单中的选择替换为显式文件引用。
   * @param skill 电脑端技能目录返回的选中技能。
   */
  function choose(skill: RemoteSkill) {
    if (!skill.enabled || !query.value) {
      return
    }

    if (skill.name === 'compact' && !skill.path) {
      if (!options.canCompact()) {
        return
      }

      update('')

      menuVisible.value = false

      options.compact()

      return
    }

    const text = options.text()
    const start = text.length - query.value[1].length - 1

    update(
      text.slice(0, start) +
        (skill.command
          ? '/' + skill.command + ' '
          : '[$' + skill.name + '](' + skill.path + ') '),
    )

    menuVisible.value = false
  }

  /** 处理技能选择、历史上下键及提交快捷键，中文输入法期间不拦截。
   * @param event textarea 的原生键盘事件。
   */
  function onKeydown(event: KeyboardEvent) {
    if (event.isComposing || event.keyCode === 229 || options.disabled()) {
      return
    }

    if (event.key === 'Enter' && event.shiftKey) {
      return
    }

    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault()

      if (!event.repeat) {
        if (options.busy() && options.canSteer?.() !== false) {
          options.steer()
        } else {
          options.send()
        }
      }

      return
    }

    if (menuVisible.value) {
      if (event.key === 'Escape') {
        menuVisible.value = false

        event.preventDefault()
      } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault()

        activeIndex.value = matches.value.length
          ? (activeIndex.value +
              (event.key === 'ArrowDown' ? 1 : -1) +
              matches.value.length) %
            matches.value.length
          : 0
      } else if (
        (event.key === 'Enter' || event.key === 'Tab') &&
        matches.value[activeIndex.value]
      ) {
        event.preventDefault()

        choose(matches.value[activeIndex.value])
      }

      return
    }

    if (event.key === 'Enter' && !event.altKey) {
      event.preventDefault()

      if (!event.repeat) {
        options.send()
      }

      return
    }

    const input = event.target as HTMLTextAreaElement

    if (
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      input.selectionStart !== input.selectionEnd
    ) {
      return
    }

    const editableText = options.editableText?.() ?? options.text()

    // 多行编辑只在第一行上键、最后一行下键时切换历史。
    if (
      event.key === 'ArrowUp' &&
      (history.browsing ||
        !editableText.slice(0, input.selectionStart).includes('\n'))
    ) {
      event.preventDefault()

      options.update(history.previous(options.text(), options.history()))
    } else if (
      event.key === 'ArrowDown' &&
      (history.browsing ||
        !editableText.slice(input.selectionEnd).includes('\n'))
    ) {
      event.preventDefault()

      options.update(history.next(options.text()))
    }
  }

  return {
    focused,
    focus,
    menuVisible,
    matches,
    activeIndex,
    update,
    choose,
    onKeydown,
  }
}
